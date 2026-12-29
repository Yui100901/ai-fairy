//! Runtime-backed providers keep their existing login and session contracts.
//! Only the Codex adapter can consume a watcher ticket or confirm a cached identity.
use super::{QuotaAdapter, ReadError, Snapshot};
use crate::adapters::{
    antigravity, bridge::prepare, codex, dsh, locations, watch::Watches, Fault, Processes, Runtime,
};
use crate::core::Profiles;
use ai_fairy::session::{Sessions, HANDSHAKE};
use tauri::{Manager, WebviewWindow};
use tokio::time::timeout;

pub(super) async fn read(
    window: &WebviewWindow,
    processes: &Processes,
    runtime: Runtime,
    watch_id: Option<u32>,
) -> Result<Snapshot, ReadError> {
    let profiles = window.state::<Profiles>();
    let pool = if runtime == Runtime::Dsh {
        if !profiles.dsh_enabled() || !profiles.dsh_balance_enabled() {
            return Err(Fault::Restricted.into());
        }
        Some(processes.dsh_pool(true)?)
    } else {
        None
    };
    let mut confirmed = None;
    let ticket = match (runtime, watch_id) {
        (Runtime::Codex, Some(id)) => Some(window.state::<Watches>().claim(id)?),
        _ => None,
    };
    // The opt-in DSH balance plugin has its own 30-second deadline.
    let deadline = if runtime == Runtime::Dsh {
        std::time::Duration::from_secs(40)
    } else {
        HANDSHAKE
    };
    let result = timeout(deadline, async {
        let processes = pool.as_deref().unwrap_or(processes);
        let mut probe =
            locations::resolve(locations::dir(window)?, processes, runtime, &mut None).await?;
        prepare(processes, &mut probe, false).await?;
        match runtime {
            Runtime::Codex => codex::quota(processes, &probe, &mut confirmed, ticket).await,
            Runtime::Antigravity => antigravity::quota(processes, &probe).await,
            Runtime::Dsh => dsh::quota(processes, &probe).await,
        }
    })
    .await
    .unwrap_or(Err(Fault::Timeout));
    if let Some(owner) = pool {
        // A disabled or re-registered plugin cannot publish its late snapshot.
        if !profiles.dsh_enabled()
            || !profiles.dsh_balance_enabled()
            || !std::sync::Arc::ptr_eq(&owner, &processes.dsh_pool(true)?)
        {
            return Err(Fault::Cancelled.into());
        }
        let (account, items) = result?;
        return Ok(Snapshot::new(
            QuotaAdapter::Runtime(runtime),
            account,
            items,
        ));
    }
    let sessions = window.state::<Sessions>();
    match result {
        Ok((account, items)) => {
            if account.is_some() {
                sessions.account_changed(runtime, account.as_deref());
            }
            Ok(Snapshot::new(
                QuotaAdapter::Runtime(runtime),
                account,
                items,
            ))
        }
        Err(e) => {
            if matches!(
                e,
                Fault::SignedOut | Fault::SubscriptionRequired | Fault::Stale
            ) {
                sessions.account_changed(runtime, None);
            }
            if let Some(account) = confirmed.as_deref() {
                if matches!(e, Fault::Network | Fault::Timeout | Fault::Disconnected) {
                    sessions.account_changed(runtime, Some(account));
                }
            }
            Err(ReadError::new(e, confirmed))
        }
    }
}
