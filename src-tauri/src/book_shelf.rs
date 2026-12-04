//! The opening page's list of books: `.novelproj` files directly inside one
//! folder, newest first. Read-only. It never follows into subfolders. The few
//! most recent books are also peeked at (title, size, last scene) through an
//! immutable read-only open that creates no files beside the book.
use serde::Serialize;
use std::path::Path;
use std::time::UNIX_EPOCH;

pub const LIMIT: usize = 200;
/// How many of the most recent books get details; the rest show their file name only.
pub const DETAILED: usize = 12;

#[derive(Debug, Serialize, PartialEq, Eq, Clone)]
pub struct Details {
    /// The book's title, which may differ from its file name after a rename.
    pub title: String,
    pub words: usize,
    pub scenes: usize,
    /// The scene saved most recently, to continue from.
    pub last_scene: Option<String>,
}

#[derive(Debug, Serialize, PartialEq, Eq)]
pub struct Book {
    /// File name without the extension; the author chose it when creating the book.
    pub name: String,
    pub path: String,
    /// Last-modified time in milliseconds since the Unix epoch.
    pub modified_ms: i64,
    /// Metadata fence for a later explicit Trash action.
    pub revision_tag: String,
    pub cover: Option<String>,
    /// Absent when the file could not be read as a book (it is still listed).
    pub details: Option<Details>,
}

#[derive(Debug, Serialize)]
pub struct Shelf {
    pub folder: String,
    pub books: Vec<Book>,
    /// True when the folder holds more books than `LIMIT`.
    pub truncated: bool,
    pub hidden_books: Vec<Book>,
    pub trash_available: bool,
}

/// A missing or unreadable folder is an empty shelf, not an error: the opening
/// page must always be usable.
pub fn list(folder: &Path) -> Shelf {
    list_filtered(folder,&[])
}
pub fn list_filtered(folder: &Path, hidden: &[String]) -> Shelf {
    let mut books = Vec::new();
    if let Ok(entries) = std::fs::read_dir(folder) {
        for entry in entries.flatten() {
            let path = entry.path();
            let is_book = path.extension().and_then(|e| e.to_str()).is_some_and(|e| e.eq_ignore_ascii_case("novelproj"));
            let Ok(meta) = entry.metadata() else { continue };
            if !is_book || !meta.is_file() { continue; }
            let (Some(name), Some(full)) = (path.file_stem().and_then(|s| s.to_str()), path.to_str()) else { continue };
            if name.starts_with('.') { continue; }
            let modified_ms = meta.modified().ok()
                .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
                .map_or(0, |d| d.as_millis() as i64);
            books.push(Book { name: name.to_string(), path: full.to_string(), modified_ms, revision_tag:revision_tag(&meta), cover:None, details: None });
        }
    }
    books.sort_by(|a, b| b.modified_ms.cmp(&a.modified_ms).then_with(|| a.name.to_lowercase().cmp(&b.name.to_lowercase())));
    let hidden=hidden.iter().take(2000).map(String::as_str).collect::<std::collections::HashSet<_>>();
    let (mut books,mut hidden_books):(Vec<_>,Vec<_>)=books.into_iter().partition(|book|!hidden.contains(book.path.as_str()));
    let truncated = books.len() > LIMIT;
    books.truncate(LIMIT);
    for book in books.iter_mut().take(DETAILED) { book.details = peek(Path::new(&book.path)); }
    for book in hidden_books.iter_mut().take(DETAILED) { book.details = peek(Path::new(&book.path)); }
    Shelf { folder: folder.to_string_lossy().into_owned(), books, truncated, hidden_books,trash_available:cfg!(target_os="macos") }
}

pub fn revision_tag(meta:&std::fs::Metadata)->String{
    format!("{}:{}",meta.len(),meta.modified().ok().and_then(|time|time.duration_since(UNIX_EPOCH).ok()).map_or(0,|d|d.as_nanos()))
}
#[derive(Debug,Serialize)]
pub struct TrashOutcome{pub original_path:String,pub trash_path:Option<String>}

