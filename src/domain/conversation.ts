/** P04 conversation contracts. Read authority is kept outside model output.
 * A search candidate, generated summary, or live selection is not saved evidence. */
import runtime from '../../shared/ai-runtime.json';
import type { ProjectState } from './types';
import type { SourceDescriptor } from './sourceContracts';
import type { ChapterToolRequest } from './chapterTools';
import type { ChatOptions } from './chatContext';
import { exactKeys, parseSourceDescriptor, sourceTextHash, utf16Boundary } from './sourceContracts';
import type { AuthorWorkspace, ConversationMessage } from './workspace';
import { libraryFor, referenceStatus } from './referenceLibrary';
import type { PassageSegment, SourcePassage, SourceCandidate, SearchCoverage } from './sourceRetrieval';

export const CONVERSATION_LIMITS = { rounds:runtime.conversation_rounds, chapterTools:runtime.chapter_tool_calls, webSearches:runtime.web_searches, searches:runtime.search_queries, stalledRounds:runtime.conversation_stalled_rounds, packages:512, newPackages:4, sourceUnits:runtime.conversation_source_units, transmittedUnits:runtime.conversation_transmitted_units, candidates:40, citations:24, selectionUnits:4000 } as const;
export type ConversationIntent = 'onboarding'|'book_question'|'source_discussion'|'author_clarification'|'proposed_edit';
export interface ConversationBoundary { project_id:string; context_key:string; author_message_id:string }
export interface ConversationSelection { text:string; label:string }
export interface ConversationCitation { label:string; claim:string; source:SourceDescriptor }
export interface ReferenceActionSuggestion { kind:'replace'|'exclude'|'enable'|'purge'; document_id:string; reason:string }
export interface ConversationCoverage {
  searches:number; model_rounds:number; opened_packages:number; opened_sources:number;
  full_scenes:number; full_references:number; excerpted_sources:number; historical_sources:number;
  unique_source_units:number; transmitted_source_units:number; omitted_packages:number;
  indexed_windows:number; excluded_references:number; candidate_matches:number;
}
export interface ConversationEvidence {
  schema_version:1; request_id:string; intent:ConversationIntent; boundary:ConversationBoundary;
  queries:string[]; outcome:'supported'|'limited'|'discussion'; citations:ConversationCitation[];
  coverage:ConversationCoverage; notices:string[]; selected_live_excerpt:boolean;
  reference_action:ReferenceActionSuggestion|null;
}
export interface ConversationSegment extends PassageSegment { segment_id:string; title:string; currentness:'current'|'historical' }
export interface ConversationRoundInput {
  extensions?:{chapter_tools:ChapterToolRequest[];chat_options:ChatOptions;compact_through_id?:string;web_search_ids:string[];web_enabled:boolean;tool_feedback?:string[]};
  request_id:string; boundary:ConversationBoundary; intent:ConversationIntent; author_message_id:string;
  round:number; allow_followup:boolean; queries:string[]; candidate_ids:string[];
  historical_reference_ids:string[]; candidates:SourceCandidate[]; selection:ConversationSelection|null;
}
const keys=(value:object,allowed:readonly string[])=>exactKeys(value as Record<string,unknown>,allowed);
const bad=(m:string):never=>{throw new Error(`Conversation: ${m}`);};
export const conversationText=(v:unknown,max:number):string=>{
  if(typeof v!=='string'||v.length>max||v.includes('\0'))return bad('invalid or oversized text');return v;
};
/** A stable array projection mirrored natively. All source versions, author
 * messages, explicit decisions, and editorial preferences participate. A routine
 * generated summary or theme/word-target change does not invalidate a reply. */
