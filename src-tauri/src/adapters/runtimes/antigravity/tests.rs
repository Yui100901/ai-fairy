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
fn same_named_groups_and_late_data_keep_distinct_alert_identities() {
    let raw = sample(json!([
        {"name":"Gemini","id":"group-a","buckets":[
            {"id":"bucket","window":"weekly","remaining_amount":null},
            {"id":"bucket","window":"weekly","remaining_amount":0,"remaining_count":8},
            {"id":"bucket","window":"weekly","remaining_count":8,"reset_time":1767225600}
        ]},
        {"name":"Gemini","id":"group-b","buckets":[
            {"id":"bucket","window":"weekly","remaining_amount":null,"remaining_count":0}
        ]}
    ]));
    let normalized = normalize_usage(raw, "1.5.27").unwrap();
    let rows = usage(&normalized).unwrap();
    assert_eq!(rows.len(), 2);
    assert_eq!(rows[0].remaining, Some(8.0));
    assert_eq!(rows[0].reset_at, Some(1_767_225_600_000));
    assert_eq!(rows[1].remaining, Some(0.0));
    assert_eq!(rows[0].id, rows[1].id);
    assert_ne!(rows[0].group, rows[1].group);
    assert_eq!(rows[0].unit, "count");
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
    use crate::adapters::Check;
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
    for (version, expected) in [
        ("1.5.27", None),
        ("1.5.28-alpha.5.1", None),
        ("1.5.28-rc.1", None),
        ("1.5.28", Some(0.)),
        ("1.5.29-alpha.5.1", Some(0.)),
        ("1.5.29-beta.2", Some(0.)),
        ("1.6.0", Some(0.)),
    ] {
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
