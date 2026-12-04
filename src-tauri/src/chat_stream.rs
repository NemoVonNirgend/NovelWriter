//! Incremental OpenAI, Anthropic and Gemini SSE decoding. Provider reasoning is
//! drained separately for the live viewer. Only a completed answer reaches the
//! existing response validator; partial notebook operations cannot be applied.
use serde::Serialize;
use serde_json::{json, Value};
use crate::providers::Wire;
use std::collections::BTreeMap;
#[derive(Default)]
struct ToolCall{id:String,name:String,arguments:String}

const MAX_LINE: usize = 800_000;
const MAX_CONTENT: usize = 800_000;
const MAX_WIRE: usize = 32_000_000;

#[derive(Clone, Default, Serialize, Debug, PartialEq, Eq)]
pub struct StreamProgress {
    pub phase: &'static str,
    pub received_chars: usize,
    pub reasoning_chars:usize,
    pub stream_updates:usize,
    pub request_elapsed_ms:u64,
    #[serde(skip_serializing_if="Option::is_none")]
    pub reasoning_delta:Option<String>,
    #[serde(skip_serializing_if="Option::is_none")]
    pub input_tokens:Option<usize>,
}
#[derive(Debug, PartialEq, Eq)]
pub enum StreamError { Invalid, Incomplete, Provider }

