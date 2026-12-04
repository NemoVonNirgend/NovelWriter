import type { AuthorWorkspace, ConversationMessage } from './workspace';
import { activeMessages } from './chatMessages';
type RequestContext=NonNullable<ConversationMessage['request_context']>;
const empty:RequestContext={selection:null,historical_reference_ids:[]};
export function conversationAttempt(w:AuthorWorkspace,text:string,scope:RequestContext,retryId?:string){
  const last=activeMessages(w).at(-1);
  const existing=retryId?w.messages.find(m=>m.id===retryId&&m.role==='author'&&!m.removed):last?.role==='author'&&last.delivery!=='answered'&&last.text===text&&JSON.stringify(last.request_context??empty)===JSON.stringify(scope)?last:undefined;
  if(retryId&&(!existing||existing.delivery==='answered'||existing.text!==text))throw new Error('This message is unavailable or already answered.');
  return {id:existing?.id??crypto.randomUUID(),existing:!!existing};
}
export function markConversationPending(w:AuthorWorkspace,id:string,text:string,scope:RequestContext){
  const existing=w.messages.find(m=>m.id===id);
  if(existing){if(existing.removed||existing.role!=='author'||existing.text!==text||existing.delivery==='answered')throw new Error('The original message cannot be changed.');existing.delivery='pending';delete existing.error;}
  else w.messages.push({id,role:'author',text,created_at:Date.now(),provider:'author',delivery:'pending',request_context:scope});
}
export function markConversationFailed(w:AuthorWorkspace,id:string,error:string){const m=w.messages.find(m=>m.id===id&&m.role==='author');if(m&&m.delivery!=='answered'){m.delivery='failed';m.error=error.slice(0,1000);}}
