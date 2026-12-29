use super::{windows::Candidates, *};
use std::fs;

// Synthetic PE headers only. Discovery must not run the file to classify it.
fn image(dir: &Path, name: &str, subsystem: u16) -> PathBuf {
    fs::create_dir_all(dir).unwrap();
    let mut data = [0u8; 256];
    data[..2].copy_from_slice(b"MZ");
    data[60] = 64;
    data[64..68].copy_from_slice(b"PE\0\0");
    data[64 + 20] = 100;
    data[64 + 24..64 + 26].copy_from_slice(&0x20bu16.to_le_bytes());
    data[64 + 92..64 + 94].copy_from_slice(&subsystem.to_le_bytes());
    let exe = dir.join(name);
    fs::write(&exe, data).unwrap();
    exe
}

fn codex(dir: &Path) -> PathBuf {
    image(dir, "codex.exe", 3)
}

#[test]
fn desktop_only_follows_current_package_registration_with_empty_path() {
    let root = crate::test_paths::tempdir().unwrap();
    let installed = root.path().join("中文 应用");
    let old = installed.join("2026.1");
    let new = installed.join("2026.2");
    let gui = image(&old.join("app"), "codex.exe", 2);
    let first = codex(&old.join("app/resources"));
    let second = codex(&new.join("resources"));
    let discover = |package| {
        let mut result = Candidates::new(Runtime::Codex);
        result.codex(vec![package], None, None);
        result.with_path(std::iter::empty())
    };
    assert_eq!(discover(old), vec![(first, Source::Desktop)]);
    assert_eq!(discover(new), vec![(second, Source::Desktop)]);
    assert_eq!(discover(installed), vec![]);
    assert!(!windows::cli(Runtime::Codex, &gui));
}

#[test]
fn windows_fallback_includes_alternatives_in_numeric_order_without_duplicates() {
    let temp = crate::test_paths::tempdir().unwrap();
    let root = temp.path();
    let damaged = codex(&root.join("app/resources"));
    fs::write(&damaged, b"MZ").unwrap();
    let desktop = codex(&root.join("Programs/Codex/app-2.0.0/resources"));
    let bin = root.join("OpenAI/Codex/bin");
    let old = codex(&bin.join("v0.9.1"));
    let new = codex(&bin.join("v0.10.0"));
    let relocated = codex(&bin.join("80f78947ad880e6e"));
    codex(&bin.join("1.1.0/not-scanned"));
    let path = root.join("extra");
    let last = codex(&path);
    let mut found = Candidates::new(Runtime::Codex);
    found.codex(vec![root.into()], Some(root), None);
    assert_eq!(
        found.with_path([path.clone(), path].into_iter()),
        vec![
            (desktop, Source::Desktop),
            (new, Source::Local),
            (old, Source::Local),
            (relocated, Source::Local),
            (last, Source::Path)
        ]
    );
}

#[test]
fn reject_other_frontends_scripts_navigation_and_gui_before_spawn() {
    let temp = crate::test_paths::tempdir().unwrap();
    let root = temp.path();
    assert!(!windows::cli(Runtime::Codex, Path::new("codex.exe")));
    let cli = codex(root);
    assert!(windows::cli(Runtime::Codex, &cli));
    assert!(!windows::cli(Runtime::Antigravity, &cli));
    assert!(!windows::cli(Runtime::Dsh, &cli));
    assert!(!windows::cli(Runtime::Codex, &image(root, "codex.cmd", 3)));
    assert!(!windows::cli(Runtime::Codex, &image(root, "codex.ps1", 3)));
    assert!(!windows::cli(
        Runtime::Codex,
        &root.join("app/../codex.exe")
    ));
    fs::create_dir(root.join("resources")).unwrap();
    fs::write(root.join("resources/app.asar"), b"").unwrap();
    assert!(!windows::cli(Runtime::Codex, &cli));
}

