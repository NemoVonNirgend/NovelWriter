// One bounded Chat Completions JSON-mode adapter. The model proposes records;
// application-owned identity/hash/attempt fields are NEVER requested from it.
// Remote UI enablement is separately gated; tests inject synthetic transport.
import contract from '../../shared/provider-contract.json';
import { publicTransportError } from './chatResponse';
import type { AnalysisProvider, ProviderReply, ExtractionProposal } from './provider';

export interface LiveExtractionRequest {
  scene_id: string; scene_revision: number; content_hash: string; text: string;
  blocks: Array<{ id: string; text: string }>;
  entities: Array<{ entity_id: string; name: string; kind: string }>;
  prompt_version: string; schema_version: string;
}
export interface LiveProviderConfig {
  endpoint: string; model: string; apiKey?: string;
  timeoutMs?: number; maxResponseChars?: number; maxResponseBytes?: number;
}
export type Transport = (req: {
  url: string; headers: Record<string, string>; body: string;
  signal: AbortSignal; maxResponseBytes?: number;
  source?: { sceneId: string; revision: number; contentHash: string };
}) => Promise<{ status: number; headers: Record<string, string>; text: string }>;
export type TransportOutcome =
  | { kind: 'ok'; body: unknown }
  | { kind: 'rate-limited'; retryAfterMs?: number }
  | { kind: 'authentication' | 'configuration' | 'transport-error' | 'malformed'; reason: string };
const PROMPT = contract.extraction_prompt_version;
const MAX_INPUT = 80_000;
const record = (x: unknown): x is Record<string, unknown> => !!x && typeof x === 'object' && !Array.isArray(x);

export function buildExtractionPrompt(req: LiveExtractionRequest): string {
  return [...contract.extraction_instructions,
    JSON.stringify({ manuscript_blocks: req.blocks, entity_candidates: req.entities }),
  ].join('\n');
}

export function classifyResponse(status: number, headers: Record<string, string>, text: string, maxChars: number): TransportOutcome {
  if (status === 429) {
    const raw = headers['retry-after'];
    const n = raw === undefined ? NaN : Number(raw);
    const ms = Number.isFinite(n) ? n * 1000 : raw ? Date.parse(raw) - Date.now() : NaN;
    return { kind: 'rate-limited', retryAfterMs: Number.isFinite(ms) ? Math.min(300_000, Math.max(0, ms)) : undefined };
  }
  if (status === 401 || status === 403) return { kind: 'authentication', reason: `Provider authentication rejected (${status})` };
  if (status >= 500 || status === 408) return { kind: 'transport-error', reason: `Provider temporarily unavailable (${status})` };
  if (status < 200 || status >= 300) return { kind: 'configuration', reason: `Provider request rejected (${status})` };
  if (text.length > maxChars) return { kind: 'malformed', reason: 'Provider response exceeds size limit' };
  try { return { kind: 'ok', body: JSON.parse(text) }; }
  catch { return { kind: 'malformed', reason: 'Provider returned invalid JSON' }; }
}

function error(code: Extract<ProviderReply, { kind: 'error' }>['code'], message: string, retryable = false, retryAfterMs?: number): ProviderReply {
  return { kind: 'error', code, message, retryable, retryAfterMs };
}

/** Synchronous config identity contains no credential. Key changes never grant consent. */
export function providerConfigId(config: Pick<LiveProviderConfig, 'endpoint' | 'model'>): string {
  // Collision-free encoding rather than a small non-cryptographic hash. Jobs and
  // provenance store public endpoint/model only. URLs containing secrets rejected below.
  return `live:${JSON.stringify([config.endpoint, config.model, PROMPT, '1.0'])}`;
}
export function validateLiveConfig(config: LiveProviderConfig): void {
  const u = new URL(config.endpoint);
  if (u.username || u.password || u.search || u.hash) throw new Error('Endpoint must not contain credentials, query parameters, or fragments');
  if (u.protocol !== 'https:' && !(u.protocol === 'http:' && ['localhost','127.0.0.1','[::1]'].includes(u.hostname))) throw new Error('Use HTTPS, or an explicit loopback HTTP endpoint');
  if (!config.model.trim() || config.model.length > 200) throw new Error('A bounded model identifier is required');
}

