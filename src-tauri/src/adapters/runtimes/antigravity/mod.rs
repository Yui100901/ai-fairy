//! Antigravity usage and ACP are independent. Neither endpoint documents a
//! stable account identifier. Never substitute a display name, email or session
//! ID for one, or carry another connection's history into a new ACP session.
use crate::adapters::{transport::Connection, Fault, Probe, Processes, Query, QuotaItem, Runtime};
use ai_fairy::session::{Access, Driver, Event, Exchange};
use serde_json::{json, Value};
use std::{
    collections::{HashMap, HashSet},
    future::Future,
    time::Duration,
};
use time::{format_description::well_known::Rfc3339, OffsetDateTime};

fn failure(error: &Value) -> Fault {
    let code = error["code"]
        .as_i64()
        .or_else(|| error["error"]["code"].as_i64());
    match code {
        Some(-32601) => return Fault::Unsupported,
        Some(401 | -32000) => return Fault::SignedOut,
        Some(403) => return Fault::Restricted,
        Some(429) => return Fault::Quota,
        Some(-32002) => return Fault::Stale,
        _ => {}
    }
    let diagnostic = error
        .to_string()
        .to_ascii_lowercase()
        .replace(['_', '-'], " ");
    let mentions = |words: &[&str]| words.iter().any(|s| diagnostic.contains(s));
    if mentions(&[
        "agent platform",
        "quota unavailable",
        "no quota summary",
        "unknown command",
        "unknown flag",
    ]) {
        Fault::Unsupported
    } else if mentions(&["please sign in", "authentication failed"]) {
        Fault::SignedOut
    } else if mentions(&["enterprise", "google cloud", "contact your administrator"]) {
        Fault::Restricted
    } else if mentions(&[
        "resource exhausted",
        "quota exceeded",
        "rate limit exceeded",
    ]) {
        Fault::Quota
    } else if mentions(&["deadline exceeded", "timed out", "timeout"]) {
        Fault::Timeout
    } else if mentions(&["service unavailable", "network failure"]) {
        Fault::Network
    } else {
        crate::adapters::protocol::failure(diagnostic.as_bytes()).into()
    }
}

// agy can exit nonzero with a structured error on stdout. Never turn
// a nonzero exit into success, even if it also printed some quota rows.
pub(in crate::adapters) fn command_failure(bytes: &[u8]) -> Fault {
    let error = serde_json::from_slice(bytes)
        .unwrap_or_else(|_| Value::String(String::from_utf8_lossy(bytes).into_owned()));
    failure(&error)
}

// Pass only short quota labels to the UI. Descriptions and the raw response
// may contain additional account information and never leave this adapter.
fn label(value: &Value) -> Option<&str> {
    value.as_str().map(str::trim).filter(|s| {
        !s.is_empty()
            && s.chars().count() <= 96
            && s.chars()
                .all(|c| c.is_alphanumeric() || " _-+,./()".contains(c))
    })
}

fn reset(value: &Value) -> Option<u64> {
    // Unused windows may report the Unix epoch, not an actual reset.
    let millis = if let Some(n) = value.as_u64() {
        if n < 1_000_000_000_000 {
            n.checked_mul(1000)?
        } else {
            n
        }
    } else {
        let instant = OffsetDateTime::parse(value.as_str()?, &Rfc3339).ok()?;
        u64::try_from(instant.unix_timestamp_nanos() / 1_000_000).ok()?
    };
    (1..=253_402_300_799_999)
        .contains(&millis)
        .then_some(millis)
}

