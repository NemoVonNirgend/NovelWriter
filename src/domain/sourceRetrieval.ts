/** P03: bounded local search. A candidate/snippet is NEVER citation evidence.
 * Read original immutable passages through the repository before citing them.
 * This module is also the browser test-double implementation, not a claim
 * that an in-memory token index is SQLite or durable storage. */
import type { ProjectState } from './types';
import type { SourceDescriptor } from './sourceContracts';
import { manuscriptSource, referencePassageSource, sourceTextHash, spanAt, utf16Boundary, parseSourceDescriptor } from './sourceContracts';
import { blocksFromDoc, parseDoc } from './editorProjection';
import { libraryFor, referenceStatus, referenceDocumentId } from './referenceLibrary';
import { newWorkspace } from './workspace';

export const RETRIEVAL_VERSION = 1;
export const RETRIEVAL_LIMITS = { windows:100000, indexedUnits:16000000, window:2000, overlap:160, pool:120, candidates:40, perSource:2, packages:12, readUnits:80000, packageUnits:6000, terms:32, nominations:40 } as const;
export type RetrievalKind = 'manuscript'|'reference';
export interface RetrievalBoundary { project_id:string; structure_revision:number; workspace_revision:number; source_key:string }
export interface SourceNomination { kind:RetrievalKind; source_id:string; score:number; reasons:string[] }
export interface SourceSearchRequest { expected:RetrievalBoundary; terms:string[]; nominations:SourceNomination[]; limit:number; historical_reference_ids:string[] }
export interface SearchWindow { key:string; kind:RetrievalKind; source_id:string; revision:number; content_hash:string; block_id:string|null; start_utf16:number; end_utf16:number; ordinal:number; title:string; chapter_id:string|null; body:string; currentness:'current'|'historical' }
export type SourceCandidate = Omit<SearchWindow,'body'> & { snippet:string; score:number; reasons:string[]; matched_terms:string[] };
export interface SearchCoverage { current_scenes:number; current_references:number; excluded_references:number; historical_versions:number; removed_versions:number; empty_scenes:number; indexed_windows:number; searched_windows:number; historical_searched:number; matched_windows:number; nominated_windows:number; candidate_count:number; omitted_candidates:number; pool_limited:boolean }
export interface SourceSearchResult { boundary:RetrievalBoundary; index_version:1; engine:'sqlite-fts5'|'memory-token-index'; terms:string[]; candidates:SourceCandidate[]; coverage:SearchCoverage }
export interface PassageReadRequest { expected:RetrievalBoundary; candidate_ids:string[]; historical_reference_ids:string[]; max_units:number }
export interface PassageSegment { text:string; source:SourceDescriptor; role:'match'|'context' }
export interface SourcePassage { candidate_id:string; kind:RetrievalKind; source_id:string; title:string; currentness:'current'|'historical'; segments:PassageSegment[]; complete_source:boolean; units:number }
export interface PassageReadResult { boundary:RetrievalBoundary; passages:SourcePassage[]; coverage:{opened_packages:number;opened_sources:number;full_scenes:number;full_references:number;excerpted_sources:number;historical_sources:number;units:number;omitted:Array<{candidate_id:string;reason:string}>} }
export interface RetrievalIndex { boundary:RetrievalBoundary; windows:SearchWindow[]; coverage:SearchCoverage }
const bad=(m:string):never=>{throw new Error(`Retrieval: ${m}`);};
const equal=(a:RetrievalBoundary,b:RetrievalBoundary)=>a.project_id===b.project_id&&a.structure_revision===b.structure_revision&&a.workspace_revision===b.workspace_revision&&a.source_key===b.source_key;
// Compare Unicode scalar order, also used by Rust string sorting.
const cmp=(a:string,b:string)=>{const x=Array.from(a),y=Array.from(b);for(let i=0;i<Math.min(x.length,y.length);i++){const d=x[i].codePointAt(0)!-y[i].codePointAt(0)!;if(d)return d;}return x.length-y.length;};
export function retrievalSourceKeyInput(s:ProjectState):unknown[] {
  return [s.project.project_id,s.project.structure_revision,s.workspace?.revision??0,
    [...s.chapters].sort((a,b)=>cmp(a.chapter_id,b.chapter_id)).map(c=>[c.chapter_id,c.title,c.order_index,c.deleted]),
    [...s.scenes].sort((a,b)=>cmp(a.scene_id,b.scene_id)).map(c=>[c.scene_id,c.chapter_id,c.title,c.order_index,c.revision,c.content_hash,c.deleted]),
    libraryFor(s.workspace?.document.documentation.references??[],s.workspace?.document.documentation.library).epoch];
}
export async function retrievalBoundary(s:ProjectState):Promise<RetrievalBoundary>{return {project_id:s.project.project_id,structure_revision:s.project.structure_revision,workspace_revision:s.workspace?.revision??0,source_key:await sourceTextHash(JSON.stringify(retrievalSourceKeyInput(s)))};}
export async function requireRetrievalBoundary(s:ProjectState,b:RetrievalBoundary):Promise<void>{if(!equal(await retrievalBoundary(s),b))bad('source context changed; search again');}
export function validateRetrievalRequest(q:SourceSearchRequest):void {
  if(!q||Object.keys(q).some(k=>!['expected','terms','nominations','limit','historical_reference_ids'].includes(k)))bad('unsupported search field');
  validateBoundary(q.expected);
  if(!Array.isArray(q.terms)||q.terms.length>32||q.terms.some(t=>typeof t!=='string'||! /^[\p{L}\p{N}]{1,64}$/u.test(t)))bad('invalid literal search terms');
  if(!Array.isArray(q.nominations)||q.nominations.length>40)bad('too many nominations');
  if(new Set(q.nominations.map(n=>`${n.kind}:${n.source_id}`)).size!==q.nominations.length)bad('duplicate nomination');
  for(const n of q.nominations){if(Object.keys(n).some(k=>!['kind','source_id','score','reasons'].includes(k))||!['manuscript','reference'].includes(n.kind)||!validId(n.source_id)||!Number.isFinite(n.score)||n.score<0||n.score>200||!Array.isArray(n.reasons)||n.reasons.length>8||n.reasons.some(r=>typeof r!=='string'||r.length>240))bad('invalid source nomination');}
  if(!Number.isInteger(q.limit)||q.limit<1||q.limit>40)bad('candidate limit must be 1–40');
  validateHistorical(q.historical_reference_ids);
  if(!q.terms.length&&!q.nominations.length)bad('enter a question or choose a source');
}
const validId=(s:unknown):s is string=>typeof s==='string'&&s.trim().length>0&&s.length<=200&&!s.includes('\0');
function validateBoundary(b:RetrievalBoundary){if(!b||!validId(b.project_id)||!Number.isSafeInteger(b.structure_revision)||b.structure_revision<1||!Number.isSafeInteger(b.workspace_revision)||b.workspace_revision<0||!/^[a-f0-9]{64}$/.test(b.source_key)||Object.keys(b).some(k=>!['project_id','structure_revision','workspace_revision','source_key'].includes(k)))bad('invalid search boundary');}
function validateHistorical(ids:string[]){if(!Array.isArray(ids)||ids.length>12||new Set(ids).size!==ids.length||ids.some(id=>!validId(id)))bad('invalid historical source selection');}
export function validateReadRequest(q:PassageReadRequest):void {
  if(!q||Object.keys(q).some(k=>!['expected','candidate_ids','historical_reference_ids','max_units'].includes(k)))bad('unsupported read field');validateBoundary(q.expected);validateHistorical(q.historical_reference_ids);
  if(!Array.isArray(q.candidate_ids)||q.candidate_ids.length>12||q.candidate_ids.some(k=>typeof k!=='string'||k.length>2000)||new Set(q.candidate_ids).size!==q.candidate_ids.length)bad('choose at most 12 distinct passage packages');
  if(!Number.isSafeInteger(q.max_units)||q.max_units<1||q.max_units>80000)bad('invalid read budget');
}
export function retrievalWords(s:string):string[]{return s.toLowerCase().match(/[\p{L}\p{N}]+/gu)??[];}
export function sourceWindowKey(w:Pick<SearchWindow,'kind'|'source_id'|'revision'|'content_hash'|'block_id'|'start_utf16'|'end_utf16'>):string{return JSON.stringify([w.kind,w.source_id,w.revision,w.content_hash,w.block_id,w.start_utf16,w.end_utf16]);}
/** Non-overlapping evidence is chosen after search; overlapping index windows
 * avoid missing a phrase at a boundary. Windows never split surrogate pairs. */
