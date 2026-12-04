/** P07: data-only boundary between a local worker and the editor.
 * Engine spans count Unicode scalar values. The manuscript uses UTF-16. */
import type { ProofIssue } from './types';
import type { GrammarException } from '../domain/proofPreferences';
export const HARPER_VERSION = '2.13.0';
export const HARPER_PROTOCOL = 1;
export const HARPER_POLICY = 'fiction-candidate-1';
export type GrammarDialect = 'en-US'|'en-GB'|'en-CA'|'en-AU';
export type LintConfig = Record<string, boolean|null>;
export interface RawHarperIssue {
  rule: string; start: number; end: number; message: string;
  suggestions: {kind: number; text: string}[];
}
export interface GrammarEngine {
  /** Discovery is from the installed version, not a fabricated static catalogue. */
  defaults: LintConfig;
  configure(dialect: GrammarDialect, config: LintConfig): Promise<void>;
  lint(text: string): Promise<RawHarperIssue[]>;
  /** Immediate owner termination. No waiting behind a possibly stuck lint. */
  dispose(): void;
}
export const GRAMMAR_LIMITS = { blockUnits: 12000, passUnits: 120000, blocks: 1000,
  findingsPerBlock: 128, cacheEntries: 96, cacheUnits: 300000 } as const;
/** Candidate fiction policy, pending real-engine corpus evaluation. Do not
 * standardize deliberate fragments, cadence, repetition, profanity or titles.
 * Unknown rules keep their installed defaults; never invent an available ID. */
export const FICTION_DISABLED_RULES = [
  'SpellCheck','LongSentences','RepeatedWords','SentenceCapitalization',
  'SentenceFragment','SentenceFragments','BoringWords','AvoidCurses',
  'OxfordComma','SerialComma','UseTitleCase','CapitalizePersonalPronouns',
] as const;
export function fictionConfig(defaults:LintConfig, exceptions:readonly GrammarException[]):LintConfig {
  if(!defaults || typeof defaults!=='object' || Array.isArray(defaults) || !Object.hasOwn(defaults,'SpellCheck'))
    throw new Error('Harper does not expose the required SpellCheck rule. Grammar was not enabled.');
  const config:LintConfig={};
  for(const [key,value] of Object.entries(defaults)){
    if(!/^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,119}$/.test(key)|| ![true,false,null].includes(value))
      throw new Error('Harper returned an unsupported rule catalogue.');
    config[key]=value;
  }
  for(const rule of FICTION_DISABLED_RULES)if(Object.hasOwn(config,rule))config[rule]=false;
  for(const ex of exceptions)if(ex.producer==='harper'&&Object.hasOwn(config,ex.rule))config[ex.rule]=false;
  // Explicit even when the upstream default changes.
  config.SpellCheck=false;
  return config;
}
export function scalarBoundaries(text:string):number[]{
  const offsets=[0];let at=0;
  for(const char of text){
    const cp=char.codePointAt(0)!;
    if(cp>=0xd800&&cp<=0xdfff)throw new Error('Grammar cannot inspect an unpaired Unicode surrogate.');
    at+=char.length;offsets.push(at);
  }
  return offsets;
}
/** Only serializable evidence and literal replacements reach the editor.
 * No engine suggestion is executed; acceptance belongs to ProofCard. */
export function mapHarperIssues(text:string, raw:readonly RawHarperIssue[]):ProofIssue[]{
  if(text.length>GRAMMAR_LIMITS.blockUnits)throw new Error('Paragraph exceeds the offline grammar limit.');
  if(!Array.isArray(raw)||raw.length>GRAMMAR_LIMITS.findingsPerBlock)
    throw new Error('Harper returned too many findings for one paragraph.');
  const offsets=scalarBoundaries(text),out:ProofIssue[]=[];
  for(const item of raw){
    if(!item||typeof item.rule!=='string'||!/^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,119}$/.test(item.rule)
      || !Number.isSafeInteger(item.start)||!Number.isSafeInteger(item.end)
      ||item.start<0||item.end<=item.start||item.end>=offsets.length
      ||typeof item.message!=='string'||item.message.length>4000||item.message.includes('\0')
      ||!Array.isArray(item.suggestions)||item.suggestions.length>16)
      throw new Error('Harper returned an invalid source range or finding.');
    if(item.rule==='SpellCheck')continue; // nspell remains authoritative even on misconfiguration.
    const from=offsets[item.start],to=offsets[item.end],quote=text.slice(from,to),fixes:string[]=[];
    for(const s of item.suggestions){
      if(!s||![0,1,2].includes(s.kind)||typeof s.text!=='string'||s.text.length>8000
        ||/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(s.text))
        throw new Error('Harper returned an invalid literal suggestion.');
      scalarBoundaries(s.text);
      const replacement=s.kind===1?'':s.kind===2?quote+s.text:s.text;
      // A local correction cannot introduce or remove paragraph/hard-break structure.
      if(/[\r\n]/.test(quote)||/[\r\n]/.test(replacement)||replacement===quote||replacement.length>8000)continue;
      if(!fixes.includes(replacement))fixes.push(replacement);
    }
    out.push({from,to,kind:'grammar',producer:'harper',producerVersion:HARPER_VERSION,rule:item.rule,
      message:item.message,fixes:fixes.slice(0,5),key:`harper:${item.rule}:${from}:${to}:${quote}`});
  }
  return out.sort((a,b)=>a.from-b.from||a.to-b.to||a.rule!.localeCompare(b.rule!));
}
