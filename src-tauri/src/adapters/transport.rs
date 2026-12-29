//! Private, fixed-command CLI transport. Each child has exactly one owner,
//! independent of the async executor. Neither cancellation nor application
//! shutdown depends on another poll of a WebView command future.
use super::{
    protocol,
    session::{Fault, HANDSHAKE, IDLE, SILENCE},
    Probe, Runtime,
};
use serde_json::Value;
use std::{
    process::{self, Child, Command, ExitStatus, Stdio},
    sync::{mpsc, Arc, Mutex},
    thread,
    time::{Duration, Instant},
};
use tempfile::TempDir;
use tokio::{
    io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader},
    process::{ChildStderr, ChildStdin, ChildStdout},
    sync::oneshot,
    time::timeout,
};

const MAX_BYTES: u64 = 256 * 1024;
const MAX_CHILDREN: usize = 8;

pub(super) enum Query {
    Version,
    Help,
    Usage,
}

impl Query {
    fn args(&self, runtime: Runtime) -> Result<&'static [&'static str], Fault> {
        match (self, runtime) {
            (Self::Version, _) => Ok(&["--version"]),
            (Self::Help, _) => Ok(&["--help"]),
            (Self::Usage, Runtime::Antigravity) => Ok(&["usage", "--json"]),
            (Self::Usage, Runtime::Codex | Runtime::Dsh) => Err(Fault::Unsupported),
        }
    }
}

fn command(probe: &Probe, args: &[&str], interactive: bool) -> Result<Command, Fault> {
    let mut cmd = super::installations::command(probe.runtime, &probe.path)?;
    if probe.runtime == Runtime::Dsh {
        cmd.env_remove("NODE_OPTIONS").env_remove("NODE_PATH");
    }
    // Do not inherit an opt-in balance request from the parent environment.
    cmd.env_remove("AI_FAIRY_GLM_API_KEY")
        .env_remove("AI_FAIRY_ZAI_API_KEY")
        .env_remove("AI_FAIRY_DSH_BALANCE")
        .env_remove("AI_FAIRY_DSH_CLIENT_VERSION")
        .args(args)
        .current_dir(probe.cwd.path())
        .stdin(if interactive {
            Stdio::piped()
        } else {
            Stdio::null()
        })
        .stdout(Stdio::piped())
        .stderr(Stdio::null());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x08000000); // CREATE_NO_WINDOW
    }
    Ok(cmd)
}

#[derive(Default)]
pub(crate) struct Processes(Mutex<Registry>);

#[derive(Default)]
struct Registry {
    stopped: bool,
    // Dedicated pools give a disabled DSH generation a permanent cancellation
    // gate, including between --version, --help and opening the SDK.
    dsh: Option<Arc<Processes>>,
    dsh_balance: Option<Arc<Processes>>,
    workers: Vec<Worker>,
}

struct Worker {
    stop: mpsc::Sender<()>,
    thread: thread::JoinHandle<()>,
}

struct Cancel(mpsc::Sender<()>);

impl Drop for Cancel {
    fn drop(&mut self) {
        let _ = self.0.send(());
    }
}

// A partial write cannot be replayed. A cancelled read, on the other hand,
// must leave the connection available for an explicit protocol interrupt.
enum Operation {
    Write,
    Read(Duration),
}

struct Lease {
    cancel: Option<Cancel>,
    done: Option<oneshot::Receiver<Result<ExitStatus, Fault>>>,
    activity: Arc<Mutex<Instant>>,
}

impl Lease {
    async fn wait(&mut self) -> Result<ExitStatus, Fault> {
        let done = self.done.as_mut().ok_or(Fault::Disconnected)?;
        let status = done.await.unwrap_or(Err(Fault::Disconnected));
        self.done = None;
        status
    }

    async fn close(&mut self) {
        self.cancel.take();
        let _ = self.wait().await;
    }

