/** Combine the local proofreading layers for one block of prose. Pure: the
 *  caller supplies the dictionary, common-word list and scene-wide context. */
import { grammarIssues } from './grammar';
import type { ProofIssue } from './types';
import { AI_TELL_WORDS, customWatchIssues, unusualPhrases, unusualWord } from './unusual';
import type { Speller } from './types';
import {emptyProofPreferences,grammarSuppressed,perceptionSuppressed,normalizeProofText} from '../domain/proofPreferences';
import type { ProofPreferences } from '../domain/proofPreferences';
import { vocabularyRanges } from './decisions';

export interface CheckOptions { spelling: boolean; grammar: boolean; unusual: boolean }
export interface SceneContext {
  /** How words are found, for dictionaries other than English (a global regular expression). */
  word?: RegExp;
  speller: Speller | null;
  common: ReadonlySet<string> | null;
  /** Spelling exceptions only: personal additions and source-backed book vocabulary. */
  known: ReadonlySet<string>;
  counts: ReadonlyMap<string, number>;
  ignored: ReadonlySet<string>;
  names?: readonly string[];
  preferences?:ProofPreferences;
}

/** Variants that are standard in published fiction in every English dialect,
 *  even where one dictionary lists only the other form. */
const VARIANTS = new Set(['grey', 'greys', 'greyed', 'greying', 'greyer', 'greyest', 'greyish', 'greyness', 'judgement', 'judgements',
  'dreamt', 'learnt', 'spelt', 'burnt', 'leapt', 'knelt', 'spilt', 'spoilt', 'smelt', 'amongst', 'whilst', 'theatre', 'theatres', 'okay',
  'afterwards', 'towards', 'backwards', 'forwards', 'upwards', 'downwards', 'gotten', 'fulfil', 'fulfilment', 'enrol', 'travelled',
  'travelling', 'traveller', 'cancelled', 'cancelling', 'labelled', 'modelled', 'signalled', 'fuelled', 'jewellery', 'cosy', 'mum', 'mom']);