// Before 1.5.28 agy could encode missing counts as zero. Normalize that
// ambiguity once so diagnostics and quota alerts agree. Preserve true 0%.
pub(in crate::adapters) fn normalize_usage(
    bytes: Vec<u8>,
    version: &str,
) -> Result<Vec<u8>, Fault> {
    // A prerelease precedes its own release, but 1.5.29-alpha.1 is
    // still newer than 1.5.28. Keep its patch number when comparing.
    let release = version.split_once('-').map_or(version, |(base, _)| base);
    let mut parts = release
        .split('.')
        .map(|n| n.parse::<u32>().unwrap_or_default());
    let build = (parts.next(), parts.next(), parts.next());
    let fixed = (Some(1), Some(5), Some(28));
    if build > fixed || (build == fixed && release == version) {
        return Ok(bytes);
    }
    let mut value: Value = serde_json::from_slice(&bytes).map_err(|_| Fault::Invalid)?;
    if let Some(groups) = value
        .pointer_mut("/command/data/groups")
        .and_then(Value::as_array_mut)
    {
        for group in groups {
            if let Some(buckets) = group.get_mut("buckets").and_then(Value::as_array_mut) {
                for bucket in buckets {
                    if bucket["remaining_amount"].as_f64() == Some(0.) {
                        bucket["remaining_amount"] = Value::Null;
                    }
                }
            }
        }
    }
    serde_json::to_vec(&value).map_err(|_| Fault::Invalid)
}

fn remaining(bucket: &Value) -> (&'static str, Option<f64>) {
    let fraction = bucket["remaining_fraction"]
        .as_f64()
        .filter(|v| (0.0..=1.0).contains(v));
    if let Some(value) = fraction {
        ("percent", Some(value * 100.0))
    } else if bucket.get("remaining_amount").is_some()
        || bucket.get("remaining_count").is_some()
        || bucket["unit"] == "count"
    {
        let valid_count = |value: &Value| {
            value
                .as_f64()
                .filter(|v| (0.0..=9_007_199_254_740_991.0).contains(v) && v.fract() == 0.)
        };
        // A null placeholder (including a normalized pre-1.5.28 zero)
        // must not shadow an explicit count in the compatibility field.
        (
            "count",
            valid_count(&bucket["remaining_amount"])
                .or_else(|| valid_count(&bucket["remaining_count"])),
        )
    } else {
        ("percent", None)
    }
}

