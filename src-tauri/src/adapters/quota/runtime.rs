//! Runtime-backed providers keep their existing login and session contracts.
//! Only the Codex adapter can consume a watcher ticket or confirm a cached identity.
use super::{QuotaAdapter, ReadError, Snapshot};
use crate::adapters::{
    antigravity, bridge::prepare, codex, dsh, locations, watch::Watches, Fault, Processes, Runtime,
};
use crate::core::{PetId, Profiles};
use ai_fairy::session::{Sessions, HANDSHAKE};
use tauri::{Manager, WebviewWindow};
use tokio::time::timeout;

// Only the workbench polls shared sources. A manual wallet request must
// belong to its exact instance. The native shared slot separately restricts
// delivery to revisions that stayed authorized throughout the request.
fn wallet_owners(
    mut owners: Vec<(PetId, u64)>,
    pet_id: Option<&str>,
) -> Result<Vec<(PetId, u64)>, Fault> {
    if let Some(requested) = pet_id {
        owners.retain(|(id, _)| id.as_str() == requested);
    }
    if owners.is_empty() {
        return Err(Fault::Restricted);
    }
    owners.sort_unstable();
    Ok(owners)
}

// Both lists have already been restricted to the one requested recipient
// for a manual read. A shared poll may still complete for an unchanged peer.
fn still_authorized(before: &[(PetId, u64)], after: &[(PetId, u64)]) -> bool {
    before.iter().any(|entry| after.contains(entry))
}

pub(super) async fn read(
    window: &WebviewWindow,
    processes: &Processes,
    runtime: Runtime,
    watch_id: Option<u32>,
    pet_id: Option<&str>,
) -> Result<Snapshot, ReadError> {
    let profiles = window.state::<Profiles>();
    let pool = if runtime == Runtime::Dsh {
        let recipients = wallet_owners(profiles.dsh_balance_owners(), pet_id)?;
        Some((processes.dsh_pool(true)?, recipients))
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
        let processes = pool.as_ref().map_or(processes, |(p, _)| p.as_ref());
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
    if let Some((owner, recipients)) = pool {
        // A disabled or re-registered plugin cannot publish its late snapshot.
        if !wallet_owners(profiles.dsh_balance_owners(), pet_id)
            .is_ok_and(|current| still_authorized(&recipients, &current))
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

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn manual_wallet_rechecks_the_requested_owner_while_shared_polling_tracks_the_set() {
        let a = PetId::parse(&format!("pet-{:032x}", 4)).unwrap();
        let b = PetId::parse(&format!("pet-{:032x}", 5)).unwrap();
        let both = vec![(a, 3), (b, 8)];
        let one = wallet_owners(both.clone(), Some(a.as_str())).unwrap();
        assert_eq!(one, [(a, 3)]);
        assert_eq!(one, wallet_owners(vec![(a, 3)], Some(a.as_str())).unwrap());
        assert!(matches!(
            wallet_owners(vec![(b, 8)], Some(a.as_str())),
            Err(Fault::Restricted)
        ));
        assert!(wallet_owners(both.clone(), Some("missing")).is_err());
        assert!(wallet_owners(Vec::new(), None).is_err());
        assert_eq!(wallet_owners(vec![(b, 8), (a, 3)], None).unwrap(), both);
        assert_ne!(wallet_owners(vec![(a, 4), (b, 8)], None).unwrap(), both);
        assert_ne!(wallet_owners(vec![(b, 8)], None).unwrap(), both);
        assert!(still_authorized(&both, &[(b, 8)]));
        assert!(!still_authorized(&both, &[(a, 5), (b, 9)]));
        assert!(!still_authorized(&one, &[(a, 4), (b, 8)]));
    }
}
