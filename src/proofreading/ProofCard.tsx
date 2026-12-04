import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { Editor } from '@tiptap/react';
import { closeHistory } from '@tiptap/pm/history';
import type { PlacedIssue } from './extension';
import type { Speller } from './spelling';
import type { ProofPreferenceAction } from '../domain/proofPreferences';
import { correctionStillCurrent } from '../domain/annotations';

const KIND={spelling:'Spelling',grammar:'Possible mechanics issue',unusual:'Reader-perception advisory',ai:'Proofreader comment',editorial:'Story comment'} as const;
interface Props {
  editor:Editor;issue:PlacedIssue;speller:Speller|null;onClose:()=>void;onIgnore:()=>void;onAddWord:(word:string)=>void;
  onBookChoice?:(action:ProofPreferenceAction)=>Promise<void>;
  onNavigate?:(direction:1|-1)=>void;
  onAiDecision?:(run:string,issue:string,decision:'applied'|'dismissed')=>void;
  /** Runs the same full source/version guard as the Line edits workspace. */
  onAcceptAi?:(run:string,issue:string)=>boolean;
  onEditorialDecision?:(finding:string,decision:'acknowledged'|'dismissed')=>void;
}
/** Reading a comment cannot edit prose. Only a guarded, author-clicked Apply can. */
export function ProofCard({editor,issue,speller,onClose,onIgnore,onAddWord,onBookChoice,onNavigate,onAiDecision,onAcceptAi,onEditorialDecision}:Props){
  const ref=useRef<HTMLDivElement|null>(null);
  const [place,setPlace]=useState<{top:number;left:number}|null>(null);
  const [saving,setSaving]=useState(false);
  const mounted=useRef(true);
  useEffect(()=>{mounted.current=true;return()=>{mounted.current=false;};},[]);
  const [error,setError]=useState<string|null>(null);
  const [suggestions,setSuggestions]=useState<string[]|null>(issue.kind==='spelling'?null:issue.fixes??[]);
  const valid=()=>{
    if(editor.isDestroyed||!editor.isEditable||editor.view.composing)return false;
    try{return correctionStillCurrent(issue.documentJson,editor.getJSON(),issue.original,editor.state.doc.textBetween(issue.pos,issue.end,'','\n'));}catch{return false;}
  };
  useLayoutEffect(()=>{
    const pane=editor.view.dom.closest('.editor-pane') as HTMLElement|null;if(!pane)return;
    try{const at=editor.view.coordsAtPos(issue.pos),box=pane.getBoundingClientRect();setPlace({top:at.bottom-box.top+6,left:Math.max(8,Math.min(box.width-316,at.left-box.left))});}catch{onClose();}
  },[editor,issue,onClose]);
  useEffect(()=>{
    const invalidate=()=>onClose();editor.on('update',invalidate);editor.on('destroy',invalidate);
    return()=>{editor.off('update',invalidate);editor.off('destroy',invalidate);};
  },[editor,onClose]);
  useEffect(()=>{
    if(issue.kind!=='spelling'||!issue.word||!speller)return;
    const id=setTimeout(()=>setSuggestions(speller.suggest(issue.word!)),0);return()=>clearTimeout(id);
  },[issue,speller]);
  useEffect(()=>{
    const key=(e:KeyboardEvent)=>{if(e.key==='Escape'){e.preventDefault();onClose();
      // Return the author to the flagged word, not to the top of the document
      // (plain focus() would reset the caret to the doc start).
      if(!editor.isDestroyed)editor.chain().focus().setTextSelection(issue.pos).run();}};
    const away=(e:MouseEvent)=>{if(ref.current&&!ref.current.contains(e.target as Node)&&!(e.target as HTMLElement).closest?.('.tiptap'))onClose();};
    document.addEventListener('keydown',key);document.addEventListener('mousedown',away);
    return()=>{document.removeEventListener('keydown',key);document.removeEventListener('mousedown',away);};
  },[onClose,editor,issue]);
  useEffect(()=>{if(!place)return;
    // The browser dispatches selectionchange (and ProseMirror's selection
    // sync) as a queued task AFTER the click. Taking focus within the same
    // tick makes ProseMirror ignore that sync and leaves its selection state
    // at the document start, so later position-dependent commands (scene
    // split, revision capture) act on the wrong place. Let the caret settle
    // first; keyboard accessibility is unchanged, one macrotask later.
    const timer=setTimeout(()=>ref.current?.focus({preventScroll:true}),0);
    return()=>clearTimeout(timer);},[place]);
  const choose=async(action:ProofPreferenceAction)=>{
    if(!editor.isEditable){setError('A writing transition is in progress. Try the preference afterward.');return;}
    setError(null);setSaving(true);try{if(!onBookChoice)throw new Error('Book preference storage is unavailable.');await onBookChoice(action);if(mounted.current)onClose();}
    catch(e){if(mounted.current)setError(e instanceof Error?e.message:String(e));}finally{if(mounted.current)setSaving(false);}
  };
  const replace=(text:string)=>{
    if(!valid()){setError('The passage changed. Close this comment and review the current text. Nothing was applied.');return;}
    if(issue.editorial)return; // Accepting a concern is never a prose command.
    if(issue.ai){
      if(!onAcceptAi?.(issue.ai.run,issue.ai.issue)){setError('This saved correction is no longer applicable. Nothing was changed.');return;}
    }else{
      if(/[\r\n]/.test(text)){setError('This local correction cannot restructure a paragraph.');return;}
      const tr=closeHistory(editor.state.tr).insertText(text,issue.pos,issue.end).scrollIntoView();
      editor.view.dispatch(tr);
      editor.view.dispatch(closeHistory(editor.state.tr));
    }
    onClose();editor.commands.focus();
  };
  if(!place)return null;
  return <div ref={ref} className="proof-card" role="dialog" tabIndex={-1} aria-modal="false" aria-label={`${KIND[issue.kind]}: ${issue.original}`} style={place}>
    <div className="button-row"><button type="button" onClick={()=>{onClose();if(!editor.isDestroyed)editor.commands.focus();}} aria-label="Close proofreading comment">Close</button>{onNavigate&&<><button type="button" aria-keyshortcuts="Shift+F7" onClick={()=>onNavigate(-1)}>Previous issue</button><button type="button" aria-keyshortcuts="F7" onClick={()=>onNavigate(1)}>Next issue</button></>}</div>
    <div className={`kind ${issue.kind}`}>{KIND[issue.kind]}</div>
    {issue.producer==='harper'&&<p className="muted">Harper {issue.producerVersion} · {issue.rule}. A possible issue, not a required rewrite.</p>}
    <blockquote>{issue.original}</blockquote><p style={{whiteSpace:'pre-wrap'}}>{issue.message}</p>
    {error&&<p role="alert">{error}</p>}
    {suggestions&&suggestions.length>0&&!issue.editorial&&<div className="fixes">{suggestions.map(s=><button key={s} type="button" disabled={!editor.isEditable||(!!issue.ai&&!onAcceptAi)} onClick={()=>replace(s)}>Accept correction: {s===''?'delete quoted text':s}</button>)}</div>}
    {issue.kind==='spelling'&&suggestions?.length===0&&<p className="muted">No suggestions.</p>}
    {issue.editorial&&<><p className="muted">Accepting this concern records your judgment only. You choose whether and how to revise the manuscript.</p><div className="button-row">
      <button type="button" onClick={()=>{onEditorialDecision?.(issue.editorial!.finding,'acknowledged');onClose();}}>Accept concern</button>
      <button type="button" onClick={()=>{onEditorialDecision?.(issue.editorial!.finding,'dismissed');onClose();}}>Reject concern</button>
    </div></>}
    <div className="button-row">
      {issue.kind==='spelling'&&issue.word&&<>
        <button type="button" disabled={saving||!editor.isEditable||!onBookChoice} onClick={()=>void choose({kind:'spelling',word:issue.word!,enabled:true})}>Correct in this book</button>
        <button type="button" disabled={saving||!editor.isEditable} onClick={()=>{try{onAddWord(issue.word!);onClose();}catch(e){setError(e instanceof Error?e.message:String(e));}}}>Add to personal dictionary</button>
      </>}
      {issue.kind==='grammar'&&issue.producer&&issue.rule&&<button type="button" disabled={saving||!editor.isEditable||!onBookChoice} onClick={()=>void choose({kind:'grammar',producer:issue.producer!,rule:issue.rule!,enabled:true})}>Ignore this rule in this book</button>}
      {issue.kind==='unusual'&&<button type="button" disabled={saving||!editor.isEditable||!onBookChoice} onClick={()=>void choose({kind:'perception',text:issue.term??issue.original,enabled:true})}>Allow this wording in this book</button>}
      {issue.ai&&<button type="button" className="quiet" onClick={()=>{onAiDecision?.(issue.ai!.run,issue.ai!.issue,'dismissed');onClose();}}>Reject correction</button>}
      {!issue.ai&&!issue.editorial&&<button type="button" className="quiet" onClick={()=>{try{onIgnore();onClose();}catch(e){setError(e instanceof Error?e.message:String(e));}}}>Ignore this occurrence for this session</button>}
      <button type="button" className="quiet" onClick={onClose}>Ignore for now</button>
    </div><p className="muted">Temporary ignores apply only to this exact finding in this open book session. Book exceptions are persistent and reversible in Settings. No preference changes prose.</p>
  </div>;
}
