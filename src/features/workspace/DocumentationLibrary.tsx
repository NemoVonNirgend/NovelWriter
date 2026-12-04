import { useEffect, useState } from 'react';
import { referenceSlices, referenceSliceKey } from '../../domain/documentation';
import { libraryFor, referenceDocumentId, referenceStatus, cardReferenceStatus } from '../../domain/referenceLibrary';
import { referenceDocumentSource, cardSourceDescriptors } from '../../domain/sourceContracts';
import type { SourceDescriptor } from '../../domain/sourceContracts';
import type { AuthorWorkspace } from '../../domain/workspace';
import { ReferencePreview } from './ReferencePreview';
export function DocumentationLibrary({document:w,projectId,onIndicate,onAction,busy}:{document:AuthorWorkspace;projectId:string;onIndicate:(text:string)=>void;onAction:(kind:'replace'|'exclude'|'enable'|'purge',documentId:string,file?:File)=>Promise<void>;busy:boolean}){
 const library=libraryFor(w.documentation.references,w.documentation.library);
 const [preview,setPreview]=useState<SourceDescriptor|null>(null),[error,setError]=useState<string|null>(null);
 useEffect(()=>{setPreview(null);},[library.epoch]);
 const run=async(kind:'replace'|'exclude'|'enable'|'purge',id:string,file?:File)=>{setError(null);try{await onAction(kind,id,file);}catch(e){setError(e instanceof Error?e.message:'Reference operation failed.');}};
 return <section aria-label="Reference documents and maintained notes">
  <h3>Reference library</h3><p className="muted">Upload notes through chat. Only the active version is used for new requests; earlier versions remain inspectable history. Replacing a source does not change manuscript prose.</p>
  {busy&&<p role="status">Saving reference change…</p>}{error&&<p role="alert" className="error-text">{error}</p>}
  {library.documents.filter(h=>h.state!=='purged').map(head=>{
    const versions=w.documentation.references.filter(r=>referenceDocumentId(r)===head.id).sort((a,b)=>b.revision-a.revision),current=versions.find(r=>r.id===head.current_version_id);
    if(!current)return null;
    return <details key={head.id} className="story-card"><summary>{current.name} · v{current.revision} · {head.state==='active'?'Current':'Excluded from AI reading'}</summary>
      <p className="muted">{current.text.length.toLocaleString()} characters. {referenceSlices(current).filter(s=>w.documentation.completed_sources.includes(referenceSliceKey(s))).length}/{referenceSlices(current).length} sections processed. Converted text, not manuscript canon.</p>
      <div className="button-row"><button type="button" onClick={()=>setPreview(referenceDocumentSource(projectId,current.id,current.revision))}>Read current version</button>
        <label className="attach">Replace reference<input type="file" accept=".txt,.md,.markdown,.docx" disabled={busy} onChange={e=>{const f=e.target.files?.[0];e.target.value='';if(f)void run('replace',head.id,f);}}/></label>
        <button type="button" disabled={busy} onClick={()=>void run(head.state==='active'?'exclude':'enable',head.id)}>{head.state==='active'?'Exclude from AI reading':'Re-enable reference'}</button>
        <button type="button" disabled={busy} onClick={()=>void run('purge',head.id)}>Permanently delete…</button>
      </div>
      <p className="muted">Exclusion is reversible and retains historical text. Deletion has a separate confirmation and clears retained generated copies; external backups/exports cannot be recalled.</p>
      <button type="button" onClick={()=>onIndicate(`About reference "${current.name}" [reference:${head.id}]: `)}>Discuss this reference</button>
      <details><summary>Version history ({versions.length})</summary>{versions.map(r=><div key={r.id} className="story-card"><p>Version {r.revision} · {referenceStatus(w.documentation.references,w.documentation.library,r.id)} · {r.name}</p><p className="muted">{r.conversions.join(' ')}</p><button type="button" onClick={()=>setPreview(referenceDocumentSource(projectId,r.id,r.revision))}>Open version {r.revision}</button></div>)}</details>
    </details>;
  })}
  {library.documents.some(h=>h.state==='purged')&&<details><summary>Removed-source records</summary><p className="muted">Content-free identifiers only. Removed versions cannot be opened or used as current context.</p>{library.documents.filter(h=>h.state==='purged').map(h=><p key={h.id}>Removed reference {h.id} · {library.tombstones.filter(t=>t.document_id===h.id).length} version(s)</p>)}</details>}
  <h3>Maintained reference notes</h3>{!w.documentation.cards.length&&<p className="muted">The assistant organizes supplied notes here. No fields to fill or updates to approve.</p>}
  {w.documentation.cards.map(c=><article className="story-card" key={c.id}><h4>{c.name}</h4><span className="tag">{c.kind.replaceAll('_',' ')} · {c.certainty==='author_intent'?'Author intent from conversation':'Working interpretation'} · {cardReferenceStatus(w,c)}</span><p>{c.text}</p>
    {['historical','partial'].includes(cardReferenceStatus(w,c))&&<p className="muted">A supporting reference is no longer current. This note is withheld from new AI context until refreshed; other evidence remains available.</p>}
    <div className="button-row">{cardSourceDescriptors(projectId,c,w.documentation.references).map((s,i)=>s.kind==='reference'?<button key={i} type="button" onClick={()=>setPreview(s)}>{s.precision==='passage'?'Open exact passage':'Open reference document'} · v{s.revision} · {referenceStatus(w.documentation.references,w.documentation.library,s.reference_id)}</button>:s.kind==='author_message'?<span key={i} className="tag">Author conversation source</span>:null)}</div>
    <button type="button" className="link-button" onClick={()=>onIndicate(`Please reconsider the note "${c.name}" [card:${c.id}]: `)}>Tell assistant something is wrong</button>
  </article>)}
  <details><summary>Automatic update history ({w.documentation.history.length})</summary><p className="muted">An activity record, not an approval queue. Historical excerpts are not current model context.</p>{[...w.documentation.history].reverse().map(h=><article key={h.id} className="story-card"><p><strong>{h.target}</strong> · {new Date(h.at).toLocaleString()}</p><p>{h.reason}</p><details><summary>What changed</summary><pre className="reference-text">Before: {h.before}{'\n'}After: {h.after}</pre></details><button type="button" className="link-button" onClick={()=>onIndicate(`Please reconsider this notebook update [${h.target}] made ${new Date(h.at).toISOString()}: ${h.reason}\n`)}>Discuss update</button></article>)}</details>
  {preview&&<ReferencePreview source={preview} w={w} onClose={()=>setPreview(null)}/>}
 </section>;
}
