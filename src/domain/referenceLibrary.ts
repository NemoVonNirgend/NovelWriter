import { MAX_REFERENCE_UNITS, MAX_REFERENCE_TOTAL } from './referenceLimits';
/** P02: author-owned source lifecycle. Models can cite versions, never replace,
 * exclude or purge them. ReferenceDocument.id remains the immutable version ID
 * used by P01; document_id identifies its stable logical document. */
import type { AuthorWorkspace } from './workspace';
import type { ReferenceDocument, NotebookCard } from './documentation';
import type { SourceDescriptor } from './sourceContracts';
import { sourceTextHash, checkSourceSpan, parseSourceDescriptor, spanAt, utf16Boundary } from './sourceContracts';
import { createBookChange, parseBookChange } from './bookChanges';
import type { BookChangeEvent } from './bookChanges';

export interface ReferenceHead { id:string; current_version_id:string|null; state:'active'|'excluded'|'purged'; generation:number }
export interface ReferenceTombstone { id:string; document_id:string; revision:number }
export interface ReferenceLibrary { schema_version:1; epoch:number; documents:ReferenceHead[]; tombstones:ReferenceTombstone[]; changes:BookChangeEvent[] }
export type ReferenceInput = Pick<ReferenceDocument,'name'|'text'|'format'|'conversions'>;
export type ReferenceAction =
  | {kind:'add';reference:ReferenceInput}
  | {kind:'replace';document_id:string;reference:ReferenceInput}
  | {kind:'exclude'|'enable'|'purge';document_id:string};
