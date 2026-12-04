// Domain operations over a project database. Every multi-step mutation runs in
// one transaction. This module is storage + invariants only; it never interprets
// manuscript meaning and never trusts extraction content beyond structural checks.

use crate::domain::*;
use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};

// ---------- helpers ----------

fn row_project(r: &rusqlite::Row) -> rusqlite::Result<Project> {
    Ok(Project {
        project_id: r.get(0)?,
        name: r.get(1)?,
        structure_revision: r.get(2)?,
        created_at: r.get(3)?,
        updated_at: r.get(4)?,
    })
}

fn row_chapter(r: &rusqlite::Row) -> rusqlite::Result<Chapter> {
    Ok(Chapter {
        chapter_id: r.get(0)?,
        project_id: r.get(1)?,
        title: r.get(2)?,
        order_index: r.get(3)?,
        deleted: r.get::<_, i64>(4)? != 0,
    })
}

fn row_scene(r: &rusqlite::Row) -> rusqlite::Result<Scene> {
    Ok(Scene {
        scene_id: r.get(0)?,
        chapter_id: r.get(1)?,
        title: r.get(2)?,
        order_index: r.get(3)?,
        revision: r.get(4)?,
        content_hash: r.get(5)?,
        head_json: r.get(6)?,
        plain_text: r.get(7)?,
        deleted: r.get::<_, i64>(8)? != 0,
        updated_at: r.get(9)?,
    })
}

fn row_job(r: &rusqlite::Row) -> rusqlite::Result<AnalysisJob> {
    Ok(AnalysisJob {
        job_id: r.get(0)?,
        project_id: r.get(1)?,
        scene_id: r.get(2)?,
        input_revision: r.get(3)?,
        input_structure_revision: r.get(4)?,
        task: r.get(5)?,
        provider_id: r.get(6)?,
        prompt_version: r.get(7)?,
        schema_version: r.get(8)?,
        idempotency_key: r.get(9)?,
        order_sensitive: r.get::<_, i64>(10)? != 0,
        state: JobState::parse(&r.get::<_, String>(11)?).unwrap_or(JobState::Failed),
        attempts: r.get(12)?,
        error: r.get(13)?,
        attempt_token: r.get(14)?,
        created_at: r.get(15)?,
        updated_at: r.get(16)?,
    })
}

const JOB_COLS: &str = "job_id, project_id, scene_id, input_revision, input_structure_revision, task, provider_id, prompt_version, schema_version, idempotency_key, order_sensitive, state, attempts, error, attempt_token, created_at, updated_at";

// ---------- project ----------

pub fn create_project(conn: &Connection, project_id: &str, name: &str) -> Result<Project, RepoError> {
    let now = now_ms();
    conn.execute(
        "INSERT INTO project (project_id, name, structure_revision, created_at, updated_at) VALUES (?1, ?2, 1, ?3, ?3)",
        params![project_id, name, now],
    )?;
    Ok(Project { project_id: project_id.into(), name: name.into(), structure_revision: 1, created_at: now, updated_at: now })
}

/// The book's title. It is independent of the file name and of chapter
/// structure, so it neither moves the file nor bumps `structure_revision`.
pub fn rename_project(conn: &Connection, name: &str) -> Result<Project, RepoError> {
    let name = name.trim();
    if name.is_empty() || name.chars().count() > 200 || name.chars().any(char::is_control) {
        return Err(RepoError::Validation("book title must be 1 to 200 characters on one line".into()));
    }
    let n = conn.execute("UPDATE project SET name = ?1, updated_at = ?2", params![name, now_ms()])?;
    if n == 0 { return Err(RepoError::NotFound("no project row in this database".into())); }
    get_project(conn)
}

pub fn get_project(conn: &Connection) -> Result<Project, RepoError> {
    conn.query_row("SELECT project_id, name, structure_revision, created_at, updated_at FROM project LIMIT 1", [], row_project)
        .optional()?
        .ok_or_else(|| RepoError::NotFound("no project row in this database".into()))
}

fn touch_project(conn: &Connection, now: i64) -> Result<(), RepoError> {
    conn.execute("UPDATE project SET updated_at = ?1", params![now])?;
    Ok(())
}

// ---------- structure ----------

pub fn create_chapter(conn: &Connection, chapter_id: &str, title: &str) -> Result<Chapter, RepoError> {
    let project = get_project(conn)?;
    let next: i64 = conn.query_row(
        "SELECT COALESCE(MAX(order_index) + 1, 0) FROM chapter WHERE project_id = ?1",
        params![project.project_id], |r| r.get(0))?;
    let tx = conn.unchecked_transaction()?;
    tx.execute(
        "INSERT INTO chapter (chapter_id, project_id, title, order_index) VALUES (?1, ?2, ?3, ?4)",
        params![chapter_id, project.project_id, title, next])?;
    bump_structure_tx(&tx, now_ms())?;
    tx.commit()?;
    Ok(Chapter { chapter_id: chapter_id.into(), project_id: project.project_id, title: title.into(), order_index: next, deleted: false })
}

pub fn rename_chapter(conn: &Connection, chapter_id: &str, title: &str) -> Result<(), RepoError> {
    let n = conn.execute("UPDATE chapter SET title = ?2 WHERE chapter_id = ?1", params![chapter_id, title])?;
    if n == 0 { return Err(RepoError::NotFound(format!("chapter {chapter_id}"))); }
    Ok(())
}

/// Soft delete: chapter and its scenes are tombstoned; derived evidence goes stale.
pub fn delete_chapter(conn: &Connection, chapter_id: &str) -> Result<(), RepoError> {
    let now = now_ms();
    let tx = conn.unchecked_transaction()?;
    let scene_ids: Vec<String> = {
        let mut stmt = tx.prepare("SELECT scene_id FROM scene WHERE chapter_id = ?1")?;
        stmt.query_map(params![chapter_id], |r| r.get(0))?.collect::<Result<_, _>>()?
    };
    for sid in &scene_ids {
        tombstone_scene(&tx, sid, now)?;
        tx.execute("UPDATE scene SET deleted = 1, updated_at = ?2 WHERE scene_id = ?1", params![sid, now])?;
    }
    let n = tx.execute("UPDATE chapter SET deleted = 1 WHERE chapter_id = ?1 AND deleted = 0", params![chapter_id])?;
    if n == 0 {
        return Err(RepoError::NotFound(format!("chapter {chapter_id}")));
    }
    bump_structure_tx(&tx, now)?;
    tx.commit()?;
    Ok(())
}

/// Mark a scene's derived evidence stale and void its unfinished jobs. The
/// caller decides whether/how the scene row itself is flagged deleted.
fn tombstone_scene(conn: &Connection, scene_id: &str, now: i64) -> Result<(), RepoError> {
    conn.execute("UPDATE derived_fact SET stale = 1 WHERE scene_id = ?1", params![scene_id])?;
    conn.execute("UPDATE scene_summary SET stale = 1 WHERE scene_id = ?1", params![scene_id])?;
    // Jobs that have not finished against a deleted scene can never apply.
    conn.execute(
        "UPDATE analysis_job SET state = 'obsolete', updated_at = ?2 WHERE scene_id = ?1 AND state IN ('queued','running')",
        params![scene_id, now])?;
    Ok(())
}

pub fn create_scene(conn: &Connection, scene_id: &str, chapter_id: &str, title: &str) -> Result<Scene, RepoError> {
    let now = now_ms();
    let next: i64 = conn.query_row(
        "SELECT COALESCE(MAX(order_index) + 1, 0) FROM scene WHERE chapter_id = ?1",
        params![chapter_id], |r| r.get(0))?;
    let live_chapter: i64 = conn.query_row(
        "SELECT COUNT(*) FROM chapter WHERE chapter_id = ?1 AND deleted = 0", params![chapter_id], |r| r.get(0))?;
    if live_chapter == 0 { return Err(RepoError::NotFound(format!("live chapter {chapter_id}"))); }
    let tx = conn.unchecked_transaction()?;
    tx.execute(
        "INSERT INTO scene (scene_id, chapter_id, title, order_index, revision, updated_at) VALUES (?1, ?2, ?3, ?4, 0, ?5)",
        params![scene_id, chapter_id, title, next, now])?;
    bump_structure_tx(&tx, now)?;
    tx.commit()?;
    Ok(Scene { scene_id: scene_id.into(), chapter_id: chapter_id.into(), title: title.into(), order_index: next, revision: 0, content_hash: None, head_json: None, plain_text: None, deleted: false, updated_at: Some(now) })
}

pub fn rename_scene(conn: &Connection, scene_id: &str, title: &str) -> Result<(), RepoError> {
    let n = conn.execute("UPDATE scene SET title = ?2 WHERE scene_id = ?1", params![scene_id, title])?;
    if n == 0 { return Err(RepoError::NotFound(format!("scene {scene_id}"))); }
    Ok(())
}

pub fn delete_scene(conn: &Connection, scene_id: &str) -> Result<(), RepoError> {
    let now = now_ms();
    let tx = conn.unchecked_transaction()?;
    tombstone_scene(&tx, scene_id, now)?;
    let n = tx.execute("UPDATE scene SET deleted = 1 WHERE scene_id = ?1 AND deleted = 0", params![scene_id])?;
    if n == 0 { return Err(RepoError::NotFound(format!("scene {scene_id}"))); }
    bump_structure_tx(&tx, now)?;
    tx.commit()?;
    Ok(())
}

/// Reorder chapters. Order is metadata, never identity. Bumps structure_revision
/// with an expected-revision check so concurrent reorders cannot interleave.
pub fn reorder_chapters(conn: &Connection, ordered_ids: &[String], expected_structure_revision: i64) -> Result<i64, RepoError> {
    let now = now_ms();
    let tx = conn.unchecked_transaction()?;
    let stored: i64 = tx.query_row("SELECT structure_revision FROM project", [], |r| r.get(0))?;
    if stored != expected_structure_revision {
        return Err(RepoError::StaleStructure { stored, expected: expected_structure_revision });
    }
    let count: i64 = tx.query_row("SELECT COUNT(*) FROM chapter WHERE deleted = 0", [], |r| r.get(0))?;
    let unique = ordered_ids.iter().collect::<std::collections::HashSet<_>>();
    if ordered_ids.len() as i64 != count || unique.len() != ordered_ids.len() {
        return Err(RepoError::Validation(format!(
            "reorder list must be an exact unique permutation of {count} live chapters (got {} ids, {} unique)",
            ordered_ids.len(), unique.len())))?;
    }
    for (i, id) in ordered_ids.iter().enumerate() {
        let n = tx.execute("UPDATE chapter SET order_index = ?2 WHERE chapter_id = ?1 AND deleted = 0", params![id, i as i64])?;
        if n == 0 { return Err(RepoError::NotFound(format!("chapter {id}")))?; }
    }
    let new_rev = bump_structure_tx(&tx, now)?;
    tx.commit()?;
    Ok(new_rev)
}

/// Move a scene (possibly across chapters) and reorder within the target.
pub fn move_scene(conn: &Connection, scene_id: &str, to_chapter_id: &str, to_index: i64, expected_structure_revision: i64) -> Result<i64, RepoError> {
    let now = now_ms();
    let tx = conn.unchecked_transaction()?;
    let stored: i64 = tx.query_row("SELECT structure_revision FROM project", [], |r| r.get(0))?;
    if stored != expected_structure_revision {
        return Err(RepoError::StaleStructure { stored, expected: expected_structure_revision });
    }
    let from_chapter: String = tx.query_row(
        "SELECT chapter_id FROM scene WHERE scene_id = ?1 AND deleted = 0", params![scene_id], |r| r.get(0))?;
    let dest_live: i64 = tx.query_row(
        "SELECT COUNT(*) FROM chapter WHERE chapter_id = ?1 AND deleted = 0", params![to_chapter_id], |r| r.get(0))?;
    if dest_live == 0 { return Err(RepoError::NotFound(format!("live chapter {to_chapter_id}")))?; }
    // `to_index` is the scene's position among the destination's LIVE scenes
    // (the ones the author sees), not counting the moved scene. Deleted scenes
    // keep their relative place, and both chapters are renumbered 0..n so a
    // tombstone left by a delete or a join can never skew a later move.
    let ordered = |chapter: &str| -> Result<Vec<(String, bool)>, RepoError> {
        let mut stmt = tx.prepare("SELECT scene_id, deleted FROM scene WHERE chapter_id = ?1 AND scene_id != ?2 ORDER BY order_index, rowid")?;
        let rows = stmt.query_map(params![chapter, scene_id], |r| Ok((r.get::<_, String>(0)?, r.get::<_, i64>(1)? != 0)))?
            .collect::<Result<Vec<_>, _>>()?;
        Ok(rows)
    };
    let mut dest = ordered(to_chapter_id)?;
    let live: Vec<usize> = dest.iter().enumerate().filter(|(_, (_, deleted))| !deleted).map(|(i, _)| i).collect();
    if to_index < 0 || to_index as usize > live.len() {
        return Err(RepoError::Validation(format!("move index {to_index} out of bounds 0..={}", live.len())))?;
    }
    let at = live.get(to_index as usize).copied().unwrap_or(dest.len());
    dest.insert(at, (scene_id.to_string(), false));
    tx.execute("UPDATE scene SET chapter_id = ?2 WHERE scene_id = ?1", params![scene_id, to_chapter_id])?;
    for (i, (id, _)) in dest.iter().enumerate() {
        tx.execute("UPDATE scene SET order_index = ?2 WHERE scene_id = ?1 AND order_index != ?2", params![id, i as i64])?;
    }
    if from_chapter != to_chapter_id {
        for (i, (id, _)) in ordered(&from_chapter)?.iter().enumerate() {
            tx.execute("UPDATE scene SET order_index = ?2 WHERE scene_id = ?1 AND order_index != ?2", params![id, i as i64])?;
        }
    }
    let new_rev = bump_structure_tx(&tx, now)?;
    tx.commit()?;
    Ok(new_rev)
}

// ---------- canonical save ----------

