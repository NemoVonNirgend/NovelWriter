export interface ChatContextControl {tokens:number;window:number;canCompact:boolean;compacted:boolean;summary?:string;onCompact:()=>Promise<void>}
export function ChatContextBar({context,busy}:{context?:ChatContextControl;busy:boolean}){
  if(!context)return null;const percent=Math.round(context.tokens/context.window*100);
  return <div className="chat-context" aria-label="Chat context">
    <small>Context ≈ {context.tokens.toLocaleString()} / {context.window.toLocaleString()} tokens ({percent}%) · {context.compacted?'older messages summarized':'full conversation'}</small>
    {percent>=50&&<p role="status">Chat context has reached {percent}%. Compact older messages into a summary to free context. Your saved history stays available.</p>}
    <button type="button" className="quiet" disabled={busy||!context.canCompact} onClick={()=>void context.onCompact()}>Compact now</button>
    <small>Or type /compact. Token counts are estimated.</small>
    {context.summary&&<details><summary>View compacted summary</summary><p style={{whiteSpace:'pre-wrap'}}>{context.summary}</p></details>}
  </div>;
}
