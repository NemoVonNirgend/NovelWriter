//! P06 author-owned preferences. Separate from generated workspace and model input.
use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use std::collections::HashSet;
use crate::domain::RepoError;
fn bad(s:&str)->RepoError{RepoError::Validation(format!("proofreading preferences: {s}"))}
#[derive(Clone,Debug,Serialize,Deserialize,PartialEq)]
#[serde(deny_unknown_fields)]
pub struct GrammarException{pub producer:String,pub rule:String}
#[derive(Clone,Debug,Serialize,Deserialize,PartialEq)]
#[serde(deny_unknown_fields)]
pub struct WatchTerm{pub kind:String,pub text:String}
#[derive(Clone,Debug,Serialize,Deserialize,PartialEq)]
#[serde(deny_unknown_fields)]
pub struct Preferences{pub schema_version:u32,pub spelling_words:Vec<String>,pub grammar_exceptions:Vec<GrammarException>,pub perception_exceptions:Vec<String>,pub custom_watchlist:Vec<WatchTerm>,pub disabled_watch_rules:Vec<String>}
#[derive(Clone,Debug,Serialize,Deserialize,PartialEq)]
#[serde(deny_unknown_fields)]
pub struct Envelope{pub revision:i64,pub preferences:Preferences}
pub fn empty()->Envelope{Envelope{revision:0,preferences:Preferences{schema_version:1,spelling_words:vec![],grammar_exceptions:vec![],perception_exceptions:vec![],custom_watchlist:vec![],disabled_watch_rules:vec![]}}}
fn literal(s:&str,word:bool)->Result<(),RepoError>{
 if s.is_empty()||s.encode_utf16().count()>(if word{80}else{200})||s!=s.trim()||s.contains("  ")||s.chars().any(|c|c.is_control()||c=='\u{feff}'||matches!(c,'\u{202a}'..='\u{202e}'|'\u{2066}'..='\u{2069}')||(c.is_whitespace()&&c!=' '))||!s.chars().any(|c|c.is_alphanumeric()){return Err(bad("invalid word or phrase"));}
 if word&&(s.contains(' ')||s.chars().any(|c|c.is_ascii()&&!(c.is_ascii_alphabetic()||c=='\''||c=='-'))||s.starts_with('\'')||s.starts_with('-')||s.ends_with('\'')||s.ends_with('-')||s.contains("--")||s.contains("''")||s.contains("'-")||s.contains("-'")){return Err(bad("spelling entry must be one word or compound"));}Ok(())
}
fn id(s:&str)->Result<(),RepoError>{if s.is_empty()||s.len()>120||!s.as_bytes()[0].is_ascii_alphanumeric()||!s.bytes().all(|c|c.is_ascii_alphanumeric()||b"_.:/-".contains(&c)){return Err(bad("invalid producer/rule identity"));}Ok(())}
fn strings(xs:&[String],max:usize,check:impl Fn(&str)->Result<(),RepoError>)->Result<(),RepoError>{if xs.len()>max{return Err(bad("list limit exceeded"));}let mut seen=HashSet::new();for x in xs{check(x)?;if !seen.insert(x){return Err(bad("duplicate decision"));}}Ok(())}
pub fn validate(p:&Preferences)->Result<(),RepoError>{
 if p.schema_version!=1{return Err(bad("unsupported schema version"));}
 strings(&p.spelling_words,5000,|x|literal(x,true))?;strings(&p.perception_exceptions,1000,|x|literal(x,false))?;strings(&p.disabled_watch_rules,500,id)?;
 if p.grammar_exceptions.len()>500||p.custom_watchlist.len()>1000{return Err(bad("list limit exceeded"));}
 let mut rules=HashSet::new();for x in &p.grammar_exceptions{id(&x.producer)?;id(&x.rule)?;if !rules.insert((&x.producer,&x.rule)){return Err(bad("duplicate rule"));}}
 let mut terms=HashSet::new();for x in &p.custom_watchlist{if x.kind!="word"&&x.kind!="phrase"{return Err(bad("invalid watch kind"));}literal(&x.text,x.kind=="word")?;if !terms.insert((&x.kind,&x.text)){return Err(bad("duplicate term"));}}Ok(())
}
pub fn validate_envelope(e:&Envelope)->Result<(),RepoError>{if !(0..=9_007_199_254_740_991).contains(&e.revision){return Err(bad("invalid revision"));}validate(&e.preferences)}
pub fn load(c:&Connection)->Result<Envelope,RepoError>{
 let project=crate::repo::get_project(c)?;
 let row=c.query_row("SELECT revision,document FROM proof_preferences WHERE project_id=?1",[&project.project_id],|r|Ok((r.get::<_,i64>(0)?,r.get::<_,String>(1)?))).optional()?;
 let e=match row{None=>empty(),Some((revision,raw))=>Envelope{revision,preferences:serde_json::from_str(&raw).map_err(|_|bad("stored document invalid"))?}};validate_envelope(&e)?;Ok(e)
}
/// Called only by the narrow author preference command. Never updates project
/// timestamps, workspace state, maintenance roots, or scene revisions.
pub fn save(c:&Connection,expected:i64,p:Preferences)->Result<Envelope,RepoError>{
 validate(&p)?;let tx=c.unchecked_transaction()?;let current=load(&tx)?;
 if current.revision!=expected{return Err(RepoError::StaleWrite{stored:current.revision,expected});}
 if current.preferences==p{tx.commit()?;return Ok(current);}
 if expected>=9_007_199_254_740_991{return Err(bad("revision exhausted"));}
 let e=Envelope{revision:expected+1,preferences:p};write(&tx,&e)?;tx.commit()?;Ok(e)
}
/// Import caller owns the outer transaction.
pub fn write(c:&Connection,e:&Envelope)->Result<(),RepoError>{
 validate_envelope(e)?;let project=crate::repo::get_project(c)?;let raw=serde_json::to_string(&e.preferences).map_err(|_|bad("serialization failed"))?;
 c.execute("INSERT INTO proof_preferences(project_id,revision,document) VALUES(?1,?2,?3) ON CONFLICT(project_id) DO UPDATE SET revision=excluded.revision,document=excluded.document",params![project.project_id,e.revision,raw])?;Ok(())
}