export function createLiveProvider(config: LiveProviderConfig, transport: Transport = defaultTransport): AnalysisProvider {
  validateLiveConfig(config);
  if (transport === defaultTransport && !config.apiKey) throw new Error('Direct transport requires a credential; native transport must be injected.');
  // Detach mutable caller configuration from the authorized provider.
  const c = Object.freeze({ ...config });
  const timeoutMs = Math.max(1, Math.min(c.timeoutMs ?? 30_000, 120_000));
  const maxBytes = Math.min(c.maxResponseBytes ?? 800_000, 2_000_000);
  const maxChars = Math.min(c.maxResponseChars ?? 200_000, maxBytes);
  return {
    id: providerConfigId(c), label: `Live extraction (${c.model}); live call unverified`, isMock: false,
    promptVersion: PROMPT, schemaVersion: '1.0',
    async extractScene(input): Promise<ProviderReply> {
      if (input.signal?.aborted) return error('cancelled', 'Analysis cancelled');
      if (!input.blocks?.length || typeof input.text !== 'string' || input.text.length > MAX_INPUT ||
          input.blocks.length > 1000 || JSON.stringify(input.blocks).length > MAX_INPUT * 2 ||
          (input.entities?.length ?? 0) > 100 || JSON.stringify(input.entities ?? []).length > 40_000) return error('configuration', 'Selected extraction input is missing or exceeds its bounded scope');
      const req: LiveExtractionRequest = { ...input, scene_revision: input.scene_revision ?? 0,
        text: input.text, blocks: input.blocks, entities: input.entities ?? [],
        prompt_version: input.prompt_version ?? PROMPT, schema_version: input.schema_version ?? '1.0' };
      const controller = new AbortController();
      let expired = false;
      let rejectAbort: (reason: Error) => void = () => {};
      const aborted = new Promise<never>((_, reject) => { rejectAbort = reject; });
      const onAbort = () => { controller.abort(); rejectAbort(new Error('cancelled')); };
      input.signal?.addEventListener('abort', onAbort, { once: true });
      const timer = setTimeout(() => { expired = true; controller.abort(); rejectAbort(new Error('timeout')); }, timeoutMs);
      try {
        if (input.signal?.aborted) onAbort();
        if (controller.signal.aborted) return error('cancelled', 'Analysis cancelled');
        const response = await Promise.race([transport({
          url: c.endpoint, headers: { 'content-type': 'application/json', ...(c.apiKey ? { authorization: `Bearer ${c.apiKey}` } : {}) },
          source: { sceneId: input.scene_id, revision: input.scene_revision ?? 0, contentHash: input.content_hash },
          body: JSON.stringify({ model: c.model, store: false,
            messages: [{ role: 'system', content: contract.extraction_system },
              { role: 'user', content: buildExtractionPrompt(req) }], response_format: { type: 'json_object' } }),
          signal: controller.signal, maxResponseBytes: maxBytes,
        }), aborted]);
        if (input.signal?.aborted) return error('cancelled', 'Analysis cancelled');
        const outcome = classifyResponse(response.status, response.headers, response.text, maxChars);
        if (outcome.kind === 'rate-limited') return error('rate_limit', 'Provider rate limit', true, outcome.retryAfterMs);
        if (outcome.kind === 'authentication' || outcome.kind === 'configuration') return error(outcome.kind, outcome.reason);
        if (outcome.kind === 'transport-error') return error('transport', outcome.reason, true);
        if (outcome.kind === 'malformed') return error('schema', outcome.reason);
        if (outcome.kind !== 'ok') return error('schema', 'Unsupported provider response');
        let parsed: unknown = outcome.body;
        if (!record(parsed)) return error('schema', 'Provider output must be an object');
        if ('choices' in parsed) {
          const choices = parsed.choices;
          if (!Array.isArray(choices) || !record(choices[0]) || !record(choices[0].message)) return error('schema', 'Invalid Chat Completions envelope');
          const choice = choices[0]; const msg = choice.message as Record<string, unknown>;
          if (typeof msg.refusal === 'string' && msg.refusal) return { kind: 'declined', reason: 'Provider declined extraction' };
          if (choice.finish_reason !== undefined && choice.finish_reason !== 'stop') return error('schema', 'Provider response incomplete or unsupported');
          if (typeof msg.content !== 'string') return error('schema', 'Provider omitted JSON content');
          try { parsed = JSON.parse(msg.content); } catch { return error('schema', 'Provider content is not valid JSON'); }
        }
        if (!record(parsed)) return error('schema', 'Provider proposal must be an object');
        if (typeof parsed.refusal === 'string') return { kind: 'declined', reason: 'Provider declined extraction' };
        const allowed = ['schema_version','summary','summary_evidence','entities','facts','beats'];
        if (Object.keys(parsed).some(k => !allowed.includes(k))) return error('schema', 'Unexpected proposal fields or model-supplied authority');
        if (parsed.schema_version !== '1.0' || typeof parsed.summary !== 'string' ||
            !['summary_evidence','entities','facts','beats'].every(k => Array.isArray(parsed[k]))) return error('schema', 'Unsupported extraction schema or missing fields');
        return { kind: 'result', result: parsed as unknown as ExtractionProposal };
      } catch (caught) {
        // Never forward thrown transport messages: they can include credentials or manuscript text.
        if (expired) return error('timeout', 'Provider deadline exceeded', true);
        if (input.signal?.aborted) return error('cancelled', 'Analysis cancelled');
        return publicTransportError(caught);
      } finally {
        clearTimeout(timer); input.signal?.removeEventListener('abort', onAbort);
        // Consume an already-rejected abort promise even on an early return.
        void aborted.catch(() => undefined);
      }
    },
  };
}

/** Bounds memory while reading. Size is checked before decoding/JSON parsing. */
export async function defaultTransport(req: Parameters<Transport>[0]): ReturnType<Transport> {
  const res = await fetch(req.url, { method: 'POST', headers: req.headers, body: req.body, signal: req.signal, redirect: 'error' });
  const headers: Record<string, string> = {};
  res.headers.forEach((v, k) => { headers[k.toLowerCase()] = v; });
  const max = req.maxResponseBytes ?? 800_000;
  if (Number(headers['content-length']) > max) { await res.body?.cancel(); return { status: 200, headers, text: '' }; }
  if (!res.body) return { status: res.status, headers, text: '' };
  const reader = res.body.getReader(); const decoder = new TextDecoder(); let total = 0; let text = '';
  try {
    for (;;) {
      const { done, value } = await reader.read(); if (done) break;
      total += value.byteLength;
      if (total > max) { await reader.cancel(); return { status: 200, headers, text: '' }; }
      text += decoder.decode(value, { stream: true });
    }
    text += decoder.decode();
    return { status: res.status, headers, text };
  } finally { reader.releaseLock(); }
}
