//! A15 exercises real child processes and the production request router.
//! Only the provider protocol and its account/network events are synthetic.
//! Each step waits for an observation rather than relying on scheduler timing.
use super::{tests::echo, Connection, Processes};
use ai_fairy::session::{
    Access, Driver, Event, Exchange, Fault, Request, Runtime, Sessions, Target, HANDSHAKE,
};
use serde_json::{json, Value};
use std::sync::Arc;
use tokio::{sync::mpsc, task::JoinHandle, time::timeout};

struct Local {
    wire: Connection,
    login: Value,
    controls: mpsc::UnboundedReceiver<Value>,
    trace: mpsc::UnboundedSender<Value>,
}

impl Driver for Local {
    async fn open(&mut self) -> Result<Access, Fault> {
        self.wire.send(self.login.take()).await?;
        let reply = self.wire.recv().await?;
        if reply["signedOut"] == true {
            return Err(Fault::SignedOut);
        }
        Ok(Access {
            account_ref: reply["account"].as_str().map(str::to_owned),
            isolated: reply["isolated"] == true,
        })
    }

    async fn submit(&mut self, history: &[Exchange], question: &str) -> Result<(), Fault> {
        let prior: Vec<_> = history.iter().map(|h| (&h.question, &h.answer)).collect();
        self.wire
            .send(json!({"question":question,"prior":prior}))
            .await?;
        // Capture the actual message echoed by the child, including prior turns.
        let received = self.wire.recv().await?;
        self.trace.send(received).map_err(|_| Fault::Cancelled)
    }

    async fn next(&mut self) -> Result<Event, Fault> {
        let step = self.controls.recv().await.ok_or(Fault::Cancelled)?;
        self.wire.send(step).await?;
        let reply = self.wire.recv().await?;
        if reply["offline"] == true {
            return Err(Fault::Network);
        }
        if reply["done"] == true {
            return Ok(Event::Done);
        }
        let delta = reply["delta"].as_str().ok_or(Fault::Invalid)?;
        Ok(Event::Text(delta.into()))
    }

    async fn interrupt(&mut self) {
        let _ = self.wire.send(json!({"method":"cancel"})).await;
        self.trace.send(json!({"interrupt":true})).unwrap();
    }

    async fn close(&mut self) {
        self.wire.close().await;
        // Lease consumes this completion only after the owner's wait.
        self.trace
            .send(json!({"reaped":self.wire.lease.done.is_none()}))
            .unwrap();
    }
}

#[derive(Default)]
struct Pair {
    processes: Processes,
    sessions: Arc<Sessions>,
}

struct Turn {
    request: Request,
    control: mpsc::UnboundedSender<Value>,
    trace: mpsc::UnboundedReceiver<Value>,
    task: JoinHandle<Result<(), Fault>>,
}

impl Pair {
    async fn start(&self, runtime: Runtime, id: &str, account: &str, login: Value) -> Turn {
        let pet = match runtime {
            Runtime::Codex => "codex",
            Runtime::Antigravity => "antigravity",
            Runtime::Dsh => "dsh",
        };
        let request = Request {
            request_id: id.into(),
            target: Target {
                session_id: None,
                direct: None,
                pet_id: pet.into(),
                runtime: Some(runtime),
                generation: 1,
                account_ref: (runtime != Runtime::Dsh).then(|| account.into()),
            },
        };
        let (control, controls) = mpsc::unbounded_channel();
        let (events, trace) = mpsc::unbounded_channel();
        let dsh = (runtime == Runtime::Dsh).then(|| self.processes.dsh_pool(false).unwrap());
        let driver = Local {
            wire: echo(dsh.as_deref().unwrap_or(&self.processes)).await,
            login,
            controls,
            trace: events.clone(),
        };
        let sessions = self.sessions.clone();
        let task = tokio::spawn(sessions_run(sessions, request.clone(), driver, events));
        Turn {
            request,
            control,
            trace,
            task,
        }
    }

    async fn ready(&self, runtime: Runtime, id: &str, account: &str, prior: Value) -> Turn {
        let mut turn = self
            .start(
                runtime,
                id,
                account,
                json!({"account": (runtime != Runtime::Dsh).then_some(account),"isolated":true}),
            )
            .await;
        turn.expect(json!({"question":id,"prior":prior})).await;
        turn
    }
}

async fn sessions_run(
    sessions: Arc<Sessions>,
    request: Request,
    driver: Local,
    events: mpsc::UnboundedSender<Value>,
) -> Result<(), Fault> {
    let question = request.request_id.clone();
    sessions
        .run(
            request,
            question,
            driver,
            |_| true,
            |s| events.send(json!({"text":s})).map_err(|_| Fault::Cancelled),
        )
        .await
}

