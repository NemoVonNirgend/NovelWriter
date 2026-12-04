import type { ChatResponse } from './chatResponse';
import { isRecord } from './chatResponse';
import { exactKeys } from '../domain/sourceContracts';
import { validateChapterTool } from '../domain/chapterTools';
import type { ChapterToolRequest } from '../domain/chapterTools';
export interface WebSource {title:string;url:string;search_query:string}
export interface WebSearchResult {id:string;search_query:string;sources:WebSource[];excerpts:string[];searched_at:number}
export type ModelTool = {kind:'chapter';request:ChapterToolRequest}|{kind:'web';search_query:string}|{kind:'invalid';name:string;error:string};
/** Only genuine API tool_calls reach a tool executor. No text/JSON-action fallback for web search. */
export function modelToolCalls(response:ChatResponse):ModelTool[]|null{
  if(response.status!==200)return null;let outer:unknown;try{outer=JSON.parse(response.text);}catch{return null;}
  if(!isRecord(outer)||!Array.isArray(outer.choices)||outer.choices.length!==1)return null;
  const choice=outer.choices[0];if(!isRecord(choice)||!isRecord(choice.message))return null;
  const calls=choice.message.tool_calls;if(calls===undefined||calls===null)return null;
  if(!['stop','tool_calls'].includes(String(choice.finish_reason))||!Array.isArray(calls)||!calls.length||calls.length>4)throw new Error('The model returned an incomplete or unsupported tool call.');
  return calls.map<ModelTool>(call=>{
    if(!isRecord(call)||call.type!=='function'||!isRecord(call.function))return {kind:'invalid',name:'unknown_tool',error:'Use one of the supplied function tools with an arguments object.'};
    const name=['web_search','grep_chapter','read_chapter'].includes(String(call.function.name))?String(call.function.name):'unknown_tool';
    if(name==='unknown_tool')return {kind:'invalid',name,error:'That tool is unavailable. Choose a supplied function tool; no command was executed.'};
    if(typeof call.function.arguments!=='string'||call.function.arguments.length>16000)return {kind:'invalid',name,error:'Tool arguments must be a JSON object encoded as a string, at most 16,000 characters.'};
    let args:unknown;try{args=JSON.parse(call.function.arguments);}catch{return {kind:'invalid',name,error:'Tool arguments are not valid JSON. Correct the JSON syntax and match the supplied schema.'};}
    if(!isRecord(args))return {kind:'invalid',name,error:'Tool arguments must be a JSON object with the required named fields.'};
    try{
      if(name==='web_search'){
        exactKeys(args,['search_query']);
        if(typeof args.search_query!=='string'||!args.search_query.trim()||args.search_query.length>500||args.search_query.includes('\0'))throw new Error('Web search requires an explicit, nonempty search_query of at most 500 characters. Nothing was searched.');
        return {kind:'web',search_query:args.search_query};
      }
      const request={...args,kind:name==='grep_chapter'?'grep':'read'} as ChapterToolRequest;
      validateChapterTool(request);return {kind:'chapter',request};
    }catch(error){return {kind:'invalid',name,error:error instanceof Error?error.message:'Arguments do not match the supplied tool schema.'};}
  });
}