/// Recover/checkpoint through SQLite itself. A WAL can contain the whole book;
/// moving only the small main file would make the copy in Trash incomplete.
/// Switching to DELETE mode requires exclusive access and merges committed WAL
/// frames. Keep an exclusive transaction alive through the filesystem move.
fn prepare_for_trash(path:&Path,has_journals:bool)->Result<Option<rusqlite::Connection>,crate::domain::RepoError>{
    use crate::domain::RepoError;
    use std::io::Read;
    let mut header=[0u8;16];
    let sqlite=std::fs::File::open(path).and_then(|mut f|f.read_exact(&mut header)).is_ok()&&header==*b"SQLite format 3\0";
    if !sqlite&&!has_journals{return Ok(None);}
    if !sqlite{return Err(RepoError::Conflict("This book's database header is unreadable and it has recovery files. Its files have been kept; open the book to check its recovery state first.".into()));}
    let failed=|error:rusqlite::Error|match &error{
        rusqlite::Error::SqliteFailure(e,_) if matches!(e.code,rusqlite::ErrorCode::DatabaseBusy|rusqlite::ErrorCode::DatabaseLocked)=>RepoError::Conflict("This book is still in use. Close it in any other window or app, then try again.".into()),
        _=>RepoError::Storage(format!("The book could not be prepared for Trash ({error}). Open it to check its recovery state, then close it and try again. Its files have been kept.")),
    };
    let conn=rusqlite::Connection::open_with_flags(path,rusqlite::OpenFlags::SQLITE_OPEN_READ_WRITE).map_err(&failed)?;
    conn.busy_timeout(std::time::Duration::ZERO).map_err(&failed)?;
    conn.execute_batch("PRAGMA synchronous=FULL;").map_err(&failed)?;
    let mode:String=conn.query_row("PRAGMA journal_mode=DELETE",[],|r|r.get(0)).map_err(&failed)?;
    if !mode.eq_ignore_ascii_case("delete"){return Err(RepoError::Conflict("The book's database journals could not be consolidated. Its files have been kept.".into()));}
    // Do the journal transition in NORMAL mode so SQLite releases its own
    // completed rollback journal and shared-memory files before we take the
    // read-only exclusive transaction used to fence the move.
    conn.execute_batch("PRAGMA locking_mode=EXCLUSIVE; BEGIN EXCLUSIVE").map_err(&failed)?;
    let check:String=conn.query_row("PRAGMA quick_check",[],|r|r.get(0)).map_err(&failed)?;
    if check!="ok"{return Err(RepoError::Conflict("The book needs database recovery before it can be moved to Trash. Its files have been kept.".into()));}
    Ok(Some(conn))
}
/// An explicit author action. Never permanently deletes; an OS Trash failure
/// leaves the file in place. Validation precedes the platform operation.
pub fn trash_with<F>(folder:&Path,path:&Path,expected:&str,move_to_trash:F)->Result<TrashOutcome,crate::domain::RepoError>
where F:FnOnce(&Path)->Result<Option<String>,String>{
    use crate::domain::RepoError;
    let bad=|message:&str|RepoError::Validation(message.into());
    if !folder.is_absolute()||!path.is_absolute()||!path.extension().and_then(|x|x.to_str()).is_some_and(|s|s.eq_ignore_ascii_case("novelproj"))||path.file_name().and_then(|n|n.to_str()).is_none_or(|n|n.starts_with('.')){return Err(bad("Choose a book directly inside the displayed book folder."));}
    let meta=std::fs::symlink_metadata(path).map_err(|_|bad("That book is no longer available. Refresh the library."))?;
    if !meta.file_type().is_file(){return Err(bad("Only regular book files can be moved to Trash; links and folders are not supported."));}
    let folder=folder.canonicalize().map_err(|_|bad("The book folder is unavailable."))?;
    let target=path.canonicalize().map_err(|_|bad("The book is unavailable."))?;
    if target.parent()!=Some(folder.as_path()){return Err(bad("That book is outside the displayed book folder."));}
    if expected.is_empty()||revision_tag(&meta)!=expected{return Err(RepoError::Conflict("The book changed after it was listed. Refresh the library and try again.".into()));}
    let mut has_journals=false;
    for suffix in ["-wal","-shm","-journal"]{let mut sidecar=target.as_os_str().to_os_string();sidecar.push(suffix);
        match std::fs::symlink_metadata(std::path::PathBuf::from(sidecar)){
            Ok(meta) if meta.file_type().is_file()=>has_journals=true,
            Ok(_)=>return Err(RepoError::Conflict("This book has a database journal that is a link or folder. Its files have been kept.".into())),
            Err(error) if error.kind()==std::io::ErrorKind::NotFound=>{},
            Err(_)=>return Err(bad("Could not verify this book's database journals. The file was left in place.")),
        }
    }
    let _closed_book=prepare_for_trash(&target,has_journals)?;
    for suffix in ["-wal","-shm","-journal"]{
        let mut sidecar=target.as_os_str().to_os_string();sidecar.push(suffix);
        match std::fs::symlink_metadata(std::path::PathBuf::from(sidecar)){
            Err(error) if error.kind()==std::io::ErrorKind::NotFound=>{},
            _=>return Err(RepoError::Conflict("The book's database journals have not finished closing. Its files have been kept. Close other apps using the book and try again.".into())),
        }
    }
    let trash_path=move_to_trash(&target).map_err(RepoError::Storage)?;
    Ok(TrashOutcome{original_path:path.to_string_lossy().into_owned(),trash_path})
}
pub fn trash(folder:&Path,path:&Path,expected:&str)->Result<TrashOutcome,crate::domain::RepoError>{
    trash_with(folder,path,expected,|target|{
        #[cfg(target_os="macos")]{
            use objc2_foundation::{NSFileManager,NSString,NSURL};
            let path=target.to_str().ok_or("This book's path could not be read.".to_string())?;
            let url=NSURL::fileURLWithPath(&NSString::from_str(path));let mut result=None;
            NSFileManager::defaultManager().trashItemAtURL_resultingItemURL_error(&url,Some(&mut result)).map_err(|error|format!("macOS could not move this book to Trash: {} ({} {}).",error.localizedDescription(),error.domain(),error.code()))?;
            Ok(result.and_then(|url|url.path()).map(|path|path.to_string()))
        }
        #[cfg(not(target_os="macos"))]{let _=target;Err("Move to Trash is available in the Mac desktop build.".into())}
    })
}

