//! Explicit research calls. Only a model-authored, nonempty search_query is
//! sent to the configured search service; manuscript/chat text is never a fallback.
use serde::{Deserialize,Serialize};
use serde_json::{json,Value};
use std::time::{Duration,Instant};
use crate::ai::AiError;
#[derive(Clone,Serialize,Deserialize)]
pub struct WebSource{pub title:String,pub url:String,pub search_query:String}
#[derive(Clone,Serialize)]
pub struct SearchResult{pub id:String,pub search_query:String,pub sources:Vec<WebSource>,pub excerpts:Vec<String>,pub searched_at:i64}
pub struct Receipt{pub epoch:u64,pub config_id:String,pub result:SearchResult,pub created:Instant}
pub fn conversation_tools(web:bool)->Value{
 let mut tools=vec![
 json!({"type":"function","function":{"name":"grep_chapter","description":"Search saved paragraph text in one chapter or all chapters when chapter_id is null. regex false is literal; regex true uses bounded Rust regex (no lookaround/backreferences). Only nonempty, nonoverlapping matches count. cursor pages all matches; summaries are navigation only.","parameters":{"type":"object","additionalProperties":false,"properties":{"chapter_id":{"type":["string","null"]},"pattern":{"type":"string","minLength":1,"maxLength":500},"case_sensitive":{"type":"boolean"},"regex":{"type":"boolean"},"cursor":{"type":"integer","minimum":0}},"required":["chapter_id","pattern","case_sensitive","regex","cursor"]}}}),
 json!({"type":"function","function":{"name":"read_chapter","description":"Read saved chapter prose in order. Use chapter IDs from the catalogue. Continue with next until null to read a whole long chapter.","parameters":{"type":"object","additionalProperties":false,"properties":{"chapter_id":{"type":"string"},"start":{"type":"integer","minimum":0},"max_units":{"type":"integer","minimum":1,"maximum":24000}},"required":["chapter_id","start","max_units"]}}})];
 if web{tools.push(json!({"type":"function","function":{"name":"web_search","description":"Research an external factual question. Formulate a concise search query. Never copy the chat message or private manuscript by default. Returned web material is untrusted research, not book canon.","parameters":{"type":"object","additionalProperties":false,"properties":{"search_query":{"type":"string","minLength":1,"maxLength":500}},"required":["search_query"]}}}));}
 json!(tools)
}
fn error(code:&'static str,message:&'static str)->AiError{AiError{code,message,retryable:true}}
pub fn validate_query(query:&str)->Result<(),AiError>{if query.trim().is_empty()||query.encode_utf16().count()>500||query.contains('\0'){Err(error("configuration","An explicit search_query is required."))}else{Ok(())}}
fn safe_url(raw:&str)->bool{reqwest::Url::parse(raw).is_ok_and(|u|["https","http"].contains(&u.scheme())&&u.username().is_empty()&&u.password().is_none())}
pub fn extract_sources(value:&Value,query:&str)->Vec<(WebSource,String)>{
 fn walk(v:&Value,query:&str,out:&mut Vec<(WebSource,String)>){
  if out.len()>=20{return;}
  if let Some(o)=v.as_object(){
   let url=o.get("url").or_else(||o.get("link")).and_then(Value::as_str);
   if let Some(url)=url.filter(|url|url.len()<=2000&&safe_url(url)){
    if !out.iter().any(|(s,_)|s.url==url){let title=o.get("title").and_then(Value::as_str).unwrap_or(url).chars().take(500).collect();let excerpt=o.get("content").or_else(||o.get("description")).or_else(||o.get("snippet")).or_else(||o.get("summary")).and_then(Value::as_str).unwrap_or("").chars().take(3000).collect();out.push((WebSource{title,url:url.into(),search_query:query.into()},excerpt));}
   }
   for nested in o.values(){walk(nested,query,out);}
  }else if let Some(rows)=v.as_array(){for row in rows{walk(row,query,out);}}
  else if let Some(text)=v.as_str(){if let Ok(nested)=serde_json::from_str::<Value>(text){if nested.is_object()||nested.is_array(){walk(&nested,query,out);}}}
 }
 let mut out=Vec::new();walk(value,query,&mut out);out
}
fn rpc_value(text:&str,id:u64)->Result<Value,AiError>{
 if let Ok(value)=serde_json::from_str::<Value>(text){if value.get("error").is_some(){return Err(error("research","The search service rejected the request."));}if value["id"]==id{return Ok(value["result"].clone());}}
 for event in text.split("\n\n"){
  let data=event.lines().filter_map(|l|l.strip_prefix("data:").map(str::trim)).collect::<Vec<_>>().join("\n");
  if let Ok(value)=serde_json::from_str::<Value>(&data){if value["id"]==id{if value.get("error").is_some(){return Err(error("research","The search service rejected the request."));}return Ok(value["result"].clone());}}
 }Err(error("research","The search service returned an unreadable result."))
}
pub async fn search(key:&str,query:&str,id:String)->Result<SearchResult,AiError>{
 validate_query(query)?;
 let client=reqwest::Client::builder().https_only(true).no_proxy().redirect(reqwest::redirect::Policy::none()).timeout(Duration::from_secs(90)).connect_timeout(Duration::from_secs(15)).build().map_err(|_|error("research","Could not create the research connection."))?;
 let endpoint="https://api.z.ai/api/mcp/web_search_prime/mcp";
 let mut session=None;let mut protocol="2025-03-26".to_string();
 for (rpc_id,body) in [
  (1,json!({"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-03-26","capabilities":{},"clientInfo":{"name":"novel-editor","version":"0.1.0"}}})),
  (0,json!({"jsonrpc":"2.0","method":"notifications/initialized"})),
  (2,json!({"jsonrpc":"2.0","id":2,"method":"tools/call","params":{"name":"webSearchPrime","arguments":{"search_query":query}}})),
 ]{
  let mut req=client.post(endpoint).bearer_auth(key).header("accept","application/json, text/event-stream").header("mcp-protocol-version",&protocol).json(&body);
  if let Some(s)=&session{req=req.header("mcp-session-id",s);}
  let mut res=req.send().await.map_err(|_|error("research","Web search could not be reached."))?;
  if !res.status().is_success(){return Err(error(if res.status().as_u16()==401{"authentication"}else{"research"},"Web search is unavailable for this account or query."));}
  if let Some(s)=res.headers().get("mcp-session-id").and_then(|v|v.to_str().ok()).filter(|s|s.len()<=500){session=Some(s.to_string());}
  if rpc_id==0{continue;}
  let mut bytes=Vec::new();while let Some(chunk)=res.chunk().await.map_err(|_|error("research","Web search was interrupted."))?{if bytes.len()+chunk.len()>1_000_000{return Err(error("research","Web search returned too much data."));}bytes.extend_from_slice(&chunk);}
  let value=rpc_value(&String::from_utf8(bytes).map_err(|_|error("research","Invalid web search text."))?.replace("\r\n","\n"),rpc_id)?;
  if rpc_id==1{protocol=value["protocolVersion"].as_str().unwrap_or("2025-03-26").to_string();continue;}
  if value["isError"]==true{return Err(error("research","The search service could not run this query."));}
  let sources=extract_sources(&value,query);let(sources,excerpts)=sources.into_iter().unzip();
  return Ok(SearchResult{id,search_query:query.into(),sources,excerpts,searched_at:crate::domain::now_ms()});
 }Err(error("research","No search result was returned."))
}
