//! Opt-in work status. Accept empty markers in a private per-subscription
//! directory. Never open a marker, an agent log, or a workspace.
mod registry;
mod source;
use crate::core::Profiles;
use ai_fairy::session::work::Signal;
use ai_fairy::session::{
    work::{Kind, Update},
    Runtime, Sessions, Target,
};
pub(crate) use registry::Work;
use source::Source;
use std::{fs, sync::Arc};
use tauri::{ipc::Channel, Manager, State, WebviewWindow};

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
                target,
                dir,
                active: Some(active),
            },
        ))
    }

    fn active_file(&self) -> Result<&fs::File> {
        let dir = self.dir.path();
        if !fs::symlink_metadata(dir).is_ok_and(|m| m.is_dir() && !m.is_symlink()) {
            return Err("closed");
        }
        let path = dir.join(".active");
        if !fs::symlink_metadata(&path).is_ok_and(|m| m.is_file() && m.len() == 0) {
            return Err("closed");
        }
        let active = self.active.as_ref().ok_or("closed")?;
        let held = active
            .try_clone()
            .and_then(same_file::Handle::from_file)
            .map_err(|_| "closed")?;
        let live = same_file::Handle::from_path(path).map_err(|_| "closed")?;
        if held != live {
            return Err("closed");
        }
        Ok(active)
    }

    fn renew(&self) -> Result<()> {
        self.active_file()?
            .set_modified(std::time::SystemTime::now())
            .map_err(|_| "closed")
    }

    fn marker(&self, item: fs::DirEntry) -> Option<Signal> {
        let signal = parse(item.file_name().to_str()?, self.target.runtime?)?;
        let info = fs::symlink_metadata(item.path()).ok()?;
        (info.is_file() && info.len() == 0 && fs::remove_file(item.path()).is_ok())
            .then_some(signal)
    }

    // Limit both accepted events and visited entries. Keep a single cursor
    // across turns, so a directory full of unrelated files cannot starve work.
    fn scan(&self, cursor: &mut Option<fs::ReadDir>) -> Result<Vec<Signal>> {
        self.active_file()?;
        if cursor.is_none() {
            *cursor = Some(fs::read_dir(self.dir.path()).map_err(|_| "closed")?);
        }
        let mut batch = Vec::new();
        for _ in 0..256 {
            let Some(item) = cursor.as_mut().unwrap().next() else {
                *cursor = None;
                break;
            };
            if let Some(signal) = item.ok().and_then(|item| self.marker(item)) {
                batch.push(signal);
                if batch.len() == 64 {
                    break;
                }
            }
        }
        Ok(batch)
    }

    #[cfg(test)]
    fn take(&self) -> Result<Vec<Signal>> {
        self.scan(&mut None)
    }
}

// Never recursively delete foreign entries placed in a live directory.
impl Drop for Inbox {
    fn drop(&mut self) {
        self.dir.disable_cleanup(true);
        let owned = self.active_file().is_ok();
        drop(self.active.take());
        if owned {
            let _ = fs::remove_file(self.dir.path().join(".active"));
            if let Ok(entries) = fs::read_dir(self.dir.path()) {
                for item in entries.flatten() {
                    self.marker(item);
                }
            }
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
    source: Source,
}
#[cfg(any(test, feature = "solo-host"))]
#[allow(dead_code)]
impl SoloWork {
    pub(crate) fn new(pet_id: &str, runtime: Runtime, generation: u64) -> Result<Self> {
        let source = Source::new(
            Target {
                pet_id: pet_id.to_owned(),
                runtime: Some(runtime),
                generation,
                account_ref: None,
                session_id: None,
                direct: None,
            },
            Arc::new(|| true),
        )?;
        Ok(Self {
            code: source.code.clone(),
            source,
            runtime,
            generation,
        })
    }

    pub(crate) fn watch(&self, consumer: String, stream: Channel<Update>) -> Result<()> {
        self.source.watch("solo", consumer, stream, || true)
    }

    pub(crate) fn unwatch(&self, consumer: &str) {
        self.source.unwatch("solo", Some(consumer))
    }

    pub(crate) fn retire_view(&self) {
        self.source.discard_views();
    }

    pub(crate) fn invalidate(&self) {
        self.source.invalidate();
    }

    pub(crate) fn live(&self) -> bool {
        self.source.live()
    }

    pub(crate) fn close(&self) {
        self.source.close();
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
pub(crate) async fn open_work(
    window: WebviewWindow,
    pet_id: String,
    runtime: Runtime,
    generation: u64,
) -> Result<registry::Opened> {
    main_only(&window)?;
    let target = Target {
        session_id: None,
        direct: None,
        pet_id,
        runtime: Some(runtime),
        generation,
        account_ref: None,
    };
    let binding = target.clone();
    let app = window.app_handle().clone();
    let page = window.state::<Work>().page()?;
    let current = Arc::new(move || {
        app.state::<Work>().page() == Ok(page) && app.state::<Profiles>().matches_target(&binding)
    });
    tauri::async_runtime::spawn_blocking(move || {
        window.state::<Work>().open_at(page, target, current)
    })
    .await
    .map_err(|_| "closed")?
}

#[tauri::command]
pub(crate) fn watch_work(
    window: WebviewWindow,
    work: State<'_, Work>,
    lease: String,
    consumer: String,
    stream: Channel<Update>,
) -> Result<()> {
    main_only(&window)?;
    let owner = work.get(&lease)?;
    if !window
        .state::<Profiles>()
        .matches_target(&owner.source.target)
    {
        return Err("stale");
    }
    owner
        .source
        .watch(&lease, consumer, stream, || owner.valid())
}

#[tauri::command]
pub(crate) fn unwatch_work(
    window: WebviewWindow,
    work: State<'_, Work>,
    lease: String,
    consumer: String,
) -> Result<()> {
    main_only(&window)?;
    if let Ok(owner) = work.get(&lease) {
        owner.source.unwatch(&lease, Some(&consumer));
    }
    Ok(())
}

/// Validate main-window observations against a native source or session lease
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
        for owner in service.sources(id) {
            if !owner.valid() || !profiles.matches_target(&owner.source.target) {
                continue;
            }
            if let Some(pose) = owner.source.claim(kind, proof) {
                if owner.valid() {
                    return Ok((proof.into(), pose && !sessions.busy(id)));
                }
            }
        }
    }
    Err("工作或聊天阶段已失效".into())
}

#[tauri::command]
pub(crate) async fn close_work(window: WebviewWindow, lease: String) -> Result<()> {
    main_only(&window)?;
    tauri::async_runtime::spawn_blocking(move || window.state::<Work>().close(&lease))
        .await
        .map_err(|_| "closed")?
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::Path;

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
    fn abandoned_inbox_expires_and_independent_renewal_reopens_delivery() {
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
        inbox.renew().unwrap();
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
