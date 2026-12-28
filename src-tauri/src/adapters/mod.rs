//! F03 diagnostics only. The caller can select a runtime and the depth of the
//! check, never an executable, working directory, protocol message or prompt.
mod protocol;
#[cfg(test)]
mod tests;

use serde::{Deserialize, Serialize};
use std::{env, path::PathBuf, process::Stdio, time::Duration};
use tauri::async_runtime::Mutex;
use tokio::{
    io::{AsyncReadExt, BufReader},
    process::Command,
    time::timeout,
};

const MAX_BYTES: u64 = 256 * 1024;
static CODEX: Mutex<()> = Mutex::const_new(());
static AGY: Mutex<()> = Mutex::const_new(());

#[derive(Clone, Copy, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Runtime {
    Codex,
    Antigravity,
}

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
    cwd: tempfile::TempDir,
}

impl Probe {
    fn new(runtime: Runtime) -> Checked<Self> {
        Ok(Self {
            path: executable(runtime)?,
            cwd: tempfile::tempdir().map_err(|_| Check::Failed)?,
        })
    }

    fn command(&self, args: &[&str]) -> Command {
        let mut cmd = Command::new(&self.path);
        cmd.args(args)
            .current_dir(self.cwd.path())
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .kill_on_drop(true);
        #[cfg(windows)]
        cmd.creation_flags(0x08000000); // CREATE_NO_WINDOW
        cmd
    }

    async fn output(&self, args: &[&str]) -> Checked<Vec<u8>> {
        let mut child = self.command(args).spawn().map_err(|_| Check::Failed)?;
        let mut bytes = Vec::new();
        child
            .stdout
            .take()
            .ok_or(Check::Failed)?
            .take(MAX_BYTES + 1)
            .read_to_end(&mut bytes)
            .await
            .map_err(|_| Check::Failed)?;
        if bytes.len() as u64 > MAX_BYTES {
            return Err(Check::Invalid);
        }
        if !child.wait().await.map_err(|_| Check::Failed)?.success() {
            return Err(protocol::failure(&bytes));
        }
        Ok(bytes)
    }

    async fn rpc(&self, runtime: Runtime, report: &mut Report) -> Checked<()> {
        let args: &[&str] = match runtime {
            Runtime::Codex => &["app-server", "--listen", "stdio://"],
            Runtime::Antigravity => &["acp"],
        };
        let mut child = self
            .command(args)
            .stdin(Stdio::piped())
            .spawn()
            .map_err(|_| Check::Failed)?;
        let input = child.stdin.take().ok_or(Check::Failed)?;
        let output = BufReader::new(child.stdout.take().ok_or(Check::Failed)?.take(MAX_BYTES));
        let result = protocol::handshake(runtime, input, output, report).await;
        // End only the short-lived server this probe created. kill_on_drop
        // also applies if the outer timeout cancels the handshake.
        let _ = child.kill().await;
        result
    }

    async fn metadata(&self, runtime: Runtime, report: &mut Report) -> Checked<()> {
        // Older CLIs may interpret an unknown subcommand as a prompt.
        let help = self.output(&["--help"]).await?;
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
                Runtime::Codex => self.rpc(runtime, report).await,
                Runtime::Antigravity => timeout(Duration::from_secs(3), self.rpc(runtime, report))
                    .await
                    .unwrap_or(Err(Check::Timeout)),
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
                protocol::agy_quota(&self.output(&["usage", "--json"]).await?)?
            } else {
                Check::Unsupported
            };
        }
        Ok(())
    }
}

async fn inspect(runtime: Runtime, metadata: bool, report: &mut Report) -> Checked<()> {
    let probe = Probe::new(runtime)?;
    let version = probe.output(&["--version"]).await?;
    report.version = Some(protocol::version(&version)?);
    report.cli = Check::Ready;
    if metadata {
        probe.metadata(runtime, report).await?;
    }
    Ok(())
}

#[tauri::command]
pub async fn probe_runtime(
    window: tauri::WebviewWindow,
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
        inspect(runtime, metadata, &mut report),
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