/// Title, size and last scene of a book, without changing it or creating any
/// file next to it. Any failure means "no details", never an error.
pub fn peek(path: &Path) -> Option<Details> {
    use rusqlite::{Connection, OpenFlags};
    // `immutable=1`: no locks, no -wal/-shm files. Encode the path for a file: URI.
    let mut uri = String::from("file:");
    for byte in path.to_str()?.bytes() {
        match byte {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'/' | b'-' | b'_' | b'.' | b'~' | b':' => uri.push(byte as char),
            b'\\' => uri.push('/'),
            other => uri.push_str(&format!("%{other:02X}")),
        }
    }
    uri.push_str("?mode=ro&immutable=1");
    let conn = Connection::open_with_flags(uri, OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_URI).ok()?;
    let title: String = conn.query_row("SELECT name FROM project LIMIT 1", [], |r| r.get(0)).ok()?;
    let mut stmt = conn.prepare(
        "SELECT s.title, COALESCE(s.plain_text, ''), COALESCE(s.updated_at, 0) FROM scene s JOIN chapter c ON c.chapter_id = s.chapter_id WHERE s.deleted = 0 AND c.deleted = 0").ok()?;
    let rows = stmt.query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?, r.get::<_, i64>(2)?))).ok()?;
    let (mut words, mut scenes, mut last): (usize, usize, Option<(i64, String)>) = (0, 0, None);
    for row in rows.flatten() {
        scenes += 1;
        words += row.1.split_whitespace().count();
        if row.2 > 0 && last.as_ref().is_none_or(|(at, _)| row.2 > *at) { last = Some((row.2, row.0)); }
    }
    Some(Details { title, words, scenes, last_scene: last.map(|(_, title)| title) })
}
