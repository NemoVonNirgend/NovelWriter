/** An editor's tracked changes, brought back as suggestions (UX plan stage 5d).
 *
 * The round trip: the author exports the book to Word, an editor marks it up
 * with Track Changes, and the author imports that file here. Each change is
 * matched to the paragraph it was made in and offered for acceptance; nothing
 * is applied until the author says so, and what is applied is an ordinary saved
 * revision of each scene (History and snapshots can undo it).
 *
 * Only this app's own Word export can be matched: it carries the chapter and
 * scene markers. Matching is by position and exact text, so a paragraph the
 * author has changed since exporting is reported, never guessed at.
 *
 * `parseTrackedDocx` reads the file (needs a browser's XML parser);
 * everything else here is pure and tested on its own. */
import { blocksFromDoc, inlineTextOf, parseDoc } from './editorProjection';
import type { TiptapNode } from './editorProjection';
import type { ProjectState } from './types';
import { sliceInline } from './paragraphRevision';
import { readZip } from './zipArchive';

export interface TrackedSegment { kind: 'same' | 'ins' | 'del'; text: string }
export interface TrackedParagraph {
  role: 'chapter' | 'scene' | 'break' | 'front' | 'body';
  segments: TrackedSegment[];
  /** The paragraph break itself was removed (two paragraphs joined). */
  joined: boolean;
  comments: string[];
}
export interface TrackedDocument { ownExport: boolean; paragraphs: TrackedParagraph[]; formattingChanges: number; authors: string[] }

export const originalText = (p: Pick<TrackedParagraph, 'segments'>) => p.segments.filter(s => s.kind !== 'ins').map(s => s.text).join('');
export const revisedText = (p: Pick<TrackedParagraph, 'segments'>) => p.segments.filter(s => s.kind !== 'del').map(s => s.text).join('');

// ---------------------------------------------------------------- reading the file

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const MAX_PARAGRAPHS = 200_000;

export async function parseTrackedDocx(bytes: Uint8Array): Promise<TrackedDocument> {
  const zip = readZip(bytes), main = zip.get('word/document.xml');
  if (!main) throw new Error('This is not a Word document the editor can read.');
  if (zip.has('word/vbaProject.bin') || zip.has('EncryptedPackage')) throw new Error('Macro-enabled or encrypted documents are not accepted.');
  const parse = (text: string) => {
    if (/<!DOCTYPE|<!ENTITY/i.test(text)) throw new Error('This document uses XML features that are not accepted.');
    const xml = new DOMParser().parseFromString(text, 'application/xml');
    if (xml.getElementsByTagName('parsererror').length) throw new Error('The Word document is damaged and could not be read.');
    return xml;
  };
  const doc = parse(await main.text());
  const val = (e: Element | null | undefined, name = 'val') => e?.getAttributeNS(W, name) ?? '';
  const kid = (e: Element | null | undefined, name: string) => e ? Array.from(e.children).find(c => c.namespaceURI === W && c.localName === name) ?? null : null;
  const styles = zip.has('word/styles.xml') ? parse(await zip.get('word/styles.xml')!.text()) : null;
  const ownExport = !!styles && Array.from(styles.getElementsByTagNameNS(W, 'style')).some(s => val(s, 'styleId') === 'NovelChapter');
  const commentText = new Map<string, string>();
  if (zip.has('word/comments.xml')) for (const c of Array.from(parse(await zip.get('word/comments.xml')!.text()).getElementsByTagNameNS(W, 'comment')))
    commentText.set(val(c, 'id'), Array.from(c.getElementsByTagNameNS(W, 't')).map(t => t.textContent ?? '').join('').trim().slice(0, 4000));
  const body = doc.getElementsByTagNameNS(W, 'body')[0];
  if (!body) throw new Error('The Word document has no text.');
  const authors = new Set<string>();
  let formattingChanges = doc.getElementsByTagNameNS(W, 'rPrChange').length + doc.getElementsByTagNameNS(W, 'pPrChange').length;
  const ROLE: Record<string, TrackedParagraph['role']> = { NovelChapter: 'chapter', NovelScene: 'scene', NovelBreak: 'break', Title: 'front', Subtitle: 'front', NovelFront: 'front', NovelFrontStart: 'front', NovelFrontRight: 'front', NovelEnd: 'front' };
  const paragraphs: TrackedParagraph[] = [];
  for (const p of Array.from(body.children)) {
    if (p.namespaceURI !== W || p.localName !== 'p') { if (p.localName === 'tbl') throw new Error('The document contains a table, which a manuscript export never does. Import the file your editor returned, unchanged.'); continue; }
    if (paragraphs.length >= MAX_PARAGRAPHS) throw new Error('The document is too long to review at once.');
    const props = kid(p, 'pPr'), segments: TrackedSegment[] = [], comments: string[] = [];
    const push = (kind: TrackedSegment['kind'], text: string) => { if (!text) return; const last = segments.at(-1); if (last?.kind === kind) last.text += text; else segments.push({ kind, text }); };
    const run = (r: Element, kind: TrackedSegment['kind']) => {
      for (const item of Array.from(r.children)) {
        if (item.namespaceURI !== W) continue;
        if (item.localName === 't' || item.localName === 'delText') push(kind, item.textContent ?? '');
        else if (item.localName === 'tab') push(kind, '\t');
        else if (item.localName === 'br' || item.localName === 'cr') { if (val(item, 'type') !== 'page') push(kind, '\n'); }
        else if (item.localName === 'noBreakHyphen') push(kind, '‑');
        else if (item.localName === 'commentReference') { const c = commentText.get(val(item, 'id')); if (c) comments.push(c); }
      }
    };
    const walk = (node: Element, kind: TrackedSegment['kind']) => {
      for (const e of Array.from(node.children)) {
        if (e.namespaceURI !== W) continue;
        if (e.localName === 'r') run(e, kind);
        else if (e.localName === 'ins' || e.localName === 'moveTo') { if (val(e, 'author')) authors.add(val(e, 'author')); walk(e, kind === 'del' ? 'del' : 'ins'); }
        else if (e.localName === 'del' || e.localName === 'moveFrom') { if (val(e, 'author')) authors.add(val(e, 'author')); walk(e, 'del'); }
        else if (e.localName === 'hyperlink' || e.localName === 'smartTag' || e.localName === 'sdt' || e.localName === 'sdtContent') walk(e, kind);
      }
    };
    walk(p, 'same');
    const mark = kid(props, 'rPr');
    paragraphs.push({ role: ROLE[val(kid(props, 'pStyle'))] ?? 'body', segments, joined: !!kid(mark, 'del'), comments });
  }
  return { ownExport, paragraphs, formattingChanges, authors: [...authors].slice(0, 20) };
}

