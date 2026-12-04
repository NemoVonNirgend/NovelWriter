/** The names the book's story records know, where they occur in prose, and a
 *  local check for names that look like slips of one another ("Tomas" /
 *  "Thomas"). Everything here runs on this computer from saved text and the
 *  notebook; nothing is sent anywhere and nothing changes the prose. */
import { blocksFromDoc, parseDoc } from './editorProjection';
import { effectiveEntity, effectiveFact } from './documentation';
import type { ProjectState } from './types';
import type { AuthorWorkspace } from './workspace';
import type { CommentScope, WordingOccurrence } from './comments';

export interface StoryName {
  /** `entity:<id>` or `card:<id>`. */
  key: string;
  /** The name to show. */
  label: string;
  kind: string;
  /** Every way the record is written in prose: the label, the recorded name, aliases. */
  names: string[];
  /** One or two lines for a hover card. */
  summary: string;
}
const KIND: Record<string, string> = { character: 'Character', place: 'Place', item: 'Thing', organization: 'Group', other: 'Story record', world_rule: 'Rule of the world', note: 'Note' };
const human = (v: string) => v.replace(/[_-]+/g, ' ').trim();
const clip = (v: string, n: number) => v.length > n ? `${v.slice(0, n - 1).trimEnd()}…` : v;
const usable = (n: string) => n.trim().length >= 2 && /\p{L}/u.test(n);

/** People, places and things from the story records and the author's own cards. */
export function storyNames(state: Pick<ProjectState, 'entities' | 'facts'>, w: Pick<AuthorWorkspace, 'documentation' | 'entity_profiles'>): StoryName[] {
  const out: StoryName[] = [], taken = new Set<string>();
  const facts = state.facts.map(f => effectiveFact(f, w as AuthorWorkspace)).filter(f => f.review_status !== 'disputed' && f.review_status !== 'superseded');
  for (const raw of state.entities) {
    if (raw.review_status === 'superseded' || raw.review_status === 'disputed') continue;
    const e = effectiveEntity(raw, w as AuthorWorkspace), profile = w.entity_profiles.find(p => p.entity_id === e.entity_id);
    // Same precedence as the story records list: a clarified name, then the author's preferred name.
    const clarified = w.documentation.clarifications.find(c => c.target === 'entity' && c.target_id === raw.entity_id)?.value;
    const label = (clarified || profile?.preferred_name || e.name).trim();
    const names = [...new Set([label, e.name, raw.name, ...e.aliases].map(n => n.trim()).filter(usable))];
    if (!names.length) continue;
    const known = facts.filter(f => f.subject_entity_id === e.entity_id).slice(0, 3).map(f => `${human(f.predicate)}: ${f.author_value ?? f.value}`);
    const summary = clip([profile?.notes, e.description, known.join('; ')].filter(Boolean).join(' · '), 240);
    out.push({ key: `entity:${e.entity_id}`, label, kind: KIND[e.kind] ?? 'Story record', names, summary });
    for (const n of names) taken.add(n.toLowerCase());
  }
  for (const c of w.documentation.cards) {
    if (c.kind !== 'character' && c.kind !== 'place' && c.kind !== 'item') continue;
    const name = c.name.trim(); if (!usable(name) || taken.has(name.toLowerCase())) continue;
    taken.add(name.toLowerCase());
    out.push({ key: `card:${c.id}`, label: name, kind: KIND[c.kind], names: [name], summary: clip(c.text.replace(/\s+/g, ' ').trim(), 240) });
  }
  return out;
}

const WORD = /[\p{L}\p{N}]/u;
export interface NameMatch { from: number; to: number; name: StoryName }
/** Whole-word occurrences of known names in a paragraph. Longer names win, so
 *  "Elias Vane" is one match rather than "Elias" inside it. */
export function findNames(text: string, names: StoryName[]): NameMatch[] {
  const forms = names.flatMap(name => name.names.map(form => ({ form, name }))).sort((a, b) => b.form.length - a.form.length);
  const out: NameMatch[] = [];
  for (const { form, name } of forms) {
    for (let at = text.indexOf(form); at !== -1; at = text.indexOf(form, at + form.length)) {
      const to = at + form.length;
      if ((at > 0 && WORD.test(text[at - 1])) || (to < text.length && WORD.test(text[to]))) continue;
      if (out.some(m => at < m.to && m.from < to)) continue;
      out.push({ from: at, to, name });
    }
  }
  return out.sort((a, b) => a.from - b.from);
}

