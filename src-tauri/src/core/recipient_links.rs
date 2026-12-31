//! Optional local integrations of a verified full release. The renderer
//! may remember preferences. Authority and live resources stay in this
//! process and are granted independently from the settings window.
use super::{
    recipient_services::{self, View},
    Mode, PetId, Provider,
};
use crate::{
    adapters::{quota::QuotaAdapter, work::SoloWork, Processes},
    follow::companion::Companion,
};
use ai_fairy::session::{work::Update, Fault, Runtime};
use ai_fairy::{
    session::Sessions,
    solo::{scope::Instance, Manifest},
};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::sync::Arc;
use std::{
    path::PathBuf,
    sync::{Mutex, MutexGuard},
    time::{Duration, Instant},
};
use tauri::{
    ipc::{Channel, Invoke},
    AppHandle, Emitter, Manager, WebviewWindow, Wry,
};

mod login;
#[cfg(test)]
mod tests;

type Owner = fn(&WebviewWindow) -> Option<(View, bool)>;
const DENIED: &str = "本窗口或程序没有此联动权限。";
const FAILED: &str = "无法读取本只程序的联动状态。";

#[derive(Clone, Copy, Serialize, Default)]
struct Capabilities {
    follow: bool,
    autostart: bool,
    quota: bool,
    work: bool,
    chat: bool,
}
impl Capabilities {
    fn offered(m: &Manifest) -> Option<Self> {
        if m.preset != "full" {
            return None;
        }
        let has = |name: &str| m.required.iter().chain(&m.optional).any(|v| v == name);
        Some(Self {
            follow: has("follow"),
            autostart: has("autoStart"),
            quota: has("quota"),
            work: has("work"),
            chat: has("chat"),
        })
    }
    fn allows(self, change: &Change) -> bool {
        match change {
            Change::Follow { .. } | Change::Pick { .. } => self.follow,
            Change::Autostart { .. } => self.autostart,
            Change::Chat { .. } => self.chat,
            Change::Work { .. } => self.work,
            Change::Quota { .. } => self.quota,
        }
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Snapshot {
    revision: u64,
    offered: Capabilities,
    enabled: Capabilities,
    mode: Mode,
    provider: Provider,
    selected: bool,
    login: login::Status,
    code: Option<String>,
    runtime: Option<Runtime>,
    source: Option<QuotaAdapter>,
    surface: Surface,
}

/// No capability token, path or account name is sent to the floating view.
#[derive(Clone, Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct Surface {
    work: Option<Binding>,
    quota: Option<Value>,
    reading: bool,
    fault: Option<Fault>,
}
#[derive(Clone, Serialize)]
struct Binding {
    runtime: Runtime,
    generation: u64,
}

struct Quota {
    source: QuotaAdapter,
    workers: Arc<Processes>,
    cancel: tokio::sync::watch::Sender<()>,
    result: Option<Result<Value, Fault>>,
    reading: bool,
}
impl Quota {
    fn new(source: QuotaAdapter) -> Self {
        Self {
            source,
            workers: Arc::new(Processes::default()),
            cancel: tokio::sync::watch::channel(()).0,
            result: None,
            reading: false,
        }
    }
}
impl Drop for Quota {
    fn drop(&mut self) {
        let _ = self.cancel.send(());
        self.workers.shutdown();
    }
}

#[derive(Clone, Copy, Deserialize)]
#[serde(tag = "type", rename_all = "camelCase", deny_unknown_fields)]
enum Change {
    Follow { mode: Mode, provider: Provider },
    Pick { clear: bool },
    Autostart { enabled: bool, repair: bool },
    Chat { enabled: bool },
    Work { runtime: Option<Runtime> },
    Quota { source: Option<QuotaAdapter> },
}

struct Live {
    revision: u64,
    follow: Option<Companion>,
    next: Instant,
    chat: bool,
    work: Option<Arc<SoloWork>>,
    quota: Option<Quota>,
}
struct Links {
    offered: Capabilities,
    home: PathBuf,
    owner: Owner,
    id: PetId,
    login: Option<login::Login>,
    live: Mutex<Live>,
}
impl Live {
    fn new() -> Self {
        Self {
            revision: 1,
            follow: None,
            next: Instant::now(),
            chat: false,
            work: None,
            quota: None,
        }
    }
    fn surface(&self) -> Surface {
        let mut s = Surface {
            work: self.work.as_ref().filter(|w| w.live()).map(|w| Binding {
                runtime: w.runtime,
                generation: w.generation,
            }),
            ..Default::default()
        };
        if let Some(q) = &self.quota {
            s.reading = q.reading;
            match q.result.as_ref() {
                Some(Ok(result)) => s.quota = Some(result.clone()),
                Some(Err(f)) => s.fault = Some(*f),
                None => {}
            }
        }
        s
    }
    fn work(&self, grant: u64) -> Result<Arc<SoloWork>, String> {
        self.work
            .as_ref()
            .filter(|w| w.generation == grant && w.live())
            .cloned()
            .ok_or_else(|| DENIED.into())
    }
}
impl Links {
    fn change(
        &self,
        revision: u64,
        change: Change,
        shown: bool,
        path: Option<PathBuf>,
    ) -> Result<Snapshot, String> {
        if !self.offered.allows(&change) {
            return Err(DENIED.into());
        }
        // Create the private directory outside the live settings lock.
        // A concurrent edit invalidates the candidate before installation.
        let prepared = if let Change::Work {
            runtime: Some(runtime),
        } = change
        {
            if runtime == Runtime::Dsh {
                return Err("此程序未配置独立的 DSH 工作授权。".into());
            }
            if self.lock()?.revision != revision {
                return Err(DENIED.into());
            }
            Some(Arc::new(
                SoloWork::new(self.id.as_str(), runtime, revision + 1)
                    .map_err(|_| "无法创建本次工作桥接。")?,
            ))
        } else {
            None
        };
        let mut retired = None;
        let mut live = self.lock()?;
        if live.revision != revision {
            return Err("授权状态已改变，请重新核对。".into());
        }
        match change {
            Change::Follow { mode, provider } => {
                live.follow = if mode == Mode::Manual {
                    None
                } else {
                    Some(Companion::new(self.id, mode, provider, &self.home, shown)?)
                };
            }
            Change::Pick { .. } => live
                .follow
                .as_mut()
                .ok_or(DENIED)?
                .install(&self.home, path.as_deref())?,
            Change::Autostart { enabled, repair } => {
                self.login.as_ref().ok_or(DENIED)?.set(enabled, repair)?
            }
            Change::Chat { enabled } => live.chat = enabled,
            Change::Work { .. } => {
                if let Some(work) = &live.work {
                    work.invalidate();
                }
                retired = std::mem::replace(&mut live.work, prepared);
            }
            Change::Quota { source } => {
                if source == Some(QuotaAdapter::Runtime(Runtime::Dsh)) {
                    return Err("余额需要单独确认的插件，此程序未配置。".into());
                }
                live.quota = source.map(Quota::new);
            }
        }
        live.next = Instant::now();
        live.revision += 1;
        let snapshot = self.snapshot(&live);
        drop(live);
        if let Some(work) = retired {
            work.close();
        }
        Ok(snapshot)
    }

