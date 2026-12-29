//! Plan-only sources are isolated from Runtime, chat, and account permissions.
use super::{
    bridge::main_only, claude_plan, extra_plans, locations, Fault, Processes, QuotaItem, Runtime,
};
use crate::core::Profiles;
use serde::Serialize;
use std::time::{Duration, SystemTime, UNIX_EPOCH};
use tauri::{
    async_runtime::{spawn_blocking, Mutex},
    State, WebviewWindow,
};

const PLANS: [&str; 4] = ["claude", "qwen", "glm", "zai"];
static LOCKS: [Mutex<()>; PLANS.len()] = [const { Mutex::const_new(()) }; PLANS.len()];

fn index(source: &str) -> Result<usize, Fault> {
    PLANS
        .iter()
        .position(|id| *id == source)
        .ok_or(Fault::Unsupported)
}

#[tauri::command]
pub(crate) async fn quota_sources(
    window: WebviewWindow,
    profiles: State<'_, Profiles>,
) -> Result<Vec<&'static str>, Fault> {
    main_only(window.label())?;
    let dir = locations::dir(&window)?;
    let mut found = Vec::new();
    for (id, runtime) in [
        ("codex", Runtime::Codex),
        ("antigravity", Runtime::Antigravity),
        ("dsh", Runtime::Dsh),
    ] {
        if runtime == Runtime::Dsh && !(profiles.dsh_enabled() && profiles.dsh_balance_enabled()) {
            continue;
        }
        if locations::options(dir.clone(), runtime)
            .await
            .is_ok_and(|paths| !paths.is_empty())
        {
            found.push(id);
        }
    }
    spawn_blocking(move || {
        for source in PLANS {
            let available = match source {
                "claude" => claude_plan::available(),
                _ => extra_plans::available(source),
            };
            if available {
                found.push(source);
            }
        }
        found
    })
    .await
    .map_err(|_| Fault::Failed)
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct PlanSnapshot {
    runtime: &'static str,
    account_ref: Option<String>,
    observed_at: u64,
    items: Vec<QuotaItem>,
}

#[tauri::command]
pub(crate) async fn read_plan(
    window: WebviewWindow,
    processes: State<'_, Processes>,
    source: String,
) -> Result<PlanSnapshot, Fault> {
    main_only(window.label())?;
    let slot = index(&source)?;
    let _guard = LOCKS[slot].try_lock().map_err(|_| Fault::Busy)?;
    let runtime = PLANS[slot];
    let (observed_at, items) = if runtime == "claude" {
        spawn_blocking(claude_plan::read)
            .await
            .map_err(|_| Fault::Failed)??
    } else {
        let items = tokio::time::timeout(
            Duration::from_secs(10),
            extra_plans::read(runtime, &processes),
        )
        .await
        .map_err(|_| Fault::Timeout)??;
        let observed_at = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map_err(|_| Fault::Invalid)?
            .as_millis() as u64;
        (observed_at, items)
    };
    Ok(PlanSnapshot {
        runtime,
        account_ref: None,
        observed_at,
        items,
    })
}

#[test]
fn no_chat_runtimes_paths_or_arbitrary_endpoints_in_plan_command() {
    for id in [
        "",
        "codex",
        "dsh",
        "grok",
        "../bl",
        "glm?key",
        "https://test.invalid",
        "QWEN",
    ] {
        assert_eq!(index(id), Err(Fault::Unsupported));
    }
    for (i, id) in PLANS.iter().enumerate() {
        assert_eq!(index(id), Ok(i));
    }
}
