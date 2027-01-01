mod lines;
#[cfg(all(target_os = "macos", feature = "embed-solo"))]
mod macos;
use super::*;
use crate::{
    core::{studio::snapshot::Source, PetId},
    packs::recipient::Content,
};
use serde_json::json;
use tempfile::tempdir;

fn options() -> Selection {
    Selection {
        source: Source::Pet { id: PetId::Codex },
        preset: None,
        program: "光之精灵".into(),
        edition: "1.2.3".into(),
        nickname: Some("萤萤".into()),
        audio: true,
        behavior: true,
        persona: true,
        lines: true,
        model: None,
        extras: vec![],
        remove_unavailable: false,
    }
}
fn approve(preview: &Preview) -> Approval {
    let report = &preview.review.report;
    Approval {
        source_revision: report.source_revision.clone(),
        manifest_digest: report.manifest_digest.clone(),
        accepted: report.missing_optional.clone(),
    }
}
fn work(profiles: &Profiles, packs: &Packs) -> Selection {
    let mut store = profiles.store().unwrap();
    let config = &mut store.snapshot.config;
    let id = packs.solo_fixture();
    config.pets.clear();
    config.studio = serde_json::from_value(json!({"revision":1,"defaults":{},"works":[{
        "id":"work-aa","name":"同名","appearance":"codex","packId":id,"scale":1,
        "dialogue":{"voice":"line","idleSeconds":45},"shortcuts":["snack"],
        "persona":{"style":"公开设定"},
        "behavior":{"events":{"head":{"lineIds":["pet"]}}}
    }]}))
    .unwrap();
    Selection {
        source: Source::Work {
            id: "work-aa".into(),
        },
        ..options()
    }
}

#[test]
fn solo_author_must_review_the_latest_source_and_each_original_can_only_be_saved_once() {
    let tmp = tempdir().unwrap();
    let profiles = Profiles::open(tmp.path().into());
    let packs = Packs::new(tmp.path().into());
    let jobs = Jobs::default();
    let initial = jobs
        .review(options(), icon::Choice::Default, &profiles, &packs)
        .unwrap();
    let approval = approve(&initial);
    assert_eq!(initial.review.manifest.pet.name, "萤萤");
    assert_eq!(initial.review.manifest.program, "光之精灵");
    jobs.save::<()>(&approval, |_, flag| {
        assert!(jobs
            .review(options(), icon::Choice::Default, &profiles, &packs)
            .is_err());
        assert!(jobs.save::<()>(&approval, |_, _| panic!()).is_err());
        jobs.cancel().unwrap();
        assert!(flag.load(Ordering::Acquire));
        Ok(None)
    })
    .unwrap();
    profiles.store().unwrap().snapshot.config.pets[0].revision += 1;
    assert_eq!(
        jobs.save::<()>(&approval, |request, _| {
            request.approved(&profiles, &packs, &approval)?;
            Ok(None)
        })
        .unwrap_err(),
        STALE
    );
    let next = jobs
        .review(options(), icon::Choice::Default, &profiles, &packs)
        .unwrap();
    assert!(jobs.save::<()>(&approval, |_, _| panic!()).is_err());
    let approval = approve(&next);
    assert!(jobs
        .save::<()>(&approval, |_, _| Err("disk".into()))
        .is_err());
    jobs.save(&approval, |request, _| {
        request.approved(&profiles, &packs, &approval)?;
        Ok(Some(((), tmp.path().to_owned())))
    })
    .unwrap();
    assert!(jobs.save::<()>(&approval, |_, _| panic!()).is_err());
    assert!(jobs.state().unwrap().last.is_some());
    let last = approve(
        &jobs
            .review(options(), icon::Choice::Default, &profiles, &packs)
            .unwrap(),
    );
    jobs.cancel().unwrap();
    assert!(jobs.save::<()>(&last, |_, _| panic!()).is_err());
}

