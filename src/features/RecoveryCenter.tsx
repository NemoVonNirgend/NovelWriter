import { useState } from 'react';
import type { RecoveryDraft } from '../domain/recovery';
import { recoveryKey } from '../domain/recovery';
import { parseDoc, plainTextFromDoc } from '../domain/editorProjection';
import type { ProjectState } from '../domain/types';
import { confirmDialog } from '../services/uiDialogs';
export function RecoveryCenter({state,records,native,onClose,onRestore,onDiscard}:{state:ProjectState;records:RecoveryDraft[];native:boolean;onClose:()=>void;onRestore:(r:RecoveryDraft)=>Promise<void>;onDiscard:(r:RecoveryDraft)=>Promise<void>}){
  const [working,setWorking]=useState(false),[error,setError]=useState('');
  const run=async(action:()=>Promise<void>)=>{setWorking(true);setError('');try{await action();}catch(e){setError(e instanceof Error?e.message:String(e));}finally{setWorking(false);}};
  const exportRecord=(r:RecoveryDraft)=>{const url=URL.createObjectURL(new Blob([r.payload_json??''],{type:'application/json'}));const a=document.createElement('a');a.href=url;a.download=`recovered-${r.kind}-${r.updated_at}.json`;a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);};
  return <div className="overlay"><section className="overlay-card recovery-center" role="dialog" aria-modal="true" aria-label="Recover unsaved writing"><header className="overlay-header"><h2>Recover unsaved writing</h2><button disabled={working} onClick={onClose}>Return to writing</button></header>
    <p>{native?'These local journal versions survived outside the normal save history.':'Browser recovery is a non-durable demonstration and does not survive a refresh.'} Nothing is applied automatically. A prose recovery creates a new chapter/scene copy with fresh identities; your saved scene stays untouched.</p>
    <p className="muted">Recovery contains the last journal write that completed, not necessarily the final keystroke before a crash. Copies already equal to saved content may appear after an interrupted acknowledgement.</p>
    {!records.length&&<p>No recoverable drafts from the opened project session were found.</p>}
    {records.map(r=>{const scene=state.scenes.find(s=>s.scene_id===r.target_id);let text=r.payload_json??'';if(r.kind==='scene'){const doc=parseDoc(r.payload_json);if(doc)text=plainTextFromDoc(doc);}
      return <article className="finding-card" key={recoveryKey(r)}><h3>{r.kind==='workspace'?'Author planning notes':scene?.title??'Recovered scene'}</h3><p>Journaled {new Date(r.updated_at).toLocaleString()} · based on revision {r.base_revision}{scene?` · saved scene revision ${scene.revision}`:''}</p>
      <details><summary>Recovered text</summary><pre className="recovery-text">{text}</pre></details>
      {r.kind==='scene'&&scene&&<details><summary>Currently saved text (unchanged by recovery)</summary><pre className="recovery-text">{scene.plain_text??''}</pre></details>}
      <div className="button-row"><button disabled={working} onClick={()=>void run(()=>onRestore(r))}>{r.kind==='scene'?'Restore as a new scene copy':'Restore planning notes'}</button><button onClick={()=>exportRecord(r)}>Export recovered JSON</button><button disabled={working} onClick={()=>void confirmDialog('Permanently discard this journal version? Saved manuscript text is unaffected.').then(ok=>{if(ok)void run(()=>onDiscard(r));})}>Discard this version</button></div></article>;
    })}{error&&<p role="alert">{error}</p>}
  </section></div>;
}
