import {useEffect,useRef} from 'react';
import type {ReasoningTrace} from '../../services/reasoningTrace';

export function ReasoningView({trace,active}:{trace?:ReasoningTrace;active:boolean}){
  const details=useRef<HTMLDetailsElement>(null),body=useRef<HTMLPreElement>(null),follow=useRef(true);
  const scrollToLatest=()=>{if(details.current?.open&&follow.current&&body.current)body.current.scrollTop=body.current.scrollHeight;};
  useEffect(scrollToLatest,[trace?.text]);
  if(!trace?.text&&!active)return null;
  return <details ref={details} className="reasoning-view" aria-live="off" onToggle={()=>{follow.current=true;scrollToLatest();if(details.current?.open)details.current.scrollIntoView({block:'nearest'});}}>
    <summary>Reasoning{active?' · streaming':''}</summary>
    {!!trace?.omitted&&<p className="muted small">Showing the latest reasoning; {trace.omitted.toLocaleString()} earlier text units are outside this display. Model output is unaffected.</p>}
    <pre ref={body} tabIndex={0} aria-label="Provider reasoning" onScroll={()=>{const el=body.current;if(el)follow.current=el.scrollHeight-el.scrollTop-el.clientHeight<32;}}>{trace?.text||'Waiting for reasoning from the provider…'}</pre>
  </details>;
}
