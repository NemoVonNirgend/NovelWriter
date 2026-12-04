//! Small library artwork copies, kept in app storage and keyed by canonical
//! book path. Cover changes never open or rewrite the manuscript database.
use crate::{book_shelf, db, domain::{sha256_hex, RepoError}};
use base64::{Engine, engine::general_purpose::STANDARD};
use std::{io::Read, path::{Path, PathBuf}};

pub const MAX_BYTES: usize = 96 * 1024;

fn location(root: &Path, book: &Path) -> Option<PathBuf> {
    let canonical = book.canonicalize().ok()?;
    Some(root.join("library-covers").join(format!("{}.jpg", sha256_hex(canonical.to_str()?.as_bytes()))))
}

/// Only the normalized JPEG thumbnail format is accepted by this endpoint.
/// Bound pixel dimensions as well as bytes before returning anything to a UI.
fn valid_image(bytes: &[u8]) -> bool {
    if bytes.len() < 20 || bytes.len() > MAX_BYTES || !bytes.starts_with(&[0xff, 0xd8, 0xff]) || !bytes.ends_with(&[0xff, 0xd9]) { return false; }
    let mut at = 2;
    while at + 4 <= bytes.len() {
        if bytes[at] != 0xff { return false; }
        while at < bytes.len() && bytes[at] == 0xff { at += 1; }
        if at >= bytes.len() { return false; }
        let marker = bytes[at]; at += 1;
        if marker == 0xda || marker == 0xd9 { return false; }
        if at + 2 > bytes.len() { return false; }
        let len = u16::from_be_bytes([bytes[at], bytes[at + 1]]) as usize;
        if len < 2 || at + len > bytes.len() { return false; }
        if [0xc0, 0xc1, 0xc2].contains(&marker) {
            if len < 8 || bytes[at + 2] != 8 { return false; }
            let height = u16::from_be_bytes([bytes[at + 3], bytes[at + 4]]);
            let width = u16::from_be_bytes([bytes[at + 5], bytes[at + 6]]);
            return (1..=320).contains(&width) && (1..=480).contains(&height);
        }
        at += len;
    }
    false
}

pub fn read(root: &Path, book: &Path) -> Option<String> {
    let path = location(root, book)?;
    let meta = std::fs::symlink_metadata(&path).ok()?;
    if !meta.file_type().is_file() || meta.len() > MAX_BYTES as u64 { return None; }
    let mut bytes = Vec::new();
    std::fs::File::open(path).ok()?.take(MAX_BYTES as u64 + 1).read_to_end(&mut bytes).ok()?;
    valid_image(&bytes).then(|| format!("data:image/jpeg;base64,{}", STANDARD.encode(bytes)))
}

pub fn save(root: &Path, folder: &Path, book: &Path, expected: &str, image: Option<&[u8]>) -> Result<Option<String>, RepoError> {
    let invalid = || RepoError::Validation("Choose a book directly inside the displayed book folder.".into());
    if !folder.is_absolute() || !book.is_absolute() || !book.extension().and_then(|s| s.to_str()).is_some_and(|s| s.eq_ignore_ascii_case("novelproj")) { return Err(invalid()); }
    let meta = std::fs::symlink_metadata(book).map_err(|_| invalid())?;
    if !meta.file_type().is_file() { return Err(invalid()); }
    let canonical = book.canonicalize().map_err(|_| invalid())?;
    let folder = folder.canonicalize().map_err(|_| invalid())?;
    if canonical.parent() != Some(folder.as_path()) { return Err(invalid()); }
    if expected.is_empty() || book_shelf::revision_tag(&meta) != expected { return Err(RepoError::Conflict("The book changed after it was listed. Refresh the library and try again.".into())); }
    if let Some(bytes) = image { if !valid_image(bytes) { return Err(RepoError::Validation("The cover preview must be a JPEG up to 320 × 480 pixels and 96 KB.".into())); } }
    let path = location(root, &canonical).ok_or_else(invalid)?;
    // An empty published file records removal. The original author-selected
    // image is never touched. Atomic publication preserves a prior cover if
    // the disk is full or a write fails.
    db::publish_bytes(&path, image.unwrap_or_default(), true)?;
    Ok(image.map(|bytes| format!("data:image/jpeg;base64,{}", STANDARD.encode(bytes))))
}
