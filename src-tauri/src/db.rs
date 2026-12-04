// Database open/migrate. One SQLite file per project, WAL mode, foreign keys enforced.

use crate::domain::RepoError;
use rusqlite::Connection;
use std::sync::atomic::{AtomicU64, Ordering as AtomicOrdering};

static STAGE_COUNTER: AtomicU64 = AtomicU64::new(0);

/// Unique, operation-owned staging path (SC03.1): never a predictable
/// destination+PID name that an interrupted attempt could leave behind.
/// Shared by every publication endpoint (db/txt/bak) so their policies stay
/// unified (SC03.3).
pub fn staging_path(path: &Path, tag: &str) -> PathBuf {
    let n = STAGE_COUNTER.fetch_add(1, AtomicOrdering::Relaxed) + ((std::process::id() as u64) << 24);
    let name = format!(".{}.{}.{}.staging", path.file_name().and_then(|n| n.to_str()).unwrap_or("file"), tag, n);
    path.parent().unwrap_or(Path::new(".")).join(name)
}

/// Collision-free pre-migration backup name (SC03.1): the first free name of
/// `<file>.pre-migration.bak`, `<file>.pre-migration-2.bak`, ... A leftover
/// backup from an interrupted earlier migration must never block opening the
/// project (the old fixed name made every later open fail forever).
pub fn pre_migration_backup_path(path: &Path) -> PathBuf {
    let stem = path.file_stem().and_then(|s| s.to_str()).unwrap_or("project");
    let parent = path.parent().unwrap_or(Path::new("."));
    for n in 1.. {
        let name = if n == 1 {
            format!("{stem}.pre-migration.bak")
        } else {
            format!("{stem}.pre-migration-{n}.bak")
        };
        let candidate = parent.join(name);
        if !candidate.exists() {
            return candidate;
        }
    }
    unreachable!("bounded by the filesystem's file count")
}
use std::path::{Path, PathBuf};

