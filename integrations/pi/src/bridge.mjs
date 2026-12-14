/**
 * Nozeli-authored. Owner runtime bridge: adapts the vendored pi-gui
 * PiSdkDriver/SessionSupervisor (the real session owner) to the worker's
 * JSONL IPC contract.
 *
 * Reused upstream core (vendor/pi-gui @ eddfb19367b3ec4e59314eddfa83ed5aa6989f03
 * + patches/0001, patches/0002):
 *  - SessionSupervisor: session create/open, single-writer leases, persistence,
 *    busy refusal, cancel, model/thinking changes, reload, close.
 *  - RuntimeSupervisor: provider settings (custom providers, API keys, login).
 *  - catalogs/session-driver: storage + driver contracts (memory storage here).
 * Deliberately NOT exercised by this worker (authority stays with the host):
 *  - message queueing (no `deliverAs` is ever sent; busy → PI_BUSY),
 *  - durable catalogs (in-process memory storage only),
 *  - thread-title generation, desktop extensions, MCP config surface,
 *  - any process spawning (the worker IS the process).
 */
import { createHash, randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { createReadStream } from "node:fs";
import { mkdir, readFile, stat } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import { createMemoryCatalogStorage, seedResumeSession } from "./catalog-memory.mjs";
import { createFactChannel } from "./facts.mjs";
import { createActivityState } from "./activity.mjs";
import {
  CONTEXT_BUDGET_DEFAULTS,
  importedSkillError,
  normalizeImportedSkill,
  normalizeMaterials,
  normalizeProjection,
  parseContextBudget,
  sha256Hex,
  utf8Bytes,
} from "./context-delivery.mjs";
import { createNativeQuestionBridge } from './questions.mjs';
import {withFlushedJournal,prepareJournalDirectory,parseConfirmedJournal,hasRecoveryIntent,publishRecoveryIntent} from './journal-io.mjs';
import {createOwnerSettingsIO} from './settings-io.mjs';
import {createOwnerModelAuthIO} from './model-auth-io.mjs';
import {createCatalogRuntime, echoesCredential, refreshNativeCatalog, sourceBinding} from './model-catalog.mjs';
import {createOwnerRoleSkillIO} from './role-skill-io.mjs';
import {createOwnerJournalStorage} from './journal-storage.mjs';
import {
  createHostToolBridge,
  createInteractionBridge,
  normalizeHostTools,
} from "./tools.mjs";
import {nozeliZaiCodingPlanExtension} from "./zai-coding-plan.mjs";
import {pinnedWorkerShell, createWorkerBashToolDefinition} from './shell.mjs';
import {trustedRoleResources,nativeRoleExtension,restrictedPolicy,validateRestrictedTools,roleResourceSettings,ownerRuntimeResources} from './native-skills.mjs';
import {catalogError, guardProviderStream, installCatalog, opaqueId, toolCatalog} from './tool-catalog.mjs';
import {
  installProviderHttpObserver,
  providerHttpObservations,
  providerHttpObserverSeq,
  runWithHttpCorrelation,
} from "./http-observer.mjs";

const READ_ONLY_INTAKE_TOOLS = new Set(['read','nozeli_manage','nozeli_inspect_work',
  'nozeli_document_read','nozeli_history_read','nozeli_report_read','nozeli_memory_search',
  'nozeli_memory_read','nozeli_project_list','nozeli_project_search','nozeli_source_read','nozeli_frontdesk_work_memory']);

const VENDOR_DRIVER_ENTRY = fileURLToPath(
  new URL("../dist/vendor/pi-gui/packages/pi-sdk-driver/index.js", import.meta.url),
);

// Native SDK thinking vocabulary (pi-ai THINKING_LEVEL_OPTIONS order). Used
// only for input syntax validation; per-model support and clamping stay with
// the native session (getAvailableThinkingLevels / clampThinkingLevel).
const THINKING_LEVELS = ["off", "minimal", "low", "medium", "high", "xhigh"];

// Service model-list discovery bounds. Explicit user action only; bounded
// size/time/pages; redirects are rejected so credentials never leave the
// configured origin; listing never proves inference entitlement.
const DISCOVERY_TIMEOUT_MS = 15000;
const DISCOVERY_MAX_BYTES = 2 * 1024 * 1024;
const DISCOVERY_MAX_PAGES = 10;
const DISCOVERY_MAX_MODELS = 1000;

let vendorCache = null;

async function loadVendor() {
  if (vendorCache) {
    return vendorCache;
  }
  if (!existsSync(VENDOR_DRIVER_ENTRY)) {
    throw Object.assign(
      new Error(
        `Vendored pi-gui driver is not built at ${VENDOR_DRIVER_ENTRY}. Run: node integrations/pi/prepare-runtime.mjs`,
      ),
      { code: "PI_RUNTIME_NOT_PREPARED" },
    );
  }
  const driverModule = await import(pathToFileURL(VENDOR_DRIVER_ENTRY).href);
  const pi = await import("@earendil-works/pi-coding-agent");
  const {getBranchSelection} = await import('../node_modules/@earendil-works/pi-coding-agent/dist/core/virtual-models.js');
  vendorCache = {
    createPiSdkDriver: driverModule.createPiSdkDriver,
    createAgentSessionRuntimeWithNpmFallback:
      driverModule.createAgentSessionRuntimeWithNpmFallback,
    SessionManager: pi.SessionManager,
    getBranchSelection,
  };
  return vendorCache;
}

export function parseModelSelector(selector) {
  if (selector == null) {
    return null;
  }
  if (typeof selector === "string") {
    const trimmed = selector.trim();
    if (!trimmed) {
      return null;
    }
    const slash = trimmed.indexOf("/");
    if (slash <= 0 || slash === trimmed.length - 1) {
      throw Object.assign(
        new Error(`model selector must be "provider/modelId": ${JSON.stringify(selector)}`),
        { code: "PI_INVALID_PARAMS" },
      );
    }
    return { provider: trimmed.slice(0, slash), modelId: trimmed.slice(slash + 1) };
  }
  if (typeof selector === "object") {
    const modelId = selector.modelId ?? selector.id ?? selector.model;
    if (!selector.provider || !modelId) {
      throw Object.assign(
        new Error("model selector object requires provider and modelId"),
        { code: "PI_INVALID_PARAMS" },
      );
    }
    return {
      provider: selector.provider,
      modelId,
      ...(selector.baseUrl ? { baseUrl: selector.baseUrl } : {}),
      ...(selector.apiKey ? { apiKey: selector.apiKey } : {}),
      ...(selector.api ? { api: selector.api } : {}),
      ...(selector.contextWindow ? { contextWindow: selector.contextWindow } : {}),
      ...(selector.effort ? { effort: selector.effort } : {}),
    };
  }
  throw Object.assign(new Error("invalid model selector"), { code: "PI_INVALID_PARAMS" });
}

function workspaceIdFor(cwd) {
  return createHash("sha256").update(cwd).digest("hex").slice(0, 16);
}

function workspaceRefFor(cwd) {
  return {
    workspaceId: workspaceIdFor(cwd),
    path: cwd,
    displayName: path.basename(cwd) || cwd,
  };
}

function mapError(error, fallbackCode = "PI_INTERNAL") {
  if(error?.failureOrigin==='host')return Object.assign(new Error(error?.message??String(error)),{code:error?.code??fallbackCode,failureOrigin:'host',...(typeof error?.hostToolCode==='string'&&/^[A-Z][A-Z0-9_]{0,79}$/.test(error.hostToolCode)?{hostToolCode:error.hostToolCode}:{})});
  if (error?.code?.startsWith("PI_")) {
    return error;
  }
  const message = error?.message ?? String(error);
  if (/already streaming/.test(message)) {
    return Object.assign(new Error(message), { code: "PI_BUSY" });
  }
  if (/is held by/.test(message)) {
    return Object.assign(new Error(message), { code: "PI_SESSION_LEASED" });
  }
  if (/Unknown model/.test(message)) {
    return Object.assign(new Error(message), { code: "PI_NO_MODEL" });
  }
  if (/conflicts with a built-in provider/.test(message)) {
    return Object.assign(new Error(message), { code: "PI_PROVIDER_CONFLICT" });
  }
  if (/API key setup is not supported/.test(message)) {
    return Object.assign(new Error(message), { code: "PI_AUTH_UNSUPPORTED" });
  }
  return Object.assign(new Error(message), { code: error?.code ?? fallbackCode });
}
// HTTP status probe in the same SDK-field order pi-ai uses
// (utils/error-body.js). Only a real numeric 4xx/5xx on the thrown SDK error
// counts — never parsed out of message text.
function httpStatusOf(error) {
  for (const value of [error?.statusCode, error?.status, error?.$metadata?.httpStatusCode, error?.$response?.statusCode]) {
    if (typeof value === "number" && Number.isInteger(value) && value >= 400 && value <= 599) return value;
  }
  return null;
}

// Inference path suffix per native pi-ai API family — the exact path each
// chat client appends to the model's baseUrl. Mirrors the vendored SDK's own
// request URL construction; nothing is guessed from observer rows.
const INFERENCE_PATH_SUFFIX = {
  "openai-completions": "/chat/completions",
  "openai-responses": "/responses",
  "anthropic-messages": "/v1/messages",
};

const pathMatches = (observed, expected) =>
  observed === expected || observed === `${expected}/`;

// The ACTUAL native session model authority (Runtime.session.model): the
// live provider/modelId/api/baseUrl the SDK would send inference traffic to,
// read from the session itself — never from the host's request parameters.
export function nativeModelAuthority(nativeRuntime) {
  const model = nativeRuntime?.session?.model;
  if (!model || typeof model !== "object") return null;
  const api = typeof model.api === "string" && model.api ? model.api : null;
  let baseUrl = null;
  if (typeof model.baseUrl === "string" && model.baseUrl) {
    try {
      const url = new URL(model.baseUrl);
      // Origin + path only: embedded credentials, query and fragment never
      // ride the authority object (query can carry provider key material).
      if (["http:", "https:"].includes(url.protocol)) baseUrl = url.origin + url.pathname;
    } catch {
      baseUrl = null;
    }
  }
  return {
    ...(typeof model.provider === "string" && model.provider ? { provider: model.provider } : {}),
    ...(typeof model.id === "string" && model.id ? { modelId: model.id } : {}),
    ...(api ? { api } : {}),
    ...(baseUrl ? { baseUrl } : {}),
  };
}

// Expected inference endpoint (origin + exact pathname) for the native model
// authority, or null when the live model carries no baseUrl/api (built-in
// providers without a resolvable endpoint never loosen attribution).
export function inferenceEndpointOf(authority) {
  if (!authority?.baseUrl || !authority?.api) return null;
  const suffix = INFERENCE_PATH_SUFFIX[authority.api];
  if (!suffix) return null;
  try {
    const url = new URL(authority.baseUrl);
    return { origin: url.origin, pathname: `${url.pathname.replace(/\/+$/, "")}${suffix}` };
  } catch {
    return null;
  }
}

// Attach a bounded, sanitized, STRUCTURED provider-failure evidence object to
// a thrown owner error. Fields are picked explicitly; stacks, raw bodies and
// credential-bearing material never ride along. The host classifies from
// these fields only — never from the display message.
//
// Attribution (review P1): rows are selected by IDENTITY, never by "any
// failed POST" and never by clustering an origin after the fact.
//  1. correlationId — the per-turn AsyncLocalStorage scope around the native
//     inference request: only rows observed INSIDE this turn's scope qualify;
//     concurrent traffic of any other source (title generation, OAuth token
//     refresh, another owner process's turn in the same ring) is excluded.
//  2. endpoint — derived from the ACTUAL native Runtime.session.model
//     provider/baseUrl/api BEFORE any terminal status is chosen: a row must
//     hit the exact inference origin+path (base path + per-API suffix), so a
//     concurrent POST to another endpoint, another source, or the same origin
//     under a different path can never become this fault's terminal evidence.
// The terminal failing row is chosen LAST, among the already-attributed rows
// only; when nothing qualifies, no http evidence is attached at all.
export function attachProviderFailure(error, { phase, rawError = null, factsState, http, deliveryPhase, correlationId = null, endpoint = null }) {
  if (!error || typeof error !== "object") return error;
  const failure = factsState?.turnProviderFailure ?? null;
  // Inference traffic only: the ring is process-global, so the window is
  // filtered to POSTs (model traffic); discovery/listing GETs never become
  // fault evidence.
  let attributed = (Array.isArray(http) ? http : []).filter(row => row && row.method === "POST");
  if (correlationId) attributed = attributed.filter(row => row.context === correlationId);
  if (endpoint) {
    attributed = attributed.filter(row => row.origin === endpoint.origin && pathMatches(row.pathname, endpoint.pathname));
  }
  const failingRow = [...attributed].reverse().find(row => row.networkCode || row.status >= 400) ?? null;
  const httpStatus = rawError ? httpStatusOf(rawError) : null;
  const networkCode = failingRow?.networkCode ?? null;
  const evidence = {
    schema: 1,
    phase,
    ...(Number.isInteger(httpStatus) ? { httpStatus } : Number.isInteger(failingRow?.status) && failingRow.status >= 400 ? { httpStatus: failingRow.status } : {}),
    ...(networkCode ? { networkCode } : {}),
    ...(failure?.provider ? { provider: failure.provider } : {}),
    ...(failure?.model ? { model: failure.model } : {}),
    ...(failure?.api ? { api: failure.api } : {}),
    ...(failure?.stopReason ? { stopReason: failure.stopReason } : {}),
    ...(failure?.rawStopReason ? { rawStopReason: failure.rawStopReason } : {}),
    ...(Array.isArray(failure?.diagnosticCodes) && failure.diagnosticCodes.length ? { diagnosticCodes: failure.diagnosticCodes } : {}),
    ...(typeof factsState?.willRetry === "boolean" ? { willRetry: factsState.willRetry } : {}),
    // Actual native SDK retry evidence for THIS turn (bounded counters only;
    // the SDK's retry error text never rides the evidence).
    ...(factsState?.turnAutoRetry && typeof factsState.turnAutoRetry === "object" ? { autoRetry: factsState.turnAutoRetry } : {}),
    ...(typeof deliveryPhase === "string" && deliveryPhase ? { deliveryPhase } : {}),
    ...(attributed.length ? { http: attributed } : {}),
  };
  Object.assign(error, { providerFailure: evidence });
  return error;
}

function safeOrigin(value) {
  try {
    const url = new URL(value);
    return ["http:", "https:"].includes(url.protocol) ? url.origin : null;
  } catch {
    return null;
  }
}

async function readBounded(response, maxBytes) {
  const reader = response.body?.getReader();
  if (!reader) return "";
  const decoder = new TextDecoder();
  let text = "";
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > maxBytes) {
      await reader.cancel().catch(() => {});
      throw Object.assign(new Error("discovery response exceeded size bound"), {
        code: "DISCOVERY_TOO_LARGE",
      });
    }
    text += decoder.decode(value, { stream: true });
  }
  return text + decoder.decode();
}

