//! P08: author-triggered chapter boundaries and project-local durable undo.
//! All transforms are derived from committed scene JSON under one transaction.
//! This API is not a model tool and accepts no replacement manuscript documents.
use crate::{domain::{Chapter,Scene,RepoError},repo};
use rusqlite::{Connection,OptionalExtension,params};
use serde::{Serialize,Deserialize};
use serde_json::{Value,json};
use std::collections::HashSet;

const LIMIT:i64=500;
#[derive(Debug,Clone,Serialize,Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Request {
    pub operation_id:String,pub scene_id:String,pub expected_revision:i64,
    pub expected_structure_revision:i64,pub heading_block_id:String,pub expected_title:String,
    pub new_chapter_id:String,pub new_scene_id:String,pub empty_block_id:String,pub job:repo::JobSpec,
}
#[derive(Debug,Clone,Deserialize)]
#[serde(deny_unknown_fields)]
pub struct UndoRequest {pub operation_id:String,pub expected_structure_revision:i64,pub job:repo::JobSpec}
#[derive(Debug,Clone,Serialize,Deserialize,PartialEq,Eq)]
#[serde(rename_all="snake_case")]
pub enum Mode {Retitle,MoveScene,SplitScene}
#[derive(Debug,Clone,Serialize,Deserialize)]
pub struct Outcome {
    pub operation_id:String,pub mode:Mode,pub active_scene_id:String,pub source_revision:i64,
    pub structure_revision:i64,pub focus_block_id:String,pub reconciled:bool,
}
#[derive(Debug,Clone,Serialize,Deserialize)]
pub struct Placement {pub scene_id:String,pub chapter_id:String,pub title:String,pub order_index:i64}
#[derive(Debug,Clone,Serialize,Deserialize)]
pub struct Layout {pub chapters:Vec<Chapter>,pub scenes:Vec<Placement>}
#[derive(Debug,Clone,Serialize,Deserialize)]
pub struct Revision {pub scene_id:String,pub revision:i64,pub content_hash:Option<String>}
#[derive(Debug,Clone,Serialize,Deserialize)]
pub struct Receipt {
    pub version:u8,pub project_id:String,pub operation_id:String,pub state:String,
    pub created_at:i64,pub undone_at:Option<i64>,pub undone_structure_revision:Option<i64>,
    pub request:Request,pub mode:Mode,pub chapter_id:String,pub active_scene_id:String,
    pub before:Layout,pub after:Layout,pub affected_after:Vec<Revision>,
    pub applied_structure_revision:i64,pub source_before_revision:i64,pub source_before_hash:String,
    pub source_after_revision:i64,pub focus_block_id:String,pub undo_source_revision:Option<i64>,
}
#[derive(Debug,Clone,Serialize)]
pub struct Summary {
    pub operation_id:String,pub title:String,pub mode:Mode,pub state:String,pub created_at:i64,
    pub source_scene_id:String,pub source_before_revision:i64,pub source_before_hash:String,
    pub heading_block_id:String,pub chapter_id:String,pub active_scene_id:String,
    pub applied_structure_revision:i64,pub can_undo:bool,pub undo_blocked_reason:Option<String>,
}
fn bad(s:&str)->RepoError{RepoError::Validation(format!("chapter boundary: {s}"))}
fn conflict(s:&str)->RepoError{RepoError::Conflict(s.into())}
fn json_text<T:Serialize>(v:&T)->Result<String,RepoError>{serde_json::to_string(v).map_err(|e|RepoError::Storage(e.to_string()))}
fn id(s:&str)->bool{!s.is_empty()&&s.encode_utf16().count()<=200&&!s.chars().any(|c|c<' ')}
fn valid_job(j:&repo::JobSpec)->bool{[&j.job_id,&j.task,&j.provider_id,&j.prompt_version,&j.schema_version].into_iter().all(|s|id(s))}
fn validate(r:&Request)->Result<(),RepoError>{
    if ![&r.operation_id,&r.scene_id,&r.heading_block_id,&r.new_chapter_id,&r.new_scene_id,&r.empty_block_id].into_iter().all(|x|id(x))
      ||r.expected_revision<1||r.expected_structure_revision<1||r.expected_title.is_empty()||r.expected_title.encode_utf16().count()>300||!valid_job(&r.job){return Err(bad("invalid request"));}
    let ids=[&r.operation_id,&r.new_chapter_id,&r.new_scene_id,&r.empty_block_id];
    if ids.into_iter().collect::<HashSet<_>>().len()!=4{return Err(bad("new identities must be distinct"));}Ok(())
}
fn recognized(text:&str)->bool{
    let lower=text.to_lowercase();if lower=="prologue"||lower=="epilogue"{return true;}
    let Some(rest)=lower.strip_prefix("chapter")else{return false;};
    if !rest.chars().next().is_some_and(char::is_whitespace){return false;}
    let token:String=rest.trim_start().chars().take_while(|c|c.is_ascii_alphanumeric()||*c=='_').collect();
    !token.is_empty()&&(token.chars().all(|c|c.is_ascii_digit())||token.chars().all(|c|"ivxlcdm".contains(c))||["one","two","three","four","five","six","seven","eight","nine","ten"].contains(&token.as_str()))
}
fn heading_title(block:&Value,text:&str)->Option<String>{
    if text.chars().any(|c|c<' '){return None;}
    let text=text.trim();if text.is_empty()||text.encode_utf16().count()>300{return None;}
    if block["type"]=="heading"&&block["attrs"]["level"]==1||recognized(text){Some(text.into())}else{None}
}
fn layout(chapters:&[Chapter],scenes:&[Scene])->Result<Layout,RepoError>{
    let mut cs:Vec<_>=chapters.iter().filter(|c|!c.deleted).cloned().collect();cs.sort_by(|a,b|a.chapter_id.cmp(&b.chapter_id));
    let ids:HashSet<_>=cs.iter().map(|c|c.chapter_id.as_str()).collect();
    let mut ss=Vec::new();for s in scenes.iter().filter(|s|!s.deleted){if !ids.contains(s.chapter_id.as_str()){return Err(bad("live scene has no live chapter"));}ss.push(Placement{scene_id:s.scene_id.clone(),chapter_id:s.chapter_id.clone(),title:s.title.clone(),order_index:s.order_index});}
    ss.sort_by(|a,b|a.scene_id.cmp(&b.scene_id));Ok(Layout{chapters:cs,scenes:ss})
}
fn load(conn:&Connection,id:&str)->Result<Option<Receipt>,RepoError>{
    let raw:Option<String>=conn.query_row("SELECT record_json FROM chapter_operation WHERE operation_id=?1",[id],|r|r.get(0)).optional()?;
    raw.map(|v|serde_json::from_str(&v).map_err(|_|bad("invalid structural receipt"))).transpose()
}
fn reason_state(p:&crate::domain::Project,current:&Layout,scenes:&[Scene],r:&Receipt)->Result<Option<String>,RepoError>{if p.project_id!=r.project_id{return Ok(Some("This boundary belongs to another book.".into()));}
    if r.state!="applied"{return Ok(Some("This boundary has already been undone.".into()));}
    if p.structure_revision!=r.applied_structure_revision{return Ok(Some("The book structure changed after this operation. No newer structure will be overwritten.".into()));}
    if json_text(current)?!=json_text(&r.after)?{return Ok(Some("Chapter or scene titles, membership, or order changed after this operation.".into()));}
    for expected in &r.affected_after {let actual=scenes.iter().find(|s|!s.deleted&&s.scene_id==expected.scene_id);
      if !actual.is_some_and(|s|s.revision==expected.revision&&s.content_hash==expected.content_hash){return Ok(Some("An affected scene has newer writing. The original snapshot remains available; newer text will not be overwritten.".into()));}}
    Ok(None)
}
fn reason(conn:&Connection,r:&Receipt)->Result<Option<String>,RepoError>{
    let p=repo::get_project(conn)?;let scenes=repo::list_scenes(conn)?;let l=layout(&repo::list_chapters(conn)?,&scenes)?;
    reason_state(&p,&l,&scenes,r)
}
/// Retire only this scene's supports. A claim with independent current support
/// must remain current even when it was first recorded in the removed tail.
fn retire_tail(conn:&Connection,id:&str,now:i64)->Result<(),RepoError>{
    conn.execute("UPDATE fact_support SET stale=1 WHERE scene_id=?1",[id])?;
    conn.execute("UPDATE derived_fact SET stale=CASE WHEN EXISTS(SELECT 1 FROM fact_support s WHERE s.fact_id=derived_fact.fact_id AND s.stale=0) THEN 0 ELSE 1 END WHERE fact_id IN(SELECT fact_id FROM fact_support WHERE scene_id=?1)",[id])?;
    conn.execute("UPDATE scene_summary SET stale=1 WHERE scene_id=?1",[id])?;
    conn.execute("UPDATE derived_entity SET stale=1 WHERE json_extract(first_seen_anchor,'$.scene_id')=?1",[id])?;
    conn.execute("UPDATE analysis_job SET state='obsolete',attempt_token=NULL,updated_at=?2 WHERE scene_id=?1 AND state IN('queued','running')",params![id,now])?;
    Ok(())
}
fn outcome(r:&Receipt,reconciled:bool)->Outcome {Outcome{operation_id:r.operation_id.clone(),mode:r.mode.clone(),active_scene_id:r.active_scene_id.clone(),source_revision:r.source_after_revision,structure_revision:r.applied_structure_revision,focus_block_id:r.focus_block_id.clone(),reconciled}}
fn apply_layout(conn:&Connection,l:&Layout)->Result<(),RepoError>{
    // No-op metadata updates would still fire source/structure triggers. Only
    // update actual changes so P05 roots remain meaningful.
    for c in &l.chapters{conn.execute("UPDATE chapter SET title=?2,order_index=?3 WHERE chapter_id=?1 AND (title<>?2 OR order_index<>?3)",params![c.chapter_id,c.title,c.order_index])?;}
    for s in &l.scenes{conn.execute("UPDATE scene SET chapter_id=?2,title=?3,order_index=?4 WHERE scene_id=?1 AND (chapter_id<>?2 OR title<>?3 OR order_index<>?4)",params![s.scene_id,s.chapter_id,s.title,s.order_index])?;}Ok(())
}
fn unique_blocks(conn:&Connection)->Result<(),RepoError>{
    let mut seen=HashSet::new();for s in repo::list_scenes(conn)?.into_iter().filter(|s|!s.deleted){if let Some(head)=s.head_json{let(_,_,blocks)=crate::docprofile::validate_and_project(&head)?;for(id,_)in blocks{if !seen.insert(id){return Err(bad("duplicate live block identity; source was not changed"));}}}}Ok(())
}
fn retire_order_jobs(conn:&Connection,revision:i64)->Result<(),RepoError>{
    conn.execute("UPDATE analysis_job SET state='obsolete',attempt_token=NULL,updated_at=?2 WHERE order_sensitive=1 AND input_structure_revision<>?1 AND state IN ('queued','running')",params![revision,crate::domain::now_ms()])?;Ok(())
}

