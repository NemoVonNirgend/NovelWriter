// The local library: a deliberate place to resume, find and manage manuscripts.
import { useEffect, useId, useRef, useState } from 'react';
import { arrangeBooks, lastOpenedLabel, libraryBooks, newestFirst } from '../services/bookShelf';
import type { BookShelf, BookSort, ShelfBook } from '../services/bookShelf';
import { groupBySeries } from '../domain/lorebooks';
import { MenuButton } from './MenuButton';
import { prepareLibraryCover } from '../services/libraryCover';
import { BrandMark } from './BrandMark';

function LibraryIcon({kind}:{kind:'book'|'plus'|'open'|'arrow'|'search'|'more'|'refresh'|'folder'|'trash'}){
  return <svg width="18" height="18" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false">
    {kind==='book'?<><path d="M4 2.5h12v15H4zM7 2.5v15M10 6h3M10 9h3"/></>:kind==='plus'?<path d="M10 4v12M4 10h12"/>:kind==='open'?<><path d="M2.5 6V4h6l2 2h7v2M2.5 8.5h15l-2 8h-13z"/></>:kind==='arrow'?<path d="M3 10h13M11 5l5 5-5 5"/>:kind==='search'?<><circle cx="8.5" cy="8.5" r="5.5"/><path d="m13 13 4 4"/></>:kind==='more'?<><circle cx="4" cy="10" r=".8"/><circle cx="10" cy="10" r=".8"/><circle cx="16" cy="10" r=".8"/></>:kind==='refresh'?<path d="M16 7a6.5 6.5 0 1 0 .4 5M16 3v4h-4"/>:kind==='trash'?<path d="M3 5h14M7 5V2.5h6V5M5 5l.8 12h8.4L15 5M8 8v6M12 8v6"/>:<path d="M2.5 6V3.5h5L10 6h7.5v11h-15z"/>}
  </svg>;
}
function LibraryCover({book,large=false,disabled,onPick}:{book:ShelfBook;large?:boolean;disabled:boolean;onPick?:()=>void}){
  const [failed,setFailed]=useState(false);
  useEffect(()=>setFailed(false),[book.cover]);
  const image=book.cover?.startsWith('data:image/jpeg;base64,')&&!failed?book.cover:null;
  const content=<>{image?<img src={image} alt="" onError={()=>setFailed(true)}/>:<LibraryIcon kind="book"/>}<span className="library-cover-edit" aria-hidden="true"><LibraryIcon kind="plus"/></span></>;
  const className=`library-cover${large?' library-cover-large':''}${image?' has-cover':''}`;
  return onPick?<button type="button" className={className} disabled={disabled} onClick={onPick} aria-label={`${book.cover?'Change':'Add'} cover for ${book.details?.title??book.name}`} title={book.cover?'Change cover':'Add cover'}>{content}</button>:<span className={className} aria-hidden="true">{content}</span>;
}
function TrashBookDialog({book,busy,error,onCancel,onConfirm}:{book:ShelfBook;busy:boolean;error:string|null;onCancel:()=>void;onConfirm:()=>void}){
  const dialog=useRef<HTMLDialogElement>(null),title=useId();
  useEffect(()=>{const el=dialog.current;el?.showModal();return()=>el?.close();},[]);
  return <dialog ref={dialog} className="library-dialog" aria-labelledby={title} onCancel={e=>{e.preventDefault();if(!busy)onCancel();}}>
    <div className="library-dialog-mark"><LibraryIcon kind="trash"/></div>
    <h2 id={title}>Move “{book.details?.title??book.name}” to Trash?</h2>
    <p>The complete book is moved to your Mac’s Trash. You can recover it there until the Trash is emptied.</p>
    <p className="library-dialog-path">{book.path}</p>
    <p className="muted">To keep the file where it is, choose “Remove from library” instead.</p>
    {error&&<p role="alert" className="error-text">{error}</p>}
    <div className="button-row"><button type="button" autoFocus disabled={busy} onClick={onCancel}>Cancel</button><button type="button" className="library-trash-confirm" disabled={busy} onClick={onConfirm}>Move to Trash</button></div>
  </dialog>;
}
interface GateProps{
  native:boolean;busy:boolean;shelf?:BookShelf|null;series?:Readonly<Record<string,string>>;hiddenBooks?:readonly string[];
  onCreate:()=>Promise<void>;onOpen:()=>Promise<void>;onDemo:()=>Promise<void>;onOpenBook?:(path:string)=>Promise<void>;
  onSetSeries?:(path:string,name:string)=>void;onManageBook?:(path:string,managed:boolean)=>Promise<void>;onTrashBook?:(book:ShelfBook)=>Promise<void>;
  onSetCover?:(book:ShelfBook,image:number[]|null)=>Promise<void>;
  onRefresh?:()=>Promise<void>;onChangeFolder?:()=>Promise<void>;
}
export function ProjectGate({native,onCreate,onOpen,onDemo,busy,shelf,onOpenBook,series={},onSetSeries,hiddenBooks=[],onManageBook,onTrashBook,onSetCover,onRefresh,onChangeFolder}:GateProps){
  const [error,setError]=useState<string|null>(null),[working,setWorking]=useState(false),[query,setQuery]=useState(''),[sort,setSort]=useState<BookSort>('recent');
  const [naming,setNaming]=useState<string|null>(null),[seriesName,setSeriesName]=useState(''),[trashTarget,setTrashTarget]=useState<ShelfBook|null>(null);
  const [notice,setNotice]=useState<{text:string;undo?:ShelfBook}|null>(null),search=useRef<HTMLInputElement>(null);
  const coverInput=useRef<HTMLInputElement>(null),coverTarget=useRef<ShelfBook|null>(null);
  const locked=busy||working,library=libraryBooks(shelf,hiddenBooks),recent=newestFirst(library.visible)[0]??null;
  const books=arrangeBooks(library.visible,query,sort,series),groups=groupBySeries(books,series);
  useEffect(()=>{setQuery('');setNaming(null);setNotice(null);},[shelf?.folder]);
  const run=async(fn:()=>Promise<void>)=>{setError(null);setWorking(true);try{await fn();return true;}catch(e){setError(e instanceof Error?e.message:String(e));return false;}finally{setWorking(false);}};
  const manage=async(book:ShelfBook,managed:boolean)=>{
    if(await run(()=>onManageBook!(book.path,managed))){setNotice({text:managed?`“${book.details?.title??book.name}” is back in your library.`:`“${book.details?.title??book.name}” was removed from this list. Its file is still on disk.`,...(!managed?{undo:book}:{})});search.current?.focus();}
  };
  const pickCover=(book:ShelfBook)=>{coverTarget.current=book;coverInput.current?.click();};
  const changeCover=async(book:ShelfBook,file:File|null)=>{
    if(await run(async()=>{const image=file?await prepareLibraryCover(file):null;await onSetCover!(book,image);})){
      setNotice({text:file?`Cover updated for “${book.details?.title??book.name}”.`:`Cover removed from “${book.details?.title??book.name}”.`});
    }
  };
  return <main className="project-gate"><div className="library-shell">
    <input ref={coverInput} type="file" hidden accept="image/jpeg,image/png" aria-label="Book cover image" disabled={locked} onChange={e=>{const file=e.target.files?.[0],book=coverTarget.current;e.target.value='';coverTarget.current=null;if(file&&book&&onSetCover)void changeCover(book,file);}}/>
    <header className="library-masthead"><div className="library-wordmark"><BrandMark/><span>Novel Editor</span><span className="library-divider"/><span className="muted">Library</span></div><span className="library-local">{native?'Stored on your computer':'Browser preview'}</span></header>
    <section className="library-heading" aria-label="Library overview"><div><h1>Your library</h1><p className="lede">Open a manuscript or pick up where you left off.</p></div>
      {native&&<div className="gate-actions"><button type="button" disabled={locked} onClick={()=>void run(onOpen)}><LibraryIcon kind="open"/>Open a book…</button><button type="button" aria-label="Start a new book" className={recent?'':'primary'} disabled={locked} onClick={()=>void run(onCreate)}><LibraryIcon kind="plus"/>New book</button></div>}
    </section>
    {native&&recent&&onOpenBook&&<section className="gate-continue" aria-label="Continue writing"><LibraryCover book={recent} large disabled={locked} onPick={onSetCover?()=>pickCover(recent):undefined}/><div className="library-resume-copy"><p className="library-eyebrow">CONTINUE WRITING{series[recent.path]&&<span> / {series[recent.path]}</span>}</p><h2>{recent.details?.title??recent.name}</h2><div className="library-resume-meta">{recent.details&&<span>{recent.details.words.toLocaleString()} words · {recent.details.scenes} {recent.details.scenes===1?'scene':'scenes'}</span>}{recent.details?.last_scene&&<span>Last scene: {recent.details.last_scene}</span>}</div></div><div className="library-resume-action"><span className="muted">{lastOpenedLabel(recent.modified_ms)}</span><button type="button" className="primary" disabled={locked} aria-label={`Continue writing ${recent.details?.title??recent.name}`} onClick={()=>void run(()=>onOpenBook(recent.path))}>Continue writing<LibraryIcon kind="arrow"/></button></div></section>}
    {native&&<section className="gate-shelf" aria-label="Your books">
      <div className="library-toolbar"><div className="library-count"><h2>Manuscripts</h2><span aria-live="polite">{query?`${books.length} of ${library.visible.length}`:library.visible.length} {library.visible.length===1?'book':'books'}{shelf?.truncated?' · most recent 200':''}</span></div><div className="library-filters"><label className="library-search"><LibraryIcon kind="search"/><span className="visually-hidden">Find a book</span><input ref={search} type="search" value={query} onChange={e=>setQuery(e.target.value)} placeholder="Find a book or series…" aria-label="Find a book"/>{query&&<button type="button" aria-label="Clear book search" onClick={()=>{setQuery('');search.current?.focus();}}>×</button>}</label><label className="library-sort"><span className="visually-hidden">Sort books</span><select aria-label="Sort books" value={sort} onChange={e=>setSort(e.target.value as BookSort)}><option value="recent">Recently edited</option><option value="title">Title, A–Z</option><option value="words">Word count</option></select></label>{onRefresh&&<button type="button" className="library-refresh" aria-label="Refresh library" title="Refresh library" disabled={locked} onClick={()=>void run(onRefresh)}><LibraryIcon kind="refresh"/></button>}</div></div>
      {notice&&<div className="library-notice" role="status"><span>{notice.text}</span>{notice.undo&&onManageBook&&<button type="button" className="link-button" disabled={locked} aria-label="Undo removal" onClick={()=>void manage(notice.undo!,true)}>Undo</button>}<button type="button" className="library-notice-close" aria-label="Dismiss library notice" onClick={()=>setNotice(null)}>×</button></div>}
      <div className="library-columns" aria-hidden="true"><span>BOOK / SERIES</span><span>WORDS</span><span>SCENES</span><span>LAST EDITED</span></div>
      {groups.map(group=><div key={group.series??''} role="group" aria-label={group.series?`Series: ${group.series}`:'Books'}>{group.series&&<h3 className="library-series-heading">{group.series}<span>{group.books.length} {group.books.length===1?'book':'books'}</span></h3>}<ul className="library-list">{group.books.map((book,index)=>{
        const title=book.details?.title??book.name;
        return <li key={book.path} className="library-row" style={{animationDelay:`${Math.min(index,10)*18}ms`}}><LibraryCover book={book} disabled={locked} onPick={onSetCover?()=>pickCover(book):undefined}/>{naming===book.path?<form className="series-form" aria-label={`Series for ${title}`} onSubmit={e=>{e.preventDefault();onSetSeries?.(book.path,seriesName);setNaming(null);}}><label className="visually-hidden" htmlFor="library-series-name">Series name</label><input id="library-series-name" autoFocus aria-label="Series name" placeholder="Series name (empty for none)" maxLength={80} list="known-series" value={seriesName} onChange={e=>setSeriesName(e.target.value)} onKeyDown={e=>{if(e.key==='Escape')setNaming(null);}}/><button type="submit" disabled={locked}>Save</button><button type="button" onClick={()=>setNaming(null)}>Cancel</button></form>:<><button type="button" className="library-book-open" title={book.path} disabled={locked} onClick={()=>onOpenBook&&void run(()=>onOpenBook(book.path))}><span className="gate-book"><strong>{title}<span className="library-open-arrow"><LibraryIcon kind="arrow"/></span></strong><span className="library-book-subtitle">{book.details?.title&&book.details.title!==book.name?`${book.name}.novelproj`:series[book.path]??'Manuscript'}<span className="library-mobile-meta">{book.details?` · ${book.details.words.toLocaleString()} words · ${book.details.scenes} scenes`:''}</span></span></span><span className="library-words">{book.details?book.details.words.toLocaleString():'—'}<span className="visually-hidden"> words</span></span><span className="library-scenes">{book.details?.scenes??'—'}</span><span className="library-edited">{lastOpenedLabel(book.modified_ms)}</span></button><MenuButton className="library-book-menu" label={`Actions for ${title}`} icon={<LibraryIcon kind="more"/>} disabled={locked} entries={[
          ...(onSetCover?[{kind:'item' as const,label:book.cover?'Change cover…':'Add cover…',onSelect:()=>pickCover(book)},...(book.cover?[{kind:'item' as const,label:'Remove cover',onSelect:()=>void changeCover(book,null)}]:[]),{kind:'separator' as const}]:[]),
          ...(onSetSeries?[{kind:'item' as const,label:series[book.path]?'Edit series…':'Add to series…',onSelect:()=>{setSeriesName(series[book.path]??'');setNaming(book.path);}}]:[]),
          ...(onManageBook?[{kind:'item' as const,label:'Remove from library',onSelect:()=>void manage(book,false)}]:[]),
          ...(onTrashBook&&shelf?.trash_available?[{kind:'separator' as const},{kind:'item' as const,label:'Move to Trash…',onSelect:()=>{setError(null);setTrashTarget(book);}}]:[]),
        ]}/></>}</li>;
      })}</ul></div>)}
      {!shelf&&<div className="library-empty" role="status">Reading your book folder…</div>}
      {shelf&&!books.length&&<div className="library-empty"><LibraryIcon kind={query?'search':'book'}/><h3>{query?'No matching books':library.hidden.length?'Your shelf is clear':'Your next book starts here'}</h3><p>{query?'Try a title, file name or series.':library.hidden.length?'Removed books stay on disk. Restore one below, or open another book.':'Create a manuscript, open an existing book, or explore the sample story.'}</p>{query&&<button type="button" className="quiet" onClick={()=>setQuery('')}>Clear search</button>}</div>}
      <datalist id="known-series">{[...new Set(Object.values(series))].map(name=><option key={name} value={name}/>)}</datalist>
    </section>}
    {!native&&<p className="notice">This is the browser preview. Nothing is saved when you close the tab — use the desktop app for real writing.</p>}
    <footer className="library-footer"><div className="gate-folder"><LibraryIcon kind="folder"/><div><span className="library-folder-label">BOOK FOLDER</span><span title={shelf?.folder}>{shelf?.folder??'Your books stay where you keep them.'}</span></div>{native&&onChangeFolder&&<button type="button" className="link-button" disabled={locked} onClick={()=>void run(onChangeFolder)}>Change folder…</button>}</div><div className="gate-demo"><button type="button" className={native?'library-sample':'primary'} disabled={locked} onClick={()=>void run(onDemo)}>Try the sample story<LibraryIcon kind="arrow"/></button><span className="muted">Explore a short manuscript.</span></div></footer>
    {native&&library.hidden.length>0&&onManageBook&&<details className="library-hidden"><summary>Removed books ({library.hidden.length})</summary><p>These files are still in this folder. Restore a book here, or use “Open a book…” to add it back.</p><ul>{library.hidden.map(book=><li key={book.path}><span><strong>{book.details?.title??book.name}</strong><small>{book.path}</small></span><button type="button" disabled={locked} aria-label={`Restore ${book.details?.title??book.name}`} onClick={()=>void manage(book,true)}>Restore</button></li>)}</ul></details>}
    {error&&!trashTarget&&<p className="error-text library-error" role="alert">{error}</p>}
    {trashTarget&&onTrashBook&&<TrashBookDialog book={trashTarget} busy={locked} error={error} onCancel={()=>{setTrashTarget(null);setError(null);}} onConfirm={()=>void(async()=>{const book=library.visible.find(b=>b.path===trashTarget.path)??trashTarget;if(await run(()=>onTrashBook(book))){setTrashTarget(null);setNotice({text:`“${book.details?.title??book.name}” was moved to Trash.`});search.current?.focus();}})()}/>}
  </div></main>;
}

