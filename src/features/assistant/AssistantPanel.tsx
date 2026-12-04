import { ConversationEvidenceView } from './ConversationEvidenceView';
import { ChatContextBar } from './ChatContextBar';
import { ReasoningView } from './ReasoningView';
import {MarkdownBody} from '../MarkdownBody';
import type {ReasoningTrace} from '../../services/reasoningTrace';
import { MessageActions, DeletedMessages } from './MessageActions';
import type { MessageActionProps } from './MessageActions';
import { activeMessages } from '../../domain/chatMessages';
import type { ChatContextControl } from './ChatContextBar';
import { BookSearch } from '../BookSearch';
import type { Repository } from '../../adapters/repository';
import { referenceStatus } from '../../domain/referenceLibrary';
import type { ProjectState } from '../../domain/types';
import type { SourceDescriptor } from '../../domain/sourceContracts';
import type { ReferenceActionSuggestion } from '../../domain/conversation';
import { useEffect, useMemo, useRef, useState } from 'react';
import { matchMentions, mentionAt, mentionNote, mentionTargets, storyNames } from '../../domain/storyNames';
import type { MentionTarget } from '../../domain/storyNames';
import type { AuthorWorkspace } from '../../domain/workspace';
import type { AssistantSetupApi } from '../../services/nativeAiClient';

/** What the assistant can do right now, decided by App. */
export type AssistantMode =
  | { kind: 'offline' }                                 // browser demo: offline guide only
  | { kind: 'setup' }                                   // no provider/key yet
  | { kind: 'consent'; provider: string }               // connected, this book undecided
  | { kind: 'off'; provider: string }                   // author said not for this book
  | { kind: 'connecting' }
  | { kind: 'on'; provider: string; model: string };

interface Props extends MessageActionProps {
  context?:ChatContextControl;
  onRetry?:(messageId:string)=>Promise<void>;
  repo: Repository;
  instance: number;
  focusSceneId: string | null;
  /** Background updating of story notes after saved changes: running or paused. Null when idle. */
  rechecks?: { paused: boolean; toggle: () => void } | null;
  state:ProjectState;
  onSource:(source:SourceDescriptor)=>void;
  onReferenceAction:(action:ReferenceActionSuggestion)=>void;
  mode: AssistantMode;
  setupApi: AssistantSetupApi | null;
  document: AuthorWorkspace;
  change: (f: (w: AuthorWorkspace) => void) => void;
  working: boolean;
  activity: string | null;
  reasoning?:ReasoningTrace;
  currentSceneTitle: string | null;
  currentSceneHasText: boolean;
  unreadScenes: number;
  onOpenAi: () => void;
  /** A passage the author chose to discuss (from the selection toolbar). */
  quote: string | null;
  onClearQuote: () => void;
  notice: string | null;
  onEnable: () => void;
  onDecline: () => void;
  onSend: (text: string, historicalIds?:string[]) => Promise<void>;
  onSceneHelp: () => Promise<void>;
  onReviewChapter: () => Promise<void>;
  onReadManuscript: () => Promise<void>;
  onCancel: () => void;
  onAddManuscriptFile: (file: File) => void;
  onAddReference: (file: File) => Promise<void>;
  indication: {id:string;text:string} | null;
  /** Keep an answer as a lorebook file (Book → Lorebooks…). */
  onSaveLorebook?: (text: string) => void;
}

interface PendingFile { key: string; file: File; notesAllowed: boolean }

