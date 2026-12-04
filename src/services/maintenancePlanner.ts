/** Local, bounded impact discovery. Relationships are review candidates, not
 * assertions that a scene is wrong. No model calls or manuscript writes. */
import type { Repository } from '../adapters/repository';
import type { ProjectState } from '../domain/types';
import { newWorkspace } from '../domain/workspace';
import { sourceTextHash } from '../domain/sourceContracts';
import { activeReferences, referenceDocumentId } from '../domain/referenceLibrary';
import { referenceSlices } from '../domain/documentation';
import type { ReferenceSlice } from '../domain/documentation';
import { MAINTENANCE_PAGE, MAINTENANCE_MAX_TARGETS } from '../domain/maintenance';
import type { MaintenanceRoot, MaintenanceTarget, MaintenancePlanPage, MaintenanceClaim } from '../domain/maintenance';
import { searchBook, expandRetrievalQuery } from './bookRetrieval';

export interface ImpactPlan {targets:MaintenanceTarget[];notice:string;plan_hash:string;generation:number;root_id:string}
function check(signal?:AbortSignal):void {if(signal?.aborted)throw new Error('Maintenance cancelled.');}
function liveScenes(state:ProjectState){return state.scenes.filter(s=>!s.deleted&&s.revision>0&&s.plain_text?.trim());}
export function maintenanceQuery(root:MaintenanceRoot['event'],state:ProjectState):string {
 const w=state.workspace?.document??newWorkspace().document;
 if(root.kind==='author_decision')return root.author_source?.span.exact_quote.slice(0,1500)??'';
 if(root.kind==='source_saved'){
  const s=state.scenes.find(s=>s.scene_id===root.target_ids[0]&&!s.deleted);
  const summary=state.summaries.find(x=>x.scene_id===s?.scene_id&&x.input_revision===s.revision&&!x.stale)?.summary??'';
  return `${summary} ${s?.plain_text??''}`.slice(0,1500);
 }
 if(root.kind==='reference_lifecycle'){
  // Never use excluded/purged text as a hidden search or provider input.
  const reference=activeReferences(w).find(r=>referenceDocumentId(r)===root.target_ids[0]);
  return reference?`${reference.name} ${reference.text}`.slice(0,1500):'';
 }
 return '';
}
export function recordedImpact(state:ProjectState,root:MaintenanceRoot):MaintenanceTarget[] {
 const w=state.workspace?.document??newWorkspace().document,live=liveScenes(state),ids=new Set(live.map(s=>s.scene_id));
 const rows=new Map<string,MaintenanceTarget>();
 const add=(sid:string,reason:string,priority:number)=>{if(!ids.has(sid))return;const old=rows.get(sid);if(!old||old.priority<priority)rows.set(sid,{scene_id:sid,reason,priority});};
 if(root.event.kind==='structure_changed')for(const s of live)add(s.scene_id,'Reading order changed. Recheck reader knowledge and setup/payoff order; unchanged wording does not prove unchanged meaning.',80);
 const seeds=new Set(root.event.kind==='source_saved'?root.event.target_ids:[]);
 const wantedEntities=new Set<string>(),wantedFacts=new Set<string>();
 if(root.event.kind==='author_decision')for(const key of root.event.target_ids){if(key.startsWith('fact:'))wantedFacts.add(key.slice(5));if(key.startsWith('entity:'))wantedEntities.add(key.slice(7));}
 if(root.event.kind==='reference_lifecycle'){
  const versionIds=new Set([...w.documentation.references.filter(r=>referenceDocumentId(r)===root.event.target_ids[0]).map(r=>r.id),...(w.documentation.library?.tombstones??[]).filter(t=>t.document_id===root.event.target_ids[0]).map(t=>t.id)]);
  for(const card of w.documentation.cards)if(card.reference_ids.some(id=>versionIds.has(id)))for(const src of card.source_refs??[])if(src.kind==='manuscript')seeds.add(src.anchor.scene_id);
  // Purge retains independent manuscript locators in placeholders, not deleted
  // source text. Their scenes remain legitimate candidates for refreshed notes.
  for(const card of w.documentation.cards)if(card.needs_refresh)for(const src of card.source_refs??[])if(src.kind==='manuscript')seeds.add(src.anchor.scene_id);
 }
 for(const sid of seeds)add(sid,'Changed source or direct source support.',100);
 for(const f of state.facts)if(seeds.has(f.scene_id)||state.supports.some(s=>s.fact_id===f.fact_id&&seeds.has(s.scene_id))||wantedFacts.has(f.fact_id)){
  wantedFacts.add(f.fact_id);wantedEntities.add(f.subject_entity_id);if(f.holder_entity_id)wantedEntities.add(f.holder_entity_id);
 }
 // Explicit IDs only. Two characters sharing a surface name are not merged.
 for(const f of state.facts)if(wantedFacts.has(f.fact_id)||wantedEntities.has(f.subject_entity_id)||(f.holder_entity_id&&wantedEntities.has(f.holder_entity_id))){
  add(f.scene_id,'Shared recorded fact/identity/knowledge holder. Check context and narrative time; do not propagate one character’s belief to everyone.',70);
  for(const s of state.supports.filter(s=>s.fact_id===f.fact_id))add(s.scene_id,'Independent evidence for an affected fact or recorded identity.',75);
 }
 const direct=new Set([...seeds,...rows.keys()]);
 for(const f of w.findings)if(f.sources.some(a=>direct.has(a.scene_id)))for(const sid of f.affected_scene_ids)add(sid,'Existing source-linked concern cites affected material.',75);
 const threads=new Set(w.beats.filter(b=>b.scene_id&&direct.has(b.scene_id)&&b.thread_id).map(b=>b.thread_id!));
 for(const b of w.beats)if(b.scene_id&&b.thread_id&&threads.has(b.thread_id))add(b.scene_id,'Recorded thread connection; candidate relationship, not proof of contradiction.',55);
 // Full recorded closure is computed once, then committed in 64-target pages.
 // Bounded pages never truncate a long chain. Every vertex is visited once.
 const frontier=[...new Set([...seeds,...rows.keys()])],visited=new Set(frontier);
 for(let i=0;i<frontier.length;i++){
  const sid=frontier[i];
  for(const link of w.links.filter(l=>l.accepted)){
   if(link.from_scene_id===sid){add(link.to_scene_id,`Recorded ${link.kind} relationship downstream of changed material.`,link.kind==='thematic'?35:65);
    if(link.kind!=='thematic'&&!visited.has(link.to_scene_id)){visited.add(link.to_scene_id);frontier.push(link.to_scene_id);}}
   if(link.to_scene_id===sid)add(link.from_scene_id,`Earlier recorded ${link.kind} support may need reconsideration.`,45);
  }
  if(visited.size>MAINTENANCE_MAX_TARGETS)throw new Error('Maintenance dependency limit reached. No unplanned targets were marked complete.');
 }
 return [...rows.values()];
}
export async function buildImpactPlan(repo:Repository,root:MaintenanceRoot,generation:number,signal?:AbortSignal):Promise<ImpactPlan>{
 const handle=repo.forSession();check(signal);const state=await handle.refreshState();check(signal);
 const targets=recordedImpact(state,root),map=new Map(targets.map(t=>[t.scene_id,t]));
 const query=maintenanceQuery(root.event,state);let notices='Recorded dependencies were visited with cycle detection.';
 if(query.trim()&&root.event.kind!=='structure_changed'){
  const found=await searchBook(handle,{query,focus_scene_id:root.event.kind==='source_saved'?root.event.target_ids[0]:null,limit:40},signal);check(signal);
  for(const c of found.candidates)if(c.kind==='manuscript'&&!map.has(c.source_id))map.set(c.source_id,{scene_id:c.source_id,reason:'Local retrieval nominated this passage for rechecking. Search similarity is not proof of a dependency.',priority:40});
  notices+=' Additional discovery uses up to 40 locally ranked candidates. An undiscovered implicit connection may still be missed.';
 }
 const order=new Map([...state.scenes].sort((a,b)=>(state.chapters.find(c=>c.chapter_id===a.chapter_id)?.order_index??0)-(state.chapters.find(c=>c.chapter_id===b.chapter_id)?.order_index??0)||a.order_index-b.order_index).map((s,i)=>[s.scene_id,i]));
 const result=[...map.values()].sort((a,b)=>b.priority-a.priority||(order.get(a.scene_id)??0)-(order.get(b.scene_id)??0)||a.scene_id.localeCompare(b.scene_id));
 if(result.length>MAINTENANCE_MAX_TARGETS)throw new Error('Maintenance target capacity reached; unfinished scope remains pending.');
 const current=await handle.maintenanceStatus();check(signal);if(current.generation!==generation)throw new Error('Maintenance context changed during planning.');
 return {root_id:root.id,generation,targets:result,notice:notices,plan_hash:await sourceTextHash(JSON.stringify([root.id,generation,result]))};
}
export function impactPage(plan:ImpactPlan,root:MaintenanceRoot):MaintenancePlanPage {
 const cursor=root.plan_generation===plan.generation&&root.plan_hash===plan.plan_hash?root.cursor:0;
 return {root_id:root.id,generation:plan.generation,cursor,total:plan.targets.length,plan_hash:plan.plan_hash,targets:plan.targets.slice(cursor,cursor+MAINTENANCE_PAGE),notice:plan.notice};
}
/** Exact full-scene review scope. Oversized material fails visibly rather than
 * being called reviewed after truncation. References are current bounded slices. */
