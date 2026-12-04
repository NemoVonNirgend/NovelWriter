import { MAX_REFERENCE_UNITS, MAX_REFERENCE_TOTAL } from './referenceLimits';
export { MAX_REFERENCE_UNITS, MAX_REFERENCE_TOTAL } from './referenceLimits';
/** The AI-owned notebook. This module has no editor/repository mutation capability.
 * The assistant maintains these records; the author may also edit any of them
 * directly. A record the author has edited is theirs: automatic maintenance
 * never overwrites or retires it, and records a suggestion instead. Only the
 * author (by editing, or by saying so in a direct conversation) changes it.
 * Corrections are overlays: an intention does not falsify the cited manuscript. */
import type { AuthorWorkspace, WorkspaceContext, WorkspaceMode, StoryThread, SceneNote, AuthorPreferences } from './workspace';
import { MAX_BOOK_SNAPSHOTS } from './bookSnapshots';
import type { BookSnapshot } from './bookSnapshots';
import { MAX_AUTHOR_COMMENTS, MAX_QUOTE } from './authorComments';
import type { AuthorComment } from './authorComments';
import type { ProjectState, DerivedFact, DerivedEntity } from './types';
import { authorMessageSource, checkAuthorMessageSource, messageIsTentative, parseSourceDescriptor, referenceDocumentSource } from './sourceContracts';
import { activeReferences, validateReferenceLibrary, preserveLibrary, bindReferenceCitation, assertReferenceEpoch, libraryFor } from './referenceLibrary';
import type { ReferenceLibrary, ReferenceCitation } from './referenceLibrary';
import type { SourceDescriptor, AuthorMessageSource } from './sourceContracts';

export type ReferenceDocument = {
  id: string; name: string; text: string; revision: number; imported_at: number;
  document_id?: string; content_hash?: string;
  format: 'text' | 'markdown' | 'docx'; conversions: string[];
};
export type NotebookCard = {
  id: string; kind: 'character' | 'place' | 'item' | 'world_rule' | 'note';
  name: string; text: string; certainty: 'tentative' | 'author_intent';
  reference_ids: string[]; updated_at: number;
  /** Missing on legacy cards; no exact reference locations are invented. */
  source_refs?: SourceDescriptor[];
  /** Application-owned flag for evidence-only records after privacy purge. */
  needs_refresh?: boolean;
};
export type RecordClarification = {
  id: string; target: 'fact' | 'entity'; target_id: string; value: string | null;
  note: string; identity_target: string | null; separate: boolean;
  message_id: string; created_at: number;
  author_source?: AuthorMessageSource;
};
export type DocumentationEvent = {
  id: string; at: number; producer: string; mode: string; target: string;
  reason: string; before: string; after: string;
};
/** What the assistant would have written over a record the author owns. */
export type RecordSuggestion = {
  id: string; target: string; at: number; reason: string;
  /** Readable form of the differing record. */
  proposed: string;
  /** Exact replacement text when the record is a single text (a brief entry). */
  value?: string;
};
/** What the export dialog remembers with the book. The cover image is chosen
 *  at export time and is not stored. */
