//! One optional, main-window-only subscription. Registering never launches a
//! program. A successful explicit read lends its existing App Server pipe
//! until the next refresh, cancellation or bounded idle timeout.
use super::{protocol, session::IDLE, transport::Connection, Fault};
use serde::Serialize;
use std::{sync::Mutex, time::Duration};
use tauri::{ipc::Channel, State, WebviewWindow};
use tokio::sync::oneshot;

#[derive(Debug, Serialize, Copy, Clone, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub(crate) enum Signal {
    Account,
    Limits,
    Disconnected,
}

#[derive(Default)]
pub(crate) struct Watches(Mutex<Slot>);

#[derive(Default)]
struct Slot {
    serial: u32,
    channel: Option<Channel<Signal>>,
    cancel: Option<oneshot::Sender<()>>,
}

pub(super) struct Ticket {
    events: Channel<Signal>,
    retired: oneshot::Receiver<()>,
}

impl Watches {
    pub(super) fn register(&self, events: Channel<Signal>) -> u32 {
        let mut slot = self.0.lock().unwrap();
        slot.cancel.take();
        slot.serial = slot.serial.wrapping_add(1);
        slot.channel = Some(events);
        slot.serial
    }

    pub(super) fn claim(&self, serial: u32) -> Result<Ticket, Fault> {
        let mut slot = self.0.lock().unwrap();
        if slot.serial != serial {
            return Err(Fault::Cancelled);
        }
        let events = slot.channel.clone().ok_or(Fault::Cancelled)?;
        let (stop, retired) = oneshot::channel();
        slot.cancel = Some(stop);
        Ok(Ticket { events, retired })
    }

    pub(crate) fn clear(&self, serial: Option<u32>) {
        let mut slot = self.0.lock().unwrap();
        if serial.is_none_or(|s| s == slot.serial) {
            slot.channel = None;
            slot.cancel.take();
        }
    }
}

impl Ticket {
    pub(super) async fn cancelled(&mut self) {
        let _ = (&mut self.retired).await;
    }

    pub(super) fn watch(mut self, mut wire: Connection) {
        tauri::async_runtime::spawn(async move {
            tokio::select! {
                biased;
                _ = &mut self.retired => (),
                _ = tokio::time::sleep(IDLE) => (),
                _ = notifications(&mut wire, &self.events) => (),
            }
            wire.close().await;
        });
    }
}

async fn notifications(wire: &mut Connection, events: &Channel<Signal>) {
    // Never forward account metadata, raw protocol data or partial buckets.
    // A changed account invalidates this pipe even if more packets are queued.
    loop {
        let signal = match wire.read(IDLE - Duration::from_secs(1)).await {
            Ok(packet) if packet.get("id").is_some() => Signal::Disconnected,
            Ok(packet) if protocol::account_changed(&packet) => Signal::Account,
            Ok(packet) if packet["method"] == "account/rateLimits/updated" => Signal::Limits,
            Ok(_) => continue,
            Err(Fault::Timeout) => break,
            Err(_) => Signal::Disconnected,
        };
        if events.send(signal).is_err() || signal != Signal::Limits {
            break;
        }
    }
}

#[tauri::command]
pub(crate) fn watch_quota(
    window: WebviewWindow,
    watches: State<'_, Watches>,
    events: Channel<Signal>,
) -> Result<u32, Fault> {
    super::bridge::main_only(window.label())?;
    Ok(watches.register(events))
}

#[tauri::command]
pub(crate) fn stop_quota_watch(
    window: WebviewWindow,
    watches: State<'_, Watches>,
    watch_id: u32,
) -> Result<(), Fault> {
    super::bridge::main_only(window.label())?;
    watches.clear(Some(watch_id));
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn stale_registrations_cannot_reopen_or_stop_a_new_listener() {
        let watches = Watches::default();
        let old = watches.register(Channel::new(|_| Ok(())));
        let mut a = watches.claim(old).unwrap();
        let mut b = watches.claim(old).unwrap();
        assert!(a
            .retired
            .try_recv()
            .is_err_and(|e| e == oneshot::error::TryRecvError::Closed));
        let new = watches.register(Channel::new(|_| Ok(())));
        assert!(b
            .retired
            .try_recv()
            .is_err_and(|e| e == oneshot::error::TryRecvError::Closed));
        assert!(matches!(watches.claim(old), Err(Fault::Cancelled)));
        watches.clear(Some(old));
        assert!(watches.claim(new).is_ok());
        watches.clear(None);
        assert!(matches!(watches.claim(new), Err(Fault::Cancelled)));
    }
}