// ---------------------------------------------------------------- matching to the book

export interface ChangeHunk {
  id: string;
  /** Offsets in the paragraph's text as it is in the book now. */
  from: number; to: number;
  removed: string; inserted: string;
}
export type EditorChange =
  | { kind: 'edit'; id: string; scene_id: string; block_id: string; original: string; hunks: ChangeHunk[]; comments: string[] }
  | { kind: 'insert'; id: string; scene_id: string; after_block_id: string | null; text: string; comments: string[] }
  /** The editor changed a paragraph that no longer reads as it did when exported. */
  | { kind: 'conflict'; id: string; scene_id: string; original: string; revised: string; comments: string[] }
  /** A comment on a paragraph the editor did not otherwise change. */
  | { kind: 'note'; id: string; scene_id: string; block_id: string; original: string; comments: string[] };
export interface SceneChanges { scene_id: string; title: string; chapter: string; changes: EditorChange[] }
export interface EditorChangePlan { scenes: SceneChanges[]; notices: string[]; authors: string[]; counts: { edits: number; inserts: number; conflicts: number; notes: number } }

function hunksOf(paragraph: TrackedParagraph, id: string): ChangeHunk[] {
  const out: ChangeHunk[] = []; let at = 0;
  for (const s of paragraph.segments) {
    if (s.kind === 'same') { at += s.text.length; continue; }
    const last = out.at(-1), joins = last && last.to === at;
    if (s.kind === 'del') {
      if (joins) { last.to += s.text.length; last.removed += s.text; } else out.push({ id: `${id}:${out.length}`, from: at, to: at + s.text.length, removed: s.text, inserted: '' });
      at += s.text.length;
    } else if (joins) last.inserted += s.text; else out.push({ id: `${id}:${out.length}`, from: at, to: at, removed: '', inserted: s.text });
  }
  return out;
}
/** Which items of `a` pair with which of `b`, in order (longest common subsequence). */
function align(a: string[], b: string[]): Array<[number, number]> {
  const n = a.length, m = b.length, t = Array.from({ length: n + 1 }, () => new Uint32Array(m + 1));
  for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) t[i][j] = a[i] === b[j] ? t[i + 1][j + 1] + 1 : Math.max(t[i + 1][j], t[i][j + 1]);
  const pairs: Array<[number, number]> = []; let i = 0, j = 0;
  while (i < n && j < m) { if (a[i] === b[j]) pairs.push([i++, j++]); else if (t[i + 1][j] >= t[i][j + 1]) i++; else j++; }
  return pairs;
}