/// Atomic, replay-safe forward command. A replay can reconcile a lost ack only
/// while the original committed result has not itself changed.
pub fn start(conn:&Connection,r:Request)->Result<Outcome,RepoError>{
    validate(&r)?;let tx=conn.unchecked_transaction()?;
    if let Some(old)=load(&tx,&r.operation_id)?{
      let mut a=serde_json::to_value(&old.request).map_err(|_|bad("receipt encoding"))?;let mut b=serde_json::to_value(&r).map_err(|_|bad("request encoding"))?;
      a.as_object_mut().ok_or_else(||bad("receipt"))?.remove("job");b.as_object_mut().ok_or_else(||bad("request"))?.remove("job");
      if a!=b{return Err(conflict("reused chapter operation identity"));}if let Some(why)=reason(&tx,&old)?{return Err(conflict(&why));}return Ok(outcome(&old,true));
    }
    if tx.query_row::<i64,_,_>("SELECT COUNT(*) FROM chapter_operation",[],|r|r.get(0))?>=LIMIT{return Err(conflict("chapter boundary history is full; no receipt was discarded"));}
    let project=repo::get_project(&tx)?;if project.structure_revision!=r.expected_structure_revision{return Err(RepoError::StaleStructure{stored:project.structure_revision,expected:r.expected_structure_revision});}
    let chapters=repo::list_chapters(&tx)?;let scenes=repo::list_scenes(&tx)?;
    let source=scenes.iter().find(|s|!s.deleted&&s.scene_id==r.scene_id).ok_or_else(||bad("source is missing"))?;
    if source.revision!=r.expected_revision{return Err(RepoError::StaleWrite{stored:source.revision,expected:r.expected_revision});}
    let chapter=chapters.iter().find(|c|!c.deleted&&c.chapter_id==source.chapter_id&&c.project_id==project.project_id).ok_or_else(||bad("source chapter is missing"))?;
    let head=source.head_json.as_ref().ok_or_else(||bad("save source first"))?;
    let (canonical,_,blocks)=crate::docprofile::validate_and_project(head)?;
    if blocks.is_empty(){return Err(bad("empty source"));}
    let original=repo::get_snapshot(&tx,&source.scene_id,source.revision)?;
    if original.head_json!=*head||Some(&original.content_hash)!=source.content_hash.as_ref(){return Err(bad("source snapshot is inconsistent"));}
    let mut all_ids:HashSet<String>=chapters.iter().map(|c|c.chapter_id.clone()).chain(scenes.iter().map(|s|s.scene_id.clone())).collect();
    for scene in scenes.iter().filter(|s|!s.deleted){if let Some(head)=&scene.head_json {let(_,_,bs)=crate::docprofile::validate_and_project(head)?;for(id,_)in bs{all_ids.insert(id);}}}
    if [&r.new_chapter_id,&r.new_scene_id,&r.empty_block_id].into_iter().any(|s|all_ids.contains(s)){return Err(bad("new identity already exists"));}
    let mut doc:Value=serde_json::from_str(&canonical).map_err(|_|bad("document JSON"))?;
    let nodes=doc["content"].as_array().ok_or_else(||bad("document blocks"))?.clone();
    let index=blocks.iter().position(|(id,_)|id==&r.heading_block_id).ok_or_else(||bad("heading no longer exists"))?;
    let title=heading_title(&nodes[index],&blocks[index].1).ok_or_else(||bad("choose a complete chapter line or single-line H1"))?;
    if title!=r.expected_title{return Err(bad("chapter title changed; preview again"));}
    let mut siblings:Vec<_>=scenes.iter().filter(|s|!s.deleted&&s.chapter_id==source.chapter_id).collect();siblings.sort_by_key(|s|s.order_index);
    if siblings.iter().map(|s|s.order_index).collect::<HashSet<_>>().len()!=siblings.len()||chapters.iter().filter(|c|!c.deleted).map(|c|c.order_index).collect::<HashSet<_>>().len()!=chapters.iter().filter(|c|!c.deleted).count(){return Err(bad("ambiguous structure order"));}
    let source_index=siblings.iter().position(|s|s.scene_id==source.scene_id).ok_or_else(||bad("source membership"))?;
    let mode=if index>0{Mode::SplitScene}else if source_index>0{Mode::MoveScene}else{Mode::Retitle};
    unique_blocks(&tx)?;
    let before=layout(&chapters,&scenes)?;let mut after=before.clone();
    let mut suffix=nodes[index+1..].to_vec();if suffix.is_empty(){suffix.push(json!({"type":"paragraph","attrs":{"id":r.empty_block_id}}));}
    let focus=suffix[0]["attrs"]["id"].as_str().ok_or_else(||bad("body identity"))?.to_string();
    let mut remainder=doc.clone();remainder["content"]=json!(suffix);
    doc["content"]=if mode==Mode::SplitScene{json!(&nodes[..index])}else{remainder["content"].clone()};
    let chapter_id=if mode==Mode::Retitle{source.chapter_id.clone()}else{r.new_chapter_id.clone()};
    let active=if mode==Mode::SplitScene{r.new_scene_id.clone()}else{source.scene_id.clone()};
    if mode==Mode::Retitle{
      after.chapters.iter_mut().find(|c|c.chapter_id==chapter.chapter_id).ok_or_else(||bad("chapter"))?.title=title.clone();
    }else{
      after.chapters.sort_by_key(|c|c.order_index);
      let ci=after.chapters.iter().position(|c|c.chapter_id==chapter.chapter_id).ok_or_else(||bad("chapter position"))?;
      after.chapters.insert(ci+1,Chapter{chapter_id:chapter_id.clone(),project_id:project.project_id.clone(),title:title.clone(),order_index:0,deleted:false});
      for(i,c)in after.chapters.iter_mut().enumerate(){c.order_index=i as i64;}
      if mode==Mode::SplitScene{after.scenes.push(Placement{scene_id:active.clone(),chapter_id:chapter_id.clone(),title:"Scene 1".into(),order_index:0});}
      else {let s=after.scenes.iter_mut().find(|s|s.scene_id==source.scene_id).ok_or_else(||bad("source position"))?;s.chapter_id=chapter_id.clone();s.order_index=0;}
      for(i,s)in siblings[source_index+1..].iter().enumerate(){let p=after.scenes.iter_mut().find(|p|p.scene_id==s.scene_id).ok_or_else(||bad("following scene"))?;p.chapter_id=chapter_id.clone();p.order_index=i as i64+1;}
      let mut old:Vec<_>=after.scenes.iter_mut().filter(|s|s.chapter_id==source.chapter_id).collect();old.sort_by_key(|s|s.order_index);for(i,p)in old.into_iter().enumerate(){p.order_index=i as i64;}
    }
    after.chapters.sort_by(|a,b|a.chapter_id.cmp(&b.chapter_id));after.scenes.sort_by(|a,b|a.scene_id.cmp(&b.scene_id));
    let now=crate::domain::now_ms();let structure=repo::bump_structure_tx(&tx,now)?;
    if mode!=Mode::Retitle{tx.execute("INSERT INTO chapter(chapter_id,project_id,title,order_index,deleted) VALUES(?1,?2,?3,?4,0)",params![chapter_id,project.project_id,title,chapter.order_index+1])?;}
    if mode==Mode::SplitScene{tx.execute("INSERT INTO scene(scene_id,chapter_id,title,order_index,revision,updated_at) VALUES(?1,?2,'Scene 1',0,0,?3)",params![active,chapter_id,now])?;}
    apply_layout(&tx,&after)?;
    let (source_json,source_text,_)=crate::docprofile::validate_and_project(&json_text(&doc)?)?;
    let(source_revision,_,_)=repo::commit_head_tx(&tx,&source.scene_id,source.revision,&source_json,&source_text,&r.job)?;
    failpoint("after_source")?;
    if mode==Mode::SplitScene{let(tail_json,tail_text,_)=crate::docprofile::validate_and_project(&json_text(&remainder)?)?;let mut job=r.job.clone();job.job_id.push_str("-chapter-tail");repo::commit_head_tx(&tx,&active,0,&tail_json,&tail_text,&job)?;}
    failpoint("after_tail")?;retire_order_jobs(&tx,structure)?;
    let mut affected=vec![source.scene_id.clone()];if mode==Mode::SplitScene{affected.push(active.clone());}affected.extend(siblings[source_index+1..].iter().map(|s|s.scene_id.clone()));
    let updated=repo::list_scenes(&tx)?;
    let affected_after=affected.iter().map(|id|updated.iter().find(|s|&s.scene_id==id).map(|s|Revision{scene_id:id.clone(),revision:s.revision,content_hash:s.content_hash.clone()}).ok_or_else(||bad("affected scene"))).collect::<Result<Vec<_>,_>>()?;
    let receipt=Receipt{version:1,project_id:project.project_id,operation_id:r.operation_id.clone(),state:"applied".into(),created_at:now,undone_at:None,undone_structure_revision:None,
      request:r,mode,chapter_id,active_scene_id:active,before,after,affected_after,applied_structure_revision:structure,source_before_revision:source.revision,source_before_hash:original.content_hash,source_after_revision:source_revision,focus_block_id:focus,undo_source_revision:None};
    tx.execute("INSERT INTO chapter_operation(operation_id,project_id,source_scene_id,created_at,record_json) VALUES(?1,?2,?3,?4,?5)",params![receipt.operation_id,receipt.project_id,receipt.request.scene_id,now,json_text(&receipt)?])?;
    unique_blocks(&tx)?;failpoint("before_commit")?;tx.commit()?;Ok(outcome(&receipt,false))
}

