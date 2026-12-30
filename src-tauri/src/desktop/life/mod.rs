//! One coordinator for all registered openings. The workbench edits preferences,
//! but closing or hiding it has no effect on the lifetime of an encounter.
mod relay;
mod rhythm;
pub(crate) mod runtime;
mod settings;
pub(crate) mod story;
mod timing;
pub(super) mod travel;
use super::{motion, pet_id, MAIN};
use crate::core::Profiles;
use ai_fairy::{
    bonds::{Book, Event, Keepsake},
    social::{Engine, Member, Mode},
};
use serde::{Deserialize, Serialize};
use settings::{Ability, Config, Preferences};
use std::{
    collections::BTreeMap,
    path::PathBuf,
    sync::Mutex,
    time::{Instant, SystemTime, UNIX_EPOCH},
};
use tauri::{AppHandle, Emitter, Manager, WebviewWindow};

fn unix() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_secs() as i64
}
fn random() -> u64 {
    getrandom::u64().unwrap_or(7)
}

struct State {
    path: PathBuf,
    config: Config,
    book: Option<Book>,
    engine: Engine,
    timings: timing::Timings,
    origin: Instant,
    samples: BTreeMap<String, Member>,
    local_bodies: BTreeMap<String, [f64; 4]>,
    anchors: BTreeMap<String, travel::Anchor>,
    next_walk: BTreeMap<String, u64>,
    evaded: BTreeMap<String, u64>,
    moving: Option<motion::Receipt>,
    relay: Option<relay::Reservation>,
    next_tick: u64,
    rhythm: BTreeMap<String, rhythm::Rhythm>,
    hidden_by_user: bool,
    dock: Option<runtime::Dock>,
}
type Life = Mutex<State>;
impl State {
    fn clear(&mut self, app: &AppHandle) {
        self.engine.clear();
        self.relay = None;
        if let Some(ticket) = self.moving.take() {
            ticket.cancel();
        }
        self.dock = None;
        for m in self.samples.values() {
            motion::terrain::clear(app, &m.label);
            motion::cancel(app, &m.label);
        }
        self.samples.clear();
        self.local_bodies.clear();
        self.anchors.clear();
        self.next_walk.clear();
        self.rhythm.clear();
    }
    fn retire(&mut self, app: &AppHandle, id: &str) {
        if self.engine.scene().is_some_and(|s| s.ids[1] == id) {
            if let Some(relay) = self.relay.take() {
                relay.resolve(false);
            }
        }
        self.engine.cancel(id);
        if let Some(member) = self.samples.remove(id) {
            motion::terrain::clear(app, &member.label);
            motion::cancel(app, &member.label);
        }
        self.local_bodies.remove(id);
        self.anchors.remove(id);
        self.next_walk.remove(id);
        self.rhythm.remove(id);
        if self.engine.scene().is_none() {
            self.relay = None;
            self.dock = None;
            if let Some(ticket) = self.moving.take() {
                ticket.cancel();
            }
        }
    }

    fn save(&mut self, app: &AppHandle, mut config: Config) -> Result<(), String> {
        if config.revision != self.config.revision {
            return Err("互动设置已变化，请刷新后重试".into());
        }
        config.revision += 1;
        config.write(&self.path)?;
        if self.config.global_change(&config) {
            self.clear(app);
        } else {
            let changed: Vec<_> = self
                .samples
                .keys()
                .filter(|id| self.config.changed_for(&config, id))
                .cloned()
                .collect();
            for id in changed {
                self.retire(app, &id);
            }
        }
        motion::set_exclusions(app, &config.exclusions);
        self.config = config;
        Ok(())
    }
}

pub(super) fn setup(app: &AppHandle) {
    let directory = app
        .path()
        .app_local_data_dir()
        .ok()
        .map(|p| p.join("v7"))
        .filter(|p| std::fs::create_dir_all(p).is_ok());
    let book = directory
        .as_ref()
        .and_then(|p| Book::open(&p.join("partners.sqlite")).ok());
    let path = directory
        .map(|p| p.join("desktop-life.json"))
        .unwrap_or_default();
    let config = Config::read(&path);
    motion::set_exclusions(app, &config.exclusions);
    app.manage(Mutex::new(State {
        path,
        config,
        book,
        origin: Instant::now(),
        engine: Engine::new(random()),
        timings: timing::Timings::default(),
        samples: BTreeMap::new(),
        local_bodies: BTreeMap::new(),
        anchors: BTreeMap::new(),
        next_walk: BTreeMap::new(),
        evaded: BTreeMap::new(),
        moving: None,
        relay: None,
        next_tick: 0,
        rhythm: BTreeMap::new(),
        hidden_by_user: false,
        dock: None,
    }));
    prune(app);
}

