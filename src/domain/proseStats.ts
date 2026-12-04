/** Figures about the prose itself, worked out on this computer from saved
 *  scenes: how long the sentences run, how much is dialogue, which words and
 *  phrases repeat. They describe; they do not judge. Nothing is sent anywhere. */
import { blocksFromDoc, parseDoc } from './editorProjection';
import type { ProjectState } from './types';
import type { CommentScope } from './comments';

export interface StatPlace { scene_id: string; block_id: string; from: number; to: number; text: string }
export interface Tally { text: string; count: number }
export interface ProseStats {
  scenes: number; paragraphs: number; words: number; sentences: number;
  /** Words per sentence. */
  average: number; median: number;
  /** Sentence counts by length: 1–5, 6–10, 11–20, 21–30, 31–45, 46+ words. */
  spread: Array<{ label: string; count: number }>;
  longest: Array<StatPlace & { words: number }>;
  /** Share of words inside quotation marks, 0–1. */
  dialogue: number;
  /** Minutes at 250 words a minute. */
  readingMinutes: number;
  repeated: Tally[]; phrases: Tally[]; adverbs: Tally[]; adverbTotal: number;
  /** Words that often hold the reader at a distance or pad a line. */
  filters: Tally[];
  /** Paragraph openers used several times ("He", "She", "The"). */
  openers: Tally[];
}
const BUCKETS: ReadonlyArray<readonly [string, number]> = [['1–5', 5], ['6–10', 10], ['11–20', 20], ['21–30', 30], ['31–45', 45], ['46+', Infinity]];
const STOP = new Set('a about after again all also am an and any are as at back be because been before being but by can could did do does down each even for from get go got had has have he her here hers him his how i if in into is it its just like me more most my no not now of off on once one only or other our out over own said she so some such than that the their them then there these they this those through to too under up upon us very was we were what when where which while who whom why will with would you your yours'.split(' '));
const FILTERS = ['just', 'very', 'really', 'quite', 'rather', 'somewhat', 'suddenly', 'seemed', 'seem', 'seems', 'felt', 'feel', 'saw', 'heard', 'noticed', 'realized', 'realised', 'wondered', 'watched', 'looked', 'began', 'started', 'that', 'then', 'almost', 'nearly', 'actually', 'basically', 'literally'];
const NOT_ADVERBS = new Set(['only', 'early', 'family', 'belly', 'holy', 'ugly', 'lonely', 'lovely', 'likely', 'silly', 'jelly', 'bully', 'rely', 'reply', 'apply', 'supply', 'fly', 'july', 'italy', 'ally', 'rally', 'tally', 'folly', 'jolly', 'lily', 'oily', 'wily', 'daily', 'ghastly', 'friendly', 'elderly', 'curly', 'hilly', 'chilly', 'smelly', 'woolly', 'bubbly', 'burly', 'butterfly', 'assembly', 'anomaly', 'monopoly', 'homily', 'melancholy']);
const WORD = /[\p{L}\p{N}]+(?:['’][\p{L}]+)*/gu;
const top = (m: Map<string, number>, limit: number, min = 2): Tally[] => [...m.entries()].filter(([, n]) => n >= min).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).slice(0, limit).map(([text, count]) => ({ text, count }));
const bump = (m: Map<string, number>, k: string) => m.set(k, (m.get(k) ?? 0) + 1);

/** Sentences of a paragraph as [from, to) ranges. */
export function sentences(text: string): Array<[number, number]> {
  const out: Array<[number, number]> = []; let from = 0;
  const push = (to: number) => { let a = from; while (a < to && /\s/.test(text[a])) a++; if (to > a && /[\p{L}\p{N}]/u.test(text.slice(a, to))) out.push([a, to]); from = to; };
  for (const m of text.matchAll(/[.!?…]+["'”’)\]]*(?=\s|$)/gu)) push(m.index + m[0].length);
  if (from < text.length) push(text.length);
  return out;
}
/** Words inside “…” or "…"; an unclosed quote runs to the end of the paragraph (speech continuing into the next). */
export function dialogueWords(text: string): number {
  let inside = 0;
  for (const m of text.matchAll(/“[^”]*(?:”|$)|"[^"]*(?:"|$)/gu)) inside += (m[0].match(WORD) ?? []).length;
  return inside;
}

export function proseStats(state: Pick<ProjectState, 'chapters' | 'scenes'>, scope: CommentScope = { kind: 'book' }): ProseStats {
  const chapterOrder = new Map(state.chapters.filter(c => !c.deleted).map(c => [c.chapter_id, c.order_index]));
  const scenes = state.scenes.filter(s => !s.deleted && s.head_json && chapterOrder.has(s.chapter_id))
    .filter(s => scope.kind === 'book' || (scope.kind === 'chapter' ? s.chapter_id === scope.chapter_id : s.scene_id === scope.scene_id))
    .sort((a, b) => chapterOrder.get(a.chapter_id)! - chapterOrder.get(b.chapter_id)! || a.order_index - b.order_index);
  const lengths: number[] = [], longest: ProseStats['longest'] = [];
  const words = new Map<string, number>(), phrases = new Map<string, number>(), adverbs = new Map<string, number>(), filters = new Map<string, number>(), openers = new Map<string, number>();
  let total = 0, spoken = 0, paragraphs = 0, counted = 0;
  for (const scene of scenes) {
    const doc = parseDoc(scene.head_json); if (!doc) continue; counted++;
    for (const block of blocksFromDoc(doc)) {
      if (block.kind !== 'p' || !block.text.trim()) continue;
      paragraphs++;
      const tokens = (block.text.match(WORD) ?? []).map(w => w.toLowerCase().replace(/’/g, "'"));
      total += tokens.length; spoken += dialogueWords(block.text);
      if (tokens[0]) bump(openers, block.text.match(WORD)![0]);
      for (const [i, w] of tokens.entries()) {
        if (FILTERS.includes(w)) bump(filters, w);
        if (w.length > 4 && w.endsWith('ly') && !NOT_ADVERBS.has(w)) bump(adverbs, w);
        if (w.length >= 4 && !STOP.has(w) && !/^\d+$/.test(w)) bump(words, w);
        if (i + 2 < tokens.length) { const three = tokens.slice(i, i + 3); if (three.some(t => !STOP.has(t))) bump(phrases, three.join(' ')); }
      }
      for (const [from, to] of sentences(block.text)) {
        const n = (block.text.slice(from, to).match(WORD) ?? []).length; if (!n) continue;
        lengths.push(n);
        if (block.uid) { longest.push({ scene_id: scene.scene_id, block_id: block.uid, from, to, text: block.text.slice(from, to), words: n }); longest.sort((a, b) => b.words - a.words); if (longest.length > 8) longest.pop(); }
      }
    }
  }
  const sorted = [...lengths].sort((a, b) => a - b), mid = sorted.length >> 1;
  let low = 0;
  const spread = BUCKETS.map(([label, max]) => { const count = lengths.filter(n => n > low && n <= max).length; low = max; return { label, count }; });
  // A phrase that is only ever part of a longer repeated phrase adds nothing; keep the list short and distinct.
  return {
    scenes: counted, paragraphs, words: total, sentences: lengths.length,
    average: lengths.length ? Math.round((lengths.reduce((a, b) => a + b, 0) / lengths.length) * 10) / 10 : 0,
    median: sorted.length ? (sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2) : 0,
    spread, longest, dialogue: total ? Math.min(1, spoken / total) : 0, readingMinutes: Math.round(total / 250),
    repeated: top(words, 25, 3), phrases: top(phrases, 15, 3), adverbs: top(adverbs, 15, 2), adverbTotal: [...adverbs.values()].reduce((a, b) => a + b, 0),
    filters: top(filters, 15, 1), openers: top(openers, 8, 3),
  };
}
