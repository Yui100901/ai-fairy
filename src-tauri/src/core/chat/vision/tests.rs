use super::*;
use crate::{
    adapters::chat::tests::local,
    core::{chat::Mode, PetId},
    test_paths::tempdir,
};
use base64::{engine::general_purpose::STANDARD, Engine};
use image::{DynamicImage, ImageFormat, Rgba, RgbaImage};
use schema::{Pose, View};
use serde_json::{json, Value};
use std::{future::pending, io::Cursor};

fn scope() -> Scope {
    serde_json::from_value(json!({
        "target":{
            "petId":"codex","runtime":"unbound","generation":3,
            "direct":{"serviceId":"loopback","revision":1,"model":"local-model",
            "personaRevision":0,"memoryRevision":0}
        },
        "revision":2,"serviceRevision":1
    }))
    .unwrap()
}

fn pose(view: View) -> Pose {
    Pose {
        view,
        action: "privateAction".into(),
        frame: 12345,
    }
}

fn capture(view: View, red: u8) -> Capture {
    let mut image = RgbaImage::new(256, 256);
    image.put_pixel(2, 2, Rgba([red, 0, 0, 255]));
    image.put_pixel(4, 4, Rgba([red, 2, 3, 0]));
    let mut stream = Cursor::new(Vec::new());
    DynamicImage::ImageRgba8(image)
        .write_to(&mut stream, ImageFormat::Png)
        .unwrap();
    Capture {
        pose: pose(view),
        png: STANDARD.encode(stream.into_inner()),
    }
}

#[test]
fn preview_checks_scope_and_pixels_and_binds_ordered_views_once() {
    let jobs = Jobs::default();
    assert!(jobs.issue(scope(), vec![]).is_err());
    assert!(jobs
        .issue(
            scope(),
            vec![capture(View::Flat, 1), capture(View::Left, 2)]
        )
        .is_err());
    assert!(jobs
        .issue(
            scope(),
            vec![capture(View::Right, 1), capture(View::Right, 2)]
        )
        .is_err());
    let frames = vec![capture(View::Front, 1), capture(View::Back, 2)];
    let raw = frames[0].png.clone();
    let preview = jobs.issue(scope(), frames).unwrap();
    assert_ne!(raw, preview.images[0]);
    let confirm = || Confirm {
        token: preview.token.clone(),
        images: preview.images.clone(),
        permitted: true,
        confirmed: true,
    };
    let mut swapped = confirm();
    swapped.images.swap(0, 1);
    assert!(matches!(jobs.consume(swapped), Err(Fault::Stale)));
    assert!(matches!(
        jobs.consume(Confirm {
            permitted: false,
            ..confirm()
        }),
        Err(Fault::Restricted)
    ));
    assert!(matches!(
        jobs.consume(Confirm {
            confirmed: false,
            ..confirm()
        }),
        Err(Fault::Restricted)
    ));
    let mut active = jobs.consume(confirm()).unwrap();
    assert!(jobs.consume(confirm()).is_err());
    assert!(!jobs.discard("wrong"));
    assert!(jobs.discard(&preview.token));
    assert!(active.cancel.try_recv().is_ok());
    assert!(jobs.consume(confirm()).is_err());
    let review = jobs.issue(scope(), vec![capture(View::Flat, 5)]).unwrap();
    drop(active); // cleanup of a cancelled transfer must not discard a later preview
    assert!(jobs.discard(&review.token));
    assert!(jobs
        .consume(Confirm {
            token: review.token,
            images: review.images,
            ..confirm()
        })
        .is_err());
}

#[tokio::test]
async fn exact_original_revision_authorization_and_vision_are_mandatory() {
    let dir = tempdir().unwrap();
    let profiles = Profiles::open(dir.path().into());
    let (_server, mut service) = local().await;
    let mut s = scope();
    {
        let mut store = profiles.store().unwrap();
        let config = &mut store.snapshot.config;
        service.vision = true;
        config.chat.services.push(service);
        let pet = config
            .pets
            .iter_mut()
            .find(|p| p.id == PetId::Codex)
            .unwrap();
        pet.chat.choice.mode = Mode::Direct;
        pet.chat.choice.service_id = Some("loopback".into());
        pet.chat.generation = s.target.generation;
        pet.chat.authorized = true;
        s.revision = pet.revision;
    }
    assert!(s.resolve(&profiles).is_ok());
    s.revision += 1;
    assert_eq!(s.resolve(&profiles), Err(Fault::Stale));
    s.revision -= 1;
    s.service_revision += 1;
    assert_eq!(s.resolve(&profiles), Err(Fault::Stale));
    s.service_revision -= 1;
    profiles.store().unwrap().snapshot.config.chat.services[0].vision = false;
    assert_eq!(s.resolve(&profiles), Err(Fault::Stale));
    {
        let mut store = profiles.store().unwrap();
        let config = &mut store.snapshot.config;
        config.chat.services[0].vision = true;
        config
            .pets
            .iter_mut()
            .find(|p| p.id == PetId::Codex)
            .unwrap()
            .chat
            .authorized = false;
    }
    assert_eq!(s.resolve(&profiles), Err(Fault::Restricted));
}

