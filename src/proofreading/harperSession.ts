/** Serial, bounded local grammar owner. A cancelled generation cannot publish
 * into another draft, scene, dialect, preference set, or project instance. */
import {fictionConfig,mapHarperIssues,GRAMMAR_LIMITS,HARPER_POLICY,HARPER_VERSION} from './harperContract';
import type {GrammarEngine,GrammarDialect} from './harperContract';
import type {GrammarException} from '../domain/proofPreferences';
import type {ProofIssue} from './types';
export interface GrammarBlock {id:string;text:string}
export interface GrammarResult {blocks:Map<string,ProofIssue[]>; skipped:string[]; checked:number; rules:string[]}
export class GrammarCancelled extends Error {constructor(){super('Offline grammar request retired.');this.name='GrammarCancelled';}}
export class HarperSession {
  private serial:Promise<unknown>=Promise.resolve();
  private readonly abort=new AbortController();
  private loading:Promise<GrammarEngine>|null=null;
  private engine:GrammarEngine|null=null;
  private retired=false;
  private generation=0;
  private cache=new Map<string,{issues:ProofIssue[];units:number}>();
  private units=0;
  private readonly factory:(signal?:AbortSignal)=>Promise<GrammarEngine>;
  readonly owner:string; private readonly dialect:GrammarDialect; private readonly exceptions:readonly GrammarException[];
  constructor(factory:(signal?:AbortSignal)=>Promise<GrammarEngine>,owner:string,dialect:GrammarDialect,exceptions:readonly GrammarException[]){this.factory=factory;this.owner=owner;this.dialect=dialect;this.exceptions=exceptions.map(x=>({...x}));}
  invalidate():void{this.generation++;}
  dispose():void{if(this.retired)return;this.retired=true;this.abort.abort();this.generation++;this.engine?.dispose();this.engine=null;this.cache.clear();this.units=0;}
  async check(blocks:readonly GrammarBlock[],current:()=>boolean=()=>true):Promise<GrammarResult>{
    const generation=this.generation;
    const valid=()=>!this.retired&&generation===this.generation&&current();
    const assert=()=>{if(!valid())throw new GrammarCancelled();};
    const snapshot=blocks.map(b=>({id:b.id,text:b.text}));
    if(snapshot.some(b=>typeof b.id!=='string'||typeof b.text!=='string')||new Set(snapshot.map(b=>b.id)).size!==snapshot.length)
      throw new Error('Offline grammar requires unique block identities.');
    const run=async()=>{
      assert();
      if(!this.loading)this.loading=this.factory(this.abort.signal).then(async engine=>{
        if(this.retired){engine.dispose();throw new GrammarCancelled();}
        this.engine=engine;
        try{await engine.configure(this.dialect,fictionConfig(engine.defaults,this.exceptions));}
        catch(e){engine.dispose();this.engine=null;throw e;}
        if(this.retired){engine.dispose();throw new GrammarCancelled();}return engine;
      });
      const engine=await this.loading;assert();
      const result:GrammarResult={blocks:new Map(),skipped:[],checked:0,rules:Object.keys(engine.defaults)};
      let units=0;
      for(let i=0;i<snapshot.length;i++){
        assert();const block=snapshot[i];
        if(i>=GRAMMAR_LIMITS.blocks||block.text.length>GRAMMAR_LIMITS.blockUnits||units+block.text.length>GRAMMAR_LIMITS.passUnits){result.skipped.push(block.id);continue;}
        units+=block.text.length;
        if(!block.text.trim()){result.blocks.set(block.id,[]);continue;}
        const key=JSON.stringify([HARPER_VERSION,HARPER_POLICY,this.dialect,block.text]);
        let entry=this.cache.get(key);
        if(entry){this.cache.delete(key);this.cache.set(key,entry);}
        else{
          const raw=await engine.lint(block.text);assert();
          entry={issues:mapHarperIssues(block.text,raw).filter(i=>!this.exceptions.some(e=>e.producer==='harper'&&e.rule===i.rule)),units:block.text.length};
          this.cache.set(key,entry);this.units+=entry.units;
          while(this.cache.size>GRAMMAR_LIMITS.cacheEntries||this.units>GRAMMAR_LIMITS.cacheUnits){const oldest=this.cache.keys().next().value!;this.units-=this.cache.get(oldest)!.units;this.cache.delete(oldest);}
        }
        result.blocks.set(block.id,entry.issues.map(i=>({...i,fixes:i.fixes?[...i.fixes]:undefined})));result.checked++;
      }
      assert();return result;
    };
    const promise=this.serial.then(run);this.serial=promise.catch(()=>undefined);return promise;
  }
}
