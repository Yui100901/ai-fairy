//! Native authority for the shared panels. A floating window can reveal
//! only its own chat. It cannot read metadata, launch a client or send text.
use super::chat::Direct;
use super::{antigravity, certified, codex, dsh, protocol, Probe, Processes, Query};
use crate::core::{
    chat::{photo::Confirm, Keyring},
    Profiles,
};
use crate::{core::chat::context::Previews, private_memory::Memory};
use ai_fairy::session::{Fault, Request, Runtime, Sessions, Target};
use std::process::{Command, Stdio};
use tauri::{ipc::Channel, Emitter, Manager, State, WebviewWindow};
use tokio::time::timeout;

pub(super) fn main_only(label: &str) -> Result<(), Fault> {
    (label == "main").then_some(()).ok_or(Fault::Restricted)
}

#[tauri::command]
pub(crate) fn open_pet_chat(window: WebviewWindow) -> Result<(), Fault> {
    let id = crate::desktop::pet_id(&window).map_err(|_| Fault::Restricted)?;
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

#[derive(serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ChatInput {
    #[serde(flatten)]
    pub request: Request,
    pub reply_actions: Option<Vec<String>>,
    pub photo: Option<Confirm>,
    pub sentiment: Option<crate::core::chat::sentiment::Confirmation>,
}

// Channel payloads can arrive after the invoke promise (e.g. a large
// response fetched asynchronously). Tell the client how many to drain.
#[derive(serde::Serialize)]
pub(crate) struct Delivery {
    batches: usize,
    fault: Option<Fault>,
}

fn delivery(batches: usize, result: Result<(), Fault>) -> Result<Delivery, Fault> {
    match result {
        Err(fault @ (Fault::Cancelled | Fault::Stale | Fault::SignedOut | Fault::Restricted)) => {
            Err(fault)
        }
        _ => Ok(Delivery {
            batches,
            fault: result.err(),
        }),
    }
}

pub(crate) async fn send_direct(
    window: WebviewWindow,
    input: ChatInput,
    text: String,
    stream: Channel<Vec<String>>,
    preview_id: Option<String>,
    omit_memory: Option<bool>,
) -> Result<Delivery, Fault> {
    let ChatInput {
        request,
        reply_actions,
        photo,
        sentiment,
    } = input;
    let profiles = window.state::<Profiles>();
    let sessions = window.state::<Sessions>();
    let (scope, png) = match photo {
        Some(confirmation) => {
            if omit_memory != Some(true) || preview_id.is_some() || sentiment.is_some() {
                return Err(Fault::Restricted);
            }
            let (scope, png) = window
                .state::<Previews>()
                .photos
                .consume(&request.target, confirmation)?;
            (Some(scope), Some(png))
        }
        None => (None, None),
    };
    let service = profiles.direct_service(&request.target)?;
    let service_revision = service.revision;
    let sharing = sentiment.is_some();
    let current = |t: &Target| match &scope {
        None if sharing => profiles
            .direct_service(t)
            .is_ok_and(|s| s.revision == service_revision),
        Some(approved) => approved.current(&profiles, t),
        None => profiles.matches_chat_target(t),
    };
    let mut batches = 0;
    let emit = |frames| {
        stream.send(frames).map_err(|_| Fault::Disconnected)?;
        batches += 1;
        Ok(())
    };

    // Check the exact snapshot before sending starts. The later
    // chat.thinking event belongs to this request and must not invalidate it.
    use crate::desktop::life::psychology::{summary_revision, summary_trace};
    let id = &request.target.pet_id;
    let (summary, fields) = if let Some(confirm) = sentiment {
        main_only(window.label())?;
        let revision = summary_revision(&window, id).ok_or(Fault::Invalid)?;
        match window.state::<Previews>().summaries.consume(
            &request.target,
            &text,
            service_revision,
            confirm,
            revision,
        ) {
            Ok((text, fields)) => (Some(text), fields),
            Err(error) => {
                summary_trace(&window, id, "summary-expired", Default::default());
                return Err(error);
            }
        }
    } else {
        window.state::<Previews>().summaries.discard(id, None);
        (None, Default::default())
    };
    let reviewer = window.clone();
    let app = window.app_handle().clone();
    let target = request.target.clone();
    let prompt = text.clone();
    let prepare = async move {
        tauri::async_runtime::spawn_blocking(move || {
            let key = app.state::<Keyring>().read(&service)?;
            let context = app.state::<Previews>().context(
                &app.state::<Memory>(),
                &target,
                &prompt,
                preview_id,
                omit_memory.unwrap_or(false),
            )?;
            let direct = Direct::new(service, key, context)
                .with_actions(reply_actions)?
                .with_photo(png)?
                .with_sentiment(summary);
            summary_trace(
                &reviewer,
                &target.pet_id,
                if sharing {
                    "summary-included"
                } else {
                    "summary-skipped"
                },
                fields,
            );
            Ok(direct)
        })
        .await
        .map_err(|_| Fault::Failed)?
    };
    let result = sessions
        .run_prepared(request, text, prepare, current, emit)
        .await;
    delivery(batches, result)
}

#[tauri::command]
pub(crate) async fn send_chat(
    window: WebviewWindow,
    processes: State<'_, Processes>,
    request: ChatInput,
    text: String,
    stream: Channel<Vec<String>>,
    preview_id: Option<String>,
    omit_memory: Option<bool>,
) -> Result<Delivery, Fault> {
    main_only(window.label())?;
    if request.request.target.direct.is_some() {
        return send_direct(window, request, text, stream, preview_id, omit_memory).await;
    }
    if request.reply_actions.is_some() || request.photo.is_some() || request.sentiment.is_some() {
        return Err(Fault::Restricted);
    }
    let request = request.request;
    let profiles = window.state::<Profiles>();
    let sessions = window.state::<Sessions>();
    let current = |t: &Target| profiles.matches_chat_target(t);
    let mut batches = 0;
    let emit = |frames| {
        stream.send(frames).map_err(|_| Fault::Disconnected)?;
        batches += 1;
        Ok(())
    };

    let runtime = request.target.runtime.ok_or(Fault::Unsupported)?;
    // Register the cancellable lease before the first async CLI operation.
    let probe = super::locations::first(&window, runtime);
    let result = match runtime {
        Runtime::Codex => {
            let push = |account, _items| {
                super::watch::changed(window.app_handle(), super::watch::Hint::Limits(account));
            };
            sessions
                .run_prepared(
                    request,
                    text,
                    async { Ok(codex::Codex::new(&processes, probe.await?, push)) },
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
                .run_prepared(
                    request,
                    text,
                    async { Ok(dsh::Dsh::new(&owner, probe.await?)) },
                    current,
                    emit,
                )
                .await
        }
        Runtime::Antigravity => {
            sessions
                .run_prepared(
                    request,
                    text,
                    async { Ok(antigravity::Agy::new(&processes, probe.await?)) },
                    current,
                    emit,
                )
                .await
        }
    };
    if matches!(result, Err(Fault::SignedOut | Fault::Stale)) {
        super::watch::changed(window.app_handle(), super::watch::Hint::Reset(runtime));
    }
    delivery(batches, result)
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
    fn main_only_and_per_pet_window_labels_are_separate() {
        for id in ["codex", "antigravity", "dsh"] {
            let label = format!("pet-{id}");

            assert_eq!(main_only(&label), Err(Fault::Restricted));
        }
        assert_eq!(main_only("main"), Ok(()));
        assert_eq!(main_only("pet-unknown"), Err(Fault::Restricted));
    }
}
