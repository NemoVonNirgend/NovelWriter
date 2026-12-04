/** P01: source identity is evidence, not permission or a claim of truth.
 * Manuscript anchors are wrapped unchanged. Reference document links do not
 * acquire invented ranges. Message sources require a real, immutable author
 * message; their literal captured text is checked, not a model's role label.
 * Currentness is resolved from repository state, never trusted from a model.
 */
import type { EvidenceAnchor, SceneSnapshot, ProjectState } from './types';
import type { AuthorWorkspace, ConversationMessage } from './workspace';
import { referenceStatus, validateReferenceLibrary } from './referenceLibrary';
import type { ReferenceLibrary } from './referenceLibrary';
import { blocksFromDoc, parseDoc } from './editorProjection';

export interface SourceSpan {
  start_utf16: number; end_utf16: number;
  exact_quote: string; prefix: string; suffix: string;
}
interface SourceBase { contract_version: 1; project_id: string }
export type ManuscriptSource = SourceBase & {
  kind: 'manuscript'; precision: 'passage'; anchor: EvidenceAnchor;
};
export type ReferenceDocumentSource = SourceBase & {
  kind: 'reference'; precision: 'document'; reference_id: string; revision: number;
};
export type ReferencePassageSource = SourceBase & {
  kind: 'reference'; precision: 'passage'; reference_id: string; revision: number;
  content_hash: string;
  section: { id: string; start_utf16: number; end_utf16: number };
  span: SourceSpan;
};
export type AuthorMessageSource = SourceBase & {
  kind: 'author_message'; precision: 'passage'; message_id: string;
  created_at: number; span: SourceSpan;
};
export type SourceDescriptor = ManuscriptSource | ReferenceDocumentSource | ReferencePassageSource | AuthorMessageSource;
/** Meaning is deliberately NOT a SourceDescriptor discriminator. */
export type EvidenceMeaning = 'narration' | 'character_belief' | 'reported_claim' | 'author_intent' | 'inference';
export type SourceResolution = {
  precision: 'document' | 'passage';
  currentness: 'current' | 'historical' | 'removed' | 'excluded';
};
export interface SourceCatalog {
  project_id: string;
  scenes: Pick<ProjectState['scenes'][number], 'scene_id' | 'revision' | 'content_hash' | 'deleted'>[];
  snapshots: SceneSnapshot[];
  references: AuthorWorkspace['documentation']['references'];
  reference_library?:ReferenceLibrary;
  messages: ConversationMessage[];
}
function fail(m: string): never { throw new Error(`Source contract: ${m}`); }
const object = (x: unknown): Record<string, unknown> => x !== null && typeof x === 'object' && !Array.isArray(x) ? x as Record<string, unknown> : fail('expected an object');
export function exactKeys(x: Record<string, unknown>, keys: readonly string[]): void {
  if (Object.keys(x).some(k => !keys.includes(k))) fail('unknown or authority-bearing field');
}
function text(x: unknown, max = 12000): string {
  return typeof x === 'string' && x.length <= max && !x.includes('\0') ? x : fail('invalid text');
}
function id(x: unknown): string { const v = text(x, 200); return v.trim() ? v : fail('empty identity'); }
function integer(x: unknown, min = 0): number { return typeof x === 'number' && Number.isSafeInteger(x) && x >= min ? x : fail('invalid integer'); }
function hash(x: unknown): string { return typeof x === 'string' && /^[a-f0-9]{64}$/.test(x) ? x : fail('invalid SHA-256'); }
export function utf16Boundary(text: string, at: number): boolean {
  return Number.isSafeInteger(at) && at >= 0 && at <= text.length && !(at > 0 && at < text.length && /[\uD800-\uDBFF]/.test(text[at - 1]) && /[\uDC00-\uDFFF]/.test(text[at]));
}
export function validateSourceSpan(value: unknown): SourceSpan {
  const v = object(value); exactKeys(v, ['start_utf16', 'end_utf16', 'exact_quote', 'prefix', 'suffix']);
  const start_utf16 = integer(v.start_utf16), end_utf16 = integer(v.end_utf16);
  const exact_quote = text(v.exact_quote), prefix = text(v.prefix), suffix = text(v.suffix);
  if (!exact_quote || end_utf16 - start_utf16 !== exact_quote.length) fail('invalid quote range');
  return {start_utf16, end_utf16, exact_quote, prefix, suffix};
}
export function checkSourceSpan(span: SourceSpan, original: string): void {
  if (!utf16Boundary(original, span.start_utf16) || !utf16Boundary(original, span.end_utf16) ||
      original.slice(span.start_utf16, span.end_utf16) !== span.exact_quote ||
      !original.slice(0, span.start_utf16).endsWith(span.prefix) ||
      !original.slice(span.end_utf16).startsWith(span.suffix)) fail('quote/range/context mismatch');
}
export function spanAt(text: string, start: number, end: number): SourceSpan {
  if (!utf16Boundary(text, start) || !utf16Boundary(text, end) || end <= start) fail('invalid UTF-16 boundary');
  let from = Math.max(0, start - 40), to = Math.min(text.length, end + 40);
  if (!utf16Boundary(text, from)) from--;
  if (!utf16Boundary(text, to)) to++;
  return validateSourceSpan({start_utf16: start, end_utf16: end, exact_quote: text.slice(start, end), prefix: text.slice(from, start), suffix: text.slice(end, to)});
}
export function parseSourceDescriptor(value: unknown): SourceDescriptor {
  const v = object(value);
  if (v.contract_version !== 1) fail('unsupported source version');
  const project_id = id(v.project_id);
  if (v.kind === 'manuscript') {
    exactKeys(v, ['contract_version', 'kind', 'precision', 'project_id', 'anchor']);
    if (v.precision !== 'passage') fail('invalid precision');
    const a = object(v.anchor);
    exactKeys(a, ['anchor_id','project_id','scene_id','scene_revision','start_block_id','end_block_id','start_utf16','end_utf16','exact_quote','prefix','suffix','source_content_hash','resolution_status']);
    for (const key of ['anchor_id','project_id','scene_id','start_block_id','end_block_id']) id(a[key]);
    integer(a.scene_revision, 1); hash(a.source_content_hash);
    validateSourceSpan({start_utf16:a.start_utf16,end_utf16:a.end_utf16,exact_quote:a.exact_quote,prefix:a.prefix,suffix:a.suffix});
    if (a.project_id !== project_id || a.start_block_id !== a.end_block_id || !['exact','relocated','stale','ambiguous','source_removed'].includes(a.resolution_status as string)) fail('invalid manuscript anchor');
  } else if (v.kind === 'reference') {
    id(v.reference_id); integer(v.revision, 1);
    if (v.precision === 'document') {
      exactKeys(v, ['contract_version','kind','precision','project_id','reference_id','revision']);
    } else if (v.precision === 'passage') {
      exactKeys(v, ['contract_version','kind','precision','project_id','reference_id','revision','content_hash','section','span']);
      hash(v.content_hash); const section = object(v.section);
      exactKeys(section, ['id','start_utf16','end_utf16']);
      integer(section.start_utf16); integer(section.end_utf16, 1);
      if (section.id !== `section:${section.start_utf16}:${section.end_utf16}`) fail('invalid section identity');
      const span = validateSourceSpan(v.span);
      if ((section.start_utf16 as number) > span.start_utf16 || (section.end_utf16 as number) < span.end_utf16) fail('quote outside section');
    } else fail('invalid reference precision');
  } else if (v.kind === 'author_message') {
    exactKeys(v, ['contract_version','kind','precision','project_id','message_id','created_at','span']);
    if (v.precision !== 'passage') fail('invalid precision');
    id(v.message_id); integer(v.created_at); validateSourceSpan(v.span);
  } else fail('unsupported source kind');
  return structuredClone(v) as unknown as SourceDescriptor;
}
export function manuscriptSource(anchor: EvidenceAnchor): ManuscriptSource {
  return parseSourceDescriptor({contract_version:1,kind:'manuscript',precision:'passage',project_id:anchor.project_id,anchor}) as ManuscriptSource;
}
export function referenceDocumentSource(project_id: string, reference_id: string, revision: number): ReferenceDocumentSource {
  return parseSourceDescriptor({contract_version:1,kind:'reference',precision:'document',project_id,reference_id,revision}) as ReferenceDocumentSource;
}
/** This constructor takes a stored message, never a role field in model output.
 * The full literal author message is pinned. Its stable ID is its immutable
 * version; no fake scene revision, fabricated hash, or semantic certainty.
 */