export interface Publication {
  author: string; subtitle: string; language: string;
  copyright: string; dedication: string; epigraph: string; about_author: string; also_by: string; contact: string;
  scene_break: 'asterisks' | 'asterism' | 'diamond' | 'rule' | 'blank';
  theme: 'classic' | 'modern' | 'compact';
  page_size: 'trade' | 'digest' | 'pocket' | 'a5' | 'letter' | 'a4';
  scene_titles: boolean; toc_scenes: boolean;
}
export const PUBLICATION_TEXT: ReadonlyArray<readonly [keyof Publication & string, number]> = [['author', 500], ['subtitle', 500], ['language', 35], ['copyright', 4000], ['dedication', 4000], ['epigraph', 4000], ['about_author', 12000], ['also_by', 4000], ['contact', 1000]];
export const emptyPublication = (): Publication => ({ author: '', subtitle: '', language: 'en', copyright: '', dedication: '', epigraph: '', about_author: '', also_by: '', contact: '', scene_break: 'asterisks', theme: 'classic', page_size: 'trade', scene_titles: false, toc_scenes: false });
export interface DocumentationState {
  /** Keys ("thread:<id>", "scene_note:<scene id>") of records the author has edited by hand. */
  author_edits?: string[];
  /** Newest last; bounded. Never applied automatically. */
  suggestions?: RecordSuggestion[];
  /** The author's own comments and "fix later" markers on the manuscript. */
  author_comments?: AuthorComment[];
  /** Named whole-book snapshots: which saved revision each scene was at. */
  book_snapshots?: BookSnapshot[];
  /** Front and back matter and how reading copies are laid out. Never part of the manuscript. */
  publication?: Publication;
  library?: ReferenceLibrary;
  references: ReferenceDocument[];
  cards: NotebookCard[];
  clarifications: RecordClarification[];
  history: DocumentationEvent[];
  /** Successful source signatures, not arbitrary workspace timestamps. */
  completed_sources: string[];
}
/** Old remembered permission did not cover automatic reference intake. */
export function bookAssistantConsent(p:AuthorPreferences):boolean|undefined{
  return p.assistant_enabled===true&&p.authority_contract_version!==1?undefined:p.assistant_enabled;
}
export const emptyDocumentation = (): DocumentationState => ({ references: [], cards: [], clarifications: [], history: [], completed_sources: [] });
export const REFERENCE_CONTEXT_UNITS = 40_000;
export interface ReferenceSlice {id:string;revision:number;start:number;end:number}
const boundary=(text:string,at:number):number=>at>0&&at<text.length&&/[\uD800-\uDBFF]/.test(text[at-1])&&/[\uDC00-\uDFFF]/.test(text[at])?at-1:at;
export function referenceSlices(reference:ReferenceDocument):ReferenceSlice[]{
  const slices:ReferenceSlice[]=[];
  for(let start=0;start<reference.text.length;){const end=boundary(reference.text,Math.min(start+12000,reference.text.length));
    slices.push({id:reference.id,revision:reference.revision,start,end});if(end===reference.text.length)break;start=boundary(reference.text,end-300);
  }return slices;
}
export const referenceSliceKey=(s:ReferenceSlice)=>`reference:${s.id}:${s.revision}:${s.start}:${s.end}`;
export function validateReferenceSlices(w:AuthorWorkspace,scope:ReferenceSlice[]):void{checkReferenceSlices(w,scope,40000,8);}
export function validateReferenceToolSlices(w:AuthorWorkspace,scope:ReferenceSlice[]):void{checkReferenceSlices(w,scope,2_000_000,40);}
function checkReferenceSlices(w:AuthorWorkspace,scope:ReferenceSlice[],limit:number,maxSections:number):void{
  if(!scope.length||scope.length>maxSections)fail('invalid reference section scope');let units=0;
  for(const s of scope){const r=activeReferences(w).find(r=>r.id===s.id&&r.revision===s.revision);
    if(!r||!Number.isSafeInteger(s.start)||!Number.isSafeInteger(s.end)||s.start<0||s.end<=s.start||s.end>r.text.length||boundary(r.text,s.start)!==s.start||boundary(r.text,s.end)!==s.end)fail('invalid reference section');
    units+=s.end-s.start;
  }if(units>limit)fail('The selected reference documents exceed the reading-context allowance. Choose fewer documents or a model with a larger context.');
}
export function preserveReferenceDocuments(before:AuthorWorkspace,after:AuthorWorkspace):void{
  preserveLibrary(before,after);
  for(const old of before.documentation.references){const next=after.documentation.references.find(r=>r.id===old.id);
    if(!next||JSON.stringify(old)!==JSON.stringify(next))fail('reference originals cannot be edited or removed by a notebook update');
  }
}

const fail = (message: string): never => { throw new Error(`Documentation: ${message}`); };
const obj = (x: unknown): Record<string, unknown> => x !== null && typeof x === 'object' && !Array.isArray(x) ? x as Record<string, unknown> : fail('expected object');
const txt = (x: unknown, max = 12_000): string => typeof x === 'string' && x.length <= max && !x.includes('\0') ? x : fail('invalid text');
const arr = (x: unknown, max: number): unknown[] => Array.isArray(x) && x.length <= max ? x : fail('invalid list');
const enumValue = <T extends string>(x: unknown, choices: readonly T[]): T => typeof x === 'string' && choices.includes(x as T) ? x as T : fail('invalid choice');
const ident = (x: unknown): string => { const s=txt(x,200); return s.trim() ? s : fail('empty ID'); };
const timestamp = (x: unknown): number => typeof x==='number' && Number.isSafeInteger(x) && x>=0 ? x : fail('invalid timestamp');
const bool = (x: unknown): boolean => typeof x==='boolean' ? x : fail('invalid flag');
const keys = (x: Record<string,unknown>, allowed: string[]): void => { if (Object.keys(x).some(k=>!allowed.includes(k))) fail('unsupported operation field'); };
const clone = <T>(x:T):T => structuredClone(x);
const uid=()=>crypto.randomUUID();
const excerpt=(s:string,n:number)=>s.slice(0,boundary(s,Math.min(s.length,n)));

