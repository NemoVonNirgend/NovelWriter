import type { ChapterBoundaryRequest, UndoChapterBoundaryRequest, ChapterBoundaryOutcome, ChapterOperationSummary } from '../domain/chapterBoundary';
import type { ChapterToolCommand, ChapterToolResult } from '../domain/chapterTools';
import type { ProofPreferences, ProofPreferenceEnvelope } from '../domain/proofPreferences';
import type { MaintenanceStatus, MaintenancePlanPage, MaintenanceClaim, MaintenanceControl } from '../domain/maintenance';
import type { SourceSearchRequest, SourceSearchResult, PassageReadRequest, PassageReadResult } from '../domain/sourceRetrieval';
import type { ReferenceAction } from '../domain/referenceLibrary';
import type { ActivityPage, ActivityCursor, FocusInterval, FocusPage } from '../domain/progress';
import type { RecoveryDraft } from '../domain/recovery';
import type { ManuscriptPlan } from '../domain/manuscriptTransfer';
import type { AuthorWorkspace, WorkspaceEnvelope } from '../domain/workspace';
// Repository boundary: UI and services speak this interface only. The native
// adapter is durable (SQLite via the Tauri bridge); the memory adapter backs
// browser-mode development and must present itself as non-durable.

import type { AnalysisJob, Chapter, EnrichedExtraction, FtsHit, ImportOutcome, JobSpec, Project, ProjectState, SaveOutcome, Scene, SceneSnapshot } from '../domain/types';

export interface Repository {
  readonly transport: 'native' | 'memory';
  /** False for the browser mock: real writing must use durable storage. */
  readonly durable: boolean;

  createProject(path: string, projectId: string, name: string): Promise<Project>;
  openProject(path: string): Promise<ProjectState & { recovered_jobs: number }>;
  closeProject(): Promise<void>;
  refreshState(): Promise<ProjectState>;
  listWritingActivity(since:number, until:number, cursor?:ActivityCursor|null):Promise<ActivityPage>;
  recordFocusInterval(interval:FocusInterval):Promise<void>;
  listFocusIntervals(since:number, until:number):Promise<FocusPage>;
  writeRecoveryDraft(draft:RecoveryDraft):Promise<void>;
  listRecoveryDrafts():Promise<RecoveryDraft[]>;
  saveProofPreferences(expectedRevision:number, preferences:ProofPreferences):Promise<ProofPreferenceEnvelope>;
  saveWorkspace(expectedRevision:number, document:AuthorWorkspace):Promise<WorkspaceEnvelope>;
  changeReference(expectedRevision:number, action:ReferenceAction):Promise<WorkspaceEnvelope>;
  appendManuscript(plan:ManuscriptPlan, expectedStructureRevision:number):Promise<string>;
  /** Repository-owned durable propagation. None of these operations edits prose. */
  maintenanceStatus():Promise<MaintenanceStatus>;
  planMaintenance(page:MaintenancePlanPage):Promise<void>;
  claimMaintenance():Promise<MaintenanceClaim|null>;
  controlMaintenance(control:MaintenanceControl):Promise<void>;
  finishMaintenance(claim:MaintenanceClaim, expectedRevision:number, document:AuthorWorkspace):Promise<WorkspaceEnvelope>;


  /** Explicit author structural action, never an analysis/tool operation. */
  startChapterAtHeading(request:ChapterBoundaryRequest):Promise<ChapterBoundaryOutcome>;
  undoChapterBoundary(request:UndoChapterBoundaryRequest):Promise<ChapterBoundaryOutcome>;
  listChapterOperations():Promise<ChapterOperationSummary[]>;

  createChapter(chapterId: string, title: string): Promise<Chapter>;
  /** Change the book's title. The file keeps its name. */
  renameProject(name: string): Promise<Project>;
  renameChapter(chapterId: string, title: string): Promise<void>;
  deleteChapter(chapterId: string): Promise<void>;
  createScene(sceneId: string, chapterId: string, title: string): Promise<Scene>;
  renameScene(sceneId: string, title: string): Promise<void>;
  deleteScene(sceneId: string): Promise<void>;
  moveScene(sceneId: string, toChapterId: string, toIndex: number, expectedStructureRevision: number): Promise<number>;
  reorderChapters(orderedIds: string[], expectedStructureRevision: number): Promise<number>;

  saveScene(sceneId: string, expectedRevision: number, headJson: string, plainText: string, job: JobSpec): Promise<SaveOutcome>;
  restoreSceneRevision(sceneId: string, revision: number, job: JobSpec): Promise<SaveOutcome>;
  getSnapshot(sceneId: string, revision: number): Promise<SceneSnapshot>;

