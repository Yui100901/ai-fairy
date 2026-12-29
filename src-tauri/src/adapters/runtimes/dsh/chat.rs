use super::{frame, Event, Fault, Wire, MODEL, PROVIDER};
use serde_json::{json, Value};

// One fresh, never-resumed session. Never issue session/query, which also
// interprets slash commands. Notifications can precede the enqueue receipt.
pub(super) struct Chat<W> {
    pub wire: W,
    id: String,
    submitted: bool,
    complete: bool,
}

impl<W: Wire> Chat<W> {
    pub fn new(wire: W) -> Result<Self, Fault> {
        let scratch = tempfile::Builder::new()
            .prefix("ai-fairy-")
            .rand_bytes(32)
            .tempdir()
            .map_err(|_| Fault::Failed)?;
        let id = scratch
            .path()
            .file_name()
            .and_then(|s| s.to_str())
            .ok_or(Fault::Failed)?
            .to_owned();
        Ok(Self {
            wire,
            id,
            submitted: false,
            complete: false,
        })
    }

    pub fn session_id(&self) -> &str {
        &self.id
    }

    pub async fn submit(&mut self, text: &str) -> Result<(), Fault> {
        if self.submitted {
            return Err(Fault::Busy);
        }
        self.submitted = true;
        self.wire.send(json!({"jsonrpc":"2.0","id":2,"method":"session/prompt",
            "params":{"sessionId":self.session_id(),"contentBlocks":[{"type":"text","text":text}]}})).await
    }

    pub async fn next(&mut self) -> Result<Event, Fault> {
        if !self.submitted {
            return Err(Fault::Invalid);
        }
        if self.complete {
            return Ok(Event::Done);
        }
        let mut turn = Turn::default();
        // Wait is an explicit fence. An idle notification or a prompt
        // acknowledgment alone is insufficient to commit a response.
        for _ in 0..4096 {
            let msg = frame(&mut self.wire).await?;
            if msg["id"] == 2 && turn.ack.is_none() {
                let id = msg["result"]["messageId"]
                    .as_str()
                    .filter(|s| !s.is_empty() && s.len() <= 256)
                    .ok_or(Fault::Invalid)?;
                turn.ack = Some(id.to_owned());
                self.wire.send(json!({"jsonrpc":"2.0","id":3,"method":"session/wait","params":{"sessionId":self.id}})).await?;
            } else if msg["id"] == 3 && turn.ack.is_some() && msg["result"] == json!({}) {
                if turn.ack != turn.inserted || !turn.finished {
                    return Err(Fault::Invalid);
                }
                self.complete = true;
                return Ok(Event::Text(turn.answer.ok_or(Fault::Invalid)?));
            } else {
                if msg["params"]["sessionId"] != self.id {
                    return Err(Fault::Stale);
                }
                match msg["method"].as_str() {
                    Some("session.status")
                        if matches!(msg["params"]["status"].as_str(), Some("idle" | "running")) => {
                    }
                    Some("session.event") => turn.event(&msg["params"]["event"])?,
                    _ => return Err(Fault::Restricted),
                }
            }
        }
        Err(Fault::Invalid)
    }
}

#[derive(Default)]
struct Turn {
    ack: Option<String>,
    inserted: Option<String>,
    answer: Option<String>,
    finished: bool,
}

impl Turn {
    fn event(&mut self, event: &Value) -> Result<(), Fault> {
        let data = &event["data"];
        match event["type"].as_str().ok_or(Fault::Invalid)? {
            "agent/inbox/spliced" => {
                let messages = data["inserted"].as_array().ok_or(Fault::Invalid)?;
                if messages.is_empty() {
                    return Ok(());
                }
                if messages.len() != 1 || self.inserted.is_some() {
                    return Err(Fault::Stale);
                }
                self.inserted = Some(messages[0]["id"].as_str().ok_or(Fault::Invalid)?.to_owned());
            }
            "request/header" => {
                let header = &data["header"];
                if header["config"]["provider"] != PROVIDER
                    || header["config"]["model"] != MODEL
                    || header.get("tools").is_some_and(|tools| tools != &json!([]))
                {
                    return Err(Fault::Restricted);
                }
            }
            "assistant/message" => {
                if self.inserted.is_none() || self.finished {
                    return Err(Fault::Stale);
                }
                let mut text = String::new();
                let blocks = data["message"]["content"]
                    .as_array()
                    .ok_or(Fault::Invalid)?;
                for block in blocks {
                    match block["type"].as_str() {
                        Some("text") => {
                            text.push_str(block["text"].as_str().ok_or(Fault::Invalid)?)
                        }
                        Some("reasoning" | "thinking") => {}
                        _ => return Err(Fault::Restricted),
                    }
                }
                self.answer = Some(text).filter(|s| !s.trim().is_empty())
            }
            "turn/end" => {
                if self.finished || self.inserted.is_none() {
                    return Err(Fault::Stale);
                }
                match data["reason"]["kind"].as_str() {
                    Some("completed") => self.finished = true,
                    Some("aborted") => return Err(Fault::Cancelled),
                    Some("blocked") => return Err(Fault::Restricted),
                    Some("error") => {
                        return Err(match data["reason"]["error"]["code"].as_str() {
                            Some("ACCOUNT_QUOTA" | "QUOTA") => Fault::Quota,
                            Some("AUTH" | "UNAUTHORIZED") => Fault::SignedOut,
                            Some("NETWORK") => Fault::Network,
                            _ => Fault::Failed,
                        })
                    }
                    _ => return Err(Fault::Invalid),
                }
            }
            kind if kind.starts_with("tool/")
                || kind.starts_with("command/")
                || kind.starts_with("approval/") =>
            {
                return Err(Fault::Restricted)
            }
            // Other durable events (metadata, stream records, etc.) are never
            // rendered. Only the final assistant message can supply text.
            _ => {}
        }
        Ok(())
    }
}
