import {useEffect,useRef,useState} from 'react';
import type {ChapterBoundaryIntent} from '../services/chapterBoundary';
import type {SceneSnapshot} from '../domain/types';
import {blocksFromDoc} from '../domain/editorProjection';
import type {ChapterOperationSummary} from '../domain/chapterBoundary';

export function ChapterBoundaryDialog({intent,busy,onConfirm,onClose,error}:{intent:ChapterBoundaryIntent;busy:boolean;error:string|null;onConfirm:()=>void;onClose:()=>void}){
  const ref=useRef<HTMLDialogElement>(null);const close=useRef(onClose);close.current=onClose;
  useEffect(()=>{const previous=document.activeElement as HTMLElement|null;const dialog=ref.current;dialog?.showModal();return()=>{dialog?.close();if(previous?.isConnected)previous.focus();};},[]);
  const p=intent.preview;
  return <dialog ref={ref} className="chapter-dialog" aria-labelledby="chapter-boundary-title" onCancel={e=>{e.preventDefault();if(!busy)close.current();}}>
    <h2 id="chapter-boundary-title">{p.mode==='retitle'?'Use this chapter title?':'Start a chapter here?'}</h2>
    <blockquote>{p.title}</blockquote>
    <p>{p.mode==='retitle'?'This heading is at the start of the chapter. It will become this chapter’s title without creating an empty chapter before it.':p.mode==='split_scene'?'The text before this heading stays in the current scene. The text after it starts the new chapter in a new scene.':'This scene starts the new chapter. Its existing scene identity is kept.'}</p>
    {p.following_scene_ids.length>0&&<p>{p.mode==='retitle'?'The following scenes stay in this chapter:':'These following scenes in the current chapter also move into the new chapter, in their existing order:'} {p.following_scene_titles.join(' · ')}.</p>}
    <p>The heading becomes chapter metadata and is removed from the body, so exports show it once. Other paragraphs and their formatting stay unchanged.{p.heading_has_marks?' The title uses the export’s chapter-title style rather than this line’s inline emphasis.':''}</p>
    {p.will_create_empty_paragraph&&<p>An empty paragraph will be added so you can begin writing. No words are generated.</p>}
    <p className="muted">The original scene is kept as a snapshot. Use Chapter boundary history to undo the structural change, provided its affected writing and structure have not changed. Ordinary text Undo does not undo chapter structure.</p>
    {error&&<p role="alert">{error}</p>}
    <div className="button-row"><button type="button" autoFocus disabled={busy} onClick={onClose}>Keep as ordinary heading</button><button type="button" className="primary" disabled={busy} onClick={onConfirm}>{busy?'Applying chapter boundary…':p.mode==='retitle'?'Use as chapter title':'Create chapter boundary'}</button></div>
  </dialog>;
}
export function ChapterBoundaryHistory({items,busy,onUndo,onOriginal,onRefresh,error}:{items:ChapterOperationSummary[];busy:boolean;onUndo:(op:ChapterOperationSummary)=>Promise<void>;onOriginal:(op:ChapterOperationSummary)=>Promise<void>;onRefresh:()=>void;error:string|null}){
  const[confirm,setConfirm]=useState<string|null>(null);
  // Nothing to show or undo: no strip under the page.
  if(!items.length&&!error)return null;
  return <details className="chapter-history"><summary>Chapter boundary history ({items.length})</summary>
    <p className="muted">Undoing a chapter boundary is separate from the ordinary Undo. This history stays with the book file and its backups; a full export does not carry it.</p>
    <button type="button" disabled={busy} onClick={onRefresh}>Refresh boundary history</button>{error&&<p role="alert">{error}</p>}
    {!items.length&&<p>No heading-to-chapter actions have been recorded.</p>}
    <ul>{items.map(op=><li key={op.operation_id}><strong>{op.title}</strong> <span>{op.state==='undone'?'Undone':op.mode==='retitle'?'Title promoted':'Chapter boundary created'}</span>
      {op.undo_blocked_reason&&<p className="muted">{op.undo_blocked_reason}</p>}
      <div className="button-row"><button type="button" disabled={busy} onClick={()=>void onOriginal(op)}>Read original scene snapshot</button>
      {op.state==='applied'&&<button type="button" disabled={busy||!op.can_undo} onClick={()=>setConfirm(op.operation_id)}>Undo this chapter boundary</button>}</div>
      {confirm===op.operation_id&&<div role="group" aria-label="Confirm structural undo"><p>Restore the original heading, scene membership and chapter order? Newer changes to an affected scene will block undo rather than being replaced.</p>
        <button type="button" disabled={busy} onClick={()=>{setConfirm(null);void onUndo(op);}}>Confirm structural undo</button><button type="button" disabled={busy} onClick={()=>setConfirm(null)}>Keep boundary</button></div>}
    </li>)}</ul>
  </details>;
}

export function ChapterBoundarySnapshot({snapshot,onClose}:{snapshot:SceneSnapshot;onClose:()=>void}){
  const ref=useRef<HTMLDialogElement>(null);
  useEffect(()=>{const previous=document.activeElement as HTMLElement|null,dialog=ref.current;dialog?.showModal();return()=>{dialog?.close();if(previous?.isConnected)previous.focus();};},[]);
  const download=()=>{const url=URL.createObjectURL(new Blob([snapshot.head_json],{type:'application/json'}));const a=document.createElement('a');a.href=url;a.download=`original-chapter-source-r${snapshot.revision}.json`;a.click();setTimeout(()=>URL.revokeObjectURL(url),0);};
  return <dialog ref={ref} className="chapter-dialog" aria-labelledby="chapter-snapshot-title" onCancel={e=>{e.preventDefault();onClose();}}>
    <h2 id="chapter-snapshot-title">Original scene snapshot, revision {snapshot.revision}</h2>
    <p>This is the immutable pre-change scene, not the current manuscript. Reading or downloading it never replaces newer writing. The JSON copy retains original formatting and IDs; do not insert it as a second live scene without fresh IDs.</p>
    <div aria-label="Original scene text">{blocksFromDoc(JSON.parse(snapshot.head_json)).map(b=><p key={b.uid} style={{whiteSpace:'pre-wrap'}}>{b.text||'〈empty paragraph〉'}</p>)}</div>
    <div className="button-row"><button type="button" onClick={download}>Download original scene JSON</button><button type="button" autoFocus onClick={onClose}>Return to writing</button></div>
  </dialog>;
}
