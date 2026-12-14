import { readFile } from "node:fs/promises";
import { writeJsonFileAtomic } from "@pi-gui/catalogs/node/atomic-write";
import {
  BUILT_IN_PROVIDER_IDS,
  CUSTOM_PROVIDER_ID_PATTERN,
  CUSTOM_PROVIDER_PLACEHOLDER_API_KEY,
  isValidHttpBaseUrl,
  OPENAI_COMPLETIONS_API,
  PI_GUI_CUSTOM_PROVIDER_MARKER,
  type CustomProviderEntry,
  type CustomProviderInput,
  type CustomProviderModelInput,
} from "./custom-provider-types.js";

export type {
  CustomProviderEntry,
  CustomProviderInput,
  CustomProviderModelInput,
} from "./custom-provider-types.js";
export {
  BUILT_IN_PROVIDER_IDS,
  CUSTOM_PROVIDER_ID_PATTERN,
  CUSTOM_PROVIDER_PLACEHOLDER_API_KEY,
  isValidHttpBaseUrl,
  OPENAI_COMPLETIONS_API,
  PI_GUI_CUSTOM_PROVIDER_MARKER,
} from "./custom-provider-types.js";

interface ModelsJson extends Record<string, unknown> {
  providers?: Record<string, unknown>;
}

export interface ModelsJsonStorage {
  read(): Promise<string | undefined> | string | undefined;
  update<T>(callback: (current: string | undefined) => Promise<{result: T; next?: string}>): Promise<T>;
}

export class CustomProviderStore {
  private queue: Promise<unknown> = Promise.resolve();

  constructor(private readonly modelsJsonPath: string, private readonly storage?: ModelsJsonStorage) {}

  private update<T>(callback: (data: ModelsJson) => {result: T; changed: boolean}): Promise<T> {
    if (this.storage) return this.storage.update(async current => {
      const data = parseModelsJson(current ?? "");
      const value = callback(data);
      return {result: value.result, ...(value.changed ? {next: JSON.stringify(data, null, 2) + "\n"} : {})};
    });
    return (async () => {
      const data = await readModelsJson(this.modelsJsonPath), value = callback(data);
      if (value.changed) await atomicWriteJson(this.modelsJsonPath, data);
      return value.result;
    })();
  }

  async list(): Promise<readonly CustomProviderEntry[]> {
    return this.enqueue(async () => {
      const data = this.storage ? parseModelsJson((await this.storage.read()) ?? "") : await readModelsJson(this.modelsJsonPath);
      return readCustomProviders(data);
    });
  }

  async set(input: CustomProviderInput): Promise<void> {
    validateInput(input);
    await this.enqueue(() => this.update(data => {
      const providers = ensureProvidersRecord(data);
      const existing = providers[input.providerId];
      if (
        Object.hasOwn(providers, input.providerId) &&
        (!isRecord(existing) || !isPiGuiCustomProviderConfig(input.providerId, existing))
      ) {
        throw new Error(
          `Provider ID "${input.providerId}" already exists in models.json and is not managed by pi-gui.`,
        );
      }
      providers[input.providerId] = toProviderConfig(input);
      return {result: undefined, changed: true};
    }));
  }

  async delete(providerId: string): Promise<boolean> {
    return this.enqueue(() => this.update(data => {
      const providers = data.providers;
      if (!providers || !Object.hasOwn(providers, providerId)) {
        return {result: false, changed: false};
      }
      const existing = providers[providerId];
      if (!isRecord(existing) || !isPiGuiCustomProviderConfig(providerId, existing)) {
        return {result: false, changed: false};
      }
      delete providers[providerId];
      return {result: true, changed: true};
    }));
  }

  private enqueue<T>(task: () => Promise<T>): Promise<T> {
    const next = this.queue.then(task, task);
    this.queue = next.catch(() => undefined);
    return next;
  }
}

function validateInput(input: CustomProviderInput): void {
  if (!CUSTOM_PROVIDER_ID_PATTERN.test(input.providerId)) {
    throw new Error(
      `Provider ID must be lowercase alphanumerics or dashes (max 64 chars): ${JSON.stringify(input.providerId)}`,
    );
  }
  if (!isValidHttpBaseUrl(input.baseUrl)) {
    throw new Error(
      `Base URL must start with http:// or https://: ${JSON.stringify(input.baseUrl)}`,
    );
  }
  if (input.api && !['openai-completions','openai-responses','anthropic-messages'].includes(input.api)) throw new Error('Unsupported custom provider API');
  // A managed discovery-only endpoint persists an empty manual list. The
  // explicit piGuiCustomEndpoint marker below retains ownership on reload.
  for (const model of input.models) {
    if (!model.id || typeof model.id !== "string") {
      throw new Error("Model id is required.");
    }
    if (model.contextWindow !== undefined && !Number.isFinite(model.contextWindow)) {
      throw new Error(`Model ${model.id} has non-numeric contextWindow.`);
    }
    if (model.name !== undefined && (typeof model.name !== "string" || model.name.length > 200)) {
      throw new Error(`Model ${model.id} has an invalid name.`);
    }
    if (model.reasoning !== undefined && typeof model.reasoning !== "boolean") {
      throw new Error(`Model ${model.id} has non-boolean reasoning.`);
    }
    if (model.images !== undefined && typeof model.images !== "boolean") {
      throw new Error(`Model ${model.id} has non-boolean images.`);
    }
  }
}

