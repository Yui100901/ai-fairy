use super::*;
use crate::core::{Recovery, Status, Store};
use serde_json::json;
use std::fs;
use tempfile::tempdir;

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