/// Validate + commit one scene head inside an open transaction. Used by plain
/// saves, restores, split, and merge so every writer shares one code path:
/// stale-revision refusal, immutable snapshot, derived text (never trusted
/// from the renderer), FTS refresh, invalidation, job enqueue.
pub(crate) fn commit_head_tx(
    tx: &Connection,
    scene_id: &str,
    expected_revision: i64,
    head_json: &str,
    renderer_plain_text: &str,
    job: &JobSpec,
) -> Result<(i64, String, bool), RepoError> {
    let now = now_ms();
    let (canonical, derived_text, _blocks) = crate::docprofile::validate_and_project(head_json)?;
    if derived_text != renderer_plain_text {
        return Err(RepoError::Validation(format!(
            "renderer plain text does not match the canonical document ({} vs {} chars)",
            renderer_plain_text.chars().count(),
            derived_text.chars().count()
        )));
    }
    let new_hash = sha256_hex(canonical.as_bytes());

    let stored: Option<(i64, Option<String>, i64)> = tx
        .query_row(
            "SELECT revision, content_hash, deleted FROM scene WHERE scene_id = ?1",
            params![scene_id],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
        )
        .optional()?;
    let (stored_rev, stored_hash, deleted) =
        stored.ok_or_else(|| RepoError::NotFound(format!("scene {scene_id}")))?;
    if deleted != 0 {
        return Err(RepoError::Conflict(format!("scene {scene_id} is deleted")));
    }
    if stored_rev != expected_revision {
        return Err(RepoError::StaleWrite { stored: stored_rev, expected: expected_revision });
    }

    // C06 no-op saves: identical canonical content at the correct expected
    // revision acknowledges WITHOUT a new revision, snapshot, or obsoleting
    // valid pending jobs. (Reaching here means the full validation and
    // stale-write checks already passed — this is a genuine no-op, not a skip.)
    if stored_hash.as_deref() == Some(new_hash.as_str()) {
        return Ok((stored_rev, new_hash, true));
    }

    let new_rev = stored_rev + 1;
    let content_changed = stored_hash.as_deref() != Some(new_hash.as_str());

    tx.execute(
        "INSERT INTO scene_snapshot (scene_id, revision, head_json, plain_text, content_hash, saved_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
        params![scene_id, new_rev, canonical, derived_text, new_hash, now])?;
    tx.execute(
        "UPDATE scene SET revision = ?2, content_hash = ?3, head_json = ?4, plain_text = ?5, updated_at = ?6 WHERE scene_id = ?1",
        params![scene_id, new_rev, new_hash, canonical, derived_text, now])?;
    tx.execute("DELETE FROM scene_fts WHERE scene_id = ?1", params![scene_id])?;
    tx.execute("INSERT INTO scene_fts (scene_id, plain_text) VALUES (?1, ?2)", params![scene_id, derived_text])?;

    if content_changed {
        // C05: invalidation is PER-SUPPORT. Editing a passage invalidates the
        // supports referencing THIS scene at an older revision. A fact goes
        // stale only when NO live support remains (a fact still supported
        // elsewhere keeps its standing).
        tx.execute(
            "UPDATE fact_support SET stale = 1 WHERE scene_id = ?1 AND scene_revision < ?2 AND stale = 0",
            params![scene_id, new_rev])?;
        // Scope: every fact with a support in the edited scene — a fact whose
        // claim was FIRST recorded under another scene must recompute too.
        tx.execute(
            "UPDATE derived_fact SET stale = CASE WHEN EXISTS (
                 SELECT 1 FROM fact_support s WHERE s.fact_id = derived_fact.fact_id AND s.stale = 0
               ) THEN 0 ELSE 1 END
             WHERE fact_id IN (SELECT fact_id FROM fact_support WHERE scene_id = ?1 AND scene_revision < ?2)",
            params![scene_id, new_rev])?;
        tx.execute(
            "UPDATE scene_summary SET stale = 1 WHERE scene_id = ?1 AND input_revision < ?2 AND stale = 0",
            params![scene_id, new_rev])?;
        tx.execute(
            "UPDATE derived_entity SET stale = 1 WHERE stale = 0 AND first_seen_revision < ?2
             AND json_extract(first_seen_anchor, '$.scene_id') = ?1",
            params![scene_id, new_rev])?;
        tx.execute(
            "UPDATE analysis_job SET state = 'obsolete', updated_at = ?2 WHERE scene_id = ?1 AND state IN ('queued','running') AND input_revision < ?3",
            params![scene_id, now, new_rev])?;
        if !derived_text.trim().is_empty() {
            let structure_revision: i64 = tx.query_row("SELECT structure_revision FROM project", [], |r| r.get(0))?;
            let idem = sha256_hex(
                format!("{}|{}|{}|{}|{}|{}|{}", scene_id, new_rev, structure_revision, job.task, job.provider_id, job.prompt_version, job.schema_version).as_bytes());
            tx.execute(
                "INSERT INTO analysis_job (job_id, project_id, scene_id, input_revision, input_structure_revision, task, provider_id, prompt_version, schema_version, idempotency_key, order_sensitive, state, attempts, created_at, updated_at)
                 VALUES (?1, (SELECT c.project_id FROM chapter c JOIN scene s ON s.chapter_id = c.chapter_id WHERE s.scene_id = ?2), ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, 'queued', 0, ?11, ?11)
                 ON CONFLICT(idempotency_key) DO NOTHING",
                params![job.job_id, scene_id, new_rev, structure_revision, job.task, job.provider_id, job.prompt_version, job.schema_version, idem, job.order_sensitive, now])?;
        }
    }
    Ok((new_rev, new_hash, false))
}

/// Job enqueue spec carried into save_scene so enqueueing is part of the save tx.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct JobSpec {
    pub job_id: String,
    pub task: String,
    pub provider_id: String,
    pub prompt_version: String,
    pub schema_version: String,
    pub order_sensitive: bool,
}

/// The atomic save. Steps per docs/02 canonical content and save flow:
/// 1. refuse stale writes (expected_revision must equal stored revision)
/// 2. insert immutable snapshot, update scene head/hash
/// 3. refresh derived plain text + FTS
/// 4. mark evidence tied to *changed text* stale; enqueue/coalesce analysis
/// 5. commit; only then report the new revision.
pub fn save_scene(
    conn: &Connection,
    scene_id: &str,
    expected_revision: i64,
    head_json: &str,
    plain_text: &str,
    job: JobSpec,
) -> Result<SaveOutcome, RepoError> {
    save_scene_with_activity(conn,scene_id,expected_revision,head_json,plain_text,job,true)
}
fn save_scene_with_activity(conn:&Connection,scene_id:&str,expected_revision:i64,head_json:&str,plain_text:&str,job:JobSpec,track:bool)->Result<SaveOutcome,RepoError>{
    let now = now_ms();
    let tx = conn.unchecked_transaction()?;
    let before:String=tx.query_row("SELECT COALESCE(plain_text,'') FROM scene WHERE scene_id=?1",[scene_id],|row|row.get(0))?;
    let (new_rev, _hash, no_op) = commit_head_tx(&tx, scene_id, expected_revision, head_json, plain_text, &job)?;
    if track&&!no_op{let after:String=tx.query_row("SELECT COALESCE(plain_text,'') FROM scene WHERE scene_id=?1",[scene_id],|r|r.get(0))?;crate::progress::record_edit(&tx,scene_id,new_rev,now,&before,&after)?;}
    touch_project(&tx, now)?;
    tx.commit()?;
    Ok(SaveOutcome { scene_id: scene_id.into(), revision: new_rev, saved_at: now, no_op })
}

// ---------- atomic structural operations (C02) ----------

/// Test-only failpoints (SA02): fire once after a specific write stage so
/// tests prove rollback-after-mutation, not just pre-validation rejection.
/// Stage names are matched exactly; the point auto-clears after firing.
#[cfg(debug_assertions)]
pub mod failpoints {
    use std::sync::atomic::{AtomicU8, Ordering};
    use std::sync::{Mutex, MutexGuard};
    static STAGE: AtomicU8 = AtomicU8::new(0);
    static TEST_LOCK: Mutex<()> = Mutex::new(());
    /// SC00.5: failpoints are process-global; tests that arm them must hold
    /// this lock for their whole body so parallel tests cannot interfere.
    pub fn test_lock() -> MutexGuard<'static, ()> {
        TEST_LOCK.lock().unwrap_or_else(|p| p.into_inner())
    }
    // 0 = unset; encode stage as index+1
    const STAGES: [&str; 3] = ["split_after_source_write", "merge_after_target_write", "split_after_tail_write"];
    pub fn arm(stage: &str) {
        if let Some(i) = STAGES.iter().position(|s| *s == stage) {
            STAGE.store(i as u8 + 1, Ordering::SeqCst);
        }
    }
    pub fn check(stage: &str) -> Result<(), crate::domain::RepoError> {
        let armed = STAGE.load(Ordering::SeqCst);
        if armed > 0 && STAGES.get(armed as usize - 1) == Some(&stage) {
            STAGE.store(0, Ordering::SeqCst);
            return Err(crate::domain::RepoError::Storage(format!("failpoint fired: {stage}")));
        }
        Ok(())
    }
}

#[cfg(not(debug_assertions))]
pub mod failpoints {
    pub fn arm(_stage: &str) {}
    pub fn check(_stage: &str) -> Result<(), crate::domain::RepoError> { Ok(()) }
}

#[derive(Debug, Clone, Serialize)]
pub struct SplitOutcome {
    pub source_revision: i64,
    pub tail_scene_id: String,
    pub structure_revision: i64,
}

#[derive(Debug, Clone, Serialize)]
pub struct MergeOutcome {
    pub target_revision: i64,
    pub structure_revision: i64,
}

/// Split a scene at a block boundary in ONE transaction: validate both
/// documents, commit the truncated source, insert the tail scene immediately
/// after the source, commit the tail, bump the structure revision. Failure at
/// any step leaves the manuscript untouched.
#[allow(clippy::too_many_arguments)]
pub fn split_scene(
    conn: &Connection,
    scene_id: &str,
    expected_revision: i64,
    expected_structure_revision: i64,
    head_doc_json: &str,
    tail_doc_json: &str,
    tail_scene_id: &str,
    tail_title: &str,
    job: JobSpec,
) -> Result<SplitOutcome, RepoError> {
    let now = now_ms();
    let tx = conn.unchecked_transaction()?;
    check_structure_revision(&tx, expected_structure_revision)?;

    // Pre-validate BOTH documents and tail id uniqueness before any mutation.
    let (head_canonical, head_text, _) = crate::docprofile::validate_and_project(head_doc_json)?;
    let (tail_canonical, tail_text, _) = crate::docprofile::validate_and_project(tail_doc_json)?;
    let exists: i64 = tx.query_row("SELECT COUNT(*) FROM scene WHERE scene_id = ?1", params![tail_scene_id], |r| r.get(0))?;
    if exists > 0 {
        return Err(RepoError::Conflict(format!("scene id {tail_scene_id} already exists")));
    }
    let (chapter_id, order_index): (String, i64) = tx
        .query_row(
            "SELECT chapter_id, order_index FROM scene WHERE scene_id = ?1 AND deleted = 0",
            params![scene_id], |r| Ok((r.get(0)?, r.get(1)?)))
        .optional()?
        .ok_or_else(|| RepoError::NotFound(format!("live scene {scene_id}")))?;
    let stored_rev: i64 = tx.query_row("SELECT revision FROM scene WHERE scene_id = ?1", params![scene_id], |r| r.get(0))?;
    if stored_rev != expected_revision {
        return Err(RepoError::StaleWrite { stored: stored_rev, expected: expected_revision });
    }

    // Commit truncated source through the shared path.
    let (source_rev, _, _) = commit_head_tx(&tx, scene_id, expected_revision, &head_canonical, &head_text, &job)?;
    failpoints::check("split_after_source_write")?;

    // Make room and insert the tail directly after the source.
    tx.execute(
        "UPDATE scene SET order_index = order_index + 1 WHERE chapter_id = ?1 AND order_index > ?2",
        params![chapter_id, order_index])?;
    tx.execute(
        "INSERT INTO scene (scene_id, chapter_id, title, order_index, revision, updated_at) VALUES (?1, ?2, ?3, ?4, 0, ?5)",
        params![tail_scene_id, chapter_id, tail_title, order_index + 1, now])?;
    // Tail commits as revision 1 through the same shared path, under its own
    // job id (the source job already used the caller's).
    failpoints::check("split_after_tail_write")?;
    let tail_job = JobSpec { job_id: format!("{}-tail", job.job_id), ..job.clone() };
    let (_tail_rev, _, _) = commit_head_tx(&tx, tail_scene_id, 0, &tail_canonical, &tail_text, &tail_job)?;

    let structure_revision = bump_structure_tx(&tx, now)?;
    tx.commit()?;
    Ok(SplitOutcome { source_revision: source_rev, tail_scene_id: tail_scene_id.into(), structure_revision })
}

/// Merge a scene into a designated target in ONE transaction: validate the
/// merged document, commit it onto the target, tombstone the source (evidence
/// stale, unfinished jobs obsolete), bump structure.
pub fn merge_scene_up(
    conn: &Connection,
    source_scene_id: &str,
    target_scene_id: &str,
    expected_structure_revision: i64,
    expected_source_revision: i64,
    expected_target_revision: i64,
    merged_doc_json: &str,
    job: JobSpec,
) -> Result<MergeOutcome, RepoError> {
    let now = now_ms();
    let tx = conn.unchecked_transaction()?;
    check_structure_revision(&tx, expected_structure_revision)?;
    if source_scene_id == target_scene_id {
        return Err(RepoError::Validation("cannot merge a scene into itself".into()));
    }
    for id in [source_scene_id, target_scene_id] {
        let live: i64 = tx.query_row(
            "SELECT COUNT(*) FROM scene WHERE scene_id = ?1 AND deleted = 0", params![id], |r| r.get(0))?;
        if live == 0 { return Err(RepoError::NotFound(format!("live scene {id}"))); }
    }
    // SA02: verify the SOURCE revision too — merging older source prose would
    // silently discard newer writing in the live manuscript.
    let source_rev: i64 = tx.query_row(
        "SELECT revision FROM scene WHERE scene_id = ?1", params![source_scene_id], |r| r.get(0))?;
    if source_rev != expected_source_revision {
        return Err(RepoError::StaleWrite { stored: source_rev, expected: expected_source_revision });
    }
    let (merged_canonical, merged_text, _) = crate::docprofile::validate_and_project(merged_doc_json)?;
    let target_rev: i64 = tx.query_row("SELECT revision FROM scene WHERE scene_id = ?1", params![target_scene_id], |r| r.get(0))?;
    if target_rev != expected_target_revision {
        return Err(RepoError::StaleWrite { stored: target_rev, expected: expected_target_revision });
    }
    let (committed_rev, _, _) = commit_head_tx(&tx, target_scene_id, expected_target_revision, &merged_canonical, &merged_text, &job)?;
    failpoints::check("merge_after_target_write")?;
    tombstone_scene(&tx, source_scene_id, now)?;
    let changed = tx.execute("UPDATE scene SET deleted = 1, updated_at = ?2 WHERE scene_id = ?1 AND deleted = 0", params![source_scene_id, now])?;
    if changed == 0 { return Err(RepoError::NotFound(format!("live scene {source_scene_id}"))); }
    let structure_revision = bump_structure_tx(&tx, now)?;
    tx.commit()?;
    Ok(MergeOutcome { target_revision: committed_rev, structure_revision })
}