export function validateDocumentation(value: unknown): DocumentationState {
  const v=obj(value ?? emptyDocumentation());
  keys(v,['references','cards','clarifications','history','completed_sources','library','author_edits','suggestions','author_comments','book_snapshots','publication']);
  const references=arr(v.references,200).map(x=>{
    const r=obj(x); keys(r,['id','name','text','revision','imported_at','format','conversions','document_id','content_hash']);
    if(r.content_hash!==undefined&&(typeof r.content_hash!=='string'||!(/^[a-f0-9]{64}$/).test(r.content_hash)))fail('invalid reference hash');
    if(r.document_id!==undefined)ident(r.document_id);
    if(!Number.isSafeInteger(r.revision)||(r.revision as number)<1)fail('invalid reference revision');
    return {id:ident(r.id),name:txt(r.name,500),text:txt(r.text,MAX_REFERENCE_UNITS),revision:r.revision as number,
      ...(r.document_id===undefined?{}:{document_id:r.document_id as string}),...(r.content_hash===undefined?{}:{content_hash:r.content_hash as string}),
      imported_at:timestamp(r.imported_at),format:enumValue(r.format,['text','markdown','docx'] as const),conversions:arr(r.conversions,100).map(s=>txt(s,2000))};
  });
  if(references.reduce((n,r)=>n+r.text.length,0)>MAX_REFERENCE_TOTAL)fail(`reference library exceeds ${MAX_REFERENCE_TOTAL.toLocaleString()} retained text units`);
  const cards=arr(v.cards,1000).map(x=>{const c=obj(x);keys(c,['id','kind','name','text','certainty','reference_ids','updated_at','source_refs','needs_refresh']);return {
    id:ident(c.id),kind:enumValue(c.kind,['character','place','item','world_rule','note'] as const),name:txt(c.name,500),text:txt(c.text),
    certainty:enumValue(c.certainty,['tentative','author_intent'] as const),reference_ids:arr(c.reference_ids,40).map(ident),updated_at:timestamp(c.updated_at),
    ...(c.source_refs===undefined?{}:{source_refs:arr(c.source_refs,50).map(parseSourceDescriptor)}),
    ...(c.needs_refresh===undefined?{}:{needs_refresh:bool(c.needs_refresh)}),
  };});
  const clarifications=arr(v.clarifications,2000).map(x=>{const c=obj(x);keys(c,['id','target','target_id','value','note','identity_target','separate','message_id','created_at','author_source']);
    const source=c.author_source===undefined?undefined:parseSourceDescriptor(c.author_source);
    if(source&&(source.kind!=='author_message'||source.message_id!==c.message_id))fail('invalid clarification source');
    return {
    id:ident(c.id),target:enumValue(c.target,['fact','entity'] as const),target_id:ident(c.target_id),value:c.value===null?null:txt(c.value),
    note:txt(c.note),identity_target:c.identity_target===null?null:ident(c.identity_target),separate:bool(c.separate),message_id:ident(c.message_id),created_at:timestamp(c.created_at),
    ...(source?{author_source:source as AuthorMessageSource}:{}),
  };});
  const history=arr(v.history,200).map(x=>{const h=obj(x);keys(h,['id','at','producer','mode','target','reason','before','after']);return {
    id:ident(h.id),at:timestamp(h.at),producer:txt(h.producer,200),mode:txt(h.mode,40),target:txt(h.target,300),reason:txt(h.reason,2000),before:txt(h.before,2000),after:txt(h.after,2000),
  };});
  for(const rows of [references,cards,clarifications,history])if(new Set(rows.map(r=>r.id)).size!==rows.length)fail('duplicate record ID');
  const refIds=new Set(references.map(r=>r.id));for(const c of cards){
    for(const id of c.reference_ids)if(!refIds.has(id))fail('unknown reference document');
    for(const source of c.source_refs??[])if(source.kind==='reference'&&!c.reference_ids.includes(source.reference_id))fail('reference source must belong to the card');
  }
  const targets=new Set<string>();for(const c of clarifications){const k=`${c.target}:${c.target_id}`;if(targets.has(k))fail('duplicate clarification');targets.add(k);}
  for(const c of clarifications.filter(c=>c.target==='entity')){
    let next:string|null=c.target_id;const seen=new Set<string>();
    while(next){if(seen.has(next))fail('cyclic identity association');seen.add(next);next=clarifications.find(x=>x.target==='entity'&&x.target_id===next)?.identity_target??null;}
  }
  const author_edits=v.author_edits===undefined?undefined:arr(v.author_edits,3000).map(k=>{const key=txt(k,300);return (/^(thread|scene_note):\S/).test(key)?key:fail('invalid author edit key');});
  if(author_edits&&new Set(author_edits).size!==author_edits.length)fail('duplicate author edit key');
  const suggestions=v.suggestions===undefined?undefined:arr(v.suggestions,MAX_SUGGESTIONS).map(x=>{const g=obj(x);keys(g,['id','target','at','reason','proposed','value']);return {
    id:ident(g.id),target:txt(g.target,300),at:timestamp(g.at),reason:txt(g.reason,2000),proposed:txt(g.proposed,2000),...(g.value===undefined?{}:{value:txt(g.value,12_000)}),
  };});
  if(suggestions&&new Set(suggestions.map(g=>g.id)).size!==suggestions.length)fail('duplicate record ID');
  const author_comments=v.author_comments===undefined?undefined:arr(v.author_comments,MAX_AUTHOR_COMMENTS).map(x=>{const c=obj(x);keys(c,['id','scene_id','block_id','quote','prefix','suffix','text','kind','status','created_at']);
    const quote=txt(c.quote,MAX_QUOTE);if(!quote)fail('comment has no passage');
    return {id:ident(c.id),scene_id:ident(c.scene_id),block_id:ident(c.block_id),quote,prefix:txt(c.prefix,100),suffix:txt(c.suffix,100),text:txt(c.text,12_000),kind:enumValue(c.kind,['comment','fix'] as const),status:enumValue(c.status,['open','done'] as const),created_at:timestamp(c.created_at)};});
  if(author_comments&&new Set(author_comments.map(c=>c.id)).size!==author_comments.length)fail('duplicate record ID');
  const count=(x:unknown,max:number):number=>typeof x==='number'&&Number.isSafeInteger(x)&&x>=0&&x<=max?x:fail('invalid count');
  let snapshotScenes=0;
  const book_snapshots=v.book_snapshots===undefined?undefined:arr(v.book_snapshots,MAX_BOOK_SNAPSHOTS).map(x=>{const b=obj(x);keys(b,['id','name','created_at','chapters']);const name=txt(b.name,200);if(!name.trim())fail('snapshot has no name');
    return {id:ident(b.id),name,created_at:timestamp(b.created_at),chapters:arr(b.chapters,2000).map(y=>{const c=obj(y);keys(c,['chapter_id','title','scenes']);
      return {chapter_id:ident(c.chapter_id),title:txt(c.title,500),scenes:arr(c.scenes,5000).map(z=>{const s=obj(z);keys(s,['scene_id','title','revision','content_hash','words']);
        if(++snapshotScenes>100_000)fail('snapshots list too many scenes');
        if(s.content_hash!==null&&(typeof s.content_hash!=='string'||!(/^[a-f0-9]{64}$/).test(s.content_hash)))fail('invalid snapshot hash');
        return {scene_id:ident(s.scene_id),title:txt(s.title,500),revision:count(s.revision,1e9),content_hash:s.content_hash as string|null,words:count(s.words,1e8)};})};})};});
  if(book_snapshots&&new Set(book_snapshots.map(b=>b.id)).size!==book_snapshots.length)fail('duplicate record ID');
  let publication:Publication|undefined;
  if(v.publication!==undefined){const p=obj(v.publication);keys(p,[...PUBLICATION_TEXT.map(x=>x[0]),'scene_break','theme','page_size','scene_titles','toc_scenes']);
    publication={...emptyPublication(),...Object.fromEntries(PUBLICATION_TEXT.map(([k,max])=>[k,txt(p[k],max)])),scene_break:enumValue(p.scene_break,['asterisks','asterism','diamond','rule','blank'] as const),theme:enumValue(p.theme,['classic','modern','compact'] as const),page_size:enumValue(p.page_size,['trade','digest','pocket','a5','letter','a4'] as const),scene_titles:bool(p.scene_titles),toc_scenes:bool(p.toc_scenes)};}
  return {references,library:validateReferenceLibrary(v.library,references),cards,clarifications,history,completed_sources:arr(v.completed_sources,2000).map(s=>txt(s,2000)),...(author_edits?{author_edits}:{}),...(suggestions?{suggestions}:{}),...(author_comments?{author_comments}:{}),...(book_snapshots?{book_snapshots}:{}),...(publication?{publication}:{})};
}

