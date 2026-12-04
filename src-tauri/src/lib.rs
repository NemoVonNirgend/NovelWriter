pub mod chapter_boundary;
pub mod book_shelf;
pub mod library_cover;
pub mod auto_backup;
pub mod lorebook_files;
pub mod proof_preferences;
pub mod maintenance;
pub mod conversation;
pub mod retrieval;
pub mod reference_library;
pub mod book_changes;
pub mod source_contracts;
pub mod documentation;
pub mod documentation_tools;
// Tauri command surface: a narrow, validated domain bridge. The renderer never
// sends raw SQL; every mutation goes through one of these operations. File
// publication goes through temp+rename (db::publish_*), never truncating a
// live destination, and the active database path can never be an export target.

pub mod ai;
pub mod ai_diagnostics;
pub mod chat_stream;
pub mod chapter_tools;
pub mod chat_context;
pub mod research;
pub mod db;
pub mod docprofile;
pub mod domain;
pub mod repo;
pub mod workspace;
pub mod recovery;
pub mod progress;
pub mod writing_tools;
pub mod providers;
pub mod credentials;

use domain::*;
use repo::{ApplyOutcome, ExportBundle, JobSpec, MergeOutcome, SplitOutcome};
use serde::Serialize;
use rusqlite::Connection;
use std::path::{Path, PathBuf};
use std::sync::atomic::AtomicU64;
use std::sync::Mutex;
use tauri::{State,Manager};

/// One project database is open at a time; its path is tracked so export
/// operations can refuse to target the active database.
struct AppState {
    research:Mutex<std::collections::HashMap<String,research::Receipt>>,
    research_requests:Mutex<std::collections::HashMap<String,Option<futures_util::future::AbortHandle>>>,
    conn: Mutex<Option<Connection>>,
    path: Mutex<Option<PathBuf>>,
    /// SC01: open-project epoch. Bumped on every open/create/close so a
    /// mutation invoked against an OBSOLETE project instance is rejected at
    /// the bridge instead of executing against whichever database happens to
    /// be open now (a permanent project ID cannot distinguish closing and
    /// reopening the same file).
    epoch: AtomicU64,
    ai: ai::AiGateway,
    /// Provider API keys (OS keychain, or this session only).
    credentials: credentials::Credentials,
    /// Where assistant settings live; None means the platform config folder.
    config_dir: Option<PathBuf>,
}

impl AppState {
    fn new() -> Self {
        AppState { research_requests:Mutex::new(Default::default()),research:Mutex::new(Default::default()),conn: Mutex::new(None), path: Mutex::new(None), epoch: AtomicU64::new(0), ai: ai::AiGateway::default(), credentials: credentials::Credentials::from_environment(), config_dir: None }
    }
    fn current_epoch(&self) -> u64 {
        self.epoch.load(std::sync::atomic::Ordering::SeqCst)
    }
    fn bump_epoch(&self) -> u64 {
        self.ai.disconnect();
        self.epoch.fetch_add(1, std::sync::atomic::Ordering::SeqCst) + 1
    }
    /// SC01 bridge fence: reject a request that belongs to an obsolete
    /// open-project instance.
    fn require_epoch(&self, caller: u64) -> Result<(), RepoError> {
        let current = self.current_epoch();
        if current != caller {
            return Err(RepoError::Conflict(format!(
                "stale project session (request epoch {caller}, current epoch {current}); the project was closed or replaced — refresh against the open project and retry"
            )));
        }
        Ok(())
    }
}

/// Every project-scoped command runs fenced against the caller's epoch
/// (SC01): an in-flight request dispatched before a close/reopen lands AFTER
/// the replacement and must be refused, never re-targeted.
fn with_conn_fenced<T>(
    state: &State<AppState>,
    session_epoch: u64,
    f: impl FnOnce(&Connection) -> Result<T, RepoError>,
) -> Result<T, RepoError> {
    let guard = state.conn.lock().map_err(|_| RepoError::Storage("state poisoned".into()))?;
    // Recheck while holding the same lock used to replace the open connection.
    state.require_epoch(session_epoch)?;
    let conn = guard.as_ref().ok_or_else(|| RepoError::Conflict("no project is open".into()))?;
    f(conn)
}

fn remember_path(state: &State<AppState>, path: Option<PathBuf>) -> Result<(), RepoError> {
    *state.path.lock().map_err(|_| RepoError::Storage("state poisoned".into()))? = path;
    Ok(())
}

fn refuse_active_db(state: &State<AppState>, target: &Path) -> Result<(), RepoError> {
    let guard = state.path.lock().map_err(|_| RepoError::Storage("state poisoned".into()))?;
    if let Some(active) = guard.as_ref() {
        let same = active == target
            || (active.canonicalize().ok().zip(target.canonicalize().ok())
                .map(|(a, b)| a == b)
                .unwrap_or(false));
        if same {
            return Err(RepoError::Conflict(format!(
                "refusing to use the open project database as a destination: {}",
                target.display()
            )));
        }
    }
    Ok(())
}

/// Create/open result: the project payload plus the session epoch every
/// subsequent command must carry (SC01 bridge fencing).
#[derive(Serialize)]
struct OpenedProject {
    #[serde(flatten)]
    project: Project,
    session_epoch: u64,
}

#[tauri::command]
fn create_project(state: State<AppState>, path: String, project_id: String, name: String) -> Result<OpenedProject, RepoError> {
    let path_buf = PathBuf::from(&path);
    let conn = db::create(&path_buf)?;
    repo::create_project(&conn, &project_id, &name)?;
    let project = repo::get_project(&conn)?;
    let mut guard = state.conn.lock().map_err(|_| RepoError::Storage("state poisoned".into()))?;
    remember_path(&state, Some(path_buf))?;
    *guard = Some(conn);
    let epoch = state.bump_epoch();
    Ok(OpenedProject { project, session_epoch: epoch })
}

/// Full hydration payload so the UI opens a project in one round trip.
#[tauri::command]
fn open_project(state: State<AppState>, path: String) -> Result<serde_json::Value, RepoError> {
    let path_buf = PathBuf::from(&path);
    let conn = db::open(&path_buf)?;
    if !db::integrity_check(&conn)? {
        return Err(RepoError::Storage("integrity check failed on this database".into()));
    }
    let recovered = repo::recover_jobs(&conn)?;
    maintenance::recover(&conn)?;
    let mut guard = state.conn.lock().map_err(|_| RepoError::Storage("state poisoned".into()))?;
    let epoch = state.bump_epoch();
    let payload = serde_json::json!({
        "project": repo::get_project(&conn)?,
        "chapters": repo::list_chapters(&conn)?,
        "scenes": repo::list_scenes(&conn)?,
        "jobs": repo::list_jobs(&conn)?,
        "entities": repo::list_entities(&conn)?,
        "facts": repo::list_facts(&conn)?,
        "supports": repo::list_supports(&conn)?,
        "summaries": repo::list_summaries(&conn)?,
        "workspace": workspace::load(&conn)?,
        "proofreading":proof_preferences::load(&conn)?,
        "recovered_jobs": recovered,
        "session_epoch": epoch,
    });
    remember_path(&state, Some(path_buf))?;
    *guard = Some(conn);
    Ok(payload)
}