/// Recovery path for structural deletion: un-tombstone a scene, restoring its
/// chapter too if that was deleted with it. Derived evidence stays stale until
/// reanalysis — recovery does not silently re-certify claims.
pub fn restore_deleted_scene(conn: &Connection, scene_id: &str) -> Result<i64, RepoError> {
    let now = now_ms();
    let tx = conn.unchecked_transaction()?;
    // SA02 recovery semantics: refuse when the restored head would duplicate
    // block ids that are LIVE elsewhere (a merged-away source's blocks now
    // live in its merge target). Identity assumptions must not corrupt silently.
    // A scene deleted before it was ever saved has no text (NULL): nothing to
    // check, and it must still be restorable.
    let head: Option<String> = tx.query_row(
        "SELECT head_json FROM scene WHERE scene_id = ?1 AND deleted = 1", params![scene_id], |r| r.get::<_, Option<String>>(0))
        .optional()?.flatten();
    if let Some(head_json) = head {
        let (_, _, blocks) = crate::docprofile::validate_and_project(&head_json)?;
        let restored_ids: std::collections::HashSet<&str> = blocks.iter().map(|(id, _)| id.as_str()).collect();
        let mut stmt = tx.prepare("SELECT scene_id, head_json FROM scene WHERE deleted = 0 AND scene_id != ?1")?;
        let others: Vec<(String, String)> = stmt.query_map(params![scene_id], |r| Ok((r.get(0)?, r.get(1)?)))?
            .filter_map(|row| row.ok()).collect();
        for (other_id, other_head) in others {
            if let Ok((_, _, other_blocks)) = crate::docprofile::validate_and_project(&other_head) {
                for (id, _) in other_blocks {
                    if restored_ids.contains(id.as_str()) {
                        return Err(RepoError::Validation(format!(
                            "restoring would duplicate live block id \"{id}\" (already present in scene {other_id})")));
                    }
                }
            }
        }
    }
    let changed = tx.execute(
        "UPDATE scene SET deleted = 0, updated_at = ?2 WHERE scene_id = ?1 AND deleted = 1",
        params![scene_id, now])?;
    if changed == 0 {
        return Err(RepoError::NotFound(format!("deleted scene {scene_id}")));
    }
    let chapter_id: String = tx.query_row("SELECT chapter_id FROM scene WHERE scene_id = ?1", params![scene_id], |r| r.get(0))?;
    tx.execute("UPDATE chapter SET deleted = 0 WHERE chapter_id = ?1 AND deleted = 1", params![chapter_id])?;
    let structure_revision = bump_structure_tx(&tx, now)?;
    tx.commit()?;
    Ok(structure_revision)
}

fn check_structure_revision(tx: &Connection, expected: i64) -> Result<(), RepoError> {
    let stored: i64 = tx.query_row("SELECT structure_revision FROM project", [], |r| r.get(0))?;
    if stored != expected {
        return Err(RepoError::StaleStructure { stored, expected });
    }
    Ok(())
}

pub(crate) fn bump_structure_tx(tx: &Connection, now: i64) -> Result<i64, RepoError> {
    tx.execute("UPDATE project SET structure_revision = structure_revision + 1, updated_at = ?1", params![now])?;
    let rev: i64 = tx.query_row("SELECT structure_revision FROM project", [], |r| r.get(0))?;
    Ok(rev)
}

/// Restore a committed snapshot as a NEW revision. History is never rewritten.
pub fn restore_scene_revision(conn: &Connection, scene_id: &str, revision: i64, job: JobSpec) -> Result<SaveOutcome, RepoError> {
    let snap: Option<(String, String)> = conn.query_row(
        "SELECT head_json, plain_text FROM scene_snapshot WHERE scene_id = ?1 AND revision = ?2",
        params![scene_id, revision], |r| Ok((r.get(0)?, r.get(1)?))).optional()?;
    let (head, text) = snap.ok_or_else(|| RepoError::NotFound(format!("snapshot {scene_id}@r{revision}")))?;
    let current: i64 = conn.query_row("SELECT revision FROM scene WHERE scene_id = ?1", params![scene_id], |r| r.get(0))?;
    save_scene_with_activity(conn, scene_id, current, &head, &text, job,false).map_err(|e| match e {
        // We just read `current` on this connection, so this cannot race in-process.
        other => other,
    })
}

// ---------- reads ----------

pub fn list_chapters(conn: &Connection) -> Result<Vec<Chapter>, RepoError> {
    let mut stmt = conn.prepare(
        "SELECT chapter_id, project_id, title, order_index, deleted FROM chapter ORDER BY order_index")?;
    Ok(stmt.query_map([], row_chapter)?.collect::<Result<_, _>>()?)
}

