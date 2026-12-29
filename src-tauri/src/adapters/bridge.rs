//! Native authority for the shared panels. A floating window can reveal
//! only its own chat. It cannot read metadata, launch a client or send text.
use super::{antigravity, certified, codex, dsh, protocol, Probe, Processes, Query, QuotaItem};
use crate::core::Profiles;
use ai_fairy::session::{Fault, Request, Runtime, Sessions, Target, HANDSHAKE};
use serde::Serialize;
use std::{
    process::{Command, Stdio},
    time::{SystemTime, UNIX_EPOCH},
};
use tauri::{ipc::Channel, Emitter, Manager, State, WebviewWindow};
use tokio::time::timeout;

pub(super) fn main_only(label: &str) -> Result<(), Fault> {
    (label == "main").then_some(()).ok_or(Fault::Restricted)
}

fn pet(label: &str) -> Result<&'static str, Fault> {
    match label {
        "pet-codex" => Ok("codex"),
        "pet-antigravity" => Ok("antigravity"),
        "pet-dsh" => Ok("dsh"),
        _ => Err(Fault::Restricted),
    }
}

#[tauri::command]
pub(crate) fn open_pet_chat(window: WebviewWindow) -> Result<(), Fault> {
    let id = pet(window.label())?;
    crate::follow::activate(window.app_handle());
    window
        .emit_to("main", "open-chat", id)
        .map_err(|_| Fault::Failed)
}

fn launcher(runtime: Runtime) -> Result<Command, Fault> {
    #[cfg(any(windows, target_os = "macos"))]
    let name = match runtime {
        Runtime::Codex => "Codex",
        Runtime::Antigravity => "Antigravity",
        Runtime::Dsh => return Err(Fault::Unsupported),
    };
    #[cfg(windows)]
    {
        let location = std::env::var_os("LOCALAPPDATA")
            .map(std::path::PathBuf::from)
            .filter(|base| base.is_absolute())
            .ok_or(Fault::Missing)?;
        let path = location
            .join("Programs")
            .join(name)
            .join(format!("{name}.exe"));
        if !path.is_file() {
            return Err(Fault::Missing);
        }
        Ok(Command::new(path))
    }
    #[cfg(target_os = "macos")]
    {
        let mut cmd = Command::new("/usr/bin/open");
        cmd.args(["-a", name]);
        Ok(cmd)
    }
    #[cfg(not(any(windows, target_os = "macos")))]
    {
        let mut cmd = Command::new("/usr/bin/gtk-launch");
        cmd.arg(match runtime {
            Runtime::Codex => "codex",
            Runtime::Antigravity => "antigravity",
            Runtime::Dsh => return Err(Fault::Unsupported),
        });
        Ok(cmd)
    }
}

