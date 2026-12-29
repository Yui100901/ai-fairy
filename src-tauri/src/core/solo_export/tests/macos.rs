//! Runs on an Apple Silicon builder. Two synthetic pets go through the house
//! preview/approval path, then only their renamed application bundles remain.
use super::*;
use ai_fairy::solo::{
    macos,
    platform::Signature,
    scope::{Instance, Launch, Scope},
};
use std::{cell::Cell, fs, os::unix::fs::PermissionsExt, process::Command};

fn mode(path: &Path, value: u32) {
    fs::set_permissions(path, fs::Permissions::from_mode(value)).unwrap();
}

fn validate_application(path: &Path, id: &str) {
    let contents = path.join("Contents");
    let entry = contents.join("MacOS/fairy-solo");
    let plist = contents.join("Info.plist");
    assert!(Command::new("/usr/bin/plutil")
        .arg("-lint")
        .arg(&plist)
        .status()
        .unwrap()
        .success());
    let meta = plist::Value::from_file(&plist).unwrap();
    let meta = meta.as_dictionary().unwrap();
    for (key, expected) in [
        ("CFBundleIdentifier", id),
        ("CFBundleExecutable", "fairy-solo"),
        ("CFBundleDisplayName", "光之精灵"),
        ("CFBundleShortVersionString", "1.2.3"),
        ("CFBundleVersion", &ai_fairy::solo::BUILD.to_string()),
        ("CFBundlePackageType", "APPL"),
        ("CFBundleIconFile", "Pet.icns"),
        ("LSMinimumSystemVersion", "13.0"),
    ] {
        assert_eq!(meta[key].as_string(), Some(expected));
    }
    assert!(!meta
        .keys()
        .any(|key| key.ends_with("UsageDescription") || key == "LSUIElement"));
    assert_ne!(
        fs::metadata(&entry).unwrap().permissions().mode() & 0o111,
        0
    );
    let arch = Command::new("/usr/bin/lipo")
        .arg("-archs")
        .arg(&entry)
        .output()
        .unwrap();
    assert!(arch.status.success());
    assert_eq!(String::from_utf8(arch.stdout).unwrap().trim(), "arm64");
    for file in ["Pet.fairy", "manifest.json", "Credits.txt", "Pet.icns"] {
        let meta = fs::metadata(contents.join("Resources").join(file)).unwrap();
        assert!(meta.len() > 0 && meta.permissions().readonly(), "{file}");
    }
    let icon = Command::new("/usr/bin/sips")
        .args(["-g", "pixelWidth"])
        .arg(contents.join("Resources/Pet.icns"))
        .output()
        .unwrap();
    assert!(
        icon.status.success(),
        "{}",
        String::from_utf8_lossy(&icon.stderr)
    );
    let inspection = macos::inspect(path, false).unwrap();
    assert!(matches!(inspection.signature, Some(Signature::AdHoc)));
    assert!(!inspection.signed);
    println!(
        "macOS package verified {}",
        serde_json::to_string(&inspection).unwrap()
    );
}

fn stage(custom: bool, destination: &Path) -> (Scope, PathBuf) {
    let source = tempdir().unwrap();
    let profiles = Profiles::open(source.path().into());
    let packs = Packs::new(source.path().into());
    let (input, choice) = if custom {
        (
            work(&profiles, &packs),
            icon::Choice::Portrait { builtin: None },
        )
    } else {
        (options(), icon::Choice::Default)
    };
    let jobs = Jobs::default();
    let review = jobs.review(input, choice, &profiles, &packs).unwrap();
    let approval = approve(&review);
    assert_eq!(review.file_name, "光之精灵.app");
    let build = tempdir().unwrap();
    let path = build.path().join(&review.file_name);
    let produce = |request: &Request, flag: &AtomicBool| {
        let bundle = request.approved(&profiles, &packs, &approval)?;
        let saved = write(build.path(), &bundle, flag, &Channel::new(|_| Ok(())))?;
        Ok(Some((saved, build.path().to_owned())))
    };
    fs::create_dir(&path).unwrap();
    let original = path.join("原件");
    fs::write(&original, b"keep").unwrap();
    assert!(jobs.save(&approval, produce).unwrap_err().contains("同名"));
    assert_eq!(fs::read(&original).unwrap(), b"keep");
    fs::remove_file(original).unwrap();
    fs::remove_dir(&path).unwrap();

    if !custom {
        let request = jobs.state().unwrap().reviewed.as_ref().unwrap().0.clone();
        let bundle = request.approved(&profiles, &packs, &approval).unwrap();
        let template = template().unwrap();
        for phase in ["writing", "checking", "conflict"] {
            let stopped = Cell::new(false);
            let result = platform::export(
                &template,
                build.path(),
                &bundle,
                &|| stopped.get(),
                &|now| {
                    if now == phase {
                        stopped.set(true);
                    }
                    if phase == "conflict" && now == "checking" {
                        // Introduce an empty directory while the real app is still in staging.
                        // A plain rename may silently replace this exact type of target.
                        fs::create_dir(&path).unwrap();
                    }
                },
            );
            if phase == "conflict" {
                assert!(result.unwrap_err().contains("同名"));
                fs::remove_dir(&path).unwrap();
            } else {
                assert_eq!(result.unwrap_err(), CANCELLED);
            }
            assert_eq!(fs::read_dir(build.path()).unwrap().count(), 0);
        }
    }

    let saved = jobs.save(&approval, produce).unwrap().unwrap();
    assert!(matches!(saved.signature, Some(Signature::AdHoc)));
    assert!(!saved.signed && saved.bytes > template().unwrap().info().unwrap().bytes as u64);
    assert_eq!(saved.receipt.manifest_digest, approval.manifest_digest);
    let bundle = platform::open(&path.join("Contents/MacOS/fairy-solo")).unwrap();
    assert_eq!(bundle.manifest, review.review.manifest);
    assert_eq!(bundle.manifest.icon.is_some(), custom);
    let scope = Scope::verified(&bundle.manifest, &bundle.payload).unwrap();
    fs::rename(&path, destination).unwrap();
    (scope, source.path().to_owned())
}

