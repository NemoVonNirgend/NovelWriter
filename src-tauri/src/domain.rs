// Domain types shared across the native command boundary.
// The extraction-facing shapes follow contracts/extraction.schema.json ("1.0"):
// the model proposes LOCAL KEYS and quotes; the application assigns persistent
// IDs and review status, and never persists model-set confirmation.

use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Project {
    pub project_id: String,
    pub name: String,
    pub structure_revision: i64,
    pub created_at: i64,
    pub updated_at: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Chapter {
    pub chapter_id: String,
    pub project_id: String,
    pub title: String,
    pub order_index: i64,
    pub deleted: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Scene {
    pub scene_id: String,
    pub chapter_id: String,
    pub title: String,
    pub order_index: i64,
    /// Current revision. 0 means the scene exists structurally but has no committed text.
    pub revision: i64,
    pub content_hash: Option<String>,
    pub head_json: Option<String>,
    pub plain_text: Option<String>,
    pub deleted: bool,
    pub updated_at: Option<i64>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SceneSnapshot {
    pub scene_id: String,
    pub revision: i64,
    pub head_json: String,
    pub plain_text: String,
    pub content_hash: String,
    pub saved_at: i64,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum JobState {
    Queued,
    Running,
    Succeeded,
    Failed,
    /// C06: a provider refusal (e.g. the fixture provider's bounded output) is
    /// a legitimate TERMINAL outcome — distinct from failure, no retry burning.
    Declined,
    Cancelled,
    Obsolete,
}

impl JobState {
    pub fn as_str(self) -> &'static str {
        match self {
            JobState::Queued => "queued",
            JobState::Running => "running",
            JobState::Succeeded => "succeeded",
            JobState::Failed => "failed",
            JobState::Declined => "declined",
            JobState::Cancelled => "cancelled",
            JobState::Obsolete => "obsolete",
        }
    }
    pub fn parse(s: &str) -> Option<Self> {
        Some(match s {
            "queued" => JobState::Queued,
            "running" => JobState::Running,
            "succeeded" => JobState::Succeeded,
            "failed" => JobState::Failed,
            "declined" => JobState::Declined,
            "cancelled" => JobState::Cancelled,
            "obsolete" => JobState::Obsolete,
            _ => return None,
        })
    }
}

#[derive(Debug, Clone, Serialize)]
pub struct AnalysisJob {
    pub job_id: String,
    pub project_id: String,
    pub scene_id: String,
    pub input_revision: i64,
    pub input_structure_revision: i64,
    pub task: String,
    pub provider_id: String,
    pub prompt_version: String,
    pub schema_version: String,
    pub idempotency_key: String,
    pub state: JobState,
    pub attempts: i64,
    pub error: Option<String>,
    pub order_sensitive: bool,
    /// MP03: per-claim identity of the current attempt; stale attempt tokens
    /// are rejected even when every persistent ID coincides.
    pub attempt_token: Option<String>,
    pub created_at: i64,
    pub updated_at: i64,
}

// ---------- extraction contract (schema_version "1.0") ----------

/// Quote locator inside one block: block_id + exact text with prefix/suffix
/// context. Validated against the committed snapshot before persistence.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Quote {
    pub block_id: String,
    pub exact_quote: String,
    #[serde(default)]
    pub prefix: String,
    #[serde(default)]
    pub suffix: String,
}

/// Model-contract entity plus application-enriched fields (built by the TS
/// validation pipeline AFTER the raw result passed the strict contract check;
/// the model itself can never set them).
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct EntityInput {
    pub key: String,
    pub known_entity_id: Option<String>,
    pub name: String,
    pub kind: String,
    #[serde(default)]
    pub first_seen_anchor: Option<serde_json::Value>,
    #[serde(default)]
    pub first_seen_revision: Option<i64>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct FactInput {
    pub key: String,
    pub subject_key: String,
    pub predicate: String,
    pub value: String,
    pub epistemic_scope: String,
    pub holder_key: Option<String>,
    pub time_label: Option<String>,
    pub evidence: Vec<Quote>,
    /// Application-built durable anchor (contract anchor shape).
    #[serde(default)]
    pub anchor: Option<serde_json::Value>,
}

/// Extraction proposals. Every evidence locator is revalidated at completion.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ExtractionResult {
    pub schema_version: String,
    pub project_id: String,
    pub scene_id: String,
    pub scene_revision: i64,
    pub source_content_hash: String,
    pub summary: String,
    pub summary_evidence: Vec<Quote>,
    pub entities: Vec<EntityInput>,
    pub facts: Vec<FactInput>,
    #[serde(default)]
    pub beats: Vec<serde_json::Value>,
}

// ---------- derived rows ----------

#[derive(Debug, Clone, Serialize)]
pub struct DerivedEntityRow {
    pub entity_id: String,
    pub project_id: String,
    pub name: String,
    pub kind: String,
    #[serde(default)]
    pub aliases: Vec<String>,
    pub description: Option<String>,
    pub origin_job: String,
    pub first_seen_anchor: serde_json::Value,
    pub first_seen_revision: i64,
    pub review_status: String,
    pub stale: bool,
    /// MP02: the author explicitly separated this identity from same-name
    /// candidates; excluded from automatic name association forever.
    pub author_separated: bool,
    pub identity_target: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
pub struct DerivedFactRow {
    pub fact_id: String,
    pub project_id: String,
    pub scene_id: String,
    pub input_revision: i64,
    pub job_id: String,
    pub subject_entity_id: String,
    pub subject_name: String,
    pub predicate: String,
    pub value: String,
    pub epistemic_scope: String,
    pub holder_key: Option<String>,
    pub time_label: Option<String>,
    /// Contract-shaped EvidenceAnchor JSON.
    pub anchor: serde_json::Value,
    /// MP02: durable holder entity (resolved through the extraction key map);
    /// holder_key remains the model-local string for provenance.
    pub holder_entity_id: Option<String>,
    /// MP04: the author's corrected value/note — never overwritten by reindex.
    pub author_value: Option<String>,
    pub author_note: Option<String>,
    pub review_status: String,
    pub stale: bool,
    pub created_at: i64,
}

/// C05: one evidence passage supporting a fact, with its OWN provenance —
/// invalidation is per support, and a fact stands while any support is live.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct FactSupportRow {
    #[serde(default)]
    pub anchor: Option<serde_json::Value>,
    pub support_id: String,
    pub fact_id: String,
    pub scene_id: String,
    pub scene_revision: i64,
    pub block_id: String,
    pub exact_quote: String,
    pub content_hash: String,
    pub job_id: String,
    pub provider_id: String,
    pub prompt_version: String,
    pub schema_version: String,
    pub stale: bool,
    pub created_at: i64,
}

#[derive(Debug, Clone, Serialize)]
pub struct SceneSummaryRow {
    pub beats: serde_json::Value,
    pub scene_id: String,
    pub input_revision: i64,
    pub job_id: String,
    pub summary: String,
    pub summary_evidence: serde_json::Value,
    pub provider_id: String,
    pub stale: bool,
    pub created_at: i64,
}

#[derive(Debug, Clone, Serialize)]
pub struct SaveOutcome {
    pub scene_id: String,
    pub revision: i64,
    pub saved_at: i64,
    /// C06: identical canonical content at the expected revision —
    /// acknowledged without a new revision, snapshot, or job invalidation.
    #[serde(default)]
    pub no_op: bool,
}

#[derive(Debug, Clone, Serialize)]
pub struct FtsHit {
    pub scene_id: String,
    pub snippet: String,
}

/// Errors crossing the Tauri boundary as user-visible strings.
#[derive(Debug, thiserror::Error)]
pub enum RepoError {
    #[error("stale write: stored revision {stored} does not match expected {expected}")]
    StaleWrite { stored: i64, expected: i64 },
    #[error("stale structure write: stored {stored} does not match expected {expected}")]
    StaleStructure { stored: i64, expected: i64 },
    #[error("not found: {0}")]
    NotFound(String),
    #[error("conflict: {0}")]
    Conflict(String),
    #[error("validation: {0}")]
    Validation(String),
    #[error("storage: {0}")]
    Storage(String),
}

impl From<rusqlite::Error> for RepoError {
    fn from(e: rusqlite::Error) -> Self {
        RepoError::Storage(e.to_string())
    }
}

impl serde::Serialize for RepoError {
    fn serialize<S: serde::Serializer>(&self, s: S) -> Result<S::Ok, S::Error> {
        s.serialize_str(&self.to_string())
    }
}

pub fn now_ms() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

pub fn sha256_hex(bytes: &[u8]) -> String {
    use sha2::{Digest, Sha256};
    let mut h = Sha256::new();
    h.update(bytes);
    let out = h.finalize();
    let mut s = String::with_capacity(64);
    for b in out.iter() {
        s.push_str(&format!("{b:02x}"));
    }
    s
}

/// Canonical content hash convention (matches checks/validate_package.py):
/// sha256 over the editor JSON serialized with sorted keys, compact separators,
/// UTF-8 literals (serde_json::Value with the default BTreeMap map type).
pub fn canonical_doc_hash(head_json: &str) -> Result<(String, String), RepoError> {
    let value: serde_json::Value =
        serde_json::from_str(head_json).map_err(|e| RepoError::Validation(format!("document is not valid JSON: {e}")))?;
    let canonical = serde_json::to_string(&value)
        .map_err(|e| RepoError::Validation(format!("canonical serialization failed: {e}")))?;
    Ok((canonical.clone(), sha256_hex(canonical.as_bytes())))
}