#[tauri::command]
pub(crate) async fn open_official_app(
    window: WebviewWindow,
    runtime: Runtime,
) -> Result<(), Fault> {
    main_only(window.label())?;
    let mut child = tokio::process::Command::from(launcher(runtime)?)
        .env_remove("AI_FAIRY_GLM_API_KEY")
        .env_remove("AI_FAIRY_ZAI_API_KEY")
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
        .map_err(|_| Fault::Missing)?;
    // The user owns the opened desktop app. Never kill it on shutdown.
    match timeout(std::time::Duration::from_secs(2), child.wait()).await {
        Ok(Ok(status)) if status.success() => Ok(()),
        Err(_) => {
            tauri::async_runtime::spawn(async move {
                let _ = child.wait().await;
            });
            Ok(())
        }
        _ => Err(Fault::Failed),
    }
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Snapshot {
    runtime: Runtime,
    account_ref: Option<String>,
    observed_at: u64,
    items: Vec<QuotaItem>,
}

impl Snapshot {
    fn new(runtime: Runtime, account_ref: Option<String>, items: Vec<QuotaItem>) -> Self {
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

pub(super) async fn prepare(
    processes: &Processes,
    probe: &mut Probe,
    chat: bool,
) -> Result<(), Fault> {
    let runtime = probe.runtime;
    if chat {
        let version = processes.output(probe, Query::Version).await?;
        probe.version = protocol::version(&version)?;
        // Normalized versions are adequate for diagnostics, never trust a
        // stripped custom suffix when selecting an approved chat build.
        if !certified(probe)
            || !String::from_utf8_lossy(&version)
                .split_whitespace()
                .any(|v| v.trim_start_matches('v') == probe.version)
        {
            return Err(Fault::Restricted);
        }
    }
    let help = probe.help(processes).await?;
    let method = match (runtime, chat) {
        (Runtime::Dsh, _) => return dsh::supported(help),
        (Runtime::Codex, _) => "app-server",
        (Runtime::Antigravity, true) => "acp",
        (Runtime::Antigravity, false) => "usage",
    };
    if !String::from_utf8_lossy(help)
        .lines()
        .any(|line| line.split_whitespace().next() == Some(method))
    {
        return Err(Fault::Unsupported);
    }
    Ok(())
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
    fn new(reason: Fault, confirmed: Option<String>) -> Self {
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

#[tauri::command]
pub(crate) async fn read_quota(
    window: WebviewWindow,
    processes: State<'_, Processes>,
    runtime: Runtime,
    watch_id: Option<u32>,
) -> Result<Snapshot, ReadError> {
    main_only(window.label())?;
    let profiles = window.state::<Profiles>();
    let pool = if runtime == Runtime::Dsh {
        if !profiles.dsh_enabled() || !profiles.dsh_balance_enabled() {
            return Err(Fault::Restricted.into());
        }
        Some(processes.dsh_pool(true)?)
    } else {
        None
    };
    let lock = super::locations::gate(runtime);
    let _guard = lock.try_lock().map_err(|_| Fault::Busy)?;
    let mut confirmed = None;
    let ticket = match (runtime, watch_id) {
        (Runtime::Codex, Some(id)) => Some(window.state::<super::watch::Watches>().claim(id)?),
        _ => None,
    };
    // The opt-in DSH balance plugin has its own 30-second deadline.
    let deadline = if runtime == Runtime::Dsh {
        std::time::Duration::from_secs(40)
    } else {
        HANDSHAKE
    };
    let result = timeout(deadline, async {
        let processes = pool.as_deref().unwrap_or(&processes);
        let mut probe = super::locations::resolve(
            super::locations::dir(&window)?,
            processes,
            runtime,
            &mut None,
        )
        .await?;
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
        return Ok(Snapshot::new(runtime, account, items));
    }
    let sessions = window.state::<Sessions>();
    match result {
        Ok((account, items)) => {
            if account.is_some() {
                sessions.account_changed(runtime, account.as_deref());
            }
            Ok(Snapshot::new(runtime, account, items))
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

#[tauri::command]
pub(crate) async fn send_chat(
    window: WebviewWindow,
    processes: State<'_, Processes>,
    request: Request,
    text: String,
    stream: Channel<String>,
) -> Result<(), Fault> {
    main_only(window.label())?;
    let profiles = window.state::<Profiles>();
    let sessions = window.state::<Sessions>();
    let current = |t: &Target| profiles.matches_target(t);
    if !current(&request.target) {
        return Err(Fault::Stale);
    }
    let runtime = request.target.runtime;
    let emit = |chunk| stream.send(chunk).map_err(|_| Fault::Disconnected);
    // Register the cancellable lease before the first async CLI operation.
    let probe = super::locations::first(&window, runtime).await?;
    match runtime {
        Runtime::Codex => {
            let push = |account, items| {
                let _ = window.emit_to(
                    "main",
                    "quota-updated",
                    Snapshot::new(runtime, account, items),
                );
            };
            sessions
                .run(
                    request,
                    text,
                    codex::Codex::new(&processes, probe, push),
                    current,
                    emit,
                )
                .await
        }
        Runtime::Dsh => {
            if !profiles.dsh_enabled() {
                return Err(Fault::Restricted);
            }
            let owner = processes.dsh_pool(false)?;
            sessions
                .run(request, text, dsh::Dsh::new(&owner, probe), current, emit)
                .await
        }
        Runtime::Antigravity => {
            sessions
                .run(
                    request,
                    text,
                    antigravity::Agy::new(&processes, probe),
                    current,
                    emit,
                )
                .await
        }
    }
}

#[tauri::command]
pub(crate) fn cancel_chat(window: WebviewWindow, request: Request) -> Result<(), Fault> {
    main_only(window.label())?;
    window.state::<Sessions>().cancel(&request);
    Ok(())
}

#[tauri::command]
pub(crate) fn reset_chat(window: WebviewWindow, target: Target) -> Result<(), Fault> {
    main_only(window.label())?;
    window.state::<Sessions>().reset(&target);
    Ok(())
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

    #[test]
    fn main_only_and_per_pet_window_labels_are_separate() {
        for id in ["codex", "antigravity", "dsh"] {
            let label = format!("pet-{id}");
            assert_eq!(pet(&label), Ok(id));
            assert_eq!(main_only(&label), Err(Fault::Restricted));
        }
        assert_eq!(main_only("main"), Ok(()));
        for label in ["main", "other", "pet-codex-2", "pet-"] {
            assert_eq!(pet(label), Err(Fault::Restricted));
        }
    }
}
