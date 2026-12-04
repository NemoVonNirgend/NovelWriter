//! Vetted AI providers. The webview can only pick a provider by ID; it can never
//! supply a URL for a built-in provider. The one exception is the explicit
//! "custom" provider, whose base URL is validated here (HTTPS, or plain HTTP on
//! the loopback interface for local model servers).
//!
//! The gateway always prepares an OpenAI Chat Completions-shaped body. This
//! module adapts that body to each provider's wire format at send time and
//! normalizes every reply back into a Chat Completions envelope, so the
//! frontend's response validation is identical for every provider.
use serde::Serialize;
use serde_json::{json, Value};

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Wire {
    /// POST {base}/chat/completions, Authorization: Bearer.
    OpenAi,
    /// POST {base}/messages, x-api-key + anthropic-version.
    Anthropic,
    /// POST {base}/{model}:generateContent, x-goog-api-key (Vertex AI express mode).
    Gemini,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum TokenParam { MaxCompletionTokens, MaxTokens }

#[derive(Debug, Serialize)]
pub struct Provider {
    pub id: &'static str,
    pub label: &'static str,
    /// "popular" or "more", for grouping in the picker.
    pub group: &'static str,
    pub wire: Wire,
    /// Empty only for the custom provider.
    pub base: &'static str,
    /// Where an author creates a key.
    pub key_url: &'static str,
    /// Short hint shown under the key field.
    pub key_hint: &'static str,
    /// Send response_format: json_object. Off for routers whose models vary;
    /// the prompt still asks for JSON and the reply parser tolerates fences.
    #[serde(skip)]
    pub json_mode: bool,
    #[serde(skip)]
    pub token_param: TokenParam,
    /// OpenAI-only `store:false`. Other providers may reject unknown fields.
    #[serde(skip)]
    pub send_store: bool,
    /// GET {base}/models is available.
    pub lists_models: bool,
    /// Runs on this computer (fixed loopback address, no key needed).
    pub local: bool,
    /// Preferred defaults, in order. The first one the account can see is
    /// selected automatically; authors may pick any listed model.
    pub suggested_models: &'static [&'static str],
}

const fn openai_compatible(id: &'static str, label: &'static str, group: &'static str, base: &'static str, key_url: &'static str, key_hint: &'static str, json_mode: bool, suggested_models: &'static [&'static str]) -> Provider {
    Provider { id, label, group, wire: Wire::OpenAi, base, key_url, key_hint, json_mode, token_param: TokenParam::MaxTokens, send_store: false, lists_models: true, local: false, suggested_models }
}

