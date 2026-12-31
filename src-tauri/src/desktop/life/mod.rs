//! One coordinator for all registered openings. The workbench edits preferences,
//! but closing or hiding it has no effect on the lifetime of an encounter.
mod encounters;
mod goodnight;
mod observer;
mod programs;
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
    bonds::{Attitude, Book, Event, Keepsake, Policy},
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
    performance: Option<programs::Performance>,
    observers: observer::Observers,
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
    fn policies(&self, ids: [&str; 2]) -> [Option<Policy>; 2] {
        ids.map(|id| {
            self.psychology
                .as_ref()?
                .active(id)
                .map(Policy::from_snapshot)
        })
    }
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
        let at = psychology::now(self);
        for id in self.openings.keys() {
            self.minds.invalidate(id, at);
        }
        self.openings.clear();
        self.single = Default::default();
        self.engine.clear();
        self.signals = Default::default();
        self.performance = None;
        self.observers.reset();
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
        self.minds.invalidate(id, psychology::now(self));
        self.single.retire(id);
        self.openings.remove(id);
        self.next_walk.remove(id);
        if let Some(m) = self.detach_sample(id) {
            release_geometry(app, &m.label);
        }
    }

    // A canvas may be absent for one poll while replacing an animation.
    // Retire its physical reservations, but keep the original's subscription,
    // recent fact IDs, cooldowns and next idle opportunity.
    fn frame_gap(&mut self, id: &str, label: &str, revision: u64) -> bool {
        if !self
            .samples
            .get(id)
            .is_some_and(|m| m.label == label && m.revision == revision)
        {
            return false;
        }
        self.single.frame_gap(id);
        self.detach_sample(id).is_some()
    }

    fn detach_sample(&mut self, id: &str) -> Option<Member> {
        if self.engine.scene().is_some_and(|s| s.ids[1] == id) {
            if let Some(relay) = self.relay.take() {
                relay.resolve(false);
            }
        }
        self.engine.cancel(id);
        self.signals.revoke(id);
        self.observers.revoke(id);
        self.night.retire(id);
        self.local_bodies.remove(id);
        self.anchors.remove(id);
        self.rhythm.remove(id);
        if self.engine.scene().is_none() {
            self.performance = None;
            self.relay = None;
            self.dock = None;
            if let Some(ticket) = self.moving.take() {
                ticket.cancel();
            }
        }
        self.samples.remove(id)
    }

    fn save(&mut self, app: &AppHandle, mut config: Config) -> Result<(), String> {
        if config.revision != self.config.revision {
            return Err("互动设置已变化，请刷新后重试".into());
        }
        config.advance_from(&self.config);
        config.write(&self.path)?;
        if self.config.memory != config.memory {
            self.refresh_memory_permission(config.memory);
        }
        if self.config.memory && !config.memory {
            self.minds.clear_partners(psychology::now(self));
            self.signals = Default::default();
        }
        if self.config.global_change(&config) {
            self.clear(app);
        } else {
            let changed: Vec<_> = self
                .samples
                .keys()
                .chain(
                    self.openings
                        .keys()
                        .filter(|id| !self.samples.contains_key(*id)),
                )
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
    app.manage(Mutex::new(coordinator(path, config, book, psychology)));
    prune(app);
}

fn coordinator(
    path: PathBuf,
    config: Config,
    book: Option<Book>,
    psychology: Option<ai_fairy::psychology::Store>,
) -> State {
    State {
        path,
        config,
        book,
        psychology,
        single: Default::default(),
        openings: Default::default(),
        minds: Default::default(),
        signals: Default::default(),
        performance: None,
        observers: Default::default(),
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
    }
}

pub(super) fn prune(app: &AppHandle) {
    let Some(ids) = app.state::<Profiles>().social_ids() else {
        return;
    };
    let state = app.state::<Life>();
    let mut state = state.lock().unwrap();
    if state.book.as_mut().is_some_and(|b| b.retain(&ids).is_err()) {
        state.book = None;
        state.refresh_memory_permission(false);
    }
    if state
        .psychology
        .as_mut()
        .is_some_and(|s| s.retain(&ids).is_err())
    {
        state.psychology = None;
    }
    let at = psychology::now(&state);
    state.minds.retain(&ids, at);
    state.signals.retain(&ids);
    state.observers.retain(&ids);
    let removed: Vec<_> = state
        .samples
        .keys()
        .chain(
            state
                .openings
                .keys()
                .filter(|id| !state.samples.contains_key(*id)),
        )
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

fn release_geometry(app: &AppHandle, label: &str) {
    motion::quota::remove(app, label);
    motion::retire(app, label);
    motion::terrain::clear(app, label);
}

// Registry removal identifies the closing owner even if its last frame
// was missing. A second Destroyed notification carries no owner.
pub(super) fn remove(app: &AppHandle, owner: crate::core::PetId) {
    let state = app.state::<Life>();
    let mut state = state.lock().unwrap();
    if app.state::<super::Registry>().lookup(owner).is_some() {
        return;
    }
    let id = owner.as_str();
    let at = psychology::now(&state);
    state
        .minds
        .activity(id, at, ai_fairy::psychology::state::Activity::Offline);
    state.retire(app, id);
    state.evaded.remove(id);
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
    #[serde(rename = "aToB", skip_serializing_if = "Option::is_none")]
    a_to_b: Option<Attitude>,
    #[serde(rename = "bToA", skip_serializing_if = "Option::is_none")]
    b_to_a: Option<Attitude>,
}

#[tauri::command]
pub(crate) fn desktop_life(window: WebviewWindow) -> Result<Snapshot, String> {
    main_only(&window)?;
    let state = window.state::<Life>();
    let state = state.lock().unwrap();
    let now = unix().saturating_mul(1000);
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
            a_to_b: state.direction(a, b, now),
            b_to_a: state.direction(b, a, now),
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
    let withdraw =
        matches!(action, PairAction::Clear | PairAction::Pause).then_some([a.as_str(), b.as_str()]);
    story::with_recall(window.app_handle(), withdraw, || {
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
        if matches!(action, PairAction::Clear | PairAction::Pause) {
            let at = psychology::now(&state);
            state.minds.forget_pair(&a, &b, at);
            state.signals.revoke_pair(&a, &b);
            state.observers.revoke_pair(&a, &b);
        }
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
        Ok(())
    })?;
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
        motion::interaction(&window, false, false);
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
    fn frame_gap_releases_position_but_preserves_the_original_clock_and_receipts() {
        use serde_json::{json, Value};
        let id = "fox";
        let mut state = coordinator(PathBuf::new(), Config::default(), None, None);
        let member = Member {
            id: id.into(),
            label: "fairy-view-4".into(),
            revision: 9,
            ..Default::default()
        };
        state.samples.insert(id.into(), member.clone());
        state.local_bodies.insert(id.into(), [1.; 4]);
        state.next_walk.insert(id.into(), 30_000);
        state.evaded.insert(id.into(), 25_000);
        state.openings.insert(id.into(), Default::default());
        let index = single::SceneIndex {
            visual: 9,
            profile: json!({"seconds":90,"local":{"events":{"idle":{"action":"happy"}}}}),
            ..Default::default()
        };
        assert_eq!(state.single.install(id, index, &Value::Null, 0), 90_000);
        assert!(state.single.watch(id, 8, 10).is_some());
        assert!(!state.frame_gap(id, "old-view", 9));
        assert!(!state.frame_gap(id, &member.label, 8));
        assert!(state.samples.contains_key(id));
        assert!(state.frame_gap(id, &member.label, 9));
        assert!(!state.frame_gap(id, &member.label, 9));
        assert!(!state.samples.contains_key(id));
        assert!(!state.local_bodies.contains_key(id));
        assert!(state.openings.contains_key(id));
        assert_eq!(state.next_walk[id], 30_000);
        assert_eq!(state.evaded[id], 25_000);

        // A valid sample recovers without reopening the IPC subscription.
        state.samples.insert(id.into(), member);
        assert!(state.single.watch(id, 9, 50_000).is_none());
        let mut module = Value::Null;
        let detail = json!({"member":0});
        assert!(state
            .single
            .prepare(id, "pet.idle", 89_999, &detail, &mut module)
            .is_err());
        assert!(!state
            .single
            .prepare(id, "pet.idle", 90_000, &detail, &mut module)
            .unwrap());
        let mut plan = json!({});
        state
            .single
            .scene(id, "pet.idle", 90_000, &detail, &mut plan);
        assert_eq!(plan["single"]["action"], "happy");
        let decision = plan["decisionId"].as_str().unwrap();
        assert!(state.single.receipt(id, decision, "playing", 90_010));
        assert!(!state.single.receipt(id, decision, "playing", 90_011));
    }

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
