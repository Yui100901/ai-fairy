//! Opt-in work status. Accept empty markers in a private per-subscription
//! directory. Never open a marker, an agent log, or a workspace.
use crate::core::Profiles;
pub(crate) use ai_fairy::session::work::Signal;
use ai_fairy::session::{
    work::{Kind, Observed, Stages},
    Runtime, Sessions, Target,
};
use std::{
    collections::HashMap,
    fs,
    path::Path,
    sync::{Arc, Mutex},
};
use tauri::{Manager, State, WebviewWindow};

type Result<T> = std::result::Result<T, &'static str>;

fn now() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as u64
}

fn parse(name: &str, runtime: Runtime) -> Option<Signal> {
    // A slot is an opaque number allocated by the sender, never a thread id.
    let mut fields = name.strip_suffix(".fairy")?.split('.');
    let slot = fields.next()?;
    let stamp = fields.next()?;
    let code = fields.next()?;
    if fields.next().is_some()
        || slot.starts_with('0')
        || slot.len() > 4
        || stamp.len() != 13
        || !slot
            .bytes()
            .chain(stamp.bytes())
            .all(|c| c.is_ascii_digit())
    {
        return None;
    }
    let task = slot.parse().ok()?;
    let at = stamp.parse().ok()?;
    let kind = match (runtime, code) {
        (Runtime::Codex, "c-submit") | (Runtime::Antigravity, "a-invoke") => Kind::Begin,
        (Runtime::Codex, "c-active") | (Runtime::Antigravity, "a-tool") => Kind::Busy,
        (Runtime::Codex, "c-wait") => Kind::Waiting,
        (Runtime::Codex, "c-error") => Kind::Failed,
        // Idle and Stop are not evidence of success.
        (Runtime::Codex, "c-idle") | (Runtime::Antigravity, "a-stop") => Kind::End,
        (_, "thinking") => Kind::Thinking,
        (_, "busy") => Kind::Busy,
        (_, "testing") => Kind::Testing,
        (_, "compacting") => Kind::Compacting,
        (_, "workspace") => Kind::Workspace,
        (_, "assisting") => Kind::Assisting,
        (_, "waiting") => Kind::Waiting,
        (_, "done") => Kind::Done,
        (_, "failed") => Kind::Failed,
        _ => return None,
    };
    Some(Signal { task, at, kind })
}

struct Inbox {
    stages: Mutex<Stages>,
    target: Target,
    dir: tempfile::TempDir,
    active: Option<fs::File>,
}

impl Inbox {
    fn new(target: Target) -> Result<(String, Self)> {
        let mut builder = tempfile::Builder::new();
        builder.prefix("ai-fairy-work-").rand_bytes(22);
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            builder.permissions(fs::Permissions::from_mode(0o700));
        }
        let dir = builder.tempdir().map_err(|_| "unavailable")?;
        let code = dir
            .path()
            .file_name()
            .and_then(|v| v.to_str())
            .and_then(|v| v.strip_prefix("ai-fairy-work-"))
            .ok_or("unavailable")?
            .to_owned();
        let active = fs::File::create_new(dir.path().join(".active")).map_err(|_| "unavailable")?;
        Ok((
            code,
            Self {
                stages: Mutex::new(Stages::new(now())),
                target,
                dir,
                active: Some(active),
            },
        ))
    }

    fn take(&self) -> Result<Vec<Signal>> {
        // Only refresh the file we created. A crashed or suspended client must
        // not let the hook keep filling an abandoned directory indefinitely.
        let active = self.active.as_ref().ok_or("closed")?;
        let last = active
            .metadata()
            .and_then(|m| m.modified())
            .map_err(|_| "closed")?;
        if !last.elapsed().is_ok_and(|age| age.as_secs() < 20) {
            active
                .set_modified(std::time::SystemTime::now())
                .map_err(|_| "closed")?;
        }
        drain(
            self.dir.path(),
            self.target.runtime.ok_or("restricted")?,
            false,
        )
    }
}

