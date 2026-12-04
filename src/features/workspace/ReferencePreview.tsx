import { useEffect, useRef, useState } from 'react';
import type { AuthorWorkspace } from '../../domain/workspace';
import type { SourceDescriptor } from '../../domain/sourceContracts';
import { parseSourceDescriptor, checkSourceSpan, sourceTextHash, utf16Boundary } from '../../domain/sourceContracts';
import { libraryFor, referenceStatus } from '../../domain/referenceLibrary';
/** Read-only converted-source view. Exact UTF-16 selection, never a DOCX page
 * claim. Opening history does not add it to the assistant's current context. */
export function ReferencePreview({source,w,onClose}:{source:SourceDescriptor;w:AuthorWorkspace;onClose:()=>void}){
  const panel=useRef<HTMLElement|null>(null);
  const [error,setError]=useState<string|null>(null),[ready,setReady]=useState(false);const mark=useRef<HTMLElement|null>(null);
  const epoch=libraryFor(w.documentation.references,w.documentation.library).epoch;
  const ref=source.kind==='reference'?w.documentation.references.find(r=>r.id===source.reference_id&&r.revision===source.revision):undefined;
  useEffect(()=>{let active=true;setReady(false);setError(null);
    void(async()=>{try{
      const parsed=parseSourceDescriptor(source);if(parsed.kind!=='reference'||!ref)throw new Error('This reference version is no longer available. No quotation is shown.');
      if(parsed.precision==='passage'){
        if(await sourceTextHash(ref.text)!==parsed.content_hash)throw new Error('The saved reference hash does not match this citation.');
        if(!utf16Boundary(ref.text,parsed.section.start_utf16)||!utf16Boundary(ref.text,parsed.section.end_utf16))throw new Error('The source section is invalid.');
        checkSourceSpan(parsed.span,ref.text);
      }
      if(active)setReady(true);
    }catch(e){if(active)setError(e instanceof Error?e.message:'Source unavailable');}})();
    return()=>{active=false;};
  },[source,ref,epoch]);
  useEffect(()=>{if(ready)mark.current?.scrollIntoView({block:'center'});},[ready]);
  useEffect(()=>{const previous=document.activeElement instanceof HTMLElement?document.activeElement:null;panel.current?.querySelector<HTMLButtonElement>('button')?.focus();return()=>{if(previous?.isConnected)previous.focus();};},[]);
  useEffect(()=>{const f=(e:KeyboardEvent)=>{if(e.key==='Escape'){e.stopPropagation();onClose();}
    if(e.key==='Tab'){const nodes=panel.current?.querySelectorAll<HTMLElement>('button,[href],input,[tabindex="0"]');if(!nodes?.length)return;const first=nodes[0],last=nodes[nodes.length-1];if(e.shiftKey&&document.activeElement===first){e.preventDefault();last.focus();}else if(!e.shiftKey&&document.activeElement===last){e.preventDefault();first.focus();}}};
    document.addEventListener('keydown',f);return()=>document.removeEventListener('keydown',f);},[onClose]);
  const span=source.kind==='reference'&&source.precision==='passage'?source.span:null;
  return <div className="overlay"><section ref={panel} className="overlay-card reference-preview" role="dialog" aria-modal="true" aria-label="Reference source passage">
    <header className="overlay-header"><h3>{ref?.name??'Removed reference'}</h3><button type="button" onClick={onClose}>Close reference (Esc)</button></header>
    <p className="muted">{ref?`${referenceStatus(w.documentation.references,w.documentation.library,ref.id)} · version ${ref.revision}`:'Removed source'} · Read-only converted reference text. Your manuscript is unchanged.</p>
    {!span&&<p>This is a document-level link. No exact passage was recorded; no highlight is invented.</p>}
    {error&&<p role="alert" className="error-text">{error}</p>}{!ready&&!error&&<p role="status">Checking the source…</p>}
    {ready&&ref&&<pre className="reference-text">{span?<>{ref.text.slice(0,span.start_utf16)}<mark ref={mark}>{ref.text.slice(span.start_utf16,span.end_utf16)}</mark>{ref.text.slice(span.end_utf16)}</>:ref.text}</pre>}
  </section></div>;
}
