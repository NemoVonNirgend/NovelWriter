import {wordBoundaryCharacterBefore,wordBoundaryCharacterAfter} from './decisions';
/** Optional reader-perception advisories, never an authorship detector.
 * A curated AI-associated wording watchlist is independent of spelling and
 * commonness data. First occurrences remain eligible; observed repetition is
 * additional context, not a probability of model authorship. */
import type { ProofIssue } from './types';
import type { ProofPreferences } from '../domain/proofPreferences';
import { normalizeProofText } from '../domain/proofPreferences';

const TELL = 'On the AI-associated wording watchlist. A reader-perception advisory, not an authorship assessment.';
export const AI_TELL_WORDS: ReadonlyMap<string, string> = new Map([
  'ozone', 'obsidian', 'tapestry', 'tapestries', 'delve', 'delved', 'delves', 'delving', 'testament', 'testaments',
  'palpable', 'ministrations', 'symphony', 'kaleidoscope', 'cacophony', 'labyrinthine', 'ethereal', 'gossamer',
  'iridescent', 'luminescent', 'cerulean', 'azure', 'alabaster', 'molten', 'crystalline', 'unspoken', 'unyielding',
  'indelible', 'inexorable', 'ineffable', 'visceral', 'smirk', 'smirked', 'smirking', 'sauntered', 'purred',
  'intoxicating', 'heady', 'musky', 'maelstrom', 'crescendo', 'resonate', 'resonated', 'reverberated', 'enigmatic',
  'inscrutable', 'conspiratorial', 'imperceptibly', 'bustling', 'nestled', 'verdant', 'tendrils', 'meticulous',
  'meticulously', 'intricate', 'whirlwind', 'sultry',
].map(w => [w, TELL] as [string, string]).concat([['orbs', '“Orbs” is on the wording watchlist, particularly when used for eyes. This is an optional style observation.']]));