/// Close is fenced too: an obsolete session may not close the replacement.
/// The epoch bumps again AFTER closing so stragglers from the closing session
/// are rejected rather than hitting whichever project opens next.
#[tauri::command]
fn close_project(state: State<AppState>, session_epoch: u64) -> Result<(), RepoError> {
    let mut guard = state.conn.lock().map_err(|_| RepoError::Storage("state poisoned".into()))?;
    state.require_epoch(session_epoch)?;
    *guard = None;
    remember_path(&state, None)?;
    state.bump_epoch();
    Ok(())
}

#[tauri::command]
fn refresh_state(state: State<AppState>, session_epoch: u64) -> Result<serde_json::Value, RepoError> {
    with_conn_fenced(&state, session_epoch, |conn| Ok(serde_json::json!({
        "project": repo::get_project(conn)?,
        "chapters": repo::list_chapters(conn)?,
        "scenes": repo::list_scenes(conn)?,
        "jobs": repo::list_jobs(conn)?,
        "entities": repo::list_entities(conn)?,
        "facts": repo::list_facts(conn)?,
        "supports": repo::list_supports(conn)?,
        "summaries": repo::list_summaries(conn)?,
        "workspace": workspace::load(conn)?,
        "proofreading":proof_preferences::load(conn)?,
    })))
}

#[tauri::command]
fn create_chapter(state: State<AppState>, session_epoch: u64, chapter_id: String, title: String) -> Result<Chapter, RepoError> {
    with_conn_fenced(&state, session_epoch, |c| repo::create_chapter(c, &chapter_id, &title))
}

#[tauri::command]
fn rename_project(state: State<AppState>, session_epoch: u64, name: String) -> Result<Project, RepoError> {
    with_conn_fenced(&state, session_epoch, |c| repo::rename_project(c, &name))
}

#[tauri::command]
fn rename_chapter(state: State<AppState>, session_epoch: u64, chapter_id: String, title: String) -> Result<(), RepoError> {
    with_conn_fenced(&state, session_epoch, |c| repo::rename_chapter(c, &chapter_id, &title))
}

#[tauri::command]
fn delete_chapter(state: State<AppState>, session_epoch: u64, chapter_id: String) -> Result<(), RepoError> {
    with_conn_fenced(&state, session_epoch, |c| repo::delete_chapter(c, &chapter_id))
}

#[tauri::command]
fn create_scene(state: State<AppState>, session_epoch: u64, scene_id: String, chapter_id: String, title: String) -> Result<Scene, RepoError> {
    with_conn_fenced(&state, session_epoch, |c| repo::create_scene(c, &scene_id, &chapter_id, &title))
}

#[tauri::command]
fn rename_scene(state: State<AppState>, session_epoch: u64, scene_id: String, title: String) -> Result<(), RepoError> {
    with_conn_fenced(&state, session_epoch, |c| repo::rename_scene(c, &scene_id, &title))
}

#[tauri::command]
fn delete_scene(state: State<AppState>, session_epoch: u64, scene_id: String) -> Result<(), RepoError> {
    with_conn_fenced(&state, session_epoch, |c| repo::delete_scene(c, &scene_id))
}

#[tauri::command]
fn reorder_chapters(state: State<AppState>, session_epoch: u64, ordered_ids: Vec<String>, expected_structure_revision: i64) -> Result<i64, RepoError> {
    with_conn_fenced(&state, session_epoch, |c| repo::reorder_chapters(c, &ordered_ids, expected_structure_revision))
}

#[tauri::command]
fn move_scene(state: State<AppState>, session_epoch: u64, scene_id: String, to_chapter_id: String, to_index: i64, expected_structure_revision: i64) -> Result<i64, RepoError> {
    with_conn_fenced(&state, session_epoch, |c| repo::move_scene(c, &scene_id, &to_chapter_id, to_index, expected_structure_revision))
}

#[tauri::command]
fn save_scene(state: State<AppState>, session_epoch: u64, scene_id: String, expected_revision: i64, head_json: String, plain_text: String, job: JobSpec) -> Result<SaveOutcome, RepoError> {
    with_conn_fenced(&state, session_epoch, |c| repo::save_scene(c, &scene_id, expected_revision, &head_json, &plain_text, job))
}

#[tauri::command]
fn restore_scene_revision(state: State<AppState>, session_epoch: u64, scene_id: String, revision: i64, job: JobSpec) -> Result<SaveOutcome, RepoError> {
    with_conn_fenced(&state, session_epoch, |c| repo::restore_scene_revision(c, &scene_id, revision, job))
}

/// P08 author commands: canonical transforms, not arbitrary model edits.
#[tauri::command]
fn start_chapter_at_heading(state:State<AppState>,session_epoch:u64,request:chapter_boundary::Request)->Result<chapter_boundary::Outcome,RepoError>{
    with_conn_fenced(&state,session_epoch,|c|chapter_boundary::start(c,request))
}
#[tauri::command]
fn undo_chapter_boundary(state:State<AppState>,session_epoch:u64,request:chapter_boundary::UndoRequest)->Result<chapter_boundary::Outcome,RepoError>{
    with_conn_fenced(&state,session_epoch,|c|chapter_boundary::undo(c,request))
}
#[tauri::command]
fn list_chapter_operations(state:State<AppState>,session_epoch:u64)->Result<Vec<chapter_boundary::Summary>,RepoError>{
    with_conn_fenced(&state,session_epoch,chapter_boundary::list)
}

/// Atomic structural split (C02): truncated source + new tail scene commit in
/// one transaction or not at all.
#[tauri::command]
fn split_scene(
    state: State<AppState>,
    session_epoch: u64,
    scene_id: String,
    expected_revision: i64,
    expected_structure_revision: i64,
    head_doc_json: String,
    tail_doc_json: String,
    tail_scene_id: String,
    tail_title: String,
    job: JobSpec,
) -> Result<SplitOutcome, RepoError> {
    with_conn_fenced(&state, session_epoch, |c| repo::split_scene(
        c, &scene_id, expected_revision, expected_structure_revision,
        &head_doc_json, &tail_doc_json, &tail_scene_id, &tail_title, job))
}

/// Atomic structural merge (C02): merged content commits onto the target and
/// the source is tombstoned in one transaction.
#[tauri::command]
fn merge_scene_up(
    state: State<AppState>,
    session_epoch: u64,
    source_scene_id: String,
    target_scene_id: String,
    expected_structure_revision: i64,
    expected_source_revision: i64,
    expected_target_revision: i64,
    merged_doc_json: String,
    job: JobSpec,
) -> Result<MergeOutcome, RepoError> {
    with_conn_fenced(&state, session_epoch, |c| repo::merge_scene_up(
        c, &source_scene_id, &target_scene_id, expected_structure_revision,
        expected_source_revision, expected_target_revision, &merged_doc_json, job))
}

/// Recovery path for structural deletion: un-tombstone a scene (and chapter).
#[tauri::command]
fn restore_deleted_scene(state: State<AppState>, session_epoch: u64, scene_id: String) -> Result<i64, RepoError> {
    with_conn_fenced(&state, session_epoch, |c| repo::restore_deleted_scene(c, &scene_id))
}

#[tauri::command]
fn get_snapshot(state: State<AppState>, session_epoch: u64, scene_id: String, revision: i64) -> Result<SceneSnapshot, RepoError> {
    with_conn_fenced(&state, session_epoch, |c| repo::get_snapshot(c, &scene_id, revision))
}