pub fn undo(conn:&Connection,r:UndoRequest)->Result<Outcome,RepoError>{
    if !id(&r.operation_id)||r.expected_structure_revision<1||!valid_job(&r.job){return Err(bad("invalid undo request"));}
    let tx=conn.unchecked_transaction()?;let mut receipt=load(&tx,&r.operation_id)?.ok_or_else(||bad("chapter operation is unavailable"))?;
    let p=repo::get_project(&tx)?;
    if receipt.state=="undone"{
      let scenes=repo::list_scenes(&tx)?;let source=scenes.iter().find(|s|!s.deleted&&s.scene_id==receipt.request.scene_id).ok_or_else(||bad("source unavailable"))?;
      if Some(p.structure_revision)!=receipt.undone_structure_revision||Some(source.revision)!=receipt.undo_source_revision||source.content_hash.as_deref()!=Some(receipt.source_before_hash.as_str()){return Err(conflict("the already-undone boundary has newer changes"));}
      return Ok(Outcome{operation_id:r.operation_id,mode:receipt.mode,active_scene_id:source.scene_id.clone(),source_revision:source.revision,structure_revision:p.structure_revision,focus_block_id:receipt.request.heading_block_id,reconciled:true});
    }
    if p.structure_revision!=r.expected_structure_revision{return Err(RepoError::StaleStructure{stored:p.structure_revision,expected:r.expected_structure_revision});}
    if let Some(why)=reason(&tx,&receipt)?{return Err(conflict(&why));}
    let original=repo::get_snapshot(&tx,&receipt.request.scene_id,receipt.source_before_revision)?;
    if original.content_hash!=receipt.source_before_hash{return Err(bad("original snapshot mismatch"));}
    let now=crate::domain::now_ms();
    if receipt.mode==Mode::SplitScene{retire_tail(&tx,&receipt.active_scene_id,now)?;tx.execute("UPDATE scene SET deleted=1 WHERE scene_id=?1",[&receipt.active_scene_id])?;tx.execute("DELETE FROM scene_fts WHERE scene_id=?1",[&receipt.active_scene_id])?;}
    if receipt.mode!=Mode::Retitle{tx.execute("UPDATE chapter SET deleted=1 WHERE chapter_id=?1",[&receipt.chapter_id])?;}
    apply_layout(&tx,&receipt.before)?;let structure=repo::bump_structure_tx(&tx,now)?;
    let (revision,_,_)=repo::commit_head_tx(&tx,&receipt.request.scene_id,receipt.source_after_revision,&original.head_json,&original.plain_text,&r.job)?;
    failpoint("undo_after_source")?;retire_order_jobs(&tx,structure)?;
    receipt.state="undone".into();receipt.undone_at=Some(now);receipt.undone_structure_revision=Some(structure);receipt.undo_source_revision=Some(revision);
    tx.execute("UPDATE chapter_operation SET record_json=?2 WHERE operation_id=?1",params![receipt.operation_id,json_text(&receipt)?])?;unique_blocks(&tx)?;failpoint("undo_before_commit")?;tx.commit()?;
    Ok(Outcome{operation_id:receipt.operation_id,mode:receipt.mode,active_scene_id:receipt.request.scene_id,source_revision:revision,structure_revision:structure,focus_block_id:receipt.request.heading_block_id,reconciled:false})
}
pub fn list(conn:&Connection)->Result<Vec<Summary>,RepoError>{
    let mut stmt=conn.prepare("SELECT record_json FROM chapter_operation ORDER BY created_at DESC,operation_id DESC LIMIT 501")?;
    let rows=stmt.query_map([],|r|r.get::<_,String>(0))?.collect::<Result<Vec<_>,_>>()?;
    if rows.len()>LIMIT as usize{return Err(bad("structural receipt capacity exceeded"));}
    let project=repo::get_project(conn)?;let scenes=repo::list_scenes(conn)?;let current=layout(&repo::list_chapters(conn)?,&scenes)?;
    rows.into_iter().map(|raw|{let r:Receipt=serde_json::from_str(&raw).map_err(|_|bad("invalid structural receipt"))?;let why=reason_state(&project,&current,&scenes,&r)?;
      Ok(Summary{operation_id:r.operation_id,title:r.request.expected_title,mode:r.mode,state:r.state,created_at:r.created_at,source_scene_id:r.request.scene_id,source_before_revision:r.source_before_revision,source_before_hash:r.source_before_hash,heading_block_id:r.request.heading_block_id,chapter_id:r.chapter_id,active_scene_id:r.active_scene_id,applied_structure_revision:r.applied_structure_revision,can_undo:why.is_none(),undo_blocked_reason:why})}).collect()
}
// Thread-local debug failpoints cannot interfere with unrelated parallel tests.
#[cfg(debug_assertions)]
thread_local!{static FAIL:std::cell::RefCell<Option<String>>=const {std::cell::RefCell::new(None)};}
#[cfg(debug_assertions)]
pub fn arm_failpoint(stage:&str){FAIL.with(|f|*f.borrow_mut()=Some(stage.into()));}
#[cfg(debug_assertions)]
fn failpoint(stage:&str)->Result<(),RepoError>{FAIL.with(|f|{let mut p=f.borrow_mut();if p.as_deref()==Some(stage){*p=None;Err(RepoError::Storage(format!("P08 injected {stage}")))}else{Ok(())}})}
#[cfg(not(debug_assertions))]
fn failpoint(_stage:&str)->Result<(),RepoError>{Ok(())}
