use super::*;
use crate::core::{Profiles, Recovery, Status, Store};
use crate::test_paths::tempdir;
use ai_fairy::session::Sessions;
use serde_json::json;
use std::{fs, path::Path};

fn service(id: &str) -> Service {
    Service {
        service_id: id.into(),
        name: "本地".into(),
        protocol: Protocol::Openai,
        revision: 1,
        target_revision: 1,
        base_url: "http://127.0.0.1:8000/v1".into(),
        auth: Auth::None,
        enabled: true,
        vision: false,
        default_model: "one".into(),
        max_tokens: None,
        temperature: None,
        credential: None,
    }
}

#[test]
fn reopening_preserves_studio_dialogue_grant_and_voice_but_never_invents_chat_permission() {
    let dir = tempdir().unwrap();
    let path = dir.path().join("profiles.json");
    let mut doc = serde_json::to_value(Config::default()).unwrap();
    doc["pets"][0]["chat"]["generation"] = json!(12);
    let lib = "lib-abcdefghijklmnopqrstuvwx";
    doc["pets"][0]["generation"] = json!(12);
    doc["pets"][0]["dialogue"] = json!({"libraryId":lib,"voice":"tts","idleSeconds":45});
    doc["pets"][0]["grant"] = json!({"serviceId":"voice","revision":2,"libraryId":lib});
    doc["tts"]["services"].as_array_mut().unwrap().push(json!({"serviceId":"voice","revision":2,"name":"配音","enabled":true,"kind":"openai","format":"wav","defaults":{"voice":"default"},"url":"http://127.0.0.1:9090/v1","model":"tts"}));
    doc["tts"]["global"]["serviceId"] = json!("voice");
    doc["studio"]["works"] = json!([{"id":"o","name":"泡泡","appearance":"antigravity","packId":null,"scale":1.2,
        "shortcuts":["bubble"],"dialogue":{"voice":"line","idleSeconds":30}}]);
    let bytes = serde_json::to_vec(&doc).unwrap();
    fs::write(&path, &bytes).unwrap();
    let mut store = Store::open(dir.path().into());
    assert_eq!(store.snapshot.status, Status::Ready);
    assert_eq!(fs::read(&path).unwrap(), bytes);
    let config = &store.snapshot.config;
    assert_eq!(config.pets[0].chat.generation, 12);
    assert_eq!(config.chat, Chat::default());
    assert!(config
        .pets
        .iter()
        .all(|p| p.chat.choice.mode == Mode::Official && !p.chat.authorized));
    let saved = store.commit(store.snapshot.clone(), false).unwrap();
    assert_eq!(Store::open(dir.path().into()).snapshot, saved);
    let now = serde_json::to_value(&saved.config).unwrap();
    for key in ["studio", "tts"] {
        assert_eq!(now[key], doc[key]);
    }
    for key in ["dialogue", "grant"] {
        assert_eq!(now["pets"][0][key], doc["pets"][0][key]);
    }
    fs::write(path, "bad").unwrap();
    let restored = Store::open(dir.path().into())
        .recover(Recovery::Backup)
        .unwrap();
    assert!(restored.config.pets[0].grant.is_none());
}

#[test]
fn only_actual_target_changes_revoke_a_direct_binding() {
    let dir = tempdir().unwrap();
    let mut store = Store::open(dir.path().into());
    let mut next = store.snapshot.clone();
    next.config.chat.services = vec![service("a"), service("b")];
    next.config.chat.default_service_id = Some("a".into());
    for p in &mut next.config.pets[..2] {
        p.chat.choice.mode = Mode::Inherit;
    }
    next.config.pets[1].chat.choice.model = Some("private-model".into());
    let mut next = store.commit(next, false).unwrap();
    for p in &mut next.config.pets[..2] {
        p.chat.authorized = true;
    }
    let mut next = store.commit(next, false).unwrap();
    next.config.chat.services[0].default_model = "two".into();
    next.config.chat.services[0].revision += 1;
    next.config.pets[1].app = crate::core::Provider::Codex;
    let mut next = store.commit(next, false).unwrap();
    assert_eq!(
        next.config
            .pets
            .iter()
            .map(|p| p.chat.generation)
            .collect::<Vec<_>>(),
        [3, 2, 1]
    );
    assert!(!next.config.pets[0].chat.authorized);
    assert!(next.config.pets[1].chat.authorized);
    next.config.pets[1].chat.choice.model = None;
    let mut next = store.commit(next, false).unwrap();
    assert_eq!(next.config.pets[1].chat.generation, 3);
    next.config.chat.services.remove(0);
    next.config.chat.services.push(service("replacement"));
    let mut next = store.commit(next, false).unwrap();
    assert!(matches!(
        next.config.effective(PetId::Codex),
        Effective::Missing {
            service_id: Some("a")
        }
    ));
    next.config.chat.default_service_id = Some("b".into());
    let restored = store.commit(next, false).unwrap();
    assert_eq!(
        restored
            .config
            .pets
            .iter()
            .map(|p| p.chat.generation)
            .collect::<Vec<_>>(),
        [5, 5, 1]
    );
    assert_eq!(Store::open(dir.path().into()).snapshot, restored);
}