/** Stock phrases. Each regex is matched case-insensitively within a block. */
export const AI_TELL_PHRASES: ReadonlyArray<[RegExp, string]> = [
  [/\ba testament to\b/gi, 'On the AI-associated phrase watchlist. Keep it when it serves the scene.'],
  [/\b(?:barely|just) above a whisper\b/gi, 'On the AI-associated phrase watchlist. Keep it when it serves the scene.'],
  [/\bshivers? (?:ran |went |ran right )?down (?:his|her|their|my|your) spine\b/gi, 'On the AI-associated phrase watchlist. Keep it when it serves the scene.'],
  [/\b(?:a )?breath (?:he|she|they|I|you) (?:didn['’]t|did not) (?:know|realize) (?:he|she|they|I|you) (?:was|were|had been) holding\b/gi, 'On the AI-associated phrase watchlist. Keep it when it serves the scene.'],
  [/\beyes (?:sparkl|glint|gleam|danc)(?:ed|ing) with (?:mischief|amusement|mirth)\b/gi, 'On the AI-associated phrase watchlist. Keep it when it serves the scene.'],
  [/\b(?:smell|scent|tang) of ozone\b/gi, 'On the AI-associated phrase watchlist. Keep it when it serves the scene.'],
  [/\bcouldn['’]t help but\b/gi, 'On the AI-associated phrase watchlist. Keep it when it serves the scene.'],
  [/\bmaybe,? just maybe\b/gi, 'On the AI-associated phrase watchlist. Keep it when it serves the scene.'],
  [/\bsomething shifted\b/gi, 'On the AI-associated phrase watchlist. Keep it when it serves the scene.'],
  [/\bhung heavy in the air\b/gi, 'On the AI-associated phrase watchlist. Keep it when it serves the scene.'],
  [/\bthe air (?:was )?(?:thick|heavy|electric|charged) with\b/gi, 'On the AI-associated phrase watchlist. Keep it when it serves the scene.'],
  [/\btime (?:seemed to )?(?:slow(?:ed)?|stop(?:ped)?|stood still)\b/gi, 'On the AI-associated phrase watchlist. Keep it when it serves the scene.'],
  [/\b(?:a|the) ghost of a smile\b/gi, 'On the AI-associated phrase watchlist. Keep it when it serves the scene.'],
  [/\bvoice (?:dripping|laced|thick|heavy) with\b/gi, 'On the AI-associated phrase watchlist. Keep it when it serves the scene.'],
  [/\b(?:an? )?unspoken (?:understanding|promise|question|agreement|challenge)\b/gi, 'On the AI-associated phrase watchlist. Keep it when it serves the scene.'],
  [/\ba wave of (?:relief|emotion|nausea|warmth|heat)\b/gi, 'On the AI-associated phrase watchlist. Keep it when it serves the scene.'],
  [/\bknuckles (?:turned|went|turning) white\b/gi, 'On the AI-associated phrase watchlist. Keep it when it serves the scene.'],
  [/\blet out a (?:breath|sigh) (?:he|she|they|I) (?:didn['’]t|did not) know\b/gi, 'On the AI-associated phrase watchlist. Keep it when it serves the scene.'],
  [/\bthe silence stretched\b/gi, 'On the AI-associated phrase watchlist. Keep it when it serves the scene.'],
  [/\ba beat of silence\b/gi, 'On the AI-associated phrase watchlist. Keep it when it serves the scene.'],
  [/\bsent (?:a )?(?:shivers?|jolts?|sparks?) (?:of [a-z]+ )?(?:down|through|up)\b/gi, 'On the AI-associated phrase watchlist. Keep it when it serves the scene.'],
  [/\b(?:in )?the grand scheme of things\b/gi, 'On the AI-associated phrase watchlist. Keep it when it serves the scene.'],
  [/\b(?:her|his|their) (?:breath|voice) hitched\b/gi, 'On the AI-associated phrase watchlist. Keep it when it serves the scene.'],
  [/\bpupils (?:dilated|blown)\b/gi, 'On the AI-associated phrase watchlist. Keep it when it serves the scene.'],
  [/\b(?:a )?mix(?:ture)? of [a-z]+ and [a-z]+\b/gi, 'Matches the watchlist pattern “a mix of X and Y”. It can also be a literal description; review is optional.'],
  [/\bwhite-knuckled\b/gi, 'On the AI-associated phrase watchlist. Keep it when it serves the scene.'],
  [/\bjaw (?:clenched|tightened)\b/gi, 'On the AI-associated phrase watchlist. Keep it when it serves the scene.'],
];

export const PHRASE_RULE_IDS = ["phrase:testament", "phrase:whisper", "phrase:spine", "phrase:holding-breath", "phrase:eyes", "phrase:ozone-scent", "phrase:help-but", "phrase:maybe", "phrase:shifted", "phrase:heavy-air", "phrase:charged-air", "phrase:time", "phrase:smile", "phrase:voice", "phrase:unspoken", "phrase:wave", "phrase:knuckles", "phrase:unknown-breath", "phrase:silence-stretched", "phrase:beat-silence", "phrase:shivers", "phrase:grand-scheme", "phrase:hitched", "phrase:pupils", "phrase:mixture", "phrase:white-knuckled", "phrase:jaw"] as const;

export interface UnusualContext {
  /** Common English words (lowercase). Null until loaded: rarity is skipped. */
  common: ReadonlySet<string> | null;
  /** How often each lowercase word appears in the whole scene. */
  counts: ReadonlyMap<string, number>;
}

const STEMS: ReadonlyArray<[RegExp, string]> = [[/ies$/, 'y'], [/ied$/, 'y'], [/es$/, ''], [/s$/, ''], [/ed$/, ''], [/ed$/, 'e'], [/ing$/, ''], [/ing$/, 'e'], [/ly$/, ''], [/er$/, ''], [/est$/, '']];
export function isCommon(word: string, common: ReadonlySet<string>): boolean {
  if (common.has(word)) return true;
  for (const [re, add] of STEMS) if (re.test(word) && common.has(word.replace(re, add))) return true;
  return false;
}

/** Green marks for one token. `lower` is the lowercase, straight-apostrophe form. */
export function unusualWord(lower: string, ctx: UnusualContext): string | null {
  const tell = AI_TELL_WORDS.get(lower);
  const count = ctx.counts.get(lower) ?? 0;
  if (tell) return count > 1 ? `${tell} Used ${count} times in this scene.` : tell;
  if (!ctx.common || lower.length < 4 || lower.includes("'")) return null;
  if (isCommon(lower, ctx.common)) return null;
  return count > 1 ? `Rare word, used ${count} times in this scene. Repeats of unusual words stand out.` : 'Rare word. Make sure it is the one you want.';
}

export function unusualPhrases(text: string): ProofIssue[] {
  const out: ProofIssue[] = [];
  for (const [index,[re, message]] of AI_TELL_PHRASES.entries()) {
    re.lastIndex = 0;
    for (let m = re.exec(text); m; m = re.exec(text)) {
      out.push({ from: m.index, to: m.index + m[0].length, kind: 'unusual', producer:'perception', rule:PHRASE_RULE_IDS[index], advisory:'watch-phrase', term:m[0], message, key: `phrase:${m[0].toLowerCase()}` });
      if (m[0].length === 0) re.lastIndex++;
    }
  }
  return out;
}

/** Literal custom watchlist, never author-supplied regex or remote lookup. */
export function customWatchIssues(text:string,prefs:ProofPreferences):ProofIssue[]{
  const out:ProofIssue[]=[];
  // Character-preserving apostrophe fold for source offsets. Case-insensitive
  // regex matching preserves original UTF-16 ranges even when case folding
  // would expand a character; literal escaping prevents regex injection.
  const folded=text.replace(/[’‘]/g,"'");
  for(const term of prefs.custom_watchlist){
    const escaped=normalizeProofText(term.text).replace(/[.*+?^${}()|[\]\\]/g,'\\$&');
    const re=new RegExp(escaped,'giu');
    for(const hit of folded.matchAll(re)){
      const from=hit.index!,to=from+hit[0].length;
      if(wordBoundaryCharacterBefore(folded,from)||wordBoundaryCharacterAfter(folded,to))continue;
      out.push({from,to,kind:'unusual',producer:'perception',rule:`custom-${term.kind}`,advisory:'custom',term:text.slice(from,to),key:`custom:${term.kind}:${term.text}`,message:'On your book-specific reader-perception watchlist. An optional advisory, not an authorship assessment.'});
    }
  }
  return out;
}
export const WATCH_RULES:ReadonlyArray<{id:string;label:string}>= [
  ...Array.from(AI_TELL_WORDS.keys(),word=>({id:`word:${word}`,label:`Watchlist word: ${word}`})),
  ...PHRASE_RULE_IDS.map((id,index)=>({id,label:`Stock phrase: ${id.slice(7)} (${index+1})`})),
  {id:'uncommon',label:'Uncommon vocabulary (not the curated watchlist)'}
];
