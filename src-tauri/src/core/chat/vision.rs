//! Explicit studio-only image review. This path has no conversation session,
//! persistent candidate store, action dispatcher, importer or speech capability.
mod approval;
mod schema;
#[cfg(test)]
mod tests;

use super::{Keyring, Service};
use crate::core::{main_only, Profiles};
use ai_fairy::session::{Fault, Target};
pub(crate) use approval::Jobs;
use approval::{Capture, Confirm, Preview};
use schema::Draft;
use serde::Deserialize;
use std::{future::Future, time::Duration};
use tauri::{Manager, WebviewWindow};
use tokio::sync::oneshot;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct Scope {
    target: Target,
    revision: u64,
    service_revision: u64,
}

impl Scope {
    fn resolve(&self, profiles: &Profiles) -> Result<Service, Fault> {
        if self.target.runtime.is_some() || self.target.session_id.is_some() {
            return Err(Fault::Restricted);
        }
        let service = profiles.direct_service_at(&self.target, Some(self.revision))?;
        if !service.vision || service.revision != self.service_revision {
            return Err(Fault::Stale);
        }
        Ok(service)
    }
}

#[tauri::command]
pub(crate) async fn preview_part_vision(
    window: WebviewWindow,
    scope: Scope,
    captures: Vec<Capture>,
) -> Result<Preview, Fault> {
    main_only(window.label()).map_err(|_| Fault::Restricted)?;
    tauri::async_runtime::spawn_blocking(move || {
        scope.resolve(&window.state::<Profiles>())?;
        window.state::<Jobs>().issue(scope, captures)
    })
    .await
    .map_err(|_| Fault::Failed)?
}

#[tauri::command]
pub(crate) fn cancel_part_vision(window: WebviewWindow, token: String) -> Result<(), Fault> {
    main_only(window.label()).map_err(|_| Fault::Restricted)?;
    window.state::<Jobs>().discard(&token);
    Ok(())
}

// Re-check during a slow response, even if the webview is unmounted or does
// not receive a settings event. No timer runs outside the confirmed request.
async fn guarded(
    cancel: &mut oneshot::Receiver<()>,
    check: impl Fn() -> Result<(), Fault>,
    transfer: impl Future<Output = Result<String, Fault>>,
) -> Result<String, Fault> {
    let mut tick = tokio::time::interval(Duration::from_millis(250));
    tick.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
    let bounded = tokio::time::timeout(Duration::from_secs(60), transfer);
    tokio::pin!(bounded);
    loop {
        tokio::select! {
            biased;
            _ = &mut *cancel => return Err(Fault::Cancelled),
            _ = tick.tick() => check()?,
            result = &mut bounded => {
                check()?;
                return result.map_err(|_| Fault::Timeout)?;
            }
        }
    }
}

#[tauri::command]
pub(crate) async fn annotate_parts(
    window: WebviewWindow,
    confirm: Confirm,
) -> Result<Draft, Fault> {
    main_only(window.label()).map_err(|_| Fault::Restricted)?;
    let jobs = window.state::<Jobs>();
    let profiles = window.state::<Profiles>();
    let mut active = jobs.consume(confirm)?;
    let scope = &active.scope;
    let service = scope.resolve(&profiles)?;
    let app = window.app_handle().clone();
    let instruction = schema::instruction(&active.poses);
    let images = std::mem::take(&mut active.images);
    let check = || scope.resolve(&profiles).map(|_| ());
    let raw = guarded(&mut active.cancel, check, async {
        let secret =
            tauri::async_runtime::spawn_blocking(move || app.state::<Keyring>().read(&service))
                .await
                .map_err(|_| Fault::Failed)??;
        // Credential retrieval may have blocked while the user changed the
        // outfit, service, model or authorization. Re-resolve before posting.
        let service = scope.resolve(&profiles)?;
        crate::adapters::chat::annotate(service, secret, instruction, images).await
    })
    .await?;
    let draft = schema::parse(&raw, &active.poses)?;
    check()?;
    if !jobs.discard(&active.token) {
        return Err(Fault::Cancelled);
    }
    Ok(draft)
}
