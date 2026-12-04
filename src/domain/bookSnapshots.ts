/** Named snapshots of the whole book, and comparing one with the book as it is now.
 *
 * A snapshot does not copy any prose. Every saved revision of every scene is
 * already kept by the book; a snapshot is a named list of which revision each
 * scene was at, with the chapter and scene titles and order of that moment.
 * Restoring is per scene and uses the ordinary "restore a revision", which
 * adds a new revision and can itself be undone from History. */
import type { ProjectState } from './types';
import type { AuthorWorkspace } from './workspace';
import { wordCount } from './editorProjection';

export interface SnapshotScene { scene_id: string; title: string; revision: number; content_hash: string | null; words: number }
export interface SnapshotChapter { chapter_id: string; title: string; scenes: SnapshotScene[] }
export interface BookSnapshot { id: string; name: string; created_at: number; chapters: SnapshotChapter[] }
export const MAX_BOOK_SNAPSHOTS = 50;

const ordered = (state: Pick<ProjectState, 'chapters' | 'scenes'>) => state.chapters.filter(c => !c.deleted).sort((a, b) => a.order_index - b.order_index)
  .map(c => ({ chapter: c, scenes: state.scenes.filter(s => s.chapter_id === c.chapter_id && !s.deleted).sort((a, b) => a.order_index - b.order_index) }));

/** Record the book as it is saved right now under a name. */
export function takeBookSnapshot(w: AuthorWorkspace, state: Pick<ProjectState, 'chapters' | 'scenes'>, name: string): string {
  const label = name.replaceAll('\0', '').trim().slice(0, 200);
  if (!label) throw new Error('Give the snapshot a name.');
  const list = w.documentation.book_snapshots ??= [];
  if (list.length >= MAX_BOOK_SNAPSHOTS) throw new Error(`A book keeps up to ${MAX_BOOK_SNAPSHOTS} snapshots. Delete one you no longer need first.`);
  const snapshot: BookSnapshot = { id: crypto.randomUUID(), name: label, created_at: Date.now(),
    chapters: ordered(state).map(({ chapter, scenes }) => ({ chapter_id: chapter.chapter_id, title: chapter.title,
      scenes: scenes.map(s => ({ scene_id: s.scene_id, title: s.title, revision: s.revision, content_hash: s.content_hash, words: wordCount(s.plain_text ?? '') })) })) };
  list.push(snapshot);
  return snapshot.id;
}
export function renameBookSnapshot(w: AuthorWorkspace, id: string, name: string): void {
  const label = name.replaceAll('\0', '').trim().slice(0, 200), snapshot = w.documentation.book_snapshots?.find(s => s.id === id);
  if (snapshot && label) snapshot.name = label;
}
export function removeBookSnapshot(w: AuthorWorkspace, id: string): void {
  if (w.documentation.book_snapshots) w.documentation.book_snapshots = w.documentation.book_snapshots.filter(s => s.id !== id);
}
export const snapshotWords = (s: BookSnapshot): number => s.chapters.reduce((n, c) => n + c.scenes.reduce((m, x) => m + x.words, 0), 0);

export type SceneChange = 'same' | 'changed' | 'moved' | 'added' | 'removed';
export interface SceneComparison {
  scene_id: string; title: string; chapter: string;
  change: SceneChange;
  /** The scene's text differs from the snapshot (also true for some moved scenes). */
  text_changed: boolean;
  /** The revision to read or restore from; null for a scene added since. */
  then_revision: number | null;
  words_then: number; words_now: number;
}

/** Every scene that exists now or existed then, in today's reading order with
 *  scenes removed since listed after their old chapter. */
