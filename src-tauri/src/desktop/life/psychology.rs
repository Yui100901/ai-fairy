//! Only the house may edit recipes. A pet window can read the copy belonging
//! to its registered original, never another pet or the author's preset shelf.
pub(crate) mod trial;
use super::{changed, main_only, pet_id, Life, Profiles};
use ai_fairy::psychology::{validate, Library, Preset, Problem, Snapshot};
use serde_json::Value;
use tauri::{Manager, WebviewWindow};

const STORAGE: &str = "心理配置存储不可用，原有互动设置不受影响";

fn require_pet(window: &WebviewWindow, id: &str) -> Result<(), String> {
    main_only(window)?;
    if !window
        .state::<Profiles>()
        .social_ids()
        .is_some_and(|ids| ids.contains(id))
    {
        return Err("精灵档案已变化，请重新读取".into());
    }
    Ok(())
}

#[derive(serde::Serialize)]
pub(crate) struct WindowSnapshot {
    #[serde(flatten)]
    profile: Snapshot,
    #[serde(skip_serializing_if = "Option::is_none")]
    development: Option<ai_fairy::bonds::GrowthView>,
}

fn with_progress(state: &super::State, id: &str, profile: Snapshot) -> WindowSnapshot {
    let development = if state.config.memory {
        state.book.as_ref().map(|b| b.development(id))
    } else {
        None
    };
    WindowSnapshot {
        profile,
        development,
    }
}

fn snapshot(window: &WebviewWindow, id: &str) -> Result<WindowSnapshot, String> {
    let state = window.state::<Life>();
    let state = state.lock().unwrap();
    Ok(with_progress(
        &state,
        id,
        state.psychology.as_ref().ok_or(STORAGE)?.read(id),
    ))
}

#[tauri::command]
pub(crate) fn read_psychology(window: WebviewWindow, id: String) -> Result<WindowSnapshot, String> {
    require_pet(&window, &id)?;
    snapshot(&window, &id)
}

#[tauri::command]
pub(crate) fn my_psychology(window: WebviewWindow) -> Result<WindowSnapshot, String> {
    snapshot(&window, pet_id(&window)?.as_str())
}

#[tauri::command]
pub(crate) fn validate_psychology(
    window: WebviewWindow,
    module: Value,
) -> Result<Vec<Problem>, String> {
    main_only(&window)?;
    Ok(validate(&module))
}

#[tauri::command]
pub(crate) async fn save_psychology(
    window: WebviewWindow,
    id: String,
    expected_revision: u64,
    enabled: bool,
    module: Option<Value>,
    local: Option<Value>,
) -> Result<WindowSnapshot, String> {
    main_only(&window)?;
    let _guard = crate::core::RECIPE_WRITES
        .try_lock()
        .map_err(|_| "正在更新配方或精灵名单，请稍后保存")?;
    require_pet(&window, &id)?;
    reconcile(&window, &id).await?;
    let mut writer = window
        .state::<Life>()
        .lock()
        .unwrap()
        .psychology
        .as_ref()
        .ok_or(STORAGE)?
        .writer(Some(&id));
    let owner = id.clone();
    let (writer, result) = tauri::async_runtime::spawn_blocking(move || {
        let saved = writer.save(&owner, expected_revision, enabled, module, local)?;
        Ok::<_, String>((writer, saved))
    })
    .await
    .map_err(|_| STORAGE)??;
    {
        let state = window.state::<Life>();
        let mut state = state.lock().unwrap();
        let store = state.psychology.as_mut().ok_or(STORAGE)?;
        let old = store.read(&id);
        store.publish(writer, Some(&id))?;
        let at = now(&state);
        if state.minds.configure(&id, &old, &result, at) {
            state.retire(window.app_handle(), &id);
        }
    }
    let clipped = reconcile(&window, &id).await;
    changed(window.app_handle());
    clipped.map_err(|_| "设置已保存，成长偏移暂时无法同步，请重新读取")?;
    snapshot(&window, &id)
}

#[tauri::command]
pub(crate) fn read_psychology_presets(window: WebviewWindow) -> Result<Library, String> {
    main_only(&window)?;
    let state = window.state::<Life>();
    let state = state.lock().unwrap();
    Ok(state.psychology.as_ref().ok_or(STORAGE)?.presets().clone())
}

#[tauri::command]
pub(crate) async fn save_psychology_presets(
    window: WebviewWindow,
    expected_revision: u64,
    presets: Vec<Preset>,
) -> Result<Library, String> {
    main_only(&window)?;
    let _guard = crate::core::RECIPE_WRITES
        .try_lock()
        .map_err(|_| "正在更新配方或精灵名单，请稍后保存")?;
    let life = window.state::<Life>();
    let mut writer = life
        .lock()
        .unwrap()
        .psychology
        .as_ref()
        .ok_or(STORAGE)?
        .writer(None);
    let (writer, result) = tauri::async_runtime::spawn_blocking(move || {
        let saved = writer.save_presets(expected_revision, presets)?;
        Ok::<_, String>((writer, saved))
    })
    .await
    .map_err(|_| STORAGE)??;
    life.lock()
        .unwrap()
        .psychology
        .as_mut()
        .ok_or(STORAGE)?
        .publish(writer, None)?;
    Ok(result)
}

use super::single;
use crate::core::PetId;
use ai_fairy::psychology::state::{resolve, Activity, MindEvent, VoiceReport};
use serde::{Deserialize, Serialize};
use serde_json::json;
use std::collections::{BTreeMap, VecDeque};
use tauri::Emitter;

#[derive(Default)]
pub(super) struct Opening {
    revision: u64,
    catalog: u64,
    visual: u64,
    targets: Value,
    seen: VecDeque<(String, u64)>,
    pending: BTreeMap<String, Ticket>,
}
struct Ticket {
    idle: bool,
    touch: Option<crate::core::affinity::Stamp>,
    window: String,
    until: u64,
    actual: Option<Target>,
}
impl Ticket {
    fn started(&mut self, at: u64) -> Option<crate::core::affinity::Stamp> {
        self.until = at + 63_000;
        self.touch.take()
    }

    fn accepts(&self, window: &str, at: u64, stage: &str, actual: Option<&Target>) -> bool {
        self.window == window
            && at < self.until
            && (stage == "cancelled" || self.actual.as_ref() == actual)
    }
}
pub(super) type Openings = BTreeMap<String, Opening>;

