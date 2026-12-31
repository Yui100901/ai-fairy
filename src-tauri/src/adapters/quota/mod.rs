//! Common discovery and dispatch for runtime, local status and subscription providers.
//! An opaque source ID never grants a chat capability or accepts a path/URL.
mod bailian;
mod claude;
mod glm;
mod model;
mod percentage;
mod runtime;

use super::{bridge::main_only, locations, Fault, Processes, Runtime};
use crate::core::Profiles;
pub(crate) use claude::run_if_requested as run_statusline_if_requested;
pub(crate) use model::{ReadError, Snapshot};
use percentage::percentage;
use serde::{Deserialize, Serialize};
use std::time::Duration;
use tauri::{
    async_runtime::{spawn_blocking, Mutex},
    State, WebviewWindow,
};
use tokio::time::timeout;

#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct QuotaItem {
    pub(crate) id: String,
    pub(crate) group: String,
    pub(crate) window: String,
    pub(crate) unit: &'static str,
    pub(crate) currency: Option<String>,
    pub(crate) remaining: Option<f64>,
    pub(crate) reset_at: Option<u64>,
}

// Keep the wire value a single string for both chat notifications and reads.
// Plan-only providers can never be deserialized as a chat Runtime.
#[derive(Clone, Copy, Debug, Serialize, PartialEq, Eq)]
#[serde(untagged)]
pub(crate) enum QuotaAdapter {
    Runtime(Runtime),
    Plan(Plan),
}

#[derive(Clone, Copy, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub(crate) enum Plan {
    Claude,
    Qwen,
    Glm,
    Zai,
}

// Serde's default enum visitor also accepts object-shaped variants. IPC
// accepts only the same flat strings we emit in snapshots.
impl<'de> Deserialize<'de> for QuotaAdapter {
    fn deserialize<D: serde::Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        use serde::de::value::StrDeserializer;
        let id = String::deserialize(deserializer)?;
        let input = || StrDeserializer::<D::Error>::new(&id);
        Runtime::deserialize(input())
            .map(Self::Runtime)
            .or_else(|_| Plan::deserialize(input()).map(Self::Plan))
            .map_err(|_| serde::de::Error::custom("unknown quota source"))
    }
}

impl QuotaAdapter {
    pub(crate) const ALL: [Self; 7] = [
        Self::Runtime(Runtime::Codex),
        Self::Runtime(Runtime::Antigravity),
        Self::Runtime(Runtime::Dsh),
        Self::Plan(Plan::Claude),
        Self::Plan(Plan::Qwen),
        Self::Plan(Plan::Glm),
        Self::Plan(Plan::Zai),
    ];

    // Discovery performs local checks only. The result says which sources
    // can be attempted, not that a subscription is present.
    async fn available(self, window: &WebviewWindow, profiles: &Profiles) -> Result<bool, Fault> {
        match self {
            Self::Runtime(runtime) => {
                if runtime == Runtime::Dsh && profiles.dsh_balance_owners().is_empty() {
                    return Ok(false);
                }
                Ok(locations::options(locations::dir(window)?, runtime)
                    .await
                    .is_ok_and(|paths| !paths.is_empty()))
            }
            Self::Plan(plan) => spawn_blocking(move || match plan {
                Plan::Claude => claude::available(),
                Plan::Qwen => bailian::available(),
                Plan::Glm | Plan::Zai => glm::available(plan == Plan::Zai),
            })
            .await
            .map_err(|_| Fault::Failed),
        }
    }

