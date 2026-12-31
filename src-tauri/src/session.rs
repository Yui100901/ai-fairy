//! Request ownership is local. Never use the selected tab or the runtime alone
//! to route a delta. Each turn owns one disposable connection and one lease.
mod batch;
pub mod sentiment;
pub mod work;
use serde::{Deserialize, Serialize};
use std::{
    collections::{HashMap, VecDeque},
    future::Future,
    sync::Mutex,
    time::{Duration, Instant},
};
use tokio::{sync::oneshot, time::timeout};

pub const HANDSHAKE: Duration = Duration::from_secs(10);
pub const SILENCE: Duration = Duration::from_secs(90);
pub const IDLE: Duration = Duration::from_secs(300);
const CLOSE: Duration = Duration::from_secs(2);

#[derive(Clone, Copy, Debug, Deserialize, Serialize, PartialEq, Eq, Hash)]
#[serde(rename_all = "camelCase")]
pub enum Runtime {
    Codex,
    Antigravity,
    Dsh,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum Fault {
    Missing,
    SelectionMissing,
    SubscriptionRequired,
    PluginMissing,
    Unsupported,
    SignedOut,
    Restricted,
    Invalid,
    Busy,
    Stale,
    Timeout,
    Disconnected,
    Cancelled,
    Quota,
    Network,
    Credential,
    ModelUnavailable,
    RateLimited,
    ContextLength,
    Protocol,
    Failed,
}

#[derive(Clone, Debug, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct DirectTarget {
    pub service_id: String,
    pub revision: u64,
    pub model: String,
    pub persona_revision: u64,
    pub memory_revision: u64,
}

#[derive(Clone, Debug, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Target {
    pub session_id: Option<String>,
    pub direct: Option<DirectTarget>,
    pub pet_id: String,
    #[serde(with = "target_runtime")]
    pub runtime: Option<Runtime>,
    pub generation: u64,
    pub account_ref: Option<String>,
}

#[derive(Clone, Debug, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Request {
    #[serde(flatten)]
    pub target: Target,
    pub request_id: String,
}

fn valid_id(id: &str) -> bool {
    (1..=64).contains(&id.len())
        && id
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
}

// An unbound chat target never enters an official adapter. Leave Runtime
// closed to the three supported vendors at every other IPC boundary.
mod target_runtime {
    use super::Runtime;
    use serde::{Deserialize, Deserializer, Serialize, Serializer};
    pub(super) fn serialize<S: Serializer>(
        value: &Option<Runtime>,
        s: S,
    ) -> Result<S::Ok, S::Error> {
        match value {
            Some(r) => r.serialize(s),
            None => s.serialize_str("unbound"),
        }
    }
    pub(super) fn deserialize<'de, D: Deserializer<'de>>(
        d: D,
    ) -> Result<Option<Runtime>, D::Error> {
        match String::deserialize(d)?.as_str() {
            "unbound" => Ok(None),
            "codex" => Ok(Some(Runtime::Codex)),
            "antigravity" => Ok(Some(Runtime::Antigravity)),
            "dsh" => Ok(Some(Runtime::Dsh)),
            _ => Err(serde::de::Error::custom("未知厂商")),
        }
    }
}

pub fn valid_pet_id(id: &str) -> bool {
    matches!(id, "codex" | "antigravity" | "dsh")
        || id.strip_prefix("pet-").is_some_and(|s| {
            s.len() == 32
                && s.bytes()
                    .all(|b| b.is_ascii_digit() || matches!(b, b'a'..=b'f'))
        })
}

impl Target {
    fn reusable(&self) -> bool {
        self.direct.is_some() || self.account_ref.is_some()
    }

    pub fn recording_only(&self) -> bool {
        matches!(
            self.session_id.as_deref(),
            Some("voice-address" | "voice-draft")
        )
    }

    fn valid(&self) -> bool {
        valid_pet_id(&self.pet_id)
            && (self.direct.is_some() || self.runtime.is_some())
            && !self.recording_only()
            && self.session_id.as_deref().is_none_or(valid_id)
            && self.account_ref.as_ref().is_none_or(|id| id.len() <= 128)
            && self.direct.as_ref().is_none_or(|d| {
                self.session_id.is_some()
                    && self.account_ref.is_none()
                    && valid_id(&d.service_id)
                    && !d.model.is_empty()
                    && d.model.len() <= 640
            })
    }
}

pub struct Access {
    pub account_ref: Option<String>,
    pub isolated: bool,
}

pub enum Event {
    Text(String),
    Staged { text: String, frame: String },
    Done,
}