    fn lock(&self) -> Result<MutexGuard<'_, Live>, String> {
        self.live.lock().map_err(|_| FAILED.into())
    }
    fn snapshot(&self, live: &Live) -> Snapshot {
        let (mode, provider) = live
            .follow
            .as_ref()
            .map_or((Mode::Manual, Provider::Unbound), Companion::binding);
        let login = self
            .login
            .as_ref()
            .map_or(login::Status::Unavailable, |l| l.status());
        let work = live.work.as_ref().filter(|w| w.live());
        Snapshot {
            revision: live.revision,
            offered: self.offered,
            mode,
            provider,
            login,
            selected: live.follow.as_ref().is_some_and(Companion::selected),
            enabled: Capabilities {
                follow: live.follow.is_some(),
                autostart: login == login::Status::On,
                chat: live.chat,
                work: work.is_some(),
                quota: live.quota.is_some(),
            },
            code: work.map(|w| w.code.clone()),
            runtime: work.map(|w| w.runtime),
            source: live.quota.as_ref().map(|q| q.source),
            surface: live.surface(),
        }
    }
}
pub fn install(
    app: &AppHandle,
    instance: &Instance,
    m: &Manifest,
    owner: Owner,
) -> Result<(), String> {
    let Some(offered) = Capabilities::offered(m) else {
        return Ok(());
    };
    let home = instance.private_dir().map_err(|_| FAILED)?;
    let login = if offered.autostart {
        login::Login::new(app, &home, &instance.scope().identifier())
    } else {
        None
    };
    let id = PetId::parse(&format!("pet-{}", m.release))?;
    app.manage(Links {
        offered,
        login,
        home,
        owner,
        id,
        live: Mutex::new(Live::new()),
    });
    Ok(())
}
// Reconstruct only this release's registration without bringing any live
// connection, linked software or service back online.
pub(super) fn unregister(
    app: &AppHandle,
    manifest: &Manifest,
    home: &std::path::Path,
    identifier: &str,
) -> Result<(), String> {
    if !Capabilities::offered(manifest).is_some_and(|c| c.autostart) {
        return Ok(());
    }
    if let Some(login) = login::Login::new(app, home, identifier) {
        login.unregister()
    } else if home
        .join("login-location")
        .try_exists()
        .is_ok_and(|found| !found)
    {
        Ok(())
    } else {
        Err(FAILED.into())
    }
}

