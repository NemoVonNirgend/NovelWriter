import type { ProofPreferenceEnvelope } from './proofPreferences';
import type { WorkspaceEnvelope } from './workspace';
// Domain types mirrored across the native boundary, aligned with the handoff
// contracts (extraction.schema.json "1.0", source_anchor shape, 001_foundation
// vocabulary). IDs are opaque strings; order lives in order_index fields,
// never in the IDs themselves.

export type EntityKind = 'character' | 'place' | 'item' | 'organization' | 'other';
export type EpistemicScope = 'explicit_narration' | 'character_belief' | 'reported_claim' | 'inference';
export type ReviewStatus = 'provisional' | 'confirmed' | 'disputed' | 'superseded';

export interface Project {
  project_id: string;
  name: string;
  structure_revision: number;
  created_at: number;
  updated_at: number;
}

export interface Chapter {
  chapter_id: string;
  project_id: string;
  title: string;
  order_index: number;
  deleted: boolean;
}

export interface Scene {
  scene_id: string;
  chapter_id: string;
  title: string;
  order_index: number;
  /** 0 = structural placeholder, no committed text yet. */
  revision: number;
  content_hash: string | null;
  head_json: string | null;
  plain_text: string | null;
  deleted: boolean;
  updated_at: number | null;
}

export interface SceneSnapshot {
  scene_id: string;
  revision: number;
  head_json: string;
  plain_text: string;
  content_hash: string;
  saved_at: number;
}

/** 'declined' (C06): a provider refusal is a legitimate terminal outcome —
 *  distinct from failure, no retry burning. */
export type JobState = 'queued' | 'running' | 'succeeded' | 'failed' | 'declined' | 'cancelled' | 'obsolete';

export interface AnalysisJob {
  job_id: string;
  project_id: string;
  scene_id: string;
  input_revision: number;
  input_structure_revision: number;
  task: string;
  provider_id: string;
  prompt_version: string;
  schema_version: string;
  idempotency_key: string;
  state: JobState;
  attempts: number;
  error: string | null;
  order_sensitive: boolean;
  /** MP03: identity of the current attempt; stale tokens are rejected even
   *  when every persistent ID coincides (reopened copy reclaiming a job). */
  attempt_token: string | null;
  created_at: number;
  updated_at: number;
}

/** Durable evidence anchor, contract shape (fixtures/source_anchors.json).
 *  start/end_utf16 are code-unit offsets within the start/end block's own text
 *  projection. resolution_status tracks the anchor lifecycle. */
export interface EvidenceAnchor {
  anchor_id: string;
  project_id: string;
  scene_id: string;
  scene_revision: number;
  start_block_id: string;
  end_block_id: string;
  start_utf16: number;
  end_utf16: number;
  exact_quote: string;
  prefix: string;
  suffix: string;
  source_content_hash: string;
  resolution_status: 'exact' | 'relocated' | 'stale' | 'ambiguous' | 'source_removed';
}

export interface DerivedEntity {
  entity_id: string;
  project_id: string;
  name: string;
  kind: EntityKind;
  aliases: string[];
  description: string | null;
  origin_job: string;
  first_seen_anchor: EvidenceAnchor | null;
  first_seen_revision: number;
  review_status: ReviewStatus;
  stale: boolean;
  /** MP02: the author explicitly separated this identity from same-name
   *  candidates; excluded from automatic name association forever. */
  author_separated: boolean;
  /** Reversible author association. Extracted facts keep their original identity. */
  identity_target?: string | null;
}

export interface DerivedFact {
  fact_id: string;
  project_id: string;
  scene_id: string;
  input_revision: number;
  job_id: string;
  subject_entity_id: string;
  subject_name: string;
  predicate: string;
  value: string;
  epistemic_scope: EpistemicScope;
  holder_key: string | null;
  time_label: string | null;
  anchor: EvidenceAnchor;
  /** MP02: durable holder entity (resolved through the extraction key map). */
  holder_entity_id: string | null;
  /** MP04: the author's corrected value/note — never overwritten by reindex. */
  author_value: string | null;
  author_note: string | null;
  review_status: ReviewStatus;
  stale: boolean;
  created_at: number;
}

/** C05: one evidence passage supporting a fact, with its OWN provenance.
 *  Invalidation is per support; a fact stands while any support is live. */
