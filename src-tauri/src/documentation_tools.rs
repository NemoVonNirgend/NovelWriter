//! A narrow tool conversation for organizing already-authorized references.
//! Sources come from saved book data; history cannot add system instructions.
use serde_json::{json,Value};
use crate::{ai::AiError,domain::RepoError};
const CONTRACT:&str=include_str!("../../shared/documentation-tools.json");
fn bad()->AiError{AiError::config()}
fn short(v:&Value,n:usize)->bool{v.as_str().is_some_and(|s|!s.is_empty()&&s.len()<=n&&!s.contains('\0'))}
pub fn prepare(model:&str,mut data:Value)->Result<Value,AiError>{
 let contract:Value=serde_json::from_str(CONTRACT).expect("bundled documentation tools");
 let trace=data.as_object_mut().ok_or_else(bad)?.remove("documentation_tool_trace").ok_or_else(bad)?;
 let messages=trace.as_array().filter(|a|a.len()<=320).ok_or_else(bad)?;
 if trace.to_string().len()>500000{return Err(bad());}
 let step=messages.iter().filter(|m|m["role"]=="assistant").count();
 data["current_action"]=json!({"step":step+1,"instruction":"Perform only the next small notebook action now; remaining entries will be handled on later turns. Do not plan the whole notebook before returning this call."});
 let first=messages.is_empty()&&data["notebook_cards"].as_array().is_none_or(|a|a.is_empty())&&data["threads"].as_array().is_none_or(|a|a.is_empty())&&data["open_questions"].as_array().is_none_or(|a|a.is_empty());
 let tools=if first{json!([contract["tools"][0]])}else{contract["tools"].clone()};
 let mut out=vec![json!({"role":"system","content":contract["system"]}),json!({"role":"user","content":data.to_string()})];
 let mut pending=std::collections::HashSet::<String>::new();let mut ids=std::collections::HashSet::<String>::new();
 for message in messages{
  let o=message.as_object().ok_or_else(bad)?;
  match message["role"].as_str(){
   Some("assistant")=>{
    if !pending.is_empty()||o.keys().any(|k|!["role","content","tool_calls"].contains(&k.as_str()))||!message["content"].is_null(){return Err(bad());}
    let calls=message["tool_calls"].as_array().filter(|a|!a.is_empty()&&a.len()<=8).ok_or_else(bad)?;
    for call in calls{
     if call["type"]!="function"||!short(&call["id"],200)||!short(&call["function"]["name"],100)||!short(&call["function"]["arguments"],64000){return Err(bad());}
     let id=call["id"].as_str().unwrap().to_owned();if !ids.insert(id.clone()){return Err(bad());}pending.insert(id);
    }
   },
   Some("tool")=>{
    if o.keys().any(|k|!["role","tool_call_id","content"].contains(&k.as_str()))||!short(&message["content"],24000)||!short(&message["tool_call_id"],200)||!pending.remove(message["tool_call_id"].as_str().unwrap()){return Err(bad());}
   },
   Some("user")=>{
    if !pending.is_empty()||o.len()!=2||message["content"]!=contract["missing_tool_warning"]{return Err(bad());}
   },_=>return Err(bad())
  }
  out.push(message.clone());
 }
 if !pending.is_empty(){return Err(bad());}
 Ok(json!({"model":model,"store":false,"messages":out,"tools":tools}))
}
pub fn references(w:&Value,scope:&[crate::documentation::ReferenceSlice])->Result<Vec<Value>,RepoError>{
 crate::documentation::scoped_tool_references(w,Some(scope))
}
