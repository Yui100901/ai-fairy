use super::{Auth, Service};
use crate::credentials;
use ai_fairy::session::Fault;
use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine};
use sha2::{Digest, Sha256};
use std::{collections::HashMap, sync::Mutex};

const UNAVAILABLE: &str = "系统保管不可用，请解锁或明确选择仅本次使用";
#[derive(Default)]
pub(crate) struct Keyring(
    Mutex<HashMap<String, String>>,
    crate::credentials::Partition,
);

pub(super) fn random_id() -> Result<String, String> {
    let mut buf = [0; 16];
    getrandom::fill(&mut buf).map_err(|_| UNAVAILABLE)?;
    Ok(format!("{:032x}", u128::from_le_bytes(buf)))
}

fn account(s: &Service, key: &str) -> String {
    let scope = ["chat", &s.service_id, &s.endpoint(), "bearer", key].join("\0");
    URL_SAFE_NO_PAD.encode(Sha256::digest(scope))
}

pub(super) fn valid_secret(s: &str) -> bool {
    (1..=2048).contains(&s.len()) && s.bytes().all(|b| b.is_ascii_graphic())
}

impl Keyring {
    #[cfg(any(feature = "solo-host", test))]
    pub(crate) fn cleanup_account(s: &Service, key: &str) -> String {
        account(s, key)
    }
    #[cfg(any(feature = "solo-host", test))]
    pub(crate) fn scoped(scope: &ai_fairy::solo::scope::Scope, dir: &std::path::Path) -> Self {
        Self(
            Mutex::default(),
            crate::credentials::Partition::tracked(scope, ai_fairy::solo::scope::Domain::Chat, dir),
        )
    }

    pub(super) fn put(&self, s: &Service, secret: &str, session: bool) -> Result<String, String> {
        if s.auth != Auth::Bearer || !valid_secret(secret) {
            return Err("请输入有效的独立模型密钥".into());
        }
        let key = format!(
            "{}-{}",
            if session { "session" } else { "system" },
            random_id()?
        );
        let id = self.1.account(&account(s, &key));
        if session {
            self.0
                .lock()
                .map_err(|_| UNAVAILABLE)?
                .insert(id, secret.into());
        } else if !self.1.store("chat", &id, secret) {
            return Err(UNAVAILABLE.into());
        }
        Ok(key)
    }
    pub(crate) fn read(&self, s: &Service) -> Result<Option<String>, Fault> {
        if s.auth == Auth::None {
            return Ok(None);
        }
        let key = s.credential.as_deref().ok_or(Fault::Credential)?;
        let id = self.1.account(&account(s, key));
        let secret = if key.starts_with("session-") {
            self.0
                .lock()
                .map_err(|_| Fault::Credential)?
                .get(&id)
                .cloned()
        } else {
            credentials::read("chat", &id)
        };
        secret
            .filter(|v| valid_secret(v))
            .map(Some)
            .ok_or(Fault::Credential)
    }
    pub(super) fn remove(&self, s: &Service) {
        let Some(key) = s.credential.as_deref() else {
            return;
        };
        let id = self.1.account(&account(s, key));
        if key.starts_with("session-") {
            if let Ok(mut map) = self.0.lock() {
                map.remove(&id);
            }
        } else {
            self.1.retire("chat", &id);
        }
    }
}
