//! Only the house may edit recipes. A pet window can read the copy belonging
//! to its registered original, never another pet or the author's preset shelf.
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
    let gate = window.state::<tauri::async_runtime::Mutex<()>>();
    let _guard = gate.lock().await;
    require_pet(&window, &id)?;
    let result = {
        let state = window.state::<Life>();
        let mut state = state.lock().unwrap();
        let store = state.psychology.as_mut().ok_or(STORAGE)?;
        let old = store.read(&id);
        let result = store.save(&id, expected_revision, enabled, module, local)?;
        if state.minds.configure(&id, &old, &result) {
            state.retire(window.app_handle(), &id);
        }
        with_progress(&state, &id, result)
    };
    changed(window.app_handle());
    Ok(result)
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
    let gate = window.state::<tauri::async_runtime::Mutex<()>>();
    let _guard = gate.lock().await;
    let state = window.state::<Life>();
    let mut state = state.lock().unwrap();
    state
        .psychology
        .as_mut()
        .ok_or(STORAGE)?
        .save_presets(expected_revision, presets)
}

use crate::core::PetId;
use ai_fairy::psychology::state::{Activity, Mind, MindEvent, View};
use tauri::Emitter;

fn tracking(snapshot: &Snapshot) -> bool {
    snapshot.enabled && snapshot.local["tracking"] == true
}

fn now(state: &super::State) -> u64 {
    state.origin.elapsed().as_millis() as u64
}

fn read_view(window: &WebviewWindow, id: &str, main: bool) -> Result<View, String> {
    let state = window.state::<Life>();
    let state = state.lock().unwrap();
    let store = state.psychology.as_ref().ok_or(STORAGE)?;
    let config = store.active(id);
    Ok(state.minds.view(
        id,
        now(&state),
        config.map_or_else(|| store.read(id).revision, |s| s.revision),
        main && config.is_some_and(tracking),
    ))
}

#[tauri::command]
pub(crate) fn read_psychology_state(window: WebviewWindow, id: String) -> Result<View, String> {
    require_pet(&window, &id)?;
    read_view(&window, &id, true)
}
#[tauri::command]
pub(crate) fn my_psychology_state(window: WebviewWindow) -> Result<View, String> {
    read_view(&window, pet_id(&window)?.as_str(), false)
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
    verify_config(&host, id, revision)?;
    let at = now(&host);
    let mode = if host.config.prefs(id).paused || host.config.pause_until > super::unix() {
        Activity::Offline
    } else {
        activity
    };
    host.minds.activity(id, at, mode);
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

#[allow(clippy::too_many_arguments)]
#[tauri::command]
pub(crate) async fn commit_psychology_state(
    window: WebviewWindow,
    id: String,
    revision: u64,
    visual_revision: u64,
    expected_version: u64,
    state: Mind,
    event: Option<MindEvent>,
    trace: Option<Value>,
) -> Result<u64, String> {
    let gate = window.state::<tauri::async_runtime::Mutex<()>>();
    let _guard = gate.lock().await;
    verify_opening(&window, &id, visual_revision)?;
    let muted = crate::follow::muted(window.app_handle());
    let life = window.state::<Life>();
    let mut host = life.lock().unwrap();
    let track = verify_config(&host, &id, revision)?;
    if muted
        || host.config.prefs(&id).paused
        || host.config.pause_until > super::unix()
        || event.as_ref().is_some_and(|e| !permits(&host, &id, e))
    {
        return Err("此事件当前不可用".into());
    }
    let at = now(&host);
    let version = host
        .minds
        .commit(&id, at, revision, expected_version, state, event.as_ref())?;
    if let Some(e) = event.as_ref().filter(|v| v.source == "social") {
        host.signals.consume(&id, e);
    }
    if track {
        if let Some(trace) = trace {
            host.minds.trace(&id, at, trace);
        }
        drop(host);
        notify(&window);
    }
    Ok(version)
}

#[tauri::command]
pub(crate) async fn trace_psychology(
    window: WebviewWindow,
    id: String,
    revision: u64,
    visual_revision: u64,
    trace: Value,
) -> Result<(), String> {
    let gate = window.state::<tauri::async_runtime::Mutex<()>>();
    let _guard = gate.lock().await;
    verify_opening(&window, &id, visual_revision)?;
    let life = window.state::<Life>();
    let mut host = life.lock().unwrap();
    let at = now(&host);
    if verify_config(&host, &id, revision)? && host.minds.trace(&id, at, trace) {
        drop(host);
        notify(&window);
    }
    Ok(())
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

#[tauri::command]
pub(crate) async fn reset_psychology_growth(
    window: WebviewWindow,
    id: String,
    expected_revision: u64,
    growth_revision: u64,
    scope: String,
) -> Result<ai_fairy::bonds::GrowthView, String> {
    main_only(&window)?;
    let gate = window.state::<tauri::async_runtime::Mutex<()>>();
    let _guard = gate.lock().await;
    require_pet(&window, &id)?;
    let result = {
        let life = window.state::<Life>();
        let mut state = life.lock().unwrap();
        if !state.config.memory
            || state.psychology.as_ref().ok_or(STORAGE)?.read(&id).revision != expected_revision
        {
            return Err("本只配置或记忆权限已变化，请重新读取".into());
        }
        state
            .book
            .as_mut()
            .ok_or(STORAGE)?
            .reset_development(&id, growth_revision, &scope)
            .map_err(|_| "成长记录已变化或暂不可用，请重新读取")?
    };
    changed(window.app_handle());
    Ok(result)
}
