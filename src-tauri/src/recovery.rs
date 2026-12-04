//! Local uncommitted-draft journal. Never analysis input, never an automatic
//! manuscript restore, and intentionally excluded from portable JSON exports.
use crate::{domain::RepoError, repo, workspace};
use rusqlite::{Connection,params};
use serde::{Deserialize,Serialize};
#[derive(Clone,Serialize,Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Draft { pub kind:String,pub target_id:String,pub writer_id:String,pub generation:i64,pub base_revision:i64,pub payload_json:Option<String>,pub updated_at:i64 }
fn bad(message:&str)->RepoError {RepoError::Validation(format!("recovery: {message}"))}
pub fn write(conn:&Connection,r:&Draft)->Result<(),RepoError>{
    if !["scene","workspace"].contains(&r.kind.as_str())||r.target_id.is_empty()||r.writer_id.is_empty()||r.target_id.len()>200||r.writer_id.len()>200||r.generation<0||r.base_revision<0||r.updated_at<0{return Err(bad("invalid record"));}
    let project=repo::get_project(conn)?;
    if r.kind=="workspace" {if r.target_id!=project.project_id{return Err(bad("wrong project"));}}
    else if !repo::list_scenes(conn)?.iter().any(|s|s.scene_id==r.target_id){return Err(bad("unknown scene"));}
    if let Some(raw)=&r.payload_json {
        if raw.len()>16_000_000{return Err(bad("draft is too large"));}
        if r.kind=="scene"{crate::docprofile::validate_and_project(raw)?;}
        else {let value:serde_json::Value=serde_json::from_str(raw).map_err(|_|bad("invalid planning JSON"))?;workspace::validate(&value)?;crate::reference_library::preserve(&workspace::load(conn)?.document,&value)?;}
    }
    // Equal-generation tombstones win. Reordered IPC cannot resurrect a draft.
    conn.execute("INSERT INTO recovery_draft(kind,target_id,writer_id,generation,base_revision,payload_json,updated_at) VALUES(?1,?2,?3,?4,?5,?6,?7) ON CONFLICT(kind,target_id,writer_id) DO UPDATE SET generation=excluded.generation,base_revision=excluded.base_revision,payload_json=excluded.payload_json,updated_at=excluded.updated_at WHERE excluded.generation>recovery_draft.generation OR (excluded.generation=recovery_draft.generation AND excluded.payload_json IS NULL)",params![r.kind,r.target_id,r.writer_id,r.generation,r.base_revision,r.payload_json,crate::domain::now_ms()])?;
    Ok(())
}
pub fn list(conn:&Connection)->Result<Vec<Draft>,RepoError>{
    let mut stmt=conn.prepare("SELECT kind,target_id,writer_id,generation,base_revision,payload_json,updated_at FROM recovery_draft WHERE payload_json IS NOT NULL ORDER BY updated_at DESC")?;
    let rows=stmt.query_map([],|r|Ok(Draft{kind:r.get(0)?,target_id:r.get(1)?,writer_id:r.get(2)?,generation:r.get(3)?,base_revision:r.get(4)?,payload_json:r.get(5)?,updated_at:r.get(6)?}))?;
    Ok(rows.collect::<Result<Vec<_>,_>>()?)
}
