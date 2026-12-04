/** P05 durable propagation contracts. This ledger is repository-owned, never
 * model output or editable notebook JSON. Native SQLite mirrors these rules. */
import { createBookChange, parseBookChange, classifyWorkspaceDecisions } from './bookChanges';
import type { BookChangeEvent } from './bookChanges';
import { newWorkspace } from './workspace';
import type { AuthorWorkspace } from './workspace';
import type { ProjectState } from './types';
import { sourceTextHash, messageIsTentative, checkAuthorMessageSource } from './sourceContracts';
import type { AuthorMessageSource } from './sourceContracts';
import { libraryFor } from './referenceLibrary';

export const MAINTENANCE_PAGE = 64;
export const MAINTENANCE_MAX_TARGETS = 100000;
export type RootState = 'pending'|'planned'|'completed'|'superseded'|'failed';
export type TaskState = 'pending'|'running'|'completed'|'failed'|'obsolete';
export interface MaintenanceRoot {
  id:string; event:BookChangeEvent; cause_key:string; state:RootState;
  plan_generation:number; cursor:number; total:number; plan_hash:string|null;
  notice:string; error:string|null;
}
export interface MaintenanceTarget {scene_id:string; reason:string; priority:number}
export interface MaintenanceTask extends MaintenanceTarget {
  id:string;root_id:string;generation:number;state:TaskState;attempt_token:string|null;attempts:number;error:string|null;
}
export interface MaintenanceLedger {schema_version:1;generation:number;paused:boolean;roots:MaintenanceRoot[];tasks:MaintenanceTask[]}
export interface MaintenanceClaim extends MaintenanceTask {event:BookChangeEvent}
export interface MaintenanceStatus {
  generation:number;paused:boolean;pending_roots:number;pending_targets:number;completed_targets:number;failed:number;
  running:number;next_root:MaintenanceRoot|null;error:string|null;
}
export interface MaintenancePlanPage {
  root_id:string;generation:number;cursor:number;total:number;plan_hash:string;
  targets:MaintenanceTarget[];notice:string;
}
export type MaintenanceControl = {kind:'pause'|'resume'|'retry'} |
 {kind:'release'|'fail';claim:MaintenanceClaim;reason?:string} |
 {kind:'plan_failed';root_id:string;generation:number;reason:string};