/** Records whose name begins with (or contains a word beginning with) what was typed. */
export function matchNames(query: string, names: StoryName[], limit = 8): StoryName[] {
  const q = query.trim().toLowerCase();
  const score = (n: StoryName) => Math.min(...n.names.map(form => { const f = form.toLowerCase(); return !q || f.startsWith(q) ? 0 : f.split(/\s+/).some(p => p.startsWith(q)) ? 1 : f.includes(q) ? 2 : 9; }));
  return names.map(n => ({ n, s: score(n) })).filter(x => x.s < 9).sort((a, b) => a.s - b.s || a.n.label.localeCompare(b.n.label)).slice(0, limit).map(x => x.n);
}

// ── Name consistency ─────────────────────────────────────────────────────────
export interface NameVariant {
  /** What a dismissal is stored under: `names: thomas / tomas`. */
  key: string;
  /** The usual spelling and how often it is used. */
  usual: { text: string; count: number };
  /** The rarer spelling, which may be a slip. */
  rare: { text: string; count: number };
  /** True when the usual spelling is a name in the story records. */
  known: boolean;
  occurrences: WordingOccurrence[];
}
export const nameVariantKey = (a: string, b: string) => `names: ${[a.toLowerCase(), b.toLowerCase()].sort().join(' / ')}`;

/** Edit distance with adjacent swaps, stopping early past `max`. */
function distance(a: string, b: string, max: number): number {
  if (Math.abs(a.length - b.length) > max) return max + 1;
  let prev2: number[] = [], prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const row = [i]; let best = i;
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      let v = Math.min(prev[j] + 1, row[j - 1] + 1, prev[j - 1] + cost);
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) v = Math.min(v, prev2[j - 2] + 1);
      row.push(v); if (v < best) best = v;
    }
    if (best > max) return max + 1;
    prev2 = prev; prev = row;
  }
  return prev[b.length];
}
const CAPITAL = /\p{Lu}[\p{L}]*(?:[-'’][\p{L}]+)*/gu, LOWER = /(?<![\p{L}'’-])\p{Ll}[\p{L}]*/gu, CONTEXT = 48;

/** Capitalised words in saved scenes that are one slip away from a commoner
 *  one. Ordinary words (anything that also appears in lower case) are ignored,
 *  as are pairs the story records know as different names, and pairs the
 *  author has said are different (`dismissed`, normalised keys). */
