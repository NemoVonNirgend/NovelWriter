import {useState} from 'react';
import type {AuthorWorkspace,StoryThread} from '../../domain/workspace';
import {saveThread,removeThread,editBrief} from '../../domain/authorEdits';
import {authorOwns} from '../../domain/documentation';
import {recordContextIsCurrent} from '../../domain/referenceLibrary';
import {Mine,RecordActions,RecordForm,Suggestions} from './RecordEditing';
import type {Change,Field} from './RecordEditing';
type Key='title'|'question'|'notes'|'importance';
const fields:ReadonlyArray<Field<Key>>=[{key:'title',label:'Title',required:true},{key:'question',label:'Question or story beat to resolve',kind:'area',required:true},{key:'notes',label:'Context / possible answers',kind:'area'},{key:'importance',label:'Importance',kind:'choice',options:[['central','Central'],['supporting','Supporting'],['minor','Minor']]}];
const blank={title:'',question:'',notes:'',importance:'supporting'};
export function OpenQuestionsPanel({document:w,change,onIndicate}:{document:AuthorWorkspace;change:Change;onIndicate:(text:string)=>void}){
 const [editing,setEditing]=useState<string|null>(null);
 const planning=w.brief.open_questions;
 const questions=w.threads.filter(t=>t.category==='open_question');
 const save=(old?:StoryThread)=>(v:Record<Key,string>)=>{change(d=>saveThread(d,{...v,category:'open_question',importance:v.importance as StoryThread['importance'],status:old?.status??'open'},old?.id));setEditing(null);};
 const disposition=(q:StoryThread,status:StoryThread['status'])=>change(d=>saveThread(d,{...q,status},q.id));
 return <section aria-label="Open questions and story beats"><h2>Open questions / To resolve</h2>
  <p className="muted">Undecided details and open-ended story beats belong here. Resolve them when you decide, or deliberately leave them open. They never block organizing your notes.</p>
  <div className="button-row"><button type="button" onClick={()=>setEditing('new')}>Add an open question</button></div>
  {editing==='new'&&<RecordForm label="New open question" fields={fields} initial={blank} saveLabel="Add question" onSave={save()} onCancel={()=>setEditing(null)}/>}
  {planning?.text.trim()&&(editing==='brief'?<RecordForm label="Edit planning notes" fields={[{key:'text',label:'Planning notes',kind:'area'}]} initial={{text:planning.text}} onSave={v=>{change(d=>editBrief(d,'open_questions',v.text));setEditing(null);}} onCancel={()=>setEditing(null)}/>:<article className="note-card" aria-label="Planning notes from your brief"><h3>Planning notes from your brief</h3>{planning.origin==='author'&&<Mine/>}<p>{planning.text}</p><Suggestions document={w} target="brief:open_questions" change={change}/><div className="button-row"><RecordActions name="planning notes" onEdit={()=>setEditing('brief')} onRemove={()=>change(d=>editBrief(d,'open_questions',''))}/><button type="button" className="link-button" onClick={()=>onIndicate('About the open story choices in my brief [brief:open_questions]: ')}>Discuss in chat</button></div></article>)}
  {!questions.length&&!planning?.text.trim()&&<p className="empty-state">No open questions recorded yet. The assistant can collect them from your brief, and you can add your own.</p>}
  {(['open','deliberately_open','resolved'] as const).map(status=>{
   const rows=questions.filter(q=>q.status===status);if(!rows.length)return null;
   return <section key={status} aria-label={status==='open'?'To resolve':status==='resolved'?'Resolved questions':'Deliberately open questions'}><h3>{status==='open'?'To resolve':status==='resolved'?'Resolved':'Deliberately open'} <span className="muted">{rows.length}</span></h3>
    <div className="card-grid">{rows.map(q=>editing===q.id?<RecordForm key={q.id} label={`Edit question ${q.title}`} fields={fields} initial={{title:q.title,question:q.question,notes:q.notes,importance:q.importance}} onSave={save(q)} onCancel={()=>setEditing(null)}/>:<article className="note-card" key={q.id} aria-label={q.title}>
     <h4>{q.title}</h4><span className="tag">{q.importance}{!recordContextIsCurrent(w,q)?' · earlier reference context':''}</span>{authorOwns(w,`thread:${q.id}`)&&<Mine/>}<p>{q.question}</p>{q.notes&&<p>{q.notes}</p>}
     <Suggestions document={w} target={`thread:${q.id}`} change={change}/>
     <div className="button-row">{status!=='resolved'&&<button type="button" className="quiet" onClick={()=>disposition(q,'resolved')}>Mark resolved</button>}{status!=='deliberately_open'&&<button type="button" className="quiet" onClick={()=>disposition(q,'deliberately_open')}>Leave open</button>}{status!=='open'&&<button type="button" className="quiet" onClick={()=>disposition(q,'open')}>Reopen</button>}</div>
     <div className="button-row"><RecordActions name={`question ${q.title}`} onEdit={()=>setEditing(q.id)} onRemove={()=>change(d=>removeThread(d,q.id))}/><button type="button" className="link-button" onClick={()=>onIndicate(`About open question “${q.title}” [thread:${q.id}]: `)}>Discuss in chat</button></div>
    </article>)}</div></section>;
  })}
 </section>;
}
