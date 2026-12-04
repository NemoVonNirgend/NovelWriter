import {useEffect,useMemo,useRef,useState} from 'react';
import type {Editor} from '@tiptap/react';
import type {GrammarException} from '../domain/proofPreferences';
import type {GrammarDialect} from './harperContract';
import type {ProofIssue} from './types';
import {HarperSession,GrammarCancelled} from './harperSession';
import {createHarperEngine,GrammarUnavailable} from './harperClient';
import {setHarperStatus,clearHarperStatus} from './harperStatus';
interface Result {key:string;document:string;blocks:Map<string,ProofIssue[]>;message:string;failed:boolean;limited:boolean;skipped:number}
const empty=(key:string):Result=>({key,document:'',blocks:new Map(),message:'Loading offline grammar…',failed:false,limited:false,skipped:0});
let nextOwner=0;
/** Each owner is an actual mounted project/scene/dialect/rule lifetime. React
 * setup/cleanup/setup creates a fresh worker owner; a disposed one is not reused. */
export function useHarperGrammar(editor:Editor|null,scope:string,scene:string,enabled:boolean,dialect:GrammarDialect,exceptions:readonly GrammarException[]){
  const key=JSON.stringify([scope,scene,dialect,exceptions]);
  const [result,setResult]=useState<Result>(()=>empty(key)),[retry,setRetry]=useState(0);
  const liveKey=useRef(key);liveKey.current=key;
  useEffect(()=>{
    if(!editor||editor.isDestroyed||!enabled)return;
    const owner=`${scope}:${scene}:${++nextOwner}`;
    const editorDom=editor.view.dom;
    const session=new HarperSession(createHarperEngine,owner,dialect,exceptions);
    let mounted=true,serial=0,timer:ReturnType<typeof setTimeout>|null=null,failed=false;
    let catalogue:readonly string[]=[];
    const publish=(r:Result,state:'loading'|'checking'|'ready'|'partial'|'unavailable',rules:readonly string[]=[])=>{
      if(!mounted||liveKey.current!==key)return;
      if(rules.length)catalogue=rules;
      if(state==='unavailable')catalogue=[];
      setResult(r);setHarperStatus({owner,state,engine:r.limited?'local-grammar':catalogue.length?'harper':'none',message:r.message,rules:catalogue,skipped:r.skipped});
    };
    const run=async()=>{
      timer=null;if(!mounted||failed||editor.isDestroyed||editor.view.composing)return;
      const request=++serial,doc=JSON.stringify(editor.getJSON());
      const blocks:{id:string;text:string}[]=[];
      editor.state.doc.forEach((node,offset)=>{if(node.isTextblock)blocks.push({id:String(node.attrs.id??`position:${offset+1}`),text:node.textBetween(0,node.content.size,'','\n')});});
      const current=()=>mounted&&liveKey.current===key&&request===serial&&!editor.isDestroyed&&!editor.view.composing&&JSON.stringify(editor.getJSON())===doc;
      publish({...empty(key),message:'Checking grammar locally…'},'checking');
      try{
        const found=await session.check(blocks,current);if(!current())return;
        const message=found.skipped.length?`Offline grammar checked ${found.checked} paragraphs; ${found.skipped.length} exceeded the local budget.`:'Harper offline grammar is active. Suggestions require your acceptance.';
        publish({key,document:doc,blocks:found.blocks,message,failed:false,limited:false,skipped:found.skipped.length},found.skipped.length?'partial':'ready',found.rules);
      }catch(e){
        if(e instanceof GrammarCancelled||!current())return;
        failed=true;session.dispose();
        const missing=e instanceof GrammarUnavailable&&e.code==='missing';
        publish({...empty(key),message:missing?'Limited local grammar checks active. Harper assets are not installed in this build.':
          'Offline grammar is unavailable. Spelling, perception warnings, writing and saving remain available.',failed:true,limited:missing},'unavailable');
      }
    };
    const schedule=()=>{
      serial++;session.invalidate();
      if(timer)clearTimeout(timer);
      if(failed)return; // Explicit Retry, never an endless crash/reload loop.
      publish({...empty(key),message:'Grammar waiting for a typing pause.'},'loading');
      timer=setTimeout(()=>void run(),450);
    };
    const compositionEnd=()=>schedule();
    editor.on('update',schedule);editorDom.addEventListener('compositionend',compositionEnd);
    schedule();
    return()=>{mounted=false;serial++;session.dispose();if(timer)clearTimeout(timer);editor.off('update',schedule);editorDom.removeEventListener('compositionend',compositionEnd);clearHarperStatus(owner);};
  },[editor,key,enabled,retry]);
  // Stable empty data also matters while disabled: a fresh Map each render
  // would retrigger the decorations effect and its state publication.
  const vacant=useMemo(()=>empty(key),[key]);
  const visible=enabled&&result.key===key?result:vacant;
  return {...visible,enabled,retry:()=>setRetry(n=>n+1)};
}
