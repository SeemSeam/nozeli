// Desktop owns the durable discovery snapshot. Only this owner knows the raw
// credential and can decide whether a snapshot still belongs to a source.
import {createHash} from 'node:crypto';
import {open} from 'node:fs/promises';
import path from 'node:path';
import {ModelRuntime} from '@earendil-works/pi-coding-agent';
import {builtinProviders} from '@earendil-works/pi-ai/providers/all';

const {ModelConfig} = await import(new URL('../node_modules/@earendil-works/pi-coding-agent/dist/core/model-config.js', import.meta.url));
export const DISCOVERY_FILE = 'nozeli-source-discovery.json';
const MAX_BYTES = 8 * 1024 * 1024;
const DEFAULT_API = 'openai-completions';
const protocols = new Set([DEFAULT_API, 'openai-responses', 'anthropic-messages']);
const builtins = new Map(builtinProviders().map(provider => [provider.id, new Set(provider.getModels().map(model => model.id))]));
const record = value => value && typeof value === 'object' && !Array.isArray(value);
const validText = value => typeof value === 'string' && value.length > 0 && value.length <= 200 && value === value.trim() && !/[\x00-\x1f\x7f]/.test(value);
// Match CustomProviderStore's no-key placeholder, including legacy records.
const keyOf = source => source.apiKey === 'unused' ? '' : source.apiKey ?? '';

export function sourceBinding(provider, source) {
  return createHash('sha256').update(JSON.stringify([
    'pi-1.4-list-v2', provider, source.api ?? DEFAULT_API, source.baseUrl.replace(/\/+$/, ''), keyOf(source),
  ])).digest('hex');
}

export function echoesCredential(model, key) {
  return !!key && [model.id, model.name].some(value => typeof value === 'string' && value.includes(key));
}

// Project facts only. A response cannot install transport, headers, a new
// provider, a credential expression, or arbitrary SDK options.
function listedModel(row, key) {
  if (!record(row) || !validText(row.id) || row.id.startsWith('!') || echoesCredential(row, key) ||
      (row.nonChat !== undefined && row.nonChat !== false)) return;
  const model = {id: row.id};
  if (validText(row.name)) model.name = row.name;
  if (typeof row.reasoning === 'boolean') model.reasoning = row.reasoning;
  if (typeof row.images === 'boolean') model.input = Object.freeze(row.images ? ['text', 'image'] : ['text']);
  if (Number.isInteger(row.contextWindow) && row.contextWindow >= 1024 && row.contextWindow <= 10_000_000) model.contextWindow = row.contextWindow;
  if (Number.isInteger(row.maxTokens) && row.maxTokens > 0 && row.maxTokens <= (model.contextWindow ?? 10_000_000)) model.maxTokens = row.maxTokens;
  return model;
}

function overlay(provider, raw, source) {
  const api = raw.api ?? DEFAULT_API;
  // Scope is identical to pi-gui's managed custom sources, including old
  // unmarked OpenAI completions records. Never overlay a native provider.
  if (builtins.has(provider) || !raw.baseUrl || !protocols.has(api) ||
      !(raw.piGuiCustomEndpoint === true || (raw.api === DEFAULT_API && raw.models?.length)) ||
      !record(source) || source.complete !== true || source.protocol !== api ||
      source.binding !== sourceBinding(provider, raw) || !Array.isArray(source.models) || source.models.length > 1000) return raw;
  const additions = new Map();
  const key = keyOf(raw);
  for (const row of source.models) {
    const model = listedModel(row, key);
    if (model && !additions.has(model.id)) additions.set(model.id, Object.freeze(model));
  }
  if (!additions.size) return raw;
  const models = (raw.models ?? []).map(manual => {
    const listed = additions.get(manual.id);
    if (!listed) return manual;
    additions.delete(manual.id);
    return Object.freeze({...listed, ...manual});
  });
  models.push(...additions.values());
  return Object.freeze({...raw, api, models: Object.freeze(models)});
}

async function readDiscovery(agentDir) {
  let file;
  try {
    file = await open(path.join(agentDir, DISCOVERY_FILE), 'r');
    const {size} = await file.stat();
    if (size > MAX_BYTES) return;
    const bytes = Buffer.allocUnsafe(size + 1);
    let offset = 0;
    while (offset < bytes.length) {
      const {bytesRead} = await file.read(bytes, offset, bytes.length - offset);
      if (!bytesRead) break;
      offset += bytesRead;
    }
    if (offset === size) return bytes.toString('utf8', 0, size);
  } catch (error) {
    if (error.code !== 'ENOENT') throw Object.assign(Error('Cannot read private source catalog'), {code: 'PI_MODEL_AUTH_INVALID'});
  } finally {
    await file?.close();
  }
}

function parseSources(text) {
  if (!text) return;
  let data;
  try { data = JSON.parse(text.replace(/^\uFEFF/, '')); } catch { return; }
  if (data?.schema === 2 && record(data.sources)) return data.sources;
}