pub static PROVIDERS: &[Provider] = &[
    Provider { id: "anthropic", label: "Anthropic (Claude)", group: "popular", wire: Wire::Anthropic, base: "https://api.anthropic.com/v1",
        key_url: "https://console.anthropic.com/settings/keys", key_hint: "Starts with sk-ant-", json_mode: false,
        token_param: TokenParam::MaxTokens, send_store: false, lists_models: true, local: false,
        suggested_models: &["claude-sonnet-4-5", "claude-opus-4-1", "claude-3-7-sonnet-latest"] },
    Provider { id: "openai", label: "OpenAI", group: "popular", wire: Wire::OpenAi, base: "https://api.openai.com/v1",
        key_url: "https://platform.openai.com/api-keys", key_hint: "Starts with sk-", json_mode: true,
        token_param: TokenParam::MaxCompletionTokens, send_store: true, lists_models: true, local: false,
        suggested_models: &["gpt-5", "gpt-5-mini", "gpt-4.1", "gpt-4o"] },
    openai_compatible("google", "Google Gemini (AI Studio)", "popular", "https://generativelanguage.googleapis.com/v1beta/openai",
        "https://aistudio.google.com/app/apikey", "From Google AI Studio", true, &["models/gemini-2.5-pro", "models/gemini-2.5-flash", "gemini-2.5-pro", "gemini-2.5-flash"]),
    openai_compatible("openrouter", "OpenRouter", "popular", "https://openrouter.ai/api/v1",
        "https://openrouter.ai/keys", "One key for many models", false, &["anthropic/claude-sonnet-4.5", "openai/gpt-5", "google/gemini-2.5-pro", "deepseek/deepseek-chat"]),
    openai_compatible("deepseek", "DeepSeek", "popular", "https://api.deepseek.com",
        "https://platform.deepseek.com/api_keys", "Starts with sk-", true, &["deepseek-chat", "deepseek-reasoner"]),
    openai_compatible("nanogpt", "NanoGPT", "more", "https://nano-gpt.com/api/v1",
        "https://nano-gpt.com/api", "One key for many models", false, &[]),
    openai_compatible("zai", "Z.ai (GLM)", "more", "https://api.z.ai/api/paas/v4",
        "https://z.ai/manage-apikey/apikey-list", "Pay-as-you-go key", false, &[]),
    openai_compatible("zai-coding", "Z.ai Coding Plan (GLM)", "more", "https://api.z.ai/api/coding/paas/v4",
        "https://z.ai/manage-apikey/apikey-list", "Coding Plan key", false, &[]),
    openai_compatible("moonshot", "Moonshot (Kimi)", "more", "https://api.moonshot.ai/v1",
        "https://platform.moonshot.ai/console/api-keys", "International platform key", true, &[]),
    openai_compatible("mistral", "Mistral", "more", "https://api.mistral.ai/v1",
        "https://console.mistral.ai/api-keys", "", true, &["mistral-large-latest", "mistral-medium-latest"]),
    openai_compatible("xai", "xAI (Grok)", "more", "https://api.x.ai/v1",
        "https://console.x.ai", "Starts with xai-", true, &[]),
    openai_compatible("groq", "Groq", "more", "https://api.groq.com/openai/v1",
        "https://console.groq.com/keys", "Starts with gsk_", true, &[]),
    Provider { id: "vertex", label: "Google Vertex AI (express key)", group: "more", wire: Wire::Gemini,
        base: "https://aiplatform.googleapis.com/v1/publishers/google/models",
        key_url: "https://cloud.google.com/vertex-ai/generative-ai/docs/start/express-mode/overview", key_hint: "Express mode API key",
        json_mode: true, token_param: TokenParam::MaxTokens, send_store: false, lists_models: false, local: false,
        suggested_models: &["gemini-2.5-pro", "gemini-2.5-flash"] },
    Provider { id: "ollama", label: "Ollama (on this computer)", group: "local", wire: Wire::OpenAi, base: "http://localhost:11434/v1",
        key_url: "https://ollama.com/download", key_hint: "", json_mode: true,
        token_param: TokenParam::MaxTokens, send_store: false, lists_models: true, local: true,
        suggested_models: &["qwen3:0.6b", "qwen3:1.7b", "qwen3:4b", "gemma3:1b", "llama3.2:1b"] },
    Provider { id: "lmstudio", label: "LM Studio (on this computer)", group: "local", wire: Wire::OpenAi, base: "http://localhost:1234/v1",
        key_url: "https://lmstudio.ai", key_hint: "", json_mode: false,
        token_param: TokenParam::MaxTokens, send_store: false, lists_models: true, local: true, suggested_models: &[] },
    Provider { id: "custom", label: "Other OpenAI-compatible server", group: "more", wire: Wire::OpenAi, base: "",
        key_url: "", key_hint: "Leave blank if your server needs no key", json_mode: false,
        token_param: TokenParam::MaxTokens, send_store: false, lists_models: true, local: false, suggested_models: &[] },
];

pub fn find(id: &str) -> Option<&'static Provider> { PROVIDERS.iter().find(|p| p.id == id) }

impl Provider {
    /// Local servers and the custom server may run without a key.
    pub fn keyless(&self) -> bool { self.local || self.id == "custom" }
}

