use super::*;
use std::sync::{
    atomic::{AtomicBool, Ordering},
    Arc,
};
use tokio::sync::mpsc;

fn request(id: &str) -> Request {
    Request {
        target: Target {
            pet_id: "codex".into(),
            generation: 1,
            account_ref: Some("test".into()),
            runtime: Runtime::Codex,
        },
        request_id: id.into(),
    }
}

#[derive(Default)]
struct Trace {
    sent: Mutex<Vec<(usize, String)>>,
    closed: AtomicBool,
    interrupted: AtomicBool,
}
struct Double {
    account: Option<String>,
    isolated: bool,
    delay: Duration,
    replies: mpsc::UnboundedReceiver<Event>,
    trace: Arc<Trace>,
}
fn fake() -> (Double, mpsc::UnboundedSender<Event>, Arc<Trace>) {
    let (tx, rx) = mpsc::unbounded_channel();
    let trace = Arc::new(Trace::default());
    (
        Double {
            account: Some("test".into()),
            isolated: true,
            delay: Duration::ZERO,
            replies: rx,
            trace: trace.clone(),
        },
        tx,
        trace,
    )
}
impl Driver for Double {
    async fn open(&mut self) -> Result<Access, Fault> {
        if !self.delay.is_zero() {
            tokio::time::sleep(self.delay).await;
        }
        Ok(Access {
            account_ref: self.account.clone(),
            isolated: self.isolated,
        })
    }
    async fn submit(&mut self, h: &[Exchange], q: &str) -> Result<(), Fault> {
        self.trace.sent.lock().unwrap().push((h.len(), q.into()));
        Ok(())
    }
    async fn next(&mut self) -> Result<Event, Fault> {
        self.replies.recv().await.ok_or(Fault::Disconnected)
    }
    async fn interrupt(&mut self) {
        self.trace.interrupted.store(true, Ordering::SeqCst);
    }
    async fn close(&mut self) {
        self.trace.closed.store(true, Ordering::SeqCst);
    }
}

#[tokio::test]
async fn two_pets_can_interleave_but_the_cancelled_lease_cannot_emit() {
    let sessions = Arc::new(Sessions::default());
    let start = |r: Request| {
        let sessions = sessions.clone();
        let (d, tx, trace) = fake();
        let (send, rx) = mpsc::unbounded_channel();
        let task = tokio::spawn(async move {
            sessions
                .run(
                    r,
                    "Q".into(),
                    d,
                    |_| true,
                    move |s| send.send(s).map_err(|_| Fault::Cancelled),
                )
                .await
        });
        (task, tx, rx, trace)
    };
    let a = request("a");
    let mut b = request("b");
    b.target.pet_id = "antigravity".into();
    b.target.runtime = Runtime::Antigravity;
    let (one, tx, mut rx, trace) = start(a.clone());
    let (two, ty, mut ry, _) = start(b.clone());
    tx.send(Event::Text("A".into())).unwrap();
    ty.send(Event::Text("B".into())).unwrap();
    assert_eq!(rx.recv().await.unwrap(), "A");
    assert_eq!(ry.recv().await.unwrap(), "B");
    assert_eq!(start(request("c")).0.await.unwrap(), Err(Fault::Busy));
    let mut wrong = b.clone();
    wrong.request_id = "a".into();
    sessions.cancel(&wrong);
    assert!(sessions.busy("antigravity"));
    sessions.cancel(&a);
    let _ = tx.send(Event::Text("late".into()));
    ty.send(Event::Text("2".into())).unwrap();
    ty.send(Event::Done).unwrap();
    assert_eq!(one.await.unwrap(), Err(Fault::Cancelled));
    assert!(rx.recv().await.is_none());
    assert!(trace.interrupted.load(Ordering::SeqCst) && trace.closed.load(Ordering::SeqCst));
    assert_eq!(two.await.unwrap(), Ok(()));
    assert_eq!(ry.recv().await.unwrap(), "2");
    assert_eq!(start(b).0.await.unwrap(), Err(Fault::Stale));
}

#[tokio::test(start_paused = true)]
async fn handshake_and_idle_stream_have_distinct_deadlines_and_never_replay() {
    let s = Sessions::default();
    for (id, delay, deadline) in [
        ("open", Duration::from_secs(11), HANDSHAKE),
        ("silent", Duration::ZERO, SILENCE),
    ] {
        let (mut driver, _tx, trace) = fake();
        driver.delay = delay;
        let start = tokio::time::Instant::now();
        assert_eq!(
            s.run(request(id), "Q".into(), driver, |_| true, |_| Ok(()))
                .await,
            Err(Fault::Timeout)
        );
        assert_eq!(start.elapsed(), deadline);
        assert_eq!(
            trace.sent.lock().unwrap().len(),
            usize::from(delay.is_zero())
        );
        assert!(!s.busy("codex") && trace.closed.load(Ordering::SeqCst));
    }
}

#[tokio::test]
async fn handshake_revalidates_account_isolation_and_binding_before_submit() {
    for reason in [Fault::Restricted, Fault::SignedOut, Fault::Stale] {
        let (mut d, _tx, t) = fake();
        if reason == Fault::Restricted {
            d.isolated = false;
        }
        if reason == Fault::SignedOut {
            d.account = None;
        }
        let changed = AtomicBool::new(false);
        let result = Sessions::default()
            .run(
                request("first"),
                "q".into(),
                d,
                |_| reason != Fault::Stale || !changed.swap(true, Ordering::SeqCst),
                |_| Ok(()),
            )
            .await;
        assert_eq!(
            result,
            Err(if reason == Fault::Restricted {
                reason
            } else {
                Fault::Stale
            })
        );
        assert!(t.sent.lock().unwrap().is_empty());
    }
}

#[tokio::test]
async fn context_is_bounded_and_never_reused_for_unidentified_accounts() {
    let s = Sessions::default();
    for i in 0..11 {
        let mut r = request(&i.to_string());
        let (mut d, tx, t) = fake();
        if i == 8 {
            r.target.generation = 2;
        }
        if i >= 9 {
            r.target.account_ref = None;
            d.account = None;
        }
        tx.send(Event::Text("answer".into())).unwrap();
        tx.send(Event::Done).unwrap();
        s.run(r, "q".into(), d, |_| true, |_| Ok(())).await.unwrap();
        assert_eq!(
            t.sent.lock().unwrap()[0].0,
            if i < 8 { i.min(6) } else { 0 }
        );
    }
    s.shutdown();
    assert!(s.lock()["codex"].history.is_empty());
}

#[test]
fn old_lease_cannot_finish_after_a_reset_or_a_new_request() {
    let s = Sessions::default();
    let a = request("a");
    let b = request("b");
    let (mut first, _) = s.reserve(&a).unwrap();
    s.reset(&a.target);
    let (_second, _) = s.reserve(&b).unwrap();
    assert_eq!(
        first.finish("q".into(), "late".into()),
        Err(Fault::Cancelled)
    );
    assert!(s.busy("codex"));
    s.invalidate("codex");
    assert!(!s.busy("codex"));
}