function toProviderConfig(input: CustomProviderInput): Record<string, unknown> {
  const trimmedKey = input.apiKey?.trim();
  return {
    baseUrl: input.baseUrl,
    api: input.api ?? OPENAI_COMPLETIONS_API,
    apiKey: trimmedKey ? trimmedKey : CUSTOM_PROVIDER_PLACEHOLDER_API_KEY,
    [PI_GUI_CUSTOM_PROVIDER_MARKER]: true,
    models: input.models.map((model) => {
      const entry: Record<string, unknown> = { id: model.id };
      if (model.contextWindow !== undefined) {
        entry.contextWindow = model.contextWindow;
      }
      if (model.name !== undefined && model.name) {
        entry.name = model.name;
      }
      if (model.reasoning !== undefined) {
        entry.reasoning = model.reasoning;
      }
      if (model.images !== undefined) {
        entry.input = model.images ? ["text", "image"] : ["text"];
      }
      return entry;
    }),
  };
}

function readCustomProviders(data: ModelsJson): readonly CustomProviderEntry[] {
  const providers = data.providers;
  if (!providers) {
    return [];
  }
  const entries: CustomProviderEntry[] = [];
  for (const [providerId, rawConfig] of Object.entries(providers)) {
    if (!isRecord(rawConfig)) {
      continue;
    }
    const config = rawConfig;
    if (!isPiGuiCustomProviderConfig(providerId, config)) {
      continue;
    }
    const baseUrl = typeof config.baseUrl === "string" ? config.baseUrl : undefined;
    if (!baseUrl) {
      continue;
    }
    const models = Array.isArray(config.models)
      ? (config.models as unknown[])
          .map((raw): CustomProviderModelInput | undefined => {
            if (!raw || typeof raw !== "object") {
              return undefined;
            }
            const modelConfig = raw as Record<string, unknown>;
            if (typeof modelConfig.id !== "string" || !modelConfig.id) {
              return undefined;
            }
            const contextWindow =
              typeof modelConfig.contextWindow === "number" ? modelConfig.contextWindow : undefined;
            const name =
              typeof modelConfig.name === "string" && modelConfig.name
                ? modelConfig.name.slice(0, 200)
                : undefined;
            const reasoning =
              typeof modelConfig.reasoning === "boolean" ? modelConfig.reasoning : undefined;
            const entry: CustomProviderModelInput = { id: modelConfig.id };
            if (contextWindow !== undefined) entry.contextWindow = contextWindow;
            if (name !== undefined) entry.name = name;
            if (reasoning !== undefined) entry.reasoning = reasoning;
            if (Array.isArray(modelConfig.input)) entry.images = modelConfig.input.includes("image");
            return entry;
          })
          .filter((entry): entry is CustomProviderModelInput => entry !== undefined)
      : [];
    const rawApiKey = typeof config.apiKey === "string" ? config.apiKey : undefined;
    const apiKey = rawApiKey === CUSTOM_PROVIDER_PLACEHOLDER_API_KEY ? undefined : rawApiKey;
    entries.push({
      providerId,
      baseUrl,
      api: config.api as CustomProviderInput['api'],
      ...(apiKey !== undefined ? { apiKey } : {}),
      models,
    });
  }
  entries.sort((left, right) => left.providerId.localeCompare(right.providerId));
  return entries;
}

function isPiGuiCustomProviderConfig(providerId: string, config: Record<string, unknown>): boolean {
  if (config[PI_GUI_CUSTOM_PROVIDER_MARKER] === true) {
    return true;
  }
  if (BUILT_IN_PROVIDER_IDS.has(providerId)) {
    return false;
  }
  return (
    config.api === OPENAI_COMPLETIONS_API &&
    typeof config.baseUrl === "string" &&
    Array.isArray(config.models) &&
    config.models.length > 0
  );
}

function ensureProvidersRecord(data: ModelsJson): Record<string, unknown> {
  return (data.providers ??= {});
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function isMissingFileError(error: unknown): boolean {
  const code = (error as NodeJS.ErrnoException | null)?.code;
  return code === "ENOENT" || code === "ENOTDIR";
}

async function readModelsJson(path: string): Promise<ModelsJson> {
  let text: string;
  try {
    text = await readFile(path, "utf8");
  } catch (error) {
    if (isMissingFileError(error)) {
      return {};
    }
    throw error;
  }
  return parseModelsJson(text);
}

function parseModelsJson(text: string): ModelsJson {
  if (text.trim().length === 0) {
    return {};
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new Error(
      "models.json is not valid JSON. Fix or remove the file before editing custom endpoints from the app. Existing data was not changed.",
    );
  }
  if (!isRecord(parsed)) {
    throw new Error("models.json must contain a JSON object at the top level. Existing data was not changed.");
  }
  if (Object.hasOwn(parsed, "providers") && !isRecord(parsed.providers)) {
    throw new Error(
      "models.json has an invalid structure. Existing data was not changed.",
    );
  }
  return { ...parsed, ...(isRecord(parsed.providers) ? { providers: parsed.providers } : {}) };
}

async function atomicWriteJson(path: string, data: Record<string, unknown>): Promise<void> {
  await writeJsonFileAtomic(path, data);
}