export const MAX_SUGGESTIONS=200;
/** True when the author has edited this record by hand (see `author_edits`). */
export const authorOwns=(w:AuthorWorkspace,key:string):boolean=>w.documentation.author_edits?.includes(key)??false;
export function markAuthorEdit(w:AuthorWorkspace,key:string):void{
  const list=w.documentation.author_edits??=[];if(!list.includes(key))list.push(key);
}
export function releaseAuthorEdit(w:AuthorWorkspace,key:string):void{
  if(w.documentation.author_edits)w.documentation.author_edits=w.documentation.author_edits.filter(k=>k!==key);
  if(w.documentation.suggestions)w.documentation.suggestions=w.documentation.suggestions.filter(g=>g.target!==key);
}
/** Maintenance met a record the author owns: keep theirs, note the difference. */
export function suggestInstead(w:AuthorWorkspace,target:string,reason:string,proposed:string,value?:string):void{
  const text=excerpt(proposed,2000);if(!text.trim())return;
  const list=(w.documentation.suggestions??=[]).filter(g=>g.target!==target);
  list.push({id:uid(),target:target.slice(0,300),at:Date.now(),reason:excerpt(reason,2000),proposed:text,...(value===undefined?{}:{value:value.slice(0,12_000)})});
  w.documentation.suggestions=list.slice(-MAX_SUGGESTIONS);
}