function discoveryFailure(code, origin, fetchedAt, protocol) {
  // Sanitized DTO: no response bodies, headers, URLs or credentials echoed.
  return {
    status: "failed",
    protocol,
    fetchedAt,
    models: [],
    entitlement: "unknown",
    error: { code, message: "model listing request failed at the configured endpoint" },
    ...(origin ? { origin } : {}),
  };
}

// Only project explicit, bounded model facts. No transport, credentials or
// protocol changes can be supplied by an untrusted listing.
function listedCapabilities(row) {
  const facts = {};
  const context = row.context_window ?? row.context_length ?? row.max_model_len;
  const output = row.max_output_tokens;
  if (Number.isInteger(context) && context >= 1024 && context <= 10_000_000) facts.contextWindow = context;
  if (Number.isInteger(output) && output > 0 && output <= (facts.contextWindow ?? 10_000_000)) facts.maxTokens = output;
  if (typeof row.reasoning === 'boolean') facts.reasoning = row.reasoning;
  const modalities = value => Array.isArray(value) && value.length && value.every(m => typeof m === 'string' && m.length);
  if (modalities(row.input_modalities)) facts.images = row.input_modalities.includes('image');
  if ((modalities(row.output_modalities) && !row.output_modalities.includes('text')) ||
      ['embedding','rerank','image-generation'].includes(row.type)) facts.nonChat = true;
  return facts;
}

// A partial listing is never evidence that omitted models disappeared.
export async function collectServiceModels({ listUrl, headers, fetchPage }) {
  const models = [];
  const seen = new Set();
  const cursors = new Set();
  let remaining = DISCOVERY_MAX_BYTES;
  let after = null;
  let exhausted = false;
  const failure = code => ({
    status: "failed",
    complete: false,
    models: [],
    error: { code, message: "model listing request failed at the configured endpoint" },
  });
  for (let page = 0; page < DISCOVERY_MAX_PAGES; page++) {
    const url = new URL(listUrl);
    if (after) url.searchParams.set("after", after);
    let response;
    try {
      response = await fetchPage(url, headers);
    } catch (error) {
      return failure(
        error?.code === "DISCOVERY_TOO_LARGE" ? "DISCOVERY_TOO_LARGE" : "DISCOVERY_NETWORK",
      );
    }
    if (response.status === 404 || response.status === 405) {
      return {
        status: "unsupported",
        models: [],
        error: {
          code: "DISCOVERY_LISTING_UNSUPPORTED",
          message: "endpoint does not expose a model listing API",
        },
      };
    }
    if (response.status === 401 || response.status === 403) {
      return failure("DISCOVERY_UNAUTHORIZED");
    }
    if (response.status === 429) return failure('DISCOVERY_RATE_LIMITED');
    if (!response.ok) {
      return failure("DISCOVERY_ENDPOINT");
    }
    remaining -= Buffer.byteLength(response.text);
    if (remaining < 0) return failure('DISCOVERY_TOO_LARGE');
    let payload;
    try {
      payload = JSON.parse(response.text);
    } catch {
      return failure("DISCOVERY_MALFORMED");
    }
    const rows = Array.isArray(payload?.data)
      ? payload.data
      : Array.isArray(payload?.models)
        ? payload.models
        : Array.isArray(payload)
          ? payload
          : null;
    if (!rows) {
      return failure("DISCOVERY_MALFORMED");
    }
    for (const row of rows) {
      const id = typeof row === "string" ? row : typeof row?.id === "string" ? row.id : null;
      if (!id || !id.trim() || id.trim().startsWith('!') || id.length > 200 || /[\x00-\x1f\x7f]/.test(id)) return failure('DISCOVERY_MALFORMED');
      const modelId = id.trim();
      if (seen.has(modelId)) continue;
      seen.add(modelId);
      const name =
        typeof row?.name === 'string' && row.name.trim() && row.name.length <= 200 && !/[\x00-\x1f\x7f]/.test(row.name)
          ? row.name.trim()
          : undefined;
      if (models.length === DISCOVERY_MAX_MODELS) return failure('DISCOVERY_TRUNCATED');
      models.push({ id: modelId, ...(name ? { name } : {}), ...listedCapabilities(row) });
    }
    if ((payload.has_more !== undefined && typeof payload.has_more !== 'boolean') || payload.next_page_token || payload.next || payload.next_cursor) return failure('DISCOVERY_PAGINATION');
    const more = payload?.has_more === true;
    const lastId =
      typeof payload?.last_id === "string" && payload.last_id ? payload.last_id : null;
    if (!more) {
      exhausted = true;
      break;
    }
    if (models.length === DISCOVERY_MAX_MODELS) return failure('DISCOVERY_TRUNCATED');
    if (!lastId || lastId.length > 512 || cursors.has(lastId)) return failure('DISCOVERY_PAGINATION');
    cursors.add(lastId);
    // Cursor pagination stays on the originally authorized origin: the URL is
    // derived from listUrl, only the opaque cursor changes.
    after = lastId;
  }
  return exhausted ? { status: 'succeeded', complete: true, models } : failure('DISCOVERY_PAGINATION');
}

async function sha256File(filePath) {
  return await new Promise((resolve, reject) => {
    const hash = createHash("sha256");
    const stream = createReadStream(filePath);
    stream.on("data", (chunk) => hash.update(chunk));
    stream.on("end", () => resolve(hash.digest("hex")));
    stream.on("error", reject);
  });
}

/** dataURL string | {type:'image',mimeType,data} | {mimeType,dataBase64|data} | {mimeType,path} */
async function normalizeImages(images) {
  if (!images) {
    return [];
  }
  if (!Array.isArray(images)) {
    throw Object.assign(new Error("images must be an array"), { code: "PI_INVALID_PARAMS" });
  }
  const attachments = [];
  for (const image of images) {
    if (typeof image === "string") {
      const match = /^data:([^;,]+);base64,(.*)$/s.exec(image.trim());
      if (!match) {
        throw Object.assign(
          new Error("image strings must be data URLs (data:<mime>;base64,<data>)"),
          { code: "PI_INVALID_PARAMS" },
        );
      }
      attachments.push({ kind: "image", mimeType: match[1], data: match[2] });
      continue;
    }
    if (!image || typeof image !== "object") {
      throw Object.assign(new Error("invalid image attachment"), { code: "PI_INVALID_PARAMS" });
    }
    if (typeof image.mimeType === "string" && typeof image.dataBase64 === "string") {
      attachments.push({ kind: "image", mimeType: image.mimeType, data: image.dataBase64 });
      continue;
    }
    if (typeof image.mimeType === "string" && typeof image.data === "string") {
      attachments.push({ kind: "image", mimeType: image.mimeType, data: image.data });
      continue;
    }
    if (typeof image.path === "string") {
      const buffer = await readFile(image.path);
      attachments.push({
        kind: "image",
        mimeType: image.mimeType ?? "image/png",
        data: buffer.toString("base64"),
      });
      continue;
    }
    throw Object.assign(new Error("invalid image attachment"), { code: "PI_INVALID_PARAMS" });
  }
  return attachments;
}
// Plain JSON copy for delivery records: no live counters, no user text.
function toJsonShallow(record) {
  return JSON.parse(JSON.stringify(record));
}

function runContextExtension({ getTurn, instructions, isRunActive, persistRunEntries }) {
  return {
    name: "nozeli-owner-run-context",
    hidden: true,
    factory: (pi) => {
      pi.on("before_agent_start", async (event) => {
        // Stable role rules only. Variable host facts never ride the system
        // prompt; they are data in the per-request projection below.
        const turn = getTurn();
        // Legacy result.systemPrompt bypasses Pi's complete prompt composer,
        // including its native skills catalog. Replace only the preamble.
        if(instructions!==undefined)event.systemPromptOptions.customPrompt=instructions;
        const result = {};
        const materialsMessage = turn?.materialsMessage;
        if (materialsMessage) {
          // Exactly one materials message per explicit send transaction: the
          // slot is consumed here so agent retries never duplicate it.
          turn.materialsMessage = null;
          result.message = materialsMessage;
        }
        return Object.keys(result).length > 0 ? result : undefined;
      });
      pi.on("context", async (event) => {
        const turn = getTurn();
        // The native context hook is awaited after journal append and before
        // provider dispatch. Publish fsync-backed entry identities while the
        // original request/job binding is still live, not only after the run.
        if (turn && !turn.settled) await persistRunEntries();
        if (!turn || turn !== getTurn() || turn.settled || !isRunActive()) return undefined;
        const { importedSkill, projection } = turn;
        if (!importedSkill && !projection) return undefined;
        const messages = [...event.messages];
        if (projection) {
          projection.llmCalls += 1;
          messages.push({ role: 'user', content: [{ type: 'text', text: projection.envelopeText }], timestamp: Date.now() });
        }
        if (importedSkill) {
          messages.push({ role: 'user', content: [{ type: 'text', text: importedSkill.envelopeText }], timestamp: Date.now() });
        }
        return { messages };
      });
    },
  };
}

function countStats(entries) {
  const stats = {
    userMessages: 0,
    assistantMessages: 0,
    toolResults: 0,
    totalEntries: entries.length,
  };
  for (const entry of entries) {
    if (entry?.type !== "message") {
      continue;
    }
    const role = entry.message?.role;
    if (role === "user") stats.userMessages += 1;
    else if (role === "assistant") stats.assistantMessages += 1;
    else if (role === "toolResult") stats.toolResults += 1;
  }
  return stats;
}

export class OwnerRuntime {
  constructor({ send }) {
    // Sanitized provider HTTP observation is process-wide in the owner: one
    // bounded ring, installed before any provider transport can run.
    installProviderHttpObserver();
    this.activityState = createActivityState();
    const transportSend = send;
    this.send = frame => transportSend(this.activityState.observe(frame));
    send = this.send;
    this.facts = createFactChannel({ send });
    // These operations are already owner-local; their protected lifetime includes
    // preparation and flush, not just the native run's agent_end notification.
    for (const method of ['start', 'prompt', 'recover', 'model', 'reload', 'compact', 'flush']) {
      const execute = this[method].bind(this);
      this[method] = async (...args) => {
        this.activityState.begin(method);
        this.send({event:'activity'});
        let failure;
        try { return await execute(...args); }
        catch (error) { failure = error; throw error; }
        finally { this.activityState.end(method, failure); this.send({event:'activity'}); }
      };
    }
    this.tools = createHostToolBridge({ send, beforeRequest:()=>this.flushReadEvidence(), onHostControl: (reason = {}) => {
      const turn = this.promptInFlight;
      if (!turn || turn.settled) return;
      if (reason.error) turn.hostToolError = reason.error;
      else if (reason.cancelled) turn.cancelRequested = true;
      else turn.hostControl = true;
      // abort() synchronously fences the native loop before awaiting idle.
      // Never await it inside the executing tool: that would wait on itself.
      const stopping = this.nativeRuntime.session.abort();
      void stopping.catch(error => this.facts.failTurn(error?.message ?? String(error)));
    } });
    const sendInteraction=frame=>{if(frame.event==='interaction')this.flushReadEvidence();send(frame);};
    this.interactions = createInteractionBridge({ send:sendInteraction });
    this.questions = createNativeQuestionBridge({ send:sendInteraction });
    this.storage = createMemoryCatalogStorage();
    this.driver = null;
    this.sessionRef = null;
    this.cwd = null;
    this.agentDir = null;
    this.snapshot = null;
    this.promptInFlight = null;
    this.unsubscribeDriver = null;
    this.sessionConfig = { definitions: [], nativeTools: undefined, instructions: undefined };
    this.ordinaryCatalog = null;
    this.catalogUnsafe = false;
    this.catalogCompacting = false;
    this.contextBudget = { ...CONTEXT_BUDGET_DEFAULTS };
    // Delivery ledger: one record per explicit requestId. The record IS the
    // duplicate guard — same identity is never resent, while the same text
    // under a new identity is a fresh explicit input, never content-deduped.
    this.deliveryRecords = new Map();
    this.compactionCount = 0;
    this.lastCompactionEntryId = null;
    this.generationHostTextBytes = 0;
    this.journalEntries = new Map();
    this.nativeRuntime = null;
    this.authAbort = null;
    this.authProvider = null;
  }