export const emptyMaintenance = ():MaintenanceLedger=>({schema_version:1,generation:0,paused:false,roots:[],tasks:[]});
function fail(s:string):never{throw new Error(`Maintenance: ${s}`);}
const clone=<T>(v:T):T=>structuredClone(v);
const id=(v:unknown):v is string=>typeof v==='string'&&v.length>0&&v.length<=600&&!v.includes('\0');
const num=(v:unknown):v is number=>Number.isSafeInteger(v)&&(v as number)>=0;
export function maintenanceCause(event:BookChangeEvent):string{return event.kind==='structure_changed'?'structure':`${event.kind}:${event.target_ids.join('|')}`;}
export function appendMaintenanceRoot(l:MaintenanceLedger,event:BookChangeEvent):void {
  parseBookChange(event);
  if(l.roots.some(r=>r.id===event.event_id))return;
  const key=maintenanceCause(event);
  for(const r of l.roots)if(r.cause_key===key&&['pending','planned','failed'].includes(r.state))r.state='superseded';
  l.generation++;
  // No generated-note write reaches this function. Only a meaningful root
  // invalidates running authority. Completed targets of an UNFINISHED root are
  // replanned conservatively after a new input generation, never lost silently.
  for(const t of l.tasks){const root=l.roots.find(r=>r.id===t.root_id);if(root?.state==='superseded'){t.state='obsolete';t.attempt_token=null;}else if(t.state==='running'){t.state='pending';t.attempt_token=null;}}
  l.roots.push({id:event.event_id,event:clone(event),cause_key:key,state:'pending',plan_generation:-1,cursor:0,total:0,plan_hash:null,notice:'',error:null});
}
/** Actual message-backed overlays, in addition to the P01 brief decisions. */
export function maintenanceDecisions(w:AuthorWorkspace):Map<string,{value:string;source:AuthorMessageSource}> {
  const result=new Map<string,{value:string;source:AuthorMessageSource}>();
  for(const c of w.documentation.cards){const source=c.source_refs?.find((s):s is AuthorMessageSource=>s.kind==='author_message');if(c.certainty==='author_intent'&&source)result.set(`card:${c.id}`,{value:JSON.stringify([c.name,c.text,c.certainty]),source});}
  for(const c of w.documentation.clarifications)if(c.author_source)result.set(`${c.target}:${c.target_id}`,{value:JSON.stringify([c.value,c.note,c.identity_target,c.separate]),source:c.author_source});
  for(const [key,value] of result)if(w.messages.some(m=>m.id===value.source.message_id&&m.removed))result.delete(key);
  return result;
}
export async function captureMaintenanceChanges(before:ProjectState|null,after:ProjectState,l:MaintenanceLedger):Promise<void> {
  if(!before||before.project.project_id!==after.project.project_id)return;
  const old=before.workspace??newWorkspace(),next=after.workspace??newWorkspace(),project=after.project.project_id;
  const removed=new Set(next.document.messages.filter(m=>m.removed).map(m=>m.id)),retired=new Set<string>();
  for(const root of l.roots)if(!['completed','superseded'].includes(root.state)&&root.event.kind==='author_decision'&&removed.has(root.event.author_source!.message_id)){root.state='superseded';root.notice='Originating author message was edited or deleted.';retired.add(root.id);}
  if(retired.size){l.generation++;for(const task of l.tasks){if(retired.has(task.root_id)){task.state='obsolete';task.attempt_token=null;}else if(task.state==='running'){task.state='pending';task.attempt_token=null;}}}
  const context={project_id:project,captured_session:'transaction',current_session:'transaction',messages:next.document.messages};
  for(const s of after.scenes){const prior=before.scenes.find(x=>x.scene_id===s.scene_id);if(!s.deleted&&s.revision>0&&s.content_hash&&s.content_hash!==prior?.content_hash){
    const event=createBookChange({kind:'source_saved',scene_id:s.scene_id,before:prior?.revision&&prior.content_hash?{revision:prior.revision,content_hash:prior.content_hash}:null,after:{revision:s.revision,content_hash:s.content_hash}},context);if(event)appendMaintenanceRoot(l,event);
  }}
  if(after.project.structure_revision>before.project.structure_revision){const event=createBookChange({kind:'structure_changed',target_ids:[project],before:{revision:before.project.structure_revision,content_hash:null},after:{revision:after.project.structure_revision,content_hash:null}},context);if(event)appendMaintenanceRoot(l,event);}
  const known=new Set(l.roots.map(r=>r.id));
  for(const event of libraryFor(next.document.documentation.references,next.document.documentation.library).changes)if(!known.has(event.event_id))appendMaintenanceRoot(l,event);
  for(const event of await classifyWorkspaceDecisions(old.document,next.document,old.revision,next.revision,context))appendMaintenanceRoot(l,event);
  const oldDecisions=maintenanceDecisions(old.document);
  for(const [target,decision] of maintenanceDecisions(next.document)){
    const previous=oldDecisions.get(target);if(previous?.value===decision.value||messageIsTentative(decision.source.span.exact_quote))continue;
    checkAuthorMessageSource(decision.source,{project_id:project,messages:next.document.messages});
    const event=createBookChange({kind:'author_decision',target_ids:[target],before:previous?{revision:old.revision,content_hash:await sourceTextHash(previous.value)}:null,after:{revision:next.revision,content_hash:await sourceTextHash(decision.value)},commitment:'decided',author_source:decision.source},context);
    if(event)appendMaintenanceRoot(l,event);
  }
}
export function maintenanceStatus(l:MaintenanceLedger):MaintenanceStatus {
 const active=l.roots.filter(r=>!['completed','superseded'].includes(r.state));
 const tasks=l.tasks.filter(t=>active.some(r=>r.id===t.root_id)&&t.generation===l.generation&&t.state!=='obsolete');
 return {generation:l.generation,paused:l.paused,pending_roots:active.length,
   pending_targets:tasks.filter(t=>t.state==='pending').length,completed_targets:l.tasks.filter(t=>t.state==='completed').length,
   running:tasks.filter(t=>t.state==='running').length,failed:active.filter(r=>r.state==='failed').length+tasks.filter(t=>t.state==='failed').length,
   next_root:clone(active.find(r=>r.state!=='failed'&&(r.plan_generation!==l.generation||r.state==='pending'))??null),
   error:active.find(r=>r.state==='failed')?.error??tasks.find(t=>t.state==='failed')?.error??null};
}
export function validatePlanPage(p:MaintenancePlanPage):void {
 if(!id(p.root_id)||!num(p.generation)||!num(p.cursor)||!num(p.total)||p.total>MAINTENANCE_MAX_TARGETS||!/^[a-f0-9]{64}$/.test(p.plan_hash)||!Array.isArray(p.targets)||p.targets.length>MAINTENANCE_PAGE||p.cursor+p.targets.length>p.total||(!p.targets.length&&p.total!==0)||typeof p.notice!=='string'||p.notice.length>2000)fail('invalid plan page');
 if(new Set(p.targets.map(t=>t.scene_id)).size!==p.targets.length)fail('duplicate plan target');
 for(const t of p.targets)if(!id(t.scene_id)||!Number.isSafeInteger(t.priority)||t.priority<0||t.priority>100||typeof t.reason!=='string'||t.reason.length>500)fail('invalid target');
}
export function planMaintenancePage(l:MaintenanceLedger,p:MaintenancePlanPage,state:ProjectState):void {
 validatePlanPage(p);const r=l.roots.find(x=>x.id===p.root_id);
 if(!r||['completed','superseded','failed'].includes(r.state)||p.generation!==l.generation||l.paused)fail('plan context changed');
 for(const t of p.targets)if(!state.scenes.some(s=>s.scene_id===t.scene_id&&!s.deleted&&s.revision>0&&s.plain_text?.trim()))fail('target is not a saved scene');
 if(r.plan_generation!==l.generation){if(p.cursor!==0)fail('restart changed plan');l.tasks=l.tasks.filter(t=>t.root_id!==r.id);r.cursor=0;r.plan_hash=null;r.plan_generation=l.generation;r.state='pending';}
 if(r.plan_hash!==null&&(r.plan_hash!==p.plan_hash||r.total!==p.total)){if(p.cursor!==0)fail('plan changed; restart from zero');l.tasks=l.tasks.filter(t=>t.root_id!==r.id);r.cursor=0;r.plan_hash=null;r.state='pending';}
 if(p.cursor<r.cursor){if(p.cursor+p.targets.length<=r.cursor)return;fail('overlapping plan page');}
 if(p.cursor!==r.cursor)fail('out-of-order plan page');
 for(const t of p.targets){if(l.tasks.some(x=>x.root_id===r.id&&x.scene_id===t.scene_id))fail('duplicate target across pages');l.tasks.push({...clone(t),id:`${r.id}:${t.scene_id}`,root_id:r.id,generation:l.generation,state:'pending',attempt_token:null,attempts:0,error:null});}
 r.cursor+=p.targets.length;r.total=p.total;r.plan_hash=p.plan_hash;r.notice=p.notice;r.error=null;
 if(r.cursor===r.total)r.state=r.total?'planned':'completed';
}
export function claimMaintenance(l:MaintenanceLedger):MaintenanceClaim|null {
 if(l.paused||maintenanceStatus(l).error)return null;
 const tasks=l.tasks.filter(t=>t.state==='pending'&&t.generation===l.generation&&l.roots.some(r=>r.id===t.root_id&&r.state==='planned'&&r.plan_generation===l.generation));
 tasks.sort((a,b)=>b.priority-a.priority||a.id.localeCompare(b.id));const t=tasks[0];if(!t)return null;
 t.state='running';t.attempt_token=crypto.randomUUID();t.attempts++;t.error=null;
 return {...clone(t),event:clone(l.roots.find(r=>r.id===t.root_id)!.event)};
}
export function requireMaintenanceClaim(l:MaintenanceLedger,c:MaintenanceClaim):MaintenanceTask {
 const t=l.tasks.find(t=>t.id===c.id),r=l.roots.find(r=>r.id===c.root_id);
 if(l.paused||c.generation!==l.generation||!t||!r||r.state!=='planned'||t.state!=='running'||!c.attempt_token||t.attempt_token!==c.attempt_token||t.root_id!==c.root_id||t.scene_id!==c.scene_id||JSON.stringify(c.event)!==JSON.stringify(r.event))fail('stale or cancelled attempt');
 return t;
}
/** Recovery drops execution authority, never unfinished work. */
export function recoverMaintenance(l:MaintenanceLedger):void {for(const t of l.tasks)if(t.state==='running'){t.state='pending';t.attempt_token=null;}}
export function controlMaintenance(l:MaintenanceLedger,c:MaintenanceControl):void {
 if(c.kind==='pause'){l.paused=true;recoverMaintenance(l);return;}
 if(c.kind==='resume'){l.paused=false;return;}
 if(c.kind==='retry'){for(const r of l.roots)if(r.state==='failed'){r.state='pending';r.error=null;r.plan_generation=-1;}for(const t of l.tasks)if(t.state==='failed'){t.state='pending';t.error=null;t.attempt_token=null;}return;}
 if(c.kind==='plan_failed'){const r=l.roots.find(r=>r.id===c.root_id);if(r&&l.generation===c.generation&&!['completed','superseded'].includes(r.state)){r.state='failed';r.error=c.reason.slice(0,500);}return;}
 if(!('claim' in c))return;
 const t=l.tasks.find(t=>t.id===c.claim.id);if(!t||t.state!=='running'||t.attempt_token!==c.claim.attempt_token)return; // old cleanup cannot settle a new attempt
 t.state=c.kind==='fail'?'failed':'pending';t.error=c.kind==='fail'?(c.reason??'Maintenance failed.').slice(0,500):null;t.attempt_token=null;
}
export function finishMaintenance(l:MaintenanceLedger,c:MaintenanceClaim,before:AuthorWorkspace,after:AuthorWorkspace,state:ProjectState):void {
 const t=requireMaintenanceClaim(l,c),r=l.roots.find(r=>r.id===t.root_id)!;
 t.state='completed';t.attempt_token=null;t.error=null;
 // Newly learned material relationships may extend THIS causal root, never
 // create a fresh root. A visited scene/input pair is not run again.
 const linkKey=(x:AuthorWorkspace['links'][number])=>JSON.stringify([x.from_scene_id,x.to_scene_id,x.kind,x.accepted]);
 const old=new Set(before.links.map(linkKey));const seeds=new Set<string>();
 for(const link of after.links)if(link.accepted&&!old.has(linkKey(link))&&[link.from_scene_id,link.to_scene_id].includes(t.scene_id)){
  seeds.add(link.from_scene_id);seeds.add(link.to_scene_id);
 }
 const visited=new Set(seeds),frontier=[...seeds];
 while(frontier.length){const sid=frontier.shift()!;for(const link of after.links)if(link.accepted&&link.kind!=='thematic'&&link.from_scene_id===sid&&!visited.has(link.to_scene_id)){visited.add(link.to_scene_id);frontier.push(link.to_scene_id);}}
 for(const sid of visited){if(!state.scenes.some(s=>s.scene_id===sid&&!s.deleted&&s.revision>0&&s.plain_text?.trim())||l.tasks.some(x=>x.root_id===r.id&&x.scene_id===sid))continue;
   if(r.total>=MAINTENANCE_MAX_TARGETS)fail('dependency capacity reached; response was not committed');
   l.tasks.push({id:`${r.id}:${sid}`,root_id:r.id,scene_id:sid,generation:l.generation,reason:'Newly recorded relationship in this causal sweep; candidate, not proven dependence.',priority:50,state:'pending',attempt_token:null,attempts:0,error:null});r.total++;r.cursor++;
 }
 if(!l.tasks.some(x=>x.root_id===r.id&&['pending','running','failed'].includes(x.state)))r.state='completed';
}
/** Portable import keeps progress, drops running tokens, and refuses source or
 * project spoofing. Pending roots contain IDs/hashes and actual author messages,
 * never cached reference text that could survive P02 purging. */
