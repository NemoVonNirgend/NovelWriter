//! Typed notebook records only. No prose mutation APIs are exposed here.
use crate::{domain::RepoError, repo};
use rusqlite::Connection;
use serde_json::{json,Value};
use std::collections::HashSet;
#[derive(serde::Deserialize)]
pub struct ReferenceLimits {pub document_units:usize,pub retained_units:usize,pub workspace_bytes:usize}
pub fn reference_limits()->&'static ReferenceLimits {
 static LIMITS:std::sync::OnceLock<ReferenceLimits>=std::sync::OnceLock::new();
 LIMITS.get_or_init(||serde_json::from_str(include_str!("../../shared/reference-limits.json")).expect("bundled reference storage limits"))
}
fn bad(s:&str)->RepoError{RepoError::Validation(format!("documentation: {s}"))}
fn text(v:&Value,max:usize)->Result<&str,RepoError>{v.as_str().filter(|s|s.encode_utf16().count()<=max&&!s.contains('\0')).ok_or_else(||bad("invalid text"))}
fn id(v:&Value)->Result<&str,RepoError>{let s=text(v,200)?;if s.trim().is_empty(){Err(bad("empty ID"))}else{Ok(s)}}
fn rows(v:&Value,max:usize)->Result<&Vec<Value>,RepoError>{v.as_array().filter(|a|a.len()<=max).ok_or_else(||bad("invalid list"))}
fn choice(v:&Value,allowed:&[&str])->Result<(),RepoError>{if v.as_str().is_some_and(|s|allowed.contains(&s)){Ok(())}else{Err(bad("invalid option"))}}
fn keys(v:&Value,allowed:&[&str])->Result<(),RepoError>{let o=v.as_object().ok_or_else(||bad("expected object"))?;if o.keys().any(|k|!allowed.contains(&k.as_str())){Err(bad("unsupported field"))}else{Ok(())}}
fn stamp(v:&Value)->Result<(),RepoError>{if v.as_i64().is_some_and(|n|n>=0){Ok(())}else{Err(bad("invalid timestamp"))}}
pub fn empty()->Value{json!({"references":[],"cards":[],"clarifications":[],"history":[],"completed_sources":[]})}
pub fn validate(w:&Value)->Result<(),RepoError>{
 let Some(d)=w.get("documentation")else{return Ok(())};
 keys(d,&["references","cards","clarifications","history","completed_sources","library","author_edits","suggestions","author_comments","book_snapshots","publication"])?;
 let mut ref_ids=HashSet::new();let mut total=0usize;
 for r in rows(&d["references"],200)?{
  keys(r,&["id","name","text","revision","imported_at","format","conversions","document_id","content_hash"])?;
  if !ref_ids.insert(id(&r["id"])?){return Err(bad("duplicate reference ID"));}
  text(&r["name"],500)?;total+=text(&r["text"],reference_limits().document_units)?.encode_utf16().count();
  if !r["revision"].as_i64().is_some_and(|n|n>=1){return Err(bad("invalid reference revision"));}
  stamp(&r["imported_at"])?;choice(&r["format"],&["text","markdown","docx"])?;
  for c in rows(&r["conversions"],100)?{text(c,2000)?;}
 }
 crate::reference_library::validate(w)?;
 if total>reference_limits().retained_units{return Err(bad("reference library exceeds limit"));}
 let mut ids=HashSet::new();
 for c in rows(&d["cards"],1000)?{
  keys(c,&["id","kind","name","text","certainty","reference_ids","updated_at","source_refs","needs_refresh"])?;
  if !ids.insert(id(&c["id"])?){return Err(bad("duplicate card"));}
  choice(&c["kind"],&["character","place","item","world_rule","note"])?;choice(&c["certainty"],&["tentative","author_intent"])?;
  text(&c["name"],500)?;text(&c["text"],12000)?;stamp(&c["updated_at"])?;if let Some(v)=c.get("needs_refresh"){if !v.is_boolean(){return Err(bad("invalid refresh flag"));}}
  for r in rows(&c["reference_ids"],40)?{if !ref_ids.contains(id(r)?){return Err(bad("unknown reference"));}}
 }
 ids.clear();let mut targets=HashSet::new();
 for c in rows(&d["clarifications"],2000)?{
  keys(c,&["id","target","target_id","value","note","identity_target","separate","message_id","created_at","author_source"])?;
  if !ids.insert(id(&c["id"])?){return Err(bad("duplicate clarification"));}
  choice(&c["target"],&["fact","entity"])?;id(&c["target_id"])?;
  if !targets.insert((c["target"].as_str(),c["target_id"].as_str())){return Err(bad("duplicate clarification target"));}
  if !c["value"].is_null(){text(&c["value"],12000)?;}text(&c["note"],12000)?;
  if !c["identity_target"].is_null(){id(&c["identity_target"])?;}
  if !c["separate"].is_boolean(){return Err(bad("invalid separate flag"));}
  let mid=id(&c["message_id"])?;if !w["messages"].as_array().is_some_and(|ms|ms.iter().any(|m|m["id"]==mid&&m["role"]=="author")){return Err(bad("clarification has no author conversation source"));}
  stamp(&c["created_at"])?;
 }
 ids.clear();for h in rows(&d["history"],200)?{
  keys(h,&["id","at","producer","mode","target","reason","before","after"])?;
  if !ids.insert(id(&h["id"])?){return Err(bad("duplicate history ID"));}
  stamp(&h["at"])?;text(&h["producer"],200)?;text(&h["mode"],40)?;text(&h["target"],300)?;
  for k in ["reason","before","after"]{text(&h[k],2000)?;}
 }
 for s in rows(&d["completed_sources"],2000)?{text(s,2000)?;}
 // Records the author has edited by hand, and what the assistant would have
 // written over them. Both are optional (absent in older books).
 if let Some(list)=d.get("author_edits"){
  let mut seen=HashSet::new();
  for k in rows(list,3000)?{
   let key=text(k,300)?;
   let known=["thread:","scene_note:"].iter().any(|p|key.strip_prefix(p).is_some_and(|rest|!rest.is_empty()&&!rest.starts_with(char::is_whitespace)));
   if !known||!seen.insert(key){return Err(bad("invalid author edit key"));}
  }
 }
 // The author's own comments on the manuscript. They quote the prose; they never change it.
 if let Some(list)=d.get("author_comments"){
  let mut seen=HashSet::new();
  for c in rows(list,2000)?{
   keys(c,&["id","scene_id","block_id","quote","prefix","suffix","text","kind","status","created_at"])?;
   if !seen.insert(id(&c["id"])?){return Err(bad("duplicate comment ID"));}
   id(&c["scene_id"])?;id(&c["block_id"])?;
   if text(&c["quote"],500)?.is_empty(){return Err(bad("comment has no passage"));}
   text(&c["prefix"],100)?;text(&c["suffix"],100)?;text(&c["text"],12000)?;
   choice(&c["kind"],&["comment","fix"])?;choice(&c["status"],&["open","done"])?;stamp(&c["created_at"])?;
  }
 }
 // Front and back matter and export layout; text only, every field required when present.
 if let Some(p)=d.get("publication"){
  keys(p,&["author","subtitle","language","copyright","dedication","epigraph","about_author","also_by","contact","scene_break","theme","page_size","scene_titles","toc_scenes"])?;
  for (k,max) in [("author",500),("subtitle",500),("language",35),("copyright",4000),("dedication",4000),("epigraph",4000),("about_author",12000),("also_by",4000),("contact",1000)]{text(&p[k],max)?;}
  choice(&p["scene_break"],&["asterisks","asterism","diamond","rule","blank"])?;choice(&p["theme"],&["classic","modern","compact"])?;choice(&p["page_size"],&["trade","digest","pocket","a5","letter","a4"])?;
  if !p["scene_titles"].is_boolean()||!p["toc_scenes"].is_boolean(){return Err(bad("invalid publication option"));}
 }
 // Named book snapshots: names and revision numbers only, never prose.
 if let Some(list)=d.get("book_snapshots"){
  let mut seen=HashSet::new();let mut scenes=0usize;
  let count=|v:&Value,max:i64|if v.as_i64().is_some_and(|n|n>=0&&n<=max){Ok(())}else{Err(bad("invalid count"))};
  for b in rows(list,50)?{
   keys(b,&["id","name","created_at","chapters"])?;
   if !seen.insert(id(&b["id"])?){return Err(bad("duplicate snapshot ID"));}
   if text(&b["name"],200)?.trim().is_empty(){return Err(bad("snapshot has no name"));}
   stamp(&b["created_at"])?;
   for c in rows(&b["chapters"],2000)?{
    keys(c,&["chapter_id","title","scenes"])?;id(&c["chapter_id"])?;text(&c["title"],500)?;
    for s in rows(&c["scenes"],5000)?{
     keys(s,&["scene_id","title","revision","content_hash","words"])?;id(&s["scene_id"])?;text(&s["title"],500)?;
     count(&s["revision"],1_000_000_000)?;count(&s["words"],100_000_000)?;
     if !s["content_hash"].is_null()&&!s["content_hash"].as_str().is_some_and(|h|h.len()==64&&h.bytes().all(|x|x.is_ascii_digit()||(b'a'..=b'f').contains(&x))){return Err(bad("invalid snapshot hash"));}
     scenes+=1;if scenes>100_000{return Err(bad("snapshots list too many scenes"));}
    }
   }
  }
 }
 if let Some(list)=d.get("suggestions"){
  ids.clear();
  for g in rows(list,200)?{
   keys(g,&["id","target","at","reason","proposed","value"])?;
   if !ids.insert(id(&g["id"])?){return Err(bad("duplicate suggestion ID"));}
   text(&g["target"],300)?;stamp(&g["at"])?;text(&g["reason"],2000)?;text(&g["proposed"],2000)?;
   if let Some(v)=g.get("value"){text(v,12000)?;}
  }
 }
 Ok(())
}
pub fn validate_sources(conn:&Connection,w:&Value)->Result<(),RepoError>{
 let Some(d)=w.get("documentation")else{return Ok(())};let entities=repo::list_entities(conn)?;let facts=repo::list_facts(conn)?;
 let corrections=rows(&d["clarifications"],2000)?;
 for c in corrections{
  let target=id(&c["target_id"])?;
  if c["target"]=="fact"{
   if !facts.iter().any(|f|f.fact_id==target)||!c["identity_target"].is_null()||c["separate"]!=false{return Err(bad("invalid fact clarification"));}
  }else{
   let e=entities.iter().find(|e|e.entity_id==target).ok_or_else(||bad("unknown entity"))?;
   if let Some(other)=c["identity_target"].as_str(){
    if other==target||c["separate"]==true||!entities.iter().any(|o|o.entity_id==other&&o.kind==e.kind){return Err(bad("invalid identity association"));}
   }
   let mut seen=HashSet::new();let mut next=Some(target);
   while let Some(current)=next{if !seen.insert(current){return Err(bad("cyclic identity association"));}next=corrections.iter().find(|x|x["target"]=="entity"&&x["target_id"]==current).and_then(|x|x["identity_target"].as_str());}
  }
 }
 Ok(())
}
/// Existing source documents are immutable. A revised upload gets a new ID.
pub fn preserve_references(before:&Value,after:&Value)->Result<(),RepoError>{
 crate::reference_library::preserve(before,after)?;
 if let Some(old)=before["documentation"]["references"].as_array(){for r in old{
  if !after["documentation"]["references"].as_array().is_some_and(|next|next.iter().any(|n|n==r)){return Err(bad("reference originals cannot be edited or removed by a notebook update"));}
 }}Ok(())
}
fn prefix(s:&str,limit:usize)->String{let mut n=0; s.chars().take_while(|c|{n+=c.len_utf16();n<=limit}).collect()}
pub fn reference_context(w:&Value)->Vec<Value>{
 let mut result=Vec::new();let mut budget=40000;
 if let Some(refs)=w["documentation"]["references"].as_array(){for r in refs.iter().rev(){
  if !crate::reference_library::is_current(w,r){continue;}
  if budget==0{break;}let original=r["text"].as_str().unwrap_or("");let chunk=prefix(original,16000.min(budget));budget-=chunk.encode_utf16().count();
  result.push(json!({"id":r["id"],"name":r["name"],"revision":r["revision"],"start_utf16":0,"end_utf16":chunk.encode_utf16().count(),"truncated":chunk.len()<original.len(),"text":chunk}));
 }}result
}