export function conversationContextInput(s:ProjectState,w:AuthorWorkspace):unknown[] {
  const scalar=(a:string,b:string)=>{const x=Array.from(a),y=Array.from(b);for(let i=0;i<Math.min(x.length,y.length);i++){const d=x[i].codePointAt(0)!-y[i].codePointAt(0)!;if(d)return d;}return x.length-y.length;};
  const ordered=<T>(rows:T[],key:(x:T)=>string)=>[...rows].sort((a,b)=>scalar(key(a),key(b)));
  return [s.project.project_id,s.project.structure_revision,
    ordered(s.chapters,c=>c.chapter_id).map(c=>[c.chapter_id,c.title,c.order_index,c.deleted]),
    ordered(s.scenes,c=>c.scene_id).map(c=>[c.scene_id,c.chapter_id,c.title,c.order_index,c.revision,c.content_hash,c.deleted]),
    libraryFor(w.documentation.references,w.documentation.library).epoch,
    w.messages.filter(m=>m.role==='author'&&!m.removed).map(m=>[m.id,m.text,m.created_at,m.provider]),
    Object.keys(w.brief).sort(scalar).flatMap(k=>{const b=w.brief[k as keyof typeof w.brief]!;return b.origin==='author'||b.status==='decided'?[[k,b.text,b.status,b.origin]]:[];}),
    w.documentation.clarifications.map(c=>[c.id,c.target,c.target_id,c.value,c.note,c.identity_target,c.separate,c.message_id]),
    w.findings.filter(f=>f.status!=='open').map(f=>[f.id,f.status,f.author_note]),
    [w.preferences.preserve_fragments,w.preferences.preserve_voice,w.preferences.custom_rules,w.preferences.assistant_enabled??null],
    ordered(s.entities,e=>e.entity_id).map(e=>[e.entity_id,e.kind,e.identity_target??null,e.author_separated??false]),
    ordered(s.facts,f=>f.fact_id).filter(f=>f.author_value!=null||f.author_note||f.review_status!=='provisional').map(f=>[f.fact_id,f.author_value??null,f.author_note??null,f.review_status]),
    ...w.messages.some(m=>m.removed)?[w.messages.filter(m=>m.removed).map(m=>m.id)]:[]];
}
export async function captureConversationBoundary(state:ProjectState,authorMessageId:string):Promise<ConversationBoundary>{
  const w=state.workspace?.document;if(!w||!w.messages.some(m=>m.id===authorMessageId&&m.role==='author'&&!m.removed))return bad('actual author message is missing');
  return {project_id:state.project.project_id,context_key:await sourceTextHash(JSON.stringify(conversationContextInput(state,w))),author_message_id:authorMessageId};
}
export async function requireConversationBoundary(state:ProjectState,expected:ConversationBoundary):Promise<void>{
  const now=await captureConversationBoundary(state,expected.author_message_id);
  if(now.project_id!==expected.project_id||now.context_key!==expected.context_key)bad('source or author decision changed; ask again');
}
/** Intent controls routing, not semantic authority. The model must still bind
 * any claimed author decision to the actual message and preserve uncertainty. */