pub fn list_scenes(conn: &Connection) -> Result<Vec<Scene>, RepoError> {
    let mut stmt = conn.prepare(
        "SELECT scene_id, chapter_id, title, order_index, revision, content_hash, head_json, plain_text, deleted, updated_at
         FROM scene ORDER BY chapter_id, order_index")?;
    Ok(stmt.query_map([], row_scene)?.collect::<Result<_, _>>()?)
}

pub fn get_snapshot(conn: &Connection, scene_id: &str, revision: i64) -> Result<SceneSnapshot, RepoError> {
    conn.query_row(
        "SELECT scene_id, revision, head_json, plain_text, content_hash, saved_at FROM scene_snapshot WHERE scene_id = ?1 AND revision = ?2",
        params![scene_id, revision],
        |r| Ok(SceneSnapshot { scene_id: r.get(0)?, revision: r.get(1)?, head_json: r.get(2)?, plain_text: r.get(3)?, content_hash: r.get(4)?, saved_at: r.get(5)? }))
        .optional()?
        .ok_or_else(|| RepoError::NotFound(format!("snapshot {scene_id}@r{revision}")))
}

pub fn search_fts(conn: &Connection, query: &str) -> Result<Vec<FtsHit>, RepoError> {
    let mut stmt = conn.prepare(
        "SELECT f.scene_id, snippet(scene_fts, 0, '[', ']', '…', 14)
         FROM scene_fts f JOIN scene s ON s.scene_id = f.scene_id
         WHERE scene_fts MATCH ?1 AND s.deleted = 0")?;
    let rows = stmt.query_map(params![query], |r| Ok(FtsHit { scene_id: r.get(0)?, snippet: r.get(1)? }))?
        .collect::<Result<Vec<_>, _>>()?;
    Ok(rows)
}

// ---------- analysis jobs ----------

pub const MAX_ATTEMPTS: i64 = 3;

/// Startup recovery: interrupted `running` jobs return to the queue with a spent
/// attempt; exhausted jobs fail instead of looping forever.
pub fn recover_jobs(conn: &Connection) -> Result<usize, RepoError> {
    let now = now_ms();
    let tx = conn.unchecked_transaction()?;
    let interrupted = tx.execute(
        "UPDATE analysis_job SET state = 'queued', attempts = attempts + 1, updated_at = ?1 WHERE state = 'running'",
        params![now])?;
    let exhausted = tx.execute(
        "UPDATE analysis_job SET state = 'failed', error = 'max attempts exceeded', updated_at = ?1 WHERE state = 'queued' AND attempts >= ?2",
        params![now, MAX_ATTEMPTS])?;
    tx.commit()?;
    Ok(interrupted + exhausted)
}

pub fn list_jobs(conn: &Connection) -> Result<Vec<AnalysisJob>, RepoError> {
    let mut stmt = conn.prepare(&format!("SELECT {JOB_COLS} FROM analysis_job ORDER BY created_at"))?;
    Ok(stmt.query_map([], row_job)?.collect::<Result<_, _>>()?)
}

pub fn claim_next_job(conn: &Connection, job_id: &str) -> Result<AnalysisJob, RepoError> {
    let now = now_ms();
    let tx = conn.unchecked_transaction()?;
    let job: AnalysisJob = tx.query_row(
        &format!("SELECT {JOB_COLS} FROM analysis_job WHERE job_id = ?1"), params![job_id], row_job).optional()?
        .ok_or_else(|| RepoError::NotFound(format!("job {job_id}")))?;
    if job.state != JobState::Queued {
        return Err(RepoError::Conflict(format!("job {job_id} is {}, not queued", job.state.as_str())));
    }
    // MP03: every claim mints a fresh attempt token. A reopened copy that
    // reclaims the same persistent job ID gets a DIFFERENT token; the old
    // attempt's late completion is then rejected even though every persistent
    // identifier coincides.
    let token: String = tx.query_row("SELECT lower(hex(randomblob(32)))", [], |row| row.get(0))?;
    tx.execute("UPDATE analysis_job SET state = 'running', attempt_token = ?2, updated_at = ?3 WHERE job_id = ?1",
        params![job_id, token, now])?;
    tx.commit()?;
    let job: AnalysisJob = conn.query_row(
        &format!("SELECT {JOB_COLS} FROM analysis_job WHERE job_id = ?1"), params![job_id], row_job)?;
    Ok(job)
}

/// MP03: reject an operation from a STALE attempt (the job was reclaimed or
/// re-run under a different token after this caller claimed it).
fn require_attempt(job: &AnalysisJob, attempt: Option<&str>) -> Result<(), RepoError> {
    match attempt {
        Some(a) if job.attempt_token.as_deref() == Some(a) => Ok(()),
        Some(_) => Err(RepoError::Conflict(format!(
            "job {} no longer belongs to that attempt (it was reclaimed or re-run)", job.job_id))),
        None => Ok(()), // legacy callers without attempt identity
    }
}

/// Complete a job by applying its validated extraction atomically.
/// Re-verifies input versions first: an older result can never overwrite a
/// newer derived index. The application assigns all persistent IDs; model keys
/// never become IDs. Author-reviewed records are never deleted by reindexing —
/// only provisional rows are superseded; confirmed rows persist but go stale.
#[derive(Debug, Serialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum ApplyOutcome { Applied, Obsolete }

fn deterministic_id(prefix: &str, material: &str) -> String {
    format!("{prefix}-{}", &sha256_hex(material.as_bytes())[..32])
}

pub fn complete_job(conn: &Connection, job_id: &str, result: &ExtractionResult, attempt: Option<&str>) -> Result<ApplyOutcome, RepoError> {
    let now = now_ms();
    let tx = conn.unchecked_transaction()?;
    let job: AnalysisJob = tx.query_row(
        &format!("SELECT {JOB_COLS} FROM analysis_job WHERE job_id = ?1"), params![job_id], row_job).optional()?
        .ok_or_else(|| RepoError::NotFound(format!("job {job_id}")))?;

    let (scene_rev, scene_deleted, scene_hash): (i64, i64, Option<String>) = tx.query_row(
        "SELECT revision, deleted, content_hash FROM scene WHERE scene_id = ?1", params![job.scene_id],
        |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?))).optional()?
        .ok_or_else(|| RepoError::NotFound(format!("scene {}", job.scene_id)))?;
    let structure_rev: i64 = tx.query_row("SELECT structure_revision FROM project", [], |r| r.get(0))?;

    let versions_ok = scene_rev == job.input_revision
        && scene_deleted == 0
        && scene_hash.as_deref() == Some(result.source_content_hash.as_str())
        && (!job.order_sensitive || structure_rev == job.input_structure_revision);
    if job.state == JobState::Obsolete || !versions_ok {
        tx.execute("UPDATE analysis_job SET state = 'obsolete', updated_at = ?2 WHERE job_id = ?1", params![job_id, now])?;
        tx.commit()?;
        return Ok(ApplyOutcome::Obsolete);
    }
    if job.state != JobState::Running {
        return Err(RepoError::Conflict(format!("job {job_id} is {}, not running", job.state.as_str())));
    }
    require_attempt(&job, attempt)?;
    if result.project_id != job.project_id || result.scene_id != job.scene_id || result.scene_revision != job.input_revision {
        return Err(RepoError::Validation("extraction result does not match the job's captured inputs".into()));
    }

    // MP02.D trusted-boundary validation. A quote must match its CLAIMED
    // block — enumerate the occurrences IN THAT BLOCK, apply prefix/suffix
    // context, and accept EXACTLY ONE consistent match. A quote that merely
    // appears elsewhere in the scene while its claimed block exists somewhere
    // else is rejected (M06).
    let snapshot: Option<(String, String, String)> = tx.query_row(
        "SELECT plain_text, content_hash, head_json FROM scene_snapshot WHERE scene_id = ?1 AND revision = ?2",
        params![job.scene_id, job.input_revision],
        |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?, r.get::<_, String>(2)?))).optional()?;
    let (_snap_text, snap_hash, snap_head) = snapshot
        .ok_or_else(|| RepoError::Validation(format!("job {} claims revision {} but its snapshot is missing", job_id, job.input_revision)))?;
    let snap_blocks: Vec<(String, String)> = crate::docprofile::validate_and_project(&snap_head)
        .map(|(_, _, blocks)| blocks)
        .unwrap_or_default();
    let block_text = |id: &str| -> Option<&str> {
        snap_blocks.iter().find(|(bid, _)| bid == id).map(|(_, t)| t.as_str())
    };
    let locate_in_block = |q: &Quote| -> Result<usize, RepoError> {
        let text = block_text(&q.block_id)
            .ok_or_else(|| RepoError::Validation(format!("quote block '{}' is not a block of the snapshot", q.block_id)))?;
        if q.exact_quote.is_empty() || q.exact_quote.len() > 2000 {
            return Err(RepoError::Validation("quote is empty or exceeds the size limit".into()));
        }
        // All occurrences in the CLAIMED block, filtered by claimed context.
        let mut hits = Vec::new();
        let mut from = 0usize;
        loop {
            let at = match text[from..].find(&q.exact_quote) {
                Some(rel) => from + rel,
                None => break,
            };
            let before = &text[..at];
            let after = &text[at + q.exact_quote.len()..];
            let prefix_ok = q.prefix.is_empty() || before.ends_with(&q.prefix);
            let suffix_ok = q.suffix.is_empty() || after.starts_with(&q.suffix);
            if prefix_ok && suffix_ok {
                hits.push(at);
            }
            // Advance by one Unicode scalar, preserving overlapping matches.
            from = at + text[at..].chars().next().map(char::len_utf8).unwrap_or(1);
        }
        match hits.len() {
            1 => Ok(hits[0]),
            0 => Err(RepoError::Validation(format!(
                "quote not present in its claimed block '{}' (present elsewhere in the scene is not support)", q.block_id))),
            _ => Err(RepoError::Validation(format!(
                "quote is ambiguous inside its claimed block '{}' ({} context-consistent occurrences)", q.block_id, hits.len()))),
        }
    };
    let quote_ok = |q: &Quote, what: &str| -> Result<(), RepoError> {
        locate_in_block(q).map(|_| ()).map_err(|e| RepoError::Validation(format!("{what}: {e}")))
    };
    for q in &result.summary_evidence { quote_ok(q, "summary evidence")?; }
    if result.summary_evidence.len() > 20 { return Err(RepoError::Validation("summary evidence exceeds the size limit".into())); }

    // MP02.A/C structural validation of the result itself: unique local keys,
    // valid kinds/scopes, resolved subject AND holder references.
    {
        use std::collections::HashSet;
        let mut entity_keys: HashSet<&str> = HashSet::new();
        for e in &result.entities {
            if !entity_keys.insert(e.key.as_str()) {
                return Err(RepoError::Validation(format!("duplicate local entity key '{}'", e.key)));
            }
            if !matches!(e.kind.as_str(), "character" | "place" | "item" | "organization" | "other") {
                return Err(RepoError::Validation(format!("entity '{}' has invalid kind '{}'", e.name, e.kind)));
            }
        }
        let mut fact_keys: HashSet<&str> = HashSet::new();
        for f in &result.facts {
            if !fact_keys.insert(f.key.as_str()) {
                return Err(RepoError::Validation(format!("duplicate local fact key '{}'", f.key)));
            }
            if !entity_keys.contains(f.subject_key.as_str()) {
                return Err(RepoError::Validation(format!("fact '{}' references unknown subject_key '{}'", f.key, f.subject_key)));
            }
            if f.evidence.is_empty() || f.evidence.len() > 12 {
                return Err(RepoError::Validation(format!("fact '{}' has no evidence or exceeds the size limit", f.key)));
            }
            match f.epistemic_scope.as_str() {
                "explicit_narration" | "reported_claim" | "inference" => {}
                "character_belief" => {
                    if f.holder_key.as_deref().map(str::is_empty).unwrap_or(true) {
                        return Err(RepoError::Validation(format!("fact '{}' claims character_belief without a holder", f.key)));
                    }
                }
                other => return Err(RepoError::Validation(format!("fact '{}' has invalid epistemic_scope '{other}'", f.key))),
            }
            // A holder key that does not resolve through THIS extraction's key
            // map is rejected even when nonempty — it is a model-local string,
            // not a durable identity (M05/R05).
            if let Some(holder) = f.holder_key.as_deref() {
                if !holder.is_empty() && !entity_keys.contains(holder) {
                    return Err(RepoError::Validation(format!(
                        "fact '{}' holder_key '{holder}' does not resolve to an entity of this result", f.key)));
                }
            }
            for (i, q) in f.evidence.iter().enumerate() {
                quote_ok(q, &format!("fact '{}' evidence[{i}]", f.key))?;
            }
        }
    }

    // MP02.B: a claim is NOT owned by its first source scene. No fact rows are
    // deleted at completion. Instead, the supports contributed by SUPERSEDED
    // runs of the SAME scene and analysis scope are retired (kept, marked
    // stale), and claim standing is recomputed from ALL remaining live
    // supports — a claim supported by another scene survives (M04).
    tx.execute(
        "UPDATE fact_support SET stale = 1 WHERE stale = 0 AND job_id IN (
             SELECT j2.job_id FROM analysis_job j2
             WHERE j2.scene_id = ?1 AND j2.job_id != ?2 AND j2.state = 'succeeded'
               AND j2.task = ?3 AND j2.provider_id = ?4 AND j2.prompt_version = ?5 AND j2.schema_version = ?6)",
        params![job.scene_id, job_id, job.task, job.provider_id, job.prompt_version, job.schema_version])?;
    let touched_facts: Vec<String> = {
        let mut stmt = tx.prepare(
            "SELECT DISTINCT fact_id FROM fact_support WHERE scene_id = ?1")?;
        let rows = stmt.query_map(params![job.scene_id], |r| r.get::<_, String>(0))?;
        rows.collect::<Result<_, _>>()?
    };

    tx.execute(
        "DELETE FROM scene_summary WHERE scene_id = ?1 AND input_revision <= ?2",
        params![job.scene_id, job.input_revision])?;
    tx.execute(
        "INSERT INTO scene_summary (scene_id, input_revision, job_id, summary, summary_evidence, provider_id, stale, created_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, 0, ?7)",
        params![job.scene_id, job.input_revision, job_id, result.summary,
                serde_json::to_string(&result.summary_evidence).unwrap_or_else(|_| "[]".into()),
                job.provider_id, now])?;

    // A new mention is scene/key/name/kind-scoped. A name match across scenes
    // is only a candidate. Reanalysis reuses this mention without creating a
    // fresh identity each run; established identity requires known_entity_id.
    let mut key_to_entity: std::collections::HashMap<String, String> = std::collections::HashMap::new();
    let trusted_anchor = |q: &Quote| -> Result<serde_json::Value, RepoError> {
        let at = locate_in_block(q)?;
        let text = block_text(&q.block_id).ok_or_else(|| RepoError::Validation("missing quote block".into()))?;
        let start = text[..at].encode_utf16().count();
        let end = start + q.exact_quote.encode_utf16().count();
        let prefix: String = if q.prefix.is_empty() { text[..at].chars().rev().take(40).collect::<Vec<_>>().into_iter().rev().collect() } else { q.prefix.clone() };
        let suffix: String = if q.suffix.is_empty() { text[at + q.exact_quote.len()..].chars().take(40).collect() } else { q.suffix.clone() };
        Ok(serde_json::json!({"anchor_id": deterministic_id("anc", &format!("{}|{}|{}|{}", job.scene_id, job.input_revision, q.block_id, start)),
            "project_id": job.project_id, "scene_id": job.scene_id, "scene_revision": job.input_revision,
            "start_block_id": q.block_id, "end_block_id": q.block_id, "start_utf16": start, "end_utf16": end,
            "exact_quote": q.exact_quote, "prefix": prefix, "suffix": suffix, "source_content_hash": snap_hash, "resolution_status": "exact"}))
    };
    // These are narrative interpretations, never author-confirmed canon.
    #[derive(Deserialize)]
    #[serde(deny_unknown_fields)]
    struct BeatInput {key:String,description:String,functions:Vec<String>,evidence:Vec<Quote>}
    let mut extracted_beats=Vec::new();let mut beat_keys=std::collections::HashSet::new();
    let allowed=["setup","reinforcement","partial_answer","payoff","reversal","recontextualization","new_question","escalation","decision","consequence","aftermath"];
    if result.beats.len()>50{return Err(RepoError::Validation("too many narrative beats".into()));}
    for value in &result.beats {
        let beat:BeatInput=serde_json::from_value(value.clone()).map_err(|_|RepoError::Validation("invalid narrative beat".into()))?;
        if beat.key.is_empty()||beat.key.encode_utf16().count()>160||!beat_keys.insert(beat.key.clone())||beat.description.is_empty()||beat.description.encode_utf16().count()>1500||beat.functions.is_empty()||beat.functions.len()>10||beat.functions.iter().any(|f|!allowed.contains(&f.as_str()))||beat.evidence.is_empty()||beat.evidence.len()>12{return Err(RepoError::Validation("invalid narrative beat fields".into()));}
        let sources=beat.evidence.iter().map(&trusted_anchor).collect::<Result<Vec<_>,_>>()?;
        extracted_beats.push(serde_json::json!({"id":deterministic_id("beat",&format!("{}|{}",job_id,beat.key)),"description":beat.description,"functions":beat.functions,"sources":sources}));
    }
    tx.execute("UPDATE scene_summary SET beats=?1 WHERE scene_id=?2 AND input_revision=?3",params![serde_json::to_string(&extracted_beats).map_err(|e|RepoError::Validation(e.to_string()))?,job.scene_id,job.input_revision])?;
    for e in &result.entities {
        let id = if let Some(known) = e.known_entity_id.as_deref().filter(|s| !s.is_empty()) {
            let kind: Option<String> = tx.query_row("SELECT kind FROM derived_entity WHERE entity_id = ?1 AND project_id = ?2",
                params![known, job.project_id], |r| r.get(0)).optional()?;
            if kind.as_deref() != Some(e.kind.as_str()) { return Err(RepoError::Validation("unknown or kind-incompatible entity identity".into())); }
            known.to_string()
        } else {
            let mention = serde_json::to_string(&serde_json::json!([job.project_id, job.scene_id, e.key, e.name, e.kind]))
                .map_err(|err| RepoError::Validation(err.to_string()))?;
            let id = deterministic_id("ent", &mention);
            let first = result.facts.iter().find(|f| f.subject_key == e.key || f.holder_key.as_deref() == Some(e.key.as_str()))
                .and_then(|f| f.evidence.first()).map(&trusted_anchor).transpose()?.unwrap_or(serde_json::Value::Null);
            tx.execute("INSERT INTO derived_entity (entity_id, project_id, name, kind, aliases, description, origin_job, first_seen_anchor, first_seen_revision, review_status, stale)
                VALUES (?1,?2,?3,?4,'[]',NULL,?5,?6,?7,'provisional',0) ON CONFLICT(entity_id) DO NOTHING",
                params![id, job.project_id, e.name, e.kind, job_id, first.to_string(), job.input_revision])?;
            id
        };
        tx.execute("UPDATE derived_entity SET stale = 0 WHERE entity_id = ?1", params![id])?;
        key_to_entity.insert(e.key.clone(), id);
    }

    for f in &result.facts {
        let subject_entity_id = key_to_entity.get(&f.subject_key)
            .ok_or_else(|| RepoError::Validation(format!("fact {} references unknown subject_key {}", f.key, f.subject_key)))?
            .clone();
        // MP02.C: the holder resolves to a DURABLE entity id through this
        // extraction's key map; unknown time stays unknown.
        let holder_entity_id: Option<String> = f.holder_key.as_deref()
            .filter(|h| !h.is_empty())
            .and_then(|h| key_to_entity.get(h).cloned());
        // MP02.B claim identity includes holder and narrative-time scope:
        // "Mara thinks Elias is dead" and "Tomas thinks Elias is dead" are
        // distinct assertions, as are winter and spring states of a condition.
        let existing: Option<String> = tx.query_row(
            "SELECT fact_id FROM derived_fact
             WHERE project_id = ?1 AND subject_entity_id = ?2 AND predicate = ?3 AND value = ?4
               AND epistemic_scope = ?5 AND holder_entity_id IS ?6
               AND COALESCE(time_label, '') = COALESCE(?7, '')
             ORDER BY created_at LIMIT 1",
            params![job.project_id, subject_entity_id, f.predicate, f.value, f.epistemic_scope,
                    holder_entity_id, f.time_label],
            |r| r.get(0)).optional()?;
        let fact_id = match existing {
            Some(id) => id, // review status and author corrections untouched
            None => {
                let id = deterministic_id("fact", &format!("{}|{}", job_id, f.key));
                let anchor = trusted_anchor(&f.evidence[0])?;
                tx.execute(
                    "INSERT INTO derived_fact (fact_id, project_id, scene_id, input_revision, job_id, subject_entity_id, subject_name, predicate, value, epistemic_scope, holder_key, holder_entity_id, time_label, anchor, review_status, stale, created_at)
                     VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, 'provisional', 0, ?15)",
                    params![id, job.project_id, job.scene_id, job.input_revision, job_id,
                            subject_entity_id, result.entities.iter().find(|e| e.key == f.subject_key).map(|e| e.name.as_str()).unwrap_or(f.subject_key.as_str()), f.predicate, f.value, f.epistemic_scope,
                            f.holder_key, holder_entity_id, f.time_label, anchor.to_string(), now])?;
                id
            }
        };
        // A run appends immutable support provenance. Old supports were retired
        // above; never overwrite their job IDs or collapse distinct occurrences.
        for q in &f.evidence {
            let anchor = trusted_anchor(q)?;
            let start = anchor["start_utf16"].as_u64().unwrap_or(0);
            let end = anchor["end_utf16"].as_u64().unwrap_or(0);
            let support_id = deterministic_id("sup", &serde_json::json!([job_id, fact_id, q.block_id, start, end]).to_string());
            tx.execute(
                "INSERT INTO fact_support (support_id, fact_id, scene_id, scene_revision, block_id, exact_quote, content_hash, job_id, provider_id, prompt_version, schema_version, stale, created_at, anchor)
                 VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,0,?12,?13) ON CONFLICT(support_id) DO NOTHING",
                params![support_id, fact_id, job.scene_id, job.input_revision, q.block_id, q.exact_quote, snap_hash,
                    job_id, job.provider_id, job.prompt_version, job.schema_version, now, anchor.to_string()])?;
        }
    }
    // Recompute standing for every touched claim from ALL live supports.
    for fact_id in &touched_facts {
        tx.execute(
            "UPDATE derived_fact SET stale = CASE WHEN EXISTS (
                 SELECT 1 FROM fact_support s WHERE s.fact_id = derived_fact.fact_id AND s.stale = 0
               ) THEN 0 ELSE 1 END
             WHERE fact_id = ?1",
            params![fact_id])?;
    }
    tx.execute("UPDATE analysis_job SET state = 'succeeded', updated_at = ?2 WHERE job_id = ?1", params![job_id, now])?;
    tx.commit()?;
    Ok(ApplyOutcome::Applied)
}

