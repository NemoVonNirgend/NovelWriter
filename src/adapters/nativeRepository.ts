import type { ChapterOperationSummary, ChapterBoundaryOutcome } from '../domain/chapterBoundary';
import type { ChapterToolResult } from '../domain/chapterTools';
import type { ProofPreferenceEnvelope } from '../domain/proofPreferences';
import type { MaintenanceStatus, MaintenanceClaim } from '../domain/maintenance';
import type { SourceSearchResult, PassageReadResult } from '../domain/sourceRetrieval';
import type { ActivityPage, FocusPage } from '../domain/progress';
import type { RecoveryDraft } from '../domain/recovery';
import type { WorkspaceEnvelope } from '../domain/workspace';
// Native repository: thin wrappers over the narrow Tauri command bridge.
// Every mutation stays a single atomic native operation; no SQL crosses here.
//
// SC01 bridge fencing: open/create return a session epoch; EVERY project-scoped
// command below stamps it into the invoke arguments SYNCHRONOUSLY at dispatch
// time. A request dispatched before a close/reopen therefore carries the OLD
// epoch and is rejected by the bridge when it lands — never executed against
// whichever project happens to be open now (App-level epoch fencing decides
// whether to call; this is the defense-in-depth at the boundary).

import { invoke } from '@tauri-apps/api/core';
import type { AnalysisJob, Chapter, DerivedEntity, DerivedFact, EnrichedExtraction, EvidenceAnchor, FactSupport, ImportOutcome, JobSpec, Project, ProjectState, Quote, SaveOutcome, Scene, SceneSummary, SceneSnapshot } from '../domain/types';
import type { Repository } from './repository';

interface NativeState {
  proofreading?:ProofPreferenceEnvelope;
  workspace?: WorkspaceEnvelope;
  project: Project;
  chapters: Chapter[];
  scenes: Scene[];
  jobs: AnalysisJob[];
  entities: DerivedEntity[];
  facts: DerivedFact[];
  supports: FactSupport[];
  summaries: SceneSummary[];
}

function reviveState(raw: NativeState): ProjectState {
  return {
    ...raw,
    entities: raw.entities.map((e) => ({ ...e, first_seen_anchor: (e.first_seen_anchor ?? null) as EvidenceAnchor | null })),
    summaries: raw.summaries.map((s) => ({ ...s, summary_evidence: (s.summary_evidence ?? []) as Quote[] })),
  };
}

/** Current open-project epoch (SC01). 0 = no session opened through this adapter. */
let sessionEpoch = 0;

/** For raw `invoke` call sites in App (e.g. export_project_to) that also need
 *  the epoch stamped: read at dispatch time, exactly like the methods below. */
export function currentSessionEpoch(): number {
  return sessionEpoch;
}

/** MP03 (L02): a SESSION-BOUND repository view. Every native dispatch from
 *  this view carries the epoch captured WHEN THE VIEW WAS CREATED — deferred
 *  work keeps its original project identity, so the bridge rejects it after a
 *  close/reopen even though the module-global epoch has moved on. */
