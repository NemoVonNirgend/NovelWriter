// Trusted-boundary document handling (C03): validate the supported editor
// profile and DERIVE plain text from canonical content. The renderer's
// plain-text string is never trusted for storage or indexing; it is compared
// against this derivation and mismatches are rejected.
//
// Supported profile (kept in parity with src/domain/editorProjection.ts):
//   doc > (paragraph | heading) > (text | hardBreak), marks on text limited to
//   bold/italic/underline/strike/code. A block may carry align: "center" |
//   "right"; a paragraph may carry quote: true. Every top-level block carries a unique non-empty
//   stable id. hardBreak is a meaningful line break ('\n').

use crate::domain::RepoError;
use serde_json::Value;

const SUPPORTED_MARKS: [&str; 5] = ["bold", "italic", "underline", "strike", "code"];

fn fail(path: &str, problem: &str) -> RepoError {
    RepoError::Validation(format!("document {path}: {problem}"))
}

/// Walk the document, validating shape and collecting (block_id, text).
/// Returns blocks in order; text joins inline content with '\n' for hardBreak.
pub fn validate_and_project(head_json: &str) -> Result<(String, String, Vec<(String, String)>), RepoError> {
    let doc: Value = serde_json::from_str(head_json)
        .map_err(|e| fail("$", &format!("not valid JSON: {e}")))?;
    if doc.get("type").and_then(Value::as_str) != Some("doc") {
        return Err(fail("$", "root must be \"doc\""));
    }
    let content = doc.get("content").and_then(Value::as_array)
        .ok_or_else(|| fail("$.content", "doc requires a content array"))?;

    let mut blocks: Vec<(String, String)> = Vec::with_capacity(content.len());
    for (i, node) in content.iter().enumerate() {
        let path = format!("$.content[{i}]");
        let node_type = node.get("type").and_then(Value::as_str).unwrap_or("");
        if node_type != "paragraph" && node_type != "heading" {
            return Err(fail(&path, &format!("unsupported node \"{node_type}\" (supported: paragraph, heading)")));
        }
        if node_type == "heading" {
            let level = node.get("attrs").and_then(|a| a.get("level")).and_then(Value::as_i64).unwrap_or(2);
            if !(1..=6).contains(&level) {
                return Err(fail(&path, &format!("invalid heading level {level}")));
            }
        }
        // Optional block formatting: alignment on any block, quotation on a paragraph.
        if let Some(align) = node.get("attrs").and_then(|a| a.get("align")).filter(|v| !v.is_null()) {
            if !matches!(align.as_str(), Some("center") | Some("right")) {
                return Err(fail(&path, "invalid alignment"));
            }
        }
        if let Some(quote) = node.get("attrs").and_then(|a| a.get("quote")).filter(|v| !v.is_null()) {
            match quote.as_bool() {
                None => return Err(fail(&path, "invalid quote flag")),
                Some(true) if node_type != "paragraph" => return Err(fail(&path, "only a paragraph can be a block quote")),
                _ => {}
            }
        }
        let uid = node.get("attrs").and_then(|a| a.get("id")).and_then(Value::as_str).unwrap_or("");
        if uid.is_empty() {
            return Err(fail(&path, "missing stable block id"));
        }
        if blocks.iter().any(|(id, _)| id == uid) {
            return Err(fail(&path, &format!("duplicate block id \"{uid}\"")));
        }
        if let Some(content) = node.get("content") {
            if !content.is_array() {
                return Err(fail(&path, "content must be an array"));
            }
        }
        let mut text = String::new();
        if let Some(inline) = node.get("content").and_then(Value::as_array) {
            for (j, child) in inline.iter().enumerate() {
                let child_path = format!("{path}.content[{j}]");
                match child.get("type").and_then(Value::as_str).unwrap_or("") {
                    "text" => {
                        let t = child.get("text").and_then(Value::as_str)
                            .ok_or_else(|| fail(&child_path, "text must be a string"))?;
                        text.push_str(t);
                        if let Some(marks) = child.get("marks").and_then(Value::as_array) {
                            for mark in marks {
                                let mtype = mark.get("type").and_then(Value::as_str).unwrap_or("");
                                if !SUPPORTED_MARKS.contains(&mtype) {
                                    return Err(fail(&child_path, &format!("unsupported mark \"{mtype}\"")));
                                }
                            }
                        }
                    }
                    "hardBreak" => text.push('\n'),
                    "paragraph" | "heading" | "doc" =>
                        return Err(fail(&child_path, "nested block inside a block")),
                    other => return Err(fail(&child_path, &format!("unsupported inline node \"{other}\""))),
                }
            }
        }
        blocks.push((uid.to_string(), text));
    }
    let plain_text = blocks.iter().map(|(_, t)| t.as_str()).collect::<Vec<_>>().join("\n\n");
    // Canonical form: sorted keys, compact separators (hash convention).
    let canonical = serde_json::to_string(&doc)
        .map_err(|e| RepoError::Storage(format!("canonical serialization failed: {e}")))?;
    Ok((canonical, plain_text, blocks))
}
