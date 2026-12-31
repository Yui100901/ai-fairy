//! One in-memory synthesis slot for the main window. Callers must resolve the
//! current service, profile generation and preferences before entering it.
mod audio;
pub mod model;
mod request;
pub mod resolve;
#[cfg(test)]
pub(crate) mod tests;
mod transport;
mod vault;
#[cfg(any(feature = "solo-host", test))]
pub(crate) use vault::account as cleanup_account;

use model::{Change, Kind, Params, Service};
use request::endpoint;
pub use request::{same_target, validate};
use std::{
    collections::VecDeque,
    sync::{Arc, Mutex},
    time::Duration,
};
use tokio::sync::oneshot;

struct Active {
    id: String,
    service: String,
    stop: oneshot::Sender<()>,
}

#[derive(Default)]
struct Registry {
    closed: bool,
    active: Option<Active>,
    recent: VecDeque<String>,
}

impl Registry {
    // A stop message can overtake a request on its way to the async IPC
    // handler. Keep a bounded set of tombstones and completed request IDs.
    fn remember(&mut self, id: &str) {
        if self.recent.len() >= 128 {
            self.recent.pop_front();
        }
        self.recent.push_back(id.to_owned());
    }

    fn begin(&mut self, id: &str, service: &str) -> Result<oneshot::Receiver<()>, String> {
        if self.closed || self.recent.iter().any(|s| s == id) {
            return Err("ttsCancelled".into());
        }
        if self
            .active
            .as_ref()
            .is_some_and(|job| !job.stop.is_closed())
        {
            return Err("ttsBusy".into());
        }
        let (stop, receiver) = oneshot::channel();
        self.active = Some(Active {
            id: id.into(),
            service: service.into(),
            stop,
        });
        self.remember(id);
        Ok(receiver)
    }

    fn stop(&mut self) {
        if let Some(active) = self.active.take() {
            let _ = active.stop.send(());
        }
    }
}

#[derive(Default)]
pub struct Tts {
    vault: Arc<vault::Vault>,
    registry: Mutex<Registry>,
}

fn valid_id(id: &str) -> bool {
    (1..=128).contains(&id.len())
        && id
            .bytes()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, b'-' | b'_' | b':'))
}

impl Tts {
    #[cfg(any(feature = "solo-host", test))]
    pub(crate) fn scoped(scope: &ai_fairy::solo::scope::Scope, dir: &std::path::Path) -> Self {
        Self {
            vault: Arc::new(vault::Vault::scoped(scope, dir)),
            ..Self::default()
        }
    }
    #[cfg(any(feature = "solo-host", test))]
    pub(crate) fn interrupt(&self) {
        self.registry().stop();
    }

    fn registry(&self) -> std::sync::MutexGuard<'_, Registry> {
        self.registry.lock().unwrap_or_else(|e| e.into_inner())
    }

    pub fn prepare(
        &self,
        next: &mut Service,
        old: Option<&Service>,
        change: &Change,
    ) -> Result<(), String> {
        if change.service_id != next.service_id
            || (change.secret.is_some() && change.clear == Some(true))
            || old.is_some_and(|s| s.service_id != next.service_id || s.kind != next.kind)
        {
            return Err("请核对当前服务与密钥操作。".into());
        }
        if next.kind == Kind::System {
            if change.secret.is_some() || next.credential.is_some() {
                return Err("系统语音无需配置密钥。".into());
            }
            return Ok(());
        }
        let prior = old.and_then(|s| s.credential.clone());
        if next.credential.is_some() && next.credential != prior {
            return Err("密钥引用已失效，请重新填写。".into());
        }
        if change.clear == Some(true) {
            next.credential = None;
        }
        validate(next)?;
        let changed = old.is_some_and(|s| !same_target(s, next));
        if (changed || (next.enabled && !old.is_some_and(|s| s.enabled)))
            && change.confirmed != Some(true)
        {
            return Err("请先确认服务地址和发送内容。".into());
        }
        next.credential = if let Some(value) = change.secret.as_deref() {
            Some(
                self.vault
                    .put(next, value, change.session_only == Some(true))?,
            )
        } else if change.clear == Some(true) {
            None
        } else if changed && prior.is_some() {
            return Err("服务目标已变更，请重新输入密钥或明确清除。".into());
        } else {
            prior
        };
        Ok(())
    }

    pub fn remove(&self, service: &Service) {
        self.vault.remove(service);
    }
    pub fn ready(&self, service: &Service) -> bool {
        self.vault.read(service).is_ok()
    }

    pub fn cancel(&self, request_id: &str) {
        if !valid_id(request_id) {
            return;
        }
        let mut registry = self.registry();
        if registry
            .active
            .as_ref()
            .is_some_and(|active| active.id == request_id)
        {
            registry.stop();
        }
        if !registry.recent.iter().any(|id| id == request_id) {
            registry.remember(request_id);
        }
    }

    pub fn cancel_service(&self, id: &str) {
        let mut registry = self.registry();
        if registry
            .active
            .as_ref()
            .is_some_and(|active| active.service == id)
        {
            registry.stop();
        }
    }

    pub fn shutdown(&self) {
        let mut registry = self.registry();
        registry.closed = true;
        registry.stop();
        self.vault.clear_session();
    }

    pub async fn synthesize(
        &self,
        request_id: &str,
        service: &Service,
        params: &Params,
        text: &str,
        preview: Option<&Change>,
        valid: impl Fn() -> bool,
    ) -> Result<Vec<u8>, String> {
        if !valid_id(request_id)
            || text.trim().is_empty()
            || service.kind == Kind::System
            || !service.enabled
            || validate(service).is_err()
        {
            return Err("ttsInvalid".into());
        }
        if text.chars().count() > if preview.is_some() { 200 } else { 8000 } {
            return Err(audio::TOO_LARGE.into());
        }
        if preview.is_some_and(|p| {
            p.service_id != service.service_id
                || p.confirmed != Some(true)
                || (p.clear == Some(true) && p.secret.is_some())
        }) {
            return Err("ttsUnconfirmed".into());
        }
        let stop = self.registry().begin(request_id, &service.service_id)?;
        let task = async {
            let key = if let Some(secret) = preview.and_then(|c| c.secret.as_ref()) {
                Some(secret.clone())
            } else if preview.is_some_and(|c| c.clear == Some(true)) || service.credential.is_none()
            {
                None
            } else {
                let vault = self.vault.clone();
                let selected = service.clone();
                tokio::task::spawn_blocking(move || vault.read(&selected))
                    .await
                    .map_err(|_| "ttsCredential")??
            };
            // Unlocking a keyring may block. Never use a stale resolution
            // or a replaced credential after that delay.
            if !valid() {
                return Err("ttsStale");
            }
            transport::post(service, params, text, key.as_deref()).await
        };
        let result = tokio::select! {
            biased;
            _ = stop => Err("ttsCancelled"),
            reply = tokio::time::timeout(Duration::from_secs(45),task) => reply.unwrap_or(Err("ttsTimeout")),
        };
        let mut registry = self.registry();
        if registry.active.as_ref().is_none_or(|r| r.id != request_id) {
            return Err("ttsCancelled".into());
        }
        registry.active = None;
        result.map_err(str::to_owned)
    }
}

/// Keep the same media and duration limits for imported and synthesized lines.
pub fn validate_audio(bytes: Vec<u8>, format: &str) -> Result<Vec<u8>, String> {
    audio::decode(bytes, format, None).map_err(str::to_owned)
}
