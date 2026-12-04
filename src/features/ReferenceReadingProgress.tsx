import { useEffect, useRef, useState } from 'react';
import type { WelcomeReadProgress } from '../services/welcomeReferences';
import {ReasoningView} from './assistant/ReasoningView';
import type {ReasoningTrace} from '../services/reasoningTrace';

const duration=(ms:number)=>{const seconds=Math.max(0,Math.floor(ms/1000));return `${Math.floor(seconds/60)}:${String(seconds%60).padStart(2,'0')}`;};
export function ReferenceReadingProgress({progress,startedAt,active,onStop,reasoning}:{progress:WelcomeReadProgress;startedAt:number;active:boolean;onStop:()=>void;reasoning?:ReasoningTrace}){
  const panel=useRef<HTMLElement|null>(null);
  useEffect(()=>{if(active)panel.current?.scrollIntoView({block:'nearest'});},[active]);
  const [now,setNow]=useState(Date.now),[lastActivity,setLastActivity]=useState(Date.now);
  useEffect(()=>{setLastActivity(Date.now());},[progress]);
  useEffect(()=>{setNow(Date.now());if(!active)return;const timer=setInterval(()=>setNow(Date.now()),1000);return()=>clearInterval(timer);},[active]);
  const quiet=Math.max(0,Math.floor((now-lastActivity)/1000));
  const waiting=['waiting','thinking','receiving','conversation'].includes(progress.phase);
  const slow=active&&waiting&&quiet>=30;
  const live=active&&quiet<5&&(progress.streamUpdates??0)>0&&['thinking','receiving'].includes(progress.phase);
  const requestElapsed=progress.requestElapsedMs===undefined?undefined:progress.requestElapsedMs+Math.max(0,now-lastActivity);
  const longThinking=active&&progress.phase==='thinking'&&(requestElapsed??now-startedAt)>=120000&&(progress.receivedChars??0)===0;
  const reasoningCount=progress.reasoningChars??0,updates=progress.streamUpdates??0;
  return <section ref={panel} className="reference-reading" aria-label="Document reading progress">
    <div className="reference-reading-heading"><h3>{active?progress.completed===progress.total&&progress.total>0?'Starting your conversation':'Reading story documents':'Reading paused'}</h3><span className="reference-reading-timer" aria-live="off">{duration(now-startedAt)} elapsed</span></div>
    <p className="reference-reading-activity" role="status">{active?progress.message:'Your saved documents are ready to retry.'}</p>
    {progress.documents.length>0&&<p className="reference-reading-files">{progress.documents.join(' · ')}</p>}
    {progress.fullContext&&<div className="reference-reading-tool-counts" aria-live="polite"><strong>{progress.notesSaved??0} notebook updates saved</strong><span>{progress.toolsSucceeded??0} tools completed · {progress.toolsFailed??0} tool errors returned for correction</span><span>Full document context · {(progress.sourceUnits??0).toLocaleString()} characters</span></div>}
    {!progress.fullContext&&progress.total>0&&<>
      <progress max={progress.total} value={progress.completed} aria-label="Document sections saved"/>
      <div className="reference-reading-counts"><span>{progress.completed} of {progress.total} sections read and saved</span>{active&&progress.completed<progress.total&&<span>Reading {progress.sectionStart===progress.sectionEnd?`section ${progress.sectionStart}`:`sections ${progress.sectionStart}–${progress.sectionEnd}`}</span>}</div>
    </>}
    {!!progress.recentErrors?.length&&<details className="reading-tool-errors"><summary>Recent tool errors ({progress.recentErrors.length})</summary><ul tabIndex={0}>{progress.recentErrors.map((message,i)=><li key={i}>{message}</li>)}</ul></details>}
    {active&&progress.correction>0&&<p className="small">Correcting a quotation that did not match the source · attempt {progress.correction} of 2</p>}
    {active&&<>
      <div className="reference-reading-stream" aria-live="off">
        <span className={live?'stream-live':'muted'}>{live&&<i key={updates} aria-hidden="true"/>}{live?progress.phase==='thinking'?'Reasoning stream active':'Response stream active':['tool','saving','checking'].includes(progress.phase)?'Running a notebook tool':updates>0?'Waiting for the next model update':'Waiting for model data'}</span>
        <span>{requestElapsed!==undefined?`Current response ${duration(requestElapsed)} · `:''}{quiet<2?'Update just now':`Last update ${quiet}s ago`}</span>
      </div>
      <div className="reference-reading-counts" aria-live="off">
        <span>{reasoningCount.toLocaleString()} reasoning characters · {(progress.receivedChars??0).toLocaleString()} response characters</span>
        <span>{updates.toLocaleString()} stream updates received</span>
      </div>
      <p className="reference-reading-explanation">{progress.fullContext?'Each successful notebook tool is saved immediately. Failed calls return an error to the model for correction.':'Sections advance after the model finishes its response and the notes are checked and saved.'}</p>
    </>}
    {longThinking&&!slow&&<p className="reference-reading-slow" role="status">{live?'Reasoning is still arriving. ':''}The model has not returned story notes for this response yet. You can keep waiting, or stop and retry.</p>}
    {slow&&<p className="reference-reading-slow" role="status">No new model activity for at least 30 seconds. The request is still open; you can keep waiting, or stop and retry. Saved sections will be kept.</p>}
    <ReasoningView trace={reasoning} active={active}/>
    {active&&<button type="button" className="quiet" onClick={onStop}>Stop reading</button>}
  </section>;
}
