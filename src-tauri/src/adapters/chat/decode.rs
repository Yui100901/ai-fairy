//! Decode only complete SSE records. Accumulate bytes until the line ends so a
//! UTF-8 codepoint, CRLF pair or the final sentinel may span transport chunks.
use ai_fairy::session::{Event, Fault};
use serde_json::Value;
use std::collections::VecDeque;

const ANSWER: usize = 256 * 1024;
const BODY: usize = 8 * 1024 * 1024;
const RECORD: usize = 2 * 1024 * 1024;

#[derive(Default)]
pub(super) struct Decoder {
    pub(super) script: Option<super::stage::Script>,
    json: bool,
    total: usize,
    size: usize,
    visible: bool,
    done: bool,
    cr: bool,
    line: Vec<u8>,
    data: Vec<u8>,
    events: VecDeque<Event>,
}

pub(super) fn reason(value: &Value) -> Fault {
    let err = &value["error"];
    match err["code"].as_str().or_else(|| err["type"].as_str()) {
        Some("context_length_exceeded" | "context_length_error") => Fault::ContextLength,
        Some("model_not_found" | "model_not_available") => Fault::ModelUnavailable,
        Some("invalid_api_key" | "authentication_error") => Fault::Credential,
        Some("rate_limit_exceeded") => Fault::RateLimited,
        _ => Fault::Protocol,
    }
}

impl Decoder {
    pub(super) fn set_type(&mut self, mime: &str) -> Result<(), Fault> {
        self.json = mime.eq_ignore_ascii_case("application/json");
        if !self.json && !mime.eq_ignore_ascii_case("text/event-stream") {
            return Err(Fault::Protocol);
        }
        Ok(())
    }

    pub(super) fn pop(&mut self) -> Option<Event> {
        self.events.pop_front()
    }

    pub(super) fn push(&mut self, chunk: &[u8]) -> Result<(), Fault> {
        self.total += chunk.len();
        if self.total > BODY {
            return Err(Fault::Protocol);
        }
        if self.json {
            self.data.extend_from_slice(chunk);
            return Ok(());
        }
        for &byte in chunk {
            if self.done {
                break;
            }
            if byte == b'\n' && self.cr {
                self.cr = false;
                continue;
            }
            self.cr = byte == b'\r';
            if self.cr || byte == b'\n' {
                if self.line.is_empty() {
                    if !self.data.is_empty() {
                        let record = std::mem::take(&mut self.data);
                        if record.trim_ascii() == b"[DONE]" {
                            self.finish()?;
                        } else {
                            self.packet(&record)?;
                        }
                    }
                } else if let Some(field) = self.line.strip_prefix(b"data:") {
                    let field = field.strip_prefix(b" ").unwrap_or(field);
                    if !self.data.is_empty() {
                        self.data.push(b'\n');
                    }
                    self.data.extend_from_slice(field);
                } else if self.line == b"event: error" {
                    return Err(Fault::Protocol);
                }
                self.line.clear();
            } else {
                if self.line.len() + self.data.len() >= RECORD {
                    return Err(Fault::Protocol);
                }
                self.line.push(byte);
            }
        }
        Ok(())
    }

    fn finish(&mut self) -> Result<(), Fault> {
        if !self.visible {
            return Err(Fault::Protocol);
        }
        self.done = true;
        self.events.push_back(Event::Done);
        Ok(())
    }

    pub(super) fn eof(&mut self) -> Result<(), Fault> {
        if !self.json {
            return Err(Fault::Disconnected);
        }
        let data = std::mem::take(&mut self.data);
        self.packet(&data)?;
        self.finish()
    }

    fn packet(&mut self, raw: &[u8]) -> Result<(), Fault> {
        let value: Value = serde_json::from_slice(raw).map_err(|_| Fault::Protocol)?;
        if !value["error"].is_null() {
            return Err(reason(&value));
        }
        let choices = value["choices"].as_array().ok_or(Fault::Protocol)?;
        if !self.json && choices.is_empty() && value["usage"].is_object() {
            return Ok(());
        }
        let [choice] = choices.as_slice() else {
            return Err(Fault::Protocol);
        };
        if !choice["finish_reason"].is_null() && choice["finish_reason"] != "stop" {
            return Err(Fault::Protocol);
        }
        let data = &choice[if self.json { "message" } else { "delta" }];
        if !data.is_object() || !data["tool_calls"].is_null() || !data["function_call"].is_null() {
            return Err(Fault::Protocol);
        }
        if !self.json && data["content"].is_null() {
            return Ok(());
        }
        let text = data["content"].as_str().ok_or(Fault::Protocol)?;
        if !text.is_empty() {
            self.size += text.len();
            if self.size > ANSWER {
                return Err(Fault::Protocol);
            }
            if let Some(script) = &mut self.script {
                if let Some(event) = script.push(text) {
                    self.visible |=
                        matches!(&event, Event::Staged { text, .. } if !text.trim().is_empty());
                    self.events.push_back(event);
                }
            } else {
                self.visible |= !text.trim().is_empty();
                self.events.push_back(Event::Text(text.to_owned()));
            }
        }
        Ok(())
    }
}
