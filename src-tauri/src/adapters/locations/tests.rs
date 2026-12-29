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
    compile_fixture("quota-fixture.rs", &exe);
    let settings = tmp.path().join("settings");
    let runtime = Runtime::Codex;
    let pool = Processes::default();
    let mut source = None;
    let old = tmp.path().join("legacy").join(exe.file_name().unwrap());
    fs::create_dir_all(old.parent().unwrap()).unwrap();
    fs::copy(&exe, &old).unwrap();
    let mut probe = pick(
        vec![
            (dir.join("missing"), Source::Local),
            (old, Source::Desktop),
            (exe.clone(), Source::Desktop),
        ],
        &pool,
        runtime,
        &mut source,
    )
    .await
    .unwrap();
    assert_eq!(source, Some(Source::Desktop));
    assert_eq!(probe.path, exe);
    assert_eq!(probe.version, "1.2.3");
    bridge::prepare(&pool, &mut probe, false).await.unwrap();
    let (account, rows) = codex::quota(&pool, &probe, &mut None, None).await.unwrap();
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
        assert_eq!(
            codex::quota(&pool, &probe, &mut None, None)
                .await
                .unwrap_err(),
            expected
        );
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
    fs::write(dir.join("mode"), "network").unwrap();
    let mut verified = None;
    assert_eq!(
        codex::quota(&pool, &probe, &mut verified, None)
            .await
            .unwrap_err(),
        Fault::Network
    );
    assert_eq!(verified, account);
    // Connect a real pipe. The watch shares the query child, drops raw
    // fields and stops immediately on the first account invalidation.
    use crate::adapters::watch::Watches;
    use tauri::ipc::{Channel, InvokeResponseBody};
    for (mode, expected) in [
        ("events", vec!["limits", "account"]),
        ("disconnect", vec!["disconnected"]),
    ] {
        fs::write(dir.join("mode"), mode).unwrap();
        let (tx, mut rx) = tokio::sync::mpsc::unbounded_channel();
        let watches = Watches::default();
        let serial = watches.register(Channel::new(move |packet| {
            let InvokeResponseBody::Json(raw) = packet else {
                panic!()
            };
            tx.send(serde_json::from_str::<String>(&raw).unwrap())
                .unwrap();
            Ok(())
        }));
        codex::quota(
            &pool,
            &probe,
            &mut None,
            Some(watches.claim(serial).unwrap()),
        )
        .await
        .unwrap();
        for label in expected {
            assert_eq!(
                timeout(Duration::from_secs(4), rx.recv())
                    .await
                    .unwrap()
                    .unwrap(),
                label
            );
        }
        watches.clear(None);
        assert!(timeout(Duration::from_secs(4), rx.recv())
            .await
            .unwrap()
            .is_none());
    }
    fs::rename(&exe, dir.join("old")).unwrap();
    assert_eq!(
        options(settings.clone(), runtime).await.unwrap_err(),
        Fault::SelectionMissing
    );
    save(&settings, runtime, None).unwrap();
    assert_eq!(load(&settings, runtime).unwrap(), None);
}

fn compile_fixture(source: &str, exe: &Path) {
    let output = Command::new("rustc")
        .args(["--edition=2021", "--crate-name", "test_cli"])
        .arg(
            Path::new(env!("CARGO_MANIFEST_DIR"))
                .join("tests-support")
                .join(source),
        )
        .arg("-o")
        .arg(exe)
        .output()
        .unwrap();
    assert!(
        output.status.success(),
        "rustc fixture failed for {}: {}",
        exe.display(),
        String::from_utf8_lossy(&output.stderr)
    );
}

#[tokio::test]
async fn agy_installed_by_ide_uses_usage_only_and_keeps_real_zero() {
    use crate::adapters::{antigravity, Check, Report};
    let tmp = tempfile::tempdir().unwrap();
    let dir = tmp.path().join("桌面 安装").join(".gemini").join("bin");
    fs::create_dir_all(&dir).unwrap();
    let exe = dir.join(format!("agy{}", std::env::consts::EXE_SUFFIX));
    compile_fixture("agy-fixture.rs", &exe);
    let old = tmp.path().join("legacy").join("bin").join(exe.file_name().unwrap());
    fs::create_dir_all(old.parent().unwrap()).unwrap();
    fs::copy(&exe, &old).unwrap();
    fs::write(old.parent().unwrap().join("mode"), "legacy").unwrap();
    let runtime = Runtime::Antigravity;
    let pool = Processes::default();
    let mut source = None;
    let mut probe = pick(
        vec![(old.clone(), Source::Local), (exe.clone(), Source::Desktop)],
        &pool,
        runtime,
        &mut source,
    )
    .await
    .unwrap();
    assert_eq!(source, Some(Source::Desktop));
    assert_eq!(probe.path, exe);
    assert_eq!(probe.version, "1.5.29");
    bridge::prepare(&pool, &mut probe, false).await.unwrap();
    let mut report = Report::default();
    probe.metadata(&pool, &mut report).await.unwrap();
    assert_eq!(report.transport, Check::Unsupported);
    assert_eq!(report.quota, Check::Ready);
    let (owner, rows) = antigravity::quota(&pool, &probe).await.unwrap();
    assert_eq!(owner, None);
    assert_eq!(rows.len(), 2);
    assert_eq!((rows[0].unit, rows[0].remaining), ("percent", Some(17.)));
    assert_eq!((rows[1].unit, rows[1].remaining), ("count", Some(0.)));
    for (mode, expected) in [
        ("out", Fault::SignedOut),
        ("restricted", Fault::Restricted),
        ("invalid", Fault::Invalid),
        ("large", Fault::Invalid),
    ] {
        fs::write(dir.join("mode"), mode).unwrap();
        assert_eq!(
            antigravity::quota(&pool, &probe).await.unwrap_err(),
            expected
        );
    }
    let trace = fs::read_to_string(dir.join("trace")).unwrap();
    assert_eq!(trace.lines().filter(|&m| m == "usage --json").count(), 6);
    assert_eq!(trace.lines().count(), 8);
    assert_eq!(
        fs::read_to_string(old.parent().unwrap().join("trace"))
            .unwrap()
            .lines()
            .collect::<Vec<_>>(),
        ["--version", "--help"]
    );
}
