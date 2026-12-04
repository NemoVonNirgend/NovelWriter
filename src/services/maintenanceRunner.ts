/** One finite scheduler step. React supplies consent/priority; repositories
 * enforce durable attempt and generation ownership. No direct editor access. */
import type { Repository } from '../adapters/repository';
import type { MaintenanceClaim, MaintenanceStatus } from '../domain/maintenance';
import { buildImpactPlan,impactPage } from './maintenancePlanner';
export interface MaintenanceStepInput {repo:Repository;signal:AbortSignal;guard:()=>void;run:(claim:MaintenanceClaim,signal:AbortSignal)=>Promise<void>}
export async function advanceMaintenance(input:MaintenanceStepInput):Promise<{action:'idle'|'planned'|'completed';status:MaintenanceStatus}> {
 const repo=input.repo.forSession();const check=()=>{if(input.signal.aborted)throw new Error('Maintenance cancelled.');input.guard();};
 check();let status=await repo.maintenanceStatus();check();if(status.paused||status.error)return {action:'idle',status};
 if(status.next_root){const root=status.next_root;
  try{const plan=await buildImpactPlan(repo,root,status.generation,input.signal);check();await repo.planMaintenance(impactPage(plan,root));check();return {action:'planned',status:await repo.maintenanceStatus()};}
  catch(error){if(!input.signal.aborted&&!/changed|cancelled|retired|stale/i.test(String(error)))await repo.controlMaintenance({kind:'plan_failed',root_id:root.id,generation:status.generation,reason:error instanceof Error?error.message:'Impact planning failed.'}).catch(()=>undefined);throw error;}
 }
 const claim=await repo.claimMaintenance();if(!claim)return {action:'idle',status};
 try{check();await input.run(claim,input.signal);check();status=await repo.maintenanceStatus();check();return {action:'completed',status};}
 catch(error){const interrupted=input.signal.aborted||/changed|cancelled|retired|stale/i.test(String(error));await repo.controlMaintenance({kind:interrupted?'release':'fail',claim,reason:error instanceof Error?error.message:'Recheck failed.'}).catch(()=>undefined);throw error;}
 finally{ // Idempotent cleanup, including an aborted gap immediately after claim.
  await repo.controlMaintenance({kind:'release',claim}).catch(()=>undefined);
 }
}