fn usage(bytes: &[u8]) -> Result<Vec<QuotaItem>, Fault> {
    let result: Value = serde_json::from_slice(bytes).map_err(|_| Fault::Invalid)?;
    if result["status"] != "SUCCESS" {
        return Err(
            if result["status"].is_string() || result.get("error").is_some() {
                failure(&result)
            } else {
                Fault::Invalid
            },
        );
    }
    let command = &result["command"];
    if command.get("name").is_some_and(|name| name != "usage") {
        return Err(Fault::Invalid);
    }
    let data = &command["data"];
    let Some(groups) = data["groups"].as_array().filter(|v| !v.is_empty()) else {
        return Err(match failure(&result) {
            Fault::Failed if data["groups"].is_array() || data.get("description").is_some() => {
                Fault::Unsupported
            }
            Fault::Failed => Fault::Invalid,
            other => other,
        });
    };
    // The UI keys rows and thresholds by the visible group, bucket, window
    // and unit. Distinct groups can share every one of those display names.
    let mut titles = HashMap::<&str, HashSet<&str>>::new();
    for group in groups {
        if let Some(title) = label(&group["name"]).or_else(|| label(&group["id"])) {
            titles
                .entry(title)
                .or_default()
                .insert(label(&group["id"]).unwrap_or(title));
        }
    }
    let mut seen = HashMap::new();
    let mut rows: Vec<QuotaItem> = Vec::new();
    let mut info_only = false;
    let mut disabled = false;
    for (i, group) in groups.iter().enumerate() {
        let Some(buckets) = group["buckets"].as_array() else {
            continue;
        };
        info_only |= buckets.is_empty();
        let title = label(&group["name"])
            .or_else(|| label(&group["id"]))
            .map(str::to_owned)
            .unwrap_or_else(|| format!("模型组 {}", i + 1));
        let key = label(&group["id"]).unwrap_or(&title);
        let display = if titles.get(title.as_str()).is_some_and(|ids| ids.len() > 1) {
            format!("{title} ({key})")
        } else {
            title.clone()
        };
        for (j, bucket) in buckets.iter().enumerate() {
            if !bucket.is_object() {
                continue;
            }
            if bucket["disabled"] == true {
                disabled = true;
                continue;
            }
            let window = label(&bucket["window"])
                .or_else(|| label(&bucket["name"]))
                .or_else(|| label(&bucket["id"]))
                .unwrap_or_default();
            let id = label(&bucket["id"]).map(str::to_owned).unwrap_or_else(|| {
                if window.is_empty() {
                    format!("#{}", j + 1)
                } else {
                    window.to_owned()
                }
            });
            let (unit, remaining) = remaining(bucket);
            let identity = (key.to_owned(), id.clone(), window.to_owned(), unit);
            let reset_at = reset(&bucket["reset_time"]);
            if let Some(&index) = seen.get(&identity) {
                // An incomplete row may precede its complete copy.
                let previous: &mut QuotaItem = &mut rows[index];
                if previous.remaining.is_none() && remaining.is_some() {
                    previous.remaining = remaining;
                    previous.reset_at = reset_at.or(previous.reset_at);
                } else if previous.remaining == remaining && previous.reset_at.is_none() {
                    previous.reset_at = reset_at;
                }
                continue;
            }
            seen.insert(identity, rows.len());
            rows.push(QuotaItem {
                id,
                group: display.clone(),
                window: window.to_owned(),
                unit,
                currency: None,
                remaining,
                reset_at,
            });
        }
    }
    if rows.is_empty() {
        if disabled {
            return Err(Fault::Restricted);
        }
        if !info_only {
            return Err(Fault::Invalid);
        }
        // Workspace can return a successful command with descriptions only.
        return Err(match failure(&result) {
            Fault::Failed => Fault::Unsupported,
            other => other,
        });
    }
    if !rows.iter().any(|row| row.remaining.is_some()) {
        return Err(Fault::Unsupported);
    }
    Ok(rows)
}

pub(in crate::adapters) fn availability(
    bytes: &[u8],
) -> crate::adapters::Checked<crate::adapters::Check> {
    match usage(bytes) {
        Ok(_) => Ok(crate::adapters::Check::Ready),
        Err(Fault::Unsupported) => Ok(crate::adapters::Check::Unsupported),
        Err(error) => Err(error.into()),
    }
}

pub(in crate::adapters) async fn quota(
    processes: &Processes,
    probe: &Probe,
) -> Result<(Option<String>, Vec<QuotaItem>), Fault> {
    let bytes = processes.output(probe, Query::Usage).await?;
    Ok((None, usage(&bytes)?))
}

// A client that advertises no filesystem, terminal or MCP capabilities cannot
// by itself disable the server's own tools, permission rules or global hooks.
// Each production entry must identify the actual *main* mode verified in A11.
// None of default, auto, accept-edits or plan establishes that guarantee.
const VERIFIED_MAIN_MODES: &[(&str, &str)] = &[];

pub(in crate::adapters) fn verified_mode(probe: &Probe) -> Result<&'static str, Fault> {
    if probe.runtime != Runtime::Antigravity || !crate::adapters::certified(probe) {
        return Err(Fault::Restricted);
    }
    VERIFIED_MAIN_MODES
        .iter()
        .find_map(|&(version, mode)| (version == probe.version).then_some(mode))
        .ok_or(Fault::Restricted)
}

// Keep transport failures intact (the diagnostic Wire converts them to Check).
trait Peer {
    fn write(&mut self, msg: Value) -> impl Future<Output = Result<(), Fault>> + Send;
    fn read(&mut self) -> impl Future<Output = Result<Value, Fault>> + Send;
}

impl Peer for Connection {
    async fn write(&mut self, msg: Value) -> Result<(), Fault> {
        self.send(msg).await
    }
    async fn read(&mut self) -> Result<Value, Fault> {
        self.recv().await
    }
}