pub const MIGRATIONS: &[&str] = &[
    // 0001 initial schema
    r#"
    CREATE TABLE project (
      project_id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      structure_revision INTEGER NOT NULL DEFAULT 1 CHECK (structure_revision >= 1),
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    );

    CREATE TABLE chapter (
      chapter_id TEXT PRIMARY KEY,
      project_id TEXT NOT NULL REFERENCES project(project_id) ON DELETE CASCADE,
      title TEXT NOT NULL,
      order_index INTEGER NOT NULL,
      deleted INTEGER NOT NULL DEFAULT 0,
      UNIQUE (chapter_id)
    );
    CREATE INDEX idx_chapter_order ON chapter(project_id, order_index);

    CREATE TABLE scene (
      scene_id TEXT PRIMARY KEY,
      chapter_id TEXT NOT NULL REFERENCES chapter(chapter_id) ON DELETE CASCADE,
      title TEXT NOT NULL,
      order_index INTEGER NOT NULL,
      revision INTEGER NOT NULL DEFAULT 0 CHECK (revision >= 0),
      content_hash TEXT,
      head_json TEXT,
      plain_text TEXT,
      deleted INTEGER NOT NULL DEFAULT 0,
      updated_at INTEGER
    );
    CREATE INDEX idx_scene_order ON scene(chapter_id, order_index);

    CREATE TABLE scene_snapshot (
      scene_id TEXT NOT NULL REFERENCES scene(scene_id) ON DELETE CASCADE,
      revision INTEGER NOT NULL CHECK (revision >= 1),
      head_json TEXT NOT NULL,
      plain_text TEXT NOT NULL,
      content_hash TEXT NOT NULL,
      saved_at INTEGER NOT NULL,
      PRIMARY KEY (scene_id, revision)
    );

    CREATE TABLE analysis_job (
      job_id TEXT PRIMARY KEY,
      project_id TEXT NOT NULL REFERENCES project(project_id) ON DELETE CASCADE,
      scene_id TEXT NOT NULL REFERENCES scene(scene_id) ON DELETE CASCADE,
      input_revision INTEGER NOT NULL,
      input_structure_revision INTEGER NOT NULL,
      task TEXT NOT NULL,
      provider_id TEXT NOT NULL,
      prompt_version TEXT NOT NULL,
      schema_version TEXT NOT NULL,
      idempotency_key TEXT NOT NULL UNIQUE,
      order_sensitive INTEGER NOT NULL DEFAULT 0,
      state TEXT NOT NULL CHECK (state IN ('queued','running','succeeded','failed','cancelled','obsolete')),
      attempts INTEGER NOT NULL DEFAULT 0,
      error TEXT,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    );
    CREATE INDEX idx_job_scene ON analysis_job(scene_id, state);

    CREATE TABLE scene_summary (
      scene_id TEXT NOT NULL REFERENCES scene(scene_id) ON DELETE CASCADE,
      input_revision INTEGER NOT NULL,
      job_id TEXT NOT NULL REFERENCES analysis_job(job_id) ON DELETE CASCADE,
      summary TEXT NOT NULL,
      summary_evidence TEXT NOT NULL DEFAULT '[]',
      provider_id TEXT NOT NULL,
      stale INTEGER NOT NULL DEFAULT 0,
      created_at INTEGER NOT NULL,
      PRIMARY KEY (scene_id, input_revision)
    );

    CREATE TABLE derived_entity (
      entity_id TEXT PRIMARY KEY,
      project_id TEXT NOT NULL REFERENCES project(project_id) ON DELETE CASCADE,
      name TEXT NOT NULL,
      kind TEXT NOT NULL CHECK (kind IN ('character','place','item','organization','other')),
      aliases TEXT NOT NULL DEFAULT '[]',
      description TEXT,
      origin_job TEXT NOT NULL REFERENCES analysis_job(job_id) ON DELETE CASCADE,
      first_seen_anchor TEXT NOT NULL,
      first_seen_revision INTEGER NOT NULL,
      review_status TEXT NOT NULL DEFAULT 'provisional' CHECK (review_status IN ('provisional','confirmed','disputed','superseded')),
      stale INTEGER NOT NULL DEFAULT 0,
      UNIQUE (project_id, name)
    );

    CREATE TABLE derived_fact (
      fact_id TEXT PRIMARY KEY,
      project_id TEXT NOT NULL REFERENCES project(project_id) ON DELETE CASCADE,
      scene_id TEXT NOT NULL REFERENCES scene(scene_id) ON DELETE CASCADE,
      input_revision INTEGER NOT NULL,
      job_id TEXT NOT NULL REFERENCES analysis_job(job_id) ON DELETE CASCADE,
      subject_entity_id TEXT NOT NULL REFERENCES derived_entity(entity_id) ON DELETE CASCADE,
      subject_name TEXT NOT NULL,
      predicate TEXT NOT NULL,
      value TEXT NOT NULL,
      epistemic_scope TEXT NOT NULL CHECK (epistemic_scope IN ('explicit_narration','character_belief','reported_claim','inference')),
      holder_key TEXT,
      time_label TEXT,
      anchor TEXT NOT NULL,
      review_status TEXT NOT NULL DEFAULT 'provisional' CHECK (review_status IN ('provisional','confirmed','disputed','superseded')),
      stale INTEGER NOT NULL DEFAULT 0,
      created_at INTEGER NOT NULL
    );
    CREATE INDEX idx_fact_scene ON derived_fact(scene_id, stale);
    CREATE INDEX idx_fact_entity ON derived_fact(subject_entity_id);

    CREATE VIRTUAL TABLE scene_fts USING fts5(plain_text, scene_id UNINDEXED);
    "#,
    // 0002 C05: separate evidence supports from facts, and entity identity
    // that is NOT name-unique (two unrelated people may share a name; one
    // person with several names merges only via explicit resolution).
    r#"
    -- Rebuild derived_entity WITHOUT UNIQUE(project_id, name).
    CREATE TABLE derived_entity_new (
      entity_id TEXT PRIMARY KEY,
      project_id TEXT NOT NULL REFERENCES project(project_id) ON DELETE CASCADE,
      name TEXT NOT NULL,
      kind TEXT NOT NULL CHECK (kind IN ('character','place','item','organization','other')),
      aliases TEXT NOT NULL DEFAULT '[]',
      description TEXT,
      origin_job TEXT NOT NULL REFERENCES analysis_job(job_id) ON DELETE CASCADE,
      first_seen_anchor TEXT NOT NULL,
      first_seen_revision INTEGER NOT NULL,
      review_status TEXT NOT NULL DEFAULT 'provisional' CHECK (review_status IN ('provisional','confirmed','disputed','superseded')),
      stale INTEGER NOT NULL DEFAULT 0
    );
    INSERT INTO derived_entity_new SELECT entity_id, project_id, name, kind, aliases, description, origin_job, first_seen_anchor, first_seen_revision, review_status, stale FROM derived_entity;

    -- Rebuild derived_fact against the new entity table (rows preserved).
    CREATE TABLE derived_fact_new (
      fact_id TEXT PRIMARY KEY,
      project_id TEXT NOT NULL REFERENCES project(project_id) ON DELETE CASCADE,
      scene_id TEXT NOT NULL REFERENCES scene(scene_id) ON DELETE CASCADE,
      input_revision INTEGER NOT NULL,
      job_id TEXT NOT NULL REFERENCES analysis_job(job_id) ON DELETE CASCADE,
      subject_entity_id TEXT NOT NULL REFERENCES derived_entity_new(entity_id) ON DELETE CASCADE,
      subject_name TEXT NOT NULL,
      predicate TEXT NOT NULL,
      value TEXT NOT NULL,
      epistemic_scope TEXT NOT NULL CHECK (epistemic_scope IN ('explicit_narration','character_belief','reported_claim','inference')),
      holder_key TEXT,
      time_label TEXT,
      anchor TEXT NOT NULL,
      review_status TEXT NOT NULL DEFAULT 'provisional' CHECK (review_status IN ('provisional','confirmed','disputed','superseded')),
      stale INTEGER NOT NULL DEFAULT 0,
      created_at INTEGER NOT NULL
    );
    INSERT INTO derived_fact_new SELECT fact_id, project_id, scene_id, input_revision, job_id, subject_entity_id, subject_name, predicate, value, epistemic_scope, holder_key, time_label, anchor, review_status, stale, created_at FROM derived_fact;
    DROP TABLE derived_fact;
    DROP TABLE derived_entity;
    ALTER TABLE derived_entity_new RENAME TO derived_entity;
    ALTER TABLE derived_fact_new RENAME TO derived_fact;
    CREATE INDEX idx_fact_scene ON derived_fact(scene_id, stale);
    CREATE INDEX idx_fact_entity ON derived_fact(subject_entity_id);

    -- One support row per existing fact, seeded from its primary anchor.
    -- Provenance comes from the fact's own job; anchors without a quote are
    -- skipped (our extractions always carry them; the import validator
    -- quarantines unverifiable records).
    CREATE TABLE fact_support (
      support_id TEXT PRIMARY KEY,
      fact_id TEXT NOT NULL REFERENCES derived_fact(fact_id) ON DELETE CASCADE,
      scene_id TEXT NOT NULL,
      scene_revision INTEGER NOT NULL,
      block_id TEXT NOT NULL,
      exact_quote TEXT NOT NULL,
      content_hash TEXT NOT NULL,
      job_id TEXT NOT NULL,
      provider_id TEXT NOT NULL,
      prompt_version TEXT NOT NULL,
      schema_version TEXT NOT NULL,
      stale INTEGER NOT NULL DEFAULT 0,
      created_at INTEGER NOT NULL
    );
    CREATE INDEX idx_support_fact ON fact_support(fact_id, stale);
    CREATE INDEX idx_support_scene ON fact_support(scene_id, scene_revision);
    INSERT INTO fact_support (support_id, fact_id, scene_id, scene_revision, block_id, exact_quote, content_hash, job_id, provider_id, prompt_version, schema_version, stale, created_at)
    SELECT 'sup-' || f.fact_id, f.fact_id, f.scene_id, f.input_revision,
           COALESCE(json_extract(f.anchor, '$.start_block_id'), json_extract(f.anchor, '$.block_id'), ''),
           COALESCE(json_extract(f.anchor, '$.exact_quote'), ''),
           COALESCE((SELECT s.content_hash FROM scene_snapshot s WHERE s.scene_id = f.scene_id AND s.revision = f.input_revision), ''),
           f.job_id,
           COALESCE(j.provider_id, ''), COALESCE(j.prompt_version, ''), COALESCE(j.schema_version, ''),
           f.stale, f.created_at
    FROM derived_fact f LEFT JOIN analysis_job j ON j.job_id = f.job_id
    WHERE COALESCE(json_extract(f.anchor, '$.exact_quote'), '') != '';
    "#,
    // 0003 C06: 'declined' is a legitimate TERMINAL job state — a fixture
    // provider refusal must not burn retry attempts. Rebuilding the table is
    // required because SQLite CHECK constraints cannot be altered. The FK
    // pragma toggle happens OUTSIDE the transaction (it is a no-op inside
    // one); the rebuild itself and the version-row update run INSIDE one
    // transaction with a foreign_key_check before commit (MP01B, SQLite's
    // documented generalized schema-change procedure), so an interruption at
    // ANY point rolls back cleanly instead of stranding a half-rebuilt
    // schema. Databases already stranded by the earlier non-transactional
    // code are detected and repaired by `repair_interrupted_v3`.
    r#"
    DROP TABLE IF EXISTS analysis_job_new;
    CREATE TABLE analysis_job_new (
      job_id TEXT PRIMARY KEY,
      project_id TEXT NOT NULL REFERENCES project(project_id) ON DELETE CASCADE,
      scene_id TEXT NOT NULL REFERENCES scene(scene_id) ON DELETE CASCADE,
      input_revision INTEGER NOT NULL,
      input_structure_revision INTEGER NOT NULL,
      task TEXT NOT NULL,
      provider_id TEXT NOT NULL,
      prompt_version TEXT NOT NULL,
      schema_version TEXT NOT NULL,
      idempotency_key TEXT NOT NULL UNIQUE,
      order_sensitive INTEGER NOT NULL DEFAULT 0,
      state TEXT NOT NULL CHECK (state IN ('queued','running','succeeded','failed','declined','cancelled','obsolete')),
      attempts INTEGER NOT NULL DEFAULT 0,
      error TEXT,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    );
    INSERT INTO analysis_job_new SELECT job_id, project_id, scene_id, input_revision, input_structure_revision, task, provider_id, prompt_version, schema_version, idempotency_key, order_sensitive, state, attempts, error, created_at, updated_at FROM analysis_job;
    DROP TABLE analysis_job;
    ALTER TABLE analysis_job_new RENAME TO analysis_job;
    CREATE INDEX idx_job_scene ON analysis_job(scene_id, state);
    "#,
    // 0004 MP02/MP03: scoped assertion identity, author corrections, and
    // per-attempt job ownership — all additive ALTERs, compatible with every
    // upgraded database.
    r#"
    ALTER TABLE derived_fact ADD COLUMN holder_entity_id TEXT REFERENCES derived_entity(entity_id);
    ALTER TABLE derived_fact ADD COLUMN author_value TEXT;
    ALTER TABLE derived_fact ADD COLUMN author_note TEXT;
    ALTER TABLE analysis_job ADD COLUMN attempt_token TEXT;
    ALTER TABLE derived_entity ADD COLUMN author_separated INTEGER NOT NULL DEFAULT 0;
    "#,
    // 0005: immutable per-support locators and reversible author identity links.
    // Old supports stay NULL until a unique source can be proved or reanalyzed.
    r#"
    ALTER TABLE fact_support ADD COLUMN anchor TEXT;
    ALTER TABLE derived_entity ADD COLUMN identity_target TEXT REFERENCES derived_entity(entity_id);
    "#,

    // 0006: author planning, editorial decisions, and source-linked review workspace.
    r#"
    CREATE TABLE author_workspace (
      project_id TEXT PRIMARY KEY REFERENCES project(project_id) ON DELETE CASCADE,
      revision INTEGER NOT NULL CHECK(revision >= 0),
      document TEXT NOT NULL,
      updated_at INTEGER NOT NULL
    );
    "#,
    // 7: extracted event/function candidates travel with their scene summary.
    r#"ALTER TABLE scene_summary ADD COLUMN beats TEXT NOT NULL DEFAULT '[]';"#,
    // 8: local recovery versions are not canonical scenes or model context.
    r#"CREATE TABLE recovery_draft (
      kind TEXT NOT NULL CHECK(kind IN ('scene','workspace')),
      target_id TEXT NOT NULL, writer_id TEXT NOT NULL,
      generation INTEGER NOT NULL CHECK(generation >= 0),
      base_revision INTEGER NOT NULL CHECK(base_revision >= 0),
      payload_json TEXT, updated_at INTEGER NOT NULL,
      PRIMARY KEY(kind,target_id,writer_id)
    );"#,
    // 9: committed-edit ledger and explicit local focus intervals. No backfill
    // from imported/history prose: it is not evidence of writing performed now.
    r#"CREATE TABLE writing_activity (
      id TEXT PRIMARY KEY, scene_id TEXT NOT NULL REFERENCES scene(scene_id),
      revision INTEGER NOT NULL CHECK(revision>0), recorded_at INTEGER NOT NULL,
      before_words INTEGER NOT NULL CHECK(before_words>=0), after_words INTEGER NOT NULL CHECK(after_words>=0),
      origin TEXT NOT NULL CHECK(origin='edit'), UNIQUE(scene_id,revision)
    );
    CREATE INDEX writing_activity_date ON writing_activity(recorded_at,id);
    CREATE TABLE focus_interval (id TEXT PRIMARY KEY, session_id TEXT NOT NULL,
      started_at INTEGER NOT NULL, ended_at INTEGER NOT NULL CHECK(ended_at>started_at AND ended_at-started_at<=60000));
    CREATE INDEX focus_interval_date ON focus_interval(started_at,ended_at);"#,
    // 10: rebuildable, local passage index. Never exported as source truth.
    // Clearing happens in the SAME transaction as source mutations/purge.
    r#"
    CREATE TABLE retrieval_meta (id INTEGER PRIMARY KEY CHECK(id=1),
      index_version INTEGER NOT NULL, ready INTEGER NOT NULL CHECK(ready IN (0,1)),
      generation INTEGER NOT NULL DEFAULT 0);
    INSERT INTO retrieval_meta VALUES(1,1,0,0);
    CREATE VIRTUAL TABLE source_passage_fts USING fts5(
      key UNINDEXED, kind UNINDEXED, source_id UNINDEXED, revision UNINDEXED,
      content_hash UNINDEXED, block_id UNINDEXED, start_utf16 UNINDEXED,
      end_utf16 UNINDEXED, ordinal UNINDEXED, chapter_id UNINDEXED, title, body,
      tokenize='unicode61 remove_diacritics 0');
    CREATE TRIGGER retrieval_scene_insert AFTER INSERT ON scene
    BEGIN
      DELETE FROM source_passage_fts;
      UPDATE retrieval_meta SET ready=0,generation=generation+1 WHERE id=1;
    END;
    CREATE TRIGGER retrieval_scene_update AFTER UPDATE ON scene
    BEGIN
      DELETE FROM source_passage_fts;
      UPDATE retrieval_meta SET ready=0,generation=generation+1 WHERE id=1;
    END;
    CREATE TRIGGER retrieval_scene_delete AFTER DELETE ON scene
    BEGIN
      DELETE FROM source_passage_fts;
      UPDATE retrieval_meta SET ready=0,generation=generation+1 WHERE id=1;
    END;
    CREATE TRIGGER retrieval_chapter_insert AFTER INSERT ON chapter
    BEGIN
      DELETE FROM source_passage_fts;
      UPDATE retrieval_meta SET ready=0,generation=generation+1 WHERE id=1;
    END;
    CREATE TRIGGER retrieval_chapter_update AFTER UPDATE ON chapter
    BEGIN
      DELETE FROM source_passage_fts;
      UPDATE retrieval_meta SET ready=0,generation=generation+1 WHERE id=1;
    END;
    CREATE TRIGGER retrieval_chapter_delete AFTER DELETE ON chapter
    BEGIN
      DELETE FROM source_passage_fts;
      UPDATE retrieval_meta SET ready=0,generation=generation+1 WHERE id=1;
    END;
    CREATE TRIGGER retrieval_project_insert AFTER INSERT ON project
    BEGIN
      DELETE FROM source_passage_fts;
      UPDATE retrieval_meta SET ready=0,generation=generation+1 WHERE id=1;
    END;
    CREATE TRIGGER retrieval_project_update AFTER UPDATE ON project
    BEGIN
      DELETE FROM source_passage_fts;
      UPDATE retrieval_meta SET ready=0,generation=generation+1 WHERE id=1;
    END;
    CREATE TRIGGER retrieval_project_delete AFTER DELETE ON project
    BEGIN
      DELETE FROM source_passage_fts;
      UPDATE retrieval_meta SET ready=0,generation=generation+1 WHERE id=1;
    END;
    CREATE TRIGGER retrieval_author_workspace_insert AFTER INSERT ON author_workspace
    BEGIN
      DELETE FROM source_passage_fts;
      UPDATE retrieval_meta SET ready=0,generation=generation+1 WHERE id=1;
    END;
    CREATE TRIGGER retrieval_author_workspace_update AFTER UPDATE ON author_workspace WHEN json_extract(OLD.document,'$.documentation.references') IS NOT json_extract(NEW.document,'$.documentation.references') OR json_extract(OLD.document,'$.documentation.library') IS NOT json_extract(NEW.document,'$.documentation.library')
    BEGIN
      DELETE FROM source_passage_fts;
      UPDATE retrieval_meta SET ready=0,generation=generation+1 WHERE id=1;
    END;
    CREATE TRIGGER retrieval_author_workspace_delete AFTER DELETE ON author_workspace
    BEGIN
      DELETE FROM source_passage_fts;
      UPDATE retrieval_meta SET ready=0,generation=generation+1 WHERE id=1;
    END;
    "#,
    // 11: transactional change outbox and durable bounded maintenance targets.
    r#"
    CREATE TABLE maintenance_meta(id INTEGER PRIMARY KEY CHECK(id=1),generation INTEGER NOT NULL DEFAULT 0,paused INTEGER NOT NULL DEFAULT 0 CHECK(paused IN(0,1)));
    INSERT INTO maintenance_meta(id) VALUES(1);
    CREATE TABLE maintenance_root(
      id TEXT PRIMARY KEY DEFAULT (lower(hex(randomblob(16)))),cause_key TEXT NOT NULL,event TEXT NOT NULL,
      state TEXT NOT NULL DEFAULT 'pending' CHECK(state IN('pending','planned','completed','superseded','failed')),
      plan_generation INTEGER NOT NULL DEFAULT -1,cursor INTEGER NOT NULL DEFAULT 0,total INTEGER NOT NULL DEFAULT 0,
      plan_hash TEXT,notice TEXT NOT NULL DEFAULT '',error TEXT);
    CREATE TABLE maintenance_task(
      id TEXT PRIMARY KEY,root_id TEXT NOT NULL REFERENCES maintenance_root(id) ON DELETE CASCADE,
      scene_id TEXT NOT NULL,generation INTEGER NOT NULL,reason TEXT NOT NULL,priority INTEGER NOT NULL,
      state TEXT NOT NULL CHECK(state IN('pending','running','completed','failed','obsolete')),
      attempt_token TEXT,attempts INTEGER NOT NULL DEFAULT 0,error TEXT,
      UNIQUE(root_id,scene_id));
    CREATE INDEX maintenance_root_state ON maintenance_root(state,plan_generation);
    CREATE INDEX maintenance_task_ready ON maintenance_task(state,generation,priority);
    CREATE TRIGGER maintenance_new_root AFTER INSERT ON maintenance_root
    BEGIN
      UPDATE maintenance_root SET event=json_set(NEW.event,'$.event_id',NEW.id,'$.root_event_id',NEW.id,'$.parent_event_id',NULL) WHERE id=NEW.id;
      UPDATE maintenance_root SET state='superseded' WHERE id<>NEW.id AND cause_key=NEW.cause_key AND state IN('pending','planned','failed');
      UPDATE maintenance_task SET state='obsolete',attempt_token=NULL WHERE root_id IN(SELECT id FROM maintenance_root WHERE state='superseded');
      UPDATE maintenance_task SET state='pending',attempt_token=NULL WHERE state='running';
      UPDATE maintenance_meta SET generation=generation+1 WHERE id=1;
    END;

    CREATE TRIGGER maintenance_source_insert AFTER INSERT ON scene WHEN NEW.deleted=0 AND NEW.revision>0 AND NEW.content_hash IS NOT NULL
    BEGIN INSERT INTO maintenance_root(cause_key,event) VALUES('source_saved:'||NEW.scene_id,json_object('contract_version',1,'event_id','','root_event_id','','parent_event_id',NULL,'project_id',(SELECT project_id FROM project LIMIT 1),'created_at',CAST(unixepoch('subsec')*1000 AS INTEGER),'kind','source_saved','origin','canonical_commit','intent','refresh_source','target_ids',json_array(NEW.scene_id),'before',NULL,'after',json_object('revision',NEW.revision,'content_hash',NEW.content_hash))); END;
    CREATE TRIGGER maintenance_source_update AFTER UPDATE OF revision,content_hash ON scene WHEN NEW.deleted=0 AND NEW.revision>OLD.revision AND NEW.content_hash IS NOT NULL AND NEW.content_hash IS NOT OLD.content_hash
    BEGIN INSERT INTO maintenance_root(cause_key,event) VALUES('source_saved:'||NEW.scene_id,json_object('contract_version',1,'event_id','','root_event_id','','parent_event_id',NULL,'project_id',(SELECT project_id FROM project LIMIT 1),'created_at',CAST(unixepoch('subsec')*1000 AS INTEGER),'kind','source_saved','origin','canonical_commit','intent','refresh_source','target_ids',json_array(NEW.scene_id),'before',CASE WHEN OLD.revision>0 AND OLD.content_hash IS NOT NULL THEN json_object('revision',OLD.revision,'content_hash',OLD.content_hash) ELSE NULL END,'after',json_object('revision',NEW.revision,'content_hash',NEW.content_hash))); END;
    CREATE TRIGGER maintenance_structure AFTER UPDATE OF structure_revision ON project WHEN NEW.structure_revision>OLD.structure_revision
    BEGIN INSERT INTO maintenance_root(cause_key,event) VALUES('structure',json_object('contract_version',1,'event_id','','root_event_id','','parent_event_id',NULL,'project_id',NEW.project_id,'created_at',CAST(unixepoch('subsec')*1000 AS INTEGER),'kind','structure_changed','origin','author_command','intent','recheck_structure','target_ids',json_array(NEW.project_id),'before',json_object('revision',OLD.structure_revision,'content_hash',NULL),'after',json_object('revision',NEW.structure_revision,'content_hash',NULL))); END;

    -- Filter duplicates before INSERT: an outer workspace UPSERT can override
    -- a trigger INSERT OR IGNORE conflict policy. Never rely on IGNORE alone.
    CREATE TRIGGER maintenance_reference_insert AFTER INSERT ON author_workspace
    BEGIN
      INSERT OR IGNORE INTO maintenance_root(id,cause_key,event)
      SELECT json_extract(j.value,'$.event_id'),'reference_lifecycle:'||json_extract(j.value,'$.target_ids[0]'),j.value
      FROM json_each(NEW.document,'$.documentation.library.changes') j
      WHERE NOT EXISTS (SELECT 1 FROM maintenance_root r WHERE r.id=json_extract(j.value,'$.event_id'));
    END;

    CREATE TRIGGER maintenance_reference_update AFTER UPDATE OF document ON author_workspace
    BEGIN
      INSERT OR IGNORE INTO maintenance_root(id,cause_key,event)
      SELECT json_extract(j.value,'$.event_id'),'reference_lifecycle:'||json_extract(j.value,'$.target_ids[0]'),j.value
      FROM json_each(NEW.document,'$.documentation.library.changes') j
      WHERE NOT EXISTS (SELECT 1 FROM maintenance_root r WHERE r.id=json_extract(j.value,'$.event_id'));
    END;

    -- Upgrade consumes existing P02 roots once; generated notes are not roots.
    INSERT OR IGNORE INTO maintenance_root(id,cause_key,event)
      SELECT json_extract(j.value,'$.event_id'),'reference_lifecycle:'||json_extract(j.value,'$.target_ids[0]'),j.value
      FROM author_workspace w,json_each(w.document,'$.documentation.library.changes') j;
    -- Existing manuscripts get one initial sweep under fresh runtime consent.
    INSERT INTO maintenance_root(cause_key,event) SELECT 'source_saved:'||s.scene_id,json_object('contract_version',1,'event_id','','root_event_id','','parent_event_id',NULL,'project_id',(SELECT project_id FROM project LIMIT 1),'created_at',CAST(unixepoch('subsec')*1000 AS INTEGER),'kind','source_saved','origin','canonical_commit','intent','refresh_source','target_ids',json_array(s.scene_id),'before',NULL,'after',json_object('revision',s.revision,'content_hash',s.content_hash)) FROM scene s WHERE s.deleted=0 AND s.revision>0 AND s.content_hash IS NOT NULL;
    "#,
    // 012: author-owned local proofreading choices. No AI/workspace triggers.
    r#"
    CREATE TABLE proof_preferences (
      project_id TEXT PRIMARY KEY REFERENCES project(project_id) ON DELETE CASCADE,
      revision INTEGER NOT NULL CHECK(revision>=0),
      document TEXT NOT NULL CHECK(json_valid(document))
    );
    "#,
    // 013: project-local structural receipts. They reference immutable scene
    // snapshots; portable JSON exports do not import execution/undo history.
    r#"
    CREATE TABLE chapter_operation (
      operation_id TEXT PRIMARY KEY,
      project_id TEXT NOT NULL REFERENCES project(project_id) ON DELETE CASCADE,
      source_scene_id TEXT NOT NULL REFERENCES scene(scene_id),
      created_at INTEGER NOT NULL,
      record_json TEXT NOT NULL CHECK(json_valid(record_json))
    );
    CREATE INDEX idx_chapter_operation_time ON chapter_operation(created_at DESC);
    "#,
];

