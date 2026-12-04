/** Lorebooks: plain Markdown knowledge files that any book can attach.
 *
 * A lorebook is a file named `Something.lorebook.md`, kept by default in a
 * `Lorebooks` folder beside the author's books. Attaching one adds it to the
 * book's reference library, so the assistant searches and quotes it exactly
 * like any other reference when asked to check a passage. A lorebook can be
 * written by hand, built from a book's story records (for a sequel), or saved
 * from an answer the assistant gave. It never changes the prose. */
import { effectiveEntity, effectiveFact, MAX_REFERENCE_UNITS } from './documentation';
import type { ReferenceDocument } from './documentation';
import { activeReferences, referenceDocumentId } from './referenceLibrary';
import type { ProjectState } from './types';
import type { AuthorWorkspace } from './workspace';

export const LOREBOOK_SUFFIX = '.lorebook.md';
export const isLorebookName = (fileName: string) => fileName.length > LOREBOOK_SUFFIX.length && fileName.toLowerCase().endsWith(LOREBOOK_SUFFIX);
/** "Street racing.lorebook.md" → "Street racing". */
export const lorebookTitle = (fileName: string) => isLorebookName(fileName) ? fileName.slice(0, -LOREBOOK_SUFFIX.length) : fileName;
/** A file name the native side will also accept, or an error in plain words. */
export function lorebookFileName(name: string): string {
  // eslint-disable-next-line no-control-regex
  const cleaned = name.replace(/[\u0000-\u001f\\/:*?"<>|]/g, ' ').replace(/\s+/g, ' ').replace(/^[. ]+|[. ]+$/g, '');
  if (!cleaned || [...cleaned].length > 120) throw new Error('Give the lorebook a name of up to 120 characters.');
  return `${cleaned}${LOREBOOK_SUFFIX}`;
}
/** How many entries (second-level headings) a lorebook has. */
export const lorebookEntries = (markdown: string) => (markdown.match(/^##\s+\S/gm) ?? []).length;

const human = (v: string) => v.replace(/[_-]+/g, ' ').trim();
const oneLine = (v: string) => v.replace(/\s+/g, ' ').trim();
const heading = (v: string) => oneLine(v).replace(/^#+\s*/, '');

export interface LorebookChoice { people: boolean; places: boolean; things: boolean; notes: boolean }
export const EVERYTHING: LorebookChoice = { people: true, places: true, things: true, notes: true };

/** A lorebook of what this book's story records hold: people, places and
 *  things with their recorded details and the author's corrections, and the
 *  author's own notes and rules of the world. Details marked wrong, replaced
 *  records and other lorebooks' text are left out. */
export function lorebookFromRecords(title: string, state: Pick<ProjectState, 'entities' | 'facts' | 'project'>, w: AuthorWorkspace, choice: LorebookChoice = EVERYTHING): string {
  const facts = state.facts.map(f => effectiveFact(f, w)).filter(f => f.review_status !== 'disputed' && f.review_status !== 'superseded');
  type Entry = { name: string; lines: string[] };
  const groups: Record<'People' | 'Places' | 'Things and groups' | 'Rules and notes', Entry[]> = { People: [], Places: [], 'Things and groups': [], 'Rules and notes': [] };
  const group = (kind: string) => kind === 'character' ? 'People' : kind === 'place' ? 'Places' : kind === 'world_rule' || kind === 'note' ? 'Rules and notes' : 'Things and groups';
  const wanted = (g: keyof typeof groups) => g === 'People' ? choice.people : g === 'Places' ? choice.places : g === 'Things and groups' ? choice.things : choice.notes;
  const seen = new Map<string, Entry>();
  for (const raw of state.entities) {
    if (raw.review_status === 'superseded' || raw.review_status === 'disputed') continue;
    const e = effectiveEntity(raw, w); if (e.identity_target) continue;      // recorded as the same as another; that record carries it
    const profile = w.entity_profiles.find(p => p.entity_id === e.entity_id), clarified = w.documentation.clarifications.find(c => c.target === 'entity' && c.target_id === e.entity_id)?.value;
    const name = heading(clarified || profile?.preferred_name || e.name); if (!name) continue;
    const also = [...new Set([e.name, raw.name, ...e.aliases].map(oneLine).filter(n => n && n !== name))];
    const lines = [
      ...(also.length ? [`Also called: ${also.join(', ')}.`] : []),
      ...(profile?.notes.trim() ? [oneLine(profile.notes)] : []),
      ...(e.description?.trim() ? [oneLine(e.description)] : []),
      ...facts.filter(f => f.subject_entity_id === e.entity_id).map(f => `- ${human(f.predicate)}: ${oneLine(f.author_value ?? f.value)}${f.time_label ? ` (${oneLine(f.time_label)})` : ''}`),
    ];
    const g = group(e.kind), entry = { name, lines };
    seen.set(`${g}:${name.toLowerCase()}`, entry); groups[g].push(entry);
  }
  for (const c of w.documentation.cards) {
    // A card that only restates an attached reference belongs to that reference, not to this book.
    if (c.reference_ids.length && c.certainty !== 'author_intent') continue;
    const name = heading(c.name), text = c.text.trim(); if (!name) continue;
    const g = group(c.kind), existing = seen.get(`${g}:${name.toLowerCase()}`);
    if (existing) { if (text) existing.lines.push(text); continue; }
    const entry = { name, lines: text ? [text] : [] };
    seen.set(`${g}:${name.toLowerCase()}`, entry); groups[g].push(entry);
  }
  const out = [`# ${heading(title) || 'Lorebook'}`, '', `From the story records of “${oneLine(state.project.name)}”. Attach this lorebook to another book to carry its people, places and rules forward.`];
  for (const g of Object.keys(groups) as Array<keyof typeof groups>) {
    if (!wanted(g)) continue;
    for (const entry of groups[g].sort((a, b) => a.name.localeCompare(b.name))) {
      out.push('', `## ${entry.name}`, '', `Kind: ${g === 'People' ? 'person' : g === 'Places' ? 'place' : g === 'Things and groups' ? 'thing or group' : 'rule or note'}.`);
      if (entry.lines.length) out.push('', ...entry.lines);
    }
  }
  const text = `${out.join('\n')}\n`;
  if (lorebookEntries(text) === 0) throw new Error('There is nothing in this book’s story records to put in a lorebook yet.');
  if (text.length > MAX_REFERENCE_UNITS) throw new Error('This book’s story records are too long for one lorebook. Untick a kind and save it as two.');
  return text;
}

/** A lorebook from an answer the assistant gave. The first lines say where it
 *  came from, so anyone opening the file later knows to check it. */
export function lorebookFromAnswer(title: string, answer: string, when = new Date()): string {
  const body = answer.replace(/\r\n?/g, '\n').trim().replace(/^#\s+.*\n+/, '');     // our own title replaces the answer's
  if (!body) throw new Error('That answer has no text to save.');
  const text = `# ${heading(title) || 'Lorebook'}\n\nWritten by the AI assistant from its general knowledge on ${when.toISOString().slice(0, 10)}. It can be wrong or out of date: check anything your plot depends on, and correct this file freely.\n\n${body}\n`;
  if (text.length > MAX_REFERENCE_UNITS) throw new Error('That answer is too long for one lorebook.');
  return text;
}

/** What the assistant is asked when the author wants a lorebook on a subject. */
export function lorebookRequest(topic: string): string {
  return `Write a lorebook about: ${oneLine(topic)}.\n\nThis is background knowledge for fact-checking my novel, not story notes. Write it in Markdown as short entries, each under a "## " heading naming one thing (a term, a part, a rule, a procedure, a common mistake writers make). Under each heading give two to five plain factual sentences. Cover how it really works, the vocabulary people in that world actually use, and what would be wrong or implausible. Where you are unsure, or where it varies by place or period, say so in the entry. Do not invent details about my story, and do not change any notes.`;
}

export interface AttachedLorebook { reference: ReferenceDocument; document_id: string; title: string; entries: number }
/** Lorebooks currently attached to the book (active references named `*.lorebook.md`). */
export function attachedLorebooks(w: AuthorWorkspace): AttachedLorebook[] {
  return activeReferences(w).filter(r => isLorebookName(r.name))
    .map(r => ({ reference: r, document_id: referenceDocumentId(r), title: lorebookTitle(r.name), entries: lorebookEntries(r.text) }))
    .sort((a, b) => a.title.localeCompare(b.title));
}
/** Same text, ignoring line-ending and trailing-space differences between editors. */
export const sameLorebookText = (a: string, b: string) => a.replace(/^﻿/, '').replace(/\r\n?/g, '\n').trimEnd() === b.replace(/^﻿/, '').replace(/\r\n?/g, '\n').trimEnd();

// ── Series: books grouped on the opening page ────────────────────────────────
/** Books with a series name are grouped under it (newest series first, by its
 *  most recent book); the rest follow in their existing order. */
export function groupBySeries<B extends { path: string; modified_ms: number }>(books: readonly B[], series: Readonly<Record<string, string>>): Array<{ series: string | null; books: B[] }> {
  const named = new Map<string, B[]>(), loose: B[] = [];
  for (const b of books) { const s = series[b.path]?.trim(); if (s) (named.get(s) ?? named.set(s, []).get(s)!).push(b); else loose.push(b); }
  const groups = [...named.entries()].map(([name, list]) => ({ series: name as string | null, books: list }))
    .sort((a, b) => Math.max(...b.books.map(x => x.modified_ms)) - Math.max(...a.books.map(x => x.modified_ms)));
  return loose.length ? [...groups, { series: null, books: loose }] : groups;
}
/** Set or (with an empty name) clear a book's series; the newest 500 are kept. */
export function withSeries(all: Readonly<Record<string, string>>, path: string, name: string): Record<string, string> {
  const rest = Object.entries(all).filter(([p]) => p !== path).slice(-499), clean = name.replace(/\s+/g, ' ').trim().slice(0, 80);
  return Object.fromEntries(clean ? [...rest, [path, clean]] : rest);
}
