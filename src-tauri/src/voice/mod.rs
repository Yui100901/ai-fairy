//! One main-window recording at a time. The optional model is installed
//! independently of the app and only loaded inside a disposable worker.
mod engine;
mod package;
#[cfg(target_os = "linux")]
mod permission;
mod storage;
mod visibility;
pub(crate) use visibility::observe_window;
mod worker;
pub(crate) use worker::run_if_requested;

use crate::core::Profiles;
use ai_fairy::session::{Fault, Request, Sessions, Target};
use serde::Serialize;
use std::{
    path::PathBuf,
    sync::Mutex,
    time::{Duration, Instant},
};
use tauri::{
    ipc::{InvokeBody, Request as IpcRequest},
    Manager, State, WebviewWindow,
};
use tokio::sync::oneshot;

type Result<T> = std::result::Result<T, &'static str>;

fn reason(fault: Fault) -> &'static str {
    match fault {
        Fault::Network => "network",
        Fault::Missing => "notInstalled",
        Fault::Unsupported => "unsupported",
        Fault::Invalid => "invalid",
        Fault::Timeout => "timeout",
        Fault::Cancelled => "cancelled",
        Fault::Stale => "stale",
        Fault::Busy => "busy",
        _ => "failed",
    }
}

// Address and offline draft recordings have no sending authority. A real
// conversation uses exactly the same binding checks as keyboard input.
fn matches_recording(window: &WebviewWindow, target: &Target) -> bool {
    let profiles = window.state::<Profiles>();
    if target.recording_only() {
        target.direct.is_none() && profiles.matches_target(target)
    } else {
        window.state::<Sessions>().accepts_recording(target) && profiles.matches_chat_target(target)
    }
}

fn main_only(window: &WebviewWindow) -> Result<()> {
    if window.label() != "main" {
        Err("unsupported")
    } else {
        Ok(())
    }
}

struct Recording {
    request: Request,
    reserved: Instant,
    armed: bool,
    #[cfg(target_os = "linux")]
    access: permission::Access,
}

struct Job {
    owner: Option<Request>, // None is the component installer, never an audio job.
    cancel: Option<oneshot::Sender<()>>,
}

#[derive(Default)]
struct Registry {
    recording: Option<Recording>,
    job: Option<Job>,
    closed: bool,
    #[cfg(target_os = "linux")]
    session_signals: Vec<gtk::gio::SignalSubscription>,
}

impl Registry {
    fn idle(&mut self) -> Result<()> {
        // A WebView that was destroyed between permission and cancellation
        // cannot keep the reservation forever. Actual PCM is limited to 60 s.
        if self
            .recording
            .as_ref()
            .is_some_and(|r| r.reserved.elapsed() > Duration::from_secs(120))
        {
            self.recording = None;
        }
        if self.closed {
            Err("cancelled")
        } else if self.recording.is_some() || self.job.is_some() {
            Err("busy")
        } else {
            Ok(())
        }
    }
    fn reserve(&mut self, request: Request) -> Result<()> {
        self.idle()?;
        let id = &request.request_id;
        if id.is_empty()
            || id.len() > 64
            || !id
                .bytes()
                .all(|c| c.is_ascii_alphanumeric() || c == b'-' || c == b'_')
        {
            return Err("invalid");
        }
        self.recording = Some(Recording {
            request,
            reserved: Instant::now(),
            armed: false,
            #[cfg(target_os = "linux")]
            access: permission::Access::Pending,
        });
        Ok(())
    }
    // A platform permission dialog can take focus during getUserMedia.
    // Only a live, still-owned grant may switch into recording.
    fn arm(&mut self, request: &Request, focused: bool) -> Result<()> {
        let Some(record) = self
            .recording
            .as_mut()
            .filter(|r| &r.request == request && !r.armed)
        else {
            return Err("stale");
        };
        if !focused || record.reserved.elapsed() >= Duration::from_secs(30) {
            self.recording = None;
            return Err(if focused { "timeout" } else { "cancelled" });
        }
        record.armed = true;
        Ok(())
    }
    fn interrupt(&mut self, include_prompt: bool) -> Option<String> {
        let owner = self
            .recording
            .as_ref()
            .filter(|r| {
                #[cfg(target_os = "linux")]
                if r.approved() {
                    return true;
                }
                include_prompt || r.armed
            })
            .map(|r| &r.request)
            .or_else(|| {
                self.job
                    .as_ref()
                    .filter(|job| job.cancel.is_some())?
                    .owner
                    .as_ref()
            })?
            .clone();
        self.stop(Some(&owner));
        Some(owner.request_id)
    }
    fn start(&mut self, id: Option<&str>) -> Result<(Option<Request>, oneshot::Receiver<()>)> {
        let owner = if let Some(id) = id {
            if !self
                .recording
                .as_ref()
                .is_some_and(|r| r.armed && r.request.request_id == id)
            {
                return Err("stale");
            }
            let record = self.recording.take().ok_or("stale")?;
            if record.reserved.elapsed() > Duration::from_secs(120) {
                return Err("timeout");
            }
            Some(record.request)
        } else {
            None
        };
        self.idle()?;
        let (tx, rx) = oneshot::channel();
        self.job = Some(Job {
            owner: owner.clone(),
            cancel: Some(tx),
        });
        Ok((owner, rx))
    }
    fn stop(&mut self, request: Option<&Request>) {
        if request.is_some() && self.recording.as_ref().map(|r| &r.request) == request {
            self.recording = None;
        }
        if let Some(job) = self.job.as_mut().filter(|j| j.owner.as_ref() == request) {
            if let Some(cancel) = job.cancel.take() {
                let _ = cancel.send(());
            }
        }
    }
}

