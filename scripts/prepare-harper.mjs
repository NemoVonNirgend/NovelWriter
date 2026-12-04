#!/usr/bin/env node
/** Build-host only. Never called from the application or on its first launch.
 * npm owns the exact lock and integrity. No invented dependency hashes. */
import {readFile,writeFile,mkdir,readdir,copyFile,rm,rename,mkdtemp,open} from 'node:fs/promises';
import {resolve,dirname,relative,join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {spawnSync} from 'node:child_process';
import {createHash} from 'node:crypto';
const root=resolve(dirname(fileURLToPath(import.meta.url)),'..'),tool=join(root,'tooling/harper');
const VERSION='2.13.0',PROTOCOL=1,destination=join(root,'public/offline-grammar');
const sha=b=>createHash('sha256').update(b).digest('hex');
async function files(dir){const out=[];for(const e of await readdir(dir,{withFileTypes:true})){const p=join(dir,e.name);if(e.isSymbolicLink())throw new Error('Refusing a symlink in grammar assets.');if(e.isDirectory())out.push(...await files(p));else if(e.isFile())out.push(p);}return out;}
async function json(path){return JSON.parse(await readFile(path,'utf8'));}
async function main(){
  await mkdir(join(root,'public'),{recursive:true});
  const guard=await open(join(tool,'.prepare.lock'),'wx');let staging=null,backup=null;
  try{
    const resolveLock=process.argv.includes('--resolve');
    const npm=process.platform==='win32'?'npm.cmd':'npm';
    if(!resolveLock){
      try{await json(join(tool,'package-lock.json'));}catch{throw new Error('No resolved Harper lock exists. Run npm run grammar:prepare -- --resolve on a connected host, then review the generated tooling/harper/package-lock.json.');}
    }
    const env={...process.env};for(const key of ['OPENAI_API_KEY','ANTHROPIC_API_KEY','GOOGLE_API_KEY','GEMINI_API_KEY'])delete env[key];
    const args=resolveLock?['install']:['ci'];
    const install=spawnSync(npm,[...args,'--ignore-scripts','--no-audit','--no-fund'],{cwd:tool,env,stdio:'inherit',shell:process.platform==='win32',timeout:180000});
    if(install.error||install.status!==0)throw new Error('Pinned grammar dependency installation failed. Existing bundled assets were not replaced.');
    const lock=await json(join(tool,'package-lock.json')),pkg=await json(join(tool,'node_modules/harper.js/package.json'));
    const entry=lock.packages?.['node_modules/harper.js'];
    if(pkg.version!==VERSION||entry?.version!==VERSION||!/^sha512-[A-Za-z0-9+/]+=*$/.test(entry.integrity??'')||!entry.resolved?.startsWith('https://registry.npmjs.org/harper.js/'))throw new Error('Unexpected Harper version or missing npm registry integrity.');
    staging=await mkdtemp(join(root,'public/.grammar-stage-'));
    const dist=join(tool,'node_modules/harper.js/dist');
    const engine=join(staging,'engine');
    await mkdir(engine);
    const runtimeFiles=['BinaryModule-S5UABkWQ.js', 'binary.js', 'index.js', 'harper_wasm_bg.wasm', 'harper_wasm_slim_bg.wasm'];
    for(const name of runtimeFiles)await copyFile(join(dist,name),join(engine,name));
    await copyFile(join(tool,'grammar-worker.mjs'),join(staging,'grammar-worker.mjs'));
    // Include actual package notices, not a generated claim of licensing review.
    const notices=[];
    for(const [path,meta] of Object.entries(lock.packages??{})){
      if(!path||!path.startsWith('node_modules/'))continue;
      const dir=join(tool,path);const found=(await readdir(dir)).filter(name=>/^(licen[sc]e|copying|notice)(\.|$|-)/i.test(name));
      if(!found.length)throw new Error(`No distributed license/notice found for ${path}. Obtain and review the exact upstream notice before distributing this asset package.`);
      for(const name of found){const bytes=await readFile(join(dir,name));const target=join(staging,'licenses',path.replaceAll('/','_'),name);await mkdir(dirname(target),{recursive:true});await writeFile(target,bytes);notices.push({package:path,version:meta.version,path:relative(staging,target).replaceAll('\\','/')});}
    }
    if(!notices.length)throw new Error('Missing grammar license notices.');
    for(const name of ['index.js','binary.js'])await readFile(join(staging,'engine',name));
    const assets=[];let wasm=0;
    for(const file of await files(staging)){
      const bytes=await readFile(file);if(file.endsWith('.wasm')){if(bytes.subarray(0,4).toString('hex')!=='0061736d')throw new Error('Invalid WASM artifact.');wasm++;}
      assets.push({path:relative(staging,file).replaceAll('\\','/'),bytes:bytes.length,sha256:sha(bytes)});
    }
    if(!wasm)throw new Error('The distributed package did not include a local WebAssembly binary.');
    await writeFile(join(staging,'manifest.json'),JSON.stringify({status:'ready',version:VERSION,protocol:PROTOCOL,worker:'grammar-worker.mjs',npm_integrity:entry.integrity,lock_sha256:sha(await readFile(join(tool,'package-lock.json'))),assets,notices,verification:'assets staged; actual worker and corpus evaluation still required'},null,2)+'\n');
    backup=await mkdtemp(join(root,'public/.grammar-old-'));await rm(backup,{recursive:true});
    try{await rename(destination,backup);}catch(e){if(e.code==='ENOENT')backup=null;else throw e;}
    try{await rename(staging,destination);staging=null;}catch(e){if(backup){await rename(backup,destination);backup=null;}throw e;}
    if(backup){await rm(backup,{recursive:true,force:true});backup=null;}
    console.log(`Staged Harper ${VERSION}, ${assets.length} local assets. Review the isolated lock, run grammar:verify. No runtime request downloads this engine.`);
  }finally{await guard.close();await rm(join(tool,'.prepare.lock'),{force:true});if(staging)await rm(staging,{recursive:true,force:true});}
}
main().catch(e=>{console.error(e.message);process.exitCode=1;});
