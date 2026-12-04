import { useEffect, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import type { AssistantMode } from './assistant/AssistantPanel';
import { ChatContextBar } from './assistant/ChatContextBar';
import type { ChatContextControl } from './assistant/ChatContextBar';
import { MessageActions, DeletedMessages } from './assistant/MessageActions';
import type { MessageActionProps } from './assistant/MessageActions';
import { BrandMark } from './BrandMark';
import { ReferenceReadingProgress } from './ReferenceReadingProgress';
import {ReasoningView} from './assistant/ReasoningView';
import {MarkdownBody} from './MarkdownBody';
import type {ReasoningTrace} from '../services/reasoningTrace';
import type { WelcomeReadProgress } from '../services/welcomeReferences';

export interface OnboardingMessage { id: string; role: 'author' | 'assistant'; text: string;delivery?:'pending'|'failed'|'answered';error?:string;removed?:{group:string;at:number} }
export interface WelcomeReference {id:string;name:string;units:number;conversions:readonly string[]}
interface Props extends MessageActionProps {
  diagnostics?:ReactNode;
  references:readonly WelcomeReference[];
  onAddReference:(file:File)=>Promise<void>;
  onRemoveReference:(id:string)=>Promise<void>;
  onPrepareReferences:(signal:AbortSignal,progress:(update:WelcomeReadProgress)=>void)=>Promise<void>;
  context?:ChatContextControl;
  onRetry?:(messageId:string)=>Promise<void>;
  bookName: string;
  mode: AssistantMode;
  /** The "connect an AI" step (the same control as Settings → AI). */
  setup: ReactNode;
  /** Everything said since this welcome opened. */
  messages: OnboardingMessage[];
  working: boolean;
  activity?: string | null;
  reasoning?:ReasoningTrace;
  notice: string | null;
  onEnable: () => void;
  onSend: (text: string) => Promise<void>;
  onCancel: () => void;
  /** Leave the welcome and go to the page. */
  onClose: () => void;
}
type Stage = 'setup' | 'consent' | 'connecting' | 'documents' | 'chat';
const stageOf = (mode: AssistantMode): Stage | null => mode.kind === 'setup' ? 'setup' : mode.kind === 'consent' ? 'consent' : mode.kind === 'connecting' ? 'connecting' : mode.kind === 'on' ? 'chat' : null;
const MIST_MS = 650;
const reduced = () => typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;

/** The assistant's first words. Scripted, so it is the same for everyone and
 *  nothing is sent until the author answers. */
export const INTRODUCTION = [
  "Hello. I'm your assistant, and I'll be here beside the page while you write.",
  "This is a place to write a novel. The writing is yours: I never write or change your prose. What I do is keep track. As you save scenes I keep notes on your characters, places and plot threads, so you can ask “where did I say her eyes were green?” and get the passage. I can check a scene against what came before, point out where something contradicts itself, and talk a problem through when you're stuck. Anything I notice goes in the margin as a comment for you to take or leave.",
  "Would you like to tell me about the book you have in mind? However much or little you know so far is fine: an idea, a character, a feeling you're after. Or we can skip this and you can simply start writing.",
];

/** The welcome for each new book. It rises like mist over the page,
 *  walks through connecting an AI if none is set up, then becomes a
 *  conversation: the assistant introduces itself and asks about the book.
 *  Every step can be skipped; skipping leaves an ordinary, usable app. */
export function Onboarding(p: Props) {
  const messages=p.messages.filter(m=>!m.removed);
  const [documentsDone,setDocumentsDone]=useState(false),[prepared,setPrepared]=useState(false);
  const modeStage=stageOf(p.mode),wanted=modeStage==='chat'&&!documentsDone?'documents':modeStage;
  const [shown, setShown] = useState<Stage | null>(wanted);
  const [leaving, setLeaving] = useState(false);
  const [draft, setDraft] = useState('');
  const [error, setError] = useState<string | null>(null);
  const closing = useRef(false);
  const prepare=useRef<AbortController|null>(null),uploadingRef=useRef(false);
  const [uploading,setUploading]=useState(false),[preparing,setPreparing]=useState(false),[progress,setProgress]=useState(''),[dragging,setDragging]=useState(false);
  const [fileErrors,setFileErrors]=useState<string[]>([]);
  const [readingProgress,setReadingProgress]=useState<WelcomeReadProgress|null>(null),[readingStartedAt,setReadingStartedAt]=useState(0);
  const intakeBusy=uploading||preparing,locked=intakeBusy||p.working;
  const card = useRef<HTMLElement | null>(null);
  const log = useRef<HTMLDivElement | null>(null);
  const box = useRef<HTMLTextAreaElement | null>(null);

  const leave = () => {
    if(uploadingRef.current)return;
    prepare.current?.abort();
    if (closing.current) return; closing.current = true;
    setLeaving(true); setTimeout(p.onClose, reduced() ? 0 : MIST_MS);
  };
  useEffect(()=>()=>prepare.current?.abort(),[]);
  const addFiles=async(files:File[])=>{
    if(uploadingRef.current||preparing||p.working)return;
    if(files.length>10){setFileErrors(['Choose up to 10 documents at a time; no files were added.']);return;}
    uploadingRef.current=true;setUploading(true);setFileErrors([]);setError(null);setReadingProgress(null);
    const errors:string[]=[];
    try{for(const file of files.slice(0,10)){setProgress(`Adding ${file.name}…`);try{await p.onAddReference(file);}catch(e){errors.push(`${file.name}: ${e instanceof Error?e.message:String(e)}`);}}}
    finally{uploadingRef.current=false;setUploading(false);setProgress('');setFileErrors(errors);}
  };
  const removeReference=async(id:string)=>{
    uploadingRef.current=true;setUploading(true);setError(null);setReadingProgress(null);
    try{await p.onRemoveReference(id);}catch(e){setError(e instanceof Error?e.message:String(e));}
    finally{uploadingRef.current=false;setUploading(false);}
  };
  const beginChat=async()=>{
    if(intakeBusy||p.working)return;
    if(!p.references.length){setDocumentsDone(true);return;}
    const controller=new AbortController();prepare.current=controller;setPreparing(true);setError(null);setReadingStartedAt(Date.now());setReadingProgress({phase:'preparing',message:'Preparing your saved documents…',documents:p.references.map(r=>r.name),completed:0,total:0,sectionStart:0,sectionEnd:0,correction:0});
    try{await p.onPrepareReferences(controller.signal,update=>{if(!controller.signal.aborted&&prepare.current===controller)setReadingProgress(update);});if(!controller.signal.aborted){setPrepared(true);setDocumentsDone(true);}}
    catch(e){if(!closing.current)setError(controller.signal.aborted?'Reading stopped. Your documents are saved; retry or continue without reading.':e instanceof Error?e.message:String(e));}
    finally{if(prepare.current===controller)prepare.current=null;setPreparing(false);setProgress('');}
  };
  // One stage fades out like mist before the next fades in.
  useEffect(() => {
    if (closing.current || wanted === shown) return;
    if (wanted === null) { leave(); return; }            // the author turned the assistant off: nothing more to show
    setLeaving(true);
    const t = setTimeout(() => { setShown(wanted); setLeaving(false); }, reduced() ? 0 : MIST_MS);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [wanted, shown]);
  useEffect(() => { if (!leaving) (shown === 'chat' ? box.current : card.current)?.focus(); }, [shown, leaving]);
  useEffect(() => { log.current?.scrollTo({ top: log.current.scrollHeight }); }, [p.messages.length, p.working]);

  const last = messages.at(-1);
  // The assistant has said its piece and asked nothing further: the talk has come to its natural end.
  const concluded = !p.working && last?.role === 'assistant' && messages.some(m => m.role === 'author') && !/\?\s*$/.test(last.text.trim());
  const send = async () => {
    const text = draft.trim(); if (!text || p.working) return;
    setError(null); setDraft('');
    try { await p.onSend(text); } catch (e) { setDraft(text); setError(e instanceof Error ? e.message : 'That did not go through. Nothing was lost.'); }
  };

  return <div className={`onboarding${leaving && closing.current ? ' lifting' : ''}`} role="presentation">
    <div className="mist" aria-hidden="true"><span /><span /><span /></div>
    <section ref={card} tabIndex={-1} key={shown ?? 'none'} className={`onboarding-card stage-${shown ?? 'none'}${leaving ? ' mist-out' : ' mist-in'}`} role="dialog" aria-modal="true" aria-label="Welcome"
      onKeyDown={e => { if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); leave(); } }}>

      {shown !== 'chat' && <div className="onboarding-brand"><BrandMark/><span>Novel Editor</span></div>}
      {shown === 'setup' && <>
        <h2>Welcome</h2>
        <p className="onboarding-lede">“{p.bookName}” is ready for its first words.</p>
        <p>An AI assistant can sit beside the page while you write. It keeps track of your characters, places and plot as the book grows, checks continuity, and talks things through with you. It never writes or changes your prose.</p>
        <p>To use it, connect an AI service. It takes a minute, and your key is kept in this computer’s keychain.</p>
        <div className="onboarding-setup">{p.setup}</div>
        <div className="onboarding-foot"><button type="button" className="quiet" onClick={leave}>Write without an assistant</button></div>
      </>}

      {shown === 'consent' && p.mode.kind === 'consent' && <>
        <h2>One question first</h2>
        <p className="onboarding-lede">May {p.mode.provider} read this book?</p>
        <ul>
          <li>It reads your saved scenes, and any reference documents you add, to keep notes on characters, places and plot.</li>
          <li>Only you change the manuscript. Proofreading and continuity checks leave comments; any change to your text needs your say-so.</li>
          <li>You can turn it off for this book at any time under Settings → AI.</li>
        </ul>
        <div className="onboarding-foot"><button type="button" className="quiet" onClick={leave}>Not now</button><button type="button" className="primary" onClick={p.onEnable}>Yes, turn it on for this book</button></div>
      </>}

      {shown === 'connecting' && <>
        <h2>Welcome</h2>
        <p className="onboarding-lede" role="status">Connecting to your assistant…</p>
        <div className="onboarding-foot"><button type="button" className="quiet" onClick={leave}>Go to the page</button></div>
      </>}

      {shown === 'documents' && <>
        <h2>Bring your story with you</h2>
        <p className="onboarding-lede">Already have a world in mind?</p>
        <p>Add a world-building brief, character sheets, an outline, or a story bible. Your assistant can read these before you start talking.</p>
        <div className={`onboarding-upload${dragging?' dragging':''}`} onDragOver={e=>{e.preventDefault();if(!locked)setDragging(true);}} onDragLeave={()=>setDragging(false)} onDrop={e=>{e.preventDefault();setDragging(false);if(!locked)void addFiles(Array.from(e.dataTransfer.files));}}>
          <label className="attach file-pick">Choose documents<input type="file" multiple accept=".docx,.md,.markdown,.txt" aria-label="Story reference documents" disabled={locked} onChange={e=>{const files=Array.from(e.target.files??[]);e.target.value='';void addFiles(files);}}/></label>
          <span className="muted">or drop them here · Word, Markdown, or text</span>
        </div>
        <p className="muted small">Saved in this book’s reference library, separate from your manuscript. Word documents are converted to text copies.</p>
        {p.references.length>0&&<ul tabIndex={0} className="onboarding-references" aria-label="Uploaded story documents">{p.references.map(r=><li key={r.id}><div><strong>{r.name}</strong><small>{r.units.toLocaleString()} characters · saved</small>{r.conversions.length>0&&<details><summary>Import notes</summary>{r.conversions.map((note,i)=><p key={i}>{note}</p>)}</details>}</div><button type="button" className="quiet" disabled={locked} aria-label={`Remove ${r.name}`} onClick={()=>void removeReference(r.id)}>Remove</button></li>)}</ul>}
        {fileErrors.map((message,i)=><p key={i} role="alert" className="error-text">{message}</p>)}
        {error&&<p role="alert" className="error-text">{error}</p>}
        {p.diagnostics}
        {uploading&&<p role="status">{progress||'Saving your documents…'}</p>}
        {readingProgress&&(preparing||error)&&<ReferenceReadingProgress progress={readingProgress} startedAt={readingStartedAt} active={preparing} reasoning={p.reasoning} onStop={()=>prepare.current?.abort()}/> }
        <p className="muted small">{p.references.length?'“Read documents & start chat” sends these references to your connected AI service. You can also continue without reading them now.':'This step is optional. You can add documents later through chat.'}</p>
        <div className="onboarding-foot"><button type="button" className="quiet" disabled={intakeBusy||p.working} onClick={()=>{setError(null);setDocumentsDone(true);}}>{p.references.length?'Continue without reading':'Skip for now'}</button><button type="button" className="primary" disabled={intakeBusy||p.working} onClick={()=>void beginChat()}>{preparing?'Reading…':p.references.length?error?'Retry reading & start chat':'Read documents & start chat':'Start chatting'}</button></div>
      </>}

      {shown === 'chat' && <>
        <div className="onboarding-log" ref={log} aria-live="polite" aria-label="Conversation">
          {!prepared&&INTRODUCTION.map((text, i) => <p key={i} className="said assistant" style={{ animationDelay: `${reduced() ? 0 : 500 + i * 900}ms` }}>{text}</p>)}
          {messages.map(m => <div key={m.id} className={`said ${m.role}`}><MarkdownBody text={m.text}/>{m.role==='author'&&(m.delivery==='failed'||!p.working&&(m.delivery==='pending'||m===messages.at(-1)&&m.delivery!=='answered'))&&p.onRetry&&<p className="error-text">{m.error??'The reply did not finish.'}</p>}<MessageActions message={m} busy={p.working} onEdit={p.onEdit} onDelete={p.onDelete} onRetry={m.role==='author'&&(m.delivery==='failed'||!p.working&&(m.delivery==='pending'||m===messages.at(-1)&&m.delivery!=='answered'))?p.onRetry:undefined}/></div>)}
          <DeletedMessages messages={p.messages} busy={p.working} onRestore={p.onRestore}/>
          {p.working && <p className="said assistant thinking" role="status">{p.activity ?? 'Thinking…'} <button type="button" className="link-button" onClick={p.onCancel}>Stop</button></p>}
          <ReasoningView trace={p.reasoning} active={p.working}/>
        </div>
        <ChatContextBar context={p.context} busy={p.working}/>
        {(error ?? p.notice) && <p className="error-text" role="alert">{error ?? p.notice}</p>}
        <form className="onboarding-composer" onSubmit={e => { e.preventDefault(); void send(); }}>
          <label htmlFor="onboarding-message" className="visually-hidden">Your reply</label>
          <textarea ref={box} id="onboarding-message" rows={3} maxLength={3000} value={draft} placeholder={concluded ? 'Anything else, or start writing…' : p.messages.length ? 'Your reply…' : 'Tell me about your book…'} onChange={e => setDraft(e.target.value)}
            onKeyDown={e => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); void send(); } }} />
          <div className="onboarding-foot">
            <span className="muted small">{p.messages.length ? 'This conversation stays in the Assistant panel.' : 'Nothing is sent until you reply.'}</span>
            <button type="button" className={concluded ? 'primary' : 'quiet'} onClick={leave}>{p.messages.length ? 'Start writing' : 'Skip and start writing'}</button>
            {!concluded && <button type="submit" className="primary" disabled={!draft.trim() || p.working}>Send</button>}
          </div>
        </form>
      </>}
    </section>
  </div>;
}