#[derive(Clone)]
pub struct Exchange {
    pub question: String,
    pub answer: String,
}

// Protocol adapters implement one dedicated turn. The caller creates a fresh
// driver for every request. Dropping it must close its owned child even if the
// final RPC stalls. No caller-controlled method, executable or path is accepted.
pub trait Driver: Send {
    fn open(&mut self) -> impl Future<Output = Result<Access, Fault>> + Send;
    fn submit(
        &mut self,
        history: &[Exchange],
        text: &str,
    ) -> impl Future<Output = Result<(), Fault>> + Send;
    fn next(&mut self) -> impl Future<Output = Result<Event, Fault>> + Send;
    fn interrupt(&mut self) -> impl Future<Output = ()> + Send;
    fn close(&mut self) -> impl Future<Output = ()> + Send;
}

struct Active {
    request: Request,
    lease: u64,
    stop: oneshot::Sender<()>,
}

#[derive(Clone, Copy, PartialEq)]
enum ChatState {
    Pending,
    Replied,
    Failed,
    Cancelled,
}

// The input correlation ID is already in Slot::recent. Only the numeric
// lease and phase sequence can leave the session registry for diagnostics.
struct Phase {
    state: ChatState,
    at: Instant,
    last: u8,
}
impl Phase {
    fn set(&mut self, state: ChatState) {
        self.state = state;
        self.at = Instant::now();
    }
    fn claim(&mut self, kind: &str) -> Option<u8> {
        let (next, age) = match (self.state, kind) {
            (ChatState::Pending, "chat.thinking") => (1, Duration::from_secs(3)),
            (ChatState::Replied, "chat.replied") | (ChatState::Failed, "chat.failed") => {
                (2, Duration::from_secs(3))
            }
            // Actual playback is observed in the WebView. Only the current
            // completed turn can produce one start and one stop edge.
            (ChatState::Replied, "chat.speaking") => (3, IDLE),
            (ChatState::Replied, "chat.ended") if self.last == 3 => (4, IDLE),
            (ChatState::Cancelled, "chat.ended") => (4, Duration::from_secs(3)),
            _ => return None,
        };
        if next <= self.last || self.at.elapsed() >= age {
            return None;
        }
        self.last = next;
        Some(next)
    }
}

#[derive(Default)]
struct Slot {
    phase: Option<Phase>,
    active: Option<Active>,
    owner: Option<Target>,
    history: Vec<Exchange>,
    recent: VecDeque<String>,
    // Tauri may dispatch a synchronous stop/reset ahead of the async send.
    cancelled: VecDeque<Request>,
    retired: VecDeque<String>,
    lease: u64,
}

fn remember<T>(queue: &mut VecDeque<T>, value: T) {
    queue.push_back(value);
    if queue.len() > 64 {
        queue.pop_front();
    }
}

impl Slot {
    fn revoke(&mut self) {
        if let Some(active) = self.active.take() {
            if let Some(phase) = &mut self.phase {
                phase.set(ChatState::Cancelled)
            }
            let _ = active.stop.send(());
        }
    }

    fn clear(&mut self) {
        self.revoke();
        self.phase = None;
        self.history.clear();
        self.owner = None;
    }
}

#[derive(Default)]
pub struct Sessions(Mutex<HashMap<String, Slot>>);

struct Turn<'a> {
    sessions: &'a Sessions,
    request: &'a Request,
    lease: u64,
    history: Vec<Exchange>,
}

impl Turn<'_> {
    fn owns(&self, slot: &Slot) -> bool {
        slot.active
            .as_ref()
            .is_some_and(|a| a.lease == self.lease && &a.request == self.request)
    }

    fn deliver<T>(&self, f: impl FnOnce() -> Result<T, Fault>) -> Result<T, Fault> {
        let state = self.sessions.lock();
        if !state
            .get(&self.request.target.pet_id)
            .is_some_and(|s| self.owns(s))
        {
            return Err(Fault::Cancelled);
        }
        // Serialize dispatch with cancellation. f only enqueues into the
        // original request's IPC channel and must not re-enter this registry.
        f()
    }

    fn finish(&mut self, question: String, answer: String) -> Result<(), Fault> {
        let mut state = self.sessions.lock();
        let slot = state
            .get_mut(&self.request.target.pet_id)
            .filter(|s| self.owns(s))
            .ok_or(Fault::Cancelled)?;
        if self.request.target.reusable() {
            self.history.push(Exchange { question, answer });
            if self.history.len() > 6 {
                self.history.remove(0);
            }
            slot.history = std::mem::take(&mut self.history);
        }
        slot.active = None;
        if let Some(phase) = &mut slot.phase {
            phase.set(ChatState::Replied)
        }
        Ok(())
    }
}

