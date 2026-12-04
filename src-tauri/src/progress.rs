//! Saved-revision activity and explicit focus intervals. No text leaves the device.
use rusqlite::{params,Connection,OptionalExtension};
use serde::{Deserialize,Serialize};
use crate::domain::{RepoError,now_ms};
fn bad(s:&str)->RepoError{RepoError::Validation(format!("progress: {s}"))}
#[derive(Clone,Debug,Serialize,Deserialize)]
#[serde(deny_unknown_fields)]
pub struct WritingActivity {pub id:String,pub scene_id:String,pub revision:i64,pub recorded_at:i64,pub before_words:i64,pub after_words:i64,pub origin:String}
#[derive(Clone,Debug,Serialize,Deserialize,PartialEq)]
#[serde(deny_unknown_fields)]
pub struct FocusInterval {pub id:String,pub session_id:String,pub started_at:i64,pub ended_at:i64}
#[derive(Deserialize,Serialize)]
#[serde(deny_unknown_fields)]
pub struct Cursor {pub recorded_at:i64,pub id:String}
#[derive(Serialize)]
pub struct ActivityPage {pub events:Vec<WritingActivity>,pub next_cursor:Option<Cursor>}
#[derive(Serialize)]
pub struct FocusPage {pub intervals:Vec<FocusInterval>,pub truncated:bool}
/// Match the existing JS whitespace-token word count, including BOM but not NEL.
pub fn word_count(text:&str)->i64{text.split(|c:char|matches!(c,'\u{0009}'..='\u{000d}'|'\u{0020}'|'\u{00a0}'|'\u{1680}'|'\u{2000}'..='\u{200a}'|'\u{2028}'|'\u{2029}'|'\u{202f}'|'\u{205f}'|'\u{3000}'|'\u{feff}')).filter(|s|!s.is_empty()).count() as i64}
fn read_event(r:&rusqlite::Row<'_>)->rusqlite::Result<WritingActivity>{Ok(WritingActivity{id:r.get(0)?,scene_id:r.get(1)?,revision:r.get(2)?,recorded_at:r.get(3)?,before_words:r.get(4)?,after_words:r.get(5)?,origin:r.get(6)?})}
fn read_focus(r:&rusqlite::Row<'_>)->rusqlite::Result<FocusInterval>{Ok(FocusInterval{id:r.get(0)?,session_id:r.get(1)?,started_at:r.get(2)?,ended_at:r.get(3)?})}
pub fn record_edit(conn:&Connection,scene_id:&str,revision:i64,at:i64,before:&str,after:&str)->Result<(),RepoError>{
    conn.execute("INSERT INTO writing_activity(id,scene_id,revision,recorded_at,before_words,after_words,origin) VALUES(?1,?2,?3,?4,?5,?6,'edit')",params![format!("edit:{scene_id}:{revision}"),scene_id,revision,at,word_count(before),word_count(after)])?;Ok(())
}
pub fn activity(conn:&Connection,since:i64,until:i64,cursor:Option<Cursor>)->Result<ActivityPage,RepoError>{
    if since<0||until<since{return Err(bad("invalid date range"));}
    let mut stmt=conn.prepare("SELECT id,scene_id,revision,recorded_at,before_words,after_words,origin FROM writing_activity WHERE recorded_at>=?1 AND recorded_at<=?2 AND (?3 IS NULL OR recorded_at<?3 OR (recorded_at=?3 AND id<?4)) ORDER BY recorded_at DESC,id DESC LIMIT 1001")?;
    let mut events=stmt.query_map(params![since,until,cursor.as_ref().map(|c|c.recorded_at),cursor.as_ref().map(|c|c.id.as_str())],read_event)?.collect::<Result<Vec<_>,_>>()?;
    let more=events.len()>1000;events.truncate(1000);let next_cursor=if more{events.last().map(|e|Cursor{recorded_at:e.recorded_at,id:e.id.clone()})}else{None};Ok(ActivityPage{events,next_cursor})
}
pub fn focus(conn:&Connection,since:i64,until:i64)->Result<FocusPage,RepoError>{
    if since<0||until<since{return Err(bad("invalid date range"));}
    let mut stmt=conn.prepare("SELECT id,session_id,started_at,ended_at FROM focus_interval WHERE ended_at>?1 AND started_at<?2 ORDER BY started_at LIMIT 100001")?;
    let mut intervals=stmt.query_map(params![since,until],read_focus)?.collect::<Result<Vec<_>,_>>()?;
    let truncated=intervals.len()>100000;intervals.truncate(100000);Ok(FocusPage{intervals,truncated})
}
pub fn validate_focus(i:&FocusInterval)->Result<(),RepoError>{
    if i.id.is_empty()||i.id.len()>200||i.session_id.is_empty()||i.session_id.len()>200||i.started_at<0||i.ended_at<=i.started_at||i.ended_at-i.started_at>60000||i.ended_at>now_ms()+5000{return Err(bad("invalid focus interval"));}Ok(())
}
pub fn record_focus(conn:&Connection,i:&FocusInterval)->Result<(),RepoError>{
    validate_focus(i)?;let tx=conn.unchecked_transaction()?;
    let prior=tx.query_row("SELECT id,session_id,started_at,ended_at FROM focus_interval WHERE id=?1",[&i.id],read_focus).optional()?;
    if let Some(old)=prior{if &old!=i{return Err(RepoError::Conflict("focus interval identity reused".into()));}return Ok(());}
    let overlaps:i64=tx.query_row("SELECT COUNT(*) FROM focus_interval WHERE started_at<?1 AND ended_at>?2",params![i.ended_at,i.started_at],|r|r.get(0))?;
    if overlaps>0{return Err(RepoError::Conflict("focus intervals overlap".into()));}
    tx.execute("INSERT INTO focus_interval(id,session_id,started_at,ended_at) VALUES(?1,?2,?3,?4)",params![i.id,i.session_id,i.started_at,i.ended_at])?;tx.commit()?;Ok(())
}
pub fn all_activity(conn:&Connection)->Result<Vec<WritingActivity>,RepoError>{let mut s=conn.prepare("SELECT id,scene_id,revision,recorded_at,before_words,after_words,origin FROM writing_activity ORDER BY recorded_at,id")?;let rows=s.query_map([],read_event)?.collect::<Result<Vec<_>,_>>()?;Ok(rows)}
pub fn all_focus(conn:&Connection)->Result<Vec<FocusInterval>,RepoError>{let mut s=conn.prepare("SELECT id,session_id,started_at,ended_at FROM focus_interval ORDER BY started_at")?;let rows=s.query_map([],read_focus)?.collect::<Result<Vec<_>,_>>()?;Ok(rows)}
/// A portable bundle preserves history; importing does not manufacture activity.
pub fn validate_import(events:&[WritingActivity],intervals:&[FocusInterval],snapshots:&[crate::domain::SceneSnapshot])->Result<(),RepoError>{
    if events.len()>1_000_000||intervals.len()>1_000_000{return Err(bad("history exceeds the supported import bound"));}
    let lookup=snapshots.iter().map(|s|((s.scene_id.as_str(),s.revision),s)).collect::<std::collections::HashMap<_,_>>();
    let mut ids=std::collections::HashSet::new();let mut versions=std::collections::HashSet::new();
    for e in events{
      if e.id.is_empty()||e.id.len()>400||e.scene_id.is_empty()||e.scene_id.len()>200||e.revision<1||e.recorded_at<0||e.recorded_at>8_640_000_000_000_000||e.before_words<0||e.after_words<0||e.before_words>10_000_000||e.after_words>10_000_000||e.origin!="edit"||!ids.insert(&e.id)||!versions.insert((&e.scene_id,e.revision)){return Err(bad("invalid or duplicate activity"));}
      let snap=lookup.get(&(e.scene_id.as_str(),e.revision)).ok_or_else(||bad("activity snapshot missing"))?;
      let before=if e.revision==1{0}else{word_count(&lookup.get(&(e.scene_id.as_str(),e.revision-1)).ok_or_else(||bad("prior activity snapshot missing"))?.plain_text)};
      if word_count(&snap.plain_text)!=e.after_words||before!=e.before_words{return Err(bad("activity word counts do not match snapshots"));}
    }
    let mut ids=std::collections::HashSet::new();let mut sorted=intervals.iter().collect::<Vec<_>>();sorted.sort_by_key(|i|i.started_at);let mut last=0;
    for i in sorted{validate_focus(i)?;if !ids.insert(&i.id)||i.started_at<last{return Err(bad("duplicate or overlapping focus intervals"));}last=i.ended_at;}
    Ok(())
}
pub fn import(conn:&Connection,events:&[WritingActivity],intervals:&[FocusInterval])->Result<(),RepoError>{
    for e in events{conn.execute("INSERT INTO writing_activity(id,scene_id,revision,recorded_at,before_words,after_words,origin) VALUES(?1,?2,?3,?4,?5,?6,?7)",params![e.id,e.scene_id,e.revision,e.recorded_at,e.before_words,e.after_words,e.origin])?;}
    for i in intervals{conn.execute("INSERT INTO focus_interval(id,session_id,started_at,ended_at) VALUES(?1,?2,?3,?4)",params![i.id,i.session_id,i.started_at,i.ended_at])?;}Ok(())
}