async fn receive(wire: &mut impl Peer) -> Result<Value, Fault> {
    let msg = wire.read().await?;
    if msg["jsonrpc"] != "2.0" {
        return Err(Fault::Invalid);
    }
    if msg.get("method").is_some() && msg.get("id").is_some() {
        // Never select an option. ACP requires a cancelled outcome for a
        // pending permission request when terminating the prompt.
        if msg["method"] == "session/request_permission"
            && (msg["id"].is_string() || msg["id"].is_number())
        {
            let _ = wire
                .write(json!({"jsonrpc":"2.0","id":msg["id"],
                "result":{"outcome":{"outcome":"cancelled"}}}))
                .await;
        }
        return Err(Fault::Restricted);
    }
    Ok(msg)
}

fn response(mut message: Value, id: u64) -> Result<Value, Fault> {
    if message["id"] != id || message.get("method").is_some() {
        return Err(Fault::Invalid);
    }
    if let Some(error) = message.get("error") {
        return Err(failure(error));
    }
    if !message["result"].is_object() {
        return Err(Fault::Invalid);
    }
    Ok(message["result"].take())
}

#[derive(PartialEq)]
enum Phase {
    Ready,
    Active,
    Ended,
}

struct Chat<P> {
    wire: P,
    session: String,
    phase: Phase,
    can_close: bool,
}

impl<P: Peer> Chat<P> {
    async fn open(mut wire: P, cwd: &str, version: &str, mode: &str) -> Result<Self, Fault> {
        wire.write(json!({"jsonrpc":"2.0","id":1,"method":"initialize","params":{
            "protocolVersion":1,"clientInfo":{"name":"ai_fairy","version":env!("CARGO_PKG_VERSION")},
            "clientCapabilities":{"fs":{"readTextFile":false,"writeTextFile":false},"terminal":false}
        }})).await?;
        let init = response(receive(&mut wire).await?, 1)?;
        if init["protocolVersion"] != 1 || !init["agentCapabilities"].is_object() {
            return Err(Fault::Unsupported);
        }
        if init["agentInfo"]["name"] != "Antigravity ACP Server"
            || init["agentInfo"]["version"] != version
        {
            return Err(Fault::Restricted);
        }
        let can_close = init["agentCapabilities"]["sessionCapabilities"]["close"].is_object();
        wire.write(json!({"jsonrpc":"2.0","id":2,"method":"session/new",
            "params":{"cwd":cwd,"mcpServers":[]}}))
            .await?;
        let result = response(receive(&mut wire).await?, 2)?;
        if result["modes"]["currentModeId"] != mode
            || result["configOptions"].as_array().is_some_and(|options| {
                options
                    .iter()
                    .any(|entry| entry["id"] == "mode" && entry["currentValue"] != mode)
            })
        {
            return Err(Fault::Restricted);
        }
        let session = result["sessionId"]
            .as_str()
            .filter(|id| !id.is_empty() && id.len() <= 512)
            .ok_or(Fault::Invalid)?
            .to_owned();
        Ok(Self {
            wire,
            session,
            phase: Phase::Ready,
            can_close,
        })
    }

    async fn submit(&mut self, text: &str) -> Result<(), Fault> {
        if self.phase != Phase::Ready {
            return Err(Fault::Busy);
        }
        self.phase = Phase::Active;
        // Never put a user-supplied slash command at the start of an ACP prompt.
        let body = format!("用户消息\n{text}");
        self.wire
            .write(json!({"jsonrpc":"2.0","id":3,"method":"session/prompt",
            "params":{"sessionId":self.session,"prompt":[{"type":"text","text":body}]}}))
            .await
    }

