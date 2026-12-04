// C04: honest source views. Three concepts that buildPreview used to conflate
// are represented SEPARATELY:
//
// 1. currentMatch — what the CURRENT live manuscript says about the anchor:
//    exact | relocated | ambiguous | changed | removed.
// 2. displayed — WHICH document the preview shows and why: the current
//    committed revision, a historical snapshot revision (with the reason), or
//    nothing (unavailable). A historical snapshot can never be labeled
//    "current text".
// 3. located — the highlighted span inside the DISPLAYED document. Locating a
//    quotation is evidence the text exists there; it is NOT proof the derived
//    claim still holds. Validity/review status lives on the record itself.
//
// The original extraction anchor is preserved verbatim; relocations are
// reported separately and never written back. Ambiguous quotes are surfaced,
// never resolved by fuzzy confidence.

import type { Repository } from '../adapters/repository';
import { quoteOccurrences, resolveAnchor } from './anchors';
import type { AnchorResolution } from './anchors';
import { blocksFromDoc, parseDoc } from './editorProjection';
import type { Block } from './editorProjection';
import type { EvidenceAnchor, FactSupport, Scene, SceneSnapshot } from './types';

export type CurrentMatch = 'exact' | 'relocated' | 'ambiguous' | 'changed' | 'removed';

export type DisplayedDocument =
  | { kind: 'current'; sceneId: string; revision: number }
  | { kind: 'snapshot'; sceneId: string; revision: number; reason: 'changed' | 'ambiguous' | 'removed' }
  | { kind: 'unavailable'; reason: string };

export interface SourceView {
  anchor: EvidenceAnchor;
  /** 1. What the CURRENT manuscript says (never a snapshot-derived verdict). */
  currentMatch: CurrentMatch;
  /** Where the passage lives in the CURRENT text (exact/relocated only). */
  currentLocation: { blockId: string; start: number; end: number } | null;
  /** How many current-text matches a duplicate quote has (ambiguous only). */
  ambiguityCount: number;
  /** 2. What document the preview displays, and why. */
  displayed: DisplayedDocument;
  scene: Scene | null;
  snapshot: SceneSnapshot | null;
  /** 3. The highlighted span inside the DISPLAYED document, if located. */
  located: { blockId: string; start: number; end: number } | null;
  blocks: Array<{ uid: string; text: string; highlight?: [number, number] }>;
  /** The anchor's original extraction location — always preserved verbatim. */
  originalLocation: { blockId: string; start: number; end: number };
}

function currentLocationOf(r: AnchorResolution): { blockId: string; start: number; end: number } | null {
  return r.status === 'exact' || r.status === 'relocated'
    ? { blockId: r.blockId, start: r.start, end: r.end }
    : null;
}

async function safeSnapshot(repo: Repository, anchor: EvidenceAnchor): Promise<SceneSnapshot | null> {
  try {
    return await repo.getSnapshot(anchor.scene_id, anchor.scene_revision);
  } catch {
    return null;
  }
}

function snapshotResolution(snapshot: SceneSnapshot | null, anchor: EvidenceAnchor): AnchorResolution | null {
  if (!snapshot) return null;
  const doc = parseDoc(snapshot.head_json);
  if (!doc) return null;
  return resolveAnchor(anchor, blocksFromDoc(doc));
}

function renderBlocks(
  blocks: Block[],
  located: { blockId: string; start: number; end: number } | null,
): SourceView['blocks'] {
  return blocks.map((b) => ({
    uid: b.uid,
    text: b.text,
    highlight: located && b.uid === located.blockId ? [located.start, located.end] : undefined,
  }));
}