    // Runtime reads share a gate with diagnostics and program selection.
    // An unrelated plan must not block a chat or another provider.
    fn gate(self) -> &'static Mutex<()> {
        static CLAUDE: Mutex<()> = Mutex::const_new(());
        static QWEN: Mutex<()> = Mutex::const_new(());
        static GLM: Mutex<()> = Mutex::const_new(());
        static ZAI: Mutex<()> = Mutex::const_new(());
        match self {
            Self::Runtime(runtime) => locations::gate(runtime),
            Self::Plan(Plan::Claude) => &CLAUDE,
            Self::Plan(Plan::Qwen) => &QWEN,
            Self::Plan(Plan::Glm) => &GLM,
            Self::Plan(Plan::Zai) => &ZAI,
        }
    }

    pub(crate) async fn read(
        self,
        window: &WebviewWindow,
        processes: &Processes,
        watch_id: Option<u32>,
        pet_id: Option<&str>,
    ) -> Result<Snapshot, ReadError> {
        if pet_id.is_some() && self != Self::Runtime(Runtime::Dsh) {
            return Err(Fault::Restricted.into());
        }
        let _guard = self.gate().try_lock().map_err(|_| Fault::Busy)?;
        let plan = match self {
            Self::Runtime(runtime) => {
                return runtime::read(window, processes, runtime, watch_id, pet_id).await
            }
            Self::Plan(plan) => plan,
        };
        let items = match plan {
            Plan::Claude => {
                let (observed_at, items) = spawn_blocking(claude::read)
                    .await
                    .map_err(|_| Fault::Failed)??;
                // Rereading a local file must never extend its lifetime.
                let mut result = Snapshot::new(self, None, items);
                result.observed_at = observed_at;
                return Ok(result);
            }
            Plan::Qwen => timeout(Duration::from_secs(10), bailian::read(processes)).await,
            Plan::Glm | Plan::Zai => {
                timeout(Duration::from_secs(10), glm::read(plan == Plan::Zai)).await
            }
        }
        .map_err(|_| Fault::Timeout)??;
        Ok(Snapshot::new(self, None, items))
    }
}

/// Read just the selected source. No discovery across accounts, background
/// watcher or rendering of a login identifier in the standalone pet.
#[cfg(any(test, feature = "solo-host"))]
#[allow(dead_code)]
impl QuotaAdapter {
    pub(crate) async fn solo_read(
        self,
        window: &WebviewWindow,
        processes: &Processes,
    ) -> Result<serde_json::Value, Fault> {
        use tauri::Manager;
        // DSH requires a separately provisioned wallet plugin and owner.
        // A release cannot import these from an author's house.
        if self == Self::Runtime(Runtime::Dsh) {
            return Err(Fault::PluginMissing);
        }
        let profiles = window.try_state::<Profiles>().ok_or(Fault::Restricted)?;
        let _ = window
            .try_state::<ai_fairy::session::Sessions>()
            .ok_or(Fault::Restricted)?;
        if !self.available(window, &profiles).await? {
            return Err(Fault::Missing);
        }
        let snapshot = self
            .read(window, processes, None, None)
            .await
            .map_err(|e| match e {
                ReadError::Failure(f) | ReadError::Confirmed { reason: f, .. } => f,
            })?;
        let mut view = serde_json::to_value(snapshot).map_err(|_| Fault::Invalid)?;
        view.as_object_mut()
            .ok_or(Fault::Invalid)?
            .remove("accountRef");
        Ok(view)
    }
}

#[tauri::command]
pub(crate) async fn quota_sources(
    window: WebviewWindow,
    profiles: State<'_, Profiles>,
) -> Result<Vec<QuotaAdapter>, Fault> {
    main_only(window.label())?;
    let mut found = Vec::new();
    for provider in QuotaAdapter::ALL {
        if provider
            .available(&window, &profiles)
            .await
            .unwrap_or(false)
        {
            found.push(provider);
        }
    }
    Ok(found)
}

#[tauri::command]
pub(crate) async fn read_quota(
    window: WebviewWindow,
    processes: State<'_, Processes>,
    runtime: QuotaAdapter,
    pet_id: Option<String>,
) -> Result<Snapshot, ReadError> {
    main_only(window.label())?;
    if runtime != QuotaAdapter::Runtime(Runtime::Dsh) || pet_id.is_none() {
        return Err(Fault::Restricted.into());
    }
    runtime
        .read(&window, &processes, None, pet_id.as_deref())
        .await
}

#[cfg(test)]
mod tests;