    async fn transfer<T>(
        &mut self,
        kind: Operation,
        operation: impl std::future::Future<Output = Result<T, Fault>>,
    ) -> Result<T, Fault> {
        self.cancel.as_ref().ok_or(Fault::Disconnected)?;
        let (limit, write_guard) = match kind {
            Operation::Write => (HANDSHAKE, self.cancel.take()),
            Operation::Read(limit) => (limit, None),
        };
        *self.activity.lock().unwrap() = Instant::now();
        let result = timeout(limit, operation)
            .await
            .unwrap_or(Err(Fault::Timeout));
        if let Some(guard) = write_guard {
            self.cancel = Some(guard);
        }
        if result.is_ok() {
            *self.activity.lock().unwrap() = Instant::now();
        } else {
            self.close().await;
        }
        result
    }
}

type Pipes = (
    Option<process::ChildStdin>,
    process::ChildStdout,
    Option<process::ChildStderr>,
);
type Streams = (Lease, Option<ChildStdin>, ChildStdout, Option<ChildStderr>);

async fn bounded(pipe: impl tokio::io::AsyncRead, limit: u64) -> Result<Vec<u8>, Fault> {
    let mut data = Vec::new();
    tokio::pin!(pipe);
    pipe.take(limit + 1)
        .read_to_end(&mut data)
        .await
        .map_err(|_| Fault::Disconnected)?;
    if data.len() as u64 > limit {
        return Err(Fault::Invalid);
    }
    Ok(data)
}

// Child handles come only from Command::spawn below. Never look up a PID or
// broadcast a signal to a group that could include the user's own client.
fn supervise(
    child: &mut Child,
    stop: mpsc::Receiver<()>,
    activity: &Mutex<Instant>,
    idle: Duration,
) -> Result<ExitStatus, Fault> {
    let fault = loop {
        match child.try_wait() {
            Ok(Some(status)) => return Ok(status),
            Ok(None) => {}
            Err(_) => break Fault::Failed,
        }
        let left = idle.saturating_sub(activity.lock().unwrap().elapsed());
        if left.is_zero() {
            break Fault::Timeout;
        }
        if !matches!(
            stop.recv_timeout(left.min(Duration::from_millis(100))),
            Err(mpsc::RecvTimeoutError::Timeout)
        ) {
            break Fault::Cancelled;
        }
    };
    let _ = child.kill();
    child.wait().map_err(|_| Fault::Failed)?;
    Err(fault)
}

impl Processes {
    pub(crate) fn set_dsh_enabled(&self, enabled: bool) {
        let mut registry = self.0.lock().unwrap();
        if enabled && !registry.stopped {
            registry.dsh.get_or_insert_with(Arc::default);
        } else {
            if let Some(owner) = registry.dsh.take() {
                owner.shutdown()
            }
            if let Some(owner) = registry.dsh_balance.take() {
                owner.shutdown()
            }
        }
    }

    pub(crate) fn set_dsh_balance_enabled(&self, enabled: bool) {
        let mut registry = self.0.lock().unwrap();
        if enabled && !registry.stopped && registry.dsh.is_some() {
            registry.dsh_balance.get_or_insert_with(Arc::default);
        } else if let Some(owner) = registry.dsh_balance.take() {
            owner.shutdown()
        }
    }

    pub(super) fn dsh_pool(&self, balance: bool) -> Result<Arc<Self>, Fault> {
        let registry = self.0.lock().unwrap();
        if balance {
            &registry.dsh_balance
        } else {
            &registry.dsh
        }
        .clone()
        .ok_or(Fault::Restricted)
    }

    // Registration and shutdown share a short synchronous gate. The owner
    // itself never takes it, so shutdown can safely join on the main thread.
    fn start(
        &self,
        mut cmd: Command,
        cwd: Arc<TempDir>,
        idle: Duration,
    ) -> Result<(Lease, oneshot::Receiver<Pipes>), Fault> {
        let mut registry = self.0.lock().unwrap();
        if registry.stopped {
            return Err(Fault::Cancelled);
        }
        registry.workers.retain(|w| !w.thread.is_finished());
        if registry.workers.len() >= MAX_CHILDREN {
            return Err(Fault::Busy);
        }
        let (stop, stopped) = mpsc::channel();
        let (started, pipes) = oneshot::channel();
        let (complete, done) = oneshot::channel();
        let activity = Arc::new(Mutex::new(Instant::now()));
        let clock = activity.clone();
        let worker = thread::Builder::new()
            .name("fairy-cli".into())
            .spawn(move || {
                let status = match cmd.spawn() {
                    Ok(mut child) => {
                        if let Some(out) = child.stdout.take() {
                            let _ = started.send((child.stdin.take(), out, child.stderr.take()));
                        }
                        supervise(&mut child, stopped, &clock, idle)
                    }
                    Err(e) if e.kind() == std::io::ErrorKind::NotFound => Err(Fault::Missing),
                    Err(e) if e.kind() == std::io::ErrorKind::PermissionDenied => {
                        Err(Fault::Restricted)
                    }
                    Err(_) => Err(Fault::Failed),
                };
                // Keep the private working directory alive until after wait.
                drop(cwd);
                let _ = complete.send(status);
            })
            .map_err(|_| Fault::Failed)?;
        registry.workers.push(Worker {
            stop: stop.clone(),
            thread: worker,
        });
        Ok((
            Lease {
                cancel: Some(Cancel(stop)),
                done: Some(done),
                activity,
            },
            pipes,
        ))
    }

