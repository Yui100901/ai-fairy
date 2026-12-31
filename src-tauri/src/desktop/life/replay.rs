//! House-only rehearsal. The worker receives no AppHandle, desktop State,
//! filesystem handle, live clock, or permissions from the calling window.
use ai_fairy::psychology::replay::{cancel, Job};
use serde_json::Value;
use tauri::WebviewWindow;

#[tauri::command]
pub(crate) async fn simulate_psychology(
    window: WebviewWindow,
    job_id: String,
    request: Value,
) -> Result<Value, String> {
    super::main_only(&window)?;
    let job = Job::reserve(job_id)?;
    tauri::async_runtime::spawn_blocking(move || job.run(request))
        .await
        .map_err(|_| "试算任务已退出".to_owned())?
}

#[tauri::command]
pub(crate) fn cancel_psychology_simulation(
    window: WebviewWindow,
    job_id: String,
) -> Result<(), String> {
    super::main_only(&window)?;
    cancel(&job_id);
    Ok(())
}
