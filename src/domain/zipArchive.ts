/** Small bounded ZIP container for prose interchange. No disk extraction,
 * executable formats, encryption, ZIP64, split archives or path traversal. */
const encoder=new TextEncoder(),decoder=new TextDecoder('utf-8',{fatal:true});
const MAX_ARCHIVE=32*1024*1024,MAX_EXPANDED=64*1024*1024;
export function crc32(data:Uint8Array):number {let crc=0xffffffff;for(const byte of data){crc^=byte;for(let b=0;b<8;b++)crc=(crc>>>1)^((crc&1)?0xedb88320:0);}return (crc^0xffffffff)>>>0;}
const safeName=(name:string)=>!!name&&!name.includes('\\')&&!name.startsWith('/')&&!name.includes('\0')&&!name.split('/').some(p=>p==='..'||p==='.')&&!/^[a-z]:/i.test(name);
function join(parts:Uint8Array[]):Uint8Array{const result=new Uint8Array(parts.reduce((n,p)=>n+p.length,0));let offset=0;for(const p of parts){result.set(p,offset);offset+=p.length;}return result;}
/** STORE makes the package reproducible and keeps EPUB's first mimetype entry uncompressed. */
export function writeZip(entries:Array<{name:string;data:string|Uint8Array}>):Uint8Array {
  if(entries.length>5000)throw new Error('Too many book parts.');
  const locals:Uint8Array[]=[],central:Uint8Array[]=[];const names=new Set<string>();let offset=0;
  for(const entry of entries){if(!safeName(entry.name)||names.has(entry.name))throw new Error('Unsafe or duplicate book part.');names.add(entry.name);
    const name=encoder.encode(entry.name),data=typeof entry.data==='string'?encoder.encode(entry.data):entry.data;
    if(name.length>65535||offset+data.length>MAX_ARCHIVE)throw new Error('Book exceeds the 32 MiB interchange limit.');
    const crc=crc32(data),local=new Uint8Array(30+name.length),v=new DataView(local.buffer);
    v.setUint32(0,0x04034b50,true);v.setUint16(4,20,true);v.setUint16(6,0x800,true);v.setUint16(12,0x21,true);
    v.setUint32(14,crc,true);v.setUint32(18,data.length,true);v.setUint32(22,data.length,true);v.setUint16(26,name.length,true);local.set(name,30);
    const header=new Uint8Array(46+name.length),h=new DataView(header.buffer);h.setUint32(0,0x02014b50,true);h.setUint16(4,20,true);h.setUint16(6,20,true);h.setUint16(8,0x800,true);h.setUint16(14,0x21,true);h.setUint32(16,crc,true);h.setUint32(20,data.length,true);h.setUint32(24,data.length,true);h.setUint16(28,name.length,true);h.setUint32(42,offset,true);header.set(name,46);
    locals.push(local,data);central.push(header);offset+=local.length+data.length;
  }
  const directory=join(central),end=new Uint8Array(22),e=new DataView(end.buffer);e.setUint32(0,0x06054b50,true);e.setUint16(8,entries.length,true);e.setUint16(10,entries.length,true);e.setUint32(12,directory.length,true);e.setUint32(16,offset,true);
  const result=join([...locals,directory,end]);if(result.length>MAX_ARCHIVE)throw new Error('Book exceeds the interchange limit.');return result;
}
export interface ZipPart {name:string;size:number;read:()=>Promise<Uint8Array>;text:()=>Promise<string>}
export function readZip(input:Uint8Array):Map<string,ZipPart>{
  if(input.length>MAX_ARCHIVE||input.length<22)throw new Error('Choose a ZIP-based DOCX under 32 MiB.');
  const v=new DataView(input.buffer,input.byteOffset,input.byteLength);let end=-1;
  for(let i=input.length-22;i>=Math.max(0,input.length-65557);i--){if(v.getUint32(i,true)===0x06054b50&&i+22+v.getUint16(i+20,true)===input.length){end=i;break;}}
  if(end<0||v.getUint16(end+4,true)||v.getUint16(end+6,true))throw new Error('Unsupported or damaged ZIP package.');
  const count=v.getUint16(end+10,true),start=v.getUint32(end+16,true),size=v.getUint32(end+12,true);
  if(count===65535||count>5000||v.getUint16(end+8,true)!==count||start+size!==end)throw new Error('ZIP64, multipart, or inconsistent archives are unsupported.');
  const parts=new Map<string,ZipPart>();let offset=start,total=0;
  for(let n=0;n<count;n++){
    if(offset+46>end||v.getUint32(offset,true)!==0x02014b50)throw new Error('Invalid ZIP directory.');
    const flags=v.getUint16(offset+8,true),method=v.getUint16(offset+10,true),crc=v.getUint32(offset+16,true),compressed=v.getUint32(offset+20,true),expanded=v.getUint32(offset+24,true),nameLen=v.getUint16(offset+28,true),extra=v.getUint16(offset+30,true),comment=v.getUint16(offset+32,true),local=v.getUint32(offset+42,true);
    if(flags&1||![0,8].includes(method)||offset+46+nameLen+extra+comment>end||v.getUint16(offset+34,true))throw new Error('Encrypted or unsupported ZIP entry.');
    const name=decoder.decode(input.subarray(offset+46,offset+46+nameLen));
    if(!safeName(name)||parts.has(name)||expanded>MAX_EXPANDED||(total+=expanded)>MAX_EXPANDED||local+30>start||v.getUint32(local,true)!==0x04034b50)throw new Error('Unsafe, duplicate, oversized, or damaged ZIP entry.');
    const localNameLength=v.getUint16(local+26,true),dataStart=local+30+localNameLength+v.getUint16(local+28,true);
    if(dataStart+compressed>start||v.getUint16(local+8,true)!==method||v.getUint16(local+6,true)!==flags||decoder.decode(input.subarray(local+30,local+30+localNameLength))!==name)throw new Error('ZIP header disagrees with its directory.');
    let cached:Promise<Uint8Array>|null=null;
    const read=()=>cached??=(async()=>{
      const data=input.slice(dataStart,dataStart+compressed);let result:Uint8Array;
      if(method===0)result=data;
      else {
        let stream:DecompressionStream;try{stream=new DecompressionStream('deflate-raw');}catch{throw new Error('This webview cannot decompress DOCX. Use a current desktop webview, or import plain text.');}
        const reader=new Blob([data]).stream().pipeThrough(stream).getReader(),chunks:Uint8Array[]=[];let bytes=0;
        try{for(;;){const next=await reader.read();if(next.done)break;bytes+=next.value.length;if(bytes>expanded||bytes>MAX_EXPANDED)throw new Error('Expanded DOCX exceeds its declared limit.');chunks.push(next.value);}result=join(chunks);}
        finally{void reader.cancel().catch(()=>{});reader.releaseLock();}
      }
      if(result.length!==expanded||crc32(result)!==crc)throw new Error('Corrupt DOCX package part.');return result;
    })();
    parts.set(name,{name,size:expanded,read,text:async()=>decoder.decode(await read())});offset+=46+nameLen+extra+comment;
  }
  if(offset!==end)throw new Error('Unexpected ZIP directory data.');return parts;
}
