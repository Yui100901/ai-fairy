//! Only the house may edit recipes. A pet window can read the copy belonging
//! to its registered original, never another pet or the author's preset shelf.
use super::{changed, main_only, pet_id, Life, Profiles};
use ai_fairy::psychology::state::resolve;
use ai_fairy::psychology::{validate, Library, Preset, Problem, Snapshot};
use serde_json::{json, Value};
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

fn snapshot(window: &WebviewWindow, id: &str) -> Result<Snapshot, String> {
    let state = window.state::<Life>();
    let state = state.lock().unwrap();
    Ok(state.psychology.as_ref().ok_or(STORAGE)?.read(id))
}

#[tauri::command]
pub(crate) fn read_psychology(window: WebviewWindow, id: String) -> Result<Snapshot, String> {
    require_pet(&window, &id)?;
    snapshot(&window, &id)
}

#[tauri::command]
pub(crate) fn my_psychology(window: WebviewWindow) -> Result<Snapshot, String> {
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
) -> Result<Snapshot, String> {
    main_only(&window)?;
    let _guard = crate::core::RECIPE_WRITES
        .try_lock()
        .map_err(|_| "正在更新配方或精灵名单，请稍后保存")?;
    require_pet(&window, &id)?;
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
    let result = {
        let state = window.state::<Life>();
        let mut state = state.lock().unwrap();
        let store = state.psychology.as_mut().ok_or(STORAGE)?;
        let was_enabled = store.active(&id).is_some();
        store.publish(writer, Some(&id))?;
        if was_enabled || enabled {
            state.retire(window.app_handle(), &id);
        }
        result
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
