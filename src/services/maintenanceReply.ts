import type { AuthorWorkspace, EditorialFinding } from '../domain/workspace';
import type { MaintenanceClaim } from '../domain/maintenance';
import { applyWorkspaceReply } from './workspaceProvider';
import type { WorkspaceReply } from './workspaceProvider';
function evidence(f:EditorialFinding):string{return JSON.stringify(f.sources.map(a=>[a.scene_id,a.scene_revision,a.source_content_hash,a.start_block_id,a.start_utf16,a.end_utf16,a.exact_quote]).sort());}
/** Retain author dispositions. Reopening records the prior decision and the
 * actual new source/decision cause; repeated output of the same input settles. */
export function applyMaintenanceReply(w:AuthorWorkspace,reply:WorkspaceReply,producer:string,claim:MaintenanceClaim):void {
 if(reply.mode!=='documentation')throw new Error('Maintenance requires documentation-only output.');
 for(const incoming of reply.findings){
  const old=w.findings.find(x=>x.fingerprint===incoming.fingerprint||(x.category===incoming.category&&x.title.toLowerCase()===incoming.title.toLowerCase()&&JSON.stringify([...x.affected_scene_ids].sort())===JSON.stringify([...incoming.affected_scene_ids].sort())));
  if(!old||old.status==='open')continue;
  const changed=evidence(old)!==evidence(incoming);
  const decision=claim.event.kind==='author_decision'&&incoming.affected_scene_ids.includes(claim.scene_id);
  const order=claim.event.kind==='structure_changed'&&incoming.affected_scene_ids.includes(claim.scene_id)&&['reader_effect','execution','opportunity'].includes(incoming.category);
  if(old.recheck_root_id===claim.root_id||(!changed&&!decision&&!order))continue;
  old.recheck_history=[...(old.recheck_history??[]),{root_id:claim.root_id,status:old.status,author_note:old.author_note,at:Date.now(),reason:changed?'Cited source changed':decision?'New provenance-backed author decision':'New reading order'}].slice(-20);
  old.status='open';old.recheck_root_id=claim.root_id;
 }
 applyWorkspaceReply(w,reply,producer,false);
}
