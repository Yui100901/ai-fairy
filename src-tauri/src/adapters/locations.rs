//! Discovery and validation are shared by diagnostics and official quota reads.
//! Fall through on a broken automatic installation only before any account RPC.
use super::{
    discovery::{self, Source},
    protocol, session, Fault, Probe, Processes, Query, Runtime,
};
use std::{
    fs,
    io::Write,
    path::{Path, PathBuf},
    time::Duration,
};
use tauri::{async_runtime, Manager, WebviewWindow};
use tauri_plugin_dialog::DialogExt;
use tokio::time::timeout;

type Result<T> = std::result::Result<T, Fault>;

fn file(dir: &Path, runtime: Runtime) -> PathBuf {
    dir.join(match runtime {
        Runtime::Codex => "codex-runtime-v1.json",
        Runtime::Antigravity => "agy-runtime-v1.json",
        Runtime::Dsh => "dsh-runtime-v1.json",
    })
}

fn load(dir: &Path, runtime: Runtime) -> Result<Option<PathBuf>> {
    let path = file(dir, runtime);
    match path.symlink_metadata() {
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Ok(m) if m.is_file() && m.len() <= 32768 => {
            let bytes = fs::read(path).map_err(|_| Fault::Restricted)?;
            serde_json::from_slice::<PathBuf>(&bytes)
                .map(Some)
                .map_err(|_| Fault::Invalid)
        }
        _ => Err(Fault::Restricted),
    }
}

fn save(dir: &Path, runtime: Runtime, value: Option<&Path>) -> Result<()> {
    let dest = file(dir, runtime);
    let Some(value) = value else {
        return match fs::remove_file(dest) {
            Ok(()) => Ok(()),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(()),
            Err(_) => Err(Fault::Restricted),
        };
    };
    if !discovery::validate_manual(runtime, value) {
        return Err(Fault::Invalid);
    }
    let bytes = serde_json::to_vec(value).map_err(|_| Fault::Invalid)?;
    if bytes.len() > 32768 {
        return Err(Fault::Invalid);
    }
    fs::create_dir_all(dir).map_err(|_| Fault::Restricted)?;
    let mut tmp = tempfile::NamedTempFile::new_in(dir).map_err(|_| Fault::Restricted)?;
    tmp.write_all(&bytes)
        .and_then(|_| tmp.as_file().sync_all())
        .map_err(|_| Fault::Restricted)?;
    tmp.persist(dest).map_err(|_| Fault::Restricted)?;
    Ok(())
}

pub(super) fn dir(window: &WebviewWindow) -> Result<PathBuf> {
    window
        .app_handle()
        .path()
        .app_local_data_dir()
        .map(|dir| dir.join("v7"))
        .map_err(|_| Fault::Restricted)
}

pub(super) fn gate(runtime: Runtime) -> &'static async_runtime::Mutex<()> {
    match runtime {
        Runtime::Codex => &super::CODEX,
        Runtime::Antigravity => &super::AGY,
        Runtime::Dsh => &super::DSH,
    }
}

// A renderer can request a native picker or clear a choice, but can never
// specify a path, arguments, a working directory or an environment.
#[tauri::command]
pub(crate) async fn choose_runtime(
    window: WebviewWindow,
    runtime: Runtime,
    clear: bool,
) -> Result<bool> {
    if window.label() != "main" {
        return Err(Fault::Restricted);
    }
    let app = window.app_handle().clone();
    let permitted =
        || runtime != Runtime::Dsh || app.state::<crate::core::Profiles>().dsh_enabled();
    if !permitted() {
        return Err(Fault::Restricted);
    }
    let dir = dir(&window)?;
    let choice = if clear {
        None
    } else {
        let result = async_runtime::spawn_blocking(move || {
            let picker = window
                .dialog()
                .file()
                .set_parent(&window)
                .set_title("选择受信任的官方命令行程序");
            #[cfg(windows)]
            let picker = if runtime == Runtime::Dsh {
                picker.add_filter("DeepSeek Harness 命令行程序", &["exe", "cmd"])
            } else {
                picker.add_filter("命令行程序", &["exe"])
            };
            picker.blocking_pick_file()
        })
        .await
        .map_err(|_| Fault::Failed)?;
        let Some(value) = result else {
            return Ok(false);
        };
        Some(value.into_path().map_err(|_| Fault::Invalid)?)
    };
    let _guard = gate(runtime).try_lock().map_err(|_| Fault::Busy)?;
    if !permitted() {
        return Err(Fault::Restricted);
    }
    let procs = app.state::<Processes>();
    if let Some(path) = choice.as_ref() {
        let p = path.clone();
        if !async_runtime::spawn_blocking(move || discovery::validate_manual(runtime, &p))
            .await
            .map_err(|_| Fault::Failed)?
        {
            return Err(Fault::Invalid);
        }
        let owner = if runtime == Runtime::Dsh {
            Some(procs.dsh_pool(false)?)
        } else {
            None
        };
        let probe = Probe::at(runtime, path.clone())?;
        version(owner.as_deref().unwrap_or(&procs), &probe).await?;
    }
    async_runtime::spawn_blocking(move || save(&dir, runtime, choice.as_deref()))
        .await
        .map_err(|_| Fault::Failed)??;
    if runtime == Runtime::Codex {
        app.state::<super::watch::Watches>().clear(None);
    }
    super::watch::changed(&app, super::watch::Hint::Reset(runtime));
    app.state::<session::Sessions>()
        .account_changed(runtime, None);
    Ok(true)
}

