import { planChapterBoundary, assertUniqueBoundaryBlocks, summarizeChapterOperation, undoBoundaryReason, sameBoundaryRequest, validateBoundaryRequest, validateUndoBoundaryRequest, CHAPTER_OPERATION_LIMIT } from '../domain/chapterBoundary';
import type { ChapterOperation, ChapterBoundaryOutcome } from '../domain/chapterBoundary';
import { newProofPreferences, validateProofPreferences, validateProofEnvelope } from '../domain/proofPreferences';
import type { ProofPreferenceEnvelope } from '../domain/proofPreferences';
import { emptyMaintenance, bootstrapMaintenance, captureMaintenanceChanges, maintenanceStatus, planMaintenancePage, claimMaintenance, controlMaintenance, finishMaintenance, requireMaintenanceClaim, recoverMaintenance, importMaintenance, maintenanceDecisions, validateMaintenanceSources } from '../domain/maintenance';
import type { MaintenanceLedger } from '../domain/maintenance';
import { buildRetrievalIndex, searchRetrievalIndex, readRetrievalPassages, requireRetrievalBoundary, validateRetrievalRequest, validateReadRequest } from '../domain/sourceRetrieval';
import { applyReferenceAction, preserveLibrary } from '../domain/referenceLibrary';
import { preserveReferenceDocuments } from '../domain/documentation';
import { validateProgressImport, validateFocusInterval } from '../domain/progress';
import type { WritingActivity, FocusInterval } from '../domain/progress';
import { validateRecoveryDraft, recoveryKey } from '../domain/recovery';
import type { RecoveryDraft } from '../domain/recovery';
import { validateManuscriptPlan } from '../domain/manuscriptTransfer';
import { newWorkspace, validateWorkspace, validateWorkspaceReferences } from '../domain/workspace';
import { validateWorkspaceSourceContracts, preserveMessageIdentity } from '../domain/sourceContracts';
import type { WorkspaceEnvelope } from '../domain/workspace';
// In-memory repository for browser-mode development and UI tests.
// Mirrors the native invariants (stale-write refusal, structure-revision
// guards, invalidation, atomic structural operations, bounded jobs) but is
// NOT durable. SA00/SA05: every mutation serializes through one chain.
// SC02: every mutation is STAGED in an isolated working copy and published
// by a single reference swap only when the whole operation succeeded — a
// fault after the first mutation rolls the entire operation back, and a
// post-commit acknowledgment loss keeps the published state (a separate
// uncertainty case with hash-based reconciliation on retry). Readers can
// therefore never observe a half-committed operation. Transport differences
// are documented per method.

import { buildAnchor, hashText } from '../domain/anchors';
import { blocksFromDoc, parseDoc, validateDocumentProfile, wordCount } from '../domain/editorProjection';
import type {
  AnalysisJob, Chapter, DerivedEntity, DerivedFact, EnrichedExtraction, FtsHit, FactSupport, JobSpec,
  Project, ProjectState, Quote, Scene, SceneSummary, SceneSnapshot, SaveOutcome,
} from '../domain/types';
import { createFaultSeam } from './faultSeam';
import type { FaultSeamHandle } from './faultSeam';
import { RepoError } from './repository';
import type { Repository } from './repository';

const MAX_ATTEMPTS = 3;

function sortKeys(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortKeys);
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(value as Record<string, unknown>).sort()) {
      out[key] = sortKeys((value as Record<string, unknown>)[key]);
    }
    return out;
  }
  return value;
}

function plainTextOfDoc(headJson: string): string {
  const doc = parseDoc(headJson);
  if (!doc) throw new RepoError('validation: document is not valid JSON', 'validation');
  const issues = validateDocumentProfile(doc);
  if (issues.length > 0) {
    throw new RepoError(`validation: document profile: ${issues[0].path} ${issues[0].problem}`, 'validation');
  }
  return blocksFromDoc(doc).map((b) => b.text).join('\n\n');
}

/** Plain published state. Mutations never touch it directly: they run against
 *  a deep-cloned working copy that replaces this reference atomically. */
interface DbState {
  chapter_operations?:ChapterOperation[];
  proofreading?:ProofPreferenceEnvelope;
  maintenance?:MaintenanceLedger;
  activity?:WritingActivity[];
  focus_intervals?:FocusInterval[];
  recovery?: RecoveryDraft[];
  workspace?: WorkspaceEnvelope;
  project: Project | null;
  chapters: Chapter[];
  scenes: Scene[];
  snapshots: SceneSnapshot[];
  jobs: AnalysisJob[];
  entities: DerivedEntity[];
  facts: DerivedFact[];
  supports: FactSupport[];
  summaries: SceneSummary[];
}

const cloneState = (s: DbState): DbState => JSON.parse(JSON.stringify(s)) as DbState;
const stateToProjectState = (s: DbState): ProjectState => JSON.parse(JSON.stringify({
  project: s.project, chapters: s.chapters, scenes: s.scenes, jobs: s.jobs,
  proofreading:s.proofreading??newProofPreferences(),workspace: s.workspace ?? newWorkspace(), entities: s.entities, facts: s.facts, supports: s.supports, summaries: s.summaries,
})) as ProjectState;

/** Shared fault seam (single instance; window.__repoFaults in browser tests). */
export const repoFaults: FaultSeamHandle = createFaultSeam();
const faults = repoFaults;

