//! A new secret receives a fresh reference. The old one remains usable until
//! the caller commits the profile or removes the staged reference on failure.
use super::{
    endpoint,
    model::{Kind, Service},
};
use sha2::{Digest, Sha256};
use std::{collections::HashMap, sync::Mutex};

const UNAVAILABLE: &str = "系统凭据存储不可用，请解锁或选择仅本次使用。";
const MISSING: &str = "ttsCredential";

#[derive(Default)]
pub(super) struct Vault(
    Mutex<HashMap<String, String>>,
    crate::credentials::Partition,
);

pub(super) fn valid_secret(service: &Service, value: &str) -> bool {
    (1..=2048).contains(&value.len())
        && value.trim() == value
        && (service.kind == Kind::Openai || service.secret_header.is_some())
        && value
            .bytes()
            .all(|b| b.is_ascii_graphic() || (b == b' ' && service.kind == Kind::Http))
}

pub(super) fn valid_ref(value: &str) -> bool {
    value.split_once('-').is_some_and(|(scope, token)| {
        matches!(scope, "session" | "system")
            && token.len() == 32
            && token.bytes().all(|b| b.is_ascii_hexdigit())
    })
}

// Include the complete destination, not only the host. A copied reference
// cannot authorize a different URL, service, auth scheme or header name.
pub(crate) fn account(service: &Service, key: &str) -> Option<String> {
    if !valid_ref(key) {
        return None;
    }
    let scope = [
        service.service_id.as_str(),
        endpoint(service).ok()?.as_str(),
        if service.kind == Kind::Openai {
            "Bearer"
        } else {
            "Custom"
        },
        service
            .secret_header
            .as_deref()
            .unwrap_or_default()
            .to_ascii_lowercase()
            .as_str(),
        key,
    ]
    .join("\0");
    use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine};
    Some(URL_SAFE_NO_PAD.encode(Sha256::digest(scope)))
}

impl Vault {
    #[cfg(any(feature = "solo-host", test))]
    pub(crate) fn scoped(scope: &ai_fairy::solo::scope::Scope, dir: &std::path::Path) -> Self {
        Self(
            Mutex::default(),
            crate::credentials::Partition::tracked(scope, ai_fairy::solo::scope::Domain::Tts, dir),
        )
    }

    pub(super) fn put(
        &self,
        service: &Service,
        value: &str,
        session: bool,
    ) -> Result<String, String> {
        if !valid_secret(service, value) {
            return Err("请输入有效密钥，自定义服务需指定密钥请求头。".into());
        }
        let mut token = [0; 16];
        getrandom::fill(&mut token).map_err(|_| UNAVAILABLE)?;
        let scope = if session { "session" } else { "system" };
        let key = format!("{scope}-{:032x}", u128::from_le_bytes(token));
        let id = self.1.account(&account(service, &key).ok_or(UNAVAILABLE)?);
        if session {
            self.0
                .lock()
                .map_err(|_| UNAVAILABLE)?
                .insert(id, value.to_owned());
        } else if !self.1.store("tts", &id, value) {
            return Err(UNAVAILABLE.into());
        }
        Ok(key)
    }

    pub(super) fn read(&self, service: &Service) -> Result<Option<String>, &'static str> {
        let Some(key) = &service.credential else {
            return Ok(None);
        };
        let id = self.1.account(&account(service, key).ok_or(MISSING)?);
        let value = if key.starts_with("session-") {
            self.0.lock().map_err(|_| MISSING)?.get(&id).cloned()
        } else {
            crate::credentials::read("tts", &id)
        };
        value
            .filter(|v| valid_secret(service, v))
            .map(Some)
            .ok_or(MISSING)
    }

    pub(super) fn remove(&self, service: &Service) {
        let Some(key) = &service.credential else {
            return;
        };
        let Some(id) = account(service, key).map(|id| self.1.account(&id)) else {
            return;
        };
        if key.starts_with("session-") {
            if let Ok(mut map) = self.0.lock() {
                map.remove(&id);
            }
        } else {
            self.1.retire("tts", &id);
        }
    }

    pub(super) fn clear_session(&self) {
        if let Ok(mut map) = self.0.lock() {
            map.clear();
        }
    }
}
