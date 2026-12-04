/** Reference intake never calls appendManuscript or an editor command. */
import { importDocx } from '../domain/docxImport';
import { plainTextFromDoc, parseDoc } from '../domain/editorProjection';
import { MAX_REFERENCE_UNITS, MAX_REFERENCE_TEXT_BYTES } from '../domain/referenceLimits';
import type { ReferenceDocument } from '../domain/documentation';
export async function readReferenceFile(file:File):Promise<ReferenceDocument>{
  if(!/\.(txt|md|markdown|docx)$/i.test(file.name))throw new Error('Use a text, Markdown, or supported prose DOCX reference.');
  if(file.size>32*1024*1024)throw new Error('Reference files must be below 32 MiB.');
  let text:string;let conversions:string[]=[];let format:ReferenceDocument['format']='text';
  if(/\.docx$/i.test(file.name)){
    const parsed=await importDocx(new Uint8Array(await file.arrayBuffer()),false);
    text=parsed.plan.chapters.map(c=>[`# ${c.title}`,...c.scenes.map(s=>{const doc=parseDoc(s.head_json);if(!doc)throw new Error('Invalid converted reference.');return `## ${s.title}\n\n${plainTextFromDoc(doc)}`;})].join('\n\n')).join('\n\n');
    conversions=['This is a text reference copy, not a layout-preserving Word document. Keep the original file.',...parsed.warnings];format='docx';
  }else{
    if(file.size>MAX_REFERENCE_TEXT_BYTES)throw new Error(`Text references support files up to ${MAX_REFERENCE_TEXT_BYTES.toLocaleString()} bytes. Split a larger document; nothing was truncated.`);
    text=(await file.text()).replace(/^\uFEFF/,'');format=/\.md|\.markdown$/i.test(file.name)?'markdown':'text';
  }
  if(!text.trim())throw new Error('The reference has no readable text.');
  if(text.includes('\0'))throw new Error('This file contains null characters. Export it as UTF-8 text and try again.');
  if(text.length>MAX_REFERENCE_UNITS)throw new Error(`Each reference supports up to ${MAX_REFERENCE_UNITS.toLocaleString()} text units. Split a larger document; nothing was silently truncated.`);
  return {id:crypto.randomUUID(),name:file.name.slice(0,500),text,revision:1,imported_at:Date.now(),format,conversions};
}