/// Migrations whose foreign-key enforcement toggle happens outside the
/// transaction. Their schema rebuild and version update remain transactional.
const OUT_OF_TX_MIGRATIONS: &[i64] = &[3];

fn apply_pragmas(conn: &Connection) -> rusqlite::Result<()> {
    // Foreign keys must be enabled per connection; a declaration alone enforces nothing (S11).
    conn.execute_batch(
        "PRAGMA foreign_keys = ON;
         PRAGMA journal_mode = WAL;",
    )?;
    let fk_on: i64 = conn.query_row("PRAGMA foreign_keys", [], |r| r.get(0))?;
    if fk_on != 1 {
        return Err(rusqlite::Error::ToSqlConversionFailure(
            "foreign_keys pragma did not stick".into(),
        ));
    }
    Ok(())
}

/// Open (and migrate if needed) an existing project database.
/// Preflight first (C03): refuse unrelated SQLite files and future schema
/// versions BEFORE mutating anything, and back up before applying a migration.
pub fn open(path: &Path) -> Result<Connection, RepoError> {
    if !path.exists() {
        return Err(RepoError::NotFound(format!(
            "project database not found: {}",
            path.display()
        )));
    }
    let conn = Connection::open(path).map_err(|e| RepoError::Storage(e.to_string()))?;
    // SA04: inspect BEFORE any persistent PRAGMAs or migrations — a rejected
    // file must not be mutated (e.g. switched to WAL) just by opening it.
    preflight(&conn)?;
    apply_pragmas(&conn)?;
    let pending = pending_migrations(&conn)?;
    if pending > 0 {
        // Consistent backup before any schema upgrade touches the file, at a
        // collision-free name (SC03.1): an interrupted earlier migration's
        // leftover backup must not block this open.
        let backup = pre_migration_backup_path(path);
        backup_vacuum_into(&conn, &backup)?;
    }
    migrate(&conn)?;
    Ok(conn)
}

