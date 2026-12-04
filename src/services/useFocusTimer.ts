import { useCallback,useEffect,useMemo,useRef,useState } from 'react';
import type { Repository } from '../adapters/repository';
import type { FocusInterval } from '../domain/progress';
/** Explicit local focus timer. Never guesses time from word counts. */
export function useFocusTimer(repo:Repository,instance:number){
  const [,render]=useState(0);const owner=useMemo(()=>({repo:repo.forSession(),active:false,running:false,id:'',wall:0,mono:0,lastInput:0,seconds:0,error:null as string|null,pending:[] as FocusInterval[],draining:null as Promise<void>|null}),[repo,instance]);
  const current=useRef(owner);current.current=owner;
  const notify=()=>{if(owner.active&&current.current===owner)render(n=>n+1);};
  const drain=useCallback(async()=>{
    if(owner.draining)return owner.draining;
    const task=async()=>{while(owner.pending.length){const interval=owner.pending[0];try{await owner.repo.recordFocusInterval(interval);owner.pending.shift();owner.error=null;}catch(e){owner.error=e instanceof Error?e.message:'Focus time could not be saved.';owner.running=false;break;}}};
    owner.draining=task();try{await owner.draining;}finally{owner.draining=null;if(owner.active&&current.current===owner)render(n=>n+1);}
  },[owner]);
  const checkpoint=useCallback(()=>{
    if(!owner.running)return;const now=Date.now(),mono=performance.now(),elapsed=mono-owner.mono;const end=Math.min(now,Math.floor(now-Math.max(0,mono-(owner.lastInput+120000))));
    if(elapsed>60000||elapsed<0||Math.abs(now-owner.wall-elapsed)>2500){owner.running=false;owner.error='Timer paused after a clock change or long suspension; uncertain time was not counted.';return;}
    if(end>owner.wall){owner.pending.push({id:crypto.randomUUID(),session_id:owner.id,started_at:owner.wall,ended_at:end});owner.seconds+=(end-owner.wall)/1000;owner.wall=end;owner.mono=mono;void drain();}
  },[owner,drain]);
  const stop=useCallback(async()=>{checkpoint();owner.running=false;await drain();if(owner.active&&current.current===owner)render(n=>n+1);},[owner,checkpoint,drain]);
  const start=()=>{if(!owner.active||instance===0||owner.running||owner.pending.length)return;owner.id=crypto.randomUUID();owner.wall=Date.now();owner.mono=performance.now();owner.lastInput=performance.now();owner.running=true;owner.error=null;notify();};
  useEffect(()=>{
    owner.active=instance>0;
    const input=()=>{owner.lastInput=performance.now();};
    const pause=()=>{if(owner.running)void stop();};
    const visibility=()=>{if(document.hidden)pause();};
    const timer=setInterval(()=>{if(!owner.running)return;if(document.hidden||!document.hasFocus()||performance.now()-owner.lastInput>120000){void stop();return;}checkpoint();render(n=>n+1);},15000);
    document.addEventListener('keydown',input);document.addEventListener('pointerdown',input);document.addEventListener('visibilitychange',visibility);window.addEventListener('blur',pause);
    return()=>{clearInterval(timer);document.removeEventListener('keydown',input);document.removeEventListener('pointerdown',input);document.removeEventListener('visibilitychange',visibility);window.removeEventListener('blur',pause);checkpoint();owner.running=false;owner.active=false;};
  },[owner,instance,checkpoint,stop]);
  return {running:owner.running,seconds:Math.floor(owner.seconds),error:owner.error,pending:owner.pending.length,start,stop,retry:drain};
}
