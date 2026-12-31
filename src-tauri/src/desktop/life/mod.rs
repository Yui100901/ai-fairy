//! One coordinator for all registered openings. The workbench edits preferences,
//! but closing or hiding it has no effect on the lifetime of an encounter.
mod goodnight;
pub(crate) mod psychology;
mod relay;
pub(crate) mod replay;
mod rhythm;
pub(crate) mod rules;
pub(crate) mod runtime;
mod settings;
mod single;
pub(crate) mod story;
mod timing;
pub(super) mod travel;
pub(crate) mod voice_preview;
use super::{motion, pet_id, MAIN};
use crate::core::Profiles;
use ai_fairy::{
    bonds::{Attitude, Book, Event, Keepsake},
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
    psychology: Option<ai_fairy::psychology::Store>,
    single: single::Single,
    openings: psychology::Openings,
    minds: ai_fairy::psychology::state::Host,
    engine: Engine,
    signals: ai_fairy::social::signal::Signals,
    night: goodnight::Night,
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
    dock: Option<runtime::Dock>,
}
type Life = Mutex<State>;
impl State {
    fn direction(&self, owner: &str, other: &str, now: i64) -> Option<Attitude> {
        if !self.config.memory {
            return None;
        }
        self.psychology.as_ref()?.active(owner)?;
        let pair = self.book.as_ref()?.get(owner, other)?;
        if pair.paused {
            return None;
        }
        pair.direction(owner, other, now)
    }