#[test]
fn npm_uses_native_vendor_executable_only() {
    let temp = crate::test_paths::tempdir().unwrap();
    let root = temp.path();
    let (arch, triple) = match env::consts::ARCH {
        "x86_64" => ("x64", "x86_64-pc-windows-msvc"),
        "aarch64" => ("arm64", "aarch64-pc-windows-msvc"),
        _ => return,
    };
    fs::write(root.join("codex.cmd"), b"").unwrap();
    let native = codex(&root.join(format!(
        "node_modules/@openai/codex/node_modules/@openai/codex-win32-{arch}/vendor/{triple}/codex"
    )));
    let mut found = Candidates::new(Runtime::Codex);
    found.npm(root);
    assert_eq!(
        found.with_path(std::iter::empty()),
        vec![(native, Source::Local)]
    );
}

#[cfg(windows)]
#[test]
fn native_current_user_lookup_is_bounded_and_excludes_unc() {
    let roots = packages::roots();
    assert!(roots.len() <= 48);
    assert!(roots.iter().all(|path| path.is_absolute()));
    assert!(!validate_manual(
        Runtime::Codex,
        Path::new(r"\\host\share\codex.exe")
    ));
}

#[cfg(unix)]
#[test]
fn windows_fixtures_still_reject_a_linked_installation_directory() {
    let root = crate::test_paths::tempdir().unwrap();
    let actual = root.path().join("actual");
    let entry = codex(&actual);
    let alias = root.path().join("alias");
    std::os::unix::fs::symlink(&actual, &alias).unwrap();
    assert!(windows::cli(Runtime::Codex, &entry));
    assert!(!windows::cli(Runtime::Codex, &alias.join("codex.exe")));
}

#[cfg(unix)]
#[test]
fn unix_preserves_executable_path_symlinks_and_rejects_directories() {
    use std::os::unix::fs::{symlink, PermissionsExt};
    let dir = tempfile::tempdir().unwrap();
    let app = dir.path().join("codex");
    let cli = dir.path().join("launcher");
    fs::write(&cli, b"").unwrap();
    symlink(&cli, &app).unwrap();
    assert!(!validate_manual(Runtime::Codex, &app));
    fs::set_permissions(&cli, fs::Permissions::from_mode(0o700)).unwrap();
    assert!(validate_manual(Runtime::Codex, &app));
    assert!(!validate_manual(Runtime::Dsh, &app));
    fs::create_dir(dir.path().join("agy")).unwrap();
    assert!(!validate_manual(
        Runtime::Antigravity,
        &dir.path().join("agy")
    ));
}

#[test]
fn stale_updates_cannot_use_up_the_path_probe_budget() {
    let temp = crate::test_paths::tempdir().unwrap();
    let root = temp.path();
    let mut packages = vec![];
    for i in 1..12 {
        let package = root.join(format!("pkg{i}"));
        codex(&package.join("resources"));
        packages.push(package);
        codex(&root.join(format!("OpenAI/Codex/bin/0.{i}.0")));
    }
    let fallback = root.join("fallback");
    let last = codex(&fallback);
    let mut result = Candidates::new(Runtime::Codex);
    result.codex(packages, Some(root), None);
    let found = result.with_path([fallback, root.into()].into_iter());
    assert_eq!(found.len(), 8);
    assert_eq!(found.last(), Some(&(last, Source::Path)));
    assert_eq!(found[4].0, root.join("OpenAI/Codex/bin/0.11.0/codex.exe"));
    assert!(!on_search_path(root, Some(root)));
    assert!(!on_search_path(Path::new("relative"), None));
    assert!(same_windows_path(&root.join("Dir"), &root.join("dir")));
}

#[test]
fn provider_priorities_retain_native_fallback_and_deduplicate() {
    let agy = PathBuf::from("fixture/agy");
    assert_eq!(
        merge(
            vec![(agy.clone(), Source::Desktop)],
            vec![(agy.clone(), Source::Path)]
        ),
        vec![(agy, Source::Desktop)]
    );
    let candidates = merge(
        (0..10)
            .map(|i| (PathBuf::from(format!("dir-{i}/dsh.cmd")), Source::Local))
            .collect(),
        vec![(PathBuf::from("dsh.exe"), Source::Path)],
    );
    assert_eq!(candidates.len(), 8);
    assert_eq!(candidates.last().unwrap().1, Source::Path);
}
