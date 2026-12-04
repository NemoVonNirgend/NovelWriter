/** Prose-only DOCX import. Unsupported narrative-bearing constructs are
 * rejected, not silently flattened. No relationship target is fetched. */
import { readZip } from './zipArchive';
import type { TiptapNode } from './editorProjection';
import { inlineTextOf } from './editorProjection';
import { validateManuscriptPlan } from './manuscriptTransfer';
import type { ManuscriptPlan, ImportedChapter } from './manuscriptTransfer';
const W='http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const children=(e:Element,name:string)=>Array.from(e.children).filter(x=>x.namespaceURI===W&&x.localName===name);
const child=(e:Element|undefined,name:string)=>e?children(e,name)[0]:undefined;
const val=(e:Element|undefined)=>e?.getAttributeNS(W,'val')??'';
function parseXML(text:string):Document{if(/<!DOCTYPE|<!ENTITY/i.test(text))throw new Error('DOCX XML entities and document types are unsupported.');const xml=new DOMParser().parseFromString(text,'application/xml');if(xml.getElementsByTagName('parsererror').length)throw new Error('Invalid DOCX XML.');return xml;}
type Marks=NonNullable<TiptapNode['marks']>;
function applyProps(base:Marks,props:Element|undefined,warnings:Set<string>):Marks{
  let marks=structuredClone(base);if(!props)return marks;
  for(const [name,type] of [['b','bold'],['i','italic'],['strike','strike']] as const){const n=child(props,name);if(n){marks=marks.filter(m=>m.type!==type);if(!['0','false','off'].includes(val(n)))marks.push({type});}}
  if(val(child(props,'rStyle'))==='NovelCode'&&!marks.some(m=>m.type==='code'))marks.push({type:'code'});
  {const u=child(props,'u');if(u){marks=marks.filter(m=>m.type!=='underline');if(!['none','0','false','off'].includes(val(u)))marks.push({type:'underline'});}}
  if(child(props,'vanish'))throw new Error('The document contains hidden text. Make its intended visibility explicit before importing.');
  if(child(props,'vertAlign')&&!['','baseline'].includes(val(child(props,'vertAlign'))))throw new Error('Superscript/subscript is unsupported in this prose importer.');
  if(['color','highlight','rFonts','sz'].some(name=>child(props,name)))warnings.add('Fonts, sizes, colours and page layout are normalized to the editor’s manuscript style.');
  return marks;
}
export async function importDocx(bytes:Uint8Array,detectChapters=true):Promise<{plan:ManuscriptPlan;warnings:string[]}>{
  const zip=readZip(bytes),main=zip.get('word/document.xml');if(!main)throw new Error('DOCX has no supported main document part.');
  if(zip.has('word/vbaProject.bin')||zip.has('EncryptedPackage'))throw new Error('Macro-enabled or encrypted documents are unsupported.');
  const doc=parseXML(await main.text());if(doc.documentElement.namespaceURI!==W)throw new Error('Only transitional WordprocessingML DOCX is supported. Save a standard DOCX copy in Word or LibreOffice.');
  if(['ins','del','moveFrom','moveTo'].some(tag=>doc.getElementsByTagNameNS(W,tag).length))throw new Error('This document contains tracked changes. If it is your editor’s marked-up copy of a file this app exported, use Book → Import editor’s changes… to review them. Otherwise accept or reject the changes in Word first; nothing has been imported.');
  const forbidden=['tbl','drawing','pict','object','altChunk','txbxContent','footnoteReference','endnoteReference','fldSimple','instrText','sym'];
  for(const tag of forbidden)if(doc.getElementsByTagNameNS(W,tag).length)throw new Error(`DOCX contains unsupported ${tag} content. Resolve fields, notes, tables or embedded objects in a copy first; nothing has been imported.`);
  const warnings=new Set<string>();
  if(zip.has('word/comments.xml'))warnings.add('Word comments are not imported. Keep the original document for comment history.');
  if([...zip.keys()].some(n=>/^word\/(header|footer)\d*\.xml$/.test(n)))warnings.add('Headers, footers and page numbers are not manuscript body text and are excluded.');
  const styles=new Map<string,Element>();
  const styleDoc=zip.has('word/styles.xml')?parseXML(await zip.get('word/styles.xml')!.text()):null;
  if(styleDoc)for(const e of Array.from(styleDoc.getElementsByTagNameNS(W,'style')))styles.set(e.getAttributeNS(W,'styleId')??'',e);
  const defaults=applyProps([],child(child(child(styleDoc?.documentElement,'docDefaults'),'rPrDefault'),'rPr'),warnings);
  const ownFormat=styles.has('NovelChapter');
  const applyStyle=(name:string,base:Marks,visited=new Set<string>()):Marks=>{if(!name)return structuredClone(base);if(visited.has(name)||visited.size>30)throw new Error('Cyclic or excessively deep DOCX styles.');visited.add(name);const style=styles.get(name);return style?applyProps(applyStyle(val(child(style,'basedOn')),base,visited),child(style,'rPr'),warnings):structuredClone(base);};
  const styleIsNumbered=(name:string,seen=new Set<string>()):boolean=>{if(!name)return false;if(seen.has(name)||seen.size>30)throw new Error('Cyclic or excessively deep DOCX styles.');seen.add(name);const style=styles.get(name);return !!style&&(!!child(child(style,'pPr'),'numPr')||styleIsNumbered(val(child(style,'basedOn')),seen));};
  const plan:ManuscriptPlan={chapters:[]};let chapter:ImportedChapter={chapter_id:crypto.randomUUID(),title:'Imported chapter',scenes:[]};let blocks:TiptapNode[]=[],sceneTitle='Scene 1';
  const finishScene=()=>{if(blocks.length){chapter.scenes.push({scene_id:crypto.randomUUID(),title:sceneTitle,head_json:JSON.stringify({type:'doc',content:blocks})});blocks=[];}sceneTitle=`Scene ${chapter.scenes.length+1}`;};
  const finishChapter=()=>{finishScene();if(chapter.scenes.length)plan.chapters.push(chapter);};
  const body=doc.getElementsByTagNameNS(W,'body')[0];if(!body)throw new Error('DOCX body is absent.');let units=0;
  for(const p of Array.from(body.children)){
    if(p.namespaceURI!==W)throw new Error('Unsupported document body namespace.');if(p.localName==='sectPr')continue;if(p.localName!=='p')throw new Error(`Unsupported body structure: ${p.localName}.`);
    const props=child(p,'pPr'),style=val(child(props,'pStyle'));
    if(child(props,'numPr')||styleIsNumbered(style||'Normal'))throw new Error('Numbered/bulleted lists require an explicit plain-text conversion before import.');
    const base=applyStyle(style||'Normal',defaults),content:TiptapNode[]=[];
    const walk=(node:Element)=>{for(const e of Array.from(node.children)){
      if(e.namespaceURI!==W)throw new Error('Unsupported alternate document content.');
      if(e.localName==='r'){
        const rp=child(e,'rPr'),runStyle=val(child(rp,'rStyle'));
        const marks=applyProps(applyStyle(runStyle,base),rp,warnings);
        for(const item of Array.from(e.children)){
          if(item.namespaceURI!==W)throw new Error('Unsupported run content namespace.');
          if(item.localName==='rPr')continue;
          if(item.localName==='t'){const text=item.textContent??'';if(text)content.push({type:'text',text,...(marks.length?{marks}: {})});}
          else if(item.localName==='br'||item.localName==='cr'){
            if(val(item)==='page'||item.getAttributeNS(W,'type')==='page'){warnings.add('Explicit page breaks are normalized; chapter boundaries come from heading styles.');continue;}
            content.push({type:'hardBreak'});
          }else if(item.localName==='tab')content.push({type:'text',text:'\t',...(marks.length?{marks}: {})});
          else if(item.localName==='noBreakHyphen')content.push({type:'text',text:'\u2011',...(marks.length?{marks}: {})});
          else if(item.localName==='softHyphen')content.push({type:'text',text:'\u00ad',...(marks.length?{marks}: {})});
          else if(!['lastRenderedPageBreak','commentReference'].includes(item.localName))throw new Error(`Unsupported run content: ${item.localName}.`);
        }
      }else if(e.localName==='hyperlink'){warnings.add('Hyperlink display text is retained; external links are not followed or made active.');walk(e);}
      else if(!['pPr','bookmarkStart','bookmarkEnd','proofErr','commentRangeStart','commentRangeEnd','permStart','permEnd'].includes(e.localName))throw new Error(`Unsupported paragraph content: ${e.localName}.`);
    }};walk(p);
    const block:TiptapNode={type:'paragraph',attrs:{id:crypto.randomUUID()},content},text=inlineTextOf(block);units+=text.length;if(units>2_000_000)throw new Error('Import at most 2,000,000 text units at once.');
    if(ownFormat&&['Title','Subtitle','NovelFront','NovelFrontStart','NovelFrontRight','NovelEnd'].includes(style)){warnings.add('Export title-page metadata is not added to manuscript prose.');continue;}
    if(detectChapters&&(style==='NovelChapter'||(!ownFormat&&/^heading\s*1$/i.test(style)))){finishChapter();chapter={chapter_id:crypto.randomUUID(),title:text.slice(0,500)||'Untitled chapter',scenes:[]};sceneTitle='Scene 1';continue;}
    if(style==='NovelScene'){finishScene();sceneTitle=text.slice(0,500)||sceneTitle;continue;}
    if(style==='NovelBreak'||(detectChapters&&/^(?:\*\s*\*\s*\*|#)$/.test(text.trim()))){finishScene();continue;}
    const level=style.match(/^heading\s*([1-6])$/i)?.[1];if(level){block.type='heading';block.attrs!.level=Number(level);}
    // Centred or right-aligned paragraphs and quotation styles are kept; justification is a layout choice and is not.
    const jc=val(child(props,'jc'));if(jc==='center'||jc==='right'||jc==='end')block.attrs!.align=jc==='center'?'center':'right';
    if(!level&&/^(novelquote|quote|intensequote|blocktext|blockquote)$/i.test(style.replace(/\s+/g,'')))block.attrs!.quote=true;
    blocks.push(block);
  }
  finishChapter();validateManuscriptPlan(plan);return {plan,warnings:[...warnings]};
}