/// A provider plus its resolved base URL. Built-ins always use their own base.
#[derive(Clone, Debug)]
pub struct Endpoint { pub provider: &'static Provider, pub base: String }

impl Endpoint {
    pub fn resolve(provider_id: &str, custom_base: Option<&str>) -> Result<Self, &'static str> {
        let provider = find(provider_id).ok_or("unknown provider")?;
        if provider.id != "custom" { return Ok(Endpoint { provider, base: provider.base.to_string() }); }
        let raw = custom_base.map(str::trim).filter(|s| !s.is_empty()).ok_or("a server address is required")?;
        Ok(Endpoint { provider, base: validate_custom_base(raw)? })
    }
    /// Plain HTTP is allowed only to this computer (local model servers).
    pub fn loopback_http(&self) -> bool { self.base.starts_with("http://") }
    /// The host shown to the author ("api.openai.com"), never a path or key.
    pub fn host(&self) -> String {
        reqwest::Url::parse(&self.base).ok().and_then(|u| u.host_str().map(str::to_string)).unwrap_or_default()
    }
    pub fn chat_url(&self, model: &str) -> String {
        match self.provider.wire {
            Wire::OpenAi => format!("{}/chat/completions", self.base),
            Wire::Anthropic => format!("{}/messages", self.base),
            Wire::Gemini => format!("{}/{}:generateContent", self.base, model),
        }
    }
    pub fn models_url(&self) -> Option<String> {
        self.provider.lists_models.then(|| format!("{}/models", self.base))
    }
    pub fn stream_url(&self, model: &str) -> String {
        match self.provider.wire {
            Wire::Gemini => format!("{}/{}:streamGenerateContent?alt=sse",self.base,model),
            _ => self.chat_url(model),
        }
    }
}

pub fn validate_custom_base(raw: &str) -> Result<String, &'static str> {
    if raw.len() > 300 { return Err("the server address is too long"); }
    let url = reqwest::Url::parse(raw).map_err(|_| "the server address is not a valid URL")?;
    if !url.username().is_empty() || url.password().is_some() { return Err("put credentials in the key field, not the address"); }
    if url.query().is_some() || url.fragment().is_some() { return Err("the server address cannot contain ? or #"); }
    let host = url.host_str().ok_or("the server address needs a host")?;
    let loopback = matches!(host, "localhost" | "127.0.0.1" | "[::1]" | "::1");
    match url.scheme() {
        "https" => {}
        "http" if loopback => {}
        "http" => return Err("use https, or http only for a server on this computer"),
        _ => return Err("the server address must start with https://"),
    }
    let mut base = url.to_string();
    while base.ends_with('/') { base.pop(); }
    for suffix in ["/chat/completions", "/models"] {
        if let Some(stripped) = base.strip_suffix(suffix) { base = stripped.to_string(); }
    }
    Ok(base)
}

pub fn valid_model(model: &str) -> bool {
    !model.is_empty() && model.len() <= 200 && model.bytes().all(|b| b.is_ascii_alphanumeric() || b"._:-/@".contains(&b))
        && !model.contains("..") && !model.starts_with('/')
}

pub fn valid_key(key: &str) -> bool {
    key.len() <= 8192 && !key.bytes().any(|b| b.is_ascii_control() || b.is_ascii_whitespace())
}