/// Refuse files that are not ours: a novel-editor database must either be
/// empty/new or carry our schema_migrations table at a known version.
fn preflight(conn: &Connection) -> Result<(), RepoError> {
    let has_migrations: i64 = conn.query_row(
        "SELECT COUNT(*) FROM sqlite_master WHERE type = 'table' AND name = 'schema_migrations'",
        [], |r| r.get(0))?;
    let tables: i64 = conn.query_row(
        "SELECT COUNT(*) FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'",
        [], |r| r.get(0))?;
    let has_project: i64 = conn.query_row(
        "SELECT COUNT(*) FROM sqlite_master WHERE type = 'table' AND name = 'project'",
        [], |r| r.get(0))?;
    if has_migrations == 0 && tables > 0 {
        return Err(RepoError::Validation(
            "this file is not a novel-editor project database (unknown tables, no schema history)".into(),
        ));
    }
    // A schema_migrations table alone is not ownership: an unrelated schema
    // that happens to have one must still be refused, not adopted.
    if has_migrations > 0 && has_project == 0 {
        return Err(RepoError::Validation(
            "this file has a schema_migrations table but no novel-editor project table".into(),
        ));
    }
    if has_migrations > 0 {
        let version: i64 = conn.query_row(
            "SELECT COALESCE(MAX(version), 0) FROM schema_migrations", [], |r| r.get(0))?;
        if version > MIGRATIONS.len() as i64 {
            return Err(RepoError::Validation(format!(
                "project schema version {version} is newer than this application supports ({}); upgrade the app first",
                MIGRATIONS.len()
            )));
        }
    }
    Ok(())
}

