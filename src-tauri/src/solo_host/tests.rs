use super::*;
use session::{Copies, Mode};

#[cfg(target_os = "linux")]
mod linux;

fn launch(scope: &Scope, base: &std::path::Path) -> Session {
    let Launch::Owner(owner) = Instance::acquire(scope.clone(), base).unwrap() else {
        panic!()
    };
    Session::new(owner)
}

#[test]
fn offline_fixture_starts_with_one_owner_and_no_house_or_services() {
    let (bundle, scope) = embedded().unwrap();
    let manifest = bundle.manifest;
    let base = tempfile::tempdir().unwrap();
    let mut session = launch(&scope, base.path());
    let initial = session.info(&manifest);
    assert_eq!(initial.manifest.required, ["play"]);
    assert_eq!(initial.manifest.preset, "offline");
    assert_eq!(session.scales(), [1.]);
    assert!(initial.shown);
    assert!(!initial.tray && !initial.can_through);
    assert!(session.change(Change::Through(true)).is_err());
    assert_eq!(std::fs::read_dir(base.path()).unwrap().count(), 1);
    assert!(!base.path().join("com.yui100901.ai-fairy").exists());
    let config: serde_json::Value =
        serde_json::from_str(include_str!("../../solo/tauri.conf.json")).unwrap();
    assert_eq!(config["app"]["windows"], serde_json::json!([]));
    assert!(config["build"].get("devUrl").is_none());
    assert_eq!(
        config["app"]["security"]["capabilities"][0]["windows"],
        serde_json::json!([MAIN, PANEL])
    );
}

#[test]
fn compatibility_windows_reject_topmost_changes_without_erasing_the_normal_choice() {
    let (bundle, scope) = embedded().unwrap();
    let dir = tempfile::tempdir().unwrap();
    let mut host = launch(&scope, dir.path());
    assert!(host.info(&bundle.manifest).can_topmost);
    host.change(Change::Topmost(true)).unwrap();
    host.compatible = true;
    assert!(!host.info(&bundle.manifest).can_topmost);
    assert!(host.change(Change::Topmost(false)).is_err());
    host.compatible = false;
    assert!(host.prefs().topmost);
    host.change(Change::Topmost(false)).unwrap();
    assert!(!host.prefs().topmost);
}

