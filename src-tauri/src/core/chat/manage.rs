//! All edits use a single revision. Stage keyring changes outside the file
//! lock, then compare revisions again and publish one atomic profile update.
use super::{
    active, keyring, normalize, Auth, Choice, Config, Effective, Keyring, Mode, PetId, Service,
};
use crate::core::{main_only, Profiles, Snapshot, Status};
use ai_fairy::session::{Fault, Sessions, Target};
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
use tauri::{Emitter, Manager, WebviewWindow};

const CONFLICT: &str = "模型设置已变更，请刷新后重试";
const CONFIRM: &str = "请先核对受影响的精灵和会话";

#[derive(Deserialize)]
#[serde(
    tag = "type",
    rename_all = "camelCase",
    rename_all_fields = "camelCase",
    deny_unknown_fields
)]
pub(crate) enum Edit {
    Save {
        service: Service,
        secret: Option<String>,
        session_only: Option<bool>,
        clear: Option<bool>,
        confirmed: bool,
    },
    Delete {
        service_id: String,
        service_revision: u64,
        replacement: Option<String>,
        confirmed: bool,
    },
    Default {
        service_id: Option<String>,
        confirmed: bool,
    },
    Bind {
        pet_id: PetId,
        pet_revision: u64,
        choice: Choice,
        confirmed: bool,
    },
    Authorize {
        pet_id: PetId,
        generation: u64,
        allow: bool,
    },
}

impl Service {
    pub(super) fn prepare(&mut self, config: &Config, replace: bool) -> Result<(), String> {
        if self.credential.is_some() {
            return Err("客户端不能指定凭据引用".into());
        }
        self.base_url = normalize(&self.base_url, self.auth)?;
        self.name = self.name.trim().to_string();
        self.default_model = self.default_model.trim().to_string();
        if self.revision == 0 {
            self.service_id = keyring::random_id()?;
            self.target_revision = 1;
        } else {
            let old = config
                .chat
                .service(&self.service_id)
                .filter(|s| s.revision == self.revision)
                .ok_or(CONFLICT)?;
            let changed = old.base_url != self.base_url || old.auth != self.auth;
            if changed && old.credential.is_some() && !replace {
                return Err("目的地已改变，请替换或清除原密钥".into());
            }
            if !changed && !replace {
                self.credential.clone_from(&old.credential);
            }
            self.target_revision =
                old.target_revision + u64::from(changed || replace || old.enabled != self.enabled);
        }
        self.revision += 1;
        super::Chat {
            services: vec![self.clone()],
            ..Default::default()
        }
        .validate()
    }
}

impl Config {
    fn checked_service(&self, id: &str) -> Result<(), String> {
        if self.chat.service(id).is_some_and(|s| s.enabled) {
            Ok(())
        } else {
            Err("请选择可用的模型服务".into())
        }
    }
    fn apply_edit(&mut self, keys: &Keyring, edit: Edit) -> Result<(), String> {
        match edit {
            Edit::Save {
                mut service,
                secret,
                session_only,
                clear,
                confirmed,
            } => {
                if !confirmed {
                    return Err(CONFIRM.into());
                }
                if secret.is_some() && clear == Some(true) {
                    return Err("清除和替换密钥不可同时进行".into());
                }
                service.prepare(self, secret.is_some() || clear == Some(true))?;
                if let Some(value) = secret {
                    service.credential =
                        Some(keys.put(&service, &value, session_only.unwrap_or(false))?);
                }
                if let Some(existing) = self
                    .chat
                    .services
                    .iter_mut()
                    .find(|s| s.service_id == service.service_id)
                {
                    *existing = service;
                } else {
                    self.chat.services.push(service);
                }
            }
            Edit::Delete {
                service_id,
                service_revision,
                replacement,
                confirmed,
            } => {
                if !confirmed {
                    return Err(CONFIRM.into());
                }
                self.chat
                    .service(&service_id)
                    .filter(|s| s.revision == service_revision)
                    .ok_or(CONFLICT)?;
                if let Some(id) = &replacement {
                    if id == &service_id {
                        return Err("请选择其他服务".into());
                    }
                    self.checked_service(id)?;
                }
                let used = "该服务仍被引用，请先停用或明确替换";
                if self.chat.default_service_id.as_ref() == Some(&service_id) {
                    self.chat.default_service_id = Some(replacement.clone().ok_or(used)?);
                }
                for p in &mut self.pets {
                    if p.chat.choice.service_id.as_ref() == Some(&service_id) {
                        p.chat.choice.service_id = Some(replacement.clone().ok_or(used)?);
                        p.revision += 1;
                    }
                }
                self.chat.services.retain(|s| s.service_id != service_id);
            }
            Edit::Default {
                service_id,
                confirmed,
            } => {
                if !confirmed {
                    return Err(CONFIRM.into());
                }
                if let Some(k) = &service_id {
                    self.checked_service(k)?;
                }
                self.chat.default_service_id = service_id;
            }
            Edit::Bind {
                pet_id,
                pet_revision,
                choice,
                confirmed,
            } => {
                if !confirmed {
                    return Err(CONFIRM.into());
                }
                if let Some(k) = &choice.service_id {
                    self.checked_service(k)?;
                }
                let p = self.require_mut(pet_id)?;
                if p.revision != pet_revision {
                    return Err(CONFLICT.into());
                }
                p.chat.choice = choice;
                p.revision += 1;
            }
            Edit::Authorize {
                pet_id,
                generation,
                allow,
            } => {
                if self.require(pet_id)?.chat.generation != generation
                    || !matches!(
                        self.effective(pet_id),
                        Effective::Direct { enabled: true, .. }
                    )
                    || !active(self.require(pet_id)?)
                {
                    return Err(CONFLICT.into());
                }
                let b = &mut self.require_mut(pet_id)?.chat;
                if !allow {
                    b.generation += 1;
                }
                b.authorized = allow;
            }
        }
        self.chat.revision += 1;
        Ok(())
    }
}