export type ReferenceStatus = 'current'|'historical'|'excluded'|'removed';
const bad=(m:string):never=>{throw new Error(`Reference library: ${m}`);};
const object=(v:unknown):Record<string,unknown>=>v!==null&&typeof v==='object'&&!Array.isArray(v)?v as Record<string,unknown>:bad('expected an object');
const keys=(v:Record<string,unknown>,allowed:string[])=>{if(Object.keys(v).some(k=>!allowed.includes(k)))bad('unsupported source action or field');};
const ident=(v:unknown):string=>typeof v==='string'&&v.trim().length>0&&v.length<=200&&!v.includes('\0')?v:bad('invalid identity');
const integer=(v:unknown,min=0):number=>typeof v==='number'&&Number.isSafeInteger(v)&&v>=min?v:bad('invalid integer');
const rows=(v:unknown,max:number):unknown[]=>Array.isArray(v)&&v.length<=max?v:bad('invalid or oversized list');
export const referenceDocumentId=(r:ReferenceDocument)=>r.document_id??r.id;
export function libraryFor(references:ReferenceDocument[],raw?:ReferenceLibrary):ReferenceLibrary {
  if(raw)return raw;
  return {schema_version:1,epoch:0,documents:references.map(r=>({id:referenceDocumentId(r),current_version_id:r.id,state:'active',generation:1})),tombstones:[],changes:[]};
}
export function validateReferenceLibrary(raw:unknown,references:ReferenceDocument[]):ReferenceLibrary {
  if(raw===undefined)return validateReferenceLibrary(libraryFor(references),references);
  const v=object(raw);keys(v,['schema_version','epoch','documents','tombstones','changes']);
  if(v.schema_version!==1)bad('unsupported library version');
  const documents=rows(v.documents,2000).map(x=>{const d=object(x);keys(d,['id','current_version_id','state','generation']);
    if(!['active','excluded','purged'].includes(d.state as string))bad('invalid reference state');
    return {id:ident(d.id),current_version_id:d.current_version_id===null?null:ident(d.current_version_id),state:d.state as ReferenceHead['state'],generation:integer(d.generation,1)};});
  if(documents.filter(d=>d.state!=='purged').length>40)bad('at most 40 retained reference documents');
  const tombstones=rows(v.tombstones,2000).map(x=>{const t=object(x);keys(t,['id','document_id','revision']);return {id:ident(t.id),document_id:ident(t.document_id),revision:integer(t.revision,1)};});
  const changes=rows(v.changes,2000).map(parseBookChange);
  for(const c of changes)if(c.kind!=='reference_lifecycle')bad('not a reference lifecycle event');
  for(const a of [documents,tombstones])if(new Set(a.map(x=>x.id)).size!==a.length)bad('duplicate source identity');
  if(new Set(changes.map(c=>c.event_id)).size!==changes.length)bad('duplicate lifecycle event');
  const versionIds=new Set(references.map(r=>r.id));
  for(const t of tombstones)if(versionIds.has(t.id)||!documents.some(d=>d.id===t.document_id&&d.state==='purged'))bad('purged source was resurrected');
  for(const d of documents){const versions=references.filter(r=>referenceDocumentId(r)===d.id);
    if(d.state==='purged'){if(d.current_version_id!==null||versions.length||!tombstones.some(t=>t.document_id===d.id))bad('invalid purge tombstone');continue;}
    if(!versions.length||!versions.some(r=>r.id===d.current_version_id))bad('reference originals unavailable: missing current reference version');
    const ordered=[...versions].sort((a,b)=>a.revision-b.revision);
    const start=ordered[0].document_id===undefined?ordered[0].revision:1;
    if(ordered.some((r,i)=>r.revision!==start+i)||d.current_version_id!==ordered.at(-1)!.id)bad('broken version lineage');
  }
  for(const r of references)if(!documents.some(d=>d.id===referenceDocumentId(r)&&d.state!=='purged'))bad('orphan reference version');
  return {schema_version:1,epoch:integer(v.epoch),documents,tombstones,changes};
}
export function referenceStatus(references:ReferenceDocument[],library:ReferenceLibrary|undefined,id:string):ReferenceStatus {
  const l=libraryFor(references,library),r=references.find(r=>r.id===id);
  if(!r)return 'removed';
  const head=l.documents.find(d=>d.id===referenceDocumentId(r));
  if(!head||head.state==='purged')return 'removed';
  if(head.state==='excluded')return 'excluded';
  return head.current_version_id===id?'current':'historical';
}
export const activeReferences=(w:AuthorWorkspace)=>w.documentation.references.filter(r=>referenceStatus(w.documentation.references,w.documentation.library,r.id)==='current');
export function cardReferenceStatus(w:AuthorWorkspace,c:NotebookCard):'current'|'partial'|'historical'|'author_intent' {
  if(c.source_refs?.some(s=>s.kind==='author_message'&&w.messages.some(m=>m.id===s.message_id&&m.removed)))return 'historical';
  if(c.needs_refresh)return 'historical';
  if(c.certainty==='author_intent'&&c.source_refs?.some(s=>s.kind==='author_message'))return 'author_intent';
  if(!c.reference_ids.length)return 'current';
  const n=c.reference_ids.filter(id=>referenceStatus(w.documentation.references,w.documentation.library,id)==='current').length;
  return n===c.reference_ids.length?'current':n?'partial':'historical';
}
/** Only fully supported cards become current prompt context or book vocabulary.
 * Mixed/historical cards remain inspectable and their independent supports remain. */
export const currentNotebookCards=(w:AuthorWorkspace)=>w.documentation.cards.filter(c=>['current','author_intent'].includes(cardReferenceStatus(w,c)));

export function validateReferenceAction(raw:unknown):ReferenceAction {
  const a=object(raw);keys(a,['kind','document_id','reference']);
  if(!['add','replace','exclude','enable','purge'].includes(a.kind as string))bad('unsupported action');
  if(a.kind==='add'){if(a.document_id!==undefined)bad('addition cannot select a prior identity');}
  else ident(a.document_id);
  if(a.kind==='add'||a.kind==='replace'){
    const r=object(a.reference);keys(r,['name','text','format','conversions']);
    if(typeof r.name!=='string'||!r.name.trim()||r.name.length>500||r.name.includes('\0')||typeof r.text!=='string'||!r.text.trim()||r.text.length>MAX_REFERENCE_UNITS||r.text.includes('\0'))bad('invalid reference text');
    if(!['text','markdown','docx'].includes(r.format as string))bad('unsupported reference format');
    for(const c of rows(r.conversions,100))if(typeof c!=='string'||c.length>2000||c.includes('\0'))bad('invalid conversion notice');
  }else if(a.reference!==undefined)bad('unexpected replacement text');
  return structuredClone(a) as unknown as ReferenceAction;
}
/** Ordinary notebook saves may append legacy first-version imports, but may not
 * modify lineage, tombstones, events, or existing originals. Source actions use a
 * separate transaction. This also fences late recovery and stale model output. */
