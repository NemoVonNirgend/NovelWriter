import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { Repository } from '../adapters/repository';
import type { ProjectState } from '../domain/types';
import { captureWritingContext, contextCurrent, chapterMembers, keepMechanicsDecisions, NO_WRITING_PERMISSIONS, MAX_MECHANICS_HISTORY, MAX_SYNTHESIS_HISTORY } from '../domain/writingTools';
import type { WritingTask, ToolPermission, WritingPermissions } from '../domain/writingTools';
import type { NativeAiClient, NativeConnection } from './nativeAiClient';
import type { useAuthorWorkspace } from './useAuthorWorkspace';
type Item={task:WritingTask;target:string;key:string;automatic:boolean};
interface Inputs {repo:Repository;instance:number;state:ProjectState|null;store:ReturnType<typeof useAuthorWorkspace>;currentSceneId:string|null;client:()=>NativeAiClient|null;connection:NativeConnection|null;blocked:boolean}
const keyFor=(s:ProjectState,task:WritingTask,target:string)=>JSON.stringify(task==='chapter_summary'?chapterMembers(s,target):s.scenes.filter(x=>x.scene_id===target&&!x.deleted).map(x=>[x.scene_id,x.revision,x.content_hash]));
const message=(e:unknown)=>e instanceof Error?e.message:e&&typeof e==='object'&&'message' in e?String(e.message):'Writing assistance could not complete. Nothing was applied.';
/** One serial, cancellable owner per project-open instance. Ordinary writing
 * stays editable; results for changed sources are rejected, never rebased. */