// One per-session or settings runtime, not a process-global registry. Supply
// the loader to Pi itself so extension reloads and provider refreshes see the
// same overlay. Keep the SDK's JSONC/BOM parser and immutable raw definitions.
export async function createCatalogRuntime(agentDir, {onlineCatalog = false, ...options} = {}, io) {
  const modelsPath = path.join(agentDir, 'models.json');
  let manual = new Map();
  const loadModelConfig = async file => {
    if (file !== modelsPath) throw Object.assign(Error('Unexpected model configuration path'), {code: 'PI_MODEL_AUTH_SCOPE'});
    const raw = await ModelConfig.load(file, io ? async () => io.readModels() ?? '{"providers":{}}' : undefined);
    const sources = parseSources(io ? io.readDiscovery() : await readDiscovery(agentDir));
    const providers = new Map();
    const configured = new Map();
    for (const id of raw.getProviderIds()) {
      const provider = raw.getProvider(id);
      configured.set(id, new Set(provider.models?.map(model => model.id)));
      providers.set(id, overlay(id, provider, sources && Object.hasOwn(sources, id) ? sources[id] : undefined));
    }
    manual = configured;
    // Never propagate SDK parse excerpts or field names from the private file.
    if (raw.getError()) return new ModelConfig(providers, 'Invalid models.json schema or JSON; inspect the private configuration file locally');
    return new ModelConfig(providers);
  };
  const runtime = await ModelRuntime.create({...options, authPath: path.join(agentDir, 'auth.json'), modelsPath,
    allowModelNetwork: false, loadModelConfig});
  // SDK refresh() otherwise defaults to networking even on an ordinary
  // reload. Only an explicitly online, named-provider request may do so.
  const refresh = runtime.refresh.bind(runtime);
  runtime.refresh = (request = {}) => refresh({...request, allowNetwork:
    onlineCatalog && request.allowNetwork === true && !!request.providers?.length && process.env.PI_OFFLINE === undefined});
  // Pi 1.4 uses the synchronous snapshot for automatic fallback/cycling, and
  // exact getModel for explicit/default/journal selectors. The async inventory
  // remains complete, but a newly listed ID can never become an implicit pick.
  const snapshot = runtime.getAvailableSnapshot.bind(runtime);
  runtime.getAvailableSnapshot = () => snapshot().filter(({provider, id}) =>
    manual.get(provider)?.has(id) || builtins.get(provider)?.has(id) ||
    (!builtins.has(provider) && !manual.has(provider)));
  // A reload may invalidate the session's selected dynamic model. Pi keeps
  // that object even when it no longer resolves. Never send the old endpoint
  // a replacement credential; wait for a valid, explicit re-selection.
  const prepare = runtime.prepareRequest.bind(runtime);
  runtime.prepareRequest = async (model, request) => {
    if (!builtins.has(model.provider) && (model.type ?? 'chat') === 'chat' && manual.has(model.provider)) {
      const current = runtime.getModel(model.provider, model.id);
      if (!current || current.baseUrl !== model.baseUrl || current.api !== model.api) {
        throw Object.assign(Error('Selected model is no longer available at this source'), {code: 'PI_NO_MODEL'});
      }
    }
    return prepare(model, request);
  };
  return runtime;
}

// A separate short-lived local runtime prevents a network refresh from
// replacing a live session's provider objects. Pi owns auth, cache publication
// and retries. In particular, never call refresh with an omitted provider list.
export async function refreshNativeCatalog(providers, createRuntime, beforeRequest) {
  if (!Array.isArray(providers) || !providers.length || providers.length > 64 ||
      providers.some(id => typeof id !== 'string' || !/^[a-z0-9][a-z0-9_.-]{0,63}$/.test(id))) {
    throw Object.assign(Error('Expected a bounded list of native providers'), {code: 'PI_INVALID_PARAMS'});
  }
  const requested = [...new Set(providers)];
  const results = new Map();
  const fail = (provider, code, status = 'failed') => results.set(provider, {provider, status, error: {code}});
  const signal = AbortSignal.timeout(15_000);
  const runtime = await createRuntime({refreshOnCreate: false, signal, onlineCatalog: true});
  const selected = [];
  for (const provider of requested) {
    if (!builtins.has(provider) || !runtime.getProvider(provider)?.refreshModels) {
      fail(provider, 'PI_CATALOG_UNSUPPORTED', 'unsupported');
    } else if (process.env.PI_OFFLINE !== undefined) {
      fail(provider, 'PI_CATALOG_OFFLINE');
    } else {
      selected.push(provider);
    }
  }
  if (selected.length) {
    beforeRequest();
    let result;
    try {
      result = await runtime.refresh({providers: selected, allowNetwork: true, force: true, signal});
    } catch (error) {
      // Never downgrade trusted I/O failures into a normal refresh result.
      if (error?.code === 'PI_MODEL_AUTH_UNCONFIRMED') throw error;
      for (const id of selected) fail(id, signal.aborted ? 'PI_CATALOG_TIMEOUT' : 'PI_CATALOG_REFRESH_FAILED');
      return {providers: requested.map(id => results.get(id))};
    }
    for (const provider of selected) {
      if (result.aborted) fail(provider, 'PI_CATALOG_TIMEOUT');
      else if (result.errors.has(provider)) fail(provider, 'PI_CATALOG_REFRESH_FAILED');
      else if (!runtime.hasConfiguredAuth(provider)) fail(provider, 'PI_CATALOG_AUTH_REQUIRED');
      else results.set(provider, {provider, status: 'succeeded'});
    }
  }
  return {providers: requested.map(id => results.get(id))};
}
