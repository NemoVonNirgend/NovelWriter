/** Local assets only. The app never downloads a grammar engine at first use.
 * An application-owned worker runs Harper LocalLinter off the UI thread. Unlike
 * an RPC-only dispose, owner.terminate also works after a WASM crash or timeout. */
import {HARPER_VERSION,HARPER_PROTOCOL} from './harperContract';
import type {GrammarEngine,GrammarDialect,LintConfig,RawHarperIssue} from './harperContract';
export type WorkerPort = Pick<Worker,'postMessage'|'terminate'|'onmessage'|'onerror'|'onmessageerror'>;
export class GrammarUnavailable extends Error {readonly code:'missing'|'runtime';constructor(message:string,code:'missing'|'runtime'='runtime'){super(message);this.code=code;this.name='GrammarUnavailable';}}
export class HarperWorkerClient implements GrammarEngine {
  defaults:LintConfig={};
  private next=0;private stopped=false;
  private pending=new Map<number,{resolve:(x:unknown)=>void;reject:(e:Error)=>void;timer:ReturnType<typeof setTimeout>}>();
  private readonly worker:WorkerPort; private readonly timeoutMs:number;
  constructor(worker:WorkerPort,timeoutMs=12000){
    this.worker=worker;this.timeoutMs=timeoutMs;
    worker.onmessage=e=>{
      const msg=e.data as {id?:unknown;ok?:unknown;result?:unknown;error?:unknown;protocol?:unknown};
      if(!msg||msg.protocol!==HARPER_PROTOCOL||!Number.isSafeInteger(msg.id)){this.fail('Offline grammar returned an invalid worker message.');return;}
      const slot=this.pending.get(msg.id as number);if(!slot)return;
      clearTimeout(slot.timer);this.pending.delete(msg.id as number);
      if(msg.ok===true)slot.resolve(msg.result);
      else if(msg.ok===false)slot.reject(new GrammarUnavailable('Offline grammar could not complete this operation. No correction was applied.'));
      else {slot.reject(new GrammarUnavailable('Offline grammar returned an invalid worker outcome.'));this.fail('Offline grammar returned an invalid worker outcome.');}
    };
    worker.onerror=()=>this.fail('Offline grammar worker failed. Writing and saving remain available.');
    worker.onmessageerror=()=>this.fail('Offline grammar worker could not return its result.');
  }
  async setup():Promise<void>{
    const result=await this.request('init',{version:HARPER_VERSION},30000) as {version?:unknown;defaults?:unknown};
    if(!result||result.version!==HARPER_VERSION||!result.defaults||typeof result.defaults!=='object'||Array.isArray(result.defaults)){
      this.fail('Installed grammar assets do not match the pinned version.');throw new GrammarUnavailable('Installed grammar assets do not match the pinned version.');
    }
    this.defaults=result.defaults as LintConfig;
  }
  async configure(dialect:GrammarDialect,config:LintConfig):Promise<void>{await this.request('configure',{dialect,config});}
  async lint(text:string):Promise<RawHarperIssue[]>{return await this.request('lint',{text}) as RawHarperIssue[];}
  private request(kind:string,payload:unknown,timeout=this.timeoutMs):Promise<unknown>{
    if(this.stopped)return Promise.reject(new GrammarUnavailable('Offline grammar worker is closed.'));
    if(this.pending.size>=2)return Promise.reject(new GrammarUnavailable('Offline grammar request limit reached.'));
    return new Promise((resolve,reject)=>{
      const id=++this.next;
      const timer=setTimeout(()=>this.fail('Offline grammar timed out. The worker was stopped; no text was changed.'),timeout);
      this.pending.set(id,{resolve,reject,timer});
      try{this.worker.postMessage({protocol:HARPER_PROTOCOL,id,kind,payload});}
      catch{this.fail('Offline grammar could not start.');}
    });
  }
  private fail(message:string):void{
    if(this.stopped)return;this.stopped=true;
    this.worker.onmessage=null;this.worker.onerror=null;this.worker.onmessageerror=null;this.worker.terminate();
    for(const slot of this.pending.values()){clearTimeout(slot.timer);slot.reject(new GrammarUnavailable(message));}this.pending.clear();
  }
  dispose():void{this.fail('Offline grammar request cancelled.');}
}
export async function createHarperEngine(signal?:AbortSignal):Promise<GrammarEngine>{
  if(signal?.aborted)throw new GrammarUnavailable('Offline grammar request cancelled.');
  const base=new URL('offline-grammar/',document.baseURI);
  if(base.origin!==location.origin)throw new GrammarUnavailable('Offline grammar assets must be local.');
  const abort=new AbortController(),timer=setTimeout(()=>abort.abort(),10000);
  let ownedClient:HarperWorkerClient|null=null;
  const cancel=()=>{abort.abort();ownedClient?.dispose();};
  signal?.addEventListener('abort',cancel,{once:true});
  try{
    const response=await fetch(new URL('manifest.json',base),{signal:abort.signal,cache:'no-store',redirect:'error',credentials:'omit'});
    if(!response.ok)throw new GrammarUnavailable('Harper is not bundled in this build. Limited local checks remain available.','missing');
    const data=await response.text();if(data.length>200000)throw new GrammarUnavailable('Offline grammar manifest is invalid.');
    const manifest=JSON.parse(data);
    if(manifest.status!=='ready')throw new GrammarUnavailable('Harper is not bundled in this build. Limited local checks remain available.','missing');
    if(manifest.version!==HARPER_VERSION||manifest.protocol!==HARPER_PROTOCOL||manifest.worker!=='grammar-worker.mjs')
      throw new GrammarUnavailable('Offline grammar assets need to be rebuilt for this version.');
    if(signal?.aborted)throw new GrammarUnavailable('Offline grammar request cancelled.');
    const client=new HarperWorkerClient(new Worker(new URL(manifest.worker,base),{type:'module',name:'novel-editor-offline-grammar'}));
    ownedClient=client;
    try{await client.setup();if(signal?.aborted)throw new GrammarUnavailable('Offline grammar request cancelled.');return client;}catch(e){client.dispose();throw e;}
  }catch(e){if(e instanceof GrammarUnavailable)throw e;throw new GrammarUnavailable('Offline grammar assets could not load. No remote fallback was used.');}
  finally{clearTimeout(timer);signal?.removeEventListener('abort',cancel);}
}
