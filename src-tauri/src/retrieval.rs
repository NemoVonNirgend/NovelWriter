//! P03. Local passage index and immutable reads. No provider access, SQL from
//! callers, prose mutations, source-lifecycle authority, or model inference.
//! Current FTS rows are rebuildable. Migration 10 triggers erase them inside
//! source-changing transactions, including exclusion and permanent deletion.
use crate::{domain::{RepoError, Chapter, Scene}, repo, workspace, reference_library as refs};
use rusqlite::{params,Connection};
use serde::{Deserialize,Serialize};
use serde_json::{json,Value};
use std::collections::{HashMap,HashSet};
const VERSION:i64=1;
const MAX_UNITS:usize=16_000_000;
const MAX_WINDOWS:usize=100_000;
const POOL:usize=120;
fn bad(m:&str)->RepoError{RepoError::Validation(format!("retrieval: {m}"))}
fn stale()->RepoError{RepoError::Conflict("retrieval source context changed; search again".into())}
fn units(s:&str)->usize{s.encode_utf16().count()}
fn id_ok(s:&str)->bool{!s.trim().is_empty()&&units(s)<=200&&!s.contains('\0')}
fn byte_at(s:&str,n:usize)->Option<usize>{let mut u=0;for(b,c)in s.char_indices(){if u==n{return Some(b);}u+=c.len_utf16();}if u==n{Some(s.len())}else{None}}
pub(crate) fn floor_boundary(s:&str,n:usize)->usize{if byte_at(s,n).is_some(){n}else{n.saturating_sub(1)}}
fn slice(s:&str,a:usize,b:usize)->Result<String,RepoError>{let x=byte_at(s,a).ok_or_else(||bad("invalid UTF-16 start"))?;let y=byte_at(s,b).ok_or_else(||bad("invalid UTF-16 end"))?;if x>y{return Err(bad("reversed range"));}Ok(s[x..y].to_owned())}
fn words(s:&str)->HashSet<String>{s.to_lowercase().split(|c:char|!c.is_alphanumeric()).filter(|s|!s.is_empty()).map(str::to_owned).collect()}
pub(crate) fn span(s:&str,a:usize,b:usize)->Result<Value,RepoError>{let p=floor_boundary(s,a.saturating_sub(32));let z=floor_boundary(s,(b+32).min(units(s)));Ok(json!({"start_utf16":a,"end_utf16":b,"exact_quote":slice(s,a,b)?,"prefix":slice(s,p,a)?,"suffix":slice(s,b,z)?}))}
#[derive(Clone,Debug,Serialize,Deserialize,PartialEq)]
#[serde(deny_unknown_fields)]
pub struct Boundary{pub project_id:String,pub structure_revision:i64,pub workspace_revision:i64,pub source_key:String}
#[derive(Clone,Serialize,Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Nomination{pub kind:String,pub source_id:String,pub score:f64,pub reasons:Vec<String>}
#[derive(Clone,Serialize,Deserialize)]
#[serde(deny_unknown_fields)]
pub struct SearchRequest{pub expected:Boundary,pub terms:Vec<String>,pub nominations:Vec<Nomination>,pub limit:usize,pub historical_reference_ids:Vec<String>}
#[derive(Clone,Serialize,Deserialize)]
#[serde(deny_unknown_fields)]
pub struct ReadRequest{pub expected:Boundary,pub candidate_ids:Vec<String>,pub historical_reference_ids:Vec<String>,pub max_units:usize}
#[derive(Clone,Serialize,Deserialize)]
struct Window{key:String,kind:String,source_id:String,revision:i64,content_hash:String,block_id:Option<String>,start_utf16:usize,end_utf16:usize,ordinal:usize,title:String,chapter_id:Option<String>,body:String,currentness:String}
struct Catalog{boundary:Boundary,chapters:Vec<Chapter>,scenes:Vec<Scene>,w:Value}
pub fn boundary(conn:&Connection)->Result<Boundary,RepoError>{Ok(catalog(conn)?.boundary)}
fn catalog(conn:&Connection)->Result<Catalog,RepoError>{
 let p=repo::get_project(conn)?;let mut chapters=repo::list_chapters(conn)?;let mut scenes=repo::list_scenes(conn)?;let env=workspace::load(conn)?;
 chapters.sort_by(|a,b|a.chapter_id.cmp(&b.chapter_id));scenes.sort_by(|a,b|a.scene_id.cmp(&b.scene_id));
 let input=json!([p.project_id,p.structure_revision,env.revision,
  chapters.iter().map(|c|json!([c.chapter_id,c.title,c.order_index,c.deleted])).collect::<Vec<_>>(),
  scenes.iter().map(|s|json!([s.scene_id,s.chapter_id,s.title,s.order_index,s.revision,s.content_hash,s.deleted])).collect::<Vec<_>>(),refs::epoch(&env.document)]);
 Ok(Catalog{boundary:Boundary{project_id:p.project_id,structure_revision:p.structure_revision,workspace_revision:env.revision,source_key:refs::digest(&input.to_string())},chapters,scenes,w:env.document})
}
fn check(c:&Catalog,b:&Boundary)->Result<(),RepoError>{if c.boundary!=*b{return Err(stale());}Ok(())}
fn status(w:&Value,r:&Value)->&'static str{if refs::is_current(w,r){return "current";}let l=refs::library(w);if l["documents"].as_array().is_some_and(|ds|ds.iter().any(|d|d["id"]==*refs::document_id(r)&&d["state"]=="active")){"historical"}else{"excluded"}}
fn reference<'a>(w:&'a Value,id:&str)->Option<&'a Value>{w["documentation"]["references"].as_array()?.iter().find(|r|r["id"]==id)}
fn validate_history(c:&Catalog,ids:&[String])->Result<(),RepoError>{if ids.len()>12||ids.iter().collect::<HashSet<_>>().len()!=ids.len(){return Err(bad("invalid historical scope"));}for id in ids{let r=reference(&c.w,id).ok_or_else(||bad("historical reference unavailable"))?;if status(&c.w,r)!="historical"{return Err(bad("historical reference current/excluded/removed"));}}Ok(())}
fn append(out:&mut Vec<Window>,mut w:Window,text:&str,total:&mut usize)->Result<(),RepoError>{
 let n=units(text);*total+=n;
 if *total>MAX_UNITS{return Err(bad("local index text limit exceeded; no partial index"));}
 // Advance in byte/UTF-16 pairs. Do not repeatedly scan from the beginning of
 // a very large paragraph for every window, which would be quadratic.
 let(mut a,mut start_byte)=(0usize,0usize);
 while a<n{
  let(mut b,mut end_byte)=(a,start_byte);
  for (offset,ch) in text[start_byte..].char_indices(){
   if b+ch.len_utf16()>a+2000{break;}
   b+=ch.len_utf16();end_byte=start_byte+offset+ch.len_utf8();
  }
  w.start_utf16=a;w.end_utf16=b;w.body=text[start_byte..end_byte].to_owned();
  w.key=json!([w.kind,w.source_id,w.revision,w.content_hash,w.block_id,a,b]).to_string();out.push(w.clone());
  if out.len()>MAX_WINDOWS{return Err(bad("local index window limit exceeded; no partial index"));}
  if b==n{break;}
  let target=b.saturating_sub(160);let(mut next,mut next_byte)=(b,end_byte);
  for ch in text[start_byte..end_byte].chars().rev(){
   if next<=target{break;}next-=ch.len_utf16();next_byte-=ch.len_utf8();
  }
  a=next;start_byte=next_byte;
 }Ok(())
}
fn reference_rows(c:&Catalog,history:&[String],only_history:bool)->Result<Vec<Window>,RepoError>{
 let mut out=Vec::new();let mut total=0;let mut ordinal=1_000_000;
 for r in c.w["documentation"]["references"].as_array().into_iter().flatten(){let s=status(&c.w,r);let rid=r["id"].as_str().ok_or_else(||bad("reference ID"))?;
  if (s=="current"&&!only_history)||(s=="historical"&&history.iter().any(|h|h==rid)){
   let text=r["text"].as_str().ok_or_else(||bad("reference text"))?;let rev=r["revision"].as_i64().ok_or_else(||bad("reference revision"))?;
   append(&mut out,Window{key:String::new(),kind:"reference".into(),source_id:rid.into(),revision:rev,content_hash:refs::digest(text),block_id:None,start_utf16:0,end_utf16:0,ordinal,title:format!("{} (v{})",r["name"].as_str().unwrap_or("Reference"),rev),chapter_id:None,body:String::new(),currentness:s.into()},text,&mut total)?;ordinal+=1;
  }
 }Ok(out)
}
fn current_rows(conn:&Connection,c:&Catalog)->Result<Vec<Window>,RepoError>{
 let mut out=Vec::new();let mut total=0;let mut ordinal=0;
 let chapters=c.chapters.iter().filter(|c|!c.deleted).map(|c|(c.chapter_id.as_str(),c)).collect::<HashMap<_,_>>();
 let mut scenes=c.scenes.iter().filter(|s|!s.deleted&&s.revision>0&&s.content_hash.is_some()&&chapters.contains_key(s.chapter_id.as_str())).collect::<Vec<_>>();
 scenes.sort_by_key(|s|(chapters[s.chapter_id.as_str()].order_index,s.order_index,s.scene_id.as_str()));
 for s in scenes{let snap=repo::get_snapshot(conn,&s.scene_id,s.revision)?;if Some(&snap.content_hash)!=s.content_hash.as_ref(){return Err(bad("snapshot/head mismatch"));}
  let(_,_,blocks)=crate::docprofile::validate_and_project(&snap.head_json)?;
  for (id,text) in blocks{append(&mut out,Window{key:String::new(),kind:"manuscript".into(),source_id:s.scene_id.clone(),revision:s.revision,content_hash:snap.content_hash.clone(),block_id:Some(id),start_utf16:0,end_utf16:0,ordinal,title:format!("{} / {}",chapters[s.chapter_id.as_str()].title,s.title),chapter_id:Some(s.chapter_id.clone()),body:String::new(),currentness:"current".into()},&text,&mut total)?;ordinal+=1;}
 }
 let refs=reference_rows(c,&[],false)?;let reference_units=c.w["documentation"]["references"].as_array().into_iter().flatten().filter(|r|refs::is_current(&c.w,r)).map(|r|units(r["text"].as_str().unwrap_or(""))).sum::<usize>();
 if total+reference_units>MAX_UNITS||out.len()+refs.len()>MAX_WINDOWS{return Err(bad("local index limit exceeded; no partial index"));}out.extend(refs);Ok(out)
}
fn ensure_index(conn:&Connection,c:&Catalog)->Result<(),RepoError>{
 let (version,ready):(i64,i64)=conn.query_row("SELECT index_version,ready FROM retrieval_meta WHERE id=1",[],|r|Ok((r.get(0)?,r.get(1)?)))?;
 if version==VERSION&&ready==1{return Ok(());}let rows=current_rows(conn,c)?;
 conn.execute("DELETE FROM source_passage_fts",[])?;
 {let mut insert=conn.prepare("INSERT INTO source_passage_fts(key,kind,source_id,revision,content_hash,block_id,start_utf16,end_utf16,ordinal,chapter_id,title,body) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)")?;
 for r in rows{insert.execute(params![r.key,r.kind,r.source_id,r.revision,r.content_hash,r.block_id,r.start_utf16 as i64,r.end_utf16 as i64,r.ordinal as i64,r.chapter_id,r.title,r.body])?;}}
 conn.execute("UPDATE retrieval_meta SET index_version=?1,ready=1 WHERE id=1",[VERSION])?;Ok(())
}
const COLS:&str="key,kind,source_id,revision,content_hash,block_id,start_utf16,end_utf16,ordinal,title,chapter_id,body";
fn row(r:&rusqlite::Row<'_>)->rusqlite::Result<Window>{Ok(Window{key:r.get(0)?,kind:r.get(1)?,source_id:r.get(2)?,revision:r.get(3)?,content_hash:r.get(4)?,block_id:r.get(5)?,start_utf16:r.get::<_,i64>(6)? as usize,end_utf16:r.get::<_,i64>(7)? as usize,ordinal:r.get::<_,i64>(8)? as usize,title:r.get(9)?,chapter_id:r.get(10)?,body:r.get(11)?,currentness:"current".into()})}
fn valid_search(q:&SearchRequest)->Result<(),RepoError>{
 if q.limit==0||q.limit>40||q.terms.len()>32||q.nominations.len()>40||(q.terms.is_empty()&&q.nominations.is_empty()){return Err(bad("invalid search budget"));}
 if q.terms.iter().any(|t|t.is_empty()||t.chars().count()>64||!t.chars().all(char::is_alphanumeric)){return Err(bad("only literal search tokens are permitted"));}
 if q.nominations.iter().map(|n|(&n.kind,&n.source_id)).collect::<HashSet<_>>().len()!=q.nominations.len(){return Err(bad("duplicate nomination"));}
 for n in &q.nominations{if !["manuscript","reference"].contains(&n.kind.as_str())||!id_ok(&n.source_id)||!n.score.is_finite()||n.score<0.0||n.score>200.0||n.reasons.len()>8||n.reasons.iter().any(|r|units(r)>240){return Err(bad("invalid nomination"));}}Ok(())
}
fn score(w:&Window,q:&SearchRequest)->(f64,Vec<String>,Vec<String>){
 let body=words(&w.body);let title=words(&w.title);let hits=q.terms.iter().map(|s|s.to_lowercase()).collect::<HashSet<_>>().into_iter().filter(|t|body.contains(t)||title.contains(t)).collect::<Vec<_>>();
 let mut hits=hits;hits.sort();let mut score:f64=hits.iter().map(|t|(if body.contains(t){8.0}else{0.0})+(if title.contains(t){2.0}else{0.0})).sum();let mut reasons=Vec::new();
 if !hits.is_empty(){reasons.push(format!("Literal passage/title matches: {}",hits.iter().take(8).cloned().collect::<Vec<_>>().join(", ")));}
 if let Some(n)=q.nominations.iter().find(|n|n.kind==w.kind&&n.source_id==w.source_id){score+=n.score;reasons.extend(n.reasons.clone());}(score,reasons,hits)
}
fn snippet(w:&Window,q:&SearchRequest)->Result<String,RepoError>{let lower=w.body.to_lowercase();let at=q.terms.iter().filter_map(|t|lower.find(&t.to_lowercase())).min().unwrap_or(0);let at=lower[..at].encode_utf16().count().saturating_sub(60).min(units(&w.body));let a=floor_boundary(&w.body,at);let b=floor_boundary(&w.body,(a+280).min(units(&w.body)));Ok(format!("{}{}{}",if a>0{"…"}else{""},slice(&w.body,a,b)?,if b<units(&w.body){"…"}else{""}))}
fn coverage(c:&Catalog,windows:usize,history:usize,current:usize)->Value{
 let chapter_ids=c.chapters.iter().filter(|c|!c.deleted).map(|c|c.chapter_id.as_str()).collect::<HashSet<_>>();let scenes=c.scenes.iter().filter(|s|!s.deleted&&chapter_ids.contains(s.chapter_id.as_str())).collect::<Vec<_>>();let library=refs::library(&c.w);
 json!({"current_scenes":current,"empty_scenes":scenes.len()-current,"current_references":c.w["documentation"]["references"].as_array().into_iter().flatten().filter(|r|refs::is_current(&c.w,r)).count(),"excluded_references":library["documents"].as_array().into_iter().flatten().filter(|d|d["state"]=="excluded").count(),"historical_versions":c.w["documentation"]["references"].as_array().into_iter().flatten().filter(|r|!library["documents"].as_array().is_some_and(|ds|ds.iter().any(|d|d["current_version_id"]==r["id"]))).count(),"removed_versions":library["tombstones"].as_array().map_or(0,Vec::len),"indexed_windows":windows,"historical_searched":history})
}
pub fn search(conn:&Connection,q:&SearchRequest)->Result<Value,RepoError>{
 valid_search(q)?;let tx=conn.unchecked_transaction()?;let c=catalog(&tx)?;check(&c,&q.expected)?;validate_history(&c,&q.historical_reference_ids)?;ensure_index(&tx,&c)?;
 let indexed:i64=tx.query_row("SELECT COUNT(*) FROM source_passage_fts",[],|r|r.get(0))?;
 let mut pool=HashMap::<String,Window>::new();let mut matched=0usize;let mut nominated=0usize;
 if !q.terms.is_empty(){let expression=q.terms.iter().map(|t|format!("\"{}\"",t.to_lowercase())).collect::<Vec<_>>().join(" OR ");
  matched=tx.query_row("SELECT COUNT(*) FROM source_passage_fts WHERE source_passage_fts MATCH ?1",[&expression],|r|r.get::<_,i64>(0))? as usize;
  let mut stmt=tx.prepare(&format!("WITH matched AS MATERIALIZED (SELECT {COLS},bm25(source_passage_fts) AS relevance FROM source_passage_fts WHERE source_passage_fts MATCH ?1), diversified AS (SELECT *,row_number() OVER (PARTITION BY kind,source_id ORDER BY relevance,ordinal,start_utf16) AS source_rank FROM matched) SELECT {COLS} FROM diversified WHERE source_rank<=3 ORDER BY relevance,ordinal,start_utf16 LIMIT 120"))?;
  for r in stmt.query_map([&expression],row)?{let r=r?;pool.insert(r.key.clone(),r);}
 }
 for n in &q.nominations{
  nominated+=tx.query_row("SELECT COUNT(*) FROM source_passage_fts WHERE kind=?1 AND source_id=?2",params![n.kind,n.source_id],|r|r.get::<_,i64>(0))? as usize;
  // At most two nominated windows per source; lexical hits select later windows.
  let mut stmt=tx.prepare(&format!("SELECT {COLS} FROM source_passage_fts WHERE kind=?1 AND source_id=?2 ORDER BY ordinal,start_utf16 LIMIT 2"))?;
  for r in stmt.query_map(params![n.kind,n.source_id],row)?{let r=r?;pool.insert(r.key.clone(),r);}
 }
 let historical=reference_rows(&c,&q.historical_reference_ids,true)?;let history_windows=historical.len();
 for w in historical{let(_,_,hits)=score(&w,q);if !hits.is_empty(){matched+=1;}let nom=q.nominations.iter().any(|n|n.kind==w.kind&&n.source_id==w.source_id);if nom{nominated+=1;}if !hits.is_empty()||nom{pool.insert(w.key.clone(),w);}}
 let mut ranked=pool.into_values().map(|w|{let(s,r,h)=score(&w,q);(w,s,r,h)}).filter(|(_,s,_,_)|*s>0.0).collect::<Vec<_>>();
 ranked.sort_by(|a,b|b.1.total_cmp(&a.1).then(a.0.ordinal.cmp(&b.0.ordinal)).then(a.0.start_utf16.cmp(&b.0.start_utf16)).then(a.0.key.cmp(&b.0.key)));
 let available=ranked.len();ranked.truncate(POOL);let mut selected:Vec<&(Window,f64,Vec<String>,Vec<String>)>=Vec::new();let mut counts:HashMap<String,usize>=HashMap::new();
 for round in 0..2{for candidate in &ranked{let row=&candidate.0;let key=format!("{}:{}",row.kind,row.source_id);if counts.get(&key).copied().unwrap_or(0)!=round||selected.iter().any(|c|c.0.key==row.key){continue;}
  if selected.iter().any(|c|c.0.kind==row.kind&&c.0.source_id==row.source_id&&c.0.block_id==row.block_id&&c.0.start_utf16.max(row.start_utf16)<c.0.end_utf16.min(row.end_utf16)){continue;}
  selected.push(candidate);counts.insert(key,round+1);if selected.len()>=q.limit{break;}}
  if selected.len()>=q.limit{break;}}
 let candidates=selected.iter().map(|(w,s,r,h)|{let mut v=serde_json::to_value(w).map_err(|_|bad("candidate serialization"))?;v.as_object_mut().unwrap().remove("body");v["snippet"]=json!(snippet(w,q)?);v["score"]=json!(s);v["reasons"]=json!(r);v["matched_terms"]=json!(h);Ok(v)}).collect::<Result<Vec<_>,RepoError>>()?;
 let indexed_scenes:i64=tx.query_row("SELECT COUNT(DISTINCT source_id) FROM source_passage_fts WHERE kind='manuscript'",[],|r|r.get(0))?;
 let mut cov=coverage(&c,indexed as usize,q.historical_reference_ids.len(),indexed_scenes as usize);cov["searched_windows"]=json!(indexed as usize+history_windows);cov["matched_windows"]=json!(matched);cov["nominated_windows"]=json!(nominated);cov["candidate_count"]=json!(candidates.len());
 // Omission count is a conservative lower bound when FTS truncates its pool;
 // do not pretend to have reranked every match. It cannot overstate coverage.
 cov["omitted_candidates"]=json!(matched.max(available).saturating_sub(candidates.len()));cov["pool_limited"]=json!(matched>120||available>POOL||nominated>80);
 let result=json!({"boundary":c.boundary,"index_version":VERSION,"engine":"sqlite-fts5","terms":q.terms,"candidates":candidates,"coverage":cov});tx.commit()?;Ok(result)
}
fn segment(c:&Catalog,s:&Scene,block:&str,text:&str,a:usize,b:usize,role:&str)->Result<Value,RepoError>{
 let p=span(text,a,b)?;let anchor=json!({"anchor_id":format!("retrieval:{}",refs::digest(&json!([s.scene_id,s.revision,block,a,b]).to_string())),"project_id":c.boundary.project_id,"scene_id":s.scene_id,"scene_revision":s.revision,"start_block_id":block,"end_block_id":block,"start_utf16":a,"end_utf16":b,"exact_quote":p["exact_quote"],"prefix":p["prefix"],"suffix":p["suffix"],"source_content_hash":s.content_hash,"resolution_status":"exact"});
 let source=json!({"contract_version":1,"kind":"manuscript","precision":"passage","project_id":c.boundary.project_id,"anchor":anchor});crate::source_contracts::validate_shape(&source)?;Ok(json!({"text":p["exact_quote"],"source":source,"role":role}))
}
fn read_window(conn:&Connection,c:&Catalog,w:&Window,history:&[String])->Result<Value,RepoError>{
 let mut segments=Vec::new();let complete;
 if w.kind=="manuscript"{let s=c.scenes.iter().find(|s|s.scene_id==w.source_id&&!s.deleted&&s.revision==w.revision&&s.content_hash.as_deref()==Some(w.content_hash.as_str())).ok_or_else(stale)?;
  let snap=repo::get_snapshot(conn,&s.scene_id,s.revision)?;let(_,_,blocks)=crate::docprofile::validate_and_project(&snap.head_json)?;if snap.content_hash!=w.content_hash{return Err(stale());}
  let i=blocks.iter().position(|(id,_)|Some(id)==w.block_id.as_ref()).ok_or_else(||bad("missing source block"))?;
  for j in i.saturating_sub(1)..=(i+1).min(blocks.len()-1){let(id,text)=&blocks[j];let n=units(text);let(a,b)=if j==i{(floor_boundary(text,w.start_utf16.saturating_sub(160)),floor_boundary(text,(w.end_utf16+160).min(n)))}else if j<i{(floor_boundary(text,n.saturating_sub(1600)),n)}else{(0,floor_boundary(text,n.min(1600)))};if b>a{segments.push(segment(c,s,id,text,a,b,if j==i{"match"}else{"context"})?);}}
  complete=blocks.iter().all(|(id,text)|text.is_empty()||segments.iter().any(|p|p["source"]["anchor"]["start_block_id"]==*id&&p["source"]["anchor"]["start_utf16"]==0&&p["source"]["anchor"]["end_utf16"]==units(text)));
 }else{let r=reference(&c.w,&w.source_id).ok_or_else(stale)?;let st=status(&c.w,r);if st!="current"&&!(st=="historical"&&history.contains(&w.source_id)){return Err(stale());}
  let text=r["text"].as_str().ok_or_else(||bad("reference text"))?;if refs::digest(text)!=w.content_hash||r["revision"]!=w.revision{return Err(stale());}
  let a=floor_boundary(text,w.start_utf16.saturating_sub(160));let b=floor_boundary(text,(w.end_utf16+160).min(units(text)));let p=span(text,a,b)?;
  let source=json!({"contract_version":1,"kind":"reference","precision":"passage","project_id":c.boundary.project_id,"reference_id":w.source_id,"revision":w.revision,"content_hash":w.content_hash,"section":{"id":format!("section:{a}:{b}"),"start_utf16":a,"end_utf16":b},"span":p});crate::source_contracts::validate_shape(&source)?;
  segments.push(json!({"text":p["exact_quote"],"source":source,"role":"match"}));complete=a==0&&b==units(text);
 }
 let size=segments.iter().map(|p|units(p["text"].as_str().unwrap_or(""))).sum::<usize>();
 Ok(json!({"candidate_id":w.key,"kind":w.kind,"source_id":w.source_id,"title":w.title,"currentness":w.currentness,"segments":segments,"complete_source":complete,"units":size}))
}
pub fn read(conn:&Connection,q:&ReadRequest)->Result<Value,RepoError>{
 if q.candidate_ids.len()>12||q.candidate_ids.iter().collect::<HashSet<_>>().len()!=q.candidate_ids.len()||q.candidate_ids.iter().any(|k|units(k)>2000)||q.max_units==0||q.max_units>80000{return Err(bad("invalid passage read budget"));}
 let tx=conn.unchecked_transaction()?;let c=catalog(&tx)?;check(&c,&q.expected)?;validate_history(&c,&q.historical_reference_ids)?;ensure_index(&tx,&c)?;
 let historical=reference_rows(&c,&q.historical_reference_ids,true)?;let mut passages=Vec::new();let mut omitted=Vec::new();let mut used=0;
 for id in &q.candidate_ids{
  let mut stmt=tx.prepare(&format!("SELECT {COLS} FROM source_passage_fts WHERE key=?1 LIMIT 1"))?;let mut rows=stmt.query_map([id],row)?;
  let w=match rows.next(){Some(r)=>r?,None=>historical.iter().find(|w|&w.key==id).cloned().ok_or_else(||bad("candidate unavailable"))?};
  let p=read_window(&tx,&c,&w,&q.historical_reference_ids)?;let n=p["units"].as_u64().ok_or_else(||bad("invalid package size"))? as usize;
  if used+n>q.max_units{omitted.push(json!({"candidate_id":id,"reason":"combined read budget"}));continue;}used+=n;passages.push(p);
 }
 let mut opened=HashSet::new();let mut full_scenes=HashSet::new();let mut full_refs=HashSet::new();let mut history=HashSet::new();
 for p in &passages{let key=format!("{}:{}",p["kind"],p["source_id"]);opened.insert(key.clone());if p["complete_source"]==true{if p["kind"]=="manuscript"{full_scenes.insert(key.clone());}else{full_refs.insert(key.clone());}}if p["currentness"]=="historical"{history.insert(key);}}
 let result=json!({"boundary":c.boundary,"passages":passages,"coverage":{"opened_packages":passages.len(),"opened_sources":opened.len(),"full_scenes":full_scenes.len(),"full_references":full_refs.len(),"excerpted_sources":opened.len()-full_scenes.len()-full_refs.len(),"historical_sources":history.len(),"units":used,"omitted":omitted}});tx.commit()?;Ok(result)
}

/// Bounded navigation hints rebuilt from actual local windows, not renderer text.
/// Snippets do NOT authorize citations; conversation payload separately reads originals.
pub fn describe_candidates(conn:&Connection,ids:&[String],history:&[String])->Result<Value,RepoError>{
 if ids.len()>40||ids.iter().collect::<HashSet<_>>().len()!=ids.len()||ids.iter().any(|s|units(s)>2000){return Err(bad("invalid candidate hint scope"));}
 let tx=conn.unchecked_transaction()?;let c=catalog(&tx)?;validate_history(&c,history)?;ensure_index(&tx,&c)?;let old=reference_rows(&c,history,true)?;let mut out=Vec::new();
 for id in ids {let mut stmt=tx.prepare(&format!("SELECT {COLS} FROM source_passage_fts WHERE key=?1 LIMIT 1"))?;let mut rs=stmt.query_map([id],row)?;
  let w=match rs.next(){Some(r)=>r?,None=>old.iter().find(|w|&w.key==id).cloned().ok_or_else(||bad("candidate unavailable"))?};
  out.push(json!({"candidate_id":w.key,"kind":w.kind,"source_id":w.source_id,"title":w.title,"currentness":w.currentness,"snippet":slice(&w.body,0,floor_boundary(&w.body,units(&w.body).min(280)))?,"is_citation_evidence":false}));
 }tx.commit()?;Ok(json!(out))
}
