import { parseDoc, validateDocumentProfile } from './editorProjection';
import { validateWorkspace } from './workspace';
export interface RecoveryDraft {
  kind:'scene'|'workspace'; target_id:string; writer_id:string;
  generation:number; base_revision:number; payload_json:string|null; updated_at:number;
}
/** A null payload is a high-water mark, not a row deletion: late old writes
 * cannot recreate an already-acknowledged recovery draft. */
export function validateRecoveryDraft(r:RecoveryDraft):void {
  if(!r||!['scene','workspace'].includes(r.kind)||![r.target_id,r.writer_id].every(x=>typeof x==='string'&&!!x&&x.length<=200)||
    !Number.isSafeInteger(r.generation)||r.generation<0||!Number.isSafeInteger(r.base_revision)||r.base_revision<0||
    !Number.isSafeInteger(r.updated_at)||r.updated_at<0)throw new Error('Invalid recovery record.');
  if(r.payload_json===null)return;
  if(typeof r.payload_json!=='string'||r.payload_json.length>8_000_000)throw new Error('Recovery draft exceeds its local size limit.');
  if(r.kind==='scene'){const doc=parseDoc(r.payload_json);if(!doc||validateDocumentProfile(doc).length)throw new Error('Unsupported recovery document.');}
  else validateWorkspace(JSON.parse(r.payload_json));
}
export const recoveryKey=(r:Pick<RecoveryDraft,'kind'|'target_id'|'writer_id'>)=>`${r.kind}:${r.target_id}:${r.writer_id}`;
