import type { Repository } from '../adapters/repository';
import type { RecoveryDraft } from '../domain/recovery';
/** Eager first write, coalescing only while an IPC write is in flight. The
 * latest acknowledged journal is recoverable; no claim of zero crash window. */
export function createRecoveryJournal(repo:Repository,kind:RecoveryDraft['kind'],targetId:string,onError:(message:string|null)=>void=()=>{}) {
  const writer=crypto.randomUUID();let active=true,pending:RecoveryDraft|null=null,running:Promise<void>|null=null;
  let ackGeneration=-1;
  const drain=()=>{
    // Do not create an already-resolved promise for an empty journal: flush()
    // drains pending work and would otherwise keep restarting forever.
    if(running||!active||!pending)return;
    running=(async()=>{
      while(active&&pending){const next=pending;pending=null;
        try{await repo.writeRecoveryDraft(next);if(active)onError(null);}
        catch {if(active)onError('The local recovery journal could not be updated. Normal manuscript saving is separate; export an emergency copy if it also fails.');}
      }
    })().finally(()=>{running=null;if(active&&pending)drain();});
  };
  const submit=(generation:number,base:number,payload:string|null)=>{
    if(!active||generation<ackGeneration||(payload!==null&&generation===ackGeneration))return;
    const record:RecoveryDraft={kind,target_id:targetId,writer_id:writer,generation,base_revision:base,payload_json:payload,updated_at:Date.now()};
    if(!pending||record.generation>pending.generation||(record.generation===pending.generation&&payload===null))pending=record;
    drain();
  };
  return {
    record:(generation:number,base:number,payload:string)=>submit(generation,base,payload),
    acknowledge:(generation:number,revision:number)=>{ackGeneration=Math.max(ackGeneration,generation);submit(generation,revision,null);},
    activate:()=>{active=true;drain();},
    /** Do not erase a failed draft when a component unmounts. */
    retire:()=>{active=false;},
    flush:async()=>{drain();while(running){await running;drain();}},
  };
}