export function preserveLibrary(before:AuthorWorkspace,after:AuthorWorkspace):void {
  const a=libraryFor(before.documentation.references,before.documentation.library),b=libraryFor(after.documentation.references,after.documentation.library);
  if(a.epoch!==b.epoch||JSON.stringify(a.tombstones)!==JSON.stringify(b.tombstones)||JSON.stringify(a.changes)!==JSON.stringify(b.changes))bad('source lifecycle requires an author command');
  for(const head of a.documents)if(JSON.stringify(head)!==JSON.stringify(b.documents.find(d=>d.id===head.id)))bad('source state cannot change in a notebook save');
  for(const r of before.documentation.references){const next=after.documentation.references.find(x=>x.id===r.id);if(JSON.stringify(next)!==JSON.stringify(r))bad('reference originals cannot be edited or removed by a notebook update');}
  for(const r of after.documentation.references.filter(r=>!before.documentation.references.some(x=>x.id===r.id))){
    if(r.revision!==1||a.documents.some(d=>d.id===referenceDocumentId(r))||a.tombstones.some(t=>t.id===r.id))bad('cannot reintroduce or replace a source through notebook saving');
  }
}
export function assertReferenceEpoch(w:AuthorWorkspace,epoch:number):void {
  if(libraryFor(w.documentation.references,w.documentation.library).epoch!==epoch)bad('reference context changed; capture a new request');
}
/** All reference-aware workspace prose predating an exclusion/replacement is
 * withheld from model context until regenerated. It remains readable history.
 * Explicit author statements/decisions and manuscript-only records are separate. */
export function invalidateReferenceContext(w:AuthorWorkspace):void {
  const epoch=libraryFor(w.documentation.references,w.documentation.library).epoch;
  const tagged=(r:object)=>{const x=r as {reference_epoch?:number};if(x.reference_epoch===undefined)x.reference_epoch=epoch-1;};
  for(const m of w.messages)if(m.role==='assistant')tagged(m);
  for(const e of Object.values(w.brief))if(e&&e.origin==='assistant'&&!e.decision_source)tagged(e);
  for(const key of ['scene_notes','threads','findings','entity_profiles'] as const)for(const r of w[key])tagged(r);
  for(const key of ['beats','links'] as const)for(const r of w[key])if(r.origin==='assistant')tagged(r);
}
export function recordContextIsCurrent(w:AuthorWorkspace,r:{reference_epoch?:number}):boolean {
  return r.reference_epoch===undefined||r.reference_epoch===libraryFor(w.documentation.references,w.documentation.library).epoch;
}
export function tagNewWorkspaceRecords(before:AuthorWorkspace,after:AuthorWorkspace):void {
  const epoch=libraryFor(after.documentation.references,after.documentation.library).epoch;
  const tag=(old:unknown,next:object)=>{if(JSON.stringify(old)!==JSON.stringify(next))(next as {reference_epoch?:number}).reference_epoch=epoch;};
  for(const key of ['messages','scene_notes','threads','findings','entity_profiles','beats','links'] as const){
    for(const r of after[key]){if(('role' in r&&r.role==='author')||('origin' in r&&r.origin==='author'))continue;
      const id='id' in r?r.id:'scene_id' in r?r.scene_id:r.entity_id;
      const old=(before[key] as unknown as Array<Record<string,unknown>>).find(x=>(x.id??x.scene_id??x.entity_id)===id);tag(old,r);
    }
  }
  for(const [k,e] of Object.entries(after.brief))if(e?.origin==='assistant')tag(before.brief[k as keyof typeof before.brief],e);
}
/** Conservative privacy purge for legacy outputs without per-sentence ancestry.
 * Retain explicit author-sourced decisions/statements and independent manuscript
 * evidence; remove generated workspace prose and all workspace recovery payloads.
 * Unaffected card locators survive as evidence-only placeholders for reanalysis. */