export function textWindows(text:string):Array<[number,number]> {
  const out:Array<[number,number]>=[];let start=0;
  while(start<text.length){let end=Math.min(text.length,start+RETRIEVAL_LIMITS.window);if(!utf16Boundary(text,end))end--;out.push([start,end]);if(end===text.length)break;let next=end-RETRIEVAL_LIMITS.overlap;if(!utf16Boundary(text,next))next--;start=Math.max(start+1,next);}
  return out;
}
export async function buildRetrievalIndex(s:ProjectState,historical:string[]=[]):Promise<RetrievalIndex>{
  validateHistorical(historical);const w=s.workspace?.document??newWorkspace().document,refs=w.documentation.references,lib=libraryFor(refs,w.documentation.library);
  for(const id of historical){if(referenceStatus(refs,lib,id)!=='historical')bad('explicit historical source is unavailable, current or excluded');}
  const chapters=new Map(s.chapters.filter(c=>!c.deleted).map(c=>[c.chapter_id,c]));
  const scenes=s.scenes.filter(c=>!c.deleted&&chapters.has(c.chapter_id)).sort((a,b)=>chapters.get(a.chapter_id)!.order_index-chapters.get(b.chapter_id)!.order_index||a.order_index-b.order_index||cmp(a.scene_id,b.scene_id));
  const windows:SearchWindow[]=[];let units=0;
  const append=(base:Omit<SearchWindow,'key'|'start_utf16'|'end_utf16'|'body'>,text:string)=>{
    units+=text.length;if(units>RETRIEVAL_LIMITS.indexedUnits)bad('local index text limit exceeded; nothing was partially indexed');
    for(const [start_utf16,end_utf16] of textWindows(text)){const row={...base,start_utf16,end_utf16,body:text.slice(start_utf16,end_utf16)};windows.push({...row,key:sourceWindowKey(row)});if(windows.length>RETRIEVAL_LIMITS.windows)bad('local index window limit exceeded; nothing was partially indexed');}
  };
  let ordinal=0,current_scenes=0,empty_scenes=0;
  for(const scene of scenes){if(!scene.revision||!scene.head_json||!scene.content_hash){empty_scenes++;continue;}const doc=parseDoc(scene.head_json);if(!doc)bad('invalid canonical scene');const blocks=blocksFromDoc(doc!);if(!blocks.some(b=>b.text.length)){empty_scenes++;continue;}current_scenes++;
    for(const b of blocks)append({kind:'manuscript',source_id:scene.scene_id,revision:scene.revision,content_hash:scene.content_hash,block_id:b.uid,title:`${chapters.get(scene.chapter_id)!.title} / ${scene.title}`,chapter_id:scene.chapter_id,ordinal:ordinal++,currentness:'current'},b.text);
  }
  for(const ref of refs){const status=referenceStatus(refs,lib,ref.id);if(status!=='current'&&!(status==='historical'&&historical.includes(ref.id)))continue;
    append({kind:'reference',source_id:ref.id,revision:ref.revision,content_hash:await sourceTextHash(ref.text),block_id:null,title:`${ref.name} (v${ref.revision})`,chapter_id:null,ordinal:ordinal++,currentness:status},ref.text);
  }
  const current_references=refs.filter(r=>referenceStatus(refs,lib,r.id)==='current').length;
  return {boundary:await retrievalBoundary(s),windows,coverage:{current_scenes,current_references,empty_scenes,excluded_references:lib.documents.filter(d=>d.state==='excluded').length,historical_versions:refs.filter(r=>r.id!==lib.documents.find(d=>d.id===referenceDocumentId(r))?.current_version_id).length,removed_versions:lib.tombstones.length,indexed_windows:windows.filter(r=>r.currentness==='current').length,searched_windows:windows.length,historical_searched:historical.length,matched_windows:0,nominated_windows:0,candidate_count:0,omitted_candidates:0,pool_limited:false}};
}
function snippet(text:string,terms:string[]):string{const lower=text.toLowerCase();let at=terms.map(t=>lower.indexOf(t)).filter(i=>i>=0).sort((a,b)=>a-b)[0]??0;at=Math.max(0,at-60);if(!utf16Boundary(text,at))at--;let end=Math.min(text.length,at+280);if(!utf16Boundary(text,end))end--;return (at?'…':'')+text.slice(at,end)+(end<text.length?'…':'');}
/** Ranking is explainable candidate selection, never narrative truth. */
export function searchRetrievalIndex(index:RetrievalIndex,q:SourceSearchRequest):SourceSearchResult {
  validateRetrievalRequest(q);if(!equal(index.boundary,q.expected))bad('source context changed; search again');
  const terms=[...new Set(q.terms.map(t=>t.toLowerCase()))];let matched_windows=0,nominated_windows=0;
  const hits=index.windows.flatMap(row=>{
    const words=new Set(retrievalWords(row.body)),titleWords=new Set(retrievalWords(row.title));const hits=terms.filter(t=>words.has(t)||titleWords.has(t));
    const nomination=q.nominations.find(n=>n.kind===row.kind&&n.source_id===row.source_id);if(hits.length)matched_windows++;if(nomination)nominated_windows++;if(!hits.length&&!nomination)return [];
    const reasons:string[]=[];if(hits.length)reasons.push(`Literal passage/title matches: ${hits.slice(0,8).join(', ')}`);if(nomination)reasons.push(...nomination.reasons);
    const {body,...location}=row;return [{...location,snippet:snippet(body,terms),score:hits.reduce((n,t)=>n+(words.has(t)?8:0)+(titleWords.has(t)?2:0),0)+(nomination?.score??0),matched_terms:hits,reasons}];
  }).sort((a,b)=>b.score-a.score||a.ordinal-b.ordinal||a.start_utf16-b.start_utf16||cmp(a.key,b.key));
  const poolCounts=new Map<string,number>();const pool=hits.filter(h=>{const k=`${h.kind}:${h.source_id}`,n=poolCounts.get(k)??0;poolCounts.set(k,n+1);return n<3;}).slice(0,RETRIEVAL_LIMITS.pool),candidates:SourceCandidate[]=[],counts=new Map<string,number>();
  // Round-robin within score order: do not let a long/repetitive scene fill the pack.
  for(let round=0;round<RETRIEVAL_LIMITS.perSource;round++){for(const c of pool){const id=`${c.kind}:${c.source_id}`;if((counts.get(id)??0)!==round||candidates.includes(c))continue;
    if(candidates.some(x=>x.source_id===c.source_id&&x.kind===c.kind&&x.block_id===c.block_id&&Math.max(x.start_utf16,c.start_utf16)<Math.min(x.end_utf16,c.end_utf16)))continue;
    candidates.push(c);counts.set(id,round+1);if(candidates.length>=q.limit)break;
  }if(candidates.length>=q.limit)break;}
  return {boundary:index.boundary,index_version:1,engine:'memory-token-index',terms,candidates,coverage:{...index.coverage,matched_windows,nominated_windows,candidate_count:candidates.length,omitted_candidates:hits.length-candidates.length,pool_limited:hits.length>RETRIEVAL_LIMITS.pool}};
}
const safeEnd=(text:string,end:number)=>utf16Boundary(text,end)?end:end-1;
const safeStart=(text:string,start:number)=>utf16Boundary(text,start)?start:start-1;
/** Read current canonical sources again, not FTS snippets. Kept separate from
 * search so a summary nomination can never fabricate an evidence quotation. */
