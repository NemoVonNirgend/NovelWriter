//! Explicitly enabled local diagnostics. Credentials and HTTP headers are never logged.
use std::{collections::HashMap,fs::{self,File,OpenOptions},io::{BufWriter,Write},path::PathBuf,sync::{Arc,Mutex,OnceLock},time::{Instant,SystemTime,UNIX_EPOCH}};
#[cfg(unix)]use std::os::unix::fs::OpenOptionsExt;
use serde::Serialize;
use serde_json::{json,Value};
#[derive(Clone,Serialize)]pub struct Status{pub enabled:bool,pub folder:String,pub latest_file:Option<String>,pub error:Option<String>}
#[derive(Default)]struct Config{root:Option<PathBuf>,enabled:bool,error:Option<String>,links:HashMap<String,String>,runs:HashMap<String,Arc<RequestLog>>,latest:Option<String>}
fn config()->&'static Mutex<Config>{static C:OnceLock<Mutex<Config>>=OnceLock::new();C.get_or_init(||Mutex::new(Config::default()))}
fn stamp()->u128{SystemTime::now().duration_since(UNIX_EPOCH).unwrap_or_default().as_millis()}
fn valid(s:&str)->bool{!s.is_empty()&&s.len()<=120&&s.bytes().all(|b|b.is_ascii_alphanumeric()||b"-_:".contains(&b))}
fn initialize(root:PathBuf){let mut c=config().lock().unwrap();if c.root.as_ref()!=Some(&root){c.enabled=root.join("enabled").exists();c.root=Some(root);c.runs.clear();c.latest=None;c.error=None;}}
pub fn status(root:PathBuf)->Status{initialize(root);let c=config().lock().unwrap();Status{enabled:c.enabled,folder:c.root.as_ref().unwrap().to_string_lossy().into(),latest_file:c.latest.clone(),error:c.error.clone()}}
pub fn set(root:PathBuf,enabled:bool)->Result<Status,String>{initialize(root.clone());fs::create_dir_all(&root).map_err(|e|e.to_string())?;let flag=root.join("enabled");if enabled{fs::write(&flag,b"Local provider reasoning and tool diagnostics enabled\n").map_err(|e|e.to_string())?;}else if flag.exists(){fs::remove_file(&flag).map_err(|e|e.to_string())?;}
 {let mut c=config().lock().unwrap();c.enabled=enabled;c.error=None;if !enabled{c.runs.clear();}}
 Ok(status(root))}
pub fn link(request:&str,run:Option<&str>){if let Some(run)=run.filter(|s|valid(s)){let mut c=config().lock().unwrap();if c.links.len()>256{c.links.clear();}c.links.insert(request.into(),run.into());}}
struct Writer{events:BufWriter<File>,reasoning:BufWriter<File>,last_flush:Instant,bytes:usize,request:String,failed:bool}
pub struct RequestLog{writer:Mutex<Writer>,started:Instant,pub path:PathBuf}
impl RequestLog{
 fn new(root:&PathBuf,run:&str)->std::io::Result<Self>{fs::create_dir_all(root)?;static SEQ:std::sync::atomic::AtomicU64=std::sync::atomic::AtomicU64::new(0);let stem=format!("ai-{}-{}-{}",stamp(),std::process::id(),SEQ.fetch_add(1,std::sync::atomic::Ordering::Relaxed));let path=root.join(format!("{stem}.jsonl"));
  let mut options=OpenOptions::new();options.write(true).create_new(true);#[cfg(unix)]options.mode(0o600);
  let file=options.open(&path)?;let text=options.open(root.join(format!("{stem}.reasoning.txt")))?;
  let log=Self{writer:Mutex::new(Writer{events:BufWriter::new(file),reasoning:BufWriter::new(text),last_flush:Instant::now(),bytes:0,request:String::new(),failed:false}),started:Instant::now(),path};log.event("run_start",json!({"run_id":run,"started_at_ms":stamp()}));Ok(log)
 }
 pub fn request(&self,id:&str){if let Ok(mut w)=self.writer.lock(){w.request=id.into();}}
 pub fn event(&self,kind:&str,data:Value){
  if !config().lock().unwrap().enabled{return;}
  let Ok(mut w)=self.writer.lock()else{return};if w.failed||w.bytes>64*1024*1024{return;}
  let line=json!({"at_ms":stamp(),"elapsed_ms":self.started.elapsed().as_millis(),"request_id":w.request,"event":kind,"data":data}).to_string()+"\n";
  w.bytes+=line.len();let result=(||->std::io::Result<()>{w.events.write_all(line.as_bytes())?;
   if kind=="reasoning"{if let Some(text)=data["text"].as_str(){w.reasoning.write_all(text.as_bytes())?;}}
   if kind=="request_start"{let header=format!("\n\n=== {} · {} ===\n",w.request,data["model"].as_str().unwrap_or("model"));w.reasoning.write_all(header.as_bytes())?;}
   if w.last_flush.elapsed().as_secs()>=1||kind!="reasoning"{w.events.flush()?;w.reasoning.flush()?;w.last_flush=Instant::now();}Ok(())})();
  if let Err(error)=result{w.failed=true;drop(w);config().lock().unwrap().error=Some(error.to_string());}
 }
}
pub fn logger(root:PathBuf,run:&str)->Option<Arc<RequestLog>>{initialize(root.clone());if !valid(run){return None;}
 {let c=config().lock().unwrap();if !c.enabled{return None;}if let Some(log)=c.runs.get(run){return Some(log.clone());}}
 match RequestLog::new(&root,run){Ok(log)=>{let log=Arc::new(log);let mut c=config().lock().unwrap();c.latest=Some(log.path.to_string_lossy().into());if c.runs.len()>=16{c.runs.clear();}c.runs.insert(run.into(),log.clone());Some(log)},Err(e)=>{config().lock().unwrap().error=Some(e.to_string());None}}
}
pub fn for_request(root:PathBuf,request:&str)->Option<Arc<RequestLog>>{let run=config().lock().unwrap().links.remove(request).unwrap_or_else(||format!("request-{request}"));let log=logger(root,&run)?;log.request(request);Some(log)}
pub fn event(root:PathBuf,run:&str,kind:&str,data:Value)->Result<(),String>{if !["tool_call","tool_result","run_error","run_complete"].contains(&kind)||data.to_string().len()>100000{return Err("Invalid diagnostic event".into());}if let Some(log)=logger(root,run){log.event(kind,data);}Ok(())}