pub fn surface(app: &AppHandle) -> Option<Surface> {
    let slot = app.try_state::<Links>()?;
    let live = slot.lock().ok()?;
    Some(live.surface())
}
/// Only a reload of the pet document retires the old presentation. A
/// settings document reload must leave both the source and its views intact.
pub fn retire_work_view(app: &AppHandle) {
    let work = app
        .try_state::<Links>()
        .and_then(|slot| slot.lock().ok().and_then(|live| live.work.clone()));
    if let Some(work) = work {
        work.retire_view();
    }
}

pub fn close(app: &AppHandle) {
    if let Some(slot) = app.try_state::<Links>() {
        if let Ok(mut live) = slot.lock() {
            if let Some(work) = &live.work {
                work.invalidate();
            }
            let work = live.work.take();
            live.quota = None;
            live.chat = false;
            live.follow = None;
            live.revision += 1;
            drop(live);
            if let Some(work) = work {
                work.close();
            }
        }
    }
}
pub fn chat_enabled(app: &AppHandle) -> bool {
    app.try_state::<Links>()
        .is_some_and(|slot| slot.lock().is_ok_and(|live| live.chat))
}
pub fn manual(app: &AppHandle, visible: bool) {
    if let Some(slot) = app.try_state::<Links>() {
        if let Ok(mut live) = slot.lock() {
            if let Some(pet) = &mut live.follow {
                pet.manual(visible);
            }
        }
    }
}
/// Called while holding the host's normal show/hide gate. No process
/// inspection takes place before opt-in or after revocation.
pub async fn tick(app: &AppHandle, show: fn(&AppHandle, bool) -> bool) {
    let Some(slot) = app.try_state::<Links>() else {
        return;
    };
    let (revision, scan) = {
        let Ok(mut live) = slot.lock() else { return };
        if live.next > Instant::now() {
            return;
        }
        let Some(scan) = live.follow.as_ref().map(Companion::begin) else {
            return;
        };
        live.next = Instant::now() + Duration::from_secs(2);
        (live.revision, scan)
    };
    let Ok(sample) = tauri::async_runtime::spawn_blocking(move || scan.run()).await else {
        return;
    };
    let busy = app
        .try_state::<Sessions>()
        .is_some_and(|s| s.busy(slot.id.as_str()));
    let visible = {
        let Ok(mut live) = slot.lock() else { return };
        if live.revision != revision {
            return;
        }
        live.follow
            .as_mut()
            .and_then(|f| f.observe(sample, Instant::now(), busy))
    };
    if let Some(visible) = visible {
        if show(app, visible) {
            if let Ok(mut live) = slot.lock() {
                if live.revision == revision {
                    if let Some(f) = &mut live.follow {
                        f.applied(visible);
                    }
                }
            }
        }
    }
}

#[tauri::command]
fn solo_links(window: WebviewWindow) -> Result<Snapshot, String> {
    let slot = window.try_state::<Links>().ok_or(DENIED)?;
    let Some((View::Settings, _)) = (slot.owner)(&window) else {
        return Err(DENIED.into());
    };
    let live = slot.lock()?;
    Ok(slot.snapshot(&live))
}