export function planEditorChanges(tracked: TrackedDocument, state: Pick<ProjectState, 'chapters' | 'scenes'>): EditorChangePlan {
  if (!tracked.ownExport) throw new Error('This file was not made by this app’s Word export, so its changes cannot be matched to your scenes. Export the book to Word from the Book menu, have your editor mark up that file, and import it here.');
  // Rebuild the chapter / scene outline from the export's own markers.
  const titled = tracked.paragraphs.some(p => p.role === 'scene');
  const file: TrackedParagraph[][][] = []; let untouchedMarkers = 0;
  for (const p of tracked.paragraphs) {
    if (p.role === 'front') continue;
    if (p.role !== 'body' && p.segments.some(s => s.kind !== 'same')) untouchedMarkers++;
    if (p.role === 'chapter') { file.push(titled ? [] : [[]]); continue; }
    const chapter = file.at(-1); if (!chapter) continue; // text before the first chapter heading is not manuscript
    if (p.role === 'scene' || p.role === 'break') { chapter.push([]); continue; }
    if (!chapter.length) chapter.push([]);
    chapter.at(-1)!.push(p);
  }
  const chapters = state.chapters.filter(c => !c.deleted).sort((a, b) => a.order_index - b.order_index)
    .map(c => ({ chapter: c, scenes: state.scenes.filter(s => s.chapter_id === c.chapter_id && !s.deleted).sort((a, b) => a.order_index - b.order_index) }));
  const same = file.length === chapters.length && file.every((c, i) => c.length === chapters[i].scenes.length || (!c.length && !chapters[i].scenes.length));
  if (!same) throw new Error(`This file has ${file.length} chapters with ${file.map(c => c.length).join(', ')} scenes; the book now has ${chapters.length} with ${chapters.map(c => c.scenes.length).join(', ')}. Chapters or scenes were added, removed or split since it was exported, so the changes cannot be matched safely. Restore a snapshot from before the export, or apply these changes by hand.`);

  const plan: EditorChangePlan = { scenes: [], notices: [], authors: tracked.authors, counts: { edits: 0, inserts: 0, conflicts: 0, notes: 0 } };
  let joins = 0;
  chapters.forEach(({ chapter, scenes }, ci) => scenes.forEach((scene, si) => {
    const paragraphs = file[ci][si] ?? [], doc = scene.head_json ? parseDoc(scene.head_json) : null, blocks = doc ? blocksFromDoc(doc) : [];
    const changes: EditorChange[] = [], base = `${scene.scene_id}:`;
    const existing = paragraphs.map((p, index) => ({ p, index })).filter(({ p }) => originalText(p) !== '' || revisedText(p) === '');
    const pairs = new Map(align(existing.map(e => originalText(e.p)), blocks.map(b => b.text)).map(([i, j]) => [existing[i].index, j]));
    let lastBlock: string | null = null;
    paragraphs.forEach((p, index) => {
      if (p.joined) joins++;
      const id = `${base}${index}`, original = originalText(p), revised = revisedText(p), changed = p.segments.some(s => s.kind !== 'same');
      const blockIndex = pairs.get(index);
      if (blockIndex !== undefined) {
        const block = blocks[blockIndex]; lastBlock = block.uid;
        if (changed) { changes.push({ kind: 'edit', id, scene_id: scene.scene_id, block_id: block.uid, original, hunks: hunksOf(p, id), comments: p.comments }); plan.counts.edits++; }
        else if (p.comments.length) { changes.push({ kind: 'note', id, scene_id: scene.scene_id, block_id: block.uid, original, comments: p.comments }); plan.counts.notes++; }
      } else if (original === '' && revised.trim() !== '') { changes.push({ kind: 'insert', id, scene_id: scene.scene_id, after_block_id: lastBlock, text: revised, comments: p.comments }); plan.counts.inserts++; }
      else if (changed || p.comments.length) { changes.push({ kind: 'conflict', id, scene_id: scene.scene_id, original, revised, comments: p.comments }); plan.counts.conflicts++; }
    });
    if (changes.length) plan.scenes.push({ scene_id: scene.scene_id, title: scene.title, chapter: chapter.title, changes });
  }));
  if (joins) plan.notices.push(`${joins} ${joins === 1 ? 'place where the editor joined two paragraphs is' : 'places where the editor joined two paragraphs are'} not applied automatically; the word changes inside them are.`);
  if (tracked.formattingChanges) plan.notices.push(`${tracked.formattingChanges} formatting ${tracked.formattingChanges === 1 ? 'change (such as bold or italic) is' : 'changes (such as bold or italic) are'} not imported.`);
  if (untouchedMarkers) plan.notices.push(`${untouchedMarkers} ${untouchedMarkers === 1 ? 'change to a chapter or scene title is' : 'changes to chapter or scene titles are'} not imported; rename those in the chapter list.`);
  if (plan.counts.conflicts) plan.notices.push(`${plan.counts.conflicts} ${plan.counts.conflicts === 1 ? 'paragraph has' : 'paragraphs have'} changed in the book since the export (or were split by the editor). They are shown for you to apply by hand.`);
  return plan;
}