fn pending_migrations(conn: &Connection) -> Result<i64, RepoError> {
    let has: i64 = conn.query_row(
        "SELECT COUNT(*) FROM sqlite_master WHERE type = 'table' AND name = 'schema_migrations'",
        [], |r| r.get(0))?;
    if has == 0 { return Ok(MIGRATIONS.len() as i64); }
    let current: i64 = conn.query_row(
        "SELECT COALESCE(MAX(version), 0) FROM schema_migrations", [], |r| r.get(0))?;
    Ok((MIGRATIONS.len() as i64 - current).max(0))
}

/// Create a brand-new project database file. Refuses to overwrite an existing file.
pub fn create(path: &Path) -> Result<Connection, RepoError> {
    if path.exists() {
        return Err(RepoError::Conflict(format!(
            "file already exists: {}",
            path.display()
        )));
    }
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent)
            .map_err(|e| RepoError::Storage(format!("cannot create directory: {e}")))?;
    }
    let conn = Connection::open(path).map_err(|e| RepoError::Storage(e.to_string()))?;
    apply_pragmas(&conn)?;
    migrate(&conn)?;
    Ok(conn)
}


/// MP01B: a database interrupted by the EARLIER non-transactional v3 code can
/// be stranded between DROP and RENAME. Detect the partial states
/// conservatively and repair WITHOUT deleting the last copy of the job rows:
/// - both tables present (interrupted mid-copy): the original is still
///   authoritative; drop the partial replacement and let the normal migration
///   rebuild it inside one transaction.
/// - only the replacement present (interrupted after DROP): it holds the
///   surviving copy; rename it into place and keep the on-disk pre-migration
///   backup untouched.
/// - neither present: refuse with a typed recovery error pointing at the
///   backup; never touch the backup or silently reset the project.
fn repair_interrupted_v3(conn: &Connection) -> Result<(), RepoError> {
    let table_exists = |name: &str| -> Result<bool, RepoError> {
        let n: i64 = conn.query_row(
            "SELECT COUNT(*) FROM sqlite_master WHERE type = 'table' AND name = ?1",
            [name], |r| r.get(0))?;
        Ok(n > 0)
    };
    let has_old = table_exists("analysis_job")?;
    let has_new = table_exists("analysis_job_new")?;
    if has_old && has_new {
        // Partial copy: the original table is authoritative. Drop the partial
        // replacement; the transactional migration rebuilds it atomically.
        conn.execute_batch("DROP TABLE analysis_job_new;")?;
    } else if !has_old && has_new {
        // The old code dropped the original AFTER copying; the replacement is
        // the surviving copy of the job rows. Rename it into place; the normal
        // migration then only records the version (its CREATE...new will find
        // the table absent and rebuild is skipped by the version check).
        conn.execute_batch(
            "ALTER TABLE analysis_job_new RENAME TO analysis_job;
             CREATE INDEX IF NOT EXISTS idx_job_scene ON analysis_job(scene_id, state);")?;
    } else if !has_old && !has_new {
        return Err(RepoError::Storage(
            "this database is missing its analysis_job table after an interrupted upgrade;              recover from the .pre-migration.bak backup beside the project file".into(),
        ));
    }
    Ok(())
}

/// Test support: build an OLDER-schema database (apply only the first `upto`
/// migrations) so migration tests exercise real upgrades, not rewound
/// version rows on an already-upgraded physical schema.
#[doc(hidden)]
pub fn migrate_upto(conn: &Connection, upto: i64) -> Result<(), RepoError> {
    conn.execute_batch(
        "CREATE TABLE IF NOT EXISTS schema_migrations (
           version INTEGER PRIMARY KEY,
           applied_at INTEGER NOT NULL
         );",
    )?;
    for (i, sql) in MIGRATIONS.iter().enumerate() {
        let version = (i + 1) as i64;
        if version > upto {
            break;
        }
        let tx = conn.unchecked_transaction()?;
        tx.execute_batch(sql)?;
        tx.execute(
            "INSERT INTO schema_migrations (version, applied_at) VALUES (?1, ?2)",
            rusqlite::params![version, crate::domain::now_ms()],
        )?;
        tx.commit()?;
    }
    Ok(())
}

