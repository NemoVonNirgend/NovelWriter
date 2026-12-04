/** Direct edits to story records by the author (UX plan stage 4).
 *
 * Every function mutates a workspace draft inside the store's `change`, so an
 * edit is saved, revisioned and exported exactly like any other notebook
 * change. An edited record becomes the author's: automatic maintenance will
 * not overwrite or remove it (see `applyDocumentationUpdates`), and a later
 * differing reading by the assistant is kept as a suggestion beside it.
 * Nothing here can touch manuscript prose. */
import type { AuthorWorkspace, BriefField, SceneLabel, SceneNote, StoryBeat, StoryThread } from './workspace';
import type { NotebookCard, Publication } from './documentation';
import { markAuthorEdit, PUBLICATION_TEXT, recordDocumentationEvent, releaseAuthorEdit } from './documentation';

const uid = () => crypto.randomUUID();
const clean = (s: string, max: number) => s.replaceAll('\0', '').trim().slice(0, max);
const log = (w: AuthorWorkspace, target: string, before: unknown, after: unknown) =>
  recordDocumentationEvent(w, 'author', 'manual', target, 'Edited by the author', before, after);
const dropSuggestions = (w: AuthorWorkspace, target: string) => {
  if (w.documentation.suggestions) w.documentation.suggestions = w.documentation.suggestions.filter(g => g.target !== target);
};

/** Set, change or (with empty text) clear one "About the book" entry. */
export function editBrief(w: AuthorWorkspace, field: BriefField, text: string): void {
  const before = w.brief[field] ?? null, next = clean(text, 12_000);
  if (!next) delete w.brief[field];
  else w.brief[field] = { text: next, status: before?.status === 'decided' || before?.status === 'open' ? before.status : 'tentative', origin: 'author' };
  log(w, `brief:${field}`, before, w.brief[field] ?? null);
  dropSuggestions(w, `brief:${field}`);
}

export type ThreadInput = Pick<StoryThread, 'title' | 'question' | 'notes' | 'importance' | 'status'> & Pick<StoryThread,'category'>;
export function saveThread(w: AuthorWorkspace, input: ThreadInput, id?: string): string {
  const existing = id ? w.threads.find(t => t.id === id) : undefined;
  const title = clean(input.title, 500); if (!title) throw new Error('Give the thread a title.');
  const next: StoryThread = { ...(existing ?? {}),...(input.category?{category:input.category}:{}), id: existing?.id ?? uid(), title, question: clean(input.question, 12_000), notes: clean(input.notes, 12_000), importance: input.importance, status: input.status };
  log(w, `thread:${next.id}`, existing ?? null, next);
  if (existing) { Object.assign(existing, next); delete existing.reference_epoch; } else w.threads.push(next);
  markAuthorEdit(w, `thread:${next.id}`); dropSuggestions(w, `thread:${next.id}`);
  return next.id;
}
export function removeThread(w: AuthorWorkspace, id: string): void {
  const existing = w.threads.find(t => t.id === id); if (!existing) return;
  w.threads = w.threads.filter(t => t.id !== id);
  for (const r of [...w.beats, ...w.links]) if (r.thread_id === id) r.thread_id = null;
  releaseAuthorEdit(w, `thread:${id}`);
  log(w, `thread:${id}`, existing, null);
}

export type BeatInput = Pick<StoryBeat, 'title' | 'description' | 'scene_id' | 'time_label' | 'layer'>;
/** A timeline event. New ones are the author's plan or observation; an edited
 *  one keeps its evidence links but becomes the author's wording. */