export const WORD = /[A-Za-zÀ-ɏ][A-Za-zÀ-ɏ'’-]*[A-Za-zÀ-ɏ]|[A-Za-z]/g;
const straight = (w: string) => w.replace(/’/g, "'");
const bare = (w: string) => straight(w).replace(/'s$|'$/i, '');

/** Scene-wide facts: word counts, and capitalised words used mid-sentence
 *  (treated as names, so they are not flagged when they start a sentence). */
export function sceneContext(blocks: string[]): { counts: Map<string, number>; names: Set<string> } {
  const counts = new Map<string, number>(); const names = new Set<string>();
  for (const text of blocks) {
    WORD.lastIndex = 0;
    for (let m = WORD.exec(text); m; m = WORD.exec(text)) {
      const w = bare(m[0]); const lower = w.toLowerCase();
      counts.set(lower, (counts.get(lower) ?? 0) + 1);
      // Capitalization alone is not evidence that a word is a name.
    }
  }
  return { counts, names };
}

export function sentenceStart(text: string, at: number): boolean {
  const before = text.slice(Math.max(0, at - 4), at).replace(/\s+$/, '');
  return before === '' || /[.!?…:"“‘(—–]$/.test(before);
}

export function checkBlockIssues(text: string, ctx: SceneContext, opts: CheckOptions): ProofIssue[] {
  const out: ProofIssue[] = [];
  const pref=ctx.preferences??emptyProofPreferences();
  const known=new Set([...ctx.known,...pref.spelling_words].map(normalizeProofText));
  const nameRanges=vocabularyRanges(text,ctx.names??[]);
  if (opts.grammar) out.push(...grammarIssues(text));
  if (opts.unusual) out.push(...unusualPhrases(text),...customWatchIssues(text,pref));
  if (opts.spelling || opts.unusual) {
    // English uses the Latin-letter pattern it always has; other languages bring their own.
    const pattern = ctx.word ?? WORD;
    pattern.lastIndex = 0;
    for (let m = pattern.exec(text); m; m = pattern.exec(text)) {
      const raw = m[0], from = m.index;
      if (/\d/.test(raw)) continue;
      // Hyphenated compounds: check each part.
      const parts = raw.includes('-') ? splitHyphens(raw, from) : [[raw, from] as [string, number]];
      for (const [part, at] of parts) {
        const w = bare(part), lower = w.toLowerCase();
        if (!w) continue;
        const shouting = w.length > 1 && w === w.toUpperCase();
        if (opts.spelling && ctx.speller && w.length > 1 && !known.has(normalizeProofText(lower)) && !nameRanges.some(r=>at>=r.from&&at+part.length<=r.to) && !VARIANTS.has(lower)) {
          const ok = ctx.speller.correct(w) || ctx.speller.correct(lower) || ctx.speller.correct(straight(part));
          if (!ok) {
            const key = `spelling:${lower}`;
            if (!ctx.ignored.has(key)) out.push({ from: at, to: at + part.length, kind: 'spelling', producer:'nspell', rule:'dictionary', message: 'Not in the dictionary.', word: w, key });
            // A spelling decision never suppresses independent perception advice.
          }
        }
        if (opts.unusual && !shouting) {
          const note = unusualWord(lower, { common: ctx.common, counts: ctx.counts });
          const key = `unusual:${lower}`;
          if (note && !ctx.ignored.has(key)) out.push({ from: at, to: at + part.length, kind: 'unusual',producer:'perception',rule:AI_TELL_WORDS.has(lower)?`word:${lower}`:'uncommon',advisory:AI_TELL_WORDS.has(lower)?'watch-word':'uncommon',term:lower, message: note, key });
        }
      }
    }
  }
  return out.filter(i => !ctx.ignored.has(i.key)
    && !(i.kind==='grammar'&&grammarSuppressed(pref,i.producer??'local-grammar',i.rule??i.key))
    && !(i.kind==='unusual'&&perceptionSuppressed(pref,i.term??text.slice(i.from,i.to),i.rule??i.key)));
}
/** Compatibility display helper; consumers needing review navigation retain
 * all findings through checkBlockIssues, then collapse only the underlines. */
export function checkBlock(text:string,ctx:SceneContext,opts:CheckOptions):ProofIssue[]{
  return resolveOverlaps(checkBlockIssues(text,ctx,opts));
}

function splitHyphens(raw: string, from: number): Array<[string, number]> {
  const out: Array<[string, number]> = []; let at = from;
  for (const piece of raw.split('-')) { if (piece) out.push([piece, at]); at += piece.length + 1; }
  return out;
}

/** One mark per stretch of text: spelling beats grammar beats unusual. */
const RANK = { ai: 0, editorial: 1, spelling: 2, grammar: 3, unusual: 4 } as const;
export function resolveOverlaps(issues: ProofIssue[]): ProofIssue[] {
  const sorted = [...issues].sort((a, b) => RANK[a.kind] - RANK[b.kind] || a.from - b.from);
  const kept: ProofIssue[] = [];
  for (const i of sorted) if (!kept.some(k => i.from < k.to && k.from < i.to)) kept.push(i);
  return kept.sort((a, b) => a.from - b.from);
}

/** Locate an AI finding in a block by exact quote, using its context to pick
 *  the right occurrence. Returns null when the text has since changed. */
export function locateQuote(text: string, quote: string, prefix: string, suffix: string): number | null {
  if (!quote) return null;
  const hits: number[] = [];
  for (let i = text.indexOf(quote); i >= 0; i = text.indexOf(quote, i + 1)) hits.push(i);
  const exact = hits.filter(i => text.slice(0, i).endsWith(prefix) && text.slice(i + quote.length).startsWith(suffix));
  if (exact.length === 1) return exact[0];
  return null;
}