pub fn migrate(conn: &Connection) -> Result<(), RepoError> {
    conn.execute_batch(
        "CREATE TABLE IF NOT EXISTS schema_migrations (
           version INTEGER PRIMARY KEY,
           applied_at INTEGER NOT NULL
         );",
    )?;
    let current: i64 = conn
        .query_row(
            "SELECT COALESCE(MAX(version), 0) FROM schema_migrations",
            [],
            |r| r.get(0),
        )
        .unwrap_or(0);
    for (i, sql) in MIGRATIONS.iter().enumerate() {
        let version = (i + 1) as i64;
        if version <= current {
            continue;
        }
        if OUT_OF_TX_MIGRATIONS.contains(&version) {
            // SQLite's documented generalized schema-change procedure (MP01B):
            // the FK pragma toggle must happen OUTSIDE a transaction (it is a
            // no-op inside one), but the rebuild itself, the referential
            // check, and the version-row update run INSIDE one transaction —
            // an interruption at any point rolls back cleanly. Enforcement is
            // restored on success AND on every error path.
            if version == 3 {
                repair_interrupted_v3(conn)?;
            }
            conn.execute_batch("PRAGMA foreign_keys = OFF;")?;
            let result = (|| -> Result<(), RepoError> {
                let tx = conn.unchecked_transaction()?;
                tx.execute_batch(sql)?;
                // Referential integrity BEFORE commit, with enforcement off.
                let violations: i64 = tx.query_row("SELECT COUNT(*) FROM pragma_foreign_key_check", [], |r| r.get(0))?;
                if violations > 0 {
                    return Err(RepoError::Storage(format!(
                        "migration {version} foreign-key check found {violations} violation(s); rolled back"
                    )));
                }
                tx.execute(
                    "INSERT INTO schema_migrations (version, applied_at) VALUES (?1, ?2)",
                    rusqlite::params![version, crate::domain::now_ms()],
                )?;
                tx.commit()?;
                Ok(())
            })();
            conn.execute_batch("PRAGMA foreign_keys = ON;")?;
            result?;
            continue;
        }
        let tx = conn.unchecked_transaction()?;
        tx.execute_batch(sql)?;
        tx.execute(
            "INSERT INTO schema_migrations (version, applied_at) VALUES (?1, ?2)",
            rusqlite::params![version, crate::domain::now_ms()],
        )?;
        tx.commit()?;
    }
    Ok(())
}