#[derive(Clone,serde::Deserialize)]
#[serde(deny_unknown_fields)]
pub struct ReferenceSlice {pub id:String,pub revision:u64,pub start:usize,pub end:usize}
/// Scope authority is IDs/ranges only. Text always comes from the saved library.
pub fn scoped_references(w:&Value,scope:Option<&[ReferenceSlice]>)->Result<Vec<Value>,RepoError>{scoped_reference_budget(w,scope,40000,8)}
pub fn scoped_tool_references(w:&Value,scope:Option<&[ReferenceSlice]>)->Result<Vec<Value>,RepoError>{scoped_reference_budget(w,scope,2_000_000,40)}
fn scoped_reference_budget(w:&Value,scope:Option<&[ReferenceSlice]>,limit:usize,max_sections:usize)->Result<Vec<Value>,RepoError>{
 let Some(scope)=scope else{return Ok(reference_context(w))};
 if scope.is_empty()||scope.len()>max_sections{return Err(bad("invalid reference scope"));}
 let refs=rows(&w["documentation"]["references"],200)?;let mut units=0;let mut out=Vec::new();
 for s in scope{
  let r=refs.iter().find(|r|r["id"]==s.id&&r["revision"].as_u64()==Some(s.revision)&&crate::reference_library::is_current(w,r)).ok_or_else(||bad("unknown reference revision"))?;
  let original=text(&r["text"],reference_limits().document_units)?;
  if s.start>=s.end{return Err(bad("empty reference range"));}
  let mut offset=0;let mut from=None;let mut to=None;
  for (byte,ch) in original.char_indices(){if offset==s.start{from=Some(byte);}if offset==s.end{to=Some(byte);}offset+=ch.len_utf16();}
  if offset==s.start{from=Some(original.len());}if offset==s.end{to=Some(original.len());}
  let (Some(from),Some(to))=(from,to)else{return Err(bad("invalid UTF-16 reference range"))};
  units+=s.end-s.start;if units>limit{return Err(bad("reference scope too large"));}
  out.push(json!({"id":r["id"],"name":r["name"],"revision":r["revision"],"start_utf16":s.start,"end_utf16":s.end,
    "truncated":s.start!=0||s.end!=offset,"text":&original[from..to]}));
 }
 Ok(out)
}