fn region(id: &str) -> Value {
    json!({"image":0,"partId":id,"shape":"ellipse","x":0.2,"y":0.3,
        "width":0.2,"height":0.4,"confidence":0.9})
}

fn parse(regions: Value) -> Value {
    let poses = [pose(View::Front), pose(View::Back)];
    let raw = json!({"regions":regions}).to_string();
    serde_json::to_value(schema::parse(&raw, &poses).unwrap()).unwrap()
}

#[test]
fn output_uses_local_pose_side_and_base_and_marks_incomplete_or_untrusted_results() {
    let prompt = schema::instruction(&[pose(View::Left), pose(View::Back)]);
    assert!(prompt.contains(r#"["left","back"]"#));
    assert!(!prompt.contains("privateAction") && !prompt.contains("12345"));
    let mut front = region("ear-left");
    front["suggestion"] = json!({"action":"happy","line":"好痒呀！","emotion":"joy"});
    let mut back = front.clone();
    back["image"] = json!(1);
    back["confidence"] = json!(0.2);
    let mut outside = region("chest");
    outside["height"] = json!(0.72);
    let mut missing = region("bag");
    missing["image"] = json!(2);
    let draft = parse(json!([
        front,
        back,
        outside,
        missing,
        region("unknown"),
        region("head"),
        region("head")
    ]));
    assert_eq!(draft["discarded"], 5);
    assert_eq!(
        draft["problems"],
        json!(["invalidFrame", "duplicate", "bounds", "unknownPart"])
    );
    let candidates = &draft["candidates"];
    assert_eq!(candidates.as_array().unwrap().len(), 2);
    assert_eq!(candidates[0]["view"], "front");
    assert_eq!(candidates[0]["partId"], "ear-left");
    assert_eq!(candidates[0]["base"], "head");
    assert_eq!(candidates[0]["action"], "privateAction");
    assert_eq!(candidates[0]["frame"], 12345);
    assert!(candidates[0].get("image").is_none());
    assert_eq!(candidates[0]["suggestion"]["line"], "好痒呀！");
    assert_eq!(candidates[1]["view"], "back");
    assert_eq!(candidates[1]["uncertain"], true);
}

#[test]
fn no_extra_commands_invalid_references_or_active_text_can_escape() {
    for (key, reason) in [("node", "invalidNode"), ("frame", "invalidFrame")] {
        let mut row = region("hand-right");
        row[key] = json!("injected");
        let draft = parse(json!([row]));
        assert_eq!(draft["discarded"], 1);
        assert_eq!(draft["problems"], json!([reason]));
        assert!(!draft.to_string().contains("injected"));
    }
    for key in ["tool_calls", "voice", "service", "command"] {
        let mut row = region("hand-right");
        row[key] = json!("injected");
        let raw = json!({"regions":[row]}).to_string();
        assert!(matches!(
            schema::parse(&raw, &[pose(View::Front)]),
            Err(Fault::Protocol)
        ));
    }
    for suggestion in [
        json!({"action":"custom:weapon"}),
        json!({"emotion":"external"}),
        json!({"line":"bad\ntext"}),
        json!({"line":"<iframe>"}),
        json!({"line":"字".repeat(41)}),
        json!({"line":"https://example.invalid"}),
        json!({"line":"\u{202e}spoof"}),
    ] {
        let mut row = region("body");
        row["suggestion"] = suggestion;
        let draft = parse(json!([row]));
        assert_eq!(draft["unsafeSuggestions"], 1);
        assert!(draft["candidates"][0].get("suggestion").is_none());
    }
    for raw in ["{}", "plain text", r#"{"regions":[],"command":"speak"}"#] {
        assert!(matches!(
            schema::parse(raw, &[pose(View::Flat)]),
            Err(Fault::Protocol)
        ));
    }
}

#[tokio::test(start_paused = true)]
async fn timeout_cancellation_and_revocation_win_over_late_replies() {
    let (tx, mut cancel) = oneshot::channel();
    assert_eq!(
        guarded(&mut cancel, || Ok(()), pending()).await,
        Err(Fault::Timeout)
    );
    tx.send(()).unwrap();
    assert_eq!(
        guarded(&mut cancel, || Ok(()), async { Ok("late".into()) }).await,
        Err(Fault::Cancelled)
    );
    let (_tx, mut cancel) = oneshot::channel();
    let valid = std::cell::Cell::new(true);
    let reply = async {
        valid.set(false);
        Ok("late".into())
    };
    assert_eq!(
        guarded(
            &mut cancel,
            || valid.get().then_some(()).ok_or(Fault::Stale),
            reply
        )
        .await,
        Err(Fault::Stale)
    );
}
