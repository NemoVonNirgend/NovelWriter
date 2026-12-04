import {AiDiagnostics} from './features/AiDiagnostics';
import type {DiagnosticStatus} from './features/AiDiagnostics';
import {validateReferenceToolSlices} from './domain/documentation';
import {captureChapterIntent,commitChapterIntent} from './services/chapterBoundary';
import type {ChapterBoundaryIntent} from './services/chapterBoundary';
import type {ChapterOperationSummary,ChapterBoundaryOutcome} from './domain/chapterBoundary';
import {ChapterBoundaryDialog,ChapterBoundaryHistory,ChapterBoundarySnapshot} from './features/ChapterBoundary';
import {useBookProofPreferences} from './services/useBookProofPreferences';
import {TemporaryProofIgnores} from './proofreading/decisions';
import type { MaintenanceClaim } from './domain/maintenance';
import { applyMaintenanceReply } from './services/maintenanceReply';
import { recordDocumentationCompletion } from './services/documentationAutomation';
import { runConversation } from './services/conversationCoordinator';
import { requireConversationBoundary } from './domain/conversation';
import type { ConversationSelection, ReferenceActionSuggestion } from './domain/conversation';
import type { SourceDescriptor } from './domain/sourceContracts';
import { ReferencePreview } from './features/workspace/ReferencePreview';
import { CustomizeUi } from './features/CustomizeUi';
import { SpecialCharacters } from './features/SpecialCharacters';
import { CommentDialog } from './features/CommentDialog';
import { BookSnapshots } from './features/BookSnapshots';
import { EditorChanges } from './features/EditorChanges';
import { Lorebooks } from './features/Lorebooks';
import { Outline } from './features/Outline';
import { Statistics } from './features/Statistics';
import { AiUsage } from './features/AiUsage';
import { Onboarding } from './features/Onboarding';
import { AssistantSetup } from './features/assistant/AssistantSetup';
import { isEnglish } from './proofreading/spelling';
import { setWritingFeel } from './editor/writingFeel';
import { canReadAloud, RATES, ReadAloud } from './services/readAloud';
import { lorebookRequest, sameLorebookText, withSeries } from './domain/lorebooks';
import { applyEditorChanges } from './domain/editorChanges';
import { takeBookSnapshot } from './domain/bookSnapshots';
import { addAuthorComment } from './domain/authorComments';
import type { CommentTarget } from './domain/authorComments';
import { WordCountDialog } from './features/WordCountDialog';
import { changeCase, clearFormatting } from './editor/formatting';
import { refreshInvisibles } from './editor/invisibles';
import { commentCount } from './domain/comments';
import { storyNames } from './domain/storyNames';
import type { StoryName } from './domain/storyNames';
import type { ProofPreferences } from './domain/proofPreferences';
import type { AuthorWorkspace } from './domain/workspace';
import { KeyboardShortcuts } from './features/KeyboardShortcuts';
import { backupStamp, folderOf, inFolder, rememberScene } from './services/bookShelf';
import type { BookShelf, ShelfBook } from './services/bookShelf';
import { captureReferenceEvidence } from './services/referenceEvidence';
import { currentNotebookCards, recordContextIsCurrent } from './domain/referenceLibrary';
import type { ReferenceAction } from './domain/referenceLibrary';
import { useDocumentationAutomation } from './services/useDocumentationAutomation';
import { readReferenceFile } from './services/referenceImport';
import { prepareWelcomeReferences } from './services/welcomeReferences';
import {appendReasoning,emptyReasoningTrace} from './services/reasoningTrace';
import type { WelcomeReadActivity, WelcomeReadProgress } from './services/welcomeReferences';
import { activeReferences, referenceDocumentId } from './domain/referenceLibrary';
import { validateReferenceSlices } from './domain/documentation';
import type { ReferenceSlice } from './domain/documentation';
import { bookAssistantConsent } from './domain/documentation';
import { selectCurrentAnnotations } from './domain/annotations';
import { useWritingTools } from './services/useWritingTools';
import { useFocusTimer } from './services/useFocusTimer';
import { applyMechanics } from './editor/applyMechanics';
import type { MechanicsRun } from './domain/writingTools';
import { BookExport } from './features/BookExport';
import { exportDocx, exportEpub, exportManuscriptDocx, exportPrintHtml } from './domain/bookExport';
import type { Publication } from './domain/documentation';
import { savePublication } from './domain/authorEdits';
import type { BookFormat, BookMetadata } from './domain/bookExport';
import { RecoveryCenter } from './features/RecoveryCenter';
import { recoveryKey } from './domain/recovery';
import type { RecoveryDraft } from './domain/recovery';
import { validateWorkspace } from './domain/workspace';
import { ManuscriptImport } from './features/ManuscriptImport';
import { printableManuscript } from './domain/manuscriptTransfer';
import type { ManuscriptPlan } from './domain/manuscriptTransfer';
import { StoryWorkspace } from './features/workspace/StoryWorkspace';
import type { WorkspaceTab } from './features/workspace/StoryWorkspace';
import { useAuthorWorkspace } from './services/useAuthorWorkspace';
import { captureWorkspaceContext, suggestRelatedScenes, id as workspaceId } from './domain/workspace';
import type { ReviewMode, WorkspaceMode, ReviewRun, WorkspaceContext } from './domain/workspace';
import { applyWorkspaceReply } from './services/workspaceProvider';

// App composition (C00–C03 + SA00–SA05). One serialized transition protocol
// covers selection, structural operations, restore, export/backup/import,
// project close/open, and native window close: flush the scene save session
// (typed result), proceed only on acknowledgment, stay-with-draft otherwise.
// Structural operations additionally lock editing for their duration so
// concurrent typing cannot be abandoned by a scene switch. Project-session
// epochs fence stale refreshes and pending actions.

import { Channel, invoke } from '@tauri-apps/api/core';
import { publicTransportError } from './services/chatResponse';
import { compactConversation } from './services/chatCompaction';
import { chatContext, contextWindow } from './domain/chatContext';
import { conversationAttempt, markConversationPending, markConversationFailed } from './domain/conversationAttempts';
import { activeMessages, editChatMessage, removeChatMessage, restoreChatMessages } from './domain/chatMessages';
import { save as saveDialog, open as openDialog } from '@tauri-apps/plugin-dialog';
import { getCurrentWindow } from '@tauri-apps/api/window';
import { PromptHost } from './features/PromptHost';
import { confirmDialog, promptDialog } from './services/uiDialogs';
import type { Editor as TiptapEditorInstance } from '@tiptap/react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createMemoryRepository, repoFaults } from './adapters/memoryRepository';
import { currentSessionEpoch, nativeRepository } from './adapters/nativeRepository';
import type { Repository } from './adapters/repository';
import type { TiptapNode } from './domain/editorProjection';
import { blocksFromDoc, wordCount } from './domain/editorProjection';
import type { JobSpec, ProjectState, Scene, SceneSnapshot } from './domain/types';
import { EXTRACTION_TASK, PROMPT_VERSION, PROVIDER_MOCK, SCHEMA_VERSION } from './domain/types';
import { EDITOR_COMMAND, SceneEditor, selectionBlockIndex } from './editor/SceneEditor';
import { Lorebook } from './features/Lorebook';
import { ProjectGate } from './features/ProjectGate';
import { BrandMark } from './features/BrandMark';
import type { PreviewRequest } from './features/SourcePreview';
import { SourcePreview } from './features/SourcePreview';
import { SceneTree } from './features/SceneTree';
import { AnalysisQueue } from './services/analysisQueue';
import { installCloseGuard } from './services/closeGuard';
import { createMockProvider, DEMO_MANUSCRIPT } from './services/mockProvider';
import { activeRoutes, createAssistantSetup, createNativeAiClient } from './services/nativeAiClient';
import type { AssistantSettings, NativeAiClient, NativeAiStatus, NativeConnection } from './services/nativeAiClient';
import { AssistantPanel } from './features/assistant/AssistantPanel';
import type { AssistantMode } from './features/assistant/AssistantPanel';
import { SettingsPanel } from './features/SettingsPanel';
import { AiPanel } from './features/assistant/AiPanel';
import { getAppPrefs, setAppPrefs, setBookManaged, useAppPrefs } from './services/appPrefs';
import type { AiFinding } from './proofreading/types';
import { MenuButton } from './features/MenuButton';
import type { MenuEntry } from './features/MenuButton';
import { createFixtureRevisionProvider } from './services/revisionProvider';
import type { RevisionProvider } from './services/revisionProvider';
import { allowsAnalysis } from './services/analysisAuthorization';
import type { AnalysisAuthorization } from './services/analysisAuthorization';
import { resolveBookmark } from './domain/bookmarks';
import type { AnalysisProvider } from './services/provider';
import { useSceneSaveSession } from './services/saveCoordinator';

const NATIVE = typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;
const MOD = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform) ? '⌘' : 'Ctrl';
const NO_NAMES: StoryName[] = [];
/** The whole-book count is recomputed only when saved text, story issues or wording choices change. */
let commentsMemo: { key: string; count: number } | null = null;
function commentsWaitingFor(state: ProjectState, w: AuthorWorkspace, preferences: ProofPreferences, wording: boolean): number {
  const key = JSON.stringify([state.project.project_id, state.scenes.map(s => [s.scene_id, s.revision, s.deleted, s.chapter_id]), state.chapters.map(c => [c.chapter_id, c.deleted]), w.findings.map(f => [f.id, f.status]), w.documentation.author_comments?.map(c => [c.id, c.status, c.scene_id]), state.entities.map(e => [e.entity_id, e.name, e.aliases, e.review_status]), w.documentation.cards.map(c => [c.kind, c.name]), w.entity_profiles.map(p => p.preferred_name), preferences, wording]);
  if (commentsMemo?.key !== key) commentsMemo = { key, count: commentCount(w, state, preferences, wording) };
  return commentsMemo.count;
}
/** The folder of the book just created or opened becomes the book folder listed on the opening page. */
const rememberBooksFolder = (path: string) => { const folder = folderOf(path); if (folder) setAppPrefs({ booksFolder: folder }); };
const DEMO_TITLE = 'The Ferryman’s Debt';
// Three places beside the page: talk to the assistant, read and edit what is
// known about the story, and see what has been marked for attention. Setup lives in the Settings dialog.
const PANEL_TABS = [['assistant', 'Assistant'], ['story', 'Story'], ['review', 'Comments']] as const;

const docOf = (blocks: TiptapNode[]): TiptapNode => ({ type: 'doc', content: blocks });
const contentOf = (headJson: string | null): TiptapNode[] => {
  if (!headJson) return [];
  try { return ((JSON.parse(headJson) as TiptapNode).content) ?? []; } catch { return []; }
};
function plainTextOf(doc: TiptapNode): string {
  const text = (node: TiptapNode): string =>
    node.type === 'text' ? (node.text ?? '') : node.type === 'hardBreak' ? '\n' : (node.content ?? []).map(text).join('');
  return (doc.content ?? []).map(text).join('\n\n');
}

/** C04 return bookmark: enough stable identity (block id + offsets + quote
 *  context) to resolve honestly after edits, plus scroll context. Never
 *  chapter numbers, DOM indexes, or bare absolute offsets. */
interface ReturnBookmark {
  epoch: number;
  sceneId: string;
  sceneTitle: string;
  blockId: string | null;
  start: number;
  end: number;
  quote: string;
  prefix: string;
  suffix: string;
  scrollTop: number;
}

/** First scrollable ancestor of the editor DOM (best-effort scroll context). */
function scrollParentOf(dom: HTMLElement): HTMLElement | null {
  let el: HTMLElement | null = dom;
  while (el) {
    if (el.scrollHeight > el.clientHeight + 1) return el;
    el = el.parentElement;
  }
  return null;
}