  async ensureInitialized({ home, agentDir, cwd } = {}) {
    const resolvedAgentDir =
      agentDir ??
      process.env.PI_CODING_AGENT_DIR ??
      (home ? path.resolve(home, "config") : undefined) ??
      (process.env.NOZELI_PI_OWNER_HOME
        ? path.resolve(process.env.NOZELI_PI_OWNER_HOME, "config")
        : undefined);
    if (!resolvedAgentDir) {
      throw Object.assign(
        new Error("agentDir is required (params.agentDir, params.home, PI_CODING_AGENT_DIR, or NOZELI_PI_OWNER_HOME)"),
        { code: "PI_INVALID_PARAMS" },
      );
    }
    process.env.PI_CODING_AGENT_DIR ??= path.resolve(resolvedAgentDir);
    this.agentDir ??= path.resolve(resolvedAgentDir);
    await mkdir(this.agentDir, { recursive: true });
    const vendor = await loadVendor();
    if (!this.driver) {
      this.settingsIO = await createOwnerSettingsIO({agentDir:this.agentDir});
      this.modelAuthIO = await createOwnerModelAuthIO({agentDir:this.agentDir,beforeProviderRequest:()=>this.flushReadEvidence()});
      this.createModelRuntime = options => this.modelAuthIO
        ? this.modelAuthIO.createModelRuntime(options)
        : createCatalogRuntime(this.agentDir, options);
      this.roleSkillIO = await createOwnerRoleSkillIO({agentDir:this.agentDir});
      this.journalStorage=await createOwnerJournalStorage({agentDir:this.agentDir});
      const runtimeImpl = async (options) => {
        const config = this.sessionConfig;
        const merged = { ...options };
        // An application admin conversation keeps native storage separate from
        // the shared credential/settings directory. Preserve the SDK manager
        // on resume; only replace the driver's new-session default manager.
        if(this.creatingAdminSession)merged.sessionManager=vendor.SessionManager.create(this.cwd,this.adminSessionDir,undefined,this.journalStorage);
        merged.modelRuntime ??= await this.createModelRuntime({refreshOnCreate:true, signal:options.modelRuntimeSignal});
        // Pi normally falls back to another authenticated provider when the
        // journal's model disappears. In particular a rotated credential can
        // invalidate the only discovered ID; never resume on a different ID.
        if (!merged.resolveInitialModel && !merged.model && merged.sessionManager) {
          const branch = merged.sessionManager.getBranch();
          if (branch.length) merged.resolveInitialModel = runtime => {
            // Use Pi's distinction between a virtual selection and the
            // physical provider recorded on its assistant response.
            const saved = vendor.getBranchSelection(branch, (provider, id) => runtime.getModel(provider, id));
            if (!saved) return undefined;
            const model = runtime.getModel(saved.provider, saved.modelId);
            if (!model || !runtime.hasConfiguredAuth(saved.provider)) {
              // The host still applies and verifies the saved Work preference
              // through the normal model RPC before any prompt is admitted.
              const selected = config.resumeSelection;
              if (selected && runtime.hasConfiguredAuth(selected.provider)) {
                const replacement = runtime.getModel(selected.provider, selected.modelId);
                if (replacement) return replacement;
              }
              throw Object.assign(Error('Saved model is no longer available; refresh the source or select a model'), {code:'PI_NO_MODEL'});
            }
            return model;
          };
        }
        const settings=options.settingsManager??this.settingsIO?.createSettingsManager(options.cwd??this.cwd);
        if(config.resources)merged.settingsManager=roleResourceSettings(settings,options.cwd??this.cwd,this.agentDir);
        else if(settings)merged.settingsManager=settings;
        // Windows owner environments are fixed, so the SDK's ambient bash
        // discovery cannot run in the worker: pin the host-verified shell when
        // present, and keep the tool explicit about the missing device
        // prerequisite otherwise. Sessions that do not expose bash (nativeTools
        // 'none' or a list without it) stay untouched.
        const definitions = [...config.definitions];
        const workerShell = pinnedWorkerShell();
        if (workerShell || process.platform === "win32") {
          const exposesBash = config.nativeTools === undefined
            || (Array.isArray(config.nativeTools) && config.nativeTools.includes("bash"));
          if (exposesBash) {
            definitions.push(createWorkerBashToolDefinition({ cwd: options.cwd ?? this.cwd, shell: workerShell }));
          }
        }
        if (!config.resources && definitions.length > 0) {
          merged.customTools = [...(options.customTools ?? []), ...definitions];
        }
        if (config.resources) {
          // An SDK allowlist also filters runtime registration. The trusted
          // role's exact catalog below owns activation instead.
          delete merged.tools;
        } else if (config.nativeTools === "none") {
          merged.tools = [];
        } else if (Array.isArray(config.nativeTools)) {
          merged.tools = [
            ...new Set([...config.nativeTools, ...config.definitions.map((tool) => tool.name)]),
          ];
        }
        // Always registered: the extension owns materials delivery and the
        // ephemeral per-request projection even without role instructions.
        // The system prompt carries ONLY the stable role rules; there is no
        // per-turn taskAnchor and no variable host text in system authority.
        merged.resourceLoaderOptions = {
          ...(options.resourceLoaderOptions ?? {}),
          ...config.resources?.options,
          extensionFactories: [
            ...(options.resourceLoaderOptions?.extensionFactories ?? []),
            ...(config.resources?[nativeRoleExtension({cwd:this.cwd,resources:config.resources,definitions,getTurn:()=>this.promptInFlight,onApi:(api,read)=>{this.roleApi=api;this.roleRead=read;}})]:[]),
            runContextExtension({
              getTurn: () => this.promptInFlight,
              persistRunEntries: () => this.flush(),
              instructions: config.instructions,
              // Native compaction model calls (auto/manual/overflow) are Pi's
              // own summarization, never a host projection carrier.
              isRunActive: () => this.facts.isRunActive() && !this.facts.isCompacting(),
            }),
          ],
        };
        const runtime = await vendor.createAgentSessionRuntimeWithNpmFallback(merged);
        if (config.resources) {
          const {session} = runtime;
          const nativeNames = config.nativeTools === 'none' || merged.noTools ? [] : config.nativeTools ?? session.settingsManager.getDefaultTools() ?? ['read','bash','edit','write'];
          const configured = [...nativeNames.filter(name => !definitions.some(tool => tool.name === name))
            .map(name => session.getToolDefinition(name)), ...definitions];
          if (configured.some(tool => !tool)) throw catalogError();
          const ordinary = toolCatalog(configured);
          if (this.ordinaryCatalog && this.ordinaryCatalog.digest !== ordinary.digest) throw catalogError();
          this.ordinaryCatalog ??= ordinary;
          const readOnly = toolCatalog(configured.filter(tool => READ_ONLY_INTAKE_TOOLS.has(tool.name)));
          if (this.readOnlyIntakeCatalog && this.readOnlyIntakeCatalog.digest !== readOnly.digest) throw catalogError();
          this.readOnlyIntakeCatalog ??= readOnly;
          installCatalog(session, this.ordinaryCatalog);
          guardProviderStream(session, {
            currentTurn: () => this.promptInFlight,
            canSummarize: () => !this.catalogUnsafe && (this.catalogCompacting || this.facts.isCompacting()),
            observe: (turn, purpose, api, wire) => {
              this.catalogFact(turn, 'outbound-verified', {
                purpose, api, tools: wire.tools, schemaDigest: wire.digest,
              });
              if (purpose === 'inference') turn.onImportedSkillVerified?.();
            },
          });
        }
        this.nativeRuntime = runtime;
        return runtime;
      };
      const builtinExtensions = [nozeliZaiCodingPlanExtension()];
      this.driver = vendor.createPiSdkDriver({
        agentDir: this.agentDir,
        ...(this.journalStorage?{createSessionManager:request=>{
          const SessionManager=vendor.SessionManager;
          if(request.kind==='open')return SessionManager.open(request.sessionFile,request.sessionDir,request.cwd,this.journalStorage);
          if(request.kind==='fork')return SessionManager.forkFrom(request.sessionFile,request.cwd,request.sessionDir,undefined,this.journalStorage);
          return SessionManager.create(request.cwd,request.sessionDir,undefined,this.journalStorage);
        }}:{}),
        createModelRuntime: this.createModelRuntime,
        ...(this.modelAuthIO?{modelConfigStorage:{read:()=>this.modelAuthIO.readModels(),update:fn=>this.modelAuthIO.updateModels(fn)}}:{}),
        catalogStorage: this.storage,
        createAgentSessionRuntimeImpl: runtimeImpl,
        // The ZCode browser sign-in rides the same builtin-extension path for
        // settings snapshots AND live sessions, so a stored credential
        // resolves for real requests, not only in the settings UI.
        builtinExtensions,
        createRuntimeResources: (cwd,agentDir) => ownerRuntimeResources(cwd,agentDir,builtinExtensions,this.settingsIO),
        onNativeSessionEvent: (ref, event) => this.facts.onNativeSessionEvent(ref, event),
        openUrl: (url) =>
          this.send({ event: "native", eventData: { type: "openUrl", url } }),
      });
    }
    if (cwd) {
      this.cwd ??= path.resolve(cwd);
    }
  }

  catalogFact(turn, phase, evidence = {}) {
    // Do not use the general delivery helper: it can inject raw host ids.
    if (phase === 'outbound-verified' && turn && (turn.catalogObservations = (turn.catalogObservations ?? 0) + 1) > 64) return;
    this.send({event:'native', eventData:{type:'nozeliToolCatalog', phase,
      projectInstanceId:turn?.projectInstanceId ?? this.projectInstanceId ?? null,
      requestId:opaqueId(turn?.requestId), jobId:opaqueId(turn?.jobId), attemptId:opaqueId(turn?.turnId),
      mode:turn?.restricted?.mode ?? (turn?.readOnlyIntake ? 'read-only' : 'ordinary'), ...evidence,
    }});
  }

  installOrdinaryCatalog(turn) {
    for (const definition of turn?.overriddenTools ?? []) this.roleApi.registerTool(definition);
    installCatalog(this.nativeRuntime.session, this.ordinaryCatalog);
  }

  restoreCatalog(turn, deliveryPhase) {
    if (!this.ordinaryCatalog) return;
    if (!turn.settled) {
      this.catalogUnsafe = true;
      return;
    }
    try {
      if (this.nativeRuntime.session.isStreaming) throw catalogError('PI_TOOL_CATALOG_UNSAFE');
      this.installOrdinaryCatalog(turn);
    }
    catch {
      this.catalogUnsafe = true;
      throw Object.assign(catalogError('PI_TOOL_CATALOG_UNSAFE'), {deliveryPhase});
    }
  }

  onDriverEvent(event) {
    if (
      event?.type === "sessionOpened" ||
      event?.type === "sessionUpdated" ||
      event?.type === "runCompleted"
    ) {
      if (event.snapshot) {
        this.snapshot = event.snapshot;
      }
    } else if (event?.type === "runFailed") {
      this.facts.failTurn(event.error?.message ?? "run failed");
    }
  }

  // Stable compaction epoch identity: changes ONLY when a confirmed native
  // compaction entry appears in the journal (auto, manual or overflow all
  // land there). Delivery records outlive an epoch change; only visibility
  // claims keyed on older epochs are invalidated.
  contextEpoch() {
    return `compaction:${this.compactionCount}:${this.lastCompactionEntryId ?? "root"}`;
  }