fn retire(keys: &Keyring, before: &Config, after: &Config) {
    for s in &before.chat.services {
        if s.credential.is_some()
            && after
                .chat
                .service(&s.service_id)
                .and_then(|x| x.credential.as_ref())
                != s.credential.as_ref()
        {
            keys.remove(s);
        }
    }
}

impl Profiles {
    fn chat_config(&self, revision: u64) -> Result<Config, String> {
        let store = self.store()?;
        if store.snapshot.status != Status::Ready || store.snapshot.config.chat.revision != revision
        {
            return Err(CONFLICT.into());
        }
        Ok(store.snapshot.config.clone())
    }

    pub(in crate::core) fn save(
        &self,
        keys: &Keyring,
        sessions: &Sessions,
        revision: u64,
        edit: Edit,
    ) -> Result<Snapshot, String> {
        let prev = self.chat_config(revision)?;
        let mut next = prev.clone();
        next.apply_edit(keys, edit)?;
        let result = (|| {
            let mut store = self.store()?;
            if store.snapshot.status != Status::Ready || store.snapshot.config != prev {
                return Err(CONFLICT.into());
            }
            let mut snapshot = store.snapshot.clone();
            snapshot.config = next.clone();
            store.commit(snapshot, false)
        })();
        if let Ok(saved) = &result {
            for pet in &saved.config.pets {
                if pet.chat.generation != prev.require(pet.id)?.chat.generation {
                    sessions.invalidate(pet.id.as_str())
                }
            }
            retire(keys, &prev, &next);
        } else {
            retire(keys, &next, &prev);
        }
        result
    }

    pub(crate) fn matches_chat_target(&self, target: &Target) -> bool {
        if target.direct.is_some() {
            return self.direct_service(target).is_ok();
        }
        let Ok(id) = PetId::parse(&target.pet_id) else {
            return false;
        };
        self.store().is_ok_and(|store| {
            let Some(p) = store.snapshot.config.find(id) else {
                return false;
            };
            store.snapshot.status == Status::Ready
                && active(p)
                && p.chat.choice.mode == Mode::Official
                && p.chat.generation == target.generation
                && p.runtime.matches(target.runtime)
                && target.runtime.is_some()
                && (p.runtime != super::Provider::Dsh || p.dsh_enabled)
                && p.account_ref == target.account_ref
        })
    }

    pub(crate) fn direct_service(&self, target: &Target) -> Result<Service, Fault> {
        self.direct_service_at(target, None)
    }

    // Annotation binds the displayed image to the same original and visual
    // revision as the destination. Resolve both under the same snapshot lock.
    pub(super) fn direct_service_at(
        &self,
        target: &Target,
        original_revision: Option<u64>,
    ) -> Result<Service, Fault> {
        let id = PetId::parse(&target.pet_id).map_err(|_| Fault::Invalid)?;
        let store = self.store().map_err(|_| Fault::Stale)?;
        let cfg = &store.snapshot.config;
        let p = cfg.find(id).ok_or(Fault::Stale)?;
        let d = target.direct.as_ref().ok_or(Fault::Invalid)?;
        let Effective::Direct {
            service_id,
            revision,
            model,
            max_tokens,
            temperature,
            enabled: true,
        } = cfg.effective(id)
        else {
            return Err(Fault::Stale);
        };
        if store.snapshot.status != Status::Ready
            || !active(p)
            || original_revision.is_some_and(|revision| revision != p.revision)
            || target.account_ref.is_some()
            || p.chat.generation != target.generation
            || d.service_id != service_id
            || d.revision != revision
            || d.model != model
            || d.persona_revision != p.chat.persona_revision
            || d.memory_revision != p.chat.memory_revision
        {
            return Err(Fault::Stale);
        }
        if !p.chat.authorized {
            return Err(Fault::Restricted);
        }
        let mut s = cfg.chat.service(service_id).ok_or(Fault::Stale)?.clone();
        s.default_model = model.into();
        s.max_tokens = max_tokens;
        s.temperature = temperature;
        Ok(s)
    }
}