export default function App() {
  const appPrefs = useAppPrefs();
  const repo: Repository = useMemo(() => (NATIVE ? nativeRepository : createMemoryRepository()), []);
  const [state, setState] = useState<ProjectState | null>(null);
  const [currentSceneId, commitCurrentSceneId] = useState<string | null>(null);
  const activeSceneIdRef = useRef<string | null>(null);
  const setCurrentSceneId = useCallback((id: string | null) => { activeSceneIdRef.current = id; commitCurrentSceneId(id); }, []);
  const [sessionEpoch, setSessionEpoch] = useState(0);
  const [reloadToken, setReloadToken] = useState(0);
  // Everything opens beside the page, in one side panel — never a separate screen.
  type PanelTab = 'assistant' | 'story' | 'review';
  const [settingsOpen, setSettingsOpen] = useState(false);
  const settingsCard = useRef<HTMLElement | null>(null);
  // Focus the dialog when it opens so Escape and Tab work from the first key.
  useEffect(() => { if (settingsOpen) settingsCard.current?.focus(); }, [settingsOpen]);
  type SettingsSection = 'ai' | 'writing' | 'proofreading' | 'appearance' | 'book';
  const [tab, setTab] = useState<PanelTab>('assistant');
  const [settingsView, setSettingsView] = useState<{ section: SettingsSection; key: number }>({ section: 'writing', key: 0 });
  const [importFile, setImportFile] = useState<File | null>(null);
  // App-level assistant setup (provider + model; the key stays native).
  const setupApi = useMemo(() => (NATIVE ? createAssistantSetup(invoke) : null), []);
  const diagnosticApi=useMemo(()=>NATIVE?{status:()=>invoke<DiagnosticStatus>('ai_diagnostics_status'),set:(enabled:boolean)=>invoke<DiagnosticStatus>('ai_diagnostics_set',{enabled}),open:()=>invoke<void>('ai_diagnostics_open')}:null,[]);
  const [assistantSettings, setAssistantSettings] = useState<AssistantSettings | null>(null);
  const [assistantLoaded, setAssistantLoaded] = useState(!NATIVE);
  const [assistantConnecting, setAssistantConnecting] = useState(false);
  const assistantAttempt = useRef<string | null>(null);
  const [preview, setPreview] = useState<PreviewRequest | null>(null);
  const [searchQuery, setSearchQuery] = useState('');
  const [searchResults, setSearchResults] = useState<Array<{ scene_id: string; snippet: string }>>([]);
  const [banner, setBanner] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [structureLocked, setStructureLocked] = useState(false);
  const [chapterError,setChapterError]=useState<string|null>(null);
  const [chapterOriginal,setChapterOriginal]=useState<SceneSnapshot|null>(null);
  const [chapterIntent,setChapterIntent]=useState<ChapterBoundaryIntent|null>(null);
  const chapterIntentOrigin=useRef<{epoch:number;sceneId:string}|null>(null);
  const [chapterOperations,setChapterOperations]=useState<ChapterOperationSummary[]>([]);
  const [chapterHistoryError,setChapterHistoryError]=useState<string|null>(null);
  const [chapterWorking,setChapterWorking]=useState(false);
  const chapterWorkingRef=useRef(false);
  // C06: queue lifetime belongs to the PROJECT-OPEN INSTANCE — not to the
  // refreshed state object (which changes on every save/refresh and would
  // abort/restart in-flight work constantly).
  const [projectInstance, setProjectInstance] = useState(0);
  const authorWorkspace = useAuthorWorkspace(repo, projectInstance, state?.workspace, state?.project.project_id ?? null);
  const bookProof=useBookProofPreferences(repo,projectInstance,state?.proofreading,state?.project.project_id??null);
  const bookProofRef=useRef(bookProof);bookProofRef.current=bookProof;
  const temporaryProofIgnores=useMemo(()=>new TemporaryProofIgnores(),[projectInstance]);
  const workspaceRef = useRef(authorWorkspace); workspaceRef.current = authorWorkspace;
  const referenceBusyRef=useRef(false);
  const [notesView, setNotesView] = useState<{tab:WorkspaceTab;review?:ReviewMode;key:number}>({tab:'overview',key:0});
  const [workspaceEnabled, setWorkspaceEnabled] = useState(false);
  const [workspaceWorking, setWorkspaceWorking] = useState(false);
  const workspaceAbort = useRef<AbortController|null>(null);
  const workspaceModeRef = useRef<WorkspaceMode|null>(null);
  const backgroundRequestRef = useRef<Promise<string>|null>(null);
  const [chatIndication,setChatIndication]=useState<{id:string;text:string}|null>(null);
  const [bookExportOpen,setBookExportOpen]=useState(false);
  const [manuscriptImportOpen, setManuscriptImportOpen] = useState(false);
  const [recoveryRecords,setRecoveryRecords]=useState<RecoveryDraft[]>([]);
  const [recoveryOpen,setRecoveryOpen]=useState(false);
  const [focusMode, setFocusMode] = useState(false);
  const [customizeOpen, setCustomizeOpen] = useState(false);
  const [shortcutsOpen, setShortcutsOpen] = useState(false);
  const [specialOpen, setSpecialOpen] = useState(false);
  const [snapshotsOpen, setSnapshotsOpen] = useState(false);
  const [editorChangesOpen, setEditorChangesOpen] = useState(false);
  const [lorebooks, setLorebooks] = useState<{ answer: string | null } | null>(null);
  const [outlineOpen, setOutlineOpen] = useState(false);
  const [statisticsOpen, setStatisticsOpen] = useState(false);
  const [usageOpen, setUsageOpen] = useState(false);
  // Each new novel gets its own welcome unless the author opts out in Settings.
  // Bind it to the book so delayed dismissal cannot cross project sessions.
  const [welcome, setWelcome] = useState<{ projectId:string; since: number } | null>(null);
  const [reading, setReading] = useState<{ paused: boolean } | null>(null);
  const [commentTarget, setCommentTarget] = useState<CommentTarget | null>(null);
  const [countsOpen, setCountsOpen] = useState(false);
  // A read-through without accidental edits. Not remembered between sessions.
  const [readOnly, setReadOnly] = useState(false);
  const [leftCollapsed, setLeftCollapsed] = useState(false);
  const [rightCollapsed, setRightCollapsed] = useState(false);
  const openNotes = useCallback((section: WorkspaceTab, review?: ReviewMode) => {
    setNotesView(v => ({ tab: section, review, key: v.key + 1 })); setTab(section === 'review' || section === 'mechanics' ? 'review' : 'story'); setRightCollapsed(false); setFocusMode(false);
  }, []);
  const openSettings = useCallback((section: SettingsSection) => {
    setSettingsView(v => ({ section, key: v.key + 1 })); setSettingsOpen(true);
  }, []);
  /** Reopen the side panel on a tab (header menus and the collapsed rail). */
  const showPanel = (next: PanelTab) => { setTab(next); setRightCollapsed(false); setFocusMode(false); };
  const editorRef = useRef<TiptapEditorInstance | null>(null);
  // Credentials and HTTP live in Rust. Configuration does not grant permission.
  const nativeAiRef = useRef<NativeAiClient | null>(null);
  const [aiStatus, setAiStatus] = useState<NativeAiStatus | null>(null);
  const [connection, setConnection] = useState<NativeConnection | null>(null);
  const connectionRef = useRef<NativeConnection | null>(null);
  connectionRef.current = connection;
  const [, setRevisionsEnabled] = useState(false);
  const [revisionProvider, setRevisionProvider] = useState<RevisionProvider>(() => createFixtureRevisionProvider());
  const [provider, setProvider] = useState<AnalysisProvider>(() => createMockProvider());
  const [liveConsented, setLiveConsented] = useState(false);
  const authorizationRef = useRef<AnalysisAuthorization | null>(null);
  const providerRef = useRef(provider);
  providerRef.current = provider;
  const stateRef = useRef<ProjectState | null>(null);
  stateRef.current = state;
  const currentSceneRef = useRef<Scene | null>(null);
  currentSceneRef.current = state?.scenes.find((s) => s.scene_id === currentSceneId && !s.deleted) ?? null;
  const writingTools=useWritingTools({repo,instance:projectInstance,state,store:authorWorkspace,currentSceneId,client:()=>nativeAiRef.current,connection,blocked:busy||structureLocked||workspaceWorking||authorWorkspace.sourceBusy});
  const writingToolsRef=useRef(writingTools);writingToolsRef.current=writingTools;
  const focusTimer=useFocusTimer(repo,projectInstance);
  const focusTimerRef=useRef(focusTimer);focusTimerRef.current=focusTimer;
  const pendingTransition = useRef<{
    label: string;
    action: (ack: FlushAck) => Promise<void>;
    structural: boolean;
    /** MP01.A: origin identity — a pending operation is only retryable in the
     *  project instance and (for scene-scoped work) on the scene it came from.
     *  A successful superseding operation cancels it. */
    origin: { epoch: number; sceneId: string | null };
  } | null>(null);

  // SA03: project-session fencing. Every open/close bumps the epoch; refreshes
  // and queued actions capture it and are dropped when the world moved on.
  const projectEpoch = useRef(0);
  const bumpEpoch = () => { projectEpoch.current += 1; pendingTransition.current = null; };

  // C04: return bookmark for earlier-source navigation. Captured before a
  // deliberate switch (stable block id + UTF-16 offsets + quote context +
  // scroll), fenced by project epoch, resolved HONESTLY against the live text
  // on return — a changed passage is reported, never silently re-guessed.
  const [returnBookmark, setReturnBookmark] = useState<ReturnBookmark | null>(null);
  const pendingReturn = useRef<ReturnBookmark | null>(null);
  const [pendingFocus, setPendingFocus] = useState<{ blockId: string; start: number; end: number; token: number } | null>(null);
  const focusToken = useRef(0);

  // SA02/SC01: the serialized transition chain, held behind a ref with a
  // STABLE callback identity — effects (the native close guard) depend on it
  // and must not be torn down and left uninstalled by ordinary rerenders.
  const transitionChain = useRef<Promise<unknown>>(Promise.resolve());
  const queueTransition = useCallback(<T,>(fn: () => Promise<T>): Promise<T> => {
    const next = transitionChain.current.then(fn, fn);
    transitionChain.current = next.catch(() => undefined);
    return next;
  }, []);

  // Browser test seam (C00/SA00): deterministic faults and barriers.
  useEffect(() => {
    if (!NATIVE) (window as unknown as { __repoFaults?: typeof repoFaults }).__repoFaults = repoFaults;
  }, []);

  const refresh = useCallback(async () => {
    if (!stateRef.current) return;
    const epoch = projectEpoch.current;
    try {
      const next = await repo.refreshState();
      if (projectEpoch.current !== epoch) return; // stale response after close/open
      setState(next);
    } catch { /* project closed mid-flight; fenced by epoch on next open */ }
  }, [repo]);

  // MP03: the queue's repository view is SESSION-BOUND — it captures the
  // project-open epoch at construction, so deferred provider work keeps its
  // ORIGINAL identity and the bridge rejects it after a close/reopen (L02).
  // The queue lives and dies with the project-open instance.
  const queueRef = useRef<AnalysisQueue | null>(null);
  // One effect owns one queue. Cleanup fences immediately, even before its
  // asynchronous storage cancellation finishes. No render constructs a worker.
  useEffect(() => {
    if (projectInstance === 0 || !stateRef.current) return;
    const epoch = projectEpoch.current;
    const owned = new AnalysisQueue(repo.forSession(), provider, {
      onJobsChanged: async () => { if (epoch === projectEpoch.current) await refresh(); },
      onQueueError: message => { if (epoch === projectEpoch.current) setBanner(message); },
    }, { isAuthorized: job => epoch === projectEpoch.current &&
      (provider.isMock || allowsAnalysis(authorizationRef.current, epoch, provider.id, job)) });
    queueRef.current = owned;
    owned.start();
    return () => {
      if (queueRef.current === owned) queueRef.current = null;
      void owned.stop();
    };
  }, [projectInstance, repo, provider, refresh]);

  useEffect(() => {
    if (!NATIVE || projectInstance === 0 || !stateRef.current) return;
    const client = createNativeAiClient(invoke, currentSessionEpoch(), receive => new Channel(receive));
    nativeAiRef.current = client;
    // A new UI lifetime does not inherit hidden background permission.
    void client.pause().then(() => client.status()).then(next => {
      if (nativeAiRef.current === client) setAiStatus(next);
    }).catch(() => { if (nativeAiRef.current === client) setBanner('Native assistance is unavailable. Writing remains offline.'); });
    return () => { if (nativeAiRef.current === client) nativeAiRef.current = null; client.retire(); };
  }, [projectInstance]);

  useEffect(()=>{
    setRecoveryRecords([]);setRecoveryOpen(false);
    if(!projectInstance||!stateRef.current)return;
    const origin=projectEpoch.current;const handle=repo.forSession();
    void handle.listRecoveryDrafts().then(records=>{
      if(origin!==projectEpoch.current)return;
      setRecoveryRecords(records);if(records.length){setRecoveryOpen(true);setBanner(`${records.length} local recovery draft(s) are available. Saved writing has not been changed.`);}
    }).catch(()=>{if(origin===projectEpoch.current)setBanner('Could not read the recovery journal. Normal manuscript saving remains separate.');});
  },[projectInstance,repo]);

  const currentScene = currentSceneRef.current;
  const jobSpec = useCallback((): JobSpec => {
    const selected = providerRef.current;
    const grant = authorizationRef.current;
    // Routine autosaves only create live jobs with explicit whole-project
    // background permission. A one-scene grant is used only by its action.
    const active = !selected.isMock && grant?.projectEpoch === projectEpoch.current &&
      grant.providerId === selected.id && grant.scope.kind === 'project' ? selected : null;
    return { job_id: crypto.randomUUID(), task: EXTRACTION_TASK,
      provider_id: active?.id ?? PROVIDER_MOCK,
      prompt_version: active?.promptVersion ?? PROMPT_VERSION,
      schema_version: active?.schemaVersion ?? SCHEMA_VERSION, order_sensitive: false };
  }, []);

  const { session, emergencyExport } = useSceneSaveSession({
    repo,
    sceneId: currentSceneId,
    sessionEpoch,
    baselineRevision: currentScene?.revision ?? 0,
    jobSpec,
    onSaved: () => void refresh(),
  });
  const sessionRef = useRef(session);
  sessionRef.current = session;

  // ---- the guarded transition protocol (C01 + SA02/SA03) ----

  /**
   * Flush the current draft, then run `action` under the serialized
   * transition chain. `structural` additionally locks editing for the
   * duration so concurrent typing cannot be abandoned by a scene switch.
   * On flush failure: STAY, keep the draft, queue the action behind an
   * explicit retry/discard. Returns true when the action ran.
   */
  /** Post-flush acknowledgment handed to actions: fresh authoritative
   *  revisions, never pre-flush React captures (SC01-C dirty-merge fix). */
  type FlushAck = { ok: true; revision: number } | { ok: false; reason: string };
  const guarded = useCallback(async (label: string, action: (ack: FlushAck) => Promise<void>, structural = false): Promise<boolean> => {
    // MP01.A: a new operation SUPERSEDES any pending one. A successful (or
    // even merely newer) transition invalidates the old descriptor — a later
    // Retry must never execute an action queued for a previous context.
    pendingTransition.current = null;
    const origin = { epoch: projectEpoch.current, sceneId: activeSceneIdRef.current };
    return queueTransition(async () => {
      if (origin.epoch !== projectEpoch.current || (structural && origin.sceneId !== activeSceneIdRef.current)) return false;
      // SA02/MP01.A: replacing/structural transitions lock editing for the
      // WHOLE protocol — lock, drain, capture, commit, activate — so typing
      // cannot be retired by a switch or close (M01/L03).
      if(structural&&editorRef.current?.view.composing){setBanner('Finish composing the current word before changing chapter structure.');return false;}
      const lockedEditor = structural ? editorRef.current : null;
      if (structural) { lockedEditor?.setEditable(false); setStructureLocked(true); }
      try {
        const proofPrefs=bookProofRef.current;
        if((proofPrefs.dirty||proofPrefs.error)&&!await proofPrefs.flush())throw new Error('Book proofreading choices could not be saved. Retry or discard that preference in Settings before continuing.');
        const notes = workspaceRef.current;
        const notesOk = !notes.dirty && !notes.error ? true : await notes.flush();
        const result = !notesOk ? {ok:false as const,reason:'Author workspace notes could not be saved.'}
          : sessionRef.current ? await sessionRef.current.flush() : { ok: true as const };
        const ack: FlushAck = result.ok
          ? { ok: true, revision: (result as { revision: number }).revision }
          : { ok: false, reason: (result as { reason: string }).reason };
        if (ack.ok === false) {
          // SC01-B: the FULL descriptor is preserved WITH its origin; retry
          // re-enters the controller (queue + lock), never a raw closure call.
          pendingTransition.current = {
            label, action, structural,
            origin,
          };
          setBanner(`Save failed before ${label}: ${ack.reason}. The unsaved draft is kept; retry the save to continue, or discard it explicitly.`);
          return false;
        }
        if (origin.epoch !== projectEpoch.current || (structural && origin.sceneId !== activeSceneIdRef.current)) return false;
        await action(ack);
        return true;
      } catch (error) {
        setBanner(`Could not complete ${label}: ${error instanceof Error ? error.message : String(error)}. The editor remains available.`);
        return false;
      } finally {
        if (structural) {
          if (lockedEditor && !lockedEditor.isDestroyed && lockedEditor === editorRef.current) lockedEditor.setEditable(true);
          setStructureLocked(false);
        }
      }
    });
  }, [queueTransition]);

  const retrySaveAndContinue = useCallback(async () => {
    const s = sessionRef.current;
    if (!s) return;
    // Take (and thereby supersede) the pending operation FIRST: a repeated
    // Retry click or an unrelated later failure must never run the old action.
    const pending = pendingTransition.current;
    pendingTransition.current = null;
    // MP01.A: validate the pending operation's ORIGIN before re-entering the
    // controller. A descriptor from another project instance (or a
    // scene-scoped operation whose scene is no longer active) is dropped,
    // never executed in a context it did not come from.
    if (pending) {
      if (pending.origin.epoch !== projectEpoch.current) {
        setBanner(`The pending ${pending.label} belonged to a previous project session and was dropped.`);
        return;
      }
      if (pending.structural && pending.origin.sceneId !== currentSceneRef.current?.scene_id) {
        setBanner(`The pending ${pending.label} belonged to another scene and was dropped.`);
        return;
      }
    }
    const result = await s.retry();
    if (!result.ok) {
      // Still failing: keep the operation pending for the next explicit retry.
      if (pending) pendingTransition.current = pending;
      return;
    }
    setBanner(null);
    await refresh();
    if (pending) {
      // Re-enter the controller so lock/queue semantics apply on retry too.
      await guarded(pending.label, pending.action, pending.structural);
    }
  }, [guarded, refresh]);

  const discardDraftAndContinue = useCallback(async () => {
    const s = sessionRef.current;
    if (!s) return;
    if (!(await confirmDialog('Discard unsaved changes and continue? The text will be lost unless exported first.'))) return;
    const pending = pendingTransition.current;
    pendingTransition.current = null;
    if (pending && pending.origin.epoch !== projectEpoch.current) {
      setBanner(`The pending ${pending.label} belonged to a previous project session and was dropped.`);
      return;
    }
    if (pending?.structural && pending.origin.sceneId !== currentSceneRef.current?.scene_id) {
      setBanner(`The pending ${pending.label} belonged to another scene and was dropped.`);
      return;
    }
    s.discard();
    // The discarded prose must not linger as displayed-but-unsaved: reload
    // the committed document deliberately.
    setReloadToken((n) => n + 1);
    setBanner(null);
    await refresh();
    if (pending) {
      await guarded(pending.label, pending.action, pending.structural);
    }
  }, [guarded, refresh]);

  // ---- C04: earlier-source navigation with honest return bookmarks ----

  const captureReturnBookmark = useCallback((): ReturnBookmark | null => {
    const editor = editorRef.current && !editorRef.current.isDestroyed ? editorRef.current : null;
    const scene = currentSceneRef.current;
    if (!editor || !scene) return null;
    const { doc, selection } = editor.state;
    const $pos = doc.resolve(selection.from);
    const blockBoundary = $pos.depth > 0 ? $pos.before(1) : -1;
    let blockId: string | null = null;
    let blockStart = -1;
    let blockText = '';
    if (blockBoundary >= 0) {
      doc.forEach((node, offset) => {
        if (offset === blockBoundary) {
          blockId = (node.attrs as { id?: string }).id ?? null;
          blockStart = offset + 1;
          blockText = node.textBetween(0, node.content.size, '', '\n');
        }
      });
    }
    const start = blockStart >= 0 ? Math.max(0, selection.from - blockStart) : 0;
    const end = blockStart >= 0 ? Math.max(start, selection.to - blockStart) : 0;
    const scroll = scrollParentOf(editor.view.dom);
    return {
      epoch: projectEpoch.current,
      sceneId: scene.scene_id,
      sceneTitle: scene.title,
      blockId,
      start,
      end,
      quote: blockText.slice(start, end),
      prefix: blockText.slice(Math.max(0, start - 40), start),
      suffix: blockText.slice(end, end + 40),
      scrollTop: scroll?.scrollTop ?? 0,
    };
  }, []);

  /** C04: opening a previewed scene for editing is a DELIBERATE author action
   *  through the transition controller (read-only inspection never switches).
   *  A save failure blocks the switch; the current writing position is
   *  bookmarked for return. */
  const openSceneForEditing = useCallback((sceneId: string, focus: { blockId: string; start: number; end: number } | null) => {
    if (sceneId === currentSceneRef.current?.scene_id) {
      // Already writing here: just move the caret to the passage.
      if (focus) setPendingFocus({ ...focus, token: ++focusToken.current });
      setPreview(null);
      return;
    }
    void guarded('opening the source scene for editing', async () => {
      const bookmark = captureReturnBookmark();
      if (bookmark) setReturnBookmark(bookmark);
      setPreview(null);
      setCurrentSceneId(sceneId);
      setSessionEpoch((n) => n + 1);
      setPendingFocus(focus ? { ...focus, token: ++focusToken.current } : null);
    }, true);
  }, [guarded, captureReturnBookmark, setCurrentSceneId]);

  const returnToBookmark = useCallback(() => {
    const bookmark = returnBookmark;
    if (!bookmark) return;
    if (bookmark.epoch !== projectEpoch.current) {
      setReturnBookmark(null);
      setBanner('That return position belonged to a previous project session.');
      return;
    }
    const scene = stateRef.current?.scenes.find((s) => s.scene_id === bookmark.sceneId && !s.deleted) ?? null;
    if (!scene) {
      setReturnBookmark(null);
      setBanner(`The scene you were writing ("${bookmark.sceneTitle}") no longer exists; the return position is gone.`);
      return;
    }
    void guarded('returning to your writing position', async () => {
      if (bookmark.sceneId !== currentSceneRef.current?.scene_id) {
        setCurrentSceneId(bookmark.sceneId);
        setSessionEpoch((n) => n + 1);
      }
      pendingReturn.current = bookmark; // resolved against live text post-mount
    }, true);
  }, [returnBookmark, guarded, setCurrentSceneId]);

  // Resolve a pending return against the LIVE document: exact block+offsets
  // first, then unique quote+context relocation. A changed or vanished
  // passage is reported honestly — never silently re-guessed.
  useEffect(() => {
    const bookmark = pendingReturn.current;
    const editor = editorRef.current;
    if (!bookmark || !editor || editor.isDestroyed) return;
    if (currentSceneId !== bookmark.sceneId) return;
    pendingReturn.current = null;
    setReturnBookmark(null);
    const blocks = blocksFromDoc(editor.getJSON() as TiptapNode);
    const scroll = scrollParentOf(editor.view.dom);
    const resolved = resolveBookmark(bookmark, blocks);
    if (resolved) {
      setPendingFocus({ ...resolved, token: ++focusToken.current });
      if (resolved.relocated) setBanner('The passage you left moved; returned to its new location.');
      if (scroll) scroll.scrollTop = bookmark.scrollTop;
      return;
    }
    setBanner('The passage you left has changed; returned to the top of the scene.');
    if (scroll) scroll.scrollTop = 0;
  }, [currentSceneId, state]);

  // ---- SA03/SC01: native close guard with symmetric lifecycle ----
  // Stable queue identity + repeatable setup/cleanup keeps exactly one
  // listener mounted across rerenders and StrictMode's setup/cleanup/setup.
  // The guard behavior itself is extracted + unit-tested in closeGuard.ts.
  useEffect(() => {
    if (!NATIVE) return;
    return installCloseGuard(
      {
        onCloseRequested: (handler) => getCurrentWindow().onCloseRequested(handler),
        destroy: async () => { writingToolsRef.current.revoke(); await focusTimerRef.current.stop(); workspaceAbort.current?.abort(); authorizationRef.current = null; await queueRef.current?.stop(); await nativeAiRef.current?.disconnect(); nativeAiRef.current?.retire(); await autoBackupRef.current().catch(() => undefined); await getCurrentWindow().destroy(); },
      },
      {
        // MP01.A: the native close shares the editing lock — no typing into a
        // session that is being retired underneath the author.
        runSerialized: (fn) => queueTransition(async () => {
          const lockedEditor = editorRef.current;
          lockedEditor?.setEditable(false);
          setStructureLocked(true);
          try {
            return await fn();
          } finally {
            if (lockedEditor && !lockedEditor.isDestroyed && lockedEditor === editorRef.current) lockedEditor.setEditable(true);
            setStructureLocked(false);
          }
        }),
        // Reads the CURRENT session via ref — never a stale closure capture.
        flush: async () => {
          const proofPrefs=bookProofRef.current;
          if((proofPrefs.dirty||proofPrefs.error)&&!await proofPrefs.flush())return {ok:false as const,reason:'Book proofreading preferences could not be saved.'};
          const notes=workspaceRef.current;
          if((notes.dirty||notes.error)&&!await notes.flush())return {ok:false as const,reason:'Author workspace save failed.'};
          return sessionRef.current ? await sessionRef.current.flush() : {ok:true as const};
        },
        onBlocked: () => setBanner('Close blocked: the draft could not be saved. Retry the save or export your text, then close again.'),
        onCloseFailed: (error) => setBanner(`Close failed: ${error}`),
        onRegistrationFailed: (error) => setBanner(`Close protection could not be installed: ${error}. Your saves still guard the draft; close after saving.`),
      },
    );
  }, [queueTransition]);

  // ---- project lifecycle ----

  const seedFixtureScenes = useCallback(async () => {
    const current=await repo.refreshState();
    await repo.appendManuscript({chapters:DEMO_MANUSCRIPT.chapters.map(ch=>({chapter_id:ch.id,title:ch.title,scenes:DEMO_MANUSCRIPT.scenes.filter(s=>s.chapter_id===ch.id).map(s=>({scene_id:s.id,title:s.title,head_json:JSON.stringify(s.content)}))}))},current.project.structure_revision);
  }, [repo]);

  const openProjectState = useCallback((payload: ProjectState & { recovered_jobs?: number }) => {
    setWelcome(null);
    writingToolsRef.current.revoke();
    workspaceAbort.current?.abort(); workspaceAbort.current=null;
    setChatIndication(null);setTab('assistant');setManuscriptImportOpen(false);setBookExportOpen(false);setWorkspaceEnabled(false);setWorkspaceWorking(false);
    nativeAiRef.current?.retire(); nativeAiRef.current = null;
    setAiStatus(null); connectionRef.current = null; setConnection(null);
    setRevisionsEnabled(false); setRevisionProvider(createFixtureRevisionProvider());
    authorizationRef.current = null;
    void queueRef.current?.stop();
    queueRef.current = null;
    const offline = createMockProvider();
    providerRef.current = offline; setProvider(offline); setLiveConsented(false);
    bumpEpoch();
    stateRef.current = payload;
    setReturnBookmark(null); // C04: bookmarks never cross project sessions
    setProjectInstance((n) => n + 1); // C06: a new queue lifetime begins
    setState(payload);
    // Continue where the author left off in this book, if that scene still exists.
    const remembered = getAppPrefs().lastScene[payload.project.project_id];
    const first = payload.scenes.find((s) => !s.deleted && s.scene_id === remembered) ?? payload.scenes.find((s) => !s.deleted) ?? null;
    setCurrentSceneId(first?.scene_id ?? null);
    setSessionEpoch((n) => n + 1);
    setReloadToken((n) => n + 1);
    setBanner(payload.recovered_jobs ? `Recovered ${payload.recovered_jobs} interrupted analysis job(s) on open.` : null);
  }, [setCurrentSceneId]);

  const createDemo = useCallback(async () => {
    setBusy(true);
    try {
      let path = 'memory://demo';
      if (NATIVE) {
        const chosen = await saveDialog({
          title: 'Choose where to create the demo project',
          defaultPath: inFolder(getAppPrefs().booksFolder, `${DEMO_TITLE}.novelproj`),
          filters: [{ name: 'Novel project', extensions: ['novelproj'] }],
        });
        if (!chosen) return;
        path = chosen; rememberBooksFolder(chosen);
      }
      await queueTransition(async () => {
        await repo.createProject(path, crypto.randomUUID(), DEMO_TITLE);
        await seedFixtureScenes();
      });
      openProjectState(await repo.refreshState());
    } finally { setBusy(false); }
  }, [repo, seedFixtureScenes, openProjectState, queueTransition]);

  const createProject = useCallback(async () => {
    if (!NATIVE) return;
    setBusy(true);
    try {
      const path = await saveDialog({
        title: 'Name your book and choose where to keep it',
        defaultPath: inFolder(getAppPrefs().booksFolder, 'Untitled Book.novelproj'),
        filters: [{ name: 'Novel project', extensions: ['novelproj'] }],
      });
      if (!path) return;
      rememberBooksFolder(path);
      // The file name the author just typed is the book's name.
      const stem = path.split(/[\\/]/).pop()?.replace(/\.novelproj$/i, '').trim();
      const name = stem || 'Untitled Book';
      let firstSceneId: string | null = null;
      await queueTransition(async () => {
        await repo.createProject(path, crypto.randomUUID(), name);
        const chapter = await repo.createChapter(crypto.randomUUID(), 'Chapter 1');
        const scene = await repo.createScene(crypto.randomUUID(), chapter.chapter_id, 'Scene 1');
        firstSceneId = scene.scene_id;
      });
      const created=await repo.refreshState();
      openProjectState(created);
      if (firstSceneId) setCurrentSceneId(firstSceneId);
      // Land on the page with the assistant beside it — not on a form.
      setTab('assistant'); setRightCollapsed(false);
      if (getAppPrefs().showNewBookWelcome) setWelcome({ projectId:created.project.project_id,since: 0 });
    } finally { setBusy(false); }
  }, [repo, openProjectState, queueTransition, setCurrentSceneId]);

  const openProject = useCallback(async () => {
    if (!NATIVE) return;
    setBusy(true);
    try {
      const path = await openDialog({
        title: 'Open project database',
        multiple: false,
        directory: false,
        defaultPath: getAppPrefs().booksFolder || undefined,
        filters: [{ name: 'Novel project', extensions: ['novelproj'] }],
      });
      if (!path || Array.isArray(path)) return;
      if(getAppPrefs().hiddenBooks.includes(path))setBookManaged(path,true);
      openProjectState(await repo.openProject(path));
      rememberBooksFolder(path);
    } finally { setBusy(false); }
  }, [repo, openProjectState]);

  // Remember the scene this book is open on, per computer.
  useEffect(() => {
    const bookId = state?.project.project_id;
    if (bookId && currentSceneId && getAppPrefs().lastScene[bookId] !== currentSceneId) setAppPrefs({ lastScene: rememberScene(getAppPrefs().lastScene, bookId, currentSceneId) });
  }, [state?.project.project_id, currentSceneId]);

  // Automatic backups (desktop): a timestamped copy when the book has changed
  // since the last one — every 20 minutes, on closing the book, and on demand.
  const [lastBackup, setLastBackup] = useState<{ at: number; path: string; folder: string } | null>(null);
  const backedUpAt = useRef<{ book: string; updated: number } | null>(null);
  const runAutoBackup = useCallback(async (force = false): Promise<void> => {
    const current = stateRef.current, prefs = getAppPrefs();
    if (!NATIVE || !current || (!prefs.autoBackup && !force)) return;
    const mark = { book: current.project.project_id, updated: current.project.updated_at };
    if (!force && backedUpAt.current?.book === mark.book && backedUpAt.current.updated === mark.updated) return; // nothing new to keep
    try {
      const out = await invoke<{ path: string; folder: string }>('auto_backup', { sessionEpoch: currentSessionEpoch(), folder: prefs.backupFolder || null, stamp: backupStamp(), keep: prefs.backupKeep });
      backedUpAt.current = mark; setLastBackup({ at: Date.now(), path: out.path, folder: out.folder });
    } catch (e) {
      if (force) throw e;
      setBanner(`Automatic backup did not complete: ${e instanceof Error ? e.message : String(e)}`);
    }
  }, []);
  const autoBackupRef = useRef(runAutoBackup); autoBackupRef.current = runAutoBackup;
  const bookOpen = state !== null;
  useEffect(() => {
    if (!NATIVE || !bookOpen) return;
    const timer = setInterval(() => void autoBackupRef.current(), 20 * 60 * 1000);
    return () => clearInterval(timer);
  }, [bookOpen]);
  useEffect(() => { backedUpAt.current = null; setLastBackup(null); }, [state?.project.project_id]);

  // Opening page: books already in the author's book folder, newest first.
  const [shelf, setShelf] = useState<BookShelf | null>(null);
  const projectOpen = state !== null;
  const loadShelf = useCallback(async () => {
    if (!NATIVE) return;
    try { setShelf(await invoke<BookShelf>('list_books', { folder: getAppPrefs().booksFolder || null,hiddenPaths:getAppPrefs().hiddenBooks })); }
    catch { setShelf(null); } // the page still offers New and Open
  }, []);
  useEffect(() => { if (!projectOpen) void loadShelf(); }, [projectOpen, loadShelf]);
  const openBookAt = useCallback(async (path: string) => {
    if (!NATIVE) return;
    setBusy(true);
    try { openProjectState(await repo.openProject(path)); }
    catch (e) { await loadShelf(); throw e; } // moved or deleted since listing
    finally { setBusy(false); }
  }, [repo, openProjectState, loadShelf]);
  const manageLibraryBook=async(path:string,managed:boolean)=>{setBookManaged(path,managed);await loadShelf();};
  const setLibraryCover=async(book:ShelfBook,image:number[]|null)=>{
    if(!shelf||!book.revision_tag)throw new Error('Refresh the library before changing a cover.');
    if(stateRef.current)throw new Error('Close the open book before changing library artwork.');
    const cover=await invoke<string|null>('set_library_cover',{folder:shelf.folder,path:book.path,expectedTag:book.revision_tag,image});
    setShelf(current=>current?{...current,books:current.books.map(b=>b.path===book.path?{...b,cover}:b),hidden_books:current.hidden_books?.map(b=>b.path===book.path?{...b,cover}:b)}:current);
  };
  const changeLibraryFolder=async()=>{
    const folder=await openDialog({title:'Choose your book folder',directory:true,multiple:false,defaultPath:shelf?.folder||getAppPrefs().booksFolder||undefined});
    if(!folder||Array.isArray(folder))return;
    setAppPrefs({booksFolder:folder});await loadShelf();
  };
  const trashLibraryBook=async(book:ShelfBook)=>{
    if(!shelf||!book.revision_tag)throw new Error('Refresh the library before moving this book to Trash.');
    if(stateRef.current)throw new Error('Close the open book before managing library files.');
    setBusy(true);
    try{await invoke('trash_book',{folder:shelf.folder,path:book.path,expectedTag:book.revision_tag});await loadShelf();}
    catch(error){await loadShelf();throw error;}
    finally{setBusy(false);}
  };

  const closeProject = useCallback(async () => {
    // MP01.A: closing RETIRES the draft surface — it locks editing for the
    // whole drain→close so typing cannot race into a retired session (L03).
    writingToolsRef.current.revoke();
    const ok = await guarded('closing the project', async () => {
      await focusTimerRef.current.stop();
      workspaceAbort.current?.abort();setWorkspaceEnabled(false);setTab('assistant');setManuscriptImportOpen(false);setBookExportOpen(false);
      authorizationRef.current = null;
      await queueRef.current?.stop();
      queueRef.current = null;
      await nativeAiRef.current?.disconnect();
      nativeAiRef.current?.retire(); nativeAiRef.current = null;
      setConnection(null); connectionRef.current = null; setAiStatus(null);
      setRevisionsEnabled(false); setRevisionProvider(createFixtureRevisionProvider());
      await autoBackupRef.current(); // a copy of the book as it is being closed
      await repo.closeProject();
      const offline = createMockProvider();
      providerRef.current = offline; setProvider(offline); setLiveConsented(false);
      stateRef.current = null;
      bumpEpoch();
      setReturnBookmark(null);
      setProjectInstance(0); // C06: the queue lifetime ends with the project
      setWelcome(null);
      setState(null);
      setCurrentSceneId(null);
    }, true);
    if (ok) setBanner(null);
  }, [guarded, repo, setCurrentSceneId]);

  // ---- structure operations (one guarded, serialized, locked protocol) ----

  const structureGuard = async (label: string, op: (ack?: { ok: true; revision: number }) => Promise<unknown>, note?: string) => {
    await guarded(label, async (ack) => {
      try {
        await op(ack.ok ? { ok: true, revision: ack.revision } : undefined);
        await refresh();
        if (note) setBanner(note);
      } catch (e) {
        setBanner(`Structure change failed: ${e instanceof Error ? e.message : String(e)}`);
      }
    }, true);
  };

  // P08: a preview is tied to the exact live draft. The existing guard locks,
  // flushes, and retains failed-save continuation before this service commits.
  const loadChapterHistory=useCallback(async()=>{
    const epoch=projectEpoch.current;if(!stateRef.current){setChapterOperations([]);return;}
    const bound=repo.forSession();
    try{const entries=await bound.listChapterOperations();if(epoch===projectEpoch.current){setChapterOperations(entries);setChapterHistoryError(null);}}
    catch(e){if(epoch===projectEpoch.current)setChapterHistoryError(e instanceof Error?e.message:'Chapter history could not load.');}
  },[repo]);
  useEffect(()=>{setChapterOriginal(null);setChapterError(null);setChapterIntent(null);chapterIntentOrigin.current=null;setChapterOperations([]);setChapterHistoryError(null);void loadChapterHistory();},[projectInstance,loadChapterHistory]);
  const activateBoundary=async(outcome:ChapterBoundaryOutcome,epoch:number)=>{
    if(epoch!==projectEpoch.current)return;
    await refresh();if(epoch!==projectEpoch.current)return;
    setCurrentSceneId(outcome.active_scene_id);setSessionEpoch(n=>n+1);setReloadToken(n=>n+1);
    setPendingFocus({blockId:outcome.focus_block_id,start:0,end:0,token:++focusToken.current});
    setChapterIntent(null);chapterIntentOrigin.current=null;await loadChapterHistory();
  };
  const previewChapter=(blockId:string)=>{
    const editor=editorRef.current,st=stateRef.current,scene=currentSceneRef.current;
    if(!editor||editor.isDestroyed||editor.view.composing||!editor.isEditable||!st||!scene||chapterWorkingRef.current)return;
    try{setChapterError(null);const intent=captureChapterIntent(st,scene.scene_id,JSON.stringify(editor.getJSON()),blockId);chapterIntentOrigin.current={epoch:projectEpoch.current,sceneId:scene.scene_id};setChapterIntent(intent);}
    catch(e){setBanner(e instanceof Error?e.message:'Could not preview the chapter boundary.');}
  };
  const acceptChapter=async()=>{
    const intent=chapterIntent,origin=chapterIntentOrigin.current;if(!intent||!origin||chapterWorkingRef.current)return;
    const editor=editorRef.current;if(!editor||editor.view.composing)return;
    const bound=repo.forSession();chapterWorkingRef.current=true;setChapterWorking(true);
    const check=()=>{if(origin.epoch!==projectEpoch.current||origin.sceneId!==activeSceneIdRef.current||editor.isDestroyed||editor!==editorRef.current)throw new Error('The chapter preview belongs to an earlier editing session.');};
    try{setChapterError(null);const ok=await guarded('creating the chapter boundary',async()=>{
      try{
      check();const result=await commitChapterIntent(bound,intent,JSON.stringify(editor.getJSON()),check,jobSpec());check();
      await activateBoundary(result,origin.epoch);setBanner(result.mode==='retitle'?'Heading promoted to the existing chapter title. Chapter boundary history can undo it.':'Chapter boundary created atomically. Following scenes keep their reading order. Use Chapter boundary history for structural undo.');
      }catch(e){setChapterError(e instanceof Error?e.message:'Chapter change failed.');throw e;}
    },true);if(!ok)setChapterError(current=>current??'The chapter change was not acknowledged. Retry after resolving the save error, or keep the heading. Your draft has not been discarded.');}finally{chapterWorkingRef.current=false;setChapterWorking(false);}
  };
  const undoChapter=async(op:ChapterOperationSummary)=>{
    if(chapterWorkingRef.current)return;const epoch=projectEpoch.current,bound=repo.forSession();chapterWorkingRef.current=true;setChapterWorking(true);
    try{await guarded('undoing the chapter boundary',async()=>{
      const st=await bound.refreshState();if(epoch!==projectEpoch.current)throw new Error('Book changed.');
      const result=await bound.undoChapterBoundary({operation_id:op.operation_id,expected_structure_revision:st.project.structure_revision,job:jobSpec()});
      if(epoch!==projectEpoch.current)return;await activateBoundary(result,epoch);setBanner('Original heading, scene membership and reading order restored as a new revision. Text history was not rewritten.');
    },true);}finally{chapterWorkingRef.current=false;setChapterWorking(false);await loadChapterHistory();}
  };
  const readBoundaryOriginal=async(op:ChapterOperationSummary)=>{
    const epoch=projectEpoch.current,bound=repo.forSession();if(!stateRef.current)return;
    try{const snap=await bound.getSnapshot(op.source_scene_id,op.source_before_revision);if(epoch!==projectEpoch.current)return;
      if(snap.content_hash!==op.source_before_hash)throw new Error('Original snapshot hash does not match.');
      if(epoch===projectEpoch.current)setChapterOriginal(snap);
    }catch(e){if(epoch===projectEpoch.current)setBanner(e instanceof Error?e.message:'Original snapshot unavailable.');}
  };

  const addChapter = (title: string) => void structureGuard('adding a chapter', async () => {
    if(!title.trim())return;
    const committed=await repo.refreshState();
    const sceneId=await repo.appendManuscript({chapters:[{chapter_id:crypto.randomUUID(),title:title.trim(),scenes:[{
      scene_id:crypto.randomUUID(),title:'Scene 1',head_json:JSON.stringify({type:'doc',content:[{type:'paragraph',attrs:{id:crypto.randomUUID()}}]})
    }]}]},committed.project.structure_revision);
    await refresh();setCurrentSceneId(sceneId);setSessionEpoch(n=>n+1);
  });

  const renameBook = () => void structureGuard('renaming the book', async () => {
    const current = stateRef.current?.project.name ?? '';
    const name = (await promptDialog('Book title?', current))?.trim();
    if (!name || name === current) return;
    await repo.renameProject(name);
  });

  const renameChapter = (chapterId: string, title: string) => void structureGuard('renaming a chapter', async () => {
    if (!title.trim()) return;
    await repo.renameChapter(chapterId, title.trim());
  });

  const reorderChapters = (orderedIds: string[]) => {
    const s = stateRef.current;
    if (!s) return;
    void structureGuard('reordering chapters', () => repo.reorderChapters(orderedIds, s.project.structure_revision));
  };

  const placeScene = (sceneId: string, chapterId: string, index: number) => {
    const s = stateRef.current;
    if (!s) return;
    void structureGuard('moving a scene', () => repo.moveScene(sceneId, chapterId, index, s.project.structure_revision));
  };

  const deleteChapter = (chapterId: string) => void structureGuard('deleting the chapter', async () => {
    if (!(await confirmDialog('Delete this chapter and its scenes? You can bring them back from Book → Deleted scenes.'))) return;
    await repo.deleteChapter(chapterId);
    const scenes = (await repo.refreshState()).scenes;
    if (currentSceneRef.current && !scenes.find((s) => s.scene_id === currentSceneRef.current!.scene_id && !s.deleted)) {
      setCurrentSceneId(scenes.find((s) => !s.deleted)?.scene_id ?? null);
      setSessionEpoch((n) => n + 1);
    }
  });

  const moveChapter = (chapterId: string, direction: -1 | 1) => {
    const s = stateRef.current;
    if (!s) return;
    const live = s.chapters.filter((c) => !c.deleted).sort((a, b) => a.order_index - b.order_index);
    const index = live.findIndex((c) => c.chapter_id === chapterId);
    const target = index + direction;
    if (target < 0 || target >= live.length) return;
    const reordered = [...live];
    [reordered[index], reordered[target]] = [reordered[target], reordered[index]];
    void structureGuard('reordering chapters', () => repo.reorderChapters(reordered.map((c) => c.chapter_id), s.project.structure_revision));
  };

  const addScene = (chapterId: string, title: string) => void structureGuard('creating a new scene', async () => {
    if(!title.trim())return;
    const scene = await repo.createScene(crypto.randomUUID(), chapterId, title.trim());
    await refresh(); // post-create state BEFORE selecting the new scene
    setCurrentSceneId(scene.scene_id);
    setSessionEpoch((n) => n + 1);
  });

  const renameScene = (sceneId: string, title: string) => void structureGuard('renaming a scene', async () => {
    if (!title.trim()) return;
    await repo.renameScene(sceneId, title.trim());
  });

  const deleteScene = (sceneId: string) => void structureGuard('deleting the scene', async () => {
    if (!(await confirmDialog('Delete this scene? You can bring it back from Book → Deleted scenes.'))) return;
    await repo.deleteScene(sceneId);
    const scenes = (await repo.refreshState()).scenes;
    if (currentSceneRef.current?.scene_id === sceneId) {
      setCurrentSceneId(scenes.find((s) => !s.deleted)?.scene_id ?? null);
      setSessionEpoch((n) => n + 1);
    }
  });

  const moveSceneWithin = (sceneId: string, direction: -1 | 1) => {
    const s = stateRef.current;
    if (!s) return;
    const scene = s.scenes.find((x) => x.scene_id === sceneId);
    if (!scene) return;
    const siblings = s.scenes.filter((x) => x.chapter_id === scene.chapter_id && !x.deleted).sort((a, b) => a.order_index - b.order_index);
    const index = siblings.findIndex((x) => x.scene_id === sceneId);
    const target = index + direction;
    if (target >= 0 && target < siblings.length) {
      void structureGuard('moving a scene', () => repo.moveScene(sceneId, scene.chapter_id, target, s.project.structure_revision));
      return;
    }
    // Past the top or bottom of its chapter: continue into the neighbouring
    // chapter (end of the previous one, start of the next one).
    const chapters = s.chapters.filter((c) => !c.deleted).sort((a, b) => a.order_index - b.order_index);
    const neighbour = chapters[chapters.findIndex((c) => c.chapter_id === scene.chapter_id) + direction];
    if (!neighbour) return;
    const at = direction === 1 ? 0 : s.scenes.filter((x) => x.chapter_id === neighbour.chapter_id && !x.deleted).length;
    void structureGuard('moving a scene to another chapter', () => repo.moveScene(sceneId, neighbour.chapter_id, at, s.project.structure_revision));
  };

  const selectScene = (sceneId: string) => {
    if (sceneId === currentSceneId) return;
    // MP01.A: selection REPLACES the draft surface — locked for the whole
    // switch so typing cannot be abandoned by the scene change.
    void guarded(`switching to ${stateRef.current?.scenes.find((s) => s.scene_id === sceneId)?.title ?? sceneId}`, async () => {
      setCurrentSceneId(sceneId);
      setSessionEpoch((n) => n + 1); // fresh session for the new scene
    }, true);
  };

  // Split: editing is LOCKED for the whole operation; the flush's ack provides
  // the expected revision; both halves commit atomically; failure re-enables
  // editing with the exact draft retained.
  const splitScene = () => {
    const editor = editorRef.current && !editorRef.current.isDestroyed ? editorRef.current : null;
    const scene = currentSceneRef.current;
    if (!editor || !scene) return;
    void structureGuard('splitting the scene', async (ack) => {
      const blocks = (editor.getJSON() as TiptapNode).content ?? [];
      const blockIndex = selectionBlockIndex(editor);
      if (blockIndex <= 0 || blockIndex >= blocks.length) {
        setBanner(`Split needs the cursor after the first block and before the last one (index ${blockIndex} of ${blocks.length}).`);
        return;
      }
      const head = docOf(blocks.slice(0, blockIndex));
      const tail = docOf(blocks.slice(blockIndex));
      // Expected revision comes from the guarded flush acknowledgment.
      const expectedRevision = (ack?: { ok: boolean; revision?: number }) =>
        ack?.ok && typeof ack.revision === 'number' ? ack.revision : undefined;
      void expectedRevision;
      const outcome = await repo.splitScene({
        sceneId: scene.scene_id,
        expectedRevision: ack?.revision ?? scene.revision,
        expectedStructureRevision: stateRef.current!.project.structure_revision,
        headDocJson: JSON.stringify(head),
        tailDocJson: JSON.stringify(tail),
        tailSceneId: crypto.randomUUID(),
        tailTitle: `${scene.title} (cont.)`,
        job: jobSpec(),
      });
      await refresh(); // post-split state BEFORE selecting the tail
      setCurrentSceneId(outcome.tail_scene_id);
      setSessionEpoch((n) => n + 1);
      setBanner('Scene split atomically: block identities preserved in both scenes.');
    });
  };

  // Merge: locked; source revision verified so newer prose cannot be merged away.
  const mergeSceneUp = () => {
    const editor = editorRef.current && !editorRef.current.isDestroyed ? editorRef.current : null;
    const s = stateRef.current;
    const scene = currentSceneRef.current;
    if (!s || !scene || !editor) return;
    void structureGuard('merging scenes', async (ack) => {
      const ordered = s.scenes.filter((x) => !x.deleted).sort((a, b) =>
        a.chapter_id === b.chapter_id ? a.order_index - b.order_index : chapterOrder(s, a) - chapterOrder(s, b));
      const index = ordered.findIndex((x) => x.scene_id === scene.scene_id);
      if (index <= 0) { setBanner('No previous scene to merge into.'); return; }
      const target = ordered[index - 1];
      const merged = docOf([...contentOf(target.head_json), ...((editor.getJSON() as TiptapNode).content ?? [])]);
      // SC01-C: the SOURCE revision comes from the flush acknowledgment, not
      // the pre-flush React capture — merging right after typing must not
      // reject itself with its own stale revision.
      const sourceRevision = ack?.ok && typeof ack.revision === 'number' ? ack.revision : scene.revision;
      const outcome = await repo.mergeSceneUp({
        sourceSceneId: scene.scene_id,
        targetSceneId: target.scene_id,
        expectedStructureRevision: s.project.structure_revision,
        expectedSourceRevision: sourceRevision,
        expectedTargetRevision: target.revision,
        mergedDocJson: JSON.stringify(merged),
        job: jobSpec(),
      });
      void outcome;
      await refresh(); // post-merge state BEFORE selecting the target
      setCurrentSceneId(target.scene_id);
      setSessionEpoch((n) => n + 1);
      setBanner('Scenes joined. The scene that was joined on is kept under Book → Deleted scenes.');
    });
  };

  const restoreDeleted = (sceneId: string) => void structureGuard('restoring a deleted scene', async () => {
    await repo.restoreDeletedScene(sceneId);
    await refresh();
    setBanner('Scene restored. Story notes about it will refresh the next time the assistant reads it.');
  });

  const restoreRevision = (sceneId: string, revision: number) => {
    // SC01-C: restore is a REPLACING operation — structural lock applies.
    void guarded(`restoring revision ${revision}`, async () => {
      await repo.restoreSceneRevision(sceneId, revision, jobSpec());
      await refresh();               // post-restore state first…
      setSessionEpoch((n) => n + 1); // …then new session baseline…
      setReloadToken((n) => n + 1);  // …and the deliberate editor reload
    }, true);
  };

  // ---- search + portability (SA03: full operations behind the guard) ----

  const runSearch = async () => {
    if (!searchQuery.trim() || !stateRef.current) return;
    try { setSearchResults(await repo.searchFts(searchQuery)); } catch { setSearchResults([]); }
  };

  const exportJson = () => void guarded('exporting JSON', async () => {
    const path = await saveDialog({
      title: 'Export native JSON bundle',
      defaultPath: `${stateRef.current?.project.name ?? 'project'}.json`,
      filters: [{ name: 'JSON', extensions: ['json'] }],
    });
    if (!path) return;
    try {
      await invoke('export_project_to', { sessionEpoch: currentSessionEpoch(), path, overwrite: false });
    } catch (e) {
      if (String(e).includes('already exists') && (await confirmDialog('Destination exists. Overwrite?'))) {
        await invoke('export_project_to', { sessionEpoch: currentSessionEpoch(), path, overwrite: true });
      } else {
        setBanner(`Export failed: ${e}`);
      }
    }
  });

  const exportMarkdown = () => void guarded('exporting Markdown', async (ack) => {
    const path = await saveDialog({
      title: 'Export Markdown manuscript',
      defaultPath: `${stateRef.current?.project.name ?? 'manuscript'}.md`,
      filters: [{ name: 'Markdown', extensions: ['md'] }],
    });
    if (!path) return;
    // Snapshot boundary (SC01-C): the artifact contains the revision that was
    // ACKNOWLEDGED when the export began (the flush's revision). Typing after
    // that boundary belongs to a later revision and is NOT promised here.
    const committed = await repo.refreshState();
    const contents = buildMarkdown(committed);
    try {
      await invoke('write_export_file', { path, contents, overwrite: false });
      if (ack.ok) {
        setBanner(`Exported the acknowledged revision (scene r${ack.revision}) to ${path}. Changes typed after the export began are saved separately.`);
      }
    } catch (e) {
      if (String(e).includes('already exists') && (await confirmDialog('Destination exists. Overwrite?'))) {
        await invoke('write_export_file', { path, contents, overwrite: true });
        if (ack.ok) setBanner(`Exported the acknowledged revision (scene r${ack.revision}) to ${path}.`);
      } else {
        setBanner(`Export failed: ${e}`);
      }
    }
  });

  const importJson = () => void guarded('importing a bundle', async () => {
    if (!NATIVE) return;
    const bundlePath = await openDialog({
      title: 'Choose a native export bundle',
      multiple: false,
      filters: [{ name: 'Novel export', extensions: ['json'] }],
    });
    if (!bundlePath || Array.isArray(bundlePath)) return;
    const dest = await saveDialog({
      title: 'Import as a new project file',
      defaultPath: 'Imported Novel.novelproj',
      filters: [{ name: 'Novel project', extensions: ['novelproj'] }],
    });
    if (!dest) return;
    try {
      const raw = await invoke<string>('read_text_file', { path: bundlePath });
      const outcome = await repo.importProject(JSON.parse(raw), dest);
      // SC03.7: quarantined evidence (unverifiable provenance) imports as
      // provisional — the author must see WHY it is not trusted.
      const quarantine = outcome.warnings?.length
        ? ` ${outcome.warnings.length} derived record(s) quarantined as provisional (unverifiable source evidence): ${outcome.warnings.join('; ')}`
        : '';
      setBanner(`Imported into ${dest} (validated before publication; the open project is untouched).${quarantine} Open it from the start screen.`);
    } catch (e) {
      setBanner(`Import failed: ${e instanceof Error || typeof e === 'string' ? e : String(e)}`);
    }
  });

  const inspectNativeConnection = useCallback(async () => {
    const client = nativeAiRef.current;
    if (!client) return;
    const next = await client.status();
    if (client === nativeAiRef.current) setAiStatus(next);
  }, []);
  const pauseNative = async () => {
    writingToolsRef.current.revoke();
    authorizationRef.current = null;
    setLiveConsented(false); setRevisionsEnabled(false); setWorkspaceEnabled(false); workspaceAbort.current?.abort();
    setRevisionProvider(createFixtureRevisionProvider());
    const oldQueue = queueRef.current; const client = nativeAiRef.current; const epoch = projectEpoch.current;
    const offline = createMockProvider(); providerRef.current = offline; setProvider(offline);
    // Capture the OLD worker before React can install the fixture worker.
    // Revoke native permission before awaiting its storage cleanup.
    await client?.pause();
    await oldQueue?.stop();
    if (epoch !== projectEpoch.current || nativeAiRef.current !== client) return;
    await inspectNativeConnection();
    if (epoch !== projectEpoch.current || nativeAiRef.current !== client) return;
    await refresh();
  };
  const connectNative = async (settings: AssistantSettings) => {
    const client = nativeAiRef.current; const epoch = projectEpoch.current;
    if (!client) throw new Error('Desktop native connection is unavailable.');
    writingToolsRef.current.revoke();
    const ok = await guarded('connecting the assistant', async () => {
      authorizationRef.current = null; setLiveConsented(false); setRevisionsEnabled(false); setWorkspaceEnabled(false); workspaceAbort.current?.abort();
      setRevisionProvider(createFixtureRevisionProvider());
      await client.pause(); await queueRef.current?.stop();
      const offline = createMockProvider(); providerRef.current = offline; setProvider(offline);
      connectionRef.current = null; setConnection(null);
      const configured = await client.configure(settings);
      if (epoch !== projectEpoch.current || nativeAiRef.current !== client) return;
      // Advanced mode: route some kinds of work to other models. Routes only
      // choose a destination; permissions are still granted per book below.
      if (activeRoutes(settings).length) await client.setRoutes(configured, settings);
      if (epoch !== projectEpoch.current || nativeAiRef.current !== client) return;
      connectionRef.current = configured; setConnection(configured);
      await inspectNativeConnection();
    }, true);
    if (!ok) throw new Error('The assistant could not connect.');
  };
  const authorizeNativeAnalysis = async (mode: 'scene' | 'project') => {
    const client = nativeAiRef.current; const configured = connectionRef.current; const epoch = projectEpoch.current;
    if (!client || !configured) throw new Error('Configure the native provider first.');
    const ok = await guarded('authorizing story documentation', async () => {
      const committed = await repo.refreshState();
      const scene = committed.scenes.find(x => x.scene_id === activeSceneIdRef.current && !x.deleted) ?? null;
      const readable = !!scene && scene.revision > 0 && !!scene.plain_text?.trim();
      // A whole-book grant does not need a saved scene yet (a brand-new book).
      if (mode === 'scene' && !readable) throw new Error('Save a nonempty scene first.');
      authorizationRef.current = null; setLiveConsented(false); await queueRef.current?.stop();
      if (epoch !== projectEpoch.current || client !== nativeAiRef.current) return;
      const nativeScope = mode === 'project' || !scene ? {kind:'project' as const} : {kind:'scene' as const, scene_id:scene.scene_id, revision:scene.revision};
      const grantId = await client.authorize(configured, nativeScope);
      if (epoch !== projectEpoch.current || client !== nativeAiRef.current) return;
      const live = client.extraction(configured, grantId);
      authorizationRef.current = { projectEpoch:epoch, providerId:live.id,
        scope: mode === 'project' || !scene ? {kind:'project'} : {kind:'scene', sceneId:scene.scene_id, revision:scene.revision} };
      if (scene && readable) await repo.requestReanalysis(scene.scene_id, {job_id:crypto.randomUUID(), task:EXTRACTION_TASK,
        provider_id:live.id, prompt_version:live.promptVersion!, schema_version:live.schemaVersion!, order_sensitive:false});
      providerRef.current = live; setProvider(live); setLiveConsented(true);
      await inspectNativeConnection(); await refresh();
    }, true);
    if (!ok) {
      if (epoch === projectEpoch.current && nativeAiRef.current === client) {
        authorizationRef.current = null; setLiveConsented(false);
        writingToolsRef.current.revoke(); await client.pause(); setRevisionsEnabled(false); setRevisionProvider(createFixtureRevisionProvider());
        const offline = createMockProvider(); providerRef.current = offline; setProvider(offline);
      }
      throw new Error('Analysis authorization did not complete.');
    }
  };
  const enableNativeRevisions = async (enabled: boolean) => {
    const client = nativeAiRef.current; const configured = connectionRef.current;
    if (!client || !configured) throw new Error('Configure the native provider first.');
    await client.enableRevisions(configured, enabled);
    if (nativeAiRef.current !== client || connectionRef.current !== configured) return;
    setRevisionsEnabled(enabled);
    setRevisionProvider(enabled ? client.revision(configured) : createFixtureRevisionProvider());
    await inspectNativeConnection();
  };
  const disconnectNative = async () => {
    const client = nativeAiRef.current; const epoch = projectEpoch.current;
    await pauseNative();
    if (epoch !== projectEpoch.current || nativeAiRef.current !== client) return;
    await client?.disconnect();
    if (epoch !== projectEpoch.current || nativeAiRef.current !== client) return;
    connectionRef.current = null; setConnection(null); await inspectNativeConnection();
  };

  // ---- assistant: one remembered consent per book --------------------------
  // The book's own preference decides; the existing per-capability native
  // grants are issued together when it is on and revoked together when off.
  // Older consent did not cover reference-library backfill. Ask once for the
  // expanded book scope, never once per generated note.
  const bookAssistant = bookAssistantConsent(authorWorkspace.document.preferences);
  const [providerLabels, setProviderLabels] = useState<Record<string, string>>({});
  const [assistantFailed, setAssistantFailed] = useState<string | null>(null);
  const grantedFor = useRef<string | null>(null);
  useEffect(() => {
    if (!setupApi) return;
    void Promise.all([setupApi.settings(), setupApi.providers()])
      .then(([saved, list]) => { setAssistantSettings(saved); setProviderLabels(Object.fromEntries(list.map(p => [p.id, p.label]))); })
      .catch(() => undefined).finally(() => setAssistantLoaded(true));
  }, [setupApi]);
  const turnAssistantOn = useCallback(async (settings: AssistantSettings) => {
    setAssistantConnecting(true); setAssistantFailed(null);
    try { await connectNative(settings); }
    catch { setAssistantFailed("Couldn't connect. Check your service and model in the AI tab."); }
    finally { setAssistantConnecting(false); }
  // connectNative is recreated each render but only reads refs.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  useEffect(() => {
    // Wait for the fresh client's initial pause/status so we never race it.
    if (!NATIVE || !state || !aiStatus || !assistantSettings || bookAssistant !== true || connection || assistantConnecting || !nativeAiRef.current) return;
    const attempt = `${projectEpoch.current}:${assistantSettings.provider_id}:${assistantSettings.model}:${assistantSettings.base_url ?? ''}:${JSON.stringify(activeRoutes(assistantSettings))}`;
    if (assistantAttempt.current === attempt) return;
    assistantAttempt.current = attempt;
    void turnAssistantOn(assistantSettings);
  }, [state, aiStatus, assistantSettings, bookAssistant, connection, assistantConnecting, turnAssistantOn]);
  useEffect(() => {
    if (!connection || bookAssistant !== true || grantedFor.current === connection.config_id) return;
    grantedFor.current = connection.config_id;
    void (async () => {
      try {
        await authorizeNativeAnalysis('project');
        await enableNativeRevisions(true);
        await enableWorkspace(true);
        await writingToolsRef.current.authorize('mechanics', getAppPrefs().aiProofread ? 'background' : 'requested');
        await writingToolsRef.current.authorize('chapter_summary', 'background');
      } catch { setAssistantFailed('The assistant connected but could not start. Turn it off and on again in the AI tab.'); }
    })();
  // The grant helpers read refs; re-running on their identity would re-grant.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [connection, bookAssistant]);
  const setBookAssistant = async (enabled: boolean) => {
    workspaceRef.current.change(d => { d.preferences.assistant_enabled = enabled; d.preferences.authority_contract_version = 1; });
    void workspaceRef.current.flush();
    grantedFor.current = null; assistantAttempt.current = null; setAssistantFailed(null);
    if (!enabled && connectionRef.current) await disconnectNative();
  };
  const assistantReady = async (settings: AssistantSettings) => {
    setAssistantSettings(settings); setAssistantFailed(null);
    grantedFor.current = null; assistantAttempt.current = null;
    if (connectionRef.current) await disconnectNative();
  };
  const providerName = !assistantSettings ? 'your assistant'
    : assistantSettings.provider_id === 'custom' ? (() => { try { return new URL(assistantSettings.base_url ?? '').host || 'your server'; } catch { return 'your server'; } })()
    : providerLabels[assistantSettings.provider_id] ?? 'your assistant';
  const assistantMode: AssistantMode = !NATIVE ? { kind: 'offline' }
    : !assistantLoaded ? { kind: 'connecting' }
    : !assistantSettings || assistantFailed ? { kind: 'setup' }
    : bookAssistant === undefined ? { kind: 'consent', provider: providerName }
    : bookAssistant === false ? { kind: 'off', provider: providerName }
    : connection && workspaceEnabled ? { kind: 'on', provider: connection.provider_label ?? providerName, model: connection.model }
    : { kind: 'connecting' };

  const pushChat = (role: 'author' | 'assistant', text: string) => workspaceRef.current.change(d => {
    d.messages.push({ id: workspaceId(), role, text, created_at: Date.now(), provider: role === 'author' ? 'author' : (connectionRef.current?.provider_label ?? 'assistant') });
  });
  // ---- passages from the selection toolbar (Discuss / Validate) ------------
  const [chatQuote, setChatQuote] = useState<string | null>(null);
  const chatQuoteRef = useRef<string | null>(null); chatQuoteRef.current = chatQuote;
  const [chatNotice, setChatNotice] = useState<string | null>(null);
  const [conversationProgress,setConversationProgress]=useState<string|null>(null);
  const [reasoningTrace,setReasoningTrace]=useState(emptyReasoningTrace);
  const [contextSize,setContextSize]=useState<{prompt:number;chat:number}|null>(null);
  useEffect(()=>setContextSize(null),[projectInstance]);
  const [chatReferenceSource,setChatReferenceSource]=useState<SourceDescriptor|null>(null);
  useEffect(()=>{setChatReferenceSource(null);setConversationProgress(null);setReasoningTrace(emptyReasoningTrace());},[projectInstance]);
  const shortQuote = (q: string) => q.length > 280 ? `${q.slice(0, 280).trimEnd()}…` : q;
  const runBookConversation = async (text:string, selection:ConversationSelection|null=null, historicalReferenceIds:string[]=[], retryMessageId?:string,onReadingActivity?:(activity:WelcomeReadActivity)=>void) => {
    const client=nativeAiRef.current,configured=connectionRef.current,origin=projectEpoch.current,handle=repo.forSession();
    if(!workspaceEnabled||!client||!configured)throw new Error('Turn the assistant on for this book first.');
    if(referenceBusyRef.current)throw new Error('A reference document is still being processed. Try again when it finishes.');
    if(workspaceModeRef.current==='documentation'){workspaceAbort.current?.abort();await backgroundRequestRef.current?.catch(()=>undefined);}
    if(origin!==projectEpoch.current||client!==nativeAiRef.current)throw new Error('The project changed.');
    if(workspaceAbort.current)throw new Error('Stop the current request before starting another.');
    const abort=new AbortController();workspaceAbort.current=abort;workspaceModeRef.current='conversation';setWorkspaceWorking(true);setReasoningTrace(emptyReasoningTrace());
    writingTools.cancel();
    const releaseBackground=queueRef.current?.holdForForeground();
    const compactOnly=text.trim()==='/compact',messages=activeMessages(workspaceRef.current.snapshot().document);
    const requestContext={selection,historical_reference_ids:historicalReferenceIds},reuse=compactOnly?[...messages].reverse().find(m=>m.role==='author')?.id:undefined;
    let messageId=reuse??workspaceId();
    const chatOptions={history_tokens:contextWindow(configured.model,getAppPrefs().contextWindows),keep_recent:Math.min(8,Math.max(2,Math.floor(messages.length/2))),auto_compact:false};
    const guard=()=>{if(abort.signal.aborted||origin!==projectEpoch.current||client!==nativeAiRef.current||configured!==connectionRef.current||referenceBusyRef.current)throw new Error('Conversation cancelled or its source context changed.');};
    try{
      guard();if(compactOnly&&!reuse)throw new Error('There is no conversation to compact yet.');
      if(!compactOnly){messageId=conversationAttempt(workspaceRef.current.snapshot().document,text,requestContext,retryMessageId).id;workspaceRef.current.change(d=>markConversationPending(d,messageId,text,requestContext));}
      // Save chat/notes only. Normal writing autosave owns the live manuscript;
      // asking a question must not upload or forcibly save an unrelated draft.
      if(!await workspaceRef.current.flush())throw new Error('Save the conversation before requesting an answer.');
      guard();const status=await client.status();guard();
      if(!status.workspace_enabled||status.connection?.config_id!==configured.config_id)throw new Error('This book no longer has permission for editorial reading.');
      const producer=client.conversation(configured,update=>{
        if(origin===projectEpoch.current&&!abort.signal.aborted&&client===nativeAiRef.current){
          setReasoningTrace(trace=>appendReasoning(trace,update));
          if(update.phase==='context')setContextSize({prompt:update.input_tokens!,chat:chatContext(workspaceRef.current.snapshot().document).tokens});
          else {
            const message=update.phase==='thinking'?'The model is thinking…':'Receiving your opening response…';
            setConversationProgress(update.phase==='thinking'?'Thinking…':`Receiving response (${update.received_chars.toLocaleString()} characters)…`);
            onReadingActivity?.({phase:update.phase==='thinking'?'thinking':'receiving',message,receivedChars:update.received_chars,reasoningChars:update.reasoning_chars,streamUpdates:update.stream_updates,requestElapsedMs:update.request_elapsed_ms});
          }
        }
      }),route=status.routes?.find(r=>r.task==='chat');
      if(route)producer.label=`${route.provider_label} · ${route.model}`;
      if(compactOnly){
        const batches=await compactConversation({repo:handle,provider:producer,authorMessageId:messageId,signal:abort.signal,chatOptions,guard,
          progress:setConversationProgress,save:async memory=>{guard();workspaceRef.current.change(d=>{d.chat_memory=memory;});if(!await workspaceRef.current.flush())throw new Error('The compacted summary could not be saved.');}});
        setBanner(batches?'Chat compacted. Older model context was replaced by a summary; original history is saved.':'There are not enough older messages to compact yet.');
        setContextSize(null);await refresh();return;
      }
      const result=await runConversation({repo:handle,provider:producer,authorMessageId:messageId,signal:abort.signal,focusSceneId:currentSceneRef.current?.scene_id??null,
        selection,historicalReferenceIds,guard,chatOptions,
        webSearch:getAppPrefs().webResearch&&status.web_search_available?async(query,boundary,signal)=>{try{return await client.webSearch(configured,boundary,query,true,signal);}catch(e){throw new Error(publicTransportError(e).message);}}:undefined,
        progress:m=>{if(origin===projectEpoch.current&&!abort.signal.aborted){setConversationProgress(m);onReadingActivity?.({phase:'conversation',message:m});}}});
      guard();const latest=await handle.refreshState();guard();
      // Ignore unrelated generated-note revisions, but never a new author
      // decision or an unsaved source operation. Publication remains optimistic.
      await requireConversationBoundary({...latest,workspace:workspaceRef.current.snapshot()},result.boundary);guard();
      workspaceRef.current.change(d=>{
        const sent=d.messages.find(m=>m.id===messageId);if(sent){sent.delivery='answered';delete sent.error;}
        applyWorkspaceReply(d,result.reply,producer.label,false);
        d.messages.push({id:workspaceId(),role:'assistant',text:result.reply.reply+(result.reply.question?`\n\n${result.reply.question}`:''),created_at:Date.now(),provider:producer.label,evidence:result.evidence,web_sources:result.webSources??[],reference_epoch:d.documentation.library?.epoch??0});
      });
      if(!await workspaceRef.current.flush())throw new Error('The answer is visible but its notebook save failed. Retry saving notes.');
      guard();await refresh();setChatIndication(null);
    }catch(error){
      const message=error instanceof Error?error.message:abort.signal.aborted?'Conversation cancelled.':publicTransportError(error).message;
      if(!compactOnly&&origin===projectEpoch.current){workspaceRef.current.change(d=>markConversationFailed(d,messageId,message));await workspaceRef.current.flush();}
      throw new Error(message);
    }
    finally{releaseBackground?.();if(workspaceAbort.current===abort){workspaceAbort.current=null;workspaceModeRef.current=null;setWorkspaceWorking(false);setConversationProgress(null);}}
  };
  const retryChatMessage=async(messageId:string)=>{
    const message=workspaceRef.current.snapshot().document.messages.find(m=>m.id===messageId&&m.role==='author'&&!m.removed);
    if(!message)throw new Error('The original message is unavailable.');
    await runBookConversation(message.text,message.request_context?.selection??null,message.request_context?.historical_reference_ids??[],messageId);
  };
  const mutateChat=async(action:(w:AuthorWorkspace)=>void)=>{
    const origin=projectEpoch.current;
    if(referenceBusyRef.current)throw new Error('Wait for the reference operation to finish.');
    if(workspaceModeRef.current==='documentation'){workspaceAbort.current?.abort();await backgroundRequestRef.current?.catch(()=>undefined);}
    if(workspaceAbort.current)throw new Error('Stop the current reply before changing messages.');
    if(origin!==projectEpoch.current)throw new Error('The project changed.');
    const release=queueRef.current?.holdForForeground();writingTools.cancel();
    try{workspaceRef.current.change(action);if(!await workspaceRef.current.flush())throw new Error('The chat change could not be saved. Retry saving notes.');if(origin!==projectEpoch.current)return;setContextSize(null);setChatNotice(null);await refresh();}
    finally{release?.();}
  };
  const chatActions={onEdit:(id:string,text:string)=>mutateChat(w=>{editChatMessage(w,id,text);}),onDelete:(id:string)=>mutateChat(w=>{removeChatMessage(w,id);}),onRestore:(group:string)=>mutateChat(w=>restoreChatMessages(w,group))};
  const chatModel=aiStatus?.routes?.find(r=>r.task==='chat')?.model??connection?.model??assistantSettings?.model??'';
  const activeContext=chatContext(authorWorkspace.document);
  const chatContextControl={tokens:Math.max(activeContext.tokens,contextSize?contextSize.prompt+activeContext.tokens-contextSize.chat:0),window:contextWindow(chatModel,appPrefs.contextWindows),compacted:!!activeContext.memory,summary:activeContext.memory?.summary,canCompact:activeMessages(authorWorkspace.document).length>2&&workspaceEnabled,
    onCompact:async()=>{try{await runBookConversation('/compact');}catch(e){setChatNotice(e instanceof Error?e.message:'Chat could not be compacted.');}}};
  const askAboutPassage = async (quote:string, ask:string, _shown:string) => {
    if(quote.length>4000)throw new Error('That selection is too long to discuss. Select a shorter passage (about 600 words at most).');
    await runBookConversation(ask,{text:quote,label:`Selected live excerpt from ${currentSceneRef.current?.title??'the editor'} (not a saved citation)`});
  };
  const askForSynonyms = (word: string, sentence: string) => {
    setChatNotice(null); showPanel('assistant');
    void askAboutPassage(sentence,
      `Suggest up to eight other words or short phrases for “${word}” as it is used in this sentence. Keep to the book's voice and period, give each with a few words on how it shifts the meaning or tone, and say so if the original is already the best choice. Do not rewrite the sentence.`,
      `Other words for “${word}”`).catch(e => setChatNotice(e instanceof Error ? e.message : 'That did not complete.'));
  };
  const [recordFocus, setRecordFocus] = useState<string | null>(null);
  // The record list reads the name once, as it opens.
  useEffect(() => { if (!recordFocus) return; const t = setTimeout(() => setRecordFocus(null), 0); return () => clearTimeout(t); }, [recordFocus]);
  const openStoryName = (name: StoryName) => { setRecordFocus(name.label); setNotesView(v => ({ tab: 'people', key: v.key + 1 })); showPanel('story'); };
  const discussSelection = (quote: string) => { setChatNotice(null); setChatQuote(quote); showPanel('assistant'); };
  const validateSelection = (quote: string) => {
    setChatNotice(null); showPanel('assistant');
    void askAboutPassage(quote,
      'Validate this passage. First tell the author what the story bible and notes record about the people, places and things in it. Then flag anything that contradicts earlier scenes or the story bible, and anything that reads oddly (a wrong word, a continuity slip, a change in voice). If nothing is wrong, say so plainly.',
      `Validate: “${shortQuote(quote)}”`).catch(e => setChatNotice(e instanceof Error ? e.message : 'That check did not complete.'));
  };
  const chatSend = async (text:string,historicalIds:string[]=[]) => {
    setChatNotice(null);const quote=chatQuoteRef.current;
    if(quote&&quote.length>4000)throw new Error('That selection is too long. Select a shorter passage (about 600 words at most); nothing else from the scene is sent.');
    await runBookConversation(text,quote?{text:quote,label:`Selected live excerpt from ${currentSceneRef.current?.title??'the editor'} (not a saved citation)`}:null,historicalIds);
    if(quote)setChatQuote(null);
  };
  const reviewSourceAction=(action:ReferenceActionSuggestion)=>{
    // Model suggestions never directly call changeReference. The library shows
    // actual state and supplies file selection and confirmation for the author.
    setNotesView(v=>({tab:'brief',key:v.key+1}));showPanel('story');
    setBanner(`Suggested reference action: ${action.kind}. Inspect the reference library and use its explicit controls. ${action.reason}`);
  };
  const chatSceneHelp = async () => {
    const scene = currentSceneRef.current;
    if (!scene || scene.revision === 0 || !scene.plain_text?.trim()) throw new Error('Write a little in this scene first, then ask again.');
    pushChat('author', `Help me with “${scene.title}”.`);
    pushChat('assistant', await requestEditorial('scene_help', [scene.scene_id], 'Help me work out what this scene needs next.'));
    void workspaceRef.current.flush();
  };
  const chatReviewChapter = async () => {
    const st = stateRef.current, scene = currentSceneRef.current;
    if (!st || !scene) throw new Error('Open a scene in the chapter you want reviewed.');
    const ids = st.scenes.filter(s => s.chapter_id === scene.chapter_id && !s.deleted && s.revision > 0 && s.plain_text?.trim())
      .sort((a, b) => a.order_index - b.order_index).slice(0, 12).map(s => s.scene_id);
    if (!ids.length) throw new Error('Write and save something in this chapter first.');
    const title = st.chapters.find(c => c.chapter_id === scene.chapter_id)?.title ?? 'this chapter';
    pushChat('author', `Review “${title}”.`);
    pushChat('assistant', await requestEditorial('development', ids, 'Review this chapter: what is working, what is not, and what to try next.'));
    void workspaceRef.current.flush();
  };
  const unreadSceneIds = (st: ProjectState | null, live: AnalysisProvider): string[] => !st || live.isMock ? [] :
    st.scenes.filter(s => !s.deleted && s.revision > 0 && s.plain_text?.trim()
      && !st.jobs.some(j => j.scene_id === s.scene_id && j.input_revision === s.revision && j.provider_id === live.id)).map(s => s.scene_id);
  const chatReadManuscript = async () => {
    const live = providerRef.current;
    if (live.isMock) throw new Error('Turn the assistant on for this book first.');
    const ok = await guarded('sending the manuscript to your assistant', async () => {
      const committed = await repo.refreshState();
      for (const sid of unreadSceneIds(committed, live)) {
        const scene = committed.scenes.find(s => s.scene_id === sid)!;
        if (!allowsAnalysis(authorizationRef.current, projectEpoch.current, live.id, { scene_id: sid, input_revision: scene.revision, provider_id: live.id })) continue;
        await repo.requestReanalysis(sid, { job_id: crypto.randomUUID(), task: EXTRACTION_TASK, provider_id: live.id,
          prompt_version: live.promptVersion!, schema_version: live.schemaVersion!, order_sensitive: false });
      }
      await refresh();
    }, true);
    if (!ok) throw new Error('Could not start reading. Your writing is unchanged.');
  };

  const backup = () => void guarded('creating a backup', async () => {
    const dest = await saveDialog({
      title: 'Create a consistent backup',
      defaultPath: `${stateRef.current?.project.name ?? 'project'}-backup.novelproj`,
      filters: [{ name: 'Novel project', extensions: ['novelproj'] }],
    });
    if (!dest) return;
    try {
      await repo.backupProject(dest);
      setBanner(`Backup written to ${dest}.`);
    } catch (e) {
      setBanner(`Backup failed: ${e instanceof Error ? e.message : String(e)}`);
    }
  });

  const enableWorkspace = async (enabled:boolean) => {
    const client=nativeAiRef.current, configured=connectionRef.current;
    if(!client||!configured)throw new Error('Configure a native provider first.');
    await client.enableWorkspace(configured,enabled);
    if(nativeAiRef.current!==client||connectionRef.current!==configured)return;
    if(!enabled)workspaceAbort.current?.abort();
    setWorkspaceEnabled(enabled);await inspectNativeConnection();
  };
  const configureWorkspace = async () => {
    if(!await workspaceRef.current.flush())return;
    openSettings('ai');
  };
  const requestEditorial = async(mode:WorkspaceMode,sceneIds:string[],instruction:string,referenceScope?:ReferenceSlice[],maintenanceClaim?:MaintenanceClaim,onReadingActivity?:(activity:WelcomeReadActivity)=>void):Promise<string> => {
    const client=nativeAiRef.current,configured=connectionRef.current,origin=projectEpoch.current;
    if(referenceBusyRef.current)throw new Error('Reference library is changing. Try again after it is saved.');
    if(!workspaceEnabled||!client||!configured)throw new Error('Enable requested editorial assistance for this open project.');
    if(mode!=='documentation'&&workspaceModeRef.current==='documentation'){
      workspaceAbort.current?.abort();await backgroundRequestRef.current?.catch(()=>undefined);
      if(origin!==projectEpoch.current)throw new Error('The project changed. This request was cancelled.');
    }
    if(workspaceAbort.current)throw new Error('Cancel the current editorial request before starting another.');
    const abort=new AbortController();workspaceAbort.current=abort;workspaceModeRef.current=mode;setWorkspaceWorking(true);
    const referenceTools=mode==='documentation'&&!!referenceScope&&!maintenanceClaim;
    if(mode!=='documentation'||onReadingActivity)setReasoningTrace(emptyReasoningTrace());
    const started=Date.now(),runId=workspaceId();let runContext:WorkspaceContext|null=null,recorded=false;
    const recordRun=(outcome:ReviewRun['outcome'],assessment:string,findingIds:string[]=[])=>{
      if(referenceBusyRef.current||['onboarding','conversation','documentation'].includes(mode)||!runContext||origin!==projectEpoch.current)return;
      const context=runContext;
      workspaceRef.current.change(d=>{d.review_runs.push({id:runId,mode:mode as ReviewMode,created_at:started,completed_at:Date.now(),provider:`${configured.provider_label??"Assistant"} · ${configured.model}`,instruction,assessment:assessment.slice(0,12000),outcome,sources:context.sources.map(s=>({scene_id:s.scene_id,revision:s.revision,content_hash:s.content_hash})),workspace_revision:context.workspace_revision,structure_revision:context.structure_revision,finding_ids:findingIds});d.review_runs=d.review_runs.slice(-100);});
      recorded=true;
    };
    try {
      if(mode==='onboarding'||mode==='conversation')workspaceRef.current.change(d=>{d.messages.push({id:workspaceId(),role:'author',text:instruction,created_at:Date.now(),provider:'author'});});
      const preparedContext:{value:ReturnType<typeof captureWorkspaceContext>|null}={value:null};
      const capture=async()=>{
        if(abort.signal.aborted)return;
        const committed=await repo.forSession().refreshState();
        preparedContext.value=captureWorkspaceContext(committed,workspaceRef.current.snapshot().revision,sceneIds);
        if(referenceScope){(referenceTools?validateReferenceToolSlices:validateReferenceSlices)(workspaceRef.current.document,referenceScope);preparedContext.value.reference_scope=referenceScope;preparedContext.value.reference_tool_mode=referenceTools;
          preparedContext.value.documentation!.reference_ids=[...new Set(referenceScope.map(r=>r.id))];}
        await captureReferenceEvidence(workspaceRef.current.document,preparedContext.value);
      };
      // Background documentation reads committed text without locking or flushing
      // the author's live prose. Manual review keeps the explicit save boundary.
      const prepared=mode==='documentation'
        ? await workspaceRef.current.flush().then(async ok=>{if(ok)await capture();return ok;})
        : await guarded('preparing an editorial review',capture,true);
      if(!prepared||!preparedContext.value)throw new Error(abort.signal.aborted?'Request cancelled.':'Save the manuscript and workspace before reviewing.');
      let captured=preparedContext.value;runContext=captured;
      if(abort.signal.aborted||origin!==projectEpoch.current||client!==nativeAiRef.current)throw new Error('Request cancelled.');
      onReadingActivity?.({phase:'waiting',message:'Waiting for the model to begin reading…'});
      const reply=await client.workspace(configured,{mode,instruction,context:captured,signal:abort.signal},onReadingActivity||mode!=='documentation'?update=>{
        if(!abort.signal.aborted&&origin===projectEpoch.current&&client===nativeAiRef.current){
          setReasoningTrace(trace=>appendReasoning(trace,update));
          if(update.phase!=='context')onReadingActivity?.({phase:update.phase==='thinking'?'thinking':'receiving',message:update.phase==='thinking'?(referenceTools?'The model is organizing your story…':'The model is thinking about these sections…'):(referenceTools?'Receiving notebook tool calls…':'Receiving story notes…'),receivedChars:update.received_chars,reasoningChars:update.reasoning_chars,streamUpdates:update.stream_updates,requestElapsedMs:update.request_elapsed_ms});
        }
      }:undefined,referenceTools?{activity:update=>onReadingActivity?.(update),commit:async toolReply=>{
        if(abort.signal.aborted||origin!==projectEpoch.current||client!==nativeAiRef.current)throw new Error('Document tools cancelled.');
        const latest=await repo.refreshState();
        if(latest.project.structure_revision!==captured.structure_revision||workspaceRef.current.snapshot().revision!==captured.workspace_revision||workspaceRef.current.dirty)throw new Error('The book context changed. Saved notes are kept; retry with the current book.');
        workspaceRef.current.change(d=>applyWorkspaceReply(d,toolReply,`${configured.provider_label??"Assistant"} · ${configured.model}`,false));
        if(!await workspaceRef.current.flush())throw new Error('The note could not be saved. Retry saving before continuing.');
        await capture();if(!preparedContext.value)throw new Error('The current source context could not be captured.');captured=preparedContext.value;runContext=captured;
        const update=toolReply.documentation_updates?.find(u=>u.kind==='card');
        const note=update?.kind==='card'?workspaceRef.current.document.documentation.cards.find(c=>c.kind===update.record_kind&&c.name===update.name):undefined;
        await refresh();return {context:captured,noteId:note?.id};
      }}:undefined);
      onReadingActivity?.({phase:'checking',message:'Checking the notes against the saved source material…'});
      if(abort.signal.aborted||origin!==projectEpoch.current||client!==nativeAiRef.current)throw new Error('The project or request changed. The result was not applied.');
      const latest=await repo.refreshState();
      if(abort.signal.aborted||origin!==projectEpoch.current||client!==nativeAiRef.current)throw new Error('The project or request changed. The result was not applied.');
      if(latest.project.structure_revision!==captured.structure_revision||workspaceRef.current.snapshot().revision!==captured.workspace_revision||workspaceRef.current.dirty||captured.sources.some(s=>!latest.scenes.some(x=>!x.deleted&&x.scene_id===s.scene_id&&x.revision===s.revision&&x.content_hash===s.content_hash)))throw new Error('The review context changed. Request a fresh review; no stale findings were applied.');
      if(maintenanceClaim){
        const snapshot=workspaceRef.current.snapshot(),document=structuredClone(snapshot.document);
        applyMaintenanceReply(document,reply,`${configured.provider_label??"Assistant"} · ${configured.model}`,maintenanceClaim);
        // Mark only the explicitly reviewed target as documented. Neighboring
        // passages are supporting context, not falsely counted as full reviews.
        const target=latest.scenes.find(s=>s.scene_id===maintenanceClaim.scene_id);
        if(target?.content_hash)recordDocumentationCompletion(document,latest,`scene:${target.scene_id}:${target.revision}:${target.content_hash}:library:${document.documentation.library?.epoch??0}`);
        await workspaceRef.current.commitMaintenance(maintenanceClaim,snapshot.revision,document);
      }else workspaceRef.current.change(d=>applyWorkspaceReply(d,reply,`${configured.provider_label??"Assistant"} · ${configured.model}`,mode==='onboarding'||mode==='conversation'));
      onReadingActivity?.({phase:'saving',message:'Saving the checked story notes…'});
      recordRun('completed',reply.reply+(reply.question?`\n\n${reply.question}`:''),workspaceRef.current.snapshot().document.findings.filter(f=>reply.findings.some(x=>x.fingerprint===f.fingerprint)).map(f=>f.id));
      if(!await workspaceRef.current.flush())throw new Error('The response is in the workspace but has not been saved. Retry saving your notes.');
      await refresh();
      return reply.reply+(reply.question?`\n\n${reply.question}`:'');
    } catch(error) {
      if(!recorded&&runContext&&origin===projectEpoch.current){
        const message=error instanceof Error?error.message:'Editorial request failed.';
        const outcome=abort.signal.aborted?'cancelled':/changed|stale/i.test(message)?'stale':'failed';
        recordRun(outcome,message);void workspaceRef.current.flush();
      }
      if(error instanceof Error)throw error;
      throw new Error(abort.signal.aborted?'Request cancelled.':'The native editorial request failed. Recheck its scope, connection, and permission.');
    } finally {if(workspaceAbort.current===abort){workspaceAbort.current=null;workspaceModeRef.current=null;setWorkspaceWorking(false);}}
  };
  const indicateDocumentation=(text:string)=>{
    setChatQuote(null);setChatIndication({id:workspaceId(),text});showPanel('assistant');
  };
  const changeReference=async(kind:'replace'|'exclude'|'enable'|'purge',documentId:string,file?:File)=>{
    const origin=projectEpoch.current;
    const reference=kind==='replace'&&file?await readReferenceFile(file):null;
    if(kind==='replace'&&!reference)throw new Error('Choose the replacement reference file.');
    const name=workspaceRef.current.document.documentation.references.find(r=>(r.document_id??r.id)===documentId)?.name??'this reference';
    if(kind==='purge'&&!await confirmDialog(`Permanently delete every retained version of ${name}?

This removes its text and source quotes from this project. Because older AI notes can mix reference material, it also clears assistant conversation, generated brief/scene notes/storyboard connections and review prose. Independent manuscript facts, surviving source locators, explicit author statements and decisions, and all manuscript prose remain. Workspace recovery copies are cleared. Remaining notes can regenerate automatically.

This cannot erase prior backups, exports, provider transmissions or raw disk remnants. It does not remove matching text you wrote yourself. This deletion cannot be undone here.`))return;
    if(reference?.conversions.length&&!await confirmDialog(`Replace with a text copy of ${reference.name}?

${reference.conversions.join('\n')}
The old reference remains historical. The manuscript is unchanged.`))return;
    if(kind==='replace'&&!reference?.conversions.length&&!await confirmDialog(`Replace ${name} with ${reference!.name}? The earlier version will remain historical, not current. Your manuscript is unchanged.`))return;
    if(origin!==projectEpoch.current)throw new Error('The project changed; no source action was performed.');
    const action:ReferenceAction=kind==='replace'?{kind,document_id:documentId,reference:{name:reference!.name,text:reference!.text,format:reference!.format,conversions:reference!.conversions}}:{kind,document_id:documentId};
    await commitReference(action);
    setChatNotice(kind==='purge'?'Reference text and generated copies removed from this project. Independent author statements and manuscript evidence remain.':kind==='exclude'?'Reference excluded from new requests. Its history remains available.':kind==='enable'?'Reference re-enabled; current source notes will refresh automatically.':'Reference replaced. Earlier citations remain historical; current notes will refresh automatically.');
  };
  const commitReference=async(action:ReferenceAction)=>{
    if(referenceBusyRef.current)throw new Error('Another reference operation is running.');
    const origin=projectEpoch.current;referenceBusyRef.current=true;
    workspaceAbort.current?.abort();writingTools.cancel();
    try{
      await workspaceRef.current.changeReference(action);
      if(origin!==projectEpoch.current)return;
      if(action.kind==='purge'){setRecoveryRecords(rows=>rows.filter(r=>r.kind!=='workspace'));setChatQuote(null);setChatIndication(null);}
      await refresh();
    }finally{referenceBusyRef.current=false;}
  };
  const addReference=async(file:File)=>{
    const origin=projectEpoch.current;const reference=await readReferenceFile(file);
    if(reference.conversions.length&&!await confirmDialog(`Use a text reference copy of ${reference.name}?

${reference.conversions.join('\n')}
Your manuscript will not be changed.`))return;
    if(origin!==projectEpoch.current)throw new Error('The project changed; the reference was not added.');
    await commitReference({kind:'add',reference:{name:reference.name,text:reference.text,format:reference.format,conversions:reference.conversions}});
    setChatNotice(`Added ${reference.name} to the reference library. ${bookAssistant===true?'The assistant will organize its notes automatically.':'Enable the assistant to organize it. Uploading alone does not authorize a request.'}`);
  };
  const prepareWelcomeDocuments=async(signal:AbortSignal,progress:(update:WelcomeReadProgress)=>void)=>{
    const origin=projectEpoch.current,configured=connectionRef.current;
    const guard=()=>{if(signal.aborted||origin!==projectEpoch.current||configured!==connectionRef.current)throw new Error('Document reading cancelled or the open book changed.');};
    const cancel=()=>workspaceAbort.current?.abort();signal.addEventListener('abort',cancel);
    try{
      guard();if(workspaceModeRef.current==='documentation'){workspaceAbort.current?.abort();await backgroundRequestRef.current?.catch(()=>undefined);}
      const sourceUnits=activeReferences(workspaceRef.current.document).reduce((n,r)=>n+r.text.length,0);
      if(sourceUnits>Math.min(2_000_000,contextWindow(configured!.model,getAppPrefs().contextWindows)*2))throw new Error('These selected documents exceed the current model context allowance. Use fewer documents or increase the model context setting before organizing them.');
      let latest:WelcomeReadProgress|null=null;
      const report=(update:WelcomeReadProgress)=>{guard();latest=update;progress(update);};
      await prepareWelcomeReferences({fullContext:true,document:()=>workspaceRef.current.document,guard,progress:report,
        read:async(sections,activity,correction)=>{await requestEditorial('documentation',[],"The complete selected story documents are supplied in context. Organize them using small notebook tool calls. Save useful character, place, world-rule and story notes as you go, inspect each result, and correct or explicitly flag any failed operation. Do not write manuscript prose or invent author decisions."+(correction?`\n\n${correction}`:''),sections,undefined,activity);},
        complete:async keys=>{guard();const st=stateRef.current;if(!st)throw new Error('The book was closed.');workspaceRef.current.change(w=>{for(const key of keys)recordDocumentationCompletion(w,st,key);});if(!await workspaceRef.current.flush())throw new Error('The reading checkpoint could not be saved. Retry before starting chat.');},
      });
      guard();setChatNotice(null);
      const last=activeMessages(workspaceRef.current.document).at(-1);
      const instruction="Please use my uploaded story documents to get to know this novel. Start with what you understand and one useful question, rather than asking me to repeat the brief.";
      await runBookConversation(instruction,null,[],last?.role==='author'&&last.text===instruction&&last.delivery==='failed'?last.id:undefined,activity=>{if(latest)report({...latest,receivedChars:undefined,reasoningChars:undefined,streamUpdates:undefined,requestElapsedMs:undefined,...activity});});guard();
    }finally{signal.removeEventListener('abort',cancel);}
  };
  // Lorebooks are references the author manages from one dialog that has
  // already said what each button does, so these skip the extra confirmation.
  const replaceLorebook=async(documentId:string,file:File)=>{
    const reference=await readReferenceFile(file);
    await commitReference({kind:'replace',document_id:documentId,reference:{name:reference.name,text:reference.text,format:reference.format,conversions:reference.conversions}});
  };
  const attachLorebook=async(file:File)=>{
    // A lorebook detached earlier is switched back on rather than added twice.
    const w=workspaceRef.current.document,prior=w.documentation.references.filter(r=>r.name.toLowerCase()===file.name.toLowerCase()).at(-1);
    const head=prior?w.documentation.library?.documents.find(d=>d.id===(prior.document_id??prior.id)):undefined;
    if(!prior||!head||head.state!=='excluded'){await addReference(file);return;}
    await commitReference({kind:'enable',document_id:head.id});
    const current=w.documentation.references.find(r=>r.id===head.current_version_id)?.text??prior.text;
    if(!sameLorebookText(current,await file.text()))await replaceLorebook(head.id,file);
  };
  // Story notes are only being updated when an AI is connected and switched on for this book.
  const notesLive=!!connection&&workspaceEnabled&&bookAssistant===true;
  const documentationAutomation=useDocumentationAutomation({repo,instance:projectInstance,enabled:!!connection&&workspaceEnabled&&bookAssistant===true,
    blocked:!!welcome||busy||structureLocked||workspaceWorking||authorWorkspace.sourceBusy||writingTools.busy||writingTools.queued>0,state,store:authorWorkspace,
    cancel:()=>{if(workspaceModeRef.current==='documentation')workspaceAbort.current?.abort();},
    run:scopeSpec=>{
      const ids=scopeSpec.sceneIds;
      const st=stateRef.current;const related=!scopeSpec.maintenance&&st&&ids.length?suggestRelatedScenes(st,ids[0],3).filter(s=>(s.plain_text?.length??0)<12000).map(s=>s.scene_id):[];
      const scope=[...ids];let units=ids.reduce((n,id)=>n+(st?.scenes.find(s=>s.scene_id===id)?.plain_text?.length??0),0);
      for(const id of related){if(scope.includes(id))continue;const n=st?.scenes.find(s=>s.scene_id===id)?.plain_text?.length??0;if(units+n<=80000){scope.push(id);units+=n;}}
      const pending=requestEditorial('documentation',scope,scopeSpec.instruction??'Maintain the automatic notebook from this saved material. Update notes, reference profiles, plans and narrative relationships; create evidence-backed continuity comments only when useful. Never alter prose.',scopeSpec.referenceScope,scopeSpec.maintenance);
      backgroundRequestRef.current=pending;
      void pending.finally(()=>{if(backgroundRequestRef.current===pending)backgroundRequestRef.current=null;}).catch(()=>undefined);
      return pending;
    }});
  // Book-level enablement authorizes documentation of existing saved scenes too.
  // Scheduling an extraction is not a manuscript edit or an approval request.
  const backfillActive=useRef(false);const [backfillPulse,setBackfillPulse]=useState(0);
  useEffect(()=>{if(!liveConsented||bookAssistant!==true)return;const timer=setInterval(()=>setBackfillPulse(n=>n+1),15000);return()=>clearInterval(timer);},[liveConsented,bookAssistant,projectInstance]);
  useEffect(()=>{
    if(!state||!liveConsented||bookAssistant!==true||provider.isMock||backfillActive.current)return;
    const ids=unreadSceneIds(state,provider).slice(0,20);if(!ids.length)return;
    const origin=projectEpoch.current,bound=repo.forSession();backfillActive.current=true;
    void (async()=>{try{for(const sid of ids){
      if(origin!==projectEpoch.current||!connectionRef.current)return;
      const source=state.scenes.find(s=>s.scene_id===sid)!;
      if(!allowsAnalysis(authorizationRef.current,origin,provider.id,{scene_id:sid,input_revision:source.revision,provider_id:provider.id}))continue;
      await bound.requestReanalysis(sid,{job_id:workspaceId(),task:EXTRACTION_TASK,provider_id:provider.id,prompt_version:provider.promptVersion!,schema_version:provider.schemaVersion!,order_sensitive:false});
    }if(origin===projectEpoch.current)await refresh();}catch(e){if(origin===projectEpoch.current)setChatNotice(`Automatic scene reading could not start: ${e instanceof Error?e.message:'storage error'}`);}finally{backfillActive.current=false;}})();
  },[state,liveConsented,bookAssistant,provider,backfillPulse]);

  const exportWorkspaceNotes=async(text:string)=>{
    try{
      // Export the visible local notes even when persistence is failing.
      // This is an emergency copy, not a promise of an acknowledged DB revision.
      if(NATIVE){const path=await saveDialog({title:'Export author planning notes',defaultPath:'Author workspace.md',filters:[{name:'Markdown',extensions:['md']}]});if(!path)return;await invoke('write_export_file',{path,contents:text,overwrite:false});}
      else {const url=URL.createObjectURL(new Blob([text],{type:'text/markdown;charset=utf-8'}));const a=document.createElement('a');a.href=url;a.download='author-workspace.md';a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);}
    }catch(e){setBanner(`Planning export did not complete: ${String(e)}`);}
  };

  const appendImportedManuscript=async(plan:ManuscriptPlan)=>{
    const ok=await guarded('appending the imported manuscript',async()=>{
      const committed=await repo.refreshState();
      const sceneId=await repo.appendManuscript(plan,committed.project.structure_revision);
      await refresh();setCurrentSceneId(sceneId);setSessionEpoch(n=>n+1);
      setBanner('Imported chapters and scenes were appended together. Import does not authorize remote analysis; choose saved-scene or background documentation explicitly.');
    },true);
    if(!ok)throw new Error('The import did not complete. Existing writing remains available; review the save/error message.');
  };
  const exportBook=async(format:BookFormat,metadata:BookMetadata,remember?:Publication)=>{
    const ok=await guarded('exporting a book reading copy',async()=>{
      const epoch=projectEpoch.current,nativeEpoch=currentSessionEpoch();
      const committed=await repo.refreshState();
      if(remember)authorWorkspace.change(d=>savePublication(d,remember));
      const safe=metadata.title.replace(/[\\/:*?"<>|]/g,'_');
      if(format==='print'){
        // Pages for print are a text file; it goes through the plain-text export path.
        const contents=exportPrintHtml(committed,metadata);
        if(NATIVE){
          const path=await saveDialog({title:'Export pages for print',defaultPath:`${safe}.html`,filters:[{name:'HTML',extensions:['html']}]});
          if(!path)return;if(epoch!==projectEpoch.current)throw new Error('The project changed before export.');
          try{await invoke('write_export_file',{path,contents,overwrite:false});}catch(e){if(String(e).includes('already exists')&&(await confirmDialog('Replace the existing file?')))await invoke('write_export_file',{path,contents,overwrite:true});else throw e;}
        }else{
          const url=URL.createObjectURL(new Blob([contents],{type:'text/html;charset=utf-8'}));const a=document.createElement('a');a.href=url;a.download=`${metadata.title}.html`;a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);
        }
        setBanner('Exported pages for print. Open the file in your browser and print it, or choose “Save as PDF” in the print window.');
        return;
      }
      const extension=format==='epub'?'epub':'docx';
      const bytes=format==='docx'?exportDocx(committed,metadata):format==='manuscript'?exportManuscriptDocx(committed,metadata):exportEpub(committed,metadata);
      if(NATIVE){
        const path=await saveDialog({title:`Export ${extension.toUpperCase()}`,defaultPath:`${safe}${format==='manuscript'?' (manuscript)':''}.${extension}`,filters:[{name:extension.toUpperCase(),extensions:[extension]}]});
        if(!path)return;if(epoch!==projectEpoch.current)throw new Error('The project changed before export.');
        const args={sessionEpoch:nativeEpoch,path,contents:Array.from(bytes),overwrite:false};
        try{await invoke('write_book_export',args);}catch(e){if(String(e).includes('already exists')&&(await confirmDialog('Replace the existing reading copy?')))await invoke('write_book_export',{...args,overwrite:true});else throw e;}
      }else{
        const url=URL.createObjectURL(new Blob([bytes as Uint8Array<ArrayBuffer>],{type:extension==='docx'?'application/vnd.openxmlformats-officedocument.wordprocessingml.document':'application/epub+zip'}));const a=document.createElement('a');a.href=url;a.download=`${metadata.title}${format==='manuscript'?' (manuscript)':''}.${extension}`;a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);
      }
      setBanner(`Exported ${format==='manuscript'?'a standard-format manuscript':`a ${extension.toUpperCase()} reading copy`} of the saved manuscript. Later typing is not included; keep a native project backup for history and source identities.`);
    },true);
    if(!ok)throw new Error('The export did not complete. Check the save or publication message.');
  };

  const exportPrintable=()=>void guarded('exporting the printable manuscript',async()=>{
    // Freeze the committed snapshot after the normal flush; later typing belongs
    // to a later revision. The export contains prose, not private planning notes.
    const committed=await repo.refreshState();const contents=printableManuscript(committed);
    if(NATIVE){
      const path=await saveDialog({title:'Export print-ready manuscript',defaultPath:`${committed.project.name}.html`,filters:[{name:'HTML',extensions:['html']}]});
      if(!path)return;
      try{await invoke('write_export_file',{path,contents,overwrite:false});}
      catch(e){if(String(e).includes('already exists')&&(await confirmDialog('Replace the existing HTML file?')))await invoke('write_export_file',{path,contents,overwrite:true});else throw e;}
    }else{
      const url=URL.createObjectURL(new Blob([contents],{type:'text/html;charset=utf-8'}));const a=document.createElement('a');a.href=url;a.download='manuscript.html';a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);
    }
    setBanner('Exported the committed manuscript as print-ready HTML. Open the file in your browser to print; planning notes and provider credentials are excluded.');
  });

  const discardRecovery=async(record:RecoveryDraft)=>{
    const epoch=projectEpoch.current, owner=repo.forSession();
    await owner.writeRecoveryDraft({...record,payload_json:null});
    if(epoch!==projectEpoch.current)return;
    setRecoveryRecords(old=>old.filter(r=>recoveryKey(r)!==recoveryKey(record)));
  };
  const restoreRecovery=async(record:RecoveryDraft)=>{
    if(!record.payload_json)return;
    if(record.kind==='workspace'&&!(await confirmDialog('Replace the current planning notes with this recovered version? A recovery copy of the current notes will be retained. Manuscript prose is not changed.')))return;
    const ok=await guarded('recovering local writing',async()=>{
      if(record.kind==='scene'){
        const doc=JSON.parse(record.payload_json!) as TiptapNode;
        // A recovery COPY cannot reuse block identities belonging to the original.
        for(const block of doc.content??[])block.attrs={...block.attrs,id:crypto.randomUUID()};
        const committed=await repo.refreshState();
        const sceneId=await repo.appendManuscript({chapters:[{chapter_id:crypto.randomUUID(),title:'Recovered writing',scenes:[{scene_id:crypto.randomUUID(),title:`Recovered: ${committed.scenes.find(s=>s.scene_id===record.target_id)?.title??'scene'}`,head_json:JSON.stringify(doc)}]}]},committed.project.structure_revision);
        await refresh();setCurrentSceneId(sceneId);setSessionEpoch(n=>n+1);
      }else{
        const previous=workspaceRef.current.snapshot();
        const backup:RecoveryDraft={kind:'workspace',target_id:stateRef.current!.project.project_id,writer_id:crypto.randomUUID(),generation:1,base_revision:previous.revision,payload_json:JSON.stringify(previous.document),updated_at:Date.now()};
        await repo.writeRecoveryDraft(backup);
        setRecoveryRecords(old=>[...old,backup]);
        const restored=validateWorkspace(JSON.parse(record.payload_json!));
        // Restoring notes must not delete subsequently uploaded original references.
        for(const reference of previous.document.documentation.references){
          const index=restored.documentation.references.findIndex(r=>r.id===reference.id);
          if(index<0)restored.documentation.references.push(reference);else restored.documentation.references[index]=reference;
        }
        workspaceRef.current.change(d=>Object.assign(d,restored));
        if(!await workspaceRef.current.flush())throw new Error('Recovered planning notes are visible but not yet saved. The recovery version is retained.');
        openNotes('overview');
      }
      await discardRecovery(record);setBanner('Recovered a local journal version. The saved prose was not overwritten.');
    },true);
    if(!ok)throw new Error('Recovery did not complete. The journal version has been retained.');
  };

  const openSceneHelp=useCallback(()=>openNotes('review','scene_help'),[openNotes]);

  // ---- proofreading: story-bible names and the AI proofreader's open findings
  const proofNames=useMemo(()=>[...(state?.entities??[]).filter(e=>!e.stale&&((e.first_seen_anchor&&state?.scenes.some(s=>!s.deleted&&s.scene_id===e.first_seen_anchor?.scene_id&&s.revision===e.first_seen_anchor?.scene_revision&&s.content_hash===e.first_seen_anchor?.source_content_hash))||state?.facts.some(f=>f.subject_entity_id===e.entity_id&&!f.stale&&state?.supports.some(s=>s.fact_id===f.fact_id&&!s.stale)))).flatMap(e=>[e.name,...e.aliases]),
    ...currentNotebookCards(authorWorkspace.document).filter(c=>['character','place','item'].includes(c.kind)).map(c=>c.name)],
    [state?.entities,state?.facts,state?.supports,state?.scenes,authorWorkspace.document.documentation.cards,authorWorkspace.document.documentation.library?.epoch]);
  const proofAnnotations=useMemo(()=>selectCurrentAnnotations(state,currentSceneId,authorWorkspace.document),[state,currentSceneId,authorWorkspace.document]);
  const proofFindings:AiFinding[]=proofAnnotations.ai;
  const proofreadingInput = useMemo(() => ({ scope:String(projectInstance),sceneId:currentSceneId??undefined,book:bookProof.envelope.preferences,onBookChoice:bookProof.change,temporary:temporaryProofIgnores,names: proofNames, ai: proofFindings, editorial:proofAnnotations.editorial, savedDocument:currentScene?.head_json??null }), [projectInstance,currentSceneId,bookProof,bookProof.envelope,temporaryProofIgnores,proofNames, proofFindings,proofAnnotations.editorial,currentScene?.head_json]);
  const decideEditorial=(findingId:string,decision:'acknowledged'|'dismissed')=>{
    workspaceRef.current.change(w=>{const finding=w.findings.find(f=>f.id===findingId);if(finding)finding.status=decision;});void workspaceRef.current.flush();
  };
  const decideFinding = (run: string, issue: string, decision: 'applied' | 'dismissed') => {
    workspaceRef.current.change(w => { const i = w.mechanics_runs.find(r => r.id === run)?.issues.find(x => x.id === issue); if (i) i.status = decision; });
    void workspaceRef.current.flush();
  };
  // The AI proofreader runs after saves when the author wants it (Settings → Proofreading).
  const proofreadMode = useRef(appPrefs.aiProofread);
  useEffect(() => {
    // Only when the preference changes; the per-book grants set the initial mode.
    if (proofreadMode.current === appPrefs.aiProofread) return;
    proofreadMode.current = appPrefs.aiProofread;
    if (!connection || bookAssistant !== true || grantedFor.current !== connection.config_id) return;
    void writingToolsRef.current.authorize('mechanics', appPrefs.aiProofread ? 'background' : 'requested').catch(() => undefined);
  }, [appPrefs.aiProofread, connection, bookAssistant]);

  const acceptMechanics=(run:MechanicsRun,ids:string[])=>{
    try{
      const scene=currentSceneRef.current,editor=editorRef.current;
      if(!scene||!editor||structureLocked)throw new Error('Open the reviewed scene and finish the current operation first.');
      applyMechanics(editor,scene,run,ids);
      workspaceRef.current.change(w=>{const stored=w.mechanics_runs.find(r=>r.id===run.id);if(stored)for(const issue of stored.issues)if(ids.includes(issue.id))issue.status='applied';});
      setBanner('Accepted corrections were applied to the draft as one undoable edit. Normal autosave still determines whether they are saved.');return true;
    }catch(error){setBanner(error instanceof Error?error.message:'Could not apply these corrections.');return false;}
  };

  const liveEditor = () => editorRef.current && !editorRef.current.isDestroyed ? editorRef.current : null;
  // Read aloud: the computer's own voice, one paragraph at a time, from the caret's paragraph to the end of the scene.
  const reader = useRef<ReadAloud | null>(null);
  if (!reader.current) reader.current = new ReadAloud({
    onParagraph: item => { const ed = liveEditor(); setWritingFeel(ed, { reading: item ? item.pos : null }); if (item && ed) ed.view.domAtPos(item.pos).node.parentElement?.closest('p,h1,h2,h3,h4,h5,h6')?.scrollIntoView({ block: 'center', behavior: 'smooth' }); },
    onEnd: () => setReading(null),
    onError: message => { setReading(null); setBanner(message); },
  });
  const readOptions = useRef({ language: 'en', rate: 1 });   // read each paragraph, so a new speed applies from the next one
  const startReading = () => {
    const ed = liveEditor(); if (!ed) return;
    const from = ed.state.selection.$head.depth >= 1 ? ed.state.selection.$head.before(1) : 0, items: Array<{ text: string; pos: number }> = [];
    ed.state.doc.forEach((node, offset) => { if (node.isTextblock && offset >= from) items.push({ text: node.textBetween(0, node.content.size, ' ', ' '), pos: offset + 1 }); });
    setReading({ paused: false });
    readOptions.current = { language: authorWorkspace.document.documentation.publication?.language || appPrefs.dialect, rate: appPrefs.readRate };
    reader.current!.start(items, readOptions.current);
  };
  const stopReading = () => { reader.current?.stop(); setReading(null); };
  // Reading belongs to the scene on screen: leaving it, or the book, stops the voice.
  useEffect(() => () => { reader.current?.stop(false); setReading(null); }, [currentSceneId, projectInstance, outlineOpen]);

  // ---- render ----

  if (!state) {
    return (
      <>
        <ProjectGate
          native={NATIVE}
          busy={busy}
          onCreate={createProject}
          onOpen={openProject}
          onDemo={createDemo}
          shelf={shelf} series={appPrefs.series} onSetSeries={(path, name) => setAppPrefs({ series: withSeries(getAppPrefs().series, path, name) })}
          onOpenBook={openBookAt}
          hiddenBooks={appPrefs.hiddenBooks} onManageBook={manageLibraryBook} onTrashBook={trashLibraryBook} onSetCover={setLibraryCover}
          onChangeFolder={changeLibraryFolder} onRefresh={loadShelf}
        />
        <PromptHost />
      </>
    );
  }

  const deletedScenes = state.scenes.filter((s) => s.deleted);
  /** Begin a comment on the selected words (the part inside the first selected paragraph). */
  const beginComment = () => {
    const ed = liveEditor();
    if (!ed || !currentScene || ed.state.selection.empty) { setBanner('Select the words you want to comment on first.'); return; }
    const { $from, to } = ed.state.selection, block = $from.node(1);
    const blockId = typeof block?.attrs.id === 'string' ? block.attrs.id : '';
    if (!block?.isTextblock || !blockId) return;
    const start = $from.start(1), text = block.textBetween(0, block.content.size, '', '\n');
    setCommentTarget({ scene_id: currentScene.scene_id, block_id: blockId, block_text: text, from: $from.pos - start, to: Math.min(to - start, text.length) });
  };
  const editorCommand = (kind: 'find' | 'replace') => liveEditor()?.view.dom.dispatchEvent(new CustomEvent(EDITOR_COMMAND, { detail: { kind } }));
  const toggleFullScreen = async () => {
    try {
      if (NATIVE) { const win = getCurrentWindow(); await win.setFullscreen(!(await win.isFullscreen())); }
      else if (document.fullscreenElement) await document.exitFullscreen();
      else await document.documentElement.requestFullscreen();
    } catch { setBanner('Full screen is not available here.'); }
  };
  /** Selection and scene from the page as it stands; chapter and book from saved text. */
  const wordCounts = () => {
    const ed = liveEditor(), measure = (label: string, text: string) => ({ label, words: wordCount(text), characters: [...text.replace(/\n/g, '')].length });
    const sceneText = ed ? ed.state.doc.textBetween(0, ed.state.doc.content.size, '\n', '\n') : currentScene?.plain_text ?? '';
    const saved = (scenes: Scene[]) => scenes.filter(x => !x.deleted).map(x => x.scene_id === currentScene?.scene_id ? sceneText : x.plain_text ?? '').join('\n');
    const selection = ed && !ed.state.selection.empty ? ed.state.doc.textBetween(ed.state.selection.from, ed.state.selection.to, '\n', '\n') : '';
    return [
      ...(selection ? [measure('Selection', selection)] : []),
      ...(currentScene ? [measure(`Scene: ${currentScene.title}`, sceneText), measure(`Chapter: ${state.chapters.find(c => c.chapter_id === currentScene.chapter_id)?.title ?? ''}`, saved(state.scenes.filter(x => x.chapter_id === currentScene.chapter_id)))] : []),
      measure('Whole book', saved(state.scenes)),
    ];
  };
  // Numbers on the tabs: what is waiting in Comments, and differing readings under Story.
  const linkedNames = storyNames(state, authorWorkspace.document);
  const commentsWaiting = commentsWaitingFor(state, authorWorkspace.document, bookProof.envelope.preferences, appPrefs.unusual && isEnglish(appPrefs.dialect));
  const panelCounts: Record<'assistant' | 'story' | 'review', number> = { assistant: 0, story: authorWorkspace.document.documentation.suggestions?.length ?? 0, review: commentsWaiting };

  return (
    <div className={`app ${NATIVE ? '' : 'browser-demo'} ${leftCollapsed ? 'left-collapsed' : ''} ${rightCollapsed ? 'right-collapsed' : ''} ${focusMode ? 'focus-mode' : ''} ${authorWorkspace.document.preferences.line_spacing==='spacious'?'spacious-text':''}`}>
      <header className="app-header">
        <button type="button" className="icon-button" aria-label="Toggle manuscript sidebar" title="Chapters"
          aria-pressed={leftCollapsed} onClick={() => setLeftCollapsed((v) => !v)}>☰</button>
        <BrandMark/>
        <strong className="book-title">{state.project.name}</strong>
        <nav className="menubar" aria-label="Menu">
          <MenuButton label="Book" entries={[
            { kind: 'item', label: 'Import Word, Markdown or text…', onSelect: () => setManuscriptImportOpen(true), disabled: busy || structureLocked },
            { kind: 'separator' },
            { kind: 'heading', label: 'Export' },
            { kind: 'item', label: 'Word, EPUB or print…', onSelect: () => setBookExportOpen(true), disabled: busy || structureLocked },
            { kind: 'item', label: 'Printable page…', onSelect: exportPrintable, disabled: busy || structureLocked },
            ...(NATIVE ? [
              { kind: 'item' as const, label: 'Markdown…', onSelect: exportMarkdown, disabled: busy || structureLocked },
              { kind: 'separator' as const },
              { kind: 'item' as const, label: 'Back up this book…', onSelect: backup, disabled: busy || structureLocked },
              { kind: 'item' as const, label: 'Full export (keeps everything)…', onSelect: exportJson, disabled: busy || structureLocked },
              { kind: 'item' as const, label: 'Open a full export as a new book…', onSelect: importJson, disabled: busy || structureLocked },
            ] : []),
            { kind: 'separator' },
            ...(deletedScenes.length ? [{ kind: 'item' as const, label: `Deleted scenes (${deletedScenes.length})…`, onSelect: () => openSettings('book') }] : []),
            { kind: 'item', label: 'Import editor’s changes…', onSelect: () => { void guarded('opening your editor’s changes', async () => { await refresh(); setEditorChangesOpen(true); }, true); }, disabled: busy || structureLocked },
            { kind: 'item', label: 'Lorebooks…', onSelect: () => setLorebooks({ answer: null }) },
            { kind: 'item', label: 'Snapshots…', onSelect: () => setSnapshotsOpen(true) },
            { kind: 'item', label: 'Rename book…', onSelect: renameBook, disabled: busy || structureLocked },
            { kind: 'item', label: 'Settings…', onSelect: () => openSettings('writing') },
            { kind: 'item', label: 'Close book', onSelect: () => void closeProject(), disabled: structureLocked },
          ]} />
          <MenuButton label="Edit" entries={() => { const ed = liveEditor(); return [
            { kind: 'item', label: 'Undo', hint: `${MOD}+Z`, disabled: !ed?.isEditable || !ed.can().undo(), onSelect: () => ed?.chain().focus().undo().run() },
            { kind: 'item', label: 'Redo', hint: `${MOD}+Shift+Z`, disabled: !ed?.isEditable || !ed.can().redo(), onSelect: () => ed?.chain().focus().redo().run() },
            { kind: 'separator' },
            { kind: 'item', label: 'Find…', hint: `${MOD}+F`, disabled: !ed, onSelect: () => editorCommand('find') },
            { kind: 'item', label: 'Find and replace…', hint: `${MOD}+H`, disabled: !ed, onSelect: () => editorCommand('replace') },
            { kind: 'separator' },
            { kind: 'item', label: 'Select all', hint: `${MOD}+A`, disabled: !ed, onSelect: () => ed?.chain().focus().selectAll().run() },
          ]; }} />
          <MenuButton label="Insert" entries={() => { const ed = liveEditor(); return [
            { kind: 'item', label: 'Scene break', disabled: !ed?.isEditable || structureLocked, onSelect: splitScene },
            { kind: 'item', label: 'Special character…', disabled: !ed?.isEditable, onSelect: () => setSpecialOpen(true) },
            { kind: 'item', label: 'Comment on selection…', hint: `${MOD}+Alt+M`, disabled: !ed || ed.state.selection.empty, onSelect: beginComment },
          ]; }} />
          <MenuButton label="Format" entries={() => { const ed = liveEditor(), off = !ed?.isEditable, none = off || !!ed?.state.selection.empty;
            const toggle = (mark: 'bold' | 'italic' | 'underline' | 'strike', label: string): MenuEntry => ({ kind: 'check', label, checked: !!ed?.isActive(mark), disabled: off, onToggle: () => ed?.chain().focus().toggleMark(mark).run() });
            return [
            toggle('bold', 'Bold'), toggle('italic', 'Italic'), toggle('underline', 'Underline'), toggle('strike', 'Strikethrough'),
            { kind: 'separator' },
            { kind: 'heading', label: 'Paragraph' },
            { kind: 'check', label: 'Body text', checked: !!ed?.isActive('paragraph'), disabled: off, onToggle: () => ed?.chain().focus().setParagraph().run() },
            { kind: 'check', label: 'Chapter heading', checked: !!ed?.isActive('heading', { level: 1 }), disabled: off, onToggle: () => ed?.chain().focus().setHeading({ level: 1 }).run() },
            { kind: 'check', label: 'Subheading', checked: !!ed?.isActive('heading', { level: 2 }), disabled: off, onToggle: () => ed?.chain().focus().setHeading({ level: 2 }).run() },
            { kind: 'separator' },
            { kind: 'heading', label: 'Align' },
            { kind: 'check', label: 'Left', checked: !!ed && !ed.isActive({ align: 'center' }) && !ed.isActive({ align: 'right' }), disabled: off, onToggle: () => ed?.chain().focus().setBlockAlign(null).run() },
            { kind: 'check', label: 'Centre', checked: !!ed?.isActive({ align: 'center' }), disabled: off, onToggle: on => ed?.chain().focus().setBlockAlign(on ? 'center' : null).run() },
            { kind: 'check', label: 'Right', checked: !!ed?.isActive({ align: 'right' }), disabled: off, onToggle: on => ed?.chain().focus().setBlockAlign(on ? 'right' : null).run() },
            { kind: 'check', label: 'Block quote', checked: !!ed?.isActive('paragraph', { quote: true }), disabled: off || !ed?.isActive('paragraph'), onToggle: () => ed?.chain().focus().toggleBlockQuote().run() },
            { kind: 'separator' },
            { kind: 'heading', label: 'Change case of selection' },
            { kind: 'item', label: 'UPPERCASE', disabled: none, onSelect: () => ed && changeCase(ed, 'upper') },
            { kind: 'item', label: 'lowercase', disabled: none, onSelect: () => ed && changeCase(ed, 'lower') },
            { kind: 'item', label: 'Title Case', disabled: none, onSelect: () => ed && changeCase(ed, 'title') },
            { kind: 'separator' },
            { kind: 'item', label: 'Clear formatting', disabled: none, onSelect: () => ed && clearFormatting(ed) },
          ]; }} />
          <MenuButton label="View" entries={[
            { kind: 'check', label: 'Outline', checked: outlineOpen, onToggle: on => { if (on) setFocusMode(false); setOutlineOpen(on); } },
            { kind: 'check', label: 'Focus mode', checked: focusMode, onToggle: on => { if (on) setOutlineOpen(false); setFocusMode(on); } },
            { kind: 'check', label: 'Chapters', checked: !leftCollapsed, onToggle: on => setLeftCollapsed(!on) },
            { kind: 'check', label: 'Side panel', checked: !rightCollapsed, onToggle: on => setRightCollapsed(!on) },
            { kind: 'check', label: 'Spacious lines', checked: authorWorkspace.document.preferences.line_spacing === 'spacious',
              onToggle: on => authorWorkspace.change(d => { d.preferences.line_spacing = on ? 'spacious' : 'comfortable'; }) },
            { kind: 'separator' },
            { kind: 'check', label: 'Read-only (no accidental edits)', checked: readOnly, onToggle: setReadOnly },
            { kind: 'check', label: 'Typewriter scrolling', checked: appPrefs.typewriter, onToggle: on => setAppPrefs({ typewriter: on }) },
            { kind: 'check', label: 'Dim all but the current paragraph', checked: appPrefs.focusText === 'paragraph', onToggle: on => setAppPrefs({ focusText: on ? 'paragraph' : 'off' }) },
            { kind: 'check', label: 'Dim all but the current sentence', checked: appPrefs.focusText === 'sentence', onToggle: on => setAppPrefs({ focusText: on ? 'sentence' : 'off' }) },
            { kind: 'separator' },
            { kind: 'check', label: 'Link names to story records', checked: appPrefs.linkNames, onToggle: on => setAppPrefs({ linkNames: on }) },
            { kind: 'check', label: 'Show non-printing characters', checked: appPrefs.showInvisibles, onToggle: on => { setAppPrefs({ showInvisibles: on }); refreshInvisibles(liveEditor()); } },
            { kind: 'separator' },
            { kind: 'item', label: 'Full screen', hint: 'F11', onSelect: () => void toggleFullScreen() },
            { kind: 'item', label: 'Customize UI…', onSelect: () => setCustomizeOpen(true) },
          ]} />
          <MenuButton label="Tools" entries={[
            { kind: 'item', label: commentsWaiting ? `Comments (${commentsWaiting})` : 'Comments', onSelect: () => showPanel('review') },
            { kind: 'item', label: 'Word count…', onSelect: () => setCountsOpen(true) },
            { kind: 'item', label: 'Statistics…', onSelect: () => setStatisticsOpen(true) },
            { kind: 'item', label: 'AI usage…', onSelect: () => setUsageOpen(true) },
            ...(canReadAloud() ? [{ kind: 'item' as const, label: reading ? 'Stop reading aloud' : 'Read aloud from here', onSelect: () => (reading ? stopReading() : startReading()), disabled: !reading && (!currentScene || outlineOpen) }] : []),
            { kind: 'separator' },
            { kind: 'item', label: 'Keyboard shortcuts…', onSelect: () => setShortcutsOpen(true) },
            ...(NATIVE ? [{ kind: 'item' as const, label: 'Show the welcome again', onSelect: () => setWelcome({ projectId:state.project.project_id,since: authorWorkspace.document.messages.length }) }] : []),
            { kind: 'item', label: 'Settings…', onSelect: () => openSettings(settingsView.section) },
          ]} />
        </nav>
        {!repo.durable && <span className="tag demo-tag" title="The browser preview doesn't save anything">Preview — not saved</span>}
        {structureLocked && <span className="tag" data-testid="structure-locked">applying change…</span>}
        <span className="spacer" />
        {recoveryRecords.length>0&&<button type="button" className="attention" onClick={()=>setRecoveryOpen(true)}>Recover unsaved writing ({recoveryRecords.length})</button>}
        {focusMode && <button type="button" className="quiet" onClick={() => setFocusMode(false)}>Leave focus{focusTimer.running ? ' ·' : ''}</button>}
        <button type="button" className="icon-button comments-button" aria-label={commentsWaiting ? `Comments: ${commentsWaiting} need attention` : 'Comments'} title="Comments: story issues and AI-sounding wording marked for your attention" onClick={() => showPanel('review')}>
          <svg width="15" height="15" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M2.5 3h11v8h-6l-3 2.5V11h-2z"/><path d="M5 6h6M5 8.5h4"/></svg>
          {commentsWaiting > 0 && <span className="tab-count">{commentsWaiting}</span>}
        </button>
        <button type="button" className="icon-button" aria-label="Settings" title="Settings: AI, writing, proofreading, appearance and this book" onClick={() => openSettings(settingsView.section)}>
          <svg width="15" height="15" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M2 4h6.5M12.5 4H14M2 8h1.5M7.5 8H14M2 12h7.5M13.5 12h.5"/><circle cx="10.5" cy="4" r="1.7"/><circle cx="5.5" cy="8" r="1.7"/><circle cx="11.5" cy="12" r="1.7"/></svg>
        </button>
        <button type="button" className="icon-button" aria-label="Toggle panel sidebar" title="Side panel"
          aria-pressed={!rightCollapsed} onClick={() => setRightCollapsed((v) => !v)}>⟐</button>
      </header>
      {documentationAutomation.error&&<div className="banner" role="status">Story notes stopped updating: {documentationAutomation.error} <button type="button" onClick={documentationAutomation.retry}>Retry maintenance</button></div>}
      {banner && (
        <div className="banner" role="status" aria-live="polite">
          {banner}
          <button type="button" className="link-button" onClick={() => setBanner(null)}>dismiss</button>
        </div>
      )}
      {(session?.recoveryError||authorWorkspace.recoveryError)&&<div className="banner" role="alert">{session?.recoveryError??authorWorkspace.recoveryError}</div>}
      {settingsOpen && <div className="overlay" onMouseDown={e => { if (e.target === e.currentTarget) setSettingsOpen(false); }}>
        <section ref={settingsCard} tabIndex={-1} className="overlay-card settings-dialog" role="dialog" aria-modal="true" aria-label="Settings" onKeyDown={e => { if (e.key === 'Escape' && !e.defaultPrevented) { e.preventDefault(); setSettingsOpen(false); } }}>
          <header className="overlay-header"><h2>Settings</h2><button type="button" onClick={() => setSettingsOpen(false)}>Done</button></header>
          <SettingsPanel chatModel={chatModel} ai={<><AiPanel native={NATIVE} setupApi={setupApi} settings={assistantSettings} providerLabels={providerLabels}
            liveRoutes={aiStatus?.routes ?? []} connected={!!connection} bookEnabled={bookAssistant === true}
            onBookEnabled={(on) => void setBookAssistant(on)}
            onSaved={(st) => void (async () => { try { await setupApi?.saveSettings(st); } catch { setAssistantFailed('Those AI settings could not be saved.'); return; } await assistantReady(st); })()}
            jobs={state.jobs} analysisLabel={provider.label} analysisIsMock={provider.isMock} onCancelJob={(jobId) => void queueRef.current?.cancel(jobId)} />{diagnosticApi&&<AiDiagnostics api={diagnosticApi}/>}</>}
            key={`${projectInstance}:${settingsView.key}`} onCustomize={() => setCustomizeOpen(true)} proofStore={bookProof} native={NATIVE} busy={busy || structureLocked} initial={settingsView.section}
            document={authorWorkspace.document} change={authorWorkspace.change}
            deletedScenes={deletedScenes} onRestoreScene={restoreDeleted}
            onImport={() => setManuscriptImportOpen(true)}
            backups={NATIVE ? { last: lastBackup, backUpNow: () => runAutoBackup(true), chooseFolder: async () => { const folder = await openDialog({ title: 'Folder for automatic backups', directory: true, multiple: false }); if (folder && !Array.isArray(folder)) setAppPrefs({ backupFolder: folder }); } } : undefined}
            onExportBook={() => setBookExportOpen(true)}
            onExportHtml={exportPrintable} onExportMarkdown={exportMarkdown} onExportJson={exportJson} onImportJson={importJson} onBackup={backup} />
        </section>
      </div>}
      {specialOpen && <SpecialCharacters onInsert={ch => liveEditor()?.chain().focus().insertContent(ch).run()} onClose={() => { setSpecialOpen(false); liveEditor()?.commands.focus(); }} />}
      {commentTarget && <CommentDialog quote={commentTarget.block_text.slice(commentTarget.from, commentTarget.to)} onClose={() => setCommentTarget(null)}
        onSave={(text, kind) => { const target = commentTarget; authorWorkspace.change(d => { addAuthorComment(d, target, text, kind); }); setCommentTarget(null); liveEditor()?.commands.focus(); }} />}
      {snapshotsOpen && <BookSnapshots state={state} document={authorWorkspace.document} change={authorWorkspace.change} busy={busy || structureLocked} onClose={() => setSnapshotsOpen(false)}
        onTake={name => new Promise<void>((resolve, reject) => {
          // Through the same guard as exports: unsaved typing is saved first, so the snapshot is of what you see.
          void guarded('taking a snapshot', async () => { try { const committed = await repo.refreshState(); authorWorkspace.change(d => { takeBookSnapshot(d, committed, name); }); resolve(); } catch (e) { reject(e); } }).then(ok => { if (!ok) reject(new Error('Save your current changes first, then take the snapshot.')); });
        })}
        readRevision={async (sceneId, revision) => (await repo.getSnapshot(sceneId, revision)).plain_text}
        onRestoreScene={(sceneId, revision) => new Promise<void>((resolve, reject) => {
          void guarded(`restoring a scene from a snapshot`, async () => { try { await repo.restoreSceneRevision(sceneId, revision, jobSpec()); await refresh(); setSessionEpoch(n => n + 1); setReloadToken(n => n + 1); resolve(); } catch (e) { reject(e); } }, true).then(ok => { if (!ok) reject(new Error('The scene could not be restored just now. Nothing was changed.')); });
        })} />}
      {editorChangesOpen && <EditorChanges state={state} busy={busy || structureLocked} onClose={() => setEditorChangesOpen(false)}
        onApply={(plan, accepted, keepComments) => new Promise<string>((resolve, reject) => {
          // One guarded operation: unsaved typing is saved first, a snapshot is
          // taken so the whole import can be compared or undone scene by scene,
          // then each scene is saved as an ordinary new revision.
          void guarded('applying your editor’s changes', async () => {
            try {
              const committed = await repo.refreshState();
              let applied = 0, skipped = 0, scenes = 0; const kept: Array<{ scene_id: string; block_id: string; text: string; note: string }> = [];
              if (accepted.hunks.size || accepted.inserts.size) authorWorkspace.change(d => { takeBookSnapshot(d, committed, `Before editor’s changes, ${new Date().toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })}`); });
              for (const part of plan.scenes) {
                const scene = committed.scenes.find(x => x.scene_id === part.scene_id && !x.deleted), source = scene?.head_json ? JSON.parse(scene.head_json) as TiptapNode : null;
                if (!scene || !source) { skipped += part.changes.length; continue; }
                const out = applyEditorChanges(source, part.changes, accepted);
                skipped += out.skipped;
                if (out.applied) { await repo.saveScene(scene.scene_id, scene.revision, JSON.stringify(out.doc), plainTextOf(out.doc), jobSpec()); applied += out.applied; scenes++; }
                if (keepComments) for (const c of part.changes) if ((c.kind === 'edit' || c.kind === 'note') && c.comments.length) {
                  const block = blocksFromDoc(out.doc).find(b => b.uid === c.block_id);
                  if (block?.text) kept.push({ scene_id: scene.scene_id, block_id: block.uid, text: block.text, note: c.comments.join(' ') });
                }
              }
              if (kept.length) authorWorkspace.change(d => { for (const k of kept) addAuthorComment(d, { scene_id: k.scene_id, block_id: k.block_id, block_text: k.text, from: 0, to: Math.min(k.text.length, 40) }, `Editor: ${k.note}`, 'comment'); });
              await refresh(); setSessionEpoch(n => n + 1); setReloadToken(n => n + 1);
              resolve(`${applied} ${applied === 1 ? 'change' : 'changes'} applied in ${scenes} ${scenes === 1 ? 'scene' : 'scenes'}.${skipped ? ` ${skipped} could not be applied because the text had changed.` : ''}${kept.length ? ` ${kept.length} of the editor’s comments are now under Comments.` : ''}${applied ? ' A snapshot from just before is under Book → Snapshots.' : ''}`);
            } catch (e) { reject(e); }
          }, true).then(ok => { if (!ok) reject(new Error('Save your current changes first, then apply the editor’s changes.')); });
        })} />}
      {lorebooks && <Lorebooks native={NATIVE} folder={appPrefs.booksFolder} state={state} document={authorWorkspace.document} answer={lorebooks.answer}
        assistant={workspaceEnabled && !!connection} busy={busy || workspaceWorking || authorWorkspace.sourceBusy}
        onAttach={attachLorebook} onUpdate={replaceLorebook} onDetach={id => commitReference({ kind: 'exclude', document_id: id })}
        onAsk={topic => { setLorebooks(null); setChatNotice(null); showPanel('assistant'); void runBookConversation(lorebookRequest(topic)).catch(e => setChatNotice(e instanceof Error ? e.message : 'That request did not complete.')); }}
        onClose={() => setLorebooks(null)} />}
      {welcome?.projectId===state.project.project_id && assistantMode.kind !== 'offline' && <Onboarding key={welcome.projectId} bookName={state.project.name} mode={assistantMode}
        references={activeReferences(authorWorkspace.document).map(r=>({id:referenceDocumentId(r),name:r.name,units:r.text.length,conversions:r.conversions}))}
        diagnostics={diagnosticApi?<AiDiagnostics api={diagnosticApi}/>:null}
        onAddReference={addReference} onRemoveReference={id=>commitReference({kind:'exclude',document_id:id})} onPrepareReferences={prepareWelcomeDocuments}
        setup={setupApi ? <AssistantSetup api={setupApi} compact onReady={s => void assistantReady(s)} /> : null}
        messages={authorWorkspace.document.messages.slice(welcome.since).map(m => ({ id: m.id, role: m.role, text: m.text,delivery:m.delivery,error:m.error,removed:m.removed }))}
        context={chatContextControl} onRetry={retryChatMessage} {...chatActions}
        working={workspaceWorking && workspaceModeRef.current !== 'documentation'} notice={chatNotice} activity={conversationProgress} reasoning={reasoningTrace}
        onEnable={() => void setBookAssistant(true)} onSend={text => chatSend(text)} onCancel={() => workspaceAbort.current?.abort()}
        onClose={() => { setWelcome(current=>current?.projectId===welcome.projectId?null:current);if(stateRef.current?.project.project_id===welcome.projectId)showPanel('assistant'); }} />}
      {usageOpen && <AiUsage prices={appPrefs.aiPrices} onPrices={next => setAppPrefs({ aiPrices: next })} onClose={() => setUsageOpen(false)} />}
      {statisticsOpen && <Statistics state={state} currentSceneId={currentSceneId} onClose={() => setStatisticsOpen(false)}
        onOpenPassage={(sceneId, focus) => { setOutlineOpen(false); void workspaceRef.current.flush().then(ok => { if (ok) openSceneForEditing(sceneId, focus); }); }} />}
      {countsOpen && <WordCountDialog counts={wordCounts()} onClose={() => setCountsOpen(false)} />}
      {shortcutsOpen && <KeyboardShortcuts onClose={() => setShortcutsOpen(false)} />}
      {customizeOpen && <CustomizeUi
        lineSpacing={authorWorkspace.document.preferences.line_spacing === 'spacious' ? 'spacious' : 'comfortable'}
        onLineSpacing={next => authorWorkspace.change(d => { d.preferences.line_spacing = next; })}
        showChapters={!leftCollapsed} onShowChapters={on => setLeftCollapsed(!on)}
        showSidePanel={!rightCollapsed} onShowSidePanel={on => setRightCollapsed(!on)}
        focusMode={focusMode} onFocusMode={setFocusMode}
        onClose={() => setCustomizeOpen(false)} />}
      {recoveryOpen&&<RecoveryCenter state={state} records={recoveryRecords} native={NATIVE} onClose={()=>setRecoveryOpen(false)} onRestore={restoreRecovery} onDiscard={discardRecovery}/>}
      <main className="app-body">
        <aside className="sidebar" hidden={leftCollapsed}>
          <SceneTree
            chapters={state.chapters}
            scenes={state.scenes}
            currentSceneId={currentSceneId}
            labels={Object.fromEntries(authorWorkspace.document.scene_notes.filter(n => n.label).map(n => [n.scene_id, n.label!]))}
            disabled={structureLocked}
            onSelectScene={selectScene}
            onAddChapter={addChapter}
            onRenameChapter={renameChapter}
            onDeleteChapter={deleteChapter}
            onMoveChapter={moveChapter}
            onReorderChapters={reorderChapters}
            onPlaceScene={placeScene}
            onAddScene={addScene}
            onRenameScene={renameScene}
            onDeleteScene={deleteScene}
            onMoveScene={moveSceneWithin}
            onSplitScene={splitScene}
            onMergeSceneUp={mergeSceneUp}
            canSplitMerge={currentScene !== null && !structureLocked}
          />
          <div className="search">
            <h3>Search</h3>
            <form onSubmit={(e) => { e.preventDefault(); void runSearch(); }}>
              <input
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="full-text search"
                aria-label="Search manuscript"
              />
              <button type="submit">Search</button>
            </form>
            <ul className="search-results">
              {searchResults.map((hit) => (
                <li key={hit.scene_id}>
                  <button
                    type="button"
                    className="link-button"
                    onClick={() => setPreview({ kind: 'snippet', sceneId: hit.scene_id, snippet: hit.snippet })}
                  >
                    {state.scenes.find((x) => x.scene_id === hit.scene_id)?.title ?? hit.scene_id}: …{hit.snippet}…
                  </button>
                </li>
              ))}
            </ul>
          </div>
        </aside>

        <section className="editor-column">
          {outlineOpen ? (
            <Outline state={state} document={authorWorkspace.document} change={authorWorkspace.change} currentSceneId={currentSceneId} disabled={structureLocked || busy}
              onOpenScene={id => { setOutlineOpen(false); selectScene(id); }} onPlaceScene={placeScene} onClose={() => setOutlineOpen(false)} />
          ) : currentScene ? (
            <>
              <div className="scene-header">
                <input
                  className="scene-title"
                  disabled={structureLocked||chapterWorking}
                  value={currentScene.title}
                  aria-label="Scene title"
                  onChange={(e) => { void repo.renameScene(currentScene.scene_id, e.target.value).then(() => void refresh()); }}
                />
                <RevisionMenu repo={repo} scene={currentScene} onRestore={restoreRevision} />
                {returnBookmark && returnBookmark.sceneId !== currentScene.scene_id && (
                  <button
                    type="button"
                    className="return-bookmark"
                    onClick={returnToBookmark}
                    title={`Back to ${returnBookmark.sceneTitle}`}
                  >
                    ↩ Return to {returnBookmark.sceneTitle}
                  </button>
                )}
              </div>
              <SceneEditor
                onStartChapter={previewChapter}
                onSceneBreak={splitScene}
                recognizeChapterHeadings={authorWorkspace.document.preferences.recognize_chapter_headings!==false}
                pauseHelp={authorWorkspace.document.preferences.pause_help===true}
                onSceneHelp={openSceneHelp}
                otherSceneWords={state.scenes.reduce((n, s) => s.deleted || s.scene_id === currentScene.scene_id ? n : n + wordCount(s.plain_text ?? ''), 0)}
                onDiscuss={discussSelection} onValidate={validateSelection}
                proofreading={proofreadingInput} onAiDecision={decideFinding} onEditorialDecision={decideEditorial}
                onAcceptAi={(runId,issueId)=>{const run=workspaceRef.current.document.mechanics_runs.find(r=>r.id===runId);return !!run&&acceptMechanics(run,[issueId]);}}
                revisionProvider={revisionProvider}
                key={`${projectInstance}:${currentScene.scene_id}`}
                sessionKey={`${projectEpoch.current}:${currentScene.scene_id}:${sessionEpoch}`}
                initialHeadJson={currentScene.head_json}
                reloadToken={reloadToken}
                editable={!structureLocked && !readOnly}
                readOnly={readOnly} onLeaveReadOnly={() => setReadOnly(false)}
                comments={(authorWorkspace.document.documentation.author_comments ?? []).filter(c => c.scene_id === currentScene.scene_id && c.status === 'open')} onComment={beginComment}
                typewriter={appPrefs.typewriter} focusText={appPrefs.focusText}
                storyNames={appPrefs.linkNames ? linkedNames : NO_NAMES} onOpenStoryName={openStoryName} onSynonyms={askForSynonyms}
                saveState={session?.state ?? 'clean'}
                pendingFocus={pendingFocus}
                onDocChanged={(doc) => {
                  sessionRef.current?.updateDraft({ headJson: JSON.stringify(doc), plainText: plainTextOf(doc) });
                }}
                // null on unmount/destroy; re-registered on recreation (StrictMode)
                onReady={(editor) => { editorRef.current = editor; }}
              />
              <ChapterBoundaryHistory items={chapterOperations} busy={structureLocked||chapterWorking} onUndo={undoChapter} onOriginal={readBoundaryOriginal} onRefresh={()=>void loadChapterHistory()} error={chapterHistoryError}/>
              <span data-testid="save-error-text" hidden>{session?.lastError ?? ''}</span>
              {session?.state === 'error' && (
                <div className="save-failure-bar" role="alert">
                  <strong>Save failed.</strong> {session.lastError}
                  <button type="button" onClick={() => void retrySaveAndContinue()}>Retry save{pendingTransition.current ? ' & continue' : ''}</button>
                  {pendingTransition.current && (
                    <button type="button" onClick={() => void discardDraftAndContinue()}>Discard changes & continue</button>
                  )}
                  <button type="button" onClick={() => emergencyExport()}>Emergency text export</button>
                  <span className="muted">Your text stays in the editor; it is NOT saved.</span>
                </div>
              )}
            </>
          ) : (
            <p className="muted editor-empty">Create or select a scene to start writing.</p>
          )}
          {reading && <div className="read-bar" role="group" aria-label="Reading aloud">
            <span role="status">{reading.paused ? 'Paused' : 'Reading aloud'}</span>
            <button type="button" onClick={() => { if (reading.paused) reader.current?.resume(); else reader.current?.pause(); setReading({ paused: !reading.paused }); }}>{reading.paused ? 'Resume' : 'Pause'}</button>
            <select aria-label="Reading speed" value={String(appPrefs.readRate)} onChange={e => { readOptions.current.rate = Number(e.target.value); setAppPrefs({ readRate: Number(e.target.value) }); }} title="Takes effect from the next paragraph">{RATES.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select>
            <button type="button" onClick={stopReading}>Stop</button>
          </div>}
        </section>

        {rightCollapsed && !focusMode && <nav className="panel-rail" aria-label="Side panel">
          {PANEL_TABS.map(([t, label]) => <button key={t} type="button" title={label} onClick={() => showPanel(t)}><span>{label}</span></button>)}
        </nav>}
        <aside className="right-panel" hidden={rightCollapsed} style={{ ['--panel-w' as string]: `${appPrefs.panelWidth}px` }}>
          <div className="panel-resizer" role="separator" aria-orientation="vertical" aria-label="Resize side panel"
            onPointerDown={e => {
              const startX = e.clientX, start = appPrefs.panelWidth, el = e.currentTarget; el.classList.add('active'); el.setPointerCapture(e.pointerId);
              const move = (ev: PointerEvent) => setAppPrefs({ panelWidth: Math.round(Math.max(320, Math.min(window.innerWidth * 0.7, start + startX - ev.clientX))) });
              const up = () => { el.classList.remove('active'); el.removeEventListener('pointermove', move); el.removeEventListener('pointerup', up); };
              el.addEventListener('pointermove', move); el.addEventListener('pointerup', up);
            }} />
          <div className="tabs" role="tablist">
            {PANEL_TABS.map(([t, label]) => (
              <button key={t} role="tab" aria-selected={tab === t} className={tab === t ? 'active' : ''} onClick={() => setTab(t)}>{label}{panelCounts[t] > 0 && <span className="tab-count" aria-label={t === 'review' ? `${panelCounts[t]} need attention` : `${panelCounts[t]} suggestions`}>{panelCounts[t]}</span>}</button>
            ))}
          </div>
          {(tab === 'story' || tab === 'review') && <StoryWorkspace key={`${projectInstance}:${tab}:${notesView.key}`} area={tab}
            proofPreferences={bookProof.envelope.preferences} wordingEnabled={appPrefs.unusual && isEnglish(appPrefs.dialect)}
            onAllowWording={async text => { await bookProof.change({ kind: 'perception', text, enabled: true }); }}
            onOpenPassage={(sceneId, focus) => { void workspaceRef.current.flush().then(ok => { if (ok) openSceneForEditing(sceneId, focus); }); }}
            people={
            <Lorebook projectId={state.project.project_id} document={authorWorkspace.document} onIndicate={indicateDocumentation} focusName={recordFocus ?? undefined}
              change={authorWorkspace.change}
              onCorrectFact={async (factId, value, note) => { await repo.correctFactValue(factId, value, note); await refresh(); }}
              onFactReview={async (factId, status) => { await repo.setFactReview(factId, status); await refresh(); }}
              preferredNames={Object.fromEntries(authorWorkspace.document.entity_profiles.filter(p=>recordContextIsCurrent(authorWorkspace.document,p)).map(p=>[p.entity_id,p.preferred_name]))}
              sceneTitles={Object.fromEntries(state.scenes.map(sc=>[sc.scene_id,sc.title]))}
              entities={state.entities}
              facts={state.facts}
              supports={state.supports}
              summaries={state.summaries}
              onOpenSupport={(support) => {
                // MP04: read-only inspection of ONE support — reconstructed
                // from immutable support data, never from UI-manufactured
                // offsets. Opening for editing stays a separate guarded action.
                setPreview({ kind: 'support', support });
              }}
              onReread={currentScene && currentScene.revision > 0 ? () => void guarded('re-reading this scene', async () => {
                // C06: analysis of an UNCHANGED committed revision, without
                // manufacturing an edit. Author decisions and historical
                // provenance are preserved; the fresh run re-verifies.
                const selected = providerRef.current;
                const snapshot = (await repo.refreshState()).scenes.find(x => x.scene_id === currentScene.scene_id && !x.deleted);
                if (!snapshot) return;
                if (!selected.isMock && !allowsAnalysis(authorizationRef.current, projectEpoch.current, selected.id,
                  {scene_id:snapshot.scene_id,input_revision:snapshot.revision,provider_id:selected.id})) {
                  setTab('assistant'); setBanner('Turn the assistant on for this book to read this scene. Nothing was sent.'); return;
                }
                await repo.requestReanalysis(snapshot.scene_id, selected.isMock ? jobSpec() : {
                  job_id:crypto.randomUUID(),task:EXTRACTION_TASK,provider_id:selected.id,
                  prompt_version:selected.promptVersion!,schema_version:selected.schemaVersion!,order_sensitive:false});
                await refresh();
              }) : undefined}
            />
            } state={state} store={authorWorkspace} currentSceneId={currentSceneId}
            repo={repo} instance={projectInstance} tools={writingTools} connected={!!connection} focusTimer={focusTimer} onApplyMechanics={acceptMechanics}
            initialTab={notesView.tab} initialReview={notesView.review} remote={workspaceEnabled} working={workspaceWorking&&workspaceModeRef.current!=='documentation'}
            onCancel={()=>workspaceAbort.current?.abort()} onConfigure={()=>void configureWorkspace()}
            onReferenceAction={changeReference} onIndicate={indicateDocumentation} onRequest={requestEditorial} onExport={text=>void exportWorkspaceNotes(text)}
            onOpenSource={anchor=>setPreview({kind:'anchor',anchor})}
            onOpenScene={(sceneId)=>{void workspaceRef.current.flush().then(ok=>{if(ok)openSceneForEditing(sceneId,null);});}} />}
          {tab === 'assistant' && (
            <AssistantPanel key={projectInstance??'no-project'}
              repo={repo} instance={projectInstance} focusSceneId={currentSceneId}
              rechecks={!notesLive ? null : documentationAutomation.paused ? { paused: true, toggle: documentationAutomation.resume } : documentationAutomation.progress ? { paused: false, toggle: documentationAutomation.pause } : null}
              state={state} onSource={source=>{if(source.kind==='manuscript')setPreview({kind:'anchor',anchor:source.anchor});else if(source.kind==='reference')setChatReferenceSource(source);}} onReferenceAction={reviewSourceAction}
              mode={assistantMode}
              setupApi={setupApi}
              document={authorWorkspace.document}
              change={authorWorkspace.change}
              working={workspaceWorking&&workspaceModeRef.current!=='documentation'}
              reasoning={reasoningTrace}
              activity={conversationProgress ?? assistantFailed ?? documentationAutomation.error ?? (documentationAutomation.busy?'Maintaining notes and rechecking affected scenes…':notesLive?documentationAutomation.progress:null) ?? (() => {
                const reading = state.jobs.filter(j => !provider.isMock && j.provider_id === provider.id && (j.state === 'queued' || j.state === 'running')).length;
                return reading ? `Reading ${reading} scene${reading === 1 ? '' : 's'}…` : writingTools.busy ? 'Updating chapter notes…' : null;
              })()}
              currentSceneTitle={currentScene?.title ?? null}
              currentSceneHasText={!!currentScene && currentScene.revision > 0 && !!currentScene.plain_text?.trim()}
              unreadScenes={unreadSceneIds(state, provider).length}
              onOpenAi={() => openSettings('ai')}
              indication={chatIndication} onAddReference={addReference} onSaveLorebook={text => setLorebooks({ answer: text })}
              quote={chatQuote} onClearQuote={() => setChatQuote(null)} notice={chatNotice}
              onEnable={() => void setBookAssistant(true)}
              onDecline={() => void setBookAssistant(false)}
              onSend={chatSend} context={chatContextControl} onRetry={retryChatMessage} {...chatActions}
              onSceneHelp={chatSceneHelp}
              onReviewChapter={chatReviewChapter}
              onReadManuscript={chatReadManuscript}
              onCancel={() => workspaceAbort.current?.abort()}
              onAddManuscriptFile={(file) => { setImportFile(file); setManuscriptImportOpen(true); }}
            />
          )}
        </aside>
      </main>
      {chapterOriginal&&<ChapterBoundarySnapshot snapshot={chapterOriginal} onClose={()=>setChapterOriginal(null)}/>}
      {chapterIntent&&<ChapterBoundaryDialog error={chapterError} intent={chapterIntent} busy={structureLocked||chapterWorking} onConfirm={()=>void acceptChapter()} onClose={()=>{setChapterIntent(null);chapterIntentOrigin.current=null;pendingTransition.current=null;}}/>}
      {bookExportOpen&&<BookExport title={state.project.name} publication={authorWorkspace.document.documentation.publication} onExport={exportBook} onClose={()=>setBookExportOpen(false)}/>}
      {manuscriptImportOpen && <ManuscriptImport initialFile={importFile} onAppend={appendImportedManuscript} onClose={()=>{setManuscriptImportOpen(false);setImportFile(null);}}/>}
      {preview && (
        <SourcePreview
          request={preview}
          repo={repo}
          scenes={state.scenes}
          onClose={() => setPreview(null)}
          onOpenForEditing={(sceneId,focus)=>{void workspaceRef.current.flush().then(ok=>{if(ok)openSceneForEditing(sceneId,focus);});}}
        />
      )}
      {chatReferenceSource&&<ReferencePreview source={chatReferenceSource} w={authorWorkspace.document} onClose={()=>setChatReferenceSource(null)}/>}
      <PromptHost />
    </div>
  );
}

function RevisionMenu({ repo, scene, onRestore }: { repo: Repository; scene: Scene; onRestore: (sceneId: string, revision: number) => void }) {
  const [open, setOpen] = useState(false);
  const [revisions, setRevisions] = useState<number[]>([]);
  const [error, setError] = useState<string | null>(null);
  const load = async () => {
    const next = !open;
    setOpen(next);
    setError(null);
    if (next && scene.revision > 0) {
      const list: number[] = [];
      for (let r = scene.revision; r >= 1; r--) {
        try { await repo.getSnapshot(scene.scene_id, r); list.push(r); } catch { break; }
      }
      setRevisions(list);
    }
  };
  return (
    <div className="revision-menu">
      <button type="button" onClick={() => void load()} aria-expanded={open}>History</button>
      {open && (
        <ul>
          {revisions.map((r) => (
            <li key={r}>
              <button type="button" onClick={() => onRestore(scene.scene_id, r)}>
                Restore r{r} as new revision
              </button>
            </li>
          ))}
          {revisions.length === 0 && <li className="muted">No committed revisions yet.</li>}
          {error && <li className="error-text">{error}</li>}
        </ul>
      )}
    </div>
  );
}

function chapterOrder(s: ProjectState, scene: Scene): number {
  return s.chapters.find((c) => c.chapter_id === scene.chapter_id)?.order_index ?? 0;
}

function buildMarkdown(state: ProjectState | null): string {
  if (!state) return '';
  const chapters = state.chapters.filter((c) => !c.deleted).sort((a, b) => a.order_index - b.order_index);
  const parts: string[] = [`# ${state.project.name}`, ''];
  for (const chapter of chapters) {
    parts.push(`## ${chapter.title}`, '');
    const scenes = state.scenes.filter((x) => x.chapter_id === chapter.chapter_id && !x.deleted)
      .sort((a, b) => a.order_index - b.order_index);
    for (const scene of scenes) {
      parts.push(`### ${scene.title}`, '', scene.plain_text ?? '', '');
    }
  }
  return parts.join('\n');
}
