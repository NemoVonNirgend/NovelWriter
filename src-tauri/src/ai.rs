//! Narrow, project-scoped AI capability. No generic URL/body/credential command.
//! A request is prepared (no network), then run using a native ticket. Native
//! cancellation removes that ticket and aborts the future. Revocation is checked
//! again on completion, independent of the transport's cancellation behavior.
use futures_util::future::{AbortHandle, AbortRegistration, Abortable};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{collections::{HashMap,HashSet}, future::Future, sync::{Arc, Mutex}, time::{Duration, Instant}};

const CONTRACT: &str = include_str!("../../shared/provider-contract.json");
const MAX_REQUESTS: usize = 2;
const MAX_RESPONSE: usize = 800_000;
const PREPARE_TTL: Duration = Duration::from_secs(60);
const RUNTIME: &str = include_str!("../../shared/ai-runtime.json");
pub(crate) fn runtime_ms(key: &str) -> u64 {
    serde_json::from_str::<Value>(RUNTIME).expect("bundled AI runtime limits")[key].as_u64().expect("positive runtime limit")
}

#[derive(Debug, Clone, Serialize)]
pub struct AiError { pub code: &'static str, pub message: &'static str, pub retryable: bool }
impl AiError {
    pub fn config() -> Self { Self { code:"configuration", message:"The native connection or project permission is not valid.", retryable:false } }
    pub fn cancelled() -> Self { Self { code:"cancelled", message:"Request cancelled or its permission was revoked.", retryable:false } }
    fn schema() -> Self { Self { code:"schema", message:"Input or output exceeds the supported format or size.", retryable:false } }
    fn transport() -> Self { Self { code:"transport", message:"Native provider transport failed.", retryable:true } }
    pub fn storage() -> Self { Self { code:"configuration", message:"The native connection state is unavailable.", retryable:false } }
}
#[derive(Clone, Serialize)]
pub struct PublicConnection { pub config_id:String, pub endpoint:String, pub provider:&'static str, pub provider_label:&'static str, pub model:String }
#[derive(Debug, Clone, Deserialize, Serialize, PartialEq, Eq)]
#[serde(tag="kind", rename_all="snake_case", deny_unknown_fields)]
pub enum AnalysisScope { Project, Scene { scene_id:String, revision:i64 } }
/// Advanced mode: a different service/model for one kind of work. Tasks
/// without a route use the main connection. Routes never grant permission;
/// they only choose where an already-authorized request is sent.
pub const TASKS: [&str;5] = ["chat","reading","editing","proofreading","summaries"];
struct Route { model:String, key:Arc<String>, endpoint:crate::providers::Endpoint }
#[derive(Clone, Serialize)]
pub struct PublicRoute { pub task:&'static str, pub provider:&'static str, pub provider_label:&'static str, pub endpoint:String, pub model:String }
pub struct RouteSpec { pub task:String, pub endpoint:crate::providers::Endpoint, pub model:String, pub key:String }
#[derive(Serialize)]
pub struct AiStatus {
    pub web_search_available:bool,
    pub routes:Vec<PublicRoute>,
    pub credential_available:bool, pub connection:Option<PublicConnection>,
    pub analysis_scope:Option<AnalysisScope>, pub revisions_enabled:bool, pub workspace_enabled:bool, pub active_requests:usize, pub writing_tools:Value,
}
#[derive(Clone, Serialize)]
pub struct ChatResponse { pub status:u16, pub headers:HashMap<String,String>, pub text:String }
#[derive(Serialize)]
pub struct Ticket { pub request_id:String }
struct Config { id:String, epoch:u64, model:String, key:Arc<String>, endpoint:crate::providers::Endpoint }
struct Grant { id:String, scope:AnalysisScope }
#[derive(Clone)]
enum Permission { Analysis(String), Revision, Workspace, Writing{task:String,automatic:bool} }
#[derive(Clone)]
pub struct Source { pub scene_id:String, pub revision:i64, pub hash:String }
// Deliberately neither Debug nor Serialize: credentials cannot become an IPC
// return value or an accidental debug dump. No key is written to a project.
struct PreparedHttp { key:Arc<String>, body:Value, endpoint:crate::providers::Endpoint }
struct Request {
    epoch:u64, config_id:String, permission:Permission, source:Option<Source>, workspace_source:Option<crate::workspace::ReviewBoundary>, conversation_source:Option<crate::conversation::Boundary>,
    prepared:Option<PreparedHttp>, abort:AbortHandle, registration:Option<AbortRegistration>, created:Instant,
}
struct ConversationLedger { epoch:u64, config_id:String, boundary:crate::conversation::Boundary, next_round:usize, sent_units:usize, selection:String, history:Vec<String>, opened:HashSet<String>, created:Instant }
#[derive(Default)]
struct Inner { sequence:u64, routes:HashMap<&'static str,Route>, config:Option<Config>, grant:Option<Grant>, revisions:bool, workspace:bool, tools:HashMap<String,String>, requests:HashMap<String,Request>, conversations:HashMap<String,ConversationLedger> }
#[derive(Default)]
pub struct AiGateway { inner:Mutex<Inner> }
fn public(c:&Config)->PublicConnection { PublicConnection { config_id:c.id.clone(),endpoint:c.endpoint.host(),provider:c.endpoint.provider.id,provider_label:c.endpoint.provider.label,model:c.model.clone() } }
fn valid_config<'a>(inner:&'a Inner, epoch:u64, config_id:&str)->Result<&'a Config,AiError> {
    inner.config.as_ref().filter(|c|c.epoch==epoch && c.id==config_id).ok_or_else(AiError::config)
}
fn allowed(inner:&Inner, request:&Request)->bool {
    valid_config(inner,request.epoch,&request.config_id).is_ok() && match &request.permission {
        Permission::Revision=>inner.revisions,
        Permission::Workspace=>inner.workspace,
        Permission::Writing{task,automatic}=>inner.tools.get(task).is_some_and(|mode|mode=="background"||(!*automatic&&mode=="requested")),
        Permission::Analysis(id)=>inner.grant.as_ref().is_some_and(|g| &g.id==id),
    }
}
fn revoke_requests(inner:&mut Inner, analysis_only:bool) {
    if !analysis_only {inner.conversations.clear();}
    inner.requests.retain(|_,r| {
        let revoke = !analysis_only || matches!(&r.permission,Permission::Analysis(_));
        if revoke { r.abort.abort(); }
        !revoke
    });
}
/// Which kind of work a permission performs, for routing.
fn task_of(p:&Permission)->&'static str {
    match p {
        Permission::Analysis(_)=>"reading",
        Permission::Revision=>"editing",
        Permission::Workspace=>"chat",
        Permission::Writing{task,..} if task=="mechanics"=>"proofreading",
        Permission::Writing{..}=>"summaries",
    }
}
fn public_routes(i:&Inner)->Vec<PublicRoute>{
    let mut v:Vec<PublicRoute>=TASKS.iter().filter_map(|t|i.routes.get(t).map(|r|PublicRoute{task:t,provider:r.endpoint.provider.id,provider_label:r.endpoint.provider.label,endpoint:r.endpoint.host(),model:r.model.clone()})).collect();
    v.sort_by_key(|r|TASKS.iter().position(|t|*t==r.task)); v
}
fn instructions(key:&str)->String {
    let v:Value=serde_json::from_str(CONTRACT).expect("bundled provider contract is valid JSON");
    v[key].as_array().expect("bundled instructions are an array").iter()
        .map(|s|s.as_str().expect("bundled instruction is text")).collect::<Vec<_>>().join("\n")
}
fn body(model:&str, system_key:&str, instruction_key:&str, data:Value)->Value {
    let contract:Value=serde_json::from_str(CONTRACT).expect("bundled contract");
    // Reasoning and answer tokens can share a budget. Let optional-limit APIs
    // use the selected model's default rather than exhausting it on thinking.
    json!({"model":model,"store":false,
        "messages":[{"role":"system","content":contract[system_key]},
        {"role":"user","content":format!("{}\n{}",instructions(instruction_key),data)}],
        "response_format":{"type":"json_object"}})
}
impl AiGateway {
    pub fn disconnect(&self) {
        // Even a poisoned state must relinquish outstanding requests and keys.
        let mut inner=self.inner.lock().unwrap_or_else(|e|e.into_inner());
        revoke_requests(&mut inner,false); inner.config=None; inner.routes.clear(); inner.grant=None; inner.revisions=false; inner.workspace=false; inner.tools.clear();
    }
    pub fn configure(&self, epoch:u64, endpoint:crate::providers::Endpoint, model:String, key:String)->Result<PublicConnection,AiError> {
        self.configure_inner(epoch,endpoint,model,key,false)
    }
    /// Restore settings without unlocking the keychain. The key is resolved
    /// from the native credential store only when an authorized ticket runs.
    pub fn configure_saved(&self, epoch:u64, endpoint:crate::providers::Endpoint, model:String)->Result<PublicConnection,AiError> {
        self.configure_inner(epoch,endpoint,model,String::new(),true)
    }
    fn configure_inner(&self, epoch:u64, endpoint:crate::providers::Endpoint, model:String, key:String, saved:bool)->Result<PublicConnection,AiError> {
        if !crate::providers::valid_model(&model) { return Err(AiError::config()); }
        // Only a custom (often local) server may run without a key.
        if (key.is_empty() && !endpoint.provider.keyless() && !saved) || !crate::providers::valid_key(&key) {
            return Err(AiError{code:"authentication",message:"Add an API key for this provider.",retryable:false});
        }
        let mut inner=self.inner.lock().map_err(|_|AiError::storage())?;
        revoke_requests(&mut inner,false); inner.routes.clear(); inner.grant=None; inner.revisions=false; inner.workspace=false; inner.tools.clear(); inner.sequence+=1;
        let config=Config{id:format!("native-{epoch}-{}",inner.sequence),epoch,model,key:Arc::new(key),endpoint};
        let result=public(&config); inner.config=Some(config); Ok(result)
    }
    pub fn status(&self, epoch:u64, credential_available:bool)->Result<AiStatus,AiError> {
        let i=self.inner.lock().map_err(|_|AiError::storage())?;
        let current=i.config.as_ref().filter(|c|c.epoch==epoch);
        Ok(AiStatus{web_search_available:false,routes:if current.is_some(){public_routes(&i)}else{vec![]},credential_available,connection:current.map(public),
            analysis_scope:current.and_then(|_|i.grant.as_ref().map(|g|g.scope.clone())),
            revisions_enabled:current.is_some()&&i.revisions,workspace_enabled:current.is_some()&&i.workspace,writing_tools:json!({"mechanics":i.tools.get("mechanics").map(String::as_str).unwrap_or("off"),"chapter_summary":i.tools.get("chapter_summary").map(String::as_str).unwrap_or("off")}),active_requests:i.requests.len()})
    }
    /// Replace all task routes for the current connection. Cancels requests
    /// in flight for any task whose destination changes.
    pub fn set_routes(&self, epoch:u64, config_id:&str, specs:Vec<RouteSpec>)->Result<Vec<PublicRoute>,AiError> {
        self.set_routes_inner(epoch,config_id,specs,false)
    }
    pub fn set_saved_routes(&self, epoch:u64, config_id:&str, specs:Vec<RouteSpec>)->Result<Vec<PublicRoute>,AiError> {
        self.set_routes_inner(epoch,config_id,specs,true)
    }
    fn set_routes_inner(&self, epoch:u64, config_id:&str, specs:Vec<RouteSpec>, saved:bool)->Result<Vec<PublicRoute>,AiError> {
        if specs.len()>TASKS.len() { return Err(AiError::config()); }
        let mut routes=HashMap::new();
        for spec in specs {
            let task=*TASKS.iter().find(|t|**t==spec.task).ok_or_else(AiError::config)?;
            if routes.contains_key(task) || !crate::providers::valid_model(&spec.model) { return Err(AiError::config()); }
            if (spec.key.is_empty() && !spec.endpoint.provider.keyless() && !saved) || !crate::providers::valid_key(&spec.key) {
                return Err(AiError{code:"authentication",message:"Add an API key for this provider.",retryable:false});
            }
            routes.insert(task,Route{model:spec.model,key:Arc::new(spec.key),endpoint:spec.endpoint});
        }
        let mut i=self.inner.lock().map_err(|_|AiError::storage())?;
        valid_config(&i,epoch,config_id)?;
        // Any request not yet run would go to the old destination: drop it.
        let tasks:Vec<&str>=TASKS.iter().copied().filter(|t|routes.contains_key(t)||i.routes.contains_key(t)).collect();
        i.requests.retain(|_,r|{ let hit=tasks.contains(&task_of(&r.permission)); if hit{r.abort.abort();} !hit });
        i.routes=routes; Ok(public_routes(&i))
    }
    pub fn authorize(&self, epoch:u64, config_id:&str, scope:AnalysisScope)->Result<String,AiError> {
        let mut i=self.inner.lock().map_err(|_|AiError::storage())?;
        valid_config(&i,epoch,config_id)?;
        if matches!(&scope,AnalysisScope::Scene{scene_id,revision} if scene_id.is_empty()||*revision<1) { return Err(AiError::config()); }
        revoke_requests(&mut i,true); i.sequence+=1;
        let id=format!("grant-{epoch}-{}",i.sequence); i.grant=Some(Grant{id:id.clone(),scope}); Ok(id)
    }
    pub fn enable_revisions(&self, epoch:u64, config_id:&str, enabled:bool)->Result<(),AiError> {
        let mut i=self.inner.lock().map_err(|_|AiError::storage())?;
        valid_config(&i,epoch,config_id)?; i.revisions=enabled;
        if !enabled { i.requests.retain(|_,r| { if matches!(&r.permission,Permission::Revision){r.abort.abort();false}else{true} }); }
        Ok(())
    }
    pub fn pause(&self, epoch:u64)->Result<(),AiError> {
        let mut i=self.inner.lock().map_err(|_|AiError::storage())?;
        if i.config.as_ref().is_some_and(|c|c.epoch!=epoch) { return Err(AiError::config()); }
        revoke_requests(&mut i,false); i.grant=None; i.revisions=false; i.workspace=false; i.tools.clear(); Ok(())
    }
    fn insert(i:&mut Inner, epoch:u64, config_id:&str, permission:Permission, source:Option<Source>, payload:Value)->Result<Ticket,AiError> {
        // Prepared but never run tickets expire; active HTTP has its own deadline.
        i.requests.retain(|_,r| { let expired=r.prepared.is_some()&&r.created.elapsed()>PREPARE_TTL; if expired{r.abort.abort();} !expired });
        if i.requests.len()>=MAX_REQUESTS { return Err(AiError{code:"rate_limit",message:"Two native requests are already active. Cancel or wait before retrying.",retryable:true}); }
        let config=valid_config(i,epoch,config_id)?; let (mut key,mut endpoint)=(config.key.clone(),config.endpoint.clone());
        let mut payload=payload;
        if let Some(route)=i.routes.get(task_of(&permission)) {
            key=route.key.clone(); endpoint=route.endpoint.clone(); payload["model"]=json!(route.model);
        }
        i.sequence+=1; let id=format!("request-{epoch}-{}",i.sequence); let (abort,registration)=AbortHandle::new_pair();
        i.requests.insert(id.clone(),Request{epoch,config_id:config_id.into(),permission,source,workspace_source:None,conversation_source:None,
            prepared:Some(PreparedHttp{key,body:payload,endpoint}),abort,registration:Some(registration),created:Instant::now()});
        Ok(Ticket{request_id:id})
    }
    pub fn prepare_extraction(&self,epoch:u64,config_id:&str,grant_id:&str,source:Source,blocks:Vec<(String,String)>,candidates:Vec<Value>)->Result<Ticket,AiError> {
        let mut i=self.inner.lock().map_err(|_|AiError::storage())?;
        let model=valid_config(&i,epoch,config_id)?.model.clone();
        let grant=i.grant.as_ref().filter(|g|g.id==grant_id).ok_or_else(AiError::config)?;
        if let AnalysisScope::Scene{scene_id,revision}=&grant.scope {
            if scene_id!=&source.scene_id || *revision!=source.revision { return Err(AiError::config()); }
        }
        let units:usize=blocks.iter().map(|(_,t)|t.encode_utf16().count()).sum();
        if blocks.is_empty()||blocks.len()>1000||units>80_000||source.revision<1||candidates.len()>100 { return Err(AiError::schema()); }
        let manuscript:Vec<Value>=blocks.into_iter().map(|(id,text)|json!({"id":id,"text":text})).collect();
        let payload=body(&model,"extraction_system","extraction_instructions",json!({"manuscript_blocks":manuscript,"entity_candidates":candidates}));
        if payload.to_string().len()>400_000 { return Err(AiError::schema()); }
        Self::insert(&mut i,epoch,config_id,Permission::Analysis(grant_id.into()),Some(source),payload)
    }
    pub fn prepare_revision(&self,epoch:u64,config_id:&str,text:String,intent:String,instruction:String)->Result<Ticket,AiError> {
        self.prepare_revision_with_preferences(epoch,config_id,text,intent,instruction,json!({}))
    }
    pub fn prepare_revision_with_preferences(&self,epoch:u64,config_id:&str,text:String,intent:String,instruction:String,preferences:Value)->Result<Ticket,AiError>{
        self.prepare_paragraph_revision(epoch,config_id,text,intent,instruction,preferences,1)
    }
    pub fn prepare_paragraph_revision(&self,epoch:u64,config_id:&str,text:String,intent:String,instruction:String,preferences:Value,paragraph_count:usize)->Result<Ticket,AiError>{
        if paragraph_count==0||paragraph_count>16||(paragraph_count>1&&text.split("\n\n").count()!=paragraph_count){return Err(AiError::schema());}
        if !preferences.is_object()||preferences.to_string().len()>60000{return Err(AiError::schema());}
        let mut i=self.inner.lock().map_err(|_|AiError::storage())?;
        let model=valid_config(&i,epoch,config_id)?.model.clone();
        if !i.revisions { return Err(AiError::config()); }
        if text.trim().is_empty()||text.encode_utf16().count()>4000||instruction.encode_utf16().count()>1000||text.contains('\0')||
            !["clarify","tighten","subtext","mechanics"].contains(&intent.as_str()) { return Err(AiError::schema()); }
        let payload=body(&model,"revision_system","revision_instructions",json!({"selected_passage":text,"paragraph_count":paragraph_count,"editorial_intent":intent,"author_instruction":instruction,"editorial_preferences":preferences}));
        Self::insert(&mut i,epoch,config_id,Permission::Revision,None,payload)
    }
    pub fn enable_workspace(&self,epoch:u64,config_id:&str,enabled:bool)->Result<(),AiError>{
        let mut i=self.inner.lock().map_err(|_|AiError::storage())?;valid_config(&i,epoch,config_id)?;i.workspace=enabled;
        if !enabled{i.conversations.clear();i.requests.retain(|_,r|{if matches!(&r.permission,Permission::Workspace){r.abort.abort();false}else{true}});} Ok(())
    }
    pub fn prepare_workspace(&self,epoch:u64,config_id:&str,boundary:crate::workspace::ReviewBoundary,data:Value)->Result<Ticket,AiError>{
        let mut i=self.inner.lock().map_err(|_|AiError::storage())?;
        let model=valid_config(&i,epoch,config_id)?.model.clone();if !i.workspace{return Err(AiError::config());}
        let tool_mode=data.get("documentation_tool_trace").is_some();
        if data.to_string().len()>if tool_mode{8_000_000}else{650000}{return Err(AiError::schema());}
        let payload=if tool_mode{crate::documentation_tools::prepare(&model,data)?}else{body(&model,"workspace_system","workspace_instructions",data)};
        let ticket=Self::insert(&mut i,epoch,config_id,Permission::Workspace,None,payload)?;
        if let Some(request)=i.requests.get_mut(&ticket.request_id){request.workspace_source=Some(boundary);}
        Ok(ticket)
    }
    pub fn prepare_conversation(&self,epoch:u64,config_id:&str,input:&crate::conversation::RoundInput,data:Value,units:usize)->Result<Ticket,AiError>{
        let mut i=self.inner.lock().map_err(|_|AiError::storage())?;
        let model=valid_config(&i,epoch,config_id)?.model.clone();if !i.workspace||input.round>=runtime_ms("conversation_rounds") as usize||units>runtime_ms("conversation_source_units") as usize||data.to_string().len()>8_000_000{return Err(AiError::config());}
        let ledger_ttl = Duration::from_millis(runtime_ms("request_timeout_ms") * runtime_ms("conversation_rounds")) + PREPARE_TTL;
        i.conversations.retain(|_,r|r.epoch==epoch&&r.config_id==config_id&&r.created.elapsed()<ledger_ttl);
        let selection=serde_json::to_string(&input.selection).map_err(|_|AiError::schema())?;
        if let Some(ledger)=i.conversations.get(&input.request_id){
            if ledger.epoch!=epoch||ledger.config_id!=config_id||ledger.boundary!=input.boundary||ledger.next_round!=input.round||ledger.sent_units+units>runtime_ms("conversation_transmitted_units") as usize||ledger.selection!=selection||ledger.history!=input.historical_reference_ids||!ledger.opened.iter().all(|id|input.candidate_ids.contains(id)){return Err(AiError::config());}
        }else if input.round!=0||i.conversations.len()>=64{return Err(AiError::config());}
        let mut payload=body(&model,"workspace_system",if input.extensions.compact_through_id.is_some(){"compaction_instructions"}else{"conversation_instructions"},data);
        if input.extensions.compact_through_id.is_none()&&input.allow_followup&&input.round+1<runtime_ms("conversation_rounds") as usize{payload["tools"]=crate::research::conversation_tools(input.extensions.web_enabled);}
        let ticket=Self::insert(&mut i,epoch,config_id,Permission::Workspace,None,payload)?;
        if let Some(r)=i.requests.get_mut(&ticket.request_id){r.conversation_source=Some(input.boundary.clone());}
        let ledger=i.conversations.entry(input.request_id.clone()).or_insert_with(||ConversationLedger{epoch,config_id:config_id.into(),boundary:input.boundary.clone(),next_round:0,sent_units:0,selection,history:input.historical_reference_ids.clone(),opened:HashSet::new(),created:Instant::now()});
        ledger.next_round+=1;ledger.sent_units+=units;ledger.opened.extend(input.candidate_ids.iter().cloned());
        Ok(ticket)
    }
    pub fn resolve_request_key(&self,epoch:u64,id:&str,credentials:&crate::credentials::Credentials)->Result<(),AiError>{
        let provider={let i=self.inner.lock().map_err(|_|AiError::storage())?;
            let r=i.requests.get(id).filter(|r|r.epoch==epoch&&allowed(&i,r)).ok_or_else(AiError::cancelled)?;
            let p=r.prepared.as_ref().ok_or_else(AiError::cancelled)?;
            if !p.key.is_empty()||p.endpoint.provider.keyless(){return Ok(());}p.endpoint.provider.id};
        let key=credentials.key(provider).filter(|k|crate::providers::valid_key(k)).ok_or(AiError{code:"authentication",message:"Unlock or reconnect the saved provider key in Settings.",retryable:true})?;
        let mut i=self.inner.lock().map_err(|_|AiError::storage())?;
        if !i.requests.get(id).is_some_and(|r|r.epoch==epoch&&allowed(&i,r)){return Err(AiError::cancelled());}
        let p=i.requests.get_mut(id).and_then(|r|r.prepared.as_mut()).filter(|p|p.endpoint.provider.id==provider).ok_or_else(AiError::cancelled)?;
        p.key=Arc::new(key);Ok(())
    }
    pub fn conversation_source(&self,epoch:u64,id:&str)->Result<Option<crate::conversation::Boundary>,AiError>{
        let i=self.inner.lock().map_err(|_|AiError::storage())?;
        let r=i.requests.get(id).filter(|r|r.epoch==epoch&&allowed(&i,r)).ok_or_else(AiError::cancelled)?;
        Ok(r.conversation_source.clone())
    }
    pub fn authorize_tools(&self,epoch:u64,config_id:&str,task:&str,mode:&str)->Result<(),AiError>{
        if !["mechanics","chapter_summary"].contains(&task)||!["off","requested","background"].contains(&mode){return Err(AiError::config());}
        let mut i=self.inner.lock().map_err(|_|AiError::storage())?;valid_config(&i,epoch,config_id)?;
        i.requests.retain(|_,r|{if matches!(&r.permission,Permission::Writing{task:t,..} if t==task){r.abort.abort();false}else{true}});
        i.tools.insert(task.into(),mode.into());Ok(())
    }
    pub fn prepare_tools(&self,epoch:u64,config_id:&str,task:&str,automatic:bool,boundary:crate::workspace::ReviewBoundary,data:Value)->Result<Ticket,AiError>{
        let mut i=self.inner.lock().map_err(|_|AiError::storage())?;
        let model=valid_config(&i,epoch,config_id)?.model.clone();
        if !i.tools.get(task).is_some_and(|m|m=="background"||(!automatic&&m=="requested")){return Err(AiError::config());}
        if data.to_string().len()>650000{return Err(AiError::schema());}
        let key=match task{"mechanics"=>"mechanics_instructions","chapter_summary"=>"chapter_summary_instructions",_=>return Err(AiError::config())};
        let payload=body(&model,"writing_tools_system",key,data);
        let ticket=Self::insert(&mut i,epoch,config_id,Permission::Writing{task:task.into(),automatic},None,payload)?;
        if let Some(r)=i.requests.get_mut(&ticket.request_id){r.workspace_source=Some(boundary);}Ok(ticket)
    }
    pub fn workspace_source(&self,epoch:u64,id:&str)->Result<Option<crate::workspace::ReviewBoundary>,AiError>{
        let i=self.inner.lock().map_err(|_|AiError::storage())?;
        let r=i.requests.get(id).filter(|r|r.epoch==epoch&&allowed(&i,r)).ok_or_else(AiError::cancelled)?;
        Ok(r.workspace_source.clone())
    }
    pub fn source(&self,epoch:u64,id:&str)->Result<Option<Source>,AiError> {
        let i=self.inner.lock().map_err(|_|AiError::storage())?;
        let r=i.requests.get(id).filter(|r|r.epoch==epoch&&allowed(&i,r)).ok_or_else(AiError::cancelled)?;
        Ok(r.source.clone())
    }
    pub fn cancel_workspace_reads(&self,epoch:u64)->Result<(),AiError>{
        let mut i=self.inner.lock().map_err(|_|AiError::storage())?;i.conversations.retain(|_,r|r.epoch!=epoch);
        i.requests.retain(|_,r|{if r.epoch==epoch&&matches!(&r.permission,Permission::Workspace){r.abort.abort();false}else{true}});Ok(())
    }
    pub fn cancel(&self,epoch:u64,id:&str)->Result<(),AiError> {
        let mut i=self.inner.lock().map_err(|_|AiError::storage())?;
        if i.requests.get(id).is_some_and(|r|r.epoch!=epoch) { return Err(AiError::config()); }
        if let Some(r)=i.requests.remove(id){r.abort.abort();} Ok(())
    }
    fn begin(&self,epoch:u64,id:&str)->Result<(PreparedHttp,AbortRegistration),AiError> {
        let mut i=self.inner.lock().map_err(|_|AiError::storage())?;
        let r=i.requests.get(id).filter(|r|r.epoch==epoch&&allowed(&i,r)).ok_or_else(AiError::cancelled)?;
        if r.created.elapsed()>PREPARE_TTL { return Err(AiError::cancelled()); }
        let r=i.requests.get_mut(id).ok_or_else(AiError::cancelled)?;
        let prepared=r.prepared.take().ok_or_else(AiError::cancelled)?;
        let registration=r.registration.take().ok_or_else(AiError::cancelled)?;
        Ok((prepared,registration))
    }
    async fn execute_with<F,Fut>(&self,epoch:u64,id:&str,send:F)->Result<ChatResponse,AiError>
      where F:FnOnce(PreparedHttp)->Fut, Fut:Future<Output=Result<ChatResponse,AiError>> {
        let (prepared,registration)=self.begin(epoch,id)?;
        let response=Abortable::new(send(prepared),registration).await.unwrap_or_else(|_|Err(AiError::cancelled()));
        let mut i=self.inner.lock().map_err(|_|AiError::storage())?;
        let authorized=i.requests.get(id).is_some_and(|r|r.epoch==epoch&&allowed(&i,r));
        i.requests.remove(id);
        if !authorized{return Err(AiError::cancelled());} response
    }
    pub async fn execute(&self,epoch:u64,id:&str)->Result<ChatResponse,AiError> { self.execute_stream(epoch,id,None).await }
    pub async fn execute_stream(&self,epoch:u64,id:&str,progress:Option<tauri::ipc::Channel<crate::chat_stream::StreamProgress>>)->Result<ChatResponse,AiError> {
        self.execute_stream_logged(epoch,id,progress,None).await
    }
    pub async fn execute_stream_logged(&self,epoch:u64,id:&str,progress:Option<tauri::ipc::Channel<crate::chat_stream::StreamProgress>>,diagnostic:Option<std::sync::Arc<crate::ai_diagnostics::RequestLog>>)->Result<ChatResponse,AiError>{
        let report=diagnostic.clone();
        let result=self.execute_with(epoch,id,move |request|send_http(request,progress,diagnostic)).await;
        if let Some(log)=report{match &result{Ok(response)=>log.event("request_end",json!({"status":response.status})),Err(error)=>log.event("request_error",json!({"code":error.code,"message":error.message}))}}
        result
    }
}
async fn send_http(request:PreparedHttp,progress:Option<tauri::ipc::Channel<crate::chat_stream::StreamProgress>>,diagnostic:Option<std::sync::Arc<crate::ai_diagnostics::RequestLog>>)->Result<ChatResponse,AiError> {
    let started=Instant::now();
    if let Some(log)=&diagnostic{log.event("request_start",json!({"provider":request.endpoint.provider.id,"model":request.body["model"],"input_chars":request.body["messages"].to_string().chars().count(),"message_count":request.body["messages"].as_array().map(|a|a.len()),"tools":request.body["tools"].as_array().map(|ts|ts.iter().map(|t|t["function"]["name"].clone()).collect::<Vec<_>>())}));}
    if let Some(channel)=&progress{let _=channel.send(crate::chat_stream::StreamProgress{phase:"context",received_chars:0,input_tokens:Some(request.body.to_string().len().div_ceil(3)),..Default::default()});}
    use crate::providers::Wire;
    let endpoint=request.endpoint;
    let client=reqwest::Client::builder().https_only(!endpoint.loopback_http()).no_proxy()
        .redirect(reqwest::redirect::Policy::none()).connect_timeout(Duration::from_secs(30))
        .timeout(Duration::from_millis(runtime_ms("request_timeout_ms")))
        .read_timeout(Duration::from_millis(runtime_ms("read_timeout_ms"))).tls_sslkeylogfile(false)
        .build().map_err(|_|AiError::config())?;
    let classify=|e:reqwest::Error| if e.is_timeout(){AiError{code:"timeout",message:"Provider deadline exceeded.",retryable:true}}else{AiError::transport()};
    let model=request.body["model"].as_str().unwrap_or_default().to_string();
    let mut body=crate::providers::wire_body(&endpoint,&request.body);
    // Every provider streams. Anthropic requires max_tokens: query the model's
    // advertised maximum rather than imposing an app-chosen reasoning budget.
    if endpoint.provider.wire == Wire::Anthropic && body.get("max_tokens").is_none() {
        body["max_tokens"] = json!(anthropic_model_maximum(&client,&endpoint,&model,request.key.as_str()).await?);
    }
    if endpoint.provider.id == "openai" { body["stream_options"] = json!({"include_usage":true}); }
    let builder=client.post(endpoint.stream_url(&model)).json(&body);
    let builder=match endpoint.provider.wire {
        Wire::OpenAi if request.key.is_empty() => builder,
        Wire::OpenAi => builder.bearer_auth(request.key.as_str()),
        Wire::Anthropic => builder.header("x-api-key",request.key.as_str()).header("anthropic-version","2023-06-01"),
        Wire::Gemini => builder.header("x-goog-api-key",request.key.as_str()),
    };
    let mut response=builder.send().await.map_err(classify)?;
    let status=response.status().as_u16(); let mut headers=HashMap::new();
    if let Some(value)=response.headers().get("retry-after").and_then(|v|v.to_str().ok()) { if value.len()<=100 {headers.insert("retry-after".into(),value.into());} }
    // Failure bodies can echo submitted content or account metadata. Do not return them.
    if !(200..300).contains(&status) {return Ok(ChatResponse{status,headers,text:String::new()});}
    let streaming = response.headers().get("content-type").and_then(|v|v.to_str().ok())
        .is_some_and(|v|v.split(';').next().is_some_and(|mime|mime.trim().eq_ignore_ascii_case("text/event-stream")));
    if streaming {
        let mut stream = crate::chat_stream::ProviderStream::new(endpoint.provider.wire);
        if let Some(log)=diagnostic.clone(){stream=stream.with_reasoning_observer(std::sync::Arc::new(move|text|log.event("reasoning",json!({"text":text}))));}
        let mut last_progress = Instant::now() - Duration::from_secs(1);
        let mut pending_progress:Option<crate::chat_stream::StreamProgress>=None;
        let mut pending_reasoning=String::new();
        while let Some(chunk) = response.chunk().await.map_err(classify)? {
            let update=stream.push(&chunk).map_err(stream_error)?;
            let reasoning=stream.take_reasoning();
            if progress.is_some(){pending_reasoning.push_str(&reasoning);}
            if let (Some(mut update),Some(channel)) = (update,progress.as_ref()) {
                update.request_elapsed_ms=started.elapsed().as_millis() as u64;
                if last_progress.elapsed() >= Duration::from_millis(150)||pending_reasoning.len()>=64000 {
                    if !pending_reasoning.is_empty(){update.reasoning_delta=Some(std::mem::take(&mut pending_reasoning));}
                    let _ = channel.send(update); last_progress = Instant::now();pending_progress=None;
                }else{pending_progress=Some(update);}
            }
        }
        if let(Some(mut update),Some(channel))=(pending_progress,progress.as_ref()){update.request_elapsed_ms=started.elapsed().as_millis() as u64;if !pending_reasoning.is_empty(){update.reasoning_delta=Some(pending_reasoning);}let _=channel.send(update);}
        let text = stream.finish().map_err(stream_error)?;
        if let Some(log)=&diagnostic{log.event("response",json!({"envelope":text}));}
        if let(Some(channel),Some(tokens))=(progress.as_ref(),serde_json::from_str::<Value>(&text).ok().and_then(|v|v["usage"]["prompt_tokens"].as_u64())){let _=channel.send(crate::chat_stream::StreamProgress{phase:"context",received_chars:0,input_tokens:Some(tokens as usize),request_elapsed_ms:started.elapsed().as_millis() as u64,..Default::default()});}
        return Ok(ChatResponse{status,headers,text});
    }
    if response.content_length().is_some_and(|n|n>MAX_RESPONSE as u64) {return Err(AiError::schema());}
    let mut bytes=Vec::new();
    while let Some(chunk)=response.chunk().await.map_err(classify)? {
        if chunk.len()>MAX_RESPONSE.saturating_sub(bytes.len()) {return Err(AiError::schema());}
        bytes.extend_from_slice(&chunk);
    }
    let text=String::from_utf8(bytes).map_err(|_|AiError::schema())?;
    Ok(ChatResponse{status,headers,text:crate::providers::normalize_reply(endpoint.provider.wire,&text)})
}
fn stream_error(error:crate::chat_stream::StreamError)->AiError {
    match error {
        crate::chat_stream::StreamError::Incomplete => AiError{code:"incomplete",message:"The provider stream ended before its final response.",retryable:true},
        crate::chat_stream::StreamError::Provider => AiError::transport(),
        crate::chat_stream::StreamError::Invalid => AiError::schema(),
    }
}
async fn anthropic_model_maximum(client:&reqwest::Client,endpoint:&crate::providers::Endpoint,model:&str,key:&str)->Result<u64,AiError> {
    let mut url=reqwest::Url::parse(&format!("{}/models/",endpoint.base)).map_err(|_|AiError::config())?;
    url.path_segments_mut().map_err(|_|AiError::config())?.pop_if_empty().push(model);
    let mut response=client.get(url).header("x-api-key",key).header("anthropic-version","2023-06-01")
        .timeout(Duration::from_secs(20)).send().await.map_err(|_|AiError::transport())?;
    if !response.status().is_success() {
        return Err(match response.status().as_u16() {
            401|403=>AiError{code:"authentication",message:"The provider rejected the credential or model access.",retryable:false},
            429=>AiError{code:"rate_limit",message:"The provider is busy.",retryable:true},
            _=>AiError{code:"model_limits",message:"Could not retrieve the selected model's required output maximum.",retryable:true},
        });
    }
    let mut bytes=Vec::new();
    while let Some(chunk)=response.chunk().await.map_err(|_|AiError::transport())? {
        if bytes.len().saturating_add(chunk.len())>80_000{return Err(AiError::schema());}
        bytes.extend_from_slice(&chunk);
    }
    model_output_maximum(&bytes)
}
fn model_output_maximum(bytes:&[u8])->Result<u64,AiError> {
    serde_json::from_slice::<Value>(bytes).ok().and_then(|v|v["max_tokens"].as_u64()).filter(|n|*n>0)
        .ok_or(AiError{code:"model_limits",message:"The provider did not advertise the selected model's required output maximum.",retryable:false})
}

