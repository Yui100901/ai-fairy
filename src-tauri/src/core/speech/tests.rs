use super::*;
use crate::core::{Config, ProfilePatch, Recovery};
use serde_json::{json, Value};
use std::fs;
use tempfile::tempdir;

fn remote(id: &str) -> Service {
    Service {
        kind: Kind::Openai,
        service_id: id.into(),
        name: "自建".into(),
        enabled: true,
        url: Some(format!("http://127.0.0.1:8091/{id}/v1")),
        model: Some("model".into()),
        format: Some("wav".into()),
        defaults: Params {
            voice: Some("先".repeat(170)),
            ..Default::default()
        },
        instructions: Some(true),
        speed: Some(true),
        ..Default::default()
    }
}

fn edit(id: &str) -> Change {
    Change {
        service_id: id.into(),
        confirmed: Some(true),
        ..Default::default()
    }
}

fn patch(p: &Profiles, id: PetId, revision: u64, value: Value) -> Result<Snapshot, String> {
    let data: ProfilePatch = serde_json::from_value(value).unwrap();
    p.store()?.edit(id, Some(revision), |pet| pet.apply(data))
}

#[test]
fn system_voice_is_offline_and_keeps_current_files_until_a_save() {
    {
        let dir = tempdir().unwrap();
        let mut doc = serde_json::to_value(Config::default()).unwrap();
        doc["pets"][0]["voice"] = json!("local-17");
        doc["pets"][0]["tts"] = serde_json::to_value(Preferences::migrate("local-17")).unwrap();
        let bytes = serde_json::to_vec(&doc).unwrap();
        let path = dir.path().join("profiles.json");
        fs::write(&path, &bytes).unwrap();
        let p = Profiles::open(dir.path().into());
        let before = p.speech_snapshot().unwrap().config;
        assert_eq!(before.tts, TtsConfig::default());
        assert_eq!(before.pets[0].tts, Preferences::migrate("local-17"));
        assert_eq!(before.pets[1].tts, Preferences::default());
        assert_eq!(fs::read(&path).unwrap(), bytes);
        let changed = patch(&p, PetId::Codex, 0, json!({"tts":{}})).unwrap();
        assert_eq!(changed.config.pets[0].tts, Preferences::default());
        assert_eq!(changed.config.pets[0].voice, "");
        assert_eq!(changed.config.pets[0].generation, 1);
        assert_eq!(
            Profiles::open(dir.path().into()).speech_snapshot().unwrap(),
            changed
        );
        assert_eq!(
            fs::read(dir.path().join("profiles.backup.json")).unwrap(),
            bytes
        );
        assert!(!serde_json::to_string(&p.visual(PetId::Codex).unwrap())
            .unwrap()
            .contains("tts"));
        assert!(main_only("pet-codex").is_err());
    }
}