export function AssistantPanel(p: Props) {
  const w = p.document;
  const [draft, setDraft] = useState('');
  // Typing @ offers the book's people, places, things and scenes by name.
  const targets = useMemo(() => mentionTargets(storyNames(p.state, w), p.state),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [p.state.entities, p.state.facts, p.state.scenes, p.state.chapters, w.documentation.cards, w.entity_profiles, w.documentation.clarifications]);
  const [mention, setMention] = useState<{ from: number; query: string; index: number } | null>(null);
  const offered = mention ? matchMentions(mention.query, targets) : [];
  const track = (text: string, caret: number) => { const m = mentionAt(text, caret); setMention(m ? { ...m, index: 0 } : null); };
  const pick = (t: MentionTarget) => {
    if (!mention) return;
    const el = composer.current, caret = el?.selectionStart ?? draft.length, next = `${draft.slice(0, mention.from)}@${t.label} ${draft.slice(caret)}`, at = mention.from + t.label.length + 2;
    setDraft(next.slice(0, 3000)); setMention(null);
    queueMicrotask(() => { el?.focus(); el?.setSelectionRange(at, at); });
  };
  // A local "where is this?" lookup asked from the composer. Not a chat message:
  // it is never sent to a model and is not stored in the notebook.
  const [find, setFind] = useState<{ query: string; serial: number } | null>(null);
  const [historicalIds,setHistoricalIds]=useState<string[]>([]);
  const historical=w.documentation.references.filter(r=>referenceStatus(w.documentation.references,w.documentation.library,r.id)==='historical');
  useEffect(()=>setHistoricalIds(ids=>ids.filter(id=>historical.some(r=>r.id===id))),[w.documentation.library?.epoch]);
  const [error, setError] = useState<string | null>(null);
  const [files, setFiles] = useState<PendingFile[]>([]);
  const [dragging, setDragging] = useState(false);
  const live = p.mode.kind === 'on';
  const log = useRef<HTMLDivElement | null>(null);
  const [historyLimit,setHistoryLimit]=useState(60);
  const messages=activeMessages(w),visible = messages.slice(-historyLimit);
  const composer=useRef<HTMLTextAreaElement|null>(null);
  useEffect(()=>{if(p.indication){setDraft(p.indication.text);queueMicrotask(()=>composer.current?.focus());}},[p.indication]);

  useEffect(() => { log.current?.scrollTo({ top: log.current.scrollHeight }); }, [visible.length, p.working, find?.serial]);

  const findInBook = () => {
    const query = draft.replace(/(^|\s)@(?=\S)/g, '$1').trim(); if (!query) return;
    setMention(null);
    setError(null); setFind(old => ({ query, serial: (old?.serial ?? 0) + 1 })); setDraft('');
  };

  const guard = async (action: () => Promise<void>) => {
    setError(null);
    try { await action(); } catch (e) { setError(e instanceof Error ? e.message : 'That did not work. Your writing is unchanged.'); }
  };

  const send = () => guard(async () => {
    const text = draft.trim(); if (!text || p.working) return;
    if (p.quote && !live) throw new Error('Turn the assistant on for this book (Settings → AI) to talk about passages.');
    // Without the assistant there is nobody to answer: a message is never
    // stored as if it were a reply to a questionnaire.
    if (!live) throw new Error('The assistant is off, so there is no one to answer. Use “Find in book” to look something up, or turn the assistant on in Settings → AI.');
    const note = mentionNote(text, targets);
    setDraft(''); setMention(null); await p.onSend(text==='/compact'?text:note && text.length + note.length + 2 <= 3000 ? `${text}\n\n${note}` : text,historicalIds);
  });

  const accept = (incoming: FileList | File[]) => {
    const next: PendingFile[] = [];
    for (const file of Array.from(incoming).slice(0, 10)) {
      const name = file.name.toLowerCase();
      if (!/\.(docx|md|markdown|txt)$/.test(name)) { setError(`${file.name}: drop a .docx, .md or .txt file.`); continue; }
      next.push({ key: `${file.name}:${file.size}:${file.lastModified}`, file, notesAllowed: true });
    }
    setFiles(old => [...old, ...next.filter(n => !old.some(o => o.key === n.key))]);
  };

  const addAsNotes = (f: PendingFile) => guard(async () => {
    await p.onAddReference(f.file);
    setFiles(old => old.filter(x => x.key !== f.key));
  });

  // The first conversation happens here, in the chat: no form to fill in. Until
  // the author has told the assistant about the book, it opens by asking.
  const opening = live && !w.onboarding_complete && !messages.some(m => m.role === 'author');
  const intro = opening
    ? "Hello. Before we start, tell me a little about the book in your own words: what it's about, who we follow, and what you want reading it to feel like. A sentence or two is plenty, and I'll ask if I need more. Or skip this and just write; I'll pick things up from your scenes."
    : live
      ? "Ask me anything about your book, or drop in a draft or notes. I'll keep your story notes up to date while you write."
      : p.mode.kind === 'offline'
        ? "This preview can't reach an AI. You can still write, search with “Find in book”, drop in drafts and references, and keep your own story notes under Story."
        : p.mode.kind === 'setup'
          ? "Once an AI is connected, we can talk about your book here. Until then you can write, search with “Find in book”, drop in drafts and references, and keep your own story notes under Story."
          : "The assistant isn't on for this book. You can still write, search with “Find in book”, drop in drafts and references, and keep your own story notes under Story.";

  return <section className={`assistant-panel ${dragging ? 'dragging' : ''}`} aria-label="Assistant"
    onDragOver={e => { if (e.dataTransfer.types.includes('Files')) { e.preventDefault(); setDragging(true); } }}
    onDragLeave={e => { if (e.currentTarget === e.target) setDragging(false); }}
    onDrop={e => { e.preventDefault(); setDragging(false); accept(e.dataTransfer.files); }}>

    <header className="assistant-head">
      {p.mode.kind === 'on' && <span className="status-dot on" title={`${p.mode.provider} · ${p.mode.model}`}>{p.mode.model}</span>}
      {p.mode.kind === 'connecting' && <span className="status-dot">Connecting…</span>}
      {p.mode.kind === 'off' && <span className="status-dot off">Assistant off for this book</span>}
      {p.mode.kind === 'offline' && <span className="status-dot off">Assistant unavailable in the preview</span>}
      {p.activity && !p.rechecks?.paused && <span className="muted activity" role="status">{p.activity}</span>}
      {p.rechecks && <span className="muted recheck-control">{p.rechecks.paused && <span role="status">Story-note updates paused. </span>}<button type="button" className="link-button" title="Updating story notes never changes your manuscript" onClick={p.rechecks.toggle}>{p.rechecks.paused ? 'Resume' : 'Pause'}</button></span>}
    </header>
    <ChatContextBar context={p.context} busy={p.working}/>

    {p.mode.kind === 'setup' && p.setupApi && <div className="setup-note" role="region" aria-label="Connect your AI">
      <p>Connect an AI to chat about your book. It takes a minute: pick a service, paste a key, done.</p>
      <button type="button" className="primary" onClick={p.onOpenAi}>Set up AI</button>
    </div>}

    {p.mode.kind === 'consent' && <div className="consent-card" role="region" aria-label="Turn on the assistant for this book">
      <h3>Let {p.mode.provider} read this book?</h3>
      <ul>
        <li>It reads saved scenes and excerpts of your reference documents to maintain notes, characters, storyboards and chapter summaries automatically. Existing saved scenes are included; pause in AI settings at any time.</li>
        <li>Only you change manuscript prose. Proofreading and continuity checks leave comments; a specific text change requires your acceptance. Notes update without an approval queue.</li>
        <li>You can turn it off for this book at any time in the AI tab.</li>
      </ul>
      <div className="button-row"><button type="button" className="primary" onClick={p.onEnable}>Turn on for this book</button>
        <button type="button" className="quiet" onClick={p.onDecline}>Not now</button></div>
    </div>}

    {p.mode.kind === 'off' && <p className="muted off-note">Nothing from this book is sent. <button type="button" className="link-button" onClick={p.onEnable}>Turn the assistant on</button></p>}

    <div className="chat-log" ref={log} aria-live="polite" aria-label="Conversation">
      {messages.length>historyLimit&&<button type="button" className="quiet" onClick={()=>setHistoryLimit(n=>n+60)}>Show earlier messages</button>}
      <article className="chat-message assistant intro"><p>{intro}</p></article>
      {visible.map(m => <article key={m.id} className={`chat-message ${m.role === 'author' ? 'author' : 'assistant'}`}>
        {m.role==='author'&&(m.delivery==='failed'||!p.working&&(m.delivery==='pending'||m===messages.at(-1)&&m.delivery!=='answered'))&&p.onRetry&&<p className="error-text">{m.error??'The reply did not finish.'}</p>}
        {!!m.web_sources?.length&&<aside aria-label="Web sources"><strong>Web research</strong>{m.web_sources.map(s=><p key={s.url}><a href={s.url} target="_blank" rel="noreferrer">{s.title}</a></p>)}</aside>}
        <MarkdownBody text={m.text}/><MessageActions message={m} busy={p.working} onEdit={p.onEdit} onDelete={p.onDelete} onRetry={m.role==='author'&&(m.delivery==='failed'||!p.working&&(m.delivery==='pending'||m===messages.at(-1)&&m.delivery!=='answered'))?p.onRetry:undefined}/>{m.role !== 'author' && p.onSaveLorebook && /^##\s+\S/m.test(m.text) && <button type="button" className="link-button" onClick={() => p.onSaveLorebook!(m.text)}>Save as lorebook…</button>}{m.evidence&&<ConversationEvidenceView evidence={m.evidence} state={p.state} workspace={w} onSource={p.onSource} onReferenceAction={p.onReferenceAction}/>}</article>)}
      <DeletedMessages messages={w.messages} busy={p.working} onRestore={p.onRestore}/>
      {find && <BookSearch key={find.serial} repo={p.repo} instance={p.instance} state={p.state} workspace={w} focusId={p.focusSceneId} query={find.query} onSource={p.onSource} onClose={() => setFind(null)} />}
      {p.working && <article className="chat-message assistant thinking"><p>{p.activity ?? 'Reading…'}</p><button type="button" className="link-button" onClick={p.onCancel}>Stop</button></article>}
      <ReasoningView trace={p.reasoning} active={p.working}/>
    </div>

    {files.length > 0 && <div className="dropped-files">{files.map(f => <div key={f.key} className="dropped-file">
      <span title={f.file.name}>📄 {f.file.name}</span>
      <button type="button" onClick={() => { p.onAddManuscriptFile(f.file); setFiles(old => old.filter(x => x.key !== f.key)); }}>Add to manuscript</button>
      {f.notesAllowed && <button type="button" onClick={() => void addAsNotes(f)}>Use as reference</button>}
      <button type="button" className="quiet" aria-label={`Remove ${f.file.name}`} onClick={() => setFiles(old => old.filter(x => x.key !== f.key))}>×</button>
    </div>)}</div>}

    {live && <div className="quick-actions">
      {p.currentSceneTitle && p.currentSceneHasText && <button type="button" disabled={p.working} onClick={() => void guard(p.onSceneHelp)}>Help with “{p.currentSceneTitle}”</button>}
      <button type="button" disabled={p.working} onClick={() => void guard(p.onReviewChapter)}>Review this chapter</button>
      {p.unreadScenes > 0 && <button type="button" disabled={p.working} onClick={() => void guard(p.onReadManuscript)}>Read my manuscript ({p.unreadScenes} scene{p.unreadScenes === 1 ? '' : 's'})</button>}
    </div>}

    {live&&historical.length>0&&<details className="chat-history-scope"><summary>Historical references for this question</summary><p className="muted">Default chat searches current active sources only. Explicitly include retained old versions for comparison; excluded sources remain unavailable.</p>{historical.map(r=><label key={r.id}><input type="checkbox" checked={historicalIds.includes(r.id)} disabled={p.working||(!historicalIds.includes(r.id)&&historicalIds.length>=12)} onChange={()=>setHistoricalIds(ids=>ids.includes(r.id)?ids.filter(x=>x!==r.id):[...ids,r.id])}/>{r.name} v{r.revision}</label>)}</details>}
    <form className="composer" onSubmit={e => { e.preventDefault(); void send(); }}>
      {p.quote && <div className="composer-quote"><q>{p.quote}</q>
        <button type="button" className="quiet" aria-label="Stop discussing this passage" onClick={p.onClearQuote}>×</button></div>}
      {mention && offered.length > 0 && <ul className="mention-list" role="listbox" id="mention-list" aria-label="Point to a story record or scene">
        {offered.map((t, i) => <li key={t.label} role="option" id={`mention-${i}`} aria-selected={i === mention.index} className={i === mention.index ? 'on' : undefined}
          onMouseDown={e => { e.preventDefault(); pick(t); }}><strong>{t.label}</strong><span className="muted"> · {t.what}</span></li>)}
      </ul>}
      <label htmlFor="assistant-message" className="visually-hidden">Message</label>
      <textarea ref={composer} id="assistant-message" value={draft} rows={3} maxLength={3000} disabled={p.mode.kind === 'connecting'}
        placeholder={p.quote ? 'What would you like to know about this passage?' : opening ? 'Tell me about your book…' : live ? 'Message your assistant, or ask where something happens…' : 'Type what to look for, then “Find in book”…'} onChange={e => { setDraft(e.target.value); track(e.target.value, e.target.selectionStart); }}
        aria-autocomplete="list" aria-controls={mention && offered.length ? 'mention-list' : undefined} aria-activedescendant={mention && offered.length ? `mention-${mention.index}` : undefined}
        onClick={e => track(e.currentTarget.value, e.currentTarget.selectionStart)} onBlur={() => setMention(null)}
        onKeyDown={e => {
          if (mention && offered.length) {
            if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); setMention({ ...mention, index: (mention.index + (e.key === 'ArrowDown' ? 1 : offered.length - 1)) % offered.length }); return; }
            if (e.key === 'Enter' || e.key === 'Tab') { e.preventDefault(); pick(offered[mention.index]); return; }
            if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); setMention(null); return; }
          }
          if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); if (live || p.quote) void send(); else findInBook(); } }} />
      <div className="composer-row">
        <label className="attach" title="Add a draft or notes (.docx, .md, .txt)">
          <input type="file" multiple accept=".docx,.md,.markdown,.txt" onChange={e => { if (e.target.files) accept(e.target.files); e.target.value = ''; }} />
          Attach
        </label>
        <span className="spacer" />
        <button type="button" disabled={!draft.trim()} title="Search your saved scenes and references on this computer for what you typed. Nothing is sent to an AI." onClick={findInBook}>Find in book</button>
        <button type="submit" className="primary" disabled={!draft.trim() || p.working || !live} title={live ? undefined : 'Turn the assistant on in Settings → AI to chat'}>Send</button>
      </div>
    </form>
    {(p.notice ?? error) && <p className="error-text" role="alert">{p.notice ?? error}</p>}
  </section>;
}