/// C06: record a provider refusal as a TERMINAL declined state. The reason
/// stays visible on the job; attempts are not burned.
pub fn decline_job(conn: &Connection, job_id: &str, reason: &str, attempt: Option<&str>) -> Result<(), RepoError> {
    let now = now_ms();
    let job: Option<AnalysisJob> = conn.query_row(
        &format!("SELECT {JOB_COLS} FROM analysis_job WHERE job_id = ?1"), params![job_id], row_job).optional()?;
    let job = job.ok_or_else(|| RepoError::NotFound(format!("job {job_id}")))?;
    if job.state != JobState::Running {
        return Err(RepoError::Conflict(format!("job {job_id} is not running")));
    }
    require_attempt(&job, attempt)?;
    conn.execute(
        "UPDATE analysis_job SET state = 'declined', error = ?2, updated_at = ?3 WHERE job_id = ?1",
        params![job_id, reason, now])?;
    Ok(())
}

/// C06: deliberate reanalysis of an UNCHANGED committed revision — no
/// manufactured edit. Deduplicates against queued/running work for the same
/// revision; a completed earlier attempt does not block a deliberate re-run
/// (the idempotency key gains a re-run ordinal), whose fresh extraction
/// re-verifies claims and accumulates supports without touching author
/// decisions.
pub fn request_reanalysis(conn: &Connection, scene_id: &str, job: &JobSpec) -> Result<AnalysisJob, RepoError> {
    let now = now_ms();
    let tx = conn.unchecked_transaction()?;
    let scene: Option<(i64, i64)> = tx.query_row(
        "SELECT revision, deleted FROM scene WHERE scene_id = ?1", params![scene_id],
        |r| Ok((r.get(0)?, r.get(1)?))).optional()?;
    let (revision, deleted) = scene.ok_or_else(|| RepoError::NotFound(format!("scene {scene_id}")))?;
    if deleted != 0 { return Err(RepoError::Conflict(format!("scene {scene_id} is deleted"))); }
    if revision < 1 { return Err(RepoError::Validation(format!("scene {scene_id} has no committed content to analyze"))); }

    // Deduplicate: pending work for this revision already covers the request.
    let pending: Option<String> = tx.query_row(
        "SELECT job_id FROM analysis_job WHERE scene_id = ?1 AND input_revision = ?2
          AND task = ?3 AND provider_id = ?4 AND prompt_version = ?5 AND schema_version = ?6
          AND order_sensitive = ?7 AND (?7 = 0 OR input_structure_revision = (SELECT structure_revision FROM project))
          AND state IN ('queued','running') LIMIT 1",
        params![scene_id, revision, job.task, job.provider_id, job.prompt_version, job.schema_version, job.order_sensitive], |r| r.get(0)).optional()?;
    if let Some(existing) = pending {
        let job_row = tx.query_row(
            &format!("SELECT {JOB_COLS} FROM analysis_job WHERE job_id = ?1"), params![existing], row_job)?;
        tx.commit()?;
        return Ok(job_row);
    }

    let structure_revision: i64 = tx.query_row("SELECT structure_revision FROM project", [], |r| r.get(0))?;
    let reruns: i64 = tx.query_row(
        "SELECT COUNT(*) FROM analysis_job WHERE scene_id = ?1 AND input_revision = ?2 AND idempotency_key LIKE ?3",
        params![scene_id, revision, format!("%|rerun-%")], |r| r.get(0))?;
    let idem = format!("{}|rerun-{}", sha256_hex(
        format!("{}|{}|{}|{}|{}|{}|{}", scene_id, revision, structure_revision, job.task, job.provider_id, job.prompt_version, job.schema_version).as_bytes()),
        reruns + 1);
    tx.execute(
        "INSERT INTO analysis_job (job_id, project_id, scene_id, input_revision, input_structure_revision, task, provider_id, prompt_version, schema_version, idempotency_key, order_sensitive, state, attempts, created_at, updated_at)
         VALUES (?1, (SELECT c.project_id FROM chapter c JOIN scene s ON s.chapter_id = c.chapter_id WHERE s.scene_id = ?2), ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, 'queued', 0, ?11, ?11)",
        params![job.job_id, scene_id, revision, structure_revision, job.task, job.provider_id, job.prompt_version, job.schema_version, idem, job.order_sensitive, now])?;
    let job_row = tx.query_row(
        &format!("SELECT {JOB_COLS} FROM analysis_job WHERE job_id = ?1"), params![job.job_id], row_job)?;
    tx.commit()?;
    Ok(job_row)
}

/// C05/C06: an explicit author decision about a fact's standing. Reindexing
/// never touches this field; a conflicting later manuscript only marks the
/// fact stale (surfaced for review), never overwrites the decision.
pub fn set_fact_review(conn: &Connection, fact_id: &str, review_status: &str) -> Result<(), RepoError> {
    if !matches!(review_status, "provisional" | "confirmed" | "disputed" | "superseded") {
        return Err(RepoError::Validation(format!("invalid review status '{review_status}'")));
    }
    let n = conn.execute(
        "UPDATE derived_fact SET review_status = ?2 WHERE fact_id = ?1",
        params![fact_id, review_status])?;
    if n == 0 { return Err(RepoError::NotFound(format!("fact {fact_id}"))); }
    Ok(())
}

/// MP04: the author's CORRECTED value for a claim. Stored separately from the
/// extracted value (author_value/author_note); reanalysis never overwrites
/// it, and the UI displays the correction with the original struck through.
/// A null value REVERSES the correction.
pub fn correct_fact_value(conn: &Connection, fact_id: &str, author_value: Option<&str>, author_note: Option<&str>) -> Result<(), RepoError> {
    let n = conn.execute(
        "UPDATE derived_fact SET author_value = ?2, author_note = ?3 WHERE fact_id = ?1",
        params![fact_id, author_value, author_note])?;
    if n == 0 { return Err(RepoError::NotFound(format!("fact {fact_id}"))); }
    Ok(())
}

/// MP04/M03: explicit author identity resolution.
/// - merge_into = Some(target): the source entity's facts and supports move to
///   the target, the source's name becomes an alias of the target, and the
///   source row is superseded (kept for provenance, never reused).
/// - merge_into = None: KEEP SEPARATE — the entity is marked author_separated
///   and excluded from automatic name association forever.
pub fn resolve_entity_candidate(conn: &Connection, entity_id: &str, merge_into: Option<&str>) -> Result<(), RepoError> {
    resolve_entity_decision(conn, entity_id, merge_into, false)
}
/// Reversible interpretation: retain every extracted subject and holder ID.
/// Undo removes only the author association, never fabricated reverse rewrites.
pub fn resolve_entity_decision(conn: &Connection, entity_id: &str, merge_into: Option<&str>, undo: bool) -> Result<(), RepoError> {
    let tx = conn.unchecked_transaction()?;
    let source: Option<(String, String)> = tx.query_row("SELECT project_id, kind FROM derived_entity WHERE entity_id = ?1", params![entity_id], |r| Ok((r.get(0)?, r.get(1)?))).optional()?;
    let (project, kind) = source.ok_or_else(|| RepoError::NotFound("identity".into()))?;
    let target = if undo { None } else { merge_into };
    if let Some(id) = target {
        let mut cursor = Some(id.to_string());
        let mut seen = std::collections::HashSet::new(); seen.insert(entity_id.to_string());
        while let Some(current) = cursor {
            if !seen.insert(current.clone()) { return Err(RepoError::Validation("identity association cycle".into())); }
            let row: Option<(String,String,Option<String>)> = tx.query_row("SELECT project_id, kind, identity_target FROM derived_entity WHERE entity_id = ?1", params![current], |r| Ok((r.get(0)?,r.get(1)?,r.get(2)?))).optional()?;
            let (p,k,next) = row.ok_or_else(|| RepoError::Validation("unknown identity target".into()))?;
            if p != project || k != kind { return Err(RepoError::Validation("incompatible identity target".into())); }
            cursor = next;
        }
    }
    tx.execute("UPDATE derived_entity SET identity_target = ?2, author_separated = ?3 WHERE entity_id = ?1", params![entity_id, target, !undo && target.is_none()])?;
    tx.commit()?; Ok(())
}

pub fn fail_job(conn: &Connection, job_id: &str, error: &str, attempt: Option<&str>) -> Result<(), RepoError> {
    fail_job_with_policy(conn, job_id, error, attempt, true)
}
pub fn fail_job_with_policy(conn: &Connection, job_id: &str, error: &str, attempt: Option<&str>, retryable: bool) -> Result<(), RepoError> {
    let now = now_ms();
    let job: Option<AnalysisJob> = conn.query_row(
        &format!("SELECT {JOB_COLS} FROM analysis_job WHERE job_id = ?1"), params![job_id], row_job).optional()?;
    let job = job.ok_or_else(|| RepoError::NotFound(format!("job {job_id}")))?;
    if job.state != JobState::Running {
        return Err(RepoError::Conflict(format!("job {job_id} is not running")));
    }
    require_attempt(&job, attempt)?;
    conn.execute(
        "UPDATE analysis_job SET state = CASE WHEN attempts + 1 >= ?2 OR ?5 = 0 THEN 'failed' ELSE 'queued' END, error = ?3, attempts = attempts + 1, updated_at = ?4 WHERE job_id = ?1",
        params![job_id, MAX_ATTEMPTS, error, now, retryable])?;
    Ok(())
}

pub fn cancel_job_attempt(conn: &Connection, job_id: &str, attempt: Option<&str>) -> Result<(), RepoError> {
    if let Some(token) = attempt {
        let job = conn.query_row(&format!("SELECT {JOB_COLS} FROM analysis_job WHERE job_id = ?1"), params![job_id], row_job)?;
        require_attempt(&job, Some(token))?;
    }
    cancel_job(conn, job_id)
}

pub fn cancel_job(conn: &Connection, job_id: &str) -> Result<(), RepoError> {
    let now = now_ms();
    let n = conn.execute(
        "UPDATE analysis_job SET state = 'cancelled', updated_at = ?2 WHERE job_id = ?1 AND state IN ('queued','running')",
        params![job_id, now])?;
    if n == 0 { return Err(RepoError::Conflict(format!("job {job_id} is not cancellable"))); }
    Ok(())
}

// ---------- derived reads ----------

pub fn list_entities(conn: &Connection) -> Result<Vec<DerivedEntityRow>, RepoError> {
    let mut stmt = conn.prepare(
        "SELECT entity_id, project_id, name, kind, aliases, description, origin_job, first_seen_anchor, first_seen_revision, review_status, stale, author_separated, identity_target FROM derived_entity ORDER BY name")?;
    Ok(stmt.query_map([], |r| Ok(DerivedEntityRow {
        entity_id: r.get(0)?, project_id: r.get(1)?, name: r.get(2)?, kind: r.get(3)?,
        aliases: serde_json::from_str(&r.get::<_, String>(4)?).unwrap_or_default(),
        description: r.get(5)?, origin_job: r.get(6)?,
        first_seen_anchor: serde_json::from_str(&r.get::<_, String>(7)?).unwrap_or(serde_json::Value::Null),
        first_seen_revision: r.get(8)?, review_status: r.get(9)?, stale: r.get::<_, i64>(10)? != 0,
        author_separated: r.get::<_, i64>(11)? != 0, identity_target: r.get(12)?,
    }))?.collect::<Result<_, _>>()?)
}

pub fn list_facts(conn: &Connection) -> Result<Vec<DerivedFactRow>, RepoError> {
    let mut stmt = conn.prepare(
        "SELECT fact_id, project_id, scene_id, input_revision, job_id, subject_entity_id, subject_name, predicate, value, epistemic_scope, holder_key, holder_entity_id, time_label, anchor, author_value, author_note, review_status, stale, created_at FROM derived_fact ORDER BY created_at")?;
    Ok(stmt.query_map([], |r| Ok(DerivedFactRow {
        fact_id: r.get(0)?, project_id: r.get(1)?, scene_id: r.get(2)?, input_revision: r.get(3)?,
        job_id: r.get(4)?, subject_entity_id: r.get(5)?, subject_name: r.get(6)?,
        predicate: r.get(7)?, value: r.get(8)?, epistemic_scope: r.get(9)?,
        holder_key: r.get(10)?, holder_entity_id: r.get(11)?, time_label: r.get(12)?,
        anchor: serde_json::from_str(&r.get::<_, String>(13)?).unwrap_or(serde_json::Value::Null),
        author_value: r.get(14)?, author_note: r.get(15)?,
        review_status: r.get(16)?, stale: r.get::<_, i64>(17)? != 0, created_at: r.get(18)?,
    }))?.collect::<Result<_, _>>()?)
}

pub fn list_supports(conn: &Connection) -> Result<Vec<FactSupportRow>, RepoError> {
    let mut stmt = conn.prepare(
        "SELECT support_id, fact_id, scene_id, scene_revision, block_id, exact_quote, content_hash, job_id, provider_id, prompt_version, schema_version, stale, created_at, anchor FROM fact_support ORDER BY fact_id, created_at")?;
    Ok(stmt.query_map([], |r| Ok(FactSupportRow {
        anchor: r.get::<_, Option<String>>(13)?.and_then(|x| serde_json::from_str(&x).ok()),
        support_id: r.get(0)?, fact_id: r.get(1)?, scene_id: r.get(2)?, scene_revision: r.get(3)?,
        block_id: r.get(4)?, exact_quote: r.get(5)?, content_hash: r.get(6)?, job_id: r.get(7)?,
        provider_id: r.get(8)?, prompt_version: r.get(9)?, schema_version: r.get(10)?,
        stale: r.get::<_, i64>(11)? != 0, created_at: r.get(12)?,
    }))?.collect::<Result<_, _>>()?)
}

pub fn list_summaries(conn: &Connection) -> Result<Vec<SceneSummaryRow>, RepoError> {
    let mut stmt = conn.prepare(
        "SELECT scene_id, input_revision, job_id, summary, summary_evidence, provider_id, stale, created_at, beats FROM scene_summary ORDER BY scene_id")?;
    Ok(stmt.query_map([], |r| Ok(SceneSummaryRow {
        beats: serde_json::from_str(&r.get::<_, String>(8)?).unwrap_or_else(|_|serde_json::json!([])),
        scene_id: r.get(0)?, input_revision: r.get(1)?, job_id: r.get(2)?, summary: r.get(3)?,
        summary_evidence: serde_json::from_str(&r.get::<_, String>(4)?).unwrap_or_default(),
        provider_id: r.get(5)?, stale: r.get::<_, i64>(6)? != 0, created_at: r.get(7)?,
    }))?.collect::<Result<_, _>>()?)
}

