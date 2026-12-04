import type { ProjectState } from './types';
import type { TiptapNode } from './editorProjection';
import { blockAlign, isBlockQuote, parseDoc, validateDocumentProfile } from './editorProjection';
import { sortedScenes } from './workspace';
import { writeZip } from './zipArchive';
/** What a reading copy is made from. Only title, author, language and
 *  includeSceneTitles are required; everything else is optional front and back
 *  matter and presentation. None of it is ever written into the manuscript. */
export interface BookMetadata {
  title:string;author:string;language:string;includeSceneTitles:boolean;
  subtitle?:string;copyright?:string;dedication?:string;epigraph?:string;aboutAuthor?:string;alsoBy?:string;
  /** Name, address, email for a submission manuscript's title page. */
  contact?:string;
  sceneBreak?:SceneBreak;theme?:ExportTheme;
  /** List scene titles under each chapter in the contents (needs includeSceneTitles). */
  tocScenes?:boolean;
  pageSize?:PageSize;
  cover?:CoverImage|null;
}
export type BookFormat='docx'|'epub'|'manuscript'|'print';
export const SCENE_BREAKS=[['asterisks','* * *'],['asterism','⁂'],['diamond','◆'],['rule','A short line'],['blank','A blank line']] as const;
export type SceneBreak=typeof SCENE_BREAKS[number][0];
export const EXPORT_THEMES=[['classic','Classic: serif, indented paragraphs'],['modern','Modern: sans-serif headings, spaced paragraphs'],['compact','Compact: tighter lines, smaller margins']] as const;
export type ExportTheme=typeof EXPORT_THEMES[number][0];
export const PAGE_SIZES=[['trade','Trade paperback, 6 × 9 in','6in 9in'],['digest','Digest, 5.5 × 8.5 in','5.5in 8.5in'],['pocket','Pocket, 5 × 8 in','5in 8in'],['a5','A5','A5'],['letter','Letter','Letter'],['a4','A4','A4']] as const;
export type PageSize=typeof PAGE_SIZES[number][0];
export interface CoverImage {bytes:Uint8Array;type:'image/jpeg'|'image/png'}
export const MAX_COVER_BYTES=8*1024*1024;
/** A JPEG or PNG by its first bytes (the file name is not trusted). */
export function coverImage(bytes:Uint8Array):CoverImage{
  if(bytes.length>MAX_COVER_BYTES)throw new Error('The cover image is too large (8 MB at most).');
  if(bytes.length>3&&bytes[0]===0xff&&bytes[1]===0xd8&&bytes[2]===0xff)return {bytes,type:'image/jpeg'};
  if(bytes.length>8&&[0x89,0x50,0x4e,0x47,0x0d,0x0a,0x1a,0x0a].every((v,i)=>bytes[i]===v))return {bytes,type:'image/png'};
  throw new Error('Use a JPEG or PNG image for the cover.');
}
const ORNAMENT:Record<SceneBreak,string>={asterisks:'* * *',asterism:'⁂',diamond:'◆',rule:'———',blank:''};
const lines=(s?:string)=>(s??'').replace(/\r\n?/g,'\n').split('\n').map(l=>l.trim());
/** Paragraphs of a free-text field: blank lines separate paragraphs. */
const paras=(s?:string)=>(s??'').replace(/\r\n?/g,'\n').split(/\n\s*\n/).map(p=>p.split('\n').map(l=>l.trim()).filter(Boolean).join(' ')).filter(Boolean);
const has=(s?:string)=>!!s?.trim();
/** Rounded the way a submission states it: to the nearest hundred under 10,000 words, else the nearest thousand. */
export function roundedWordCount(words:number):number{return words<10000?Math.max(100,Math.round(words/100)*100):Math.round(words/1000)*1000;}
export const xml=(s:string)=>s.replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&apos;'}[c]!));
// XML 1.0 forbids these control characters; matching them is the point.
// oxlint-disable-next-line no-control-regex
const clean=(s:string)=>{if(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/.test(s)||[...s].some(c=>{const n=c.codePointAt(0)!;return (n>=0xd800&&n<=0xdfff)||n===0xfffe||n===0xffff;}))throw new Error('The manuscript contains XML-incompatible control characters.');return xml(s);};
export function validateBookMetadata(m:BookMetadata){if(!m.title.trim()||m.title.length>500||m.author.length>500||! /^[a-z]{2,3}(?:-[a-z0-9]{2,8})*$/i.test(m.language))throw new Error('Supply a title and a language tag such as en or en-CA.');
  for(const [label,value,max] of [['subtitle',m.subtitle,500],['copyright notice',m.copyright,4000],['dedication',m.dedication,4000],['epigraph',m.epigraph,4000],['note about the author',m.aboutAuthor,12000],['list of other books',m.alsoBy,4000],['contact details',m.contact,1000]] as const)if((value??'').length>max)throw new Error(`The ${label} is too long (${max.toLocaleString()} characters at most).`);
  if(m.sceneBreak&&!(m.sceneBreak in ORNAMENT))throw new Error('Unknown scene break.');if(m.theme&&!EXPORT_THEMES.some(t=>t[0]===m.theme))throw new Error('Unknown theme.');if(m.pageSize&&!PAGE_SIZES.some(t=>t[0]===m.pageSize))throw new Error('Unknown page size.');
}
function chapters(state:ProjectState){const scenes=sortedScenes(state);return state.chapters.filter(c=>!c.deleted).sort((a,b)=>a.order_index-b.order_index).map(c=>({...c,scenes:scenes.filter(s=>s.chapter_id===c.chapter_id).map(s=>{const doc=parseDoc(s.head_json)??{type:'doc',content:[]};if(validateDocumentProfile(doc).length)throw new Error(`Unsupported formatting in ${s.title}.`);return {...s,doc};})}));}
function wordRun(n:TiptapNode):string{
  if(n.type==='hardBreak')return '<w:r><w:br/></w:r>';
  if(n.type!=='text')throw new Error('Unsupported inline content.');
  const marks=n.marks??[];const props=marks.map(m=>m.type==='bold'?'<w:b/>':m.type==='italic'?'<w:i/>':m.type==='underline'?'<w:u w:val="single"/>':m.type==='strike'?'<w:strike/>':m.type==='code'?'<w:rStyle w:val="NovelCode"/>':'').join('');
  return `<w:r>${props?`<w:rPr>${props}</w:rPr>`:''}<w:t xml:space="preserve">${clean(n.text??'')}</w:t></w:r>`;
}
const wordParagraph=(text:string,style:string)=>`<w:p><w:pPr><w:pStyle w:val="${style}"/></w:pPr>${wordRun({type:'text',text})}</w:p>`;
export function exportDocx(state:ProjectState,m:BookMetadata):Uint8Array{
  validateBookMetadata(m);const ornament=ORNAMENT[m.sceneBreak??'asterisks'];
  // Front and back matter use their own styles so the Word importers can tell
  // them from manuscript prose (NovelFrontStart begins a new page).
  const matter=(text:string|undefined,heading?:string)=>{const out:string[]=[];let first=true;const push=(t:string,style='NovelFront')=>{out.push(wordParagraph(t,first?'NovelFrontStart':style));first=false;};if(!has(text))return out;if(heading)push(heading);for(const p of paras(text))push(p);return out;};
  const listed=(text:string|undefined,heading:string)=>{const rows=lines(text).filter(Boolean);return rows.length?[wordParagraph(heading,'NovelFrontStart'),...rows.map(r=>wordParagraph(r,'NovelFront'))]:[];};
  const body=[wordParagraph(m.title,'Title'),...(has(m.subtitle)?[wordParagraph(m.subtitle!.trim(),'Subtitle')]:[]),...(m.author?[wordParagraph(m.author,'Subtitle')]:[]),
    ...(has(m.copyright)?lines(m.copyright).filter(Boolean).map((l,i)=>wordParagraph(l,i?'NovelFront':'NovelFrontStart')):[]),...matter(m.dedication),...matter(m.epigraph)];
  for(const c of chapters(state)){body.push(wordParagraph(c.title,'NovelChapter'));for(const [i,s] of c.scenes.entries()){
    if(m.includeSceneTitles)body.push(wordParagraph(s.title,'NovelScene'));else if(i)body.push(wordParagraph(ornament,'NovelBreak'));
    // Alignment is a direct paragraph property; a block quote is its own indented style.
    for(const b of s.doc.content??[]){const align=blockAlign(b);body.push(`<w:p><w:pPr><w:pStyle w:val="${b.type==='heading'?`Heading${Number(b.attrs?.level??2)}`:isBlockQuote(b)?'NovelQuote':'Normal'}"/>${align?`<w:jc w:val="${align}"/>`:''}</w:pPr>${(b.content??[]).map(wordRun).join('')}</w:p>`);}
  }}
  body.push(...matter(m.aboutAuthor,'About the author'),...listed(m.alsoBy,`Also by ${m.author||'the author'}`));
  const styles=`<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="Times New Roman" w:hAnsi="Times New Roman"/><w:sz w:val="24"/><w:lang w:val="${clean(m.language)}"/></w:rPr></w:rPrDefault><w:pPrDefault><w:pPr><w:spacing w:line="480" w:lineRule="auto"/></w:pPr></w:pPrDefault></w:docDefaults><w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/><w:pPr><w:ind w:firstLine="720"/></w:pPr></w:style>${['Title','Subtitle','NovelChapter','NovelScene','NovelBreak','NovelFront','NovelFrontStart',...Array.from({length:6},(_,i)=>`Heading${i+1}`)].map(style=>`<w:style w:type="paragraph" w:styleId="${style}"><w:name w:val="${style}"/><w:basedOn w:val="Normal"/><w:pPr><w:ind w:firstLine="0"/>${style==='NovelChapter'?'<w:pageBreakBefore/><w:keepNext/><w:jc w:val="center"/>':style==='NovelFrontStart'?'<w:pageBreakBefore/><w:jc w:val="center"/>':style==='NovelFront'||style==='Title'||style==='Subtitle'?'<w:jc w:val="center"/>':style==='NovelBreak'?'<w:jc w:val="center"/>':style.startsWith('Heading')||style==='NovelScene'?'<w:keepNext/>':''}</w:pPr><w:rPr>${style!=='NovelBreak'&&style!=='Subtitle'&&!style.startsWith('NovelFront')?'<w:b/>':''}</w:rPr></w:style>`).join('')}<w:style w:type="paragraph" w:styleId="NovelQuote"><w:name w:val="NovelQuote"/><w:basedOn w:val="Normal"/><w:pPr><w:ind w:left="720" w:right="720" w:firstLine="0"/></w:pPr></w:style><w:style w:type="character" w:styleId="NovelCode"><w:name w:val="Code"/><w:rPr><w:rFonts w:ascii="Courier New" w:hAnsi="Courier New"/></w:rPr></w:style></w:styles>`;
  return writeZip([
    {name:'[Content_Types].xml',data:'<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/><Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/></Types>'},
    {name:'_rels/.rels',data:'<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>'},
    {name:'word/document.xml',data:`<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${body.join('')}<w:sectPr><w:pgSz w:w="12240" w:h="15840"/><w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440"/></w:sectPr></w:body></w:document>`},
    {name:'word/styles.xml',data:styles},
    {name:'word/_rels/document.xml.rels',data:'<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rIdStyles" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>'},
  ]);
}
/** Blocks as (X)HTML shared by the EPUB and print exports: aligned blocks get a
 * class, and consecutive quoted paragraphs become one <blockquote>. */