pub(crate) struct Voice {
    root: PathBuf,
    state: Mutex<Registry>,
}

impl Voice {
    pub(crate) fn new(root: PathBuf) -> Self {
        let _ = storage::recover(&root);
        Self {
            root,
            state: Mutex::default(),
        }
    }
    fn lock(&self) -> std::sync::MutexGuard<'_, Registry> {
        self.state.lock().unwrap_or_else(|e| e.into_inner())
    }
    pub(crate) fn recording(&self) -> bool {
        let state = self.lock();
        state.recording.is_some() || state.job.as_ref().is_some_and(|j| j.owner.is_some())
    }
    pub(crate) fn detach(&self, pet: &str) {
        let mut state = self.lock();
        let owner = state
            .recording
            .as_ref()
            .map(|r| &r.request)
            .or_else(|| state.job.as_ref()?.owner.as_ref())
            .filter(|r| r.target.pet_id == pet)
            .cloned();
        if let Some(owner) = owner {
            state.stop(Some(&owner));
        }
    }
    pub(crate) fn shutdown(&self) {
        let mut state = self.lock();
        state.closed = true;
        #[cfg(target_os = "linux")]
        state.session_signals.clear();
        state.recording = None;
        if let Some(cancel) = state.job.as_mut().and_then(|j| j.cancel.take()) {
            let _ = cancel.send(());
        }
    }
}

