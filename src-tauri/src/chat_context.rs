use serde::{Deserialize,Serialize};
use serde_json::{json,Value};
use crate::{domain::RepoError,reference_library as refs};
fn bad(s:&str)->RepoError{RepoError::Validation(format!("chat context: {s}"))}
#[derive(Clone,Deserialize,Serialize)]
#[serde(deny_unknown_fields)]
pub struct Options{pub history_tokens:usize,pub keep_recent:usize,pub auto_compact:bool}
impl Default for Options{fn default()->Self{Self{history_tokens:128000,keep_recent:8,auto_compact:false}}}
impl Options{pub fn validate(&self)->Result<(),RepoError>{if !(4000..=2_000_000).contains(&self.history_tokens)||!(2..=40).contains(&self.keep_recent){Err(bad("invalid history budget"))}else{Ok(())}}}
fn messages(w:&Value)->Result<&Vec<Value>,RepoError>{w["messages"].as_array().ok_or_else(||bad("missing messages"))}
fn projection(messages:&[Value])->Value{json!(messages.iter().map(|m|json!([m["id"],m["role"],m["text"],m["created_at"],m["provider"]])).collect::<Vec<_>>())}
pub fn validate_memory(w:&Value)->Result<(),RepoError>{
 if let Some(m)=w.get("chat_memory"){
  crate::source_contracts::keys(m,&["through_id","source_hash","reference_epoch","summary","created_at","provider"])?;
  if !m["summary"].as_str().is_some_and(|s|!s.trim().is_empty()&&!s.contains('\0')&&s.encode_utf16().count()<=12000)||!m["reference_epoch"].is_u64()||!m["created_at"].is_u64()||!m["provider"].as_str().is_some_and(|s|s.len()<=200){return Err(bad("invalid compacted memory"));}
  let ms=messages(w)?;let at=ms.iter().position(|x|x["id"]==m["through_id"]).ok_or_else(||bad("missing compacted range"))?;
  if m["source_hash"]!=refs::digest(&projection(&ms[..=at]).to_string()){return Err(bad("compacted source history changed"));}
 }Ok(())
}
pub fn active_memory(w:&Value)->Option<&Value>{w.get("chat_memory").filter(|m|m["reference_epoch"].as_u64()==Some(refs::epoch(w)))}
pub fn history(w:&Value,options:&Options)->Result<Value,RepoError>{
 options.validate()?;let ms=messages(w)?;let memory=active_memory(w);
 let start=memory.and_then(|m|ms.iter().position(|x|x["id"]==m["through_id"])).map_or(0,|i|i+1);
 let view=refs::context_view(w);let allowed=view["messages"].as_array().unwrap();
 let raw=ms[start..].iter().filter(|m|allowed.iter().any(|x|x["id"]==m["id"])).map(|m|json!({"role":m["role"],"text":m["text"]})).collect::<Vec<_>>();
 let value=json!({"summary":memory.map(|m|&m["summary"]),"recent_messages":raw,"summary_is_not_evidence":true});
 Ok(value)
}
pub fn compaction(w:&Value,through:&str,options:&Options)->Result<Value,RepoError>{
 options.validate()?;let ms=messages(w)?;let memory=active_memory(w);
 let start=memory.and_then(|m|ms.iter().position(|x|x["id"]==m["through_id"])).map_or(0,|i|i+1);
 let end=ms.iter().position(|m|m["id"]==through).ok_or_else(||bad("unknown compaction range"))?;
 if end<start||ms[end+1..].iter().filter(|m|m.get("removed").is_none()).count()<options.keep_recent{return Err(bad("compaction must preserve recent messages"));}
 let view=refs::context_view(w);let allowed=view["messages"].as_array().unwrap();
 let selected=ms[start..=end].iter().filter(|m|allowed.iter().any(|x|x["id"]==m["id"])).map(|m|json!({"id":m["id"],"role":m["role"],"text":m["text"]})).collect::<Vec<_>>();
 let data=json!({"previous_summary":memory.map(|m|&m["summary"]),"messages":selected,"through_id":through,"source_hash":refs::digest(&projection(&ms[..=end]).to_string()),"reference_epoch":refs::epoch(w)});
 if data.to_string().len().div_ceil(3)>options.history_tokens{return Err(bad("compaction batch exceeds history budget"));}Ok(data)
}