  /** Atomic structural operations (C02): source + tail/merge target commit in
   *  ONE transaction together with ordering, snapshots, invalidation, jobs,
   *  and a structure-revision bump. */
  splitScene(params: {
    sceneId: string;
    expectedRevision: number;
    expectedStructureRevision: number;
    headDocJson: string;   // truncated source (validated + hashed natively)
    tailDocJson: string;   // new tail scene content
    tailSceneId: string;
    tailTitle: string;
    job: JobSpec;
  }): Promise<{ source_revision: number; tail_scene_id: string; structure_revision: number }>;
  mergeSceneUp(params: {
    sourceSceneId: string;          // scene merged away (tombstoned)
    targetSceneId: string;          // scene receiving the merged content
    expectedStructureRevision: number;
    /** SA02: the merge must refuse when the SOURCE scene moved on — merging
     *  older source prose would silently drop newer writing. */
    expectedSourceRevision: number;
    expectedTargetRevision: number;
    mergedDocJson: string;          // target content + source content
    job: JobSpec;
  }): Promise<{ target_revision: number; structure_revision: number }>;
  /** Undo path for structural deletion: un-tombstone a scene (and its chapter
   *  if that was tombstoned with it). Evidence stays stale until reanalysis. */
  restoreDeletedScene(sceneId: string): Promise<void>;

  /** Local-only, version-checked source retrieval. Snippets are not evidence. */
  searchSources(request:SourceSearchRequest):Promise<SourceSearchResult>;
  readSourcePassages(request:PassageReadRequest):Promise<PassageReadResult>;
  chapterTool(request:ChapterToolCommand):Promise<ChapterToolResult>;
  searchFts(query: string): Promise<FtsHit[]>;
  listJobs(): Promise<AnalysisJob[]>;
  claimJob(jobId: string): Promise<AnalysisJob>;
  completeJob(jobId: string, result: EnrichedExtraction, attemptToken?: string): Promise<'applied' | 'obsolete'>;
  failJob(jobId: string, error: string, attemptToken?: string, retryable?: boolean): Promise<void>;
  /** C06: a provider refusal is terminal and distinct from failure. */
  declineJob(jobId: string, reason: string, attemptToken?: string): Promise<void>;
  cancelJob(jobId: string, attemptToken?: string): Promise<void>;
  /** MP03: a SESSION-BOUND view whose native dispatches carry the epoch
   *  captured NOW — deferred work keeps its ORIGINAL project identity even
   *  after another project opens (L02). */
  forSession(): Repository;
  /** C06: deliberate reanalysis of an unchanged committed revision. */
  requestReanalysis(sceneId: string, job: JobSpec): Promise<AnalysisJob>;
  /** C05/C06: explicit author decision about a fact's standing. */
  setFactReview(factId: string, reviewStatus: 'provisional' | 'confirmed' | 'disputed' | 'superseded'): Promise<void>;
  /** MP04: the author's corrected claim value (null reverses the correction). */
  correctFactValue(factId: string, authorValue: string | null, authorNote: string | null): Promise<void>;
  /** MP04/M03: merge into a target entity, or keep separate (null). */
  resolveEntityCandidate(entityId: string, mergeInto: string | null, undo?: boolean): Promise<void>;

  exportProject(): Promise<unknown>;
  importProject(bundle: unknown, newPath: string): Promise<ImportOutcome>;
  backupProject(dest: string): Promise<string>;
  checkIntegrity(): Promise<boolean>;
}

export type RepoErrorKind = 'stale_write' | 'stale_structure' | 'not_found' | 'conflict' | 'validation' | 'storage';

export class RepoError extends Error {
  readonly kind: RepoErrorKind;
  constructor(message: string, kind: RepoErrorKind) {
    super(message);
    this.name = 'RepoError';
    this.kind = kind;
  }
}

export function classifyRepoError(message: string): RepoError['kind'] {
  if (message.startsWith('stale write')) return 'stale_write';
  if (message.startsWith('stale structure')) return 'stale_structure';
  if (message.startsWith('not found')) return 'not_found';
  if (message.startsWith('conflict')) return 'conflict';
  if (message.startsWith('validation')) return 'validation';
  return 'storage';
}

export function newId(): string {
  return globalThis.crypto?.randomUUID?.() ?? `id-${Math.random().toString(36).slice(2)}${Date.now().toString(36)}`;
}

// The deterministic fault seam now lives in faultSeam.ts (SA00).
export { createFaultSeam } from './faultSeam';
export type { FaultSeam, FaultSeamHandle, SeamEvent, SeamEventKind } from './faultSeam';
