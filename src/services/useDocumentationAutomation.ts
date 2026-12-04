import { useEffect, useMemo, useRef, useState } from 'react';
import type { ProjectState } from '../domain/types';
import type { Repository } from '../adapters/repository';
import type { MaintenanceStatus } from '../domain/maintenance';
import type { useAuthorWorkspace } from './useAuthorWorkspace';
import type { DocumentationScope } from './documentationAutomation';
import { documentationScopes, recordDocumentationCompletion } from './documentationAutomation';
import { advanceMaintenance } from './maintenanceRunner';
import { maintenanceScope } from './maintenancePlanner';
interface Input{repo:Repository;instance:number;enabled:boolean;blocked:boolean;state:ProjectState|null;store:ReturnType<typeof useAuthorWorkspace>;run:(scope:DocumentationScope)=>Promise<string>;cancel:()=>void}
/** One owned worker for reference intake, durable propagation and legacy notes.
 * Routine source/index work requires no per-record approval. Pausing is an
 * author control, not a model decision. Never dispatch from a retired owner. */
export function useDocumentationAutomation(input:Input){
 const live=useRef(input);live.current=input;const [,render]=useState(0);
 const owner=useMemo(()=>({active:false,running:false,polling:false,generation:0,lastInput:-1,attempted:new Set<string>(),error:null as string|null,quietUntil:0,abort:null as AbortController|null,status:null as MaintenanceStatus|null,repo:input.repo.forSession()}),[input.repo,input.instance]);
 const current=useRef(owner);current.current=owner;
 const sourceSignature=input.state?.scenes.map(s=>`${s.scene_id}:${s.revision}:${s.deleted}:${s.order_index}:${s.chapter_id}`).join('|')??'';
 useEffect(()=>{owner.quietUntil=Date.now()+8000;if(owner.running){owner.abort?.abort();live.current.cancel();}},[owner,sourceSignature,input.store.document.documentation.library?.epoch]);
 useEffect(()=>{
  if(!input.instance)return;owner.active=true;const generation=++owner.generation;
  const valid=()=>owner.active&&current.current===owner&&generation===owner.generation;
  const notify=()=>{if(valid())render(n=>n+1);};
  const tick=async()=>{
   if(!valid()||owner.polling||owner.running)return;owner.polling=true;
   try{
    const status=await owner.repo.maintenanceStatus();if(!valid())return;owner.status=status;
    if(owner.lastInput!==status.generation){owner.lastInput=status.generation;owner.quietUntil=Date.now()+8000;}
    notify();const x=live.current;
    if(owner.error||status.error||status.paused||!x.enabled||x.blocked||!x.state||Date.now()<owner.quietUntil)return;
    const available=documentationScopes(x.state,x.store.document).filter(s=>!owner.attempted.has(s.key));
    // References first, so decision rechecks can use newly maintained notes.
    const scope=available.find(s=>!!s.referenceScope)||(status.pending_roots===0?available[0]:undefined);
    owner.running=true;const abort=new AbortController();owner.abort=abort;notify();
    const guard=()=>{if(!valid()||abort.signal.aborted||!live.current.enabled)throw new Error('Maintenance cancelled or project changed.');};
    if(scope){owner.attempted.add(scope.key);
      try{guard();await x.run(scope);guard();const latest=live.current.state;if(!latest)throw new Error('Project changed.');live.current.store.change(w=>recordDocumentationCompletion(w,latest,scope.key));if(!await live.current.store.flush())throw new Error('Updated notes could not be saved.');}
      catch(e){if(abort.signal.aborted||/cancelled|changed|stale|retired/i.test(String(e)))owner.attempted.delete(scope.key);throw e;}
    }else if(status.pending_roots>0){
      const result=await advanceMaintenance({repo:owner.repo,signal:abort.signal,guard,run:async(claim,signal)=>{
        guard();const latest=await owner.repo.refreshState();guard();const scope=maintenanceScope(claim,latest);
        const cancel=()=>{if(valid())live.current.cancel();};signal.addEventListener('abort',cancel,{once:true});
        try{await live.current.run({key:`maintenance:${claim.id}:${claim.generation}`,maintenance:claim,...scope});guard();}finally{signal.removeEventListener('abort',cancel);}
      }});guard();owner.status=result.status;
    }
   }catch(e){if(valid()){const text=e instanceof Error?e.message:'Automatic maintenance failed.';if(!/cancelled|changed|stale|retired/i.test(text))owner.error=text;}}
   finally{if(valid()){owner.running=false;owner.polling=false;owner.abort=null;owner.quietUntil=Math.max(owner.quietUntil,Date.now()+1500);notify();}}
  };
  void tick();const timer=setInterval(()=>void tick(),1500);
  return()=>{owner.active=false;owner.generation++;clearInterval(timer);owner.abort?.abort();if(owner.running)live.current.cancel();owner.running=false;owner.polling=false;};
 },[owner,input.enabled,input.instance]);
 const control=async(kind:'pause'|'resume'|'retry')=>{
  if(kind==='pause'){owner.abort?.abort();live.current.cancel();}
  try{await owner.repo.controlMaintenance({kind});if(current.current!==owner)return;owner.status=await owner.repo.maintenanceStatus();if(kind==='retry'){owner.error=null;owner.attempted.clear();}owner.quietUntil=Date.now();render(n=>n+1);}catch(e){if(current.current===owner){owner.error=e instanceof Error?e.message:'Maintenance control failed.';render(n=>n+1);}}
 };
 const status=owner.status;
 return {busy:owner.running,error:owner.error??status?.error??null,paused:status?.paused??false,status,
  progress:status?.pending_roots?`Updating story notes (${status.pending_roots} saved ${status.pending_roots===1?'change':'changes'} to go)`:null,
  retry:()=>void control('retry'),pause:()=>void control('pause'),resume:()=>void control('resume')};
}