  // The effective selection is read from the LIVE native session model (the
  // actual SDK authority — Runtime.session.model), falling back to the
  // snapshot config only while no native session exists. api/baseUrl expose
  // the real inference transport identity (origin+path, credential-free) so
  // the host can reconcile a fault's endpoint against the model that owns it.
  effectiveNow() {
    const config = this.snapshot?.config ?? {};
    const session = this.nativeRuntime?.session;
    const provider = session?.model?.provider ?? config.provider;
    const modelId = session?.model?.id ?? config.modelId;
    const effort = session?.thinkingLevel ?? config.thinkingLevel ?? null;
    const authority = nativeModelAuthority(this.nativeRuntime);
    return {
      ...(provider && modelId
        ? { model: `${provider}/${modelId}`, provider, modelId }
        : {}),
      ...(effort ? { effort } : {}),
      ...(authority?.api ? { api: authority.api } : {}),
      ...(authority?.baseUrl ? { baseUrl: authority.baseUrl } : {}),
    };
  }

  // Exact inference endpoint the native session's model would hit right now,
  // or null when the live model carries no resolvable baseUrl/api.
  nativeInferenceEndpoint() {
    return inferenceEndpointOf(nativeModelAuthority(this.nativeRuntime));
  }

  async applyProviderConfig({ cwd, model }) {
    if (!model?.provider) {
      return;
    }
    const workspace = workspaceRefFor(cwd ?? this.cwd ?? process.cwd());
    const runtimeSupervisor = this.driver.runtimeSupervisor;
    if (model.baseUrl) {
      if (!model.modelId) {
        throw Object.assign(
          new Error("modelId is required together with baseUrl"),
          { code: "PI_INVALID_PARAMS" },
        );
      }
      try {
        await runtimeSupervisor.setCustomProvider(workspace, {
          providerId: model.provider,
          baseUrl: model.baseUrl,
          ...(model.apiKey ? { apiKey: model.apiKey } : {}),
          ...(model.api ? { api: model.api } : {}),
          models: [
            {
              id: model.modelId,
              ...(model.contextWindow ? { contextWindow: model.contextWindow } : {}),
            },
          ],
        });
      } catch (error) {
        throw mapError(error, "PI_PROVIDER_CONFLICT");
      }
    } else if (model.apiKey) {
      try {
        await runtimeSupervisor.setProviderApiKey(workspace, model.provider, model.apiKey);
      } catch (error) {
        throw mapError(error, "PI_AUTH_UNSUPPORTED");
      }
    }
  }

  async start(params) {
    await this.ensureInitialized(params);
    if(params.role==='admin'){
      const home=typeof params.home==='string'?path.resolve(params.home):null;
      // Windows journals live under the pinned agent directory; other
      // platforms retain the existing private admin sessions layout.
      const sessionDirectory=process.platform==='win32'?path.join(home??'','config','sessions'):path.join(home??'','sessions');
      if(!home||typeof params.sessionDir!=='string'||path.resolve(params.sessionDir)!==sessionDirectory)throw Object.assign(new Error('Admin requires its exact private native session directory'),{code:'PI_SESSION_SCOPE'});
      this.adminSessionDir=path.resolve(params.sessionDir);
      // Under native custody the pinned journal directory creation itself
      // provisions the private DACL; a plain mkdir here would break it.
      const prepared=await prepareJournalDirectory(this.cwd,this.agentDir,this.adminSessionDir);
      this.journalDirectory??=prepared;
      if(!prepared)await mkdir(this.adminSessionDir,{recursive:true,mode:0o700});
    }else if(params.sessionDir!==undefined)throw Object.assign(new Error('Explicit session directory is restricted to the application admin role'),{code:'PI_SESSION_SCOPE'});
    else this.adminSessionDir=null;
    if (this.sessionRef) {
      throw Object.assign(new Error("owner already holds a session"), {
        code: "PI_OWNER_EXISTS",
      });
    }
    if (typeof params?.cwd !== "string" || !params.cwd) {
      throw Object.assign(new Error("cwd is required"), { code: "PI_INVALID_PARAMS" });
    }
    this.cwd = path.resolve(params.cwd);
    this.journalDirectory ??= await prepareJournalDirectory(this.cwd,this.agentDir);
    const { SessionManager } = await loadVendor();

    const model = parseModelSelector(params.model ?? null);
    await this.applyProviderConfig({ cwd: this.cwd, model });

    this.sessionConfig = {
      resumeSelection: params.role === 'worker' && params.sessionId && typeof params.resumeSelection === 'string'
        ? parseModelSelector(params.resumeSelection) : null,
      definitions: [
        ...this.tools.definitionsFor(normalizeHostTools(params.tools ?? [])),
        ...(params.nativeTools === 'none' || Array.isArray(params.nativeTools) && !params.nativeTools.includes('ask') ? [] : this.questions.definitions()),
      ],
      nativeTools:
        params.nativeTools === "none"
          ? "none"
          : Array.isArray(params.nativeTools)
            ? params.nativeTools.filter(
                (name, index, all) =>
                  typeof name === "string" && name && all.indexOf(name) === index,
              )
            : undefined,
      instructions: typeof params.instructions === "string" ? params.instructions : undefined,
      role: params.role,
      resources: params.role ? await trustedRoleResources(params.role,params.roleSkillCatalog,params.rolePackageRoot,this.roleSkillIO) : null,
    };
    this.projectInstanceId = opaqueId(params.projectInstanceId);
    this.contextBudget = parseContextBudget(params?.budget);

    let sessionFile = null;
    let sessionId = null;
    let resume = false;
    let probeEntries = null;
    if (typeof params.sessionFile === "string" && params.sessionFile) {
      sessionFile = path.resolve(params.sessionFile);
      if(this.adminSessionDir&&path.dirname(sessionFile)!==this.adminSessionDir)throw Object.assign(new Error('Admin resume file is outside its private native session directory'),{code:'PI_SESSION_SCOPE'});
      if (!existsSync(sessionFile)) {
        throw Object.assign(new Error(`session file not found: ${sessionFile}`), {
          code: "PI_SESSION_FILE_NOT_FOUND",
        });
      }
    } else if (typeof params.sessionId === "string" && params.sessionId) {
      sessionFile = SessionManager.findById(this.cwd, params.sessionId,this.adminSessionDir) ?? null;
      if (!sessionFile) {
        throw Object.assign(
          new Error(`session ${params.sessionId} not found under ${this.agentDir}`),
          { code: "PI_SESSION_FILE_NOT_FOUND" },
        );
      }
    }
    const workspace = workspaceRefFor(this.cwd);
    let snapshot;
    if (sessionFile) {
      const probe = SessionManager.open(sessionFile,undefined,this.cwd,this.journalStorage??undefined);
      sessionId = probe.getSessionId();
      if (params.sessionId && sessionId !== params.sessionId) {
        throw Object.assign(
          new Error(
            `session identity mismatch: file holds ${sessionId}, requested ${params.sessionId}`,
          ),
          { code: "PI_SESSION_IDENTITY" },
        );
      }
      resume = true;
      await seedResumeSession(this.storage, {
        workspaceId: workspace.workspaceId,
        cwd: this.cwd,
        sessionId,
        sessionFile,
      });
      snapshot = await this.driver.openSession({ workspaceId: workspace.workspaceId, sessionId });
      probeEntries = probe.getEntries();
    } else {
      this.creatingAdminSession=!!this.adminSessionDir;
      try{
      snapshot = await this.driver.createSession(workspace, {
        title: typeof params.role === "string" && params.role ? params.role : "nozeli",
        ...(model?.provider && model?.modelId
          ? { initialModel: { provider: model.provider, modelId: model.modelId } }
          : {}),
        ...(params.effort ? { initialThinkingLevel: params.effort } : {}),
      });
      }finally{this.creatingAdminSession=false;}
      sessionId = snapshot.ref.sessionId;
    }

    this.sessionRef = { workspaceId: workspace.workspaceId, sessionId };
    this.snapshot = snapshot;
    this.facts.setSessionId(sessionId);
    this.activityState.setSessionId(sessionId);
    this.unsubscribeDriver?.();
    this.unsubscribeDriver = this.driver.subscribe(this.sessionRef, (event) =>
      this.onDriverEvent(event),
    );

    const resolvedSessionFile =
      (await this.driver.getSessionFilePath(this.sessionRef)) ?? sessionFile ?? undefined;
    const entries = resume ? (probeEntries ?? []) : [];
    const hasPrompted = entries.some(
      (entry) => entry?.type === "message" && entry.message?.role === "user",
    );
    const config = snapshot.config ?? {};
    const effort = this.effectiveNow().effort ?? null;
    const journalSnapshot = await this.flush();
    return {
      sessionId,
      ...(params.metadataEvidence?{metadataEvidence:params.metadataEvidence}:{}),
      ...(process.platform === 'win32' ? {journalSnapshot} : {}),
      sessionFile: resolvedSessionFile,
      resume,
      model:
        config.provider && config.modelId
          ? { provider: config.provider, modelId: config.modelId }
          : null,
      effort,
      effective: this.effectiveNow(),
      hasPrompted,
      // Context-cutover surface: byte ceilings (calibratable, not token
      // estimates) and the compaction epoch identity the host keys
      // generation budgets on. Stable from session start, before any
      // compaction fact exists.
      contextDelivery: { budget: { ...this.contextBudget }, contextEpoch: this.contextEpoch() },
      ...(resume ? { entries } : {}),
    };
  }

  async inspectRecovery(params = {}) {
    if (!this.sessionRef || this.promptInFlight) throw Object.assign(new Error('Recovery requires an idle native session'), {code:'PI_RECOVERY_BUSY'});
    for (const key of ['sessionId', 'requestId', 'jobId', 'userEntryId']) {
      if (typeof params[key] !== 'string' || !params[key]) throw Object.assign(new Error(`Recovery requires ${key}`), {code:'PI_RECOVERY_IDENTITY'});
    }
    if (params.sessionId !== this.sessionRef.sessionId) throw Object.assign(new Error('Recovery session mismatch'), {code:'PI_RECOVERY_IDENTITY'});
    const {manager,snapshot} = await this.readJournalSnapshot({project:true});
    const file = snapshot.sessionFile;
    const leafId = manager.getLeafId();
    if (manager.getSessionId() !== params.sessionId || params.expectedLeafId && params.expectedLeafId !== leafId || this.nativeRuntime.session.sessionManager.getLeafId() !== leafId) throw Object.assign(new Error('Recovery journal leaf changed'), {code:'PI_RECOVERY_STALE_LEAF'});
    const branch = manager.getBranch();
    const index = branch.findIndex(entry => entry.id === params.userEntryId && entry.type === 'message' && entry.message?.role === 'user');
    if (index < 0 || branch.slice(index + 1).some(entry => entry.type === 'message' && entry.message?.role === 'user')) throw Object.assign(new Error('Recovery user entry is not the current request'), {code:'PI_RECOVERY_IDENTITY'});
    const messages = branch.slice(index).filter(entry => entry.type === 'message').map(entry => entry.message);
    const calls = new Map();
    const settledToolCalls = [];
    for (const message of messages) {
      if (message.role === 'assistant') for (const block of message.content ?? []) if (block.type === 'toolCall') calls.set(block.id, {callId:block.id,tool:block.name});
      if (message.role === 'toolResult') {
        if (!calls.has(message.toolCallId)) throw Object.assign(new Error('Unbound tool result'), {code:'PI_RECOVERY_IDENTITY'});
        settledToolCalls.push(calls.get(message.toolCallId));calls.delete(message.toolCallId);
      }
    }
    const pendingToolCalls = [...calls.values()];
    const tail = messages.at(-1);
    const completed = tail?.role === 'assistant' && ['stop', 'length'].includes(tail.stopReason);
    const resumable = tail?.role === 'user' || tail?.role === 'toolResult' || tail?.role === 'assistant' && tail.stopReason === 'aborted';
    const intentFile = `${file}.recovery-${createHash('sha256').update(String(leafId)).digest('hex')}.json`;
    const fenced = await hasRecoveryIntent(intentFile);
    return {sessionId:params.sessionId,requestId:params.requestId,jobId:params.jobId,userEntryId:params.userEntryId,leafId,
      state:pendingToolCalls.length || fenced || !completed && !resumable ? 'needs-reconciliation' : completed ? 'completed' : 'resumable',
      reason:pendingToolCalls.length ? 'pending-tool-effect-unknown' : fenced ? 'recovery-intent-already-dispatched' : !completed && !resumable ? 'unsupported-journal-tail' : null,
      pendingToolCalls,settledToolCalls,userEntryCount:branch.filter(entry => entry.type === 'message' && entry.message?.role === 'user').length};
  }