#[tauri::command]
async fn search_sources(state:State<'_,AppState>,session_epoch:u64,request:retrieval::SearchRequest)->Result<serde_json::Value,RepoError>{
    with_conn_fenced(&state,session_epoch,|conn|retrieval::search(conn,&request))
}
#[tauri::command]
async fn read_source_passages(state:State<'_,AppState>,session_epoch:u64,request:retrieval::ReadRequest)->Result<serde_json::Value,RepoError>{
    with_conn_fenced(&state,session_epoch,|conn|retrieval::read(conn,&request))
}
#[tauri::command]
fn chapter_tool(state:State<AppState>,session_epoch:u64,request:chapter_tools::Command)->Result<serde_json::Value,RepoError>{
    with_conn_fenced(&state,session_epoch,|conn|{
        if retrieval::boundary(conn)?!=request.expected{return Err(RepoError::Conflict("Chapter source context changed".into()));}
        chapter_tools::run(conn,&request.tool)
    })
}
#[tauri::command]
fn search_fts(state: State<AppState>, session_epoch: u64, query: String) -> Result<Vec<FtsHit>, RepoError> {
    with_conn_fenced(&state, session_epoch, |c| repo::search_fts(c, &query))
}

#[tauri::command]
fn list_jobs(state: State<AppState>, session_epoch: u64) -> Result<Vec<AnalysisJob>, RepoError> {
    with_conn_fenced(&state, session_epoch, repo::list_jobs)
}

#[tauri::command]
fn claim_job(state: State<AppState>, session_epoch: u64, job_id: String) -> Result<AnalysisJob, RepoError> {
    with_conn_fenced(&state, session_epoch, |c| repo::claim_next_job(c, &job_id))
}

#[tauri::command]
fn complete_job(state: State<AppState>, session_epoch: u64, job_id: String, attempt_token: String, result: ExtractionResult) -> Result<ApplyOutcome, RepoError> {
    with_conn_fenced(&state, session_epoch, |c| repo::complete_job(c, &job_id, &result, Some(&attempt_token)))
}

#[tauri::command]
fn fail_job(state: State<AppState>, session_epoch: u64, job_id: String, attempt_token: String, error: String, retryable: Option<bool>) -> Result<(), RepoError> {
    with_conn_fenced(&state, session_epoch, |c| repo::fail_job_with_policy(c, &job_id, &error, Some(&attempt_token), retryable.unwrap_or(true)))
}

#[tauri::command]
fn cancel_job(state: State<AppState>, session_epoch: u64, job_id: String, attempt_token: Option<String>) -> Result<(), RepoError> {
    with_conn_fenced(&state, session_epoch, |c| repo::cancel_job_attempt(c, &job_id, attempt_token.as_deref()))
}

/// C06: a provider refusal is a terminal DECLINED state, distinct from failure.
#[tauri::command]
fn decline_job(state: State<AppState>, session_epoch: u64, job_id: String, attempt_token: String, reason: String) -> Result<(), RepoError> {
    with_conn_fenced(&state, session_epoch, |c| repo::decline_job(c, &job_id, &reason, Some(&attempt_token)))
}

/// MP04: the author's corrected claim value (reversible — null restores).
#[tauri::command]
fn correct_fact_value(state: State<AppState>, session_epoch: u64, fact_id: String, author_value: Option<String>, author_note: Option<String>) -> Result<(), RepoError> {
    with_conn_fenced(&state, session_epoch, |c| repo::correct_fact_value(c, &fact_id, author_value.as_deref(), author_note.as_deref()))
}

/// MP04/M03: explicit identity resolution — merge into a target, or keep separate.
#[tauri::command]
fn resolve_entity_candidate(state: State<AppState>, session_epoch: u64, entity_id: String, merge_into: Option<String>, undo: Option<bool>) -> Result<(), RepoError> {
    with_conn_fenced(&state, session_epoch, |c| repo::resolve_entity_decision(c, &entity_id, merge_into.as_deref(), undo.unwrap_or(false)))
}

/// C05/C06: explicit author decision about a fact's standing.
#[tauri::command]
fn set_fact_review(state: State<AppState>, session_epoch: u64, fact_id: String, review_status: String) -> Result<(), RepoError> {
    with_conn_fenced(&state, session_epoch, |c| repo::set_fact_review(c, &fact_id, &review_status))
}

/// C06: deliberate reanalysis of an unchanged committed revision.
#[tauri::command]
fn request_reanalysis(state: State<AppState>, session_epoch: u64, scene_id: String, job: JobSpec) -> Result<AnalysisJob, RepoError> {
    with_conn_fenced(&state, session_epoch, |c| repo::request_reanalysis(c, &scene_id, &job))
}

#[tauri::command]
fn export_project(state: State<AppState>, session_epoch: u64) -> Result<ExportBundle, RepoError> {
    with_conn_fenced(&state, session_epoch, repo::export_bundle)
}

/// Import result: the imported project plus SC03.7 quarantine warnings
/// (derived evidence whose provenance could not be verified against the
/// referenced immutable snapshot — imported as provisional, never trusted).
#[derive(Serialize)]
struct ImportOutcome {
    #[serde(flatten)]
    project: Project,
    warnings: Vec<String>,
}

/// Import into a brand-new database file. The bundle is fully validated before
/// the destination is published (unique staging + no-clobber publication); the
/// active project is never touched and a failed import leaves no half-written
/// destination.
#[tauri::command]
fn import_project(_state: State<AppState>, bundle: ExportBundle, new_path: String) -> Result<ImportOutcome, RepoError> {
    let plan = repo::validate_bundle(&bundle)?;
    let dest = PathBuf::from(&new_path);
    db::publish_new_db(&dest, |conn| {
        db::migrate(conn)?;
        repo::import_bundle(conn, &bundle, &plan)?;
        Ok(())
    })?;
    Ok(ImportOutcome { project: bundle.project, warnings: plan.warnings })
}

/// Consistent backup (includes WAL content; S09/S10) published via the shared
/// helper: unique operation-owned staging + no-clobber publication (SC03.1/3).
#[tauri::command]
fn backup_project(state: State<AppState>, session_epoch: u64, dest: String) -> Result<String, RepoError> {
    state.require_epoch(session_epoch)?;
    let dest_buf = PathBuf::from(&dest);
    refuse_active_db(&state, &dest_buf)?;
    with_conn_fenced(&state, session_epoch, |c| db::publish_backup(c, &dest_buf))?;
    Ok(dest)
}

/// A timestamped, consistent copy of the open book in its backup folder,
/// keeping only the most recent `keep`. Read-only with respect to the book.
#[tauri::command]
fn auto_backup(state: State<AppState>, session_epoch: u64, folder: Option<String>, stamp: String, keep: u32) -> Result<auto_backup::Outcome, RepoError> {
    state.require_epoch(session_epoch)?;
    let book = state.path.lock().map_err(|_| RepoError::Storage("state poisoned".into()))?.clone()
        .ok_or_else(|| RepoError::NotFound("no open project".into()))?;
    let chosen = folder.filter(|f| !f.trim().is_empty()).map(PathBuf::from);
    with_conn_fenced(&state, session_epoch, |c| auto_backup::run(c, &book, chosen.as_deref(), &stamp, keep as usize))
}

