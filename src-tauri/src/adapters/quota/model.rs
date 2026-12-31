use super::{Fault, QuotaAdapter, QuotaItem};
use serde::Serialize;
use std::time::{SystemTime, UNIX_EPOCH};

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Snapshot {
    pub(crate) runtime: QuotaAdapter,
    pub(crate) account_ref: Option<String>,
    pub(crate) observed_at: u64,
    pub(crate) items: Vec<QuotaItem>,
}

impl Snapshot {
    pub(in crate::adapters) fn new(
        runtime: QuotaAdapter,
        account_ref: Option<String>,
        items: Vec<QuotaItem>,
    ) -> Self {
        let observed_at = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap_or_default()
            .as_millis() as u64;
        Self {
            runtime,
            account_ref,
            observed_at,
            items,
        }
    }
}

// Only a new successful account/read in THIS request may authorize the
// UI to recover historical data. Plain errors carry no identity.
#[derive(Debug, Serialize)]
#[serde(untagged)]
pub(crate) enum ReadError {
    Failure(Fault),
    Confirmed {
        reason: Fault,
        #[serde(rename = "accountRef")]
        account_ref: String,
    },
}

impl ReadError {
    pub(super) fn new(reason: Fault, confirmed: Option<String>) -> Self {
        match (reason, confirmed) {
            (Fault::Network | Fault::Timeout | Fault::Disconnected, Some(account_ref)) => {
                Self::Confirmed {
                    reason,
                    account_ref,
                }
            }
            _ => Self::Failure(reason),
        }
    }
}

impl From<Fault> for ReadError {
    fn from(fault: Fault) -> Self {
        Self::Failure(fault)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn only_confirmed_transient_failures_authorize_history() {
        for reason in [Fault::Network, Fault::Timeout, Fault::Disconnected] {
            assert!(serde_json::to_value(ReadError::new(reason, None))
                .unwrap()
                .is_string());
            let r = serde_json::to_value(ReadError::new(reason, Some("opaque".into()))).unwrap();
            assert_eq!(
                r,
                serde_json::json!({"reason":reason,"accountRef":"opaque"})
            );
        }
        for reason in [
            Fault::Stale,
            Fault::Invalid,
            Fault::SignedOut,
            Fault::Restricted,
            Fault::Cancelled,
            Fault::SubscriptionRequired,
        ] {
            assert!(
                serde_json::to_value(ReadError::new(reason, Some("opaque".into())))
                    .unwrap()
                    .is_string()
            );
        }
    }
}
