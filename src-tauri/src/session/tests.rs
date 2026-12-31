use super::*;
use std::sync::{
    atomic::{AtomicBool, Ordering},
    Arc,
};
use tokio::sync::mpsc;

fn request(id: &str) -> Request {
    Request {
        target: Target {
            session_id: None,
            direct: None,
            pet_id: "codex".into(),
            generation: 1,
            account_ref: Some("test".into()),
            runtime: Some(Runtime::Codex),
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
    b.target.runtime = Some(Runtime::Antigravity);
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

fn direct(id: &str) -> Request {
    let mut r = request(id);
    r.target.account_ref = None;
    r.target.session_id = Some("current".into());
    r.target.direct = Some(DirectTarget {
        service_id: "local".into(),
        revision: 1,
        model: "same".into(),
        persona_revision: 1,
        memory_revision: 1,
    });
    r
}

#[tokio::test]
async fn direct_history_is_bounded_independent_of_official_accounts_and_bound_to_revision() {
    let s = Sessions::default();
    for i in 0..13 {
        let mut r = direct(&i.to_string());
        let d = r.target.direct.as_mut().unwrap();
        let expected = match i {
            0..=7 => i.min(6),
            8 => {
                d.model = "override".into();
                0
            }
            9 => {
                d.service_id = "recreated".into();
                0
            }
            10 => {
                d.persona_revision += 1;
                0
            }
            11 => {
                d.memory_revision += 1;
                0
            }
            _ => {
                r.target.generation += 2;
                0
            }
        };
        let (mut driver, tx, trace) = fake();
        driver.account = None;
        tx.send(Event::Text("answer".into())).unwrap();
        tx.send(Event::Done).unwrap();
        s.run(r, "q".into(), driver, |_| true, |_| Ok(()))
            .await
            .unwrap();
        assert_eq!(trace.sent.lock().unwrap()[0].0, expected);
        s.account_changed(Runtime::Codex, Some("other"));
        s.account_changed(Runtime::Codex, None);
    }
}

#[tokio::test]
async fn stop_before_registration_or_while_waiting_for_credentials_cannot_submit() {
    let s = Sessions::default();
    let stopped = direct("before");
    s.cancel(&stopped);
    let (driver, _, trace) = fake();
    let prepared = AtomicBool::new(false);
    let result = s
        .run_prepared(
            stopped,
            "question".into(),
            async {
                prepared.store(true, Ordering::SeqCst);
                Ok(driver)
            },
            |_| true,
            |_| Ok(()),
        )
        .await;
    assert_eq!(result, Err(Fault::Cancelled));
    assert!(!prepared.load(Ordering::SeqCst));
    assert!(trace.sent.lock().unwrap().is_empty());

    let waiting = direct("during");
    let (mut driver, _, trace) = fake();
    driver.account = None;
    let (began, started) = oneshot::channel();
    let (key, vault) = oneshot::channel();
    let task = s.run_prepared(
        waiting.clone(),
        "question".into(),
        async {
            began.send(()).unwrap();
            let _ = vault.await;
            Ok(driver)
        },
        |_| true,
        |_| Ok(()),
    );
    let (result, ()) = tokio::join!(task, async {
        started.await.unwrap();
        assert!(s.busy("codex"));
        s.cancel(&waiting);
        let _ = key.send(());
    });
    assert_eq!(result, Err(Fault::Cancelled));
    assert!(trace.sent.lock().unwrap().is_empty());
    assert!(!s.busy("codex"));
}

#[test]
fn reset_tombstone_rejects_late_dispatch_without_touching_new_session() {
    let sessions = Sessions::default();
    let old = direct("late");
    sessions.reset(&old.target);
    assert!(matches!(sessions.reserve(&old), Err(Fault::Stale)));
    let mut new = direct("next");
    new.target.session_id = Some("other".into());
    let (mut turn, _) = sessions.reserve(&new).unwrap();
    sessions.cancel(&old);
    sessions.reset(&old.target);
    sessions.account_changed(Runtime::Codex, None);
    assert!(turn.finish("q".into(), "a".into()).is_ok());
    assert_eq!(sessions.lock()["codex"].history.len(), 1);
}

#[tokio::test]
async fn direct_turns_interleave_and_stale_chunks_do_not_enter_the_next_context() {
    let s = Sessions::default();
    let mut b = direct("b");
    b.target.pet_id = "antigravity".into();
    let (mut first, tx, _) = fake();
    let (mut second, ty, _) = fake();
    first.account = None;
    second.account = None;
    let (output, mut stream) = mpsc::unbounded_channel();
    let changed = AtomicBool::new(false);
    let one = s.run(
        direct("a"),
        "a".into(),
        first,
        |_| !changed.load(Ordering::SeqCst),
        |part| output.send(("a", part)).map_err(|_| Fault::Cancelled),
    );
    let two = s.run(
        b,
        "b".into(),
        second,
        |_| true,
        |part| output.send(("b", part)).map_err(|_| Fault::Cancelled),
    );
    let (a, b, ()) = tokio::join!(one, two, async {
        for i in 0..20 {
            for (sender, owner) in [(&tx, "a"), (&ty, "b")] {
                let part = format!("{owner}-{i}");
                sender.send(Event::Text(part.clone())).unwrap();
                assert_eq!(stream.recv().await, Some((owner, part)));
            }
        }
        assert!(matches!(s.reserve(&direct("again")), Err(Fault::Busy)));
        changed.store(true, Ordering::SeqCst);
        tx.send(Event::Text("late".into())).unwrap();
        ty.send(Event::Done).unwrap();
    });
    assert_eq!(a, Err(Fault::Stale));
    assert_eq!(b, Ok(()));
    assert!(stream.try_recv().is_err());
    assert!(s.lock()["codex"].history.is_empty());
    assert_eq!(s.lock()["antigravity"].history.len(), 1);
}

#[test]
fn direct_ownership_requires_a_session_and_never_accepts_an_official_account_or_url() {
    let s = Sessions::default();
    let mut r = direct("invalid");
    r.target.account_ref = Some("official".into());
    assert!(matches!(s.reserve(&r), Err(Fault::Invalid)));
    r.target.account_ref = None;
    r.target.session_id = None;
    assert!(matches!(s.reserve(&r), Err(Fault::Invalid)));
    let mut invalid = serde_json::to_value(&r.target).unwrap();
    invalid["direct"]["baseUrl"] = serde_json::json!("http://localhost:1234/");
    assert!(serde_json::from_value::<Target>(invalid).is_err());
    assert!(s.lock().is_empty());
}

#[tokio::test]
async fn rebind_during_close_prevents_final_history_commit() {
    let s = Sessions::default();
    let (mut driver, tx, trace) = fake();
    driver.account = None;
    tx.send(Event::Text("sent before rebind".into())).unwrap();
    tx.send(Event::Done).unwrap();
    let result = s
        .run(
            direct("close"),
            "question".into(),
            driver,
            |_| !trace.closed.load(Ordering::SeqCst),
            |_| Ok(()),
        )
        .await;
    assert_eq!(result, Err(Fault::Stale));
    assert!(s.lock()["codex"].history.is_empty());
}

#[test]
fn address_and_draft_reservations_cannot_send_and_reset_invalidates_old_microphone_session() {
    let sessions = Sessions::default();
    let mut pending = request("record");
    for tag in ["voice-address", "voice-draft"] {
        pending.target.session_id = Some(tag.into());
        assert!(pending.target.recording_only());
        assert!(matches!(sessions.reserve(&pending), Err(Fault::Invalid)));
    }
    let live = direct("record");
    assert!(sessions.accepts_recording(&live.target));
    sessions.reset(&live.target);
    assert!(!sessions.accepts_recording(&live.target));
}

#[test]
fn phase_evidence_follows_the_active_lease_and_only_its_actual_outcome() {
    let sessions = Sessions::default();
    let first = request("private-turn-a");
    let (mut turn, _) = sessions.reserve(&first).unwrap();
    let claim = |proof: &str, kind: &str| {
        sessions
            .claim_chat_phase("codex", kind, proof)
            .map(|(_, id)| id)
    };
    let a = first.request_id.as_str();
    assert!(claim("other", "chat.thinking").is_none());
    assert!(claim(a, "chat.replied").is_none());
    assert!(sessions
        .claim_chat_phase("dsh", "chat.thinking", a)
        .is_none());
    assert_eq!(claim(a, "chat.thinking").as_deref(), Some("chat-1-1"));
    for _ in 0..20 {
        assert!(claim(a, "chat.thinking").is_none())
    }
    turn.finish("question".into(), "answer".into()).unwrap();
    assert!(claim(a, "chat.failed").is_none());
    assert_eq!(claim(a, "chat.replied").as_deref(), Some("chat-1-2"));
    assert!(claim(a, "chat.ended").is_none());
    assert!(claim(a, "chat.speaking").is_some());
    assert!(claim(a, "chat.ended").is_some());
    assert!(claim(a, "chat.speaking").is_none());

    let second = request("private-turn-b");
    let (b, _) = sessions.reserve(&second).unwrap();
    sessions.cancel(&second);
    drop(b);
    assert!(claim(a, "chat.ended").is_none());
    assert!(claim(&second.request_id, "chat.replied").is_none());
    assert!(claim(&second.request_id, "chat.failed").is_none());
    assert!(claim(&second.request_id, "chat.ended").is_some());
    assert!(claim(&second.request_id, "chat.ended").is_none());

    let third = request("private-turn-c");
    drop(sessions.reserve(&third).unwrap());
    assert!(claim(&third.request_id, "chat.replied").is_none());
    assert!(claim(&third.request_id, "chat.failed").is_some());
    sessions.invalidate("codex");
    assert!(claim(&third.request_id, "chat.ended").is_none());
}

#[tokio::test(start_paused = true)]
async fn dense_stream_reduces_ipc_without_losing_the_first_or_last_byte() {
    let sessions = Sessions::default();
    let (driver, tx, _) = fake();
    for _ in 0..1000 {
        tx.send(Event::Text("a".into())).unwrap();
    }
    tx.send(Event::Done).unwrap();
    let mut out = vec![];
    sessions
        .run_prepared(
            request("dense"),
            "q".into(),
            async { Ok(driver) },
            |_| true,
            |frames| {
                out.push(frames);
                Ok(())
            },
        )
        .await
        .unwrap();
    assert_eq!(out, vec![vec![String::from("a")], vec!["a".repeat(999)]]);
    let json_bytes: usize = out
        .iter()
        .map(|v| serde_json::to_vec(v).unwrap().len())
        .sum();
    assert_eq!(json_bytes, 1008);
    assert_eq!(sessions.lock()["codex"].history[0].answer, "a".repeat(1000));
}

#[tokio::test(start_paused = true)]
async fn pending_read_flushes_after_16ms_without_extending_silence() {
    let s = Sessions::default();
    let (driver, tx, trace) = fake();
    for part in ["首", "字", "🌙"] {
        tx.send(Event::Text(part.into())).unwrap();
    }
    let start = tokio::time::Instant::now();
    let mut out = vec![];
    let result = s
        .run_prepared(
            request("timer"),
            "q".into(),
            async { Ok(driver) },
            |_| true,
            |frames| {
                out.push((start.elapsed(), frames.concat()));
                Ok(())
            },
        )
        .await;
    assert_eq!(result, Err(Fault::Timeout));
    assert_eq!(start.elapsed(), SILENCE);
    assert_eq!(
        out,
        vec![
            (Duration::ZERO, "首".into()),
            (Duration::from_millis(16), "字🌙".into())
        ]
    );
    assert!(trace.closed.load(Ordering::SeqCst) && !s.busy("codex"));
}

#[tokio::test(start_paused = true)]
async fn staged_batches_preserve_independent_envelopes_and_text_only_history() {
    let s = Sessions::default();
    let (driver, tx, _) = fake();
    let mut frames = vec![];
    for (i, (text, anchors)) in [
        ("", vec![[0, 0]]),
        ("🌙", vec![]),
        ("", vec![[2, 1]]),
        ("好", vec![]),
    ]
    .into_iter()
    .enumerate()
    {
        let frame = serde_json::json!({"text": text, "seq": i+1, "anchors": anchors}).to_string();
        frames.push(frame.clone());
        tx.send(Event::Staged {
            text: text.into(),
            frame,
        })
        .unwrap();
    }
    tx.send(Event::Done).unwrap();
    let mut out = vec![];
    s.run_prepared(
        request("stage"),
        "q".into(),
        async { Ok(driver) },
        |_| true,
        |batch| {
            out.push(batch);
            Ok(())
        },
    )
    .await
    .unwrap();
    assert_eq!(
        out,
        vec![
            frames[..1].to_vec(),
            frames[1..2].to_vec(),
            frames[2..].to_vec()
        ]
    );
    assert_eq!(s.lock()["codex"].history[0].answer, "🌙好");
}

#[tokio::test(start_paused = true)]
async fn byte_threshold_large_frame_and_ordinary_failure_keep_order_without_history_commit() {
    let s = Sessions::default();
    let (driver, tx, _) = fake();
    for n in [1, 8191, 1, 2, 8193, 3] {
        tx.send(Event::Text("b".repeat(n))).unwrap();
    }
    drop(tx);
    let mut sizes = vec![];
    let result = s
        .run_prepared(
            request("bytes"),
            "q".into(),
            async { Ok(driver) },
            |_| true,
            |frames| {
                sizes.push(frames.concat().len());
                Ok(())
            },
        )
        .await;
    assert_eq!(sizes, [1, 8192, 2, 8193, 3]);
    assert_eq!(result, Err(Fault::Disconnected));
    assert!(s.lock()["codex"].history.is_empty());
}

#[tokio::test(start_paused = true)]
async fn cancellation_discards_pending_batch_and_a_failed_channel_never_commits() {
    let s = Sessions::default();
    let (driver, tx, _) = fake();
    tx.send(Event::Text("first".into())).unwrap();
    tx.send(Event::Text("pending".into())).unwrap();
    let mut out = vec![];
    let run = s.run_prepared(
        request("cancel"),
        "q".into(),
        async { Ok(driver) },
        |_| true,
        |frames| {
            out.push(frames.concat());
            Ok(())
        },
    );
    let (result, ()) = tokio::join!(run, async {
        tokio::time::sleep(Duration::from_millis(8)).await;
        s.cancel(&request("cancel"));
    });
    assert_eq!(result, Err(Fault::Cancelled));
    assert_eq!(out, ["first"]);
    let (driver, tx, trace) = fake();
    tx.send(Event::Text("first".into())).unwrap();
    tx.send(Event::Text("tail".into())).unwrap();
    tx.send(Event::Done).unwrap();
    let result = s
        .run_prepared(
            request("disconnect"),
            "q".into(),
            async { Ok(driver) },
            |_| true,
            |frames| {
                if frames[0] == "tail" {
                    Err(Fault::Disconnected)
                } else {
                    Ok(())
                }
            },
        )
        .await;
    assert_eq!(result, Err(Fault::Disconnected));
    assert!(trace.interrupted.load(Ordering::SeqCst));
    assert!(s.lock()["codex"].history.is_empty());
}

#[tokio::test(start_paused = true)]
async fn large_unicode_frame_is_indivisible_and_total_bound_is_in_bytes() {
    let s = Sessions::default();
    for over in [false, true] {
        let (driver, tx, _) = fake();
        tx.send(Event::Text("🌙".repeat(65536))).unwrap();
        if over {
            tx.send(Event::Text("x".into())).unwrap();
        }
        tx.send(Event::Done).unwrap();
        let mut sizes = vec![];
        let result = s
            .run_prepared(
                request(if over { "over" } else { "exact" }),
                "q".into(),
                async { Ok(driver) },
                |_| true,
                |frames| {
                    sizes.push(frames[0].len());
                    Ok(())
                },
            )
            .await;
        assert_eq!(sizes, [256 * 1024]);
        assert_eq!(result, if over { Err(Fault::Invalid) } else { Ok(()) });
    }
    assert_eq!(s.lock()["codex"].history.len(), 1);
}