export function htmlBlocks(blocks:TiptapNode[],inline:(n:TiptapNode)=>string):string{
  let out='',quoting=false;
  for(const b of blocks){
    const quote=isBlockQuote(b),align=blockAlign(b);
    if(quote!==quoting){out+=quote?'<blockquote>':'</blockquote>';quoting=quote;}
    const tag=b.type==='heading'?`h${Math.min(6,Math.max(2,Number(b.attrs?.level??2)))}`:'p';
    out+=`<${tag}${align?` class="${align}"`:''}>${(b.content??[]).map(inline).join('')}</${tag}>`;
  }
  return out+(quoting?'</blockquote>':'');
}
function htmlInline(n:TiptapNode):string{
  if(n.type==='hardBreak')return '<br/>';let text=clean(n.text??'');for(const m of n.marks??[]){if(m.type==='underline'){text=`<span class="underline">${text}</span>`;continue;}const tag={bold:'strong',italic:'em',strike:'s',code:'code'}[m.type];if(tag)text=`<${tag}>${text}</${tag}>`;}return text;
}
const THEME_CSS:Record<ExportTheme,string>={
  classic:'body{font-family:serif;line-height:1.5}p{margin:0;text-indent:1.3em}h1,h2,h3{font-family:serif}',
  modern:'body{font-family:serif;line-height:1.55}p{margin:0 0 .7em;text-indent:0}h1,h2,h3{font-family:sans-serif;font-weight:600;letter-spacing:.02em}',
  compact:'body{font-family:serif;line-height:1.35}p{margin:0;text-indent:1.1em}h1,h2,h3{font-family:serif}h1{font-size:1.4em}',
};
const SHARED_CSS='h1,h2,h3{break-after:avoid;page-break-after:avoid}p{orphans:2;widows:2}h1+p,h2+p,h3+p,.scene-break+p,.scene-ornament+p{text-indent:0}'
  +'hr.scene-break{border:0;border-top:1px solid;width:20%;margin:1.5em auto}hr.scene-break.quiet{border:0;height:0;margin:0}.scene-ornament{text-align:center;text-indent:0;margin:1em 0}.scene-gap{margin:0;height:1.5em}'
  +'.matter{text-align:center}.matter p{text-indent:0;margin:0 0 .6em}.matter.left{text-align:left}.title-page{text-align:center}.title-page p{text-indent:0}.title-page .subtitle{font-style:italic}.dedication,.epigraph{margin-top:25%;font-style:italic}.copyright{font-size:.85em;margin-top:40%}'
  +'code{font-family:monospace}.underline{text-decoration:underline}.center{text-align:center;text-indent:0}.right{text-align:right;text-indent:0}blockquote{margin:1em 2em}blockquote p{text-indent:0;margin:0 0 .5em}';