// ---------------------------------------------------------------- applying what was accepted

export interface AcceptedChanges { hunks: ReadonlySet<string>; inserts: ReadonlySet<string> }
export interface ApplyOutcome { doc: TiptapNode; applied: number; skipped: number }

function inline(text: string, marks: TiptapNode['marks']): TiptapNode[] {
  const out: TiptapNode[] = [];
  text.split('\n').forEach((part, i) => { if (i) out.push({ type: 'hardBreak' }); if (part) out.push({ type: 'text', text: part, ...(marks?.length ? { marks: structuredClone(marks) } : {}) }); });
  return out;
}
function marksAt(nodes: TiptapNode[], offset: number): TiptapNode['marks'] {
  let at = 0, before: TiptapNode['marks'];
  for (const n of nodes) { const next = at + inlineTextOf(n).length; if (n.type === 'text') { if (offset < next) return n.marks; before = n.marks; } at = next; }
  return before;
}

/** Apply the accepted changes of one scene to its saved document. A paragraph
 *  whose text is no longer what the editor saw is left alone and counted as
 *  skipped. Styling of unchanged words is kept; inserted words take the styling
 *  at the point of insertion. */
export function applyEditorChanges(doc: TiptapNode, changes: EditorChange[], accepted: AcceptedChanges, newId: () => string = () => crypto.randomUUID()): ApplyOutcome {
  const blocks = structuredClone(doc.content ?? []); let applied = 0, skipped = 0;
  const find = (id: string) => blocks.findIndex(b => b.attrs?.id === id);
  for (const change of changes) {
    if (change.kind !== 'edit') continue;
    const hunks = change.hunks.filter(h => accepted.hunks.has(h.id)); if (!hunks.length) continue;
    const at = find(change.block_id), block = blocks[at];
    if (!block || inlineTextOf(block) !== change.original) { skipped += hunks.length; continue; }
    let content = block.content ?? [];
    for (const h of [...hunks].sort((a, b) => b.from - a.from)) {
      const length = content.reduce((n, x) => n + inlineTextOf(x).length, 0);
      content = [...sliceInline(content, 0, h.from), ...inline(h.inserted, marksAt(content, h.from)), ...sliceInline(content, h.to, length)];
      applied++;
    }
    // Adjacent pieces with the same styling become one run again.
    const merged: TiptapNode[] = [];
    for (const node of content) { const last = merged.at(-1); if (last?.type === 'text' && node.type === 'text' && JSON.stringify(last.marks ?? []) === JSON.stringify(node.marks ?? [])) last.text = (last.text ?? '') + (node.text ?? ''); else merged.push(node); }
    if (merged.length) blocks[at] = { ...block, content: merged };
    else if (blocks.length > 1) blocks.splice(at, 1);            // the editor deleted the whole paragraph
    else { const { content: _gone, ...rest } = block; void _gone; blocks[at] = rest; }
  }
  // Insert new paragraphs last to first, so several after the same paragraph keep their order.
  for (const change of [...changes].reverse()) {
    if (change.kind !== 'insert' || !accepted.inserts.has(change.id)) continue;
    const anchor = change.after_block_id === null ? -1 : find(change.after_block_id);
    if (change.after_block_id !== null && anchor < 0) { skipped++; continue; }
    blocks.splice(anchor + 1, 0, { type: 'paragraph', attrs: { id: newId() }, content: inline(change.text, undefined) });
    applied++;
  }
  return { doc: { ...doc, content: blocks }, applied, skipped };
}
