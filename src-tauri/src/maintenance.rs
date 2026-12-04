//! P05 transactional outbox consumer. Native storage owns events, attempts and
//! completion. Model output can only reach existing validated notebook records.
use crate::{domain::RepoError, repo, workspace};
use rusqlite::{params, Connection};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::collections::{HashMap, HashSet, VecDeque};
fn bad(s:&str)->RepoError {RepoError::Validation(format!("maintenance: {s}"))}
fn conflict()->RepoError {RepoError::Conflict("maintenance context changed or attempt cancelled".into())}
fn hash(s:&str)->String {format!("{:x}",Sha256::digest(s.as_bytes()))}
#[derive(Clone,Serialize,Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Root {pub id:String,pub event:Value,pub cause_key:String,pub state:String,pub plan_generation:i64,pub cursor:usize,pub total:usize,pub plan_hash:Option<String>,pub notice:String,pub error:Option<String>}
#[derive(Clone,Serialize,Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Task {pub id:String,pub root_id:String,pub scene_id:String,pub generation:i64,pub reason:String,pub priority:i64,pub state:String,pub attempt_token:Option<String>,pub attempts:i64,pub error:Option<String>}
#[derive(Clone,Serialize,Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Ledger {pub schema_version:u32,pub generation:i64,pub paused:bool,pub roots:Vec<Root>,pub tasks:Vec<Task>}
#[derive(Clone,Serialize,Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Target {pub scene_id:String,pub reason:String,pub priority:i64}
#[derive(Clone,Serialize,Deserialize)]
#[serde(deny_unknown_fields)]
pub struct PlanPage {pub root_id:String,pub generation:i64,pub cursor:usize,pub total:usize,pub plan_hash:String,pub targets:Vec<Target>,pub notice:String}
fn text_ok(s:&str,max:usize)->bool {!s.contains('\0')&&s.encode_utf16().count()<=max}
fn id_ok(s:&str)->bool {!s.is_empty()&&text_ok(s,600)}
fn hash_ok(s:&str)->bool{s.len()==64&&s.bytes().all(|c|c.is_ascii_hexdigit()&&!c.is_ascii_uppercase())}
fn active(r:&Root)->bool{r.state!="completed"&&r.state!="superseded"}
fn cause(event:&Value)->Result<String,RepoError>{if event["kind"]=="structure_changed"{return Ok("structure".into());}let ids=event["target_ids"].as_array().ok_or_else(||bad("missing targets"))?.iter().map(|v|v.as_str().unwrap_or("")).collect::<Vec<_>>().join("|");Ok(format!("{}:{}",event["kind"].as_str().unwrap_or(""),ids))}
pub fn load(c:&Connection)->Result<Ledger,RepoError>{
 let(generation,paused):(i64,bool)=c.query_row("SELECT generation,paused FROM maintenance_meta WHERE id=1",[],|r|Ok((r.get(0)?,r.get(1)?)))?;
 let mut q=c.prepare("SELECT id,cause_key,event,state,plan_generation,cursor,total,plan_hash,notice,error FROM maintenance_root ORDER BY rowid")?;
 let raw=q.query_map([],|r|Ok((r.get::<_,String>(0)?,r.get::<_,String>(1)?,r.get::<_,String>(2)?,r.get::<_,String>(3)?,r.get::<_,i64>(4)?,r.get::<_,i64>(5)?,r.get::<_,i64>(6)?,r.get::<_,Option<String>>(7)?,r.get::<_,String>(8)?,r.get::<_,Option<String>>(9)?)))?.collect::<Result<Vec<_>,_>>()?;
 let mut roots=Vec::new();for(id,cause_key,event,state,plan_generation,cursor,total,plan_hash,notice,error)in raw{roots.push(Root{id,cause_key,event:serde_json::from_str(&event).map_err(|_|bad("corrupt event"))?,state,plan_generation,cursor:cursor as usize,total:total as usize,plan_hash,notice,error});}
 let mut q=c.prepare("SELECT id,root_id,scene_id,generation,reason,priority,state,attempt_token,attempts,error FROM maintenance_task ORDER BY rowid")?;
 let tasks=q.query_map([],|r|Ok(Task{id:r.get(0)?,root_id:r.get(1)?,scene_id:r.get(2)?,generation:r.get(3)?,reason:r.get(4)?,priority:r.get(5)?,state:r.get(6)?,attempt_token:r.get(7)?,attempts:r.get(8)?,error:r.get(9)?}))?.collect::<Result<Vec<_>,_>>()?;
 Ok(Ledger{schema_version:1,generation,paused,roots,tasks})
}
/// Queue mutations update existing root state, not event identities; only a
/// canonical source mutation inserts a new root and fires the outbox trigger.
fn persist(c:&Connection,old:&Ledger,l:&Ledger)->Result<(),RepoError>{
 c.execute("UPDATE maintenance_meta SET generation=?1,paused=?2 WHERE id=1",params![l.generation,l.paused])?;
 let kept:HashSet<_>=l.tasks.iter().map(|t|t.id.as_str()).collect();
 for t in &old.tasks{if !kept.contains(t.id.as_str()){c.execute("DELETE FROM maintenance_task WHERE id=?1",[&t.id])?;}}
 for r in &l.roots{c.execute("UPDATE maintenance_root SET state=?2,plan_generation=?3,cursor=?4,total=?5,plan_hash=?6,notice=?7,error=?8 WHERE id=?1",params![r.id,r.state,r.plan_generation,r.cursor as i64,r.total as i64,r.plan_hash,r.notice,r.error])?;}
 let old_tasks:HashMap<_,_>=old.tasks.iter().map(|t|(&t.id,t)).collect();
 for t in &l.tasks{if old_tasks.get(&t.id).is_some_and(|x|serde_json::to_value(*x).ok()==serde_json::to_value(t).ok()){continue;}
 c.execute("INSERT INTO maintenance_task(id,root_id,scene_id,generation,reason,priority,state,attempt_token,attempts,error) VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9,?10) ON CONFLICT(id) DO UPDATE SET generation=excluded.generation,reason=excluded.reason,priority=excluded.priority,state=excluded.state,attempt_token=excluded.attempt_token,attempts=excluded.attempts,error=excluded.error",params![t.id,t.root_id,t.scene_id,t.generation,t.reason,t.priority,t.state,t.attempt_token,t.attempts,t.error])?;}
 Ok(())
}
pub fn status(c:&Connection)->Result<Value,RepoError>{
 let l=load(c)?;let ids:HashSet<_>=l.roots.iter().filter(|r|active(r)).map(|r|r.id.as_str()).collect();
 let tasks=l.tasks.iter().filter(|t|ids.contains(t.root_id.as_str())&&t.generation==l.generation&&t.state!="obsolete").collect::<Vec<_>>();
 let next=l.roots.iter().find(|r|active(r)&&r.state!="failed"&&(r.state=="pending"||r.plan_generation!=l.generation));
 let error=l.roots.iter().find(|r|active(r)&&r.state=="failed").and_then(|r|r.error.clone()).or_else(||tasks.iter().find(|t|t.state=="failed").and_then(|t|t.error.clone()));
 Ok(json!({"generation":l.generation,"paused":l.paused,"pending_roots":ids.len(),"pending_targets":tasks.iter().filter(|t|t.state=="pending").count(),"completed_targets":l.tasks.iter().filter(|t|t.state=="completed").count(),"running":tasks.iter().filter(|t|t.state=="running").count(),"failed":l.roots.iter().filter(|r|active(r)&&r.state=="failed").count()+tasks.iter().filter(|t|t.state=="failed").count(),"next_root":next,"error":error}))
}
pub fn plan(c:&Connection,p:&PlanPage)->Result<(),RepoError>{
 if p.generation<0||p.total>100000||p.targets.len()>64||p.cursor>p.total||p.cursor+p.targets.len()>p.total||(p.targets.is_empty()&&p.total!=0)||!hash_ok(&p.plan_hash)||!text_ok(&p.notice,2000){return Err(bad("invalid plan page"));}
 let scenes=repo::list_scenes(c)?;let mut seen=HashSet::new();for t in &p.targets{if !id_ok(&t.scene_id)||!text_ok(&t.reason,500)||!(0..=100).contains(&t.priority)||!seen.insert(&t.scene_id)||!scenes.iter().any(|s|s.scene_id==t.scene_id&&!s.deleted&&s.revision>0&&s.plain_text.as_deref().is_some_and(|t|!t.trim().is_empty())){return Err(bad("invalid plan target"));}}
 let tx=c.unchecked_transaction()?;let old=load(&tx)?;let mut l=old.clone();if l.paused||l.generation!=p.generation{return Err(conflict());}
 let r=l.roots.iter_mut().find(|r|r.id==p.root_id).ok_or_else(conflict)?;
 if !active(r)||r.state=="failed"{return Err(conflict());}
 if r.plan_generation!=l.generation{if p.cursor!=0{return Err(conflict());}l.tasks.retain(|t|t.root_id!=r.id);r.cursor=0;r.plan_hash=None;r.plan_generation=l.generation;r.state="pending".into();}
 if r.plan_hash.as_ref().is_some_and(|h|h!=&p.plan_hash||r.total!=p.total){if p.cursor!=0{return Err(bad("plan changed; restart from zero"));}l.tasks.retain(|t|t.root_id!=r.id);r.cursor=0;r.plan_hash=None;r.state="pending".into();}
 if p.cursor<r.cursor{if p.cursor+p.targets.len()<=r.cursor{return Ok(());}return Err(bad("overlapping plan page"));}
 if p.cursor!=r.cursor{return Err(bad("out-of-order plan page"));}
 for t in &p.targets{if l.tasks.iter().any(|x|x.root_id==r.id&&x.scene_id==t.scene_id){return Err(bad("duplicate target across pages"));}l.tasks.push(Task{id:format!("{}:{}",r.id,t.scene_id),root_id:r.id.clone(),scene_id:t.scene_id.clone(),generation:l.generation,reason:t.reason.clone(),priority:t.priority,state:"pending".into(),attempt_token:None,attempts:0,error:None});}
 r.cursor+=p.targets.len();r.total=p.total;r.plan_hash=Some(p.plan_hash.clone());r.notice=p.notice.clone();r.error=None;if r.cursor==r.total{r.state=if r.total==0{"completed"}else{"planned"}.into();}
 persist(&tx,&old,&l)?;tx.commit()?;Ok(())
}
pub fn claim(c:&Connection)->Result<Option<Value>,RepoError>{
 let tx=c.unchecked_transaction()?;let old=load(&tx)?;let mut l=old.clone();
 if l.paused||l.roots.iter().any(|r|active(r)&&r.state=="failed")||l.tasks.iter().any(|t|t.state=="failed"&&t.generation==l.generation){return Ok(None);}
 let roots:HashMap<_,_>=l.roots.iter().filter(|r|r.state=="planned"&&r.plan_generation==l.generation).map(|r|(r.id.clone(),r.event.clone())).collect();
 let next=l.tasks.iter().enumerate().filter(|(_,t)|t.state=="pending"&&t.generation==l.generation&&roots.contains_key(&t.root_id)).max_by(|(_,a),(_,b)|a.priority.cmp(&b.priority).then_with(||b.id.cmp(&a.id))).map(|(i,_)|i);
 let Some(i)=next else{return Ok(None);};let t=&mut l.tasks[i];t.state="running".into();t.attempts+=1;t.error=None;t.attempt_token=Some(tx.query_row("SELECT lower(hex(randomblob(24)))",[],|r|r.get::<_,String>(0))?);
 let mut value=serde_json::to_value(&*t).map_err(|_|bad("claim serialization"))?;value["event"]=roots[&t.root_id].clone();persist(&tx,&old,&l)?;tx.commit()?;Ok(Some(value))
}
fn claim_index(l:&Ledger,v:&Value)->Result<usize,RepoError>{
 crate::source_contracts::keys(v,&["id","root_id","scene_id","generation","reason","priority","state","attempt_token","attempts","error","event"])?;
 let token=v["attempt_token"].as_str().filter(|t|!t.is_empty()).ok_or_else(conflict)?;
 if l.paused||v["generation"].as_i64()!=Some(l.generation){return Err(conflict());}
 l.tasks.iter().position(|t|t.id==v["id"].as_str().unwrap_or("")&&t.root_id==v["root_id"].as_str().unwrap_or("")&&t.scene_id==v["scene_id"].as_str().unwrap_or("")&&t.state=="running"&&t.attempt_token.as_deref()==Some(token)&&t.generation==l.generation&&l.roots.iter().any(|r|r.id==t.root_id&&r.state=="planned"&&r.event==v["event"])).ok_or_else(conflict)
}
pub fn control(c:&Connection,v:&Value)->Result<(),RepoError>{
 let kind=v["kind"].as_str().ok_or_else(||bad("missing control kind"))?;
 let allowed=match kind{"pause"|"resume"|"retry"=>vec!["kind"],"release"|"fail"=>vec!["kind","claim","reason"],"plan_failed"=>vec!["kind","root_id","generation","reason"],_=>return Err(bad("unknown control"))};crate::source_contracts::keys(v,&allowed)?;
 let tx=c.unchecked_transaction()?;let old=load(&tx)?;let mut l=old.clone();
 match kind{
  "pause"=>{l.paused=true;for t in &mut l.tasks{if t.state=="running"{t.state="pending".into();t.attempt_token=None;}}},
  "resume"=>l.paused=false,
  "retry"=>{for r in &mut l.roots{if r.state=="failed"{r.state="pending".into();r.error=None;r.plan_generation=-1;}}for t in &mut l.tasks{if t.state=="failed"{t.state="pending".into();t.error=None;t.attempt_token=None;}}},
  "plan_failed"=>{if v["generation"].as_i64()==Some(l.generation){if let Some(r)=l.roots.iter_mut().find(|r|r.id==v["root_id"].as_str().unwrap_or("")&&active(r)){r.state="failed".into();r.error=Some(v["reason"].as_str().unwrap_or("Plan failed").chars().take(400).collect());}}},
  "release"|"fail"=>{let c=&v["claim"];if let Some(t)=l.tasks.iter_mut().find(|t|t.id==c["id"].as_str().unwrap_or("")&&t.state=="running"&&t.attempt_token.as_deref()==c["attempt_token"].as_str()&&t.attempt_token.is_some()) {t.state=if kind=="fail"{"failed"}else{"pending"}.into();t.attempt_token=None;t.error=if kind=="fail"{Some(v["reason"].as_str().unwrap_or("Maintenance failed").chars().take(400).collect())}else{None};}},
  _=>unreachable!()
 }
 persist(&tx,&old,&l)?;tx.commit()?;Ok(())
}
fn decision_records(w:&Value)->HashMap<String,(String,Value)>{
 let view=crate::reference_library::context_view(w);let w=&view;
 let mut out=HashMap::new();
 if let Some(brief)=w["brief"].as_object(){for(k,v)in brief{if v["status"]=="decided"&&v["decision_source"]["kind"]=="author_message"{out.insert(format!("brief:{k}"),(json!([v["text"],v["status"]]).to_string(),v["decision_source"].clone()));}}}
 if let Some(cards)=w["documentation"]["cards"].as_array(){for v in cards{if v["certainty"]!="author_intent"{continue;}if let Some(s)=v["source_refs"].as_array().and_then(|a|a.iter().find(|s|s["kind"]=="author_message")){out.insert(format!("card:{}",v["id"].as_str().unwrap_or("")),(json!([v["name"],v["text"],v["certainty"]]).to_string(),s.clone()));}}}
 if let Some(rows)=w["documentation"]["clarifications"].as_array(){for v in rows{if v["author_source"]["kind"]=="author_message"{out.insert(format!("{}:{}",v["target"].as_str().unwrap_or(""),v["target_id"].as_str().unwrap_or("")),(json!([v["value"],v["note"],v["identity_target"],v["separate"]]).to_string(),v["author_source"].clone()));}}}
 out
}
/// Called inside the same transaction as a validated ordinary workspace save.
/// Only actual provenance-bearing changed author decisions are roots.
pub fn capture_decisions(c:&Connection,before:&workspace::Envelope,after:&workspace::Envelope)->Result<(),RepoError>{
 let removed=after.document["messages"].as_array().into_iter().flatten().filter(|m|m.get("removed").is_some()&&before.document["messages"].as_array().is_some_and(|ms|ms.iter().any(|old|old["id"]==m["id"]&&old.get("removed").is_none()))).map(|m|m["id"].as_str().unwrap_or("")).collect::<HashSet<_>>();
 if !removed.is_empty(){let old_ledger=load(c)?;let mut ledger=old_ledger.clone();let mut retired=HashSet::new();
 for root in &mut ledger.roots{if active(root)&&root.event["kind"]=="author_decision"&&removed.contains(root.event["author_source"]["message_id"].as_str().unwrap_or("")){root.state="superseded".into();root.notice="Originating author message was edited or deleted.".into();retired.insert(root.id.clone());}}
 if !retired.is_empty(){ledger.generation+=1;for task in &mut ledger.tasks{if retired.contains(&task.root_id){task.state="obsolete".into();task.attempt_token=None;}else if task.state=="running"{task.state="pending".into();task.attempt_token=None;}}persist(c,&old_ledger,&ledger)?;}}
 let project=repo::get_project(c)?.project_id;let old=decision_records(&before.document);
 for(target,(value,source))in decision_records(&after.document){if old.get(&target).is_some_and(|(v,_)|v==&value){continue;}crate::source_contracts::check_author(&source,&project,&after.document)?;
 let words=source["span"]["exact_quote"].as_str().unwrap_or("").to_lowercase();
 if words.contains('?')||["maybe","perhaps","possibly","what if","i wonder","could we","might "].iter().any(|q|words.contains(q)){continue;}
 let after_hash=hash(&value);let event_id=hash(&format!("{project}|{target}|{}|{after_hash}",after.revision));
 let event=json!({"contract_version":1,"event_id":event_id,"root_event_id":event_id,"parent_event_id":null,"project_id":project,"created_at":crate::domain::now_ms(),"kind":"author_decision","origin":"author_message","intent":"recheck_decision","target_ids":[target],"before":old.get(&target).map(|(v,_)|json!({"revision":before.revision,"content_hash":hash(v)})),"after":{"revision":after.revision,"content_hash":after_hash},"author_source":source});
 crate::book_changes::validate_authority(&event,&project,&after.document)?;
 c.execute("INSERT OR IGNORE INTO maintenance_root(id,cause_key,event) VALUES(?1,?2,?3)",params![event_id,cause(&event)?,event.to_string()])?;
 }Ok(())
}
fn link_key(l:&Value)->String{json!([l["from_scene_id"],l["to_scene_id"],l["kind"],l["accepted"]]).to_string()}
pub fn finish(c:&Connection,claim:&Value,expected:i64,document:Value)->Result<workspace::Envelope,RepoError>{
 workspace::validate(&document)?;let tx=c.unchecked_transaction()?;let old=load(&tx)?;let mut l=old.clone();let index=claim_index(&l,claim)?;let current=workspace::load(&tx)?;
 if current.revision!=expected{return Err(RepoError::StaleWrite{expected,stored:current.revision});}
 crate::documentation::preserve_references(&current.document,&document)?;crate::source_contracts::preserve_message_identity(&current.document,&document)?;
 if current.document["messages"]!=document["messages"]||decision_records(&current.document)!=decision_records(&document){return Err(bad("background recheck cannot replace author messages or decisions"));}
 workspace::validate_sources(&tx,&document)?;
 let task=l.tasks[index].clone();let root_i=l.roots.iter().position(|r|r.id==task.root_id).ok_or_else(conflict)?;
 l.tasks[index].state="completed".into();l.tasks[index].attempt_token=None;l.tasks[index].error=None;
 let old_links:HashSet<String>=current.document["links"].as_array().into_iter().flatten().map(link_key).collect();
 let links=document["links"].as_array().ok_or_else(||bad("missing links"))?;let mut visit=HashSet::new();let mut queue=VecDeque::new();
 for link in links{if link["accepted"]==true&&!old_links.contains(&link_key(link))&&(link["from_scene_id"]==task.scene_id||link["to_scene_id"]==task.scene_id){for key in ["from_scene_id","to_scene_id"]{if let Some(s)=link[key].as_str(){if visit.insert(s.to_owned()){queue.push_back(s.to_owned());}}}}}
 while let Some(s)=queue.pop_front(){for link in links{if link["accepted"]==true&&link["kind"]!="thematic"&&link["from_scene_id"]==s{if let Some(to)=link["to_scene_id"].as_str(){if visit.insert(to.to_owned()){queue.push_back(to.to_owned());}}}}}
 let scenes=repo::list_scenes(&tx)?;for sid in visit{if !scenes.iter().any(|s|s.scene_id==sid&&!s.deleted&&s.revision>0&&s.plain_text.as_deref().is_some_and(|t|!t.trim().is_empty()))||l.tasks.iter().any(|t|t.root_id==task.root_id&&t.scene_id==sid){continue;}
 if l.roots[root_i].total>=100000{return Err(bad("dependency capacity reached; response was not committed"));}
 l.tasks.push(Task{id:format!("{}:{sid}",task.root_id),root_id:task.root_id.clone(),scene_id:sid,generation:l.generation,reason:"Newly recorded relationship in this causal sweep; candidate, not proven dependence.".into(),priority:50,state:"pending".into(),attempt_token:None,attempts:0,error:None});l.roots[root_i].total+=1;l.roots[root_i].cursor+=1;}
 if !l.tasks.iter().any(|t|t.root_id==task.root_id&&["pending","running","failed"].contains(&t.state.as_str())){l.roots[root_i].state="completed".into();}
 let revision=expected.checked_add(1).ok_or_else(||bad("revision exhausted"))?;
 tx.execute("INSERT INTO author_workspace(project_id,revision,document,updated_at) VALUES(?1,?2,?3,?4) ON CONFLICT(project_id) DO UPDATE SET revision=excluded.revision,document=excluded.document,updated_at=excluded.updated_at",params![repo::get_project(&tx)?.project_id,revision,document.to_string(),crate::domain::now_ms()])?;
 persist(&tx,&old,&l)?;tx.commit()?;Ok(workspace::Envelope{revision,document})
}
pub fn recover(c:&Connection)->Result<(),RepoError>{c.execute("UPDATE maintenance_task SET state='pending',attempt_token=NULL WHERE state='running'",[])?;Ok(())}
pub fn validate_import(l:&Ledger,project:&str)->Result<(),RepoError>{
 if l.schema_version!=1||l.generation<0||l.roots.len()>100000||l.tasks.len()>500000{return Err(bad("invalid ledger size/version"));}
 let mut roots=HashSet::new();for r in &l.roots{crate::book_changes::validate(&r.event)?;if r.id!=r.event["event_id"].as_str().unwrap_or("")||r.event["project_id"]!=project||r.cause_key!=cause(&r.event)?||!roots.insert(&r.id)||!active(r)&&!["completed","superseded"].contains(&r.state.as_str())||!["pending","planned","completed","superseded","failed"].contains(&r.state.as_str())||r.plan_generation< -1||r.plan_generation>l.generation||r.cursor>r.total||r.total>100000||r.plan_hash.as_ref().is_some_and(|h|!hash_ok(h))||!text_ok(&r.notice,2000)||r.error.as_ref().is_some_and(|s|!text_ok(s,500)){return Err(bad("invalid imported root"));}}
 let mut ids=HashSet::new();let mut pairs=HashSet::new();for t in &l.tasks{if !id_ok(&t.id)||!id_ok(&t.scene_id)||!roots.contains(&t.root_id)||!ids.insert(&t.id)||!pairs.insert((&t.root_id,&t.scene_id))||t.generation<0||t.generation>l.generation||t.attempts<0||!text_ok(&t.reason,500)||!(0..=100).contains(&t.priority)||!["pending","running","completed","failed","obsolete"].contains(&t.state.as_str())||t.error.as_ref().is_some_and(|s|!text_ok(s,500)){return Err(bad("invalid imported task"));}}
 for r in &l.roots{if l.tasks.iter().filter(|t|t.root_id==r.id).count()!=r.cursor||(r.state=="planned"&&r.cursor!=r.total)||(r.state=="completed"&&l.tasks.iter().any(|t|t.root_id==r.id&&["pending","running","failed"].contains(&t.state.as_str()))){return Err(bad("incoherent imported progress"));}}Ok(())
}
pub fn import(c:&Connection,l:&Ledger,project:&str)->Result<(),RepoError>{
 validate_import(l,project)?;c.execute("DELETE FROM maintenance_task",[])?;c.execute("DELETE FROM maintenance_root",[])?;
 // During source import triggers create bootstrap events. Replace those with
 // the portable work ledger, dropping every old attempt's execution authority.
 for r in &l.roots{c.execute("INSERT INTO maintenance_root(id,cause_key,event) VALUES(?1,?2,?3)",params![r.id,r.cause_key,r.event.to_string()])?;}
 let mut next=l.clone();for t in &mut next.tasks{if t.state=="running"{t.state="pending".into();}t.attempt_token=None;}
 let old=load(c)?;persist(c,&old,&next)?;Ok(())
}