impl Opening {
    fn check(&self, revision: u64, catalog: u64, visual: u64) -> Result<(), String> {
        if (self.revision, self.catalog, self.visual) != (revision, catalog, visual) {
            return Err("配置或动作目录已变化".into());
        }
        Ok(())
    }
    fn admit(&mut self, id: &str, at: u64) -> Result<(), String> {
        self.seen.retain(|(_, end)| *end > at);
        self.pending.retain(|_, ticket| ticket.until > at);
        if !token(id)
            || self.seen.iter().any(|(key, _)| key == id)
            || self.seen.len() >= 512
            || self.pending.len() >= 32
        {
            return Err("重复、失效或过量的输入".into());
        }
        self.seen
            .push_back((id.to_owned(), at.saturating_add(60_000)));
        Ok(())
    }
}
fn token(key: &str) -> bool {
    !key.is_empty()
        && key.len() <= 80
        && !key.contains("..")
        && key
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b":._-/".contains(&b))
}
fn tracking(snapshot: &Snapshot) -> bool {
    snapshot.enabled && snapshot.local["tracking"] == true
}
pub(super) fn now(state: &super::State) -> u64 {
    state.origin.elapsed().as_millis() as u64
}

fn growth_offsets(book: Option<&super::Book>, id: &str, snapshot: &Snapshot) -> Value {
    if snapshot.local["growth"] == "enabled" {
        json!(book.and_then(|b| b.growth_offsets(id)))
    } else {
        Value::Null
    }
}

fn effective(state: &super::State, id: &str, snapshot: &Snapshot) -> Value {
    let book = state.book.as_ref().filter(|_| state.config.memory);
    resolve(snapshot, &growth_offsets(book, id, snapshot))
}

impl super::State {
    fn refresh_growth_at(&mut self, id: &str, memory: bool, at: u64) {
        let Some(snapshot) = self.psychology.as_ref().and_then(|p| p.active(id)) else {
            return;
        };
        let offsets = growth_offsets(self.book.as_ref().filter(|_| memory), id, snapshot);
        self.minds.refresh_traits(id, snapshot, &offsets, at);
    }

    pub(super) fn refresh_growth(&mut self, id: &str) {
        self.refresh_growth_at(id, self.config.memory, now(self));
    }

    // The same monotonic boundary applies to every original, including
    // those without an opening. Only the in-memory book is queried here.
    pub(super) fn refresh_memory_permission(&mut self, memory: bool) {
        let at = now(self);
        for id in self.minds.initialized_owners() {
            self.refresh_growth_at(&id, memory, at);
        }
    }
}

#[tauri::command]
pub(crate) async fn preview_psychology(
    window: WebviewWindow,
    module: Value,
    local: Value,
    offsets: Option<Value>,
    seed: Option<u32>,
) -> Result<Value, String> {
    main_only(&window)?;
    if !module.is_object()
        || !local.is_object()
        || serde_json::to_vec(&(&module, &local, &offsets))
            .map_err(|_| STORAGE)?
            .len()
            > 262144
    {
        return Err("草稿超限".into());
    }
    if !validate(&module).is_empty() || !ai_fairy::psychology::validate_local(&local).is_empty() {
        return Err("配方或局部设置需要修正".into());
    }
    let snapshot = Snapshot {
        enabled: true,
        module: Some(module),
        local,
        ..Default::default()
    };
    let mut result = resolve(&snapshot, &offsets.unwrap_or_default());
    if let Some(seed) = seed {
        let base = resolve(&snapshot, &Value::Null);
        result["rolled"] = ai_fairy::psychology::state::roll(
            seed,
            &snapshot.local["locked"],
            &base["module"]["traits"],
        );
    }
    Ok(
        json!({"traits":result["module"]["traits"],"settings":result["settings"],"rolled":result["rolled"]}),
    )
}

#[tauri::command]
pub(crate) async fn open_psychology(
    window: WebviewWindow,
    id: String,
    visual_revision: u64,
) -> Result<Value, String> {
    verify_opening(&window, &id, visual_revision)?;
    let app = window.app_handle().clone();
    let owner = id.clone();
    // Profiles and the action shelf may require disk access on first use.
    // Do not hold Life or monopolize the UI thread while warming the index.
    let permit = opening_slot(&OPEN_LIMIT).await?;
    verify_opening(&window, &id, visual_revision)?;
    let index = tauri::async_runtime::spawn_blocking(move || single::load(&app, &owner))
        .await
        .map_err(|_| STORAGE)??;
    drop(permit);
    reconcile(&window, &id).await?;
    let gate = window.state::<tauri::async_runtime::Mutex<()>>();
    let _guard = gate.lock().await;
    verify_opening(&window, &id, visual_revision)?;
    if visual_revision != index.visual
        || !window
            .state::<crate::packs::Packs>()
            .current_catalog(index.revision)
    {
        return Err("形象或目录已变更".into());
    }
    let life = window.state::<Life>();
    let mut host = life.lock().unwrap();
    let snapshot = host.psychology.as_ref().ok_or(STORAGE)?.read(&id);
    if let Some(reason) = snapshot.problem {
        return Err(reason);
    }
    let at = now(&host);
    let policy = effective(&host, &id, &snapshot);
    let catalog = index.revision;
    let revision = snapshot.revision;
    let targets = single::catalog(&index);
    if host
        .openings
        .get(&id)
        .is_none_or(|o| o.check(revision, catalog, visual_revision).is_err())
    {
        host.minds.invalidate(&id, at);
        host.single.retire(&id);
        host.openings.insert(
            id.clone(),
            Opening {
                revision,
                catalog,
                visual: visual_revision,
                targets,
                ..Default::default()
            },
        );
    }
    let idle_ms = host.single.install(&id, index, &policy, at);
    let events: std::collections::BTreeSet<_> = ["intents", "appraisal"]
        .into_iter()
        .flat_map(|key| {
            policy["module"][key]
                .as_array()
                .into_iter()
                .flatten()
                .filter_map(|r| r["on"].as_str())
        })
        .collect();
    Ok(
        json!({"revision":revision,"enabled":snapshot.enabled,"catalogRevision":catalog,
        "events":events,"idleMs":idle_ms,"idleRate":policy["module"]["behavior"]["idleRate"].as_f64().unwrap_or(1.),
        "tracking":tracking(&snapshot)}),
    )
}
static OPEN_LIMIT: tokio::sync::Semaphore = tokio::sync::Semaphore::const_new(6);