export interface FactSupport {
  /** Full trusted locator; null for older evidence without enough metadata. */
  anchor?: EvidenceAnchor | null;
  support_id: string;
  fact_id: string;
  scene_id: string;
  scene_revision: number;
  block_id: string;
  exact_quote: string;
  content_hash: string;
  job_id: string;
  provider_id: string;
  prompt_version: string;
  schema_version: string;
  stale: boolean;
  created_at: number;
}

/** Provisional narrative function, validated against one immutable scene. */
export interface ExtractedBeat {
  id: string;
  description: string;
  functions: string[];
  sources: EvidenceAnchor[];
}
export interface SceneSummary {
  beats?: ExtractedBeat[];
  scene_id: string;
  input_revision: number;
  job_id: string;
  summary: string;
  summary_evidence: Quote[];
  provider_id: string;
  stale: boolean;
  created_at: number;
}

export interface SaveOutcome {
  scene_id: string;
  revision: number;
  saved_at: number;
  /** SC02 reconciliation: true when this call recovered a save whose staged
   *  write had already been published but whose acknowledgment was lost
   *  (post-commit ack failure). The returned revision is the committed one;
   *  no new snapshot or revision was created. Memory adapter only — the
   *  native bridge reports ack loss as a plain storage error and recovers
   *  through state refresh, never by re-writing. */
  reconciled?: boolean;
  /** C06: true when the canonical content was already stored at the expected
   *  revision — acknowledged WITHOUT a new revision, snapshot, or job
   *  invalidation. Generation acknowledgment and storage equality are
   *  separate responsibilities; a no-op ack still acknowledges generations. */
  no_op?: boolean;
}

export interface FtsHit {
  scene_id: string;
  snippet: string;
}

/** Import result: the imported project plus SC03.7 quarantine warnings
 *  (derived evidence whose provenance could not be verified against the
 *  referenced immutable snapshot — imported as provisional, never trusted).
 *  Native only; the memory adapter has no publication path and returns a bare
 *  Project. */
export type ImportOutcome = Project & { warnings?: string[] };

/** Everything the UI needs, refreshed atomically after mutations. */
export interface ProjectState {
  proofreading?: ProofPreferenceEnvelope;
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

export interface JobSpec {
  job_id: string;
  task: string;
  provider_id: string;
  prompt_version: string;
  schema_version: string;
  order_sensitive: boolean;
}

// ---------- extraction contract ("1.0") ----------

export interface Quote {
  block_id: string;
  exact_quote: string;
  prefix: string;
  suffix: string;
}

/** Raw model-side extraction result. Strict shape only: the validator rejects
 *  unknown fields, then the application enriches and assigns durable IDs. */
export interface ExtractionResult {
  schema_version: string;
  project_id: string;
  scene_id: string;
  scene_revision: number;
  source_content_hash: string;
  summary: string;
  summary_evidence: Quote[];
  entities: Array<{
    key: string;
    known_entity_id: string | null;
    name: string;
    kind: EntityKind;
  }>;
  facts: Array<{
    key: string;
    subject_key: string;
    predicate: string;
    value: string;
    epistemic_scope: EpistemicScope;
    holder_key: string | null;
    time_label: string | null;
    evidence: Quote[];
  }>;
  beats: Array<{
    key: string;
    description: string;
    functions: string[];
    evidence: Quote[];
  }>;
}

/** Extraction result after validation + enrichment: anchors built, app-assigned
 *  provenance attached. This is what complete_job persists. */
export interface EnrichedExtraction {
  schema_version: string;
  project_id: string;
  scene_id: string;
  scene_revision: number;
  source_content_hash: string;
  summary: string;
  summary_evidence: Quote[];
  entities: Array<{
    key: string;
    known_entity_id: string | null;
    name: string;
    kind: EntityKind;
    first_seen_anchor: EvidenceAnchor | null;
    first_seen_revision: number;
  }>;
  facts: Array<{
    key: string;
    subject_key: string;
    predicate: string;
    value: string;
    epistemic_scope: EpistemicScope;
    holder_key: string | null;
    time_label: string | null;
    evidence: Quote[];
    anchor: EvidenceAnchor;
  }>;
  beats: ExtractionResult['beats'];
}

export const EXTRACTION_TASK = 'scene_extraction';
export const PROVIDER_MOCK = 'mock-fixture';
export const PROMPT_VERSION = 'mock-p1';
export const SCHEMA_VERSION = '1.0';