export function validateDocumentationReferences(d:DocumentationState,state:Pick<ProjectState,'facts'|'entities'>,messages:AuthorWorkspace['messages']):void {
  for(const c of d.clarifications){
    if(c.target==='fact'&&!state.facts.some(f=>f.fact_id===c.target_id))fail('unknown fact target');
    if(c.target==='entity'){
      const entity=state.entities.find(e=>e.entity_id===c.target_id)??fail('unknown entity target');
      if(c.identity_target){const other=state.entities.find(e=>e.entity_id===c.identity_target);if(!other||other.entity_id===c.target_id||other.kind!==entity.kind||c.separate)fail('invalid identity association');}
    }else if(c.identity_target||c.separate)fail('fact clarification cannot associate identities');
    if(!messages.some(m=>m.id===c.message_id&&m.role==='author'))fail('clarification has no author conversation source');
  }
  // Association chains must terminate. A model cannot introduce cycles.
  for(const c of d.clarifications.filter(c=>c.target==='entity')){
    let next:string|null=c.target_id;const seen=new Set<string>();
    while(next){if(seen.has(next))fail('cyclic identity association');seen.add(next);next=d.clarifications.find(x=>x.target==='entity'&&x.target_id===next)?.identity_target??null;}
  }
}

export type DocumentationUpdate =
  | {kind:'card';id:string|null;record_kind:NotebookCard['kind'];name:string;text:string;certainty:NotebookCard['certainty'];reference_ids:string[];reference_citations?:ReferenceCitation[];reason:string}
  | {kind:'thread';category?:'open_question';id:string|null;title:string;question:string;importance:StoryThread['importance'];status:StoryThread['status'];notes:string;reason:string}
  | {kind:'scene_note';scene_id:string;pov:string;time_label:string;purpose:string;synopsis:string;notes:string;chronology:number|null;reason:string}
  | {kind:'fact';fact_id:string;value:string|null;note:string;reason:string}
  | {kind:'entity';entity_id:string;preferred_name:string|null;notes:string;identity_target:string|null;separate:boolean;reason:string}
  | {kind:'retire';collection:'cards'|'beats'|'links'|'threads';id:string;reason:string};