#[test]
fn global_edits_leave_three_independent_pets_and_incompatible_scopes_intact() {
    let dir = tempdir().unwrap();
    let p = Profiles::open(dir.path().into());
    let tts = Tts::default();
    let mut config = TtsConfig::default();
    for id in ["a", "b"] {
        config.services.push(remote(id));
        config = p
            .save_speech(&tts, config, Some(&edit(id)))
            .unwrap()
            .config
            .tts;
    }
    let b = patch(&p, PetId::Antigravity, 0, json!({"tts":{"speed":1.2}})).unwrap();
    let c = patch(
        &p,
        PetId::Dsh,
        0,
        json!({"dshEnabled":true,"tts":{"serviceId":"b","volume":0,
        "voice":"不同音色","emotion":"","scope":"[\"b\",\"model\"]"}}),
    )
    .unwrap();
    config.global=serde_json::from_value(json!({"serviceId":"a","voice":"音色","speed":0.9,"emotion":"happy","scope":"[\"a\",\"model\"]"})).unwrap();
    let updated = p.save_speech(&tts, config, None).unwrap();
    assert_eq!(updated.config.pets, c.config.pets);
    assert_eq!(updated.config.pets[1], b.config.pets[1]);
    let loaded = Profiles::open(dir.path().into())
        .speech_snapshot()
        .unwrap()
        .config;
    let resolved = loaded
        .pets
        .iter()
        .map(|pet| loaded.tts.resolve(&pet.tts).unwrap().1)
        .collect::<Vec<_>>();
    assert_eq!(
        resolved
            .iter()
            .map(|s| s.speed.unwrap())
            .collect::<Vec<_>>(),
        [0.9, 1.2, 0.9]
    );
    assert_eq!(resolved[2].voice.as_deref(), Some("不同音色"));
    assert_eq!(resolved[2].volume, Some(0.0));
    assert_eq!(resolved[2].emotion.as_deref(), Some(""));
    let mut next = loaded.tts;
    next.services[1].model = Some("new-model".into());
    next.services[1].defaults.voice = Some("新".repeat(180));
    let changed = p.save_speech(&tts, next, Some(&edit("a"))).unwrap().config;
    let (_, params) = changed.tts.resolve(&changed.pets[0].tts).unwrap();
    assert_eq!(params.voice, Some("新".repeat(180)));
    assert_eq!(params.emotion.as_deref(), Some(""));
    let cleared = patch(&p, PetId::Antigravity, 1, json!({"tts":{}}))
        .unwrap()
        .config;
    assert_eq!(
        cleared.tts.resolve(&cleared.pets[1].tts).unwrap().1.speed,
        Some(0.9)
    );
    assert!(patch(&p, PetId::Codex, 0, json!({"tts":{"serviceId":"missing"}})).is_err());
}

#[test]
fn secrets_rotate_only_after_commit_and_deletion_replaces_all_references_atomically() {
    let dir = tempdir().unwrap();
    let p = Profiles::open(dir.path().into());
    let tts = Tts::default();
    let mut next = TtsConfig::default();
    next.services.push(remote("a"));
    let secret = "session-test-credential";
    let c = Change {
        secret: Some(secret.into()),
        session_only: Some(true),
        ..edit("a")
    };
    assert!(p
        .save_speech(
            &tts,
            next.clone(),
            Some(&Change {
                confirmed: None,
                ..edit("a")
            })
        )
        .is_err());
    let mut config = p.save_speech(&tts, next, Some(&c)).unwrap().config.tts;
    let saved = config.services[1].clone();
    assert!(tts.ready(&saved));
    assert!(!Tts::default().ready(&saved));
    assert!(p.save_speech(&tts, TtsConfig::default(), None).is_err());
    let mut invalid = config.clone();
    invalid.services[1].url = Some("http://localhost:8092/v1".into());
    assert!(p.save_speech(&tts, invalid, Some(&edit("a"))).is_err());
    config.global.service_id = Some("a".into());
    let mut snapshot = p.save_speech(&tts, config, None).unwrap();
    let pet = PetId::Antigravity;
    let previous = patch(&p, pet, 0, json!({"tts":{"serviceId":"a","speed":1.2}})).unwrap();
    let json = serde_json::to_string(&previous).unwrap();
    assert!(!json.contains(secret));
    for name in ["profiles.json", "profiles.backup.json"] {
        assert!(!fs::read_to_string(dir.path().join(name))
            .unwrap()
            .contains(secret));
    }
    snapshot.config.tts.services.pop();
    snapshot.config.tts.global.service_id = Some("system".into());
    let deletion = snapshot.config.tts;
    assert!(p
        .save_speech(&tts, deletion.clone(), Some(&edit("a")))
        .is_err());
    assert_eq!(p.speech_snapshot().unwrap(), previous);
    assert!(tts.ready(&saved));
    let replace = Change {
        replacement: Some("system".into()),
        ..edit("a")
    };
    let after = p.save_speech(&tts, deletion, Some(&replace)).unwrap();
    assert!(!tts.ready(&saved));
    let b = after.config.pet(pet);
    assert_eq!(b.tts.speed, Some(1.2));
    assert_eq!(b.tts.service_id.as_deref(), Some("system"));
    assert_eq!(b.generation, 1);
    assert_eq!(b.revision, 2);
    fs::write(dir.path().join("profiles.json"), b"broken").unwrap();
    let reopened = Profiles::open(dir.path().into());
    let recovered = reopened.store().unwrap().recover(Recovery::Backup).unwrap();
    assert_eq!(recovered.config.tts.services[1], saved);
    assert!(!tts.ready(&recovered.config.tts.services[1]));
}

