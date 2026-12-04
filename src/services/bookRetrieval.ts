/** P03 local search/read orchestration. No provider, credential, remote request,
 * editor transaction or notebook write is reachable through this service.
 * P04 will use this API for bounded search/read/answer rounds. */
import type { Repository } from '../adapters/repository';
import type { ProjectState } from '../domain/types';
import { latestSummary, newWorkspace } from '../domain/workspace';
import { rankReviewScenes } from '../domain/reviewRetrieval';
import { activeReferences, cardReferenceStatus, recordContextIsCurrent } from '../domain/referenceLibrary';
import { retrievalBoundary, retrievalWords, RETRIEVAL_LIMITS } from '../domain/sourceRetrieval';
import type { SourceNomination, SourceSearchResult, PassageReadResult } from '../domain/sourceRetrieval';
export interface BookSearchInput { query:string; focus_scene_id?:string|null; entity_ids?:string[]; historical_reference_ids?:string[]; limit?:number }
export interface BookSearchResult extends SourceSearchResult { query:string; expansions:string[]; notices:string[] }
const stop=new Set('the a an and or but to of for in on with from at as is was were be been it this that he she they his her their had has have not so do did into about which you your i we me my our them then there where how what when can could would should already establish established scene chapter book story show shows find earlier later does'.split(' '));
// Transparent English query expansion, not embeddings or a claim of semantic
// understanding. Kept small, testable, and disclosed in every search result.
const concepts:Array<{triggers:string[];terms:string[]}>= [
 {triggers:['trust','trusts','trusted','reconciliation','reconcile'],terms:['trust','trusted','rely','relied','entrusted','believed','followed','protected','forgave','forgiveness']},
 {triggers:['betrayal','betrayed','betray','conspiracy','coverup'],terms:['betrayal','betrayed','concealed','hidden','records','secret','conspiracy']},
 {triggers:['resurrection','resurrect','revive','consent'],terms:['resurrection','revived','dead','return','consent','permission','agreed','refused']},
 {triggers:['foreshadowing','foreshadow','payoff','promise','revelation'],terms:['promise','warning','clue','reveal','discovered','remembered']},
];
export function expandRetrievalQuery(query:string):{terms:string[];expansions:string[]} {
 if(typeof query!=='string'||query.length>1500||query.includes('\0'))throw new Error('Retrieval: question is too long or invalid');
 const raw=[...new Set(retrievalWords(query).filter(t=>t.length<=64&&!stop.has(t)))].slice(0,24);
 const expansions=[...new Set(concepts.filter(g=>g.triggers.some(t=>raw.includes(t))).flatMap(g=>g.terms))].filter(t=>!raw.includes(t)).slice(0,32-raw.length);
 return {terms:[...raw,...expansions],expansions};
}
export function planBookSearch(state:ProjectState,input:BookSearchInput):{terms:string[];expansions:string[];notices:string[];nominations:SourceNomination[]} {
 const w=state.workspace?.document??newWorkspace().document,{terms,expansions}=expandRetrievalQuery(input.query),notices:string[]=[];
 if(input.entity_ids?.some(id=>!state.entities.some(e=>e.entity_id===id&&!e.stale)))throw new Error('Retrieval: unknown or stale entity identity');
 const queryWords=new Set(retrievalWords(input.query));
 const named=state.entities.filter(e=>!e.stale&&[e.name,...e.aliases].some(name=>{const words=retrievalWords(name);return words.length>0&&words.every(t=>queryWords.has(t));}));
 const byName=new Map<string,Set<string>>();for(const e of named){const n=e.name.toLowerCase();const ids=byName.get(n)??new Set<string>();ids.add(e.entity_id);byName.set(n,ids);}
 for(const [name,ids] of byName)if(ids.size>1)notices.push(`“${name}” names ${ids.size} separate recorded identities; name matches have not merged them.`);
 const wanted=new Set(input.entity_ids?.length?input.entity_ids:named.map(e=>e.entity_id));
 // Only explicit, author-recorded associations canonicalize identity, never names.
 const canonical=(id:string)=>{const seen=new Set<string>();let e=state.entities.find(e=>e.entity_id===id);while(e?.identity_target&&!seen.has(e.entity_id)){seen.add(e.entity_id);id=e.identity_target;e=state.entities.find(x=>x.entity_id===id);}return id;};
 const identities=new Set([...wanted].map(canonical));
 const scores=new Map<string,SourceNomination>();
 const add=(kind:SourceNomination['kind'],id:string,score:number,reason:string)=>{const key=`${kind}:${id}`,n=scores.get(key)??{kind,source_id:id,score:0,reasons:[]};n.score=Math.min(200,n.score+score);if(n.reasons.length<8&&!n.reasons.includes(reason))n.reasons.push(reason.slice(0,240));scores.set(key,n);};
 // Existing ranker supplies text/summary/thread/link/neighbor signals. Only
 // current-source workspace material can nominate sources after P02 changes.
 const filtered={...w,scene_notes:w.scene_notes.filter(n=>recordContextIsCurrent(w,n)),links:w.links.filter(n=>recordContextIsCurrent(w,n)),beats:w.beats.filter(n=>recordContextIsCurrent(w,n))};
 for(const r of rankReviewScenes(state,filtered,input.focus_scene_id??null,input.query,'development').filter(r=>r.score>0).slice(0,40)){
   for(const reason of r.reasons.slice(0,4))add('manuscript',r.scene_id,Math.min(30,r.score/Math.max(1,r.reasons.length)),reason);
 }
 // Expanded terms in summaries can discover implicit developments. They only
 // nominate a passage; the summary text is NEVER returned as source evidence.
 for(const scene of state.scenes.filter(s=>!s.deleted&&s.revision>0)){
   const summary=latestSummary(state,scene);if(summary){const words=new Set(retrievalWords(summary)),hits=terms.filter(t=>words.has(t));if(hits.length)add('manuscript',scene.scene_id,Math.min(24,hits.length*6),`Current summary nominates scene: ${hits.slice(0,4).join(', ')} (read prose to verify)`);}
   const factIds=new Set(state.supports.filter(x=>x.scene_id===scene.scene_id&&!x.stale&&x.scene_revision===scene.revision&&x.content_hash===scene.content_hash).map(x=>x.fact_id));
   const ids=new Set(state.facts.filter(f=>factIds.has(f.fact_id)&&!f.stale&&f.review_status!=='superseded').flatMap(f=>[f.subject_entity_id,...(f.holder_entity_id?[f.holder_entity_id]:[]) ]).filter(id=>identities.has(canonical(id))));
   if(ids.size)add('manuscript',scene.scene_id,Math.min(36,ids.size*12),`Source-backed identities: ${[...ids].join(', ')}`);
 }
 for(const ref of activeReferences(w)){
   for(const card of w.documentation.cards.filter(c=>c.reference_ids.includes(ref.id)&&cardReferenceStatus(w,c)==='current')){
     const words=new Set(retrievalWords(`${card.name} ${card.text}`)),hits=terms.filter(t=>words.has(t));if(hits.length)add('reference',ref.id,Math.min(24,hits.length*6),`Current reference note nominates source: ${hits.slice(0,4).join(', ')} (read original to verify)`);
   }
 }
 if(expansions.length)notices.push('Uses disclosed English term expansion and recorded relationships, not an embedding model. A missed result does not establish absence.');
 return {terms,expansions,notices,nominations:[...scores.values()].sort((a,b)=>b.score-a.score||a.source_id.localeCompare(b.source_id)).slice(0,40)};
}
const searchOwners=new WeakMap<SourceSearchResult,Repository>();
function checkAbort(signal?:AbortSignal){if(signal?.aborted)throw new Error('Retrieval cancelled');}
export async function searchBook(repo:Repository,input:BookSearchInput,signal?:AbortSignal):Promise<BookSearchResult>{
 const handle=repo.forSession();checkAbort(signal);const state=await handle.refreshState();checkAbort(signal);
 const plan=planBookSearch(state,input),expected=await retrievalBoundary(state);checkAbort(signal);
 const result=await handle.searchSources({expected,terms:plan.terms,nominations:plan.nominations,limit:input.limit??40,historical_reference_ids:input.historical_reference_ids??[]});checkAbort(signal);
 // An already-dispatched read can complete after project replacement. Recheck
 // the immutable handle, and source identity, before returning it to a caller.
 const now=await handle.refreshState();checkAbort(signal);if((await retrievalBoundary(now)).source_key!==expected.source_key)throw new Error('Retrieval: source context changed; search again');
 const output={...result,query:input.query,expansions:plan.expansions,notices:plan.notices};searchOwners.set(output,handle);return output;
}
export async function readBookPassages(repo:Repository,search:SourceSearchResult,ids:string[],signal?:AbortSignal):Promise<PassageReadResult>{
 void repo;const handle=searchOwners.get(search);if(!handle)throw new Error('Retrieval: result has no live project owner; search again');checkAbort(signal);
 if(ids.length>RETRIEVAL_LIMITS.packages||ids.some(id=>!search.candidates.some(c=>c.key===id)))throw new Error('Retrieval: select up to 12 candidates from this result');
 const history=[...new Set(search.candidates.filter(c=>ids.includes(c.key)&&c.kind==='reference'&&c.currentness==='historical').map(c=>c.source_id))];
 const result=await handle.readSourcePassages({expected:search.boundary,candidate_ids:ids,historical_reference_ids:history,max_units:RETRIEVAL_LIMITS.readUnits});checkAbort(signal);
 const now=await handle.refreshState();checkAbort(signal);if((await retrievalBoundary(now)).source_key!==search.boundary.source_key)throw new Error('Retrieval: source context changed; search again');return result;
}