export function authorMessageSource(project_id: string, message: ConversationMessage): AuthorMessageSource {
  if (message.role !== 'author') fail('not an author message');
  return parseSourceDescriptor({contract_version:1,kind:'author_message',precision:'passage',project_id,message_id:message.id,created_at:message.created_at,span:spanAt(message.text,0,message.text.length)}) as AuthorMessageSource;
}
/** Exact references use SHA-256 over the preserved imported UTF-8 text.
 * Do not use the existing anchor helper's non-cryptographic fallback here. */
export async function sourceTextHash(text: string): Promise<string> {
  if (!globalThis.crypto?.subtle) fail('SHA-256 unavailable');
  return Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text))), b => b.toString(16).padStart(2,'0')).join('');
}
export async function referencePassageSource(project_id: string, reference: SourceCatalog['references'][number], start: number, end: number, sectionStart = 0, sectionEnd = reference.text.length): Promise<ReferencePassageSource> {
  if (!utf16Boundary(reference.text, sectionStart) || !utf16Boundary(reference.text, sectionEnd)) fail('invalid section boundary');
  return parseSourceDescriptor({contract_version:1,kind:'reference',precision:'passage',project_id,reference_id:reference.id,revision:reference.revision,content_hash:await sourceTextHash(reference.text),section:{id:`section:${sectionStart}:${sectionEnd}`,start_utf16:sectionStart,end_utf16:sectionEnd},span:spanAt(reference.text,start,end)}) as ReferencePassageSource;
}
export function checkAuthorMessageSource(value: SourceDescriptor, catalog: Pick<SourceCatalog,'project_id'|'messages'>): AuthorMessageSource {
  const source = parseSourceDescriptor(value);
  if (source.kind !== 'author_message' || source.project_id !== catalog.project_id) fail('wrong author-message authority');
  const message = catalog.messages.find(m => m.id === source.message_id && m.role === 'author' && m.created_at === source.created_at);
  if (!message) fail('missing actual author message');
  checkSourceSpan(source.span, message.text);
  // Decisions attach to the entire message, not a cherry-picked imperative
  // from a quoted passage or a tentative sentence with its qualifier removed.
  if (source.span.start_utf16 !== 0 || source.span.end_utf16 !== message.text.length) fail('author authority requires the full message');
  return source;
}
export async function resolveSource(value: SourceDescriptor, catalog: SourceCatalog): Promise<SourceResolution> {
  const source = parseSourceDescriptor(value);
  if (source.project_id !== catalog.project_id) fail('wrong project');
  if (source.kind === 'author_message') {
    checkAuthorMessageSource(source, catalog); return {precision:'passage', currentness:catalog.messages.find(m=>m.id===source.message_id)?.removed?'historical':'current'};
  }
  if (source.kind === 'reference') {
    const ref = catalog.references.find(r => r.id === source.reference_id && r.revision === source.revision);
    if (!ref) fail('reference version unavailable');
    if (source.precision === 'passage') {
      if (await sourceTextHash(ref.text) !== source.content_hash) fail('reference hash mismatch');
      if (!utf16Boundary(ref.text, source.section.start_utf16) || !utf16Boundary(ref.text, source.section.end_utf16)) fail('section outside source');
      checkSourceSpan(source.span, ref.text);
    }
    return {precision:source.precision,currentness:referenceStatus(catalog.references,catalog.reference_library,ref.id)};
  }
  const a = source.anchor;
  const snap = catalog.snapshots.find(s => s.scene_id === a.scene_id && s.revision === a.scene_revision && s.content_hash === a.source_content_hash);
  if (!snap) fail('immutable manuscript source unavailable');
  const doc = parseDoc(snap.head_json); if (!doc) fail('invalid snapshot');
  const block = blocksFromDoc(doc).find(b => b.uid === a.start_block_id); if (!block) fail('unknown source block');
  checkSourceSpan({start_utf16:a.start_utf16,end_utf16:a.end_utf16,exact_quote:a.exact_quote,prefix:a.prefix,suffix:a.suffix}, block.text);
  const head = catalog.scenes.find(s => s.scene_id === a.scene_id);
  return {precision:'passage',currentness:!head || head.deleted ? 'removed' : head.revision === a.scene_revision && head.content_hash === a.source_content_hash ? 'current' : 'historical'};
}
/** Missing optional fields remain missing on legacy records. Document links
 * are projections of reference_ids, not written-back pretend exact evidence. */
