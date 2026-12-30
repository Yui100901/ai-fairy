use super::*;
use crate::adapters::{account_ref, Check, Checked};
use std::sync::Arc;

#[test]
fn multi_limit_ids_precede_legacy_and_unknown_is_not_zero() {
    let sample = json!({
        "rateLimits":{"primary":{"usedPercent":70}},
        "rateLimitsByLimitId":{
            "codex":{"limitName":"Plus","primary":{"usedPercent":92,"windowDurationMins":300,"resetsAt":1800000000},
                "secondary":{"usedPercent":0,"windowDurationMins":10080}},
            "mini":{"primary":{"usedPercent":101,"resetsAt":-5}}
        }
    });
    let values = rows(&sample);
    assert_eq!(values.len(), 3);
    assert_eq!(values[0].remaining, Some(8.0));
    assert_eq!(values[0].window, "5 小时");
    assert_eq!(values[0].reset_at, Some(1800000000000));
    assert_eq!(values[1].remaining, Some(100.0));
    assert_eq!(values[1].window, "7 天");
    assert_eq!(values[2].remaining, None);
    assert_eq!(values[2].reset_at, None);
    let legacy = rows(&json!({"rateLimits":{"primary":{"usedPercent":100}}}));
    assert_eq!(legacy.len(), 1);
    assert_eq!(legacy[0].remaining, Some(0.0));
}

#[test]
fn a_legacy_alias_cannot_overwrite_the_current_limit_or_invent_a_second_window() {
    let values = rows(&json!({
        "rateLimitsByLimitId":{"alias":{"limitId":"mini","primary":{"usedPercent":99}}},
        "rateLimits":{"limitId":"mini","primary":{"usedPercent":0},"secondary":{"usedPercent":5}}
    }));
    assert_eq!(values.len(), 1);
    assert_eq!(values[0].id, "mini/primary");
    assert_eq!(values[0].remaining, Some(1.));
}

struct Script(std::vec::IntoIter<Value>);
impl Wire for Script {
    async fn send(&mut self, msg: Value) -> Checked<()> {
        assert_eq!(msg, json!({"id":3,"method":"account/rateLimits/read"}));
        Ok(())
    }
    async fn receive(&mut self) -> Checked<Value> {
        self.0.next().ok_or(Check::Invalid)
    }
}

#[tokio::test]
async fn repeated_push_preserves_other_windows_and_account_change_aborts() {
    let value = json!({"rateLimits":{"limitId":"codex","primary":{"usedPercent":92}}});
    let push = json!({"method":"account/rateLimits/updated","params":value});
    let reply = json!({"id":3,"result":{"rateLimits":{"primary":{"usedPercent":65},"secondary":{"usedPercent":20}}}});
    let mut wire = Script(vec![push.clone(), push, reply].into_iter());
    let mut snapshot = limits(&mut wire).await.unwrap();
    assert_eq!(snapshot.len(), 2);
    assert_eq!(snapshot[0].remaining, Some(8.0));
    assert_eq!(snapshot[1].remaining, Some(80.0));
    assert!(!overlay(&mut snapshot, rows(&value)));
    for (packet, reason) in [
        (json!({"method":"account/updated"}), Fault::Stale),
        (json!({"id":3,"error":{"code":429}}), Fault::Quota),
        (json!({"id":3,"error":{"code":401}}), Fault::SignedOut),
        (
            json!({"id":3,"method":"requestApproval"}),
            Fault::Restricted,
        ),
        (json!({"id":9}), Fault::Invalid),
    ] {
        assert_eq!(
            limits(&mut Script(vec![packet].into_iter())).await,
            Err(reason)
        );
    }
}