fn drain(dir: &Path, runtime: Runtime, closing: bool) -> Result<Vec<Signal>> {
    let own = fs::symlink_metadata(dir).map_err(|_| "closed")?;
    if !own.is_dir() || own.is_symlink() {
        return Err("closed");
    }
    // Foreign entries can keep the directory alive after close. Revoke its
    // code first, without removing anything outside our zero-byte markers.
    let active = dir.join(".active");
    if fs::symlink_metadata(&active).is_ok_and(|info| info.is_file() && info.len() == 0) {
        if closing {
            let _ = fs::remove_file(active);
        }
    } else if !closing {
        return Err("closed");
    }
    let mut batch = Vec::new();
    for item in fs::read_dir(dir).map_err(|_| "closed")?.flatten() {
        let Some(signal) = item.file_name().to_str().and_then(|s| parse(s, runtime)) else {
            continue;
        };
        let Ok(info) = fs::symlink_metadata(item.path()) else {
            continue;
        };
        if info.is_file() && info.len() == 0 && fs::remove_file(item.path()).is_ok() && !closing {
            batch.push(signal);
            if batch.len() == 64 {
                break;
            }
        }
    }
    Ok(batch)
}

// Never recursively delete foreign entries placed in a live directory.
impl Drop for Inbox {
    fn drop(&mut self) {
        drop(self.active.take());
        self.dir.disable_cleanup(true);
        if let Some(runtime) = self.target.runtime {
            let _ = drain(self.dir.path(), runtime, true);
        }
        let _ = fs::remove_dir(self.dir.path());
    }
}

/// A single receiver, owned by this release's native grant. The bridge
/// code is only ever shown to its settings window.
#[cfg(any(test, feature = "solo-host"))]
#[allow(dead_code)]
pub(crate) struct SoloWork {
    pub(crate) code: String,
    pub(crate) runtime: Runtime,
    pub(crate) generation: u64,
    inbox: Inbox,
}
#[cfg(any(test, feature = "solo-host"))]
#[allow(dead_code)]
impl SoloWork {
    pub(crate) fn new(pet_id: &str, runtime: Runtime, generation: u64) -> Result<Self> {
        let (code, inbox) = Inbox::new(Target {
            pet_id: pet_id.to_owned(),
            runtime: Some(runtime),
            generation,
            account_ref: None,
            session_id: None,
            direct: None,
        })?;
        Ok(Self {
            code,
            inbox,
            runtime,
            generation,
        })
    }
    pub(crate) fn read(&self) -> Result<Vec<Signal>> {
        self.inbox.take()
    }
}

#[derive(Default)]
pub(crate) struct Work(Mutex<HashMap<String, Arc<Inbox>>>);

impl Work {
    pub(crate) fn shutdown(&self) {
        if let Ok(mut links) = self.0.lock() {
            links.clear()
        }
    }
}

fn main_only(window: &WebviewWindow) -> Result<()> {
    if window.label() == "main" {
        Ok(())
    } else {
        Err("restricted")
    }
}

#[tauri::command]
pub(crate) fn open_work(
    window: WebviewWindow,
    work: State<'_, Work>,
    pet_id: String,
    runtime: Runtime,
    generation: u64,
) -> Result<String> {
    main_only(&window)?;
    let target = Target {
        session_id: None,
        direct: None,
        pet_id,
        runtime: Some(runtime),
        generation,
        account_ref: None,
    };
    if !window.state::<Profiles>().matches_target(&target) {
        return Err("stale");
    }
    let mut links = work.0.lock().map_err(|_| "closed")?;
    if links.len() >= 8 {
        return Err("busy");
    }
    let (code, inbox) = Inbox::new(target)?;
    links.insert(code.clone(), Arc::new(inbox));
    Ok(code)
}