#[test]
fn larger_profiles_and_interrupted_credentials_leave_prior_profile_and_secret_intact() {
    let dir = tempdir().unwrap();
    let p = Profiles::open(dir.path().into());
    let tts = Tts::default();
    let mut config = TtsConfig::default();
    config.services.push(remote("a"));
    let c = Change {
        session_only: Some(true),
        secret: Some("mock-one".into()),
        ..edit("a")
    };
    let saved = p.save_speech(&tts, config, Some(&c)).unwrap();
    let mut many = saved.config.tts.clone();
    let choices = (0..100)
        .map(|i| {
            (
                "大".repeat(60) + &i.to_string(),
                "长".repeat(250) + &i.to_string(),
            )
        })
        .collect();
    many.services[1].voices = Some(choices);
    many.services[1].emotions = Some(
        (0..100)
            .map(|i| ("选".repeat(60) + &i.to_string(), "绪".repeat(94)))
            .collect(),
    );
    assert!(serde_json::to_vec_pretty(&many).unwrap().len() > 128 * 1024);
    let saved = p.save_speech(&tts, many, Some(&c)).unwrap();
    let file = dir.path().join("profiles.json");
    let old = fs::read(&file).unwrap();
    fs::write(&file, b"changed").unwrap();
    assert!(p
        .save_speech(&tts, saved.config.tts.clone(), Some(&c))
        .is_err());
    assert!(tts.ready(&saved.config.tts.services[1]));
    assert_eq!(p.speech_snapshot().unwrap(), saved);
    fs::write(&file, old).unwrap();
    assert_eq!(
        Profiles::open(dir.path().into()).speech_snapshot().unwrap(),
        saved
    )
}

#[test]
fn message_and_draft_check_ownership_capabilities_and_consent_before_transport() {
    let dir = tempdir().unwrap();
    let p = Profiles::open(dir.path().into());
    let mut current = p.speech_snapshot().unwrap();
    let mut service = remote("a");
    service.revision = 7;
    let config = &mut current.config.tts;
    config.services.push(service.clone());
    config.global.service_id = Some("a".into());
    let params = config.resolve(&Preferences::default()).unwrap().1;
    let mut request = Request {
        chat_versions: None,
        line: None,
        request_id: "local".into(),
        service_id: "a".into(),
        revision: 7,
        pet_id: Some(PetId::Codex),
        generation: Some(1),
        text: "示例".into(),
        params,
        preview: None,
    };
    assert_eq!(request.authorized(&current).unwrap(), service);
    request.params.volume = Some(0.);
    assert!(request.authorized(&current).is_err());
    request.params.volume = Some(100.);
    request.generation = Some(2);
    assert!(request.authorized(&current).is_err());
    request.generation = Some(1);
    current.config.pets[0].tts.disabled = Some(true);
    assert!(request.authorized(&current).is_err());
    current.config.pets[0].tts.disabled = None;
    let mut draft = current.config.tts.clone();
    draft.services[1].url = Some("http://localhost:9010/test".into());
    request.preview = Some(Preview {
        config: draft,
        preferences: None,
        change: None,
    });
    assert!(request.authorized(&current).is_err());
    request.preview.as_mut().unwrap().change = Some(edit("a"));
    assert_eq!(
        request.authorized(&current).unwrap().url.as_deref(),
        Some("http://localhost:9010/test")
    );
    assert_ne!(
        current.config.tts.services[1].url.as_deref(),
        Some("http://localhost:9010/test")
    );
    request.text = "字".repeat(201);
    assert!(request.authorized(&current).is_err());
    request.text = "示例".into();
    current.config.tts.revision += 1;
    assert!(request.authorized(&current).is_err());
}

