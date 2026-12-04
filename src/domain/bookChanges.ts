/** Shared scheduling contracts. The P05 repository outbox writes these in the
 * same transaction as canonical mutations and consumes them in bounded sweeps.
 * Event IDs/origin/session authority are application-owned, never model output.
 */
import { checkAuthorMessageSource, exactKeys, messageIsTentative, parseSourceDescriptor, sourceTextHash } from './sourceContracts';
import type { AuthorMessageSource } from './sourceContracts';
import type { AuthorWorkspace, ConversationMessage } from './workspace';

export type VersionTuple = {revision:number;content_hash:string|null};
export type ChangeKind = 'source_saved'|'structure_changed'|'reference_lifecycle'|'author_decision';
export type SchedulingIntent = 'refresh_source'|'recheck_structure'|'recheck_reference'|'recheck_decision';
export type ReferenceAction = 'added'|'replaced'|'excluded'|'reenabled'|'purged';
export interface BookChangeEvent {
  contract_version:1;
  event_id:string; root_event_id:string; parent_event_id:string|null;
  project_id:string; created_at:number;
  kind:ChangeKind; origin:'canonical_commit'|'author_command'|'author_message';
  intent:SchedulingIntent; target_ids:string[];
  before:VersionTuple|null; after:VersionTuple|null;
  reference_action?:ReferenceAction;
  author_source?:AuthorMessageSource;
}
export type ChangeInput =
  | {kind:'source_saved';scene_id:string;before:VersionTuple|null;after:VersionTuple}
  | {kind:'structure_changed';target_ids:string[];before:VersionTuple;after:VersionTuple}
  | {kind:'reference_lifecycle';reference_id:string;action:ReferenceAction;before:VersionTuple|null;after:VersionTuple|null}
  | {kind:'author_decision';target_ids:string[];before:VersionTuple|null;after:VersionTuple;commitment:'tentative'|'decided';author_source:AuthorMessageSource}
  | {kind:'display_preference';key:string}
  | {kind:'derived_refresh';before_hash:string|null;after_hash:string|null};
export interface ChangeContext {
  project_id:string;
  /** Captured open-instance identity, never serialized into a portable event. */
  captured_session:string;
  current_session:string;
  messages:ConversationMessage[];
  parent?:BookChangeEvent;
}
function fail(message:string):never {throw new Error(`Book change: ${message}`);}
function object(value:unknown):Record<string,unknown>{return value!==null&&typeof value==='object'&&!Array.isArray(value)?value as Record<string,unknown>:fail('expected object');}
function identity(value:unknown):string{return typeof value==='string'&&value.trim().length>0&&value.length<=300&&!value.includes('\0')?value:fail('invalid identity');}
function targets(value:unknown):string[]{if(!Array.isArray(value)||!value.length||value.length>2000)fail('invalid targets');const ids=value.map(identity);if(new Set(ids).size!==ids.length)fail('duplicate target');return ids;}
function version(value:unknown):VersionTuple|null {
  if(value===null)return null;
  const v=object(value);exactKeys(v,['revision','content_hash']);
  if(!Number.isSafeInteger(v.revision)||(v.revision as number)<0)fail('invalid revision');
  if(v.content_hash!==null&&(typeof v.content_hash!=='string'||!/^[a-f0-9]{64}$/.test(v.content_hash)))fail('invalid hash');
  return {revision:v.revision as number,content_hash:v.content_hash as string|null};
}
const equalVersion=(a:VersionTuple|null,b:VersionTuple|null)=>a===null?b===null:!!b&&a.revision===b.revision&&a.content_hash===b.content_hash;
const actionNames:ReferenceAction[]=['added','replaced','excluded','reenabled','purged'];
/** Shape checks do not certify a commit occurred. A caller must additionally
 * validate project/source/session ownership using its trusted repository. */
export function parseBookChange(value:unknown):BookChangeEvent {
  const v=object(value);exactKeys(v,['contract_version','event_id','root_event_id','parent_event_id','project_id','created_at','kind','origin','intent','target_ids','before','after','reference_action','author_source']);
  if(v.contract_version!==1)fail('unsupported contract version');
  identity(v.event_id);identity(v.root_event_id);identity(v.project_id);
  if(!Number.isSafeInteger(v.created_at)||(v.created_at as number)<0)fail('invalid timestamp');
  if(v.parent_event_id===null){if(v.root_event_id!==v.event_id)fail('invalid root');}
  else {identity(v.parent_event_id);if(v.parent_event_id===v.event_id||v.root_event_id===v.event_id)fail('self-parented event');}
  const before=version(v.before),after=version(v.after);targets(v.target_ids);
  if(v.kind==='source_saved'){
    if(v.origin!=='canonical_commit'||v.intent!=='refresh_source'||!after||!after.content_hash||after.revision<1||v.reference_action!==undefined||v.author_source!==undefined)fail('invalid source event');
    if(before&&(!before.content_hash||after.revision<=before.revision||after.content_hash===before.content_hash))fail('unchanged or nonadvancing source');
  }else if(v.kind==='structure_changed'){
    if(v.origin!=='author_command'||v.intent!=='recheck_structure'||!before||!after||after.revision<=before.revision||v.reference_action!==undefined||v.author_source!==undefined)fail('invalid structural event');
  }else if(v.kind==='reference_lifecycle'){
    if(v.origin!=='author_command'||v.intent!=='recheck_reference'||!actionNames.includes(v.reference_action as ReferenceAction)||v.author_source!==undefined)fail('invalid reference event');
    if(v.reference_action==='added'&&(before!==null||after===null))fail('invalid reference addition');
    if(v.reference_action==='purged'&&(before===null||after!==null))fail('invalid reference purge');
    if(v.reference_action==='replaced'&&(!before||!after||equalVersion(before,after)))fail('invalid reference replacement');
    if(['excluded','reenabled'].includes(v.reference_action as string)&&(!before||!after))fail('missing reference lifecycle version');
  }else if(v.kind==='author_decision'){
    if(v.origin!=='author_message'||v.intent!=='recheck_decision'||!after||!after.content_hash||after.revision<1||v.reference_action!==undefined)fail('invalid decision event');
    const s=parseSourceDescriptor(v.author_source);if(s.kind!=='author_message'||s.project_id!==v.project_id)fail('decision requires actual author provenance');
    if(before&&(!before.content_hash||after.revision<=before.revision||before.content_hash===after.content_hash))fail('unchanged or nonadvancing decision');
  }else fail('unsupported change kind');
  return structuredClone(v) as unknown as BookChangeEvent;
}
export function assertChangeSession(context:ChangeContext):void {
  identity(context.project_id);identity(context.captured_session);identity(context.current_session);
  if(context.captured_session!==context.current_session)fail('retired project session');
}
/** Application-owned event factory. Model responses cannot call it through the
 * documentation operation allowlist. Nonsemantic changes have no root event. */