export function saveBeat(w: AuthorWorkspace, input: BeatInput, id?: string): string {
  const existing = id ? w.beats.find(b => b.id === id) : undefined;
  const title = clean(input.title, 500); if (!title) throw new Error('Give the event a title.');
  const next: StoryBeat = {
    ...(existing ?? { status: input.scene_id ? 'drafted' : 'planned', chronology: null, thread_id: null, importance: 'supporting', sources: [], created_at: Date.now() }),
    id: existing?.id ?? uid(), title, description: clean(input.description, 12_000), scene_id: input.scene_id, time_label: clean(input.time_label, 500),
    layer: input.layer, origin: 'author', accepted: true,
  };
  log(w, `beat:${next.id}`, existing ?? null, next);
  if (existing) { Object.assign(existing, next); delete existing.reference_epoch; } else w.beats.push(next);
  dropSuggestions(w, `beat:${next.id}`);
  return next.id;
}
/** An event the assistant observed becomes a recorded one the author owns, keeping its evidence. */
export function adoptObservedBeat(w: AuthorWorkspace, observed: Pick<StoryBeat, 'title' | 'description' | 'scene_id' | 'sources'>): string {
  const beat: StoryBeat = { id: uid(), title: clean(observed.title, 500), description: clean(observed.description, 12_000), layer: 'manuscript', status: 'drafted', scene_id: observed.scene_id, time_label: '', chronology: null, thread_id: null, importance: 'supporting', origin: 'author', accepted: true, sources: structuredClone(observed.sources), created_at: Date.now() };
  w.beats.push(beat); log(w, `beat:${beat.id}`, null, beat);
  return beat.id;
}
export function removeBeat(w: AuthorWorkspace, id: string): void {
  const existing = w.beats.find(b => b.id === id); if (!existing) return;
  w.beats = w.beats.filter(b => b.id !== id); dropSuggestions(w, `beat:${id}`);
  log(w, `beat:${id}`, existing, null);
}

export type SceneNoteInput = Pick<SceneNote, 'pov' | 'time_label' | 'purpose' | 'notes'>;
export function saveSceneNote(w: AuthorWorkspace, sceneId: string, input: SceneNoteInput): void {
  const existing = w.scene_notes.find(n => n.scene_id === sceneId);
  const next: SceneNote = { ...(existing ?? { scene_id: sceneId, chronology: null, status: 'draft', author_summary: '' }),
    pov: clean(input.pov, 500), time_label: clean(input.time_label, 500), purpose: clean(input.purpose, 12_000), notes: clean(input.notes, 12_000) };
  log(w, `scene_note:${sceneId}`, existing ?? null, next);
  // The author's own words do not depend on which reference documents are current.
  if (existing) { Object.assign(existing, next); delete existing.reference_epoch; } else w.scene_notes.push(next);
  markAuthorEdit(w, `scene_note:${sceneId}`); dropSuggestions(w, `scene_note:${sceneId}`);
}

export type SceneDetailsInput = Pick<SceneNote, 'pov' | 'time_label' | 'status' | 'author_summary'> & { label: SceneLabel | null; target_words: number | null };
/** The planning details on a scene's card: the author's own synopsis, status,
 *  point of view, colour and target length. Notes and purpose are untouched. */
export function saveSceneDetails(w: AuthorWorkspace, sceneId: string, input: SceneDetailsInput): void {
  const existing = w.scene_notes.find(n => n.scene_id === sceneId);
  const target = input.target_words === null ? null : Math.round(input.target_words);
  if (target !== null && (!Number.isFinite(target) || target < 1 || target > 1_000_000)) throw new Error('A target length is a number of words between 1 and 1,000,000.');
  const next: SceneNote = { ...(existing ?? { scene_id: sceneId, chronology: null, purpose: '', notes: '' }),
    pov: clean(input.pov, 500), time_label: clean(input.time_label, 500), status: input.status, author_summary: clean(input.author_summary, 12_000) };
  if (input.label) next.label = input.label; else delete next.label;
  if (target !== null) next.target_words = target; else delete next.target_words;
  log(w, `scene_note:${sceneId}`, existing ?? null, next);
  if (existing) { for (const k of ['label', 'target_words'] as const) delete existing[k]; Object.assign(existing, next); delete existing.reference_epoch; } else w.scene_notes.push(next);
  markAuthorEdit(w, `scene_note:${sceneId}`); dropSuggestions(w, `scene_note:${sceneId}`);
}

