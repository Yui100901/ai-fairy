//! Local CLI discovery and capability checks. The caller can select a runtime and the depth of the
//! check, never an executable, working directory, protocol message or prompt.
mod protocol;
mod transport;
use ai_fairy::session::{self, Fault, Runtime};
pub(crate) use transport::Processes;
use transport::Query;
#[cfg(test)]
mod tests;

use serde::Serialize;
use std::{env, path::PathBuf, sync::Arc, time::Duration};
use tauri::async_runtime::Mutex;
use tokio::time::timeout;

static CODEX: Mutex<()> = Mutex::const_new(());
static AGY: Mutex<()> = Mutex::const_new(());

#[derive(Clone, Copy, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
enum Check {
    Untested,
    Ready,
    Missing,
    Failed,
    Timeout,
    Unsupported,
    Network,
    Invalid,
    SignedOut,
    Unverified,
}

#[derive(Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
enum Login {
    Unknown,
    SignedOut,
    Chatgpt,
    ApiKey,
    Other,
    SignedIn,
}

// Only closed sets and a normalized version reach a webview. In particular,
// don't serialize the CLI's user agent, account object, errors or stdout.
#[derive(Serialize)]
pub struct Report {
    version: Option<String>,
    cli: Check,
    transport: Check,
    login: Login,
    quota: Check,
    chat: Check,
}

impl Default for Report {
    fn default() -> Self {
        Self {
            version: None,
            cli: Check::Untested,
            transport: Check::Untested,
            login: Login::Unknown,
            quota: Check::Untested,
            chat: Check::Unverified,
        }
    }
}

type Checked<T> = Result<T, Check>;

fn executable(runtime: Runtime) -> Checked<PathBuf> {
    let name = match runtime {
        Runtime::Codex => "codex",
        Runtime::Antigravity => "agy",
    };
    // Avoid resolving relative PATH entries in a user's workspace. On Windows
    // deliberately avoid command-shell shims and implicit current-dir lookup.
    let file = format!("{name}{}", env::consts::EXE_SUFFIX);
    env::split_paths(&env::var_os("PATH").unwrap_or_default())
        .filter(|dir| dir.is_absolute())
        .map(|dir| dir.join(&file))
        .find(|candidate| candidate.is_file())
        .ok_or(Check::Missing)
}

struct Probe {
    path: PathBuf,
    cwd: Arc<tempfile::TempDir>,
    runtime: Runtime,
}

impl Probe {
    fn new(runtime: Runtime) -> Checked<Self> {
        Ok(Self {
            path: executable(runtime)?,
            cwd: Arc::new(tempfile::tempdir().map_err(|_| Check::Failed)?),
            runtime,
        })
    }

    async fn rpc(&self, processes: &Processes, report: &mut Report) -> Checked<()> {
        let mut connection = processes
            .spawn(self, self.runtime)
            .await
            .map_err(Check::from)?;
        let result = protocol::handshake(self.runtime, &mut connection, report).await;
        connection.close().await;
        result
    }

    async fn metadata(&self, processes: &Processes, report: &mut Report) -> Checked<()> {
        let runtime = self.runtime;
        // Older CLIs may interpret an unknown subcommand as a prompt.
        let help = processes
            .output(self, Query::Help)
            .await
            .map_err(Check::from)?;
        let supports = |name: &str| {
            String::from_utf8_lossy(&help)
                .lines()
                .any(|line| line.split_whitespace().next() == Some(name))
        };
        let rpc = match runtime {
            Runtime::Codex => "app-server",
            Runtime::Antigravity => "acp",
        };
        if supports(rpc) {
            // A stalled ACP handshake must not consume the separate usage budget.
            let result = match runtime {
                Runtime::Codex => self.rpc(processes, report).await,
                Runtime::Antigravity => {
                    timeout(Duration::from_secs(3), self.rpc(processes, report))
                        .await
                        .unwrap_or(Err(Check::Timeout))
                }
            };
            if let Err(reason) = result {
                if report.transport == Check::Ready {
                    report.quota = reason;
                } else {
                    report.transport = reason;
                }
            }
        } else {
            report.transport = Check::Unsupported;
        }
        if matches!(runtime, Runtime::Antigravity) {
            report.quota = if supports("usage") {
                protocol::agy_quota(
                    &processes
                        .output(self, Query::Usage)
                        .await
                        .map_err(Check::from)?,
                )?
            } else {
                Check::Unsupported
            };
        }
        Ok(())
    }
}

async fn inspect(
    processes: &Processes,
    runtime: Runtime,
    metadata: bool,
    report: &mut Report,
) -> Checked<()> {
    let probe = Probe::new(runtime)?;
    let version = processes
        .output(&probe, Query::Version)
        .await
        .map_err(Check::from)?;
    report.version = Some(protocol::version(&version)?);
    report.cli = Check::Ready;
    if metadata {
        probe.metadata(processes, report).await?;
    }
    Ok(())
}

#[tauri::command]
pub async fn probe_runtime(
    window: tauri::WebviewWindow,
    processes: tauri::State<'_, Processes>,
    runtime: Runtime,
    metadata: bool,
) -> Result<Report, &'static str> {
    if window.label() != "main" {
        return Err("mainWindowOnly");
    }
    let lock = match runtime {
        Runtime::Codex => &CODEX,
        Runtime::Antigravity => &AGY,
    };
    let _guard = lock.try_lock().map_err(|_| "busy")?;
    let mut report = Report::default();
    let result = timeout(
        Duration::from_secs(10),
        inspect(&processes, runtime, metadata, &mut report),
    )
    .await
    .unwrap_or(Err(Check::Timeout));
    if let Err(reason) = result {
        if report.cli == Check::Untested {
            report.cli = reason;
        } else {
            if report.transport == Check::Untested {
                report.transport = reason;
            }
            report.quota = reason;
        }
    }
    if report.quota == Check::SignedOut {
        report.login = Login::SignedOut;
    }
    if matches!(runtime, Runtime::Antigravity) && report.quota == Check::Ready {
        report.login = Login::SignedIn;
    }
    Ok(report)
}

impl From<Check> for Fault {
    fn from(status: Check) -> Self {
        match status {
            Check::Missing => Self::Missing,
            Check::SignedOut => Self::SignedOut,
            Check::Unsupported => Self::Unsupported,
            Check::Network => Self::Network,
            Check::Invalid => Self::Invalid,
            Check::Unverified => Self::Restricted,
            Check::Timeout => Self::Timeout,
            _ => Self::Failed,
        }
    }
}
impl From<Fault> for Check {
    fn from(fault: Fault) -> Self {
        match fault {
            Fault::Missing => Self::Missing,
            Fault::SignedOut => Self::SignedOut,
            Fault::Unsupported => Self::Unsupported,
            Fault::Network => Self::Network,
            Fault::Invalid => Self::Invalid,
            Fault::Restricted => Self::Unverified,
            Fault::Timeout => Self::Timeout,
            _ => Self::Failed,
        }
    }
}
