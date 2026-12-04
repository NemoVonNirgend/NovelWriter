import {chapterHeadingTitle,recognizedChapterTitle} from '../domain/chapterBoundary';
import {nextIssueIndex} from '../proofreading/decisions';
// The manuscript editor: Tiptap with stable block IDs (UniqueID, attribute
// "id"), a minimal toolbar, word count, and save-state surfacing.
//
// Hydration discipline (C01/R03): content is set ONLY on mount or when the
// reload token changes (explicit restore). A routine save acknowledgment that
// updates persisted head_json must NEVER reset the live document — that path
// used to clobber newer typing with an older stored snapshot.

import type { RevisionProvider } from '../services/revisionProvider';
import { SelectionAssist } from '../features/SelectionAssist';
import type { SelectionActions } from '../features/SelectionAssist';
import { Proofreading } from '../proofreading/extension';
import type { PlacedIssue } from '../proofreading/extension';
import { ProofCard } from '../proofreading/ProofCard';
import { useProofreading } from '../proofreading/useProofreading';
import type { ProofreadingInput } from '../proofreading/useProofreading';
import { EditorContent, useEditor } from '@tiptap/react';
import StarterKit from '@tiptap/starter-kit';
import { UniqueID } from '@tiptap/extension-unique-id';
import { TextSelection } from '@tiptap/pm/state';
import { FindReplace } from './findReplace';
import { SmartPunctuation } from './smartPunctuation';
import { Invisibles } from './invisibles';
import { BlockFormat, usePlainJson } from './blockFormat';
import { CommentMarks, showComments } from './commentMarks';
import { NameLinks, showNameLinks } from './nameLinks';
import { setWritingFeel, WritingFeelExtension } from './writingFeel';
import type { FocusMode } from './writingFeel';
import type { StoryName } from '../domain/storyNames';
import type { AuthorComment } from '../domain/authorComments';
import { FindBar } from './FindBar';
import { getAppPrefs, setAppPrefs } from '../services/appPrefs';
import { useEffect, useMemo, useRef, useState } from 'react';
import type { Editor as TiptapEditorInstance } from '@tiptap/react';
import type { SaveState } from '../services/saveCoordinator';
import type { TiptapNode } from '../domain/editorProjection';
import { plainTextFromDoc, wordCount } from '../domain/editorProjection';

/** Event name for commands sent to the editor from outside (the menu bar). */
export const EDITOR_COMMAND = 'novel-editor-command';

export interface SceneEditorProps extends SelectionActions {
  sessionKey?: string;
  onStartChapter?: (blockId:string)=>void;
  /** Ends the scene at the caret; what follows becomes the next scene. Exports print a centred break between them. */
  onSceneBreak?: () => void;
  recognizeChapterHeadings?: boolean;
  /** The author's open comments on this scene, highlighted in the text. */
  comments?: AuthorComment[];
  /** Names from the story records to link in the prose (empty: no links). */
  storyNames?: StoryName[];
  onOpenStoryName?: (name: StoryName) => void;
  /** Ask the assistant for other words for a selected word, given its sentence. */
  onSynonyms?: (word: string, sentence: string) => void;
  /** Start a comment on the current selection (toolbar, Ctrl/Cmd+Alt+M). */
  onComment?: () => void;
  /** The author switched editing off for a read-through (View → Read-only). */
  /** Typewriter scrolling and what stays bright while writing. */
  typewriter?: boolean; focusText?: FocusMode;
  readOnly?: boolean;
  onLeaveReadOnly?: () => void;
  /** Saved words in the rest of the book, for the running total beside this scene's count. */
  otherSceneWords?: number;
  pauseHelp?: boolean;
  onSceneHelp?: () => void;
  revisionProvider?: RevisionProvider;
  /** Committed head captured at scene activation — NOT a live prop. */
  initialHeadJson: string | null;
  /** Increments ONLY for deliberate reloads (restore-as-new-revision). */
  reloadToken: number;
  editable: boolean;
  onDocChanged: (doc: TiptapNode) => void;
  onReady: (editor: TiptapEditorInstance | null) => void;
  saveState: SaveState;
  /** C04: deliberate selection restore (return bookmark / open-for-editing).
   *  Applied once per token after hydration; offsets are UTF-16 code units
   *  within the named block's own text projection. */
  pendingFocus?: { blockId: string; start: number; end: number; token: number } | null;
  /** Story-bible names and saved AI proofreading findings for this scene. */
  proofreading?: ProofreadingInput;
  onAcceptAi?: (run:string,issue:string)=>boolean;
  onEditorialDecision?: (finding:string,decision:'acknowledged'|'dismissed')=>void;
  onAiDecision?: (run: string, issue: string, decision: 'applied' | 'dismissed') => void;
}