/// Consistent snapshot backup (S09): VACUUM INTO writes a compacted image that
/// includes WAL content; copying the main file alone would not.
pub fn backup_vacuum_into(conn: &Connection, dest: &Path) -> Result<(), RepoError> {
    if dest.exists() {
        return Err(RepoError::Conflict(format!(
            "backup destination already exists: {}",
            dest.display()
        )));
    }
    conn.execute_batch(&format!(
        "VACUUM INTO '{}'",
        dest.display().to_string().replace('\'', "''")
    ))
    .map_err(|e| RepoError::Storage(format!("backup failed: {e}")))?;
    Ok(())
}

/// Safe file publication (C03): write to a sibling temp file, then atomically
/// rename into place. `overwrite` must be explicit; the temp file is removed
/// on failure and the destination is never truncated mid-write.
pub fn publish_file(path: &Path, contents: &str, overwrite: bool) -> Result<(), RepoError> {
    publish_bytes(path,contents.as_bytes(),overwrite)
}
pub fn publish_bytes(path: &Path, contents: &[u8], overwrite: bool) -> Result<(), RepoError> {
    use std::io::Write;
    if path.exists() && !overwrite {
        return Err(RepoError::Conflict(format!("destination already exists (explicit overwrite required): {}",path.display())));
    }
    let parent=path.parent().filter(|p|!p.as_os_str().is_empty()).unwrap_or_else(||Path::new("."));
    std::fs::create_dir_all(parent).map_err(|e|RepoError::Storage(format!("cannot create export directory: {e}")))?;
    // A candidate name is not ownership. Exclusively create it before writing;
    // never truncate another operation's leftover staging file.
    let mut staging=None;
    for _ in 0..64 {
        let candidate=staging_path(path,"export");
        match std::fs::OpenOptions::new().write(true).create_new(true).open(&candidate) {
            Ok(file)=>{staging=Some((candidate,file));break;}
            Err(e) if e.kind()==std::io::ErrorKind::AlreadyExists=>continue,
            Err(e)=>return Err(RepoError::Storage(format!("cannot create export staging file: {e}"))),
        }
    }
    let (tmp,mut file)=staging.ok_or_else(||RepoError::Storage("cannot reserve an export staging file".into()))?;
    let written=file.write_all(contents).and_then(|_|file.sync_all());
    drop(file);
    if let Err(e)=written {let _=std::fs::remove_file(&tmp);return Err(RepoError::Storage(format!("export staging write failed: {e}")));}
    let published=if overwrite {std::fs::rename(&tmp,path)} else {std::fs::hard_link(&tmp,path)};
    if let Err(e)=published {
        let _=std::fs::remove_file(&tmp);
        if e.kind()==std::io::ErrorKind::AlreadyExists {return Err(RepoError::Conflict("destination already exists; explicit overwrite is required".into()));}
        return Err(RepoError::Storage(format!("atomic export publication is unsupported or failed: {e}")));
    }
    if !overwrite {std::fs::remove_file(&tmp).map_err(|e|RepoError::Storage(format!("export published, but staging cleanup failed: {e}")))?;}
    // Best available explicit directory durability on Unix. Other platforms
    // retain the OS rename/hard-link guarantee and require host verification.
    #[cfg(unix)]
    std::fs::File::open(parent).and_then(|f|f.sync_all()).map_err(|e|RepoError::Storage(format!("export published, but directory sync failed: {e}")))?;
    Ok(())
}

