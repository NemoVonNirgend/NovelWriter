/** P06: author-owned local checking choices. Not part of the AI notebook.
 * Words are literal entries, never executable regular expressions. */
export interface GrammarException { producer: string; rule: string }
export interface WatchTerm { kind: 'word' | 'phrase'; text: string }
export interface ProofPreferences {
  schema_version: 1;
  spelling_words: string[];
  grammar_exceptions: GrammarException[];
  perception_exceptions: string[];
  custom_watchlist: WatchTerm[];
  disabled_watch_rules: string[];
}
export interface ProofPreferenceEnvelope { revision: number; preferences: ProofPreferences }
export type ProofPreferenceAction =
  | {kind:'spelling'; word:string; enabled:boolean}
  | {kind:'grammar'; producer:string; rule:string; enabled:boolean}
  | {kind:'perception'; text:string; enabled:boolean}
  | {kind:'watch_term'; term:WatchTerm; enabled:boolean}
  | {kind:'watch_rule'; rule:string; disabled:boolean};
export const PROOF_LIMITS={words:5000,rules:500,terms:1000,wordUnits:80,phraseUnits:200} as const;
export function emptyProofPreferences():ProofPreferences {
  return {schema_version:1,spelling_words:[],grammar_exceptions:[],perception_exceptions:[],custom_watchlist:[],disabled_watch_rules:[]};
}
export function newProofPreferences():ProofPreferenceEnvelope {return {revision:0,preferences:emptyProofPreferences()};}
const bad=(reason:string):never=>{throw new Error(`validation: proofreading preferences: ${reason}`);};
const object=(x:unknown,fields:string[],label:string):Record<string,unknown>=>{
  if(!x||typeof x!=='object'||Array.isArray(x))bad(`${label} must be an object`);
  const r=x as Record<string,unknown>;
  if(Object.keys(r).some(k=>!fields.includes(k))||fields.some(k=>!(k in r)))bad(`${label} has missing or unknown fields`);
  return r;
};
/** Normalize UI entries once. Stored literal values are preserved on import; UI actions normalize entries
 * without rewriting legacy personal vocabulary or changing its scope. */
export function normalizeProofText(text:string):string {return text.normalize('NFC').replace(/[’‘]/g,"'").trim().replace(/\s+/gu,' ').toLowerCase();}
function literal(value:unknown,word=false):string {
  if(typeof value!=='string'||value.length<1||value.length>(word?80:200)||/[\u0000-\u001f\u007f-\u009f\ud800-\udfff\u202a-\u202e\u2066-\u2069]/u.test(value))bad('invalid word or phrase');
  const s=value as string;
  // Rust has no Unicode-normalization dependency; all persisted strings are
  // checked for shape and exact duplicates by both boundaries, never coerced.
  if(s!==s.trim()||s.includes('  ')||/\s/u.test(s.replaceAll(' ','')))bad('use ordinary single spaces');
  if(word&&(s.includes(' ')||/[\x00-\x26\x28-\x2c\x2e-\x40\x5b-\x60\x7b-\x7f]/u.test(s)||/^['-]|['-]$|['-]{2}/u.test(s)))bad('spelling entry must be one word or compound');
  if(!/[\p{L}\p{N}]/u.test(s))bad('a phrase must contain letters or numbers');
  return s;
}
function ruleId(value:unknown):string {if(typeof value!=='string'||!/^[A-Za-z0-9][A-Za-z0-9_.:/-]{0,119}$/.test(value))bad('invalid producer/rule identity');return value as string;}
function list<T>(value:unknown,limit:number,parse:(x:unknown)=>T,key:(x:T)=>string):T[]{
  if(!Array.isArray(value)||value.length>limit)bad('list limit exceeded or not an array');
  const parsed=(value as unknown[]).map(parse),seen=new Set<string>();
  for(const entry of parsed){const k=key(entry);if(seen.has(k))bad('duplicate decision');seen.add(k);}return parsed;
}
export function validateProofPreferences(value:unknown):ProofPreferences {
  const r=object(value,['schema_version','spelling_words','grammar_exceptions','perception_exceptions','custom_watchlist','disabled_watch_rules'],'document');
  if(r.schema_version!==1)bad('unsupported schema version');
  return {schema_version:1,
    spelling_words:list(r.spelling_words,5000,x=>literal(x,true),x=>x),
    grammar_exceptions:list(r.grammar_exceptions,500,x=>{const q=object(x,['producer','rule'],'grammar exception');return {producer:ruleId(q.producer),rule:ruleId(q.rule)};},x=>JSON.stringify([x.producer,x.rule])),
    perception_exceptions:list(r.perception_exceptions,1000,x=>literal(x),x=>x),
    custom_watchlist:list(r.custom_watchlist,1000,x=>{const q=object(x,['kind','text'],'watch term');if(q.kind!=='word'&&q.kind!=='phrase')bad('invalid watch kind');return {kind:q.kind as WatchTerm['kind'],text:literal(q.text,q.kind==='word')};},x=>`${x.kind}:${x.text}`),
    disabled_watch_rules:list(r.disabled_watch_rules,500,ruleId,x=>x)};
}
export function validateProofEnvelope(value:unknown):ProofPreferenceEnvelope {
  const r=object(value,['revision','preferences'],'envelope');
  if(!Number.isSafeInteger(r.revision)||(r.revision as number)<0)bad('invalid revision');
  return {revision:r.revision as number,preferences:validateProofPreferences(r.preferences)};
}
export function applyProofAction(before:ProofPreferences,action:ProofPreferenceAction):ProofPreferences {
  const p=validateProofPreferences(before);
  const update=<T>(xs:T[],x:T,on:boolean,k:(x:T)=>string):T[]=>on?(xs.some(y=>k(y)===k(x))?xs:[...xs,x]):xs.filter(y=>k(y)!==k(x));
  switch(action.kind){
    case 'spelling':p.spelling_words=update(p.spelling_words,normalizeProofText(action.word),action.enabled,normalizeProofText);break;
    case 'grammar':p.grammar_exceptions=update(p.grammar_exceptions,{producer:action.producer,rule:action.rule},action.enabled,x=>JSON.stringify([x.producer,x.rule]));break;
    case 'perception':p.perception_exceptions=update(p.perception_exceptions,normalizeProofText(action.text),action.enabled,normalizeProofText);break;
    case 'watch_term':p.custom_watchlist=update(p.custom_watchlist,{kind:action.term.kind,text:normalizeProofText(action.term.text)},action.enabled,x=>`${x.kind}:${normalizeProofText(x.text)}`);break;
    case 'watch_rule':p.disabled_watch_rules=update(p.disabled_watch_rules,action.rule,action.disabled,x=>x);break;
    default:bad('unknown author action');
  }
  return validateProofPreferences(p);
}
export function grammarSuppressed(p:ProofPreferences,producer:string,rule:string):boolean{return p.grammar_exceptions.some(x=>x.producer===producer&&x.rule===rule);}
export function perceptionSuppressed(p:ProofPreferences,text:string,rule:string):boolean {
  return p.disabled_watch_rules.includes(rule)||p.perception_exceptions.some(x=>normalizeProofText(x)===normalizeProofText(text));
}