    async fn launch(
        &self,
        cmd: Command,
        cwd: Arc<TempDir>,
        idle: Duration,
    ) -> Result<Streams, Fault> {
        let (mut lease, ready) = self.start(cmd, cwd, idle)?;
        let (input, output, diagnostic) = match timeout(HANDSHAKE, ready).await {
            Ok(Ok(pipes)) => pipes,
            Ok(Err(_)) => return Err(lease.wait().await.err().unwrap_or(Fault::Disconnected)),
            Err(_) => {
                lease.close().await;
                return Err(Fault::Timeout);
            }
        };
        let input = input
            .map(ChildStdin::from_std)
            .transpose()
            .map_err(|_| Fault::Failed)?;
        let output = ChildStdout::from_std(output).map_err(|_| Fault::Failed)?;
        let diagnostic = diagnostic
            .map(ChildStderr::from_std)
            .transpose()
            .map_err(|_| Fault::Failed)?;
        Ok((lease, input, output, diagnostic))
    }

    pub(super) async fn dsh(&self, probe: &Probe, balance: bool) -> Result<Connection, Fault> {
        if probe.runtime != Runtime::Dsh {
            return Err(Fault::Unsupported);
        }
        let mut cmd = command(
            probe,
            &["--profile", "sdk-preset", "--patch", "./ai-fairy.patch.yml"],
            true,
        )?;
        if balance {
            cmd.env("AI_FAIRY_DSH_BALANCE", "deepseek-account")
                .env("AI_FAIRY_DSH_CLIENT_VERSION", &probe.version);
        }
        self.connect(cmd, probe.cwd.clone(), IDLE).await
    }

    pub(super) async fn spawn(&self, probe: &Probe, runtime: Runtime) -> Result<Connection, Fault> {
        let args: &[&str] = match (probe.runtime, runtime) {
            (Runtime::Codex, Runtime::Codex) => &["app-server", "--listen", "stdio://"],
            (Runtime::Antigravity, Runtime::Antigravity) => &["acp"],
            _ => return Err(Fault::Unsupported),
        };
        self.connect(command(probe, args, true)?, probe.cwd.clone(), IDLE)
            .await
    }

    async fn connect(
        &self,
        cmd: Command,
        cwd: Arc<TempDir>,
        idle: Duration,
    ) -> Result<Connection, Fault> {
        let (lease, input, output, _) = self.launch(cmd, cwd, idle).await?;
        Ok(Connection {
            lease,
            input: input.ok_or(Fault::Failed)?,
            output: BufReader::new(output),
            partial: Vec::new(),
            incoming: Budget::default(),
            outgoing: Budget::default(),
        })
    }

    pub(super) async fn output(
        &self,
        probe: &Probe,
        command_kind: Query,
    ) -> Result<Vec<u8>, Fault> {
        let mut cmd = command(probe, command_kind.args(probe.runtime)?, false)?;
        if matches!(command_kind, Query::Usage) {
            // Only agy usage reports some login failures exclusively on
            // stderr. Bound that pipe separately. Never log or forward it.
            cmd.stderr(Stdio::piped());
            let data = self
                .collect_with(
                    cmd,
                    probe.cwd.clone(),
                    HANDSHAKE,
                    super::antigravity::command_failure,
                )
                .await?;
            return super::antigravity::normalize_usage(data, &probe.version);
        }
        self.collect(cmd, probe.cwd.clone(), HANDSHAKE).await
    }

