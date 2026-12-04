//! Author workspace persistence. Separate from extracted facts, versioned and
//! optimistic-concurrency checked. No workspace record edits manuscript prose.
use crate::{domain::RepoError, repo};
use rusqlite::{params, Connection, OptionalExtension};
use serde::{Serialize, Deserialize};
use serde_json::{Value,json};
use std::collections::HashSet;
#[derive(Clone,Serialize,Deserialize)]
pub struct Envelope { pub revision:i64, pub document:Value }
fn bad(s:&str)->RepoError {RepoError::Validation(format!("workspace: {s}"))}
pub fn empty()->Value {json!({"schema_version":1,"documentation":crate::documentation::empty(),"mechanics_runs":[],"chapter_summaries":[],"brief":{},"messages":[],"brief_proposals":[],"scene_notes":[],"beats":[],"threads":[],"links":[],"findings":[],"review_runs":[],"entity_profiles":[],"preferences":{"recognize_chapter_headings":true,"pause_help":false,"feedback":"requested","preserve_fragments":true,"preserve_voice":true,"custom_rules":"","target_words":80000,"daily_goal":500,"line_spacing":"comfortable"},"onboarding_complete":false})}
fn text(v:&Value,max:usize)->Result<(),RepoError>{if v.as_str().is_some_and(|s|s.encode_utf16().count()<=max&&!s.contains('\0')){Ok(())}else{Err(bad("invalid or oversized text"))}}
fn choice(v:&Value,choices:&[&str])->Result<(),RepoError>{if v.as_str().is_some_and(|s|choices.contains(&s)){Ok(())}else{Err(bad("invalid choice"))}}
fn number(v:&Value)->Result<(),RepoError>{if v.as_f64().is_some_and(|n|n.is_finite()){Ok(())}else{Err(bad("expected finite number"))}}
fn boolean(v:&Value)->Result<(),RepoError>{if v.is_boolean(){Ok(())}else{Err(bad("expected boolean"))}}
fn nullable_id(v:&Value)->Result<(),RepoError>{if v.is_null(){Ok(())}else{text(v,200)}}
fn array<'a>(v:&'a Value,max:usize)->Result<&'a Vec<Value>,RepoError>{v.as_array().filter(|a|a.len()<=max).ok_or_else(||bad("invalid or oversized list"))}
fn sources(v:&Value)->Result<(),RepoError>{for a in array(v,30)? {for k in ["anchor_id","project_id","scene_id","start_block_id","end_block_id","source_content_hash"]{text(&a[k],200)?;}for k in ["exact_quote","prefix","suffix"]{text(&a[k],12000)?;}choice(&a["resolution_status"],&["exact","relocated","stale","ambiguous","source_removed"])?;for k in ["scene_revision","start_utf16","end_utf16"]{if a[k].as_i64().is_none(){return Err(bad("invalid locator integer"));}}if a["scene_revision"].as_i64().unwrap_or(0)<1||a["start_utf16"].as_i64().unwrap_or(-1)<0||a["end_utf16"].as_i64()<a["start_utf16"].as_i64(){return Err(bad("invalid locator range"));}}Ok(())}
pub fn validate(w:&Value)->Result<(),RepoError>{
    crate::chat_context::validate_memory(w)?;
    crate::source_contracts::validate_workspace_shape(w)?;
    crate::documentation::validate(w)?;
    crate::writing_tools::validate_records(w)?;
    if w["schema_version"]!=1||!w.is_object()||w.to_string().len()>crate::documentation::reference_limits().workspace_bytes{return Err(bad("unsupported or oversized workspace"));}
    const FIELDS:&[&str]=&["premise","reader_experience","protagonist","central_relationship","conflict","scope","ending","themes","pitch","open_questions"];
    let brief=w["brief"].as_object().ok_or_else(||bad("missing brief"))?;
    for (k,e) in brief {if !FIELDS.contains(&k.as_str()){return Err(bad("unknown brief field"));}text(&e["text"],12000)?;choice(&e["status"],&["tentative","decided","open"])?;choice(&e["origin"],&["author","assistant"])?;}
    for key in ["messages","brief_proposals","scene_notes","beats","threads","links","findings","entity_profiles"]{
        let mut seen=HashSet::new();
        for r in array(&w[key],2000)? {
            let ident=match key{"scene_notes"=>"scene_id","entity_profiles"=>"entity_id",_=>"id"};text(&r[ident],200)?;
            let identity=r[ident].as_str().ok_or_else(||bad("missing identity"))?;
            if identity.is_empty()||!seen.insert(identity){return Err(bad("duplicate workspace identity"));}
            match key {
                "messages"=>{choice(&r["role"],&["author","assistant"])?;text(&r["text"],12000)?;text(&r["provider"],200)?;number(&r["created_at"])?;
                    if let Some(v)=r.get("removed"){crate::source_contracts::keys(v,&["group","at"])?;text(&v["group"],200)?;if v["group"].as_str().is_none_or(str::is_empty)||!v["at"].is_u64(){return Err(bad("invalid deleted message"));}}
                    if let Some(v)=r.get("edit_of"){text(v,200)?;if r["role"]!="author"||v.as_str().is_none_or(str::is_empty){return Err(bad("invalid edited message"));}}
                    if let Some(q)=r.get("request_context"){crate::source_contracts::keys(q,&["selection","historical_reference_ids"])?;for id in array(&q["historical_reference_ids"],12)?{text(id,200)?;}if !q["selection"].is_null(){text(&q["selection"]["text"],4000)?;text(&q["selection"]["label"],500)?;}}
                    if let Some(v)=r.get("delivery"){choice(v,&["pending","failed","answered"])?;}if let Some(v)=r.get("error"){text(v,1000)?;}
                    if let Some(v)=r.get("web_sources"){for source in array(v,20)?{text(&source["title"],500)?;text(&source["search_query"],500)?;text(&source["url"],2000)?;let url=reqwest::Url::parse(source["url"].as_str().unwrap()).map_err(|_|bad("invalid web URL"))?;if !["https","http"].contains(&url.scheme())||!url.username().is_empty()||url.password().is_some(){return Err(bad("invalid research URL"));}}}
                }
                "brief_proposals"=>{choice(&r["field"],FIELDS)?;text(&r["text"],12000)?;text(&r["reason"],12000)?;choice(&r["decision"],&["pending","accepted","rejected"])?;number(&r["created_at"])?;}
                "scene_notes"=>{for k in ["pov","time_label","purpose","author_summary","notes"]{text(&r[k],12000)?;}choice(&r["status"],&["todo","draft","revising","ready"])?;if !r["chronology"].is_null(){number(&r["chronology"])?;}
                    if let Some(label)=r.get("label"){choice(label,&["red","orange","yellow","green","blue","purple"])?;}
                    if let Some(target)=r.get("target_words"){if !target.as_u64().is_some_and(|n|(1..=1_000_000).contains(&n)){return Err(bad("invalid scene target"));}}}
                "beats"=>{text(&r["title"],500)?;text(&r["description"],12000)?;text(&r["time_label"],12000)?;choice(&r["layer"],&["plan","manuscript"])?;choice(&r["status"],&["planned","drafted","resolved","abandoned"])?;nullable_id(&r["scene_id"])?;nullable_id(&r["thread_id"])?;choice(&r["importance"],&["central","supporting","minor"])?;choice(&r["origin"],&["author","assistant"])?;boolean(&r["accepted"])?;sources(&r["sources"])?;number(&r["created_at"])?;if !r["chronology"].is_null(){number(&r["chronology"])?;}}
                "threads"=>{if let Some(category)=r.get("category"){choice(category,&["open_question"])?;}text(&r["title"],500)?;text(&r["question"],12000)?;text(&r["notes"],12000)?;choice(&r["importance"],&["central","supporting","minor"])?;choice(&r["status"],&["open","resolved","deliberately_open"])?;}
                "links"=>{text(&r["from_scene_id"],200)?;text(&r["to_scene_id"],200)?;if r["from_scene_id"]==r["to_scene_id"]{return Err(bad("dependency needs different scenes"));}choice(&r["kind"],&["causal","emotional","setup_payoff","knowledge","thematic","reframes","converges"])?;text(&r["explanation"],12000)?;nullable_id(&r["thread_id"])?;choice(&r["origin"],&["author","assistant"])?;boolean(&r["accepted"])?;sources(&r["sources"])?;}
                "findings"=>{if let Some(h)=r.get("recheck_history"){for x in array(h,20)?{crate::source_contracts::keys(x,&["root_id","status","author_note","at","reason"])?;text(&x["root_id"],300)?;choice(&x["status"],&["open","acknowledged","addressed","accepted_tradeoff","dismissed"])?;text(&x["author_note"],12000)?;text(&x["reason"],500)?;number(&x["at"])?;}}if let Some(id)=r.get("recheck_root_id"){text(id,300)?;}text(&r["fingerprint"],1000)?;choice(&r["mode"],&["continuity","development","pacing","scene_help"])?;choice(&r["category"],&["contradiction","execution","reader_effect","taste","opportunity"])?;choice(&r["confidence"],&["tentative","supported"])?;choice(&r["status"],&["open","acknowledged","addressed","accepted_tradeoff","dismissed"])?;for k in ["title","assessment","recommendation","tradeoffs","author_note"]{text(&r[k],12000)?;}sources(&r["sources"])?;for sid in array(&r["affected_scene_ids"],50)?{text(sid,200)?;}text(&r["provider"],200)?;number(&r["created_at"])?;}
                "entity_profiles"=>{text(&r["preferred_name"],500)?;text(&r["notes"],12000)?;}
                _=>{}
            }
        }
    }
    if let Some(history)=w.get("review_runs") {
        let mut seen=HashSet::new();
        for run in array(history,100)? {
            text(&run["id"],200)?;if !seen.insert(run["id"].as_str().unwrap_or("")){return Err(bad("duplicate review run"));}
            choice(&run["mode"],&["continuity","development","pacing","scene_help"])?;
            choice(&run["outcome"],&["completed","failed","cancelled","stale"])?;
            text(&run["provider"],200)?;text(&run["instruction"],3000)?;text(&run["assessment"],12000)?;
            for k in ["created_at","completed_at","workspace_revision","structure_revision"]{if !run[k].as_i64().is_some_and(|n|n>=0){return Err(bad("invalid review metadata"));}}
            let mut ids=HashSet::new();for source in array(&run["sources"],12)?{
                text(&source["scene_id"],200)?;let sid=source["scene_id"].as_str().unwrap_or("");
                if sid.is_empty()||!ids.insert(sid)||!source["revision"].as_i64().is_some_and(|n|n>0)||!source["content_hash"].as_str().is_some_and(|h|h.len()==64&&h.bytes().all(|b|b.is_ascii_hexdigit()&&!b.is_ascii_uppercase())){return Err(bad("invalid reviewed source"));}
            }
            for finding in array(&run["finding_ids"],12)?{text(finding,200)?;}
        }
    }
    let p=&w["preferences"];if p.get("authority_contract_version").is_some_and(|v|v.as_u64()!=Some(1)){return Err(bad("unsupported assistant permission scope"));}if let Some(zone)=p.get("progress_timezone"){text(zone,100)?;}for key in ["recognize_chapter_headings","pause_help","assistant_enabled"]{if let Some(value)=p.get(key){boolean(value)?;}}choice(&p["feedback"],&["requested","chapter_end"])?;boolean(&p["preserve_fragments"])?;boolean(&p["preserve_voice"])?;text(&p["custom_rules"],12000)?;choice(&p["line_spacing"],&["comfortable","spacious"])?;
    for k in ["target_words","daily_goal"]{if !p[k].as_u64().is_some_and(|n|n<=10_000_000){return Err(bad("invalid word goal"));}}
    boolean(&w["onboarding_complete"])?; Ok(())
}
pub fn validate_sources(conn:&Connection,w:&Value)->Result<(),RepoError>{
    crate::conversation::validate_messages(conn,w)?;
    crate::source_contracts::validate_workspace_sources(conn,w)?;
    crate::documentation::validate_sources(conn,w)?;
    crate::writing_tools::validate_sources(conn,w)?;
    let project=repo::get_project(conn)?;
    let scenes=repo::list_scenes(conn)?;let scene_ids:HashSet<&str>=scenes.iter().map(|s|s.scene_id.as_str()).collect();
    let entities=repo::list_entities(conn)?;let entity_ids:HashSet<&str>=entities.iter().map(|e|e.entity_id.as_str()).collect();
    for n in array(&w["scene_notes"],2000)? {if !scene_ids.contains(n["scene_id"].as_str().unwrap_or("")){return Err(bad("scene note references an unknown scene"));}}
    for p in array(&w["entity_profiles"],2000)? {if !entity_ids.contains(p["entity_id"].as_str().unwrap_or("")){return Err(bad("profile references an unknown entity"));}}
    let threads:HashSet<&str>=array(&w["threads"],2000)?.iter().filter_map(|x|x["id"].as_str()).collect();
    if let Some(history)=w.get("review_runs") {for run in array(history,100)? {for source in array(&run["sources"],12)? {
        let snapshot=repo::get_snapshot(conn,source["scene_id"].as_str().unwrap_or(""),source["revision"].as_i64().unwrap_or(-1))?;
        if source["content_hash"].as_str()!=Some(snapshot.content_hash.as_str()){return Err(bad("review source hash mismatch"));}
    }}}
    for key in ["beats","links","findings"] {for record in array(&w[key],2000)?{
        if let Some(thread)=record["thread_id"].as_str(){if !threads.contains(thread){return Err(bad("unknown story thread"));}}
        for k in ["scene_id","from_scene_id","to_scene_id"]{if let Some(sid)=record[k].as_str(){if !scene_ids.contains(sid){return Err(bad("unknown scene link"));}}}
        if let Some(ids)=record["affected_scene_ids"].as_array(){for sid in ids {if !scene_ids.contains(sid.as_str().unwrap_or("")){return Err(bad("unknown affected scene"));}}}
        for anchor in array(&record["sources"],30)?{
            let sid=anchor["scene_id"].as_str().ok_or_else(||bad("missing source"))?;
            let revision=anchor["scene_revision"].as_i64().ok_or_else(||bad("missing revision"))?;
            let snap=repo::get_snapshot(conn,sid,revision)?;
            if !repo::valid_import_anchor(anchor,&snap,&project.project_id){return Err(bad("source does not match its immutable passage"));}
        }
    }} Ok(())
}
pub fn load(conn:&Connection)->Result<Envelope,RepoError>{
    let row:Option<(i64,String)>=conn.query_row("SELECT revision,document FROM author_workspace WHERE project_id=?1",[repo::get_project(conn)?.project_id],|r|Ok((r.get(0)?,r.get(1)?))).optional()?;
    match row {None=>Ok(Envelope{revision:0,document:empty()}),Some((revision,raw))=>{let mut document:Value=serde_json::from_str(&raw).map_err(|_|bad("invalid stored workspace"))?;if let Some(object)=document.as_object_mut(){object.entry("documentation").or_insert_with(crate::documentation::empty);object.entry("review_runs").or_insert_with(||json!([]));object.entry("mechanics_runs").or_insert_with(||json!([]));object.entry("chapter_summaries").or_insert_with(||json!([]));}validate(&document)?;Ok(Envelope{revision,document})}}
}
pub fn save(conn:&Connection,expected:i64,document:Value)->Result<Envelope,RepoError>{
    validate(&document)?;let tx=conn.unchecked_transaction()?;
    let current=load(&tx)?;if expected!=current.revision{return Err(RepoError::StaleWrite{expected,stored:current.revision});}
    crate::documentation::preserve_references(&current.document,&document)?;crate::source_contracts::preserve_message_identity(&current.document,&document)?;validate_sources(&tx,&document)?;let next=expected.checked_add(1).ok_or_else(||bad("workspace revision exhausted"))?;
    tx.execute("INSERT INTO author_workspace(project_id,revision,document,updated_at) VALUES(?1,?2,?3,?4) ON CONFLICT(project_id) DO UPDATE SET revision=excluded.revision,document=excluded.document,updated_at=excluded.updated_at",params![repo::get_project(&tx)?.project_id,next,document.to_string(),crate::domain::now_ms()])?;
    crate::maintenance::capture_decisions(&tx,&current,&Envelope{revision:next,document:document.clone()})?;
    tx.commit()?;Ok(Envelope{revision:next,document})
}