// A catalogue refresh can wake the house and its windows together. Queue
// before disk work, without holding Life, the recipe writer, or the UI gate.
async fn opening_slot(
    limit: &tokio::sync::Semaphore,
) -> Result<tokio::sync::SemaphorePermit<'_>, String> {
    limit
        .acquire()
        .await
        .map_err(|_| "场景加载已关闭".to_string())
}

#[tauri::command]
pub(crate) fn read_psychology_state(
    window: WebviewWindow,
    id: String,
    before: Option<usize>,
) -> Result<Value, String> {
    require_pet(&window, &id)?;
    let life = window.state::<Life>();
    let host = life.lock().unwrap();
    let snapshot = host.psychology.as_ref().ok_or(STORAGE)?.read(&id);
    let at = now(&host);
    let policy = effective(&host, &id, &snapshot);
    let view = if snapshot.enabled {
        host.minds.projected(
            &id,
            &policy["module"],
            at,
            snapshot.revision,
            tracking(&snapshot),
        )
    } else {
        host.minds.view(&id, at, snapshot.revision, false)
    };
    let readings = view
        .state
        .as_ref()
        .map(|s| host.minds.need_readings(s, &policy["module"]));
    drop(host);
    let mut result = diagnostics(view, before);
    if let Some(readings) = readings {
        result["state"]["needReadings"] = readings;
    }
    Ok(result)
}

fn diagnostics(mut view: ai_fairy::psychology::state::View, before: Option<usize>) -> Value {
    let end = before.unwrap_or(view.traces.len()).min(view.traces.len());
    let start = end.saturating_sub(20);
    view.traces.truncate(end);
    view.traces.drain(..start);
    let mut result = json!(view);
    if let Some(state) = result["state"].as_object_mut() {
        state.insert("seen".into(), json!([]));
        if let Some(recent) = state.get_mut("recent").and_then(Value::as_array_mut) {
            for entry in recent.iter_mut().filter_map(Value::as_object_mut) {
                for key in ["subject", "sessionId", "eventId", "rootId"] {
                    entry.remove(key);
                }
            }
        }
    }
    if start > 0 {
        result["cursor"] = json!(start)
    }
    result
}

// The pet only reports an activity edge. Neither a clock nor a duration
// comes from a window, and the command cannot start an action or pay a reward.
#[tauri::command]
pub(crate) fn psychology_activity(
    window: WebviewWindow,
    visual_revision: u64,
    revision: u64,
    activity: Activity,
) -> Result<(), String> {
    let pet = pet_id(&window)?;
    let id = pet.as_str();
    verify_opening(&window, id, visual_revision)?;
    let life = window.state::<Life>();
    let mut host = life.lock().unwrap();
    let snapshot = host.psychology.as_ref().ok_or(STORAGE)?.read(id);
    let mode = if host.config.prefs(id).paused || host.config.pause_until > super::unix() {
        Activity::Offline
    } else {
        activity
    };
    activity_edge(&mut host, id, revision, &snapshot, mode)
}

fn activity_edge(
    host: &mut super::State,
    id: &str,
    revision: u64,
    snapshot: &Snapshot,
    mode: Activity,
) -> Result<(), String> {
    if snapshot.problem.is_some() || snapshot.revision != revision {
        return Err("心理配置已变化".into());
    }
    // Legacy gestures exist even without an active psychology module.
    if mode == Activity::Offline {
        host.single.offline(id);
    }
    if snapshot.enabled {
        let at = now(host);
        host.minds.activity(id, at, mode);
    }
    Ok(())
}

fn verify_opening(window: &WebviewWindow, id: &str, visual_revision: u64) -> Result<(), String> {
    let pet = if window.label() == super::MAIN {
        PetId::parse(id)?
    } else {
        pet_id(window)?
    };
    if pet.as_str() != id
        || !window
            .state::<Profiles>()
            .social_identity(pet)
            .is_some_and(|(revision, _, _)| revision == visual_revision)
    {
        return Err("精灵窗口、原件或形象已变化".into());
    }
    Ok(())
}

fn verify_config(state: &super::State, id: &str, revision: u64) -> Result<bool, String> {
    let config = state
        .psychology
        .as_ref()
        .and_then(|s| s.active(id))
        .filter(|s| s.revision == revision)
        .ok_or("心理配置已停用或变化")?;
    Ok(tracking(config))
}

fn permits(state: &super::State, id: &str, e: &MindEvent) -> bool {
    let prefs = state.config.prefs(id);
    if e.source != "social" && (e.role.is_some() || e.subject.is_some()) {
        return false;
    }
    match e.kind.as_str() {
        "touch.poke.confirmed" => prefs.touch_mood,
        "touch.soothe.confirmed" => prefs.touch_mood || prefs.affection,
        "attention.near" => prefs.gaze || prefs.flee,
        "attention.drag" => prefs.escape,
        "attention.typing" => prefs.typing,
        k if k.starts_with("lift.") => prefs.lift_motion,
        k if k.starts_with("social.") => state.signals.permits(now(state), id, e),
        _ => true,
    }
}

fn notify(window: &WebviewWindow) {
    let _ = window
        .app_handle()
        .emit_to(super::MAIN, "psychology-state-changed", ());
}

#[derive(Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct Fact {
    part_id: Option<String>,
    gesture: Option<String>,
    session_id: Option<String>,
    watch_id: Option<u64>,
    body_occupied: Option<bool>,
    scene: Option<String>,
    member: Option<u8>,
    awake: Option<String>,
    stage: Option<String>,
    mapped: Option<bool>,
    hotspot: Option<String>,
    specific: Option<bool>,
    phase: Option<String>,
    root_id: Option<String>,
}
impl Fact {
    // windowTouch sends both head and body part drags as specific replies.
    // A physical phase alone is not a contact. Mapping validation still runs
    // in scene preparation and credit waits for the first playing receipt.
    fn window_touch(&self, kind: &str) -> bool {
        let contact = match (kind, self.scene.as_deref(), self.stage.as_deref()) {
            ("pet.head", Some("head"), Some("head")) => {
                self.specific != Some(true)
                    || (self.part_id.is_some()
                        && matches!(self.gesture.as_deref(), Some("grip" | "release")))
            }
            ("pet.interaction", Some("play"), Some("body")) => self.specific == Some(true),
            _ => false,
        };
        contact
            && self.member.is_some_and(|member| member < 64)
            && self.mapped != Some(true)
            && self.body_occupied.is_none()
            && self.awake.is_none()
            && self.session_id.is_none()
            && self.watch_id.is_none()
            && self.root_id.is_none()
            && self.phase.is_none()
    }

