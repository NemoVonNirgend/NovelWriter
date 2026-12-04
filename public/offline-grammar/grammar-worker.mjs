/** App-owned worker, not the editor thread. Built distribution modules below
 * are copied from the exact npm package by prepare-harper.mjs. No runtime CDN.
 * LocalLinter runs inside this dedicated Worker so terminate() can stop a crash
 * or stuck call without awaiting an upstream RPC queue's disposal. */
import {LocalLinter, Dialect} from './engine/index.js';
import {binary} from './engine/binary.js';
const VERSION='2.13.0',PROTOCOL=1;
let linter=null,defaults=null,configured=false,serial=Promise.resolve();
const dialects={'en-US':Dialect.American,'en-GB':Dialect.British,'en-CA':Dialect.Canadian,'en-AU':Dialect.Australian};
const free=value=>{if(value&&typeof value.free==='function')value.free();};
async function handle(kind,payload){
  if(kind==='init'){
    if(payload?.version!==VERSION||linter)throw new Error('init');
    linter=new LocalLinter({binary,dialect:Dialect.American});await linter.setup();
    defaults=await linter.getDefaultLintConfig();
    if(!Object.hasOwn(defaults,'SpellCheck'))throw new Error('config');
    return {version:VERSION,defaults};
  }
  if(!linter||!defaults)throw new Error('uninitialized');
  if(kind==='configure'){
    const {dialect,config}=payload??{};
    if(!Object.hasOwn(dialects,dialect)||!config||typeof config!=='object'||Array.isArray(config)||config.SpellCheck!==false)throw new Error('config');
    const keys=Object.keys(defaults);
    if(keys.length!==Object.keys(config).length||keys.some(k=>!Object.hasOwn(config,k)||![null,true,false].includes(config[k])))throw new Error('config');
    await linter.setDialect(dialects[dialect]);await linter.setLintConfig(config);configured=true;return null;
  }
  if(kind!=='lint'||!configured||typeof payload?.text!=='string'||payload.text.length>12000)throw new Error('scope');
  // Never isolate guessed non-English portions, parse prose as Markdown, or
  // suppress overlapping findings before the application's review controls.
  const grouped=await linter.organizedLints(payload.text,{language:'plaintext',dedup:false,isolateEnglish:false});
  const out=[];
  try{
    for(const [rule,lints] of Object.entries(grouped))for(const lint of lints){
      let span=null,suggestions=[];
      try{
        span=lint.span();suggestions=lint.suggestions();
        if(rule!=='SpellCheck')out.push({rule,start:span.start,end:span.end,message:lint.message(),
          suggestions:suggestions.slice(0,16).map(s=>({kind:s.kind(),text:s.get_replacement_text()}))});
      }finally{free(span);for(const s of suggestions)free(s);}
    }
    if(out.length>128)throw new Error('limit');return out;
  }finally{for(const lints of Object.values(grouped))for(const lint of lints)free(lint);}
}
self.onmessage=event=>{
  const {protocol,id,kind,payload}=event.data??{};
  if(protocol!==PROTOCOL||!Number.isSafeInteger(id))return;
  serial=serial.then(async()=>{
    try{const result=await handle(kind,payload);self.postMessage({protocol:PROTOCOL,id,ok:true,result});}
    catch{self.postMessage({protocol:PROTOCOL,id,ok:false,error:'grammar_operation_failed'});}
  });
};
