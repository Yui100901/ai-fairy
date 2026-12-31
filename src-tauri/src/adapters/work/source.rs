//! One owner of the directory cursor per binding. A slow filesystem can only
//! delay its own worker. Never scan, renew or join under the host registry lock.
use super::{now, Inbox, Result, Target};
use ai_fairy::session::work::{Board, Signal, Update};
use notify::{event::ModifyKind, EventKind, RecursiveMode, Watcher};
use std::{
    sync::{
        atomic::{AtomicBool, Ordering},
        mpsc::{self, Receiver, SyncSender},
        Arc, Mutex,
    },
    thread::{self, JoinHandle},
    time::{Duration, Instant},
};
use tauri::ipc::Channel;

const RENEW_MS: u64 = 20_000;
const DEBOUNCE_MS: u64 = 12;
const MAX_VIEWS: usize = 8;
type Sink = Box<dyn Fn(Update) -> bool + Send>;
pub(super) type Current = Arc<dyn Fn() -> bool + Send + Sync>;

struct Listener {
    lease: String,
    consumer: String,
    send: Sink,
}

struct State {
    board: Board,
    views: Vec<Listener>,
}

struct Feed {
    state: Mutex<State>,
    stopped: AtomicBool,
    wake: SyncSender<()>,
}

impl Feed {
    fn new(wake: SyncSender<()>, opened: u64) -> Self {
        Self {
            state: Mutex::new(State {
                board: Board::new(opened),
                views: vec![],
            }),
            stopped: AtomicBool::new(false),
            wake,
        }
    }

    fn watch(
        &self,
        lease: &str,
        consumer: String,
        send: Sink,
        valid: impl Fn() -> bool,
    ) -> Result<()> {
        if consumer.is_empty() || consumer.len() > 128 {
            return Err("invalid");
        }
        let mut state = self.state.lock().map_err(|_| "closed")?;
        if self.stopped.load(Ordering::Acquire) || !valid() {
            return Err("closed");
        }
        let existing = state
            .views
            .iter()
            .position(|v| v.lease == lease && v.consumer == consumer);
        if existing.is_none() && state.views.len() >= MAX_VIEWS {
            return Err("busy");
        }
        if !send(state.board.current()) {
            return Err("closed");
        }
        let view = Listener {
            lease: lease.into(),
            consumer,
            send,
        };
        if let Some(index) = existing {
            state.views[index] = view;
        } else {
            state.views.push(view);
        }
        Ok(())
    }

    fn apply(&self, batch: Vec<Signal>, time: u64) -> Result<Option<u64>> {
        let mut state = self.state.lock().map_err(|_| "closed")?;
        if self.stopped.load(Ordering::Acquire) {
            return Err("closed");
        }
        if let Some(update) = state.board.apply(batch, time) {
            // Only the first authorized presenter can receive an opportunity.
            // Other views and reconnects see the same anonymous totals only.
            let snapshot = state.board.current();
            let mut outgoing = &update;
            state.views.retain(|view| {
                if self.stopped.load(Ordering::Acquire) {
                    return true;
                }
                // A disconnected channel cannot consume the one live edge.
                if !(view.send)(outgoing.clone()) {
                    return false;
                }
                outgoing = &snapshot;
                true
            });
        }
        Ok(state.board.deadline())
    }

    // Revocation can be marked under the host lock. Dispatch and resource
    // cleanup are separate and never require that lock.
    fn invalidate(&self) {
        if !self.stopped.swap(true, Ordering::AcqRel) {
            let _ = self.wake.try_send(());
        }
    }

    fn stop(&self) {
        self.invalidate();
        if let Ok(mut state) = self.state.lock() {
            let closed = state.board.closed();
            for view in state.views.drain(..) {
                (view.send)(closed.clone());
            }
        }
    }
}

pub(super) struct Source {
    pub code: String,
    pub target: Target,
    feed: Arc<Feed>,
    worker: Mutex<Option<JoinHandle<()>>>,
}

impl Source {
    pub fn new(target: Target, current: Current) -> Result<Self> {
        let opened = now();
        let (code, inbox) = Inbox::new(target.clone())?;
        let (wake, rx) = mpsc::sync_channel(1);
        let feed = Arc::new(Feed::new(wake, opened));
        let owner = feed.clone();
        let worker = thread::Builder::new()
            .name("fairy-work".into())
            .spawn(move || {
                let _ = run(inbox, &owner, rx, current);
                owner.stop();
            })
            .map_err(|_| "unavailable")?;
        Ok(Self {
            code,
            target,
            feed,
            worker: Mutex::new(Some(worker)),
        })
    }

    pub fn live(&self) -> bool {
        !self.feed.stopped.load(Ordering::Acquire)
    }

    pub fn watch(
        &self,
        lease: &str,
        consumer: String,
        stream: Channel<Update>,
        valid: impl Fn() -> bool,
    ) -> Result<()> {
        self.feed.watch(
            lease,
            consumer,
            Box::new(move |u| stream.send(u).is_ok()),
            valid,
        )
    }

