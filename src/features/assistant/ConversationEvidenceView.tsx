import type { ProjectState } from '../../domain/types';
import type { AuthorWorkspace } from '../../domain/workspace';
import type { SourceDescriptor } from '../../domain/sourceContracts';
import { citationCurrentness } from '../../domain/conversation';
import type { ConversationEvidence, ReferenceActionSuggestion } from '../../domain/conversation';
import {MarkdownBody} from '../MarkdownBody';
/** These are evidence locations, not proof that an editorial judgment is right. */
export function ConversationEvidenceView({evidence:e,state,workspace,onSource,onReferenceAction}:{evidence:ConversationEvidence;state:ProjectState;workspace:AuthorWorkspace;onSource:(s:SourceDescriptor)=>void;onReferenceAction:(a:ReferenceActionSuggestion)=>void}){
 const c=e.coverage;
 return <div className="conversation-evidence" data-testid="conversation-evidence">
   <p className="muted">{e.outcome==='limited'?'Limited answer':e.outcome==='discussion'?'Discussion, not a whole-book finding':'Source-linked answer'} · {c.opened_sources} original sources opened; {c.full_scenes} complete scenes, {c.full_references} complete references, {c.excerpted_sources} excerpt-only sources.</p>
   {e.selected_live_excerpt&&<p className="muted">Your selected live excerpt was included separately. It is not a saved source citation.</p>}
   {e.citations.map(c=>{const status=citationCurrentness(c.source,state,workspace),source=c.source;
     const text=source.kind==='manuscript'?source.anchor.exact_quote:source.kind==='reference'&&source.precision==='passage'?source.span.exact_quote:'';
     return <article key={c.label} className="conversation-citation"><strong>{c.label} · {status}</strong><MarkdownBody text={c.claim}/>
       {status!=='removed'&&<blockquote><MarkdownBody text={text}/></blockquote>}
       <button type="button" disabled={status==='removed'} onClick={()=>onSource(c.source)}>Open {c.label.toLowerCase()}</button>
       {status!=='current'&&<small>This quote is from an earlier version; the text has changed since.</small>}
     </article>;})}
   <details><summary>What was searched and read</summary><p>{c.searches} searches on this computer and {c.model_rounds} exchanges with the model. {c.opened_packages} passages were opened from {c.indexed_windows} stretches of current text. {c.excluded_references} references excluded; {c.historical_sources} older versions read.</p>
    <p>About {Math.round(c.unique_source_units/6).toLocaleString()} words of your text were read and about {Math.round(c.transmitted_source_units/6).toLocaleString()} sent to the model (some passages overlap). {c.omitted_packages} requested passages were left out for length.</p>
    {e.queries.map((q,i)=><p key={i}>Search {i+1}: {q}</p>)}{e.notices.map((n,i)=><p key={i} className="muted">{n}</p>)}
   </details>
   {e.reference_action&&<div className="reference-action-proposal"><p>{e.reference_action.reason}</p><p className="muted">This is a suggestion, not a performed action. Review the reference and use its separate confirmation controls.</p><button type="button" onClick={()=>onReferenceAction(e.reference_action!)}>Review reference action in library</button></div>}
 </div>;
}