#[test]
fn accounts_are_opaque_stable_and_runtime_scoped() {
    let digest = |key| account_ref(Runtime::Codex, key);
    assert_ne!(digest("user-A"), digest("user-B"));
    assert_ne!(
        digest("user-A"),
        account_ref(Runtime::Antigravity, "user-A")
    );
    assert_eq!(digest("user-A"), digest("user-A"));
    let id = digest("user-A").unwrap();
    assert!(id.starts_with("acct-") && id.len() == 69 && !id.contains("user-A"));
    assert_eq!(digest(""), None);
    assert_eq!(digest("no@example.invalid"), None);
}

#[tokio::test]
async fn unverified_build_never_launches_the_server() {
    for build in ["0.172.0-alpha.2", "0.180.0-alpha.5.1"] {
        let probe = Probe {
            help: Default::default(),
            runtime: Runtime::Codex,
            path: "never-execute".into(),
            version: protocol::version(build.as_bytes()).unwrap(),
            cwd: Arc::new(tempfile::tempdir().unwrap()),
        };
        let processes = Processes::default();
        let mut driver = Codex::new(&processes, probe, |_, _| panic!());
        assert!(matches!(driver.open().await, Err(Fault::Restricted)));
        assert!(driver.wire.is_none());
    }
}

#[test]
fn require_explicit_thread_isolation_before_prompt() {
    let params = &start()["params"];
    assert_eq!(params["approvalPolicy"], "never");
    assert_eq!(params["isolatedDynamicTools"], true);
    assert_eq!(params["environments"], json!([]));
    let response = json!({"isolatedDynamicTools":true,"instructionSources":[],"approvalPolicy":"never",
        "sandbox":{"type":"readOnly","networkAccess":false},
        "thread":{"id":"test-only","cliVersion":"1.0.0","ephemeral":true,"environments":[]}});
    assert_eq!(isolated(&response, "1.0.0").unwrap(), "test-only");
    assert_eq!(isolated(&response, "1.0.1"), Err(Fault::Restricted));
    for field in [
        "/isolatedDynamicTools",
        "/instructionSources",
        "/thread/ephemeral",
        "/thread/environments",
        "/sandbox/networkAccess",
        "/approvalPolicy",
    ] {
        let mut unsafe_response = response.clone();
        *unsafe_response.pointer_mut(field).unwrap() = Value::Null;
        assert_eq!(isolated(&unsafe_response, "1.0.0"), Err(Fault::Restricted));
    }
    let message = prompt(
        "test-only",
        &[Exchange {
            question: "first".into(),
            answer: "one".into(),
        }],
        "second\n\"part\"",
    );
    let data: Value =
        serde_json::from_str(message["params"]["input"][0]["text"].as_str().unwrap()).unwrap();
    assert_eq!(data["previous"][0]["assistant"], "one");
    assert_eq!(data["current"], "second\n\"part\"");
    assert_eq!(message["method"], "turn/start");
}

#[test]
fn only_current_text_and_completion_are_accepted() {
    let next = |packet: Value| event(&packet, "a", "1");
    let delta = json!({"method":"item/agentMessage/delta","params":{"threadId":"a","turnId":"1","delta":"好"}});
    assert!(matches!(next(delta.clone()),Ok(Some(Event::Text(s))) if s=="好"));
    for key in ["threadId", "turnId"] {
        let mut stale = delta.clone();
        stale["params"][key] = json!("other");
        assert!(matches!(next(stale), Err(Fault::Stale)));
    }
    assert!(matches!(
        next(
            json!({"method":"turn/completed","params":{"threadId":"a","turn":{"id":"1","status":"completed"}}})
        ),
        Ok(Some(Event::Done))
    ));
    assert!(matches!(
        next(json!({"method":"account/updated"})),
        Err(Fault::Stale)
    ));
    for packet in [
        json!({"method":"item/tool/call","id":8}),
        json!({"method":"item/started","params":{"item":{"type":"commandExecution"}}}),
        json!({"method":"item/completed","params":{"item":{"type":"mcpToolCall"}}}),
    ] {
        assert!(matches!(next(packet), Err(Fault::Restricted)))
    }
}