    pub(super) async fn collect(
        &self,
        cmd: Command,
        cwd: Arc<TempDir>,
        limit: Duration,
    ) -> Result<Vec<u8>, Fault> {
        self.collect_with(cmd, cwd, limit, |bytes| protocol::failure(bytes).into())
            .await
    }

    async fn collect_with(
        &self,
        cmd: Command,
        cwd: Arc<TempDir>,
        limit: Duration,
        failure: fn(&[u8]) -> Fault,
    ) -> Result<Vec<u8>, Fault> {
        let (mut lease, _, output, diagnostic) = self.launch(cmd, cwd, IDLE).await?;
        let result = timeout(limit, async {
            let (bytes, diagnostic) = tokio::try_join!(bounded(output, MAX_BYTES), async {
                match diagnostic {
                    Some(pipe) => bounded(pipe, 8192).await,
                    None => Ok(Vec::new()),
                }
            })?;
            if !lease.wait().await?.success() {
                let reason = failure(&bytes);
                return Err(if reason == Fault::Failed && !diagnostic.is_empty() {
                    failure(&diagnostic)
                } else {
                    reason
                });
            }
            Ok(bytes)
        })
        .await
        .unwrap_or(Err(Fault::Timeout));
        lease.close().await;
        result
    }

    pub(crate) fn shutdown(&self) {
        let mut registry = self.0.lock().unwrap();
        registry.stopped = true;
        if let Some(owner) = registry.dsh.take() {
            owner.shutdown()
        }
        if let Some(owner) = registry.dsh_balance.take() {
            owner.shutdown()
        }
        for worker in &registry.workers {
            let _ = worker.stop.send(());
        }
        for worker in registry.workers.drain(..) {
            let _ = worker.thread.join();
        }
    }
}

impl Drop for Processes {
    fn drop(&mut self) {
        self.shutdown();
    }
}

// Independent budgets prevent one busy connection from stalling another.
// A flood terminates the offending stream instead of buffering or retrying it.
#[derive(Default)]
struct Budget {
    since: Option<Instant>,
    frames: usize,
    bytes: usize,
}

impl Budget {
    fn accept(&mut self, bytes: usize) -> Result<(), Fault> {
        let now = Instant::now();
        if self
            .since
            .is_none_or(|s| now.duration_since(s) >= Duration::from_secs(1))
        {
            self.since = Some(now);
            self.frames = 0;
            self.bytes = 0;
        }
        self.frames += 1;
        self.bytes += bytes;
        if self.frames > 256 || self.bytes > 1024 * 1024 {
            return Err(Fault::Busy);
        }
        Ok(())
    }
}

pub(super) struct Connection {
    lease: Lease,
    input: ChildStdin,
    output: BufReader<ChildStdout>,
    partial: Vec<u8>,
    incoming: Budget,
    outgoing: Budget,
}

impl Connection {
    pub(super) async fn send(&mut self, msg: Value) -> Result<(), Fault> {
        self.lease
            .transfer(Operation::Write, async {
                if !msg.is_object() {
                    return Err(Fault::Invalid);
                }
                let mut bytes = serde_json::to_vec(&msg).map_err(|_| Fault::Invalid)?;
                bytes.push(b'\n');
                if bytes.len() as u64 > MAX_BYTES {
                    return Err(Fault::Invalid);
                }
                self.outgoing.accept(bytes.len())?;
                self.input
                    .write_all(&bytes)
                    .await
                    .map_err(|_| Fault::Disconnected)?;
                self.input.flush().await.map_err(|_| Fault::Disconnected)
            })
            .await
    }

    pub(super) async fn recv(&mut self) -> Result<Value, Fault> {
        self.read(SILENCE).await
    }

    pub(super) async fn read(&mut self, limit: Duration) -> Result<Value, Fault> {
        self.lease
            .transfer(Operation::Read(limit), async {
                // Tokio appends bytes consumed before cancellation to this
                // buffer. Count that prefix against the next read's limit.
                let line = &mut self.partial;
                (&mut self.output)
                    .take((MAX_BYTES + 1).saturating_sub(line.len() as u64))
                    .read_until(b'\n', line)
                    .await
                    .map_err(|_| Fault::Disconnected)?;
                if line.is_empty() {
                    return Err(Fault::Disconnected);
                }
                if line.len() as u64 > MAX_BYTES || line.last() != Some(&b'\n') {
                    return Err(Fault::Invalid);
                }
                self.incoming.accept(line.len())?;
                let value: Value = serde_json::from_slice(line).map_err(|_| Fault::Invalid)?;
                line.clear();
                if !value.is_object() {
                    return Err(Fault::Invalid);
                }
                Ok(value)
            })
            .await
    }