    fn valid(&self) -> bool {
        [
            &self.part_id,
            &self.gesture,
            &self.session_id,
            &self.awake,
            &self.scene,
            &self.stage,
            &self.hotspot,
            &self.phase,
            &self.root_id,
        ]
        .into_iter()
        .flatten()
        .all(|v| token(v))
            && self.part_id.is_some() == self.gesture.is_some()
            && self.member.unwrap_or(0) <= 64
            && self
                .phase
                .as_deref()
                .is_none_or(|p| matches!(p, "instant" | "start" | "renew" | "end" | "cancel"))
    }
}

fn signal(
    host: &super::State,
    snapshot: &Snapshot,
    event: &mut MindEvent,
    options: &mut Value,
) -> Result<(), String> {
    let id = &event.owner;
    let row = host
        .signals
        .authorized(event.at, id, &event.event_id)
        .ok_or("互动凭据已失效")?;
    if row.kind != event.kind {
        return Err("互动阶段不匹配".into());
    }
    event.subject.clone_from(&row.subject);
    event.role = Some(row.role.into());
    event.session_id.clone_from(&row.session_id);
    event.root_id = Some(row.root_id.clone());
    options["relationship"] = json!(row.relationship);
    if let Some(other) = event.subject.as_deref() {
        let unix = super::unix().saturating_mul(1000);
        let attitude = host.direction(id, other, unix);
        let memory = ai_fairy::social::memory::recall_before(
            snapshot,
            host.minds.current(id),
            other,
            attitude.as_ref(),
            event.at,
            unix,
            Some(&row.root_id),
        );
        options["memory"] =
            json!({"cooperation":memory.cooperation,"threat":memory.threat,"habit":row.habit});
    }
    // The social scheduler has already assigned the roles for this encounter.
    options["blocked"] = json!("social-reservation");
    Ok(())
}