export async function readRetrievalPassages(s:ProjectState,index:RetrievalIndex,q:PassageReadRequest):Promise<PassageReadResult>{
  validateReadRequest(q);await requireRetrievalBoundary(s,q.expected);if(!equal(index.boundary,q.expected))bad('stale index');
  const w=s.workspace?.document??newWorkspace().document,passages:SourcePassage[]=[],omitted:Array<{candidate_id:string;reason:string}>=[];let units=0;
  for(const id of q.candidate_ids){const row=index.windows.find(r=>r.key===id);if(!row)bad('candidate is unavailable in this index');
    const segments:PassageSegment[]=[];let complete=false;
    if(row!.kind==='manuscript'){
      const scene=s.scenes.find(x=>!x.deleted&&x.scene_id===row!.source_id&&x.revision===row!.revision&&x.content_hash===row!.content_hash);if(!scene?.head_json)bad('source changed');
      const blocks=blocksFromDoc(parseDoc(scene!.head_json!)!),i=blocks.findIndex(b=>b.uid===row!.block_id);if(i<0)bad('block unavailable');
      const b=blocks[i],start=safeStart(b.text,Math.max(0,row!.start_utf16-160)),end=safeEnd(b.text,Math.min(b.text.length,row!.end_utf16+160));
      const add=(block:typeof b,a:number,z:number,role:'match'|'context')=>{if(z<=a)return;const span=spanAt(block.text,a,z);segments.push({text:span.exact_quote,role,source:manuscriptSource({anchor_id:crypto.randomUUID(),project_id:s.project.project_id,scene_id:scene!.scene_id,scene_revision:scene!.revision,start_block_id:block.uid,end_block_id:block.uid,...span,source_content_hash:scene!.content_hash!,resolution_status:'exact'})});};
      add(b,start,end,'match');if(i>0){const prev=blocks[i-1];add(prev,safeStart(prev.text,Math.max(0,prev.text.length-1600)),prev.text.length,'context');}
      if(i+1<blocks.length){const next=blocks[i+1];add(next,0,safeEnd(next.text,Math.min(next.text.length,1600)),'context');}
      segments.sort((a,z)=>{if(a.source.kind!=='manuscript'||z.source.kind!=='manuscript')return 0;const aId=a.source.anchor.start_block_id,zId=z.source.anchor.start_block_id;return blocks.findIndex(x=>x.uid===aId)-blocks.findIndex(x=>x.uid===zId);});
      complete=blocks.every(block=>!block.text.length||segments.some(p=>p.source.kind==='manuscript'&&p.source.anchor.start_block_id===block.uid&&p.source.anchor.start_utf16===0&&p.source.anchor.end_utf16===block.text.length));
    }else{
      const ref=w.documentation.references.find(r=>r.id===row!.source_id&&r.revision===row!.revision);if(!ref)bad('reference unavailable');const status=referenceStatus(w.documentation.references,w.documentation.library,ref!.id);
      if(status!=='current'&&!(status==='historical'&&q.historical_reference_ids.includes(ref!.id)))bad('reference excluded, removed or not explicitly selected as historical');
      const start=safeStart(ref!.text,Math.max(0,row!.start_utf16-160)),end=safeEnd(ref!.text,Math.min(ref!.text.length,row!.end_utf16+160));
      const source=await referencePassageSource(s.project.project_id,ref!,start,end,start,end);segments.push({text:source.span.exact_quote,source,role:'match'});complete=start===0&&end===ref!.text.length;
    }
    const size=segments.reduce((n,p)=>n+p.text.length,0);if(units+size>q.max_units){omitted.push({candidate_id:id,reason:'combined read budget'});continue;}
    units+=size;passages.push({candidate_id:id,kind:row!.kind,source_id:row!.source_id,title:row!.title,currentness:row!.currentness,segments,complete_source:complete,units:size});
  }
  const opened=new Map(passages.map(p=>[`${p.kind}:${p.source_id}`,p]));const full=new Set(passages.filter(p=>p.complete_source).map(p=>`${p.kind}:${p.source_id}`));
  return {boundary:index.boundary,passages,coverage:{opened_packages:passages.length,opened_sources:opened.size,full_scenes:[...full].filter(k=>k.startsWith('manuscript:')).length,full_references:[...full].filter(k=>k.startsWith('reference:')).length,excerpted_sources:opened.size-full.size,historical_sources:[...opened.values()].filter(p=>p.currentness==='historical').length,units,omitted}};
}
/** Restrict a citation to text actually fetched. Relative positions are UTF-16;
 * repeated words are selected explicitly rather than by first indexOf match. */
