import { useState } from 'react';
import type { ProjectState, EvidenceAnchor } from '../../domain/types';
import type { AuthorWorkspace } from '../../domain/workspace';
import { mechanicsCurrent, synthesisCurrent } from '../../domain/writingTools';
import type { MechanicsRun, WritingTask, ToolPermission } from '../../domain/writingTools';
import type { useWritingTools } from '../../services/useWritingTools';
import { confirmDialog } from '../../services/uiDialogs';
export type WritingToolsController=ReturnType<typeof useWritingTools>;
interface Shared {state:ProjectState;document:AuthorWorkspace;tools:WritingToolsController;connected:boolean;onConfigure:()=>void;onSource:(a:EvidenceAnchor)=>void}
export function ToolPermissionControl({task,tools,connected,onConfigure}:{task:WritingTask;tools:WritingToolsController;connected:boolean;onConfigure:()=>void}){
  const [error,setError]=useState<string|null>(null),[busy,setBusy]=useState(false);
  const permission=tools.permissions[task],label=task==='mechanics'?'Line editing':'Chapter synthesis';
  const authorize=async(mode:ToolPermission)=>{
    const details=task==='mechanics'?'the complete saved active scene, saved editorial preferences, and its dismissed corrections':'all saved scenes of a changed chapter and saved editorial preferences';
    if(mode!=='off'&&!(await confirmDialog(`${label}: allow ${mode==='background'?'automatic requests after subsequent saved changes':'only explicit requests'} in this open project? Requests send ${details} to the configured provider. Existing material is not scanned automatically on activation. Account charges apply; no prose changes are automatic.`)))return;
    setBusy(true);setError(null);try{await tools.authorize(task,mode);}catch(e){setError(e instanceof Error?e.message:'Permission could not be changed.');}finally{setBusy(false);}
  };
  return <section className="tool-permission"><h4>{label}: {permission}</h4>{!connected?<button type="button" onClick={onConfigure}>Configure native assistance</button>:<div className="button-row"><button type="button" disabled={busy||permission==='requested'} onClick={()=>void authorize('requested')}>Requested only</button><button type="button" disabled={busy||permission==='background'} onClick={()=>void authorize('background')}>{task==='mechanics'?'Enable continuous review':'Enable automatic summaries'}</button><button type="button" disabled={busy||permission==='off'} onClick={()=>void authorize('off')}>Off</button></div>}
    <p className="muted">{task==='mechanics'?'Continuous review waits for saved changes in the active scene, then offers corrections. It does not edit while you type.':'Automatic synthesis waits for changes to a saved chapter to settle. Adding, removing or revising a scene makes older summaries historical.'} Permission resets on close, pause, disconnect or provider change.</p>{error&&<p role="alert">{error}</p>}
  </section>;
}
export function WritingToolsPanel(props:Shared&{currentSceneId:string|null;change:(edit:(w:AuthorWorkspace)=>void)=>void;onApply:(run:MechanicsRun,ids:string[])=>void;onOpenScene:(sid:string)=>void}){
  const {state,document:w,tools}=props;
  const [selected,setSelected]=useState<string[]>(props.currentSceneId?[props.currentSceneId]:[]),[checked,setChecked]=useState<string[]>([]),[history,setHistory]=useState(false);
  const scenes=state.scenes.filter(s=>!s.deleted&&s.revision>0);
  const runs=[...w.mechanics_runs].reverse().filter((r,i,all)=>history||all.findIndex(x=>x.scene_id===r.scene_id)===i);
  const decision=(run:MechanicsRun,id:string,status:'pending'|'dismissed')=>props.change(d=>{const i=d.mechanics_runs.find(r=>r.id===run.id)?.issues.find(i=>i.id===id);if(i)i.status=status;});
  return <section className="writing-tools-panel" aria-label="Mechanics review queue"><p className="muted">Typos, grammar and punctuation — your voice and deliberate fragments are left alone. Nothing changes until you accept it.</p>
    {tools.permissions.mechanics==='off'&&<p className="muted">Turn the assistant on for this book to check scenes. <button type="button" className="link-button" onClick={props.onConfigure}>Settings</button></p>}
    <details><summary>Check several scenes</summary><p className="muted">Each scene is read as last saved.</p><div className="scope-picker">{scenes.map(s=><label key={s.scene_id}><input type="checkbox" checked={selected.includes(s.scene_id)} onChange={e=>setSelected(ids=>e.target.checked?[...ids,s.scene_id]:ids.filter(x=>x!==s.scene_id))}/>{s.title} · r{s.revision}</label>)}</div><button type="button" disabled={!selected.length||tools.permissions.mechanics==='off'} onClick={()=>void confirmDialog(`Send these ${selected.filter(id=>scenes.some(s=>s.scene_id===id)).length} saved scenes in separate, serial mechanics requests, with saved editorial preferences and related dismissed corrections? Unsaved draft text is not included.`).then(ok=>{if(ok)tools.request('mechanics',selected.filter(id=>scenes.some(s=>s.scene_id===id)));})}>Review selected saved scenes ({selected.length})</button></details>
    <button type="button" disabled={!props.currentSceneId||tools.permissions.mechanics==='off'} onClick={()=>props.currentSceneId&&tools.request('mechanics',[props.currentSceneId])}>Check this scene</button>
    <p role="status" className="muted small">{tools.busy?'Checking…':''}{tools.queued>0?` ${tools.queued} more waiting.`:''}</p>{tools.busy&&<button type="button" onClick={tools.cancel}>Cancel active request and batch</button>}{tools.error&&<p className="error-text" role="alert">{tools.error}</p>}

    {!runs.length&&<p className="muted">No suggestions yet.</p>}
    {w.mechanics_runs.length>runs.length||history?<button type="button" className="quiet" onClick={()=>setHistory(v=>!v)}>{history?'Hide earlier checks':'Show earlier checks'}</button>:null}
    {runs.map(run=>{const current=mechanicsCurrent(run,state),active=current&&props.currentSceneId===run.scene_id;const chosen=run.issues.filter(i=>checked.includes(i.id)&&i.status==='pending').map(i=>i.id);
      return <article className="story-card mechanics-run" key={run.id}><h3>{state.scenes.find(s=>s.scene_id===run.scene_id)?.title??'Removed scene'}</h3>{!current&&<p className="muted">This scene has changed since it was checked.</p>}<p>{run.assessment}</p>{!run.issues.length&&<p className="muted">Nothing to fix here.</p>}
        {!active&&current&&<button type="button" onClick={()=>props.onOpenScene(run.scene_id)}>Open the scene to apply</button>}
        {run.issues.map(issue=><div className="mechanics-issue" key={issue.id}><label><input type="checkbox" disabled={!active||issue.status!=='pending'} checked={checked.includes(issue.id)} onChange={e=>setChecked(old=>e.target.checked?[...old,issue.id]:old.filter(x=>x!==issue.id))}/>{issue.category} · {issue.status==='applied'?'applied to draft':issue.status}</label>
          <p><del>{issue.source.exact_quote}</del> → <ins>{issue.replacement||'(delete)'}</ins></p><p>{issue.explanation}</p><div className="button-row"><button type="button" onClick={()=>props.onSource(issue.source)}>Inspect exact source</button>{issue.status==='pending'&&<><button type="button" disabled={!active} onClick={()=>props.onApply(run,[issue.id])}>Accept correction</button><button type="button" onClick={()=>decision(run,issue.id,'dismissed')}>Keep original</button></>}{issue.status==='dismissed'&&<button type="button" onClick={()=>decision(run,issue.id,'pending')}>Reopen proposal</button>}</div></div>)}
        {!!chosen.length&&<button type="button" disabled={!active} onClick={()=>props.onApply(run,chosen)}>Accept {chosen.length} selected correction(s) as one undoable change</button>}
        {current&&<p className="muted">Any unsaved draft change blocks acceptance. Overlapping corrections must be resolved individually. Undo in the manuscript reverses an accepted edit.</p>}
      </article>;
    })}
  </section>;
}
export function ChapterSummaryCard(props:Shared&{chapterId:string}){
  const history=props.document.chapter_summaries.filter(r=>r.chapter_id===props.chapterId).slice().reverse(),latest=history[0];
  const [showHistory,setShowHistory]=useState(false);
  const allowed=props.tools.permissions.chapter_summary!=='off';
  const current=latest?synthesisCurrent(latest,props.state):false;
  return <section className="chapter-synthesis">
    {!latest&&<p className="muted">{allowed?'No synopsis yet — one appears after you save changes here.':'Chapter synopses appear here when the assistant is on for this book.'}</p>}
    {(showHistory?history:history.slice(0,1)).map((run,index)=><article key={run.id} className={index>0?'earlier':''}>
      {index>0&&<p className="muted">Earlier version · {new Date(run.created_at).toLocaleDateString()}</p>}
      <p className="chapter-synopsis-text">{run.synopsis}</p>
      {(['developments','open_questions'] as const).map(key=>run[key].length>0&&<div key={key} className="synopsis-points"><h5>{key==='developments'?'What changes':'Still open'}</h5><ul>{run[key].map((point,i)=><li key={i}>{point.text} {point.sources.map((a,n)=><button type="button" className="link-button source-ref" key={a.anchor_id} title={a.exact_quote} onClick={()=>props.onSource(a)}>[{n+1}]</button>)}</li>)}</ul></div>)}
    </article>)}
    <div className="button-row">
      {latest&&!current&&<span className="tag stale">out of date</span>}
      {allowed&&<button type="button" className="quiet" disabled={props.tools.busy} onClick={()=>props.tools.request('chapter_summary',[props.chapterId],false)}>{latest?'Refresh synopsis':'Write a synopsis now'}</button>}
      {history.length>1&&<button type="button" className="quiet" onClick={()=>setShowHistory(v=>!v)}>{showHistory?'Hide earlier versions':`Earlier versions (${history.length-1})`}</button>}
    </div>
  </section>;
}
