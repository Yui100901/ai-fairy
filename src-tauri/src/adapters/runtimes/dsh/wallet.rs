use super::{Fault, Hello, Presence, QuotaItem};
use serde::Deserialize;
use std::{
    collections::HashMap,
    time::{SystemTime, UNIX_EPOCH},
};

#[derive(Deserialize)]
#[serde(
    tag = "status",
    rename_all = "camelCase",
    rename_all_fields = "camelCase",
    deny_unknown_fields
)]
pub(super) enum Balance {
    Ready {
        wallets: Vec<Wallet>,
        observed_at: u64,
    },
    SignedOut,
    Unsupported,
    Failed,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Wallet {
    kind: String,
    currency: String,
    balance: String,
}

pub(super) fn items(hello: Hello) -> Result<Vec<QuotaItem>, Fault> {
    if !hello.capabilities.balance_plugin {
        return Err(Fault::PluginMissing);
    }
    if !hello.capabilities.account_provider {
        return Err(Fault::Unsupported);
    }
    match hello.login {
        Presence::CredentialStored => {}
        Presence::SignedOut => return Err(Fault::SignedOut),
        Presence::Unknown => return Err(Fault::Failed),
    }
    let (wallets, observed) = match hello.balance.ok_or(Fault::Invalid)? {
        Balance::Ready {
            wallets,
            observed_at,
        } => (wallets, observed_at),
        Balance::SignedOut => return Err(Fault::SignedOut),
        Balance::Unsupported => return Err(Fault::Unsupported),
        Balance::Failed => return Err(Fault::Failed),
    };
    let now = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_err(|_| Fault::Failed)?
        .as_millis() as u64;
    if observed.abs_diff(now) > 30_000 {
        return Err(Fault::Stale);
    }
    if wallets.is_empty() || wallets.len() > 32 {
        return Err(Fault::Invalid);
    }
    let mut seen = HashMap::new();
    let mut rows = Vec::new();
    for wallet in wallets {
        let group = match wallet.kind.as_str() {
            "recharge" => "充值钱包",
            "bonus" => "赠送钱包",
            _ => return Err(Fault::Invalid),
        };
        if !matches!(wallet.currency.as_str(), "USD" | "CNY") || wallet.balance.len() > 48 {
            return Err(Fault::Invalid);
        }
        let value = wallet.balance.parse::<f64>().map_err(|_| Fault::Invalid)?;
        let mantissa = wallet.balance.split(['E', 'e']).next().unwrap_or_default();
        if !value.is_finite()
            || (value == 0. && mantissa.contains(['1', '2', '3', '4', '5', '6', '7', '8', '9']))
        {
            return Err(Fault::Invalid);
        }
        let id = format!("{}-{}", wallet.kind, wallet.currency);
        if let Some(prior) = seen.insert(id.clone(), wallet.balance.clone()) {
            if prior != wallet.balance {
                return Err(Fault::Invalid);
            }
            continue;
        }
        rows.push(QuotaItem {
            id,
            group: group.into(),
            window: String::new(),
            unit: "currency",
            currency: Some(wallet.currency),
            remaining: Some(value),
            reset_at: None,
        });
    }
    Ok(rows)
}