#[test]
fn private_handles_are_not_ipc_data_and_oversize_or_stale_writes_are_rejected() {
    let dir = tempdir().unwrap();
    let mut store = Store::open(dir.path().into());
    let mut stale = Store::open(dir.path().into());
    let mut next = store.snapshot.clone();
    let mut s = service("a");
    s.auth = Auth::Bearer;
    let token = format!("session-{}", "a".repeat(32));
    s.credential = Some(token.clone());
    next.config.chat.services.push(s);
    let saved = store.commit(next, false).unwrap();
    assert!(!serde_json::to_string(&saved).unwrap().contains(&token));
    assert!(stale.commit(stale.snapshot.clone(), false).is_err());
    let path = dir.path().join("profiles.json");
    let mut bytes = fs::read(&path).unwrap();
    bytes.resize(16 * 1024 * 1024, b' ');
    fs::write(&path, &bytes).unwrap();
    assert_eq!(
        Store::open(dir.path().into()).snapshot.status,
        Status::Ready
    );
    bytes.push(b' ');
    fs::write(&path, bytes).unwrap();
    assert_eq!(
        Store::open(dir.path().into()).snapshot.status,
        Status::Unavailable
    );
}

fn authorize(profiles: &Profiles, allow: bool) -> Result<crate::core::Snapshot, String> {
    let config = profiles.store()?.snapshot.config.clone();
    profiles.save(
        &Keyring::default(),
        &Sessions::default(),
        config.chat.revision,
        Edit::Authorize {
            pet_id: PetId::Codex,
            generation: config.require(PetId::Codex)?.chat.generation,
            allow,
        },
    )
}

fn shared_grants(dir: &Path) -> Profiles {
    let profiles = Profiles::open(dir.into());
    {
        let mut store = profiles.store().unwrap();
        let mut next = store.snapshot.clone();
        next.config.chat.services.push(service("a"));
        next.config.chat.default_service_id = Some("a".into());
        for pet in &mut next.config.pets[..2] {
            pet.chat.choice.mode = Mode::Inherit;
        }
        let mut bound = store.commit(next, false).unwrap();
        bound.config.pets[1].chat.authorized = true;
        store.commit(bound, false).unwrap();
    }
    authorize(&profiles, true).unwrap();
    profiles
}

#[cfg(test)]
mod private_versions {
    use super::*;
    use crate::private_memory::{
        model::{Persona, Source},
        Edit as Change, Memory, Snapshot,
    };

    fn apply(p: &Profiles, memory: &Memory, id: PetId, temporary: bool, edit: Change) -> Snapshot {
        let rev = memory.load(id.as_str(), temporary).unwrap().revision;
        let saved = memory.edit(id.as_str(), temporary, rev, edit).unwrap();
        p.publish_private_edit(id, &saved).unwrap();
        saved
    }
    fn drink(id: Option<String>, text: &str) -> Change {
        Change::Put {
            enable: Some(true),
            id,
            topic: "测试偏好".into(),
            text: text.into(),
            tags: vec![],
            source: Source::User,
            pinned: false,
            expires_at: None,
        }
    }
    fn grant(p: &Profiles, id: PetId) -> bool {
        p.store()
            .unwrap()
            .snapshot
            .config
            .require(id)
            .unwrap()
            .chat
            .authorized
    }
    fn reopen(dir: &Path, memory: &Memory) -> Profiles {
        let profiles = Profiles::open(dir.into());
        profiles.sync_private(memory);
        profiles
    }
    #[test]
    fn either_pet_can_be_the_last_editor_before_restart() {
        let dir = tempdir().unwrap();
        let memory = Memory::isolated_for_test(dir.path().into());
        let mut p = shared_grants(dir.path());
        let a = PetId::Codex;
        let b = p.store().unwrap().snapshot.config.pets[1].id;
        let first = apply(&p, &memory, a, false, drink(None, "合成桂花茶"));
        apply(&p, &memory, b, false, drink(None, "合成酸梅汤"));
        let fact = first.facts[0].id.clone();
        for change in [
            Change::Persona {
                persona: Persona {
                    address: "合成航海员".into(),
                    ..Persona::default()
                },
            },
            drink(Some(fact.clone()), "合成白开水"),
            Change::Delete { id: fact },
        ] {
            p = reopen(dir.path(), &memory);
            assert!(grant(&p, a) && grant(&p, b));
            apply(&p, &memory, a, false, change);
        }
        let p = reopen(dir.path(), &memory);
        assert!(grant(&p, a) && grant(&p, b));
        assert!(memory.load(a.as_str(), false).unwrap().facts.is_empty());
        assert_eq!(memory.load(b.as_str(), false).unwrap().facts.len(), 1);
        for file in ["profiles.json", "profiles.backup.json"] {
            let contents = fs::read_to_string(dir.path().join(file)).unwrap();
            assert!(!contents.contains("合成"));
        }
    }