/** A scene break a screen reader announces as a separator. A visible ornament
 *  is decoration, so it is hidden from assistive technology and the <hr> speaks
 *  for it. */
function sceneBreakHtml(kind:SceneBreak):string{
  if(kind==='rule')return '<hr class="scene-break"/>';
  if(kind==='blank')return '<hr class="scene-break quiet"/><p class="scene-gap" aria-hidden="true"> </p>';
  return `<hr class="scene-break quiet"/><p class="scene-ornament" aria-hidden="true">${clean(ORNAMENT[kind])}</p>`;
}
interface MatterPage {id:string;title:string;type:string;html:string;toc:boolean}
/** Front and back matter as small HTML pages shared by the EPUB and print exports. */
function matterPages(m:BookMetadata):{front:MatterPage[];back:MatterPage[]}{
  const p=(t:string)=>`<p>${clean(t)}</p>`;
  const front:MatterPage[]=[{id:'title',title:m.title,type:'titlepage',toc:false,html:`<section class="title-page" epub:type="titlepage"><h1>${clean(m.title)}</h1>${has(m.subtitle)?`<p class="subtitle">${clean(m.subtitle!.trim())}</p>`:''}${m.author?`<p class="author">${clean(m.author)}</p>`:''}</section>`}];
  if(has(m.copyright))front.push({id:'copyright',title:'Copyright',type:'copyright-page',toc:false,html:`<section class="matter copyright" epub:type="copyright-page">${lines(m.copyright).filter(Boolean).map(p).join('')}</section>`});
  if(has(m.dedication))front.push({id:'dedication',title:'Dedication',type:'dedication',toc:false,html:`<section class="matter dedication" epub:type="dedication">${paras(m.dedication).map(p).join('')}</section>`});
  if(has(m.epigraph))front.push({id:'epigraph',title:'Epigraph',type:'epigraph',toc:false,html:`<section class="matter epigraph" epub:type="epigraph">${paras(m.epigraph).map(p).join('')}</section>`});
  const back:MatterPage[]=[];
  if(has(m.aboutAuthor))back.push({id:'about',title:'About the author',type:'backmatter',toc:true,html:`<section class="matter left" epub:type="backmatter"><h1>About the author</h1>${paras(m.aboutAuthor).map(p).join('')}</section>`});
  if(has(m.alsoBy)){const title=`Also by ${m.author||'the author'}`;back.push({id:'also-by',title,type:'backmatter',toc:true,html:`<section class="matter" epub:type="backmatter"><h1>${clean(title)}</h1>${lines(m.alsoBy).filter(Boolean).map(p).join('')}</section>`});}
  return {front,back};
}
export function exportEpub(state:ProjectState,m:BookMetadata):Uint8Array{
  validateBookMetadata(m);const book=chapters(state);if(!book.length)throw new Error('Add a chapter before exporting.');
  const lang=clean(m.language),breakHtml=sceneBreakHtml(m.sceneBreak??'asterisks'),{front,back}=matterPages(m),nested=m.includeSceneTitles&&!!m.tocScenes;
  const xhtml=(title:string,body:string)=>`<?xml version="1.0" encoding="UTF-8"?><html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops" xml:lang="${lang}" lang="${lang}"><head><title>${clean(title)}</title><link rel="stylesheet" type="text/css" href="style.css"/></head><body>${body}</body></html>`;
  const cover=m.cover?coverImage(m.cover.bytes):null,coverFile=cover?`cover.${cover.type==='image/png'?'png':'jpg'}`:'';
  const entries:Array<{name:string;data:string|Uint8Array}>=[{name:'mimetype',data:'application/epub+zip'},{name:'META-INF/container.xml',data:'<?xml version="1.0"?><container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="EPUB/package.opf" media-type="application/oebps-package+xml"/></rootfiles></container>'},
    {name:'EPUB/style.css',data:`body{margin:5%}${THEME_CSS[m.theme??'classic']}${SHARED_CSS}.cover{text-align:center;margin:0}.cover img{max-width:100%;max-height:100%}`}];
  if(cover){entries.push({name:`EPUB/${coverFile}`,data:cover.bytes},{name:'EPUB/cover.xhtml',data:xhtml(m.title,`<section class="cover" epub:type="cover"><img src="${coverFile}" alt="Cover of ${clean(m.title)}"/></section>`)});}
  for(const page of [...front,...back])entries.push({name:`EPUB/${page.id}.xhtml`,data:xhtml(page.title,page.html)});
  const toc=`<nav epub:type="toc" id="toc"><h1>Contents</h1><ol>${book.map((c,i)=>`<li><a href="chapter-${i+1}.xhtml">${clean(c.title)}</a>${nested&&c.scenes.length?`<ol>${c.scenes.map((s,j)=>`<li><a href="chapter-${i+1}.xhtml#scene-${j+1}">${clean(s.title)}</a></li>`).join('')}</ol>`:''}</li>`).join('')}${back.filter(b=>b.toc).map(b=>`<li><a href="${b.id}.xhtml">${clean(b.title)}</a></li>`).join('')}</ol></nav>`;
  const landmarks=`<nav epub:type="landmarks" id="landmarks" hidden=""><h2>Guide</h2><ol>${cover?'<li><a epub:type="cover" href="cover.xhtml">Cover</a></li>':''}<li><a epub:type="titlepage" href="title.xhtml">Title page</a></li><li><a epub:type="toc" href="nav.xhtml">Contents</a></li><li><a epub:type="bodymatter" href="chapter-1.xhtml">Start of the book</a></li></ol></nav>`;
  entries.push({name:'EPUB/nav.xhtml',data:xhtml('Contents',toc+landmarks)});
  for(const [ci,c] of book.entries())entries.push({name:`EPUB/chapter-${ci+1}.xhtml`,data:xhtml(c.title,`<section epub:type="chapter"><h1>${clean(c.title)}</h1>`+c.scenes.map((s,i)=>(m.includeSceneTitles?`<h2 id="scene-${i+1}">${clean(s.title)}</h2>`:i?breakHtml:'')+htmlBlocks(s.doc.content??[],htmlInline)).join('')+'</section>')});
  const item=(id:string,href:string,type='application/xhtml+xml',props='')=>`<item id="${id}" href="${href}" media-type="${type}"${props?` properties="${props}"`:''}/>`;
  const spine=[...(cover?['cover']:[]),...front.map(f=>f.id),...book.map((_,i)=>`ch${i+1}`),...back.map(b=>b.id)];
  entries.push({name:'EPUB/package.opf',data:`<?xml version="1.0" encoding="UTF-8"?><package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="book-id" xml:lang="${lang}"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:identifier id="book-id">urn:uuid:${crypto.randomUUID()}</dc:identifier><dc:title>${clean(m.title)}</dc:title><dc:language>${lang}</dc:language>${m.author?`<dc:creator>${clean(m.author)}</dc:creator>`:''}${has(m.copyright)?`<dc:rights>${clean(lines(m.copyright).filter(Boolean)[0])}</dc:rights>`:''}<meta property="dcterms:modified">${new Date().toISOString().replace(/\.\d{3}Z$/,'Z')}</meta>${cover?'<meta name="cover" content="cover-image"/>':''}</metadata><manifest>${item('nav','nav.xhtml','application/xhtml+xml','nav')}${item('style','style.css','text/css')}${cover?item('cover-image',coverFile,cover.type,'cover-image')+item('cover','cover.xhtml'):''}${[...front,...back].map(f=>item(f.id,`${f.id}.xhtml`)).join('')}${book.map((_,i)=>item(`ch${i+1}`,`chapter-${i+1}.xhtml`)).join('')}</manifest><spine>${spine.map(id=>`<itemref idref="${id}"/>`).join('')}</spine></package>`});
  return writeZip(entries);
}