#[tauri::command]
pub(crate) async fn save_chat(
    window: WebviewWindow,
    revision: u64,
    edit: Edit,
) -> Result<Snapshot, String> {
    main_only(window.label())?;
    let result = run_save_chat(window.app_handle().clone(), revision, edit).await?;
    let _ = window.emit_to("main", "profiles-changed", ());
    Ok(result)
}

pub(crate) async fn run_save_chat(
    app: tauri::AppHandle,
    revision: u64,
    edit: Edit,
) -> Result<Snapshot, String> {
    let snap = tauri::async_runtime::spawn_blocking(move || {
        app.state::<Profiles>().save(
            &app.state::<Keyring>(),
            &app.state::<Sessions>(),
            revision,
            edit,
        )
    })
    .await
    .map_err(|_| "模型服务未保存")??;
    Ok(snap)
}

#[derive(Serialize)]
pub(crate) struct StatusView {
    credentials: BTreeMap<String, bool>,
    busy: Vec<PetId>,
}

#[tauri::command]
pub(crate) async fn chat_status(window: WebviewWindow) -> Result<StatusView, String> {
    main_only(window.label())?;
    run_chat_status(window.app_handle().clone()).await
}

pub(crate) async fn run_chat_status(app: tauri::AppHandle) -> Result<StatusView, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let services = app
            .state::<Profiles>()
            .store()?
            .snapshot
            .config
            .chat
            .services
            .clone();
        let keys = app.state::<Keyring>();
        let started = std::time::Instant::now();
        let credentials = services
            .iter()
            .filter(|s| s.auth == Auth::Bearer && started.elapsed().as_secs() < 5)
            .map(|s| (s.service_id.clone(), keys.read(s).is_ok()))
            .collect();
        let busy = app
            .state::<Profiles>()
            .desktop_pets()
            .into_iter()
            .map(|(id, _)| id)
            .filter(|id| app.state::<Sessions>().busy(id.as_str()))
            .collect();
        Ok(StatusView { credentials, busy })
    })
    .await
    .map_err(|_| "模型服务状态不可用")?
}

// Connection tests use an isolated draft and a fixed message. Nothing in
// this function edits the stored service, grants access or opens a session.
#[tauri::command]
pub(crate) async fn test_chat(
    window: WebviewWindow,
    revision: u64,
    service: Service,
    secret: Option<String>,
    clear: Option<bool>,
    confirmed: bool,
) -> Result<(), Fault> {
    if !confirmed || main_only(window.label()).is_err() {
        return Err(Fault::Restricted);
    }
    run_test_chat(
        window.app_handle().clone(),
        revision,
        service,
        secret,
        clear,
        confirmed,
    )
    .await
}

