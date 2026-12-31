//! A studio trial has no handle to a live scene, playback, speech or memory.
use super::{main_only, now, resolve, single, Life, PetId, Profiles};
use crate::packs::{
    interactions::{valid_gesture, Design},
    Packs,
};
use serde::Deserialize;
use serde_json::Value;
use tauri::{AppHandle, Manager, WebviewWindow};

const STALE: &str = "原件、形象或动作目录已变化，请重新试触";

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct Trial {
    pet_id: PetId,
    pack_id: String,
    visual_revision: u64,
    design: Option<Design>,
    zone_id: String,
    gesture: String,
}

impl Trial {
    fn check(&self, identity: Option<(u64, String, bool)>) -> Result<(), String> {
        if !identity.is_some_and(|(revision, look, _)| {
            revision == self.visual_revision && look == self.pack_id
        }) || self
            .design
            .as_ref()
            .is_some_and(|d| d.pack_id != self.pack_id)
        {
            return Err(STALE.into());
        }
        Ok(())
    }

    fn preview(self, app: &AppHandle) -> Result<Value, String> {
        if self.design.as_ref().is_some_and(|d| !d.bounded())
            || !(1..=64).contains(&self.zone_id.len())
            || !valid_gesture(&self.gesture)
        {
            return Err("试触草稿、区域或手势无效".into());
        }
        let profiles = app.state::<Profiles>();
        self.check(profiles.social_identity(self.pet_id))?;
        let owner = self.pet_id.as_str();
        let index = single::base_index(app, owner)?;
        if index.visual != self.visual_revision || index.profile["pack"] != self.pack_id {
            return Err(STALE.into());
        }
        let revision = index.revision;
        let packs = app.state::<Packs>();
        let active = active_emotions(app, owner);
        let reply = packs.preview_part(
            index,
            self.design.as_ref(),
            &self.zone_id,
            &self.gesture,
            &active,
            single::draw,
        )?;
        self.check(profiles.social_identity(self.pet_id))?;
        if !packs.current_catalog(revision) {
            return Err(STALE.into());
        }
        Ok(reply)
    }
}

fn active_emotions(app: &AppHandle, owner: &str) -> Vec<String> {
    let state = app.state::<Life>();
    let host = state.lock().unwrap();
    let Some(snapshot) = host.psychology.as_ref().and_then(|s| s.active(owner)) else {
        return Vec::new();
    };
    // Project a copy at the current instant. No event, activity edge, growth
    // reconciliation, or access to the memory book is needed for a trial.
    let policy = resolve(snapshot, &Value::Null);
    host.minds
        .projected(
            owner,
            &policy["module"],
            now(&host),
            snapshot.revision,
            false,
        )
        .state
        .map(|mind| mind.active_emotions().to_vec())
        .unwrap_or_default()
}

#[tauri::command]
pub(crate) async fn preview_part_reply(
    window: WebviewWindow,
    request: Trial,
) -> Result<Value, String> {
    main_only(&window)?;
    let app = window.app_handle().clone();
    // Bound disk work independently of the actual desktop opening queue.
    static LIMIT: tokio::sync::Semaphore = tokio::sync::Semaphore::const_new(2);
    let permit = LIMIT.try_acquire().map_err(|_| "试触处理中，请稍后重试")?;
    tauri::async_runtime::spawn_blocking(move || {
        let _guard = permit;
        request.preview(&app)
    })
    .await
    .map_err(|_| "试触暂不可用")?
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn trial_requires_a_current_owner_and_does_not_accept_external_input_or_emotion() {
        let raw = json!({"petId":"codex","packId":"pack","visualRevision":12,
            "zoneId":"ear","gesture":"release","design":{"packId":"pack","interactions":{}}});
        let request: Trial = serde_json::from_value(raw.clone()).unwrap();
        assert!(request.check(Some((12, "pack".into(), true))).is_ok());
        for stale in [
            None,
            Some((13, "pack".into(), true)),
            Some((12, "other".into(), true)),
        ] {
            assert!(request.check(stale).is_err());
        }
        for field in [
            "path",
            "partId",
            "base",
            "action",
            "line",
            "emotion",
            "activeEmotions",
            "stage",
        ] {
            let mut forged = raw.clone();
            forged[field] = json!("fake");
            assert!(serde_json::from_value::<Trial>(forged).is_err());
        }
        let mut old = raw;
        old["design"]["packId"] = json!("other");
        assert!(serde_json::from_value::<Trial>(old)
            .unwrap()
            .check(Some((12, "pack".into(), true)))
            .is_err());
    }
}