export function purgeDerivedReferenceText(w:AuthorWorkspace,removed:Set<string>):void {
  w.messages=w.messages.filter(m=>m.role==='author');
  for(const key of Object.keys(w.brief) as Array<keyof typeof w.brief>){const e=w.brief[key];if(e?.origin==='assistant'&&!e.decision_source)delete w.brief[key];}
  w.brief_proposals=[];w.review_runs=[];w.documentation.history=[];
  w.scene_notes=w.scene_notes.map(n=>({...n,pov:'',time_label:'',purpose:'',author_summary:'',notes:'',chronology:null}));
  w.threads=w.threads.filter(t=>t.status==='deliberately_open').map(t=>({...t,title:'Deliberately open thread (source text removed)',question:'Author disposition retained; the surrounding documentation needs refreshing.',notes:''}));w.entity_profiles=[];
  w.beats=w.beats.filter(b=>b.origin==='author').map(b=>({...b,thread_id:null}));
  w.links=w.links.filter(l=>l.origin==='author').map(l=>({...l,thread_id:null}));
  w.findings=w.findings.filter(f=>f.status!=='open').map(f=>({...f,title:'Earlier editorial decision',assessment:'',recommendation:'',tradeoffs:'',sources:[],affected_scene_ids:[],fingerprint:`purged:${f.id}`}));
  w.documentation.cards=w.documentation.cards.flatMap(c=>{
    const reference_ids=c.reference_ids.filter(id=>!removed.has(id));
    const source_refs=(c.source_refs??[]).filter(s=>s.kind!=='reference'||!removed.has(s.reference_id));
    // A card's prose may blend sources. Never claim the surviving source proves
    // the old composite assertion; keep its locators, rebuild its text later.
    if(!reference_ids.length&&!source_refs.length)return [];
    return [{...c,name:'Note awaiting source refresh',text:'Source text was removed. Remaining independent evidence is retained below; the note must be regenerated.',reference_ids,source_refs,certainty:'tentative' as const,needs_refresh:true}];
  });
  w.documentation.completed_sources=[];
}
export async function applyReferenceAction(before:AuthorWorkspace,raw:ReferenceAction,projectId:string):Promise<AuthorWorkspace> {
  const action=validateReferenceAction(raw),w=structuredClone(before),d=w.documentation;
  delete w.chat_memory;
  d.library=structuredClone(libraryFor(d.references,d.library));const l=d.library;
  const head=action.kind==='add'?undefined:l.documents.find(h=>h.id===action.document_id);
  if(action.kind!=='add'&&(!head||head.state==='purged'))bad('reference document unavailable');
  if(action.kind==='exclude'&&head!.state==='excluded'||action.kind==='enable'&&head!.state==='active')return w;
  if(l.changes.length>=2000)bad('reference change ledger is full; no pending change was silently dropped');
  const old=head?d.references.find(r=>r.id===head.current_version_id):undefined;
  let next:ReferenceDocument|undefined;
  if(action.kind==='add'||action.kind==='replace'){
    if(action.kind==='add'&&l.documents.filter(h=>h.state!=='purged').length>=40)bad('at most 40 reference documents');
    if(d.references.length>=200||d.references.reduce((n,r)=>n+r.text.length,0)+action.reference.text.length>MAX_REFERENCE_TOTAL)bad('retained reference versions exceed the library budget; exclude does not free storage');
    next={...structuredClone(action.reference),id:crypto.randomUUID(),document_id:head?.id??crypto.randomUUID(),content_hash:await sourceTextHash(action.reference.text),revision:old?old.revision+1:1,imported_at:Date.now()};
    d.references.push(next);
    if(head){head.current_version_id=next.id;head.generation++;}
    else l.documents.push({id:next.document_id!,current_version_id:next.id,state:'active',generation:1});
  }else if(action.kind==='purge'){
    const versions=d.references.filter(r=>referenceDocumentId(r)===head!.id),ids=new Set(versions.map(r=>r.id));
    l.tombstones.push(...versions.map(r=>({id:r.id,document_id:head!.id,revision:r.revision})));
    d.references=d.references.filter(r=>!ids.has(r.id));head!.state='purged';head!.current_version_id=null;head!.generation++;
    purgeDerivedReferenceText(w,ids);
  }else{head!.state=action.kind==='exclude'?'excluded':'active';head!.generation++;}
  l.epoch++;
  const currentHead=head??l.documents.at(-1)!;
  const event=createBookChange({kind:'reference_lifecycle',reference_id:currentHead.id,action:action.kind==='add'?'added':action.kind==='replace'?'replaced':action.kind==='exclude'?'excluded':action.kind==='enable'?'reenabled':'purged',before:old?{revision:old.revision,content_hash:await sourceTextHash(old.text)}:null,after:action.kind==='purge'?null:{revision:next?.revision??old!.revision,content_hash:next?.content_hash??await sourceTextHash(old!.text)}},{project_id:projectId,captured_session:'reference-command',current_session:'reference-command',messages:before.messages});
  if(event)l.changes.push(event);
  invalidateReferenceContext(w);
  // Reprocess retained current sources automatically; P05 will use the durable
  // lifecycle roots for unchanged dependent scenes, not invent a second queue.
  d.completed_sources=[];
  return w;
}