#[test]
fn solo_offline_receiver_reads_only_reviewed_frames_lines_and_clips_without_source() {
    let (bundle, preview) = {
        let tmp = tempdir().unwrap();
        let profiles = Profiles::open(tmp.path().into());
        let packs = Packs::new(tmp.path().into());
        let input = work(&profiles, &packs);
        let jobs = Jobs::default();
        let preview = jobs
            .review(
                input.clone(),
                icon::Choice::Portrait { builtin: None },
                &profiles,
                &packs,
            )
            .unwrap();
        let approval = approve(&preview);
        let bundle = jobs
            .save(&approval, |request, _| {
                Ok(Some((
                    request.approved(&profiles, &packs, &approval)?,
                    tmp.path().to_owned(),
                )))
            })
            .unwrap()
            .unwrap();
        let stripped = Selection {
            lines: false,
            behavior: false,
            persona: false,
            audio: false,
            ..input
        };
        let muted = jobs
            .review(stripped, icon::Choice::Default, &profiles, &packs)
            .unwrap();
        let m = &muted.review.manifest;
        assert!(
            m.pet.lines.is_none()
                && m.pet.persona.is_none()
                && m.pet.behavior.is_none()
                && m.icon.is_none()
        );
        assert!(!m
            .files
            .iter()
            .any(|f| f.key.starts_with("audio-") || f.kind == "wav"));
        assert!(m.optional.is_empty());
        let current = approve(&muted);
        let id = std::fs::read_dir(tmp.path().join("packs-v2"))
            .unwrap()
            .next()
            .unwrap()
            .unwrap()
            .file_name();
        std::fs::remove_file(
            tmp.path()
                .join("packs-v2")
                .join(id)
                .join("installation.json"),
        )
        .unwrap();
        assert!(jobs
            .save::<()>(&current, |request, _| {
                request.approved(&profiles, &packs, &current)?;
                Ok(None)
            })
            .is_err());
        (bundle, preview)
    };
    assert_eq!(bundle.manifest, preview.review.manifest);
    assert_eq!(
        ai_fairy::solo::digest(bundle.file("icon.png").unwrap()),
        preview.icon.token
    );
    let tmp = tempdir().unwrap();
    let content = Content::open(&bundle, tmp.path()).unwrap();
    let id = format!("pack-{}", &bundle.manifest.release[..24]);
    let book = content.book(&id).unwrap();
    let line = &book["lines"][0];
    assert_eq!(line["text"], "你好");
    assert_eq!(
        content.audio(line["audio"].as_str().unwrap()).unwrap(),
        crate::tts::tests::silence()
    );
    assert!(content.audio("personal.WAV").is_err());
    assert!(content.book("unknown").is_err());
    assert!(content.plan("main", "idle", None).is_err());
    assert!(content.plan(&id, "idle", Some("foreign")).is_err());
    assert!(content
        .still(&id, None, None)
        .unwrap()
        .starts_with(b"\x89PNG"));
    assert!(content.still(&id, None, Some(u64::MAX)).is_err());
    assert!(content.model(&id, 1, None).is_err());
    let plan = content.plan(&id, "playing", None).unwrap();
    assert!(plan["candidates"]
        .as_array()
        .unwrap()
        .iter()
        .any(|a| content
            .strip(&id, a["assetId"].as_u64().unwrap() as u16, 0, None)
            .is_ok_and(|b| b.starts_with(b"AFSP\x01\x00") && b[12..].starts_with(b"\x89PNG"))));
    let (asset, video) = plan["candidates"]
        .as_array()
        .unwrap()
        .iter()
        .find_map(|a| {
            let asset = a["assetId"].as_u64().unwrap() as u16;
            content
                .media(&id, asset, false, None, None)
                .ok()
                .map(|data| (asset, data))
        })
        .unwrap();
    let framed = content.media(&id, asset, false, Some(500), None).unwrap();
    assert_eq!(
        framed.split_at(video.len()),
        (video.as_slice(), &b"AFVT\x01\0\0\0"[..])
    );
    assert_eq!(
        content.media(&id, asset, false, None, Some(900)).unwrap(),
        video
    );
    assert!(content.media(&id, asset, true, None, None).is_err());
    assert!(content.media(&id, asset, true, None, Some(900)).is_err());
    drop(content);
    assert_eq!(std::fs::read_dir(tmp.path()).unwrap().count(), 0);
}

#[test]
fn solo_local_icon_requires_a_visible_png_and_current_picker_digest() {
    let tmp = tempdir().unwrap();
    let file = tmp.path().join("test.png");
    for w in [4, 32, 2049] {
        image::RgbaImage::new(w, 32).save(&file).unwrap();
        assert!(icon::Icon::from_file(&file).is_err());
    }
    std::fs::write(&file, b"invalid").unwrap();
    assert!(icon::Icon::from_file(&file).is_err());
    image::RgbaImage::from_pixel(40, 20, image::Rgba([40, 123, 100, 255]))
        .save(&file)
        .unwrap();
    let jobs = Jobs::default();
    let selected = icon::Icon::from_file(&file).unwrap();
    let token = selected.preview().token;
    jobs.state().unwrap().picked = Some(selected);
    let profiles = Profiles::open(tmp.path().into());
    let packs = Packs::new(tmp.path().into());
    assert!(jobs
        .review(
            options(),
            icon::Choice::Local {
                token: String::new()
            },
            &profiles,
            &packs
        )
        .is_err());
    let preview = jobs
        .review(
            options(),
            icon::Choice::Local {
                token: token.clone(),
            },
            &profiles,
            &packs,
        )
        .unwrap();
    assert_eq!(preview.icon.token, token);
}