#[tokio::test]
async fn studio_validates_auto_lines_and_generates_only_on_explicit_request() {
    use crate::tts::tests::{listener, respond, silence};
    let dir = tempdir().unwrap();
    let p = Profiles::open(dir.path().into());
    let packs = Packs::new(dir.path().into());
    let id = packs.test_book();
    let (server, mut service) = listener().await;
    let tts = Tts::default();
    let name = service.service_id.clone();
    service.revision = 0;
    service.speed = Some(true);
    service.instructions = Some(true);
    let mut config = TtsConfig::default();
    config.services.push(service);
    let mut config = p
        .save_speech(&tts, config, Some(&edit(&name)))
        .unwrap()
        .config
        .tts;
    config.global.service_id = Some(name.clone());
    let config = p.save_speech(&tts, config, None).unwrap().config.tts;
    let studio = |rev, value| p.edit_studio(&packs, rev, serde_json::from_value(value).unwrap());
    let work = json!({"id":"star","name":"星星","appearance":"antigravity","packId":null,
        "scale":1,"shortcuts":[],"dialogue":{"voice":"line","idleSeconds":0}});
    studio(
        0,
        json!({"type":"default","key":"antigravity","libraryId":id}),
    )
    .unwrap();
    studio(1, json!({"type":"save","work":work})).unwrap();
    let mut apply =
        json!({"type":"apply","dialogue":true,"petId":"codex","id":"star","revision":0});
    studio(2, apply.clone()).unwrap();
    let mut request = Request {
        chat_versions: None,
        line: Some(LineRef {
            library_id: id.clone(),
            id: "hello".into(),
        }),
        request_id: "auto".into(),
        service_id: name.clone(),
        revision: 1,
        pet_id: Some(PetId::Codex),
        generation: Some(1),
        text: "你好".into(),
        params: config.resolve(&Preferences::default()).unwrap().1,
        preview: None,
    };
    assert_eq!(
        request.synthesize(&p, &packs, &tts).await.unwrap_err(),
        "ttsUnconfirmed"
    );
    apply["revision"] = json!(1);
    apply["grant"] = json!({"libraryId":id,"serviceId":name,"revision":0});
    assert!(studio(3, apply.clone()).is_err());
    apply["grant"]["revision"] = json!(1);
    let applied = studio(3, apply.clone()).unwrap();
    assert!(applied.config.pets[0].grant.is_some());
    let original = request.params.clone();
    request.params.speed = Some(1.12);
    request.params.emotion = Some("轻快".into());
    assert!(request.authorized(&applied).is_err());
    let mut consent = applied.clone();
    consent.config.pets[0].grant.as_mut().unwrap().expressive = Some(true);
    assert!(request.authorized(&consent).is_ok());
    request.params.speed = Some(1.5);
    assert!(request.authorized(&consent).is_err());
    request.params.speed = Some(1.12);
    request.params.pitch = Some(0.);
    assert!(request.authorized(&consent).is_err());
    request.params.pitch = original.pitch;
    request.params.instructions = Some("未批准的内容".into());
    assert!(request.authorized(&consent).is_err());
    request
        .params
        .instructions
        .clone_from(&original.instructions);
    consent.config.pets[0].tts.speed = Some(1.);
    assert!(request.authorized(&consent).is_err());
    consent.config.pets[0].tts.speed = None;
    consent.config.pets[0].tts.volume = Some(0.);
    request.params.volume = Some(0.);
    assert!(request.authorized(&consent).is_err());
    request.params = original;
    request.text = "其他内容".into();
    assert_eq!(request.current(&p, &packs).unwrap_err(), STALE);
    request.text = "你好".into();
    request.pet_id = Some(PetId::Antigravity);
    assert_eq!(request.current(&p, &packs).unwrap_err(), "ttsUnconfirmed");
    request.pet_id = Some(PetId::Codex);
    assert!(request.generate(&p, &packs, &tts).await.is_err());
    assert!(
        tokio::time::timeout(std::time::Duration::from_millis(50), server.accept())
            .await
            .is_err()
    );
    let audio = silence();
    let (result, (_, body)) = tokio::join!(
        request.synthesize(&p, &packs, &tts),
        respond(&server, &audio)
    );
    assert_eq!(result.unwrap().0, audio);
    assert_eq!(body["input"], "你好");

    let revoke = studio(4, json!({"type":"revoke","petId":"codex","revision":2})).unwrap();
    assert!(revoke.config.pets[0].grant.is_none());
    assert!(request.current(&p, &packs).is_err());
    apply["revision"] = json!(3);
    studio(5, apply.clone()).unwrap();
    let lost = studio(
        6,
        json!({"type":"default","key":"antigravity","libraryId":packs.test_book()}),
    )
    .unwrap();
    assert!(lost.config.pets[0].grant.is_none());
    studio(
        7,
        json!({"type":"default","key":"antigravity","libraryId":id}),
    )
    .unwrap();
    assert!(request.current(&p, &packs).is_err());
    apply["revision"] = json!(4);
    studio(8, apply).unwrap();
    assert!(request.current(&p, &packs).is_ok());
    let mut altered = config;
    altered.services[1].model = Some("other".into());
    let changed = p.save_speech(&tts, altered, Some(&edit(&name))).unwrap();
    assert!(changed.config.pets[0].grant.is_none());
    assert!(request.current(&p, &packs).is_err());

    request.line = None;
    request.revision = 2;
    request.request_id = "manual".into();
    request.text = "手动生成".into();
    let (token, (_, body)) =
        tokio::join!(request.generate(&p, &packs, &tts), respond(&server, &audio));
    assert!(token.unwrap().starts_with("draft-"));
    assert_eq!(body["input"], "手动生成");
    request.request_id = "cancelled".into();
    tts.cancel("cancelled");
    assert_eq!(
        request.generate(&p, &packs, &tts).await.unwrap_err(),
        "ttsCancelled"
    );
    request.text = "字".repeat(201);
    assert_eq!(
        request.generate(&p, &packs, &tts).await.unwrap_err(),
        "ttsTooLong"
    );
    assert!(
        tokio::time::timeout(std::time::Duration::from_millis(50), server.accept())
            .await
            .is_err()
    );
}

