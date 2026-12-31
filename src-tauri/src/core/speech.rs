//! TTS configuration shares the profile transaction and backup. Native secrets
//! are staged separately: never release the old reference before the write.
use super::{main_only, PetId, Profiles, Snapshot, Status};
use crate::packs::Packs;
use crate::tts::{
    self,
    model::{Change, Kind, Params, Preferences, Service, TtsConfig},
    Tts,
};
use serde::Deserialize;
use std::collections::BTreeMap;
use tauri::{Emitter, Manager, State, WebviewWindow};

const CONFLICT: &str = "语音设置已更改，请重新打开设置后再试";
const STALE: &str = "ttsStale";

impl Profiles {
    // IPC carries only presence. A handle can be restored for the same
    // service revision only. Normal target-change checks still apply.
    pub(super) fn restore_handles(&self, config: &mut TtsConfig) -> Result<(), String> {
        let current = self.speech_snapshot()?.config.tts;
        if current.revision != config.revision {
            return Err(CONFLICT.into());
        }
        for service in &mut config.services {
            if let Some(key) = service.credential.as_deref() {
                if key != "stored" {
                    return Err(CONFLICT.into());
                }
                let old = current
                    .service(&service.service_id)
                    .filter(|s| s.kind == service.kind && s.revision == service.revision)
                    .ok_or(CONFLICT)?;
                service.credential = Some(old.credential.clone().ok_or(CONFLICT)?);
            }
        }
        Ok(())
    }

    fn speech_snapshot(&self) -> Result<Snapshot, String> {
        let store = self.store()?;
        if store.snapshot.status != Status::Ready {
            return Err("精灵配置只读，请先处理恢复提示".into());
        }
        Ok(store.snapshot.clone())
    }

    pub(super) fn save_speech(
        &self,
        tts: &Tts,
        mut next: TtsConfig,
        change: Option<&Change>,
    ) -> Result<Snapshot, String> {
        let snapshot = self.speech_snapshot()?;
        let prev = &snapshot.config.tts;
        let target = change.map(|c| c.service_id.as_str());
        // The service editor may change exactly one definition. Global edits
        // cannot introduce or alter endpoints, revisions or credential handles.
        let unchanged = |s: &&Service| Some(s.service_id.as_str()) != target;
        if prev.revision != next.revision
            || !prev
                .services
                .iter()
                .filter(unchanged)
                .eq(next.services.iter().filter(unchanged))
        {
            return Err(CONFLICT.into());
        }
        let old = target.and_then(|id| prev.service(id));
        let edited = target.and_then(|id| next.services.iter().position(|s| s.service_id == id));
        let deleting = change.is_some() && edited.is_none();
        if let Some(c) = change {
            if deleting {
                let existing = old.ok_or(CONFLICT)?;
                if existing.kind == Kind::System {
                    return Err("内置系统服务不可删除".into());
                }
                let replace = c.replacement.as_deref();
                if let Some(id) = replace {
                    if !next.service(id).is_some_and(|s| s.enabled) {
                        return Err("请选择可用的替代服务".into());
                    }
                }
                if prev.global.service_id.as_deref() == target {
                    if replace.is_none() || next.global.service_id.as_deref() != replace {
                        return Err("请先替换全局默认服务".into());
                    }
                } else if next.global != prev.global {
                    return Err(CONFLICT.into());
                }
            } else if next.global != prev.global {
                return Err(CONFLICT.into());
            }
        }
        if let (Some(index), Some(c)) = (edited, change) {
            let edit = &mut next.services[index];
            if edit.revision != old.map_or(0, |s| s.revision)
                || old.is_some_and(|s| s.kind != edit.kind)
                || edit.credential.as_ref() != old.and_then(|s| s.credential.as_ref())
            {
                return Err(CONFLICT.into());
            }
            if !edit.enabled && old.is_some_and(|s| s.enabled) && c.confirmed != Some(true) {
                return Err("请先确认停用该服务".into());
            }
            if edit.kind == Kind::System {
                if c.secret.is_some() || c.clear == Some(true) {
                    return Err("系统语音无需密钥".into());
                }
            } else {
                tts.prepare(edit, old, c)?;
            }
            edit.revision += 1;
        }
        next.revision += 1;
        let staged = target.and_then(|id| next.service(id)).cloned();
        let rotated = old.and_then(|s| s.credential.as_ref())
            != staged.as_ref().and_then(|s| s.credential.as_ref());

        // Credential storage can block. Re-read the current snapshot under
        // the lock so a concurrent drag, binding or pet edit is not lost.
        let result = (|| {
            let mut store = self.store()?;
            if store.snapshot.status != Status::Ready || store.snapshot.config.tts != *prev {
                return Err(CONFLICT.into());
            }
            let mut candidate = store.snapshot.clone();
            if deleting {
                for pet in &mut candidate.config.pets {
                    if pet.tts.service_id.as_deref() == target {
                        if pet.tts != snapshot.config.require(pet.id)?.tts {
                            return Err(CONFLICT.into());
                        }
                        let id = change
                            .and_then(|c| c.replacement.clone())
                            .ok_or("请先替换仍被精灵使用的语音服务")?;
                        pet.tts.service_id = Some(id);
                        pet.revision += 1;
                        pet.validate()?;
                    }
                }
            }
            candidate.config.tts = next;
            store.commit(candidate, false)
        })();
        if result.is_ok() {
            if let Some(id) = target {
                tts.cancel_service(id)
            }
        }
        if rotated {
            if let Some(retired) = if result.is_ok() { old } else { staged.as_ref() } {
                tts.remove(retired);
            }
        }
        result
    }
}