export function importMaintenance(raw:unknown,project:string):MaintenanceLedger {
 if(raw===undefined||raw===null)return emptyMaintenance();
 const l=clone(raw) as MaintenanceLedger;
 if(l.schema_version!==1||!num(l.generation)||typeof l.paused!=='boolean'||!Array.isArray(l.roots)||!Array.isArray(l.tasks)||l.roots.length>100000||l.tasks.length>500000)fail('invalid imported ledger');
 if(new Set(l.roots.map(r=>r.id)).size!==l.roots.length||new Set(l.tasks.map(t=>t.id)).size!==l.tasks.length)fail('duplicate imported identity');
 for(const r of l.roots){parseBookChange(r.event);if(r.id!==r.event.event_id||r.event.project_id!==project||r.cause_key!==maintenanceCause(r.event)||!['pending','planned','completed','superseded','failed'].includes(r.state)||!Number.isSafeInteger(r.plan_generation)||r.plan_generation< -1||r.plan_generation>l.generation||!num(r.cursor)||!num(r.total)||r.cursor>r.total||r.total>MAINTENANCE_MAX_TARGETS||(r.plan_hash!==null&&!/^[a-f0-9]{64}$/.test(r.plan_hash))||typeof r.notice!=='string'||r.notice.length>2000||(r.error!==null&&(typeof r.error!=='string'||r.error.length>500)))fail('invalid imported root');}
 for(const t of l.tasks)if(!id(t.id)||!id(t.scene_id)||!l.roots.some(r=>r.id===t.root_id)||!num(t.generation)||t.generation>l.generation||!num(t.attempts)||!['pending','running','completed','failed','obsolete'].includes(t.state)||typeof t.reason!=='string'||t.reason.length>500||!Number.isSafeInteger(t.priority)||t.priority<0||t.priority>100||(t.error!==null&&(typeof t.error!=='string'||t.error.length>500)))fail('invalid imported target');
 for(const r of l.roots){const ts=l.tasks.filter(t=>t.root_id===r.id);if(new Set(ts.map(t=>t.scene_id)).size!==ts.length||ts.length!==r.cursor||(r.state==='planned'&&r.cursor!==r.total)||(r.state==='completed'&&ts.some(t=>['pending','running','failed'].includes(t.state))))fail('incoherent imported progress');}
 recoverMaintenance(l);for(const t of l.tasks)t.attempt_token=null;return l;
}