impl Drop for Turn<'_> {
    fn drop(&mut self) {
        let mut state = self.sessions.lock();
        if let Some(slot) = state
            .get_mut(&self.request.target.pet_id)
            .filter(|s| self.owns(s))
        {
            // On failure retain only earlier completed turns. Never retry.
            slot.history = std::mem::take(&mut self.history);
            slot.active = None;
            if let Some(phase) = &mut slot.phase {
                phase.set(ChatState::Failed)
            }
        }
    }
}

impl Sessions {
    fn lock(&self) -> std::sync::MutexGuard<'_, HashMap<String, Slot>> {
        self.0.lock().unwrap_or_else(|e| e.into_inner())
    }

    fn reserve<'a>(
        &'a self,
        request: &'a Request,
    ) -> Result<(Turn<'a>, oneshot::Receiver<()>), Fault> {
        let id = &request.request_id;
        if !request.target.valid() || !valid_id(id) {
            return Err(Fault::Invalid);
        }
        let mut state = self.lock();
        let slot = state.entry(request.target.pet_id.clone()).or_default();
        if slot.cancelled.contains(request) {
            return Err(Fault::Cancelled);
        }
        if slot.active.is_some() {
            return Err(Fault::Busy);
        }
        if slot.recent.contains(id)
            || request
                .target
                .session_id
                .as_ref()
                .is_some_and(|s| slot.retired.contains(s))
        {
            return Err(Fault::Stale);
        }
        if slot.owner.as_ref() != Some(&request.target) || !request.target.reusable() {
            slot.clear();
        }
        slot.owner = Some(request.target.clone());
        slot.lease = slot.lease.wrapping_add(1);
        slot.phase = Some(Phase {
            state: ChatState::Pending,
            at: Instant::now(),
            last: 0,
        });
        remember(&mut slot.recent, id.clone());
        let (stop, cancelled) = oneshot::channel();
        slot.active = Some(Active {
            request: request.clone(),
            lease: slot.lease,
            stop,
        });
        Ok((
            Turn {
                sessions: self,
                request,
                lease: slot.lease,
                history: slot.history.clone(),
            },
            cancelled,
        ))
    }

    pub fn accepts_recording(&self, target: &Target) -> bool {
        target.valid()
            && !self.lock().get(&target.pet_id).is_some_and(|slot| {
                target
                    .session_id
                    .as_ref()
                    .is_some_and(|id| slot.retired.contains(id))
            })
    }

    /// Consume one observed edge of the exact live or just-finished turn.
    /// The adapter rechecks this target against the current profile binding.
    pub fn claim_chat_phase(&self, id: &str, kind: &str, proof: &str) -> Option<(Target, String)> {
        let mut registry = self.lock();
        let slot = registry.get_mut(id)?;
        if slot.recent.back()?.as_str() != proof {
            return None;
        }
        let owner = slot.owner.clone()?;
        let phase = slot.phase.as_mut()?.claim(kind)?;
        Some((owner, format!("chat-{}-{phase}", slot.lease)))
    }

    pub fn busy(&self, id: &str) -> bool {
        self.lock().get(id).is_some_and(|s| s.active.is_some())
    }

    pub fn cancel(&self, request: &Request) {
        if !request.target.valid() || !valid_id(&request.request_id) {
            return;
        }
        let mut state = self.lock();
        let slot = state.entry(request.target.pet_id.clone()).or_default();
        if slot.active.as_ref().is_some_and(|a| &a.request == request) {
            slot.revoke();
        } else if !slot.recent.contains(&request.request_id) && !slot.cancelled.contains(request) {
            remember(&mut slot.cancelled, request.clone());
        }
    }

    pub fn reset(&self, target: &Target) {
        if !target.valid() {
            return;
        }
        let mut state = self.lock();
        let slot = state.entry(target.pet_id.clone()).or_default();
        if let Some(id) = &target.session_id {
            if !slot.retired.contains(id) {
                remember(&mut slot.retired, id.clone());
            }
        }
        if slot.owner.as_ref() == Some(target) {
            slot.clear();
        }
    }

    pub fn invalidate(&self, pet: &str) {
        if let Some(s) = self.lock().get_mut(pet) {
            s.clear();
        }
    }

    pub fn account_changed(&self, runtime: Runtime, current: Option<&str>) {
        for slot in self.lock().values_mut() {
            if slot.owner.as_ref().is_some_and(|owner| {
                owner.direct.is_none()
                    && owner.runtime == Some(runtime)
                    && (current.is_none() || owner.account_ref.as_deref() != current)
            }) {
                slot.clear();
            }
        }
    }

    pub fn shutdown(&self) {
        for slot in self.lock().values_mut() {
            slot.clear();
        }
    }

    pub async fn run(
        &self,
        request: Request,
        text: String,
        driver: impl Driver,
        current: impl Fn(&Target) -> bool + Send + Sync,
        emit: impl Fn(String) -> Result<(), Fault> + Send + Sync,
    ) -> Result<(), Fault> {
        self.run_prepared(
            request,
            text,
            std::future::ready(Ok(driver)),
            current,
            |frames| frames.into_iter().try_for_each(&emit),
        )
        .await
    }

    // Register before discovery or reading from a system keyring. Dropping
    // preparation on cancellation can never start a network request.
    pub async fn run_prepared<D: Driver>(
        &self,
        request: Request,
        text: String,
        prepare: impl Future<Output = Result<D, Fault>> + Send,
        current: impl Fn(&Target) -> bool + Send + Sync,
        mut emit: impl FnMut(Vec<String>) -> Result<(), Fault> + Send,
    ) -> Result<(), Fault> {
        if text.trim().is_empty() || text.chars().count() > 8000 {
            return Err(Fault::Invalid);
        }
        let check = || current(&request.target).then_some(()).ok_or(Fault::Stale);
        check()?;
        let (mut turn, mut cancelled) = self.reserve(&request)?;
        let mut driver = tokio::select! {
            biased;
            _ = &mut cancelled => return Err(Fault::Cancelled),
            ready = timeout(HANDSHAKE, prepare) => ready.map_err(|_| Fault::Timeout)??,
        };
        check()?;
        let submission = if request.target.direct.is_some() {
            SILENCE
        } else {
            HANDSHAKE
        };
        let mut answer = String::new();
        let mut batch = batch::Batch::default();
        let mut dispatch = |frames| turn.deliver(|| emit(frames));
        let mut result = tokio::select! {
            biased;
            _ = &mut cancelled => Err(Fault::Cancelled),
            result = async {
                let access = timeout(HANDSHAKE,driver.open()).await.map_err(|_|Fault::Timeout)??;
                if !access.isolated { return Err(Fault::Restricted); }
                if access.account_ref != request.target.account_ref { return Err(Fault::Stale); }
                check()?;
                turn.deliver(|| Ok(()))?;
                timeout(submission,driver.submit(&turn.history,&text)).await.map_err(|_|Fault::Timeout)??;
                loop {
                    // A flush must never drop an in-progress protocol read or
                    // restart its silence budget. Wait outside the registry.
                    let read = timeout(SILENCE, driver.next());
                    tokio::pin!(read);
                    let event = match batch.deadline {
                        None => read.await,
                        Some(at) => tokio::select! {
                            biased;
                            _ = tokio::time::sleep_until(at) => {
                                check()?;
                                batch.flush(&mut dispatch)?;
                                read.await
                            }
                            event = &mut read => event,
                        },
                    }.map_err(|_| Fault::Timeout)??;
                    check()?;
                    match event {
                        Event::Done if answer.trim().is_empty() => return Err(Fault::Invalid),
                        Event::Done => return Ok(()),
                        Event::Staged { text, frame } => {
                            if answer.len() + text.len() > 256 * 1024 { return Err(Fault::Invalid); }
                            answer.push_str(&text);
                            batch.push(frame, false, !text.is_empty(), &mut dispatch)?;
                        }
                        Event::Text(part) => {
                            if part.is_empty() || answer.len()+part.len()>256*1024 { return Err(Fault::Invalid); }
                            answer.push_str(&part);
                            batch.push(part, true, true, &mut dispatch)?;
                        }
                    }
                }
            } => result,
        };
        // Flush before driver shutdown, command completion and phase commit.
        // Lost authority and cancellation discard any unpublished frames.
        if batch.deadline.is_some()
            && !matches!(
                result,
                Err(Fault::Cancelled | Fault::Stale | Fault::SignedOut | Fault::Restricted)
            )
        {
            result = check()
                .and_then(|()| batch.flush(&mut dispatch))
                .and(result);
        }
        if result.is_err() {
            let _ = timeout(CLOSE, driver.interrupt()).await;
        }
        let _ = timeout(CLOSE, driver.close()).await;
        if matches!(
            result,
            Err(Fault::Stale | Fault::SignedOut | Fault::Restricted)
        ) {
            turn.history.clear();
        }
        result?;
        check()?;
        turn.finish(text, answer)
    }
}

#[cfg(test)]
mod tests;