#[tauri::command]
pub async fn save_tts(
    window: WebviewWindow,
    config: TtsConfig,
    change: Option<Change>,
) -> Result<Snapshot, String> {
    main_only(window.label())?;
    let result = run_save_tts(window.app_handle().clone(), config, change).await?;
    let _ = window.emit_to("main", "profiles-changed", ());
    Ok(result)
}

pub(crate) async fn run_save_tts(
    app: tauri::AppHandle,
    mut config: TtsConfig,
    change: Option<Change>,
) -> Result<Snapshot, String> {
    app.state::<Profiles>().restore_handles(&mut config)?;
    let snapshot = tauri::async_runtime::spawn_blocking(move || {
        app.state::<Profiles>()
            .save_speech(&app.state::<Tts>(), config, change.as_ref())
    })
    .await
    .map_err(|_| "无法保存语音设置")??;
    Ok(snapshot)
}

#[tauri::command]
pub async fn tts_status(window: WebviewWindow) -> Result<BTreeMap<String, bool>, String> {
    main_only(window.label())?;
    run_tts_status(window.app_handle().clone()).await
}

pub(crate) async fn run_tts_status(
    app: tauri::AppHandle,
) -> Result<BTreeMap<String, bool>, String> {
    let current = app.state::<Profiles>().speech_snapshot()?;
    tauri::async_runtime::spawn_blocking(move || {
        let tts = app.state::<Tts>();
        // If the OS keyring is locked, leave later entries unverified
        // instead of repeating the same long wait for every service.
        let started = std::time::Instant::now();
        current
            .config
            .tts
            .services
            .iter()
            .filter(|s| {
                s.credential.as_deref().is_some_and(|key| {
                    key.starts_with("session-") || started.elapsed().as_secs() < 5
                })
            })
            .map(|s| (s.service_id.clone(), tts.ready(s)))
            .collect()
    })
    .await
    .map_err(|_| "无法读取语音服务状态".into())
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Preview {
    config: TtsConfig,
    preferences: Option<Preferences>,
    change: Option<Change>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct LineRef {
    library_id: String,
    id: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Request {
    chat_versions: Option<[u64; 3]>,
    line: Option<LineRef>,
    request_id: String,
    service_id: String,
    revision: u64,
    pet_id: Option<PetId>,
    generation: Option<u64>,
    text: String,
    params: Params,
    preview: Option<Preview>,
}

pub(super) trait Lines {
    fn matches(&self, library: &str, id: &str, text: &str, force: bool) -> bool;
}
impl Lines for Packs {
    fn matches(&self, library: &str, id: &str, text: &str, force: bool) -> bool {
        self.line_matches(library, id, text, force)
    }
}

impl Request {
    #[cfg(any(test, feature = "solo-host"))]
    pub(super) fn check_role(&mut self, settings: bool, profiles: &Profiles) -> Result<(), String> {
        if settings == self.line.is_some()
            || (self.preview.is_none() && settings && self.chat_versions.is_none())
        {
            return Err("ttsUnconfirmed".into());
        }
        if let Some(preview) = &mut self.preview {
            profiles.restore_handles(&mut preview.config)?;
        }
        Ok(())
    }
    fn authorized(&self, snapshot: &Snapshot) -> Result<Service, String> {
        let current = &snapshot.config.tts;
        if snapshot.status != Status::Ready {
            return Err(STALE.into());
        }
        if self.line.is_some() && self.preview.is_some() {
            return Err("ttsUnconfirmed".into());
        }
        let limit = if self.preview.is_some() || self.line.is_some() {
            200
        } else {
            8000
        };
        if self.text.trim().is_empty() || self.text.chars().count() > limit {
            return Err("ttsTooLong".into());
        }
        let empty = Preferences::default();
        let mut expressive = false;
        let (config, prefs) = if let Some(preview) = &self.preview {
            let change = preview.change.as_ref().ok_or("ttsUnconfirmed")?;
            if change.confirmed != Some(true) || change.service_id != self.service_id {
                return Err("ttsUnconfirmed".into());
            }
            if preview.config.revision != current.revision {
                return Err(STALE.into());
            }
            preview.config.validate().map_err(|_| "ttsInvalid")?;
            let prefs = preview.preferences.as_ref().unwrap_or(&empty);
            prefs.validate(&preview.config).map_err(|_| "ttsInvalid")?;
            (&preview.config, prefs)
        } else {
            let id = self.pet_id.ok_or(STALE)?;
            let pet = snapshot.config.find(id).ok_or(STALE)?;
            if !pet.enabled || Some(pet.generation) != self.generation {
                return Err(STALE.into());
            }
            if self.chat_versions.is_some_and(|versions| {
                versions
                    != [
                        pet.chat.generation,
                        pet.chat.persona_revision,
                        pet.chat.memory_revision,
                    ]
            }) {
                return Err(STALE.into());
            }
            if let Some(line) = &self.line {
                let grant = pet
                    .grant
                    .as_ref()
                    .filter(|g| {
                        g.library_id == line.library_id && snapshot.config.grant_matches(pet, g)
                    })
                    .ok_or("ttsUnconfirmed")?;
                expressive = grant.expressive == Some(true);
            }
            (current, &pet.tts)
        };
        let (service, params) = config.resolve(prefs)?;
        if service.kind == Kind::System
            || service.service_id != self.service_id
            || service.revision != self.revision
            || (self.line.is_some() && params.volume == Some(0.))
            || (params != self.params
                && !(expressive && config.allows_expression(service, prefs, &params, &self.params)))
        {
            return Err(STALE.into());
        }
        if let Some(change) = self.preview.as_ref().and_then(|p| p.change.as_ref()) {
            let old = current.service(&self.service_id);
            if old.map_or(0, |s| s.revision) != self.revision
                || old.is_some_and(|s| s.kind != service.kind)
                || service.credential.as_ref() != old.and_then(|s| s.credential.as_ref())
            {
                return Err(STALE.into());
            }
            if let Some(saved) = old {
                if saved.credential.is_some()
                    && !tts::same_target(service, saved)
                    && change.secret.is_none()
                    && change.clear != Some(true)
                {
                    return Err("ttsCredential".into());
                }
            }
        }
        Ok(service.clone())
    }

    fn current(&self, profiles: &Profiles, packs: &impl Lines) -> Result<Service, String> {
        let snapshot = profiles.speech_snapshot().map_err(|_| STALE)?;
        let service = self.authorized(&snapshot)?;
        if let Some(line) = &self.line {
            let pet = snapshot
                .config
                .find(self.pet_id.ok_or(STALE)?)
                .ok_or(STALE)?;
            if !packs.matches(
                &line.library_id,
                &line.id,
                &self.text,
                pet.dialogue.overrides_voice(),
            ) {
                return Err(STALE.into());
            }
        }
        Ok(service)
    }

    pub(super) async fn synthesize(
        &self,
        profiles: &Profiles,
        packs: &impl Lines,
        tts: &Tts,
    ) -> Result<(Vec<u8>, Service), String> {
        let service = self.current(profiles, packs)?;
        let audio = tts
            .synthesize(
                &self.request_id,
                &service,
                &self.params,
                &self.text,
                self.preview.as_ref().and_then(|p| p.change.as_ref()),
                || self.current(profiles, packs).is_ok(),
            )
            .await?;
        self.current(profiles, packs)?;
        Ok((audio, service))
    }

    async fn generate(
        &self,
        profiles: &Profiles,
        packs: &Packs,
        tts: &Tts,
    ) -> Result<String, String> {
        if self.preview.is_some() || self.line.is_some() {
            return Err("ttsInvalid".into());
        }
        if self.text.chars().count() > 200 {
            return Err("ttsTooLong".into());
        }
        let (audio, service) = self.synthesize(profiles, packs, tts).await?;
        packs.stage_audio(audio, service.format.as_deref().ok_or("ttsInvalid")?)
    }
}

#[tauri::command]
pub async fn synthesize_tts(
    window: WebviewWindow,
    profiles: State<'_, Profiles>,
    packs: State<'_, Packs>,
    tts: State<'_, Tts>,
    mut request: Request,
) -> Result<tauri::ipc::Response, String> {
    main_only(window.label())?;
    if let Some(preview) = &mut request.preview {
        profiles.restore_handles(&mut preview.config)?;
    }
    let (audio, _) = request.synthesize(&profiles, &*packs, &tts).await?;
    Ok(tauri::ipc::Response::new(audio))
}

#[tauri::command]
pub async fn generate_line_audio(
    window: WebviewWindow,
    profiles: State<'_, Profiles>,
    packs: State<'_, Packs>,
    tts: State<'_, Tts>,
    request: Request,
) -> Result<String, String> {
    main_only(window.label())?;
    request.generate(&profiles, &packs, &tts).await
}

#[tauri::command]
pub fn cancel_tts(
    window: WebviewWindow,
    tts: State<'_, Tts>,
    request_id: String,
) -> Result<(), String> {
    main_only(window.label())?;
    tts.cancel(&request_id);
    Ok(())
}

#[cfg(test)]
mod tests;
