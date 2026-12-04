//! P01 shared immutable-source validation. No manuscript mutation operations.
//! Source location, currentness, and interpretation are different concerns.
use crate::{domain::RepoError, repo};
use rusqlite::Connection;
use serde_json::Value;
use sha2::{Digest, Sha256};

fn bad(message: &str) -> RepoError { RepoError::Validation(format!("source contract: {message}")) }
pub(crate) fn keys(value: &Value, allowed: &[&str]) -> Result<(), RepoError> {
    let object = value.as_object().ok_or_else(|| bad("expected object"))?;
    if object.keys().any(|key| !allowed.contains(&key.as_str())) { return Err(bad("unknown or authority-bearing field")); }
    Ok(())
}
fn text(value: &Value, max: usize) -> Result<&str, RepoError> {
    value.as_str().filter(|s| s.encode_utf16().count() <= max && !s.contains('\0')).ok_or_else(|| bad("invalid text"))
}
fn id(value: &Value) -> Result<&str, RepoError> {
    let s = text(value, 200)?; if s.trim().is_empty() { Err(bad("empty identity")) } else { Ok(s) }
}
fn integer(value: &Value, min: u64) -> Result<u64, RepoError> {
    value.as_u64().filter(|n| *n >= min && *n <= 9_007_199_254_740_991).ok_or_else(|| bad("invalid integer"))
}
fn hash(value: &Value) -> Result<&str, RepoError> {
    value.as_str().filter(|s| s.len() == 64 && s.bytes().all(|b| b.is_ascii_hexdigit() && !b.is_ascii_uppercase())).ok_or_else(|| bad("invalid SHA-256"))
}
fn rows(value: &Value, max: usize) -> Result<&Vec<Value>, RepoError> {
    value.as_array().filter(|a| a.len() <= max).ok_or_else(|| bad("invalid source list"))
}
pub fn validate_span(value: &Value) -> Result<(), RepoError> {
    keys(value, &["start_utf16","end_utf16","exact_quote","prefix","suffix"])?;
    let start = integer(&value["start_utf16"], 0)?; let end = integer(&value["end_utf16"], 0)?;
    let quote = text(&value["exact_quote"], 12000)?;
    text(&value["prefix"], 12000)?; text(&value["suffix"], 12000)?;
    if quote.is_empty() || end.checked_sub(start) != Some(quote.encode_utf16().count() as u64) { return Err(bad("invalid quote range")); }
    Ok(())
}
/// Convert only at a real character boundary. Never slice a UTF-8 string using
/// UTF-16 numbers or accept the middle of a surrogate pair.
fn byte_at(text: &str, target: u64) -> Option<usize> {
    let mut units = 0u64;
    for (byte, ch) in text.char_indices() { if units == target { return Some(byte); } units += ch.len_utf16() as u64; }
    if units == target { Some(text.len()) } else { None }
}
pub fn check_span(value: &Value, original: &str) -> Result<(), RepoError> {
    validate_span(value)?;
    let start = byte_at(original, integer(&value["start_utf16"], 0)?).ok_or_else(|| bad("invalid UTF-16 boundary"))?;
    let end = byte_at(original, integer(&value["end_utf16"], 0)?).ok_or_else(|| bad("invalid UTF-16 boundary"))?;
    if &original[start..end] != text(&value["exact_quote"], 12000)? ||
        !original[..start].ends_with(text(&value["prefix"], 12000)?) || !original[end..].starts_with(text(&value["suffix"], 12000)?) {
        return Err(bad("quote/range/context mismatch"));
    }
    Ok(())
}
pub fn validate_shape(source: &Value) -> Result<(), RepoError> {
    if source["contract_version"] != 1 { return Err(bad("unsupported source version")); }
    let project = id(&source["project_id"])?;
    match source["kind"].as_str() {
        Some("manuscript") => {
            keys(source, &["contract_version","kind","precision","project_id","anchor"])?;
            if source["precision"] != "passage" { return Err(bad("invalid precision")); }
            let a = &source["anchor"];
            keys(a, &["anchor_id","project_id","scene_id","scene_revision","start_block_id","end_block_id","start_utf16","end_utf16","exact_quote","prefix","suffix","source_content_hash","resolution_status"])?;
            for key in ["anchor_id","project_id","scene_id","start_block_id","end_block_id"] { id(&a[key])?; }
            integer(&a["scene_revision"], 1)?; hash(&a["source_content_hash"])?;
            let span = serde_json::json!({"start_utf16":a["start_utf16"],"end_utf16":a["end_utf16"],"exact_quote":a["exact_quote"],"prefix":a["prefix"],"suffix":a["suffix"]});
            validate_span(&span)?;
            if a["project_id"] != project || a["start_block_id"] != a["end_block_id"] || !["exact","relocated","stale","ambiguous","source_removed"].contains(&a["resolution_status"].as_str().unwrap_or("")) { return Err(bad("invalid manuscript anchor")); }
        },
        Some("reference") => {
            id(&source["reference_id"])?; integer(&source["revision"], 1)?;
            if source["precision"] == "document" {
                keys(source, &["contract_version","kind","precision","project_id","reference_id","revision"])?;
            } else if source["precision"] == "passage" {
                keys(source, &["contract_version","kind","precision","project_id","reference_id","revision","content_hash","section","span"])?;
                hash(&source["content_hash"])?;
                let section = &source["section"];
                keys(section, &["id","start_utf16","end_utf16"])?;
                let start = integer(&section["start_utf16"], 0)?; let end = integer(&section["end_utf16"], 1)?;
                if section["id"].as_str() != Some(format!("section:{start}:{end}").as_str()) { return Err(bad("invalid section identity")); }
                validate_span(&source["span"])?;
                if integer(&source["span"]["start_utf16"], 0)? < start || integer(&source["span"]["end_utf16"], 0)? > end { return Err(bad("quote outside section")); }
            } else { return Err(bad("invalid precision")); }
        },
        Some("author_message") => {
            keys(source, &["contract_version","kind","precision","project_id","message_id","created_at","span"])?;
            if source["precision"] != "passage" { return Err(bad("invalid precision")); }
            id(&source["message_id"])?; integer(&source["created_at"], 0)?; validate_span(&source["span"])?;
        },
        _ => return Err(bad("unsupported source kind")),
    }
    Ok(())
}
pub fn check_author(source: &Value, project_id: &str, workspace: &Value) -> Result<(), RepoError> {
    validate_shape(source)?;
    if source["kind"] != "author_message" || source["project_id"] != project_id { return Err(bad("wrong author-message authority")); }
    let message = rows(&workspace["messages"], 2000)?.iter().find(|m| m["id"] == source["message_id"] && m["role"] == "author" && m["created_at"] == source["created_at"]).ok_or_else(|| bad("missing actual author message"))?;
    let original = text(&message["text"], 12000)?;
    check_span(&source["span"], original)?;
    if source["span"]["start_utf16"] != 0 || source["span"]["end_utf16"].as_u64() != Some(original.encode_utf16().count() as u64) { return Err(bad("author authority requires the full message")); }
    Ok(())
}
/// Validates against stored snapshots and preserved reference text. A located
/// historical source remains legitimate evidence of the old version, not proof
/// that it is current or that the derived interpretation is true.
pub fn validate_source(conn: &Connection, workspace: &Value, source: &Value) -> Result<(), RepoError> {
    validate_shape(source)?;
    let project = repo::get_project(conn)?.project_id;
    if source["project_id"] != project { return Err(bad("wrong project")); }
    match source["kind"].as_str() {
        Some("author_message") => check_author(source, &project, workspace),
        Some("reference") => {
            let reference = rows(&workspace["documentation"]["references"], 200)?.iter().find(|r| r["id"] == source["reference_id"] && r["revision"] == source["revision"]).ok_or_else(|| bad("reference version unavailable"))?;
            if source["precision"] == "passage" {
                let original = text(&reference["text"], crate::documentation::reference_limits().document_units)?;
                let digest = format!("{:x}", Sha256::digest(original.as_bytes()));
                if source["content_hash"] != digest { return Err(bad("reference hash mismatch")); }
                for key in ["start_utf16","end_utf16"] { if byte_at(original, integer(&source["section"][key], 0)?).is_none() { return Err(bad("section outside source")); } }
                check_span(&source["span"], original)?;
            }
            Ok(())
        },
        Some("manuscript") => {
            let a = &source["anchor"];
            let snapshot = repo::get_snapshot(conn, id(&a["scene_id"])?, integer(&a["scene_revision"], 1)? as i64)?;
            if !repo::valid_import_anchor(a, &snapshot, &project) { return Err(bad("invalid immutable manuscript passage")); }
            // valid_import_anchor checks exact source hash, named block and text.
            let (_, _, blocks) = crate::docprofile::validate_and_project(&snapshot.head_json)?;
            let block = blocks.iter().find(|(uid, _)| Some(uid.as_str()) == a["start_block_id"].as_str()).ok_or_else(|| bad("unknown source block"))?;
            check_span(&serde_json::json!({"start_utf16":a["start_utf16"],"end_utf16":a["end_utf16"],"exact_quote":a["exact_quote"],"prefix":a["prefix"],"suffix":a["suffix"]}), &block.1)
        },
        _ => Err(bad("unsupported source kind")),
    }
}
pub fn workspace_descriptors(workspace: &Value) -> Result<Vec<&Value>, RepoError> {
    let mut out = Vec::new();
    if let Some(brief) = workspace["brief"].as_object() { for entry in brief.values() { if let Some(source) = entry.get("decision_source") { if source["kind"] != "author_message" { return Err(bad("decision needs an author message")); } out.push(source); } } }
    if let Some(cards) = workspace["documentation"]["cards"].as_array() { for card in cards {
        if let Some(sources) = card.get("source_refs") { for source in rows(sources, 50)? {
            if source["kind"] == "reference" && !card["reference_ids"].as_array().is_some_and(|ids| ids.iter().any(|r| *r == source["reference_id"])) { return Err(bad("reference source must belong to the card")); }
            out.push(source);
        } }
    } }
    if let Some(records) = workspace["documentation"]["clarifications"].as_array() { for record in records {
        if let Some(source) = record.get("author_source") {
            if source["kind"] != "author_message" || source["message_id"] != record["message_id"] { return Err(bad("invalid clarification source")); }
            out.push(source);
        }
    } }
    for message in rows(&workspace["messages"],2000)? { if let Some(e)=message.get("evidence") { crate::conversation::validate_evidence(e)?;for c in rows(&e["citations"],24)? { out.push(&c["source"]); } } }
    Ok(out)
}
pub fn validate_workspace_shape(workspace: &Value) -> Result<(), RepoError> {
    keys(workspace, &["chat_memory","schema_version","documentation","mechanics_runs","chapter_summaries","brief","messages","brief_proposals","scene_notes","beats","threads","links","findings","review_runs","entity_profiles","preferences","onboarding_complete"])?;
    for source in workspace_descriptors(workspace)? { validate_shape(source)?; }
    Ok(())
}
pub fn validate_workspace_sources(conn: &Connection, workspace: &Value) -> Result<(), RepoError> {
    let lib=crate::reference_library::library(workspace);
    for event in rows(&lib["changes"],2000)?{crate::book_changes::validate_authority(event,&repo::get_project(conn)?.project_id,workspace)?;}
    for source in workspace_descriptors(workspace)? { validate_source(conn, workspace, source)?; }
    Ok(())
}
pub fn preserve_message_identity(before: &Value, after: &Value) -> Result<(), RepoError> {
    for old in rows(&before["messages"], 2000)? {
        if let Some(next) = rows(&after["messages"], 2000)?.iter().find(|m| m["id"] == old["id"]) {
            if old.get("removed")!=next.get("removed")&&after.get("chat_memory").is_some(){return Err(bad("message changes must invalidate compacted context"));}
            for key in ["role","text","created_at","provider","evidence","request_context","edit_of"] { if old[key] != next[key] { return Err(bad("conversation message identity cannot be rewritten")); } }
        }
    }
    Ok(())
}
