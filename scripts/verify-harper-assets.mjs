#!/usr/bin/env node
/** File correspondence only, not engine quality or native acceptance. */
import {readFile,readdir,lstat} from 'node:fs/promises';
import {resolve,dirname,join,isAbsolute} from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {createHash} from 'node:crypto';
export async function verifyHarperAssets(base, lockFile, workerFile){
  async function inventory(dir,prefix=''){const entries=[];for(const e of await readdir(dir,{withFileTypes:true})){if(e.isSymbolicLink())throw new Error('Symlink in grammar asset tree.');const rel=prefix+e.name;if(e.isDirectory())entries.push(...await inventory(join(dir,e.name),rel+'/'));else if(e.isFile())entries.push(rel);else throw new Error('Non-file grammar artifact.');}return entries;}
  const present=await inventory(base);
  const manifest=JSON.parse(await readFile(join(base,'manifest.json'),'utf8'));
  if(manifest.status!=='ready')throw new Error('BLOCKED: Harper engine assets have not been installed or bundled.');
  if(manifest.version!=='2.13.0'||manifest.protocol!==1||manifest.worker!=='grammar-worker.mjs'||!Array.isArray(manifest.assets)||manifest.assets.length>5000||!manifest.notices?.length)throw new Error('Invalid or unsupported grammar asset manifest.');
  if(!/^sha512-[A-Za-z0-9+/]+=*$/.test(manifest.npm_integrity??'')||!/^[a-f0-9]{64}$/.test(manifest.lock_sha256??''))throw new Error('Missing recorded npm provenance.');
  if(lockFile){
    const bytes=await readFile(lockFile),lock=JSON.parse(bytes.toString('utf8'));
    const entry=lock.packages?.['node_modules/harper.js'];
    if(createHash('sha256').update(bytes).digest('hex')!==manifest.lock_sha256||entry?.version!==manifest.version||entry.integrity!==manifest.npm_integrity||!entry.resolved?.startsWith('https://registry.npmjs.org/harper.js/'))throw new Error('Staged assets do not match the reviewed npm lock.');
  }
  const seen=new Set();let wasm=0;
  for(const a of manifest.assets){
    if(typeof a.path!=='string'||isAbsolute(a.path)||a.path.includes('\\')||a.path.split('/').some(x=>!x||x==='.'||x==='..')||seen.has(a.path))throw new Error('Unsafe or duplicate grammar artifact path.');
    seen.add(a.path);const file=join(base,a.path);if(!(await lstat(file)).isFile())throw new Error('Grammar artifact is not a regular file.');
    const b=await readFile(file);if(a.bytes!==b.length||createHash('sha256').update(b).digest('hex')!==a.sha256)throw new Error(`Grammar artifact checksum mismatch: ${a.path}`);
    if(a.path.endsWith('.wasm')){if(b.subarray(0,4).toString('hex')!=='0061736d')throw new Error('Invalid WASM magic');wasm++;}
  }
  for(const required of ['grammar-worker.mjs','engine/index.js','engine/binary.js'])if(!seen.has(required))throw new Error('Missing required local grammar entry.');
  if(workerFile&&!Buffer.from(await readFile(join(base,'grammar-worker.mjs'))).equals(await readFile(workerFile)))throw new Error('Bundled grammar worker is stale. Run npm run grammar:prepare.');
  for(const n of manifest.notices)if(!seen.has(n.path))throw new Error('Missing recorded license notice.');
  for(const file of present)if(file!=='manifest.json'&&!seen.has(file))throw new Error('Unrecorded grammar asset.');
  if(!wasm)throw new Error('No packaged WebAssembly binary.');
  return {scope:'local artifact correspondence only',version:manifest.version,files:seen.size,wasm};
}
if(process.argv[1]&&import.meta.url===pathToFileURL(resolve(process.argv[1])).href){
  const root=resolve(dirname(fileURLToPath(import.meta.url)),'..');
  verifyHarperAssets(resolve(root,process.argv[2]??'public/offline-grammar'),join(root,'tooling/harper/package-lock.json'),join(root,'tooling/harper/grammar-worker.mjs')).then(x=>console.log(JSON.stringify(x,null,2))).catch(e=>{console.error(e.code==='ENOENT'?'Offline grammar assets are missing. Run npm run grammar:prepare before building.':e.message);process.exitCode=1;});
}