export function conversationIntent(text:string,onboarded:boolean,selection:ConversationSelection|null):ConversationIntent{
  if(selection)return 'source_discussion';if(!onboarded)return 'onboarding';
  if(/\b(rewrite|rephrase|alternative wording|tighten this)\b/i.test(text))return 'proposed_edit';
  if(/\b(i(?:'ve| have) decided|correction|these are two|those are two|actually|please remember|the rule is)\b/i.test(text))return 'author_clarification';
  return 'book_question';
}
export function segmentIdentity(s:PassageSegment):string{
  const d=s.source;if(d.kind==='manuscript')return JSON.stringify(['m',d.anchor.scene_id,d.anchor.scene_revision,d.anchor.source_content_hash,d.anchor.start_block_id,d.anchor.start_utf16,d.anchor.end_utf16]);
  if(d.kind==='reference'&&d.precision==='passage')return JSON.stringify(['r',d.reference_id,d.revision,d.content_hash,d.span.start_utf16,d.span.end_utf16]);
  return bad('a read returned non-passage evidence');
}
export function conversationSegments(passages:SourcePassage[]):ConversationSegment[]{
  const seen=new Set<string>();const out:ConversationSegment[]=[];
  for(const p of passages)for(const s of p.segments){const key=segmentIdentity(s);if(seen.has(key))continue;seen.add(key);out.push({...s,segment_id:`S${out.length+1}`,title:p.title,currentness:p.currentness});}return out;
}
export function readingCoverage(passages:SourcePassage[],searches:SearchCoverage[],modelRounds:number,transmitted:number,omitted:number):ConversationCoverage{
  const opened=new Set(passages.map(p=>`${p.kind}:${p.source_id}`)),full=new Set(passages.filter(p=>p.complete_source).map(p=>`${p.kind}:${p.source_id}`));
  return {searches:searches.length,model_rounds:modelRounds,opened_packages:passages.length,opened_sources:opened.size,
    full_scenes:[...full].filter(x=>x.startsWith('manuscript:')).length,full_references:[...full].filter(x=>x.startsWith('reference:')).length,
    excerpted_sources:opened.size-full.size,historical_sources:new Set(passages.filter(p=>p.currentness==='historical').map(p=>p.source_id)).size,
    unique_source_units:conversationSegments(passages).reduce((n,s)=>n+s.text.length,0),transmitted_source_units:transmitted,omitted_packages:omitted,
    indexed_windows:Math.max(0,...searches.map(s=>s.indexed_windows)),excluded_references:Math.max(0,...searches.map(s=>s.excluded_references)),candidate_matches:searches.reduce((n,s)=>n+s.candidate_count,0)};
}
/** Stored metadata contains validated sources/coverage, not model-authorized commands. */
export function validateConversationEvidence(value:unknown):ConversationEvidence{
  if(!value||typeof value!=='object'||Array.isArray(value))return bad('invalid answer evidence');const e=value as ConversationEvidence;
  keys(e,['schema_version','request_id','intent','boundary','queries','outcome','citations','coverage','notices','selected_live_excerpt','reference_action']);
  if(e.schema_version!==1)return bad('unsupported answer evidence');conversationText(e.request_id,200);
  if(!['onboarding','book_question','source_discussion','author_clarification','proposed_edit'].includes(e.intent)||!['supported','limited','discussion'].includes(e.outcome))return bad('invalid intent/outcome');
  keys(e.boundary,['project_id','context_key','author_message_id']);conversationText(e.boundary.project_id,200);conversationText(e.boundary.author_message_id,200);if(!/^[a-f0-9]{64}$/.test(e.boundary.context_key))return bad('invalid context hash');
  if(!Array.isArray(e.queries)||e.queries.length>CONVERSATION_LIMITS.searches||!Array.isArray(e.notices)||e.notices.length>30)return bad('oversized answer scope');e.queries.forEach(q=>conversationText(q,1500));e.notices.forEach(n=>conversationText(n,1000));
  if(!Array.isArray(e.citations)||e.citations.length>24||typeof e.selected_live_excerpt!=='boolean')return bad('invalid answer citations');
  const labels=new Set<string>();for(const c of e.citations){keys(c,['label','claim','source']);conversationText(c.label,100);conversationText(c.claim,1000);if(labels.has(c.label))return bad('duplicate citation label');labels.add(c.label);const s=parseSourceDescriptor(c.source);if(s.kind==='author_message'||s.precision!=='passage')return bad('answer citations must be read original passages');}
  if(e.outcome==='supported'&&!e.citations.length)return bad('supported answer needs evidence');
  const countKeys=['searches','model_rounds','opened_packages','opened_sources','full_scenes','full_references','excerpted_sources','historical_sources','unique_source_units','transmitted_source_units','omitted_packages','indexed_windows','excluded_references','candidate_matches'];keys(e.coverage,countKeys);
  for(const key of countKeys){const n=(e.coverage as unknown as Record<string,number>)[key];if(!Number.isSafeInteger(n)||n<0)return bad('invalid reading count');}
  if(e.coverage.searches>CONVERSATION_LIMITS.searches||e.coverage.model_rounds>CONVERSATION_LIMITS.rounds||e.coverage.opened_packages>512||e.coverage.unique_source_units>CONVERSATION_LIMITS.sourceUnits||e.coverage.transmitted_source_units>CONVERSATION_LIMITS.transmittedUnits)return bad('reading budget exceeded');
  if(e.coverage.opened_sources>e.coverage.opened_packages||e.coverage.full_scenes+e.coverage.full_references+e.coverage.excerpted_sources!==e.coverage.opened_sources||e.coverage.historical_sources>e.coverage.opened_sources||e.coverage.transmitted_source_units<e.coverage.unique_source_units)return bad('inconsistent reading coverage');
  if(e.reference_action!==null){keys(e.reference_action,['kind','document_id','reason']);if(!['replace','exclude','enable','purge'].includes(e.reference_action.kind))return bad('unsupported source action');conversationText(e.reference_action.document_id,200);conversationText(e.reference_action.reason,2000);}
  return e;
}
export function checkConversationMessage(m:ConversationMessage,w:AuthorWorkspace,projectId:string):void{
  if(!m.evidence)return;const e=validateConversationEvidence(m.evidence);if(m.role!=='assistant'||e.boundary.project_id!==projectId||!w.messages.some(a=>a.id===e.boundary.author_message_id&&a.role==='author'))bad('answer has no originating author message');
  if(e.citations.some(c=>!m.text.includes(c.claim)))bad('citation claim is absent from the stored answer');
  if(e.reference_action&&!libraryFor(w.documentation.references,w.documentation.library).documents.some(d=>d.id===e.reference_action!.document_id))bad('unknown reference action target');
}
export function citationCurrentness(s:SourceDescriptor,state:ProjectState,w:AuthorWorkspace):'current'|'historical'|'excluded'|'removed'{
  if(s.kind==='reference')return referenceStatus(w.documentation.references,w.documentation.library,s.reference_id);
  if(s.kind==='manuscript'){const r=state.scenes.find(x=>x.scene_id===s.anchor.scene_id&&!x.deleted);return !r?'removed':r.revision===s.anchor.scene_revision&&r.content_hash===s.anchor.source_content_hash?'current':'historical';}return 'historical';
}
export function boundedQuery(text:string):string {const end=Math.min(1500,text.length);return text.slice(0,utf16Boundary(text,end)?end:end-1);}