export async function buildSourceView(repo: Repository, anchor: EvidenceAnchor, scenes: Scene[]): Promise<SourceView> {
  const originalLocation = { blockId: anchor.start_block_id, start: anchor.start_utf16, end: anchor.end_utf16 };
  const scene = scenes.find((s) => s.scene_id === anchor.scene_id) ?? null;

  // --- 1. The current-manuscript verdict, computed from live scenes only. ---
  if (!scene || scene.deleted) {
    // Removed scene: explicitly historical at best — it can NEVER claim
    // present manuscript support.
    const snapshot = await safeSnapshot(repo, anchor);
    if (!snapshot) {
      return {
        anchor, currentMatch: 'removed', currentLocation: null, ambiguityCount: 0,
        displayed: { kind: 'unavailable', reason: scene ? 'the scene is deleted and its extraction snapshot is missing' : 'the scene no longer exists and its extraction snapshot is missing' },
        scene, snapshot: null, located: null, blocks: [], originalLocation,
      };
    }
    const snapRes = snapshotResolution(snapshot, anchor);
    const located = currentLocationOf(snapRes ?? { status: 'stale' });
    const doc = parseDoc(snapshot.head_json);
    return {
      anchor, currentMatch: 'removed', currentLocation: null, ambiguityCount: 0,
      displayed: { kind: 'snapshot', sceneId: anchor.scene_id, revision: snapshot.revision, reason: 'removed' },
      scene, snapshot,
      located,
      blocks: renderBlocks(doc ? blocksFromDoc(doc) : [], located),
      originalLocation,
    };
  }

  const currentDoc = parseDoc(scene.head_json ?? 'null');
  const currentBlocks = currentDoc ? blocksFromDoc(currentDoc) : [];
  const resolution = resolveAnchor(anchor, currentBlocks);
  const currentLocation = currentLocationOf(resolution);

  // --- exact / relocated: the CURRENT text genuinely contains the passage. ---
  if (currentLocation) {
    return {
      anchor,
      currentMatch: resolution.status === 'exact' ? 'exact' : 'relocated',
      currentLocation,
      ambiguityCount: 0,
      displayed: { kind: 'current', sceneId: scene.scene_id, revision: scene.revision },
      scene, snapshot: null,
      located: currentLocation,
      blocks: renderBlocks(currentBlocks, currentLocation),
      originalLocation,
    };
  }

  // --- ambiguous / changed: show the immutable snapshot, labeled historical.
  // The snapshot's own successful match NEVER overwrites the current verdict.
  const reason = resolution.status === 'ambiguous' ? 'ambiguous' : 'changed';
  const snapshot = await safeSnapshot(repo, anchor);
  if (!snapshot) {
    return {
      anchor, currentMatch: reason, currentLocation: null,
      ambiguityCount: resolution.status === 'ambiguous' ? resolution.occurrences : 0,
      displayed: { kind: 'unavailable', reason: `the passage ${reason === 'ambiguous' ? 'is ambiguous in the current text' : 'changed'} and the original snapshot is missing` },
      scene, snapshot: null, located: null, blocks: [], originalLocation,
    };
  }
  const snapRes = snapshotResolution(snapshot, anchor);
  const located = currentLocationOf(snapRes ?? { status: 'stale' });
  const snapDoc = parseDoc(snapshot.head_json);
  return {
    anchor, currentMatch: reason, currentLocation: null,
    ambiguityCount: resolution.status === 'ambiguous' ? resolution.occurrences : 0,
    displayed: { kind: 'snapshot', sceneId: anchor.scene_id, revision: snapshot.revision, reason },
    scene, snapshot,
    located,
    blocks: renderBlocks(snapDoc ? blocksFromDoc(snapDoc) : [], located),
    originalLocation,
  };
}


/** Use the stored validated occurrence. Legacy records may be recovered only
 *  from a unique literal match; ambiguity is a visible state, never offset 0. */
export async function buildSupportView(repo: Repository, support: FactSupport, scenes: Scene[]): Promise<SourceView> {
  const snap = await safeSnapshot(repo, { scene_id: support.scene_id, scene_revision: support.scene_revision } as EvidenceAnchor);
  const doc = snap ? parseDoc(snap.head_json) : null;
  const blocks = doc ? blocksFromDoc(doc) : [];
  const block = blocks.find(b => b.uid === support.block_id);
  let anchor = support.anchor ?? null;
  const hits = block ? quoteOccurrences(block.text, { exact_quote: support.exact_quote, prefix: '', suffix: '' }) : [];
  if (anchor && (!snap || anchor.source_content_hash !== snap.content_hash ||
      anchor.scene_id !== support.scene_id || anchor.scene_revision !== support.scene_revision ||
      anchor.start_block_id !== support.block_id || anchor.end_block_id !== support.block_id ||
      anchor.exact_quote !== support.exact_quote || !block ||
      block.text.slice(anchor.start_utf16, anchor.end_utf16) !== support.exact_quote ||
      !block.text.slice(0, anchor.start_utf16).endsWith(anchor.prefix) ||
      !block.text.slice(anchor.end_utf16).startsWith(anchor.suffix))) anchor = null;
  if (!anchor && !support.anchor && hits.length === 1 && snap && block) {
    const at = hits[0];
    anchor = { anchor_id: `legacy-${support.support_id}`, project_id: '', scene_id: support.scene_id,
      scene_revision: support.scene_revision, start_block_id: support.block_id, end_block_id: support.block_id,
      start_utf16: at, end_utf16: at + support.exact_quote.length, exact_quote: support.exact_quote,
      prefix: block.text.slice(Math.max(0, at - 40), at), suffix: block.text.slice(at + support.exact_quote.length, at + support.exact_quote.length + 40),
      source_content_hash: snap.content_hash, resolution_status: 'exact' };
  }
  if (anchor) return buildSourceView(repo, anchor, scenes);
  const missing: EvidenceAnchor = { anchor_id: support.support_id, project_id: '', scene_id: support.scene_id,
    scene_revision: support.scene_revision, start_block_id: support.block_id, end_block_id: support.block_id,
    start_utf16: -1, end_utf16: -1, exact_quote: support.exact_quote, prefix: '', suffix: '',
    source_content_hash: support.content_hash, resolution_status: hits.length > 1 ? 'ambiguous' : 'stale' };
  return { anchor: missing, currentMatch: hits.length > 1 ? 'ambiguous' : 'changed', currentLocation: null,
    ambiguityCount: hits.length, displayed: snap ? { kind: 'snapshot', sceneId: support.scene_id, revision: support.scene_revision, reason: 'ambiguous' }
      : { kind: 'unavailable', reason: 'The supporting snapshot or exact source locator is unavailable.' },
    scene: scenes.find(s => s.scene_id === support.scene_id) ?? null, snapshot: snap, located: null,
    blocks: renderBlocks(blocks, null), originalLocation: { blockId: support.block_id, start: -1, end: -1 } };
}