  async recover(params = {}) {
    if (this.catalogUnsafe) throw catalogError('PI_TOOL_CATALOG_UNSAFE');
    if (params.job?.type === 'intake' || params.job?.context?.restrictedMode) {
      throw Object.assign(Error('Historical intake or restricted job requires reconciliation; it cannot continue natively'), {code:'PI_RECOVERY_RECONCILIATION'});
    }
    if (!params.expectedLeafId || !params.recoveryAttemptId || params.job?.id !== params.jobId) throw Object.assign(new Error('Recovery requires exact leaf, attempt and durable job'), {code:'PI_RECOVERY_IDENTITY'});
    const inspection = await this.inspectRecovery(params);
    if (inspection.state === 'needs-reconciliation') throw Object.assign(new Error(inspection.reason), {code:'PI_RECOVERY_RECONCILIATION'});
    const recovery = {...inspection,recoveryAttemptId:params.recoveryAttemptId,nativeAdmitted:false};
    if (inspection.state === 'completed') {
      const branch = this.nativeRuntime.session.sessionManager.getBranch();
      const message = branch.filter(entry => entry.type === 'message').at(-1)?.message;
      return {text:(message?.content ?? []).filter(block => block.type === 'text').map(block => block.text).join(''),completion:'provider-completed',recovery,entries:[],settlement:{observed:true,persisted:true},effective:this.effectiveNow(),contextEpoch:this.contextEpoch()};
    }
    if (params.importedSkill !== undefined || params.job?.context?.importedSkill != null ||
        this.deliveryRecords.get(params.requestId)?.importedSkill) {
      throw Object.assign(Error('An imported-skill turn requires reconciliation; it cannot continue natively'), {code:'PI_RECOVERY_RECONCILIATION'});
    }
    const file = await this.resolvedSessionFile();
    const intentFile = `${file}.recovery-${createHash('sha256').update(String(inspection.leafId)).digest('hex')}.json`;
    await publishRecoveryIntent(intentFile,recovery);
    // This intent deliberately remains after errors/crashes: an uncertain model
    // dispatch cannot be replayed at the same leaf by another owner.
    const before = new Set(this.nativeRuntime.session.sessionManager.getEntries().map(entry => entry.id));
    const turn = {turnId:params.recoveryAttemptId,requestId:params.requestId,jobId:params.jobId,sessionId:params.sessionId,settled:false,aborted:false};
    if (this.promptInFlight || this.catalogCompacting) throw Object.assign(Error('Pi owner is busy'), {code:'PI_BUSY'});
    if (this.ordinaryCatalog) {
      installCatalog(this.nativeRuntime.session, this.ordinaryCatalog);
      turn.toolCatalog = this.ordinaryCatalog;
    }
    this.promptInFlight = turn;this.facts.beginTurn(turn);this.tools.setTurn(turn);this.questions.setTurn(turn);
    try {
      await runWithHttpCorrelation(turn.turnId, () => this.driver.continueSession(this.sessionRef, async () => {
        await this.flush();
        const preparedLeafId = this.nativeRuntime.session.sessionManager.getLeafId();
        if (preparedLeafId !== inspection.leafId) {
          const preparedIntent = `${file}.recovery-${createHash('sha256').update(String(preparedLeafId)).digest('hex')}.json`;
          await publishRecoveryIntent(preparedIntent,{...recovery,preparedLeafId});
        }
      }));
      if (!turn.settled) throw Object.assign(new Error('Native recovery settlement not observed'), {code:'PI_SETTLEMENT_UNKNOWN'});
      await this.flush();
      if (turn.catalogFailure) throw turn.catalogFailure;
      if (turn.hostToolError) throw Object.assign(new Error(turn.hostToolError.message), {code:'PI_HOST_TOOL_FAILED',failureOrigin:'host',...(typeof turn.hostToolError.code==='string'&&/^[A-Z][A-Z0-9_]{0,79}$/.test(turn.hostToolError.code)?{hostToolCode:turn.hostToolError.code}:{})});
      if (this.facts.state.turnErrorMessage && !turn.aborted) throw Object.assign(new Error(this.facts.state.turnErrorMessage), {code:'PI_PROVIDER_FAILED'});
      recovery.nativeAdmitted = this.facts.state.admitted === true;
      return {text:this.facts.state.lastAssistantText ?? '',completion:turn.hostControl?'host-control':turn.aborted?'aborted':'provider-completed',effective:this.effectiveNow(),contextEpoch:this.contextEpoch(),recovery,
        entries:this.nativeRuntime.session.sessionManager.getEntries().filter(entry => !before.has(entry.id)),settlement:{observed:true,persisted:true}};
    } finally {
      try { this.restoreCatalog(turn, 'unknown'); }
      finally { if (turn.settled) {this.promptInFlight=null;this.facts.endTurn();this.tools.setTurn(null);this.questions.setTurn(null);} }
    }
  }