    pub fn unwatch(&self, lease: &str, consumer: Option<&str>) {
        if let Ok(mut state) = self.feed.state.lock() {
            let closed = consumer.is_none().then(|| state.board.closed());
            state.views.retain(|v| {
                if v.lease != lease || consumer.is_some_and(|c| v.consumer != c) {
                    return true;
                }
                if let Some(update) = &closed {
                    (v.send)(update.clone());
                }
                false
            });
        }
    }

    #[cfg(any(test, feature = "solo-host"))]
    pub fn discard_views(&self) {
        // The recipient has one pet document. Its old callbacks are no
        // longer valid, but the settings grant and board must survive.
        if let Ok(mut state) = self.feed.state.lock() {
            state.views.clear();
        }
    }

    pub fn claim(&self, kind: &str, proof: &str) -> Option<bool> {
        let mut state = self.feed.state.lock().ok()?;
        if !self.live() {
            return None;
        }
        state.board.claim(kind, proof, now())
    }

    pub fn invalidate(&self) {
        self.feed.invalidate();
    }

    pub fn revoke(&self) {
        self.feed.stop();
    }

    pub fn close(&self) {
        self.revoke();
        if let Some(worker) = self.worker.lock().ok().and_then(|mut w| w.take()) {
            let _ = worker.join();
        }
    }
}

impl Drop for Source {
    fn drop(&mut self) {
        self.close();
    }
}

fn watch(inbox: &Inbox, wake: SyncSender<()>) -> Option<notify::RecommendedWatcher> {
    let mut watcher = notify::recommended_watcher(move |result: notify::Result<notify::Event>| {
        let incoming = match result {
            Err(_) => true,
            Ok(event) => {
                event.need_rescan()
                    || match event.kind {
                        EventKind::Create(_)
                        | EventKind::Modify(ModifyKind::Name(_))
                        | EventKind::Any => event
                            .paths
                            .iter()
                            .any(|p| p.extension().is_some_and(|ext| ext == "fairy")),
                        EventKind::Remove(_) => event
                            .paths
                            .iter()
                            .any(|p| p.file_name().is_some_and(|f| f == ".active")),
                        _ => false,
                    }
            }
        };
        // Ignore our own renewal and deletion of consumed markers.
        if incoming {
            let _ = wake.try_send(());
        }
    })
    .ok()?;
    watcher
        .watch(inbox.dir.path(), RecursiveMode::NonRecursive)
        .ok()?;
    Some(watcher)
}

struct Plan {
    scan: u64,
    renew: u64,
    interval: u64,
}

impl Plan {
    fn new(time: u64, watching: bool) -> Self {
        Self {
            scan: time,
            renew: time + RENEW_MS,
            interval: if watching { 2000 } else { 1000 },
        }
    }
    fn signal(&mut self, time: u64) {
        self.scan = self.scan.min(time + DEBOUNCE_MS);
    }
    fn due(&mut self, time: u64) -> (bool, bool) {
        let renew = time >= self.renew;
        let scan = time >= self.scan;
        if renew {
            self.renew = time + RENEW_MS;
        }
        if scan {
            self.scan = time + self.interval;
        }
        (renew, scan)
    }
    fn delay(&self, time: u64, expires: Option<u64>) -> Duration {
        let next = self.scan.min(self.renew).min(expires.unwrap_or(u64::MAX));
        Duration::from_millis(next.saturating_sub(time))
    }
}

fn run(inbox: Inbox, feed: &Feed, rx: Receiver<()>, current: Current) -> Result<()> {
    let watcher = watch(&inbox, feed.wake.clone());
    let start = Instant::now();
    let mut origin = now();
    let mut clock = || {
        let elapsed = start.elapsed().as_millis() as u64;
        origin = origin.max(now().saturating_sub(elapsed));
        origin.saturating_add(elapsed)
    };
    let mut plan = Plan::new(clock(), watcher.is_some());
    let mut cursor = None;
    let mut expires = None;
    while !feed.stopped.load(Ordering::Acquire) {
        let time = clock();
        let (renew, scan) = plan.due(time);
        if renew || scan || expires.is_some_and(|at| at <= time) {
            if !current() || feed.stopped.load(Ordering::Acquire) {
                break;
            }
            if renew {
                inbox.renew()?;
            }
            let batch = if scan {
                inbox.scan(&mut cursor)?
            } else {
                Vec::new()
            };
            if cursor.is_some() && scan {
                plan.scan = 0;
                thread::yield_now();
            }
            if !current() {
                break;
            }
            expires = feed.apply(batch, clock())?;
        }
        let delay = plan.delay(clock(), expires);
        if !delay.is_zero() && rx.recv_timeout(delay).is_ok() {
            plan.signal(clock());
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests;