/// Adapt a prepared Chat Completions body (system + user message) to the wire.
pub fn wire_body(endpoint: &Endpoint, body: &Value) -> Value {
    let p = endpoint.provider;
    let tokens = body.get("max_completion_tokens").or_else(|| body.get("max_tokens"));
    match p.wire {
        Wire::OpenAi => {
            let mut b = body.clone();
            let o = b.as_object_mut().expect("prepared body is an object");
            o.remove("max_completion_tokens"); o.remove("max_tokens");
            o.insert("stream".into(),json!(true));
            if let Some(tokens) = tokens { o.insert(match p.token_param { TokenParam::MaxCompletionTokens => "max_completion_tokens", TokenParam::MaxTokens => "max_tokens" }.into(), tokens.clone()); }
            if !p.send_store { o.remove("store"); }
            if !p.json_mode { o.remove("response_format"); }
            if body["tools"].as_array().is_some_and(|t|!t.is_empty()){o.remove("response_format");}
            b
        }
        Wire::Anthropic => {
            let (system, user) = system_and_user(body);
            // send_http obtains the selected model's maximum from the Models
            // API when this required field is absent. Never invent a small cap.
            let mut out = json!({"model": body["model"], "system": system,"stream":true,
                   "messages": if body["messages"].as_array().is_some_and(|m|m.len()>2){anthropic_tool_messages(body)}else{json!([{"role":"user","content":user}])}});
            if let Some(tokens) = tokens { out["max_tokens"] = tokens.clone(); }
            if let Some(tools)=body["tools"].as_array(){out["tools"]=json!(tools.iter().map(|t|{let f=&t["function"];json!({"name":f["name"],"description":f["description"],"input_schema":f["parameters"]})}).collect::<Vec<_>>());}
            out
        }
        Wire::Gemini => {
            let (system, user) = system_and_user(body);
            let mut out = json!({"systemInstruction": {"parts": [{"text": system}]},
                   "contents": if body["messages"].as_array().is_some_and(|m|m.len()>2){gemini_tool_messages(body)}else{json!([{"role":"user","parts":[{"text":user}]}])},
                   "generationConfig": {"responseMimeType": "application/json"}});
            if let Some(tokens) = tokens { out["generationConfig"]["maxOutputTokens"] = tokens.clone(); }
            if let Some(tools)=body["tools"].as_array().filter(|t|!t.is_empty()){
                out["generationConfig"].as_object_mut().unwrap().remove("responseMimeType");
                out["tools"]=json!([{"functionDeclarations":tools.iter().map(|t|{let f=&t["function"];json!({"name":f["name"],"description":f["description"],"parametersJsonSchema":f["parameters"]})}).collect::<Vec<_>>()}]);
            }
            out
        }
    }
}

// Preserve actual function-call/result turns for the notebook agent. Legacy
// two-message requests keep their existing wire representation.
fn arguments(call:&Value)->Value{serde_json::from_str(call["function"]["arguments"].as_str().unwrap_or("{}")).unwrap_or_else(|_|json!({"invalid_arguments":true}))}
fn anthropic_tool_messages(body:&Value)->Value{
 let mut messages=Vec::<Value>::new();
 for m in body["messages"].as_array().into_iter().flatten(){match m["role"].as_str(){
  Some("system")=>{},
  Some("assistant")=>{let content=m["tool_calls"].as_array().into_iter().flatten().map(|c|json!({"type":"tool_use","id":c["id"],"name":c["function"]["name"],"input":arguments(c)})).collect::<Vec<_>>();messages.push(json!({"role":"assistant","content":content}));},
  Some("tool")=>{let failed=serde_json::from_str::<Value>(m["content"].as_str().unwrap_or("{}")).ok().is_some_and(|v|v["ok"]==false);let block=json!({"type":"tool_result","tool_use_id":m["tool_call_id"],"content":m["content"],"is_error":failed});
   if let Some(last)=messages.last_mut().filter(|v|v["role"]=="user"&&v["content"].is_array()){last["content"].as_array_mut().unwrap().push(block);}else{messages.push(json!({"role":"user","content":[block]}));}},
  _=>messages.push(json!({"role":"user","content":m["content"]}))
 }}json!(messages)
}
fn gemini_tool_messages(body:&Value)->Value{
 let mut names=std::collections::HashMap::<String,String>::new();let mut messages=Vec::<Value>::new();
 for m in body["messages"].as_array().into_iter().flatten(){match m["role"].as_str(){
  Some("system")=>{},
  Some("assistant")=>{let parts=m["tool_calls"].as_array().into_iter().flatten().map(|c|{names.insert(c["id"].as_str().unwrap_or("").into(),c["function"]["name"].as_str().unwrap_or("").into());json!({"functionCall":{"name":c["function"]["name"],"args":arguments(c)}})}).collect::<Vec<_>>();messages.push(json!({"role":"model","parts":parts}));},
  Some("tool")=>{let response=serde_json::from_str::<Value>(m["content"].as_str().unwrap_or("{}")).unwrap_or(json!({"ok":false}));let name=names.get(m["tool_call_id"].as_str().unwrap_or("")).cloned().unwrap_or_default();let block=json!({"functionResponse":{"name":name,"response":response}});
   if let Some(last)=messages.last_mut().filter(|v|v["role"]=="user"&&v["parts"][0].get("functionResponse").is_some()){last["parts"].as_array_mut().unwrap().push(block);}else{messages.push(json!({"role":"user","parts":[block]}));}},
  _=>messages.push(json!({"role":"user","parts":[{"text":m["content"]}]}))
 }}json!(messages)
}
fn system_and_user(body: &Value) -> (String, String) {
    let mut system = String::new(); let mut user = String::new();
    for m in body["messages"].as_array().into_iter().flatten() {
        let text = m["content"].as_str().unwrap_or_default();
        match m["role"].as_str() { Some("system") => system.push_str(text), _ => user.push_str(text) }
    }
    (system, user)
}