export function ProjectMenu({ native, onExportJson, onExportMarkdown, onImportJson, onBackup, busy }: {
  native: boolean;
  onExportJson: () => Promise<void> | void;
  onExportMarkdown: () => Promise<void> | void;
  onImportJson: () => Promise<void> | void;
  onBackup: () => Promise<void> | void;
  busy: boolean;

}) {
  const [status, setStatus] = useState<string | null>(null);
  if (!native) {
    return (
      <section className="project-menu">
        <h3>Portability</h3>
        <p className="muted">Export/import/backup use native storage and are available in the desktop app.</p>
      </section>
    );
  }
  const run = async (label: string, fn: () => Promise<void> | void) => {
    try {
      await fn();
      setStatus(`${label}: done`);
    } catch (e) {
      setStatus(`${label}: failed — ${e instanceof Error ? e.message : String(e)}`);
    }
  };
  return (
    <section className="project-menu">
      <h3>Portability</h3>
      <div className="menu-row">
        <button type="button" disabled={busy} onClick={() => void run('Export JSON', onExportJson)}>Export native JSON…</button>
      </div>
      <div className="menu-row">
        <button type="button" disabled={busy} onClick={() => void run('Export Markdown', onExportMarkdown)}>Export Markdown…</button>
      </div>
      <div className="menu-row">
        <button type="button" disabled={busy} onClick={() => void run('Import', onImportJson)}>Import bundle as new project…</button>
      </div>
      <div className="menu-row">
        <button type="button" disabled={busy} onClick={() => void run('Backup', onBackup)}>Backup (consistent snapshot)…</button>
      </div>
      <p className="muted">Exports flush unsaved drafts first; import validates before publishing a new file and never touches the open project.</p>
      {status && <p className="muted" role="status">{status}</p>}
    </section>
  );
}
