mod actions;
mod model;
use super::*;
use ai_fairy::solo::Approval;
use serde_json::json;
use std::fs;
use tempfile::tempdir;

fn options() -> Selection {
    Selection {
        source: Source::Pet { id: PetId::Codex },
        preset: None,
        program: "同行".into(),
        nickname: None,
        edition: "1.0.0".into(),
        persona: true,
        lines: true,
        audio: true,
        behavior: true,
        model: None,
        extras: vec![],
        remove_unavailable: false,
    }
}
fn release() -> String {
    "a".repeat(32)
}

#[test]
fn solo_public_snapshot_is_allowlisted_and_rechecks_selection() {
    let dir = tempdir().unwrap();
    let p = Profiles::open(dir.path().into());
    let packs = Packs::new(dir.path().into());
    let mut input = options();
    {
        let mut store = p.store().unwrap();
        let pets = &mut store.snapshot.config.pets;
        pets[0].aliases = vec!["private-marker".into()];
        pets[0].voice = "private-voice".into();
        pets[0].account_ref = Some("acct-1234567890abcdef".into());
        pets[0].shortcuts.clear();
        pets[0].dialogue.idle_seconds = 0;
        pets[1].name = pets[0].name.clone();
        pets[1].scale = 1.3;
    }
    let (bundle, review) = p.prepare_solo(&packs, &input, release()).unwrap();
    assert!(bundle.payload.is_empty());
    assert_eq!(review.manifest.pet.builtin, "codex");
    assert!(review.manifest.pet.shortcuts.is_empty());
    assert_eq!(review.manifest.pet.idle_seconds, 0);
    let text = serde_json::to_string(&review).unwrap();
    for private in [
        "accountRef",
        "private-marker",
        "private-voice",
        "acct-1234567890abcdef",
        "apiKey",
        "generation",
        "chatHistory",
        "antigravity",
    ] {
        assert!(!text.contains(private), "{private}");
    }
    let approved = Approval {
        source_revision: review.report.source_revision,
        manifest_digest: review.report.manifest_digest,
        accepted: vec![],
    };
    input.source = Source::Pet {
        id: PetId::Antigravity,
    };
    let (_, next) = p.prepare_solo(&packs, &input, release()).unwrap();
    assert_eq!(next.manifest.pet.scale, 1.3);
    assert!(next.report.confirm(&approved).is_err());
    assert!(!dir.path().join("profiles.json").exists());
}

#[test]
fn solo_saved_work_resolves_defaults_public_text_and_rule_references() {
    let dir = tempdir().unwrap();
    let p = Profiles::open(dir.path().into());
    let packs = Packs::new(dir.path().into());
    let book = packs.test_book();
    let mut input = options();
    input.source = Source::Work {
        id: "draft-test".into(),
    };
    {
        let mut store = p.store().unwrap();
        let studio = &mut store.snapshot.config.studio;
        studio.defaults.insert("codex".into(), book.clone());
        studio.works.push(serde_json::from_value(json!({
            "name":"点点","id":"draft-test","packId":null,"appearance":"codex","scale":0.8,
            "shortcuts":["head","spin"],"dialogue":{"voice":"preferTts","idleSeconds":0},
            "persona":{"style":"公开口吻"},
            "behavior":{"idleSeconds":0,"events":{"summon":{"lineIds":["hello"],"cooldown":0},"head":{"enabled":false}}}
        })).unwrap());
    }
    let (bundle, review) = p.prepare_solo(&packs, &input, release()).unwrap();
    assert_eq!(review.modules["persona.json"]["style"], "公开口吻");
    assert_eq!(review.modules["lines.json"]["lines"][0]["text"], "你好");
    assert_eq!(
        review.modules["behavior.json"]["events"]["head"]["enabled"],
        false
    );
    assert_eq!(review.manifest.pet.shortcuts, ["head", "spin"]);
    assert_eq!(review.manifest.pet.idle_seconds, 0);
    assert!(!String::from_utf8_lossy(&bundle.payload).contains(&book));
    let approved = Approval {
        source_revision: review.report.source_revision,
        manifest_digest: review.report.manifest_digest,
        accepted: vec![],
    };
    {
        let mut store = p.store().unwrap();
        let studio = &mut store.snapshot.config.studio;
        studio.revision += 1;
        studio.works[0].dialogue.library_id = Some("none".into());
    }
    let err = p.prepare_solo(&packs, &input, release()).err().unwrap();
    assert!(err.contains("behavior.events.summon.lineIds[0]"), "{err}");
    input.behavior = false;
    input.persona = false;
    let (_, next) = p.prepare_solo(&packs, &input, release()).unwrap();
    assert!(next.modules.is_empty());
    assert!(next.report.confirm(&approved).is_err());
    p.store().unwrap().snapshot.config.studio.works.clear();
    assert!(p.prepare_solo(&packs, &input, release()).is_err());
}

#[test]
fn solo_visual_remains_self_contained_after_sources_are_removed() {
    let mut input = options();
    let bundle = {
        let dir = tempdir().unwrap();
        let p = Profiles::open(dir.path().into());
        let packs = Packs::new(dir.path().into());
        let id = packs.solo_fixture();
        p.store().unwrap().snapshot.config.pets[0].pack_id = Some(id.clone());
        fs::write(dir.path().join("unrelated.private"), "never-copy").unwrap();
        let (bundle, review) = p.prepare_solo(&packs, &input, release()).unwrap();
        assert_eq!(
            review.modules["appearance.json"]["actions"]["playing"]
                .as_array()
                .unwrap()
                .len(),
            2
        );
        assert_eq!(
            review
                .manifest
                .files
                .iter()
                .filter(|f| f.kind == "wav")
                .count(),
            1
        );
        assert!(review.manifest.files.iter().any(|f| f.kind == "webm"));
        assert!(review
            .manifest
            .files
            .iter()
            .any(|f| f.key.starts_with("sheet-")));
        for marker in ["never-copy", "personal.WAV", "unrelated.mp3", &id] {
            assert!(!String::from_utf8_lossy(&bundle.payload).contains(marker));
        }
        input.audio = false;
        let (muted, _) = p.prepare_solo(&packs, &input, release()).unwrap();
        assert!(!muted
            .manifest
            .files
            .iter()
            .any(|f| f.kind == "wav" || f.key.starts_with("audio-")));
        assert!(muted.manifest.files.iter().any(|f| f.kind == "webm"));
        input.lines = false;
        let (silent, _) = p.prepare_solo(&packs, &input, release()).unwrap();
        assert_eq!(silent.manifest.pet.lines, None);
        bundle
    };
    let receipt = bundle.manifest.verify(&bundle.payload).unwrap();
    assert_eq!(receipt.payload_bytes, bundle.payload.len() as u64);
    assert!(bundle.file("poster.png").is_some());
    assert!(bundle.file("../profiles.json").is_none());
}