    pub(super) async fn close(&mut self) {
        self.lease.close().await;
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    use std::io::{BufRead, Write};
    use tauri::async_runtime::block_on;

    const MODE: &str = "AI_FAIRY_TEST_CHILD";

    // Re-run this test binary in a private directory, never a real CLI or shell.
    // The marker lets us discard libtest's platform-dependent banner.
    #[test]
    #[ignore = "invoked by the transport tests as a child process"]
    fn cli_fixture() {
        let Ok(mode) = std::env::var(MODE) else {
            return;
        };
        let mut output = std::io::stdout().lock();
        match mode.as_str() {
            "signed-out-stderr" => {
                eprintln!("Error: Please sign in to view account usage. private@example.test");
                process::exit(1);
            }
            "failed" => {
                writeln!(output, "not authenticated").unwrap();
                output.flush().unwrap();
                process::exit(2);
            }
            "oversize" => output
                .write_all(&vec![b'x'; MAX_BYTES as usize + 1])
                .unwrap(),
            "hang" => thread::sleep(SILENCE),
            "echo" => {
                writeln!(output, "\nREADY").unwrap();
                output.flush().unwrap();
                for line in std::io::stdin().lock().lines() {
                    let line = line.unwrap();
                    match serde_json::from_str::<Value>(&line).unwrap()["method"].as_str() {
                        Some("exit") => process::exit(3),
                        Some("hang") => {
                            writeln!(output, "{line}").unwrap();
                            output.flush().unwrap();
                            thread::sleep(SILENCE);
                        }
                        Some("partial") => output.write_all(br#"{"line":"#).unwrap(),
                        Some("interrupt") => writeln!(output, "1}}\n{line}").unwrap(),
                        Some("invalid") => writeln!(output, "{{").unwrap(),
                        Some("oversize") => output
                            .write_all(&vec![b'x'; MAX_BYTES as usize + 1])
                            .unwrap(),
                        _ => writeln!(output, "{line}").unwrap(),
                    }
                    output.flush().unwrap();
                }
            }
            _ => unreachable!(),
        }
    }

    fn fixture(mode: &str) -> (Command, Arc<TempDir>) {
        let dir = Arc::new(tempfile::tempdir().unwrap());
        let mut cmd = Command::new(std::env::current_exe().unwrap());
        let (_, test) = concat!(module_path!(), "::cli_fixture")
            .split_once("::")
            .unwrap();
        cmd.args(["--ignored", "--exact", test, "--nocapture"])
            .current_dir(dir.path())
            .env(MODE, mode)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null());
        (cmd, dir)
    }

    pub(super) async fn echo(owner: &Processes) -> Connection {
        let (cmd, dir) = fixture("echo");
        let mut connection = owner.connect(cmd, dir, IDLE).await.unwrap();
        timeout(HANDSHAKE, async {
            let mut line = String::new();
            loop {
                line.clear();
                assert_ne!(connection.output.read_line(&mut line).await.unwrap(), 0);
                if line.trim() == "READY" {
                    break;
                }
            }
        })
        .await
        .unwrap();
        connection
    }

    #[test]
    fn dsh_disabling_balance_then_chat_reaps_only_their_own_children() {
        block_on(async {
            let main = Processes::default();
            assert!(matches!(main.dsh_pool(false), Err(Fault::Restricted)));
            main.set_dsh_enabled(true);
            main.set_dsh_balance_enabled(true);
            let dsh = main.dsh_pool(false).unwrap();
            let balance = main.dsh_pool(true).unwrap();
            let mut first = echo(&main).await;
            let mut second = echo(&main).await;
            let mut chat = echo(&dsh).await;
            let mut credits = echo(&balance).await;
            main.set_dsh_balance_enabled(false);
            assert!(balance.0.lock().unwrap().workers.is_empty());
            assert!(credits.recv().await.is_err());
            let text = json!({"result":"ok"});
            chat.send(text.clone()).await.unwrap();
            assert_eq!(chat.recv().await.unwrap(), text);
            main.set_dsh_enabled(false);
            assert!(dsh.0.lock().unwrap().workers.is_empty());
            assert!(chat.recv().await.is_err());
            for live in [&mut first, &mut second] {
                live.send(text.clone()).await.unwrap();
                assert_eq!(live.recv().await.unwrap(), text);
                live.close().await;
            }
            main.set_dsh_enabled(true);
            assert!(!Arc::ptr_eq(&main.dsh_pool(false).unwrap(), &dsh));
            let (cmd, dir) = fixture("hang");
            assert!(matches!(dsh.start(cmd, dir, IDLE), Err(Fault::Cancelled)));
            main.shutdown();
            main.set_dsh_enabled(true);
            assert!(main.dsh_pool(false).is_err());
        });
    }

    #[test]
    fn fixed_queries_do_not_inherit_balance_requests_or_node_hooks() {
        let cwd = Arc::new(tempfile::tempdir().unwrap());
        let probe = Probe {
            help: Default::default(),
            path: cwd.path().join("dsh.exe"),
            cwd,
            version: String::new(),
            runtime: Runtime::Dsh,
        };
        let cmd = command(&probe, &["--version"], false).unwrap();
        assert_eq!(cmd.get_current_dir(), Some(probe.cwd.path()));
        for key in [
            "AI_FAIRY_DSH_BALANCE",
            "AI_FAIRY_DSH_CLIENT_VERSION",
            "NODE_OPTIONS",
            "NODE_PATH",
        ] {
            assert!(cmd.get_envs().any(|(k, v)| k == key && v.is_none()));
        }
        assert!(matches!(
            Query::Usage.args(Runtime::Dsh),
            Err(Fault::Unsupported)
        ));
    }

    #[test]
    fn fixed_queries_reject_cross_runtime_usage() {
        for runtime in [Runtime::Codex, Runtime::Antigravity, Runtime::Dsh] {
            assert!(matches!(Query::Version.args(runtime), Ok(["--version"])));
            assert!(matches!(Query::Help.args(runtime), Ok(["--help"])));
        }
        assert!(matches!(
            Query::Usage.args(Runtime::Codex),
            Err(Fault::Unsupported)
        ));
        assert!(matches!(
            Query::Usage.args(Runtime::Antigravity),
            Ok(["usage", "--json"])
        ));
    }

    #[test]
    fn disconnect_affects_only_its_owner_and_never_replays_a_frame() {
        block_on(async {
            let processes = Processes::default();
            let mut first = echo(&processes).await;
            let mut second = echo(&processes).await;
            first.send(json!({"method":"exit"})).await.unwrap();
            let reply = json!({"text":"独立的消息\n/quit", "id":2});
            second.send(reply.clone()).await.unwrap();
            assert!(matches!(first.recv().await, Err(Fault::Disconnected)));
            assert!(matches!(
                first.send(json!({})).await,
                Err(Fault::Disconnected)
            ));
            assert_eq!(second.recv().await.unwrap(), reply);
            first.close().await;
            second.close().await;
            second.close().await;
        });
    }

    #[test]
    fn interrupted_read_keeps_the_partial_frame_and_allows_protocol_cancel() {
        block_on(async {
            let processes = Processes::default();
            let mut conn = echo(&processes).await;
            conn.send(json!({"method":"partial"})).await.unwrap();
            timeout(HANDSHAKE, async {
                while conn.partial.is_empty() {
                    assert!(timeout(Duration::from_millis(20), conn.recv())
                        .await
                        .is_err());
                }
            })
            .await
            .unwrap();
            let interrupt = json!({"method":"interrupt"});
            conn.send(interrupt.clone()).await.unwrap();
            assert_eq!(conn.recv().await.unwrap(), json!({"line":1}));
            assert_eq!(conn.recv().await.unwrap(), interrupt);
            conn.close().await;
        });
    }

    #[test]
    fn dropping_a_cancelled_reader_or_timing_out_reaps_the_child() {
        block_on(async {
            let processes = Processes::default();
            let mut cancelled = echo(&processes).await;
            let hang = json!({"method":"hang"});
            cancelled.send(hang.clone()).await.unwrap();
            assert_eq!(cancelled.recv().await.unwrap(), hang);
            let short = Duration::from_millis(25);
            assert!(timeout(short, cancelled.recv()).await.is_err());
            let done = cancelled.lease.done.take().unwrap();
            drop(cancelled);
            assert!(matches!(
                timeout(HANDSHAKE, done).await,
                Ok(Ok(Err(Fault::Cancelled)))
            ));

            let mut stalled = echo(&processes).await;
            assert!(matches!(stalled.read(short).await, Err(Fault::Timeout)));
            assert!(stalled.lease.done.is_none());
            assert!(matches!(stalled.recv().await, Err(Fault::Disconnected)));
        });
    }

    #[test]
    fn malformed_and_unterminated_oversized_lines_fail_closed() {
        block_on(async {
            let processes = Processes::default();
            for method in ["invalid", "oversize"] {
                let mut connection = echo(&processes).await;
                connection.send(json!({"method":method})).await.unwrap();
                assert!(matches!(connection.recv().await, Err(Fault::Invalid)));
                assert!(connection.lease.done.is_none());
            }
            let mut connection = echo(&processes).await;
            let large = json!({"text":"x".repeat(MAX_BYTES as usize)});
            assert!(matches!(connection.send(large).await, Err(Fault::Invalid)));
        });
    }

    #[test]
    fn query_errors_and_output_bounds_are_checked_before_returning() {
        block_on(async {
            let processes = Processes::default();
            let (mut cmd, dir) = fixture("signed-out-stderr");
            cmd.stderr(Stdio::piped());
            assert_eq!(
                processes
                    .collect_with(
                        cmd,
                        dir,
                        HANDSHAKE,
                        crate::adapters::antigravity::command_failure
                    )
                    .await,
                Err(Fault::SignedOut)
            );
            let (cmd, dir) = fixture("failed");
            assert!(matches!(
                processes.collect(cmd, dir, HANDSHAKE).await,
                Err(Fault::SignedOut)
            ));
            let (cmd, dir) = fixture("oversize");
            assert!(matches!(
                processes.collect(cmd, dir, HANDSHAKE).await,
                Err(Fault::Invalid)
            ));
            let (cmd, dir) = fixture("hang");
            let path = dir.path().to_owned();
            assert!(matches!(
                processes.collect(cmd, dir, Duration::from_millis(30)).await,
                Err(Fault::Timeout)
            ));
            assert!(!path.exists());
        });
    }

    #[test]
    fn idle_drop_and_shutdown_wait_even_without_an_async_reader() {
        block_on(async {
            let processes = Processes::default();
            let (cmd, dir) = fixture("hang");
            let mut idle = processes
                .connect(cmd, dir, Duration::from_millis(50))
                .await
                .unwrap();
            assert!(matches!(
                timeout(HANDSHAKE, idle.lease.wait()).await,
                Ok(Err(Fault::Timeout))
            ));

            let (cmd, dir) = fixture("hang");
            let path = dir.path().to_owned();
            let active = processes.connect(cmd, dir, IDLE).await.unwrap();
            assert!(path.exists());
            let (cmd, dir) = fixture("hang");
            let cancelled = dir.path().to_owned();
            drop(processes.start(cmd, dir, IDLE).unwrap());
            processes.shutdown();
            assert!(!path.exists() && !cancelled.exists());
            drop(active);
            let (cmd, dir) = fixture("hang");
            assert!(matches!(
                processes.start(cmd, dir, IDLE),
                Err(Fault::Cancelled)
            ));
            processes.shutdown();
        });
    }

    #[test]
    fn message_and_byte_limits_are_separate_and_reset_per_window() {
        let mut receive = Budget::default();
        let mut send = Budget::default();
        for _ in 0..256 {
            receive.accept(10).unwrap();
        }
        assert!(matches!(receive.accept(10), Err(Fault::Busy)));
        send.accept(1024 * 1024).unwrap();
        assert!(matches!(send.accept(1), Err(Fault::Busy)));
        receive.since = Some(Instant::now() - Duration::from_secs(2));
        receive.accept(10).unwrap();
    }
}

#[cfg(test)]
#[path = "transport_replay.rs"]
mod replay;
