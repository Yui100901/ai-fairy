use super::*;
use ai_fairy::session::{Runtime, Target};

fn request() -> Request {
    Request {
        target: Target {
            session_id: Some("voice-draft".into()),
            direct: None,
            pet_id: "codex".into(),
            runtime: Some(Runtime::Codex),
            generation: 1,
            account_ref: None,
        },
        request_id: "test-hold".into(),
    }
}

#[test]
fn only_local_house_pages_may_request_a_microphone() {
    for url in ["tauri://localhost/", "tauri://localhost/index.html"] {
        assert!(local(&Url::parse(url).unwrap(), false));
    }
    for url in [
        "tauri://localhost/?pet=codex",
        "tauri://localhost/other",
        "tauri://localhost/#floating",
        "tauri://guest@localhost/",
        "tauri://other/",
        "https://localhost/",
        "http://localhost:1421/",
    ] {
        assert!(!local(&Url::parse(url).unwrap(), true));
    }
    let dev = Url::parse("http://localhost:1420/").unwrap();
    assert!(!local(&dev, false));
    assert!(local(&dev, true));
}

#[test]
fn only_a_fresh_matching_hold_can_consume_explicit_consent_once() {
    let mut state = Registry::default();
    let input = request();
    state.reserve(input.clone()).unwrap();
    assert_eq!(hold(&mut state, &input), Err("stale"));
    assert!(!claim(&mut state, true, false, false));
    state.recording.as_mut().unwrap().access = Access::Approved;
    assert_eq!(check_hold(&state, &input), Err("stale"));
    assert!(!claim(&mut state, true, false, false));
    let mut address = input.clone();
    address.target.session_id = Some("voice-address".into());
    let mut other = input.clone();
    other.target.pet_id = "antigravity".into();
    let mut new_pet = input.clone();
    new_pet.target.generation += 1;
    let mut other_id = input.clone();
    other_id.request_id = "second".into();
    for wrong in [address, other, new_pet, other_id] {
        assert_eq!(hold(&mut state, &wrong), Err("stale"));
    }
    hold(&mut state, &input).unwrap();
    assert_eq!(hold(&mut state, &input), Err("stale"));
    for (audio, camera, display) in [
        (false, false, false),
        (true, true, false),
        (true, false, true),
        (false, true, false),
        (false, false, true),
    ] {
        assert!(!claim(&mut state, audio, camera, display));
    }
    assert!(claim(&mut state, true, false, false));
    assert!(!claim(&mut state, true, false, false));
    check_hold(&state, &input).unwrap();
    state.arm(&input, true).unwrap();
    assert!(!claim(&mut state, true, false, false));
}

#[test]
fn timeout_cancellation_and_shutdown_cannot_reactivate_an_old_hold() {
    let dir = tempfile::tempdir().unwrap();
    let voice = Voice::new(dir.path().into());
    let input = request();
    let mut state = voice.lock();
    state.reserve(input.clone()).unwrap();
    let record = state.recording.as_mut().unwrap();
    record.access = Access::Approved;
    record.reserved -= LIMIT;
    assert_eq!(hold(&mut state, &input), Err("timeout"));
    state.stop(Some(&input));
    assert_eq!(hold(&mut state, &input), Err("stale"));
    state.reserve(input.clone()).unwrap();
    state.recording.as_mut().unwrap().access = Access::Approved;
    hold(&mut state, &input).unwrap();
    state.recording.as_mut().unwrap().reserved -= LIMIT;
    assert!(!claim(&mut state, true, false, false));
    drop(state);
    voice.shutdown();
    assert_eq!(hold(&mut voice.lock(), &input), Err("stale"));
}

#[test]
fn late_decisions_cannot_replace_or_cancel_a_new_dialog_with_the_same_request() {
    let mut state = Registry::default();
    let input = request();
    state.reserve(input.clone()).unwrap();
    let mut old = prepare(&mut state, &input).unwrap();
    assert_eq!(state.interrupt(false), None);
    assert_eq!(state.interrupt(true), Some(input.request_id.clone()));
    assert!(matches!(
        old.cancelled.try_recv(),
        Err(oneshot::error::TryRecvError::Closed)
    ));
    state.reserve(input.clone()).unwrap();
    let new = prepare(&mut state, &input).unwrap();
    for result in [Ok(()), Err("declined")] {
        assert_eq!(
            resolve(&mut state, &input, &old.token, result),
            Err("stale")
        );
        assert_eq!(hold(&mut state, &input), Err("stale"));
    }
    resolve(&mut state, &input, &new.token, Ok(())).unwrap();
    assert_eq!(state.interrupt(false), Some(input.request_id.clone()));
    assert_eq!(hold(&mut state, &input), Err("stale"));
}

#[test]
fn rejection_timeout_and_detach_release_only_the_owning_reservation() {
    let dir = tempfile::tempdir().unwrap();
    let voice = Voice::new(dir.path().into());
    let input = request();
    for reason in ["declined", "cancelled", "timeout"] {
        let mut state = voice.lock();
        state.reserve(input.clone()).unwrap();
        let prompt = prepare(&mut state, &input).unwrap();
        assert_eq!(
            resolve(&mut state, &input, &prompt.token, Err(reason)),
            Err(reason)
        );
        state.idle().unwrap();
    }
    voice.lock().reserve(input.clone()).unwrap();
    let mut prompt = prepare(&mut voice.lock(), &input).unwrap();
    voice.detach(&input.target.pet_id);
    assert!(matches!(
        prompt.cancelled.try_recv(),
        Err(oneshot::error::TryRecvError::Closed)
    ));
    assert_eq!(
        resolve(&mut voice.lock(), &input, &prompt.token, Ok(())),
        Err("stale")
    );
}

#[test]
fn a_late_accept_or_blur_after_the_second_hold_cannot_open_a_microphone() {
    let mut state = Registry::default();
    let input = request();
    state.reserve(input.clone()).unwrap();
    let old = prepare(&mut state, &input).unwrap();
    state.recording.as_mut().unwrap().reserved -= LIMIT;
    assert_eq!(
        resolve(&mut state, &input, &old.token, Ok(())),
        Err("timeout")
    );
    state.idle().unwrap();
    state.reserve(input.clone()).unwrap();
    let new = prepare(&mut state, &input).unwrap();
    resolve(&mut state, &input, &new.token, Ok(())).unwrap();
    hold(&mut state, &input).unwrap();
    assert_eq!(
        resolve(&mut state, &input, &old.token, Ok(())),
        Err("stale")
    );
    assert_eq!(state.interrupt(false), Some(input.request_id.clone()));
    assert!(!claim(&mut state, true, false, false));
    assert_eq!(check_hold(&state, &input), Err("stale"));
}
