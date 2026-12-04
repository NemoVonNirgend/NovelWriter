import type { Repository } from '../adapters/repository';
import {applyProofAction,newProofPreferences,validateProofEnvelope} from '../domain/proofPreferences';
import type {ProofPreferenceAction,ProofPreferenceEnvelope} from '../domain/proofPreferences';
/** A small serial author-action queue, independent of manuscript/workspace saves.
 * A failed action remains visible and retryable; background services cannot edit it. */
export function createProofPreferenceSession(repository:Repository,initial:ProofPreferenceEnvelope|undefined,notify:()=>void=()=>{}){
  const repo=repository.forSession();let envelope=validateProofEnvelope(initial??newProofPreferences());
  let active=false,epoch=0,error:string|null=null,pending:Promise<boolean>|null=null;
  const actions:ProofPreferenceAction[]=[];
  const emit=()=>{if(active)notify();};
  const flush=async():Promise<boolean>=>{
    if(!active)return false;if(pending)return pending;if(error)return false;if(!actions.length)return true;
    const runEpoch=epoch;
    const run=async()=>{
      while(active&&epoch===runEpoch&&actions.length){
        try{
          const saved=await repo.saveProofPreferences(envelope.revision,applyProofAction(envelope.preferences,actions[0]));
          if(!active||epoch!==runEpoch)return false;
          envelope=validateProofEnvelope(saved);actions.shift();error=null;emit();
        }catch(e){if(active&&epoch===runEpoch){error=e instanceof Error?e.message:String(e);emit();}return false;}
      }
      return active&&epoch===runEpoch;
    };
    pending=run();emit();try{return await pending;}finally{pending=null;emit();}
  };
  return {
    activate(){active=true;epoch++;},retire(){active=false;epoch++;},
    get envelope(){return envelope;},get error(){return error;},get saving(){return pending!==null;},get dirty(){return actions.length>0;},
    async change(action:ProofPreferenceAction){
      if(!active)throw new Error('The book is closed.');if(error)throw new Error('Retry or discard the failed preference before changing another.');
      // Validate before enqueueing, including the effect of earlier queued actions.
      let preview=envelope.preferences;for(const queued of actions)preview=applyProofAction(preview,queued);applyProofAction(preview,action);
      actions.push(structuredClone(action));emit();const ok=await flush();if(!ok)throw new Error(error??'The book changed before its preference was acknowledged.');
    },
    flush,
    async retry(){
      if(!active)return false;if(pending)await pending;const runEpoch=epoch;
      try{const latest=await repo.refreshState();if(!active||epoch!==runEpoch)return false;envelope=validateProofEnvelope(latest.proofreading??newProofPreferences());error=null;emit();return flush();}
      catch(e){if(active&&epoch===runEpoch){error=e instanceof Error?e.message:String(e);emit();}return false;}
    },
    async discard(){
      if(!active)return false;if(pending)await pending;const runEpoch=epoch;
      try{const latest=await repo.refreshState();if(!active||epoch!==runEpoch)return false;envelope=validateProofEnvelope(latest.proofreading??newProofPreferences());actions.length=0;error=null;emit();return true;}
      catch(e){if(active&&epoch===runEpoch){error=e instanceof Error?e.message:String(e);emit();}return false;}
    },
  };
}
export type ProofPreferenceSession=ReturnType<typeof createProofPreferenceSession>;
