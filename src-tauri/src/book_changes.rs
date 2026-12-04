//! Shared change-envelope contract. The P05 outbox emits these transactionally
//! from canonical writes, never from model-selected event JSON.
use crate::domain::RepoError;
use serde_json::Value;
use std::collections::HashSet;
fn bad(m:&str)->RepoError{RepoError::Validation(format!("book change: {m}"))}
fn id(v:&Value)->Result<&str,RepoError>{v.as_str().filter(|s|!s.trim().is_empty()&&s.encode_utf16().count()<=300&&!s.contains('\0')).ok_or_else(||bad("invalid identity"))}
fn keys(v:&Value,allowed:&[&str])->Result<(),RepoError>{let o=v.as_object().ok_or_else(||bad("expected object"))?;if o.keys().any(|k|!allowed.contains(&k.as_str())){return Err(bad("unknown field"));}Ok(())}
fn number(v:&Value)->Result<u64,RepoError>{v.as_u64().filter(|n|*n<=9_007_199_254_740_991).ok_or_else(||bad("invalid integer"))}
fn hash(v:&Value)->bool{v.as_str().is_some_and(|s|s.len()==64&&s.bytes().all(|b|b.is_ascii_hexdigit()&&!b.is_ascii_uppercase()))}
fn version(v:&Value)->Result<(),RepoError>{if v.is_null(){return Ok(());}keys(v,&["revision","content_hash"])?;if v.get("content_hash").is_none(){return Err(bad("missing version hash"));}number(&v["revision"])?;if !v["content_hash"].is_null()&&!hash(&v["content_hash"]){return Err(bad("invalid hash"));}Ok(())}
pub fn validate(event:&Value)->Result<(),RepoError>{
 keys(event,&["contract_version","event_id","root_event_id","parent_event_id","project_id","created_at","kind","origin","intent","target_ids","before","after","reference_action","author_source"])?;
 for key in ["parent_event_id","before","after"]{if event.get(key).is_none(){return Err(bad("missing nullable field"));}}
 if event["contract_version"]!=1{return Err(bad("unsupported version"));}
 for k in ["event_id","root_event_id","project_id"]{id(&event[k])?;}number(&event["created_at"])?;
 if event["parent_event_id"].is_null(){if event["root_event_id"]!=event["event_id"]{return Err(bad("invalid root"));}}
 else{id(&event["parent_event_id"])?;if event["parent_event_id"]==event["event_id"]||event["root_event_id"]==event["event_id"]{return Err(bad("self-parented event"));}}
 let ids=event["target_ids"].as_array().filter(|a|!a.is_empty()&&a.len()<=2000).ok_or_else(||bad("invalid targets"))?;let mut seen=HashSet::new();for value in ids{if !seen.insert(id(value)?){return Err(bad("duplicate target"));}}
 let before=&event["before"];let after=&event["after"];version(before)?;version(after)?;
 match event["kind"].as_str(){
  Some("source_saved")=>{
   if event["origin"]!="canonical_commit"||event["intent"]!="refresh_source"||after.is_null()||!hash(&after["content_hash"])||number(&after["revision"])?<1||event.get("reference_action").is_some()||event.get("author_source").is_some(){return Err(bad("invalid source event"));}
   if !before.is_null()&&(!hash(&before["content_hash"])||number(&after["revision"])?<=number(&before["revision"])?||after["content_hash"]==before["content_hash"]){return Err(bad("unchanged or nonadvancing source"));}
  },
  Some("structure_changed")=>{
   if event["origin"]!="author_command"||event["intent"]!="recheck_structure"||before.is_null()||after.is_null()||number(&after["revision"])?<=number(&before["revision"])?||event.get("reference_action").is_some()||event.get("author_source").is_some(){return Err(bad("invalid structural event"));}
  },
  Some("reference_lifecycle")=>{
   let action=event["reference_action"].as_str().unwrap_or("");
   if event["origin"]!="author_command"||event["intent"]!="recheck_reference"||!["added","replaced","excluded","reenabled","purged"].contains(&action)||event.get("author_source").is_some(){return Err(bad("invalid reference event"));}
   if action=="added"&&(!before.is_null()||after.is_null())||action=="purged"&&(before.is_null()||!after.is_null())||action=="replaced"&&(before.is_null()||after.is_null()||before==after)||["excluded","reenabled"].contains(&action)&&(before.is_null()||after.is_null()){return Err(bad("invalid reference transition"));}
  },
  Some("author_decision")=>{
   if event["origin"]!="author_message"||event["intent"]!="recheck_decision"||after.is_null()||!hash(&after["content_hash"])||number(&after["revision"])?<1||event.get("reference_action").is_some(){return Err(bad("invalid decision event"));}
   if !before.is_null()&&(!hash(&before["content_hash"])||number(&after["revision"])?<=number(&before["revision"])?||before["content_hash"]==after["content_hash"]){return Err(bad("unchanged or nonadvancing decision"));}
   let source=&event["author_source"];crate::source_contracts::validate_shape(source)?;
   if source["kind"]!="author_message"||source["project_id"]!=event["project_id"]{return Err(bad("decision requires author provenance"));}
  },
  _=>return Err(bad("unsupported change kind")),
 }Ok(())
}
/// Storage/session callers use this in addition to shape validation. P01 does
/// not create a table or allow a model to append trusted change events.
pub fn validate_authority(event:&Value,project_id:&str,workspace:&Value)->Result<(),RepoError>{
 validate(event)?;if event["project_id"]!=project_id{return Err(bad("wrong project"));}
 if event["kind"]=="author_decision"{crate::source_contracts::check_author(&event["author_source"],project_id,workspace)?;}
 Ok(())
}
