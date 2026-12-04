import type { AuthorWorkspace, ConversationMessage } from './workspace';
import { sourceTextHash } from './sourceContracts';
import { libraryFor, recordContextIsCurrent } from './referenceLibrary';
import { activeMessages } from './chatMessages';

export interface ChatMemory { through_id:string; source_hash:string; reference_epoch:number; summary:string; created_at:number; provider:string }
export interface ChatOptions { history_tokens:number; keep_recent:number; auto_compact:boolean }
export const DEFAULT_CHAT_OPTIONS:ChatOptions={history_tokens:128000,keep_recent:8,auto_compact:false};
export const estimateChatTokens=(text:string)=>Math.ceil(new TextEncoder().encode(text).length/3);
/** Notification capacity only, never an output cap or a history cutoff. */
export function contextWindow(model:string,overrides:Record<string,number>={}){
  return overrides[model]??(/^glm-5\.3(?:$|-)/.test(model)?1_000_000:128000);
}
export const messageProjection=(messages:ConversationMessage[])=>messages.map(m=>[m.id,m.role,m.text,m.created_at,m.provider]);
export const chatEpoch=(w:AuthorWorkspace)=>libraryFor(w.documentation.references,w.documentation.library).epoch;
export function activeChatMemory(w:AuthorWorkspace):ChatMemory|undefined {
  return w.chat_memory?.reference_epoch===chatEpoch(w)&&w.messages.some(m=>m.id===w.chat_memory!.through_id)?w.chat_memory:undefined;
}
export function chatContext(w:AuthorWorkspace){
  const memory=activeChatMemory(w),at=memory?w.messages.findIndex(m=>m.id===memory.through_id):-1;
  const messages=w.messages.slice(at+1).filter(m=>!m.removed&&(m.role==='author'||recordContextIsCurrent(w,m)));
  return {memory,messages,tokens:estimateChatTokens(JSON.stringify(messages.map(m=>({role:m.role,text:m.text})))+(memory?.summary??''))};
}
export async function compactionPlan(w:AuthorWorkspace,options:ChatOptions,force=false){
  const context=chatContext(w);
  if(!force)return null;
  const messages=activeMessages(w),start=context.memory?messages.findIndex(m=>m.id===context.memory!.through_id)+1:0;
  const end=Math.max(start,messages.length-options.keep_recent);
  if(end<=start)return null;
  let through=start-1,units=0;
  for(let i=start;i<end;i++){
    const n=estimateChatTokens(JSON.stringify(messageProjection([messages[i]])));
    if(units+n>options.history_tokens*.6)break;
    through=i;units+=n;
  }
  if(through<start)return null;
  const throughId=messages[through].id,prefix=w.messages.slice(0,w.messages.findIndex(m=>m.id===throughId)+1);
  return {through_id:throughId,source_hash:await sourceTextHash(JSON.stringify(messageProjection(prefix))),reference_epoch:chatEpoch(w)};
}
export function validateChatMemory(value:unknown):void {
  if(value===undefined)return;
  const m=value as ChatMemory;
  if(!m||typeof m!=='object'||Object.keys(m).some(k=>!['through_id','source_hash','reference_epoch','summary','created_at','provider'].includes(k))||
    typeof m.through_id!=='string'||!m.through_id||m.through_id.length>200||!/^[a-f0-9]{64}$/.test(m.source_hash)||
    !Number.isSafeInteger(m.reference_epoch)||m.reference_epoch<0||typeof m.summary!=='string'||!m.summary.trim()||m.summary.length>12000||m.summary.includes('\0')||
    !Number.isSafeInteger(m.created_at)||m.created_at<0||typeof m.provider!=='string'||m.provider.length>200)throw new Error('Invalid compacted chat memory.');
}