pub(super) fn prune(app: &AppHandle) {
    let Some(ids) = app.state::<Profiles>().social_ids() else {
        return;
    };
    let state = app.state::<Life>();
    let mut state = state.lock().unwrap();
    if state.book.as_mut().is_some_and(|b| b.retain(&ids).is_err()) {
        state.book = None;
    }
    let mut next = state.config.clone();
    next.retain(&ids);
    if next.pets.len() != state.config.pets.len()
        || next.abilities.len() != state.config.abilities.len()
    {
        let _ = state.save(app, next);
    }
}

pub(super) fn remove(app: &AppHandle, label: &str) {
    let state = app.state::<Life>();
    let mut state = state.lock().unwrap();
    if let Some(id) = state
        .samples
        .values()
        .find(|m| m.label == label)
        .map(|m| m.id.clone())
    {
        state.retire(app, &id);
        state.evaded.remove(&id);
    }
}

fn changed(app: &AppHandle) {
    let _ = app.emit("desktop-life-changed", ());
}
fn main_only(window: &WebviewWindow) -> Result<(), String> {
    if window.label() == MAIN {
        Ok(())
    } else {
        Err("仅小屋可以管理全部互动".into())
    }
}

#[derive(Serialize)]
pub(crate) struct Snapshot {
    config: Config,
    pairs: Vec<Pair>,
    timings: timing::Summary,
    storage: bool,
    #[serde(rename = "desktopRhythm")]
    desktop_rhythm: bool,
}
#[derive(Serialize)]
struct Pair {
    a: String,
    b: String,
    score: u8,
    paused: bool,
    recent: Vec<Event>,
    cards: Vec<Keepsake>,
}

#[tauri::command]
pub(crate) fn desktop_life(window: WebviewWindow) -> Result<Snapshot, String> {
    main_only(&window)?;
    let state = window.state::<Life>();
    let state = state.lock().unwrap();
    let pairs = state
        .book
        .iter()
        .flat_map(|b| b.entries())
        .map(|((a, b), p)| Pair {
            a: a.clone(),
            b: b.clone(),
            score: p.score,
            paused: p.paused,
            recent: p.recent.clone(),
            cards: p.cards.clone(),
        })
        .collect();
    Ok(Snapshot {
        config: state.config.clone(),
        timings: state.timings.summary(),
        pairs,
        storage: state.book.is_some(),
        desktop_rhythm: cfg!(target_os = "windows"),
    })
}

#[tauri::command]
pub(crate) async fn save_life(window: WebviewWindow, mut config: Config) -> Result<(), String> {
    main_only(&window)?;
    let gate = window.state::<tauri::async_runtime::Mutex<()>>();
    let _guard = gate.lock().await;
    let ids = window
        .state::<Profiles>()
        .social_ids()
        .ok_or("精灵配置不可用")?;
    config.retain(&ids);
    window
        .state::<Life>()
        .lock()
        .unwrap()
        .save(window.app_handle(), config)?;
    changed(window.app_handle());
    Ok(())
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) enum PairAction {
    Pause,
    Resume,
    Clear,
}

