//! Local CLI discovery and capability checks. The caller can select a runtime and the depth of the
//! check, never an executable, working directory, protocol message or prompt.
pub(crate) mod bridge;
pub(crate) mod chat;
mod discovery;
mod installations;
pub(crate) mod locations;
mod protocol;
pub(crate) mod quota;
mod runtimes;
mod transport;
pub(crate) mod watch;
pub(crate) mod work;

use ai_fairy::session::{self, Fault, Runtime};
use quota::QuotaItem;
use runtimes::{antigravity, codex, dsh};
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
static DSH: Mutex<()> = Mutex::const_new(());

#[derive(Clone, Copy, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
enum Check {
    Untested,
    Ready,
    Missing,
    SelectionMissing,
    Failed,
    Timeout,
    Unsupported,
    Network,
    Disconnected,
    Invalid,
    SignedOut,
    Unverified,
    Restricted,
    Quota,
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

// Only status codes, an opaque account reference and a normalized version reach a webview. In particular,
// don't serialize the CLI's user agent, account object, errors or stdout.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Report {
    source: Option<discovery::Source>,
    account_ref: Option<String>,
    version: Option<String>,
    cli: Check,
    transport: Check,
    login: Login,
    quota: Check,
    chat: Check,
    #[serde(skip_serializing_if = "Option::is_none")]
    dsh: Option<dsh::Capabilities>,
}

impl Default for Report {
    fn default() -> Self {
        Self {
            version: None,
            source: None,
            account_ref: None,
            cli: Check::Untested,
            transport: Check::Untested,
            login: Login::Unknown,
            quota: Check::Untested,
            chat: Check::Unverified,
            dsh: None,
        }
    }
}

type Checked<T> = Result<T, Check>;

struct Probe {
    help: tokio::sync::OnceCell<Vec<u8>>,
    version: String,
    path: PathBuf,
    cwd: Arc<tempfile::TempDir>,
    runtime: Runtime,
}

