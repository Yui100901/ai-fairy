use super::*;
use std::collections::VecDeque;

#[derive(Default)]
struct Script {
    inbox: VecDeque<Value>,
    sent: Vec<Value>,
}

impl Wire for Script {
    async fn send(&mut self, msg: Value) -> Result<(), Fault> {
        self.sent.push(msg);
        Ok(())
    }
    async fn read(&mut self) -> Result<Value, Fault> {
        self.inbox.pop_front().ok_or(Fault::Disconnected)
    }
}

fn hello() -> Value {
    json!({"jsonrpc":"2.0","method":"ai-fairy.capabilities","params":{"version":1,"login":"credential-stored",
        "capabilities":{"chatPreset":true,"toolsDisabled":true,"webDisabled":true,"accountProvider":true,"balancePlugin":false}}})
}
fn sdk() -> Value {
    json!({"jsonrpc":"2.0","id":1,"result":{"serverInfo":{"name":"deepseek-harness-sdk-runtime","version":"0.0.1"}}})
}
fn mock(msgs: Vec<Value>) -> Script {
    Script {
        inbox: msgs.into(),
        sent: Vec::new(),
    }
}

#[tokio::test]
async fn checks_every_capability_and_never_prompts_on_inspection() {
    for field in [
        "chatPreset",
        "toolsDisabled",
        "webDisabled",
        "accountProvider",
    ] {
        let mut caps = hello();
        caps["params"]["capabilities"][field] = json!(false);
        let mut script = mock(vec![caps, sdk()]);
        assert!(handshake(&mut script, false)
            .await
            .unwrap()
            .permits()
            .is_err());
        assert_eq!(script.sent.len(), 1);
        assert_eq!(script.sent[0]["method"], "initialize");
        assert_eq!(script.sent[0]["params"]["provider"], "deepseek-account");
        assert_eq!(script.sent[0]["params"]["approvalRequests"], true);
    }
    let mut script = mock(vec![sdk(), hello()]);
    let response = handshake(&mut script, false).await.unwrap();
    assert_eq!(response.permits(), Ok(()));
    assert_eq!(wallet::items(response), Err(Fault::PluginMissing));
    let mut impostor = sdk();
    impostor["result"]["serverInfo"]["name"] = json!("something-else");
    assert!(matches!(
        handshake(&mut mock(vec![impostor]), false).await,
        Err(Fault::Unsupported)
    ));
    let mut unexpected = hello();
    unexpected["params"]["balance"] = json!({"status":"failed"});
    assert!(matches!(
        handshake(&mut mock(vec![sdk(), unexpected]), false).await,
        Err(Fault::Invalid)
    ));
}

#[tokio::test]
async fn balance_prerequisites_are_distinct_and_never_send_a_prompt() {
    for (plugin, provider, login, expected) in [
        (false, true, "credential-stored", Fault::PluginMissing),
        (true, false, "unknown", Fault::Unsupported),
        (true, true, "signed-out", Fault::SignedOut),
        (true, true, "unknown", Fault::Failed),
        (true, true, "credential-stored", Fault::Invalid),
    ] {
        let mut notice = hello();
        notice["params"]["capabilities"]["balancePlugin"] = json!(plugin);
        notice["params"]["capabilities"]["accountProvider"] = json!(provider);
        notice["params"]["login"] = json!(login);
        let mut wire = mock(vec![sdk(), notice]);
        let data = handshake(&mut wire, true).await.unwrap();
        assert_eq!(wallet::items(data), Err(expected));
        assert_eq!(wire.sent.len(), 1);
        assert_eq!(wire.sent[0]["method"], "initialize");
    }
}

fn wallets(rows: Value) -> Result<Vec<QuotaItem>, Fault> {
    let mut msg = hello()["params"].take();
    msg["capabilities"]["balancePlugin"] = json!(true);
    msg["balance"] = rows;
    wallet::items(serde_json::from_value(msg).map_err(|_| Fault::Invalid)?)
}