#[allow(clippy::too_many_arguments)]
#[tauri::command]
pub(crate) async fn report_psychology_fact(
    window: WebviewWindow,
    id: String,
    visual_revision: u64,
    revision: u64,
    catalog_revision: u64,
    kind: String,
    event_id: String,
    detail: Fact,
) -> Result<Value, String> {
    let gate = window.state::<tauri::async_runtime::Mutex<()>>();
    let _guard = gate.lock().await;
    verify_opening(&window, &id, visual_revision)?;
    let main = window.label() == super::MAIN;
    let scene = main
        && matches!(
            kind.as_str(),
            "pet.idle" | "pet.summon" | "pet.play" | "pet.head" | "pet.land" | "pet.interaction"
        );
    let work = kind.starts_with("work.") || kind.starts_with("chat.");
    let allowed = if main {
        scene || work || kind == "pet.arrive"
    } else {
        kind.starts_with("social.")
            || kind.starts_with("touch.")
            || kind.starts_with("attention.")
            || kind.starts_with("lift.")
    };
    if !allowed
        || !detail.valid()
        || (detail.part_id.is_some()
            && (!scene || !matches!(kind.as_str(), "pet.head" | "pet.interaction")))
        || (detail.awake.is_some() && kind != "pet.idle")
        || !token(&kind)
        || crate::follow::muted(window.app_handle())
        || !window
            .state::<crate::packs::Packs>()
            .current_catalog(catalog_revision)
    {
        return Err("不可用的事件或执行窗口".into());
    }
    let (event_id, phase_pose) = if work {
        if detail.session_id.is_some() || detail.root_id.is_some() || detail.phase.is_some() {
            return Err("非法阶段覆盖".into());
        }
        crate::adapters::work::claim_phase(&window, &id, &kind, &event_id)?
    } else {
        (event_id, false)
    };
    let life = window.state::<Life>();
    let mut host = life.lock().unwrap();
    let at = now(&host);
    let snapshot = host.psychology.as_ref().ok_or(STORAGE)?.read(&id);
    let open = host.openings.get(&id).ok_or("场景未加载")?;
    open.check(revision, catalog_revision, visual_revision)?;
    let prefs = host.config.prefs(&id);
    if snapshot.revision != revision || prefs.paused || host.config.pause_until > super::unix() {
        return Err("本只配置已变化或暂停".into());
    }
    let mut event = MindEvent::new(&id, &kind, &event_id, at);
    event.revision = Some(revision);
    event.session_id = single::session(
        &kind,
        &event_id,
        detail.session_id.as_deref(),
        detail.watch_id,
    )?;
    if detail.root_id.is_some()
        || detail.phase.is_some()
        || (kind == "pet.land"
            && event.session_id.is_some()
            && (!prefs.lift_motion
                || detail.member.unwrap_or(0) != 0
                || !matches!(detail.stage.as_deref(), Some("land" | "dizzy"))))
    {
        return Err("不可覆盖事件阶段或握持轮次".into());
    }
    let mut options = json!({"tracking":tracking(&snapshot),"catalogRevision":catalog_revision,"visualRevision":visual_revision,"intensity":0});
    if event.source == "social" {
        signal(&host, &snapshot, &mut event, &mut options)?
    }
    if !permits(&host, &id, &event) {
        return Err("此事件当前不可用".into());
    }
    if event.source == "social" && event.subject.is_none() && event.session_id.is_none() {
        event.session_id = event.root_id.as_ref().map(|root| format!("social-{root}"));
    }
    let policy = effective(&host, &id, &snapshot);
    let mut module = policy["module"].clone();
    let touch = scene && detail.window_touch(&kind);
    let mut detail = json!(detail);
    if snapshot.enabled && detail["partId"].is_string() {
        if let Some(mind) = host
            .minds
            .projected(&id, &module, at, revision, false)
            .state
        {
            detail["activeEmotions"] = json!(mind.active_emotions());
        }
    }
    let active = snapshot.enabled && kind != "pet.interaction";
    let first = if active {
        host.minds
            .check_event(&event, &module, revision, at, &options)?
    } else {
        if event.phase != "instant" {
            return Err("基础场景不支持租约".into());
        }
        true
    };
    let open = host.openings.get_mut(&id).ok_or(STORAGE)?;
    if first {
        open.admit(&event_id, at)?;
    }
    if work {
        options["targets"] = Value::Array(
            open.targets
                .as_array()
                .into_iter()
                .flatten()
                .filter(|r| {
                    r["sourceId"] == "builtin"
                        && r["actionId"]
                            .as_str()
                            .is_some_and(|s| s.starts_with("core:"))
                })
                .cloned()
                .collect(),
        );
        if !phase_pose
            || detail["bodyOccupied"] != false
            || !matches!(kind.as_str(), "work.started" | "work.running")
        {
            options["blocked"] = json!("body-occupied");
        }
    } else if scene {
        options["targets"] = open.targets.clone()
    } else {
        options["blocked"] = json!("feedback-only");
    }
    let handoff = host.single.stage(&event, &module)?;
    let choose = if let Some((_, expressed)) = &handoff {
        // Acknowledged release only. Recheck the normal scene gate and reserve
        // this instant without drawing from a second pet.land pool.
        let mut landing = detail.clone();
        landing["mapped"] = json!(true);
        host.single.prepare(&id, &kind, at, &landing, &mut module)?;
        if *expressed {
            options["blocked"] = json!("already-expressed");
        }
        true
    } else {
        scene && first && host.single.prepare(&id, &kind, at, &detail, &mut module)?
    };
    // Consume the shared opportunity before checking local limits. A blocked
    // interval cannot be replayed by a remounted renderer or another copy.
    if kind == "pet.idle" {
        if let Err(reason) = host.psychology.as_ref().ok_or(STORAGE)?.idle_permit(&id) {
            let version = host.minds.current(&id).map_or(0, |s| s.version);
            if tracking(&snapshot)
                && host.minds.trace(
                    &id,
                    at,
                    json!({
                        "traceId":format!("idle-{at}"),"at":at,"kind":"pet.idle","source":"clock",
                        "stage":"decision","reason":reason,"before":version,"after":version
                    }),
                )
            {
                drop(host);
                notify(&window);
            }
            return Ok(
                json!({"kind":kind,"revision":revision,"catalogRevision":catalog_revision,
                "reason":reason,"version":version}),
            );
        }
    }
    if scene && !choose {
        options["blocked"] = json!("base-scene")
    }
    // Touch round selection and appraisal use the same pre-event snapshot.
    let mut response = Value::Null;
    if first && !main && event.source != "social" {
        let mind = if active {
            host.minds
                .projected(&id, &module, at, revision, false)
                .state
                .map(|s| s.feedback())
                .unwrap_or_default()
        } else {
            Value::Null
        };
        response = single::react(
            &mut host.single,
            &id,
            &kind,
            at,
            &policy,
            &mind,
            &detail,
            &snapshot,
            &prefs,
        );
        if kind.starts_with("touch.") {
            if response.is_null() {
                return Err("本轮输入已失效".into());
            }
            if let Some(n) = single::take_round(&mut response, &mut options) {
                event.session_id = Some(format!("round-{n}"));
            } else if let Some(n) = detail["watchId"].as_u64() {
                event.session_id = Some(format!("watch-{n}"));
            }
        }
    }
    let result = if let Some((original, _)) = handoff {
        host.minds
            .handoff(&original, &module, revision, at, &options)?
    } else if active {
        host.minds.report(&event, &module, revision, at, &options)?
    } else {
        Value::Null
    };
    if event.source == "social" {
        host.signals.consume(&id, &event)
    }
    let decision = &result["decision"];
    let mut plan = json!({"kind":kind,"revision":revision,"catalogRevision":catalog_revision,
        "reason":decision["reason"].as_str().unwrap_or("inactive"),"version":result["version"].as_u64().unwrap_or(0)});
    if let Some(chosen) = decision.get("chosen") {
        let mut variant = chosen["variant"].clone();
        if let Some(mind) = host.minds.current(&id) {
            plan["voice"] = super::voice_preview::freeze(&variant, mind)
        }
        if let Some(obj) = variant.as_object_mut() {
            obj.remove("voice");
        }
        plan["chosen"] =
            json!({"intentId":chosen["intentId"],"target":chosen["target"],"variant":variant});
        plan["decisionId"] = decision["decisionId"].clone();
    }
    if first && scene && (!choose || plan.get("chosen").is_some()) {
        host.single.scene(&id, &kind, at, &detail, &mut plan);
    } else if !response.is_null() {
        plan["single"] = response;
    }
    if let Some(key) = plan["decisionId"].as_str() {
        if work {
            // Suggestions never earn completion credit.
            host.minds.invalidate(&id, at);
            plan.as_object_mut().unwrap().remove("decisionId");
        } else {
            host.openings.get_mut(&id).ok_or(STORAGE)?.pending.insert(
                key.into(),
                Ticket {
                    idle: kind == "pet.idle",
                    touch: if first && touch {
                        window
                            .try_state::<crate::core::affinity::Store>()
                            .and_then(|store| store.stamp(&id, &event_id))
                    } else {
                        None
                    },
                    window: window.label().into(),
                    until: at + 3000,
                    actual: plan["chosen"].get("target").map(|t| Target {
                        source_id: t["sourceId"].as_str().unwrap_or_default().into(),
                        action_id: t["actionId"].as_str().unwrap_or_default().into(),
                    }),
                },
            );
        }
    }
    drop(host);
    if tracking(&snapshot) {
        notify(&window)
    }
    Ok(plan)
}

#[derive(Deserialize, Serialize, PartialEq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct Target {
    source_id: String,
    action_id: String,
}