export function createBookChange(input:ChangeInput,context:ChangeContext):BookChangeEvent|null {
  assertChangeSession(context);
  const i=object(input);const kind=i.kind;
  if(kind==='display_preference'){exactKeys(i,['kind','key']);identity(i.key);return null;}
  if(kind==='derived_refresh'){
    exactKeys(i,['kind','before_hash','after_hash']);
    for(const h of [i.before_hash,i.after_hash])if(h!==null&&(typeof h!=='string'||!/^[a-f0-9]{64}$/.test(h)))fail('invalid derived fingerprint');
    // P01 intentionally does not create recursive roots from derived writes.
    return null;
  }
  let target_ids:string[],intent:SchedulingIntent,origin:BookChangeEvent['origin'];
  let author_source:AuthorMessageSource|undefined,reference_action:ReferenceAction|undefined;
  if(kind==='source_saved'){
    exactKeys(i,['kind','scene_id','before','after']);target_ids=[identity(i.scene_id)];intent='refresh_source';origin='canonical_commit';
  }else if(kind==='structure_changed'){
    exactKeys(i,['kind','target_ids','before','after']);target_ids=targets(i.target_ids);intent='recheck_structure';origin='author_command';
  }else if(kind==='reference_lifecycle'){
    exactKeys(i,['kind','reference_id','action','before','after']);target_ids=[identity(i.reference_id)];intent='recheck_reference';origin='author_command';
    if(!actionNames.includes(i.action as ReferenceAction))fail('invalid reference action');reference_action=i.action as ReferenceAction;
  }else if(kind==='author_decision'){
    exactKeys(i,['kind','target_ids','before','after','commitment','author_source']);target_ids=targets(i.target_ids);intent='recheck_decision';origin='author_message';
    author_source=checkAuthorMessageSource(parseSourceDescriptor(i.author_source),{project_id:context.project_id,messages:context.messages});
    if(!['tentative','decided'].includes(i.commitment as string))fail('invalid commitment');
    if(i.commitment==='tentative'||messageIsTentative(author_source.span.exact_quote))return null;
  }else return fail('unsupported input kind');
  const before=version(i.before),after=version(i.after);
  if(kind!=='reference_lifecycle'&&(equalVersion(before,after)||(kind!=='structure_changed'&&before?.content_hash&&before.content_hash===after?.content_hash)))return null;
  const parent=context.parent?parseBookChange(context.parent):null;
  if(parent&&parent.project_id!==context.project_id)fail('parent belongs to another project');
  const event_id=crypto.randomUUID();
  return parseBookChange({contract_version:1,event_id,root_event_id:parent?.root_event_id??event_id,parent_event_id:parent?.event_id??null,project_id:context.project_id,created_at:Date.now(),kind,origin,intent,target_ids,before,after,...(author_source?{author_source}:{}),...(reference_action?{reference_action}:{})});
}
/** Demonstrates classification from the actual maintained brief. Does not enqueue
 * work. Legacy decided entries lacking provenance are retained, not fabricated
 * into new author-message events. P05 owns durable emission and consumption. */
export async function classifyWorkspaceDecisions(before:AuthorWorkspace,after:AuthorWorkspace,beforeRevision:number,afterRevision:number,context:ChangeContext):Promise<BookChangeEvent[]> {
  assertChangeSession(context);const events:BookChangeEvent[]=[];
  for(const [field,entry] of Object.entries(after.brief)){
    if(!entry||entry.status!=='decided'||!entry.decision_source)continue;
    if(after.messages.some(m=>m.id===entry.decision_source!.message_id&&m.removed))continue;
    const previous=before.brief[field as keyof typeof before.brief],old=previous?.decision_source&&before.messages.some(m=>m.id===previous.decision_source!.message_id&&m.removed)?undefined:previous;
    if(old?.status==='decided'&&old.text===entry.text)continue;
    const event=createBookChange({kind:'author_decision',target_ids:[`brief:${field}`],before:old?{revision:beforeRevision,content_hash:await sourceTextHash(JSON.stringify([old.text,old.status]))}:null,after:{revision:afterRevision,content_hash:await sourceTextHash(JSON.stringify([entry.text,entry.status]))},commitment:'decided',author_source:entry.decision_source},context);
    if(event)events.push(event);
  }
  return events;
}