/** Exact allow-list: no prose, scene creation/reordering, SQL or arbitrary paths. */
export function parseDocumentationUpdates(raw:unknown,ctx:WorkspaceContext,mode:WorkspaceMode):DocumentationUpdate[]{
  if(raw===undefined)return [];
  const scope=ctx.documentation;
  return arr(raw,40).map(x=>{
    const r=obj(x),kind=txt(r.kind,30),reason=txt(r.reason,2000);
    if(!reason.trim())fail('an update needs an explanation');
    const known=(collection:'cards'|'threads'|'beats'|'links',id:unknown)=>{if(id===null)return null;const s=ident(id);if(!scope?.record_ids[collection].includes(s))fail(`unknown ${collection} target`);return s;};
    if(kind==='card'){
      keys(r,['kind','id','record_kind','name','text','certainty','reference_ids','reference_citations','reason']);
      const reference_ids=arr(r.reference_ids,40).map(ident);if(reference_ids.some(id=>!scope?.reference_ids.includes(id)))fail('reference was not supplied');
      if(r.reference_citations!==undefined)for(const q of arr(r.reference_citations,30)){const source=bindReferenceCitation(q,ctx.project_id,scope?.reference_sections??[]);if(source.kind!=='reference'||!reference_ids.includes(source.reference_id))fail('citation must support a listed reference');}
      const certainty=enumValue(r.certainty,['tentative','author_intent'] as const);
      if(certainty==='author_intent'&&(!['conversation','onboarding'].includes(mode)||!scope?.author_message||scope.author_message.role!=='author'||messageIsTentative(scope.author_message.text)))fail('author intent requires a non-tentative actual author message');
      return {kind,id:known('cards',r.id),record_kind:enumValue(r.record_kind,['character','place','item','world_rule','note'] as const),name:txt(r.name,500),text:txt(r.text),certainty,reference_ids,...(r.reference_citations===undefined?{}:{reference_citations:clone(r.reference_citations) as ReferenceCitation[]}),reason};
    }
    if(kind==='thread'){
      keys(r,['kind','id','title','question','importance','status','notes','reason','category']);
      if(r.category!==undefined)enumValue(r.category,['open_question'] as const);
      if(r.status==='deliberately_open'&&!scope?.thread_titles?.some(t=>t.id===r.id&&t.status==='deliberately_open')&&(!['conversation','onboarding'].includes(mode)||!scope?.author_message||scope.author_message.role!=='author'||messageIsTentative(scope.author_message.text)))fail('only an actual author conversation can introduce a deliberately open thread');
      return {kind,...(r.category===undefined?{}:{category:'open_question' as const}),id:known('threads',r.id),title:txt(r.title,500),question:txt(r.question),importance:enumValue(r.importance,['central','supporting','minor'] as const),status:enumValue(r.status,['open','resolved','deliberately_open'] as const),notes:txt(r.notes),reason};
    }
    if(kind==='scene_note'){
      if(ctx.complete_scene_ids&&!ctx.complete_scene_ids.includes(String(r.scene_id)))fail('A partial passage cannot authorize a complete scene note.');
      keys(r,['kind','scene_id','pov','time_label','purpose','synopsis','notes','chronology','reason']);
      const scene_id=ident(r.scene_id);if(!ctx.sources.some(s=>s.scene_id===scene_id))fail('scene note must refer to a full supplied scene');
      if(r.chronology!==null&&(typeof r.chronology!=='number'||!Number.isFinite(r.chronology)))fail('invalid chronology');
      return {kind,scene_id,pov:txt(r.pov),time_label:txt(r.time_label),purpose:txt(r.purpose),synopsis:txt(r.synopsis),notes:txt(r.notes),chronology:r.chronology as number|null,reason};
    }
    if(kind==='fact'||kind==='entity'){
      if(!['conversation','onboarding'].includes(mode)||!scope?.author_message_id||!scope.author_message||scope.author_message.role!=='author'||scope.author_message.id!==scope.author_message_id||messageIsTentative(scope.author_message.text))return fail('record corrections require a non-tentative author conversation, not background inference');
      if(kind==='fact'){
        keys(r,['kind','fact_id','value','note','reason']);const fact_id=ident(r.fact_id);if(!scope.fact_ids.includes(fact_id))fail('unknown fact target');
        return {kind,fact_id,value:r.value===null?null:txt(r.value),note:txt(r.note),reason};
      }
      keys(r,['kind','entity_id','preferred_name','notes','identity_target','separate','reason']);
      const entity_id=ident(r.entity_id),identity_target=r.identity_target===null?null:ident(r.identity_target),separate=bool(r.separate);
      const entity=scope.entities.find(e=>e.id===entity_id)??fail('unknown identity');
      if(identity_target){const other=scope.entities.find(e=>e.id===identity_target);if(!other||other.id===entity_id||other.kind!==entity.kind||separate)fail('invalid association');}
      return {kind,entity_id,preferred_name:r.preferred_name===null?null:txt(r.preferred_name,500),notes:txt(r.notes),identity_target,separate,reason};
    }
    if(kind==='retire'){
      keys(r,['kind','collection','id','reason']);const collection=enumValue(r.collection,['cards','beats','links','threads'] as const),id=known(collection,r.id);if(!id)return fail('retire needs an existing record');
      return {kind,collection,id,reason};
    }
    return fail('unsupported operation; documentation cannot edit the manuscript');
  });
}

export function recordDocumentationEvent(w:AuthorWorkspace,producer:string,mode:string,target:string,reason:string,before:unknown,after:unknown):void{
  const old=JSON.stringify(before??null),next=JSON.stringify(after??null);if(old===next)return;
  w.documentation.history.push({id:uid(),at:Date.now(),producer:producer.slice(0,200),mode,target:target.slice(0,300),reason:excerpt(reason,2000),before:excerpt(old,2000),after:excerpt(next,2000)});
  w.documentation.history=w.documentation.history.slice(-200);
}