#[tauri::command]
pub(crate) fn poll_work(
    window: WebviewWindow,
    work: State<'_, Work>,
    code: String,
) -> Result<Vec<Observed>> {
    main_only(&window)?;
    let inbox = work
        .0
        .lock()
        .map_err(|_| "closed")?
        .get(&code)
        .cloned()
        .ok_or("closed")?;
    let profiles = window.state::<Profiles>();
    if !profiles.matches_target(&inbox.target) {
        work.0.lock().map_err(|_| "closed")?.remove(&code);
        return Err("stale");
    }
    let batch = inbox.take()?;
    if !profiles.matches_target(&inbox.target)
        || !work
            .0
            .lock()
            .map_err(|_| "closed")?
            .get(&code)
            .is_some_and(|current| Arc::ptr_eq(current, &inbox))
    {
        return Err("stale");
    }
    let mut stages = inbox.stages.lock().map_err(|_| "closed")?;
    Ok(stages.observe(batch, now()))
}

/// Validate main-window observations against a native poll or session lease
/// and replace the transport proof before it reaches the psychology engine.
pub(crate) fn claim_phase(
    window: &WebviewWindow,
    id: &str,
    kind: &str,
    proof: &str,
) -> std::result::Result<(String, bool), String> {
    main_only(window)?;
    let profiles = window.state::<Profiles>();
    let sessions = window.state::<Sessions>();
    if kind.starts_with("chat.") {
        if let Some((target, event_id)) = sessions.claim_chat_phase(id, kind, proof) {
            if profiles.matches_chat_target(&target) {
                return Ok((event_id, false));
            }
        }
    } else if kind.starts_with("work.") {
        let service = window.state::<Work>();
        let links = service.0.lock().map_err(|_| "closed")?;
        for inbox in links.values().filter(|i| i.target.pet_id == id) {
            let Some(pose) = inbox
                .stages
                .lock()
                .map_err(|_| "closed")?
                .claim(kind, proof, now())
            else {
                continue;
            };
            if profiles.matches_target(&inbox.target) {
                return Ok((proof.into(), pose && !sessions.busy(id)));
            }
        }
    }
    Err("工作或聊天阶段已失效".into())
}