  async prompt(params) {
    if (!this.sessionRef) {
      throw Object.assign(new Error("session not started"), { code: "PI_NOT_STARTED" });
    }
    const requestId = typeof params?.requestId === 'string' && params.requestId ? params.requestId : undefined;
    const assertNotDuplicate = () => {
      const prior = requestId && this.deliveryRecords.get(requestId);
      if (prior) throw Object.assign(Error('Request already reserved; reconcile its original delivery without replay'),
        { code: 'PI_DUPLICATE_REQUEST', deliveryPhase: prior.phase });
    };
    assertNotDuplicate();
    if (this.catalogUnsafe) throw Object.assign(catalogError('PI_TOOL_CATALOG_UNSAFE'), {definitiveNonDispatch:true, deliveryPhase:'not-submitted'});
    if (this.promptInFlight || this.catalogCompacting) {
      throw Object.assign(new Error('a prompt is already in flight'), { code: 'PI_BUSY' });
    }
    if (typeof params?.text !== 'string' || !params.text) {
      throw Object.assign(new Error('text is required'), { code: 'PI_INVALID_PARAMS' });
    }
    const turnId = randomUUID();
    const readOnlyIntake = params.job?.context?.routingMode === 'read-only';
    let importedSkill = null;
    if (params.importedSkill !== undefined) {
      if (!this.ordinaryCatalog || !['frontdesk', 'orchestrator', 'worker'].includes(this.sessionConfig.role) ||
          params.restrictedMode != null || params.job?.context?.restrictedMode != null || readOnlyIntake) {
        throw importedSkillError('PI_IMPORTED_SKILL_FORBIDDEN', 'Imported skills require an ordinary project role turn', true);
      }
      if (!requestId) throw importedSkillError('PI_IMPORTED_SKILL_INVALID', 'Imported skills require a requestId', true);
      importedSkill = normalizeImportedSkill(params.importedSkill, turnId);
    }
    const attachments = await normalizeImages(params.images);
    if (!this.sessionRef) throw Object.assign(Error('session not started'), {code:'PI_NOT_STARTED'});
    assertNotDuplicate();
    if (attachments.length && !this.nativeRuntime.session.model?.input?.includes('image')) {
      throw Object.assign(new Error('当前模型未声明支持图片，截图未发送。请在 AI 源为支持图片的模型添加 [image]，或切换支持图片的模型。'), {code:'PI_IMAGE_UNSUPPORTED'});
    }
    const restricted=restrictedPolicy(params.restrictedMode??params.job?.context?.restrictedMode,params);
    const supplied=restricted?validateRestrictedTools(restricted,normalizeHostTools(params.tools??[])):null;
    if (this.promptInFlight || this.catalogCompacting) throw Object.assign(Error('Pi owner is busy'), {code:'PI_BUSY'});
    const projection = normalizeProjection(params.projection, this.contextBudget.projectionMaxBytes);
    const materials = normalizeMaterials(params.materials, { requestId, jobId: params.job?.id });
    const textBytes = utf8Bytes(params.text);
    this.flushReadEvidence();
    const record = {
      requestId,
      jobId: params.job && typeof params.job.id !== "undefined" ? params.job.id : undefined,
      sessionId: this.sessionRef.sessionId,
      phase: "prepared",
      text: { bytes: textBytes, sha256: sha256Hex(params.text), entryId: null, verbatim: null },
      materials: materials ? materials.items.map(({ id, version, sha256, bytes }) => ({ id, version, sha256, bytes, entryId: null })) : [],
      projection: projection
        ? { bytes: projection.bytes, sha256: projection.sha256, llmCalls: 0, persisted: false }
        : null,
      ...(importedSkill ? { importedSkill: {
        id: importedSkill.id, version: importedSkill.version, digest: importedSkill.digest,
        bytes: importedSkill.bytes, persisted: false, outboundVerifiedCalls: 0,
      } } : {}),
      budget: null,
    };
    const budgetSnapshot = () => {
      record.budget = {
        runHostTextBytes: materials ? materials.totalBytes : 0,
        generationHostTextBytes: this.generationHostTextBytes + (materials ? materials.totalBytes : 0),
        projectionMaxBytes: this.contextBudget.projectionMaxBytes,
        runHostTextMaxBytes: this.contextBudget.runHostTextMaxBytes,
        generationHostTextMaxBytes: this.contextBudget.generationHostTextMaxBytes,
        contextEpoch: this.contextEpoch(),
      };
    };
    const emitDelivery = () => this.facts.delivery({ type: 'nozeliDelivery', ...toJsonShallow(record) });
    const turn = {
      turnId,
      requestId,
      jobId: record.jobId,
      projectInstanceId: this.projectInstanceId ?? opaqueId(params.projectInstanceId ?? params.job?.context?.projectInstanceId),
      restricted,readOnlyIntake,allowedTools:new Set(supplied?.map(tool=>tool.name)??[]),
      // The raw user text stays the ONLY user entry; materials ride one
      // journaled custom message, the projection never journals at all.
      rawText: params.text,
      materialsMessage: materials ? materials.message : null,
      projection,
      importedSkill,
      ...(importedSkill ? { onImportedSkillVerified: () => {
        if (++record.importedSkill.outboundVerifiedCalls === 1) emitDelivery();
      } } : {}),
      sessionId: this.sessionRef.sessionId,
      settled: false,
      aborted: false,
      notifySettled: null,
    };
    // Installation and verification precede both identity reservation and
    // submission. A refusal here is positive non-dispatch evidence.
    if (this.ordinaryCatalog || restricted || readOnlyIntake) {
      const session = this.nativeRuntime.session;
      try {
        const boundMode = params.job?.context?.restrictedMode;
        if (boundMode != null && boundMode !== restricted?.mode ||
            this.projectInstanceId && [params.projectInstanceId,params.job?.context?.projectInstanceId]
              .some(id => id != null && id !== this.projectInstanceId)) throw catalogError();
        if (readOnlyIntake && (restricted || params.job?.type !== 'intake' || this.sessionConfig.role !== 'orchestrator')) throw catalogError();
        if (session.isStreaming || this.catalogUnsafe) {
          this.catalogUnsafe = true;
          throw catalogError('PI_TOOL_CATALOG_UNSAFE');
        }
        if (restricted) {
          if (!this.roleApi || !this.ordinaryCatalog) throw catalogError();
          const definitions = this.tools.definitionsFor(supplied);
          const includeRead = !['frontdesk-memory','work-handoff','handoff-dispatch','handoff-worker'].includes(restricted.mode);
          turn.toolCatalog = toolCatalog(includeRead ? [this.roleRead, ...definitions] : definitions);
          // A host name (e.g. nozeli_maintenance) can deliberately have a
          // narrower, different schema in DEBUG. Restore the original DEF,
          // not just its name, after this turn is confirmed stopped.
          turn.overriddenTools = this.sessionConfig.definitions.filter(definition => turn.allowedTools.has(definition.name));
          for (const definition of definitions) this.roleApi.registerTool(definition);
        } else if (readOnlyIntake) {
          turn.toolCatalog = this.readOnlyIntakeCatalog;
          if (!turn.toolCatalog?.tools.some(tool => tool.name === 'nozeli_manage')) throw catalogError();
        } else {
          turn.toolCatalog = this.ordinaryCatalog;
          if (this.sessionConfig.role === 'orchestrator' && params.job?.type === 'intake' &&
              ['nozeli_dispatch','nozeli_manage'].some(name => !turn.toolCatalog.tools.some(tool => tool.name === name))) throw catalogError();
        }
        installCatalog(session, turn.toolCatalog);
      } catch {
        if (!this.catalogUnsafe && this.ordinaryCatalog) {
          try { this.installOrdinaryCatalog(turn); } catch { this.catalogUnsafe = true; }
        }
        this.catalogFact(turn, 'admission-rejected');
        throw Object.assign(catalogError(this.catalogUnsafe ? 'PI_TOOL_CATALOG_UNSAFE' : 'PI_TOOL_CATALOG_MISMATCH'),
          {definitiveNonDispatch:true, deliveryPhase:'not-submitted'});
      }
    }
    // Reserve before publishing any events. A duplicate (including a changed
    // skill selection) gets the original phase and can never send natively.
    if (requestId) this.deliveryRecords.set(requestId, toJsonShallow(record));
    this.facts.beginTurn(turn);
    this.tools.setTurn(turn);
    this.questions.setTurn(turn);
    const settlePromise = new Promise((resolve) => {
      turn.notifySettled = resolve;
    });
    this.promptInFlight = turn;
    const knownIds = new Set(this.journalEntries.keys());
    budgetSnapshot();
    emitDelivery();
    const verifyRecordedEntry = () => {
      // Journal barrier evidence: the exact native entries this turn created.
      // agent_start alone is admission, never persistence; only a persisted
      // user entry AND the exact materials envelope confirm delivery.
      let materialsEntry = null;
      for (const [id, encoded] of this.journalEntries) {
        if (knownIds.has(id)) continue;
        const entry = JSON.parse(encoded);
        if (entry.type === "message" && entry.message?.role === "user" && !record.text.entryId) {
          const content = entry.message.content;
          const joined = Array.isArray(content)
            ? content.filter((block) => block?.type === "text" && typeof block.text === "string").map((block) => block.text).join("")
            : typeof content === "string" ? content : "";
          // Fidelity of the persisted text vs the submitted raw text:
          //   exact      — byte-identical, verbatim proof;
          //   annotated  — raw text present as an exact prefix and Pi's OWN
          //                image-annotation lines follow (attachments were
          //                sent, so the annotation is expected); the prefix
          //                check is the separate proof the raw text persists;
          //   transformed— anything else: never confirm, the native entry
          //                does not prove the original text.
          const exact = joined === params.text;
          const annotated =
            !exact &&
            attachments.length > 0 &&
            joined.startsWith(`${params.text}\n\n`);
          record.text.entryId = id;
          record.text.verbatim = exact;
          record.text.fidelity = exact ? "exact" : annotated ? "annotated" : "transformed";
        } else if (
          entry.customType === "nozeli-materials" &&
          (requestId ? entry.details?.requestId === requestId : !entry.details?.requestId)
        ) {
          materialsEntry = { id, entry };
        }
      }
      if (materials) {
        // ALL materials of this transaction live in ONE custom entry: verify
        // the exact persisted envelope content and the journaled identity
        // list against what was prepared, then stamp every material with the
        // same native entry id. Any mismatch stays unconfirmed.
        const persistedText = Array.isArray(materialsEntry?.entry?.content)
          ? materialsEntry.entry.content
              .filter((block) => block?.type === "text" && typeof block.text === "string")
              .map((block) => block.text)
              .join("")
          : null;
        const identityMatches =
          Array.isArray(materialsEntry?.entry?.details?.materials) &&
          materialsEntry.entry.details.materials.length === materials.items.length &&
          materialsEntry.entry.details.materials.every(
            (row, index) =>
              row?.id === materials.items[index].id &&
              String(row?.version) === materials.items[index].version &&
              row?.sha256 === materials.items[index].sha256 &&
              row?.bytes === materials.items[index].bytes,
          );
        if (
          materialsEntry &&
          persistedText !== null &&
          persistedText === materials.message.content[0].text &&
          identityMatches
        ) {
          for (const item of record.materials) item.entryId = materialsEntry.id;
          record.materialsEntryVerified = true;
        }
      } else {
        record.materialsEntryVerified = true;
      }
    };
    const confirmRecordedEntry = () => {
      verifyRecordedEntry();
      // Confirmation requires the COMPLETE delivery: the raw user entry with
      // proven fidelity (exact, or annotated with the raw text proven as an
      // exact prefix), and — when materials were sent — the exactly-matching
      // envelope entry. Partial or text-transformed journals never reach
      // native-record-confirmed.
      if (
        !record.text.entryId ||
        (record.text.fidelity !== "exact" && record.text.fidelity !== "annotated") ||
        !record.materialsEntryVerified
      ) {
        markUnknown(record.text.fidelity === "transformed" ? "text-transformed" : "record-incomplete");
        return false;
      }
      record.projection = projection
        ? { ...record.projection, llmCalls: projection.llmCalls, persisted: false }
        : null;
      record.phase = "native-record-confirmed";
      // Snapshot first: budgetSnapshot() adds this turn's bytes to the
      // generation total, so persisting the counter after avoids double count.
      budgetSnapshot();
      this.generationHostTextBytes += materials ? materials.totalBytes : 0;
      // Per-owner memory only: the durable cold-replay guard is the HOST
      // job/collabAttempts ledger (owner processes are per-role and agentDir
      // is shared, so a cross-owner runtime file would race and leak
      // evidence across sessions — no runtime-side persistence here).
      if (requestId) this.deliveryRecords.set(requestId, toJsonShallow(record));
      emitDelivery();
      return true;
    };
    const markUnknown = (reason) => {
      record.phase = "unknown";
      record.unknownReason = reason;
      budgetSnapshot();
      if (requestId) this.deliveryRecords.set(requestId, toJsonShallow(record));
      emitDelivery();
    };
    // Windowed real-transport evidence for this turn: sanitized provider HTTP
    // observations captured by the owner-process fetch observer. Attribution
    // inputs are fixed BEFORE the native send: the opaque per-turn
    // correlation id (AsyncLocalStorage scope around the whole inference
    // request, so every fetch of the run — including the SDK's own bounded
    // auto-retry re-fetches — is tagged with it) and the exact inference
    // endpoint derived from the LIVE native session model. Rows that miss
    // either identity never become this turn's evidence.
    const observerStart = providerHttpObserverSeq();
    const turnHttp = () => providerHttpObservations({ sinceSeq: observerStart, max: 4 });
    const turnCorrelation = turn.turnId;
    const turnEndpoint = this.nativeInferenceEndpoint();
    try {
      try {
        // The whole native run — submission, streaming and any SDK-internal
        // bounded auto-retry — executes inside this turn's correlation scope,
        // so the observer tags exactly this turn's inference fetches.
        await runWithHttpCorrelation(turnCorrelation, () =>
          this.driver.sendUserMessage(this.sessionRef, {
            text: params.text,
            ...(attachments.length > 0 ? { attachments } : {}),
          }),
        );
        record.phase = "submitted";
        emitDelivery();
        if (!turn.settled) {
          await Promise.race([settlePromise, new Promise((resolve) => {
            const timer = setTimeout(resolve, 15000);timer.unref();
          })]);
        }
      } catch (error) {
        this.facts.failTurn(error?.message ?? String(error));
        // Submission failed observably, but the journal may still hold the
        // entry: verify instead of guessing, then report unknown if absent.
        await this.flush().catch(() => {});
        if (!confirmRecordedEntry()) markUnknown(error?.code ?? error?.message ?? "submit-failed");
        const mapped = turn.catalogFailure ?? mapError(error, "PI_PROMPT_FAILED");
        if (turn.catalogFailure) throw Object.assign(mapped, {deliveryPhase:record.phase});
        // Structured evidence for the host: real HTTP status from the thrown
        // SDK error (when present) plus the journaled failed-attempt fields.
        // The delivery phase tells the host whether this can ever be treated
        // as a definitive pre-admission rejection.
        attachProviderFailure(mapped, { phase: "pre-admission", rawError: error, factsState: this.facts.state, http: turnHttp(), deliveryPhase: record.phase, correlationId: turnCorrelation, endpoint: turnEndpoint });
        throw mapped;
      }
      if (!turn.settled) {
        markUnknown("settlement-not-observed");
        throw Object.assign(new Error('Pi run settlement was not observed; no automatic replay'), { code: 'PI_SETTLEMENT_UNKNOWN' });
      }
      const aborted = turn.aborted || turn.cancelRequested === true;
      // Every post-submission exit below (journal flush failure, incomplete
      // confirmation, host-tool/provider errors) must leave the reserved
      // identity fenced as unknown unless it was EXACTLY confirmed — an
      // unconfirmed outcome never reopens the same requestId for replay.
      let journalSnapshot;
      try {
        journalSnapshot = await this.flush();
        confirmRecordedEntry();
        if (turn.catalogFailure) throw Object.assign(turn.catalogFailure, {deliveryPhase:record.phase});
        if (importedSkill && !aborted && record.importedSkill.outboundVerifiedCalls === 0) {
          throw Object.assign(importedSkillError('PI_IMPORTED_SKILL_UNVERIFIED', 'No verified outbound payload carried the imported skill'),
            { deliveryPhase: record.phase });
        }
        if(turn.limitError)throw turn.limitError;
        if (turn.hostToolError) throw Object.assign(new Error(turn.hostToolError.message ?? String(turn.hostToolError)), {code:'PI_HOST_TOOL_FAILED',failureOrigin:'host',...(typeof turn.hostToolError.code==='string'&&/^[A-Z][A-Z0-9_]{0,79}$/.test(turn.hostToolError.code)?{hostToolCode:turn.hostToolError.code}:{}),cause:turn.hostToolError});
        if (this.facts.state.turnErrorMessage && !aborted) {
          // Post-entry provider failure: the native entry is already
          // journaled, so this is NEVER a definitive rejection. Evidence
          // carries the journaled failed-attempt fields plus the sanitized
          // real-transport observations of this turn.
          const failure = Object.assign(new Error(this.facts.state.turnErrorMessage), { code: 'PI_PROVIDER_FAILED' });
          attachProviderFailure(failure, { phase: "post-entry", factsState: this.facts.state, http: turnHttp(), deliveryPhase: record.phase, correlationId: turnCorrelation, endpoint: turnEndpoint });
          throw failure;
        }
      } catch (error) {
        if (record.phase !== "native-record-confirmed") {
          markUnknown(error?.code ?? error?.message ?? "post-submission-unconfirmed");
        }
        throw error;
      }
      return {
        text: this.facts.state.lastAssistantText ?? '',
        ...(process.platform === 'win32' ? {journalSnapshot} : {}),
        completion: turn.hostControl ? 'host-control' : aborted ? 'aborted' : 'provider-completed',
        metrics: { ...(this.facts.state.turnUsage ? { usage: this.facts.state.turnUsage } : {}), ...(this.snapshot?.usage ? { sessionUsage: this.snapshot.usage } : {}) },
        effective: this.effectiveNow(), projectedNative: true,
        // Delivery evidence is separate from the turn outcome above: a
        // provider failure after this point never rewinds it. persisted is
        // true only for a fully verified record confirmation.
        nativeEntry: record.phase === "native-record-confirmed" && record.text.entryId
          ? { id: record.text.entryId, contentDigest: record.text.sha256, persisted: true }
          : null,
        delivery: toJsonShallow(record),
        contextEpoch: this.contextEpoch(),
      };
    } catch (error) {
      turn.promptFailed = true;
      throw error;
    } finally {
      // An unknown settlement stays fenced by its reserved record; a known
      // provider failure may recover. The owner frees the in-flight slot only
      // after settlement, and the reserved identity — not the slot — is what
      // blocks replay.
      try { this.restoreCatalog(turn, record.phase); }
      finally {
        if (turn.settled) {
          this.promptInFlight = null;
          this.facts.endTurn();
          this.tools.setTurn(null);
          this.questions.setTurn(null);
        }
        if (turn.toolCatalog) this.catalogFact(turn, 'settlement', {
          outcome: !turn.settled ? 'unknown' : turn.catalogFailure ? 'catalog-rejected' :
            turn.promptFailed || this.catalogUnsafe ? 'error' : turn.hostControl ? 'host-control' :
            turn.aborted || turn.cancelRequested ? 'aborted' : 'completed',
          stopReason: turn.stopReason ?? null, lastToolResult: turn.lastToolResult ?? null,
          routingReceipt: turn.routingReceipt ?? null, deliveryPhase: record.phase,
          catalogRestored: turn.settled && !this.catalogUnsafe,
        });
      }
    }
  }

  async cancel(params) {
    // A cancelled login aborts its HTTP and settles the original interaction;
    // a remote key create that already completed is not revoked by this.
    this.authAbort?.abort(Object.assign(new Error('login cancelled'), { code: 'PI_INTERACTION_CANCELLED' }));
    if (!this.sessionRef) {
      this.interactions.cancelAll();
      return {stopped:true,settings:true};
    }
    const current = this.promptInFlight;
    if (!current) {
      return { stopped: false };
    }
    if (params?.requestId && params.requestId !== current.requestId) {
      return { stopped: false, mismatch: true };
    }
    this.questions.cancelAll();
    if (!current.settled) current.cancelRequested = true;
    await this.driver.cancelCurrentRun(this.sessionRef);
    if (!current.settled) {
      await new Promise((resolve) => {
        const timer = setTimeout(resolve, 10000);
        const notifyPrompt = current.notifySettled;
        current.notifySettled = () => {
          clearTimeout(timer);
          notifyPrompt?.();
          resolve();
        };
      });
    }
    return { stopped: current.settled && !this.nativeRuntime.session.isStreaming, requestId: current.requestId };
  }

  async respond(params) {
    const id = params?.id;
    if (typeof id !== "string" || !id) {
      throw Object.assign(new Error("respond requires id"), { code: "PI_INVALID_PARAMS" });
    }
    const payload = {
      answer: params.answer,
      cancel: params.cancel === true,
      ...(params.result !== undefined ? { result: params.result } : {}),
      ...(params.error ? { error: params.error } : {}),
    };
    if (this.questions.resolveReverse(id, payload)) {
      return { accepted: true, kind: 'question' };
    }
    if (this.tools.resolveReverse(id, payload)) {
      return { accepted: true, kind: "tool" };
    }
    if (this.interactions.resolveReverse(id, payload)) {
      return { accepted: true, kind: "interaction" };
    }
    throw Object.assign(new Error(`unknown reverse RPC id ${id}`), {
      code: "PI_INTERACTION_UNKNOWN",
    });
  }

