//! Lorebook files: plain Markdown knowledge files (`Name.lorebook.md`) kept in
//! a `Lorebooks` folder beside the author's books, so any book can attach one.
//! Listing and reading are read-only; writing goes through the same safe
//! publisher as exports, so a half-written lorebook never appears. No project session is used.
use serde::Serialize;
use std::path::{Path, PathBuf};
use std::time::UNIX_EPOCH;

pub const SUFFIX: &str = ".lorebook.md";
pub const FOLDER: &str = "Lorebooks";
pub const LIMIT: usize = 200;
/// A lorebook is attached as one reference, which holds 120,000 text units.
pub const MAX_BYTES: u64 = 1024 * 1024;

#[derive(Debug, Serialize, PartialEq, Eq)]
pub struct LorebookFile {
    /// File name without `.lorebook.md`.
    pub name: String,
    pub path: String,
    pub modified_ms: i64,
    pub bytes: u64,
}

fn is_lorebook(path: &Path) -> bool {
    path.file_name().and_then(|n| n.to_str()).is_some_and(|n| !n.starts_with('.') && n.len() > SUFFIX.len() && n.to_lowercase().ends_with(SUFFIX))
}

/// Lorebooks in `<folder>/Lorebooks` and directly in `<folder>`, newest first.
/// A missing folder is an empty list, never an error.
pub fn list(folder: &Path) -> Vec<LorebookFile> {
    let mut out = Vec::new();
    for dir in [folder.join(FOLDER), folder.to_path_buf()] {
        let Ok(entries) = std::fs::read_dir(&dir) else { continue };
        for entry in entries.flatten() {
            let path = entry.path();
            let Ok(meta) = entry.metadata() else { continue };
            if !meta.is_file() || !is_lorebook(&path) { continue; }
            let (Some(file), Some(full)) = (path.file_name().and_then(|s| s.to_str()), path.to_str()) else { continue };
            let modified_ms = meta.modified().ok().and_then(|t| t.duration_since(UNIX_EPOCH).ok()).map_or(0, |d| d.as_millis() as i64);
            out.push(LorebookFile { name: file[..file.len() - SUFFIX.len()].to_string(), path: full.to_string(), modified_ms, bytes: meta.len() });
        }
    }
    out.sort_by(|a, b| b.modified_ms.cmp(&a.modified_ms).then_with(|| a.name.to_lowercase().cmp(&b.name.to_lowercase())));
    out.truncate(LIMIT);
    out
}

/// The text of one lorebook file. Only `.lorebook.md` files are read.
pub fn read(path: &Path) -> Result<String, String> {
    if !is_lorebook(path) { return Err("that is not a lorebook file".into()); }
    let meta = std::fs::metadata(path).map_err(|_| "the lorebook file could not be found".to_string())?;
    if !meta.is_file() || meta.len() > MAX_BYTES { return Err("the lorebook file is too large (1 MB at most)".into()); }
    std::fs::read_to_string(path).map_err(|_| "the lorebook file is not readable text".to_string())
}

/// A safe file name from the author's lorebook name, or an error when nothing usable is left.
pub fn file_name(name: &str) -> Result<String, String> {
    let cleaned: String = name.chars().map(|c| if c.is_control() || "\\/:*?\"<>|".contains(c) { ' ' } else { c }).collect();
    let cleaned = cleaned.split_whitespace().collect::<Vec<_>>().join(" ");
    let cleaned = cleaned.trim_matches(|c: char| c == '.' || c == ' ');
    if cleaned.is_empty() || cleaned.chars().count() > 120 { return Err("give the lorebook a name of up to 120 characters".into()); }
    Ok(format!("{cleaned}{SUFFIX}"))
}

/// Write `<folder>/Lorebooks/<name>.lorebook.md`. An existing file is only
/// replaced when `overwrite` is true. Returns the full path.
pub fn write(folder: &Path, name: &str, contents: &str, overwrite: bool) -> Result<PathBuf, String> {
    if contents.trim().is_empty() || contents.len() as u64 > MAX_BYTES || contents.contains('\0') { return Err("a lorebook must have some text and be 1 MB at most".into()); }
    if !folder.is_dir() { return Err("the book folder could not be found".into()); }
    let target = folder.join(FOLDER).join(file_name(name)?);
    if target.exists() && !overwrite { return Err("already exists".into()); }
    crate::db::publish_bytes(&target, contents.as_bytes(), overwrite).map_err(|e| e.to_string())?;
    Ok(target)
}