// ---------- export / import ----------

#[derive(Serialize, Deserialize)]
pub struct ExportBundle {
    #[serde(default)]
    pub proofreading:Option<crate::proof_preferences::Envelope>,
    #[serde(default)]
    pub maintenance: Option<crate::maintenance::Ledger>,
    #[serde(default)]
    pub activity: Vec<crate::progress::WritingActivity>,
    #[serde(default)]
    pub focus_intervals: Vec<crate::progress::FocusInterval>,
    #[serde(default)]
    pub workspace: Option<crate::workspace::Envelope>,
    pub format: String,
    pub format_version: i64,
    pub exported_at: i64,
    pub project: Project,
    pub chapters: Vec<Chapter>,
    pub scenes: Vec<Scene>,
    pub snapshots: Vec<SceneSnapshot>,
    pub jobs: Vec<serde_json::Value>,
    pub entities: Vec<serde_json::Value>,
    pub facts: Vec<serde_json::Value>,
    pub supports: Vec<serde_json::Value>,
    pub summaries: Vec<serde_json::Value>,
}

pub fn export_bundle(conn: &Connection) -> Result<ExportBundle, RepoError> {
    let jobs = list_jobs(conn)?;
    Ok(ExportBundle {
        proofreading:Some(crate::proof_preferences::load(conn)?),
        maintenance:Some({let mut l=crate::maintenance::load(conn)?;for t in &mut l.tasks{if t.state=="running"{t.state="pending".into();}t.attempt_token=None;}l}),
        activity:crate::progress::all_activity(conn)?,focus_intervals:crate::progress::all_focus(conn)?,
        workspace: Some(crate::workspace::load(conn)?),
        format: "novel-editor-project".into(),
        format_version: 1,
        exported_at: now_ms(),
        project: get_project(conn)?,
        chapters: list_chapters(conn)?,
        scenes: list_scenes(conn)?,
        snapshots: {
            let mut stmt = conn.prepare(
                "SELECT scene_id, revision, head_json, plain_text, content_hash, saved_at FROM scene_snapshot ORDER BY scene_id, revision")?;
            stmt.query_map([], |r| Ok(SceneSnapshot {
                scene_id: r.get(0)?, revision: r.get(1)?, head_json: r.get(2)?,
                plain_text: r.get(3)?, content_hash: r.get(4)?, saved_at: r.get(5)?,
            }))?.collect::<Result<_, _>>()?
        },
        jobs: jobs.into_iter().map(|j| serde_json::to_value(&j).unwrap_or_default()).collect(),
        entities: list_entities(conn)?.into_iter().map(|e| serde_json::to_value(&e).unwrap_or_default()).collect(),
        facts: list_facts(conn)?.into_iter().map(|f| serde_json::to_value(&f).unwrap_or_default()).collect(),
        supports: list_supports(conn)?.into_iter().map(|x| serde_json::to_value(&x).unwrap_or_default()).collect(),
        summaries: list_summaries(conn)?.into_iter().map(|s| serde_json::to_value(&s).unwrap_or_default()).collect(),
    })
}

/// Result of validating a bundle: which derived records are QUARANTINED
/// (SC03.7) and the human-readable warnings to surface on import. A
/// quarantined record imported as provisional+stale — never trusted merely
/// because its anchor parsed as an object.
#[derive(Debug, Default)]
pub struct ImportPlan {
    pub quarantined_facts: std::collections::HashSet<String>,
    pub quarantined_entities: std::collections::HashSet<String>,
    pub dropped_supports: std::collections::HashSet<String>,
    pub warnings: Vec<String>,
}

/// Validate the bundle COMPLETELY before anything is written (SA04): typed
/// errors only (no panics on malformed input), required fields checked without
/// silent defaults, document profiles verified, head/snapshot/hash coherence
/// confirmed — including byte-equality between each scene head and its current
/// snapshot (SC03.6) — every reference resolved, and evidence provenance
/// checked against the referenced immutable snapshot (SC03.7: unverifiable
/// provenance quarantines the record instead of trusting it). Legitimate
/// revision-zero scenes stay valid.
// Verify a locator against the exact immutable block, including UTF-16 range.
// Old Quote-only anchors are accepted only when their context is unambiguous.
pub(crate) fn valid_import_anchor(anchor: &serde_json::Value, snap: &SceneSnapshot, project: &str) -> bool {
    let Some(quote) = anchor.get("exact_quote").and_then(|v| v.as_str()).filter(|x| !x.is_empty()) else { return false; };
    let Some(block) = anchor.get("start_block_id").or_else(|| anchor.get("block_id")).and_then(|v| v.as_str()) else { return false; };
    let Ok((_, _, blocks)) = crate::docprofile::validate_and_project(&snap.head_json) else { return false; };
    let Some((_, text)) = blocks.iter().find(|(id, _)| id == block) else { return false; };
    let prefix = anchor.get("prefix").and_then(|v| v.as_str()).unwrap_or("");
    let suffix = anchor.get("suffix").and_then(|v| v.as_str()).unwrap_or("");
    if anchor.get("start_utf16").is_some() || anchor.get("scene_id").is_some() {
        if anchor.get("project_id").and_then(|v| v.as_str()) != Some(project)
            || anchor.get("scene_id").and_then(|v| v.as_str()) != Some(snap.scene_id.as_str())
            || anchor.get("scene_revision").and_then(|v| v.as_i64()) != Some(snap.revision)
            || anchor.get("source_content_hash").and_then(|v| v.as_str()) != Some(snap.content_hash.as_str())
            || anchor.get("end_block_id").and_then(|v| v.as_str()) != Some(block) { return false; }
        let (Some(start), Some(end)) = (anchor.get("start_utf16").and_then(|v| v.as_u64()), anchor.get("end_utf16").and_then(|v| v.as_u64())) else { return false; };
        let utf16: Vec<u16> = text.encode_utf16().collect();
        if start > end || end > utf16.len() as u64 { return false; }
        let (start, end) = (start as usize, end as usize);
        let Ok(actual) = String::from_utf16(&utf16[start..end]) else { return false; };
        let (Ok(before), Ok(after)) = (String::from_utf16(&utf16[..start]), String::from_utf16(&utf16[end..])) else { return false; };
        actual == quote && before.ends_with(prefix) && after.starts_with(suffix)
    } else {
        text.char_indices().filter(|(at, _)| text[*at..].starts_with(quote)
            && text[..*at].ends_with(prefix) && text[*at + quote.len()..].starts_with(suffix)).count() == 1
    }
}