/// Export artifact publication: temp file + atomic rename, explicit overwrite,
/// extension allowlist, and never the active database path.
#[tauri::command]
fn write_export_file(state: State<AppState>, path: String, contents: String, overwrite: bool) -> Result<(), RepoError> {
    let target = PathBuf::from(&path);
    refuse_active_db(&state, &target)?;
    let allowed = [".json", ".md", ".txt", ".html"];
    if !allowed.iter().any(|ext| path.to_lowercase().ends_with(ext)) {
        return Err(RepoError::Validation(format!(
            "export destination must end with {} (got '{path}')",
            allowed.join("/")
        )));
    }
    db::publish_file(&target, &contents, overwrite)
}

#[tauri::command]
fn write_book_export(state:State<AppState>,session_epoch:u64,path:String,contents:Vec<u8>,overwrite:bool)->Result<(),RepoError>{
    state.require_epoch(session_epoch)?;
    if contents.len()>32*1024*1024||!contents.starts_with(b"PK\x03\x04")||![".docx",".epub"].iter().any(|x|path.to_lowercase().ends_with(x)){return Err(RepoError::Validation("invalid book export size, extension or container".into()));}
    let target=PathBuf::from(path);refuse_active_db(&state,&target)?;
    with_conn_fenced(&state,session_epoch,|_|db::publish_bytes(&target,&contents,overwrite))
}

/// Books in the author's book folder for the opening page, newest first. With
/// no remembered folder (first launch) this is the Documents folder. Read-only:
/// no database is opened and no project session is involved.
#[tauri::command]
fn list_books<R: tauri::Runtime>(app: tauri::AppHandle<R>, folder: Option<String>,hidden_paths:Option<Vec<String>>) -> book_shelf::Shelf {
    use tauri::Manager;
    let chosen = folder.filter(|f| !f.trim().is_empty()).map(std::path::PathBuf::from)
        .or_else(|| app.path().document_dir().ok());
    match chosen {
        Some(dir) => {
            let mut shelf=book_shelf::list_filtered(&dir,&hidden_paths.unwrap_or_default());
            if let Some(root)=library_storage(&app){
                for book in shelf.books.iter_mut().chain(shelf.hidden_books.iter_mut().take(book_shelf::DETAILED)){
                    book.cover=library_cover::read(&root,std::path::Path::new(&book.path));
                }
            }
            shelf
        },
        None => book_shelf::Shelf { folder: String::new(), books: Vec::new(), truncated: false,hidden_books:Vec::new(),trash_available:cfg!(target_os="macos") },
    }
}

#[tauri::command]
fn trash_book(state:State<AppState>,folder:String,path:String,expected_tag:String)->Result<book_shelf::TrashOutcome,RepoError>{
    let guard=state.conn.lock().map_err(|_|RepoError::Storage("project state is unavailable".into()))?;
    if guard.is_some(){return Err(RepoError::Conflict("Close the open book before managing files in the library.".into()));}
    book_shelf::trash(std::path::Path::new(&folder),std::path::Path::new(&path),&expected_tag)
}

fn library_storage<R:tauri::Runtime>(app:&tauri::AppHandle<R>)->Option<PathBuf>{
    use tauri::Manager;
    app.state::<AppState>().config_dir.clone().or_else(||app.path().app_config_dir().ok())
}
#[tauri::command]
fn set_library_cover<R:tauri::Runtime>(app:tauri::AppHandle<R>,state:State<AppState>,folder:String,path:String,expected_tag:String,image:Option<Vec<u8>>)->Result<Option<String>,RepoError>{
    let guard=state.conn.lock().map_err(|_|RepoError::Storage("project state is unavailable".into()))?;
    if guard.is_some(){return Err(RepoError::Conflict("Close the open book before changing library artwork.".into()));}
    let root=library_storage(&app).ok_or_else(||RepoError::Storage("The library artwork folder is unavailable.".into()))?;
    library_cover::save(&root,std::path::Path::new(&folder),std::path::Path::new(&path),&expected_tag,image.as_deref())
}

/// The book folder the author chose, or Documents on first launch.
fn book_folder<R: tauri::Runtime>(app: &tauri::AppHandle<R>, folder: Option<String>) -> Option<PathBuf> {
    use tauri::Manager;
    folder.filter(|f| !f.trim().is_empty()).map(PathBuf::from).or_else(|| app.path().document_dir().ok())
}
/// Lorebook files beside the author's books (read-only; no project session).
#[tauri::command]
fn list_lorebooks<R: tauri::Runtime>(app: tauri::AppHandle<R>, folder: Option<String>) -> Vec<lorebook_files::LorebookFile> {
    book_folder(&app, folder).map(|dir| lorebook_files::list(&dir)).unwrap_or_default()
}
#[tauri::command]
fn read_lorebook(path: String) -> Result<String, RepoError> {
    lorebook_files::read(std::path::Path::new(&path)).map_err(RepoError::Validation)
}
/// Save a lorebook into `<book folder>/Lorebooks`. Never replaces a file unless asked.
#[tauri::command]
fn write_lorebook<R: tauri::Runtime>(app: tauri::AppHandle<R>, folder: Option<String>, name: String, contents: String, overwrite: bool) -> Result<String, RepoError> {
    let dir = book_folder(&app, folder).ok_or_else(|| RepoError::Storage("no book folder is available".into()))?;
    lorebook_files::write(&dir, &name, &contents, overwrite)
        .map(|p| p.to_string_lossy().into_owned())
        .map_err(|e| if e == "already exists" { RepoError::Conflict("a lorebook with that name already exists".into()) } else { RepoError::Validation(e) })
}

#[tauri::command]
fn read_text_file(path: String) -> Result<String, RepoError> {
    std::fs::read_to_string(&path).map_err(|e| RepoError::Storage(format!("read failed: {e}")))
}

/// Export the open project to a JSON bundle file via the safe publish path.
#[tauri::command]
fn export_project_to(state: State<AppState>, session_epoch: u64, path: String, overwrite: bool) -> Result<(), RepoError> {
    state.require_epoch(session_epoch)?;
    let target = PathBuf::from(&path);
    refuse_active_db(&state, &target)?;
    let bundle = with_conn_fenced(&state, session_epoch, repo::export_bundle)?;
    let json = serde_json::to_string_pretty(&bundle)
        .map_err(|e| RepoError::Storage(format!("serialization failed: {e}")))?;
    db::publish_file(&target, &json, overwrite)
}

#[tauri::command]
fn check_integrity(state: State<AppState>, session_epoch: u64) -> Result<bool, RepoError> {
    with_conn_fenced(&state, session_epoch, db::integrity_check)
}