#[tauri::command]
pub(crate) fn close_work(window: WebviewWindow, work: State<'_, Work>, code: String) -> Result<()> {
    main_only(&window)?;
    work.0.lock().map_err(|_| "closed")?.remove(&code);
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn target() -> Target {
        Target {
            session_id: None,
            direct: None,
            pet_id: "codex".into(),
            runtime: Some(Runtime::Codex),
            generation: 1,
            account_ref: None,
        }
    }

    #[test]
    fn standalone_node_hook_writes_a_status_marker_and_returns_no_decision() {
        // Node 24 is the project's test runner. This does not run any AI client.
        let (code, inbox) = Inbox::new(target()).unwrap();
        let script = Path::new(env!("CARGO_MANIFEST_DIR")).join("../scripts/work-signal.mts");
        let output = std::process::Command::new("node")
            .arg(script)
            .args([code.as_str(), "12", "codex:UserPromptSubmit"])
            .output()
            .unwrap();
        assert!(output.status.success());
        assert_eq!(output.stdout, b"{}\n");
        let items = inbox.take().unwrap();
        assert_eq!(items.len(), 1);
        assert_eq!(items[0].task, 12);
        assert_eq!(items[0].kind, Kind::Begin);
    }

    #[test]
    fn accepts_only_empty_markers_with_numeric_slots_and_bound_event_codes() {
        let (code, inbox) = Inbox::new(target()).unwrap();
        assert_eq!(code.len(), 22);
        assert!(code.bytes().all(|c| c.is_ascii_alphanumeric()));
        let dir = inbox.dir.path();
        for name in [
            "1.1800000000000.c-wait.fairy",
            "2.1800000000001.done.fairy",
            "name.1800000000000.failed.fairy",
            "3.1800000000000.a-tool.fairy",
            "4.1800000000000.busy.extra.fairy",
            "0.1800000000000.busy.fairy",
            "5.1800000000000.unknown.fairy",
            "6.1800000000000x.busy.fairy",
        ] {
            fs::write(dir.join(name), []).unwrap();
        }
        fs::write(dir.join("9.1800000000000.busy.fairy"), b"ignored").unwrap();
        let mut records = inbox.take().unwrap();
        records.sort_by_key(|s| s.task);
        assert_eq!(
            records,
            vec![
                Signal {
                    task: 1,
                    at: 1800000000000,
                    kind: Kind::Waiting
                },
                Signal {
                    task: 2,
                    at: 1800000000001,
                    kind: Kind::Done
                }
            ]
        );
        assert!(inbox.take().unwrap().is_empty());
        assert_eq!(fs::read_dir(dir).unwrap().count(), 8); // seven rejected entries and .active
        for entry in fs::read_dir(dir).unwrap() {
            fs::remove_file(entry.unwrap().path()).unwrap()
        }
    }

    #[test]
    fn abandoned_inbox_expires_and_only_an_active_poll_can_renew_it() {
        let (code, inbox) = Inbox::new(target()).unwrap();
        inbox
            .active
            .as_ref()
            .unwrap()
            .set_modified(
                std::time::SystemTime::UNIX_EPOCH + std::time::Duration::from_secs(1_600_000_000),
            )
            .unwrap();
        let send = || {
            let script = Path::new(env!("CARGO_MANIFEST_DIR")).join("../scripts/work-signal.mts");
            let output = std::process::Command::new("node")
                .arg(script)
                .args([code.as_str(), "42", "waiting"])
                .output()
                .unwrap();
            assert!(output.status.success());
            assert_eq!(output.stdout, b"{}\n");
        };
        send();
        assert!(inbox.take().unwrap().is_empty());
        send();
        assert_eq!(inbox.take().unwrap()[0].kind, Kind::Waiting);
    }

    #[test]
    fn close_revokes_the_code_even_if_a_foreign_file_keeps_the_directory_alive() {
        let (code, inbox) = Inbox::new(target()).unwrap();
        let dir = inbox.dir.path().to_owned();
        let foreign = dir.join("foreign");
        fs::write(&foreign, b"ignored").unwrap();
        drop(inbox);
        assert!(!dir.join(".active").exists());
        let script = Path::new(env!("CARGO_MANIFEST_DIR")).join("../scripts/work-signal.mts");
        let output = std::process::Command::new("node")
            .arg(script)
            .args([code.as_str(), "12", "busy"])
            .output()
            .unwrap();
        assert!(output.status.success());
        assert_eq!(fs::read_dir(&dir).unwrap().count(), 1);
        fs::remove_file(foreign).unwrap();
        fs::remove_dir(dir).unwrap();
    }

    #[test]
    fn missing_activity_marker_rejects_polling() {
        let (_, inbox) = Inbox::new(target()).unwrap();
        fs::remove_file(inbox.dir.path().join(".active")).unwrap();
        assert_eq!(inbox.take(), Err("closed"));
    }

    #[test]
    fn closing_discards_queued_markers_and_reopening_uses_a_different_inbox() {
        let (first, inbox) = Inbox::new(target()).unwrap();
        let path = inbox.dir.path().to_owned();
        for id in 1..=128 {
            fs::write(path.join(format!("{id}.1800000000000.failed.fairy")), []).unwrap();
        }
        drop(inbox);
        assert!(!path.exists());
        let (second, new) = Inbox::new(target()).unwrap();
        assert_ne!(first, second);
        assert!(new.take().unwrap().is_empty());
    }

    #[test]
    fn invocation_is_a_start_and_stop_is_not_assumed_to_be_success() {
        for (name, kind) in [
            ("a-invoke", Kind::Begin),
            ("a-tool", Kind::Busy),
            ("a-stop", Kind::End),
        ] {
            let file = format!("17.1800000000123.{name}.fairy");
            assert_eq!(parse(&file, Runtime::Antigravity).unwrap().kind, kind);
            assert!(parse(&file, Runtime::Codex).is_none());
        }
    }

    #[test]
    fn details_require_explicit_codes() {
        for (name, kind) in [
            ("testing", Kind::Testing),
            ("compacting", Kind::Compacting),
            ("workspace", Kind::Workspace),
            ("assisting", Kind::Assisting),
        ] {
            let file = format!("17.1800000000123.{name}.fairy");
            assert_eq!(parse(&file, Runtime::Codex).unwrap().kind, kind);
        }
        assert!(parse("17.1800000000123.shell.fairy", Runtime::Codex).is_none());
    }
}