export interface ReferenceCitation {reference_id:string;exact_quote:string;prefix?:string;suffix?:string;start_utf16?:number;end_utf16?:number}
export interface SuppliedReference {id:string;revision:number;text:string;start_utf16:number;end_utf16:number;content_hash:string}
export class ReferenceCitationError extends Error {
  readonly referenceId:string;
  readonly quote:string;
  readonly problem:'missing'|'ambiguous';
  constructor(referenceId:string,quote:string,problem:'missing'|'ambiguous'){
    super('Reference library: reference citation is absent or ambiguous in the supplied section');
    this.referenceId=referenceId;this.quote=quote;this.problem=problem;
  }
}
export function bindReferenceCitation(raw:unknown,projectId:string,parts:SuppliedReference[]):SourceDescriptor {
  const q:Record<string,unknown>={prefix:'',suffix:'',...object(raw)};keys(q,['reference_id','exact_quote','prefix','suffix','start_utf16','end_utf16']);
  const id=ident(q.reference_id);
  for(const k of ['exact_quote','prefix','suffix'])if(typeof q[k]!=='string'||(q[k] as string).length>12000||(q[k] as string).includes('\0'))bad('invalid reference quotation');
  const quote=q.exact_quote as string;if(!quote)bad('empty reference quote');
  if((q.start_utf16===undefined)!==(q.end_utf16===undefined))bad('incomplete quote range');
  if(q.start_utf16!==undefined&&(!Number.isSafeInteger(q.start_utf16)||!Number.isSafeInteger(q.end_utf16)||(q.start_utf16 as number)<0||(q.end_utf16 as number)<=(q.start_utf16 as number)))bad('invalid quote range');
  const matches=new Map<string,{part:SuppliedReference;start:number;end:number}>(),literal=new Map<string,{part:SuppliedReference;start:number;end:number}>();
  for(const part of parts.filter(p=>p.id===id)){
    for(let at=part.text.indexOf(quote);at>=0;at=part.text.indexOf(quote,at+1)){
      const end=at+quote.length,startAbs=part.start_utf16+at,endAbs=part.start_utf16+end;
      if(!utf16Boundary(part.text,at)||!utf16Boundary(part.text,end))continue;
      const key=`${part.revision}:${startAbs}:${endAbs}`;literal.set(key,{part,start:at,end});
      if(!part.text.slice(0,at).endsWith(q.prefix as string)||!part.text.slice(end).startsWith(q.suffix as string))continue;
      if(q.start_utf16!==undefined&&(q.start_utf16!==startAbs||q.end_utf16!==endAbs))continue;
      matches.set(key,{part,start:at,end});
    }
  }
  // Exact source text is authoritative. A globally unique literal quotation
  // can be located locally even if the model guessed its context or offsets.
  // Repeated quotations still require correct disambiguation; never fuzzy-match.
  const resolved=matches.size===1?matches:literal.size===1?literal:null;
  if(!resolved)throw new ReferenceCitationError(id,quote,literal.size===0?'missing':'ambiguous');
  const {part,start,end}=resolved.values().next().value!;
  const local=spanAt(part.text,start,end);checkSourceSpan(local,part.text);
  return parseSourceDescriptor({contract_version:1,kind:'reference',precision:'passage',project_id:projectId,reference_id:id,revision:part.revision,content_hash:part.content_hash,section:{id:`section:${part.start_utf16}:${part.end_utf16}`,start_utf16:part.start_utf16,end_utf16:part.end_utf16},span:{...local,start_utf16:local.start_utf16+part.start_utf16,end_utf16:local.end_utf16+part.start_utf16}});
}