#[cfg(all(windows, feature = "embed-solo"))]
#[test]
fn solo_selected_programs_run_without_the_house() {
    use ai_fairy::solo::archive;
    use std::{fs, process::Command};
    let dest = tempdir().unwrap();
    for (custom, preset) in [
        (false, None),
        (true, None),
        (false, Some("ai")),
        (true, Some("full")),
    ] {
        let expected = preset.unwrap_or("offline");
        let file = {
            let tmp = tempdir().unwrap();
            let profiles = Profiles::open(tmp.path().into());
            let packs = Packs::new(tmp.path().into());
            let mut input = if custom {
                work(&profiles, &packs)
            } else {
                options()
            };
            input.preset = preset.map(String::from);
            let jobs = Jobs::default();
            let choice = if custom {
                icon::Choice::Portrait { builtin: None }
            } else {
                icon::Choice::Default
            };
            let review = jobs.review(input, choice, &profiles, &packs).unwrap();
            let approval = approve(&review);
            let filename = &review.file_name;
            let path = tmp.path().join(filename);
            fs::write(&path, b"do not overwrite").unwrap();
            let produce = |request: &Request, flag: &AtomicBool| {
                let bundle = request.approved(&profiles, &packs, &approval)?;
                let output = write(tmp.path(), &bundle, flag, &Channel::new(|_| Ok(())))?;
                Ok(Some((output, tmp.path().to_owned())))
            };
            let conflict = jobs.save(&approval, produce).unwrap_err();
            assert!(conflict.contains("同名"), "{conflict}");
            assert_eq!(fs::read(&path).unwrap(), b"do not overwrite");
            fs::remove_file(&path).unwrap();
            let saved = jobs.save(&approval, produce).unwrap().unwrap();
            assert_eq!(saved.receipt.manifest_digest, approval.manifest_digest);
            assert_eq!(saved.bytes, fs::metadata(&path).unwrap().len());
            let reopened = archive::open(&path, &|| false).unwrap();
            assert_eq!(reopened.manifest, review.review.manifest);
            assert_eq!(reopened.manifest.preset, expected);
            let active = reopened.manifest.effective(CAPABILITIES, &[]).unwrap();
            assert_eq!(active, ["play", "audio"]);
            let copied = dest.path().join(filename);
            fs::copy(path, &copied).unwrap();
            copied
        };
        let status = Command::new(&file)
            .current_dir(dest.path())
            .arg("--solo-self-check")
            .status()
            .unwrap();
        assert!(status.success(), "{status}");
        assert_eq!(fs::read_dir(dest.path()).unwrap().count(), 1);
        // An exited image can briefly remain mapped by Windows or a scanner.
        // Retry only ERROR_SHARING_VIOLATION, never execution or validation.
        for attempt in 0..=20 {
            match fs::remove_file(&file) {
                Ok(()) => break,
                Err(error) if error.raw_os_error() == Some(32) && attempt < 20 => {
                    std::thread::sleep(std::time::Duration::from_millis(100));
                }
                Err(error) => panic!("cannot remove exported fixture {file:?}: {error}"),
            }
        }
        assert!(!file.try_exists().unwrap());
        let source = if custom { "work" } else { "pet" };
        println!("\nsolo-windows-fixture-ok {source} {expected}");
    }
}

#[test]
fn solo_ai_preset_has_no_author_service_material_or_implicit_grants() {
    let root = tempdir().unwrap();
    let profiles = crate::core::Profiles::open(root.path().into());
    let packs = Packs::new(root.path().into());
    let mut input = options();
    input.preset = Some("ai".into());
    let job = Request {
        input,
        icon: icon::Choice::Default,
        picked: None,
        release: "1".repeat(32),
    };
    let (bundle, view) = job.prepare(&profiles, &packs).unwrap();
    assert_eq!(bundle.manifest.preset, "ai");
    assert_eq!(
        bundle.manifest.required,
        ["play", "chat", "memory", "networkVoice"]
    );
    assert!(bundle.manifest.optional.iter().any(|f| f == "systemVoice"));
    assert!(view.review.report.missing_optional.is_empty());
    assert!(bundle
        .manifest
        .effective(CAPABILITIES, &[])
        .unwrap()
        .iter()
        .all(|s| matches!(*s, "play" | "audio")));
    let document = serde_json::to_string(&bundle.manifest).unwrap();
    for name in [
        "accountRef",
        "baseUrl",
        "credential",
        "Authorization",
        "grant",
        "sessionId",
    ] {
        assert!(!document.contains(name));
    }
}

#[test]
fn solo_full_template_has_no_login_permission_in_the_archive() {
    let root = tempdir().unwrap();
    let profiles = crate::core::Profiles::open(root.path().into());
    let packs = Packs::new(root.path().into());
    let mut input = options();
    input.preset = Some("full".into());
    let job = Request {
        input,
        icon: icon::Choice::Default,
        picked: None,
        release: "1".repeat(32),
    };
    let (bundle, review) = job.prepare(&profiles, &packs).unwrap();
    let manifest = &bundle.manifest;
    for name in [
        "follow",
        "autoStart",
        "work",
        "quota",
        "chat",
        "memory",
        "networkVoice",
    ] {
        assert!(manifest.required.iter().any(|f| f == name));
    }
    assert!(review.review.report.missing_optional.is_empty());
    assert!(manifest
        .effective(CAPABILITIES, &[])
        .unwrap()
        .iter()
        .all(|f| matches!(*f, "play" | "audio")));
    let text = serde_json::to_string(manifest).unwrap();
    for field in [
        "accountRef",
        "grant",
        "runtimePath",
        "programPath",
        "workCode",
        "authToken",
        "credential",
        "sessionId",
        "wallet",
        "login-location",
    ] {
        assert!(!text.contains(field));
    }
}
