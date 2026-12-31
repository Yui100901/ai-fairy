use super::*;
use serde_json::{json, Value};

fn handshake(runtime: Runtime, messages: Vec<Value>) -> (Report, Checked<()>, Vec<Value>) {
    let mut report = Report::default();
    struct Script {
        sent: Vec<Value>,
        incoming: std::vec::IntoIter<Value>,
    }
    impl protocol::Wire for Script {
        async fn send(&mut self, message: Value) -> Checked<()> {
            self.sent.push(message);
            Ok(())
        }
        async fn receive(&mut self) -> Checked<Value> {
            self.incoming.next().ok_or(Check::Invalid)
        }
    }
    let mut wire = Script {
        sent: vec![],
        incoming: messages.into_iter(),
    };
    let result =
        tauri::async_runtime::block_on(protocol::handshake(runtime, &mut wire, &mut report));
    (report, result, wire.sent)
}

#[test]
fn version_never_returns_an_arbitrary_cli_line() {
    for (raw, expected) in [
        ("codex-cli 0.172.0-alpha.2", "0.172.0-alpha.2"),
        ("codex-cli 0.180.0-alpha.5.1", "0.180.0-alpha.5.1"),
        ("v0.1.0-beta.2.3\nprivate path", "0.1.0-beta.2.3"),
        ("1.2.3-rc.0.1", "1.2.3-rc.0.1"),
        ("agy v1.5.22\nprivate path", "1.5.22"),
        ("1.2.3-private", "1.2.3"),
        ("1.2.3-alpha.1.private", "1.2.3"),
        ("1.2.3-alpha.1.2+private", "1.2.3"),
        ("1.2.3-beta..1", "1.2.3"),
        ("1.2.3-beta.2.", "1.2.3"),
        ("1.2.3-rc.1.123456", "1.2.3"),
        ("1.2.3-rc.1.2.3", "1.2.3"),
    ] {
        assert_eq!(protocol::version(raw.as_bytes()).unwrap(), expected);
    }
    assert_eq!(protocol::version(b"unrecognized"), Err(Check::Invalid));
    assert!(serde_json::from_str::<Runtime>(r#""external""#).is_err());
}

#[test]
fn handshake_only_reads_account_and_quota_without_exposing_account_details() {
    let (report, result, sent) = handshake(
        Runtime::Codex,
        vec![
            json!({"id":1,"result":{"userAgent":"private-device"}}),
            json!({"method":"account/updated","params":{}}),
            json!({"id":2,"result":{"account":{"type":"chatgpt","email":"private@example.invalid"}}}),
            json!({"id":3,"result":{"rateLimitsByLimitId":{"test":{"secondary":{"usedPercent":0}}}}}),
        ],
    );
    result.unwrap();
    assert_eq!(report.login, Login::Chatgpt);
    assert_eq!(report.transport, Check::Ready);
    assert_eq!(report.quota, Check::Ready);
    assert_eq!(report.chat, Check::Unverified);
    assert_eq!(
        sent.iter()
            .map(|v| v["method"].as_str().unwrap())
            .collect::<Vec<_>>(),
        [
            "initialize",
            "initialized",
            "account/read",
            "account/rateLimits/read"
        ]
    );
    assert_eq!(sent[2]["params"]["refreshToken"], false);
    assert!(!serde_json::to_string(&report).unwrap().contains("private"));
}

#[test]
fn codex_without_subscription_skips_quota_and_keeps_chat_disabled() {
    for (account, reason) in [
        (Value::Null, Check::SignedOut),
        (json!({"type":"apiKey"}), Check::Unsupported),
        (json!({"type":"future"}), Check::Unsupported),
    ] {
        let (report, result, sent) = handshake(
            Runtime::Codex,
            vec![
                json!({"id":1,"result":{"userAgent":"Codex"}}),
                json!({"id":2,"result":{"account":account}}),
            ],
        );
        assert_eq!(sent.len(), 3);
        assert_eq!(result, Err(reason));
        assert_eq!(report.transport, Check::Ready);
        assert_eq!(report.chat, Check::Unverified);
    }
}

#[test]
fn invalid_responses_and_inbound_requests_do_not_continue_negotiation() {
    for (reply, reason) in [
        (json!({"id":7,"result":{}}), Check::Invalid),
        (json!({"id":1,"error":{"code":-32601}}), Check::Unsupported),
        (
            json!({"id":1,"error":{"message":"network error"}}),
            Check::Network,
        ),
        (
            json!({"id":1,"method":"requestApproval"}),
            Check::Unverified,
        ),
    ] {
        let (_, result, sent) = handshake(Runtime::Codex, vec![reply]);
        assert_eq!(result, Err(reason));
        assert_eq!(sent.len(), 1);
    }
}

#[test]
fn acp_only_negotiates_capabilities_never_starts_a_session() {
    for version in [1, 2] {
        let (report, result, sent) = handshake(
            Runtime::Antigravity,
            vec![
                json!({"jsonrpc":"2.0","id":1,"result":{"protocolVersion":version,"agentCapabilities":{}}}),
            ],
        );
        assert_eq!(sent.len(), 1);
        assert_eq!(sent[0]["method"], "initialize");
        assert_eq!(sent[0]["params"]["clientCapabilities"]["terminal"], false);
        assert_eq!(report.chat, Check::Unverified);
        assert_eq!(result.is_ok(), version == 1);
    }
}

#[test]
fn only_usable_windows_are_reported_as_supported() {
    let diagnostic = |mut frames: Vec<Value>| {
        let mut messages = vec![
            json!({"id":1,"result":{"userAgent":"test"}}),
            json!({"id":2,"result":{"account":{"type":"chatgpt"}}}),
        ];
        messages.append(&mut frames);
        let (report, result, sent) = handshake(Runtime::Codex, messages);
        result.unwrap();
        assert_eq!(sent.len(), 4);
        assert_eq!(report.chat, Check::Unverified);
        report.quota
    };
    for value in [0, 100, -1, 101] {
        let status = diagnostic(vec![
            json!({"id":3,"result":{"rateLimits":{"primary":{"usedPercent":value}}}}),
        ]);
        assert_eq!(status == Check::Ready, (0..=100).contains(&value));
    }
    let legacy = json!({"primary":{"usedPercent":0}});
    let stale = json!({"rateLimits":legacy,"rateLimitsByLimitId":{"codex":{"primary":{}}}});
    let reply = json!({"id":3,"result":stale});
    assert_eq!(diagnostic(vec![reply.clone()]), Check::Invalid);
    let push = json!({"method":"account/rateLimits/updated","params":{"rateLimits":legacy}});
    assert_eq!(diagnostic(vec![push.clone(), reply.clone()]), Check::Ready);
    assert_eq!(
        diagnostic(vec![push, json!({"method":"account/updated"}), reply]),
        Check::SignedOut
    );
    for (row, status) in [
        (json!({"remaining_fraction":0.25}), Check::Ready),
        (json!({"remaining_count":0}), Check::Ready),
        (json!({"remaining_fraction":2}), Check::Unsupported),
        (json!({"note":"no quota access"}), Check::Unsupported),
    ] {
        let data = json!({"status":"SUCCESS","command":{"data":{"groups":[{"buckets":[row]}]}}});
        assert_eq!(protocol::agy_quota(data.to_string().as_bytes()), Ok(status));
    }
    assert_eq!(protocol::agy_quota(b"not json"), Err(Check::Invalid));
}

#[test]
fn one_user_cannot_restore_quota_from_another_workspace() {
    let scoped = |id: Value, plan: &str| {
        let (report, result, _) = handshake(
            Runtime::Codex,
            vec![
                json!({"id":1,"result":{"userAgent":"test"}}),
                json!({"id":2,"result":{"userId":"user-test","workspaceRouting":{"chatgptAccountId":id},"account":{"type":"chatgpt","planType":plan}}}),
                json!({"method":"account/updated","params":{"authMode":"chatgpt","reason":"workspaceRoutingReady"}}),
                json!({"id":3,"result":{"rateLimits":{"primary":{"usedPercent":1}}}}),
            ],
        );
        result.unwrap();
        report.account_ref
    };
    let a = scoped(json!("workspace-1"), "team");
    assert!(a.is_some());
    assert_ne!(a, scoped(json!("workspace-2"), "team"));
    assert_ne!(a, scoped(Value::Null, "plus"));
    assert_eq!(scoped(Value::Null, "team"), None);
}

#[test]
fn only_session_evidence_can_support_chat_and_usage_never_confirms_login() {
    let (mut acp, result, sent) = handshake(
        Runtime::Antigravity,
        vec![
            json!({"id":1,"result":{"protocolVersion":1,"agentCapabilities":{},
            "loggedIn":true,"verified":true}}),
        ],
    );
    result.unwrap();
    assert_eq!(sent.len(), 1);
    acp.cli = Check::Ready;
    acp.version = Some("9.0.1".into());
    acp.quota = Check::Ready;
    assert_eq!(acp.login, Login::Unknown);
    assert_eq!(
        acp.session_chat(Runtime::Antigravity, true),
        Check::Unverified
    );
    let mut probe = Probe::at(Runtime::Antigravity, PathBuf::from("synthetic")).unwrap();
    probe.version = "9.0.1".into();
    acp.finish_chat(&probe);
    assert_eq!(acp.login, Login::Unknown);
    assert_eq!(acp.quota, Check::Ready);
    assert_eq!(acp.chat, Check::Unverified);

    // Exercise the pure decision with synthetic positive evidence only.
    // Never add a version or a main mode to make a test pass.
    acp.login = Login::SignedIn;
    for quota in [
        Check::Unsupported,
        Check::Network,
        Check::Restricted,
        Check::Timeout,
    ] {
        acp.quota = quota;
        assert_eq!(acp.session_chat(Runtime::Antigravity, true), Check::Ready);
        acp.finish_chat(&probe);
        assert_eq!(acp.chat, Check::Unverified);
        assert_eq!(acp.quota, quota);
        assert_eq!(acp.login, Login::SignedIn);
    }
    acp.transport = Check::Restricted;
    assert_eq!(
        acp.session_chat(Runtime::Antigravity, true),
        Check::Unverified
    );
    acp.transport = Check::Ready;
    acp.version = None;
    assert_eq!(
        acp.session_chat(Runtime::Antigravity, true),
        Check::Unverified
    );
    acp.version = Some("9.0.2".into());
    acp.revoke_login();
    acp.quota = Check::Ready;
    assert_eq!(
        acp.session_chat(Runtime::Antigravity, true),
        Check::Unverified
    );
    assert_eq!(acp.login, Login::SignedOut);
}

#[test]
fn an_account_change_revokes_chat_but_missing_limits_do_not_fake_a_logout() {
    for (event, expected) in [
        (json!({"method":"account/updated"}), Login::SignedOut),
        (json!({"id":3,"result":{}}), Login::Chatgpt),
    ] {
        let (report, result, _) = handshake(
            Runtime::Codex,
            vec![
                json!({"id":1,"result":{"userAgent":"test"}}),
                json!({"id":2,"result":{"userId":"user-test","account":{"type":"chatgpt"}}}),
                event,
            ],
        );
        result.unwrap();
        assert_eq!(report.login, expected);
        assert_eq!(report.chat, Check::Unverified);
        if expected == Login::SignedOut {
            assert!(report.account_ref.is_none());
        }
    }
}

#[test]
fn all_production_routes_stay_closed_for_unknown_or_changed_builds() {
    for runtime in [Runtime::Codex, Runtime::Antigravity, Runtime::Dsh] {
        let mut probe = Probe::at(runtime, PathBuf::from("synthetic")).unwrap();
        for version in ["", "0.0.1", "0.0.2"] {
            probe.version = version.into();
            assert!(!certified(&probe));
            let mut report = Report {
                cli: Check::Ready,
                version: Some(version.into()),
                login: if runtime == Runtime::Codex {
                    Login::Chatgpt
                } else {
                    Login::SignedIn
                },
                transport: Check::Ready,
                quota: if runtime == Runtime::Dsh {
                    Check::Missing
                } else {
                    Check::Ready
                },
                chat: Check::Ready,
                ..Default::default()
            };
            report.finish_chat(&probe);
            assert_eq!(report.chat, Check::Unverified);
            if runtime == Runtime::Dsh {
                assert_eq!(report.quota, Check::Missing);
                report.chat = Check::Restricted;
                report.finish_chat(&probe);
                assert_eq!(report.chat, Check::Restricted);
            }
        }
    }
}
