//! Recipient-only command list. The host decides ownership (including URL
//! and shutdown), while this module checks the verified edition and slot.
//! No command accepts a data directory, credential namespace or account.
use super::{
    chat, groups, speech, Config, Grant, PetId, Profile, Profiles, Snapshot, Status, Store,
};
use crate::{
    adapters::bridge,
    packs::recipient::Summary,
    private_memory::{self, Memory},
    tts::{
        model::{Change, Kind, TtsConfig},
        Tts,
    },
};
use ai_fairy::{
    session::{Fault, Request, Sessions, Target},
    solo::{scope::Instance, Manifest},
};
use std::{collections::BTreeMap, path::PathBuf, sync::Mutex};
use tauri::{
    ipc::{Channel, Invoke, Response},
    AppHandle, Emitter, Manager, WebviewWindow, Wry,
};

mod cleanup;
#[cfg(test)]
mod tests;
pub fn purge(
    app: &AppHandle,
    manifest: &Manifest,
    instance: &Instance,
) -> Result<(), &'static str> {
    cleanup::purge(app, manifest, instance)
}

const DENIED: &str = "当前程序或窗口没有此权限。";
const UNAVAILABLE: &str = "本只的服务设置不可用，已保留本机原件。仍可离线陪伴。";

#[derive(Clone, Copy, PartialEq, Eq)]
pub enum View {
    Settings,
    Pet,
}
type Owner = fn(&WebviewWindow) -> Option<(View, bool)>;

#[derive(Clone, Copy, Default)]
struct Features {
    requires_link: bool,
    system: bool,
    network: bool,
    chat: bool,
    memory: bool,
}
impl Features {
    fn of(manifest: &Manifest) -> Self {
        let offers = |key: &str| {
            manifest
                .required
                .iter()
                .chain(&manifest.optional)
                .any(|f| f == key)
        };
        let online = matches!(manifest.preset.as_str(), "ai" | "full");
        Self {
            requires_link: manifest.preset == "full",
            system: offers("systemVoice"),
            network: online && offers("networkVoice"),
            chat: online && offers("chat"),
            memory: online && offers("memory"),
        }
    }
    fn permitted(self, command: &str, granted: impl FnOnce() -> bool) -> bool {
        self.accepts(command) && (!self.requires_link || granted())
    }
    fn accepts(self, command: &str) -> bool {
        match command {
            "solo_services" => self.system || self.network || self.chat || self.memory,
            "save_chat" | "chat_status" | "test_chat" | "send_chat" | "cancel_chat"
            | "reset_chat" | "preview_chat" | "preview_photo" => self.chat,
            "private_profile" | "edit_private" => self.memory,
            "save_tts" | "solo_voice" => self.system || self.network,
            "tts_status" | "synthesize_tts" | "cancel_tts" | "solo_grant" => self.network,
            _ => false,
        }
    }
    fn check_tts(self, config: &TtsConfig) -> Result<(), String> {
        if !self.network && config.services.iter().any(|s| s.kind != Kind::System) {
            return Err(DENIED.into());
        }
        Ok(())
    }
}

struct Access {
    features: Features,
    owner: Owner,
    id: PetId,
    book: Option<String>,
    lines: BTreeMap<String, String>,
}

impl speech::Lines for Access {
    fn matches(&self, library: &str, id: &str, text: &str, _force: bool) -> bool {
        self.book.as_deref() == Some(library) && self.lines.get(id).is_some_and(|s| s == text)
    }
}

fn profiles(dir: PathBuf, manifest: &Manifest, access: &Access) -> Result<Profiles, String> {
    let mut store = Store::open(dir);
    if store.snapshot.status != Status::Ready {
        return Err(UNAVAILABLE.into());
    }
    if store.is_empty() {
        let mut pet = Profile::new(access.id);
        pet.name = manifest
            .pet
            .name
            .chars()
            .take(12)
            .collect::<String>()
            .trim()
            .into();
        pet.alerts = false;
        pet.tts.disabled = Some(true);
        pet.dialogue = serde_json::from_value(serde_json::json!({
            "libraryId":access.book,
            "voice":manifest.pet.voice,
            "idleSeconds":manifest.pet.idle_seconds
        }))
        .map_err(|_| UNAVAILABLE)?;
        pet.validate()?;
        store.snapshot.config = Config {
            pets: vec![pet],
            ..Default::default()
        };
        store.snapshot.groups = groups::defaults(&store.snapshot.config);
    }
    let config = &store.snapshot.config;
    let p = config.require(access.id)?;
    if config.pets.len() != 1
        || !p.enabled
        || p.runtime != super::Provider::Unbound
        || p.app != super::Provider::Unbound
        || p.account_ref.is_some()
        || p.chat.choice.mode == chat::Mode::Official
    {
        return Err(UNAVAILABLE.into());
    }
    access.features.check_tts(&config.tts)?;
    Ok(Profiles(Mutex::new(store)))
}