pub(crate) async fn run_test_chat(
    app: tauri::AppHandle,
    revision: u64,
    mut service: Service,
    secret: Option<String>,
    clear: Option<bool>,
    confirmed: bool,
) -> Result<(), Fault> {
    if !confirmed {
        return Err(Fault::Restricted);
    }
    let (service, secret) = tauri::async_runtime::spawn_blocking(move || {
        let config = app
            .state::<Profiles>()
            .chat_config(revision)
            .map_err(|_| Fault::Stale)?;
        service
            .prepare(&config, secret.is_some() || clear == Some(true))
            .map_err(|_| Fault::Invalid)?;
        let secret = match secret {
            Some(s)
                if service.auth == Auth::Bearer
                    && keyring::valid_secret(&s)
                    && clear != Some(true) =>
            {
                Some(s)
            }
            Some(_) => return Err(Fault::Credential),
            None => app.state::<Keyring>().read(&service)?,
        };
        app.state::<Profiles>()
            .chat_config(revision)
            .map_err(|_| Fault::Stale)?;
        Ok((service, secret))
    })
    .await
    .map_err(|_| Fault::Failed)??;
    crate::adapters::chat::test(service, secret).await
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::{json, Value};
    use std::fs;
    use tempfile::tempdir;

    fn service() -> Value {
        json!({"serviceId":"draft","revision":0,"targetRevision":0,"name":"本机","baseUrl":"http://127.0.0.1:9876/v1/chat/completions/","enabled":true,"protocol":"openai","auth":"bearer","defaultModel":"first"})
    }
    #[test]
    fn only_loopback_can_be_plaintext_or_anonymous() {
        for url in [
            "http://example.org",
            "http://127.1",
            "https://test@host",
            "http://localhost:5000#x",
            "https://host/api?key=secret",
            "https://host/{model}",
            "https://host/%7Btoken%7D",
            "https://user:pass@host",
            "http://localhost.example.net",
            "http://[::1]:0",
        ] {
            assert!(normalize(url, Auth::Bearer).is_err(), "{url}");
        }
        assert!(normalize("https://example.org/v1", Auth::None).is_err());
        assert_eq!(
            normalize("http://[::1]:8000/v1/", Auth::None).unwrap(),
            "http://[::1]:8000/v1"
        );
        assert_eq!(
            normalize("https://EXAMPLE.org:443/v1/chat/completions", Auth::Bearer).unwrap(),
            "https://example.org/v1"
        );
    }
    #[test]
    fn bind_revoke_stage_and_recover_do_not_transfer_secrets() {
        let dir = tempdir().unwrap();
        let p = Profiles::open(dir.path().into());
        let keys = Keyring::default();
        let sessions = Sessions::default();
        let save = |revision, edit: Value| {
            p.save(
                &keys,
                &sessions,
                revision,
                serde_json::from_value(edit).unwrap(),
            )
        };
        let edit = |s: Value, key: &str| json!({"type":"save","service":s,"confirmed":true,"secret":key,"sessionOnly":true});
        let initial = save(0, edit(service(), "mock-private")).unwrap();
        let a = &initial.config.chat.services[0];
        assert_eq!(a.endpoint(), "http://127.0.0.1:9876/v1/chat/completions");
        assert_eq!(keys.read(a).unwrap().unwrap(), "mock-private");
        assert!(Keyring::default().read(a).is_err());
        assert!(save(0, edit(service(), "stale")).is_err());
        let id = &a.service_id;
        save(1,json!({"type":"bind","petId":"codex","petRevision":0,"choice":{"mode":"direct","serviceId":id},"confirmed":true})).unwrap();
        let t:Target=serde_json::from_value(json!({"petId":"codex","generation":2,"runtime":"codex","accountRef":null,"sessionId":"s","direct":{"serviceId":id,"revision":1,"model":"first","personaRevision":0,"memoryRevision":0}})).unwrap();
        assert!(!p.matches_chat_target(&t));
        save(
            2,
            json!({"type":"authorize","petId":"codex","generation":2,"allow":true}),
        )
        .unwrap();
        assert!(p.matches_chat_target(&t));
        assert!(save(
            3,
            json!({"type":"delete","serviceId":id,"serviceRevision":1,"confirmed":true})
        )
        .is_err());
        let mut b = a.clone();
        b.base_url = "http://127.0.0.1:8765/v1".into();
        assert!(keys.read(&b).is_err());
        b.credential = None;
        assert!(save(3, json!({"type":"save","service":b,"confirmed":true})).is_err());
        let lock = fs::File::create(dir.path().join("profiles.lock")).unwrap();
        lock.lock().unwrap();
        assert!(save(3, edit(json!(b), "rollback-test")).is_err());
        assert_eq!(keys.read(a).unwrap().unwrap(), "mock-private");
        lock.unlock().unwrap();
        let changed = save(3, edit(json!(b), "fresh-private")).unwrap();
        assert!(keys.read(a).is_err());
        assert!(!p.matches_chat_target(&t));
        assert!(!changed.config.pets[0].chat.authorized);
        let now = &changed.config.chat.services[0];
        assert_eq!(now.target_revision, 2);
        assert_eq!(keys.read(now).unwrap().unwrap(), "fresh-private");
        for name in ["profiles.json", "profiles.backup.json"] {
            assert!(!fs::read_to_string(dir.path().join(name))
                .unwrap()
                .contains("-private"));
        }
        assert!(!serde_json::to_string(&changed)
            .unwrap()
            .contains("session-"));
        fs::write(dir.path().join("profiles.json"), "bad").unwrap();
        let restored = Profiles::open(dir.path().into())
            .store()
            .unwrap()
            .recover(crate::core::Recovery::Backup)
            .unwrap();
        assert!(!restored.config.pets[0].chat.authorized);
        assert!(keys.read(&restored.config.chat.services[0]).is_err());
    }
}