#[test]
fn unknown_windows_foreign_origins_and_cross_window_commands_are_denied() {
    for url in ["tauri://localhost/", "http://tauri.localhost/index.html"] {
        let url = tauri::Url::parse(url).unwrap();
        assert!(Role::check("main", &url).is_err());
        assert!(Role::check("fairy-view-1", &url).is_err());
        let panel = Role::check(PANEL, &url).unwrap();
        let pet = Role::check(MAIN, &url).unwrap();
        assert!(panel.require(Role::Pet).is_err());
        assert!(pet.require(Role::Settings).is_err());
        assert!(pet.allow(Action::Settings).is_ok());
        assert!(panel.allow(Action::Show).is_ok());
        assert!(panel.allow(Action::Settings).is_err());
        assert!(pet.allow(Action::Show).is_err());
    }
    for url in [
        "https://example.com",
        "http://localhost:1420",
        "tauri://localhost/?pet=codex",
        "tauri://localhost/other",
        "https://tauri.localhost:1234",
    ] {
        assert!(Role::check(MAIN, &tauri::Url::parse(url).unwrap()).is_err());
    }
    assert!(serde_json::from_str::<Change>(r#"{"import":"personal"}"#).is_err());
    assert!(serde_json::from_str::<Action>(r#""workbench""#).is_err());
}

#[test]
fn invalid_or_unsupported_content_never_chooses_another_pet() {
    let (bundle, _) = embedded().unwrap();
    let mut manifest = bundle.manifest;
    assert!(session::verify(b"{}", &[]).is_err());
    assert!(session::verify(&serde_json::to_vec(&manifest).unwrap(), &[0]).is_err());
    manifest.version += 1;
    assert!(
        session::verify(&serde_json::to_vec(&manifest).unwrap(), &[])
            .unwrap_err()
            .contains("版本")
    );
    manifest.version -= 1;
    manifest.runtime.arch = if manifest.runtime.arch == "arm64" {
        "x64"
    } else {
        "arm64"
    }
    .into();
    assert!(session::verify(&serde_json::to_vec(&manifest).unwrap(), &[]).is_err());
}

#[test]
fn groups_are_ephemeral_and_no_tray_panel_close_always_brings_the_pet_back() {
    let (_, scope) = embedded().unwrap();
    let base = tempfile::tempdir().unwrap();
    let mut session = launch(&scope, base.path());
    session.change(Change::Scale(1.5)).unwrap();
    session.change(Change::Muted(true)).unwrap();
    session.change(Change::Topmost(false)).unwrap();
    for mode in [Mode::Sync, Mode::Free] {
        for extra in [1, 2, 0] {
            session
                .change(Change::Copies(Copies { extra, mode }))
                .unwrap();
            assert_eq!(session.scales(), vec![1.5; extra as usize + 1]);
        }
    }
    assert!(session
        .change(Change::Copies(Copies {
            extra: 3,
            mode: Mode::Sync
        }))
        .is_err());
    session
        .change(Change::Copies(Copies {
            extra: 2,
            mode: Mode::Free,
        }))
        .unwrap();
    session.shown = false;
    assert!(session.restore_on_panel_close());
    session.tray = true;
    assert!(!session.restore_on_panel_close());
    drop(session);
    let reopened = launch(&scope, base.path());
    assert_eq!(reopened.scales(), [1.5]);
    assert!(reopened.shown && reopened.prefs().muted && !reopened.prefs().topmost);
}

#[test]
fn missing_system_webview_is_actionable_without_a_download() {
    assert!(session::webview_available(None)
        .unwrap_err()
        .contains("Microsoft"));
    assert!(session::webview_available(Some(" ".into())).is_err());
    assert!(session::webview_available(Some("131.0".into())).is_ok());
}

#[cfg(not(target_os = "linux"))]
#[test]
fn compatibility_masks_through_without_losing_it_on_edits() {
    let (bundle, scope) = embedded().unwrap();
    let base = tempfile::tempdir().unwrap();
    let mut session = launch(&scope, base.path());
    session.tray = true;
    session.change(Change::Through(true)).unwrap();
    session.compatible = true;
    let info = session.info(&bundle.manifest);
    assert!(!info.can_through && !info.preferences.through);
    assert!(session.change(Change::Through(true)).is_err());
    session.change(Change::Muted(true)).unwrap();
    session.change(Change::Scale(1.5)).unwrap();
    assert!(!session.prefs().through);
    drop(session);

    let mut reopened = launch(&scope, base.path());
    reopened.tray = true;
    let prefs = reopened.prefs();
    assert!(prefs.through && prefs.muted);
    assert_eq!(prefs.scale, 1.5);
}

#[cfg(not(target_os = "linux"))]
#[test]
fn missing_tray_masks_through_without_losing_it_on_move() {
    let (_, scope) = embedded().unwrap();
    let base = tempfile::tempdir().unwrap();
    let mut session = launch(&scope, base.path());
    session.tray = true;
    session.change(Change::Through(true)).unwrap();
    session.tray = false;
    assert!(session.change(Change::Through(true)).is_err());
    session.moved([100, 200]);
    assert!(!session.prefs().through);
    drop(session);

    let mut reopened = launch(&scope, base.path());
    reopened.tray = true;
    assert_eq!(reopened.prefs().position, Some([100, 200]));
    assert!(reopened.prefs().through);
}

#[cfg(not(target_os = "linux"))]
#[test]
fn explicit_resets_clear_a_masked_through_preference() {
    for reset in [
        Change::Through(false),
        Change::Restore(ai_fairy::solo::scope::Restore::Defaults),
    ] {
        let (_, scope) = embedded().unwrap();
        let base = tempfile::tempdir().unwrap();
        let mut session = launch(&scope, base.path());
        session.tray = true;
        session.change(Change::Through(true)).unwrap();
        session.compatible = true;
        assert!(session.instance.preferences().through && !session.prefs().through);
        session.change(reset).unwrap();
        drop(session);
        let mut reopened = launch(&scope, base.path());
        reopened.tray = true;
        assert!(!reopened.prefs().through);
    }
}
