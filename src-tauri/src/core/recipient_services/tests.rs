use super::*;
use crate::{
    credentials::Partition,
    tts::tests::{listener, respond, silence},
};
use ai_fairy::solo::scope::{Domain, Scope};
use serde_json::{json, Value};
use tempfile::tempdir;
use tokio::time::{timeout, Duration};

fn fixture(preset: &str) -> (Manifest, Scope, Access) {
    let mut manifest =
        ai_fairy::solo::read(include_bytes!("../../../../docs/solo.sample.json")).unwrap();
    manifest.preset = preset.into();
    if preset != "offline" {
        manifest
            .required
            .extend(["chat".into(), "memory".into(), "networkVoice".into()]);
    }
    let id = PetId::parse(&format!("pet-{}", manifest.release)).unwrap();
    let scope = Scope::verified(&manifest, &[]).unwrap();
    let access = Access {
        features: Features::of(&manifest),
        id,
        owner: |_| None,
        book: Some(format!("pack-{}", &manifest.release[..24])),
        lines: [("welcome".into(), "早安".into())].into(),
    };
    (manifest, scope, access)
}
#[test]
fn solo_edition_command_routes_and_first_open_are_closed_by_default() {
    for edition in ["offline", "ai", "full"] {
        let (manifest, _, a) = fixture(edition);
        for command in [
            "get_profiles",
            "open_official_app",
            "save_book",
            "update_profile",
            "quota",
            "generate_line_audio",
        ] {
            assert!(!a.features.accepts(command))
        }
        for command in [
            "save_chat",
            "test_chat",
            "send_chat",
            "preview_photo",
            "edit_private",
            "synthesize_tts",
            "solo_grant",
        ] {
            assert_eq!(a.features.accepts(command), edition != "offline")
        }
        assert!(a.features.accepts("save_tts"));
        for command in [
            "solo_services",
            "send_chat",
            "preview_photo",
            "test_chat",
            "solo_voice",
            "edit_private",
            "synthesize_tts",
        ] {
            assert_eq!(
                a.features.permitted(command, || false),
                edition != "full" && a.features.accepts(command)
            );
            assert_eq!(
                a.features.permitted(command, || true),
                a.features.accepts(command)
            );
        }
        let dir = tempdir().unwrap();
        let profiles = profiles(dir.path().into(), &manifest, &a).unwrap();
        let store = profiles.store().unwrap();
        let config = &store.snapshot.config;
        assert!(config.chat.services.is_empty());
        assert_eq!(config.pets.len(), 1);
        let pet = config.require(a.id).unwrap();
        assert_eq!(pet.chat.choice.mode, chat::Mode::Off);
        assert!(!pet.chat.authorized && pet.grant.is_none());
        assert_eq!(pet.tts.disabled, Some(true));
        assert!(std::fs::read_dir(dir.path()).unwrap().next().is_none());
        assert_eq!(config.tts.services.len(), 1);
        let mut remote = config.tts.clone();
        remote.services[0].kind = Kind::Http;
        assert_eq!(a.features.check_tts(&remote).is_ok(), edition != "offline");
    }
}
#[test]
fn solo_keys_are_disjoint_and_wrong_pet_cannot_load_saved_profiles() {
    let (mut m, a, access) = fixture("ai");
    let dir = tempdir().unwrap();
    let p = profiles(dir.path().into(), &m, &access).unwrap();
    allow_voice(&p, &access, 0, true).unwrap();
    let original = m.clone();
    m.edition = "1.1.0".into();
    let b = Scope::verified(&m, &[]).unwrap();
    let mut accounts = std::collections::BTreeSet::new();
    for scope in [&a, &b] {
        for domain in [Domain::Memory, Domain::Chat, Domain::Tts] {
            assert!(accounts.insert(Partition::new(scope, domain).account("copied")))
        }
    }
    assert!(accounts.insert(Partition::default().account("copied")));
    let same = profiles(dir.path().into(), &original, &access).unwrap();
    assert_eq!(
        same.store()
            .unwrap()
            .snapshot
            .config
            .require(access.id)
            .unwrap()
            .tts
            .disabled,
        Some(false)
    );
    let wrong = Access {
        id: PetId::Dsh,
        ..access
    };
    assert!(profiles(dir.path().into(), &m, &wrong).is_err());
}
#[test]
fn solo_chat_session_secret_never_reaches_json_or_other_recipients() {
    let (m, scope, access) = fixture("ai");
    let dir = tempdir().unwrap();
    let p = profiles(dir.path().into(), &m, &access).unwrap();
    let keys = chat::Keyring::scoped(&scope, dir.path());
    let sessions = Sessions::default();
    let save = |revision, edit: Value| {
        p.save(
            &keys,
            &sessions,
            revision,
            serde_json::from_value(edit).unwrap(),
        )
    };
    let service = json!({"serviceId":"draft","revision":0,"targetRevision":0,"name":"接收方","baseUrl":"http://127.0.0.1:9876/v1","enabled":true,"protocol":"openai","auth":"bearer","defaultModel":"first"});
    let s=save(0,json!({"type":"save","service":service,"confirmed":true,"secret":"local-fixture","sessionOnly":true})).unwrap();
    let service = &s.config.chat.services[0];
    assert_eq!(
        keys.read(service).unwrap().as_deref(),
        Some("local-fixture")
    );
    assert!(chat::Keyring::default().read(service).is_err());
    assert!(chat::Keyring::scoped(&scope, dir.path())
        .read(service)
        .is_err());
    assert!(!std::fs::read_to_string(dir.path().join("profiles.json"))
        .unwrap()
        .contains("local-fixture"));
    assert!(!serde_json::to_string(&s).unwrap().contains("local-fixture"));
    let s=save(1,json!({"type":"bind","petId":access.id,"petRevision":0,"choice":{"mode":"direct","serviceId":service.service_id},"confirmed":true})).unwrap();
    let generation = s.config.pets[0].chat.generation;
    let target:Target=serde_json::from_value(json!({"petId":access.id,"generation":generation,"runtime":"unbound","accountRef":null,"sessionId":"s","direct":{"serviceId":service.service_id,"revision":1,"model":"first","personaRevision":0,"memoryRevision":0}})).unwrap();
    assert!(p.direct_service(&target).is_err());
    save(
        2,
        json!({"type":"authorize","petId":access.id,"generation":generation,"allow":true}),
    )
    .unwrap();
    assert!(p.direct_service(&target).is_ok());
    save(
        3,
        json!({"type":"authorize","petId":access.id,"generation":generation,"allow":false}),
    )
    .unwrap();
    assert!(p.direct_service(&target).is_err());
}
#[tokio::test]
async fn solo_paid_line_is_exact_single_use_and_never_resumes_after_revocation() {
    for custom in [false, true] {
        let (m, scope, a) = fixture("ai");
        let tmp = tempdir().unwrap();
        let p = profiles(tmp.path().into(), &m, &a).unwrap();
        let tts = Tts::scoped(&scope, tmp.path());
        allow_voice(&p, &a, 0, true).unwrap();
        let (server, mut service) = listener().await;
        service.revision = 0;
        if custom {
            service.kind = Kind::Http;
            service.template = Some(r#"{"say":"{{text}}","speaker":"{{voice}}"}"#.into());
        }
        let id = service.service_id.clone();
        let mut config = TtsConfig::default();
        config.services.push(service);
        let edit = Change {
            service_id: id.clone(),
            confirmed: Some(true),
            ..Default::default()
        };
        let mut config = p.save_speech(&tts, config, Some(&edit)).unwrap().config.tts;
        config.global.service_id = Some(id.clone());
        let config = p.save_speech(&tts, config, None).unwrap().config.tts;
        let (_, params) = config.resolve(&Default::default()).unwrap();
        let request = |request: &str, text: &str| {
            serde_json::from_value::<speech::Request>(json!({
            "requestId":request,"line":{"libraryId":a.book,"id":"welcome"},"serviceId":id,"revision":1,
            "petId":a.id,"generation":1,"text":text,"params":params
        })).unwrap()
        };
        let mut valid = request("first", "早安");
        assert!(valid.check_role(true, &p).is_err());
        valid.check_role(false, &p).unwrap();
        assert!(valid.synthesize(&p, &a, &tts).await.is_err());
        let permission = Grant {
            expressive: None,
            library_id: a.book.clone().unwrap(),
            service_id: id.clone(),
            revision: 1,
        };
        grant(&p, &a, 1, Some(permission)).unwrap();
        assert!(request("forged", "私人对话")
            .synthesize(&p, &a, &tts)
            .await
            .is_err());
        let audio = silence();
        let (result, (_, body)) = timeout(Duration::from_secs(8), async {
            tokio::join!(valid.synthesize(&p, &a, &tts), respond(&server, &audio))
        })
        .await
        .unwrap();
        assert_eq!(result.unwrap().0, audio);
        assert_eq!(body[if custom { "say" } else { "input" }], "早安");
        assert!(valid.synthesize(&p, &a, &tts).await.is_err());
        grant(&p, &a, 2, None).unwrap();
        assert!(request("after", "早安")
            .synthesize(&p, &a, &tts)
            .await
            .is_err());
        assert!(timeout(Duration::from_millis(30), server.accept())
            .await
            .is_err());
        let p = profiles(tmp.path().into(), &m, &a).unwrap();
        assert!(request("restart", "早安")
            .synthesize(&p, &a, &tts)
            .await
            .is_err());
    }
}