#[tauri::command]
async fn solo_link(
    window: WebviewWindow,
    revision: u64,
    change: Change,
) -> Result<Snapshot, String> {
    let slot = window.try_state::<Links>().ok_or(DENIED)?;
    if !matches!((slot.owner)(&window), Some((View::Settings, _))) || !slot.offered.allows(&change)
    {
        return Err(DENIED.into());
    }
    let path = if matches!(change, Change::Pick { clear: false }) {
        {
            let live = slot.lock()?;
            if live.revision != revision
                || live
                    .follow
                    .as_ref()
                    .is_none_or(|f| f.binding().0 != Mode::Follow)
            {
                return Err(DENIED.into());
            }
        }

        let chosen = tauri::async_runtime::spawn_blocking(|| {
            #[cfg(not(feature = "solo-host"))]
            {
                None::<PathBuf>
            }
            #[cfg(feature = "solo-host")]
            {
                let dialog = rfd::FileDialog::new().set_title("选择桌面软件的主程序");
                #[cfg(windows)]
                let dialog = dialog.add_filter("应用程序", &["exe"]);
                #[cfg(target_os = "macos")]
                let dialog = dialog.add_filter("应用程序", &["app"]);
                dialog.pick_file()
            }
        })
        .await
        .map_err(|_| FAILED)?;
        let Some(path) = chosen else {
            return solo_links(window.clone());
        };
        Some(path)
    } else {
        None
    };
    let Some((View::Settings, shown)) = (slot.owner)(&window) else {
        return Err(DENIED.into());
    };
    let snapshot = if matches!(change, Change::Work { .. }) {
        let app = window.app_handle().clone();
        tauri::async_runtime::spawn_blocking(move || {
            app.state::<Links>().change(revision, change, shown, None)
        })
        .await
        .map_err(|_| FAILED)??
    } else {
        slot.change(revision, change, shown, path)?
    };
    let app = window.app_handle();
    if matches!(change, Change::Chat { enabled: false }) {
        recipient_services::close(app, false);
    }
    let _ = app.emit("solo-changed", ());
    Ok(snapshot)
}

fn pet_work(window: &WebviewWindow, grant: u64) -> Result<Arc<SoloWork>, String> {
    let slot = window.try_state::<Links>().ok_or(DENIED)?;
    if !matches!((slot.owner)(window), Some((View::Pet, _))) {
        return Err(DENIED.into());
    }
    let work = slot.lock()?.work(grant)?;
    Ok(work)
}

#[tauri::command]
fn solo_work(
    window: WebviewWindow,
    grant: u64,
    consumer: String,
    stream: Channel<Update>,
) -> Result<(), String> {
    pet_work(&window, grant)?
        .watch(consumer, stream)
        .map_err(|_| "本次工作桥接已失效，请重新授权。".into())
}

#[tauri::command]
fn solo_work_unwatch(window: WebviewWindow, grant: u64, consumer: String) -> Result<(), String> {
    pet_work(&window, grant)?.unwatch(&consumer);
    Ok(())
}

#[tauri::command]
async fn solo_quota(window: WebviewWindow, revision: u64) -> Result<Snapshot, String> {
    let slot = window.try_state::<Links>().ok_or(DENIED)?;
    if !matches!((slot.owner)(&window), Some((View::Settings, _))) {
        return Err(DENIED.into());
    }
    let (source, workers, mut revoked) = {
        let mut live = slot.lock()?;
        if live.revision != revision {
            return Err(DENIED.into());
        }
        let q = live.quota.as_mut().ok_or(DENIED)?;
        if q.reading {
            return Err("正在读取本机额度。".into());
        }
        q.reading = true;
        q.result = None;
        (q.source, q.workers.clone(), q.cancel.subscribe())
    };
    // Clear any previous account's display before attempting new I/O.
    let _ = window.app_handle().emit("solo-changed", ());
    let result = tokio::select! {
        biased;
        _=revoked.changed()=>return Err(DENIED.into()),
        result=source.solo_read(&window,&workers)=>result,
    };
    let snapshot = {
        let mut live = slot.lock()?;
        let q = live
            .quota
            .as_mut()
            .filter(|q| Arc::ptr_eq(&q.workers, &workers))
            .ok_or(DENIED)?;
        q.reading = false;
        q.result = Some(result);
        slot.snapshot(&live)
    };
    let _ = window.app_handle().emit("solo-changed", ());
    Ok(snapshot)
}

pub fn handler(
    next: impl Fn(Invoke<Wry>) -> bool + Send + Sync + 'static,
) -> impl Fn(Invoke<Wry>) -> bool + Send + Sync + 'static {
    let links: fn(Invoke<Wry>) -> bool = tauri::generate_handler![
        solo_links,
        solo_link,
        solo_work,
        solo_work_unwatch,
        solo_quota
    ];
    move |invoke| {
        if matches!(
            invoke.message.command(),
            "solo_links" | "solo_link" | "solo_work" | "solo_work_unwatch" | "solo_quota"
        ) && invoke.message.webview().try_state::<Links>().is_some()
        {
            links(invoke)
        } else {
            next(invoke)
        }
    }
}