pub struct ProviderStream {
    wire: Wire,
    line: Vec<u8>,
    data: Vec<u8>,
    wire_bytes: usize,
    content: String,
    chars: usize,
    reasoning_chars:usize,
    pending_reasoning:String,
    reasoning_observer:Option<std::sync::Arc<dyn Fn(&str)+Send+Sync>>,
    stream_updates:usize,
    finish_reason: Option<String>,
    refusal: String,
    tools: bool,
    calls:BTreeMap<usize,ToolCall>,
    model: Option<String>,
    usage: Option<Value>,
    done: bool,
}
impl Default for ProviderStream {
    fn default()->Self { Self::new(Wire::OpenAi) }
}
impl ProviderStream {
    pub fn new(wire:Wire)->Self {
        Self{wire,line:Vec::new(),data:Vec::new(),wire_bytes:0,content:String::new(),chars:0,reasoning_chars:0,pending_reasoning:String::new(),reasoning_observer:None,stream_updates:0,
            finish_reason:None,refusal:String::new(),tools:false,calls:BTreeMap::new(),model:None,usage:None,done:false}
    }
    pub fn with_reasoning_observer(mut self,observer:std::sync::Arc<dyn Fn(&str)+Send+Sync>)->Self{self.reasoning_observer=Some(observer);self}
    fn observe_reasoning(&mut self,text:&str){self.reasoning_chars+=text.chars().count();self.pending_reasoning.push_str(text);if let Some(observer)=&self.reasoning_observer{observer(text);}}
    pub fn take_reasoning(&mut self)->String{std::mem::take(&mut self.pending_reasoning)}
    pub fn push(&mut self, bytes: &[u8]) -> Result<Option<StreamProgress>, StreamError> {
        self.wire_bytes = self.wire_bytes.checked_add(bytes.len()).ok_or(StreamError::Invalid)?;
        if self.wire_bytes > MAX_WIRE { return Err(StreamError::Invalid); }
        let mut update = None;
        for &byte in bytes {
            if byte == b'\n' {
                if let Some(next) = self.end_line()? { update = Some(next); }
            } else {
                if self.line.len() >= MAX_LINE { return Err(StreamError::Invalid); }
                self.line.push(byte);
            }
        }
        Ok(update)
    }
    fn end_line(&mut self) -> Result<Option<StreamProgress>, StreamError> {
        let mut line = std::mem::take(&mut self.line);
        if line.last() == Some(&b'\r') { line.pop(); }
        if line.is_empty() { return self.event(); }
        if let Some(data) = line.strip_prefix(b"data:") {
            let data = data.strip_prefix(b" ").unwrap_or(data);
            if self.data.len().saturating_add(data.len() + 1) > MAX_LINE { return Err(StreamError::Invalid); }
            if !self.data.is_empty() { self.data.push(b'\n'); }
            self.data.extend_from_slice(data);
        }
        // Comments, event names, IDs and retry fields carry no answer content.
        Ok(None)
    }
    fn event(&mut self) -> Result<Option<StreamProgress>, StreamError> {
        if self.data.is_empty() { return Ok(None); }
        let data = std::mem::take(&mut self.data);
        if data == b"[DONE]" { self.done = true; return Ok(None); }
        if self.done { return Err(StreamError::Invalid); }
        let chunk: Value = serde_json::from_slice(&data).map_err(|_| StreamError::Invalid)?;
        if chunk.get("error").is_some() { return Err(StreamError::Provider); }
        match self.wire {
            Wire::OpenAi=>self.openai_event(&chunk),
            Wire::Anthropic=>self.anthropic_event(&chunk),
            Wire::Gemini=>self.gemini_event(&chunk),
        }
    }
    fn append(&mut self,text:&str)->Result<Option<StreamProgress>,StreamError> {
        if self.content.len().saturating_add(text.len())>MAX_CONTENT {return Err(StreamError::Invalid);}
        self.content.push_str(text);self.chars+=text.chars().count();
        Ok((!text.is_empty()).then(||self.activity("answer")))
    }
    fn activity(&mut self,phase:&'static str)->StreamProgress {
        self.stream_updates+=1;
        StreamProgress{phase,received_chars:self.chars,reasoning_chars:self.reasoning_chars,stream_updates:self.stream_updates,request_elapsed_ms:0,input_tokens:None,reasoning_delta:None}
    }
    fn thinking(&mut self,text:&str)->Option<StreamProgress> {
        // Exposed provider reasoning is separate from the answer envelope.
        self.observe_reasoning(text);Some(self.activity("thinking"))
    }
    fn model(&mut self,value:&Value){if let Some(model)=value.as_str().filter(|s|s.len()<=200){self.model=Some(model.to_owned());}}
    fn merge_usage(&mut self,value:&Value) {
        let Some(values)=value.as_object() else{return};
        let stored=self.usage.get_or_insert(json!({})).as_object_mut().unwrap();
        for key in ["input_tokens","output_tokens","cache_read_input_tokens","cache_creation_input_tokens","promptTokenCount","candidatesTokenCount","thoughtsTokenCount"] {
            if let Some(count)=values.get(key).and_then(Value::as_u64){stored.insert(key.into(),json!(count));}
        }
    }
    fn openai_event(&mut self,chunk:&Value)->Result<Option<StreamProgress>,StreamError> {
        if let Some(model) = chunk["model"].as_str().filter(|s| s.len() <= 200) { self.model = Some(model.to_owned()); }
        if chunk["usage"].is_object() { self.usage = Some(chunk["usage"].clone()); }
        let choices = chunk["choices"].as_array().ok_or(StreamError::Invalid)?;
        if choices.is_empty() { return Ok(None); } // Final usage-only event.
        if choices.len() != 1 || choices[0]["index"].as_u64().is_some_and(|n| n != 0) { return Err(StreamError::Invalid); }
        if self.finish_reason.is_some() { return Err(StreamError::Invalid); }
        let choice = &choices[0];
        if let Some(reason) = choice["finish_reason"].as_str() {
            if reason.len() > 100 || self.finish_reason.is_some() { return Err(StreamError::Invalid); }
            self.finish_reason = Some(reason.to_owned());
        }
        let delta = &choice["delta"];
        if !delta.is_null() && !delta.is_object() { return Err(StreamError::Invalid); }
        let mut tool_update=false;
        if let Some(calls)=delta["tool_calls"].as_array(){self.tools=true;tool_update=!calls.is_empty();for raw in calls{
            let index=raw["index"].as_u64().filter(|i|*i<8).ok_or(StreamError::Invalid)? as usize;
            let c=self.calls.entry(index).or_default();
            if let Some(text)=raw["function"]["arguments"].as_str(){self.chars+=text.chars().count();}
            for(value,target,max)in [(&raw["id"],&mut c.id,200),(&raw["function"]["name"],&mut c.name,100),(&raw["function"]["arguments"],&mut c.arguments,64000)]{if let Some(text)=value.as_str(){if target.len()+text.len()>max{return Err(StreamError::Invalid);}target.push_str(text);}}
        }}
        if !delta["function_call"].is_null(){self.tools=true;}
        if let Some(refusal) = delta["refusal"].as_str() {
            if self.refusal.len().saturating_add(refusal.len()) > MAX_CONTENT { return Err(StreamError::Invalid); }
            self.refusal.push_str(refusal);
        }
        let reasoning=delta["reasoning_content"].as_str().filter(|s|!s.is_empty()).or_else(||delta["reasoning"].as_str().filter(|s|!s.is_empty()));
        if let Some(text)=reasoning {self.observe_reasoning(text);}
        if let Some(text) = delta["content"].as_str() {
            if self.content.len().saturating_add(text.len()) > MAX_CONTENT { return Err(StreamError::Invalid); }
            self.content.push_str(text); self.chars += text.chars().count();
            if !text.is_empty() { return Ok(Some(self.activity("answer"))); }
        } else if !delta["content"].is_null() { return Err(StreamError::Invalid); }
        if tool_update{return Ok(Some(self.activity("answer")));}
        if reasoning.is_some() {return Ok(Some(self.activity("thinking")));}
        Ok(None)
    }
    fn anthropic_event(&mut self,chunk:&Value)->Result<Option<StreamProgress>,StreamError> {
        match chunk["type"].as_str() {
            Some("ping")=>Ok(None),
            Some("error")=>Err(StreamError::Provider),
            Some("message_start")=>{
                self.model(&chunk["message"]["model"]);self.merge_usage(&chunk["message"]["usage"]);Ok(None)
            },
            Some("content_block_start")=>{
                let block=&chunk["content_block"];
                match block["type"].as_str(){
                    Some("text")=>self.append(block["text"].as_str().ok_or(StreamError::Invalid)?),
                    Some("thinking")=>Ok(self.thinking(block["thinking"].as_str().unwrap_or(""))),
                    Some("tool_use")=>{self.tools=true;let index=chunk["index"].as_u64().filter(|n|*n<8).ok_or(StreamError::Invalid)? as usize;self.calls.insert(index,ToolCall{id:block["id"].as_str().unwrap_or("").into(),name:block["name"].as_str().unwrap_or("").into(),arguments:if block["input"].as_object().is_some_and(|v|!v.is_empty()){block["input"].to_string()}else{String::new()}});Ok(Some(self.activity("answer")))},
                    Some("server_tool_use")=>{self.tools=true;Ok(None)},
                    _=>Ok(None),
                }
            },
            Some("content_block_delta")=>{
                let delta=&chunk["delta"];
                match delta["type"].as_str(){
                    Some("text_delta")=>self.append(delta["text"].as_str().ok_or(StreamError::Invalid)?),
                    Some("thinking_delta")=>Ok(self.thinking(delta["thinking"].as_str().unwrap_or(""))),
                    Some("input_json_delta")=>{self.tools=true;let index=chunk["index"].as_u64().filter(|n|*n<8).ok_or(StreamError::Invalid)? as usize;let c=self.calls.get_mut(&index).ok_or(StreamError::Invalid)?;let text=delta["partial_json"].as_str().ok_or(StreamError::Invalid)?;if c.arguments.len()+text.len()>64000{return Err(StreamError::Invalid);}c.arguments.push_str(text);self.chars+=text.chars().count();Ok(Some(self.activity("answer")))},
                    _=>Ok(None),
                }
            },
            Some("message_delta")=>{
                self.merge_usage(&chunk["usage"]);
                if let Some(reason)=chunk["delta"]["stop_reason"].as_str(){
                    if self.finish_reason.is_some(){return Err(StreamError::Invalid);}
                    let reason=match reason{
                        "end_turn"|"stop_sequence"=>"stop","max_tokens"=>"length",
                        "refusal"=>{self.refusal="declined".into();"stop"},"tool_use"=>"tool_calls",_=>"other",
                    };self.finish_reason=Some(reason.into());
                }
                Ok(None)
            },
            Some("message_stop")=>{self.done=true;Ok(None)},
            Some("content_block_stop")=>Ok(None),
            _=>Err(StreamError::Invalid),
        }
    }
    fn gemini_event(&mut self,chunk:&Value)->Result<Option<StreamProgress>,StreamError> {
        self.model(&chunk["modelVersion"]);self.merge_usage(&chunk["usageMetadata"]);
        if chunk["promptFeedback"]["blockReason"].is_string(){
            self.refusal="declined".into();self.finish_reason=Some("stop".into());return Ok(None);
        }
        let candidates=chunk["candidates"].as_array();
        let Some(candidate)=candidates.and_then(|c|c.first()) else{
            return if chunk["usageMetadata"].is_object(){Ok(None)}else{Err(StreamError::Invalid)};
        };
        if candidates.unwrap().len()!=1||candidate["index"].as_u64().is_some_and(|n|n!=0){return Err(StreamError::Invalid);}
        let mut update=None;
        for part in candidate["content"]["parts"].as_array().into_iter().flatten(){
            if part["thought"]==true{update=self.thinking(part["text"].as_str().unwrap_or(""));continue;}
            if let Some(text)=part["text"].as_str(){if let Some(p)=self.append(text)?{update=Some(p);}}
            if let Some(call)=part.get("functionCall"){self.tools=true;let index=self.calls.len();if index>=8{return Err(StreamError::Invalid);}self.calls.insert(index,ToolCall{id:format!("gemini-{index}"),name:call["name"].as_str().unwrap_or("").into(),arguments:call["args"].to_string()});self.chars+=call["args"].to_string().chars().count();update=Some(self.activity("answer"));}
        }
        if let Some(reason)=candidate["finishReason"].as_str(){
            if self.finish_reason.is_some(){return Err(StreamError::Invalid);}
            let reason=match reason{
                "STOP"=>"stop","MAX_TOKENS"|"CONTINUATION"=>"length",
                "SAFETY"|"PROHIBITED_CONTENT"|"BLOCKLIST"|"RECITATION"=>{self.refusal="declined".into();"stop"},_=>"other",
            };self.finish_reason=Some(reason.into());
        }
        Ok(update)
    }
    pub fn finish(mut self) -> Result<String, StreamError> {
        if !self.line.is_empty() { self.end_line()?; }
        self.event()?;
        if self.wire==Wire::Anthropic&&!self.done{return Err(StreamError::Incomplete);}
        // A terminal finish_reason is authoritative even if a compatible
        // server closes without [DONE]. EOF alone is never a successful reply.
        let finish = self.finish_reason.ok_or(StreamError::Incomplete)?;
        let mut message = json!({"role":"assistant","content":self.content});
        if !self.refusal.is_empty() { message["refusal"] = json!("declined"); }
        if self.tools { message["tool_calls"] = json!(self.calls.into_values().map(|c|json!({"id":c.id,"type":"function","function":{"name":c.name,"arguments":c.arguments}})).collect::<Vec<_>>()); }
        let mut out = json!({"choices":[{"index":0,"message":message,"finish_reason":finish}]});
        if let Some(model) = self.model { out["model"] = json!(model); }
        if let Some(usage) = self.usage {
            if self.wire==Wire::OpenAi{out["usage"]=usage;}
            else{
                let count=|key:&str|usage[key].as_u64().filter(|n|*n<100_000_000);
                let (input,output)=match self.wire{
                    Wire::Anthropic=>(count("input_tokens").map(|n|n+count("cache_read_input_tokens").unwrap_or(0)+count("cache_creation_input_tokens").unwrap_or(0)),count("output_tokens")),
                    Wire::Gemini=>(count("promptTokenCount"),count("candidatesTokenCount").map(|n|n+count("thoughtsTokenCount").unwrap_or(0))),
                    Wire::OpenAi=>unreachable!(),
                };
                if let(Some(input),Some(output))=(input,output){out["usage"]=json!({"prompt_tokens":input,"completion_tokens":output});}
            }
        }
        Ok(out.to_string())
    }
}