pub(super) async fn options(dir: PathBuf, runtime: Runtime) -> Result<Vec<(PathBuf, Source)>> {
    async_runtime::spawn_blocking(move || {
        if let Some(path) = load(&dir, runtime)? {
            // Never silently choose a different account if a pinned path is gone.
            return if discovery::validate_manual(runtime, &path) {
                Ok(vec![(path, Source::Manual)])
            } else {
                Err(Fault::SelectionMissing)
            };
        }
        Ok(discovery::candidates(runtime))
    })
    .await
    .map_err(|_| Fault::Failed)?
}

pub(super) async fn first(window: &WebviewWindow, runtime: Runtime) -> Result<Probe> {
    let paths = options(dir(window)?, runtime).await?;
    let (path, _) = paths.into_iter().next().ok_or(Fault::Missing)?;
    Ok(Probe::at(runtime, path)?)
}

async fn version(processes: &Processes, probe: &Probe) -> Result<String> {
    let bytes = timeout(
        Duration::from_secs(3),
        processes.output(probe, Query::Version),
    )
    .await
    .map_err(|_| Fault::Timeout)??;
    if probe.runtime == Runtime::Codex
        && !matches!(
            std::str::from_utf8(&bytes)
                .ok()
                .and_then(|s| s.split_whitespace().next()),
            Some("codex-cli" | "codex")
        )
    {
        return Err(Fault::Invalid);
    }
    Ok(protocol::version(&bytes)?)
}

pub(super) async fn resolve(
    dir: PathBuf,
    processes: &Processes,
    runtime: Runtime,
    source: &mut Option<Source>,
) -> Result<Probe> {
    let paths = options(dir, runtime).await?;
    pick(paths, processes, runtime, source).await
}

async fn pick(
    paths: Vec<(PathBuf, Source)>,
    processes: &Processes,
    runtime: Runtime,
    source: &mut Option<Source>,
) -> Result<Probe> {
    let mut error = Fault::Missing;
    let compare = paths.len() > 1;
    let mut legacy = None;
    for (path, origin) in paths.into_iter().take(8) {
        *source = Some(origin);
        let mut probe = Probe::at(runtime, path)?;
        match version(processes, &probe).await {
            Ok(v) => {
                probe.version = v;
                // With several installations, prefer one with the required
                // command. Do not open a second account after any RPC.
                if compare && origin != Source::Manual {
                    match timeout(
                        Duration::from_secs(2),
                        super::bridge::prepare(processes, &mut probe, false),
                    )
                    .await
                    {
                        Ok(Ok(())) => (),
                        Ok(Err(Fault::Cancelled)) => return Err(Fault::Cancelled),
                        _ => {
                            legacy.get_or_insert((probe, origin));
                            continue;
                        }
                    }
                }
                return Ok(probe);
            }
            Err(Fault::Cancelled) => return Err(Fault::Cancelled),
            Err(e) => error = e,
        }
    }
    if let Some((probe, origin)) = legacy {
        *source = Some(origin);
        return Ok(probe);
    }
    Err(error)
}

#[cfg(test)]
mod tests;
