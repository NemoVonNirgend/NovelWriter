// Durable evidence anchors: build from a block projection, resolve against the
// CURRENT text with fallback to the immutable snapshot (docs/02, docs/03).
// Offsets are UTF-16 code units within a single block's text. This foundation
// supports single-block anchors (start === end); the shape keeps end fields so
// later multi-block support does not migrate the format.

import type { Block } from './editorProjection';
import type { EvidenceAnchor, Quote } from './types';

const CONTEXT_CHARS = 40;

async function sha256Hex(input: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(input));
  return Array.from(new Uint8Array(digest)).map((b) => b.toString(16).padStart(2, '0')).join('');
}

/** Synchronous fallback for environments without crypto.subtle (unit tests). */
function fnvHash(input: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < input.length; i++) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return `fnv${(h >>> 0).toString(16).padStart(8, '0')}`;
}

export async function hashText(input: string): Promise<string> {
  if (globalThis.crypto?.subtle) return sha256Hex(input);
  return fnvHash(input);
}

/** Canonical document hash: sha256 over editor JSON with sorted keys, compact
 *  separators, UTF-8 literals — same convention as the native side and the
 *  handoff fixtures. */
export async function canonicalDocHash(headJson: string): Promise<string> {
  const canonical = JSON.stringify(JSON.parse(headJson)); // key order preserved by input
  // Re-serialize with sorted keys to match the native canonical form.
  const sorted = sortKeysDeep(JSON.parse(headJson));
  void canonical;
  return hashText(JSON.stringify(sorted));
}

function sortKeysDeep(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortKeysDeep);
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(value as Record<string, unknown>).sort()) {
      out[key] = sortKeysDeep((value as Record<string, unknown>)[key]);
    }
    return out;
  }
  return value;
}

/** Build a durable anchor from a located quote. The anchor pins the revision it
 *  was extracted from, the block, UTF-16 offsets, and quote + context evidence. */
export async function buildAnchor(params: {
  project_id: string;
  scene_id: string;
  scene_revision: number;
  source_content_hash: string;
  blocks: Block[];
  quote: Quote;
}): Promise<EvidenceAnchor> {
  const { blocks, quote } = params;
  const block = blocks.find((b) => b.uid === quote.block_id);
  if (!block) throw new Error(`buildAnchor: unknown block ${quote.block_id}`);
  const location = locateQuoteInBlocks(blocks, quote);
  if (!location) throw new Error('buildAnchor: quote is missing or ambiguous in its claimed block');
  const at = location.start;
  const prefix = quote.prefix || block.text.slice(Math.max(0, at - CONTEXT_CHARS), at);
  const suffix = quote.suffix || block.text.slice(at + quote.exact_quote.length, at + quote.exact_quote.length + CONTEXT_CHARS);
  const anchorId = `anc-${await hashText([params.project_id, params.scene_id, params.scene_revision, quote.block_id, at, quote.exact_quote].join('|'))}`;
  return {
    anchor_id: anchorId,
    project_id: params.project_id,
    scene_id: params.scene_id,
    scene_revision: params.scene_revision,
    start_block_id: quote.block_id,
    end_block_id: quote.block_id,
    start_utf16: at,
    end_utf16: at + quote.exact_quote.length,
    exact_quote: quote.exact_quote,
    prefix,
    suffix,
    source_content_hash: params.source_content_hash,
    resolution_status: 'exact',
  };
}

export type AnchorResolution =
  | { status: 'exact' | 'relocated'; blockId: string; start: number; end: number }
  | { status: 'ambiguous'; occurrences: number }
  | { status: 'stale' }
  | { status: 'source_removed' };

/** Resolve an anchor against the CURRENT block projection.
 *  Order: exact block+offset check, then unique quote+context relocation.
 *  Ambiguity is surfaced, never guessed. A miss means the passage changed
 *  (stale) — the caller decides whether the scene still exists at all. */
export function resolveAnchor(anchor: EvidenceAnchor, blocks: Block[]): AnchorResolution {
  if (!anchor.exact_quote) return { status: 'stale' };
  const byUid = new Map(blocks.map((b) => [b.uid, b]));
  const startBlock = byUid.get(anchor.start_block_id);
  if (startBlock) {
    const candidate = startBlock.text.slice(anchor.start_utf16, anchor.start_utf16 + anchor.exact_quote.length);
    if (candidate === anchor.exact_quote &&
        startBlock.text.slice(0, anchor.start_utf16).endsWith(anchor.prefix) &&
        startBlock.text.slice(anchor.start_utf16 + anchor.exact_quote.length).startsWith(anchor.suffix)) {
      return { status: 'exact', blockId: startBlock.uid, start: anchor.start_utf16, end: anchor.start_utf16 + anchor.exact_quote.length };
    }
  }
  const hits: Array<{ blockId: string; start: number }> = [];
  for (const block of blocks) {
    let from = 0;
    for (;;) {
      const at = block.text.indexOf(anchor.exact_quote, from);
      if (at === -1) break;
      const before = block.text.slice(Math.max(0, at - anchor.prefix.length), at);
      const after = block.text.slice(at + anchor.exact_quote.length, at + anchor.exact_quote.length + anchor.suffix.length);
      if (before.endsWith(anchor.prefix) && after.startsWith(anchor.suffix)) {
        hits.push({ blockId: block.uid, start: at });
      }
      from = at + 1;
    }
  }
  if (hits.length === 1) {
    return { status: 'relocated', blockId: hits[0].blockId, start: hits[0].start, end: hits[0].start + anchor.exact_quote.length };
  }
  if (hits.length > 1) return { status: 'ambiguous', occurrences: hits.length };
  return { status: 'stale' };
}

/** Locate a contract quote in a block projection: the exact text must appear in
 *  the named block with the claimed prefix/suffix context. Used by the
 *  extraction validator — invented quotes are rejected here. */
export function locateQuoteInBlocks(
  blocks: Block[],
  quote: Quote,
): { blockUid: string; start: number; end: number } | null {
  const block = blocks.find((b) => b.uid === quote.block_id);
  if (!block) return null;
  const hits = quoteOccurrences(block.text, quote);
  return hits.length === 1 ? { blockUid: block.uid, start: hits[0], end: hits[0] + quote.exact_quote.length } : null;
}

/** UTF-16 offsets, all overlapping occurrences, filtered by literal context. */
export function quoteOccurrences(text: string, quote: Pick<Quote, 'exact_quote' | 'prefix' | 'suffix'>): number[] {
  if (!quote.exact_quote) return [];
  const hits: number[] = [];
  for (let from = 0; from <= text.length;) {
    const at = text.indexOf(quote.exact_quote, from);
    if (at < 0) break;
    if ((!quote.prefix || text.slice(0, at).endsWith(quote.prefix)) &&
        (!quote.suffix || text.slice(at + quote.exact_quote.length).startsWith(quote.suffix))) hits.push(at);
    from = at + 1;
  }
  return hits;
}