export function createMemoryRepository(): Repository & { dump(): ProjectState | null } {
  let sessionGeneration = 0;
  let db: DbState = {
    project: null, chapters: [], scenes: [], snapshots: [],
    jobs: [], entities: [], facts: [], supports: [], summaries: [],
  };

  const requireProject = (s: DbState): Project => {
    if (!s.project) throw new RepoError('no project is open', 'conflict');
    return s.project;
  };

  // SA05: serialize every mutation so revision compare-and-commit is atomic
  // with respect to other writes (concurrent same-expected saves cannot both land).
  let writeChain: Promise<unknown> = Promise.resolve();
  const serialized = <T>(op: () => Promise<T>): Promise<T> => {
    const next = writeChain.then(op, op);
    writeChain = next.catch(() => undefined);
    return next;
  };

  /** One staged save inside an operation: seam barriers + mutation bookkeeping.
   *  `stagedSaves` collects the saves so the publish/commit/ack barriers fire
   *  in order AFTER the whole operation's working state is published. */
  type StagedSave = { sceneId: string; revision: number };

  const commitHeadInto = async (
    w: DbState, stagedSaves: StagedSave[], scene: Scene,
    expectedRevision: number, headJson: string, rendererPlainText: string, job: JobSpec,
  ): Promise<SaveOutcome> => {
    const project = requireProject(w);
    if (scene.deleted) throw new RepoError(`conflict: scene ${scene.scene_id} is deleted`, 'conflict');
    if (scene.revision !== expectedRevision) {
      throw new RepoError(`stale write: stored revision ${scene.revision} does not match expected ${expectedRevision}`, 'stale_write');
    }
    await faults.enter(scene.scene_id, scene.revision);
    const plainText = plainTextOfDoc(headJson); // derived, never trusted (C03)
    if (plainText !== rendererPlainText) {
      throw new RepoError(`validation: renderer plain text does not match the canonical document (${rendererPlainText.length} vs ${plainText.length} chars)`, 'validation');
    }
    const canonical = JSON.stringify(sortKeys(JSON.parse(headJson)));
    const contentHash = await hashText(canonical);
    // C06 no-op save: identical canonical content at the correct expected
    // revision acknowledges without a new revision, snapshot, or obsoleting
    // valid pending jobs. (Validation and stale-write checks already passed.)
    if (scene.content_hash === contentHash) {
      stagedSaves.push({ sceneId: scene.scene_id, revision: scene.revision });
      return { scene_id: scene.scene_id, revision: scene.revision, saved_at: scene.updated_at ?? 0, no_op: true };
    }
    const newRev = scene.revision + 1;
    const now = Date.now();
    w.snapshots.push({ scene_id: scene.scene_id, revision: newRev, head_json: canonical, plain_text: plainText, content_hash: contentHash, saved_at: now });
    const contentChanged = scene.content_hash !== contentHash;
    scene.revision = newRev;
    scene.content_hash = contentHash;
    scene.head_json = canonical;
    scene.plain_text = plainText;
    scene.updated_at = now;
    // Pre-commit fault point: "crashed" after the first write of this staged
    // save. The caller (runStaged) discards the working copy — full rollback.
    faults.afterMutation(scene.scene_id, newRev);
    if (contentChanged) {
      invalidateForScene(w, scene.scene_id, newRev);
      enqueueIfChanged(w, scene, newRev, job, project.structure_revision);
    }
    project.updated_at = now;
    stagedSaves.push({ sceneId: scene.scene_id, revision: newRev });
    return { scene_id: scene.scene_id, revision: newRev, saved_at: now };
  };

  /** Stage a whole operation in an isolated working copy; publish ONLY on
   *  full success (single reference swap). Any throw — including injected
   *  pre-commit faults — leaves the published state byte-for-byte unchanged.
   *  After publish: commit events fire, then acknowledgment-loss faults, then
   *  the (holdable) ack barriers. Callers must already hold the write chain. */
  const runStaged = async <T>(op: (w: DbState, stagedSaves: StagedSave[]) => Promise<T>, skipMaintenanceCapture=false): Promise<T> => {
    const working = cloneState(db);
    const stagedSaves: StagedSave[] = [];
    const result = await op(working, stagedSaves);
    if(working.project && db.project && working.project.project_id===db.project.project_id) {
      // The staged canonical mutation and outbox publish together, including
      // fault rollback. Imported state supplies its own already-validated ledger.
      if(!skipMaintenanceCapture)await captureMaintenanceChanges(stateToProjectState(db),stateToProjectState(working),working.maintenance??=emptyMaintenance());
    }
    db = working; // atomic publish: readers holding the old graph keep a consistent view
    for (const s of stagedSaves) faults.commit(s.sceneId, s.revision);
    for (const s of stagedSaves) faults.afterCommit(s.sceneId, s.revision); // ack-loss faults (state stays committed)
    for (const s of stagedSaves) await faults.beforeAck(s.sceneId, s.revision);
    return result;
  };

  /** SC02 reconciliation: a save may have been PUBLISHED but its ack lost
   *  (post-commit fault). Retrying with the old expected revision looks like
   *  a stale write; if the stored content IS this save's canonical content,
   *  acknowledge the committed revision instead of failing forever. A later,
   *  different version must still win — this never overwrites anything. */
  const reconcilePublishedSave = async (
    scene: Scene, expectedRevision: number, headJson: string,
  ): Promise<SaveOutcome | null> => {
    if (scene.revision <= expectedRevision) return null;
    const canonical = JSON.stringify(sortKeys(JSON.parse(headJson)));
    const contentHash = await hashText(canonical);
    if (scene.content_hash === contentHash) {
      return { scene_id: scene.scene_id, revision: scene.revision, saved_at: scene.updated_at ?? 0, reconciled: true };
    }
    return null;
  };

  const enqueueIfChanged = (w: DbState, scene: Scene, newRev: number, job: JobSpec, structureRevision: number) => {
    if (scene.plain_text?.trim()) {
      for (const j of w.jobs) {
        if (j.scene_id === scene.scene_id && (j.state === 'queued' || j.state === 'running') && j.input_revision < newRev) {
          j.state = 'obsolete';
          j.updated_at = Date.now();
        }
      }
      const idem = `${scene.scene_id}|${newRev}|${structureRevision}|${job.task}|${job.provider_id}|${job.prompt_version}|${job.schema_version}`;
      if (!w.jobs.some((j) => j.idempotency_key === idem)) {
        w.jobs.push({
          job_id: job.job_id, project_id: w.project!.project_id, scene_id: scene.scene_id,
          input_revision: newRev, input_structure_revision: structureRevision,
          task: job.task, provider_id: job.provider_id, prompt_version: job.prompt_version,
          schema_version: job.schema_version, idempotency_key: idem, state: 'queued',
          attempts: 0, error: null, order_sensitive: job.order_sensitive,
          attempt_token: null, created_at: Date.now(), updated_at: Date.now(),
        });
      }
    }
  };

  const invalidateForScene = (w: DbState, sceneId: string, newRev: number) => {
    // C05: invalidation is PER-SUPPORT; a fact goes stale only when NO live
    // support remains (it may still be supported by another scene).
    const touchedFacts = new Set<string>();
    for (const sup of w.supports) {
      if (sup.scene_id === sceneId && sup.scene_revision < newRev) {
        sup.stale = true;
        touchedFacts.add(sup.fact_id);
      }
    }
    for (const f of w.facts) {
      if (touchedFacts.has(f.fact_id)) {
        f.stale = !w.supports.some((sup) => sup.fact_id === f.fact_id && !sup.stale);
      }
    }
    for (const s of w.summaries) if (s.scene_id === sceneId && s.input_revision < newRev) s.stale = true;
    for (const e of w.entities) {
      if (!e.stale && e.first_seen_anchor && e.first_seen_anchor.scene_id === sceneId && e.first_seen_revision < newRev) e.stale = true;
    }
  };

  const completeJobInto = async (w: DbState, jobId: string, result: EnrichedExtraction): Promise<'applied' | 'obsolete'> => {
    const project = requireProject(w);
    const job = w.jobs.find((j) => j.job_id === jobId);
    if (!job) throw new RepoError(`not found: job ${jobId}`, 'not_found');
    if (result.schema_version !== job.schema_version || result.project_id !== project.project_id || result.scene_id !== job.scene_id || result.scene_revision !== job.input_revision) throw new RepoError('validation: extraction authority mismatch', 'validation');
    const scene = w.scenes.find((s) => s.scene_id === job.scene_id)!;
    const versionsOk = scene.revision === job.input_revision && !scene.deleted
      && scene.content_hash === result.source_content_hash
      && (!job.order_sensitive || project.structure_revision === job.input_structure_revision);
    if (job.state === 'obsolete' || !versionsOk) {
      job.state = 'obsolete';
      job.updated_at = Date.now();
      return 'obsolete';
    }
    if (job.state !== 'running') throw new RepoError(`conflict: job ${jobId} is ${job.state}, not running`, 'conflict');

    // MP02.D trusted-boundary validation (mirrors native complete_job): a
    // quote must match its CLAIMED block — all occurrences IN that block,
    // context-filtered, exactly ONE consistent match.
    const snapshot = w.snapshots.find((sn) => sn.scene_id === job.scene_id && sn.revision === job.input_revision);
    if (!snapshot) throw new RepoError(`validation: job ${jobId} claims revision ${job.input_revision} but its snapshot is missing`, 'validation');
    const snapBlocks = blocksFromDoc(parseDoc(snapshot.head_json)!);
    const blockTextOf = (id: string) => snapBlocks.find((b) => b.uid === id)?.text;
    const locateInBlock = (q: Quote): number => {
      const text = blockTextOf(q.block_id);
      if (text === undefined) throw new RepoError(`validation: quote block '${q.block_id}' is not a block of the snapshot`, 'validation');
      if (!q.exact_quote || q.exact_quote.length > 2000) throw new RepoError('validation: quote is empty or exceeds the size limit', 'validation');
      const hits: number[] = [];
      let from = 0;
      for (;;) {
        const at = text.indexOf(q.exact_quote, from);
        if (at === -1) break;
        const before = text.slice(0, at);
        const after = text.slice(at + q.exact_quote.length);
        if ((!q.prefix || before.endsWith(q.prefix)) && (!q.suffix || after.startsWith(q.suffix))) hits.push(at);
        from = at + 1;
      }
      if (hits.length === 1) return hits[0];
      if (hits.length === 0) throw new RepoError(`validation: quote not present in its claimed block '${q.block_id}' (present elsewhere in the scene is not support)`, 'validation');
      throw new RepoError(`validation: quote is ambiguous inside its claimed block '${q.block_id}' (${hits.length} context-consistent occurrences)`, 'validation');
    };
    const quoteOk = (q: Quote, what: string) => {
      try { locateInBlock(q); } catch (e) { throw new RepoError(`validation: ${what}: ${(e as Error).message}`, 'validation'); }
    };
    for (const q of result.summary_evidence) quoteOk(q, 'summary evidence');

    // MP02.A/C structural validation: unique local keys, kinds, scopes, and
    // subject AND holder references resolving through THIS result's key map.
    const entityKeys = new Set(result.entities.map((e) => e.key));
    for (const e of result.entities) {
      if (!['character', 'place', 'item', 'organization', 'other'].includes(e.kind)) {
        throw new RepoError(`validation: entity '${e.name}' has invalid kind '${e.kind}'`, 'validation');
      }
    }
    if (entityKeys.size !== result.entities.length) throw new RepoError('validation: duplicate local entity key', 'validation');
    const factKeys = new Set<string>();
    for (const f of result.facts) {
      if (factKeys.has(f.key)) throw new RepoError(`validation: duplicate local fact key '${f.key}'`, 'validation');
      factKeys.add(f.key);
      if (!entityKeys.has(f.subject_key)) throw new RepoError(`validation: fact '${f.key}' references unknown subject_key '${f.subject_key}'`, 'validation');
      if (!f.evidence.length || f.evidence.length > 12) throw new RepoError(`validation: fact '${f.key}' has no evidence or exceeds the size limit`, 'validation');
      if (!['explicit_narration', 'character_belief', 'reported_claim', 'inference'].includes(f.epistemic_scope)) {
        throw new RepoError(`validation: fact '${f.key}' has invalid epistemic_scope '${f.epistemic_scope}'`, 'validation');
      }
      if (f.epistemic_scope === 'character_belief' && !f.holder_key) {
        throw new RepoError(`validation: fact '${f.key}' claims character_belief without a holder`, 'validation');
      }
      if (f.holder_key && !entityKeys.has(f.holder_key)) {
        throw new RepoError(`validation: fact '${f.key}' holder_key '${f.holder_key}' does not resolve to an entity of this result`, 'validation');
      }
      f.evidence.forEach((q, i) => quoteOk(q, `fact '${f.key}' evidence[${i}]`));
    }

    if(!Array.isArray(result.beats)||result.beats.length>50)throw new RepoError('validation: too many narrative beats','validation');
    const beatKeys=new Set<string>();
    const beatFunctions=['setup','reinforcement','partial_answer','payoff','reversal','recontextualization','new_question','escalation','decision','consequence','aftermath'];
    const extractedBeats=[];
    for(const beat of result.beats){
      if(!beat.key||beat.key.length>160||beatKeys.has(beat.key)||!beat.description||beat.description.length>1500||
         !Array.isArray(beat.functions)||!beat.functions.length||beat.functions.length>10||beat.functions.some(f=>!beatFunctions.includes(f))||
         !Array.isArray(beat.evidence)||!beat.evidence.length||beat.evidence.length>12)throw new RepoError('validation: invalid narrative beat','validation');
      beatKeys.add(beat.key);const sources=[];
      for(const q of beat.evidence){quoteOk(q,'narrative beat');sources.push(await buildAnchor({project_id:project.project_id,scene_id:job.scene_id,scene_revision:job.input_revision,source_content_hash:snapshot.content_hash,blocks:snapBlocks,quote:q}));}
      extractedBeats.push({id:`beat-${await hashText(JSON.stringify([jobId,beat.key]))}`,description:beat.description,functions:[...beat.functions],sources});
    }
    const now = Date.now();

    // MP02.B: NO claim rows are deleted at completion. The supports of
    // SUPERSEDED runs of the same scene + analysis scope are retired (kept as
    // history); standing is recomputed from ALL live supports — a claim
    // supported by another scene survives (M04).
    const supersededJobIds = new Set(
      w.jobs.filter((j) => j.scene_id === job.scene_id && j.job_id !== jobId && j.state === 'succeeded'
        && j.task === job.task && j.provider_id === job.provider_id
        && j.prompt_version === job.prompt_version && j.schema_version === job.schema_version)
        .map((j) => j.job_id),
    );
    const touchedFacts = new Set<string>();
    for (const sup of w.supports) {
      if (sup.scene_id === job.scene_id) touchedFacts.add(sup.fact_id);
      if (!sup.stale && supersededJobIds.has(sup.job_id)) {
        sup.stale = true;
        touchedFacts.add(sup.fact_id);
      }
    }

    // One summary per (scene, revision) — replacement, not appends (R10).
    w.summaries = w.summaries.filter((sm) => !(sm.scene_id === job.scene_id && sm.input_revision === job.input_revision));
    w.summaries.push({
      scene_id: job.scene_id, input_revision: job.input_revision, job_id: jobId,
      summary: result.summary, summary_evidence: result.summary_evidence as Quote[], beats:extractedBeats,
      provider_id: job.provider_id, stale: false, created_at: now,
    });

    // Identity is explicit or local to a scene mention. Identical names in
    // different scenes are candidates, NEVER an automatic association.
    // Stable mention keys prevent duplicates on unchanged reanalysis. Changed
    // model keys remain tentative and can be resolved reversibly by the author.
    const keyToEntity = new Map<string, string>();
    for (const e of result.entities) {
      let entity = e.known_entity_id ? w.entities.find(x => x.entity_id === e.known_entity_id) : undefined;
      if (e.known_entity_id && (!entity || entity.kind !== e.kind || entity.project_id !== project.project_id))
        throw new RepoError('validation: unknown or kind-incompatible entity identity', 'validation');
      if (!entity) {
        const id = `ent-${await hashText(JSON.stringify([project.project_id, job.scene_id, e.key, e.name, e.kind]))}`;
        entity = w.entities.find(x => x.entity_id === id);
        if (!entity) {
          const q = result.facts.find(x => x.subject_key === e.key || x.holder_key === e.key)?.evidence[0];
          const anchor = q ? await buildAnchor({ project_id: project.project_id, scene_id: job.scene_id,
            scene_revision: job.input_revision, source_content_hash: snapshot.content_hash, blocks: snapBlocks, quote: q }) : null;
          entity = { entity_id: id, project_id: project.project_id, name: e.name, kind: e.kind,
            aliases: [], description: null, origin_job: jobId, first_seen_anchor: anchor,
            first_seen_revision: job.input_revision, review_status: 'provisional', stale: false,
            author_separated: false, identity_target: null };
          w.entities.push(entity);
        }
      }
      entity.stale = false;
      keyToEntity.set(e.key, entity.entity_id);
    }

    for (const f of result.facts) {
      const subjectEntityId = keyToEntity.get(f.subject_key)!;
      const holderEntityId = f.holder_key ? keyToEntity.get(f.holder_key) ?? null : null;
      // MP02.C claim identity includes holder and narrative time.
      const existing = w.facts.find((x) =>
        x.subject_entity_id === subjectEntityId && x.predicate === f.predicate
        && x.value === f.value && x.epistemic_scope === f.epistemic_scope
        && (x.holder_entity_id ?? null) === (holderEntityId ?? null)
        && (x.time_label ?? '') === (f.time_label ?? ''));
      const factId = existing?.fact_id ?? `fact-${await hashText(JSON.stringify([jobId, f.key]))}`;
      const trustedAnchor = await buildAnchor({ project_id: project.project_id, scene_id: job.scene_id, scene_revision: job.input_revision, source_content_hash: snapshot.content_hash, blocks: snapBlocks, quote: f.evidence[0] });
      if (!existing) {
        w.facts.push({
          fact_id: factId, project_id: project.project_id, scene_id: job.scene_id,
          input_revision: job.input_revision, job_id: jobId, subject_entity_id: subjectEntityId,
          subject_name: w.entities.find(e => e.entity_id === subjectEntityId)!.name, predicate: f.predicate, value: f.value,
          epistemic_scope: f.epistemic_scope, holder_key: f.holder_key, holder_entity_id: holderEntityId,
          time_label: f.time_label, anchor: trustedAnchor, author_value: null, author_note: null,
          review_status: 'provisional', stale: false, created_at: now,
        });
      }
      touchedFacts.add(factId);
      // Preserve run provenance. A later run retires old support, not its
      // audit trail. Each accepted occurrence has its own complete locator.
      for (const q of f.evidence) {
        const anchor = await buildAnchor({ project_id: project.project_id, scene_id: job.scene_id,
          scene_revision: job.input_revision, source_content_hash: snapshot.content_hash, blocks: snapBlocks, quote: q });
        const supportId = `sup-${await hashText(JSON.stringify([jobId, factId, anchor.start_block_id, anchor.start_utf16, anchor.end_utf16]))}`;
        if (w.supports.some(x => x.support_id === supportId)) continue;
        w.supports.push({ support_id: supportId, fact_id: factId, scene_id: job.scene_id,
          scene_revision: job.input_revision, block_id: q.block_id, exact_quote: q.exact_quote,
          content_hash: snapshot.content_hash, anchor, job_id: jobId, provider_id: job.provider_id,
          prompt_version: job.prompt_version, schema_version: job.schema_version, stale: false, created_at: now });
      }
    }
    // Recompute standing from ALL live supports.
    for (const factId of touchedFacts) {
      const fact = w.facts.find((x) => x.fact_id === factId);
      if (fact) fact.stale = !w.supports.some((sup) => sup.fact_id === factId && !sup.stale);
    }
    job.state = 'succeeded';
    job.updated_at = now;
    return 'applied';
  };

  const bumpStructure = (w: DbState): number => {
    const project = requireProject(w);
    project.structure_revision += 1;
    project.updated_at = Date.now();
    return project.structure_revision;
  };

  const requireLiveScene = (w: DbState, sceneId: string): Scene => {
    const scene = w.scenes.find((s) => s.scene_id === sceneId && !s.deleted);
    if (!scene) throw new RepoError(`not found: scene ${sceneId}`, 'not_found');
    return scene;
  };

  const tombstoneScene = (w: DbState, sceneId: string) => {
    invalidateForScene(w, sceneId, Number.MAX_SAFE_INTEGER);
    for (const j of w.jobs) {
      if (j.scene_id === sceneId && (j.state === 'queued' || j.state === 'running')) j.state = 'obsolete';
    }
  };

  // All mutations: serialized + staged (rollback on any pre-commit failure).
  const staged = <T>(op: (w: DbState, stagedSaves: StagedSave[]) => Promise<T>, skipMaintenanceCapture=false): Promise<T> => {
    const origin = sessionGeneration;
    return serialized(() => {
      if (origin !== sessionGeneration) throw new RepoError('conflict: retired project session', 'conflict');
      return runStaged(op,skipMaintenanceCapture);
    });
  };

  const repo: Repository & { dump(): ProjectState | null } = {
    transport: 'memory',
    durable: false,
    dump: (): ProjectState | null => (db.project ? stateToProjectState(db) : null),

    async createProject(_path, projectId, name) {
      sessionGeneration += 1;
      return staged(async (w) => {
        const now = Date.now();
        w.project = { project_id: projectId, name, structure_revision: 1, created_at: now, updated_at: now };
        w.chapter_operations=[];w.proofreading=newProofPreferences();w.maintenance=emptyMaintenance(); w.activity=[]; w.focus_intervals=[]; w.workspace = newWorkspace(); w.chapters = []; w.scenes = []; w.snapshots = []; w.jobs = []; w.entities = []; w.facts = []; w.supports = []; w.summaries = [];
        return { ...w.project };
      });
    },
    async openProject() {
      sessionGeneration += 1;
      return staged(async (w) => {
        if (!w.project) throw new RepoError('not found: no project in this browser session', 'not_found');
        recoverMaintenance(w.maintenance??=emptyMaintenance());
        let recovered = 0;
        for (const j of w.jobs) {
          if (j.state === 'running') { j.state = 'queued'; j.attempts += 1; recovered += 1; }
          if (j.state === 'queued' && j.attempts >= MAX_ATTEMPTS) { j.state = 'failed'; j.error = 'max attempts exceeded'; recovered += 1; }
        }
        return { ...stateToProjectState(w), recovered_jobs: recovered };
      });
    },
    async closeProject() {
      sessionGeneration += 1;
      return staged(async (w) => { w.project = null; });
    },
    async listWritingActivity(since,until,cursor=null){
      requireProject(db);if(!Number.isSafeInteger(since)||!Number.isSafeInteger(until)||since<0||until<since)throw new RepoError('validation: invalid activity range','validation');
      const events=(db.activity??[]).filter(e=>e.recorded_at>=since&&e.recorded_at<=until&&(!cursor||e.recorded_at<cursor.recorded_at||(e.recorded_at===cursor.recorded_at&&e.id<cursor.id))).sort((a,b)=>b.recorded_at-a.recorded_at||(a.id<b.id?1:a.id>b.id?-1:0));
      const page=events.slice(0,1000);const last=page.at(-1);return structuredClone({events:page,next_cursor:events.length>1000&&last?{recorded_at:last.recorded_at,id:last.id}:null});
    },
    async recordFocusInterval(interval){return staged(async w=>{
      requireProject(w);validateFocusInterval(interval);const rows=w.focus_intervals??=[];const old=rows.find(i=>i.id===interval.id);
      if(old){if(old.session_id!==interval.session_id||old.started_at!==interval.started_at||old.ended_at!==interval.ended_at)throw new RepoError('conflict: focus interval identity reused','conflict');return;}
      if(rows.some(i=>i.started_at<interval.ended_at&&i.ended_at>interval.started_at))throw new RepoError('conflict: overlapping focus interval','conflict');
      rows.push(structuredClone(interval));
    });},
    async listFocusIntervals(since,until){requireProject(db);if(!Number.isSafeInteger(since)||!Number.isSafeInteger(until)||since<0||until<since)throw new RepoError('validation: invalid focus range','validation');const rows=(db.focus_intervals??[]).filter(i=>i.ended_at>since&&i.started_at<until).sort((a,b)=>a.started_at-b.started_at);return structuredClone({intervals:rows.slice(0,100000),truncated:rows.length>100000});},
    async refreshState() {
      requireProject(db);
      return stateToProjectState(db);
    },

    async createChapter(chapterId, title) {
      return staged(async (w) => {
        const project = requireProject(w);
        const chapter: Chapter = { chapter_id: chapterId, project_id: project.project_id, title, order_index: w.chapters.length, deleted: false };
        w.chapters.push(chapter);
        bumpStructure(w);
        return { ...chapter };
      });
    },
    async renameProject(name) {
      return staged(async (w) => {
        const project = requireProject(w);
        const next = name.trim();
        // Same rule as the native side: one line, 1 to 200 characters.
        // oxlint-disable-next-line no-control-regex
        if (!next || [...next].length > 200 || /[\u0000-\u001f\u007f-\u009f]/.test(next)) throw new RepoError('validation: book title must be 1 to 200 characters on one line', 'validation');
        project.name = next; project.updated_at = Date.now();
        return { ...project };
      });
    },
    async renameChapter(chapterId, title) {
      return staged(async (w) => {
        const c = w.chapters.find((x) => x.chapter_id === chapterId);
        if (!c) throw new RepoError(`not found: chapter ${chapterId}`, 'not_found');
        c.title = title;
      });
    },
    async deleteChapter(chapterId) {
      return staged(async (w) => {
        const c = w.chapters.find((x) => x.chapter_id === chapterId && !x.deleted);
        if (!c) throw new RepoError(`not found: chapter ${chapterId}`, 'not_found');
        c.deleted = true;
        for (const s of w.scenes.filter((s) => s.chapter_id === chapterId)) {
          s.deleted = true;
          tombstoneScene(w, s.scene_id);
        }
        bumpStructure(w);
      });
    },
    async createScene(sceneId, chapterId, title) {
      return staged(async (w) => {
        requireProject(w);
        if (!w.chapters.find((c) => c.chapter_id === chapterId && !c.deleted)) {
          throw new RepoError(`not found: chapter ${chapterId}`, 'not_found');
        }
        const order = w.scenes.filter((s) => s.chapter_id === chapterId).length;
        const scene: Scene = {
          scene_id: sceneId, chapter_id: chapterId, title, order_index: order,
          revision: 0, content_hash: null, head_json: null, plain_text: null,
          deleted: false, updated_at: Date.now(),
        };
        w.scenes.push(scene);
        bumpStructure(w);
        return JSON.parse(JSON.stringify(scene)) as Scene;
      });
    },
    async renameScene(sceneId, title) {
      return staged(async (w) => {
        const s = w.scenes.find((x) => x.scene_id === sceneId);
        if (!s) throw new RepoError(`not found: scene ${sceneId}`, 'not_found');
        s.title = title;
      });
    },
    async deleteScene(sceneId) {
      return staged(async (w) => {
        const s = requireLiveScene(w, sceneId);
        s.deleted = true;
        tombstoneScene(w, sceneId);
        bumpStructure(w);
      });
    },
    async moveScene(sceneId, toChapterId, toIndex, expectedStructureRevision) {
      return staged(async (w) => {
        const project = requireProject(w);
        if (project.structure_revision !== expectedStructureRevision) {
          throw new RepoError(`stale structure write: stored ${project.structure_revision} does not match expected ${expectedStructureRevision}`, 'stale_structure');
        }
        const scene = requireLiveScene(w, sceneId);
        const dest = w.chapters.find((c) => c.chapter_id === toChapterId && !c.deleted);
        if (!dest) throw new RepoError(`not found: chapter ${toChapterId}`, 'not_found');
        const siblings = w.scenes.filter((s) => s.chapter_id === toChapterId && s.scene_id !== sceneId).sort((a, b) => a.order_index - b.order_index);
        // Same rule as the native side: toIndex counts the destination's LIVE
        // scenes without the moved one; deleted scenes keep their place.
        const live = siblings.flatMap((s, i) => s.deleted ? [] : [i]);
        if (toIndex < 0 || toIndex > live.length) {
          throw new RepoError(`validation: move index ${toIndex} out of bounds 0..${live.length}`, 'validation');
        }
        const from = scene.chapter_id;
        siblings.splice(live[toIndex] ?? siblings.length, 0, scene);
        siblings.forEach((s, i) => { s.order_index = i; });
        scene.chapter_id = toChapterId;
        if (from !== toChapterId) w.scenes.filter((s) => s.chapter_id === from).sort((a, b) => a.order_index - b.order_index).forEach((s, i) => { s.order_index = i; });
        return bumpStructure(w);
      });
    },
    async reorderChapters(orderedIds, expectedStructureRevision) {
      return staged(async (w) => {
        const project = requireProject(w);
        if (project.structure_revision !== expectedStructureRevision) {
          throw new RepoError(`stale structure write: stored ${project.structure_revision} does not match expected ${expectedStructureRevision}`, 'stale_structure');
        }
        const live = w.chapters.filter((c) => !c.deleted);
        if (orderedIds.length !== live.length || new Set(orderedIds).size !== orderedIds.length) {
          throw new RepoError(`validation: reorder list must be an exact unique permutation of ${live.length} live chapters`, 'validation');
        }
        orderedIds.forEach((id, i) => {
          const c = w.chapters.find((x) => x.chapter_id === id && !x.deleted);
          if (!c) throw new RepoError(`not found: chapter ${id}`, 'not_found');
          c.order_index = i;
        });
        return bumpStructure(w);
      });
    },

    async saveScene(sceneId, expectedRevision, headJson, plainText, job) {
      return serialized(async () => {
        const scene = db.scenes.find((s) => s.scene_id === sceneId);
        if (!scene) throw new RepoError(`not found: scene ${sceneId}`, 'not_found');
        if (scene.revision !== expectedRevision) {
          const reconciled = await reconcilePublishedSave(scene, expectedRevision, headJson);
          if (reconciled) return reconciled;
          throw new RepoError(`stale write: stored revision ${scene.revision} does not match expected ${expectedRevision}`, 'stale_write');
        }
        return runStaged(async (w, stagedSaves) => {
          const stagedScene = w.scenes.find((s) => s.scene_id === sceneId)!;
          const before=wordCount(stagedScene.plain_text??'');
          const outcome=await commitHeadInto(w, stagedSaves, stagedScene, expectedRevision, headJson, plainText, job);
          if(!outcome.no_op)(w.activity??=[]).push({id:`edit:${sceneId}:${outcome.revision}`,scene_id:sceneId,revision:outcome.revision,recorded_at:outcome.saved_at,before_words:before,after_words:wordCount(stagedScene.plain_text??''),origin:'edit'});
          return outcome;
        });
      });
    },
    async restoreSceneRevision(sceneId, revision, job) {
      return serialized(async () => {
        const snap = db.snapshots.find((s) => s.scene_id === sceneId && s.revision === revision);
        if (!snap) throw new RepoError(`not found: snapshot ${sceneId}@r${revision}`, 'not_found');
        const scene = requireLiveScene(db, sceneId);
        return runStaged((w, stagedSaves) => {
          const stagedScene = requireLiveScene(w, sceneId);
          return commitHeadInto(w, stagedSaves, stagedScene, scene.revision, snap.head_json, snap.plain_text, job);
        });
      });
    },
    async getSnapshot(sceneId, revision) {
      const snap = db.snapshots.find((s) => s.scene_id === sceneId && s.revision === revision);
      if (!snap) throw new RepoError(`not found: snapshot ${sceneId}@r${revision}`, 'not_found');
      return { ...snap };
    },

    async listChapterOperations() {
      requireProject(db);
      return (db.chapter_operations??[]).slice().sort((a,b)=>b.created_at-a.created_at||b.operation_id.localeCompare(a.operation_id))
        .map(op=>summarizeChapterOperation(stateToProjectState(db),op));
    },
    async startChapterAtHeading(request) {
      validateBoundaryRequest(request);
      return staged(async(w,saves)=>{
        const state=stateToProjectState(w),prior=w.chapter_operations?.find(o=>o.operation_id===request.operation_id);
        if(prior){
          if(!sameBoundaryRequest(prior.request,request))throw new RepoError('conflict: reused chapter operation identity','conflict');
          const reason=undoBoundaryReason(state,prior);if(reason)throw new RepoError(`conflict: ${reason}`,'conflict');
          return {operation_id:prior.operation_id,mode:prior.mode,active_scene_id:prior.active_scene_id,source_revision:prior.source_after_revision,
            structure_revision:prior.applied_structure_revision,focus_block_id:prior.focus_block_id,reconciled:true};
        }
        if((w.chapter_operations?.length??0)>=CHAPTER_OPERATION_LIMIT)throw new RepoError('conflict: chapter boundary history is full; no recovery receipt was discarded','conflict');
        const plan=planChapterBoundary(state,request),source=requireLiveScene(w,request.scene_id);
        const beforeRevision=source.revision,beforeHash=source.content_hash!;
        const beforeSnapshot=w.snapshots.find(x=>x.scene_id===source.scene_id&&x.revision===beforeRevision);
        if(!beforeSnapshot||beforeSnapshot.content_hash!==beforeHash||beforeSnapshot.head_json!==source.head_json)throw new RepoError('validation: chapter source snapshot is inconsistent','validation');
        // Structural revision first: jobs and downstream roots see the committed
        // post-operation structure. The staged transaction rolls everything back.
        const structure=bumpStructure(w);
        for(const c of plan.after.chapters){const old=w.chapters.find(x=>x.chapter_id===c.chapter_id);if(old)Object.assign(old,c);else w.chapters.push({...c});}
        if(plan.tail_json)w.scenes.push({scene_id:request.new_scene_id,chapter_id:plan.chapter_id,title:'Scene 1',order_index:0,revision:0,head_json:null,plain_text:null,content_hash:null,deleted:false,updated_at:null});
        for(const pos of plan.after.scenes)Object.assign(w.scenes.find(x=>x.scene_id===pos.scene_id)!,pos);
        const saved=await commitHeadInto(w,saves,source,request.expected_revision,plan.source_json,plainTextOfDoc(plan.source_json),request.job);
        if(plan.tail_json){const tail=requireLiveScene(w,request.new_scene_id);await commitHeadInto(w,saves,tail,0,plan.tail_json,plainTextOfDoc(plan.tail_json),{...request.job,job_id:`${request.job.job_id}-chapter-tail`});}
        for(const j of w.jobs)if(j.order_sensitive&&j.input_structure_revision!==structure&&['queued','running'].includes(j.state)){j.state='obsolete';j.attempt_token=null;}
        const op:ChapterOperation={version:1,project_id:state.project.project_id,operation_id:request.operation_id,state:'applied',created_at:Date.now(),undone_at:null,undone_structure_revision:null,
          request:structuredClone(request),mode:plan.mode,chapter_id:plan.chapter_id,active_scene_id:plan.active_scene_id,before:plan.before,after:plan.after,
          affected_after:plan.affected_scene_ids.map(sid=>{const x=requireLiveScene(w,sid);return {scene_id:sid,revision:x.revision,content_hash:x.content_hash};}),
          applied_structure_revision:structure,source_before_revision:beforeRevision,source_before_hash:beforeHash,source_after_revision:saved.revision,focus_block_id:plan.focus_block_id,undo_source_revision:null};
        assertUniqueBoundaryBlocks(w.scenes);
        (w.chapter_operations??=[]).push(op);
        return {operation_id:op.operation_id,mode:op.mode,active_scene_id:op.active_scene_id,source_revision:saved.revision,structure_revision:structure,focus_block_id:plan.focus_block_id};
      });
    },
    async undoChapterBoundary(request) {
      validateUndoBoundaryRequest(request);
      return staged(async(w,saves)=>{
        const project=requireProject(w),op=w.chapter_operations?.find(o=>o.operation_id===request.operation_id);
        if(!op)throw new RepoError('not found: chapter boundary operation','not_found');
        if(op.state==='undone'){
          // Lost-ack retry is read-only and requires that its resulting structure
          // and original scene are still the same; it cannot revert newer work.
          const source=requireLiveScene(w,op.request.scene_id);
          if(project.structure_revision!==op.undone_structure_revision||source.revision!==op.undo_source_revision||source.content_hash!==op.source_before_hash)
            throw new RepoError('conflict: the already-undone boundary has newer changes','conflict');
          return {operation_id:op.operation_id,mode:op.mode,active_scene_id:source.scene_id,source_revision:source.revision,structure_revision:project.structure_revision,focus_block_id:op.request.heading_block_id,reconciled:true};
        }
        if(project.structure_revision!==request.expected_structure_revision)throw new RepoError('stale structure: undo preview changed','stale_structure');
        const reason=undoBoundaryReason(stateToProjectState(w),op);if(reason)throw new RepoError(`conflict: ${reason}`,'conflict');
        const snapshot=w.snapshots.find(x=>x.scene_id===op.request.scene_id&&x.revision===op.source_before_revision);
        if(!snapshot||snapshot.content_hash!==op.source_before_hash)throw new RepoError('validation: original chapter snapshot is unavailable','validation');
        // Never copy client-supplied documents, rewind a revision, or delete history.
        if(op.mode==='split_scene'){const tail=requireLiveScene(w,op.active_scene_id);tail.deleted=true;tombstoneScene(w,tail.scene_id);}
        if(op.mode!=='retitle')w.chapters.find(c=>c.chapter_id===op.chapter_id)!.deleted=true;
        for(const c of op.before.chapters)Object.assign(w.chapters.find(x=>x.chapter_id===c.chapter_id)!,c);
        for(const pos of op.before.scenes)Object.assign(w.scenes.find(x=>x.scene_id===pos.scene_id)!,pos);
        const structure=bumpStructure(w),source=requireLiveScene(w,op.request.scene_id);
        const result=await commitHeadInto(w,saves,source,source.revision,snapshot.head_json,snapshot.plain_text,request.job);
        for(const j of w.jobs)if(j.order_sensitive&&j.input_structure_revision!==structure&&['queued','running'].includes(j.state)){j.state='obsolete';j.attempt_token=null;}
        assertUniqueBoundaryBlocks(w.scenes);
        op.state='undone';op.undone_at=Date.now();op.undone_structure_revision=structure;op.undo_source_revision=result.revision;
        return {operation_id:op.operation_id,mode:op.mode,active_scene_id:source.scene_id,source_revision:result.revision,structure_revision:structure,focus_block_id:op.request.heading_block_id} satisfies ChapterBoundaryOutcome;
      });
    },

    async splitScene({ sceneId, expectedRevision, expectedStructureRevision, headDocJson, tailDocJson, tailSceneId, tailTitle, job }) {
      return staged(async (w, stagedSaves) => {
        const project = requireProject(w);
        if (project.structure_revision !== expectedStructureRevision) {
          throw new RepoError(`stale structure write: stored ${project.structure_revision} does not match expected ${expectedStructureRevision}`, 'stale_structure');
        }
        const source = requireLiveScene(w, sceneId);
        plainTextOfDoc(headDocJson); // validate both before any mutation
        plainTextOfDoc(tailDocJson);
        if (w.scenes.some((s) => s.scene_id === tailSceneId)) {
          throw new RepoError(`conflict: scene id ${tailSceneId} already exists`, 'conflict');
        }
        const saved = await commitHeadInto(w, stagedSaves, source, expectedRevision, headDocJson, plainTextOfDoc(headDocJson), job);
        const tailScene: Scene = {
          scene_id: tailSceneId, chapter_id: source.chapter_id, title: tailTitle,
          order_index: 0, revision: 0, content_hash: null, head_json: null,
          plain_text: null, deleted: false, updated_at: Date.now(),
        };
        w.scenes.push(tailScene);
        const chapterScenes = w.scenes
          .filter((s) => s.chapter_id === source.chapter_id && s.scene_id !== tailSceneId)
          .sort((a, b) => a.order_index - b.order_index);
        const insertAt = chapterScenes.findIndex((s) => s.scene_id === sceneId) + 1;
        chapterScenes.splice(insertAt, 0, tailScene);
        chapterScenes.forEach((s, i) => { s.order_index = i; });
        const tailJob: JobSpec = { ...job, job_id: `${job.job_id}-tail` }; // SA05: distinct job id
        await commitHeadInto(w, stagedSaves, tailScene, 0, tailDocJson, plainTextOfDoc(tailDocJson), tailJob);
        const structureRevision = bumpStructure(w);
        return { source_revision: saved.revision, tail_scene_id: tailSceneId, structure_revision: structureRevision };
      });
    },
    async mergeSceneUp({ sourceSceneId, targetSceneId, expectedStructureRevision, expectedSourceRevision, expectedTargetRevision, mergedDocJson, job }) {
      return staged(async (w, stagedSaves) => {
        const project = requireProject(w);
        if (project.structure_revision !== expectedStructureRevision) {
          throw new RepoError(`stale structure write: stored ${project.structure_revision} does not match expected ${expectedStructureRevision}`, 'stale_structure');
        }
        if (sourceSceneId === targetSceneId) {
          throw new RepoError('validation: cannot merge a scene into itself', 'validation');
        }
        const source = requireLiveScene(w, sourceSceneId);
        const target = requireLiveScene(w, targetSceneId);
        if (expectedSourceRevision !== undefined && source.revision !== expectedSourceRevision) {
          throw new RepoError(`stale write: source scene revision ${source.revision} does not match expected ${expectedSourceRevision} (merge would discard newer prose)`, 'stale_write');
        }
        plainTextOfDoc(mergedDocJson); // validate before any mutation
        const saved = await commitHeadInto(w, stagedSaves, target, expectedTargetRevision, mergedDocJson, plainTextOfDoc(mergedDocJson), job);
        source.deleted = true;
        tombstoneScene(w, sourceSceneId);
        const structureRevision = bumpStructure(w);
        return { target_revision: saved.revision, structure_revision: structureRevision };
      });
    },
    async restoreDeletedScene(sceneId) {
      return staged(async (w) => {
        const scene = w.scenes.find((s) => s.scene_id === sceneId && s.deleted);
        if (!scene) throw new RepoError(`not found: deleted scene ${sceneId}`, 'not_found');
        // Defined recovery semantics (SA02): refuse when restoring would
        // reintroduce duplicate LIVE block ids (a merged source's blocks now
        // live in the merge target).
        if (scene.head_json) {
          const ids = new Set(blocksFromDoc(parseDoc(scene.head_json)!).map((b) => b.uid));
          for (const other of w.scenes.filter((s) => !s.deleted && s.scene_id !== sceneId && s.head_json)) {
            for (const block of blocksFromDoc(parseDoc(other.head_json)!)) {
              if (ids.has(block.uid)) {
                throw new RepoError(`validation: restoring "${scene.title}" would duplicate live block id "${block.uid}" (already present in "${other.title}")`, 'validation');
              }
            }
          }
        }
        scene.deleted = false;
        scene.updated_at = Date.now();
        const chapter = w.chapters.find((c) => c.chapter_id === scene.chapter_id && c.deleted);
        if (chapter) chapter.deleted = false;
        bumpStructure(w);
      });
    },

    async searchSources(request) {
      validateRetrievalRequest(request); requireProject(db);
      const original=db, generation=sessionGeneration, state=stateToProjectState(db);
      await requireRetrievalBoundary(state,request.expected);
      const index=await buildRetrievalIndex(state,request.historical_reference_ids);
      const result=searchRetrievalIndex(index,request);
      if(generation!==sessionGeneration||original!==db)throw new RepoError('conflict: retrieval context changed; search again','conflict');
      return result;
    },
    async readSourcePassages(request) {
      validateReadRequest(request); requireProject(db);
      const original=db, generation=sessionGeneration, state=stateToProjectState(db);
      await requireRetrievalBoundary(state,request.expected);
      const index=await buildRetrievalIndex(state,request.historical_reference_ids);
      const result=await readRetrievalPassages(state,index,request);
      if(generation!==sessionGeneration||original!==db)throw new RepoError('conflict: retrieval context changed; search again','conflict');
      return result;
    },
    async chapterTool(request) {
      const { runChapterTool }=await import('../domain/chapterTools');
      return runChapterTool(await this.refreshState(),request);
    },
    async searchFts(query) {
      const q = query.toLowerCase();
      const hits: FtsHit[] = [];
      for (const s of db.scenes) {
        if (s.deleted || !s.plain_text) continue;
        const at = s.plain_text.toLowerCase().indexOf(q);
        if (at !== -1) hits.push({ scene_id: s.scene_id, snippet: s.plain_text.slice(Math.max(0, at - 30), at + 80) });
      }
      return hits;
    },
    async listJobs() {
      requireProject(db);
      return db.jobs.map((j) => ({ ...j }));
    },
    async claimJob(jobId) {
      return staged(async (w) => {
        requireProject(w);
        const job = w.jobs.find((j) => j.job_id === jobId);
        if (!job) throw new RepoError(`not found: job ${jobId}`, 'not_found');
        if (job.state !== 'queued') throw new RepoError(`conflict: job ${jobId} is ${job.state}, not queued`, 'conflict');
        job.state = 'running';
        // MP03: each claim mints a fresh attempt token; stale attempts are
        // rejected even when every persistent identifier coincides.
        job.attempt_token = `attempt-${jobId}-${Date.now()}-${w.jobs.length}`;
        job.updated_at = Date.now();
        return JSON.parse(JSON.stringify(job)) as AnalysisJob;
      });
    },
    async completeJob(jobId, result, attemptToken) {
      return staged(async (w) => {
        const job = w.jobs.find((j) => j.job_id === jobId);
        if (job && attemptToken !== undefined && job.attempt_token !== attemptToken) {
          throw new RepoError(`conflict: job ${jobId} no longer belongs to that attempt (it was reclaimed or re-run)`, 'conflict');
        }
        return completeJobInto(w, jobId, result);
      });
    },
    async failJob(jobId, error, attemptToken, retryable = true) {
      return staged(async (w) => {
        const job = w.jobs.find((j) => j.job_id === jobId);
        if (!job || job.state !== 'running') throw new RepoError(`conflict: job ${jobId} is not running`, 'conflict');
        if (attemptToken !== undefined && job.attempt_token !== attemptToken) {
          throw new RepoError(`conflict: job ${jobId} no longer belongs to that attempt`, 'conflict');
        }
        job.attempts += 1;
        job.error = error;
        job.state = !retryable || job.attempts >= MAX_ATTEMPTS ? 'failed' : 'queued';
        job.updated_at = Date.now();
      });
    },
    async declineJob(jobId, reason, attemptToken) {
      return staged(async (w) => {
        const job = w.jobs.find((j) => j.job_id === jobId);
        if (!job || job.state !== 'running') throw new RepoError(`conflict: job ${jobId} is not running`, 'conflict');
        if (attemptToken !== undefined && job.attempt_token !== attemptToken) {
          throw new RepoError(`conflict: job ${jobId} no longer belongs to that attempt`, 'conflict');
        }
        job.state = 'declined'; // C06: terminal refusal — no attempt burning
        job.error = reason;
        job.updated_at = Date.now();
      });
    },
    async requestReanalysis(sceneId, job) {
      return staged(async (w) => {
        const scene = requireLiveScene(w, sceneId);
        if (scene.revision < 1 || !scene.head_json) {
          throw new RepoError(`validation: scene ${sceneId} has no committed content to analyze`, 'validation');
        }
        // Deduplicate against pending work for the same revision.
        const pending = w.jobs.find((j) => j.scene_id === sceneId && j.input_revision === scene.revision && j.task === job.task && j.provider_id === job.provider_id && j.prompt_version === job.prompt_version && j.schema_version === job.schema_version && j.order_sensitive === job.order_sensitive && (!job.order_sensitive || j.input_structure_revision === w.project!.structure_revision) && (j.state === 'queued' || j.state === 'running'));
        if (pending) return JSON.parse(JSON.stringify(pending)) as AnalysisJob;
        const reruns = w.jobs.filter((j) => j.scene_id === sceneId && j.input_revision === scene.revision && j.idempotency_key.includes('|rerun-')).length;
        const idem = `${sceneId}|${scene.revision}|${w.project!.structure_revision}|${job.task}|${job.provider_id}|${job.prompt_version}|${job.schema_version}|rerun-${reruns + 1}`;
        const created: AnalysisJob = {
          job_id: job.job_id, project_id: w.project!.project_id, scene_id: sceneId,
          input_revision: scene.revision, input_structure_revision: w.project!.structure_revision,
          task: job.task, provider_id: job.provider_id, prompt_version: job.prompt_version,
          schema_version: job.schema_version, idempotency_key: idem, state: 'queued',
          attempts: 0, error: null, order_sensitive: job.order_sensitive,
          attempt_token: null, created_at: Date.now(), updated_at: Date.now(),
        };
        w.jobs.push(created);
        return JSON.parse(JSON.stringify(created)) as AnalysisJob;
      });
    },
    async setFactReview(factId, reviewStatus) {
      return staged(async (w) => {
        const fact = w.facts.find((f) => f.fact_id === factId);
        if (!fact) throw new RepoError(`not found: fact ${factId}`, 'not_found');
        fact.review_status = reviewStatus; // the author's decision — reindex never touches it
      });
    },
    async cancelJob(jobId, attemptToken) {
      return staged(async (w) => {
        const job = w.jobs.find((j) => j.job_id === jobId);
        if (!job || !(job.state === 'queued' || job.state === 'running')) {
          throw new RepoError(`conflict: job ${jobId} is not cancellable`, 'conflict');
        }
        if (attemptToken !== undefined && job.attempt_token !== attemptToken) throw new RepoError('conflict: obsolete cancellation attempt', 'conflict');
        job.state = 'cancelled';
        job.updated_at = Date.now();
      });
    },

    async appendManuscript(plan,expectedStructureRevision) {
      validateManuscriptPlan(plan);
      return staged(async(w,saves)=>{
        const p=requireProject(w);if(p.structure_revision!==expectedStructureRevision)throw new RepoError('stale structure: manuscript changed','stale_structure');
        const ids=new Set([...w.chapters.map(c=>c.chapter_id),...w.scenes.map(s=>s.scene_id)]);
        const existingBlocks=new Set(w.scenes.flatMap(s=>s.head_json?blocksFromDoc(parseDoc(s.head_json)!).map(b=>b.uid):[]));
        for(const c of plan.chapters)for(const s of c.scenes)for(const b of blocksFromDoc(parseDoc(s.head_json)!))if(existingBlocks.has(b.uid))throw new RepoError('validation: imported block identity already exists','validation');
        const start=Math.max(-1,...w.chapters.map(c=>c.order_index))+1;
        p.structure_revision++;
        for(const [ci,c] of plan.chapters.entries()){
          if(ids.has(c.chapter_id))throw new RepoError('validation: duplicate chapter','validation');ids.add(c.chapter_id);
          w.chapters.push({chapter_id:c.chapter_id,project_id:p.project_id,title:c.title,order_index:start+ci,deleted:false});
          for(const [si,s] of c.scenes.entries()){
            if(ids.has(s.scene_id))throw new RepoError('validation: duplicate scene','validation');ids.add(s.scene_id);
            const scene:Scene={scene_id:s.scene_id,chapter_id:c.chapter_id,title:s.title,order_index:si,revision:0,content_hash:null,head_json:null,plain_text:null,deleted:false,updated_at:Date.now()};w.scenes.push(scene);
            await commitHeadInto(w,saves,scene,0,s.head_json,plainTextOfDoc(s.head_json),{job_id:crypto.randomUUID(),task:'scene_extraction',provider_id:'mock-fixture',prompt_version:'mock-p1',schema_version:'1.0',order_sensitive:false});
          }
        }
        p.updated_at=Date.now();return plan.chapters[0].scenes[0].scene_id;
      });
    },
    async writeRecoveryDraft(draft) {
      validateRecoveryDraft(draft);
      return staged(async w=>{
        const project=requireProject(w);
        if(draft.kind==='workspace'?draft.target_id!==project.project_id:!w.scenes.some(s=>s.scene_id===draft.target_id))throw new RepoError('recovery target not in this project','validation');
        if(draft.kind==='workspace'&&draft.payload_json!==null)preserveLibrary((w.workspace??newWorkspace()).document,validateWorkspace(JSON.parse(draft.payload_json)));
        w.recovery??=[];const old=w.recovery.find(r=>recoveryKey(r)===recoveryKey(draft));
        if(old&&(old.generation>draft.generation||(old.generation===draft.generation&&draft.payload_json!==null)))return;
        const next=structuredClone({...draft,updated_at:Date.now()});if(old)Object.assign(old,next);else w.recovery.push(next);
      });
    },
    async listRecoveryDrafts() { requireProject(db);return structuredClone((db.recovery??[]).filter(r=>r.payload_json!==null).sort((a,b)=>b.updated_at-a.updated_at)); },
    async changeReference(expectedRevision, action) {
      return staged(async w=>{
        const project=requireProject(w),current=w.workspace??newWorkspace();
        if(current.revision!==expectedRevision)throw new RepoError('stale write: workspace changed','stale_write');
        const base=structuredClone(current.document);
        // Compact only events already durably copied into the repository outbox.
        // Their outstanding targets remain there, including across exports.
        if(base.documentation.library&&base.documentation.library.changes.length>=1000){const copied=new Set((w.maintenance??emptyMaintenance()).roots.map(r=>r.id));base.documentation.library.changes=base.documentation.library.changes.filter(e=>!copied.has(e.event_id));}
        const changed=await applyReferenceAction(base,action,project.project_id),document=validateWorkspace(changed);
        validateWorkspaceReferences(document,{project,scenes:w.scenes,entities:w.entities,chapters:w.chapters,facts:w.facts},w.snapshots);
        await validateWorkspaceSourceContracts(document,{project_id:project.project_id,scenes:w.scenes,snapshots:w.snapshots,references:document.documentation.references,messages:document.messages});
        if(JSON.stringify(document)===JSON.stringify(current.document))return structuredClone(current);
        if(action.kind==='purge')for(const r of w.recovery??[])if(r.kind==='workspace')r.payload_json=null;
        w.workspace={revision:current.revision+1,document};return structuredClone(w.workspace);
      });
    },
    async maintenanceStatus(){requireProject(db);return maintenanceStatus(db.maintenance??emptyMaintenance());},
    async planMaintenance(page){return staged(async w=>{requireProject(w);planMaintenancePage(w.maintenance??=emptyMaintenance(),page,stateToProjectState(w));});},
    async claimMaintenance(){return staged(async w=>{requireProject(w);return claimMaintenance(w.maintenance??=emptyMaintenance());});},
    async controlMaintenance(control){return staged(async w=>{requireProject(w);controlMaintenance(w.maintenance??=emptyMaintenance(),control);});},
    async finishMaintenance(claim,expectedRevision,document){
      const validated=validateWorkspace(document);
      return staged(async w=>{
        const project=requireProject(w),current=w.workspace??newWorkspace(),ledger=w.maintenance??=emptyMaintenance();
        requireMaintenanceClaim(ledger,claim);
        if(current.revision!==expectedRevision)throw new RepoError('stale write: notebook changed during recheck','stale_write');
        preserveReferenceDocuments(current.document,validated);preserveMessageIdentity(current.document,validated);
        // Maintenance is documentation, never a new author conversation/decision.
        if(JSON.stringify(current.document.messages)!==JSON.stringify(validated.messages)||
          JSON.stringify([...maintenanceDecisions(current.document)])!==JSON.stringify([...maintenanceDecisions(validated)])||
          JSON.stringify(Object.entries(current.document.brief).filter(([,e])=>e?.status==='decided'))!==JSON.stringify(Object.entries(validated.brief).filter(([,e])=>e?.status==='decided')))
          throw new RepoError('validation: recheck cannot create or replace an author decision','validation');
        validateWorkspaceReferences(validated,{project,scenes:w.scenes,entities:w.entities,chapters:w.chapters,facts:w.facts},w.snapshots);
        await validateWorkspaceSourceContracts(validated,{project_id:project.project_id,scenes:w.scenes,snapshots:w.snapshots,references:validated.documentation.references,messages:validated.messages});
        finishMaintenance(ledger,claim,current.document,validated,stateToProjectState(w));
        w.workspace={revision:current.revision+1,document:validated};
        return structuredClone(w.workspace);
      });
    },
    async saveProofPreferences(expectedRevision, preferences) {
      const validated=validateProofPreferences(preferences);
      return staged(async w=>{
        requireProject(w);const current=w.proofreading??newProofPreferences();
        if(current.revision!==expectedRevision)throw new RepoError('stale write: proofreading preferences changed','stale_write');
        if(JSON.stringify(current.preferences)===JSON.stringify(validated))return structuredClone(current);
        if(current.revision>=Number.MAX_SAFE_INTEGER)throw new RepoError('validation: preference revision exhausted','validation');
        w.proofreading={revision:current.revision+1,preferences:validated};return structuredClone(w.proofreading);
      },true);
    },
    async saveWorkspace(expectedRevision, document) {
      const validated = validateWorkspace(document);
      return staged(async w => {
        requireProject(w);
        const current = w.workspace ?? newWorkspace();
        if(current.revision !== expectedRevision) throw new RepoError("stale write: workspace changed", "stale_write");
        preserveReferenceDocuments(current.document,validated);
        preserveMessageIdentity(current.document,validated);
        validateWorkspaceReferences(validated,{project:requireProject(w),scenes:w.scenes,entities:w.entities,chapters:w.chapters,facts:w.facts},w.snapshots);
        await validateWorkspaceSourceContracts(validated,{project_id:requireProject(w).project_id,scenes:w.scenes,snapshots:w.snapshots,references:validated.documentation.references,messages:validated.messages});
        w.workspace = {revision:current.revision+1, document:validated};
        return structuredClone(w.workspace);
      });
    },

    async exportProject() {
      requireProject(db);
      return structuredClone({
        format: 'novel-editor-project', format_version: 1, exported_at: Date.now(), proofreading:db.proofreading??newProofPreferences(),
        maintenance: importMaintenance(db.maintenance??emptyMaintenance(),db.project!.project_id),
        activity: db.activity??[], focus_intervals:db.focus_intervals??[], workspace: db.workspace ?? newWorkspace(), project: db.project, chapters: db.chapters, scenes: db.scenes, snapshots: db.snapshots,
        jobs: db.jobs, entities: db.entities, facts: db.facts, supports: db.supports, summaries: db.summaries,
      });
    },
    async importProject(bundle, _newPath) {
      // Transport-specific: the memory adapter has no filesystem; importing
      // REPLACES the in-memory database. Native import always publishes a new
      // destination file and leaves the active project untouched — the
      // asymmetry is documented and covered by contract tests.
      const imported = await staged(async (w) => {
        const b = structuredClone(bundle) as { proofreading?:ProofPreferenceEnvelope; maintenance?:MaintenanceLedger; activity?:WritingActivity[];focus_intervals?:FocusInterval[];workspace?: WorkspaceEnvelope; format?: string; project?: Project; chapters?: Chapter[]; scenes?: Scene[]; snapshots?: SceneSnapshot[]; jobs?: AnalysisJob[]; entities?: DerivedEntity[]; facts?: DerivedFact[]; supports?: FactSupport[]; summaries?: SceneSummary[] };
        if (b.format !== 'novel-editor-project') throw new RepoError('validation: unknown format', 'validation');
        if (!b.project) throw new RepoError('validation: missing project', 'validation');
        w.proofreading=b.proofreading==null?newProofPreferences():validateProofEnvelope(b.proofreading);
        w.workspace = b.workspace ? { revision:b.workspace.revision, document:validateWorkspace(b.workspace.document) } : newWorkspace();
        w.chapter_operations=[]; w.recovery = []; w.activity=structuredClone(b.activity??[]); w.focus_intervals=structuredClone(b.focus_intervals??[]);
        validateProgressImport(w.activity,w.focus_intervals,b.snapshots??[]);
        w.maintenance=importMaintenance(b.maintenance,b.project.project_id);
        w.project = b.project; w.chapters = b.chapters ?? []; w.scenes = b.scenes ?? [];
        w.snapshots = b.snapshots ?? []; w.jobs = (b.jobs ?? []).map(j => ({ ...j, attempt_token: null, state: j.state === 'running' || j.state === 'queued' ? 'cancelled' as const : j.state })); w.entities = b.entities ?? [];
        w.facts = b.facts ?? []; w.supports = b.supports ?? []; w.summaries = b.summaries ?? [];
        validateWorkspaceReferences(w.workspace!.document,{project:requireProject(w),scenes:w.scenes,entities:w.entities,chapters:w.chapters,facts:w.facts},w.snapshots);
        await validateWorkspaceSourceContracts(w.workspace!.document,{project_id:requireProject(w).project_id,scenes:w.scenes,snapshots:w.snapshots,references:w.workspace!.document.documentation.references,messages:w.workspace!.document.messages});
        if(b.maintenance===undefined||b.maintenance===null)w.maintenance=bootstrapMaintenance(stateToProjectState(w));
        validateMaintenanceSources(w.maintenance,stateToProjectState(w),w.snapshots);
        return { ...w.project };
      },true);
      sessionGeneration += 1;
      return imported;
    },
    async backupProject(_dest) {
      throw new RepoError('conflict: the browser mock cannot create durable backups', 'conflict');
    },
    async checkIntegrity() {
      return db.project !== null;
    },
    async correctFactValue(factId, authorValue, authorNote) {
      return staged(async (w) => {
        const fact = w.facts.find((f) => f.fact_id === factId);
        if (!fact) throw new RepoError(`not found: fact ${factId}`, 'not_found');
        fact.author_value = authorValue; // the author's correction — reindex never touches it
        fact.author_note = authorNote;
      });
    },
    async resolveEntityCandidate(entityId, mergeInto, undo = false) {
      return staged(async (w) => {
        const source = w.entities.find(e => e.entity_id === entityId);
        if (!source) throw new RepoError('not found: identity', 'not_found');
        if (undo) { source.identity_target = null; source.author_separated = false; return; }
        if (mergeInto === null) { source.identity_target = null; source.author_separated = true; return; }
        const target = w.entities.find(e => e.entity_id === mergeInto);
        if (!target || target.kind !== source.kind || target.project_id !== source.project_id) throw new RepoError('validation: incompatible identity target', 'validation');
        const visited = new Set([entityId]); let cursor: DerivedEntity | undefined = target;
        while (cursor) {
          if (visited.has(cursor.entity_id)) throw new RepoError('validation: identity association cycle', 'validation');
          visited.add(cursor.entity_id);
          cursor = cursor.identity_target ? w.entities.find(e => e.entity_id === cursor!.identity_target) : undefined;
        }
        // Do not rewrite extracted subject/holder IDs: undo stays lossless.
        source.identity_target = target.entity_id; source.author_separated = false;
      });
    },
    forSession() {
      const origin = sessionGeneration;
      return new Proxy(repo, { get(target, key) {
        const value = Reflect.get(target, key);
        if (typeof value !== 'function') return value;
        return (...args: unknown[]) => {
          if (origin !== sessionGeneration) return Promise.reject(new RepoError('conflict: stale project session', 'conflict'));
          if (['createProject','openProject','importProject','closeProject'].includes(String(key))) return Promise.reject(new RepoError('conflict: bound analysis handle cannot replace projects', 'conflict'));
          return value.apply(target, args);
        };
      } });
    },
  };
  return repo;
}