function boundRepo(boundEpoch: number): Repository {
  const repo: Repository = {
    transport: 'native',
    durable: true,
    async createProject() { throw new Error('A bound analysis handle cannot replace a project'); },
    async openProject() { throw new Error('A bound analysis handle cannot replace a project'); },
    closeProject: () => invoke<void>('close_project', { sessionEpoch: boundEpoch }),
    async refreshState() {
      return reviveState(await invoke<NativeState>('refresh_state', { sessionEpoch: boundEpoch }));
    },
    listWritingActivity:(since,until,cursor=null)=>invoke<ActivityPage>('list_writing_activity',{sessionEpoch:boundEpoch,since,until,cursor}),
    recordFocusInterval:interval=>invoke<void>('record_focus_interval',{sessionEpoch:boundEpoch,interval}),
    listFocusIntervals:(since,until)=>invoke<FocusPage>('list_focus_intervals',{sessionEpoch:boundEpoch,since,until}),
    appendManuscript: (plan,expectedStructureRevision) => invoke<string>('append_manuscript',{sessionEpoch:boundEpoch,plan,expectedStructureRevision}),
    writeRecoveryDraft: draft => invoke<void>('write_recovery_draft',{sessionEpoch:boundEpoch,draft}),
    listRecoveryDrafts: () => invoke<RecoveryDraft[]>('list_recovery_drafts',{sessionEpoch:boundEpoch}),
    changeReference: (expectedRevision, action) => invoke<WorkspaceEnvelope>('change_reference',{sessionEpoch:boundEpoch,expectedRevision,action}),
    saveProofPreferences:(expectedRevision,preferences)=>invoke<ProofPreferenceEnvelope>('save_proof_preferences',{sessionEpoch:boundEpoch,expectedRevision,preferences}),
    saveWorkspace: (expectedRevision, document) => invoke<WorkspaceEnvelope>('save_workspace', {sessionEpoch:boundEpoch, expectedRevision, document}),
    createChapter: (chapterId, title) => invoke<Chapter>('create_chapter', { sessionEpoch: boundEpoch, chapterId, title }),
    renameProject: (name) => invoke<Project>('rename_project', { sessionEpoch: boundEpoch, name }),
    renameChapter: (chapterId, title) => invoke<void>('rename_chapter', { sessionEpoch: boundEpoch, chapterId, title }),
    deleteChapter: (chapterId) => invoke<void>('delete_chapter', { sessionEpoch: boundEpoch, chapterId }),
    createScene: (sceneId, chapterId, title) => invoke<Scene>('create_scene', { sessionEpoch: boundEpoch, sceneId, chapterId, title }),
    renameScene: (sceneId, title) => invoke<void>('rename_scene', { sessionEpoch: boundEpoch, sceneId, title }),
    deleteScene: (sceneId) => invoke<void>('delete_scene', { sessionEpoch: boundEpoch, sceneId }),
    moveScene: (sceneId, toChapterId, toIndex, expectedStructureRevision) => invoke<number>('move_scene', { sessionEpoch: boundEpoch, sceneId, toChapterId, toIndex, expectedStructureRevision }),
    reorderChapters: (orderedIds, expectedStructureRevision) => invoke<number>('reorder_chapters', { sessionEpoch: boundEpoch, orderedIds, expectedStructureRevision }),
    saveScene: (sceneId, expectedRevision, headJson, plainText, job) => invoke<SaveOutcome>('save_scene', { sessionEpoch: boundEpoch, sceneId, expectedRevision, headJson, plainText, job }),
    restoreSceneRevision: (sceneId, revision, job) => invoke<SaveOutcome>('restore_scene_revision', { sessionEpoch: boundEpoch, sceneId, revision, job }),
    getSnapshot: (sceneId, revision) => invoke<SceneSnapshot>('get_snapshot', { sessionEpoch: boundEpoch, sceneId, revision }),
    startChapterAtHeading: request => invoke<ChapterBoundaryOutcome>('start_chapter_at_heading',{sessionEpoch:boundEpoch,request}),
    undoChapterBoundary: request => invoke<ChapterBoundaryOutcome>('undo_chapter_boundary',{sessionEpoch:boundEpoch,request}),
    listChapterOperations: () => invoke<ChapterOperationSummary[]>('list_chapter_operations',{sessionEpoch:boundEpoch}),
    splitScene: (params) => invoke('split_scene', { sessionEpoch: boundEpoch, ...paramsToInvokeArgs(params) }),
    mergeSceneUp: (params) => invoke('merge_scene_up', { sessionEpoch: boundEpoch, ...mergeParamsToInvokeArgs(params) }),
    restoreDeletedScene: (sceneId) => invoke<void>('restore_deleted_scene', { sessionEpoch: boundEpoch, sceneId }),
    searchSources: request => invoke<SourceSearchResult>('search_sources',{sessionEpoch:boundEpoch,request}),
    readSourcePassages: request => invoke<PassageReadResult>('read_source_passages',{sessionEpoch:boundEpoch,request}),
    chapterTool: request => invoke<ChapterToolResult>('chapter_tool',{sessionEpoch:boundEpoch,request}),
    searchFts: (query) => invoke('search_fts', { sessionEpoch: boundEpoch, query }),
    listJobs: () => invoke<AnalysisJob[]>('list_jobs', { sessionEpoch: boundEpoch }),
    claimJob: (jobId) => invoke<AnalysisJob>('claim_job', { sessionEpoch: boundEpoch, jobId }),
    completeJob: (jobId, result, attemptToken) => invoke<'applied' | 'obsolete'>('complete_job', { sessionEpoch: boundEpoch, jobId, attemptToken, result }),
    failJob: (jobId, error, attemptToken, retryable = true) => invoke<void>('fail_job', { sessionEpoch: boundEpoch, jobId, attemptToken, error, retryable }),
    declineJob: (jobId, reason, attemptToken) => invoke<void>('decline_job', { sessionEpoch: boundEpoch, jobId, attemptToken, reason }),
    cancelJob: (jobId, attemptToken) => invoke<void>('cancel_job', { sessionEpoch: boundEpoch, jobId, attemptToken }),
    exportProject: () => invoke('export_project', { sessionEpoch: boundEpoch }),
    importProject: (bundle, newPath) => invoke<ImportOutcome>('import_project', { bundle, newPath }),
    backupProject: (dest) => invoke<string>('backup_project', { sessionEpoch: boundEpoch, dest }),
    checkIntegrity: () => invoke<boolean>('check_integrity', { sessionEpoch: boundEpoch }),
    requestReanalysis: (sceneId, job) => invoke<AnalysisJob>('request_reanalysis', { sessionEpoch: boundEpoch, sceneId, job }),
    setFactReview: (factId, reviewStatus) => invoke<void>('set_fact_review', { sessionEpoch: boundEpoch, factId, reviewStatus }),
    correctFactValue: (factId, authorValue, authorNote) => invoke<void>('correct_fact_value', { sessionEpoch: boundEpoch, factId, authorValue, authorNote }),
    resolveEntityCandidate: (entityId, mergeInto, undo = false) => invoke<void>('resolve_entity_candidate', { sessionEpoch: boundEpoch, entityId, mergeInto, undo }),
    maintenanceStatus:()=>invoke<MaintenanceStatus>('maintenance_status',{sessionEpoch:boundEpoch}),
    planMaintenance:page=>invoke<void>('plan_maintenance',{sessionEpoch:boundEpoch,page}),
    claimMaintenance:()=>invoke<MaintenanceClaim|null>('claim_maintenance',{sessionEpoch:boundEpoch}),
    controlMaintenance:control=>invoke<void>('control_maintenance',{sessionEpoch:boundEpoch,control}),
    finishMaintenance:(claim,expectedRevision,document)=>invoke<WorkspaceEnvelope>('finish_maintenance',{sessionEpoch:boundEpoch,claim,expectedRevision,document}),
    forSession: () => repo,
  };
  return repo;
}