    #[test]
    fn projecting_an_edit_after_restoring_stale_settings_cannot_grant_access() {
        let dir = tempdir().unwrap();
        let memory = Memory::isolated_for_test(dir.path().into());
        let p = shared_grants(dir.path());
        let file = dir.path().join("profiles.json");
        let before = fs::read(&file).unwrap();
        let a = PetId::Codex;
        apply(&p, &memory, a, false, drink(None, "合成薄荷茶"));
        fs::write(&file, before).unwrap();
        let p = reopen(dir.path(), &memory);
        assert!(!grant(&p, a));
        apply(&p, &memory, a, false, Change::Clear {});
        assert!(!grant(&reopen(dir.path(), &memory), a));
        assert!(memory.load(a.as_str(), false).unwrap().facts.is_empty());
    }

    #[test]
    fn a_writer_conflict_keeps_the_private_edit_without_overwriting_external_settings() {
        let dir = tempdir().unwrap();
        let memory = Memory::isolated_for_test(dir.path().into());
        let p = shared_grants(dir.path());
        let a = PetId::Codex;
        let file = dir.path().join("profiles.json");
        let mut elsewhere = fs::read(&file).unwrap();
        elsewhere.push(b' ');
        fs::write(&file, &elsewhere).unwrap();
        let data = apply(&p, &memory, a, false, drink(None, "合成花茶"));
        assert_eq!(data.facts.len(), 1);
        assert_eq!(memory.load(a.as_str(), false).unwrap().revision, 1);
        assert_eq!(fs::read(&file).unwrap(), elsewhere);
        assert!(!grant(&p, a));
        assert!(!grant(&reopen(dir.path(), &memory), a));
    }

    #[test]
    fn a_later_private_edit_keeps_an_explicit_revocation() {
        let dir = tempdir().unwrap();
        let memory = Memory::isolated_for_test(dir.path().into());
        let p = shared_grants(dir.path());
        authorize(&p, false).unwrap();
        apply(&p, &memory, PetId::Codex, false, drink(None, "合成红茶"));
        assert!(!grant(&reopen(dir.path(), &memory), PetId::Codex));
    }

    #[test]
    fn a_temporary_peer_is_never_mirrored_by_an_unrelated_save() {
        let dir = tempdir().unwrap();
        let memory = Memory::isolated_for_test(dir.path().into());
        let p = shared_grants(dir.path());
        let a = PetId::Codex;
        let b = p.store().unwrap().snapshot.config.pets[1].id;
        let file = dir.path().join("profiles.json");
        let before = fs::read(&file).unwrap();
        apply(&p, &memory, a, true, drink(None, "临时绿茶"));
        assert_eq!(fs::read(&file).unwrap(), before);
        apply(&p, &memory, b, false, drink(None, "合成咖啡"));
        assert_eq!(
            p.store()
                .unwrap()
                .snapshot
                .config
                .require(a)
                .unwrap()
                .chat
                .memory_revision,
            1
        );
        let reopened = reopen(dir.path(), &Memory::new(dir.path().into()));
        assert!(grant(&reopened, a) && grant(&reopened, b));
        let disk = Store::open(dir.path().into()).snapshot.config;
        assert_eq!(disk.require(a).unwrap().chat.memory_revision, 0);
        assert_eq!(disk.require(b).unwrap().chat.memory_revision, 1);
    }
}

