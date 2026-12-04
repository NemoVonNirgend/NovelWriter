//! P02. Author-controlled reference lifecycle, committed with workspace state
//! and recovery invalidation. Ordinary notebook saves cannot mutate this ledger.
use crate::{domain::RepoError, repo, workspace};
use rusqlite::{params, Connection};
use serde::Deserialize;
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::collections::HashSet;
fn bad(s:&str)->RepoError { RepoError::Validation(format!("reference library: {s}")) }
fn rows(v:&Value,max:usize)->Result<&Vec<Value>,RepoError>{v.as_array().filter(|a|a.len()<=max).ok_or_else(||bad("invalid list"))}
fn id(v:&Value)->Result<&str,RepoError>{v.as_str().filter(|s|!s.trim().is_empty()&&s.encode_utf16().count()<=200&&!s.contains('\0')).ok_or_else(||bad("invalid ID"))}
fn keys(v:&Value,names:&[&str])->Result<(),RepoError>{let o=v.as_object().ok_or_else(||bad("expected object"))?;if o.keys().any(|k|!names.contains(&k.as_str())){return Err(bad("unknown field"));}Ok(())}
fn integer(v:&Value,min:u64)->Result<u64,RepoError>{v.as_u64().filter(|n|*n>=min&&*n<=9_007_199_254_740_991).ok_or_else(||bad("invalid integer"))}
pub fn digest(s:&str)->String{format!("{:x}",Sha256::digest(s.as_bytes()))}
pub fn document_id(r:&Value)->&Value{r.get("document_id").unwrap_or(&r["id"])}
pub fn library(w:&Value)->Value {
    if let Some(l)=w["documentation"].get("library"){return l.clone();}
    let docs=w["documentation"]["references"].as_array().into_iter().flatten().map(|r|json!({"id":document_id(r),"current_version_id":r["id"],"state":"active","generation":1})).collect::<Vec<_>>();
    json!({"schema_version":1,"epoch":0,"documents":docs,"tombstones":[],"changes":[]})
}
pub fn normalize(w:&mut Value){if w.get("documentation").is_none_or(Value::is_null){w["documentation"]=crate::documentation::empty();}if w["documentation"].get("library").is_none(){w["documentation"]["library"]=library(w);}}
pub fn epoch(w:&Value)->u64{library(w)["epoch"].as_u64().unwrap_or(0)}
pub fn is_current(w:&Value,r:&Value)->bool {
    library(w)["documents"].as_array().is_some_and(|ds|ds.iter().any(|d|d["id"]==*document_id(r)&&d["state"]=="active"&&d["current_version_id"]==r["id"]))
}
pub fn record_current(w:&Value,r:&Value)->bool{r.get("reference_epoch").is_none_or(|e|e.as_u64()==Some(epoch(w)))}
pub fn card_current(w:&Value,c:&Value)->bool {
    if c["source_refs"].as_array().is_some_and(|ss|ss.iter().any(|s|s["kind"]=="author_message"&&w["messages"].as_array().is_some_and(|ms|ms.iter().any(|m|m["id"]==s["message_id"]&&m.get("removed").is_some())))){return false;}
    if c["needs_refresh"]==true{return false;}
    if c["certainty"]=="author_intent"&&c["source_refs"].as_array().is_some_and(|ss|ss.iter().any(|s|s["kind"]=="author_message")){return true;}
    c["reference_ids"].as_array().is_some_and(|ids|ids.iter().all(|rid|w["documentation"]["references"].as_array().is_some_and(|rs|rs.iter().any(|r|r["id"]==*rid&&is_current(w,r)))))
}
pub fn validate(w:&Value)->Result<(),RepoError>{
    let l=library(w);keys(&l,&["schema_version","epoch","documents","tombstones","changes"])?;
    if l["schema_version"]!=1{return Err(bad("unsupported library version"));}integer(&l["epoch"],0)?;
    for key in ["messages","scene_notes","threads","findings","entity_profiles","beats","links"] {
        if let Some(rs)=w[key].as_array(){for r in rs {if let Some(e)=r.get("reference_epoch"){integer(e,0)?;}}}
    }
    if let Some(es)=w["brief"].as_object(){for e in es.values(){if let Some(v)=e.get("reference_epoch"){integer(v,0)?;}}}
    let refs=rows(&w["documentation"]["references"],200)?;
    let docs=rows(&l["documents"],2000)?;let tombs=rows(&l["tombstones"],2000)?;let changes=rows(&l["changes"],2000)?;
    if docs.iter().filter(|d|d["state"]!="purged").count()>40{return Err(bad("at most 40 reference documents"));}
    let mut ids=HashSet::new();
    for d in docs {keys(d,&["id","current_version_id","state","generation"])?;if !ids.insert(id(&d["id"])?){return Err(bad("duplicate document"));}integer(&d["generation"],1)?;
        if !["active","excluded","purged"].contains(&d["state"].as_str().unwrap_or("")){return Err(bad("invalid reference state"));}
        let mut versions=refs.iter().filter(|r|*document_id(r)==d["id"]).collect::<Vec<_>>();versions.sort_by_key(|r|r["revision"].as_u64());
        if d["state"]=="purged" {if !versions.is_empty()||!d["current_version_id"].is_null()||!tombs.iter().any(|t|t["document_id"]==d["id"]){return Err(bad("invalid purge tombstone"));}}
        else {if versions.is_empty()||versions.iter().enumerate().any(|(i,r)|r["revision"].as_u64()!=Some(i as u64+if versions.first().is_some_and(|v|v.get("document_id").is_none()){versions[0]["revision"].as_u64().unwrap_or(1)}else{1}))||versions.last().is_none_or(|r|r["id"]!=d["current_version_id"]){return Err(bad("broken version lineage"));}}
    }
    ids.clear();for t in tombs {keys(t,&["id","document_id","revision"])?;id(&t["document_id"])?;integer(&t["revision"],1)?;
        if !ids.insert(id(&t["id"])?)||refs.iter().any(|r|r["id"]==t["id"])||!docs.iter().any(|d|d["id"]==t["document_id"]&&d["state"]=="purged"){return Err(bad("purged source resurrected"));}}
    for r in refs {if !docs.iter().any(|d|d["id"]==*document_id(r)&&d["state"]!="purged"){return Err(bad("orphan reference"));}
        if let Some(hash)=r.get("content_hash"){if hash.as_str()!=Some(digest(r["text"].as_str().unwrap_or("")).as_str()){return Err(bad("reference hash mismatch"));}}
    }
    ids.clear();for change in changes {crate::book_changes::validate(change)?;if change["kind"]!="reference_lifecycle"||!ids.insert(id(&change["event_id"])?){return Err(bad("invalid lifecycle event"));}}
    Ok(())
}
pub fn preserve(before:&Value,after:&Value)->Result<(),RepoError>{
    let a=library(before);let b=library(after);
    for k in ["epoch","tombstones","changes"]{if a[k]!=b[k]{return Err(bad("source lifecycle requires an author command"));}}
    for h in rows(&a["documents"],2000)?{if !rows(&b["documents"],2000)?.iter().any(|d|d==h){return Err(bad("source state cannot change in a notebook save"));}}
    let empty=json!([]);let old=rows(before.get("documentation").and_then(|d|d.get("references")).unwrap_or(&empty),200)?;let next=rows(after.get("documentation").and_then(|d|d.get("references")).unwrap_or(&empty),200)?;
    for r in old {if !next.iter().any(|n|n==r){return Err(bad("reference originals cannot be edited or removed by a notebook update"));}}
    for r in next.iter().filter(|r|!old.iter().any(|o|o["id"]==r["id"])){
        if r["revision"]!=1||rows(&a["documents"],2000)?.iter().any(|d|d["id"]==*document_id(r))||rows(&a["tombstones"],2000)?.iter().any(|t|t["id"]==r["id"]){return Err(bad("cannot reintroduce source through notebook saving"));}}
    Ok(())
}
#[derive(Clone,Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Input{pub name:String,pub text:String,pub format:String,pub conversions:Vec<String>}
#[derive(Clone,Deserialize)]
#[serde(tag="kind",rename_all="snake_case",deny_unknown_fields)]
pub enum Action{Add{reference:Input},Replace{document_id:String,reference:Input},Exclude{document_id:String},Enable{document_id:String},Purge{document_id:String}}
impl Action{pub fn purge(&self)->bool{matches!(self,Self::Purge{..})}}
fn fresh(conn:&Connection)->Result<String,RepoError>{Ok(conn.query_row("SELECT lower(hex(randomblob(16)))",[],|r|r.get(0))?)}
fn push(v:&mut Value,row:Value)->Result<(),RepoError>{v.as_array_mut().ok_or_else(||bad("missing array"))?.push(row);Ok(())}
fn invalidate(w:&mut Value){let old=epoch(w).saturating_sub(1);for key in ["messages","scene_notes","threads","findings","entity_profiles","beats","links"]{
    if let Some(rs)=w[key].as_array_mut(){for r in rs {if r["role"]=="author"||r["origin"]=="author"{continue;}if r.get("reference_epoch").is_none(){r["reference_epoch"]=json!(old);}}}}
    if let Some(es)=w["brief"].as_object_mut(){for e in es.values_mut(){if e["origin"]=="assistant"&&e.get("decision_source").is_none()&&e.get("reference_epoch").is_none(){e["reference_epoch"]=json!(old);}}}
}
fn purge_outputs(w:&mut Value,removed:&HashSet<String>){
    if let Some(ms)=w["messages"].as_array_mut(){ms.retain(|m|m["role"]=="author");}
    if let Some(es)=w["brief"].as_object_mut(){es.retain(|_,e|e["origin"]!="assistant"||e.get("decision_source").is_some());}
    for k in ["brief_proposals","review_runs","entity_profiles"]{w[k]=json!([]);}
    w["documentation"]["history"]=json!([]);
    if let Some(ts)=w["threads"].as_array_mut(){ts.retain(|t|t["status"]=="deliberately_open");for t in ts{t["title"]=json!("Deliberately open thread (source text removed)");t["question"]=json!("Author disposition retained; the surrounding documentation needs refreshing.");t["notes"]=json!("");}}
    if let Some(ns)=w["scene_notes"].as_array_mut(){for n in ns {for k in ["pov","time_label","purpose","author_summary","notes"]{n[k]=json!("");}n["chronology"]=Value::Null;}}
    for key in ["beats","links"]{if let Some(rs)=w[key].as_array_mut(){rs.retain(|r|r["origin"]=="author");for r in rs{r["thread_id"]=Value::Null;}}}
    if let Some(fs)=w["findings"].as_array_mut(){fs.retain(|f|f["status"]!="open");for f in fs{f["title"]=json!("Earlier editorial decision");for k in ["assessment","recommendation","tradeoffs"]{f[k]=json!("");}f["sources"]=json!([]);f["affected_scene_ids"]=json!([]);f["fingerprint"]=json!(format!("purged:{}",f["id"].as_str().unwrap_or("")));}}
    if let Some(cs)=w["documentation"]["cards"].as_array_mut(){for c in cs.iter_mut(){
        if let Some(ids)=c["reference_ids"].as_array_mut(){ids.retain(|v|!removed.contains(v.as_str().unwrap_or("")));}
        if let Some(ss)=c["source_refs"].as_array_mut(){ss.retain(|s|s["kind"]!="reference"||!removed.contains(s["reference_id"].as_str().unwrap_or("")));}
        c["name"]=json!("Note awaiting source refresh");c["text"]=json!("Source text was removed. Remaining independent evidence is retained below; the note must be regenerated.");c["certainty"]=json!("tentative");c["needs_refresh"]=json!(true);
    }cs.retain(|c|c["reference_ids"].as_array().is_some_and(|r|!r.is_empty())||c["source_refs"].as_array().is_some_and(|r|!r.is_empty()));}
}
/// Real database transaction; source action and high-water recovery tombstones
/// commit together. Native caller has already fenced its open-project instance.
pub fn change(conn:&Connection,expected:i64,action:Action)->Result<workspace::Envelope,RepoError>{
    let tx=conn.unchecked_transaction()?;let current=workspace::load(&tx)?;
    if expected!=current.revision{return Err(RepoError::StaleWrite{expected,stored:current.revision});}
    let mut w=current.document.clone();normalize(&mut w);let mut l=library(&w);
    w.as_object_mut().unwrap().remove("chat_memory");
    let target=match &action{Action::Add{..}=>None,Action::Replace{document_id,..}|Action::Exclude{document_id}|Action::Enable{document_id}|Action::Purge{document_id}=>Some(document_id.as_str())};
    let index=match target{None=>None,Some(target)=>Some(rows(&l["documents"],2000)?.iter().position(|d|d["id"]==target&&d["state"]!="purged").ok_or_else(||bad("reference unavailable"))?)};
    let head=index.map(|i|l["documents"][i].clone());
    let old=head.as_ref().and_then(|h|w["documentation"]["references"].as_array()?.iter().find(|r|r["id"]==h["current_version_id"]).cloned());
    if matches!(&action,Action::Exclude{..})&&head.as_ref().is_some_and(|h|h["state"]=="excluded")||matches!(&action,Action::Enable{..})&&head.as_ref().is_some_and(|h|h["state"]=="active"){return Ok(current);}
    if rows(&l["changes"],2000)?.len()>=1000 {
        let copied=crate::maintenance::load(&tx)?.roots.into_iter().map(|r|r.id).collect::<HashSet<_>>();
        l["changes"].as_array_mut().ok_or_else(||bad("missing changes"))?.retain(|e|!copied.contains(e["event_id"].as_str().unwrap_or("")));
    }
    if rows(&l["changes"],2000)?.len()>=2000{return Err(bad("reference change ledger full; no changes were dropped"));}
    let mut next:Option<Value>=None;
    if let Action::Add{reference}|Action::Replace{reference,..}=&action{
        let version=fresh(&tx)?;let logical=match head.as_ref(){Some(h)=>id(&h["id"])?.to_owned(),None=>fresh(&tx)?};
        let revision=old.as_ref().and_then(|r|r["revision"].as_u64()).unwrap_or(0)+1;
        let r=json!({"id":version,"document_id":logical,"name":reference.name,"text":reference.text,"revision":revision,"content_hash":digest(&reference.text),"format":reference.format,"conversions":reference.conversions,"imported_at":crate::domain::now_ms()});
        if reference.name.trim().is_empty()||reference.text.trim().is_empty(){return Err(bad("empty reference"));}
        push(&mut w["documentation"]["references"],r.clone())?;next=Some(r);
        if let Some(i)=index{l["documents"][i]["current_version_id"]=json!(version);l["documents"][i]["generation"]=json!(integer(&l["documents"][i]["generation"],1)?+1);}
        else{push(&mut l["documents"],json!({"id":logical,"current_version_id":version,"state":"active","generation":1}))?;}
    }else if let Some(i)=index{
        if action.purge(){let logical=l["documents"][i]["id"].clone();let removed=rows(&w["documentation"]["references"],200)?.iter().filter(|r|*document_id(r)==logical).cloned().collect::<Vec<_>>();
            let ids=removed.iter().filter_map(|r|r["id"].as_str().map(str::to_owned)).collect::<HashSet<_>>();
            for r in removed{push(&mut l["tombstones"],json!({"id":r["id"],"document_id":logical,"revision":r["revision"]}))?;}
            w["documentation"]["references"].as_array_mut().ok_or_else(||bad("missing references"))?.retain(|r|!ids.contains(r["id"].as_str().unwrap_or("")));
            l["documents"][i]["state"]=json!("purged");l["documents"][i]["current_version_id"]=Value::Null;purge_outputs(&mut w,&ids);
        }else{l["documents"][i]["state"]=json!(if matches!(&action,Action::Exclude{..}){"excluded"}else{"active"});}
        l["documents"][i]["generation"]=json!(integer(&l["documents"][i]["generation"],1)?+1);
    }
    l["epoch"]=json!(integer(&l["epoch"],0)?+1);
    let chosen=next.as_ref().or(old.as_ref());let event_id=fresh(&tx)?;let logical=head.as_ref().map(|h|h["id"].clone()).unwrap_or_else(||next.as_ref().unwrap()["document_id"].clone());
    let tuple=|r:&Value|json!({"revision":r["revision"],"content_hash":digest(r["text"].as_str().unwrap_or(""))});
    let event=json!({"contract_version":1,"event_id":event_id,"root_event_id":event_id,"parent_event_id":null,"project_id":repo::get_project(&tx)?.project_id,"created_at":crate::domain::now_ms(),"kind":"reference_lifecycle","origin":"author_command","intent":"recheck_reference","target_ids":[logical],"before":old.as_ref().map(&tuple),"after":if action.purge(){None}else{chosen.map(&tuple)},"reference_action":match &action{Action::Add{..}=>"added",Action::Replace{..}=>"replaced",Action::Exclude{..}=>"excluded",Action::Enable{..}=>"reenabled",Action::Purge{..}=>"purged"}});
    push(&mut l["changes"],event)?;w["documentation"]["library"]=l;w["documentation"]["completed_sources"]=json!([]);invalidate(&mut w);
    workspace::validate(&w)?;workspace::validate_sources(&tx,&w)?;
    if action.purge(){tx.execute("UPDATE recovery_draft SET payload_json=NULL WHERE kind='workspace'",[])?;}
    let revision=expected.checked_add(1).ok_or_else(||bad("revision exhausted"))?;
    tx.execute("INSERT INTO author_workspace(project_id,revision,document,updated_at) VALUES(?1,?2,?3,?4) ON CONFLICT(project_id) DO UPDATE SET revision=excluded.revision,document=excluded.document,updated_at=excluded.updated_at",params![repo::get_project(&tx)?.project_id,revision,w.to_string(),crate::domain::now_ms()])?;
    tx.commit()?;Ok(workspace::Envelope{revision,document:w})
}
/// Derived prose from a previous source epoch is inspection-only, not fresh
/// context. Actual author messages and explicit decisions remain independent.
pub fn context_view(w:&Value)->Value{
    let mut out=w.clone();
    let removed=w["messages"].as_array().into_iter().flatten().filter(|m|m.get("removed").is_some()).map(|m|m["id"].clone()).collect::<Vec<_>>();
    for key in ["messages","scene_notes","threads","findings","entity_profiles","beats","links"]{
        if let Some(rs)=out[key].as_array_mut(){rs.retain(|r|r.get("removed").is_none()&&(r["role"]=="author"||r["origin"]=="author"||record_current(w,r)));}
    }
    if let Some(es)=out["brief"].as_object_mut(){es.retain(|_,e|e["origin"]=="author"||e.get("decision_source").is_some()||record_current(w,e));}
    if let Some(cs)=out["documentation"]["cards"].as_array_mut(){cs.retain(|c|card_current(w,c));}
    if let Some(es)=out["brief"].as_object_mut(){es.retain(|_,e|!removed.contains(&e["decision_source"]["message_id"]));}
    if let Some(cs)=out["documentation"]["clarifications"].as_array_mut(){cs.retain(|c|!removed.contains(&c["message_id"]));}
    out
}