impl Turn {
    async fn expect(&mut self, expected: Value) {
        assert_eq!(
            timeout(HANDSHAKE, self.trace.recv()).await.unwrap(),
            Some(expected)
        );
    }

    async fn delta(&mut self, text: &str) {
        self.control.send(json!({"delta":text})).unwrap();
        self.expect(json!({"text":text})).await;
    }

    async fn finish(mut self, expected: Result<(), Fault>) {
        if expected.is_ok() {
            self.control.send(json!({"done":true})).unwrap();
        }
        assert_eq!(
            timeout(HANDSHAKE, &mut self.task).await.unwrap().unwrap(),
            expected
        );
        if expected.is_err() {
            self.expect(json!({"interrupt":true})).await;
        }
        self.expect(json!({"reaped":true})).await;
        // Any automatic resubmission or stale chunk is a test failure.
        assert!(self.trace.recv().await.is_none());
    }
}

#[tokio::test]
async fn a15_crash_and_network_loss_do_not_replay_or_cross_the_other_stream() {
    let pair = Pair::default();
    let mut a = pair.ready(Runtime::Codex, "first", "A", json!([])).await;
    let mut b = pair
        .ready(Runtime::Antigravity, "second", "B", json!([]))
        .await;
    a.delta("partial").await;
    b.delta("left").await;

    // The fixture really exits here. No error is injected into the transport.
    a.control.send(json!({"method":"exit"})).unwrap();
    a.finish(Err(Fault::Disconnected)).await;
    assert!(pair.sessions.busy("antigravity"));

    let offline = pair.ready(Runtime::Codex, "offline", "A", json!([])).await;
    offline.control.send(json!({"offline":true})).unwrap();
    offline.finish(Err(Fault::Network)).await;
    b.delta("right").await;

    // A fresh user request reopens the failed side without partial history.
    let mut fresh = pair.ready(Runtime::Codex, "manual", "A", json!([])).await;
    fresh.delta("recovered").await;
    b.finish(Ok(())).await;
    fresh.finish(Ok(())).await;

    let mut follow = pair
        .ready(
            Runtime::Antigravity,
            "next",
            "B",
            json!([["second", "leftright"]]),
        )
        .await;
    follow.delta("start").await;
    pair.sessions.cancel(&follow.request);
    let _ = follow.control.send(json!({"delta":"late"}));
    follow.finish(Err(Fault::Cancelled)).await;
}

#[tokio::test]
async fn a15_account_change_revocation_and_unverified_upgrade_never_submit_old_context() {
    let pair = Pair::default();
    let mut a = pair.ready(Runtime::Codex, "one", "A", json!([])).await;
    a.delta("private").await;
    a.finish(Ok(())).await;
    let active = pair
        .ready(Runtime::Codex, "two", "A", json!([["one", "private"]]))
        .await;
    let mut other = pair
        .ready(Runtime::Antigravity, "steady", "B", json!([]))
        .await;
    pair.sessions.account_changed(Runtime::Codex, Some("new"));
    let _ = active.control.send(json!({"delta":"old"}));
    active.finish(Err(Fault::Cancelled)).await;
    other.delta("unaffected").await;
    other.finish(Ok(())).await;

    for (id, login, error) in [
        (
            "mismatch",
            json!({"account":"A","isolated":true}),
            Fault::Stale,
        ),
        ("revoked", json!({"signedOut":true}), Fault::SignedOut),
        (
            "upgrade",
            json!({"account":"new","isolated":false}),
            Fault::Restricted,
        ),
    ] {
        pair.start(Runtime::Codex, id, "new", login)
            .await
            .finish(Err(error))
            .await;
    }
    let mut new = pair
        .ready(Runtime::Codex, "rechecked", "new", json!([]))
        .await;
    new.delta("clean").await;
    new.finish(Ok(())).await;
}