// A cancelled job still owns the engine until the child has been reaped.
// Never switch model directories under a running recognizer.
struct Finish<'a>(&'a Voice);
impl Drop for Finish<'_> {
    fn drop(&mut self) {
        self.0.lock().job = None
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Status {
    catalog: Option<package::Info>,
    installed: bool,
    valid: bool,
}

#[tauri::command]
pub(crate) async fn voice_status(window: WebviewWindow, voice: State<'_, Voice>) -> Result<Status> {
    main_only(&window)?;
    let live = storage::active(&voice.root);
    let installed = live.is_dir();
    let valid = installed
        && tauri::async_runtime::spawn_blocking(move || package::verify(&live).is_ok())
            .await
            .unwrap_or(false);
    Ok(Status {
        catalog: package::info(),
        installed,
        valid,
    })
}

#[tauri::command]
pub(crate) async fn install_voice(window: WebviewWindow, voice: State<'_, Voice>) -> Result<()> {
    main_only(&window)?;
    let (_, cancel) = voice.lock().start(None)?;
    let _finish = Finish(&voice);
    storage::install(&voice.root, cancel).await.map_err(reason)
}

#[tauri::command]
pub(crate) fn cancel_voice_install(window: WebviewWindow, voice: State<'_, Voice>) -> Result<()> {
    main_only(&window)?;
    voice.lock().stop(None);
    Ok(())
}

#[tauri::command]
pub(crate) async fn remove_voice(window: WebviewWindow, voice: State<'_, Voice>) -> Result<()> {
    main_only(&window)?;
    let mut state = voice.lock();
    state.idle()?;
    storage::uninstall(&voice.root).map_err(reason)
}

#[tauri::command]
pub(crate) async fn begin_voice(
    window: WebviewWindow,
    voice: State<'_, Voice>,
    request: ai_fairy::session::Request,
    after_consent: bool,
) -> Result<bool> {
    main_only(&window)?;
    if package::info().is_none() {
        return Err("unsupported");
    }
    if !matches_recording(&window, &request.target) {
        return Err("stale");
    }
    #[cfg(target_os = "linux")]
    {
        permission::check_window(&window)?;
        if after_consent {
            permission::hold(&mut voice.lock(), &request)?;
            return Ok(false);
        }
    }
    #[cfg(not(target_os = "linux"))]
    if after_consent {
        return Err("stale");
    }
    #[cfg(target_os = "linux")]
    let prompt;
    {
        let mut state = voice.lock();
        state.idle()?;
        if !storage::active(&voice.root).is_dir() {
            return Err("notInstalled");
        }
        state.reserve(request.clone())?;
        #[cfg(target_os = "linux")]
        {
            prompt = permission::prepare(&mut state, &request)?;
        }
    }
    #[cfg(target_os = "linux")]
    permission::confirm(&window, &voice, &request, prompt).await?;
    Ok(cfg!(target_os = "linux"))
}

#[tauri::command]
pub(crate) fn arm_voice(
    window: WebviewWindow,
    voice: State<'_, Voice>,
    request: Request,
) -> Result<()> {
    main_only(&window)?;
    if !matches_recording(&window, &request.target) {
        voice.lock().stop(Some(&request));
        return Err("stale");
    }
    #[cfg(target_os = "linux")]
    permission::check_window(&window)?;
    let focused = window.is_focused().unwrap_or(false);
    let mut state = voice.lock();
    #[cfg(target_os = "linux")]
    permission::check_hold(&state, &request)?;
    state.arm(&request, focused)
}

#[tauri::command]
pub(crate) fn cancel_voice(
    window: WebviewWindow,
    voice: State<'_, Voice>,
    request: Request,
) -> Result<()> {
    main_only(&window)?;
    voice.lock().stop(Some(&request));
    Ok(())
}

#[tauri::command]
pub(crate) async fn transcribe_voice(
    window: WebviewWindow,
    voice: State<'_, Voice>,
    request: IpcRequest<'_>,
) -> Result<String> {
    main_only(&window)?;
    let id = request
        .headers()
        .get("x-fairy-id")
        .and_then(|v| v.to_str().ok())
        .ok_or("invalid")?;
    let (owner, cancel) = voice.lock().start(Some(id))?;
    let _finish = Finish(&voice);
    let target = owner.ok_or("stale")?.target;
    if !matches_recording(&window, &target) {
        return Err("stale");
    }
    let InvokeBody::Raw(bytes) = request.body() else {
        return Err("invalid");
    };
    let text = worker::run(&storage::active(&voice.root), bytes, cancel)
        .await
        .map_err(reason)?;
    if !matches_recording(&window, &target) {
        return Err("stale");
    }
    if voice.lock().job.as_ref().is_none_or(|j| j.cancel.is_none()) {
        return Err("cancelled");
    }
    Ok(text)
}

#[cfg(test)]
mod tests {
    use super::*;
    use ai_fairy::session::{Runtime, Target};
    fn pet(id: &str) -> Request {
        Request {
            target: Target {
                session_id: None,
                direct: None,
                pet_id: id.into(),
                runtime: Some(if id == "codex" {
                    Runtime::Codex
                } else {
                    Runtime::Antigravity
                }),
                generation: 1,
                account_ref: None,
            },
            request_id: format!("req-{id}"),
        }
    }
    #[test]
    fn draft_recording_and_late_detach_are_bound_to_the_exact_instance() {
        let dir = tempfile::tempdir().unwrap();
        let voice = Voice::new(dir.path().into());
        let mut a = pet(&format!("pet-{:032x}", 4));
        a.target.runtime = Some(Runtime::Dsh);
        a.target.session_id = Some("voice-draft".into());
        let mut b = a.clone();
        b.target.pet_id = format!("pet-{:032x}", 5);
        // Even reusing the same request number cannot arm another instance.
        voice.lock().reserve(a.clone()).unwrap();
        voice.detach(&b.target.pet_id);
        assert_eq!(voice.lock().arm(&b, true), Err("stale"));
        voice.lock().arm(&a, true).unwrap();
        let (owner, mut cancellation) = voice.lock().start(Some(&a.request_id)).unwrap();
        assert_eq!(owner, Some(a.clone()));
        voice.detach(&b.target.pet_id);
        assert!(matches!(
            cancellation.try_recv(),
            Err(oneshot::error::TryRecvError::Empty)
        ));
        voice.detach(&a.target.pet_id);
        assert_eq!(cancellation.try_recv(), Ok(()));
    }

    #[test]
    fn one_mic_bound_to_one_request_including_late_cancel_and_duplicate_release() {
        let (a, b) = (pet("codex"), pet("antigravity"));
        let mut state = Registry::default();
        state.reserve(a.clone()).unwrap();
        assert_eq!(state.reserve(b.clone()), Err("busy"));
        assert!(state.start(None).is_err());
        state.stop(Some(&b));
        assert!(state.start(Some(&b.request_id)).is_err());
        state.arm(&a, true).unwrap();
        let (owner, mut cancel) = state.start(Some(&a.request_id)).unwrap();
        assert_eq!(owner.as_ref(), Some(&a));
        assert!(state.start(Some(&a.request_id)).is_err());
        state.stop(None);
        state.stop(Some(&b));
        assert!(matches!(
            cancel.try_recv(),
            Err(oneshot::error::TryRecvError::Empty)
        ));
        state.stop(Some(&a));
        assert_eq!(cancel.try_recv(), Ok(()));
        assert_eq!(state.reserve(b), Err("busy"));
    }
    #[test]
    fn cancelled_and_expired_recordings_cannot_start_a_worker() {
        let a = pet("codex");
        let mut state = Registry::default();
        state.reserve(a.clone()).unwrap();
        state.stop(Some(&a));
        assert!(state.start(Some(&a.request_id)).is_err());
        state.reserve(a.clone()).unwrap();
        state.arm(&a, true).unwrap();
        state.recording.as_mut().unwrap().reserved -= Duration::from_secs(121);
        assert!(state.start(Some(&a.request_id)).is_err());
        let (_, mut cancel) = state.start(None).unwrap();
        state.stop(Some(&a));
        assert!(cancel.try_recv().is_err());
        state.stop(None);
        cancel.try_recv().unwrap();
    }
    #[test]
    fn shutdown_signals_worker_and_rejects_new_activity() {
        let dir = tempfile::tempdir().unwrap();
        let voice = Voice::new(dir.path().into());
        let a = pet("codex");
        voice.lock().reserve(a.clone()).unwrap();
        voice.lock().arm(&a, true).unwrap();
        let (_, mut cancel) = voice.lock().start(Some(&a.request_id)).unwrap();
        voice.shutdown();
        cancel.try_recv().unwrap();
        assert_eq!(voice.lock().reserve(a), Err("cancelled"));
    }

    #[test]
    fn a16_unfocused_grants_and_late_grants_never_start_capture() {
        let mut state = Registry::default();
        let a = pet("codex");
        state.reserve(a.clone()).unwrap();
        assert!(state.start(Some(&a.request_id)).is_err());
        assert_eq!(state.interrupt(false), None);
        assert_eq!(state.arm(&a, false), Err("cancelled"));
        state.reserve(a.clone()).unwrap();
        state.recording.as_mut().unwrap().reserved -= Duration::from_secs(31);
        assert_eq!(state.arm(&a, true), Err("timeout"));
        state.reserve(a.clone()).unwrap();
        assert_eq!(state.interrupt(true), Some(a.request_id.clone()));
        assert_eq!(state.arm(&a, true), Err("stale"));
    }

    #[test]
    fn a16_window_and_lock_interrupt_current_audio_not_installers() {
        let mut state = Registry::default();
        let a = pet("codex");
        let b = pet("antigravity");
        state.reserve(a.clone()).unwrap();
        assert_eq!(state.arm(&b, true), Err("stale"));
        state.arm(&a, true).unwrap();
        assert_eq!(state.interrupt(false), Some(a.request_id.clone()));
        assert!(state.start(Some(&a.request_id)).is_err());
        let (_, mut install) = state.start(None).unwrap();
        assert_eq!(state.interrupt(true), None);
        assert!(matches!(
            install.try_recv(),
            Err(oneshot::error::TryRecvError::Empty)
        ));
        state.job = None;
        state.reserve(b.clone()).unwrap();
        state.arm(&b, true).unwrap();
        let (_, mut cancel) = state.start(Some(&b.request_id)).unwrap();
        assert_eq!(state.interrupt(true), Some(b.request_id.clone()));
        assert_eq!(cancel.try_recv(), Ok(()));
        assert_eq!(state.interrupt(false), None);
        assert_eq!(state.reserve(a), Err("busy"));
    }
}