pub fn install(
    app: &AppHandle,
    instance: &Instance,
    manifest: &Manifest,
    summary: &Summary,
    owner: Owner,
) -> Result<(), String> {
    let features = Features::of(manifest);
    if !features.accepts("solo_services") {
        return Ok(());
    }
    let id = PetId::parse(&format!("pet-{}", manifest.release))?;
    let access = Access {
        features,
        owner,
        id,
        book: manifest
            .pet
            .lines
            .as_ref()
            .map(|_| format!("pack-{}", &manifest.release[..24])),
        lines: summary.lines.clone(),
    };
    let scope = instance.scope();
    let dir = instance.private_dir().map_err(|_| UNAVAILABLE)?;
    let profiles = profiles(dir.clone(), manifest, &access)?;
    if features.chat || features.memory {
        let memory = Memory::scoped(dir.clone(), scope);
        profiles.sync_private(&memory);
        if !profiles.active_instance(id) {
            return Err(UNAVAILABLE.into());
        }
        app.manage(memory);
        app.manage(chat::context::Previews::default());
        app.manage(chat::Keyring::scoped(scope, &dir));
        app.manage(Sessions::default());
    }
    app.manage(Tts::scoped(scope, &dir));
    app.manage(profiles);
    app.manage(access);
    Ok(())
}

pub fn close(app: &AppHandle, exiting: bool) {
    if let Some(sessions) = app.try_state::<Sessions>() {
        if exiting {
            sessions.shutdown()
        } else if let Some(a) = app.try_state::<Access>() {
            sessions.invalidate(a.id.as_str());
            app.state::<chat::context::Previews>().discard(a.id);
        }
    }
    if let Some(tts) = app.try_state::<Tts>() {
        if exiting {
            tts.shutdown()
        } else {
            tts.interrupt()
        }
    }
}

/// Non-advertised services never reach a command decoder (including probes).
pub fn handler(
    next: impl Fn(Invoke<Wry>) -> bool + Send + Sync + 'static,
) -> impl Fn(Invoke<Wry>) -> bool + Send + Sync + 'static {
    let services: fn(Invoke<Wry>) -> bool = tauri::generate_handler![
        solo_services,
        save_chat,
        chat_status,
        test_chat,
        send_chat,
        cancel_chat,
        reset_chat,
        private_profile,
        edit_private,
        preview_chat,
        preview_photo,
        save_tts,
        solo_voice,
        tts_status,
        synthesize_tts,
        cancel_tts,
        solo_grant
    ];
    move |invoke| {
        let view = invoke.message.webview();
        let allowed = view.try_state::<Access>().is_some_and(|a| {
            a.features.permitted(invoke.message.command(), || {
                super::recipient_links::chat_enabled(view.app_handle())
            })
        });
        if allowed {
            services(invoke)
        } else {
            next(invoke)
        }
    }
}

fn role(w: &WebviewWindow) -> Result<View, String> {
    (w.state::<Access>().owner)(w)
        .map(|r| r.0)
        .ok_or_else(|| DENIED.into())
}
fn audible(w: &WebviewWindow) -> Result<View, String> {
    let Some((view, true)) = (w.state::<Access>().owner)(w) else {
        return Err(DENIED.into());
    };
    let id = w.state::<Access>().id;
    if w.state::<Profiles>()
        .store()?
        .snapshot
        .config
        .require(id)?
        .tts
        .disabled
        != Some(false)
    {
        return Err("ttsUnconfirmed".into());
    }
    Ok(view)
}
pub fn mute(app: &AppHandle) {
    if let Some(tts) = app.try_state::<Tts>() {
        tts.interrupt()
    }
}
fn settings(w: &WebviewWindow) -> Result<AppHandle, String> {
    if role(w)? != View::Settings {
        return Err(DENIED.into());
    }
    Ok(w.app_handle().clone())
}
fn updated(app: &AppHandle) {
    app.state::<Tts>().interrupt();
    let _ = app.emit("solo-services-changed", ());
}