  async model(params) {
    if (!this.sessionRef) {
      throw Object.assign(new Error("session not started"), { code: "PI_NOT_STARTED" });
    }
    if (this.promptInFlight) {
      throw Object.assign(new Error("cannot switch model while a prompt runs"), {
        code: "PI_BUSY",
      });
    }
    const selector = parseModelSelector(params?.selector);
    if (!selector?.provider || !selector?.modelId) {
      throw Object.assign(new Error("model requires a selector"), { code: "PI_INVALID_PARAMS" });
    }
    if (
      params.effort !== undefined &&
      params.effort !== null &&
      !THINKING_LEVELS.includes(params.effort)
    ) {
      throw Object.assign(
        new Error(`effort must be one of ${THINKING_LEVELS.join(", ")}`),
        { code: "PI_INVALID_PARAMS" },
      );
    }
    await this.applyProviderConfig({ cwd: this.cwd, model: selector });
    // refreshProvider re-resolves the selector against the session's own
    // runtime so credential/model-source edits reach existing sessions without
    // creating a new session or replaying input.
    await this.driver.setSessionModel(this.sessionRef, {
      provider: selector.provider,
      modelId: selector.modelId,
      ...(params.refreshProvider === true ? { refresh: true } : {}),
    });
    if (params.effort) {
      await this.driver.setSessionThinkingLevel(this.sessionRef, params.effort);
    }
    const effective = this.effectiveNow();
    const requested = params.effort ? { effort: params.effort } : null;
    const clamped =
      requested && effective.effort && effective.effort !== requested.effort
        ? { requested: requested.effort, effective: effective.effort, reason: "native-clamp" }
        : null;
    return {
      model: effective.provider ? { provider: effective.provider, modelId: effective.modelId } : null,
      effort: effective.effort ?? null,
      effective,
      ...(requested ? { requested } : {}),
      ...(clamped ? { clamped } : {}),
      thinkingLevels: await this.safeThinkingLevels(),
    };
  }

  async safeThinkingLevels() {
    // Native per-model capability straight from the live session. Older
    // dist bundles without getSessionThinkingLevels report null (unknown),
    // never an invented tier list.
    if (!this.sessionRef || typeof this.driver.getSessionThinkingLevels !== "function") {
      return null;
    }
    try {
      const levels = await this.driver.getSessionThinkingLevels(this.sessionRef);
      return Array.isArray(levels) ? levels.slice() : null;
    } catch {
      return null;
    }
  }

  async reload() {
    if (!this.sessionRef) {
      throw Object.assign(new Error("session not started"), { code: "PI_NOT_STARTED" });
    }
    if (this.catalogUnsafe) throw catalogError('PI_TOOL_CATALOG_UNSAFE');
    if (this.promptInFlight || this.catalogCompacting) {
      throw Object.assign(new Error("cannot reload while a prompt runs"), { code: "PI_BUSY" });
    }
    await this.driver.reloadSession(this.sessionRef);
    const file = await this.resolvedSessionFile();
    const manager = (await loadVendor()).SessionManager.open(file);
    return {
      reloaded: true,
      entryCount: manager.getEntries().length,
      leafId: manager.getLeafId(),
    };
  }

  async compact() {
    if (!this.sessionRef) throw Object.assign(new Error('session not started'), {code:'PI_NOT_STARTED'});
    if (this.catalogUnsafe) throw catalogError('PI_TOOL_CATALOG_UNSAFE');
    if (this.promptInFlight || this.catalogCompacting) throw Object.assign(Error('cannot compact an active prompt'), {code:'PI_BUSY'});
    this.catalogCompacting = true;
    try { await this.driver.compactSession(this.sessionRef); }
    finally { this.catalogCompacting = false; }
    const saved = await this.flush();
    return {compacted:true,sessionId:this.sessionRef.sessionId,entryCount:saved.entryCount,leafId:saved.leafId};
  }

  async resolvedSessionFile() {
    const file =
      (await this.driver.getSessionFilePath(this.sessionRef)) ?? null;
    if (!file) {
      throw Object.assign(new Error("session file is not tracked"), {
        code: "PI_SESSION_FILE_NOT_FOUND",
      });
    }
    return file;
  }

  flushReadEvidence() {
    this.settingsIO?.flush();
    this.modelAuthIO?.flush();
    this.roleSkillIO?.flush?.();
  }

  async flush({metadataEvidence}={}) {
    this.flushReadEvidence();
    const snapshot=(await this.readJournalSnapshot({project:true})).snapshot;
    return metadataEvidence?{...snapshot,metadataEvidence}:snapshot;
  }

  async readJournalSnapshot({project=false}={}) {
    if (!this.sessionRef) {
      throw Object.assign(new Error("session not started"), { code: "PI_NOT_STARTED" });
    }
    const file = await this.resolvedSessionFile();
    this.journalDirectory?.verify(file);
    const readJournal=this.journalStorage?this.journalStorage.withFlushed:withFlushedJournal;
    return readJournal(file,async (bytes,persistence)=>{
    const {header,entries} = parseConfirmedJournal(bytes,this.sessionRef.sessionId);
    const manager = (await loadVendor()).SessionManager.inMemory(this.cwd,undefined,[header,...entries]);
    for (const entry of project?entries:[]) {
      if (typeof entry.id !== 'string') throw Object.assign(new Error('Pi journal entry has no native identity'), {code:'PI_JOURNAL_INVALID'});
      const encoded = JSON.stringify(entry), prior = this.journalEntries.get(entry.id);
      if (prior && prior !== encoded) throw Object.assign(new Error('Pi journal entry identity changed'), {code:'PI_JOURNAL_COLLISION'});
      if (!prior) {
        this.facts.onNativeSessionEvent(this.sessionRef, {type:'entry_appended',entry});
        this.journalEntries.set(entry.id, encoded);
        if (entry.type === 'compaction') {
          // New confirmed compaction generation: bump the epoch and reset the
          // per-generation byte accounting. Delivery records stay untouched.
          this.compactionCount += 1;
          this.lastCompactionEntryId = entry.id;
          this.generationHostTextBytes = 0;
          this.facts.delivery({
            type: 'nozeliCompaction',
            contextEpoch: this.contextEpoch(),
            compactionEntryId: entry.id,
            ...(typeof entry.firstKeptEntryId === 'string' ? { firstKeptEntryId: entry.firstKeptEntryId } : {}),
            ...(Number.isFinite(entry.tokensBefore) ? { tokensBefore: entry.tokensBefore } : {}),
          });
        }
      }
    }
    const stats = await stat(file), digest = createHash('sha256').update(bytes).digest('hex');
    const snapshot = {
      sessionFile: file,
      entryCount: entries.length,
      persistedEntryCount: manager.getEntries().length,
      leafId: manager.getLeafId(),
      seq: this.facts.currentSeq(),
      mtimeMs: stats.mtimeMs,
      sha256File: digest,
      ...(process.platform === 'win32' ? {byteLength:bytes.length} : {}),
      contextEpoch: this.contextEpoch(),
      persistence,
      ...(this.settingsIO?{settingsReads:this.settingsIO.snapshot()}:{}),
      ...(this.modelAuthIO?{modelAuthReads:this.modelAuthIO.snapshot()}:{}),
      ...(this.roleSkillIO?{roleReads:this.roleSkillIO.snapshot()}:{}),
      ...(this.journalStorage?{journalCustody:this.journalStorage.snapshot()}:{}),
    };
    return {snapshot,manager};
    });
  }

  activity() {
    return this.activityState.snapshot();
  }

  async status() {
    if (!this.sessionRef) {
      return { started: false };
    }
    let entryCount = null;
    let leafId = null;
    try {
      const file = await this.resolvedSessionFile();
      const manager = (await loadVendor()).SessionManager.open(file);
      entryCount = manager.getEntries().length;
      leafId = manager.getLeafId();
    } catch {
      // status stays best-effort
    }
    const config = this.snapshot?.config ?? {};
    return {
      started: true,
      sessionId: this.sessionRef.sessionId,
      sessionFile: await this.resolvedSessionFile().catch(() => null),
      model:
        config.provider && config.modelId
          ? { provider: config.provider, modelId: config.modelId }
          : null,
      effort: config.thinkingLevel ?? null,
      effective: this.effectiveNow(),
      thinkingLevels: await this.safeThinkingLevels(),
      hasPrompted: true,
      busy: Boolean(this.promptInFlight),
      catalogUnsafe: this.catalogUnsafe,
      entryCount,
      leafId,
      seq: this.facts.currentSeq(),
      contextDelivery: {
        budget: { ...this.contextBudget },
        contextEpoch: this.contextEpoch(),
        generationHostTextBytes: this.generationHostTextBytes,
        deliveryRecords: [...this.deliveryRecords.values()].map(
          (record) => ({ requestId: record.requestId, phase: record.phase }),
        ),
      },
    };
  }

  stop() {
    return this.stopCompletion??=this.stopOnce();
  }

  async stopOnce() {
    try{
    let finalJournal=null,sessionId=null;
    this.authAbort?.abort(Object.assign(new Error('worker stopping'), { code: 'PI_INTERACTION_CANCELLED' }));
    this.questions.cancelAll();
    if (this.sessionRef) {
      sessionId=this.sessionRef.sessionId;
      const current = this.promptInFlight;
      if (current && !current.settled) await this.cancel({requestId:current.requestId});
      await this.driver.closeSession(this.sessionRef);
      finalJournal=await this.flush();
      this.unsubscribeDriver?.();
      this.unsubscribeDriver = null;
      this.promptInFlight = null;
      this.facts.endTurn();
      this.tools.setTurn(null);
      this.sessionRef = null;
    } else {
      this.flushReadEvidence();
    }
    return { confirmationComplete: true,sessionId,finalJournal };
    }finally{
      // Release the pinned trusted-role custody HANDLEs on every stop path.
      // A closure failure stays visible as an unknown custody outcome.
      try{this.journalDirectory?.close();}
      finally{
        this.journalDirectory=null;
        try{this.roleSkillIO?.close();}
        finally{
          try{this.journalStorage?.close();}
          finally{try{this.settingsIO?.close();}finally{this.modelAuthIO?.close();}}
        }
      }
    }
  }

  // ---- provider settings (usable without start) ----

  runtimeSupervisor() {
    if (!this.driver?.runtimeSupervisor) {
      throw Object.assign(new Error("runtime not initialized"), { code: "PI_NOT_STARTED" });
    }
    return this.driver.runtimeSupervisor;
  }

  async nativeCatalogRefresh(params) {
    await this.ensureInitialized(params);
    try {
      return await refreshNativeCatalog(params?.providers, this.createModelRuntime, () => this.flushReadEvidence());
    } catch (error) {
      if (error?.code === 'PI_INVALID_PARAMS' || error?.code === 'PI_MODEL_AUTH_UNCONFIRMED') throw error;
      // Unexpected SDK failures may contain URLs or server response bodies.
      throw Object.assign(Error('Native catalog refresh failed'), {code:'PI_CATALOG_REFRESH_FAILED'});
    }
  }

  async modelsList(params) {
    await this.ensureInitialized(params);
    const workspace = workspaceRefFor(path.resolve(params?.cwd ?? this.cwd ?? process.cwd()));
    const snapshot = await this.runtimeSupervisor().getRuntimeSnapshot(workspace);
    const models = snapshot.models
      .filter((model) => !params?.provider || model.providerId === params.provider)
      .map((model) => ({
        provider: model.providerId,
        modelId: model.modelId,
        name: model.label,
        selector: `${model.providerId}/${model.modelId}`,
        reasoning: model.reasoning === true,
        ...(Array.isArray(model.thinkingLevels) ? { thinkingLevels: model.thinkingLevels } : {}),
        supportsImages: model.supportsImages === true,
        authed: model.available === true,
        scope: model.scope,
      }));
    return { models };
  }

  async providerList(params) {
    await this.ensureInitialized(params);
    const providers = await this.runtimeSupervisor().listCustomProviders();
    return {
      providers: providers.map((entry) => ({
        provider: entry.providerId,
        binding: sourceBinding(entry.providerId, entry),
        baseUrl: entry.baseUrl,
        hasApiKey: entry.apiKey !== undefined,
        ...(entry.api ? { api: entry.api } : {}),
        models: entry.models.map((model) => ({
          id: model.id,
          ...(model.contextWindow ? { contextWindow: model.contextWindow } : {}),
          ...(model.name ? { name: model.name } : {}),
          ...(model.reasoning !== undefined ? { reasoning: model.reasoning } : {}),
          ...(model.images !== undefined ? { images: model.images } : {}),
        })),
      })),
    };
  }

