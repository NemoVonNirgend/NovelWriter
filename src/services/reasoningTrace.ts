import {utf16Boundary} from '../domain/sourceContracts';
import type {NativeStreamProgress} from './nativeAiClient';

// A display buffer, independent of model output limits and optional disk logs.
export const REASONING_DISPLAY_UNITS=200_000;
export interface ReasoningTrace {text:string;omitted:number;requestId:string|null;responses:number}
export const emptyReasoningTrace=():ReasoningTrace=>({text:'',omitted:0,requestId:null,responses:0});
export function appendReasoning(trace:ReasoningTrace,update:NativeStreamProgress):ReasoningTrace {
  if(!update.reasoning_delta)return trace;
  const requestId=update.reasoning_request_id??trace.requestId??'current';
  const next=requestId!==trace.requestId,responses=trace.responses+(next?1:0);
  let text=trace.text+(next&&trace.responses?`\n\n— Model response ${responses} —\n\n`:'')+update.reasoning_delta;
  let omitted=trace.omitted;
  if(text.length>REASONING_DISPLAY_UNITS){let cut=text.length-REASONING_DISPLAY_UNITS;if(!utf16Boundary(text,cut))cut++;text=text.slice(cut);omitted+=cut;}
  return {text,omitted,requestId,responses};
}