#[tauri::command]
fn solo_services(window: WebviewWindow) -> Result<Snapshot, String> {
    let view = role(&window)?;
    let mut result = window.state::<Profiles>().store()?.snapshot.clone();
    if view == View::Pet {
        // Automatic playback needs speech parameters and the grant only.
        result.config.chat = Default::default();
        for s in &mut result.config.tts.services {
            s.credential = None;
            s.url = None;
            // The player needs the set of supported parameters, never the
            // recipient's full HTTP request or static header values.
            s.template = s.template.as_ref().and_then(|raw| {
                let value: serde_json::Value = serde_json::from_str(raw).ok()?;
                let fields = [
                    "voice",
                    "language",
                    "speed",
                    "pitch",
                    "volume",
                    "emotion",
                    "instructions",
                ]
                .map(|name| format!("{{{{{name}}}}}"))
                .into_iter()
                .filter(|key| crate::tts::resolve::placeholder(&value, key))
                .collect::<Vec<_>>();
                serde_json::to_string(&fields).ok()
            });
            s.secret_header = None;
            s.headers = None;
        }
    }
    Ok(result)
}

#[tauri::command]
async fn save_chat(
    window: WebviewWindow,
    revision: u64,
    edit: chat::Edit,
) -> Result<Snapshot, String> {
    let app = settings(&window)?;
    if matches!(&edit,chat::Edit::Bind{choice,..} if choice.mode==chat::Mode::Official) {
        return Err(DENIED.into());
    }
    let result = chat::run_save_chat(app.clone(), revision, edit).await?;
    updated(&app);
    Ok(result)
}
#[tauri::command]
async fn chat_status(window: WebviewWindow) -> Result<chat::StatusView, String> {
    chat::run_chat_status(settings(&window)?).await
}
#[tauri::command]
async fn test_chat(
    window: WebviewWindow,
    revision: u64,
    service: chat::Service,
    secret: Option<String>,
    clear: Option<bool>,
    confirmed: bool,
) -> Result<(), Fault> {
    if !confirmed {
        return Err(Fault::Restricted);
    }
    chat::run_test_chat(
        settings(&window).map_err(|_| Fault::Restricted)?,
        revision,
        service,
        secret,
        clear,
        confirmed,
    )
    .await
}
#[tauri::command]
async fn send_chat(
    window: WebviewWindow,
    request: bridge::ChatInput,
    text: String,
    stream: Channel<Vec<String>>,
    preview_id: Option<String>,
    omit_memory: Option<bool>,
) -> Result<bridge::Delivery, Fault> {
    settings(&window).map_err(|_| Fault::Restricted)?;
    if request.request.target.direct.is_none() || request.request.target.runtime.is_some() {
        return Err(Fault::Restricted);
    }
    bridge::send_direct(window, request, text, stream, preview_id, omit_memory).await
}
#[tauri::command]
fn cancel_chat(window: WebviewWindow, request: Request) -> Result<(), String> {
    settings(&window)?.state::<Sessions>().cancel(&request);
    Ok(())
}
#[tauri::command]
fn reset_chat(window: WebviewWindow, target: Target) -> Result<(), String> {
    settings(&window)?.state::<Sessions>().reset(&target);
    Ok(())
}
#[tauri::command]
async fn private_profile(
    window: WebviewWindow,
    pet_id: PetId,
    session_only: bool,
    persona_only: Option<bool>,
) -> Result<private_memory::Snapshot, String> {
    chat::context::run_private_profile(settings(&window)?, pet_id, session_only, persona_only).await
}
#[tauri::command]
async fn edit_private(
    window: WebviewWindow,
    pet_id: PetId,
    session_only: bool,
    revision: u64,
    space_id: String,
    edit: private_memory::Edit,
    persona_only: Option<bool>,
) -> Result<private_memory::Snapshot, String> {
    let app = settings(&window)?;
    let result = chat::context::run_edit_private(
        app.clone(),
        pet_id,
        session_only,
        revision,
        space_id,
        edit,
        persona_only,
    )
    .await?;
    updated(&app);
    Ok(result)
}
#[tauri::command]
async fn preview_photo(
    window: WebviewWindow,
    target: Target,
    photo: chat::photo::Capture,
) -> Result<chat::photo::Preview, Fault> {
    chat::photo::prepare(
        settings(&window).map_err(|_| Fault::Restricted)?,
        target,
        photo,
        true,
    )
    .await
}

