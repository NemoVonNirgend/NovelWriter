import type { AuthorWorkspace, ConversationMessage } from './workspace';

export const activeMessages=(w:Pick<AuthorWorkspace,'messages'>)=>w.messages.filter(m=>!m.removed);
export function removedMessageGroups<T extends Pick<ConversationMessage,'id'|'role'|'text'|'removed'>>(messages:T[]){
  const groups=new Map<string,T[]>();
  for(const m of messages)if(m.removed){const rows=groups.get(m.removed.group)??[];rows.push(m);groups.set(m.removed.group,rows);}
  return [...groups.entries()].reverse().map(([id,messages])=>({id,messages}));
}
function turn(w:AuthorWorkspace,id:string){
  const visible=activeMessages(w),at=visible.findIndex(m=>m.id===id);
  if(at<0)throw new Error('That message is no longer in the conversation.');
  const message=visible[at];if(message.role==='assistant')return [message];
  const next=visible.findIndex((m,i)=>i>at&&m.role==='author');
  return [...new Set([...visible.slice(at,next<0?undefined:next).filter(m=>m===message||!m.evidence||m.evidence.boundary.author_message_id===id),...visible.filter(m=>m.role==='assistant'&&m.evidence?.boundary.author_message_id===id)])];
}
function hasReply(w:AuthorWorkspace,author:ConversationMessage){
  const visible=activeMessages(w),index=visible.indexOf(author);
  return visible.some(m=>m.role==='assistant'&&m.evidence?.boundary.author_message_id===author.id)||visible[index+1]?.role==='assistant'&&!visible[index+1].evidence;
}
export function removeChatMessage(w:AuthorWorkspace,id:string){
  const messages=turn(w,id),group=crypto.randomUUID(),at=Date.now();
  for(const message of messages)message.removed={group,at};
  if(messages[0].role==='assistant'){
    const visible=activeMessages(w),sourceId=messages[0].evidence?.boundary.author_message_id;
    const author=sourceId?visible.find(m=>m.id===sourceId):[...w.messages.slice(0,w.messages.indexOf(messages[0]))].reverse().find(m=>m.role==='author'&&!m.removed);
    if(author&&!hasReply(w,author)){author.delivery='failed';author.error='Reply deleted. Retry to request another answer.';}
  }
  delete w.chat_memory;return group;
}
export function editChatMessage(w:AuthorWorkspace,id:string,text:string){
  const original=w.messages.find(m=>m.id===id&&!m.removed&&m.role==='author');
  if(!original)throw new Error('Only your active messages can be edited.');
  text=text.trim();if(!text||text.length>3000||text.includes('\0'))throw new Error('Enter a message of at most 3,000 characters.');
  if(text===original.text)return original.id;
  removeChatMessage(w,id);
  const replacement:ConversationMessage={id:crypto.randomUUID(),role:'author',text,created_at:Date.now(),provider:'author',edit_of:id,
    delivery:'failed',error:'Message edited. Retry to request an updated reply.',...(original.request_context?{request_context:structuredClone(original.request_context)}:{})};
  w.messages.splice(w.messages.indexOf(original)+1,0,replacement);return replacement.id;
}
export function restoreChatMessages(w:AuthorWorkspace,group:string){
  const messages=w.messages.filter(m=>m.removed?.group===group);if(!messages.length)throw new Error('Those deleted messages are unavailable.');
  const ids=new Set(messages.map(m=>m.id));
  for(const m of messages)if(m.role==='assistant'&&m.evidence){const author=w.messages.find(a=>a.id===m.evidence!.boundary.author_message_id);if(author?.removed&&!ids.has(author.id))throw new Error('Restore the original author message first.');}
  // Restoring an earlier edit swaps versions rather than making both active.
  for(const replacement of activeMessages(w).filter(m=>m.edit_of&&ids.has(m.edit_of)))removeChatMessage(w,replacement.id);
  for(const m of messages)delete m.removed;
  for(const m of activeMessages(w))if(m.role==='author'&&hasReply(w,m)){m.delivery='answered';delete m.error;}
  delete w.chat_memory;
}
