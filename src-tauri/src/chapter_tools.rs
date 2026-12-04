use crate::{domain::RepoError,repo,retrieval,docprofile};
use rusqlite::Connection;
use serde::{Deserialize,Serialize};
use serde_json::{json,Value};
fn bad(s:&str)->RepoError{RepoError::Validation(format!("chapter tools: {s}"))}
#[derive(Clone,Serialize,Deserialize)]
#[serde(tag="kind",rename_all="snake_case",deny_unknown_fields)]
pub enum Tool{Grep{chapter_id:Option<String>,pattern:String,case_sensitive:bool,#[serde(default)] regex:bool,cursor:usize},Read{chapter_id:String,start:usize,max_units:usize}}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Command{pub expected:retrieval::Boundary,pub tool:Tool}
struct Block{scene:crate::domain::Scene,chapter_title:String,id:String,text:String}
fn blocks(conn:&Connection,chapter_id:Option<&str>)->Result<Vec<Block>,RepoError>{
 let mut chapters=repo::list_chapters(conn)?;chapters.retain(|c|!c.deleted&&chapter_id.is_none_or(|id|c.chapter_id==id));chapters.sort_by_key(|c|(c.order_index,c.chapter_id.clone()));
 if chapter_id.is_some()&&chapters.is_empty(){return Err(bad("chapter is unavailable"));}
 let scenes=repo::list_scenes(conn)?;let mut out=Vec::new();
 for chapter in chapters{let mut selected=scenes.iter().filter(|s|!s.deleted&&s.chapter_id==chapter.chapter_id&&s.revision>0).collect::<Vec<_>>();selected.sort_by_key(|s|(s.order_index,s.scene_id.clone()));
  for scene in selected{let snap=repo::get_snapshot(conn,&scene.scene_id,scene.revision)?;if scene.content_hash.as_ref()!=Some(&snap.content_hash){return Err(bad("source changed"));}
   for(id,text)in docprofile::validate_and_project(&snap.head_json)?.2{out.push(Block{scene:scene.clone(),chapter_title:chapter.title.clone(),id,text});}
  }
 }Ok(out)
}
fn segment(project:&str,b:&Block,a:usize,z:usize)->Result<Value,RepoError>{
 let span=retrieval::span(&b.text,a,z)?;let mut anchor=span.as_object().unwrap().clone();
 for(k,v)in [("anchor_id",json!(format!("chapter:{}:{}:{a}:{z}",b.scene.scene_id,b.id))),("project_id",json!(project)),("scene_id",json!(b.scene.scene_id)),("scene_revision",json!(b.scene.revision)),("start_block_id",json!(b.id)),("end_block_id",json!(b.id)),("source_content_hash",json!(b.scene.content_hash)),("resolution_status",json!("exact"))]{anchor.insert(k.into(),v);}
 Ok(json!({"role":"context","text":span["exact_quote"],"source":{"contract_version":1,"kind":"manuscript","precision":"passage","project_id":project,"anchor":anchor}}))
}
fn passage(b:&Block,id:String,segments:Vec<Value>,complete:bool)->Value{let units=segments.iter().map(|s|s["text"].as_str().unwrap().encode_utf16().count()).sum::<usize>();json!({"candidate_id":id,"kind":"manuscript","source_id":b.scene.scene_id,"title":format!("{} / {}",b.chapter_title,b.scene.title),"currentness":"current","segments":segments,"complete_source":complete,"units":units})}
pub fn catalogue(conn:&Connection)->Result<Value,RepoError>{
 let mut chapters=repo::list_chapters(conn)?;chapters.retain(|c|!c.deleted);chapters.sort_by_key(|c|c.order_index);let scenes=repo::list_scenes(conn)?;let summaries=repo::list_summaries(conn)?;let w=crate::workspace::load(conn)?.document;
 let entries=chapters.iter().take(300).map(|c|{
  let ss=scenes.iter().filter(|s|!s.deleted&&s.chapter_id==c.chapter_id).map(|s|{let summary=summaries.iter().filter(|v|v.scene_id==s.scene_id&&!v.stale&&v.input_revision==s.revision).max_by_key(|v|v.created_at);json!({"scene_id":s.scene_id,"title":s.title,"summary":summary.map(|v|v.summary.chars().take(300).collect::<String>())})}).collect::<Vec<_>>();
  let syn=w["chapter_summaries"].as_array().into_iter().flatten().filter(|v|v["chapter_id"]==c.chapter_id).max_by_key(|v|v["created_at"].as_i64().unwrap_or(0));
  json!({"chapter_id":c.chapter_id,"title":c.title,"scenes":ss,"synopsis":syn.and_then(|s|s["synopsis"].as_str()).map(|s|s.chars().take(1500).collect::<String>()),"synopsis_is_navigation_only":true})
 }).collect::<Vec<_>>();Ok(json!({"chapters":entries,"total_chapters":chapters.len(),"catalogue_complete":chapters.len()<=300}))
}
pub fn run(conn:&Connection,t:&Tool)->Result<Value,RepoError>{
 let chapter_id=match t{Tool::Grep{chapter_id,..}=>chapter_id.as_deref(),Tool::Read{chapter_id,..}=>Some(chapter_id.as_str())};
 if chapter_id.is_some_and(|s|s.is_empty()||s.len()>200){return Err(bad("invalid chapter ID"));}
 let rows=blocks(conn,chapter_id)?;let project=repo::get_project(conn)?.project_id;let mut passages=Vec::new();
 match t{
  Tool::Grep{pattern,case_sensitive,regex,cursor,..}=>{
   if pattern.trim().is_empty()||pattern.encode_utf16().count()>500||pattern.contains('\0'){return Err(bad("literal search pattern is required"));}
   let compiled=if *regex{Some(regex::RegexBuilder::new(pattern).case_insensitive(!case_sensitive).size_limit(1_000_000).dfa_size_limit(1_000_000).build().map_err(|_|bad("invalid or unsupported regex; use Rust regex syntax without lookaround or backreferences"))?)}else{None};
   let needle=if *case_sensitive{pattern.clone()}else{pattern.to_lowercase()};let mut total=0;
   let mut scans=0usize;
   for b in &rows{let mut folded=String::new();let mut starts=Vec::new();let mut ends=Vec::new();let mut pos=0;
    if let Some(re)=&compiled{
     let mut byte=0;let mut units=0;
     for m in re.find_iter(&b.text){scans+=1;if scans>1_000_000{return Err(bad("regex produced too many matches; narrow the pattern"));}if m.is_empty(){continue;}
      units+=b.text[byte..m.start()].encode_utf16().count();let a=units;units+=m.as_str().encode_utf16().count();let z=units;byte=m.end();
      let index=total;total+=1;if index<*cursor||index>=cursor.saturating_add(40){continue;}
      passages.push(passage(b,format!("chapter-grep:{}:{}:{a}:{z}",b.scene.scene_id,b.id),vec![segment(&project,b,a,z)?],false));
     }continue;
    }
    for ch in b.text.chars(){let value=if *case_sensitive{ch.to_string()}else{ch.to_lowercase().collect()};for _ in 0..value.len(){starts.push(pos);ends.push(pos+ch.len_utf16());}folded.push_str(&value);pos+=ch.len_utf16();}
    for(at,_)in folded.match_indices(&needle){let index=total;total+=1;if index<*cursor||index>=cursor.saturating_add(40){continue;}let a=starts[at];let z=ends[at+needle.len()-1];passages.push(passage(b,format!("chapter-grep:{}:{}:{a}:{z}",b.scene.scene_id,b.id),vec![segment(&project,b,a,z)?],false));}
   }
   let next=if cursor+passages.len()<total{Some(cursor+passages.len())}else{None};let scanned=repo::list_chapters(conn)?.iter().filter(|c|!c.deleted&&chapter_id.is_none_or(|id|c.chapter_id==id)).count();
   Ok(json!({"request":t,"passages":passages,"total":total,"next":next,"scanned_chapters":scanned,"complete":next.is_none()}))
  },
  Tool::Read{chapter_id,start,max_units}=>{
   if !(1..=24000).contains(max_units){return Err(bad("invalid page size"));}let total=rows.iter().map(|b|b.text.encode_utf16().count()+2).sum::<usize>();if *start>total{return Err(bad("page past chapter end"));}
   let mut end=total.min(start.saturating_add(*max_units));let mut pos=0;
   for b in &rows{let len=b.text.encode_utf16().count();let mut a=retrieval::floor_boundary(&b.text,start.saturating_sub(pos).min(len));let mut z=len.min(end.saturating_sub(pos));if retrieval::floor_boundary(&b.text,z)!=z{z-=1;end-=1;}
    let complete=a==0&&z==len;let mut segments=Vec::new();while a<z{let next=retrieval::floor_boundary(&b.text,z.min(a+4000));segments.push(segment(&project,b,a,next)?);a=next;}
    if !segments.is_empty(){let id=format!("chapter-read:{chapter_id}:{start}:{}",b.scene.scene_id);if let Some(last)=passages.last_mut().filter(|p:&&mut Value|p["candidate_id"]==id){last["segments"].as_array_mut().unwrap().extend(segments);last["complete_source"]=json!(last["complete_source"]==true&&complete);last["units"]=json!(last["segments"].as_array().unwrap().iter().map(|s|s["text"].as_str().unwrap().encode_utf16().count()).sum::<usize>());}else{passages.push(passage(b,id,segments,complete));}}
    pos+=len+2;
   }
   // Mark a scene complete only when every nonempty block was covered.
   for p in &mut passages{let sid=p["source_id"].as_str().unwrap();let all=rows.iter().filter(|b|b.scene.scene_id==sid&& !b.text.is_empty()).all(|b|{let spans=p["segments"].as_array().unwrap().iter().filter(|s|s["source"]["anchor"]["start_block_id"]==b.id).collect::<Vec<_>>();spans.first().is_some_and(|s|s["source"]["anchor"]["start_utf16"]==0)&&spans.last().is_some_and(|s|s["source"]["anchor"]["end_utf16"]==b.text.encode_utf16().count())});p["complete_source"]=json!(all);}
   Ok(json!({"request":t,"passages":passages,"total":total,"next":if end<total{Some(end)}else{None},"scanned_chapters":1,"complete":end==total}))
  }
 }
}