#[tauri::command]
pub(crate) async fn manage_pair(
    window: WebviewWindow,
    a: String,
    b: String,
    action: PairAction,
) -> Result<(), String> {
    main_only(&window)?;
    let gate = window.state::<tauri::async_runtime::Mutex<()>>();
    let _guard = gate.lock().await;
    let ids = window
        .state::<Profiles>()
        .social_ids()
        .ok_or("精灵配置不可用")?;
    if a == b || !ids.contains(&a) || !ids.contains(&b) {
        return Err("请选择两只不同的精灵".into());
    }
    let state = window.state::<Life>();
    let mut state = state.lock().unwrap();
    let book = state.book.as_mut().ok_or("伙伴记录不可用")?;
    match action {
        PairAction::Clear => book.forget(&a, &b),
        PairAction::Pause => book.pause(&a, &b, true),
        PairAction::Resume => book.pause(&a, &b, false),
    }
    .map_err(|_| "无法更新伙伴记录")?;
    if state
        .engine
        .scene()
        .is_some_and(|s| s.ids.contains(&a) && s.ids.contains(&b))
    {
        state.engine.cancel(&a);
        state.relay = None;
        state.dock = None;
        if let Some(ticket) = state.moving.take() {
            ticket.cancel();
        }
    }
    drop(state);
    changed(window.app_handle());
    Ok(())
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Mine {
    muted: bool,
    prefs: Preferences,
    ability: Option<Ability>,
    pause_until: i64,
    reduced: bool,
    social: bool,
}
#[tauri::command]
pub(crate) fn my_life(window: WebviewWindow) -> Result<Mine, String> {
    let owner = pet_id(&window)?;
    let (_, look, _) = window
        .state::<Profiles>()
        .social_identity(owner)
        .ok_or("精灵已失效")?;
    let id = owner.as_str();
    let muted = crate::follow::muted(window.app_handle());
    let state = window.state::<Life>();
    let state = state.lock().unwrap();
    let c = &state.config;
    Ok(Mine {
        muted,
        prefs: Preferences {
            perch: cfg!(windows) && c.prefs(id).perch,
            desktop_rhythm: cfg!(target_os = "windows") && c.prefs(id).desktop_rhythm,
            ..c.prefs(id)
        },
        ability: c.abilities.get(id).filter(|a| a.look == look).cloned(),
        reduced: c.reduced,
        pause_until: c.pause_until,
        social: c.mode != Mode::Off,
    })
}

#[derive(Deserialize, Clone, Copy)]
#[serde(rename_all = "camelCase")]
pub(crate) enum Control {
    Pause,
    Fix,
    Stop,
    Home,
}
#[tauri::command]
pub(crate) async fn life_control(window: WebviewWindow, action: Control) -> Result<(), String> {
    let gate = window.state::<tauri::async_runtime::Mutex<()>>();
    let _guard = gate.lock().await;
    let owner = pet_id(&window)?;
    let id = owner.as_str();
    let app = window.app_handle();
    let state = window.state::<Life>();
    {
        let mut state = state.lock().unwrap();
        if matches!(action, Control::Fix | Control::Pause) {
            let mut c = state.config.clone();
            let mut p = c.prefs(id);
            if matches!(action, Control::Fix) {
                p.fixed = !p.fixed;
            } else {
                p.paused = !p.paused;
            }
            c.pets.insert(id.into(), p);
            c.revision += 1;
            c.write(&state.path)?;
            state.config = c;
        }
        state.retire(app, id);
        motion::cancel(app, window.label());
    }
    if matches!(action, Control::Home) {
        motion::interaction(&window, false);
        motion::home(app, window.label());
    }
    changed(app);
    Ok(())
}

#[cfg(not(target_os = "linux"))]
pub(super) fn tray(app: &AppHandle, action: &str) {
    let state = app.state::<Life>();
    {
        let mut state = state.lock().unwrap();
        if action == "life-home" {
            state.clear(app)
        } else {
            let mut c = state.config.clone();
            c.pause_until = if action == "life-pause" {
                unix() + 1800
            } else {
                0
            };
            let _ = state.save(app, c);
        }
    }
    if action == "life-home" {
        for pet in app.state::<super::Registry>().all() {
            motion::home(app, &pet.label);
        }
    }
    changed(app);
}

pub(super) fn keep_pets(app: &AppHandle) -> bool {
    let Some(life) = app.try_state::<Life>() else {
        return false;
    };
    let mut state = life.lock().unwrap();
    let c = &state.config;
    let enabled = app.state::<super::Registry>().all().iter().any(|pet| {
        let p = c.prefs(pet.id.as_str());
        c.mode != Mode::Off || p.personal_activity(cfg!(windows))
    });
    state.hidden_by_user = enabled;
    enabled
}

pub(super) fn restore_last(app: &AppHandle) {
    if super::has_tray(app) || !app.state::<super::Registry>().all().is_empty() {
        return;
    }
    let restore = std::mem::take(&mut app.state::<Life>().lock().unwrap().hidden_by_user);
    if restore {
        if let Some(w) = app.get_webview_window(MAIN) {
            if !w.is_visible().unwrap_or(true) {
                let _ = w.show();
            }
        }
    }
}