export function nameVariants(state: Pick<ProjectState, 'chapters' | 'scenes'>, names: StoryName[], dismissed: ReadonlySet<string> = new Set(), scope: CommentScope = { kind: 'book' }): NameVariant[] {
  const chapterOrder = new Map(state.chapters.filter(c => !c.deleted).map(c => [c.chapter_id, c.order_index]));
  const scenes = state.scenes.filter(s => !s.deleted && s.head_json && chapterOrder.has(s.chapter_id))
    .sort((a, b) => chapterOrder.get(a.chapter_id)! - chapterOrder.get(b.chapter_id)! || a.order_index - b.order_index);
  const lower = new Set<string>(), seen = new Map<string, { count: number; at: WordingOccurrence[] }>();
  for (const scene of scenes) {
    const doc = parseDoc(scene.head_json); if (!doc) continue;
    for (const block of blocksFromDoc(doc)) {
      for (const m of block.text.matchAll(LOWER)) lower.add(m[0]);
      if (!block.uid) continue;
      for (const m of block.text.matchAll(CAPITAL)) {
        const word = m[0].replace(/['’]s$/u, ''); if (word.length < 4) continue;
        const entry = seen.get(word) ?? { count: 0, at: [] }; entry.count++;
        if (entry.at.length < 50) entry.at.push({ scene_id: scene.scene_id, block_id: block.uid, from: m.index, to: m.index + word.length, text: word,
          before: block.text.slice(Math.max(0, m.index - CONTEXT), m.index), after: block.text.slice(m.index + word.length, m.index + word.length + CONTEXT) });
        seen.set(word, entry);
      }
    }
  }
  // Which record each known name-word belongs to.
  const owner = new Map<string, Set<string>>();
  for (const n of names) for (const form of n.names) for (const part of form.split(/[\s]+/)) { const k = part.toLowerCase(); (owner.get(k) ?? owner.set(k, new Set()).get(k)!).add(n.key); }
  const words = [...seen.keys()].filter(w => !lower.has(w.toLowerCase()) && !lower.has(w.toLowerCase().split(/['’]/)[0]) && w !== w.toUpperCase());
  const buckets = new Map<string, string[]>();
  for (const w of words) { const k = w[0].toLowerCase(); (buckets.get(k) ?? buckets.set(k, []).get(k)!).push(w); }
  const inScope = (id: string) => scope.kind === 'book' || (scope.kind === 'scene' ? id === scope.scene_id : state.scenes.some(s => s.scene_id === id && s.chapter_id === scope.chapter_id));
  const out: NameVariant[] = [];
  for (const group of buckets.values()) for (let i = 0; i < group.length; i++) for (let j = i + 1; j < group.length; j++) {
    let a = group[i], b = group[j];
    const la = a.toLowerCase(), lb = b.toLowerCase(); if (la === lb) continue;
    if (seen.get(a)!.count < seen.get(b)!.count) [a, b] = [b, a];           // a is the usual spelling
    const usual = seen.get(a)!, rare = seen.get(b)!;
    const short = Math.min(a.length, b.length), max = short >= 8 ? 2 : 1;
    if (distance(la, lb, max) > max) continue;
    if (/^(?:e?s)$/.test(la.length > lb.length ? la.slice(lb.length) : lb.slice(la.length)) && (la.startsWith(lb) || lb.startsWith(la))) continue; // plural or possessive
    const oa = owner.get(a.toLowerCase()), ob = owner.get(b.toLowerCase());
    if (oa && ob) continue;                                                  // both are recorded names: different people, or aliases of one
    const known = !!oa;
    // Without a record to lean on, only call it a slip when one spelling clearly dominates.
    if (!known && !(usual.count >= 3 && rare.count * 3 <= usual.count)) continue;
    if (ob && !oa) continue;                                                 // the rarer one is the recorded name: not our call
    const key = nameVariantKey(a, b); if (dismissed.has(key)) continue;
    const occurrences = rare.at.filter(o => inScope(o.scene_id)); if (!occurrences.length) continue;
    out.push({ key, usual: { text: a, count: usual.count }, rare: { text: b, count: rare.count }, known, occurrences });
  }
  return out.sort((x, y) => Number(y.known) - Number(x.known) || y.usual.count - x.usual.count || x.rare.text.localeCompare(y.rare.text));
}

// ── @-mentions in the chat ───────────────────────────────────────────────────
export interface MentionTarget { label: string; what: string }
/** The `@…` being typed just before the caret, if any. */
export function mentionAt(text: string, caret: number): { from: number; query: string } | null {
  const m = /(^|[\s(“"'])@([^\s@]{0,30}(?: [^\s@]{1,30}){0,2})$/u.exec(text.slice(0, caret));
  return m ? { from: m.index + m[1].length, query: m[2] } : null;
}
/** What can be pointed at: story records first, then scenes by title. */
export function mentionTargets(names: StoryName[], state: Pick<ProjectState, 'chapters' | 'scenes'>): MentionTarget[] {
  const chapters = new Map(state.chapters.filter(c => !c.deleted).map(c => [c.chapter_id, c]));
  const scenes = state.scenes.filter(s => !s.deleted && chapters.has(s.chapter_id) && usable(s.title))
    .sort((a, b) => chapters.get(a.chapter_id)!.order_index - chapters.get(b.chapter_id)!.order_index || a.order_index - b.order_index)
    .map(s => ({ label: s.title.trim(), what: `a scene in ${chapters.get(s.chapter_id)!.title}` }));
  const records = names.map(n => ({ label: n.label, what: `${/^[aeiou]/i.test(n.kind) ? 'an' : 'a'} ${n.kind.toLowerCase()} in the story records` }));
  const seen = new Set<string>();
  return [...records, ...scenes].filter(t => !seen.has(t.label.toLowerCase()) && !!seen.add(t.label.toLowerCase()));
}
export function matchMentions(query: string, targets: MentionTarget[], limit = 8): MentionTarget[] {
  const q = query.toLowerCase();
  const score = (t: MentionTarget) => { const f = t.label.toLowerCase(); return f.startsWith(q) ? 0 : f.split(/\s+/).some(p => p.startsWith(q)) ? 1 : 9; };
  return targets.map(t => ({ t, s: score(t) })).filter(x => x.s < 9).sort((a, b) => a.s - b.s).slice(0, limit).map(x => x.t);
}
/** A plain sentence saying what each `@Name` in the message points to, so the
 *  assistant (and the author, rereading the chat) knows which record was meant. */
export function mentionNote(text: string, targets: MentionTarget[]): string {
  const hit = [...targets].sort((a, b) => b.label.length - a.label.length).filter(t => {
    const at = text.indexOf(`@${t.label}`); if (at === -1) return false;
    const next = text[at + 1 + t.label.length]; return !next || !WORD.test(next);
  }).slice(0, 6);
  if (!hit.length) return '';
  const order = hit.sort((a, b) => text.indexOf(`@${a.label}`) - text.indexOf(`@${b.label}`));
  return `(@ points to: ${order.map(t => `${t.label}, ${t.what}`).join('; ')}.)`;
}