fn offline(app: &Path, successful: bool) {
    let home = tempdir().unwrap();
    let exe = app.join("Contents/MacOS/fairy-solo");
    let status = Command::new(&exe)
        .arg("--solo-self-check")
        .current_dir(home.path())
        .env_clear()
        .env("HOME", home.path())
        .env("TMPDIR", home.path())
        .env("PATH", "/usr/bin:/bin")
        .env("HTTP_PROXY", "http://127.0.0.1:1")
        .env("HTTPS_PROXY", "http://127.0.0.1:1")
        .status()
        .unwrap();
    assert_eq!(status.success(), successful, "{status}");
}

#[test]
fn solo_macos_app_is_portable_read_only_and_scoped() {
    let destination = tempdir().unwrap();
    let data = tempdir().unwrap();
    let mut names = Vec::new();
    let mut icons = Vec::new();
    for (custom, renamed) in [(false, "已改名 小白.app"), (true, "换装 & 分享.app")] {
        let app = destination.path().join(renamed);
        let (scope, source) = stage(custom, &app);
        assert!(!source.exists());
        validate_application(&app, &scope.identifier());
        let contents = app.join("Contents");
        let resource = contents.join("Resources/Pet.fairy");
        let entry = contents.join("MacOS/fairy-solo");
        let icon = contents.join("Resources/Pet.icns");
        names.push(scope.identifier());
        icons.push(ai_fairy::solo::digest(&fs::read(&icon).unwrap()));
        let dirs = [
            "",
            "Contents",
            "Contents/MacOS",
            "Contents/Resources",
            "Contents/_CodeSignature",
        ];
        for sub in dirs {
            mode(&app.join(sub), 0o555);
        }
        mode(&entry, 0o555);
        offline(&app, true);
        let Launch::Owner(mut session) = Instance::acquire(scope.clone(), data.path()).unwrap()
        else {
            panic!()
        };
        assert!(!session.preferences().muted);
        let mut prefs = session.preferences().clone();
        prefs.muted = true;
        session.save(prefs).unwrap();
        assert!(matches!(
            Instance::acquire(scope.clone(), data.path()).unwrap(),
            Launch::Activate
        ));
        drop(session);
        let Launch::Owner(reopened) = Instance::acquire(scope, data.path()).unwrap() else {
            panic!()
        };
        assert!(reopened.preferences().muted);
        for sub in dirs {
            mode(&app.join(sub), 0o755);
        }
        mode(&entry, 0o755);
        assert!(platform::open(&entry).is_ok());
        if custom {
            let metadata = contents.join("Info.plist");
            let original = fs::read(&metadata).unwrap();
            mode(&metadata, 0o644);
            fs::copy(
                destination
                    .path()
                    .join("已改名 小白.app/Contents/Info.plist"),
                &metadata,
            )
            .unwrap();
            assert!(platform::open(&entry).is_err());
            mode(&metadata, 0o644);
            fs::write(&metadata, original).unwrap();
            mode(&metadata, 0o444);
            assert!(platform::open(&entry).is_ok());
            let removed = destination.path().join("missing");
            fs::rename(&resource, &removed).unwrap();
            assert!(platform::open(&entry).is_err());
            offline(&app, false);
            fs::rename(&removed, &resource).unwrap();
            let mut bytes = fs::read(&resource).unwrap();
            mode(&resource, 0o644);
            bytes[20] ^= 1;
            fs::write(&resource, bytes).unwrap();
            assert!(platform::open(&entry).is_err());
            assert!(!Command::new("/usr/bin/codesign")
                .args(["--verify", "--deep", "--strict"])
                .arg(&app)
                .output()
                .unwrap()
                .status
                .success());
        }
    }
    assert_ne!(names[0], names[1]);
    assert_ne!(icons[0], icons[1]);
    assert_eq!(fs::read_dir(destination.path()).unwrap().count(), 2);
    offline(&destination.path().join("已改名 小白.app"), true);
    println!("solo-macos-fixture-ok");
}
