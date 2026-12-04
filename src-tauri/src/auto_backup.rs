//! Automatic backups: a consistent copy of the open book, written beside it
//! (or in a folder the author chose), named with the time it was made, keeping
//! only the most recent few.
//!
//! The copy is made with the same safe publisher as a manual backup. Pruning
//! only ever deletes files this module named itself: `<book> YYYY-MM-DD HHMM
//! .novelproj` for the same book, in the same folder.
use crate::{db, domain::RepoError};
use rusqlite::Connection;
use serde::Serialize;
use std::path::{Path, PathBuf};

pub const SUBFOLDER: &str = "Backups";
pub const MAX_KEEP: usize = 100;

#[derive(Debug, Serialize)]
pub struct Outcome {
    /// The backup written now, or the one that already existed for this minute.
    pub path: String,
    pub folder: String,
    /// False when a backup with this timestamp was already there.
    pub written: bool,
    /// Older automatic backups removed to stay within `keep`.
    pub removed: Vec<String>,
    /// How many automatic backups of this book the folder now holds.
    pub kept: usize,
}

fn bad(problem: &str) -> RepoError { RepoError::Validation(format!("automatic backup: {problem}")) }

/// `YYYY-MM-DD HHMM`, supplied by the app in the author's local time.
pub fn valid_stamp(stamp: &str) -> bool {
    let b = stamp.as_bytes();
    b.len() == 15 && b.iter().enumerate().all(|(i, c)| match i { 4 | 7 => *c == b'-', 10 => *c == b' ', _ => c.is_ascii_digit() })
}

/// Where a book's automatic backups go when the author has not chosen a folder.
pub fn default_folder(book: &Path) -> Option<PathBuf> { book.parent().map(|p| p.join(SUBFOLDER)) }

fn own_backups(folder: &Path, stem: &str) -> Vec<PathBuf> {
    let prefix = format!("{stem} ");
    let mut found: Vec<PathBuf> = std::fs::read_dir(folder).into_iter().flatten().flatten().map(|e| e.path()).filter(|p| {
        p.is_file() && p.extension().and_then(|e| e.to_str()) == Some("novelproj")
            && p.file_stem().and_then(|s| s.to_str()).and_then(|s| s.strip_prefix(&prefix)).is_some_and(valid_stamp)
    }).collect();
    found.sort(); // the timestamp sorts by name
    found
}

pub fn run(conn: &Connection, book: &Path, folder: Option<&Path>, stamp: &str, keep: usize) -> Result<Outcome, RepoError> {
    if !valid_stamp(stamp) { return Err(bad("invalid timestamp")); }
    if keep == 0 || keep > MAX_KEEP { return Err(bad("keep between 1 and 100 backups")); }
    let stem = book.file_stem().and_then(|s| s.to_str()).filter(|s| !s.trim().is_empty()).ok_or_else(|| bad("the book has no usable file name"))?;
    let folder = folder.map(Path::to_path_buf).or_else(|| default_folder(book)).ok_or_else(|| bad("no folder to write to"))?;
    std::fs::create_dir_all(&folder).map_err(|e| RepoError::Storage(format!("could not create the backup folder: {e}")))?;
    let dest = folder.join(format!("{stem} {stamp}.novelproj"));
    let written = if dest.exists() { false } else { db::publish_backup(conn, &dest)?; true };
    let mut all = own_backups(&folder, stem);
    let mut removed = Vec::new();
    while all.len() > keep {
        let oldest = all.remove(0);
        if oldest == dest { all.insert(0, oldest); break; } // never delete the one just made
        if std::fs::remove_file(&oldest).is_ok() { removed.push(oldest.to_string_lossy().into_owned()); }
    }
    Ok(Outcome { path: dest.to_string_lossy().into_owned(), folder: folder.to_string_lossy().into_owned(), written, removed, kept: all.len() })
}