#[allow(clippy::too_many_arguments)]
#[tauri::command]
pub(crate) async fn acknowledge_psychology(
    window: WebviewWindow,
    id: String,
    visual_revision: u64,
    revision: u64,
    catalog_revision: u64,
    decision_id: String,
    stage: String,
    actual: Option<Target>,
    voice: Option<VoiceReport>,
) -> Result<bool, String> {
    let gate = window.state::<tauri::async_runtime::Mutex<()>>();
    let _guard = gate.lock().await;
    verify_opening(&window, &id, visual_revision)?;
    if let Some(report) = voice {
        main_only(&window)?;
        if stage != "voice"
            || actual.is_some()
            || !window
                .state::<crate::packs::Packs>()
                .current_catalog(catalog_revision)
        {
            return Ok(false);
        }
        let life = window.state::<Life>();
        let mut host = life.lock().unwrap();
        host.openings.get(&id).ok_or("场景未加载")?.check(
            revision,
            catalog_revision,
            visual_revision,
        )?;
        let at = now(&host);
        let recorded =
            verify_config(&host, &id, revision)? && host.minds.voice(&id, at, &decision_id, report);
        drop(host);
        if recorded {
            notify(&window);
        }
        return Ok(recorded);
    }
    if !matches!(stage.as_str(), "playing" | "completed" | "cancelled")
        || (stage != "cancelled"
            && (crate::follow::muted(window.app_handle())
                || !window
                    .state::<crate::packs::Packs>()
                    .current_catalog(catalog_revision)))
    {
        return Ok(false);
    }
    let life = window.state::<Life>();
    let (tracked, write, touch) = {
        let mut host = life.lock().unwrap();
        let at = now(&host);
        let open = host.openings.get(&id).ok_or("场景未加载")?;
        open.check(revision, catalog_revision, visual_revision)?;
        if !open
            .pending
            .get(&decision_id)
            .is_some_and(|ticket| ticket.accepts(window.label(), at, &stage, actual.as_ref()))
        {
            return Ok(false);
        }
        if stage != "cancelled"
            && (host.config.prefs(&id).paused || host.config.pause_until > super::unix())
        {
            return Ok(false);
        }
        let snapshot = host.psychology.as_ref().ok_or(STORAGE)?.read(&id);
        if snapshot.revision != revision {
            return Ok(false);
        }
        // The local day/window can change while assets load. A ticket is bound
        // to its issuing scene, never to a member id or a client-supplied type.
        let debit = if stage == "playing" && open.pending.get(&decision_id).is_some_and(|t| t.idle)
        {
            let Ok(next) = host.psychology.as_ref().ok_or(STORAGE)?.idle_permit(&id) else {
                return Ok(false);
            };
            next
        } else {
            None
        };
        if decision_id.starts_with("scene-") {
            if !host.single.receipt(&id, &decision_id, &stage, at) {
                return Ok(false);
            }
            if snapshot.enabled && stage == "playing" {
                if let Some(effect) = host.single.part_effect(&id, &decision_id) {
                    let policy = effective(&host, &id, &snapshot);
                    host.minds
                        .part_started(&id, &policy["module"], revision, at, effect);
                }
            }
        } else {
            if stage != "cancelled" && actual.is_none() {
                return Ok(false);
            }
            let policy = effective(&host, &id, &snapshot);
            let mut options = json!({"tracking":tracking(&snapshot),"catalogRevision":catalog_revision,
            "visualRevision":visual_revision,"voiceReceipt":window.label() == super::MAIN});
            if let Some(actual) = actual {
                options["actual"] = json!(actual)
            }
            host.minds.ack(
                &id,
                &policy["module"],
                revision,
                at,
                &decision_id,
                &stage,
                &options,
            )?;
            host.single.receipt(&id, &decision_id, &stage, at);
        }
        let open = host.openings.get_mut(&id).ok_or(STORAGE)?;
        let touch = if stage == "playing" {
            open.pending
                .get_mut(&decision_id)
                .and_then(|ticket| ticket.started(at))
        } else {
            open.pending.remove(&decision_id);
            None
        };
        // Both native controllers reject repeated starts before reaching here.
        let write = debit.and_then(|usage| host.psychology.as_mut()?.idle_started(&id, usage));
        (tracking(&snapshot), write, touch)
    };
    drop(_guard);
    if let Some(touch) = touch {
        touch.settle(window.app_handle().clone());
    }
    if let Some(write) = write {
        // A first frame already happened. A persistence fault must not turn
        // that receipt into a cancellation or refund its in-memory count.
        if !matches!(
            tauri::async_runtime::spawn_blocking(move || write.commit()).await,
            Ok(Ok(()))
        ) {
            eprintln!("空闲次数未能写入磁盘，本次运行仍按已起播处理");
        }
    }
    if tracked {
        notify(&window)
    }
    Ok(true)
}

#[tauri::command]
pub(crate) fn clear_psychology_traces(window: WebviewWindow, id: String) -> Result<(), String> {
    require_pet(&window, &id)?;
    window
        .state::<Life>()
        .lock()
        .unwrap()
        .minds
        .clear_traces(&id);
    notify(&window);
    Ok(())
}

// No object held by the coordinator enters the SQLite worker. A competing
// settlement may change a revision while the worker runs. Retry clipping on
// the latest data once, but never retry an explicit reset against a new row.
async fn reconcile(window: &WebviewWindow, id: &str) -> Result<(), String> {
    let life = window.state::<Life>();
    for _ in 0..2 {
        let job = {
            let state = life.lock().unwrap();
            let Some(book) = state.book.as_ref().filter(|_| state.config.memory) else {
                return Ok(());
            };
            let current = state.psychology.as_ref().ok_or(STORAGE)?.read(id);
            book.prepare_development(id, &current).map_err(|_| GROWTH)?
        };
        let Some(job) = job else { return Ok(()) };
        let update = tauri::async_runtime::spawn_blocking(move || job.commit())
            .await
            .map_err(|_| GROWTH)?
            .map_err(|_| GROWTH)?;
        let mut state = life.lock().unwrap();
        if state
            .book
            .as_mut()
            .is_some_and(|b| b.publish_development(update))
        {
            state.refresh_growth(id);
            return Ok(());
        }
    }
    Err(GROWTH.into())
}

const GROWTH: &str = "成长记录已变化或暂不可用，请重新读取";

#[tauri::command]
pub(crate) async fn reset_psychology_growth(
    window: WebviewWindow,
    id: String,
    expected_revision: u64,
    growth_revision: u64,
    scope: String,
) -> Result<ai_fairy::bonds::GrowthView, String> {
    main_only(&window)?;
    let _guard = crate::core::RECIPE_WRITES.try_lock().map_err(|_| GROWTH)?;
    require_pet(&window, &id)?;
    let life = window.state::<Life>();
    let job = {
        let state = life.lock().unwrap();
        if !state.config.memory
            || state.psychology.as_ref().ok_or(STORAGE)?.read(&id).revision != expected_revision
        {
            return Err("本只配置或记忆权限已变化，请重新读取".into());
        }
        state
            .book
            .as_ref()
            .ok_or(STORAGE)?
            .prepare_reset(&id, growth_revision, &scope)
            .map_err(|_| GROWTH)?
    };
    let update = tauri::async_runtime::spawn_blocking(move || job.commit())
        .await
        .map_err(|_| GROWTH)?
        .map_err(|_| GROWTH)?;
    let result = {
        let mut state = life.lock().unwrap();
        let book = state.book.as_mut().ok_or(STORAGE)?;
        if !book.publish_development(update) {
            return Err(GROWTH.into());
        }
        let view = book.development(&id);
        state.refresh_growth(&id);
        if !state.config.memory {
            return Err(GROWTH.into());
        }
        state.retire(window.app_handle(), &id);
        view
    };
    changed(window.app_handle());
    Ok(result)
}