    fn clear(&mut self, app: &AppHandle) {
        for id in self.openings.keys() {
            self.minds.invalidate(id);
        }
        self.openings.clear();
        self.single = Default::default();
        self.engine.clear();
        self.signals = Default::default();
        self.night.clear();
        self.relay = None;
        if let Some(ticket) = self.moving.take() {
            ticket.cancel();
        }
        self.dock = None;
        for m in self.samples.values() {
            motion::quota::remove(app, &m.label);
            motion::retire(app, &m.label);
            motion::terrain::clear(app, &m.label);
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
        self.minds.invalidate(id);
        self.single.retire(id);
        self.openings.remove(id);
        self.engine.cancel(id);
        self.signals.revoke(id);
        self.night.retire(id);
        if let Some(member) = self.samples.remove(id) {
            motion::quota::remove(app, &member.label);
            motion::retire(app, &member.label);
            motion::terrain::clear(app, &member.label);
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
        if self.config.memory && !config.memory {
            self.minds.clear_partners();
            self.signals = Default::default();
        }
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

// Calendar preflight reads only the requested pair and pause flags.
pub(crate) fn calendar_access(
    app: &AppHandle,
    target: &str,
    partner: &str,
    event: &str,
) -> Option<(Option<i64>, bool)> {
    let state = app.try_state::<Life>()?;
    let state = state.lock().ok()?;
    let config = &state.config;
    let paused = config.pause_until > unix()
        || config.prefs(target).paused
        || (!partner.is_empty() && config.prefs(partner).paused);
    if partner.is_empty() {
        return Some((None, paused));
    }
    if !config.memory {
        return None;
    }
    let pair = state.book.as_ref()?.get(target, partner)?;
    if pair.paused {
        return None;
    }
    let first = pair.cards.iter().find_map(|card| card.anniversary(event))?;
    Some((Some(first), paused))
}

pub(crate) fn calendar_label(app: &AppHandle, id: crate::core::PetId) -> Option<String> {
    Some(app.state::<super::Registry>().lookup(id)?.label)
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
    let psychology = directory
        .as_ref()
        .and_then(|p| ai_fairy::psychology::Store::open(&p.join("psychology.sqlite")).ok());
    let path = directory
        .map(|p| p.join("desktop-life.json"))
        .unwrap_or_default();
    let config = Config::read(&path);
    motion::set_exclusions(app, &config.exclusions);
    app.manage(Mutex::new(State {
        path,
        config,
        book,
        psychology,
        single: Default::default(),
        openings: Default::default(),
        minds: Default::default(),
        signals: Default::default(),
        origin: Instant::now(),
        engine: Engine::new(random()),
        night: goodnight::Night::default(),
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
    if state
        .psychology
        .as_mut()
        .is_some_and(|s| s.retain(&ids).is_err())
    {
        state.psychology = None;
    }
    state.minds.retain(&ids);
    state.signals.retain(&ids);
    let removed: Vec<_> = state
        .samples
        .keys()
        .filter(|id| !ids.contains(*id))
        .cloned()
        .collect();
    for id in removed {
        state.retire(app, &id);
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
        let now = state.origin.elapsed().as_millis() as u64;
        state
            .minds
            .activity(&id, now, ai_fairy::psychology::state::Activity::Offline);
        state.evaded.remove(&id);
    }
}

fn changed(app: &AppHandle) {
    let _ = app.emit("desktop-life-changed", ());
}
pub(crate) fn quota_blocked(app: &AppHandle, id: &str) -> bool {
    let life = app.state::<Life>();
    life.lock()
        .map(|s| s.config.pause_until > unix() || s.config.prefs(id).paused || s.engaged(id))
        .unwrap_or(true)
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
    state.night.reset_pair(&a, &b);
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
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) enum Control {
    Pause,
    Fix,
    Stop,
    Home,
    Regrab { revision: u64 },
}

fn regrab_matches(member: Option<&Member>, label: &str, revision: u64) -> bool {
    member.is_some_and(|m| m.label == label && m.revision == revision)
}

#[tauri::command]
pub(crate) async fn life_control(window: WebviewWindow, action: Control) -> Result<(), String> {
    let gate = window.state::<tauri::async_runtime::Mutex<()>>();
    let _guard = gate.lock().await;
    let owner = pet_id(&window)?;
    let id = owner.as_str();
    let app = window.app_handle();
    let state = window.state::<Life>();
    if let Control::Regrab { revision } = action {
        // A pointer regrab ends the release, not the opening. Keep its
        // measured body and fixed strip until the owner actually retires.
        let current = window.state::<Profiles>().social_identity(owner);
        if !matches!(current, Some((rev, _, true)) if rev == revision) {
            return Err("拖动的精灵已变化".into());
        }
        let mut state = state.lock().unwrap();
        let label = window.label();
        if !regrab_matches(state.samples.get(id), label, revision) {
            return Err("拖动的窗口已变化".into());
        }
        if state.engaged(id) {
            // Dropping the sender tells a pending relay that this gesture
            // has ended. A normal decline would retry its solo throw.
            if !state.engine.scene().is_some_and(|scene| {
                scene.ids[0] == id
                    && state
                        .relay
                        .as_ref()
                        .is_some_and(|r| r.id == scene.interaction)
            }) {
                return Ok(());
            }
            state.engine.cancel(id);
            state.relay = None;
            state.dock = None;
            if let Some(ticket) = state.moving.take() {
                ticket.cancel();
            }
        } else if motion::outcome(app, label) == Some(motion::Outcome::Running) {
            motion::cancel(app, label);
        }
        return Ok(());
    }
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

#[cfg(test)]
mod control_tests {
    use super::*;

    #[test]
    fn regrab_requires_the_same_revision_and_opening_and_keeps_stop_distinct() {
        let member = Member {
            label: "fairy-view-4".into(),
            revision: 9,
            ..Default::default()
        };
        let regrab = serde_json::json!({"regrab":{"revision":9}});
        let Control::Regrab { revision } = serde_json::from_value(regrab).unwrap() else {
            panic!();
        };
        assert!(regrab_matches(Some(&member), "fairy-view-4", revision));
        assert!(!regrab_matches(Some(&member), "fairy-view-5", revision));
        assert!(!regrab_matches(Some(&member), "fairy-view-4", 8));
        assert!(!regrab_matches(None, "fairy-view-4", revision));
        assert!(serde_json::from_str::<Control>(r#""regrab""#).is_err());
        assert!(matches!(
            serde_json::from_str::<Control>(r#""stop""#),
            Ok(Control::Stop)
        ));
    }
}