#[tokio::test]
async fn a21_disabling_balance_then_dsh_preserves_both_other_conversations() {
    let group = Pair::default();
    group.processes.set_dsh_enabled(true);
    group.processes.set_dsh_balance_enabled(true);
    let mut codex = group.ready(Runtime::Codex, "one", "A", json!([])).await;
    let mut agy = group
        .ready(Runtime::Antigravity, "two", "B", json!([]))
        .await;
    let mut dsh = group.ready(Runtime::Dsh, "three", "", json!([])).await;
    let balance = group.processes.dsh_pool(true).unwrap();
    let mut wallet = echo(&balance).await;
    codex.delta("a").await;
    agy.delta("b").await;
    dsh.delta("partial").await;
    group.processes.set_dsh_balance_enabled(false);
    assert!(wallet.recv().await.is_err());
    dsh.delta("still active").await;
    // Match the order used when the DSH profile is disabled.
    group.sessions.invalidate("dsh");
    group.processes.set_dsh_enabled(false);
    dsh.finish(Err(Fault::Cancelled)).await;
    assert!(!group.sessions.busy("dsh"));
    codex.delta("1").await;
    agy.delta("2").await;
    codex.finish(Ok(())).await;
    agy.finish(Ok(())).await;
    for (runtime, request, account, prior) in [
        (Runtime::Codex, "continue-a", "A", json!([["one", "a1"]])),
        (
            Runtime::Antigravity,
            "continue-b",
            "B",
            json!([["two", "b2"]]),
        ),
    ] {
        let mut turn = group.ready(runtime, request, account, prior).await;
        turn.delta("unaffected").await;
        turn.finish(Ok(())).await;
    }
}

#[tokio::test]
async fn a15_shutdown_reaps_its_own_pair_only() {
    let external = Processes::default();
    let mut unrelated = echo(&external).await;
    let pair = Pair::default();
    let a = pair.ready(Runtime::Codex, "one", "A", json!([])).await;
    let b = pair
        .ready(Runtime::Antigravity, "two", "B", json!([]))
        .await;
    pair.sessions.shutdown();
    pair.processes.shutdown();
    a.finish(Err(Fault::Cancelled)).await;
    b.finish(Err(Fault::Cancelled)).await;
    assert!(pair.processes.0.lock().unwrap().workers.is_empty());
    let probe = json!({"unrelated":"still alive"});
    unrelated.send(probe.clone()).await.unwrap();
    assert_eq!(unrelated.recv().await.unwrap(), probe);
    unrelated.close().await;
}

// Keep this separate from unattended CI. It exercises the installed binary
// without inheriting account/profile variables, CLI data or a project cwd.
#[cfg(target_os = "linux")]
#[tokio::test]
#[ignore = "manual Linux check with a locally installed Codex CLI and empty HOME"]
async fn signed_out_codex() {
    use super::{command, Query, IDLE};
    use crate::adapters::{protocol, Check, Probe, Report};

    let (path, _) = crate::adapters::discovery::candidates(Runtime::Codex)
        .into_iter()
        .next()
        .expect("native codex executable on PATH");
    let probe = Probe::at(Runtime::Codex, path).unwrap();
    let root = probe.cwd.path();
    let clean = |args: &[&str], interactive| {
        let mut cmd = command(&probe, args, interactive).unwrap();
        cmd.env_clear()
            .env("HOME", root)
            .env("CODEX_HOME", root)
            .env("XDG_CONFIG_HOME", root)
            .env("LANG", "C.UTF-8")
            .env("PATH", std::env::var_os("PATH").unwrap_or_default());
        cmd
    };
    let owner = Processes::default();
    let version = owner
        .collect(
            clean(Query::Version.args(probe.runtime).unwrap(), false),
            probe.cwd.clone(),
            HANDSHAKE,
        )
        .await
        .unwrap();
    let version = protocol::version(&version).unwrap();
    let help = owner
        .collect(
            clean(Query::Help.args(probe.runtime).unwrap(), false),
            probe.cwd.clone(),
            HANDSHAKE,
        )
        .await
        .unwrap();
    assert!(String::from_utf8_lossy(&help)
        .lines()
        .any(|line| line.split_whitespace().next() == Some("app-server")));
    let mut connection = owner
        .connect(
            clean(&["app-server", "--listen", "stdio://"], true),
            probe.cwd.clone(),
            IDLE,
        )
        .await
        .unwrap();
    let mut report = Report::default();
    // Stop at account/read, even if the CLI unexpectedly reports a login.
    let result = timeout(
        HANDSHAKE,
        protocol::initialize(Runtime::Codex, &mut connection, &mut report, false),
    )
    .await;
    connection.close().await;
    owner.shutdown();
    assert!(connection.lease.done.is_none());
    assert!(owner.0.lock().unwrap().workers.is_empty());
    assert_eq!(report.transport, Check::Ready);
    assert_eq!(result.unwrap(), Err(Check::SignedOut));
    assert!(report.account_ref.is_none());
    assert_eq!(report.quota, Check::Untested);
    assert_eq!(report.chat, Check::Unverified);
    println!("Codex {version}: handshake, signed-out response and process cleanup passed.");
}
