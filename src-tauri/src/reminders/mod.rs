//! Native quota owner. All renderer inputs are restrictions, editor requests or
//! ticket replies. A bounded mailbox serialises commits, not provider I/O.
mod dispatch;
mod ledger;
mod model;
mod monitor;
mod owner;
mod store;
#[cfg(test)]
mod tests;

use crate::{
    adapters::{
        quota::{QuotaAdapter, ReadError, Snapshot},
        watch::{self, Hint, Signal},
    },
    core::PetId,
    desktop,
};
use model::{Edit, Event, Legacy, MAX};
use tauri::{ipc::Channel, AppHandle, Manager, WebviewWindow};
use tokio::sync::{mpsc, oneshot};

type Reply<T> = oneshot::Sender<Result<T, String>>;
type Sender = mpsc::Sender<Message>;
enum Message {
    Connect(Channel<Event>, Legacy, Reply<u64>),
    Presence {
        key: u64,
        busy: bool,
        blocked: Vec<PetId>,
        hidden: bool,
    },
    Dispose(u64),
    Attach(String, Channel<Event>),
    Edit(u64, u64, Edit, Reply<()>),
    Response(String, u64, bool),
    Signal(u64, Signal),
    Hint(Hint),
    Scan(u64, Vec<QuotaAdapter>),
    Metrics(u64, bool, Vec<crate::metrics::Reading>),
    Read(String, u64, Result<Snapshot, ReadError>),
}

pub(crate) fn install(app: &AppHandle) {
    let (tx, rx) = mpsc::channel(64);
    app.manage(tx.clone());
    let signal = tx.clone();
    app.manage(watch::Notify(Box::new(move |hint| {
        let _ = signal.try_send(Message::Hint(hint));
    })));
    tauri::async_runtime::spawn(owner::run(app.clone(), tx, rx));
}

const ERROR: &str = "原生额度提醒暂不可用";
fn house(window: &WebviewWindow) -> Result<(), String> {
    if window.label() == dispatch::HOUSE {
        Ok(())
    } else {
        Err("仅小屋可以管理额度".into())
    }
}
fn post(window: &WebviewWindow, event: Message) -> Result<(), String> {
    window
        .state::<Sender>()
        .try_send(event)
        .map_err(|_| ERROR.to_string())
}

#[tauri::command]
pub(crate) async fn quota_listen(
    window: WebviewWindow,
    events: Channel<Event>,
    legacy: Legacy,
) -> Result<u64, String> {
    house(&window)?;
    let (reply, result) = oneshot::channel();
    post(&window, Message::Connect(events, legacy, reply))?;
    result.await.map_err(|_| ERROR)?
}

#[tauri::command]
pub(crate) fn quota_presence(
    window: WebviewWindow,
    key: u64,
    busy: bool,
    blocked: Vec<PetId>,
    hidden: bool,
) -> Result<(), String> {
    house(&window)?;
    if blocked.len() > MAX {
        return Err(ERROR.into());
    }
    post(
        &window,
        Message::Presence {
            key,
            busy,
            blocked,
            hidden,
        },
    )
}
#[tauri::command]
pub(crate) fn quota_dispose(window: WebviewWindow, key: u64) -> Result<(), String> {
    house(&window)?;
    post(&window, Message::Dispose(key))
}

#[tauri::command]
pub(crate) async fn quota_preferences(
    window: WebviewWindow,
    key: u64,
    revision: u64,
    edit: Edit,
) -> Result<(), String> {
    house(&window)?;
    let (reply, result) = oneshot::channel();
    post(&window, Message::Edit(key, revision, edit, reply))?;
    result.await.map_err(|_| ERROR)?
}

#[tauri::command]
pub(crate) fn quota_attach(window: WebviewWindow, events: Channel<Event>) -> Result<(), String> {
    desktop::pet_id(&window)?;
    post(&window, Message::Attach(window.label().into(), events))
}
#[tauri::command]
pub(crate) fn quota_response(
    window: WebviewWindow,
    ticket: u64,
    accepted: bool,
) -> Result<(), String> {
    if window.label() != dispatch::HOUSE {
        desktop::pet_id(&window)?;
    }
    post(
        &window,
        Message::Response(window.label().into(), ticket, accepted),
    )
}