#[test]
fn ordinary_snapshot_roundtrips_presence_without_exposing_key_handles() {
    let dir = tempdir().unwrap();
    let p = Profiles::open(dir.path().into());
    let tts = Tts::default();
    let mut config = TtsConfig::default();
    config.services.push(remote("a"));
    let mut change = edit("a");
    change.secret = Some("synthetic-voice".into());
    change.session_only = Some(true);
    let saved = p.save_speech(&tts, config, Some(&change)).unwrap();
    let data = serde_json::to_value(&saved).unwrap();
    assert_eq!(data["tts"]["services"][1]["credential"], "stored");
    let mut view: TtsConfig = serde_json::from_value(data["tts"].clone()).unwrap();
    p.restore_handles(&mut view).unwrap();
    assert_eq!(view, saved.config.tts);
    view.services[1].credential = Some("invalid".into());
    assert!(p.restore_handles(&mut view).is_err());
}

#[test]
fn expression_ranges_respect_http_placeholders_and_neutral_overrides() {
    let mut config = TtsConfig::default();
    let service = Service {
        kind: Kind::Http, service_id: "test".into(), enabled: true,
        template: Some(r#"{"input":"{{text}}","pitch":"{{pitch}}","tone":"{{instructions}}","rate":"{{speed}}"}"#.into()),
        max_speed: Some(1.1), ..Default::default()
    };
    config.services.push(service.clone());
    let prefs = Preferences {
        service_id: Some("test".into()),
        ..Default::default()
    };
    let base = config.resolve(&prefs).unwrap().1;
    let mut request = Params {
        pitch: Some(0.),
        speed: Some(1.1),
        instructions: Some("平静".into()),
        ..base.clone()
    };
    let check = |p: &Preferences, r: &Params| config.allows_expression(&service, p, &base, r);
    assert!(check(&prefs, &request));
    request.speed = Some(1.11);
    assert!(!check(&prefs, &request));
    request.speed = Some(1.1);
    request.emotion = Some("平静".into());
    assert!(!check(&prefs, &request));
    request.emotion.clone_from(&base.emotion);
    let neutral = Preferences {
        scope: Some(r#"["test",""]"#.into()),
        instructions: Some(String::new()),
        ..prefs
    };
    assert!(!check(&neutral, &request));
}
