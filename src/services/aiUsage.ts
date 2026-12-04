/** A tally of what the assistant has been asked to do from this computer:
 *  requests and tokens by kind of work, model and day. Counts only — never any
 *  text. Kept on this computer (not in the book), for the last 180 days. */
import type { ChatResponse } from './chatResponse';

export type UsageKind = 'chat' | 'notes' | 'proofreading' | 'reading' | 'rewrites';
export const USAGE_KINDS: ReadonlyArray<readonly [UsageKind, string]> = [['chat', 'Chat'], ['notes', 'Story notes and reviews'], ['proofreading', 'Proofreading and writing tools'], ['reading', 'Reading saved scenes'], ['rewrites', 'Rewrites of a selection']];
export interface UsageEntry { day: string; kind: UsageKind; model: string; requests: number; input: number; output: number; /** Requests whose reply carried no token counts. */ uncounted: number }
export interface UsageTotals { requests: number; input: number; output: number; uncounted: number }
/** Prices the author typed in, per million tokens, by model. */
export type UsagePrices = Record<string, { input: number; output: number }>;

const KEY = 'novel-editor.ai-usage.v1', KEEP_DAYS = 180, MAX_ENTRIES = 4000;
const COMMAND_KIND: Record<string, UsageKind> = { ai_prepare_conversation: 'chat', ai_prepare_workspace: 'notes', ai_prepare_tools: 'proofreading', ai_prepare_extraction: 'reading', ai_prepare_revision: 'rewrites', ai_prepare_paragraph_revision: 'rewrites' };
export const kindOfCommand = (command: string): UsageKind => COMMAND_KIND[command] ?? 'notes';
export const dayOf = (when = new Date()): string => `${when.getFullYear()}-${String(when.getMonth() + 1).padStart(2, '0')}-${String(when.getDate()).padStart(2, '0')}`;
const tokens = (v: unknown): number | null => typeof v === 'number' && Number.isFinite(v) && v >= 0 && v < 1e8 ? Math.round(v) : null;

/** Token counts and model name from a successful reply, if the provider sent them. */
export function usageOf(response: Pick<ChatResponse, 'status' | 'text'>): { model: string; input: number | null; output: number | null } | null {
  if (response.status < 200 || response.status >= 300) return null;
  try {
    const outer = JSON.parse(response.text) as { model?: unknown; usage?: { prompt_tokens?: unknown; completion_tokens?: unknown; input_tokens?: unknown; output_tokens?: unknown } };
    if (!outer || typeof outer !== 'object') return null;
    const u = outer.usage && typeof outer.usage === 'object' ? outer.usage : {};
    return { model: typeof outer.model === 'string' ? outer.model.slice(0, 200) : '', input: tokens(u.prompt_tokens ?? u.input_tokens), output: tokens(u.completion_tokens ?? u.output_tokens) };
  } catch { return null; }
}

export function validUsage(raw: unknown): UsageEntry[] {
  if (!Array.isArray(raw)) return [];
  const kinds = new Set(USAGE_KINDS.map(k => k[0]));
  return raw.filter((e): e is UsageEntry => !!e && typeof e === 'object' && /^\d{4}-\d{2}-\d{2}$/.test((e as UsageEntry).day) && kinds.has((e as UsageEntry).kind) && typeof (e as UsageEntry).model === 'string'
    && [(e as UsageEntry).requests, (e as UsageEntry).input, (e as UsageEntry).output, (e as UsageEntry).uncounted].every(n => Number.isSafeInteger(n) && n >= 0)).slice(-MAX_ENTRIES);
}
/** Add one request to the tally (pure; the caller stores the result). */
export function addUsage(all: readonly UsageEntry[], kind: UsageKind, usage: { model: string; input: number | null; output: number | null }, fallbackModel: string, when = new Date()): UsageEntry[] {
  const day = dayOf(when), model = (usage.model || fallbackModel || 'unknown model').slice(0, 200);
  const oldest = dayOf(new Date(when.getTime() - KEEP_DAYS * 86_400_000));
  const next = all.filter(e => e.day >= oldest).map(e => ({ ...e }));
  let entry = next.find(e => e.day === day && e.kind === kind && e.model === model);
  if (!entry) { entry = { day, kind, model, requests: 0, input: 0, output: 0, uncounted: 0 }; next.push(entry); }
  entry.requests++;
  if (usage.input === null || usage.output === null) entry.uncounted++; else { entry.input += usage.input; entry.output += usage.output; }
  return next.slice(-MAX_ENTRIES);
}
const ZERO = (): UsageTotals => ({ requests: 0, input: 0, output: 0, uncounted: 0 });
const add = (t: UsageTotals, e: UsageEntry) => { t.requests += e.requests; t.input += e.input; t.output += e.output; t.uncounted += e.uncounted; };
/** Totals for the last `days` days (0 = everything kept), by kind and by model. */
export function summarizeUsage(all: readonly UsageEntry[], days: number, now = new Date()): { total: UsageTotals; byKind: Array<[UsageKind, UsageTotals]>; byModel: Array<[string, UsageTotals]> } {
  const from = days ? dayOf(new Date(now.getTime() - (days - 1) * 86_400_000)) : '';
  const total = ZERO(), kinds = new Map<UsageKind, UsageTotals>(), models = new Map<string, UsageTotals>();
  for (const e of all) {
    if (e.day < from) continue;
    add(total, e); add(kinds.get(e.kind) ?? kinds.set(e.kind, ZERO()).get(e.kind)!, e); add(models.get(e.model) ?? models.set(e.model, ZERO()).get(e.model)!, e);
  }
  return { total, byKind: USAGE_KINDS.map(k => k[0]).filter(k => kinds.has(k)).map(k => [k, kinds.get(k)!]), byModel: [...models.entries()].sort((a, b) => (b[1].input + b[1].output) - (a[1].input + a[1].output)) };
}
/** Cost in the author's own currency, or null when no price was entered for a model that was used. */
export function estimateCost(byModel: Array<[string, UsageTotals]>, prices: UsagePrices): number | null {
  let sum = 0;
  for (const [model, t] of byModel) { const p = prices[model]; if (!p) { if (t.input + t.output > 0) return null; continue; } sum += t.input / 1e6 * p.input + t.output / 1e6 * p.output; }
  return sum;
}

// ── Storage on this computer ─────────────────────────────────────────────────
const listeners = new Set<() => void>();
export function readUsage(): UsageEntry[] { try { return validUsage(JSON.parse(localStorage.getItem(KEY) ?? '[]')); } catch { return []; } }
export function recordUsage(command: string, response: Pick<ChatResponse, 'status' | 'text'>, fallbackModel = ''): void {
  const usage = usageOf(response); if (!usage) return;
  try { localStorage.setItem(KEY, JSON.stringify(addUsage(readUsage(), kindOfCommand(command), usage, fallbackModel))); for (const l of listeners) l(); } catch { /* a full or unavailable store never interrupts writing */ }
}
export function clearUsage(): void { try { localStorage.removeItem(KEY); } catch { /* nothing to clear */ } for (const l of listeners) l(); }
export function onUsageChange(listener: () => void): () => void { listeners.add(listener); return () => { listeners.delete(listener); }; }