export function quoteRetrievedSegment(segment:PassageSegment,start:number,end:number):SourceDescriptor {
  if(segment.source.precision!=='passage'||segment.source.kind==='author_message')bad('not a fetched manuscript/reference passage');
  const s=parseSourceDescriptor(segment.source);const original=s.kind==='manuscript'?s.anchor.exact_quote:s.kind==='reference'&&s.precision==='passage'?s.span.exact_quote:null;
  if(segment.text!==original)bad('segment text differs from its fetched evidence');
  const relative=spanAt(segment.text,start,end);
  if(s.kind==='manuscript')return manuscriptSource({...s.anchor,anchor_id:crypto.randomUUID(),start_utf16:s.anchor.start_utf16+start,end_utf16:s.anchor.start_utf16+end,exact_quote:relative.exact_quote,prefix:start===0?s.anchor.prefix:relative.prefix,suffix:end===segment.text.length?s.anchor.suffix:relative.suffix});
  if(s.kind==='reference'&&s.precision==='passage')return {...s,span:{...relative,start_utf16:s.span.start_utf16+start,end_utf16:s.span.start_utf16+end,prefix:start===0?s.span.prefix:relative.prefix,suffix:end===segment.text.length?s.span.suffix:relative.suffix}};
  return bad('unavailable evidence');
}