impl Probe {
    fn at(runtime: Runtime, path: PathBuf) -> Checked<Self> {
        Ok(Self {
            path,
            help: Default::default(),
            version: String::new(),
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

    async fn help(&self, processes: &Processes) -> Result<&[u8], Fault> {
        let help = self
            .help
            .get_or_try_init(|| processes.output(self, Query::Help))
            .await?;
        Ok(help.as_slice())
    }

    async fn metadata(&self, processes: &Processes, report: &mut Report) -> Checked<()> {
        let runtime = self.runtime;
        // Older CLIs may interpret an unknown subcommand as a prompt.
        let help = self.help(processes).await.map_err(Check::from)?;
        let supports = |name: &str| {
            String::from_utf8_lossy(help)
                .lines()
                .any(|line| line.split_whitespace().next() == Some(name))
        };
        let rpc = match runtime {
            Runtime::Codex => "app-server",
            Runtime::Antigravity => "acp",
            Runtime::Dsh => return dsh::inspect(processes, self, help, report).await,
        };
        if supports(rpc) {
            // A stalled ACP handshake must not consume the separate usage budget.
            let result = match runtime {
                Runtime::Codex => self.rpc(processes, report).await,
                Runtime::Dsh => return Err(Check::Unsupported),
                Runtime::Antigravity => {
                    timeout(Duration::from_secs(3), self.rpc(processes, report))
                        .await
                        .unwrap_or(Err(Check::Timeout))
                }
            };
            if let Err(reason) = result {
                // A negative response on the session channel is account
                // evidence. A usage-only failure is not an ACP login probe.
                if reason == Check::SignedOut {
                    report.revoke_login();
                }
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

impl Report {
    fn revoke_login(&mut self) {
        self.account_ref = None;
        self.login = Login::SignedOut;
        self.chat = Check::Unverified;
    }

    // No quota field participates in a positive decision. In particular,
    // ACP initialize proves transport only, even if usage succeeds.
    fn session_chat(&self, runtime: Runtime, isolated: bool) -> Check {
        let required = match runtime {
            Runtime::Codex => Login::Chatgpt,
            Runtime::Antigravity | Runtime::Dsh => Login::SignedIn,
        };
        if isolated
            && self.cli == Check::Ready
            && self.version.as_ref().is_some_and(|v| !v.is_empty())
            && self.transport == Check::Ready
            && self.login == required
        {
            Check::Ready
        } else {
            Check::Unverified
        }
    }

    fn finish_chat(&mut self, probe: &Probe) {
        // Preserve detailed SDK denials. Stored credentials alone don't
        // establish a signed-in session, even on a certified build.
        if probe.runtime == Runtime::Dsh && self.chat != Check::Ready {
            return;
        }
        let isolated = match probe.runtime {
            Runtime::Antigravity => antigravity::verified_mode(probe).is_ok(),
            Runtime::Codex | Runtime::Dsh => certified(probe),
        };
        self.chat = self.session_chat(probe.runtime, isolated);
    }
}

async fn inspect(
    dir: PathBuf,
    processes: &Processes,
    runtime: Runtime,
    metadata: bool,
    report: &mut Report,
) -> Checked<()> {
    let probe = locations::resolve(dir, processes, runtime, &mut report.source)
        .await
        .map_err(Check::from)?;
    report.version = Some(probe.version.clone());
    report.cli = Check::Ready;
    if metadata {
        let result = probe.metadata(processes, report).await;
        report.finish_chat(&probe);
        result?;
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
    use tauri::Manager;
    let pool = if runtime == Runtime::Dsh {
        if !window.state::<crate::core::Profiles>().dsh_enabled() {
            return Err("restricted");
        }
        Some(processes.dsh_pool(false).map_err(|_| "restricted")?)
    } else {
        None
    };
    let lock = locations::gate(runtime);
    let _guard = lock.try_lock().map_err(|_| "busy")?;
    let mut report = Report::default();
    let result = timeout(
        Duration::from_secs(10),
        inspect(
            locations::dir(&window).map_err(|_| "unavailable")?,
            pool.as_deref().unwrap_or(&processes),
            runtime,
            metadata,
            &mut report,
        ),
    )
    .await
    .unwrap_or(Err(Check::Timeout));
    if let Some(owner) = pool {
        if !window.state::<crate::core::Profiles>().dsh_enabled()
            || !Arc::ptr_eq(
                &owner,
                &processes.dsh_pool(false).map_err(|_| "restricted")?,
            )
        {
            return Err("restricted");
        }
    }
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
    if metadata
        && (report.account_ref.is_some()
            || matches!(
                report.login,
                Login::SignedOut | Login::ApiKey | Login::Other
            ))
    {
        watch::changed(
            window.app_handle(),
            watch::Hint::Login(runtime, report.account_ref.clone()),
        );
        window
            .state::<session::Sessions>()
            .account_changed(runtime, report.account_ref.as_deref());
    }
    Ok(report)
}

impl From<Check> for Fault {
    fn from(status: Check) -> Self {
        match status {
            Check::Missing => Self::Missing,
            Check::SelectionMissing => Self::SelectionMissing,
            Check::SignedOut => Self::SignedOut,
            Check::Unsupported => Self::Unsupported,
            Check::Network => Self::Network,
            Check::Disconnected => Self::Disconnected,
            Check::Invalid => Self::Invalid,
            Check::Unverified | Check::Restricted => Self::Restricted,
            Check::Quota => Self::Quota,
            Check::Timeout => Self::Timeout,
            _ => Self::Failed,
        }
    }
}
impl From<Fault> for Check {
    fn from(fault: Fault) -> Self {
        match fault {
            Fault::Missing | Fault::PluginMissing => Self::Missing,
            Fault::SelectionMissing => Self::SelectionMissing,
            Fault::SubscriptionRequired => Self::Unsupported,
            Fault::SignedOut => Self::SignedOut,
            Fault::Unsupported => Self::Unsupported,
            Fault::Network => Self::Network,
            Fault::Disconnected => Self::Disconnected,
            Fault::Invalid => Self::Invalid,
            Fault::Restricted => Self::Restricted,
            Fault::Quota => Self::Quota,
            Fault::Timeout => Self::Timeout,
            _ => Self::Failed,
        }
    }
}

// F03 and F15 require real isolation evidence before enabling a build.
// Never allow an IPC flag, a CLI's own claim or a semver range to opt in.
fn certified(probe: &Probe) -> bool {
    const VERIFIED: &[(Runtime, &str, &str)] = &[];
    VERIFIED.contains(&(probe.runtime, env::consts::OS, probe.version.as_str()))
}

fn account_ref(runtime: Runtime, id: &str) -> Option<String> {
    use sha2::{Digest, Sha256};
    if id.is_empty()
        || id.len() > 256
        || !id
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_'))
    {
        return None;
    }
    let hash = Sha256::digest(format!("ai-fairy:{runtime:?}:{id}"));
    use std::fmt::Write;
    let mut result = String::from("acct-");
    for byte in hash {
        write!(result, "{byte:02x}").ok()?;
    }
    Some(result)
}