/** A complete HTML book laid out for paper: open it in a browser and print, or
 *  "Save as PDF". Page size, margins, page numbers and chapter page breaks are
 *  set with print CSS; nothing is loaded from the network. */
export function exportPrintHtml(state:ProjectState,m:BookMetadata):string{
  validateBookMetadata(m);const book=chapters(state);if(!book.length)throw new Error('Add a chapter before exporting.');
  const size=PAGE_SIZES.find(p=>p[0]===(m.pageSize??'trade'))!,small=['trade','digest','pocket','a5'].includes(size[0]),{front,back}=matterPages(m),breakHtml=sceneBreakHtml(m.sceneBreak??'asterisks');
  const page=(html:string,cls='')=>`<div class="page ${cls}">${html.replace(/ epub:type="[^"]*"/g,'')}</div>`;
  const body=front.map(f=>page(f.html,'front')).join('')
    +book.map(c=>page(`<section class="chapter"><h1>${clean(c.title)}</h1>`+c.scenes.map((s,i)=>(m.includeSceneTitles?`<h2>${clean(s.title)}</h2>`:i?breakHtml:'')+htmlBlocks(s.doc.content??[],htmlInline)).join('')+'</section>','body')).join('')
    +back.map(b=>page(b.html,'back')).join('');
  const css=`${THEME_CSS[m.theme??'classic']}${SHARED_CSS}body{font-size:${small?'10.5pt':'12pt'};color:#111;background:#fff;max-width:34rem;margin:2rem auto;padding:0 1rem;text-align:justify;hyphens:auto}h1{text-align:center;font-size:1.5em;margin:18% 0 2em}h2{font-size:1.1em;margin:1.5em 0 .5em;text-align:left}.page+.page{margin-top:4rem;border-top:1px dashed #bbb;padding-top:2rem}.matter,.title-page{text-align:center}.matter.left{text-align:justify}.title-page h1{font-size:2em}`
    +`@media print{@page{size:${size[2]};margin:${small?'0.75in 0.7in 0.85in':'1in'};@bottom-center{content:counter(page);font-size:9pt}}@page :first{@bottom-center{content:none}}body{max-width:none;margin:0;padding:0}.page+.page{margin-top:0;border-top:0;padding-top:0}.page{break-before:page;page-break-before:always}.page:first-child{break-before:auto;page-break-before:auto}}`;
  return `<!doctype html><html lang="${clean(m.language)}"><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'"><title>${clean(m.title)}</title><style>${css}</style></head><body>${body}</body></html>`;
}

