//! One bounded worker per process. It owns the diary, the deadline and the
//! single outstanding presentation. No locks span disk or window operations.
mod clock;
mod data;
mod dispatch;
#[cfg(test)]
mod tests;
use crate::calendar_host as host;
pub(crate) use data::{Change, Diary, Entry};
use data::{Kind, Plan};
pub(crate) use dispatch::{Actor, Offer, Permission};
use dispatch::{Pending, Probe, Sources};
use serde::Serialize;
use std::{
    collections::BTreeMap,
    path::PathBuf,
    sync::{
        atomic::{AtomicBool, Ordering},
        mpsc::{self, SyncSender},
        Arc,
    },
    time::{Duration, SystemTime},
};
use tauri::{ipc::Channel, AppHandle, Emitter, Manager, State, WebviewWindow};
use tokio::sync::oneshot;

#[derive(Debug, Copy, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) enum Error {
    Storage,
    Changed,
    Denied,
    Invalid,
    Busy,
}
impl From<std::io::Error> for Error {
    fn from(_: std::io::Error) -> Self {
        Self::Storage
    }
}
type Reply<T> = oneshot::Sender<Result<T, Error>>;

fn now() -> i64 {
    SystemTime::now()
        .duration_since(SystemTime::UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as i64
}
fn number() -> u64 {
    getrandom::u64().unwrap_or(0) & ((1 << 53) - 1)
}

#[derive(Serialize)]
pub(crate) struct Opened {
    book: Diary,
    imported: bool,
}

enum Operation {
    Open(Option<String>, Reply<Opened>),
    Edit(u64, Change, Reply<Diary>),
    Watch(Channel<Offer>, Reply<u64>),
    Unwatch(u64),
    Vote(String, u64, bool, Reply<bool>),
    Claim(u64, bool, Reply<bool>),
    Stop,
}

pub(crate) struct Service {
    sender: SyncSender<Operation>,
    closed: Arc<AtomicBool>,
}

impl Service {
    async fn send<T>(&self, build: impl FnOnce(Reply<T>) -> Operation) -> Result<T, Error> {
        if self.closed.load(Ordering::Acquire) {
            return Err(Error::Busy);
        }
        let (reply, answer) = oneshot::channel();
        self.sender
            .try_send(build(reply))
            .map_err(|_| Error::Busy)?;
        answer.await.map_err(|_| Error::Busy)?
    }
}

pub(crate) fn install(app: &AppHandle, directory: PathBuf, solo: Option<String>) {
    let (sender, rx) = mpsc::sync_channel(32);
    let closed = Arc::new(AtomicBool::new(false));
    app.manage(Service {
        sender,
        closed: closed.clone(),
    });
    let app = app.clone();
    let _ = std::thread::Builder::new()
        .name("calendar".into())
        .spawn(move || {
            let Ok(db) = rusqlite::Connection::open_in_memory() else {
                return;
            };
            let mut worker = Worker {
                app,
                solo,
                path: directory.join("calendar.json"),
                book: None,
                watch: None,
                pending: None,
                deferred: BTreeMap::new(),
                wake: None,
                db,
            };
            while !closed.load(Ordering::Acquire) {
                let next = worker
                    .wake
                    .map(|t| Duration::from_millis((t - now()).max(0) as u64));
                let message = match next {
                    Some(d) if d.is_zero() => None,
                    Some(d) => match rx.recv_timeout(d.min(Duration::from_secs(60))) {
                        Ok(msg) => Some(msg),
                        Err(mpsc::RecvTimeoutError::Timeout) => None,
                        Err(_) => break,
                    },
                    None => match rx.recv() {
                        Ok(msg) => Some(msg),
                        Err(_) => break,
                    },
                };
                match message {
                    Some(Operation::Stop) => break,
                    Some(msg) => worker.handle(msg),
                    None => worker.tick(),
                }
            }
        });
}

pub(crate) fn shutdown(app: &AppHandle) {
    if let Some(service) = app.try_state::<Service>() {
        service.closed.store(true, Ordering::Release);
        let _ = service.sender.try_send(Operation::Stop);
    }
}

impl Sources for AppHandle {
    fn access(&self, p: &Entry) -> Option<Permission> {
        host::access(self, p)
    }
    fn actor(&self, id: &str) -> Option<Actor> {
        host::actor(self, id)
    }
}

struct Worker {
    app: AppHandle,
    path: PathBuf,
    solo: Option<String>,
    book: Option<Diary>,
    watch: Option<(u64, Channel<Offer>)>,
    pending: Option<Pending>,
    deferred: BTreeMap<usize, i64>,
    wake: Option<i64>,
    db: rusqlite::Connection,
}

impl Worker {
    fn snapshot(&self) -> Result<Diary, Error> {
        Ok(self
            .book
            .as_ref()
            .ok_or(Error::Storage)?
            .snapshot(&self.app, now(), &|at| clock::local(&self.db, at)))
    }
    fn open(&mut self, legacy: Option<String>) -> Result<Opened, Error> {
        let mut imported = false;
        if self.book.is_none() {
            let (book, migrated) =
                Diary::load(&self.path, self.solo.as_deref(), legacy.as_deref())?;
            self.book = Some(book);
            imported = migrated;
        }
        Ok(Opened {
            book: self.snapshot()?,
            imported,
        })
    }
    fn edit(&mut self, revision: u64, change: Change) -> Result<Diary, Error> {
        let next = self.book.as_ref().ok_or(Error::Storage)?.edit(
            revision,
            change,
            now(),
            self.solo.as_deref(),
        )?;
        self.replace(next)?;
        self.snapshot()
    }
    fn replace(&mut self, next: Diary) -> Result<(), Error> {
        next.persist(&self.path)?;
        let revision = next.revision;
        self.book = Some(next);
        self.reset();
        for &label in host::VIEWS {
            let _ = self.app.emit_to(label, "calendar-changed", revision);
        }
        Ok(())
    }
    fn reset(&mut self) {
        self.pending = None;
        self.deferred.clear();
        self.wake = self.watch.as_ref().map(|_| now());
    }
    fn later(&mut self) {
        if let Some(pending) = self.pending.take() {
            self.deferred.insert(pending.index, now() + 5000);
        }
        self.wake = self.watch.as_ref().map(|_| now());
    }
    fn handle(&mut self, msg: Operation) {
        match msg {
            Operation::Open(legacy, reply) => {
                let _ = reply.send(self.open(legacy));
            }
            Operation::Edit(revision, change, reply) => {
                let _ = reply.send(self.edit(revision, change));
            }
            Operation::Watch(channel, reply) => {
                let id = number();
                if id == 0 || self.book.is_none() {
                    let _ = reply.send(Err(Error::Busy));
                    return;
                }
                self.watch = Some((id, channel));
                if reply.send(Ok(id)).is_err() {
                    self.watch = None
                }
                self.reset();
            }
            Operation::Unwatch(id) => {
                if self.watch.as_ref().is_some_and(|(key, _)| *key == id) {
                    self.watch = None;
                    self.reset()
                }
            }
            Operation::Vote(label, ticket, accepted, reply) => {
                let answer = self
                    .pending
                    .as_mut()
                    .ok_or(Error::Changed)
                    .and_then(|p| p.vote(&label, ticket, now()));
                if let Ok(ready) = answer {
                    if !accepted {
                        self.later()
                    } else if ready {
                        self.offer()
                    }
                }
                let _ = reply.send(answer);
            }
            Operation::Claim(ticket, accepted, reply) => {
                let result = self.claim(ticket, accepted);
                let _ = reply.send(result);
            }
            Operation::Stop => (),
        }
    }
    fn offer(&mut self) {
        let (Some(pending), Some(book), Some((_, channel))) =
            (&self.pending, &self.book, &self.watch)
        else {
            return;
        };
        if !pending.valid(book, &self.app, now(), &|t| clock::local(&self.db, t)) {
            self.later();
        } else if channel.send(pending.offer(book)).is_err() {
            self.watch = None;
            self.reset();
        } else {
            self.wake = Some(pending.deadline);
        }
    }
    fn claim(&mut self, ticket: u64, accepted: bool) -> Result<bool, Error> {
        let pending = self
            .pending
            .as_ref()
            .filter(|p| p.ticket == ticket && p.waiting.is_empty())
            .ok_or(Error::Changed)?;
        let book = self.book.as_ref().ok_or(Error::Storage)?;
        let at = now();
        if !accepted || !pending.valid(book, &self.app, at, &|t| clock::local(&self.db, t)) {
            self.later();
            return Ok(false);
        }
        let mut next = book.clone();
        next.revision += 1;
        next.record(pending.index, &pending.item, true, at);
        if let Err(error) = self.replace(next) {
            self.later();
            return Err(error);
        }
        Ok(true)
    }
    fn tick(&mut self) {
        if self.pending.is_some() {
            self.later()
        }
        self.wake = None;
        let Some(book) = &self.book else { return };
        if self.watch.is_none() {
            return;
        }
        let at = now();
        let agenda = book.schedule(
            &self.app,
            at,
            &|t| clock::local(&self.db, t),
            &self.deferred,
        );
        if !agenda.misses.is_empty() {
            let mut next = book.clone();
            next.revision += 1;
            for (i, item) in agenda.misses {
                next.record(i, &item, false, at)
            }
            if self.replace(next).is_err() {
                self.wake = Some(at + 5000)
            }
            return;
        }
        self.wake = agenda.wake;
        for (index, item) in agenda.due {
            let ticket = number();
            let cast = dispatch::cast(&book.plans[index].entry, &self.app);
            let Some(actors) = cast.filter(|_| ticket != 0) else {
                self.deferred.insert(index, at + 5000);
                self.wake = Some(self.wake.unwrap_or(at + 5000).min(at + 5000));
                continue;
            };
            let pending = Pending::new(book, index, item, actors, at, self.solo.is_some(), ticket);
            self.wake = Some(pending.deadline);
            self.pending = Some(pending);
            if self.solo.is_some() {
                self.offer();
                return;
            }
            let pending = self.pending.as_ref().unwrap();
            if pending.actors.iter().any(|actor| {
                self.app
                    .emit_to(
                        actor.label.as_str(),
                        "calendar-offer",
                        Probe {
                            ticket,
                            revision: actor.revision,
                        },
                    )
                    .is_err()
            }) {
                self.later()
            }
            return;
        }
    }
}

#[tauri::command]
pub(crate) async fn calendar_open(
    window: WebviewWindow,
    service: State<'_, Service>,
    legacy: Option<String>,
) -> Result<Opened, Error> {
    if !host::editor(&window) && !host::player(&window) {
        return Err(Error::Denied);
    }
    if legacy.as_ref().is_some_and(|s| s.len() > data::LIMIT) {
        return Err(Error::Invalid);
    }
    service.send(|r| Operation::Open(legacy, r)).await
}
#[tauri::command]
pub(crate) async fn calendar_edit(
    window: WebviewWindow,
    service: State<'_, Service>,
    revision: u64,
    change: Change,
) -> Result<Diary, Error> {
    if !host::editor(&window) {
        return Err(Error::Denied);
    }
    service.send(|r| Operation::Edit(revision, change, r)).await
}
#[tauri::command]
pub(crate) async fn calendar_watch(
    window: WebviewWindow,
    service: State<'_, Service>,
    events: Channel<Offer>,
) -> Result<u64, Error> {
    if !host::player(&window) {
        return Err(Error::Denied);
    }
    service.send(|r| Operation::Watch(events, r)).await
}
#[tauri::command]
pub(crate) fn calendar_unwatch(
    window: WebviewWindow,
    service: State<'_, Service>,
    watch_id: u64,
) -> Result<(), Error> {
    if !host::player(&window) {
        return Err(Error::Denied);
    }
    service
        .sender
        .try_send(Operation::Unwatch(watch_id))
        .map_err(|_| Error::Busy)
}
#[tauri::command]
pub(crate) async fn calendar_vote(
    window: WebviewWindow,
    service: State<'_, Service>,
    ticket: u64,
    accepted: bool,
) -> Result<bool, Error> {
    if !host::voter(&window) {
        return Err(Error::Denied);
    }
    service
        .send(|r| Operation::Vote(window.label().into(), ticket, accepted, r))
        .await
}
#[tauri::command]
pub(crate) async fn calendar_claim(
    window: WebviewWindow,
    service: State<'_, Service>,
    ticket: u64,
    accepted: bool,
) -> Result<bool, Error> {
    if !host::player(&window) {
        return Err(Error::Denied);
    }
    service
        .send(|r| Operation::Claim(ticket, accepted, r))
        .await
}
