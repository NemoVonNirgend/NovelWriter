//! Bounded mechanics review and complete-chapter synthesis from saved sources.
use rusqlite::Connection;
use serde_json::{json,Value};
use std::collections::HashSet;
use crate::{repo,workspace,domain::RepoError};
fn bad(s:&str)->RepoError{RepoError::Validation(format!("writing assistance: {s}"))}
fn text(v:&Value,max:usize)->Result<(),RepoError>{if v.as_str().is_some_and(|s|s.encode_utf16().count()<=max&&!s.contains('\0')){Ok(())}else{Err(bad("invalid text"))}}
fn rows(v:&Value,max:usize)->Result<&Vec<Value>,RepoError>{v.as_array().filter(|a|a.len()<=max).ok_or_else(||bad("invalid list"))}
fn num(v:&Value,min:i64)->Result<(),RepoError>{if v.as_i64().is_some_and(|n|n>=min){Ok(())}else{Err(bad("invalid integer"))}}
fn hash(v:&Value)->Result<(),RepoError>{if v.as_str().is_some_and(|s|s.len()==64&&s.bytes().all(|b|b.is_ascii_digit()||(b'a'..=b'f').contains(&b))){Ok(())}else{Err(bad("invalid hash"))}}
fn anchors(v:&Value)->Result<(),RepoError>{let a=rows(v,30)?;if a.is_empty(){return Err(bad("missing source"));}for s in a{for k in ["anchor_id","project_id","scene_id","start_block_id","end_block_id"]{text(&s[k],200)?;}text(&s["exact_quote"],12000)?;text(&s["prefix"],1000)?;text(&s["suffix"],1000)?;num(&s["scene_revision"],1)?;num(&s["start_utf16"],0)?;num(&s["end_utf16"],0)?;hash(&s["source_content_hash"])?;
    if s["start_block_id"]!=s["end_block_id"]||s["exact_quote"].as_str().unwrap_or("").is_empty()||s["end_utf16"].as_i64().unwrap_or(0)-s["start_utf16"].as_i64().unwrap_or(0)!=s["exact_quote"].as_str().unwrap_or("").encode_utf16().count() as i64{return Err(bad("invalid source range"));}}
    Ok(())
}
pub fn validate_records(w:&Value)->Result<(),RepoError>{
    for (key,max) in [("mechanics_runs",120),("chapter_summaries",200)]{
        let Some(records)=w.get(key) else{continue};let mut ids=HashSet::new();
        for r in rows(records,max)?{text(&r["id"],200)?;if r["id"].as_str()==Some("")||!ids.insert(r["id"].as_str().unwrap_or("")){return Err(bad("duplicate run identity"));}text(&r["provider"],200)?;num(&r["created_at"],0)?;
            if key=="mechanics_runs"{text(&r["scene_id"],200)?;num(&r["revision"],1)?;hash(&r["content_hash"])?;text(&r["assessment"],4000)?;let mut issue_ids=HashSet::new();
                for i in rows(&r["issues"],40)?{text(&i["id"],200)?;text(&i["replacement"],2000)?;text(&i["explanation"],2000)?;anchors(&json!([i["source"]]))?;
                    if !issue_ids.insert(i["id"].as_str().unwrap_or(""))||!matches!(i["category"].as_str(),Some("spelling"|"grammar"|"punctuation"|"duplication"))||!matches!(i["status"].as_str(),Some("pending"|"applied"|"dismissed"))||i["replacement"].as_str().is_some_and(|s|s.contains('\n')||s.contains('\r'))||i["source"]["exact_quote"].as_str().is_some_and(|s|s.contains('\n')||s.contains('\r'))||i["source"]["exact_quote"]==i["replacement"]||i["source"]["scene_id"]!=r["scene_id"]||i["source"]["scene_revision"]!=r["revision"]||i["source"]["source_content_hash"]!=r["content_hash"]{return Err(bad("invalid mechanics issue"));}
                }
            }else{text(&r["chapter_id"],200)?;text(&r["synopsis"],12000)?;anchors(&r["sources"])?;let mut members=HashSet::new();let list=rows(&r["members"],1000)?;if list.is_empty(){return Err(bad("missing chapter membership"));}
                for m in list{text(&m["scene_id"],200)?;num(&m["revision"],0)?;if !members.insert(m["scene_id"].as_str().unwrap_or("")){return Err(bad("duplicate chapter member"));}if m["revision"]==0{if !m["content_hash"].is_null(){return Err(bad("invalid empty scene hash"));}}else{hash(&m["content_hash"])?;}}
                let mut evidence=rows(&r["sources"],30)?.iter().collect::<Vec<_>>();
                for k in ["developments","open_questions"]{for point in rows(&r[k],20)?{text(&point["text"],4000)?;anchors(&point["sources"])?;evidence.extend(rows(&point["sources"],30)?.iter());}}
                for a in evidence{if !list.iter().any(|m|m["scene_id"]==a["scene_id"]&&m["revision"]==a["scene_revision"]&&m["content_hash"]==a["source_content_hash"]){return Err(bad("summary cites a nonmember"));}}
            }
        }
    }Ok(())
}
pub fn validate_sources(conn:&Connection,w:&Value)->Result<(),RepoError>{
    let project=repo::get_project(conn)?;let scenes=repo::list_scenes(conn)?;let chapters=repo::list_chapters(conn)?;
    let check=|a:&Value|->Result<(),RepoError>{let snap=repo::get_snapshot(conn,a["scene_id"].as_str().unwrap_or(""),a["scene_revision"].as_i64().unwrap_or(-1))?;if !repo::valid_import_anchor(a,&snap,&project.project_id){return Err(bad("citation does not match immutable prose"));}Ok(())};
    if let Some(records)=w.get("mechanics_runs"){for r in rows(records,120)?{
        let snap=repo::get_snapshot(conn,r["scene_id"].as_str().unwrap_or(""),r["revision"].as_i64().unwrap_or(-1))?;
        if r["content_hash"].as_str()!=Some(snap.content_hash.as_str()){return Err(bad("mechanics source mismatch"));}
        for i in rows(&r["issues"],40)?{check(&i["source"])?;}
    }}
    if let Some(records)=w.get("chapter_summaries"){for r in rows(records,200)?{
        if !chapters.iter().any(|c|Some(c.chapter_id.as_str())==r["chapter_id"].as_str()){return Err(bad("summary references unknown chapter"));}
        for m in rows(&r["members"],1000)?{let sid=m["scene_id"].as_str().unwrap_or("");if !scenes.iter().any(|s|s.scene_id==sid){return Err(bad("summary references unknown scene"));}if let Some(rev)=m["revision"].as_i64().filter(|r|*r>0){let snap=repo::get_snapshot(conn,sid,rev)?;if m["content_hash"].as_str()!=Some(snap.content_hash.as_str()){return Err(bad("summary source mismatch"));}}}
        for a in rows(&r["sources"],30)?{check(a)?;}for k in ["developments","open_questions"]{for point in rows(&r[k],20)?{for a in rows(&point["sources"],30)?{check(a)?;}}}
    }}Ok(())
}
/// Scope construction happens in native code. The renderer sends only IDs and
/// expected versions, not arbitrary prose or another project's context.
pub fn payload(conn:&Connection,task:&str,target:&str,b:&mut workspace::ReviewBoundary)->Result<Value,RepoError>{
    if !["mechanics","chapter_summary"].contains(&task){return Err(bad("unknown task"));}
    workspace::check_review(conn,b)?;let scenes=repo::list_scenes(conn)?;
    let mut members=Vec::new();
    if task=="mechanics"{if b.sources.len()!=1||b.sources[0].scene_id!=target{return Err(bad("mechanics reviews one saved scene"));}}
    else{
        if !repo::list_chapters(conn)?.iter().any(|c|c.chapter_id==target&&!c.deleted){return Err(bad("unknown chapter"));}
        let mut all=scenes.iter().filter(|s|s.chapter_id==target&&!s.deleted).collect::<Vec<_>>();all.sort_by(|a,z|a.order_index.cmp(&z.order_index).then(a.scene_id.cmp(&z.scene_id)));
        if all.is_empty()||all.len()>1000{return Err(bad("unsupported chapter membership"));}
        let saved=all.iter().filter(|s|s.revision>0).collect::<Vec<_>>();
        if saved.is_empty()||saved.len()>48||saved.len()!=b.sources.len()||!saved.iter().zip(b.sources.iter()).all(|(s,r)|s.scene_id==r.scene_id&&s.revision==r.revision&&s.content_hash.as_ref()==Some(&r.content_hash)){return Err(bad("chapter scope is incomplete or changed"));}
        members=all.iter().map(|s|json!({"scene_id":s.scene_id,"revision":s.revision,"content_hash":s.content_hash})).collect();
        // Include empty placeholders in the completion fence too. Typing into
        // one while a summary runs invalidates that summary's chapter scope.
        for s in all.iter().filter(|s|s.revision==0){b.sources.push(workspace::SceneRef{scene_id:s.scene_id.clone(),revision:0,content_hash:String::new()});}
    }
    let mut units=0;let mut selected=Vec::new();let mut ids=HashSet::new();
    for source in b.sources.iter().filter(|s|s.revision>0){if !ids.insert(&source.scene_id){return Err(bad("duplicate source"));}let snap=repo::get_snapshot(conn,&source.scene_id,source.revision)?;
        let (_,_,blocks)=crate::docprofile::validate_and_project(&snap.head_json)?;if blocks.len()>1000{return Err(bad("scene exceeds block limit"));}units+=blocks.iter().map(|(_,t)|t.encode_utf16().count()).sum::<usize>();
        selected.push(json!({"scene_id":source.scene_id,"title":scenes.iter().find(|s|s.scene_id==source.scene_id).map(|s|&s.title),"blocks":blocks.into_iter().map(|(id,text)|json!({"id":id,"text":text})).collect::<Vec<_>>()}));
    }
    if units==0||units>(if task=="mechanics"{80000}else{120000}){return Err(bad("scope exceeds the text limit; nothing was truncated"));}
    let w=workspace::load(conn)?.document;
    let mut decision_keys=HashSet::new();
    let dismissed=w.get("mechanics_runs").and_then(Value::as_array).into_iter().flatten().rev().filter(|r|r["scene_id"].as_str()==Some(target))
        .flat_map(|r|r.get("issues").and_then(Value::as_array).into_iter().flatten().rev()).filter_map(|i|{
            let a=&i["source"];let key=json!([a["scene_id"],a["start_block_id"],a["exact_quote"],a["prefix"],a["suffix"],i["category"],i["replacement"]]).to_string();
            if !decision_keys.insert(key)||i["status"]!="dismissed"{None}else{Some(json!({"quote":a["exact_quote"],"prefix":a["prefix"],"suffix":a["suffix"],"replacement":i["replacement"],"category":i["category"]}))}
        }).take(80).collect::<Vec<_>>();
    let p=&w["preferences"];
    Ok(json!({"task":task,"selected_scenes":selected,"chapter_members":members,"preferences":{"preserve_fragments":p["preserve_fragments"],"preserve_voice":p["preserve_voice"],"custom_rules":p["custom_rules"]},"dismissed_mechanics":if task=="mechanics"{json!(dismissed)}else{json!([])},"scope_policy":"Only these complete saved scenes and editorial preferences were read. Empty chapter members contain no prose. Do not infer missing book context."}))
}