#[tauri::command]
async fn preview_chat(
    window: WebviewWindow,
    target: Target,
    text: String,
) -> Result<chat::context::Preview, Fault> {
    chat::context::run_preview_chat(
        settings(&window).map_err(|_| Fault::Restricted)?,
        target,
        text,
    )
    .await
}

#[tauri::command]
async fn save_tts(
    window: WebviewWindow,
    config: TtsConfig,
    change: Option<Change>,
) -> Result<Snapshot, String> {
    let app = settings(&window)?;
    app.state::<Access>().features.check_tts(&config)?;
    let result = speech::run_save_tts(app.clone(), config, change).await?;
    updated(&app);
    Ok(result)
}
#[tauri::command]
async fn tts_status(window: WebviewWindow) -> Result<BTreeMap<String, bool>, String> {
    speech::run_tts_status(settings(&window)?).await
}
#[tauri::command]
async fn synthesize_tts(
    window: WebviewWindow,
    mut request: speech::Request,
) -> Result<Response, String> {
    let view = audible(&window)?;
    let profiles = window.state::<Profiles>();
    request.check_role(view == View::Settings, &profiles)?;
    let (bytes, _) = request
        .synthesize(
            &profiles,
            &*window.state::<Access>(),
            &window.state::<Tts>(),
        )
        .await?;
    if audible(&window)? != view {
        return Err(DENIED.into());
    }
    Ok(Response::new(bytes))
}
#[tauri::command]
fn cancel_tts(window: WebviewWindow, request_id: String) -> Result<(), String> {
    role(&window)?;
    window.state::<Tts>().cancel(&request_id);
    Ok(())
}

fn grant(
    profiles: &Profiles,
    access: &Access,
    revision: u64,
    permission: Option<Grant>,
) -> Result<Snapshot, String> {
    let mut store = profiles.store()?;
    let mut next = store.snapshot.clone();
    let p = next.config.require(access.id)?;
    if next.status != Status::Ready
        || p.revision != revision
        || permission.as_ref().is_some_and(|g| {
            access.lines.is_empty()
                || access.book.as_ref() != Some(&g.library_id)
                || !next.config.grant_matches(p, g)
        })
    {
        return Err("台词库或语音服务已变化，请重新确认。".into());
    }
    let p = next.config.require_mut(access.id)?;
    p.grant = permission;
    p.revision += 1;
    store.commit(next, false)
}
#[tauri::command]
async fn solo_grant(
    window: WebviewWindow,
    revision: u64,
    permission: Option<Grant>,
) -> Result<Snapshot, String> {
    let app = settings(&window)?;
    let saved = grant(
        &app.state::<Profiles>(),
        &app.state::<Access>(),
        revision,
        permission,
    )?;
    updated(&app);
    Ok(saved)
}

fn allow_voice(
    profiles: &Profiles,
    access: &Access,
    revision: u64,
    enabled: bool,
) -> Result<Snapshot, String> {
    let mut store = profiles.store()?;
    let mut next = store.snapshot.clone();
    let p = next.config.require_mut(access.id)?;
    if p.revision != revision || next.status != Status::Ready {
        return Err("语音设置已变化，请重新确认。".into());
    }
    p.tts.disabled = Some(!enabled);
    p.grant = None;
    p.revision += 1;
    store.commit(next, false)
}

#[tauri::command]
async fn solo_voice(
    window: WebviewWindow,
    revision: u64,
    enabled: bool,
) -> Result<Snapshot, String> {
    let app = settings(&window)?;
    let result = allow_voice(
        &app.state::<Profiles>(),
        &app.state::<Access>(),
        revision,
        enabled,
    )?;
    updated(&app);
    Ok(result)
}