export function compareWithSnapshot(snapshot: BookSnapshot, state: Pick<ProjectState, 'chapters' | 'scenes'>): SceneComparison[] {
  const then = new Map(snapshot.chapters.flatMap((c, ci) => c.scenes.map((s, si) => [s.scene_id, { ...s, chapter_id: c.chapter_id, chapter: c.title, place: `${ci}:${si}` }] as const)));
  const now = ordered(state), out: SceneComparison[] = [], seen = new Set<string>();
  const nowPlace = new Map(now.flatMap(({ scenes }, ci) => scenes.map((s, si) => [s.scene_id, `${ci}:${si}`] as const)));
  for (const { chapter, scenes } of now) for (const s of scenes) {
    seen.add(s.scene_id);
    const old = then.get(s.scene_id), words = wordCount(s.plain_text ?? '');
    if (!old) { out.push({ scene_id: s.scene_id, title: s.title, chapter: chapter.title, change: 'added', text_changed: true, then_revision: null, words_then: 0, words_now: words }); continue; }
    const text_changed = old.content_hash !== s.content_hash && !(old.revision === 0 && s.revision === 0);
    const moved = old.chapter_id !== chapter.chapter_id || old.place !== nowPlace.get(s.scene_id);
    out.push({ scene_id: s.scene_id, title: s.title, chapter: chapter.title, change: text_changed ? 'changed' : moved ? 'moved' : 'same', text_changed, then_revision: old.revision, words_then: old.words, words_now: words });
  }
  for (const old of then.values()) if (!seen.has(old.scene_id))
    out.push({ scene_id: old.scene_id, title: old.title, chapter: old.chapter, change: 'removed', text_changed: true, then_revision: old.revision, words_then: old.words, words_now: 0 });
  return out;
}

export interface DiffPart { op: 'same' | 'add' | 'del'; text: string }
/** Longest-common-subsequence diff over two token lists. */
function lcs<T>(a: T[], b: T[], equal: (x: T, y: T) => boolean): Array<{ op: 'same' | 'add' | 'del'; a?: T; b?: T }> {
  const n = a.length, m = b.length, table = Array.from({ length: n + 1 }, () => new Uint32Array(m + 1));
  for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) table[i][j] = equal(a[i], b[j]) ? table[i + 1][j + 1] + 1 : Math.max(table[i + 1][j], table[i][j + 1]);
  const out: Array<{ op: 'same' | 'add' | 'del'; a?: T; b?: T }> = [];
  let i = 0, j = 0;
  while (i < n && j < m) {
    if (equal(a[i], b[j])) { out.push({ op: 'same', a: a[i], b: b[j] }); i++; j++; }
    else if (table[i + 1][j] >= table[i][j + 1]) out.push({ op: 'del', a: a[i++] });
    else out.push({ op: 'add', b: b[j++] });
  }
  while (i < n) out.push({ op: 'del', a: a[i++] });
  while (j < m) out.push({ op: 'add', b: b[j++] });
  return out;
}
const WORDS = /\s+|[^\s]+/g;
const MAX_TOKENS = 1500;
function wordDiff(before: string, after: string): DiffPart[] {
  const a = before.match(WORDS) ?? [], b = after.match(WORDS) ?? [];
  if (a.length > MAX_TOKENS || b.length > MAX_TOKENS) return [{ op: 'del', text: before }, { op: 'add', text: after }];
  const parts: DiffPart[] = [];
  for (const step of lcs(a, b, (x, y) => x === y)) {
    const text = step.op === 'add' ? step.b! : step.a!, last = parts.at(-1);
    if (last && last.op === step.op) last.text += text; else parts.push({ op: step.op, text });
  }
  return parts;
}
/** Paragraph by paragraph: unchanged paragraphs as they are, rewritten ones
 *  with their words marked removed or added, in reading order. */
export function diffText(before: string, after: string): DiffPart[][] {
  const a = before.split(/\n{2,}/), b = after.split(/\n{2,}/);
  if (a.length > 3000 || b.length > 3000) return [[{ op: 'del', text: before }], [{ op: 'add', text: after }]];
  const out: DiffPart[][] = [], steps = lcs(a, b, (x, y) => x === y);
  for (let k = 0; k < steps.length; k++) {
    const step = steps[k];
    if (step.op === 'same') { out.push([{ op: 'same', text: step.a! }]); continue; }
    // A run of removed paragraphs followed by added ones is a rewrite: pair them up.
    const removed: string[] = [], added: string[] = [];
    while (k < steps.length && steps[k].op !== 'same') { if (steps[k].op === 'del') removed.push(steps[k].a!); else added.push(steps[k].b!); k++; }
    k--;
    for (let p = 0; p < Math.max(removed.length, added.length); p++) {
      if (p < removed.length && p < added.length) out.push(wordDiff(removed[p], added[p]));
      else if (p < removed.length) out.push([{ op: 'del', text: removed[p] }]);
      else out.push([{ op: 'add', text: added[p] }]);
    }
  }
  return out;
}