// AI providers come from the vetted table in providers.rs (plus one validated
// custom address). Keys are written once from the setup screen into the OS
// keychain and are never returned to JS; JS only learns whether one is saved.
fn ai_conn<T>(state:&State<AppState>, epoch:u64, f:impl FnOnce(&Connection)->Result<T,ai::AiError>)->Result<T,ai::AiError>{
    let guard=state.conn.lock().map_err(|_|ai::AiError::config())?;
    state.require_epoch(epoch).map_err(|_|ai::AiError::config())?;
    f(guard.as_ref().ok_or_else(ai::AiError::config)?)
}
#[tauri::command]
fn ai_status(state:State<AppState>,session_epoch:u64)->Result<ai::AiStatus,ai::AiError>{
    let any_key=providers::PROVIDERS.iter().any(|p|state.credentials.has_key(p.id));
    let mut status=ai_conn(&state,session_epoch,|_|state.ai.status(session_epoch,any_key))?;
    status.web_search_available=state.credentials.has_key("zai-coding");Ok(status)
}
fn endpoint(provider_id:&str,base_url:Option<&str>)->Result<providers::Endpoint,ai::AiError>{
    providers::Endpoint::resolve(provider_id,base_url).map_err(|_|ai::AiError::config())
}
#[tauri::command]
fn ai_configure(state:State<AppState>,session_epoch:u64,provider_id:String,model:String,base_url:Option<String>)->Result<ai::PublicConnection,ai::AiError>{
    let endpoint=endpoint(&provider_id,base_url.as_deref())?;
    ai_conn(&state,session_epoch,|_|{
        if !providers::valid_model(&model){return Err(ai::AiError::config());}
        if !endpoint.provider.keyless()&&!state.credentials.has_key(&provider_id){return Err(ai::AiError{code:"authentication",message:"Add an API key for this provider.",retryable:false});}
        state.ai.configure_saved(session_epoch,endpoint,model)
    })
}
#[derive(serde::Deserialize)]
struct RouteRequest{ task:String, provider_id:String, model:String, #[serde(default)] base_url:Option<String> }
/// Advanced mode: send some kinds of work to other services/models. Keys come
/// from the keychain, never from the webview.
#[tauri::command]
fn ai_set_routes(state:State<AppState>,session_epoch:u64,config_id:String,routes:Vec<RouteRequest>)->Result<Vec<ai::PublicRoute>,ai::AiError>{
    ai_conn(&state,session_epoch,|_|{let mut specs=Vec::new();
    for r in routes { let endpoint=endpoint(&r.provider_id,r.base_url.as_deref())?;
        if !providers::valid_model(&r.model){return Err(ai::AiError::config());}
        if !endpoint.provider.keyless()&&!state.credentials.has_key(&r.provider_id){return Err(ai::AiError{code:"authentication",message:"Add an API key for this provider.",retryable:false});}
        specs.push(ai::RouteSpec{task:r.task,endpoint,model:r.model,key:String::new()}); }
    state.ai.set_saved_routes(session_epoch,&config_id,specs)})
}
/// The provider table, for the setup screen. Contains no secrets.
#[tauri::command]
fn ai_providers()->&'static [providers::Provider]{ providers::PROVIDERS }
#[derive(Serialize)]
struct CredentialStatus{ keychain_available:bool, saved:std::collections::BTreeMap<&'static str,bool> }
#[tauri::command]
fn ai_credentials(state:State<AppState>)->CredentialStatus{
    CredentialStatus{ keychain_available:state.credentials.keychain_available(),
        saved:providers::PROVIDERS.iter().map(|p|(p.id,state.credentials.has_key(p.id))).collect() }
}
#[tauri::command]
fn ai_save_key(state:State<AppState>,provider_id:String,key:String)->Result<credentials::Persistence,ai::AiError>{
    let key=key.trim().to_string();
    if providers::find(&provider_id).is_none() || !providers::valid_key(&key) { return Err(ai::AiError::config()); }
    state.credentials.save(&provider_id,&key).map_err(|_|ai::AiError::storage())
}
#[tauri::command]
fn ai_forget_key(state:State<AppState>,provider_id:String)->Result<(),ai::AiError>{
    if providers::find(&provider_id).is_none() { return Err(ai::AiError::config()); }
    state.credentials.forget(&provider_id); Ok(())
}
#[tauri::command]
async fn ai_list_models(state:State<'_,AppState>,provider_id:String,base_url:Option<String>)->Result<Vec<String>,ai::AiError>{
    let endpoint=endpoint(&provider_id,base_url.as_deref())?;
    let key=state.credentials.key(&provider_id).unwrap_or_default();
    if key.is_empty() && !endpoint.provider.keyless() { return Err(ai::AiError{code:"authentication",message:"Add an API key for this provider.",retryable:false}); }
    ai::list_models(endpoint,key).await
}
/// The author's chosen provider and model, remembered across launches.
/// Not secret (no key), stored in the app's config folder.
#[derive(Serialize, serde::Deserialize, Clone, Default)]
struct AssistantSettings{ provider_id:String, model:String, #[serde(default)] base_url:Option<String>,
    /// Advanced mode: per-task service/model. Absent tasks use the main model.
    #[serde(default)] advanced:bool, #[serde(default)] routes:std::collections::BTreeMap<String,RouteSetting> }
#[derive(Serialize, serde::Deserialize, Clone, Default)]
struct RouteSetting{ provider_id:String, model:String, #[serde(default)] base_url:Option<String> }
fn valid_route_setting(task:&str,r:&mut RouteSetting)->bool{
    let Ok(resolved)=endpoint(&r.provider_id,r.base_url.as_deref()) else { return false; };
    r.base_url=(resolved.provider.id=="custom").then_some(resolved.base);
    ai::TASKS.contains(&task) && providers::valid_model(&r.model)
}
fn settings_path<R:tauri::Runtime>(app:&tauri::AppHandle<R>)->Option<PathBuf>{
    use tauri::Manager;
    let dir=app.state::<AppState>().config_dir.clone().or_else(||app.path().app_config_dir().ok())?;
    Some(dir.join("assistant.json"))
}
#[tauri::command]
fn ai_settings_get<R:tauri::Runtime>(app:tauri::AppHandle<R>)->Option<AssistantSettings>{
    let text=std::fs::read_to_string(settings_path(&app)?).ok()?;
    let mut s:AssistantSettings=serde_json::from_str(&text).ok()?;
    s.routes.retain(|task,r|valid_route_setting(task,r));
    (providers::find(&s.provider_id).is_some() && (s.model.is_empty()||providers::valid_model(&s.model))).then_some(s)
}
#[tauri::command]
fn ai_settings_set<R:tauri::Runtime>(app:tauri::AppHandle<R>,settings:AssistantSettings)->Result<(),ai::AiError>{
    let mut s=settings;
    let resolved=endpoint(&s.provider_id,s.base_url.as_deref())?;
    if !s.model.is_empty() && !providers::valid_model(&s.model) { return Err(ai::AiError::config()); }
    s.base_url=(resolved.provider.id=="custom").then_some(resolved.base);
    let mut routes=std::mem::take(&mut s.routes);
    for (task,r) in routes.iter_mut() { if !valid_route_setting(task,r) { return Err(ai::AiError::config()); } }
    s.routes=routes;
    let path=settings_path(&app).ok_or_else(ai::AiError::storage)?;
    std::fs::create_dir_all(path.parent().ok_or_else(ai::AiError::storage)?).map_err(|_|ai::AiError::storage())?;
    let tmp=path.with_extension("json.tmp");
    std::fs::write(&tmp,serde_json::to_vec_pretty(&s).map_err(|_|ai::AiError::storage())?).map_err(|_|ai::AiError::storage())?;
    std::fs::rename(&tmp,&path).map_err(|_|ai::AiError::storage())
}
#[tauri::command]
fn ai_authorize_analysis(state:State<AppState>,session_epoch:u64,config_id:String,scope:ai::AnalysisScope)->Result<serde_json::Value,ai::AiError>{
    ai_conn(&state,session_epoch,|conn|{
        if let ai::AnalysisScope::Scene{scene_id,revision}=&scope {
            let scenes=repo::list_scenes(conn).map_err(|_|ai::AiError::config())?;
            if !scenes.iter().any(|s|s.scene_id==*scene_id&&!s.deleted&&s.revision==*revision&&*revision>0){return Err(ai::AiError::config());}
        }
        Ok(serde_json::json!({"grant_id":state.ai.authorize(session_epoch,&config_id,scope)?}))
    })
}
#[tauri::command]
fn ai_enable_revisions(state:State<AppState>,session_epoch:u64,config_id:String,enabled:bool)->Result<(),ai::AiError>{
    ai_conn(&state,session_epoch,|_|state.ai.enable_revisions(session_epoch,&config_id,enabled))
}
#[tauri::command]
fn ai_pause(state:State<AppState>,session_epoch:u64)->Result<(),ai::AiError>{ai_conn(&state,session_epoch,|_|state.ai.pause(session_epoch))}
#[tauri::command]
fn ai_disconnect(state:State<AppState>,session_epoch:u64)->Result<(),ai::AiError>{ai_conn(&state,session_epoch,|_|{state.ai.disconnect();Ok(())})}
#[tauri::command]
fn ai_cancel(state:State<AppState>,session_epoch:u64,request_id:String)->Result<(),ai::AiError>{
    if request_id.starts_with("web-"){
        let mut requests=state.research_requests.lock().map_err(|_|ai::AiError::storage())?;
        let key=format!("{session_epoch}:{request_id}");
        if let Some(Some(handle))=requests.insert(key,None){handle.abort();}
        if requests.len()>128{requests.retain(|_,h|h.is_some());}
    }
    ai_conn(&state,session_epoch,|_|state.ai.cancel(session_epoch,&request_id))
}
fn check_ai_source(conn:&Connection,source:&ai::Source)->Result<(),ai::AiError>{
    let scenes=repo::list_scenes(conn).map_err(|_|ai::AiError::config())?;
    if !scenes.iter().any(|s|!s.deleted&&s.scene_id==source.scene_id&&s.revision==source.revision&&s.content_hash.as_deref()==Some(source.hash.as_str())){return Err(ai::AiError::config());} Ok(())
}
#[tauri::command]
fn ai_prepare_extraction(state:State<AppState>,session_epoch:u64,config_id:String,grant_id:String,scene_id:String,revision:i64,content_hash:String)->Result<ai::Ticket,ai::AiError>{
    ai_conn(&state,session_epoch,|conn|{
        let source=ai::Source{scene_id,revision,hash:content_hash};check_ai_source(conn,&source)?;
        let snapshot=repo::get_snapshot(conn,&source.scene_id,source.revision).map_err(|_|ai::AiError::config())?;
        if snapshot.content_hash!=source.hash{return Err(ai::AiError::config());}
        let (_,_,blocks)=docprofile::validate_and_project(&snapshot.head_json).map_err(|_|ai::AiError::config())?;
        // Deterministic bounded candidate context, never other scenes or arbitrary files.
        let mut entities=repo::list_entities(conn).map_err(|_|ai::AiError::config())?;entities.sort_by(|a,b|a.entity_id.cmp(&b.entity_id));
        let mut candidates=Vec::new();let mut size=0usize;
        for entity in entities.into_iter().filter(|e|!e.stale&&e.identity_target.is_none()).take(100){
            let v=serde_json::json!({"entity_id":entity.entity_id,"name":entity.name,"kind":entity.kind});
            let length=v.to_string().len();if size+length>40_000{break;}size+=length;candidates.push(v);
        }
        state.ai.prepare_extraction(session_epoch,&config_id,&grant_id,source,blocks,candidates)
    })
}
#[tauri::command]
fn ai_prepare_revision(state:State<AppState>,session_epoch:u64,config_id:String,text:String,intent:String,instruction:String,paragraph_count:Option<usize>)->Result<ai::Ticket,ai::AiError>{
    ai_conn(&state,session_epoch,|conn|{
        let notes=workspace::load(conn).map_err(|_|ai::AiError::storage())?;
        let preferences=notes.document.get("preferences").cloned().unwrap_or_else(||serde_json::json!({}));
        state.ai.prepare_paragraph_revision(session_epoch,&config_id,text,intent,instruction,preferences,paragraph_count.unwrap_or(1))
    })
}
#[tauri::command]
fn ai_enable_workspace(state:State<AppState>,session_epoch:u64,config_id:String,enabled:bool)->Result<(),ai::AiError>{
    ai_conn(&state,session_epoch,|_|state.ai.enable_workspace(session_epoch,&config_id,enabled))
}
#[tauri::command]
fn ai_authorize_tools(state:State<AppState>,session_epoch:u64,config_id:String,task:String,mode:String)->Result<(),ai::AiError>{ai_conn(&state,session_epoch,|_|state.ai.authorize_tools(session_epoch,&config_id,&task,&mode))}
#[tauri::command]
fn ai_prepare_tools(state:State<AppState>,session_epoch:u64,config_id:String,task:String,target_id:String,automatic:bool,workspace_revision:i64,structure_revision:i64,sources:Vec<workspace::SceneRef>)->Result<ai::Ticket,ai::AiError>{
    ai_conn(&state,session_epoch,|conn|{
        let mut boundary=workspace::ReviewBoundary{workspace_revision,structure_revision,sources};
        let data=writing_tools::payload(conn,&task,&target_id,&mut boundary).map_err(|_|ai::AiError::config())?;
        state.ai.prepare_tools(session_epoch,&config_id,&task,automatic,boundary,data)
    })
}
#[tauri::command]
fn list_writing_activity(state:State<AppState>,session_epoch:u64,since:i64,until:i64,cursor:Option<progress::Cursor>)->Result<progress::ActivityPage,RepoError>{with_conn_fenced(&state,session_epoch,|c|progress::activity(c,since,until,cursor))}
#[tauri::command]
fn record_focus_interval(state:State<AppState>,session_epoch:u64,interval:progress::FocusInterval)->Result<(),RepoError>{with_conn_fenced(&state,session_epoch,|c|progress::record_focus(c,&interval))}
#[tauri::command]
fn list_focus_intervals(state:State<AppState>,session_epoch:u64,since:i64,until:i64)->Result<progress::FocusPage,RepoError>{with_conn_fenced(&state,session_epoch,|c|progress::focus(c,since,until))}
#[tauri::command]
fn ai_prepare_workspace(state:State<AppState>,session_epoch:u64,config_id:String,mode:String,instruction:String,workspace_revision:i64,structure_revision:i64,sources:Vec<workspace::SceneRef>,reference_scope:Option<Vec<documentation::ReferenceSlice>>,documentation_tool_trace:Option<serde_json::Value>,diagnostic_run_id:Option<String>)->Result<ai::Ticket,ai::AiError>{
    ai_conn(&state,session_epoch,|conn|{
        let boundary=workspace::ReviewBoundary{workspace_revision,structure_revision,sources};
        let tool_mode=documentation_tool_trace.is_some();
        if tool_mode&&(mode!="documentation"||!boundary.sources.is_empty()||reference_scope.is_none()){return Err(ai::AiError::config());}
        let mut data=workspace::review_payload_scoped(conn,&mode,&instruction,&boundary,if tool_mode{None}else{reference_scope.as_deref()}).map_err(|_|ai::AiError::config())?;
        if let Some(trace)=documentation_tool_trace{
            let refs=documentation_tools::references(&workspace::load(conn).map_err(|_|ai::AiError::storage())?.document,reference_scope.as_deref().unwrap()).map_err(|_|ai::AiError::config())?;
            let units:usize=refs.iter().map(|r|r["text"].as_str().unwrap_or("").encode_utf16().count()).sum();
            data["reference_documents"]=serde_json::json!(refs);data["reference_coverage"]=serde_json::json!({"included_utf16":units,"bounded_excerpts":false});data["documentation_tool_trace"]=trace;
        }
        let ticket=state.ai.prepare_workspace(session_epoch,&config_id,boundary,data)?;ai_diagnostics::link(&ticket.request_id,diagnostic_run_id.as_deref());Ok(ticket)
    })
}
#[tauri::command]
async fn ai_prepare_conversation(state:State<'_,AppState>,session_epoch:u64,config_id:String,input:conversation::RoundInput)->Result<ai::Ticket,ai::AiError>{
    ai_conn(&state,session_epoch,|conn|{
        let(mut data,units)=conversation::payload(conn,&input).map_err(|_|ai::AiError::config())?;
        let cache=state.research.lock().map_err(|_|ai::AiError::storage())?;
        let mut results=Vec::new();for id in &input.extensions.web_search_ids{let r=cache.get(id).filter(|r|r.epoch==session_epoch&&r.config_id==config_id).ok_or_else(ai::AiError::config)?;results.push(serde_json::to_value(&r.result).map_err(|_|ai::AiError::config())?);}
        data["web_research"]=serde_json::json!(results);
        data["web_search_available"]=serde_json::json!(input.extensions.web_enabled&&state.credentials.has_key("zai-coding"));
        state.ai.prepare_conversation(session_epoch,&config_id,&input,data,units)
    })
}
#[tauri::command]
async fn ai_web_search(state:State<'_,AppState>,session_epoch:u64,config_id:String,boundary:conversation::Boundary,search_query:String,enabled:bool,request_id:String)->Result<research::SearchResult,ai::AiError>{
    research::validate_query(&search_query)?;if !enabled{return Err(ai::AiError::config());}
    let check=||ai_conn(&state,session_epoch,|conn|{
        conversation::check(conn,&boundary).map_err(|_|ai::AiError::config())?;
        let status=state.ai.status(session_epoch,false)?;
        if !status.workspace_enabled||!status.connection.is_some_and(|c|c.config_id==config_id){return Err(ai::AiError::config());}Ok(())
    });check()?;
    let key=state.credentials.key("zai-coding").ok_or(ai::AiError{code:"research",message:"Connect a Z.ai Coding Plan search service first.",retryable:false})?;
    static SEQUENCE:AtomicU64=AtomicU64::new(0);
    let id=format!("web-{session_epoch}-{}",SEQUENCE.fetch_add(1,std::sync::atomic::Ordering::Relaxed));
    if !request_id.starts_with("web-")||request_id.len()>100{return Err(ai::AiError::config());}
    let ticket=format!("{session_epoch}:{request_id}");
    let(handle,registration)=futures_util::future::AbortHandle::new_pair();
    {let mut active=state.research_requests.lock().map_err(|_|ai::AiError::storage())?;
     if active.contains_key(&ticket){return Err(ai::AiError::cancelled());}
     if active.values().filter(|h|h.is_some()).count()>=2{return Err(ai::AiError{code:"rate_limit",message:"Two research requests are already active.",retryable:true});}
     active.insert(ticket.clone(),Some(handle));}
    let outcome=futures_util::future::Abortable::new(research::search(&key,&search_query,id.clone()),registration).await;
    state.research_requests.lock().map_err(|_|ai::AiError::storage())?.remove(&ticket);
    let result=outcome.map_err(|_|ai::AiError::cancelled())??;check()?;
    let mut cache=state.research.lock().map_err(|_|ai::AiError::storage())?;
    cache.retain(|_,r|r.epoch==session_epoch&&r.created.elapsed()<std::time::Duration::from_secs(3600));
    if cache.len()>=32{if let Some(oldest)=cache.iter().min_by_key(|(_,r)|r.created).map(|(id,_)|id.clone()){cache.remove(&oldest);}}
    cache.insert(id,research::Receipt{epoch:session_epoch,config_id,result:result.clone(),created:std::time::Instant::now()});Ok(result)
}
fn diagnostic_root<R:tauri::Runtime>(app:&tauri::AppHandle<R>)->Result<PathBuf,String>{use tauri::Manager;app.path().app_log_dir().map(|p|p.join("ai-diagnostics")).map_err(|e|e.to_string())}
#[tauri::command]
fn ai_diagnostics_status<R:tauri::Runtime>(app:tauri::AppHandle<R>)->Result<ai_diagnostics::Status,String>{Ok(ai_diagnostics::status(diagnostic_root(&app)?))}
#[tauri::command]
fn ai_diagnostics_set<R:tauri::Runtime>(app:tauri::AppHandle<R>,enabled:bool)->Result<ai_diagnostics::Status,String>{ai_diagnostics::set(diagnostic_root(&app)?,enabled)}
#[tauri::command]
fn ai_diagnostic_event<R:tauri::Runtime>(app:tauri::AppHandle<R>,run_id:String,kind:String,data:serde_json::Value)->Result<(),String>{ai_diagnostics::event(diagnostic_root(&app)?,&run_id,&kind,data)}
#[tauri::command]
fn ai_diagnostics_open<R:tauri::Runtime>(app:tauri::AppHandle<R>)->Result<(),String>{let path=diagnostic_root(&app)?;std::fs::create_dir_all(&path).map_err(|e|e.to_string())?;
 #[cfg(target_os="macos")]let mut command=std::process::Command::new("open");
 #[cfg(target_os="windows")]let mut command=std::process::Command::new("explorer");
 #[cfg(not(any(target_os="macos",target_os="windows")))]let mut command=std::process::Command::new("xdg-open");
 command.arg(path).spawn().map_err(|e|e.to_string())?;Ok(())}
#[tauri::command]
async fn ai_run<R:tauri::Runtime>(webview:tauri::Webview<R>,state:State<'_,AppState>,session_epoch:u64,request_id:String,progress:Option<tauri::ipc::JavaScriptChannelId>)->Result<ai::ChatResponse,ai::AiError>{
    if let Err(error)=ai_conn(&state,session_epoch,|conn|{if let Some(source)=state.ai.source(session_epoch,&request_id)?{check_ai_source(conn,&source)?;}Ok(())}) {
        let _=state.ai.cancel(session_epoch,&request_id); return Err(error);
    }
    let review=ai_conn(&state,session_epoch,|conn|{
        let review=state.ai.workspace_source(session_epoch,&request_id)?;
        if let Some(ref boundary)=review{workspace::check_review(conn,boundary).map_err(|_|ai::AiError::config())?;} Ok(review)
    });
    let review=match review{Ok(value)=>value,Err(error)=>{let _=state.ai.cancel(session_epoch,&request_id);return Err(error);}};
    let conversation=ai_conn(&state,session_epoch,|conn|{
        let b=state.ai.conversation_source(session_epoch,&request_id)?;
        if let Some(ref boundary)=b{conversation::check(conn,boundary).map_err(|_|ai::AiError::config())?;}Ok(b)
    });
    let conversation=match conversation{Ok(b)=>b,Err(error)=>{let _=state.ai.cancel(session_epoch,&request_id);return Err(error);}};
    let diagnostic_app=webview.app_handle().clone();
    let progress=progress.map(|id|id.channel_on(webview));
    if let Err(error)=state.ai.resolve_request_key(session_epoch,&request_id,&state.credentials){let _=state.ai.cancel(session_epoch,&request_id);return Err(error);}
    let diagnostic=diagnostic_app.path().app_log_dir().ok().and_then(|p|ai_diagnostics::for_request(p.join("ai-diagnostics"),&request_id));
    let result=state.ai.execute_stream_logged(session_epoch,&request_id,progress,diagnostic).await?;
    ai_conn(&state,session_epoch,|conn|{
        if let Some(ref boundary)=review{workspace::check_review(conn,boundary).map_err(|_|ai::AiError::config())?;}
        if let Some(ref boundary)=conversation{conversation::check(conn,boundary).map_err(|_|ai::AiError::config())?;} Ok(result)
    })
}

#[tauri::command]
fn append_manuscript(state:State<AppState>,session_epoch:u64,plan:repo::ManuscriptPlan,expected_structure_revision:i64)->Result<String,RepoError>{
    with_conn_fenced(&state,session_epoch,|conn|repo::append_manuscript(conn,&plan,expected_structure_revision))
}
#[tauri::command]
fn change_reference(state:State<AppState>,session_epoch:u64,expected_revision:i64,action:reference_library::Action)->Result<workspace::Envelope,RepoError>{
    with_conn_fenced(&state,session_epoch,|conn|{
        let result=reference_library::change(conn,expected_revision,action)?;
        // Remove prepared payloads and abort in-flight reference-aware requests.
        // Publication is additionally fenced by the workspace revision in ai_run.
        let _=state.ai.cancel_workspace_reads(session_epoch);
        Ok(result)
    })
}
#[tauri::command]
fn maintenance_status(state:State<AppState>,session_epoch:u64)->Result<serde_json::Value,RepoError>{with_conn_fenced(&state,session_epoch,maintenance::status)}
#[tauri::command]
fn plan_maintenance(state:State<AppState>,session_epoch:u64,page:maintenance::PlanPage)->Result<(),RepoError>{with_conn_fenced(&state,session_epoch,|c|maintenance::plan(c,&page))}
#[tauri::command]
fn claim_maintenance(state:State<AppState>,session_epoch:u64)->Result<Option<serde_json::Value>,RepoError>{with_conn_fenced(&state,session_epoch,maintenance::claim)}
#[tauri::command]
fn control_maintenance(state:State<AppState>,session_epoch:u64,control:serde_json::Value)->Result<(),RepoError>{with_conn_fenced(&state,session_epoch,|c|maintenance::control(c,&control))}
#[tauri::command]
fn finish_maintenance(state:State<AppState>,session_epoch:u64,claim:serde_json::Value,expected_revision:i64,document:serde_json::Value)->Result<workspace::Envelope,RepoError>{with_conn_fenced(&state,session_epoch,|c|maintenance::finish(c,&claim,expected_revision,document))}

#[tauri::command]
fn save_proof_preferences(state:State<AppState>,session_epoch:u64,expected_revision:i64,preferences:proof_preferences::Preferences)->Result<proof_preferences::Envelope,RepoError>{
    with_conn_fenced(&state,session_epoch,|conn|proof_preferences::save(conn,expected_revision,preferences))
}
#[tauri::command]
fn save_workspace(state:State<AppState>,session_epoch:u64,expected_revision:i64,document:serde_json::Value)->Result<workspace::Envelope,RepoError>{
    with_conn_fenced(&state,session_epoch,|conn|workspace::save(conn,expected_revision,document))
}

#[tauri::command]
fn write_recovery_draft(state:State<AppState>,session_epoch:u64,draft:recovery::Draft)->Result<(),RepoError>{
    with_conn_fenced(&state,session_epoch,|conn|recovery::write(conn,&draft))
}
#[tauri::command]
fn list_recovery_drafts(state:State<AppState>,session_epoch:u64)->Result<Vec<recovery::Draft>,RepoError>{
    with_conn_fenced(&state,session_epoch,recovery::list)
}

/// Production and IPC tests share this exact command registration.
pub fn configure_app<R: tauri::Runtime>(builder: tauri::Builder<R>) -> tauri::Builder<R> {
    register(builder.manage(AppState::new()))
}

/// For tests: keys stay in memory and settings go to `config_dir`, so no test
/// ever reads or writes the real keychain or the author's config folder.
pub fn configure_isolated_app<R: tauri::Runtime>(builder: tauri::Builder<R>, config_dir: PathBuf) -> tauri::Builder<R> {
    let mut state = AppState::new();
    state.credentials = credentials::Credentials::with_store(None);
    state.config_dir = Some(config_dir);
    register(builder.manage(state))
}

fn register<R: tauri::Runtime>(builder: tauri::Builder<R>) -> tauri::Builder<R> {
    builder
        .invoke_handler(tauri::generate_handler![
            ai_status, ai_configure, ai_set_routes, ai_providers, ai_credentials, ai_save_key, ai_forget_key, ai_list_models, ai_settings_get, ai_settings_set, ai_authorize_analysis, ai_enable_revisions, ai_pause, ai_disconnect,
            ai_authorize_tools, ai_prepare_tools, list_writing_activity, record_focus_interval, list_focus_intervals,
            ai_diagnostics_status, ai_diagnostics_set, ai_diagnostics_open, ai_diagnostic_event, ai_cancel, ai_prepare_extraction, ai_prepare_revision, ai_prepare_workspace, ai_prepare_conversation, ai_web_search, ai_enable_workspace, ai_run,
            create_project, open_project, close_project, refresh_state, maintenance_status, plan_maintenance, claim_maintenance, control_maintenance, finish_maintenance, save_proof_preferences, save_workspace, change_reference, append_manuscript, write_recovery_draft, list_recovery_drafts,
            rename_project, create_chapter, rename_chapter, delete_chapter,
            create_scene, rename_scene, delete_scene, move_scene, reorder_chapters,
            save_scene, restore_scene_revision, get_snapshot,
            split_scene, merge_scene_up, restore_deleted_scene,
            start_chapter_at_heading, undo_chapter_boundary, list_chapter_operations,
            search_sources, read_source_passages, chapter_tool, search_fts, list_jobs, claim_job, complete_job, fail_job, cancel_job,
            decline_job, correct_fact_value, resolve_entity_candidate, set_fact_review, request_reanalysis,
            export_project, import_project, backup_project, check_integrity,
            write_export_file, write_book_export, read_text_file, export_project_to, list_books, trash_book, set_library_cover, auto_backup,
            list_lorebooks, read_lorebook, write_lorebook,
        ])
 }

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    configure_app(tauri::Builder::default())
        .plugin(tauri_plugin_dialog::init())
        .setup(|app| {
            if cfg!(debug_assertions) {
                app.handle().plugin(
                    tauri_plugin_log::Builder::default()
                        .level(log::LevelFilter::Info)
                        .build(),
                )?;
            }
            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("error while building tauri application");
}