/** Front and back matter and layout choices, remembered with the book for the next export. */
export function savePublication(w: AuthorWorkspace, input: Publication): void {
  const next = { ...input } as Publication;
  for (const [key, max] of PUBLICATION_TEXT) (next as unknown as Record<string, string>)[key] = String(input[key] ?? '').replace(/\r\n?/g, '\n').slice(0, max);
  if (JSON.stringify(w.documentation.publication) === JSON.stringify(next)) return;
  w.documentation.publication = next;
}

export type CardInput = Pick<NotebookCard, 'kind' | 'name' | 'text'>;
/** A character, place, thing, world rule or free note. Saving it by hand marks
 *  it as the author's intent; its links to reference documents are kept. */
export function saveCard(w: AuthorWorkspace, input: CardInput, id?: string): string {
  const existing = id ? w.documentation.cards.find(c => c.id === id) : undefined;
  const name = clean(input.name, 500); if (!name) throw new Error('Give the note a name.');
  const next: NotebookCard = { ...(existing ?? { reference_ids: [] }), id: existing?.id ?? uid(), kind: input.kind, name, text: clean(input.text, 12_000), certainty: 'author_intent', updated_at: Date.now() };
  delete next.needs_refresh;
  log(w, `card:${next.id}`, existing ?? null, next);
  if (existing) Object.assign(existing, next); else w.documentation.cards.push(next);
  dropSuggestions(w, `card:${next.id}`);
  return next.id;
}
export function removeCard(w: AuthorWorkspace, id: string): void {
  const existing = w.documentation.cards.find(c => c.id === id); if (!existing) return;
  w.documentation.cards = w.documentation.cards.filter(c => c.id !== id); dropSuggestions(w, `card:${id}`);
  log(w, `card:${id}`, existing, null);
}

/** The name the author uses for a character/place/thing, and their own notes on it. */
export function setEntityProfile(w: AuthorWorkspace, entityId: string, preferredName: string, notes: string): void {
  const existing = w.entity_profiles.find(p => p.entity_id === entityId);
  const name = clean(preferredName, 500), text = clean(notes, 12_000);
  const before = existing ? { ...existing } : null;
  if (!name && !text) w.entity_profiles = w.entity_profiles.filter(p => p.entity_id !== entityId);
  else if (existing) { Object.assign(existing, { preferred_name: name, notes: text }); delete existing.reference_epoch; }
  else w.entity_profiles.push({ entity_id: entityId, preferred_name: name, notes: text });
  log(w, `entity:${entityId}`, before, w.entity_profiles.find(p => p.entity_id === entityId) ?? null);
}

/** Keep the author's version and drop the assistant's differing reading. */
export function dismissSuggestion(w: AuthorWorkspace, id: string): void {
  if (w.documentation.suggestions) w.documentation.suggestions = w.documentation.suggestions.filter(g => g.id !== id);
}
/** Take the assistant's reading. A single-text record (a brief entry) is
 *  replaced now; any other record is handed back to automatic maintenance,
 *  which rewrites it on its next pass. */
export function acceptSuggestion(w: AuthorWorkspace, id: string): void {
  const suggestion = w.documentation.suggestions?.find(g => g.id === id); if (!suggestion) return;
  const [kind, ...rest] = suggestion.target.split(':'); const key = rest.join(':');
  if (kind === 'brief' && suggestion.value !== undefined) {
    const field = key as BriefField, before = w.brief[field] ?? null;
    w.brief[field] = { text: suggestion.value, status: 'tentative', origin: 'assistant' };
    log(w, suggestion.target, before, w.brief[field]);
  } else if (kind === 'thread' || kind === 'scene_note') releaseAuthorEdit(w, suggestion.target);
  else if (kind === 'beat') { const b = w.beats.find(x => x.id === key); if (b) b.origin = 'assistant'; }
  else if (kind === 'link') { const l = w.links.find(x => x.id === key); if (l) l.origin = 'assistant'; }
  else if (kind === 'card') { const c = w.documentation.cards.find(x => x.id === key); if (c) c.certainty = 'tentative'; }
  dismissSuggestion(w, id);
}
