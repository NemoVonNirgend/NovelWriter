import type { Repository } from '../adapters/repository';
import type { ChatOptions } from '../domain/chatContext';
import { compactionPlan, chatEpoch } from '../domain/chatContext';
import type { ChatMemory } from '../domain/chatContext';
import type { ConversationProvider } from './conversationCoordinator';
import { captureConversationBoundary, requireConversationBoundary } from '../domain/conversation';
import { parseChatResponse } from './chatResponse';
/** Compact only on an explicit author action; raw history is never deleted. */
export async function compactConversation(options:{repo:Repository;provider:ConversationProvider;authorMessageId:string;signal:AbortSignal;chatOptions:ChatOptions;guard:()=>void;save:(memory:ChatMemory)=>Promise<void>;progress?:(s:string)=>void}){
  let batches=0;
  for(;batches<32;batches++){
    options.guard();if(options.signal.aborted)throw new Error('Compaction cancelled.');
    const state=await options.repo.refreshState(),w=state.workspace!.document;
    const plan=await compactionPlan(w,options.chatOptions,true);if(!plan)break;
    const boundary=await captureConversationBoundary(state,options.authorMessageId);
    options.progress?.('Summarizing older conversation and compacting context…');
    const input={request_id:crypto.randomUUID(),boundary,intent:'book_question' as const,author_message_id:options.authorMessageId,round:0,allow_followup:false,queries:[],candidate_ids:[],historical_reference_ids:[],candidates:[],selection:null,
      extensions:{chapter_tools:[],chat_options:options.chatOptions,compact_through_id:plan.through_id,web_search_ids:[],web_enabled:false}};
    const response=await options.provider.respond({input,segments:[],context:{} as never,signal:options.signal});
    options.guard();if(options.signal.aborted)throw new Error('Compaction cancelled.');
    const parsed=parseChatResponse(response);
    if(parsed.kind!=='proposal')throw new Error(parsed.kind==='error'?parsed.message:parsed.reason);
    const summary=parsed.proposal.summary;
    if(Object.keys(parsed.proposal).some(k=>k!=='summary')||typeof summary!=='string'||!summary.trim()||summary.length>12000||summary.includes('\0'))throw new Error('The model returned an invalid compacted summary. Previous context is still available.');
    const latest=await options.repo.refreshState();await requireConversationBoundary(latest,boundary);options.guard();
    if(chatEpoch(latest.workspace!.document)!==plan.reference_epoch)throw new Error('Sources changed during compaction.');
    await options.save({...plan,summary,created_at:Date.now(),provider:options.provider.label.slice(0,200)});
  }
  return batches;
}