pub fn validate_bundle(b: &ExportBundle) -> Result<ImportPlan, RepoError> {
    if let Some(p)=&b.proofreading{crate::proof_preferences::validate_envelope(p)?;}
    if let Some(l)=&b.maintenance{crate::maintenance::validate_import(l,&b.project.project_id)?;
      let empty=crate::workspace::empty();let w=b.workspace.as_ref().map(|w|&w.document).unwrap_or(&empty);
      for r in &l.roots {crate::book_changes::validate_authority(&r.event,&b.project.project_id,w)?;
       if r.event["kind"]=="source_saved"&&!b.snapshots.iter().any(|s|r.event["target_ids"].as_array().is_some_and(|a|a.iter().any(|id|id==&s.scene_id))&&r.event["after"]["revision"].as_i64()==Some(s.revision)&&r.event["after"]["content_hash"]==s.content_hash){return Err(RepoError::Validation("maintenance root source unavailable".into()));}
       if r.event["kind"]=="structure_changed"&&r.event["after"]["revision"].as_i64().unwrap_or(i64::MAX)>b.project.structure_revision{return Err(RepoError::Validation("maintenance future structure".into()));}
       if r.event["kind"]=="reference_lifecycle"&&!crate::reference_library::library(w)["documents"].as_array().is_some_and(|rows|rows.iter().any(|d|r.event["target_ids"].as_array().is_some_and(|ids|ids.contains(&d["id"])))){return Err(RepoError::Validation("maintenance reference unavailable".into()));}
      }
    }
    if let Some(workspace) = &b.workspace { crate::workspace::validate(&workspace.document)?; if workspace.revision < 0 { return Err(RepoError::Validation("negative workspace revision".into())); } }
    let bad = |what: &str| RepoError::Validation(format!("bundle validation: {what}"));
    let mut plan = ImportPlan::default();
    if b.format != "novel-editor-project" {
        return Err(bad(&format!("unknown format '{}'", b.format)));
    }
    if b.format_version != 1 {
        return Err(bad(&format!("unsupported format version {}", b.format_version)));
    }
    if b.project.project_id.is_empty() {
        return Err(bad("project_id missing"));
    }
    if b.chapters.iter().any(|c| c.project_id != b.project.project_id) {
        return Err(bad("chapter references a foreign project"));
    }

    // Duplicate ids across every namespace.
    for (label, ids) in [
        ("chapter", b.chapters.iter().map(|c| c.chapter_id.as_str()).collect::<Vec<_>>()),
        ("scene", b.scenes.iter().map(|s| s.scene_id.as_str()).collect::<Vec<_>>()),
        ("entity", b.entities.iter().filter_map(|e| e.get("entity_id").and_then(|v| v.as_str())).collect::<Vec<_>>()),
        ("fact", b.facts.iter().filter_map(|f| f.get("fact_id").and_then(|v| v.as_str())).collect::<Vec<_>>()),
    ] {
        let seen: std::collections::HashSet<&str> = ids.iter().copied().collect();
        if seen.len() != ids.len() {
            return Err(bad(&format!("duplicate {label} ids")));
        }
    }

    let chapter_ids: std::collections::HashSet<&str> = b.chapters.iter().map(|c| c.chapter_id.as_str()).collect();
    let scene_ids: std::collections::HashSet<&str> = b.scenes.iter().map(|s| s.scene_id.as_str()).collect();
    let entity_ids: std::collections::HashSet<&str> =
        b.entities.iter().filter_map(|e| e.get("entity_id").and_then(|v| v.as_str())).collect();
    let job_ids: std::collections::HashSet<&str> =
        b.jobs.iter().filter_map(|j| j.get("job_id").and_then(|v| v.as_str())).collect();

    for e in &b.entities {
        if e.get("project_id").and_then(|v| v.as_str()) != Some(b.project.project_id.as_str()) { return Err(bad("entity belongs to a foreign project")); }
        if let Some(v) = e.get("author_separated") { if !v.is_boolean() { return Err(bad("author_separated must be boolean")); } }
        if let Some(v) = e.get("identity_target").filter(|v| !v.is_null()) {
            let target = v.as_str().ok_or_else(|| bad("identity_target must be string or null"))?;
            if !entity_ids.contains(target) { return Err(bad("unknown identity_target")); }
            let mut seen = std::collections::HashSet::new();
            seen.insert(e.get("entity_id").and_then(|v| v.as_str()).unwrap_or(""));
            let mut next = Some(target);
            while let Some(id) = next {
                if !seen.insert(id) { return Err(bad("identity association cycle")); }
                let entry = b.entities.iter().find(|x| x.get("entity_id").and_then(|v| v.as_str()) == Some(id)).ok_or_else(|| bad("unknown identity target"))?;
                if entry.get("kind") != e.get("kind") { return Err(bad("identity target has incompatible kind")); }
                next = entry.get("identity_target").and_then(|v| v.as_str());
            }
        }
    }
    for f in &b.facts {
        if f.get("project_id").and_then(|v| v.as_str()) != Some(b.project.project_id.as_str()) { return Err(bad("fact belongs to a foreign project")); }
        for key in ["holder_entity_id", "author_value", "author_note"] {
            if let Some(v) = f.get(key).filter(|v| !v.is_null()) {
                let text = v.as_str().ok_or_else(|| bad(&format!("{key} must be string or null")))?;
                if text.encode_utf16().count() > 4000 { return Err(bad("author decision exceeds bound")); }
                if key == "holder_entity_id" && !entity_ids.contains(text) { return Err(bad("unknown belief holder identity")); }
            }
        }
    }

    for s in &b.scenes {
        if !chapter_ids.contains(s.chapter_id.as_str()) {
            return Err(bad(&format!("scene {} references unknown chapter {}", s.scene_id, s.chapter_id)));
        }
        if s.revision < 0 {
            return Err(bad(&format!("scene {} has negative revision", s.scene_id)));
        }
        if s.revision == 0 {
            // Legitimate empty scene: head/hash/text must be absent together.
            if s.head_json.is_some() || s.content_hash.is_some() || s.plain_text.is_some() {
                return Err(bad(&format!("scene {} is revision 0 but carries committed content", s.scene_id)));
            }
            continue;
        }
        let (head, hash) = match (&s.head_json, &s.content_hash) {
            (Some(h), Some(c)) => (h, c),
            _ => return Err(bad(&format!("committed scene {} lacks head or hash", s.scene_id))),
        };
        let (canonical, derived_text, _) = crate::docprofile::validate_and_project(head)
            .map_err(|e| bad(&format!("scene {} head: {e}", s.scene_id)))?;
        if derived_text != s.plain_text.as_deref().unwrap_or("") {
            return Err(bad(&format!("scene {} stored plain text diverges from its document", s.scene_id)));
        }
        if sha256_hex(canonical.as_bytes()) != *hash {
            return Err(bad(&format!("scene {} content hash does not match its document", s.scene_id)));
        }
        // SC03.6: a current snapshot at the head revision is required AND must
        // equal the scene head byte-for-byte (canonical content, hash, text) —
        // not merely exist.
        let current = b.snapshots.iter()
            .find(|snap| snap.scene_id == s.scene_id && snap.revision == s.revision)
            .ok_or_else(|| bad(&format!("scene {} lacks its current snapshot at r{}", s.scene_id, s.revision)))?;
        let snap_canonical = canonical_json(&current.head_json)
            .map_err(|e| bad(&format!("scene {} current snapshot: {e}", s.scene_id)))?;
        if snap_canonical != canonical
            || current.content_hash != *hash
            || current.plain_text != s.plain_text.as_deref().unwrap_or("")
        {
            return Err(bad(&format!(
                "scene {} current snapshot at r{} diverges from the scene head (content, hash or text)",
                s.scene_id, s.revision
            )));
        }
    }

    // Snapshot lookups for evidence provenance checks below.
    let snapshot_of = |sid: &str, rev: i64| -> Option<&SceneSnapshot> {
        b.snapshots.iter().find(|snap| snap.scene_id == sid && snap.revision == rev)
    };

    let mut snap_keys: std::collections::HashSet<(String, i64)> = std::collections::HashSet::new();
    for snap in &b.snapshots {
        if !scene_ids.contains(snap.scene_id.as_str()) {
            return Err(bad(&format!("snapshot for unknown scene {}", snap.scene_id)));
        }
        if snap.revision < 1 {
            return Err(bad(&format!("snapshot {}@r{} has revision < 1", snap.scene_id, snap.revision)));
        }
        if !snap_keys.insert((snap.scene_id.clone(), snap.revision)) {
            return Err(bad(&format!("duplicate snapshot {}@r{}", snap.scene_id, snap.revision)));
        }
        let canonical = canonical_json(&snap.head_json)
            .map_err(|e| bad(&format!("snapshot {}@r{}: {e}", snap.scene_id, snap.revision)))?;
        if sha256_hex(canonical.as_bytes()) != snap.content_hash {
            return Err(bad(&format!("snapshot {}@r{} hash does not match its content", snap.scene_id, snap.revision)));
        }
        let (_, derived_text, blocks) = crate::docprofile::validate_and_project(&snap.head_json)
            .map_err(|e| bad(&format!("snapshot {}@r{} profile: {e}", snap.scene_id, snap.revision)))?;
        // SC03.6: every snapshot's stored text must match its own document.
        if derived_text != snap.plain_text {
            return Err(bad(&format!(
                "snapshot {}@r{} stored text diverges from its document",
                snap.scene_id, snap.revision
            )));
        }
        let _ = blocks;
        // Snapshots may not exceed the scene's committed head revision.
        if let Some(scene) = b.scenes.iter().find(|s| s.scene_id == snap.scene_id) {
            if snap.revision > scene.revision {
                return Err(bad(&format!("snapshot {}@r{} exceeds head revision", snap.scene_id, snap.revision)));
            }
        }
    }
    // Writing history is derived from snapshot text, so it is checked only
    // after every snapshot has been proven internally coherent. A tampered
    // snapshot is then reported as tampering, not as a word-count mismatch.
    crate::progress::validate_import(&b.activity, &b.focus_intervals, &b.snapshots)?;

    // Jobs (SC03.6 typed fields/enums + reference resolution — no silent
    // 'cancelled' default for an unknown state at insert time).
    for j in &b.jobs {
        let jid = j.get("job_id").and_then(|v| v.as_str()).ok_or_else(|| bad("job is missing job_id"))?;
        let jscene = j.get("scene_id").and_then(|v| v.as_str()).ok_or_else(|| bad(&format!("job {jid} is missing scene_id")))?;
        if !scene_ids.contains(jscene) {
            return Err(bad(&format!("job {jid} references unknown scene {jscene}")));
        }
        let jproject = j.get("project_id").and_then(|v| v.as_str()).ok_or_else(|| bad(&format!("job {jid} is missing project_id")))?;
        if jproject != b.project.project_id {
            return Err(bad(&format!("job {jid} references a foreign project")));
        }
        let state = j.get("state").and_then(|v| v.as_str()).ok_or_else(|| bad(&format!("job {jid} is missing state")))?;
        if JobState::parse(state).is_none() {
            return Err(bad(&format!("job {jid} has invalid state '{state}'")));
        }
    }

    // Facts: structural anchor shape is fatal; unverifiable provenance against
    // the referenced immutable snapshot QUARANTINES the record (SC03.7).
    for f in &b.facts {
        let get_str = |key: &str| -> Result<&str, RepoError> {
            f.get(key).and_then(|v| v.as_str()).ok_or_else(|| bad(&format!("fact is missing {key}")))
        };
        let fid = get_str("fact_id")?;
        let _ = get_str("predicate")?;
        let _ = get_str("value")?;
        let sid = get_str("scene_id")?;
        if !scene_ids.contains(sid) {
            return Err(bad(&format!("fact references unknown scene {sid}")));
        }
        let subject = get_str("subject_entity_id")?;
        if !entity_ids.contains(subject) {
            return Err(bad(&format!("fact references unknown entity {subject}")));
        }
        match get_str("epistemic_scope")? {
            "explicit_narration" | "character_belief" | "reported_claim" | "inference" => {}
            other => return Err(bad(&format!("fact has invalid epistemic_scope '{other}'"))),
        }
        match get_str("review_status")? {
            "provisional" | "confirmed" | "disputed" | "superseded" => {}
            other => return Err(bad(&format!("fact has invalid review_status '{other}'"))),
        }
        let job = get_str("job_id")?;
        if !job_ids.contains(job) {
            return Err(bad(&format!("fact references unknown job {job}")));
        }
        let input_revision = f.get("input_revision").and_then(|v| v.as_i64())
            .ok_or_else(|| bad(&format!("fact {fid} is missing input_revision")))?;
        if input_revision < 1 {
            return Err(bad(&format!("fact {fid} has input_revision < 1")));
        }
        // Structural anchor shape (fatal — an anchor is not evidence because it
        // is an object). Two persisted shapes exist: the extraction contract's
        // Quote {block_id, exact_quote, prefix, suffix} (native complete_job)
        // and the enriched EvidenceAnchor {start_block_id, scene_id,
        // scene_revision, ...} (TS anchors.ts).
        let anchor = f.get("anchor").and_then(|v| v.as_object()).ok_or_else(|| bad(&format!("fact {fid} is missing its evidence anchor")))?;
        let quote = anchor.get("exact_quote").and_then(|v| v.as_str())
            .ok_or_else(|| bad(&format!("fact {fid} anchor is missing exact_quote")))?;
        if quote.is_empty() {
            return Err(bad(&format!("fact {fid} anchor has an empty exact_quote")));
        }
        let block = anchor.get("start_block_id").or_else(|| anchor.get("block_id")).and_then(|v| v.as_str())
            .ok_or_else(|| bad(&format!("fact {fid} anchor is missing start_block_id/block_id")))?;
        if block.is_empty() {
            return Err(bad(&format!("fact {fid} anchor has an empty block id")));
        }
        if let Some(status) = anchor.get("resolution_status") {
            match status.as_str() {
                Some("exact" | "relocated" | "stale" | "ambiguous" | "source_removed") => {}
                _ => return Err(bad(&format!("fact {fid} anchor has invalid resolution_status"))),
            }
        }
        let anchor_scene = anchor.get("scene_id").and_then(|v| v.as_str()).unwrap_or(sid);
        let anchor_rev = anchor.get("scene_revision").and_then(|v| v.as_i64()).unwrap_or(input_revision);
        let reason = match snapshot_of(anchor_scene, anchor_rev) {
            None => Some(format!("referenced snapshot {anchor_scene}@r{anchor_rev} is absent from the bundle")),
            Some(snap) if anchor_scene == sid && anchor_rev == input_revision && valid_import_anchor(&serde_json::Value::Object(anchor.clone()), snap, &b.project.project_id) => None,
            _ => Some("fact anchor does not verify against its named immutable block/range".into()),
        };
        if let Some(reason) = reason {
            plan.quarantined_facts.insert(fid.to_string());
            plan.warnings.push(format!("quarantined fact {fid}: {reason}"));
        }
    }
    // C05 evidence supports: shape is fatal; unverifiable provenance DROPS the
    // support with a warning, and a fact left with no supports is quarantined
    // (a claim with no verifiable evidence is never trusted).
    let fact_ids: std::collections::HashSet<&str> =
        b.facts.iter().filter_map(|f| f.get("fact_id").and_then(|v| v.as_str())).collect();
    let mut live_supports: std::collections::HashSet<&str> = std::collections::HashSet::new();
    for sup in &b.supports {
        let get_s = |key: &str| -> Result<&str, RepoError> {
            sup.get(key).and_then(|v| v.as_str()).ok_or_else(|| bad(&format!("support is missing {key}")))
        };
        let sid = get_s("support_id")?;
        let fid = get_s("fact_id")?;
        if !fact_ids.contains(fid) {
            return Err(bad(&format!("support {sid} references unknown fact {fid}")));
        }
        let sscene = get_s("scene_id")?;
        let srev = sup.get("scene_revision").and_then(|v| v.as_i64())
            .ok_or_else(|| bad(&format!("support {sid} is missing scene_revision")))?;
        let quote = get_s("exact_quote")?;
        let block = get_s("block_id")?;
        let producing_job = b.jobs.iter().find(|j| j.get("job_id").and_then(|v| v.as_str()) == sup.get("job_id").and_then(|v| v.as_str()));
        let provenance_ok = producing_job.map(|j| j.get("scene_id").and_then(|v| v.as_str()) == Some(sscene)
            && j.get("input_revision").and_then(|v| v.as_i64()) == Some(srev)
            && ["provider_id", "prompt_version", "schema_version"].iter().all(|key| j.get(key) == sup.get(key))).unwrap_or(false);
        let legacy = serde_json::json!({"block_id":block, "exact_quote":quote, "prefix":"", "suffix":""});
        let anchor = sup.get("anchor").filter(|v| !v.is_null()).unwrap_or(&legacy);
        let reason: Option<String> = match snapshot_of(sscene, srev) {
            Some(snap) if provenance_ok && sup.get("content_hash").and_then(|v| v.as_str()) == Some(snap.content_hash.as_str())
                && anchor.get("exact_quote").and_then(|v| v.as_str()) == Some(quote)
                && anchor.get("start_block_id").or_else(|| anchor.get("block_id")).and_then(|v| v.as_str()) == Some(block)
                && valid_import_anchor(anchor, snap, &b.project.project_id) => None,
            _ => Some("support provenance or exact immutable block/range does not verify".into()),
        };
        match reason {
            None => { live_supports.insert(fid); } // Historical but verifiable evidence is not forged evidence.
            Some(reason) => {
                plan.dropped_supports.insert(sid.to_string());
                plan.warnings.push(format!("dropped support {sid}: {reason}"));
            }
        }
    }
    for f in &b.facts {
        let fid = f.get("fact_id").and_then(|v| v.as_str()).unwrap_or_default();
        if fact_ids.contains(fid) && !live_supports.contains(fid) {
            plan.quarantined_facts.insert(fid.to_string());
            plan.warnings.push(format!("quarantined fact {fid}: no verifiable evidence support in the bundle"));
        }
    }

    // Entities: same provenance rule for first_seen_anchor.
    for e in &b.entities {
        let eid = e.get("entity_id").and_then(|v| v.as_str()).ok_or_else(|| bad("entity is missing entity_id"))?;
        let name = e.get("name").and_then(|v| v.as_str()).ok_or_else(|| bad("entity is missing name"))?;
        if name.is_empty() {
            return Err(bad("entity name is empty"));
        }
        match e.get("kind").and_then(|v| v.as_str()).ok_or_else(|| bad(&format!("entity '{name}' is missing kind")))? {
            "character" | "place" | "item" | "organization" | "other" => {}
            other => return Err(bad(&format!("entity '{name}' has invalid kind '{other}'"))),
        }
        match e.get("review_status").and_then(|v| v.as_str()).ok_or_else(|| bad(&format!("entity '{name}' is missing review_status")))? {
            "provisional" | "confirmed" | "disputed" | "superseded" => {}
            other => return Err(bad(&format!("entity '{name}' has invalid review_status '{other}'"))),
        }
        if let Some(anchor) = e.get("first_seen_anchor").filter(|v| v.is_object()) {
            let quote = anchor.get("exact_quote").and_then(|v| v.as_str()).unwrap_or_default();
            let ascene = anchor.get("scene_id").and_then(|v| v.as_str()).unwrap_or_default();
            let arev = anchor.get("scene_revision").and_then(|v| v.as_i64()).unwrap_or(0);
            let reason = match snapshot_of(ascene, arev) {
                Some(snap) if !quote.is_empty() && valid_import_anchor(anchor, snap, &b.project.project_id) => String::new(),
                _ => "first_seen locator does not verify against its immutable source".to_string(),
            };
            if !reason.is_empty() {
                plan.quarantined_entities.insert(eid.to_string());
                plan.warnings.push(format!("quarantined entity '{name}' ({eid}): {reason}"));
            }
        }
    }
    // Summaries: evidence quotes must be well-formed when present.
    for s in &b.summaries {
        let sid = s.get("scene_id").and_then(|v| v.as_str()).ok_or_else(|| bad("summary is missing scene_id"))?;
        if !scene_ids.contains(sid) {
            return Err(bad(&format!("summary references unknown scene {sid}")));
        }
        if s.get("provider_id").and_then(|v| v.as_str()).is_none() {
            return Err(bad("summary is missing provider_id"));
        }
        if let Some(beats)=s.get("beats") {
            let beats=beats.as_array().ok_or_else(||bad("summary beats must be an array"))?;
            if beats.len()>50{return Err(bad("too many summary beats"));}
            let mut keys=std::collections::HashSet::new();
            let rev=s.get("input_revision").and_then(|v|v.as_i64()).ok_or_else(||bad("summary revision missing"))?;
            let snap=snapshot_of(sid,rev).ok_or_else(||bad("summary beat snapshot missing"))?;
            for beat in beats {
                let id=beat.get("id").and_then(|v|v.as_str()).filter(|v|!v.is_empty()).ok_or_else(||bad("summary beat id missing"))?;
                if !keys.insert(id){return Err(bad("duplicate summary beat id"));}
                if beat.get("description").and_then(|v|v.as_str()).filter(|v|!v.is_empty()&&v.encode_utf16().count()<=1500).is_none(){return Err(bad("invalid summary beat description"));}
                let functions=beat.get("functions").and_then(|v|v.as_array()).ok_or_else(||bad("invalid summary beat functions"))?;
                let allowed=["setup","reinforcement","partial_answer","payoff","reversal","recontextualization","new_question","escalation","decision","consequence","aftermath"];
                if functions.is_empty()||functions.len()>10||functions.iter().any(|v|!v.as_str().is_some_and(|s|allowed.contains(&s))){return Err(bad("unsupported summary beat function"));}
                let sources=beat.get("sources").and_then(|v|v.as_array()).ok_or_else(||bad("invalid summary beat sources"))?;
                if sources.is_empty()||sources.len()>12||sources.iter().any(|a|!valid_import_anchor(a,snap,&b.project.project_id)){return Err(bad("summary beat source does not match its snapshot"));}
            }
        }
        if let Some(evidence) = s.get("summary_evidence") {
            let ev = evidence.as_array().ok_or_else(|| bad("summary summary_evidence must be an array"))?;
            for (i, q) in ev.iter().enumerate() {
                for field in ["exact_quote", "block_id"] {
                    q.get(field).and_then(|v| v.as_str())
                        .ok_or_else(|| bad(&format!("summary evidence[{i}] is missing {field}")))?;
                }
            }
        }
    }
    Ok(plan)
}