export function validateMaintenanceSources(l:MaintenanceLedger,state:ProjectState,snapshots:import('./types').SceneSnapshot[]):void {
 const w=state.workspace?.document??newWorkspace().document;
 for(const r of l.roots){const e=r.event;
  if(e.kind==='author_decision')checkAuthorMessageSource(e.author_source!,{project_id:state.project.project_id,messages:w.messages});
  if(e.kind==='source_saved'&&!snapshots.some(s=>e.target_ids.includes(s.scene_id)&&s.revision===e.after?.revision&&s.content_hash===e.after?.content_hash))fail('root refers to unavailable immutable source');
  if(e.kind==='structure_changed'&&(e.after?.revision??0)>state.project.structure_revision)fail('future structural event');
  if(e.kind==='reference_lifecycle'&&!libraryFor(w.documentation.references,w.documentation.library).documents.some(d=>e.target_ids.includes(d.id)))fail('unknown reference lifecycle target');
 }
}

/** Old bundles contain no propagation ledger. Bootstrap current saved sources
 * and already recorded lifecycle roots; never reconstruct historical authorship. */
export function bootstrapMaintenance(state:ProjectState):MaintenanceLedger {
 const l=emptyMaintenance(),w=state.workspace?.document??newWorkspace().document;
 const context={project_id:state.project.project_id,captured_session:'import',current_session:'import',messages:w.messages};
 for(const s of state.scenes)if(!s.deleted&&s.revision>0&&s.content_hash){
  const e=createBookChange({kind:'source_saved',scene_id:s.scene_id,before:null,after:{revision:s.revision,content_hash:s.content_hash}},context);if(e)appendMaintenanceRoot(l,e);
 }
 for(const e of libraryFor(w.documentation.references,w.documentation.library).changes)appendMaintenanceRoot(l,e);
 return l;
}