#[test]
fn wallet_currency_and_purpose_are_independent_never_summed() {
    let now = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap()
        .as_millis() as u64;
    let row = json!({"kind":"recharge","currency":"USD","balance":"1.50"});
    let payload = json!({"status":"ready","observedAt":now,"wallets":[row,row,
        {"kind":"bonus","currency":"USD","balance":"0E-16"},
        {"kind":"recharge","currency":"CNY","balance":"5"}]});
    let data = wallets(payload.clone()).unwrap();
    assert_eq!(data.len(), 3);
    assert!(data
        .iter()
        .all(|row| row.unit == "currency" && row.reset_at.is_none()));
    assert_eq!(data[0].remaining, Some(1.5));
    assert_ne!(data[0].id, data[1].id);
    assert_eq!(data[1].remaining, Some(0.));
    assert_eq!(data[2].currency.as_deref(), Some("CNY"));
    for invalid in ["2.4", "NaN", "1e-999", "not-a-number"] {
        let mut changed = payload.clone();
        changed["wallets"][0]["balance"] = json!(invalid);
        assert_eq!(wallets(changed), Err(Fault::Invalid));
    }
    let mut changed = payload.clone();
    changed["wallets"][0]["private"] = json!("do-not-forward");
    assert_eq!(wallets(changed), Err(Fault::Invalid));
    let mut stale = payload;
    stale["observedAt"] = json!(1);
    assert_eq!(wallets(stale), Err(Fault::Stale));
    for (status, expected) in [
        ("signedOut", Fault::SignedOut),
        ("failed", Fault::Failed),
        ("unsupported", Fault::Unsupported),
    ] {
        assert_eq!(wallets(json!({"status":status})), Err(expected));
    }
}

#[tokio::test]
async fn slash_input_is_ordinary_text_and_reply_is_fenced_by_receipt_and_wait() {
    let mut chat = chat::Chat::new(Script::default()).unwrap();
    let id = chat.session_id().to_owned();
    assert_ne!(id, chat::Chat::new(Script::default()).unwrap().session_id());
    let event = |kind: &str, data: Value| json!({"jsonrpc":"2.0","method":"session.event","params":{"sessionId":id,"event":{"type":kind,"data":data}}});
    chat.wire.inbox = VecDeque::from([
        event("agent/inbox/spliced", json!({"inserted":[{"id":"u1"}]})),
        json!({"jsonrpc":"2.0","id":2,"result":{"messageId":"u1"}}),
        event(
            "assistant/message",
            json!({"message":{"content":[{"type":"reasoning","text":"private"},{"type":"text","text":"回复"}]}}),
        ),
        event("turn/end", json!({"reason":{"kind":"completed"}})),
        json!({"jsonrpc":"2.0","id":3,"result":{}}),
    ]);
    let text = "/permission full-access\n$echo";
    chat.submit(text).await.unwrap();
    assert_eq!(chat.submit(text).await, Err(Fault::Busy));
    assert!(matches!(chat.next().await,Ok(Event::Text(s)) if s=="回复"));
    assert!(matches!(chat.next().await, Ok(Event::Done)));
    assert_eq!(chat.wire.sent[0]["method"], "session/prompt");
    assert_eq!(
        chat.wire.sent[0]["params"]["contentBlocks"],
        json!([{"type":"text","text":text}])
    );
    assert_eq!(chat.wire.sent[1]["method"], "session/wait");
    finish(&mut chat.wire).await;
    assert_eq!(chat.wire.sent[2]["method"], "shutdown")
}

#[tokio::test]
async fn refuses_foreign_sessions_approvals_and_unsigned_builds() {
    let mut chat = chat::Chat::new(mock(vec![
        json!({"jsonrpc":"2.0","method":"session.event","params":{"sessionId":"wrong"}}),
    ]))
    .unwrap();
    chat.submit("one").await.unwrap();
    assert!(matches!(chat.next().await, Err(Fault::Stale)));
    let mut wire = mock(vec![
        json!({"jsonrpc":"2.0","method":"approval/request","id":6,"params":{"reason":"private"}}),
    ]);
    assert_eq!(frame(&mut wire).await, Err(Fault::Restricted));
    assert_eq!(
        wire.sent[0],
        json!({"jsonrpc":"2.0","id":6,"result":{"outcome":"rejected"}})
    );
    let processes = Processes::default();
    let probe = Probe {
        help: Default::default(),
        path: "never-launched".into(),
        cwd: std::sync::Arc::new(tempfile::tempdir().unwrap()),
        runtime: Runtime::Dsh,
        version: "0.0.0".into(),
    };
    assert!(!certified(&probe));
    assert_eq!(
        Dsh::new(&processes, probe).submit(&[], "hello").await,
        Err(Fault::Restricted)
    );
    assert_eq!(supported(b"--profile <name>\n--patch <path>"), Ok(()));
    assert_eq!(supported(b"--profile <name>"), Err(Fault::Unsupported));
}