  async providerUpsert(params) {
    await this.ensureInitialized(params);
    if (
      typeof params?.provider !== "string" ||
      !params.provider ||
      typeof params.baseUrl !== "string" ||
      !Array.isArray(params.models)
    ) {
      throw Object.assign(
        new Error("providerUpsert requires provider, baseUrl, models[{id}]"),
        { code: "PI_INVALID_PARAMS" },
      );
    }
    // A custom-source save that carries or keeps a credential — or targets the
    // provider being logged into — must not race that login's credential write.
    if (
      params.apiKey !== undefined ||
      params.preserveApiKey === true ||
      this.authProvider === params.provider
    ) {
      this.refuseCredentialMutationDuringLogin(params.provider);
    }
    for (const model of params.models) {
      if (typeof model?.id !== "string" || !model.id) {
        throw Object.assign(new Error("models require string ids"), {
          code: "PI_INVALID_PARAMS",
        });
      }
      if (model.name !== undefined && (typeof model.name !== "string" || !model.name || model.name.length > 200)) {
        throw Object.assign(new Error("model name must be 1..200 chars"), {
          code: "PI_INVALID_PARAMS",
        });
      }
      if (model.reasoning !== undefined && typeof model.reasoning !== "boolean") {
        throw Object.assign(new Error("model reasoning must be boolean"), {
          code: "PI_INVALID_PARAMS",
        });
      }
      if (model.images !== undefined && typeof model.images !== 'boolean') {
        throw Object.assign(new Error('model images must be boolean'), {code:'PI_INVALID_PARAMS'});
      }
    }
    const workspace = workspaceRefFor(path.resolve(params.cwd ?? this.cwd ?? process.cwd()));
    const supervisor = this.runtimeSupervisor();
    let apiKey = typeof params.apiKey === "string" && params.apiKey.trim() ? params.apiKey.trim() : undefined;
    if (!apiKey && params.preserveApiKey === true) {
      // Retained credentials are resolved here, inside the trusted worker and
      // against the very record being replaced: the key never crosses IPC and
      // an omitted key can never degrade into the "unused" placeholder.
      const existing = (await supervisor.listCustomProviders()).find(
        (entry) => entry.providerId === params.provider,
      );
      if (!existing || existing.apiKey === undefined) {
        throw Object.assign(
          new Error("no stored credential to keep for this provider"),
          { code: "PI_CREDENTIAL_KEEP_UNAVAILABLE" },
        );
      }
      const previousOrigin = safeOrigin(existing.baseUrl);
      const nextOrigin = safeOrigin(params.baseUrl);
      if (previousOrigin && nextOrigin && previousOrigin !== nextOrigin && params.confirmNewOrigin !== true) {
        throw Object.assign(
          new Error(
            "API address origin changed; reusing the stored credential at a different origin requires explicit confirmation",
          ),
          { code: "PI_CREDENTIAL_ORIGIN_CHANGE" },
        );
      }
      apiKey = existing.apiKey;
    }
    try {
      await supervisor.setCustomProvider(workspace, {
        providerId: params.provider,
        baseUrl: params.baseUrl,
        ...(apiKey ? { apiKey } : {}),
        ...(params.api ? { api: params.api } : {}),
        models: params.models.map((model) => ({
          id: model.id,
          ...(model.contextWindow ? { contextWindow: model.contextWindow } : {}),
          ...(model.name ? { name: model.name } : {}),
          ...(model.reasoning !== undefined ? { reasoning: model.reasoning } : {}),
          ...(model.images !== undefined ? { images: model.images } : {}),
        })),
      });
    } catch (error) {
      throw mapError(error, "PI_PROVIDER_CONFLICT");
    }
    return {
      provider: params.provider,
      baseUrl: params.baseUrl,
      hasApiKey: apiKey !== undefined,
      models: params.models.map((m) => m.id),
    };
  }

  /**
   * Actual service model-list discovery. Explicit user action only.
   *
   * Path semantics mirror the native chat client for the configured protocol
   * so a successful list really is the endpoint that would serve inference:
   *  - openai-completions / openai-responses: GET {baseUrl}/models (Bearer),
   *    exactly the prefix the chat client appends /chat/completions to;
   *  - anthropic-messages: GET {baseUrl}/v1/models (x-api-key), exactly the
   *    root the chat client appends /v1/messages to (gateway prefixes kept).
   * Bounded time/size/pages; redirects rejected so credentials never follow a
   * cross-origin hop; 404/405 report an unsupported listing endpoint while
   * 401/403 stay authorization failures. A listed model is NOT proof of
   * inference entitlement, and no chat/completion request is ever sent.
   */
  async providerDiscoverModels(params) {
    await this.ensureInitialized(params);
    let baseUrl;
    let api;
    let apiKey;
    if (typeof params?.provider === "string" && params.provider) {
      const entry = (await this.runtimeSupervisor().listCustomProviders()).find(
        (candidate) => candidate.providerId === params.provider,
      );
      if (!entry) {
        throw Object.assign(new Error("saved source not found"), {
          code: "PI_SOURCE_NOT_FOUND",
        });
      }
      if (params.binding !== sourceBinding(entry.providerId, entry)) {
        throw Object.assign(new Error('Saved source changed before discovery'), {code:'PI_SOURCE_BINDING_MISMATCH'});
      }
      baseUrl = entry.baseUrl;
      api = entry.api ?? "openai-completions";
      apiKey = entry.apiKey;
    } else {
      if (typeof params?.baseUrl !== "string" || !params.baseUrl) {
        throw Object.assign(
          new Error("providerDiscoverModels requires provider or baseUrl"),
          { code: "PI_INVALID_PARAMS" },
        );
      }
      baseUrl = params.baseUrl;
      api = params.api ?? "openai-completions";
      if (typeof params.apiKey === "string" && params.apiKey.trim()) {
        apiKey = params.apiKey.trim();
      }
    }
    if (!["openai-completions", "openai-responses", "anthropic-messages"].includes(api)) {
      throw Object.assign(new Error("unsupported discovery protocol"), {
        code: "PI_INVALID_PARAMS",
      });
    }
    const root = baseUrl.replace(/\/+$/, "");
    let listUrl;
    let headers;
    if (api === "anthropic-messages") {
      listUrl = `${root}/v1/models?limit=100`;
      headers = {
        accept: "application/json",
        ...(apiKey ? { "x-api-key": apiKey } : {}),
        "anthropic-version": "2023-06-01",
      };
    } else {
      listUrl = `${root}/models?limit=100`;
      headers = {
        accept: "application/json",
        ...(apiKey ? { authorization: `Bearer ${apiKey}` } : {}),
      };
    }
    const fetchedAt = new Date().toISOString();
    const origin = safeOrigin(listUrl);
    this.flushReadEvidence();
    const deadline = AbortSignal.timeout(30_000);
    const collected = await collectServiceModels({
      listUrl,
      headers,
      fetchPage: async (url, requestHeaders) => {
        const response = await fetch(url, {
          method: "GET",
          headers: requestHeaders,
          redirect: "error",
          signal: AbortSignal.any([deadline, AbortSignal.timeout(DISCOVERY_TIMEOUT_MS)]),
        });
        return {
          status: response.status,
          ok: response.ok,
          text: await readBounded(response, DISCOVERY_MAX_BYTES),
        };
      },
    });
    if (collected.status === "succeeded") {
      // Never turn a reflected key into a label or selector. Treat this as
      // incomplete rather than deleting previously known-good models.
      if (collected.models.some(model => echoesCredential(model, apiKey))) {
        return discoveryFailure('DISCOVERY_MALFORMED', origin, fetchedAt, api);
      }
      return {
        status: "succeeded",
        complete: true,
        protocol: api,
        fetchedAt,
        models: collected.models,
        entitlement: "unknown",
      };
    }
    if (collected.status === "unsupported") {
      return {
        status: "unsupported",
        protocol: api,
        fetchedAt,
        models: [],
        entitlement: "unknown",
        error: collected.error,
      };
    }
    return discoveryFailure(collected.error.code, origin, fetchedAt, api);
  }

  async providerRemove(params) {
    await this.ensureInitialized(params);
    // Removal disables the provider's stored credential; refuse while a login
    // for that provider (or the open chooser) is in flight.
    this.refuseCredentialMutationDuringLogin(params?.provider);
    const workspace = workspaceRefFor(path.resolve(params?.cwd ?? this.cwd ?? process.cwd()));
    await this.runtimeSupervisor().deleteCustomProvider(workspace, params.provider);
    return { removed: true };
  }

  async authSetKey(params) {
    await this.ensureInitialized(params);
    if (typeof params?.provider !== "string" || typeof params?.apiKey !== "string" || !params.apiKey.trim()) {
      throw Object.assign(new Error("authSetKey requires provider and apiKey"), {
        code: "PI_INVALID_PARAMS",
      });
    }
    // Re-checked here, not only at the host: a login may have started after the
    // host read credential state, and this write must never clobber it.
    this.refuseCredentialMutationDuringLogin(params.provider);
    const workspace = workspaceRefFor(path.resolve(params.cwd ?? this.cwd ?? process.cwd()));
    try {
      await this.runtimeSupervisor().setProviderApiKey(workspace, params.provider, params.apiKey);
    } catch (error) {
      throw mapError(error, "PI_AUTH_UNSUPPORTED");
    }
    return { provider: params.provider, type: "api_key" };
  }

  async authDisable(params) {
    await this.ensureInitialized(params);
    const workspace = workspaceRefFor(path.resolve(params?.cwd ?? this.cwd ?? process.cwd()));
    await this.runtimeSupervisor().logout(workspace, params.provider);
    return { removed: true };
  }

  async authList(params) {
    await this.ensureInitialized(params);
    const workspace = workspaceRefFor(path.resolve(params?.cwd ?? this.cwd ?? process.cwd()));
    const snapshot = await this.runtimeSupervisor().getRuntimeSnapshot(workspace);
    return {
      credentials: snapshot.providers.map((provider) => ({
        provider: provider.id,
        name: provider.name ?? provider.id,
        type: provider.authType,
        hasAuth: provider.hasAuth === true,
        authSource: provider.authSource,
        oauthSupported: provider.oauthSupported === true,
        apiKeySetupSupported: provider.apiKeySetupSupported === true,
      })),
    };
  }

  /**
   * Worker-boundary TOCTOU guard for credential mutations: while a login for
   * the same provider is in flight (or the in-worker chooser is still open,
   * `authProvider === null`), a queued native-key write, custom-source
   * credential save or removal must not run — it could overwrite the OAuth
   * credential the login stores (or race it the other way). Unrelated
   * providers stay unaffected; nothing secret is carried in the error.
   */
  refuseCredentialMutationDuringLogin(provider) {
    if (!this.authAbort) return;
    if (this.authProvider === null || this.authProvider === provider) {
      throw Object.assign(
        new Error(`A login flow is already active for ${this.authProvider ?? "a provider being chosen"}`),
        { code: "PI_AUTH_IN_FLIGHT" },
      );
    }
  }

  async authLogin(params) {
    await this.ensureInitialized(params);
    // One login transaction at a time; its AbortController is the single
    // cancellation handle: host `cancel`/`stop` aborts in-flight HTTP and
    // settles the original interaction instead of leaving it dangling.
    if (this.authAbort) {
      throw Object.assign(new Error('Another login flow is already running'), {code:'PI_BUSY'});
    }
    const workspace = workspaceRefFor(path.resolve(params.cwd ?? this.cwd ?? process.cwd()));
    const controller = new AbortController();
    this.authAbort = controller;
    // null while the in-worker provider chooser is still pending: a credential
    // mutation can then race whichever provider the user is about to pick.
    this.authProvider = null;
    let provider = params.provider;
    const notify = eventData => this.send({event:'native',eventData});
    try {
      if (!provider) {
        const snapshot = await this.runtimeSupervisor().getRuntimeSnapshot(workspace);
        const options = snapshot.providers.filter(row => row.oauthSupported).map(row => ({id:row.id,label:row.name??row.id}));
        if (!options.length) throw Object.assign(new Error('No OAuth providers are available'), {code:'PI_AUTH_UNSUPPORTED'});
        provider = await this.interactions.ask({kind:'select',options});
        if (!options.some(row => row.id === provider)) throw Object.assign(new Error('Unknown OAuth provider'), {code:'PI_INVALID_PARAMS'});
      }
      this.authProvider = provider;
      this.flushReadEvidence();
      await this.runtimeSupervisor().login(workspace, provider, {
        signal: controller.signal,
        onAuth: (info) => {this.flushReadEvidence();this.send({event:'interaction',interaction:{id:randomUUID(),provider,kind:'url',url:info.url,message:info.instructions}});},
        onPrompt: (prompt) =>
          this.interactions.ask({
            provider,
            kind: "input",
            message: prompt.message,
            placeholder: prompt.placeholder,
          }),
        onManualCodeInput: () =>
          this.interactions.ask({ provider, kind: "input", message: "manual code" }),
        onProgress: (message) =>
          notify({ type: "authStatus", provider, state: "progress", message }),
      });
      notify({ type: "authStatus", provider, state: "done" });
      return { provider, ok: true };
    } catch (error) {
      throw mapError(error, "PI_AUTH_FAILED");
    } finally {
      if (this.authAbort === controller) {
        this.authAbort = null;
        this.authProvider = null;
      }
    }
  }
}