export function applyDocumentationUpdates(w:AuthorWorkspace,updates:DocumentationUpdate[],ctx:WorkspaceContext,mode:WorkspaceMode,producer:string):void {
  const authored=['conversation','onboarding'].includes(mode);
  // Revalidate at application as well as parsing. A typed object is not authority.
  parseDocumentationUpdates(updates,ctx,mode);
  if(ctx.documentation?.reference_epoch!==undefined)assertReferenceEpoch(w,ctx.documentation.reference_epoch);
  const captured=ctx.documentation?.author_message;
  const authorSource=authored&&captured?authorMessageSource(ctx.project_id,captured):undefined;
  if(authorSource)checkAuthorMessageSource(authorSource,{project_id:ctx.project_id,messages:w.messages});
  for(const u of updates){
    let before:unknown=null,after:unknown=null,target='';
    if(u.kind==='card'){
      const existing=u.id?w.documentation.cards.find(c=>c.id===u.id):w.documentation.cards.find(c=>c.kind===u.record_kind&&c.name===u.name&&c.text===u.text);
      // Explicit intent survives a subsequent background interpretation.
      if(existing?.certainty==='author_intent'&&!authored){if(existing.text!==u.text||existing.name!==u.name)suggestInstead(w,`card:${existing.id}`,u.reason,`${u.name}: ${u.text}`);continue;}
      before=existing?clone(existing):null;
      const exact=(u.reference_citations??[]).map(q=>bindReferenceCitation(q,ctx.project_id,ctx.documentation?.reference_sections??[]));
      const source_refs:SourceDescriptor[]=[...exact,...u.reference_ids.filter(id=>!exact.some(s=>s.kind==='reference'&&s.reference_id===id)).map(referenceId=>{
        const reference=ctx.documentation?.reference_versions?.find(r=>r.id===referenceId);
        if(!reference)throw new Error('Documentation: missing captured reference revision');
        return referenceDocumentSource(ctx.project_id,reference.id,reference.revision);
      })];
      if(u.certainty==='author_intent'&&authorSource)source_refs.push(authorSource);
      const card:NotebookCard={id:existing?.id??uid(),kind:u.record_kind,name:u.name,text:u.text,certainty:u.certainty,reference_ids:u.reference_ids,source_refs,updated_at:Date.now()};
      if(existing&&existing.kind===card.kind&&existing.name===card.name&&existing.text===card.text&&existing.certainty===card.certainty&&JSON.stringify(existing.reference_ids)===JSON.stringify(card.reference_ids)&&JSON.stringify(existing.source_refs??[])===JSON.stringify(card.source_refs??[]))card.updated_at=existing.updated_at;
      if(existing){delete existing.needs_refresh;Object.assign(existing,card);}else w.documentation.cards.push(card);after=card;target=`card:${card.id}`;
    }else if(u.kind==='thread'){
      const existing=u.id?w.threads.find(t=>t.id===u.id):w.threads.find(t=>t.category===u.category&&t.title===u.title&&t.question===u.question);before=existing?clone(existing):null;
      if(existing&&!authored&&authorOwns(w,`thread:${existing.id}`)){if(existing.title!==u.title||existing.question!==u.question||existing.notes!==u.notes||existing.status!==u.status)suggestInstead(w,`thread:${existing.id}`,u.reason,`${u.title} (${u.status.replaceAll('_',' ')}): ${u.question}${u.notes?` — ${u.notes}`:''}`);continue;}
      const thread:StoryThread={...(u.category?{category:u.category}:{}),reference_epoch:libraryFor(w.documentation.references,w.documentation.library).epoch,id:existing?.id??uid(),title:u.title,question:u.question,importance:u.importance,status:!authored&&existing?.status==='deliberately_open'?existing.status:u.status,notes:u.notes};
      if(existing)Object.assign(existing,thread);else w.threads.push(thread);after=thread;target=`thread:${thread.id}`;
    }else if(u.kind==='scene_note'){
      const existing=w.scene_notes.find(n=>n.scene_id===u.scene_id);before=existing?clone(existing):null;
      if(existing&&!authored&&authorOwns(w,`scene_note:${u.scene_id}`)){if(existing.pov!==u.pov||existing.time_label!==u.time_label||existing.purpose!==u.purpose||existing.notes!==u.notes||existing.author_summary!==u.synopsis)suggestInstead(w,`scene_note:${u.scene_id}`,u.reason,[u.synopsis,u.pov&&`Point of view: ${u.pov}`,u.time_label&&`Time: ${u.time_label}`,u.purpose&&`Purpose: ${u.purpose}`,u.notes].filter(Boolean).join(' · '));continue;}
      const note:SceneNote={reference_epoch:libraryFor(w.documentation.references,w.documentation.library).epoch,scene_id:u.scene_id,pov:u.pov,time_label:u.time_label,purpose:u.purpose,author_summary:u.synopsis,notes:u.notes,chronology:u.chronology,status:existing?.status??'draft'};
      if(existing)Object.assign(existing,note);else w.scene_notes.push(note);after=note;target=`scene_note:${u.scene_id}`;
    }else if(u.kind==='fact'||u.kind==='entity'){
      const targetId=u.kind==='fact'?u.fact_id:u.entity_id;const existing=w.documentation.clarifications.find(c=>c.target===u.kind&&c.target_id===targetId);before=existing?clone(existing):null;
      const correction:RecordClarification={id:existing?.id??uid(),target:u.kind,target_id:targetId,value:u.kind==='fact'?u.value:u.preferred_name,
        note:u.kind==='fact'?u.note:u.notes,identity_target:u.kind==='entity'?u.identity_target:null,separate:u.kind==='entity'?u.separate:false,message_id:ctx.documentation!.author_message_id!,created_at:Date.now(),author_source:authorSource};
      if(existing)Object.assign(existing,correction);else w.documentation.clarifications.push(correction);after=correction;target=`${u.kind}:${targetId}`;
    }else{
      const collection=u.collection,rows=collection==='cards'?w.documentation.cards:w[collection];before=rows.find(r=>r.id===u.id)??null;target=`${collection}:${u.id}`;
      if(!authored&&((collection==='cards'&&w.documentation.cards.some(c=>c.id===u.id&&c.certainty==='author_intent'))||
        ((collection==='beats'||collection==='links')&&w[collection].some(r=>r.id===u.id&&r.origin==='author'))||
        (collection==='threads'&&w.threads.some(t=>t.id===u.id&&(t.status==='deliberately_open'||authorOwns(w,`thread:${t.id}`))))))
        {suggestInstead(w,`${collection.replace(/s$/,'')}:${u.id}`,u.reason,'The assistant would remove this record.');continue;}
      if(collection==='cards')w.documentation.cards=w.documentation.cards.filter(r=>r.id!==u.id);
      else if(collection==='threads'){w.threads=w.threads.filter(t=>t.id!==u.id);for(const r of [...w.beats,...w.links])if(r.thread_id===u.id)r.thread_id=null;}
      else if(collection==='beats')w.beats=w.beats.filter(b=>b.id!==u.id);else w.links=w.links.filter(l=>l.id!==u.id);
    }
    recordDocumentationEvent(w,producer,mode,target,u.reason,before,after);
  }
}