function paramsToInvokeArgs(params: Parameters<Repository['splitScene']>[0]) {
  return {
    sceneId: params.sceneId,
    expectedRevision: params.expectedRevision,
    expectedStructureRevision: params.expectedStructureRevision,
    headDocJson: params.headDocJson,
    tailDocJson: params.tailDocJson,
    tailSceneId: params.tailSceneId,
    tailTitle: params.tailTitle,
    job: params.job,
  };
}

function mergeParamsToInvokeArgs(params: Parameters<Repository['mergeSceneUp']>[0]) {
  return {
    sourceSceneId: params.sourceSceneId,
    targetSceneId: params.targetSceneId,
    expectedStructureRevision: params.expectedStructureRevision,
    expectedSourceRevision: params.expectedSourceRevision,
    expectedTargetRevision: params.expectedTargetRevision,
    mergedDocJson: params.mergedDocJson,
    job: params.job,
  };
}

export const nativeRepository: Repository = {
  transport: 'native',
  durable: true,

  async createProject(path, projectId, name) {
    const opened = await invoke<Project & { session_epoch: number }>('create_project', { path, projectId, name });
    sessionEpoch = opened.session_epoch;
    return opened;
  },
  async openProject(path) {
    const raw = await invoke<NativeState & { recovered_jobs: number; session_epoch: number }>('open_project', { path });
    sessionEpoch = raw.session_epoch;
    return { ...reviveState(raw), recovered_jobs: raw.recovered_jobs };
  },
  async closeProject() {
    const epoch = sessionEpoch;
    await invoke<void>('close_project', { sessionEpoch: epoch });
    if (sessionEpoch === epoch) sessionEpoch = 0;
  },
  async refreshState() {
    return reviveState(await invoke<NativeState>('refresh_state', { sessionEpoch }));
  },

  listWritingActivity(since,until,cursor=null){return invoke<ActivityPage>('list_writing_activity',{sessionEpoch,since,until,cursor});},
  recordFocusInterval(interval){return invoke<void>('record_focus_interval',{sessionEpoch,interval});},
  listFocusIntervals(since,until){return invoke<FocusPage>('list_focus_intervals',{sessionEpoch,since,until});},
  appendManuscript(plan,expectedStructureRevision) {return invoke<string>('append_manuscript',{sessionEpoch,plan,expectedStructureRevision});},
  writeRecoveryDraft(draft) { return invoke<void>('write_recovery_draft',{sessionEpoch,draft}); },
  listRecoveryDrafts() { return invoke<RecoveryDraft[]>('list_recovery_drafts',{sessionEpoch}); },
  changeReference(expectedRevision, action) { return invoke<WorkspaceEnvelope>('change_reference',{sessionEpoch,expectedRevision,action}); },
  saveProofPreferences(expectedRevision,preferences) {return boundRepo(sessionEpoch).saveProofPreferences(expectedRevision,preferences);},
  saveWorkspace(expectedRevision, document) { return invoke<WorkspaceEnvelope>('save_workspace', {sessionEpoch, expectedRevision, document}); },

  createChapter(chapterId, title) {
    return invoke<Chapter>('create_chapter', { sessionEpoch, chapterId, title });
  },
  renameProject(name) {
    return invoke<Project>('rename_project', { sessionEpoch, name });
  },
  renameChapter(chapterId, title) {
    return invoke<void>('rename_chapter', { sessionEpoch, chapterId, title });
  },
  deleteChapter(chapterId) {
    return invoke<void>('delete_chapter', { sessionEpoch, chapterId });
  },
  createScene(sceneId, chapterId, title) {
    return invoke<Scene>('create_scene', { sessionEpoch, sceneId, chapterId, title });
  },
  renameScene(sceneId, title) {
    return invoke<void>('rename_scene', { sessionEpoch, sceneId, title });
  },
  deleteScene(sceneId) {
    return invoke<void>('delete_scene', { sessionEpoch, sceneId });
  },
  moveScene(sceneId, toChapterId, toIndex, expectedStructureRevision) {
    return invoke<number>('move_scene', { sessionEpoch, sceneId, toChapterId, toIndex, expectedStructureRevision });
  },
  reorderChapters(orderedIds, expectedStructureRevision) {
    return invoke<number>('reorder_chapters', { sessionEpoch, orderedIds, expectedStructureRevision });
  },

  saveScene(sceneId, expectedRevision, headJson, plainText, job: JobSpec) {
    return invoke<SaveOutcome>('save_scene', { sessionEpoch, sceneId, expectedRevision, headJson, plainText, job });
  },
  restoreSceneRevision(sceneId, revision, job) {
    return invoke<SaveOutcome>('restore_scene_revision', { sessionEpoch, sceneId, revision, job });
  },
  getSnapshot(sceneId, revision) {
    return invoke<SceneSnapshot>('get_snapshot', { sessionEpoch, sceneId, revision });
  },
  startChapterAtHeading(request){return boundRepo(sessionEpoch).startChapterAtHeading(request);},
  undoChapterBoundary(request){return boundRepo(sessionEpoch).undoChapterBoundary(request);},
  listChapterOperations(){return boundRepo(sessionEpoch).listChapterOperations();},
  splitScene(params) {
    return invoke('split_scene', {
      sessionEpoch,
      sceneId: params.sceneId,
      expectedRevision: params.expectedRevision,
      expectedStructureRevision: params.expectedStructureRevision,
      headDocJson: params.headDocJson,
      tailDocJson: params.tailDocJson,
      tailSceneId: params.tailSceneId,
      tailTitle: params.tailTitle,
      job: params.job,
    });
  },
  mergeSceneUp(params) {
    return invoke('merge_scene_up', {
      sessionEpoch,
      sourceSceneId: params.sourceSceneId,
      targetSceneId: params.targetSceneId,
      expectedStructureRevision: params.expectedStructureRevision,
      expectedSourceRevision: params.expectedSourceRevision,
      expectedTargetRevision: params.expectedTargetRevision,
      mergedDocJson: params.mergedDocJson,
      job: params.job,
    });
  },
  restoreDeletedScene(sceneId) {
    return invoke<void>('restore_deleted_scene', { sessionEpoch, sceneId });
  },

  searchSources(request) {return invoke<SourceSearchResult>('search_sources',{sessionEpoch,request});},
  readSourcePassages(request) {return invoke<PassageReadResult>('read_source_passages',{sessionEpoch,request});},
  chapterTool(request) {return invoke<ChapterToolResult>('chapter_tool',{sessionEpoch,request});},
  searchFts(query) {
    return invoke('search_fts', { sessionEpoch, query });
  },
  listJobs() {
    return invoke<AnalysisJob[]>('list_jobs', { sessionEpoch });
  },
  claimJob(jobId) {
    return invoke<AnalysisJob>('claim_job', { sessionEpoch, jobId });
  },
  completeJob(jobId, result: EnrichedExtraction, attemptToken) {
    return invoke<'applied' | 'obsolete'>('complete_job', { sessionEpoch, jobId, attemptToken, result });
  },
  failJob(jobId, error, attemptToken, retryable = true) {
    return invoke<void>('fail_job', { sessionEpoch, jobId, attemptToken, error, retryable });
  },
  declineJob(jobId, reason, attemptToken) {
    return invoke<void>('decline_job', { sessionEpoch, jobId, attemptToken, reason });
  },
  requestReanalysis(sceneId, job) {
    return invoke<AnalysisJob>('request_reanalysis', { sessionEpoch, sceneId, job });
  },
  setFactReview(factId, reviewStatus) {
    return invoke<void>('set_fact_review', { sessionEpoch, factId, reviewStatus });
  },
  cancelJob(jobId, attemptToken) {
    return invoke<void>('cancel_job', { sessionEpoch, jobId, attemptToken });
  },

  exportProject() {
    return invoke('export_project', { sessionEpoch });
  },
  importProject(bundle, newPath) {
    // Import never touches the open project — no epoch to fence.
    // Native returns the flattened project + SC03.7 quarantine warnings.
    return invoke<ImportOutcome>('import_project', { bundle, newPath });
  },
  backupProject(dest) {
    return invoke<string>('backup_project', { sessionEpoch, dest });
  },
  checkIntegrity() {
    return invoke<boolean>('check_integrity', { sessionEpoch });
  },
  correctFactValue(factId, authorValue, authorNote) {
    return invoke<void>('correct_fact_value', { sessionEpoch, factId, authorValue, authorNote });
  },
  resolveEntityCandidate(entityId, mergeInto, undo = false) {
    return invoke<void>('resolve_entity_candidate', { sessionEpoch, entityId, mergeInto, undo });
  },
  maintenanceStatus:()=>invoke<MaintenanceStatus>('maintenance_status',{sessionEpoch}),
  planMaintenance:page=>invoke<void>('plan_maintenance',{sessionEpoch,page}),
  claimMaintenance:()=>invoke<MaintenanceClaim|null>('claim_maintenance',{sessionEpoch}),
  controlMaintenance:control=>invoke<void>('control_maintenance',{sessionEpoch,control}),
  finishMaintenance:(claim,expectedRevision,document)=>invoke<WorkspaceEnvelope>('finish_maintenance',{sessionEpoch,claim,expectedRevision,document}),
  forSession() {
    return boundRepo(sessionEpoch);
  },
};