/// Canonicalize an editor document JSON string (sorted keys, compact) using
/// the same Value-based projection the hash convention depends on.
fn canonical_json(head: &str) -> Result<String, RepoError> {
    serde_json::to_string(&parse_json(head)?).map_err(|e| RepoError::Validation(format!("canonicalization: {e}")))
}

fn parse_json(text: &str) -> Result<serde_json::Value, RepoError> {
    serde_json::from_str(text).map_err(|e| RepoError::Validation(format!("invalid JSON: {e}")))
}

/// Import a bundle verbatim into a brand-new database file. IDs, revisions and
/// provenance survive; nothing in the currently-open project is touched.
/// Records quarantined by `validate_bundle` (SC03.7: evidence provenance that
/// cannot be verified against the referenced immutable snapshot) import as
/// provisional+stale — never as trusted evidence. Callers MUST pass the plan
/// produced by `validate_bundle` for this same bundle.
pub fn import_bundle(conn: &Connection, b: &ExportBundle, plan: &ImportPlan) -> Result<Project, RepoError> {
    fn strict_str<'a>(v: &'a serde_json::Value, key: &str) -> Result<&'a str, RepoError> {
        v.get(key).and_then(|x| x.as_str())
            .ok_or_else(|| RepoError::Validation(format!("bundle import: record is missing {key}")))
    }
    fn strict_i64(v: &serde_json::Value, key: &str) -> Result<i64, RepoError> {
        v.get(key).and_then(|x| x.as_i64())
            .ok_or_else(|| RepoError::Validation(format!("bundle import: record is missing {key}")))
    }
    let tx = conn.unchecked_transaction()?;
    tx.execute(
        "INSERT INTO project (project_id, name, structure_revision, created_at, updated_at) VALUES (?1, ?2, ?3, ?4, ?5)",
        params![b.project.project_id, b.project.name, b.project.structure_revision, b.project.created_at, b.project.updated_at])?;
    for c in &b.chapters {
        tx.execute(
            "INSERT INTO chapter (chapter_id, project_id, title, order_index, deleted) VALUES (?1, ?2, ?3, ?4, ?5)",
            params![c.chapter_id, c.project_id, c.title, c.order_index, c.deleted as i64])?;
    }
    for s in &b.scenes {
        tx.execute(
            "INSERT INTO scene (scene_id, chapter_id, title, order_index, revision, content_hash, head_json, plain_text, deleted, updated_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)",
            params![s.scene_id, s.chapter_id, s.title, s.order_index, s.revision, s.content_hash, s.head_json, s.plain_text, s.deleted as i64, s.updated_at])?;
        if !s.deleted && s.plain_text.is_some() {
            tx.execute("INSERT INTO scene_fts (scene_id, plain_text) VALUES (?1, ?2)", params![s.scene_id, s.plain_text])?;
        }
    }
    for snap in &b.snapshots {
        tx.execute(
            "INSERT INTO scene_snapshot (scene_id, revision, head_json, plain_text, content_hash, saved_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
            params![snap.scene_id, snap.revision, snap.head_json, snap.plain_text, snap.content_hash, snap.saved_at])?;
    }
    for j in &b.jobs {
        // No silent state default (SC03.7): an unknown state was rejected by
        // validation; here it must parse or the import is refused.
        let state = strict_str(j, "state")?;
        if JobState::parse(state).is_none() {
            return Err(RepoError::Validation(format!("bundle import: job has invalid state '{state}'")));
        }
        tx.execute(
            "INSERT INTO analysis_job (job_id, project_id, scene_id, input_revision, input_structure_revision, task, provider_id, prompt_version, schema_version, idempotency_key, order_sensitive, state, attempts, error, created_at, updated_at)
             VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12,?13,?14,?15,?16)",
            params![
                strict_str(j, "job_id")?,
                strict_str(j, "project_id")?,
                strict_str(j, "scene_id")?,
                strict_i64(j, "input_revision")?,
                strict_i64(j, "input_structure_revision")?,
                strict_str(j, "task")?,
                strict_str(j, "provider_id")?,
                strict_str(j, "prompt_version")?,
                strict_str(j, "schema_version")?,
                strict_str(j, "idempotency_key")?,
                j.get("order_sensitive").and_then(|v| v.as_bool()).unwrap_or(false),
                if matches!(state, "queued" | "running") { "cancelled" } else { state },
                j.get("attempts").and_then(|v| v.as_i64()).unwrap_or(0),
                j.get("error").and_then(|v| v.as_str()),
                j.get("created_at").and_then(|v| v.as_i64()).unwrap_or(0),
                j.get("updated_at").and_then(|v| v.as_i64()).unwrap_or(0),
            ])?;
    }
    for e in &b.entities {
        let eid = strict_str(e, "entity_id")?;
        let quarantined = plan.quarantined_entities.contains(eid);
        tx.execute(
            "INSERT INTO derived_entity (entity_id, project_id, name, kind, aliases, description, origin_job, first_seen_anchor, first_seen_revision, review_status, stale, author_separated)
             VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12)",
            params![
                eid,
                strict_str(e, "project_id")?,
                strict_str(e, "name")?,
                strict_str(e, "kind")?, // no silent 'other' default
                e.get("aliases").map(|v| v.to_string()).unwrap_or_else(|| "[]".into()),
                e.get("description").and_then(|v| v.as_str()),
                strict_str(e, "origin_job")?,
                e.get("first_seen_anchor").map(|v| v.to_string()).unwrap_or_else(|| "null".into()),
                strict_i64(e, "first_seen_revision")?,
                // Quarantined records import as provisional, never confirmed.
                if quarantined { "provisional" } else { strict_str(e, "review_status")? },
                e.get("stale").and_then(|v| v.as_bool()).unwrap_or(false) || quarantined,
                e.get("author_separated").and_then(|v| v.as_bool()).unwrap_or(false),
            ])?;
    }
    for e in &b.entities {
        tx.execute("UPDATE derived_entity SET identity_target = ?2 WHERE entity_id = ?1",
            params![strict_str(e, "entity_id")?, e.get("identity_target").and_then(|v| v.as_str())])?;
    }
    for f in &b.facts {
        let fid = strict_str(f, "fact_id")?;
        let quarantined = plan.quarantined_facts.contains(fid);
        tx.execute(
            "INSERT INTO derived_fact (fact_id, project_id, scene_id, input_revision, job_id, subject_entity_id, subject_name, predicate, value, epistemic_scope, holder_key, time_label, anchor, review_status, stale, created_at, holder_entity_id, author_value, author_note)
             VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12,?13,?14,?15,?16,?17,?18,?19)",
            params![
                fid,
                strict_str(f, "project_id")?,
                strict_str(f, "scene_id")?,
                strict_i64(f, "input_revision")?,
                strict_str(f, "job_id")?,
                strict_str(f, "subject_entity_id")?,
                strict_str(f, "subject_name")?,
                strict_str(f, "predicate")?,
                strict_str(f, "value")?,
                strict_str(f, "epistemic_scope")?, // NEVER defaulted to explicit_narration (SC03.7)
                f.get("holder_key").and_then(|v| v.as_str()),
                f.get("time_label").and_then(|v| v.as_str()),
                f.get("anchor").map(|v| v.to_string()).unwrap_or_default(),
                if quarantined { "provisional" } else { strict_str(f, "review_status")? },
                f.get("stale").and_then(|v| v.as_bool()).unwrap_or(false) || quarantined,
                strict_i64(f, "created_at")?,
                f.get("holder_entity_id").and_then(|v| v.as_str()),
                f.get("author_value").and_then(|v| v.as_str()),
                f.get("author_note").and_then(|v| v.as_str()),
            ])?;
    }
    for sup in &b.supports {
        let sid = strict_str(sup, "support_id")?;
        if plan.dropped_supports.contains(sid) {
            continue; // unverifiable provenance: dropped with an explicit warning
        }
        tx.execute(
            "INSERT INTO fact_support (support_id, fact_id, scene_id, scene_revision, block_id, exact_quote, content_hash, job_id, provider_id, prompt_version, schema_version, stale, created_at, anchor)
             VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12,?13,?14)",
            params![
                sid,
                strict_str(sup, "fact_id")?,
                strict_str(sup, "scene_id")?,
                strict_i64(sup, "scene_revision")?,
                strict_str(sup, "block_id")?,
                strict_str(sup, "exact_quote")?,
                strict_str(sup, "content_hash")?,
                strict_str(sup, "job_id")?,
                strict_str(sup, "provider_id")?,
                strict_str(sup, "prompt_version")?,
                strict_str(sup, "schema_version")?,
                sup.get("stale").and_then(|v| v.as_bool()).unwrap_or(false),
                strict_i64(sup, "created_at")?,
                sup.get("anchor").filter(|v| !v.is_null()).map(|v| v.to_string()),
            ])?;
    }
    for s in &b.summaries {
        tx.execute(
            "INSERT INTO scene_summary (scene_id, input_revision, job_id, summary, summary_evidence, provider_id, stale, created_at, beats)
             VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9)",
            params![
                strict_str(s, "scene_id")?,
                strict_i64(s, "input_revision")?,
                strict_str(s, "job_id")?,
                strict_str(s, "summary")?,
                s.get("summary_evidence").map(|v| v.to_string()).unwrap_or_else(|| "[]".into()),
                strict_str(s, "provider_id")?,
                s.get("stale").and_then(|v| v.as_bool()).unwrap_or(false),
                strict_i64(s, "created_at")?,
                s.get("beats").map(|v|v.to_string()).unwrap_or_else(||"[]".into()),
            ])?;
    }
    crate::progress::import(&tx,&b.activity,&b.focus_intervals)?;
    if let Some(p)=&b.proofreading{crate::proof_preferences::write(&tx,p)?;}
    if let Some(workspace) = &b.workspace {
        crate::workspace::validate_sources(&tx, &workspace.document)?;
        tx.execute("INSERT INTO author_workspace(project_id,revision,document,updated_at) VALUES(?1,?2,?3,?4)",
            params![b.project.project_id, workspace.revision, workspace.document.to_string(), now_ms()])?;
    }
    if let Some(l)=&b.maintenance{crate::maintenance::import(&tx,l,&b.project.project_id)?;}
    tx.commit()?;
    Ok(b.project.clone())
}

// Manuscript import uses the same canonical save path, all chapters/scenes in
// one transaction. It never grants remote-analysis permission.
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct ManuscriptPlan {pub chapters:Vec<ImportedChapter>}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct ImportedChapter {pub chapter_id:String,pub title:String,pub scenes:Vec<ImportedScene>}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct ImportedScene {pub scene_id:String,pub title:String,pub head_json:String}
pub fn append_manuscript(conn:&Connection,plan:&ManuscriptPlan,expected_structure:i64)->Result<String,RepoError>{
    if plan.chapters.is_empty()||plan.chapters.len()>300{return Err(RepoError::Validation("import requires 1–300 chapters".into()));}
    let mut ids=std::collections::HashSet::new();let mut blocks=std::collections::HashSet::new();let mut bytes=0usize;let mut count=0;
    for c in &plan.chapters {
        if c.chapter_id.is_empty()||c.chapter_id.len()>200||c.title.encode_utf16().count()>500||!ids.insert(c.chapter_id.clone())||c.scenes.is_empty(){return Err(RepoError::Validation("invalid imported chapter".into()));}
        for s in &c.scenes {count+=1;bytes+=s.head_json.len();if s.scene_id.is_empty()||s.scene_id.len()>200||s.title.encode_utf16().count()>500||!ids.insert(s.scene_id.clone()){return Err(RepoError::Validation("invalid imported scene identity".into()));}let (_,_,projected)=crate::docprofile::validate_and_project(&s.head_json)?;for (block,_) in projected{if !blocks.insert(block){return Err(RepoError::Validation("duplicate imported block identity".into()));}}}
    }
    if count>1000||bytes>8_000_000{return Err(RepoError::Validation("manuscript import exceeds limits".into()));}
    let tx=conn.unchecked_transaction()?;let p=get_project(&tx)?;
    if p.structure_revision!=expected_structure{return Err(RepoError::StaleStructure{stored:p.structure_revision,expected:expected_structure});}
    let old_scenes=list_scenes(&tx)?;let old_chapters=list_chapters(&tx)?;
    if old_scenes.iter().any(|s|ids.contains(&s.scene_id))||old_chapters.iter().any(|c|ids.contains(&c.chapter_id)){return Err(RepoError::Validation("import identity already exists".into()));}
    for old in old_scenes {if let Some(head)=old.head_json{let (_,_,old_blocks)=crate::docprofile::validate_and_project(&head)?;if old_blocks.iter().any(|(id,_)|blocks.contains(id)){return Err(RepoError::Validation("imported block identity already exists".into()));}}}
    let start:i64=tx.query_row("SELECT COALESCE(MAX(order_index)+1,0) FROM chapter",[],|r|r.get(0))?;
    bump_structure_tx(&tx,now_ms())?;
    for (ci,c) in plan.chapters.iter().enumerate(){
        tx.execute("INSERT INTO chapter(chapter_id,project_id,title,order_index,deleted) VALUES(?1,?2,?3,?4,0)",params![c.chapter_id,p.project_id,c.title,start+ci as i64])?;
        for (si,s) in c.scenes.iter().enumerate(){
            tx.execute("INSERT INTO scene(scene_id,chapter_id,title,order_index,revision,deleted,updated_at) VALUES(?1,?2,?3,?4,0,0,?5)",params![s.scene_id,c.chapter_id,s.title,si as i64,now_ms()])?;
            let (_,text,_)=crate::docprofile::validate_and_project(&s.head_json)?;
            let job_id:String=tx.query_row("SELECT lower(hex(randomblob(16)))",[],|r|r.get(0))?;
            let job=JobSpec{job_id,task:"scene_extraction".into(),provider_id:"mock-fixture".into(),prompt_version:"mock-p1".into(),schema_version:"1.0".into(),order_sensitive:false};
            commit_head_tx(&tx,&s.scene_id,0,&s.head_json,&text,&job)?;
        }
    }
    tx.commit()?;Ok(plan.chapters[0].scenes[0].scene_id.clone())
}