use crate::core::chat::sentiment::{self, Categories, Options, Projection};

pub(crate) fn summary(window: &WebviewWindow, id: &str, options: Options) -> Option<Projection> {
    let life = window.try_state::<Life>()?;
    let host = life.lock().ok()?;
    let config = host.psychology.as_ref()?.active(id)?;
    sentiment::describe(id, config, host.minds.current(id), now(&host), options)
}

pub(crate) fn summary_revision(window: &WebviewWindow, id: &str) -> Option<(u64, u64)> {
    let life = window.try_state::<Life>()?;
    let host = life.lock().ok()?;
    let config = host.psychology.as_ref()?.active(id)?;
    Some((
        config.revision,
        host.minds.current(id).map_or(0, |s| s.version),
    ))
}

pub(crate) fn summary_trace(
    window: &WebviewWindow,
    id: &str,
    reason: &'static str,
    fields: Categories,
) {
    let Some(life) = window.try_state::<Life>() else {
        return;
    };
    let Ok(mut host) = life.lock() else { return };
    let Some(config) = host
        .psychology
        .as_ref()
        .and_then(|s| s.active(id))
        .filter(|c| tracking(c))
    else {
        return;
    };
    let revision = config.revision;
    let version = host.minds.current(id).map_or(0, |s| s.version);
    let at = now(&host);
    let trace = serde_json::json!({
        "traceId":format!("summary-{at}"), "at":at,"kind":"chat.thinking","source":"work",
        "stage":"decision","reason":reason,"before":version,"after":version,
        "metrics":{"revision":revision,"summaryTrait":u8::from(fields.public_trait),
            "summaryFeelings":fields.feelings,"summaryEvent":u8::from(fields.visible_event)}
    });
    if host.minds.trace(id, at, trace) {
        drop(host);
        let _ = window.emit_to(super::MAIN, "psychology-state-changed", ());
    }
}

#[cfg(test)]
mod boundary_tests {
    use super::*;

    #[test]
    fn hiding_ends_gestures_but_a_frame_gap_preserves_them_with_or_without_a_recipe() {
        use super::super::{coordinator, Config, Preferences};
        for enabled in [false, true] {
            let mut host = coordinator(Default::default(), Config::default(), None, None);
            let profile = Snapshot {
                revision: 7,
                enabled,
                module: Some(json!({"behavior":{"patience":13}})),
                ..Default::default()
            };
            let effective = resolve(&profile, &Value::Null);
            let prefs = Preferences {
                touch_mood: true,
                ..Default::default()
            };
            let poke = |host: &mut super::super::State, at| {
                single::react(
                    &mut host.single,
                    "fox",
                    "touch.poke.confirmed",
                    at,
                    &effective,
                    &Value::Null,
                    &Value::Null,
                    &profile,
                    &prefs,
                )["touch"]
                    .clone()
            };
            let mut lift = MindEvent::new("fox", "lift.start", "start", 1);
            lift.session_id = Some("held".into());
            let mut land = MindEvent::new("fox", "pet.land", "land", 1000);
            land.session_id = lift.session_id.clone();
            host.single.stage(&lift, &effective["module"]).unwrap();
            assert_eq!(poke(&mut host, 100)["count"], 1);
            host.single.frame_gap("fox");
            assert!(activity_edge(&mut host, "fox", 6, &profile, Activity::Offline).is_err());
            assert_eq!(poke(&mut host, 200)["count"], 2);
            assert!(host.single.watch("fox", 1, 300).is_some());
            activity_edge(&mut host, "fox", 7, &profile, Activity::Offline).unwrap();
            activity_edge(&mut host, "fox", 7, &profile, Activity::Awake).unwrap();
            assert!(host.single.stage(&land, &effective["module"]).is_err());
            assert!(host.single.watch("fox", 2, 1000).is_none());
            let first = poke(&mut host, 1100);
            assert_eq!(first["count"], 1);
            assert_eq!(first["round"], 2);
            assert!(first["mood"].is_null());
            for i in 2..=13 {
                assert_eq!(poke(&mut host, 1100 + i * 100)["count"], i);
            }
            activity_edge(&mut host, "fox", 7, &profile, Activity::Offline).unwrap();
            activity_edge(&mut host, "fox", 7, &profile, Activity::Awake).unwrap();
            let next = poke(&mut host, 2500);
            assert_eq!(next["count"], 1);
            assert_eq!(next["round"], 3);
            assert!(next["mood"].is_null());
        }
    }

    #[tokio::test]
    async fn catalogue_refresh_waits_for_capacity_and_releases_cancelled_waiters() {
        let slots = tokio::sync::Semaphore::new(1);
        let first = opening_slot(&slots).await.unwrap();
        {
            let queued = opening_slot(&slots);
            tokio::pin!(queued);
            tokio::select! {
                biased;
                _ = &mut queued => panic!("a busy index must not lose a subscription"),
                _ = tokio::task::yield_now() => {}
            }
        }
        let next = opening_slot(&slots);
        tokio::pin!(next);
        tokio::select! {
            biased;
            _ = &mut next => panic!("the original load still owns the slot"),
            _ = tokio::task::yield_now() => {}
        }
        drop(first);
        drop(next.await.unwrap());
        assert_eq!(slots.available_permits(), 1);
        slots.close();
        assert!(opening_slot(&slots).await.is_err());
    }