export function maintenanceScope(claim:MaintenanceClaim,state:ProjectState):{sceneIds:string[];referenceScope?:ReferenceSlice[];instruction:string}{
 const w=state.workspace?.document??newWorkspace().document,s=liveScenes(state).find(s=>s.scene_id===claim.scene_id);
 if(claim.event.kind==='author_decision'&&w.messages.some(m=>m.id===claim.event.author_source?.message_id&&m.removed))throw new Error('The originating author message was edited or deleted.');
 if(!s)throw new Error('Maintenance source changed or was removed.');
 if((s.plain_text?.length??0)>80000)throw new Error('This scene exceeds the 80,000-unit recheck limit. No completion was recorded; use a smaller scene or a manual passage review.');
 const sceneIds=[s.scene_id];let units=s.plain_text?.length??0;
 const extra=new Set([...claim.event.target_ids,...w.links.filter(l=>l.accepted&&(l.from_scene_id===s.scene_id||l.to_scene_id===s.scene_id)).flatMap(l=>[l.from_scene_id,l.to_scene_id])]);
 for(const sid of extra){if(sceneIds.length>=4||sceneIds.includes(sid))continue;const other=liveScenes(state).find(x=>x.scene_id===sid);if(other&&units+(other.plain_text?.length??0)<=80000){sceneIds.push(sid);units+=other.plain_text?.length??0;}}
 const terms=expandRetrievalQuery(maintenanceQuery(claim.event,state)).terms;
 const slices=activeReferences(w).flatMap(r=>referenceSlices(r).map(slice=>({slice,score:terms.reduce((n,t)=>n+(r.text.slice(slice.start,slice.end).toLowerCase().includes(t)?1:0),0)+(referenceDocumentId(r)===claim.event.target_ids[0]?1:0)}))).sort((a,b)=>b.score-a.score);
 const referenceScope=slices.filter(s=>s.score>0).slice(0,4).map(s=>s.slice);
 const description=claim.event.kind==='author_decision'?`Actual author decision: ${claim.event.author_source!.span.exact_quote.slice(0,1500)}`:claim.event.kind==='structure_changed'?'The manuscript reading order or membership changed. Reconsider what the reader and characters know at this position.':claim.event.kind==='reference_lifecycle'?`A reference was ${claim.event.reference_action}. Retired text is not current guidance. Preserve independent current evidence.`:'Saved source material changed; inspect its consequences for the target scene.';
 return {sceneIds,referenceScope:referenceScope.length?referenceScope:undefined,instruction:`Automatically recheck this saved scene and maintain its documentation. ${description}\nTarget: ${claim.scene_id}. Selection reason: ${claim.reason}\nRead the supplied original sources. Update relevant notes, cards, storyboard and recorded relationships without approval. Flag a prose inconsistency only with exact evidence. Preserve character beliefs, time, author corrections and deliberate trade-offs. A clustered payoff may cascade or converge, not compete. Do not reopen a settled concern without new relevant evidence. Return empty changes when nothing needs changing. Never edit or move manuscript prose.`.slice(0,3000)};
}