/// Normalize a successful reply into one Chat Completions choice. Anything we
/// cannot interpret becomes an empty object, which the frontend rejects.
pub fn normalize_reply(wire: Wire, text: &str) -> String {
    if wire == Wire::OpenAi { return text.to_string(); }
    let Ok(v) = serde_json::from_str::<Value>(text) else { return text.to_string(); };
    let (content, finish, refusal) = match wire {
        Wire::Anthropic => {
            let content: String = v["content"].as_array().into_iter().flatten()
                .filter(|c| c["type"] == "text").filter_map(|c| c["text"].as_str()).collect();
            let finish = match v["stop_reason"].as_str() { Some("end_turn") | Some("stop_sequence") => "stop", Some("max_tokens") => "length", Some("refusal") => "stop", _ => "other" };
            (content, finish, v["stop_reason"] == "refusal")
        }
        Wire::Gemini => {
            let candidate = &v["candidates"][0];
            let content: String = candidate["content"]["parts"].as_array().into_iter().flatten()
                .filter(|p| p["thought"] != true).filter_map(|p| p["text"].as_str()).collect();
            let reason = candidate["finishReason"].as_str().unwrap_or("");
            let blocked = v["promptFeedback"]["blockReason"].is_string() || matches!(reason, "SAFETY" | "PROHIBITED_CONTENT" | "BLOCKLIST" | "RECITATION");
            let finish = match reason { "STOP" => "stop", "MAX_TOKENS" => "length", _ if blocked => "stop", _ => "other" };
            (content, finish, blocked)
        }
        Wire::OpenAi => unreachable!(),
    };
    let message = if refusal { json!({"role": "assistant", "content": "", "refusal": "declined"}) } else { json!({"role": "assistant", "content": content}) };
    // Token counts and the model name are numbers and an identifier, never
    // content; they are carried over in the OpenAI shape so one reader serves all.
    let count = |a: &Value| a.as_u64().filter(|n| *n < 100_000_000);
    let (input, output, model) = match wire {
        Wire::Anthropic => (count(&v["usage"]["input_tokens"]).map(|n| n + count(&v["usage"]["cache_read_input_tokens"]).unwrap_or(0) + count(&v["usage"]["cache_creation_input_tokens"]).unwrap_or(0)), count(&v["usage"]["output_tokens"]), v["model"].as_str()),
        Wire::Gemini => (count(&v["usageMetadata"]["promptTokenCount"]), count(&v["usageMetadata"]["candidatesTokenCount"]).map(|n| n + count(&v["usageMetadata"]["thoughtsTokenCount"]).unwrap_or(0)), v["modelVersion"].as_str()),
        Wire::OpenAi => unreachable!(),
    };
    let mut out = json!({"choices": [{"index": 0, "message": message, "finish_reason": finish}]});
    if let (Some(i), Some(o)) = (input, output) { out["usage"] = json!({"prompt_tokens": i, "completion_tokens": o}); }
    if let Some(m) = model.filter(|m| m.len() <= 200) { out["model"] = json!(m); }
    out.to_string()
}

/// Extract model IDs from a models listing (OpenAI-style `data`, Anthropic
/// `data`, or Gemini-style `models`). Bounded and sorted.
pub fn parse_models(text: &str) -> Vec<String> {
    let Ok(v) = serde_json::from_str::<Value>(text) else { return vec![]; };
    let mut ids: Vec<String> = v["data"].as_array().or_else(|| v["models"].as_array()).into_iter().flatten()
        .filter_map(|m| m["id"].as_str().or_else(|| m["name"].as_str()))
        .filter(|id| valid_model(id)).map(str::to_string).take(2000).collect();
    ids.sort(); ids.dedup(); ids
}