/// List the model IDs the saved key can use. Bounded; failure bodies are
/// discarded like chat failures. No manuscript content is involved.
pub async fn list_models(endpoint:crate::providers::Endpoint,key:String)->Result<Vec<String>,AiError>{
    use crate::providers::Wire;
    let Some(url)=endpoint.models_url() else { return Ok(endpoint.provider.suggested_models.iter().map(|m|m.to_string()).collect()); };
    let client=reqwest::Client::builder().https_only(!endpoint.loopback_http()).no_proxy()
        .redirect(reqwest::redirect::Policy::none()).connect_timeout(Duration::from_secs(10))
        .timeout(Duration::from_secs(20)).tls_sslkeylogfile(false).build().map_err(|_|AiError::config())?;
    let url=if endpoint.provider.wire==Wire::Anthropic {format!("{url}?limit=1000")} else {url};
    let builder=client.get(url);
    let builder=match endpoint.provider.wire {
        Wire::OpenAi if key.is_empty() => builder,
        Wire::OpenAi => builder.bearer_auth(key.as_str()),
        Wire::Anthropic => builder.header("x-api-key",key.as_str()).header("anthropic-version","2023-06-01"),
        Wire::Gemini => builder.header("x-goog-api-key",key.as_str()),
    };
    let mut response=builder.send().await.map_err(|e|if e.is_timeout(){AiError{code:"timeout",message:"Provider deadline exceeded.",retryable:true}}else{AiError::transport()})?;
    match response.status().as_u16() {
        200..=299 => {}
        401|403 => return Err(AiError{code:"authentication",message:"The provider rejected this key.",retryable:false}),
        429 => return Err(AiError{code:"rate_limit",message:"The provider is busy. Try again shortly.",retryable:true}),
        _ => return Err(AiError::transport()),
    }
    let mut bytes=Vec::new();
    while let Some(chunk)=response.chunk().await.map_err(|_|AiError::transport())? {
        if chunk.len()>2_000_000usize.saturating_sub(bytes.len()) {return Err(AiError::schema());}
        bytes.extend_from_slice(&chunk);
    }
    Ok(crate::providers::parse_models(&String::from_utf8_lossy(&bytes)))
}