/// Publish a brand-new SQLite database file: build at a temp path, then rename
/// into place only when the destination is free. A failed build leaves no
/// half-written destination.
pub fn publish_new_db<F>(dest: &Path, build: F) -> Result<(), RepoError>
where
    F: FnOnce(&Connection) -> Result<(), RepoError>,
{
    if dest.exists() {
        return Err(RepoError::Conflict(format!(
            "destination already exists: {}",
            dest.display()
        )));
    }
    let parent = dest.parent().ok_or_else(|| RepoError::Validation("destination has no parent directory".into()))?;
    std::fs::create_dir_all(parent).ok();
    let tmp = staging_path(dest, "db");
    let result = (|| -> Result<(), RepoError> {
        let conn = Connection::open(&tmp).map_err(|e| RepoError::Storage(e.to_string()))?;
        apply_pragmas(&conn)?;
        build(&conn)?;
        // SA04: the connection MUST be fully closed before publication. In WAL
        // mode, dropping the last connection checkpoints the WAL into the main
        // file — renaming an open WAL database separates it from its journal
        // and corrupts the published image.
        drop(conn);
        Ok(())
    })();
    if let Err(e) = result {
        cleanup_staging(&tmp);
        return Err(e);
    }
    // No-clobber publication: hardlink or a clear error (SC03.3). WAL/SHM
    // sidecars append -wal/-shm to the FULL staging filename (SC03.4).
    if let Err(e) = std::fs::hard_link(&tmp, dest) {
        cleanup_staging(&tmp);
        if e.kind() == std::io::ErrorKind::AlreadyExists {
            return Err(RepoError::Conflict(format!(
                "destination already exists: {}",
                dest.display()
            )));
        }
        return Err(RepoError::Storage(format!(
            "filesystem does not support atomic no-clobber publication (hardlink): {e}"
        )));
    }
    std::fs::remove_file(&tmp).map_err(|e| RepoError::Storage(format!("temp cleanup failed: {e}")))?;
    Ok(())
}

/// Remove an operation-owned staging image and its WAL/SHM sidecars. The
/// sidecar names SQLite uses append -wal/-shm to the full database filename.
fn cleanup_staging(tmp: &Path) {
    let mut s = tmp.as_os_str().to_os_string();
    s.push("-wal");
    let _ = std::fs::remove_file(PathBuf::from(&s));
    let mut s2 = tmp.as_os_str().to_os_string();
    s2.push("-shm");
    let _ = std::fs::remove_file(PathBuf::from(&s2));
    let _ = std::fs::remove_file(tmp);
}

/// Publish a consistent backup image (SC03.1/SC03.3): VACUUM INTO a unique
/// operation-owned staging path — never a deterministic destination+PID name
/// an interrupted attempt could have left behind — then no-clobber publish via
/// hardlink (or a clear unsupported-filesystem error). Leftover files at old
/// predictable names are unrelated and are never consumed or deleted.
pub fn publish_backup(conn: &Connection, dest: &Path) -> Result<(), RepoError> {
    if dest.exists() {
        return Err(RepoError::Conflict(format!(
            "backup destination already exists (explicit choice required): {}",
            dest.display()
        )));
    }
    let tmp = staging_path(dest, "bak");
    if let Err(e) = backup_vacuum_into(conn, &tmp) {
        let _ = std::fs::remove_file(&tmp);
        return Err(e);
    }
    if let Err(e) = std::fs::hard_link(&tmp, dest) {
        let _ = std::fs::remove_file(&tmp);
        if e.kind() == std::io::ErrorKind::AlreadyExists {
            return Err(RepoError::Conflict(format!(
                "backup destination already exists (explicit choice required): {}",
                dest.display()
            )));
        }
        return Err(RepoError::Storage(format!(
            "filesystem does not support atomic no-clobber publication (hardlink): {e}"
        )));
    }
    std::fs::remove_file(&tmp).map_err(|e| RepoError::Storage(format!("temp cleanup failed: {e}")))?;
    Ok(())
}

pub fn integrity_check(conn: &Connection) -> Result<bool, RepoError> {
    let ok: String = conn.query_row("PRAGMA integrity_check", [], |r| r.get(0))?;
    Ok(ok == "ok")
}