    async fn next(&mut self) -> Result<Event, Fault> {
        if self.phase != Phase::Active {
            return Err(Fault::Cancelled);
        }
        loop {
            let msg = receive(&mut self.wire).await?;
            if msg.get("method").is_none() {
                let result = response(msg, 3)?;
                self.phase = Phase::Ended;
                return match result["stopReason"].as_str() {
                    Some("end_turn") => Ok(Event::Done),
                    Some("cancelled") => Err(Fault::Cancelled),
                    Some("refusal") => Err(Fault::Restricted),
                    Some("max_tokens" | "max_turn_requests") => Err(Fault::Failed),
                    _ => Err(Fault::Invalid),
                };
            }
            if msg["method"] != "session/update" {
                return Err(Fault::Restricted);
            }
            if msg["params"]["sessionId"] != self.session {
                return Err(Fault::Stale);
            }
            let update = &msg["params"]["update"];
            match update["sessionUpdate"].as_str() {
                Some("agent_message_chunk") if update["content"]["type"] == "text" => {
                    let text = update["content"]["text"].as_str().ok_or(Fault::Invalid)?;
                    if !text.is_empty() {
                        return Ok(Event::Text(text.into()));
                    }
                }
                Some(
                    "agent_thought_chunk"
                    | "usage_update"
                    | "session_info_update"
                    | "available_commands_update",
                ) => {}
                // Tool execution, a permission/mode change or unknown payload
                // invalidates the isolation established by session/new.
                _ => return Err(Fault::Restricted),
            }
        }
    }

    async fn cancel(&mut self) {
        if self.phase == Phase::Active {
            self.phase = Phase::Ended;
            let _ = self
                .wire
                .write(json!({"jsonrpc":"2.0","method":"session/cancel",
                "params":{"sessionId":self.session}}))
                .await;
        }
    }

    async fn finish(&mut self) {
        self.cancel().await;
        if self.can_close {
            let _ = self
                .wire
                .write(json!({"jsonrpc":"2.0","method":"session/close","id":4,
                "params":{"sessionId":self.session}}))
                .await;
            let _ = receive(&mut self.wire).await;
        }
    }
}

pub(in crate::adapters) struct Agy<'a> {
    processes: &'a Processes,
    probe: Probe,
    chat: Option<Chat<Connection>>,
}

impl<'a> Agy<'a> {
    pub(in crate::adapters) fn new(processes: &'a Processes, probe: Probe) -> Self {
        Self {
            processes,
            probe,
            chat: None,
        }
    }
}

impl Driver for Agy<'_> {
    async fn open(&mut self) -> Result<Access, Fault> {
        if self.probe.version.is_empty() {
            crate::adapters::bridge::prepare(self.processes, &mut self.probe, true).await?;
        }
        if self.chat.is_some() {
            return Err(Fault::Busy);
        }
        let mode = verified_mode(&self.probe)?;
        let cwd = self.probe.cwd.path().to_str().ok_or(Fault::Invalid)?;
        let wire = self
            .processes
            .spawn(&self.probe, Runtime::Antigravity)
            .await?;
        self.chat = Some(Chat::open(wire, cwd, &self.probe.version, mode).await?);
        Ok(Access {
            account_ref: None,
            isolated: true,
        })
    }

    async fn submit(&mut self, history: &[Exchange], text: &str) -> Result<(), Fault> {
        verified_mode(&self.probe)?;
        if !history.is_empty() {
            return Err(Fault::Stale);
        }
        self.chat
            .as_mut()
            .ok_or(Fault::Disconnected)?
            .submit(text)
            .await
    }

    async fn next(&mut self) -> Result<Event, Fault> {
        self.chat.as_mut().ok_or(Fault::Disconnected)?.next().await
    }

    async fn interrupt(&mut self) {
        if let Some(chat) = &mut self.chat {
            chat.cancel().await
        }
    }

    async fn close(&mut self) {
        if let Some(chat) = &mut self.chat {
            let _ = tokio::time::timeout(Duration::from_millis(500), chat.finish()).await;
            chat.wire.close().await;
        }
        self.chat = None;
    }
}

#[cfg(test)]
mod tests;