export function cardSourceDescriptors(project_id: string, card: {reference_ids:string[];source_refs?:SourceDescriptor[]}, references: SourceCatalog['references']): SourceDescriptor[] {
  const out = (card.source_refs ?? []).map(parseSourceDescriptor);
  for (const reference_id of card.reference_ids) {
    if (out.some(s => s.kind === 'reference' && s.reference_id === reference_id)) continue;
    const r = references.find(x => x.id === reference_id); if (!r) fail('unknown legacy reference');
    out.push(referenceDocumentSource(project_id, reference_id, r.revision));
  }
  return out;
}
export function workspaceSourceDescriptors(w: AuthorWorkspace): SourceDescriptor[] {
  return [...Object.values(w.brief).flatMap(e => e?.decision_source ? [e.decision_source] : []),
    ...w.documentation.cards.flatMap(c => c.source_refs ?? []),
    ...w.messages.flatMap(m=>m.evidence?.citations.map(c=>c.source)??[]),
    ...w.documentation.clarifications.flatMap(c => c.author_source ? [c.author_source] : [])];
}
export async function validateWorkspaceSourceContracts(w: AuthorWorkspace, catalog: SourceCatalog): Promise<void> {
  const library=validateReferenceLibrary(w.documentation.library,w.documentation.references);
  for(const change of library.changes)if(change.project_id!==catalog.project_id)fail('reference event belongs to another project');
  for(const r of w.documentation.references)if(r.content_hash&&await sourceTextHash(r.text)!==r.content_hash)fail('reference hash mismatch');
  catalog={...catalog,reference_library:library};
  for (const source of workspaceSourceDescriptors(w)) await resolveSource(source, catalog);
}
/** A source message cannot be silently rewritten under an existing ID. Removing
 * an unreferenced message is not prohibited here; referenced removal fails the
 * source validation. P02/P04 will own explicit source-retention actions. */
export function preserveMessageIdentity(before: AuthorWorkspace, after: AuthorWorkspace): void {
  for (const old of before.messages) {
    const next = after.messages.find(m => m.id === old.id);
    if(JSON.stringify(old.removed)!==JSON.stringify(next?.removed)&&after.chat_memory)fail('message changes must invalidate compacted context');
    if (next && (next.role !== old.role || next.text !== old.text || next.created_at !== old.created_at || next.provider !== old.provider || JSON.stringify(next.evidence??null)!==JSON.stringify(old.evidence??null))) fail('conversation message identity cannot be rewritten');
  }
}
/** Only a conservative safeguard against clear speculation. This is not a
 * semantic author-intent detector. Unknown phrasing is not a verified decision. */
export function messageIsTentative(message: string): boolean {
  return /\b(maybe|perhaps|possibly|what if|might|could we|considering|not decided|haven['’]t decided|hypothetically|for example)\b/i.test(message) || message.trim().endsWith('?');
}