export function useWritingTools(input:Inputs){
  const [,render]=useState(0);const live=useRef(input);live.current=input;
  const owner=useMemo(()=>({active:false,generation:0,permissions:{...NO_WRITING_PERMISSIONS} as WritingPermissions,queue:[] as Item[],running:null as Item|null,abort:null as AbortController|null,
    initialSummaries:new Set<string>(),timers:new Map<string,ReturnType<typeof setTimeout>>(),seen:new Map<string,string>(),attempted:new Set<string>(),last:new Map<string,number>(),error:null as string|null,status:'Idle',epoch:input.instance}),[input.instance]);
  const current=useRef(owner);current.current=owner;
  const notify=useCallback(()=>{if(current.current===owner&&owner.active)render(n=>n+1);},[owner]);
  const cancel=useCallback(()=>{owner.generation++;owner.abort?.abort();owner.abort=null;owner.running=null;owner.queue=[];for(const t of owner.timers.values())clearTimeout(t);owner.timers.clear();owner.status='This batch was cancelled. Future saved changes still follow the selected permissions.';notify();},[owner,notify]);
  const revoke=useCallback(()=>{cancel();owner.permissions={...NO_WRITING_PERMISSIONS};notify();},[owner,cancel,notify]);
  useEffect(()=>{owner.active=input.instance>0;return()=>{owner.active=false;owner.generation++;owner.abort?.abort();for(const t of owner.timers.values())clearTimeout(t);owner.timers.clear();owner.queue=[];};},[owner,input.instance]);
  const drain=useCallback(async()=>{
    if(!owner.active||owner.running||live.current.blocked)return;
    const generation=owner.generation;
    const valid=()=>owner.active&&current.current===owner&&owner.generation===generation;
    while(valid()&&owner.queue.length&&!live.current.blocked){
      const item=owner.queue.shift()!;owner.running=item;const controller=new AbortController();owner.abort=controller;owner.error=null;owner.status=`Reading ${item.task==='mechanics'?'mechanics':'chapter'} (${owner.queue.length} queued)`;notify();
      try{
        const x=live.current,client=x.client(),connection=x.connection;
        const allowed=owner.permissions[item.task];if(!client||!connection||allowed==='off'||(item.automatic&&allowed!=='background'))throw new Error('This project has not authorized that request.');
        if(x.blocked)throw new Error('Finish the current operation and request this scope again.');
        const saved=await x.store.flush();if(!valid())return;if(controller.signal.aborted)throw new Error('Request cancelled.');if(!saved)throw new Error('Save planning preferences before requesting assistance.');
        const state=await x.repo.forSession().refreshState();if(!valid())return;if(controller.signal.aborted)throw new Error('Request cancelled.');
        if(keyFor(state,item.task,item.target)!==item.key)throw new Error('The queued source changed. Request its new saved version instead.');
        const context=captureWritingContext(state,live.current.store.snapshot().revision,item.task,item.target);
        const reply=await client.writingTools(connection,{context,automatic:item.automatic,signal:controller.signal});
        if(!valid())return;if(controller.signal.aborted)throw new Error('Request cancelled.');
        const fresh=await x.repo.forSession().refreshState();if(!valid())return;if(controller.signal.aborted)throw new Error('Request cancelled.');
        if(!contextCurrent(context,fresh)||live.current.store.dirty||live.current.store.revision!==context.workspace_revision)throw new Error('The manuscript or editorial preferences changed during review. The result was not applied.');
        live.current.store.change(w=>{
          if(reply.kind==='mechanics')w.mechanics_runs=[...w.mechanics_runs,keepMechanicsDecisions(reply.run,w.mechanics_runs)].slice(-MAX_MECHANICS_HISTORY);
          else w.chapter_summaries=[...w.chapter_summaries,reply.summary].slice(-MAX_SYNTHESIS_HISTORY);
        });
        if(!await live.current.store.flush())throw new Error('The result is visible locally but could not be saved. Retry workspace saving.');
        if(!valid())return;owner.status=reply.kind==='mechanics'?`${reply.run.issues.length} proposed correction(s), not automatic changes.`:'Chapter synopsis saved with its source revisions.';
      }catch(e){if(valid()&&!controller.signal.aborted){owner.error=message(e);owner.status='Stopped on this scope; no automatic retry.';}}
      finally{if(valid()&&owner.abort===controller){owner.running=null;owner.abort=null;notify();}}
    }
  },[owner,notify]);
  const request=useCallback((task:WritingTask,targets:string[],automatic=false)=>{
    const state=live.current.state;if(!state||!owner.active)return;
    if(targets.length>100){owner.error='Select at most 100 scopes per batch.';notify();return;}
    for(const target of [...new Set(targets)]){
      const attemptKey=JSON.stringify([task,target,keyFor(state,task,target)]);
      if(automatic&&owner.attempted.has(attemptKey))continue;
      if(automatic)owner.attempted.add(attemptKey);
      try{captureWritingContext(state,live.current.store.revision,task,target);}catch(e){owner.error=message(e);notify();continue;}
      const key=keyFor(state,task,target),identity=JSON.stringify([task,target,key]);

      if(owner.queue.some(x=>x.task===task&&x.target===target&&x.key===key)||(owner.running?.task===task&&owner.running.target===target&&owner.running.key===key))continue;
      owner.attempted.add(identity);if(owner.attempted.size>2000)owner.attempted.delete(owner.attempted.values().next().value!);
      owner.queue.push({task,target,key,automatic});owner.last.set(`${task}:${target}`,Date.now());
    }
    notify();void drain();
  },[owner,notify,drain]);
  const authorize=useCallback(async(task:WritingTask,mode:ToolPermission)=>{
    const x=live.current,c=x.connection,client=x.client();if(!client||!c)throw new Error('Connect a native provider first.');
    cancel();const generation=owner.generation;
    await client.authorizeTools(c,task,mode);if(!owner.active||current.current!==owner||owner.generation!==generation)return;
    owner.permissions={...owner.permissions,[task]:mode};owner.error=null;owner.status=mode==='background'?'Automatic saved-source assistance enabled; missing chapter documentation is included.':mode==='requested'?'Enabled for explicit requests only.':'Permission revoked.';
    // Seed the baseline on authorization; opening old work never sends backlog.
    if(x.state){for(const s of x.state.scenes)owner.seen.set(`mechanics:${s.scene_id}`,keyFor(x.state,'mechanics',s.scene_id));for(const ch of x.state.chapters)owner.seen.set(`chapter_summary:${ch.chapter_id}`,keyFor(x.state,'chapter_summary',ch.chapter_id));}
    notify();
  },[owner,notify,cancel]);
  useEffect(()=>{if(!input.blocked)void drain();},[input.blocked,drain]);
  useEffect(()=>{
    if(input.blocked||!input.state||!owner.active||owner.permissions.chapter_summary!=='background')return;
    const state=input.state;
    const missing=state.chapters.filter(c=>!c.deleted&&!owner.initialSummaries.has(c.chapter_id)&&state.scenes.some(s=>s.chapter_id===c.chapter_id&&!s.deleted&&s.revision>0&&s.plain_text?.trim())&&
      !input.store.document.chapter_summaries.some(r=>r.chapter_id===c.chapter_id&&JSON.stringify(r.members)===JSON.stringify(chapterMembers(state,c.chapter_id)))).map(c=>c.chapter_id);
    for(const id of missing.slice(0,100))owner.initialSummaries.add(id);
    if(missing.length)request('chapter_summary',missing.slice(0,100),true);
  },[input.state,input.blocked,input.store.document.chapter_summaries,owner,owner.permissions.chapter_summary,request]);
  useEffect(()=>{
    const state=input.state;if(!state||!owner.active)return;
    const tasks:Array<[WritingTask,string]>=[];
    for(const s of state.scenes.filter(s=>!s.deleted))tasks.push(['mechanics',s.scene_id]);
    for(const c of state.chapters.filter(c=>!c.deleted))tasks.push(['chapter_summary',c.chapter_id]);
    for(const [task,target] of tasks){
      const name=`${task}:${target}`,key=keyFor(state,task,target),previous=owner.seen.get(name);
      if(previous===undefined){owner.seen.set(name,key);continue;}
      if(previous===key)continue;
      const old=owner.timers.get(name);if(old)clearTimeout(old);
      if(owner.running?.task===task&&owner.running.target===target&&owner.running.key!==key)owner.abort?.abort();
      // A structural/save transition must not consume a change before it can be scheduled.
      if(input.blocked)continue;
      owner.seen.set(name,key);
      if(owner.permissions[task]!=='background'||(task==='mechanics'&&target!==input.currentSceneId))continue;
      const quiet=task==='mechanics'?4000:15000,cooldown=task==='mechanics'?15000:60000;
      const delay=Math.max(quiet,(owner.last.get(name)??0)+cooldown-Date.now());
      owner.timers.set(name,setTimeout(()=>{owner.timers.delete(name);if(owner.active&&!live.current.blocked&&owner.permissions[task]==='background'&&(task!=='mechanics'||live.current.currentSceneId===target))request(task,[target],true);},delay));
    }
  },[input.state,input.currentSceneId,input.blocked,owner,request]);
  return {permissions:owner.permissions,busy:!!owner.running,queued:owner.queue.length,status:owner.status,error:owner.error,authorize,request,cancel,revoke};
}