    #[test]
    fn facts_are_closed_and_openings_do_not_admit_cross_revision_replays() {
        for key in [
            "state",
            "role",
            "subject",
            "owner",
            "chance",
            "weight",
            "reward",
            "seed",
            "settings",
            "catalogRevision",
            "intensity",
            "permissions",
            "activeEmotions",
            "emotion",
            "whenEmotion",
            "action",
            "line",
            "lineId",
            "ruleId",
        ] {
            assert!(serde_json::from_value::<Fact>(json!({(key): 1})).is_err());
        }
        let mut contact: Fact = serde_json::from_value(json!({
            "scene":"head", "stage":"head", "member":0, "hotspot":"ear",
            "partId":"ear-left", "gesture":"tap"
        }))
        .unwrap();
        assert!(contact.valid() && contact.window_touch("pet.head"));
        contact.gesture = None;
        assert!(!contact.valid());
        let mut opening = Opening {
            revision: 3,
            catalog: 6,
            visual: 9,
            ..Default::default()
        };
        assert!(opening.check(3, 6, 9).is_ok());
        for (r, c, v) in [(2, 6, 9), (3, 5, 9), (3, 6, 8)] {
            assert!(opening.check(r, c, v).is_err())
        }
        assert!(opening.admit("gesture-1", 0).is_ok());
        assert!(opening.admit("gesture-1", 1).is_err());
        assert!(opening.admit("..", 2).is_err());
        for n in 2..=512 {
            opening.admit(&format!("gesture-{n}"), 3).unwrap()
        }
        assert!(opening.admit("full", 4).is_err());
        assert!(opening.admit("new", 60004).is_ok());
    }

    #[test]
    fn affinity_accepts_confirmed_part_drags_on_head_and_body_but_not_flight_phases() {
        for gesture in ["grip", "release"] {
            let mut contact = Fact {
                scene: Some("head".into()),
                stage: Some("head".into()),
                member: Some(0),
                specific: Some(true),
                part_id: Some("crown".into()),
                gesture: Some(gesture.into()),
                hotspot: Some("forehead".into()),
                ..Fact::default()
            };
            assert!(contact.window_touch("pet.head"), "{gesture}");
            assert!(!contact.window_touch("pet.interaction"));
            contact.mapped = Some(true);
            assert!(!contact.window_touch("pet.head"));
            contact.mapped = None;
            contact.session_id = Some("lift-1".into());
            assert!(!contact.window_touch("pet.head"));
            contact.session_id = None;
            contact.part_id = None;
            assert!(!contact.window_touch("pet.head"));
            contact.part_id = Some("body".into());
            contact.hotspot = Some("belly".into());
            contact.stage = Some("body".into());
            contact.scene = Some("play".into());
            assert!(contact.window_touch("pet.interaction"), "{gesture}");
            for phase in [
                "lift",
                "release",
                "airborne",
                "falling",
                "collision",
                "land",
            ] {
                contact.stage = Some(phase.into());
                assert!(!contact.window_touch("pet.interaction"), "{phase}");
            }
        }
        let mut head = Fact {
            scene: Some("head".into()),
            stage: Some("head".into()),
            member: Some(0),
            specific: Some(true),
            ..Fact::default()
        };
        assert!(!head.window_touch("pet.head"));
        head.part_id = Some("ear-left".into());
        for gesture in ["tap", "bogus"] {
            head.gesture = Some(gesture.into());
            assert!(!head.window_touch("pet.head"));
        }
    }

    #[test]
    fn affinity_only_accepts_real_window_touch_shapes_and_an_acknowledged_start_once() {
        let mut head = Fact {
            scene: Some("head".into()),
            stage: Some("head".into()),
            member: Some(0),
            ..Fact::default()
        };
        assert!(head.window_touch("pet.head"));
        assert!(!head.window_touch("touch.poke.confirmed"));
        assert!(!head.window_touch("pet.interaction"));
        head.stage = None;
        assert!(!head.window_touch("pet.head")); // house preview
        let mut body = Fact {
            scene: Some("play".into()),
            stage: Some("body".into()),
            specific: Some(true),
            member: Some(2),
            ..Fact::default()
        };
        assert!(body.window_touch("pet.interaction"));
        body.stage = Some("land".into());
        assert!(!body.window_touch("pet.interaction"));
        let mut caption = Ticket {
            idle: false,
            touch: Some(crate::core::affinity::tests::stamp()),
            window: super::super::MAIN.into(),
            until: 3000,
            actual: None,
        };
        assert!(!caption.accepts("pet-1", 2500, "playing", None));
        assert!(!caption.accepts(super::super::MAIN, 3000, "playing", None));
        assert!(caption.accepts(super::super::MAIN, 2999, "playing", None));
        assert!(caption.started(2999).is_some());
        assert!(caption.started(3000).is_none());
    }

    #[test]
    fn only_the_issuing_window_can_ack_the_approved_media_before_expiry() {
        let target = |name: &str| Target {
            source_id: "builtin".into(),
            action_id: name.into(),
        };
        let ticket = Ticket {
            idle: false,
            touch: None,
            window: "pet-1".into(),
            until: 3000,
            actual: Some(target("core:happy")),
        };
        assert!(ticket.accepts("pet-1", 2999, "playing", Some(&target("core:happy"))));
        assert!(!ticket.accepts("pet-2", 2999, "playing", Some(&target("core:happy"))));
        assert!(!ticket.accepts("pet-1", 3000, "playing", Some(&target("core:happy"))));
        assert!(!ticket.accepts("pet-1", 2999, "playing", Some(&target("core:idle"))));
        assert!(!ticket.accepts("pet-1", 2999, "completed", None));
        assert!(ticket.accepts("pet-1", 2999, "cancelled", None));
    }

    #[test]
    fn diagnostics_use_pages_and_remove_private_partner_ids() {
        use ai_fairy::psychology::state::{initial, Host};
        let policy = json!({"traits":{}});
        let mut host = Host::simulation(initial("alpha", &policy, 1, 0), 7);
        let mut event = MindEvent::new("alpha", "social.cooperation.completed", "e", 1);
        event.subject = Some("private-buddy".into());
        event.role = Some("initiator".into());
        host.report(&event, &policy, 1, 1, &json!({"tracking":true}))
            .unwrap();
        for i in 2..32 {
            let e = MindEvent::new("alpha", "pet.head", &format!("tap-{i}"), i);
            host.report(&e, &policy, 1, i, &json!({"tracking":true}))
                .unwrap();
        }
        let read = |before| diagnostics(host.projected("alpha", &policy, 32, 1, true), before);
        let page = read(None);
        assert_eq!(page["traces"].as_array().unwrap().len(), 20);
        assert!(!page.to_string().contains("private-buddy"));
        let previous = read(Some(page["cursor"].as_u64().unwrap() as usize));
        assert_ne!(page["traces"], previous["traces"]);
        for _ in 0..100 {
            assert_eq!(page, read(None))
        }
    }
}