function canonicalJson(value: unknown): string {
  const sort = (v: unknown): unknown => {
    if (Array.isArray(v)) return v.map(sort);
    if (v && typeof v === 'object') {
      const out: Record<string, unknown> = {};
      for (const key of Object.keys(v as Record<string, unknown>).sort()) {
        out[key] = sort((v as Record<string, unknown>)[key]);
      }
      return out;
    }
    return v;
  };
  return JSON.stringify(sort(value));
}

function parseHead(headJson: string | null): TiptapNode {
  if (!headJson) return { type: 'doc', content: [{ type: 'paragraph' }] };
  try {
    const parsed = JSON.parse(headJson) as TiptapNode;
    return parsed?.type === 'doc' ? parsed : { type: 'doc', content: [{ type: 'paragraph' }] };
  } catch {
    return { type: 'doc', content: [{ type: 'paragraph' }] };
  }
}

export function SceneEditor({ onStartChapter, onSceneBreak, proofreading, onAiDecision, onAcceptAi, onEditorialDecision, onDiscuss, onValidate, onSynonyms, storyNames, onOpenStoryName, typewriter = false, focusText = 'off', recognizeChapterHeadings=true, comments, onComment, readOnly=false, onLeaveReadOnly, otherSceneWords, pauseHelp=false, onSceneHelp, revisionProvider, sessionKey = 'standalone-editor', initialHeadJson, reloadToken, editable, onDocChanged, onReady, saveState, pendingFocus }: SceneEditorProps) {
  // SA01: initialization suppression with an explicit authored flag. Extension
  // setup (UniqueID and friends) can dispatch doc-changing transactions whose
  // content equals the committed head — those are not authorship. Once ANY
  // update differs from the initial head, every subsequent update is real
  // authorship, INCLUDING undo/redo back to committed text.
  const initialCanonical = useMemo(() => canonicalJson(parseHead(initialHeadJson)), [initialHeadJson]);
  const authored = useRef(false);
  const headingRecognition = useRef(recognizeChapterHeadings); headingRecognition.current=recognizeChapterHeadings;
  const [pausePrompt,setPausePrompt]=useState(false);
  const [chapterCandidate,setChapterCandidate]=useState<string|null>(null);
  const escapeArmed=useRef(false);
  const [tabHint,setTabHint]=useState<string|null>(null);
  const tabNotice=useRef<((text:string)=>void)|null>(null);tabNotice.current=setTabHint;
  useEffect(()=>{if(!tabHint)return;const t=setTimeout(()=>setTabHint(null),8000);return()=>clearTimeout(t);},[tabHint]);
  const startChapterRef=useRef(onStartChapter);startChapterRef.current=onStartChapter;
  const chapterCandidateRef=useRef<string|null>(null);chapterCandidateRef.current=chapterCandidate;
  const [proofIssue, setProofIssue] = useState<PlacedIssue | null>(null);
  const activate = useRef<(issue: PlacedIssue | null) => void>(() => undefined);
  activate.current = setProofIssue;

  const editor = useEditor({
    extensions: [
      // Intentional prose profile (C03): unsupported structural nodes are
      // disabled here AND rejected at the native boundary. Do not re-enable
      // nodes without extending the block-identity model and both validators.
      StarterKit.configure({
        blockquote: false,
        bulletList: false,
        orderedList: false,
        listItem: false,
        codeBlock: false,
        horizontalRule: false,
        link: false, // autolink marks typed text; not part of the prose profile
      }),
      UniqueID.configure({ types: ['paragraph', 'heading'], attributeName: 'id' }),
      // Underlines only: never part of the document, history or saved text.
      Proofreading.configure({ onActivate: issue => activate.current(issue) }),
      // Highlights only, like proofreading; replacing is an ordinary undoable edit.
      FindReplace,
      // Read at typing time, so switching it in Settings needs no editor reload.
      SmartPunctuation.configure({ enabled: () => getAppPrefs().smartPunctuation }),
      Invisibles.configure({ enabled: () => getAppPrefs().showInvisibles }),
      // Centred / right-aligned text and block quotes, as optional block attributes.
      BlockFormat,
      CommentMarks,
      NameLinks,
      WritingFeelExtension,
    ],
    content: parseHead(initialHeadJson),
    editable,
    editorProps:{
      // The app's own proofreader draws the underlines; the webview's would double them.
      attributes:{spellcheck:'false','aria-label':'Manuscript text'},
      handleKeyDown(view,event){
        if((event.ctrlKey||event.metaKey)&&event.altKey&&!event.shiftKey&&event.key==='Enter'&&view.editable&&!view.composing&&chapterCandidateRef.current&&startChapterRef.current){
          event.preventDefault();startChapterRef.current(chapterCandidateRef.current);return true;
        }
        // Tab never puts a tab character into the prose (e-readers collapse
        // them and typesetters strip them). At the start of a paragraph it
        // gives the first-line indent the author is reaching for; elsewhere it
        // does nothing. Escape then Tab leaves the page for keyboard users.
        if(event.key==='Escape'){escapeArmed.current=true;}
        else if(event.key==='Tab'&&!event.shiftKey&&!event.ctrlKey&&!event.metaKey&&!event.altKey&&view.editable&&!view.composing){
          if(escapeArmed.current){escapeArmed.current=false;return false;}
          const {selection}=view.state;
          if(selection.empty&&selection.$from.parent.type.name==='paragraph'&&selection.$from.parentOffset===0&&getAppPrefs().paragraphStyle!=='indented'){
            setAppPrefs({paragraphStyle:'indented'});tabNotice.current?.('First-line indent is now on for every paragraph. Change it under View → Customize UI…');
          }
          event.preventDefault();return true;
        }else if(event.key!=='Shift'&&event.key!=='Control'&&event.key!=='Alt'&&event.key!=='Meta'){escapeArmed.current=false;}
        // A complete, isolated heading line is deterministic structure, not an
        // AI guess based on blank lines. This formats text, not the chapter tree.
        if(!headingRecognition.current||!view.editable||view.composing||event.key!=='Enter'||event.shiftKey||event.ctrlKey||event.metaKey||event.altKey)return false;
        const {selection}=view.state;const parent=selection.$from.parent;
        if(!selection.empty||parent.type.name!=='paragraph'||selection.$from.parentOffset!==parent.content.size)return false;
        if(!recognizedChapterTitle(parent.textContent.trim()))return false;
        // Convert and open the next paragraph in ONE transaction. Leaving the
        // heading as the last block for a moment makes the editor append its own
        // trailing paragraph, and the ordinary Enter then added a second one.
        const {schema}=view.state;const start=selection.$from.before();const after=start+parent.nodeSize;
        const tr=view.state.tr.setNodeMarkup(start,schema.nodes.heading,{...parent.attrs,level:1});
        tr.insert(after,schema.nodes.paragraph.create());
        view.dispatch(tr.setSelection(TextSelection.create(tr.doc,after+1)).scrollIntoView());
        event.preventDefault();return true;
      },
    },
    onUpdate({ editor }) {
      const doc = editor.getJSON() as TiptapNode;
      if (!authored.current && canonicalJson(doc) === initialCanonical) {
        return; // initialization noise, not authorship (SA01)
      }
      authored.current = true;
      onDocChanged(doc);
    },
  });

  usePlainJson(editor);
  const commentsKey = JSON.stringify(comments ?? []);
  useEffect(() => { showComments(editor, comments ?? []); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, [editor, commentsKey, reloadToken]);
  useEffect(() => { setWritingFeel(editor, { typewriter, focus: focusText }); }, [editor, typewriter, focusText, reloadToken]);
  const openName = useRef(onOpenStoryName); openName.current = onOpenStoryName;
  const namesKey = JSON.stringify(storyNames ?? []);
  useEffect(() => { showNameLinks(editor, storyNames ?? [], n => openName.current?.(n)); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, [editor, namesKey, reloadToken]);

  // P08: offer a non-destructive action on a title, or just after Enter on
  // that title. Selection changes never create a chapter by themselves.
  useEffect(()=>{
    if(!editor)return;
    const update=()=>{
      if(editor.isDestroyed||!editor.state.selection.empty||editor.view.composing){setChapterCandidate(null);return;}
      const doc=editor.getJSON() as TiptapNode;const blocks=doc.content??[];let index=selectionBlockIndex(editor);
      if(!chapterHeadingTitle(blocks[index])&&index>0&&blocks[index]?.type==='paragraph'&&!plainTextFromDoc({type:'doc',content:[blocks[index]]}).trim())index--;
      const block=blocks[index];const id=chapterHeadingTitle(block)&&typeof block?.attrs?.id==='string'?block.attrs.id:null;
      setChapterCandidate(id);
    };
    update();editor.on('selectionUpdate',update);editor.on('transaction',update);
    return()=>{editor.off('selectionUpdate',update);editor.off('transaction',update);};
  },[editor,sessionKey,reloadToken]);

  // Optional local nudge: a pause is not diagnosed as writer's block. No
  // request is made, text is not selected, and the caret is never moved.
  useEffect(()=>{
    setPausePrompt(false);
    if(!editor||!pauseHelp||!onSceneHelp)return;
    let timer:ReturnType<typeof setTimeout>|null=null;
    const clear=()=>{if(timer)clearTimeout(timer);timer=null;};
    const changed=()=>{clear();setPausePrompt(false);timer=setTimeout(()=>{
      timer=null;if(editor.isDestroyed||!editor.isEditable||!editor.view.hasFocus()||editor.view.composing)return;
      const {selection}=editor.state;const text=selection.$from.parent.textContent.trim();
      if(selection.empty&&text.length>=20&&!/[.!?…]["'”’)]*$/.test(text))setPausePrompt(true);
    },60000);};
    const blur=()=>{clear();setPausePrompt(false);};
    editor.on('update',changed);editor.on('blur',blur);
    return()=>{clear();editor.off('update',changed);editor.off('blur',blur);};
  },[editor,pauseHelp,onSceneHelp]);

  // Register the LIVE editor instance on every (re)creation — React StrictMode
  // destroys and recreates editors, so a one-shot onCreate callback leaves
  // callers holding a destroyed instance (found via C02 split regression).
  const onReadyRef = useRef(onReady);
  onReadyRef.current = onReady;
  useEffect(() => {
    if (!editor) return;
    onReadyRef.current(editor);
    return () => onReadyRef.current(null);
  }, [editor]);

  // Deliberate reloads only: mount + restore token. Never on save acks.
  // Comparison is canonical (sorted keys) — JSON key order is not semantic.
  useEffect(() => {
    if (!editor || editor.isDestroyed) return;
    const current = canonicalJson(editor.getJSON());
    if (current !== initialCanonical) {
      editor.commands.setContent(parseHead(initialHeadJson), { emitUpdate: false });
    }
    authored.current = false; // deliberate reload: new baseline
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [editor, reloadToken]);

  useEffect(() => {
    editor?.setEditable(editable);
  }, [editor, editable]);

  // C04: deliberate selection restore (return bookmark / open-for-editing).
  // Applied once per token, AFTER hydration, by stable block id — never by
  // DOM indexes or mutable absolute offsets.
  const appliedFocusToken = useRef(-1);
  useEffect(() => {
    if (!editor || editor.isDestroyed || !pendingFocus) return;
    if (appliedFocusToken.current === pendingFocus.token) return;
    appliedFocusToken.current = pendingFocus.token;
    const { blockId, start, end } = pendingFocus;
    let from = -1;
    let to = -1;
    editor.state.doc.forEach((node, offset) => {
      if (from !== -1) return;
      if ((node.attrs as { id?: string }).id === blockId) {
        const base = offset + 1; // first position inside the block's content
        const size = node.content.size;
        from = base + Math.max(0, Math.min(start, size));
        to = base + Math.max(from - base, Math.min(end, size));
      }
    });
    if (from === -1) return; // block no longer exists — callers banner honestly
    editor.chain().focus().setTextSelection({ from, to }).scrollIntoView().run();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [editor, pendingFocus?.token]);

  const proof = useProofreading(editor, proofreading ?? {});
  const closeProof = useRef(() => setProofIssue(null)).current;
  useEffect(() => { setProofIssue(null); }, [sessionKey, reloadToken]);

  const navigateIssue=(direction:1|-1)=>{
    if(!editor||editor.isDestroyed||editor.view.composing)return;
    const valid=proof.issues.filter(i=>i.documentJson===JSON.stringify(editor.getJSON()));
    const index=nextIssueIndex(valid,editor.state.selection.from,direction,proofIssue?.key);if(index<0)return;
    const next=valid[index];editor.chain().setTextSelection({from:next.pos,to:next.end}).scrollIntoView().run();setProofIssue(next);
  };
  // A grammar engine change invalidates open GRAMMAR comments only. Closing a
  // spelling or wording card here made it vanish under the author's pointer
  // when the offline engine finished (or failed) loading just after a click.
  useEffect(()=>{setProofIssue(open=>open&&open.kind!=='grammar'?open:null);},[proof.grammar.key,proof.grammar.enabled,proof.grammar.failed]);
  const bookKey=JSON.stringify(proofreading?.book);
  useEffect(()=>{setProofIssue(null);},[bookKey]);
  const words = editor ? wordCount(plainTextFromDoc(editor.getJSON() as TiptapNode)) : 0;
  // Tracked in state: the toolbar must redraw when only the selection changes.
  const [selectedWords, setSelectedWords] = useState(0);
  const [, setToolbarTick] = useState(0);
  useEffect(() => {
    if (!editor) return;
    const update = () => { const { empty, from, to } = editor.state.selection; setSelectedWords(empty ? 0 : wordCount(editor.state.doc.textBetween(from, to, ' '))); };
    // Pressed states (bold, underline, heading) follow every editor change,
    // including a mark armed for the next typed word.
    const redraw = () => setToolbarTick(n => n + 1);
    editor.on('selectionUpdate', update); editor.on('update', update); editor.on('transaction', redraw);
    return () => { editor.off('selectionUpdate', update); editor.off('update', update); editor.off('transaction', redraw); };
  }, [editor]);
  const [find, setFindOpen] = useState<{ replace: boolean; token: number } | null>(null);
  const openFind = (replace: boolean) => setFindOpen(old => ({ replace: replace || !!old?.replace, token: (old?.token ?? 0) + 1 }));
  useEffect(() => { setFindOpen(null); }, [sessionKey, reloadToken]);
  // The menu bar asks for Find through an event on the page element, so it
  // needs no handle on this component's state.
  useEffect(() => {
    if (!editor) return;
    const dom = editor.view.dom, onCommand = (e: Event) => { const detail = (e as CustomEvent<{ kind: string }>).detail; if (detail?.kind === 'find') openFind(false); else if (detail?.kind === 'replace') openFind(true); };
    dom.addEventListener(EDITOR_COMMAND, onCommand);
    return () => dom.removeEventListener(EDITOR_COMMAND, onCommand);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [editor]);

  if (!editor) return null;

  // The full engine message stays available to assistive technology and as a tooltip.
  const grammarLabel = proof.grammar.failed ? (proof.grammar.limited ? 'Basic grammar' : 'Grammar unavailable')
    : proof.grammar.message === 'Loading offline grammar…' ? 'Grammar…' : 'Grammar on';
  const saveLabel: Record<SaveState, string> = {
    clean: 'Saved',
    pending: 'Unsaved (saving soon…)',
    saving: 'Saving…',
    error: 'SAVE FAILED — text kept, not saved',
  };

  return (
    <div className="editor-pane" onKeyDown={e=>{
      // Find (Ctrl/Cmd+F) and replace (Ctrl/Cmd+H; Cmd+Option+F on a Mac) for this scene.
      if((e.ctrlKey||e.metaKey)&&!e.shiftKey&&!editor.view.composing){const k=e.key.toLowerCase();
        if(k==='f'&&!e.altKey){e.preventDefault();e.stopPropagation();openFind(false);return;}
        if(e.code==='KeyM'&&e.altKey&&onComment){e.preventDefault();e.stopPropagation();onComment();return;}
        if((k==='h'&&!e.altKey&&e.ctrlKey)||(e.code==='KeyF'&&e.altKey&&e.metaKey)){e.preventDefault();e.stopPropagation();openFind(true);return;}}
      if(e.key==='F7'&&!e.altKey&&!e.ctrlKey&&!e.metaKey&&!editor.view.composing){e.preventDefault();e.stopPropagation();navigateIssue(e.shiftKey?-1:1);}}}>
      {/* Clicking a toolbar button must not take focus from the page: the caret
          (and any pending bold/underline for the next typed word) stays put. */}
      <div className="toolbar" role="toolbar" aria-label="Formatting" onMouseDown={e => { if ((e.target as HTMLElement).closest('button')) e.preventDefault(); }}>
        <button type="button" disabled={!editable} onClick={() => editor.chain().focus().toggleBold().run()} aria-pressed={editor.isActive('bold')}>B</button>
        <button type="button" disabled={!editable} onClick={() => editor.chain().focus().toggleItalic().run()} aria-pressed={editor.isActive('italic')}>I</button>
        <button type="button" title="Underline (Ctrl/Cmd+U)" aria-label="Underline" disabled={!editable} onClick={() => editor.chain().focus().toggleUnderline().run()} aria-pressed={editor.isActive('underline')}><u>U</u></button>
        <button type="button" title="Chapter heading (text formatting only)" disabled={!editable} onClick={()=>editor.chain().focus().toggleHeading({level:1}).run()} aria-pressed={editor.isActive('heading',{level:1})}>H1</button>
        <button type="button" disabled={!editable} onClick={() => editor.chain().focus().toggleHeading({ level: 2 }).run()} aria-pressed={editor.isActive('heading', { level: 2 })}>H2</button>
        <button type="button" disabled={!editable} onClick={() => editor.chain().focus().setParagraph().run()} aria-pressed={editor.isActive('paragraph')}>¶</button>
        <button type="button" aria-label="Undo" disabled={!editable || !editor.can().undo()} onClick={() => editor.chain().focus().undo().run()}>Undo</button>
        <button type="button" aria-label="Redo" disabled={!editable || !editor.can().redo()} onClick={() => editor.chain().focus().redo().run()}>Redo</button>
        {onSceneBreak && <button type="button" disabled={!editable} title="End the scene here. What follows the cursor becomes the next scene, and exports print a centred break between them." onClick={onSceneBreak}>Scene break</button>}
        {onComment && <button type="button" disabled={selectedWords === 0} title="Add a comment or a “fix later” marker on the selected words (Ctrl/Cmd+Alt+M)" onClick={onComment}>Comment</button>}
        <button type="button" title="Find and replace in this scene (Ctrl/Cmd+F)" aria-pressed={!!find} onClick={() => find ? setFindOpen(null) : openFind(false)}>Find</button>
      </div>
      {tabHint && <div className="chapter-intent" role="status"><small>{tabHint}</small></div>}
      {find && <FindBar editor={editor} editable={editable} withReplace={find.replace} focusToken={find.token} onClose={() => setFindOpen(null)} />}
      {onStartChapter&&chapterCandidate&&<div className="chapter-intent"><button type="button" disabled={!editable} aria-keyshortcuts="Control+Alt+Enter Meta+Alt+Enter" onMouseDown={e=>e.preventDefault()} onClick={()=>onStartChapter(chapterCandidate)}>Start a chapter here…</button><small>Preview first. Ctrl/Cmd+Alt+Enter. Blank lines do not create chapters.</small></div>}
      <SelectionAssist editor={editor} sessionKey={`${sessionKey}:${reloadToken}`} provider={revisionProvider} onDiscuss={onDiscuss} onValidate={onValidate} onSynonyms={onSynonyms} />
      <EditorContent editor={editor} className={`editor-content${typewriter ? ' typewriter' : ''}`} />
      {/* Everything about the state of this scene lives in one quiet line under
          the page, so nothing but the toolbar sits between the author and the prose. */}
      <div className="status-bar" role="group" aria-label="Scene status">
        <span className={`save-status save-${saveState}`} role="status" aria-live="polite">{saveLabel[saveState]}</span>
        {readOnly && <span className="read-only-chip" role="status">Read-only <button type="button" className="link-button" onClick={onLeaveReadOnly}>Edit</button></span>}
        <span className="word-count" data-testid="word-count">{words} words</span>
        {selectedWords > 0 && <span className="word-count" data-testid="selection-count">{selectedWords.toLocaleString()} selected</span>}
        {otherSceneWords !== undefined && <span className="word-count" data-testid="book-count" title="Words in the whole book: this scene as it stands plus every other saved scene">{(otherSceneWords + words).toLocaleString()} in book</span>}
        <span className="spacer" />
        <span className="proof-chip" role="group" aria-label="Proofreading navigation">
          <button type="button" disabled={!proof.issues.length} aria-keyshortcuts="Shift+F7" aria-label="Previous issue (Shift+F7)" title="Previous issue (Shift+F7)" onClick={()=>navigateIssue(-1)}>‹</button>
          <span role="status">{proof.issues.length ? `${proof.issues.length} to review` : 'Nothing to review'}</span>
          <button type="button" disabled={!proof.issues.length} aria-keyshortcuts="F7" aria-label="Next issue (F7)" title="Next issue (F7)" onClick={()=>navigateIssue(1)}>›</button>
          {proof.ignoredCount>0&&<button type="button" className="link-button" title="Bring back the comments you ignored since opening this scene" onClick={proof.clearIgnores}>Show {proof.ignoredCount} ignored</button>}
        </span>
        {proof.grammar.enabled&&<span className="grammar-chip" aria-label="Offline grammar status" title={proof.grammar.message}>
          <span role="status"><span className="visually-hidden">{proof.grammar.message}</span><span aria-hidden="true">{grammarLabel}</span></span>
          {proof.grammar.failed&&<button type="button" className="link-button" aria-label="Retry offline grammar" onClick={proof.grammar.retry}>Retry</button>}
        </span>}
      </div>
      {proofIssue && <ProofCard key={`${proofIssue.key}:${proofIssue.pos}`} editor={editor} issue={proofIssue} speller={proof.speller} onClose={closeProof}
        onIgnore={() => proof.ignore(proofIssue)} onAddWord={proof.addWord} onBookChoice={proof.choose} onNavigate={navigateIssue} onAiDecision={onAiDecision} onAcceptAi={onAcceptAi} onEditorialDecision={onEditorialDecision} />}
      {pausePrompt&&<div className="pause-help" role="status"><span>Would a question about this scene help?</span><button type="button" onMouseDown={e=>e.preventDefault()} onClick={()=>{setPausePrompt(false);onSceneHelp?.();}}>Work through the scene</button><button type="button" onMouseDown={e=>e.preventDefault()} onClick={()=>setPausePrompt(false)}>Keep writing</button><small>No text has been sent. Scene help opens a review with an explicit source selection.</small></div>}
    </div>
  );
}

/** Top-level block index of the selection: which document child contains the
 *  caret. Derived from block offsets, never from resolve() index semantics
 *  (index(1) was inline-position indexing — R04). */
export function selectionBlockIndex(editor: TiptapEditorInstance): number {
  const { doc, selection } = editor.state;
  const $pos = doc.resolve(selection.from);
  if ($pos.depth === 0) {
    // Caret between top-level nodes: index() at doc depth is well-defined.
    return $pos.index(0);
  }
  const before = $pos.before(1); // position immediately before the containing block
  let blockIndex = 0;
  doc.forEach((_node, offset, index) => {
    if (offset === before) blockIndex = index;
  });
  return blockIndex;
}
