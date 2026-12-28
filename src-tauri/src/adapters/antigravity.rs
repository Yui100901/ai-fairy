//! Antigravity usage and ACP are independent. Neither endpoint documents a
//! stable account identifier. Never substitute a display name, email or session
//! ID for one, or carry another connection's history into a new ACP session.
use super::{transport::Connection, Fault, Probe, Processes, Query, QuotaItem, Runtime};
use ai_fairy::session::{Access, Driver, Event, Exchange};
use serde_json::{json, Value};
use std::{collections::HashSet, future::Future, time::Duration};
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
        super::protocol::failure(diagnostic.as_bytes()).into()
    }
}

// agy can exit nonzero with a structured error on stdout. Never turn
// a nonzero exit into success, even if it also printed some quota rows.
pub(super) fn command_failure(bytes: &[u8]) -> Fault {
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
pub(super) fn normalize_usage(bytes: Vec<u8>, version: &str) -> Result<Vec<u8>, Fault> {
    let mut parts = version
        .split('.')
        .map(|n| n.parse::<u32>().unwrap_or_default());
    let build = (parts.next(), parts.next(), parts.next());
    if build >= (Some(1), Some(5), Some(28)) {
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
    } else if let Some(amount) = bucket
        .get("remaining_amount")
        .or_else(|| bucket.get("remaining_count"))
    {
        let count = amount
            .as_f64()
            .filter(|v| (0.0..=9_007_199_254_740_991.0).contains(v) && v.fract() == 0.);
        ("count", count)
    } else if bucket["unit"] == "count" {
        ("count", None)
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
    let mut seen = HashSet::new();
    let mut rows = Vec::new();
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
            if !seen.insert((key.to_owned(), id.clone(), window.to_owned(), unit)) {
                continue;
            }
            rows.push(QuotaItem {
                id,
                group: title.clone(),
                window: window.to_owned(),
                unit,
                currency: None,
                remaining,
                reset_at: reset(&bucket["reset_time"]),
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

pub(super) fn availability(bytes: &[u8]) -> super::Checked<super::Check> {
    match usage(bytes) {
        Ok(_) => Ok(super::Check::Ready),
        Err(Fault::Unsupported) => Ok(super::Check::Unsupported),
        Err(error) => Err(error.into()),
    }
}

pub(super) async fn quota(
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

fn verified_mode(probe: &Probe) -> Result<&'static str, Fault> {
    if probe.runtime != Runtime::Antigravity || !super::certified(probe) {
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

pub(super) struct Agy<'a> {
    processes: &'a Processes,
    probe: Probe,
    chat: Option<Chat<Connection>>,
}

impl<'a> Agy<'a> {
    pub(super) fn new(processes: &'a Processes, probe: Probe) -> Self {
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
            super::bridge::prepare(self.processes, &mut self.probe, true).await?;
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
mod tests {
    use super::*;
    use std::collections::VecDeque;

    fn sample(groups: Value) -> Vec<u8> {
        serde_json::to_vec(
            &json!({"status":"SUCCESS","command":{"name":"usage","data":{
                "account_email":"ignore@example.test","groups":groups
            }}}),
        )
        .unwrap()
    }

    #[test]
    fn equal_windows_in_distinct_groups_stay_separate_and_count_is_not_a_percent() {
        let rows = usage(&sample(json!([
            {"name":"Gemini Models","buckets":[
                {"id":"shared","window":"weekly","remaining_fraction":0.125,"reset_time":"2026-01-01T08:00:00.123+08:00"},
                {"id":"shared","window":"weekly","remaining_fraction":0.125},
                {"id":"fast","window":"5h","remaining_count":0,"reset_time":"1970-01-01T00:00:00Z"}
            ]},
            {"name":"Other","buckets":[
                {"id":"shared","window":"weekly","remaining_count":1234,"reset_time":1767225600}
            ]}
        ]))).unwrap();
        assert_eq!(rows.len(), 3);
        assert_eq!(rows[0].group, "Gemini Models");
        assert_eq!(rows[0].window, rows[2].window);
        assert_ne!(rows[0].group, rows[2].group);
        assert_eq!(rows[0].id, "shared");
        assert_eq!((rows[0].unit, rows[0].remaining), ("percent", Some(12.5)));
        assert_eq!(rows[0].reset_at, Some(1_767_225_600_123));
        assert_eq!(
            (rows[1].unit, rows[1].remaining, rows[1].reset_at),
            ("count", Some(0.0), None)
        );
        assert_eq!((rows[2].unit, rows[2].remaining), ("count", Some(1234.0)));
        assert_eq!(rows[2].reset_at, Some(1_767_225_600_000));
        assert!(rows[2].currency.is_none());
    }

    #[test]
    fn missing_fields_are_unknown_and_do_not_erase_other_groups() {
        let rows = usage(&sample(json!([
            {"name":"No visibility"},
            {"name":"ignore@example.test","buckets":[{"window":"weekly","remaining_fraction":2.0,"reset_time":"not a date"}]},
            {"name":"Available","buckets":[
                {"id":"short","remaining_count":-5},
                {"id":"long","remaining_fraction":null},
                {"id":"count","remaining_count":42}
            ]}
        ]))).unwrap();
        assert_eq!(rows.len(), 4);
        assert!(rows[..3].iter().all(|row| row.remaining.is_none()));
        assert!(rows[0].reset_at.is_none() && !rows[0].group.contains('@'));
        assert_eq!(rows[3].remaining, Some(42.0));
    }

    #[test]
    fn unavailable_quota_auth_policy_and_transient_errors_are_distinct() {
        assert!(matches!(usage(&sample(json!([]))), Err(Fault::Unsupported)));
        assert!(matches!(usage(b"not json"), Err(Fault::Invalid)));
        for (message, expected) in [
            ("GEMINI_API_KEY", Fault::Unsupported),
            ("AUTH_REQUIRED", Fault::SignedOut),
            ("restricted by organization", Fault::Restricted),
            ("network error", Fault::Network),
            ("RESOURCE_EXHAUSTED", Fault::Quota),
        ] {
            let bytes =
                serde_json::to_vec(&json!({"status":"ERROR","error":{"message":message}})).unwrap();
            assert_eq!(usage(&bytes).err(), Some(expected));
        }
    }

    #[test]
    fn usage_and_diagnostics_agree_on_visibility_errors_and_real_zero() {
        use super::super::Check;
        let valid = sample(json!([
            {"name":"Gemini Models","buckets":[
                {"id":"gemini-weekly","window":"weekly","remaining_fraction":0},
                {"id":"gemini-5h","window":"5h","remaining_fraction":0.9978},
            ]},
            {"name":"Other","description":"Contact your administrator","buckets":[]}
        ]));
        assert_eq!(availability(&valid), Ok(Check::Ready));
        let rows = usage(&valid).unwrap();
        assert_eq!(rows.len(), 2);
        assert_eq!(rows[0].remaining, Some(0.0));
        assert!((rows[1].remaining.unwrap() - 99.78).abs() < 1e-9);
        for (groups, expected) in [
            (
                json!([{"name":"Workspace","description":"Contact your administrator","buckets":[]}]),
                Err(Check::Restricted),
            ),
            (json!([{"buckets":[]}]), Ok(Check::Unsupported)),
            (
                json!([{"buckets":[{"remaining_fraction":1.005}]}]),
                Ok(Check::Unsupported),
            ),
            (json!([{"moved":[]}]), Err(Check::Invalid)),
        ] {
            let bytes = sample(groups);
            assert_eq!(availability(&bytes), expected);
            assert!(usage(&bytes).is_err());
        }
        let other = br#"{"status":"SUCCESS","command":{"name":"chat","data":{"groups":[]}}}"#;
        assert_eq!(availability(other), Err(Check::Invalid));
        for (code, expected) in [
            (401, Fault::SignedOut),
            (403, Fault::Restricted),
            (429, Fault::Quota),
        ] {
            let error = json!({"status":"ERROR","error":{"code":code}}).to_string();
            assert_eq!(command_failure(error.as_bytes()), expected);
            assert_eq!(usage(error.as_bytes()), Err(expected));
        }
        assert_eq!(
            command_failure(b"unknown command usage"),
            Fault::Unsupported
        );
    }

    #[test]
    fn counts_preserve_real_zero_but_exclude_disabled_and_legacy_placeholders() {
        let bytes = sample(json!([{"buckets":[
            {"id":"empty","remaining_amount":0},
            {"id":"real","remaining_amount":12},
            {"id":"hidden","remaining_amount":40,"disabled":true},
            {"id":"fraction","remaining_fraction":0}
        ]}]));
        for (version, expected) in [("1.5.27", None), ("1.5.28", Some(0.)), ("1.6.0", Some(0.))] {
            let rows = usage(&normalize_usage(bytes.clone(), version).unwrap()).unwrap();
            assert_eq!(rows.len(), 3);
            assert_eq!((rows[0].unit, rows[0].remaining), ("count", expected));
            assert_eq!(rows[1].remaining, Some(12.));
            assert_eq!(rows[2].remaining, Some(0.));
        }
        assert_eq!(
            usage(&sample(
                json!([{"buckets":[{"disabled":true,"remaining_fraction":0}]}])
            )),
            Err(Fault::Restricted)
        );
    }

    struct Script {
        sent: Vec<Value>,
        incoming: VecDeque<Value>,
    }

    impl Peer for Script {
        async fn write(&mut self, msg: Value) -> Result<(), Fault> {
            self.sent.push(msg);
            Ok(())
        }
        async fn read(&mut self) -> Result<Value, Fault> {
            self.incoming.pop_front().ok_or(Fault::Disconnected)
        }
    }

    // A synthetic restricted main mode, never entered in VERIFIED_MAIN_MODES.
    const MODE: &str = "fixture-only";
    const VERSION: &str = "0.0.0";
    const CWD: &str = "/empty-test-dir";

    fn script() -> Script {
        Script {
            sent: Vec::new(),
            incoming: VecDeque::from([
                json!({"jsonrpc":"2.0","id":1,"result":{"protocolVersion":1,
                    "agentInfo":{"name":"Antigravity ACP Server","version":VERSION},
                    "agentCapabilities":{"sessionCapabilities":{"close":{}}}}}),
                json!({"jsonrpc":"2.0","id":2,"result":{"sessionId":"fresh",
                    "modes":{"currentModeId":MODE},"configOptions":[{"id":"mode","currentValue":MODE}]}}),
            ]),
        }
    }

    fn update(what: &str) -> Value {
        json!({"jsonrpc":"2.0","method":"session/update","params":{"sessionId":"fresh",
            "update":{"sessionUpdate":what,"content":{"type":"text","text":"你好"}}}})
    }

    async fn active(events: Vec<Value>) -> Chat<Script> {
        let mut wire = script();
        wire.incoming.extend(events);
        let mut chat = Chat::open(wire, CWD, VERSION, MODE).await.unwrap();
        chat.submit("/usage").await.unwrap();
        chat
    }

    #[tokio::test]
    async fn acp_streams_only_answer_text_with_no_dependency_on_usage() {
        assert!(usage(&sample(json!([]))).is_err());
        let mut chat = active(vec![
            update("agent_thought_chunk"),
            update("agent_message_chunk"),
            json!({"jsonrpc":"2.0","id":3,"result":{"stopReason":"end_turn"}}),
            json!({"jsonrpc":"2.0","id":4,"result":{}}),
        ])
        .await;
        assert!(matches!(chat.next().await, Ok(Event::Text(text)) if text == "你好"));
        assert!(matches!(chat.next().await, Ok(Event::Done)));
        chat.finish().await;
        let calls = chat.wire.sent;
        assert_eq!(
            calls
                .iter()
                .map(|v| v["method"].as_str().unwrap())
                .collect::<Vec<_>>(),
            [
                "initialize",
                "session/new",
                "session/prompt",
                "session/close"
            ]
        );
        assert_eq!(
            calls[0]["params"]["clientCapabilities"],
            json!({"terminal":false,"fs":{"readTextFile":false,"writeTextFile":false}})
        );
        assert_eq!(calls[1]["params"], json!({"cwd":CWD,"mcpServers":[]}));
        assert_eq!(calls[2]["params"]["sessionId"], "fresh");
        let text = calls[2]["params"]["prompt"][0]["text"].as_str().unwrap();
        assert!(text.ends_with("/usage") && !text.starts_with('/'));
    }

    #[tokio::test]
    async fn cancellation_is_idempotent_and_suppresses_late_chunks() {
        let mut chat = active(vec![update("agent_message_chunk")]).await;
        chat.cancel().await;
        chat.cancel().await;
        assert!(matches!(chat.next().await, Err(Fault::Cancelled)));
        assert_eq!(chat.wire.sent.len(), 4);
        assert_eq!(
            chat.wire.sent[3],
            json!({"jsonrpc":"2.0","method":"session/cancel",
            "params":{"sessionId":"fresh"}})
        );
    }

    #[tokio::test]
    async fn permission_requests_are_cancelled_and_tools_or_foreign_updates_are_rejected() {
        let mut chat = active(vec![json!({"jsonrpc":"2.0","id":"deny-me",
            "method":"session/request_permission","params":{"sessionId":"fresh"}})])
        .await;
        assert!(matches!(chat.next().await, Err(Fault::Restricted)));
        assert_eq!(
            chat.wire.sent[3],
            json!({"jsonrpc":"2.0","id":"deny-me",
            "result":{"outcome":{"outcome":"cancelled"}}})
        );
        let mut other = update("agent_message_chunk");
        other["params"]["sessionId"] = json!("another");
        for (event, fault) in [
            (update("tool_call"), Fault::Restricted),
            (update("current_mode_update"), Fault::Restricted),
            (other, Fault::Stale),
            (json!({"jsonrpc":"2.0","id":8,"result":{}}), Fault::Invalid),
            (
                json!({"jsonrpc":"2.0","id":3,"result":{"stopReason":"cancelled"}}),
                Fault::Cancelled,
            ),
        ] {
            assert_eq!(active(vec![event]).await.next().await.err(), Some(fault));
        }
        assert!(matches!(
            active(vec![]).await.next().await,
            Err(Fault::Disconnected)
        ));
    }

    #[tokio::test]
    async fn unknown_mode_or_conflicting_main_mode_never_allows_a_prompt() {
        for mode in ["default", "auto", "accept-edits", "plan", ""] {
            let mut wire = script();
            wire.incoming[1]["result"]["modes"]["currentModeId"] = json!(mode);
            assert!(matches!(
                Chat::open(wire, CWD, VERSION, MODE).await,
                Err(Fault::Restricted)
            ));
        }
        let mut wire = script();
        wire.incoming[1]["result"]["configOptions"][0]["currentValue"] = json!("auto");
        assert!(matches!(
            Chat::open(wire, CWD, VERSION, MODE).await,
            Err(Fault::Restricted)
        ));
        assert!(matches!(
            Chat::open(script(), CWD, "different", MODE).await,
            Err(Fault::Restricted)
        ));
    }

    #[tokio::test]
    async fn uncertified_driver_rejects_before_launch_or_submit() {
        let probe = Probe {
            help: Default::default(),
            runtime: Runtime::Antigravity,
            path: std::path::PathBuf::from("does-not-exist"),
            cwd: std::sync::Arc::new(tempfile::tempdir().unwrap()),
            version: VERSION.into(),
        };
        let processes = Processes::default();
        let mut driver = Agy::new(&processes, probe);
        assert!(matches!(driver.open().await, Err(Fault::Restricted)));
        assert!(matches!(
            driver.submit(&[], "never sent").await,
            Err(Fault::Restricted)
        ));
        assert!(driver.chat.is_none());
    }
}