/** Standard manuscript format for submissions, as a Word file: 12-point Times
 *  New Roman, double spaced, one-inch margins, a running header of surname /
 *  TITLE / page number, a title page with contact details and a rounded word
 *  count, each chapter on a new page a third of the way down, "#" between
 *  scenes and "END" after the last line. It keeps this app's paragraph styles,
 *  so an editor's tracked changes in it can be imported like any other export. */
export function exportManuscriptDocx(state:ProjectState,m:BookMetadata):Uint8Array{
  validateBookMetadata(m);const book=chapters(state);if(!book.length)throw new Error('Add a chapter before exporting.');
  const surname=(m.author.trim().split(/\s+/).at(-1)??'').trim(),short=m.title.trim().split(/\s+/).slice(0,3).join(' ').toUpperCase();
  const words=book.flatMap(c=>c.scenes).reduce((n,s)=>n+((s.plain_text??'').match(/\S+/g)?.length??0),0);
  const para=(text:string,style:string)=>wordParagraph(text,style);
  const body=[...lines(m.contact).filter(Boolean).map(l=>para(l,'NovelFront')),para(`About ${roundedWordCount(words).toLocaleString('en-US')} words`,'NovelFrontRight'),
    para(m.title,'Title'),...(has(m.subtitle)?[para(m.subtitle!.trim(),'Subtitle')]:[]),...(m.author?[para(`by ${m.author}`,'Subtitle')]:[])];
  for(const c of book){body.push(para(c.title,'NovelChapter'));for(const [i,s] of c.scenes.entries()){
    if(m.includeSceneTitles)body.push(para(s.title,'NovelScene'));else if(i)body.push(para('#','NovelBreak'));
    for(const b of s.doc.content??[]){const align=blockAlign(b);body.push(`<w:p><w:pPr><w:pStyle w:val="${b.type==='heading'?`Heading${Number(b.attrs?.level??2)}`:isBlockQuote(b)?'NovelQuote':'Normal'}"/>${align?`<w:jc w:val="${align}"/>`:''}</w:pPr>${(b.content??[]).map(wordRun).join('')}</w:p>`);}
  }}
  body.push(para('END','NovelEnd'));
  const W='xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
  const style=(id:string,ppr:string,rpr='')=>`<w:style w:type="paragraph" w:styleId="${id}"><w:name w:val="${id}"/><w:basedOn w:val="Normal"/><w:pPr>${ppr}</w:pPr><w:rPr>${rpr}</w:rPr></w:style>`;
  const styles=`<w:styles ${W}><w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="Times New Roman" w:hAnsi="Times New Roman" w:cs="Times New Roman"/><w:sz w:val="24"/><w:lang w:val="${clean(m.language)}"/></w:rPr></w:rPrDefault><w:pPrDefault><w:pPr><w:spacing w:before="0" w:after="0" w:line="480" w:lineRule="auto"/></w:pPr></w:pPrDefault></w:docDefaults><w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/><w:pPr><w:ind w:firstLine="720"/></w:pPr></w:style>`
    +style('NovelFront','<w:spacing w:line="240" w:lineRule="auto"/><w:ind w:firstLine="0"/>')+style('NovelFrontRight','<w:spacing w:line="240" w:lineRule="auto"/><w:ind w:firstLine="0"/><w:jc w:val="right"/>')
    +style('Title','<w:spacing w:before="4800"/><w:ind w:firstLine="0"/><w:jc w:val="center"/>')+style('Subtitle','<w:ind w:firstLine="0"/><w:jc w:val="center"/>')
    +style('NovelChapter','<w:pageBreakBefore/><w:keepNext/><w:spacing w:before="3600" w:after="480"/><w:ind w:firstLine="0"/><w:jc w:val="center"/>')+style('NovelScene','<w:keepNext/><w:ind w:firstLine="0"/>')
    +style('NovelBreak','<w:keepNext/><w:ind w:firstLine="0"/><w:jc w:val="center"/>')+style('NovelEnd','<w:spacing w:before="480"/><w:ind w:firstLine="0"/><w:jc w:val="center"/>')+style('NovelQuote','<w:ind w:left="720" w:right="720" w:firstLine="0"/>')
    +Array.from({length:6},(_,i)=>style(`Heading${i+1}`,'<w:keepNext/><w:ind w:firstLine="0"/>','<w:b/>')).join('')
    +`<w:style w:type="paragraph" w:styleId="Header"><w:name w:val="header"/><w:basedOn w:val="Normal"/><w:pPr><w:spacing w:line="240" w:lineRule="auto"/><w:ind w:firstLine="0"/><w:jc w:val="right"/></w:pPr></w:style><w:style w:type="character" w:styleId="NovelCode"><w:name w:val="Code"/><w:rPr><w:rFonts w:ascii="Courier New" w:hAnsi="Courier New"/></w:rPr></w:style></w:styles>`;
  const header=`<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:hdr ${W}><w:p><w:pPr><w:pStyle w:val="Header"/></w:pPr><w:r><w:t xml:space="preserve">${clean([surname,short].filter(Boolean).join(' / '))} / </w:t></w:r><w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText xml:space="preserve"> PAGE </w:instrText></w:r><w:r><w:fldChar w:fldCharType="separate"/></w:r><w:r><w:t>1</w:t></w:r><w:r><w:fldChar w:fldCharType="end"/></w:r></w:p></w:hdr>`;
  return writeZip([
    {name:'[Content_Types].xml',data:'<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/><Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/><Override PartName="/word/header1.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.header+xml"/></Types>'},
    {name:'_rels/.rels',data:'<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>'},
    // titlePg: the header starts on the second page, as the format expects.
    {name:'word/document.xml',data:`<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:document ${W} xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><w:body>${body.join('')}<w:sectPr><w:headerReference w:type="default" r:id="rIdHeader"/><w:pgSz w:w="12240" w:h="15840"/><w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440" w:header="720" w:footer="720"/><w:titlePg/></w:sectPr></w:body></w:document>`},
    {name:'word/styles.xml',data:styles},
    {name:'word/header1.xml',data:header},
    {name:'word/_rels/document.xml.rels',data:'<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rIdStyles" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/><Relationship Id="rIdHeader" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/header" Target="header1.xml"/></Relationships>'},
  ]);
}
