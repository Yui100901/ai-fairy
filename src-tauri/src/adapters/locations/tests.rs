use super::*;
use crate::adapters::{bridge, codex};
use std::process::Command;

#[test]
fn bad_settings_never_select_another_account_silently() {
    let dir = tempfile::tempdir().unwrap();
    let runtime = Runtime::Codex;
    let target = file(dir.path(), runtime);
    fs::write(&target, b"{").unwrap();
    assert_eq!(load(dir.path(), runtime), Err(Fault::Invalid));
    assert_eq!(
        save(dir.path(), runtime, Some(Path::new("helper.cmd"))),
        Err(Fault::Invalid)
    );
    assert_eq!(fs::read(&target).unwrap(), b"{");
    assert_eq!(load(dir.path(), Runtime::Antigravity).unwrap(), None);
    save(dir.path(), runtime, None).unwrap();
    assert_eq!(load(dir.path(), runtime).unwrap(), None);
}

// Compile an isolated, native console fixture. It can be run on Windows
// with no installed CLI or user account and never calls a network API.
#[tokio::test]
async fn native_desktop_runtime_roundtrip_without_a_path_entry() {
    let tmp = tempfile::tempdir().unwrap();
    let dir = tmp.path().join("桌面 安装").join("app").join("resources");
    fs::create_dir_all(&dir).unwrap();
    let exe = dir.join(format!("codex{}", std::env::consts::EXE_SUFFIX));
    let status = Command::new("rustc")
        .args(["--edition=2021", "--crate-name", "test_cli"])
        .arg(concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/tests-support/quota-fixture.rs"
        ))
        .arg("-o")
        .arg(&exe)
        .status()
        .unwrap();
    assert!(status.success());
    let settings = tmp.path().join("settings");
    let runtime = Runtime::Codex;
    let pool = Processes::default();
    let mut source = None;
    let mut probe = pick(
        vec![
            (dir.join("missing"), Source::Local),
            (exe.clone(), Source::Desktop),
        ],
        &pool,
        runtime,
        &mut source,
    )
    .await
    .unwrap();
    assert_eq!(source, Some(Source::Desktop));
    assert_eq!(probe.version, "1.2.3");
    bridge::prepare(&pool, &mut probe, false).await.unwrap();
    let (account, rows) = codex::quota(&pool, &probe).await.unwrap();
    assert_eq!(account, crate::adapters::account_ref(runtime, "id1"));
    assert_eq!(rows[0].window, "7 天");
    assert_eq!(rows[0].remaining, Some(0.0));
    assert_eq!(rows[1].window, "5 小时");
    assert_eq!(rows[1].remaining, Some(79.0));
    assert_eq!(rows[1].reset_at, Some(1800000000000));
    save(&settings, runtime, Some(&exe)).unwrap();
    let selected = resolve(settings.clone(), &pool, runtime, &mut source)
        .await
        .unwrap();
    assert_eq!(source, Some(Source::Manual));
    assert_eq!(selected.path, exe);
    for (mode, expected) in [
        ("out", Fault::SignedOut),
        ("api", Fault::SubscriptionRequired),
        ("denied", Fault::Restricted),
        ("invalid", Fault::Invalid),
    ] {
        fs::write(dir.join("mode"), mode).unwrap();
        assert_eq!(codex::quota(&pool, &probe).await.unwrap_err(), expected);
    }
    let trace = fs::read_to_string(dir.join("trace")).unwrap();
    assert_eq!(trace.lines().filter(|m| *m == "account/read").count(), 5);
    assert_eq!(
        trace
            .lines()
            .filter(|m| *m == "account/rateLimits/read")
            .count(),
        3
    );
    assert!(!trace.contains("thread/") && !trace.contains("turn/"));
    fs::rename(&exe, dir.join("old")).unwrap();
    assert_eq!(
        options(settings.clone(), runtime).await.unwrap_err(),
        Fault::SelectionMissing
    );
    save(&settings, runtime, None).unwrap();
    assert_eq!(load(&settings, runtime).unwrap(), None);
}