/// A review reads exactly the saved versions displayed in the scope picker.
#[derive(Clone,Serialize,Deserialize)]
#[serde(deny_unknown_fields)]
pub struct SceneRef { pub scene_id:String,pub revision:i64,pub content_hash:String }
#[derive(Clone)]
pub struct ReviewBoundary {pub workspace_revision:i64,pub structure_revision:i64,pub sources:Vec<SceneRef>}
pub fn check_review(conn:&Connection,b:&ReviewBoundary)->Result<(),RepoError>{
    if load(conn)?.revision!=b.workspace_revision||repo::get_project(conn)?.structure_revision!=b.structure_revision{return Err(RepoError::Conflict("review context changed; capture a fresh review".into()));}
    let scenes=repo::list_scenes(conn)?;
    for source in &b.sources {if !scenes.iter().any(|s|!s.deleted&&s.scene_id==source.scene_id&&s.revision==source.revision&&(s.content_hash.as_deref()==Some(source.content_hash.as_str())||(source.revision==0&&source.content_hash.is_empty()&&s.content_hash.is_none()))){return Err(RepoError::Conflict("reviewed scene changed; capture a fresh review".into()));}}
    Ok(())
}
// Reading selected sources and supplying context are different scopes. Keep
// supporting context bounded, mark excerpts, and never cite overview-only prose.
fn excerpt(v:&Value,limit:usize)->String {let t=v.as_str().unwrap_or("");let n=t.chars().count();let mut out=t.chars().take(limit).collect::<String>();if n>limit {out.push_str(" [excerpt; remainder omitted]");}out}
fn bounded_context(rows:Vec<Value>,count:usize,bytes:usize)->Vec<Value>{
    let mut used=0;let mut result=Vec::new();
    for row in rows {if result.len()>=count{break;}let size=row.to_string().len();if used+size>bytes{continue;}used+=size;result.push(row);}
    result
}
pub fn review_payload(conn:&Connection,mode:&str,instruction:&str,b:&ReviewBoundary)->Result<Value,RepoError>{review_payload_scoped(conn,mode,instruction,b,None)}
pub fn review_payload_scoped(conn:&Connection,mode:&str,instruction:&str,b:&ReviewBoundary,reference_scope:Option<&[crate::documentation::ReferenceSlice]>)->Result<Value,RepoError>{
    if !["onboarding","conversation","documentation","scene_help","continuity","development","pacing"].contains(&mode)||instruction.encode_utf16().count()>3000||instruction.contains('\0')||b.sources.len()>12{return Err(bad("invalid review scope"));}
    if !["onboarding","conversation","documentation"].contains(&mode)&&b.sources.is_empty(){return Err(bad("choose at least one saved scene"));}
    check_review(conn,b)?;
    let mut seen=HashSet::new();let mut units=0usize;let mut sources=Vec::new();
    let scenes=repo::list_scenes(conn)?;
    for source in &b.sources {
        if !seen.insert(&source.scene_id){return Err(bad("duplicate review scene"));}
        let snapshot=repo::get_snapshot(conn,&source.scene_id,source.revision)?;
        let (_,_,blocks)=crate::docprofile::validate_and_project(&snapshot.head_json)?;
        units+=blocks.iter().map(|(_,text)|text.encode_utf16().count()).sum::<usize>();
        if units>80000{return Err(bad("review scope exceeds 80,000 UTF-16 units"));}
        let title=scenes.iter().find(|s|s.scene_id==source.scene_id).map(|s|s.title.as_str()).unwrap_or("");
        sources.push(json!({"scene_id":source.scene_id,"title":title,"blocks":blocks.into_iter().map(|(id,text)|json!({"id":id,"text":text})).collect::<Vec<_>>()}));
    }
    let envelope=load(conn)?;let context_document=crate::reference_library::context_view(&envelope.document);let w=&context_document;
    // No automatic full-book upload. Prioritize selected scenes and their
    // recorded connections before the bounded summary/notes context.
    let chapters=repo::list_chapters(conn)?;let summaries=repo::list_summaries(conn)?;
    let mut ordered=scenes.iter().filter(|s|!s.deleted).collect::<Vec<_>>();
    ordered.sort_by_key(|s|(chapters.iter().find(|c|c.chapter_id==s.chapter_id).map(|c|c.order_index).unwrap_or(i64::MAX),s.order_index));
    let selected=b.sources.iter().map(|s|s.scene_id.as_str()).collect::<HashSet<_>>();
    let mut related=selected.clone();
    for link in array(&w["links"],2000)? {if link["accepted"]==true {
        let a=link["from_scene_id"].as_str().unwrap_or("");let z=link["to_scene_id"].as_str().unwrap_or("");
        if selected.contains(a)||selected.contains(z){related.insert(a);related.insert(z);}
    }}
    let mut candidates=ordered.iter().enumerate().collect::<Vec<_>>();
    candidates.sort_by_key(|(index,s)|(!selected.contains(s.scene_id.as_str()),!related.contains(s.scene_id.as_str()),*index));
    let overview=if mode=="onboarding"{Vec::new()}else{bounded_context(candidates.into_iter().map(|(index,s)|{
        let summary=summaries.iter().filter(|x|x.scene_id==s.scene_id&&!x.stale&&x.input_revision==s.revision).max_by_key(|x|x.created_at).map(|x|excerpt(&Value::String(x.summary.clone()),800));
        json!({"scene_id":s.scene_id,"manuscript_index":index,"chapter":chapters.iter().find(|c|c.chapter_id==s.chapter_id).map(|c|c.title.as_str()),"title":s.title,"summary_excerpt":summary})
    }).collect(),300,60000)};
    let conversation=if ["onboarding","conversation","documentation"].contains(&mode){bounded_context(array(&w["messages"],2000)?.iter().rev().take(20).rev().map(|m|json!({"role":m["role"],"text":excerpt(&m["text"],3000)})).collect(),20,30000)}else{Vec::new()};
    let decisions=bounded_context(array(&w["findings"],2000)?.iter().rev().filter(|f|f["status"]!="open").map(|f|json!({"title":excerpt(&f["title"],300),"decision":f["status"],"author_note":excerpt(&f["author_note"],900)})).collect(),100,30000);
    let mut fact_candidates=if mode=="onboarding"{Vec::new()}else{repo::list_facts(conn)?.into_iter().filter(|f|!f.stale&&f.review_status!="superseded").collect::<Vec<_>>()};
    fact_candidates.sort_by_key(|f|!related.contains(f.scene_id.as_str()));let fact_total=fact_candidates.len();
    let facts=bounded_context(fact_candidates.into_iter().map(|f|json!({"fact_id":f.fact_id,"subject_entity_id":f.subject_entity_id,"subject":f.subject_name,"predicate":f.predicate,"extracted_value":excerpt(&json!(f.value),700),"author_value":if let Some(value)=f.author_value {json!(excerpt(&json!(value),700))}else{Value::Null},"scope":f.epistemic_scope,"holder_entity_id":f.holder_entity_id,"time_label":f.time_label,"review_status":f.review_status})).collect(),200,40000);
    let mut note_candidates=array(&w["scene_notes"],2000)?.iter().collect::<Vec<_>>();
    note_candidates.sort_by_key(|n|!related.contains(n["scene_id"].as_str().unwrap_or("")));
    let notes=if mode=="onboarding"{Vec::new()}else{bounded_context(note_candidates.into_iter().map(|n|json!({"scene_id":n["scene_id"],"pov":excerpt(&n["pov"],200),"time_label":excerpt(&n["time_label"],200),"purpose":excerpt(&n["purpose"],500),"author_summary":excerpt(&n["author_summary"],800),"notes":excerpt(&n["notes"],800)})).collect(),60,30000)};
    let mut beat_candidates=array(&w["beats"],2000)?.iter().collect::<Vec<_>>();
    beat_candidates.sort_by_key(|v|(!related.contains(v["scene_id"].as_str().unwrap_or("")),v["importance"]!="central"));
    let beats=bounded_context(beat_candidates.into_iter().map(|v|json!({"id":v["id"],"title":v["title"],"description":excerpt(&v["description"],900),"scene_id":v["scene_id"],"thread_id":v["thread_id"],"layer":v["layer"],"status":v["status"],"importance":v["importance"],"accepted":v["accepted"],"time_label":excerpt(&v["time_label"],200)})).collect(),100,35000);
    let mut link_candidates=array(&w["links"],2000)?.iter().collect::<Vec<_>>();
    link_candidates.sort_by_key(|v|!(related.contains(v["from_scene_id"].as_str().unwrap_or(""))||related.contains(v["to_scene_id"].as_str().unwrap_or(""))));
    let links=bounded_context(link_candidates.into_iter().map(|v|json!({"id":v["id"],"thread_id":v["thread_id"],"from_scene_id":v["from_scene_id"],"to_scene_id":v["to_scene_id"],"kind":v["kind"],"accepted":v["accepted"],"explanation":excerpt(&v["explanation"],800)})).collect(),150,30000);
    let threads=bounded_context(array(&w["threads"],2000)?.iter().map(|v|json!({"id":v["id"],"category":v["category"],"title":v["title"],"question":excerpt(&v["question"],600),"importance":v["importance"],"status":v["status"],"notes":excerpt(&v["notes"],600)})).collect(),100,20000);
    let brief=w["brief"].as_object().ok_or_else(||bad("missing brief"))?.iter().map(|(key,v)|(key.clone(),json!({"text":excerpt(&v["text"],2000),"status":v["status"],"origin":v["origin"]}))).collect::<serde_json::Map<_,_>>();
    let coverage=json!({"selected_full_scenes":sources.len(),"overview_included":overview.len(),"overview_total":ordered.len(),"notes_included":notes.len(),"notes_total":w["scene_notes"].as_array().map_or(0,Vec::len),"beats_included":beats.len(),"beats_total":w["beats"].as_array().map_or(0,Vec::len),"links_included":links.len(),"links_total":w["links"].as_array().map_or(0,Vec::len),"lore_included":facts.len(),"lore_total":fact_total,"context_is_bounded_excerpts":true,"only_selected_full_scenes_may_be_cited":true});
    let references=crate::documentation::scoped_references(w,reference_scope)?;
    let reference_units=references.iter().map(|r|r["text"].as_str().unwrap_or("").encode_utf16().count()).sum::<usize>();
    let library_units=w["documentation"]["references"].as_array().map(|rs|rs.iter().filter(|r|crate::reference_library::is_current(w,r)).map(|r|r["text"].as_str().unwrap_or("").encode_utf16().count()).sum::<usize>()).unwrap_or(0);
    let entities=repo::list_entities(conn)?.into_iter().map(|e|json!({"id":e.entity_id,"name":e.name,"kind":e.kind,"aliases":e.aliases,"identity_target":e.identity_target})).take(300).collect::<Vec<_>>();
    let notebook_cards=w["documentation"]["cards"].as_array().cloned().unwrap_or_default();
    let clarifications=w["documentation"]["clarifications"].as_array().cloned().unwrap_or_default();
    let open_questions=threads.iter().filter(|t|t["category"]=="open_question").cloned().collect::<Vec<_>>();
    let plot_threads=threads.into_iter().filter(|t|t["category"]!="open_question").collect::<Vec<_>>();
    let payload=json!({"mode":mode,"author_instruction":instruction,"reference_documents":references,"reference_coverage":{"included_utf16":reference_units,"total_utf16":library_units,"bounded_excerpts":true},"notebook_cards":bounded_context(notebook_cards,100,50000),"author_clarifications":bounded_context(clarifications,200,40000),"entity_catalog":entities,"selected_scenes":sources,"overview":overview,"overview_total":ordered.len(),"brief":brief,"preferences":w["preferences"],"conversation":conversation,"scene_notes":notes,"planned_and_observed_beats":beats,"threads":plot_threads,"open_questions":open_questions,"narrative_links":links,"settled_editorial_decisions":decisions,"provisional_lore_context":facts,"context_coverage":coverage});
    if payload.to_string().len()>650000{return Err(bad("selected sources and context exceed the byte budget; select fewer scenes"));}
    Ok(payload)
}