export function effectiveFact(f:DerivedFact,w:AuthorWorkspace):DerivedFact{
  const c=w.documentation.clarifications.find(c=>c.target==='fact'&&c.target_id===f.fact_id);
  return c?{...f,author_value:c.value,author_note:c.note}:f;
}
export function effectiveEntity(e:DerivedEntity,w:AuthorWorkspace):DerivedEntity{
  const c=w.documentation.clarifications.find(c=>c.target==='entity'&&c.target_id===e.entity_id);
  return c?{...e,name:c.value??e.name,identity_target:c.identity_target,author_separated:c.separate}:e;
}
export function appendReference(w:AuthorWorkspace,reference:ReferenceDocument):void{
  if(w.documentation.references.some(r=>r.name===reference.name&&r.text===reference.text))return;
  const next=clone(w.documentation);next.references.push(reference);if(next.library)next.library.documents.push({id:reference.document_id??reference.id,current_version_id:reference.id,state:'active',generation:1});w.documentation=validateDocumentation(next);
}
/** A bounded, explicitly disclosed prefix. The original converted reference is retained. */
export function referenceContext(w:AuthorWorkspace):Array<{id:string;name:string;text:string;revision:number;truncated:boolean}>{
  let budget=REFERENCE_CONTEXT_UNITS;const out=[];
  for(const r of [...activeReferences(w)].reverse()){
    if(budget<=0)break;const text=r.text.slice(0,boundary(r.text,Math.min(r.text.length,16000,budget)));budget-=text.length;
    out.push({id:r.id,name:r.name,text,revision:r.revision,truncated:text.length<r.text.length});
  }
  return out;
}
