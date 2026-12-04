import { useState } from 'react';
import type { ConversationMessage } from '../../domain/workspace';
import { removedMessageGroups } from '../../domain/chatMessages';
type Message=Pick<ConversationMessage,'id'|'role'|'text'|'removed'>;
export interface MessageActionProps {
  onRetry?:(id:string)=>Promise<void>;
  onEdit?:(id:string,text:string)=>Promise<void>;
  onDelete?:(id:string)=>Promise<void>;
  onRestore?:(group:string)=>Promise<void>;
}
function ActionIcon({kind}:{kind:'edit'|'retry'|'delete'}){
  return <svg width="18" height="18" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false">
    {kind==='edit'?<><path d="m12.8 3.2 4 4M3 17l1-4L13.5 3.5a2.1 2.1 0 0 1 3 3L7 16z"/><path d="m4 13 3 3"/></>:kind==='retry'?<><path d="M16.5 7.5a7 7 0 1 0 .2 5.8M16.5 3.5v4h-4"/><path d="M10 6.5v4M10 13.5h.01"/></>:<><path d="M3.5 5.5h13M7 5.5V3h6v2.5M5 5.5l.8 11h8.4l.8-11M8.3 8.5v5M11.7 8.5v5"/></>}
  </svg>;
}
export function MessageActions({message,busy,onEdit,onDelete,onRetry}:{message:Message;busy:boolean}&MessageActionProps){
  const [editing,setEditing]=useState(false),[text,setText]=useState(message.text),[error,setError]=useState<string|null>(null),[saving,setSaving]=useState(false);
  const run=async(action:()=>Promise<void>)=>{setError(null);setSaving(true);try{await action();setEditing(false);}catch(e){setError(e instanceof Error?e.message:'The message could not be saved.');}finally{setSaving(false);}};
  return <div className="message-actions">
    {editing?<form onSubmit={e=>{e.preventDefault();void run(()=>onEdit!(message.id,text));}}>
      <label>Edit your message<textarea aria-label="Edit your message" rows={4} maxLength={3000} value={text} disabled={busy||saving} onChange={e=>setText(e.target.value)}/></label>
      <p className="muted small">Saving replaces this message and removes its reply. Later messages stay. Deleted versions can be restored; use Retry for an updated reply.</p>
      <div className="button-row"><button type="submit" disabled={busy||saving||!text.trim()}>Save changes</button><button type="button" className="quiet" disabled={saving} onClick={()=>setEditing(false)}>Cancel edit</button></div>
    </form>:<div className="message-action-row">
      {message.role==='author'&&onEdit&&<button type="button" className="chat-action-button" aria-label="Edit message" title="Edit message" disabled={busy||saving} onClick={()=>{setText(message.text);setEditing(true);}}><ActionIcon kind="edit"/></button>}
      {onRetry&&<button type="button" className="chat-action-button retry" aria-label="Retry message" title="Retry message" disabled={busy||saving} onClick={()=>void run(()=>onRetry(message.id))}><ActionIcon kind="retry"/></button>}
      {onDelete&&<button type="button" className="chat-action-button delete" aria-label={message.role==='author'?'Delete message':'Delete reply'} title={message.role==='author'?'Delete message':'Delete reply'} disabled={busy||saving} onClick={()=>void run(()=>onDelete(message.id))}><ActionIcon kind="delete"/></button>}
    </div>}
    {error&&<p role="alert" className="error-text">{error}</p>}
  </div>;
}
export function DeletedMessages({messages,busy,onRestore}:{messages:Message[];busy:boolean;onRestore?:MessageActionProps['onRestore']}){
  const [error,setError]=useState<string|null>(null),[saving,setSaving]=useState(false);
  const groups=removedMessageGroups(messages);if(!groups.length||!onRestore)return null;
  return <details className="deleted-messages"><summary>Deleted messages ({groups.reduce((n,g)=>n+g.messages.length,0)})</summary>
    <p className="muted small">These messages are kept for recovery and excluded from chat context. Restoring an older edit swaps it with the current version.</p>
    {groups.map(g=><div key={g.id}>{g.messages.map(m=><p key={m.id}><strong>{m.role==='author'?'You':'Assistant'}:</strong> {m.text}</p>)}<button type="button" disabled={busy||saving} onClick={()=>{setSaving(true);setError(null);void onRestore(g.id).catch(e=>setError(e instanceof Error?e.message:'Could not restore messages.')).finally(()=>setSaving(false));}}>Restore messages</button></div>)}
    {error&&<p role="alert" className="error-text">{error}</p>}
  </details>;
}