#[test]
fn restoring_a_valid_old_profile_cannot_undo_either_revocation() {
    let dir = tempdir().unwrap();
    let root = dir.path();
    let file = root.join("profiles.json");
    let mut profiles = shared_grants(root);
    let first = fs::read(&file).unwrap();
    let initial = profiles.store().unwrap().snapshot.config.pets[0]
        .chat
        .generation;
    let original = serde_json::from_value(json!({
        "petId":"codex","runtime":"codex","sessionId":"test","generation":initial,
        "direct":{"serviceId":"a","revision":1,"model":"one","personaRevision":0,"memoryRevision":0}
    }))
    .unwrap();
    assert!(profiles.matches_chat_target(&original));
    for round in 1..=2 {
        let previous = fs::read(&file).unwrap();
        authorize(&profiles, false).unwrap();
        assert!(!profiles.matches_chat_target(&original));
        for old in [&previous, &first] {
            fs::write(&file, old).unwrap();
            profiles = Profiles::open(root.into());
            profiles.sync_private(&crate::private_memory::Memory::new(root.into()));
            assert!(!profiles.matches_chat_target(&original));
            let store = profiles.store().unwrap();
            let pets = &store.snapshot.config.pets;
            assert!(!pets[0].chat.authorized);
            assert_eq!(pets[0].chat.generation, initial + round);
            assert!(pets[1].chat.authorized);
            assert_eq!(fs::read(&file).unwrap(), *old);
        }
        authorize(&profiles, true).unwrap();
        profiles = Profiles::open(root.into());
        assert!(
            profiles.store().unwrap().snapshot.config.pets[0]
                .chat
                .authorized
        );
    }
    fs::write(root.join("profiles.backup.json"), first).unwrap();
    fs::write(&file, b"broken").unwrap();
    let recovered = Profiles::open(root.into());
    let restored = recovered
        .store()
        .unwrap()
        .recover(Recovery::Backup)
        .unwrap();
    assert!(!restored.config.pets[0].chat.authorized);
    assert!(restored.config.pets[0].chat.generation >= initial + 2);
    authorize(&recovered, true).unwrap();
    assert!(
        Store::open(root.into()).snapshot.config.pets[0]
            .chat
            .authorized
    );
}

#[test]
fn a_stale_writer_cannot_reauthorize_below_the_recorded_generation() {
    let dir = tempdir().unwrap();
    let file = dir.path().join("profiles.json");
    let current = shared_grants(dir.path());
    authorize(&current, false).unwrap();
    let stale = Profiles::open(dir.path().into());
    let old = fs::read(&file).unwrap();
    authorize(&current, true).unwrap();
    authorize(&current, false).unwrap();
    fs::write(&file, &old).unwrap();
    assert!(authorize(&stale, true).is_err());
    assert_eq!(fs::read(&file).unwrap(), old);
    assert!(
        !Store::open(dir.path().into()).snapshot.config.pets[0]
            .chat
            .authorized
    );
}

#[test]
fn unreadable_revocation_blocks_only_that_binding_and_keeps_preferences_editable() {
    let dir = tempdir().unwrap();
    let root = dir.path();
    let file = root.join("profiles.json");
    let record = root.join("chat-revoked-codex.json");
    let _ = shared_grants(root);
    let granted = fs::read(&file).unwrap();
    assert!(!record.exists());
    assert!(
        Store::open(root.into()).snapshot.config.pets[0]
            .chat
            .authorized
    );
    for malformed in [Some("not-json"), Some("0"), Some("9007199254740992"), None] {
        fs::write(&file, &granted).unwrap();
        if let Some(value) = malformed {
            fs::write(&record, value).unwrap();
        } else {
            fs::remove_file(&record).unwrap();
            fs::create_dir(&record).unwrap();
        }
        let profiles = Profiles::open(root.into());
        assert!(authorize(&profiles, true).is_err());
        let mut store = profiles.store().unwrap();
        assert_eq!(store.snapshot.status, Status::Ready);
        assert!(!store.snapshot.config.pets[0].chat.authorized);
        assert!(store.snapshot.config.pets[1].chat.authorized);
        store
            .edit(PetId::Codex, None, |pet| {
                pet.name = "新名字".into();
                Ok(())
            })
            .unwrap();
        assert_eq!(
            Store::open(root.into()).snapshot.config.pets[0].name,
            "新名字"
        );
        if let Some(value) = malformed {
            assert_eq!(fs::read_to_string(&record).unwrap(), value);
        } else {
            assert!(record.is_dir());
        }
    }
}

#[test]
fn failed_profile_publish_after_revoking_also_blocks_the_live_owner() {
    let dir = tempdir().unwrap();
    let profiles = shared_grants(dir.path());
    let file = dir.path().join("profiles.json");
    let saved = dir.path().join("still-current");
    let mut store = profiles.store().unwrap();
    let mut next = store.snapshot.clone();
    let chat = &mut next.config.pets[0].chat;
    chat.generation += 1;
    chat.authorized = false;
    // Interpose a failed final rename after staging the candidate.
    let result = store.commit_checked(next, false, || {
        fs::rename(&file, &saved).unwrap();
        fs::create_dir(&file).unwrap();
        Ok(None)
    });
    fs::remove_dir(&file).unwrap();
    fs::rename(&saved, &file).unwrap();
    assert!(result.is_err());
    assert!(!store.snapshot.config.pets[0].chat.authorized);
    let reopened = Store::open(dir.path().into());
    assert!(!reopened.snapshot.config.pets[0].chat.authorized);
    assert!(reopened.snapshot.config.pets[1].chat.authorized);
}
