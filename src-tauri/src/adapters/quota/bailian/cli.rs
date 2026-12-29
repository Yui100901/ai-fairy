//! Read-only Bailian plan queries. Never evaluate a shell launcher, package
//! script, or a path/argument supplied by a webview.
use super::{Fault, Processes};
use crate::adapters::discovery;
use std::{
    env,
    path::{Path, PathBuf},
    process::{Command, Stdio},
    sync::Arc,
    time::Duration,
};

fn search_dirs(search: &std::ffi::OsStr, cwd: &Path) -> Vec<PathBuf> {
    let real_cwd = cwd.canonicalize().ok();
    env::split_paths(search)
        .take(128)
        .filter(|dir| discovery::on_search_path(dir, Some(cwd)))
        .filter(|dir| {
            #[cfg(windows)]
            if !discovery::windows::local(dir) {
                return false;
            }
            dir.canonicalize()
                .is_ok_and(|real| discovery::on_search_path(&real, real_cwd.as_deref()))
        })
        .collect()
}

#[cfg(unix)]
fn find(dirs: &[PathBuf], cwd: &Path) -> Option<(PathBuf, Command)> {
    use std::os::unix::fs::PermissionsExt;
    // Compare the physical parent and working directory, even if one of
    // them passed through a symlink. Keep the original npm launcher path.
    let cwd = cwd.canonicalize().ok()?;
    for dir in dirs {
        for name in ["bl", "bailian"] {
            let path = dir.join(name);
            // Keep npm symlinks, but never follow one back to a local project.
            let Ok(real) = path.canonicalize() else {
                continue;
            };
            if real.parent() != Some(cwd.as_path())
                && real
                    .metadata()
                    .is_ok_and(|m| m.is_file() && m.permissions().mode() & 0o111 != 0)
            {
                let cmd = Command::new(&path);
                return Some((path, cmd));
            }
        }
    }
    None
}

#[cfg(any(windows, test))]
mod windows {
    use super::*;
    use discovery::windows::{local, subsystem};
    use std::{fs::File, io::Read};

    fn console(path: &Path) -> bool {
        local(path) && path.is_file() && subsystem(path, 3).unwrap_or(false)
    }

    fn npm(prefix: &Path) -> Option<PathBuf> {
        let root = prefix.join("node_modules/bailian-cli");
        let manifest = root.join("package.json");
        let entry = root.join("dist/bailian.mjs");
        if !local(&manifest) || !manifest.is_file() || !local(&entry) || !entry.is_file() {
            return None;
        }
        let mut bytes = Vec::new();
        File::open(manifest)
            .ok()?
            .take(65537)
            .read_to_end(&mut bytes)
            .ok()?;
        if bytes.len() > 65536 {
            return None;
        }
        let package: serde_json::Value = serde_json::from_slice(&bytes).ok()?;
        let valid = package["name"] == "bailian-cli"
            && ["bl", "bailian"].iter().any(|name| {
                matches!(
                    package["bin"][*name].as_str(),
                    Some("dist/bailian.mjs" | "./dist/bailian.mjs")
                )
            });
        valid.then_some(entry)
    }

    pub(super) fn find(dirs: &[PathBuf]) -> Option<(PathBuf, Command)> {
        for dir in dirs {
            for name in ["bl.exe", "bailian.exe"] {
                let path = dir.join(name);
                if console(&path) {
                    let cmd = Command::new(&path);
                    return Some((path, cmd));
                }
            }
            // Use only the fixed entry point. Even the npm-generated .cmd and
            // .ps1 files are unnecessary and are never inspected or launched.
            let Some(entry) = npm(dir) else { continue };
            let node = std::iter::once(dir)
                .chain(dirs)
                .map(|p| p.join("node.exe"))
                .find(|p| console(p));
            if let Some(node) = node {
                let mut cmd = Command::new(node);
                cmd.arg(&entry);
                return Some((entry, cmd));
            }
        }
        None
    }
}

fn launcher() -> Option<(PathBuf, Command)> {
    let cwd = env::current_dir().ok()?;
    let dirs = search_dirs(&env::var_os("PATH")?, &cwd);
    #[cfg(windows)]
    let (path, mut cmd) = windows::find(&dirs)?;
    #[cfg(unix)]
    let (path, mut cmd) = find(&dirs, &cwd)?;
    // Unix npm entry points may locate Node through /usr/bin/env.
    cmd.env("PATH", env::join_paths(&dirs).ok()?);
    Some((path, cmd))
}

pub(super) fn program(name: &str) -> Option<PathBuf> {
    match name {
        "bl" | "bailian" => Some(launcher()?.0),
        _ => None,
    }
}

fn configure(mut cmd: Command, args: &[&str], dir: &Path) -> Result<Command, Fault> {
    if !matches!(
        args,
        ["usage", "token-plan" | "coding-plan", "--output", "json"]
    ) {
        return Err(Fault::Unsupported);
    }
    cmd.args(args)
        .current_dir(dir)
        .env_remove("NODE_OPTIONS")
        .env_remove("NODE_PATH")
        .env_remove("AI_FAIRY_GLM_API_KEY")
        .env_remove("AI_FAIRY_ZAI_API_KEY")
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x08000000); // CREATE_NO_WINDOW
    }
    Ok(cmd)
}

pub(super) async fn output(
    processes: &Processes,
    path: &Path,
    args: &[&str],
) -> Result<Vec<u8>, Fault> {
    // Recheck the installation at launch. Do not silently switch CLI sources
    // between the two queries if the original install disappears.
    let (checked, cmd) = launcher().ok_or(Fault::Missing)?;
    if path != checked {
        return Err(Fault::Missing);
    }
    let tmp = tempfile::tempdir().map_err(|_| Fault::Failed)?;
    let cmd = configure(cmd, args, tmp.path())?;
    processes
        .collect(cmd, Arc::new(tmp), Duration::from_secs(4))
        .await
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{ffi::OsStr, fs};

    #[test]
    fn only_fixed_usage_queries_are_allowed() {
        let temp = tempfile::tempdir().unwrap();
        let build = |args: &[&str]| configure(Command::new("bl"), args, temp.path());
        for name in ["token-plan", "coding-plan"] {
            let args = ["usage", name, "--output", "json"];
            let cmd = build(&args).unwrap();
            assert!(cmd.get_args().eq(args.map(OsStr::new)));
            assert_eq!(cmd.get_current_dir(), Some(temp.path()));
            for var in [
                "NODE_OPTIONS",
                "NODE_PATH",
                "AI_FAIRY_GLM_API_KEY",
                "AI_FAIRY_ZAI_API_KEY",
            ] {
                assert!(cmd
                    .get_envs()
                    .any(|(key, value)| key == var && value.is_none()));
            }
        }
        for args in [
            &["login"][..],
            &["usage", "token-plan", "--output", "text"],
            &["usage", "unknown", "--output", "json"],
            &["usage", "coding-plan", "--output", "json", "--debug"],
        ] {
            assert_eq!(build(args).unwrap_err(), Fault::Unsupported);
        }
        assert!(program("bl.cmd").is_none());
        assert!(program("../bailian").is_none());
    }

    #[test]
    fn path_rejects_relative_entries_and_current_directory() {
        let tmp = tempfile::tempdir().unwrap();
        let cwd = tmp.path().join("project");
        let bin = tmp.path().join("cli");
        fs::create_dir(&cwd).unwrap();
        fs::create_dir(&bin).unwrap();
        let indirect = cwd.join("../cli");
        let search =
            env::join_paths([Path::new("."), Path::new(""), &cwd, &indirect, &bin]).unwrap();
        assert_eq!(search_dirs(&search, &cwd), [bin]);
    }

    #[cfg(unix)]
    #[test]
    fn unix_accepts_executable_npm_symlinks_outside_the_project() {
        use std::os::unix::fs::{symlink, PermissionsExt};
        let tmp = tempfile::tempdir().unwrap();
        let bin = tmp.path().join("bin");
        let cwd = tmp.path().join("project");
        fs::create_dir(&bin).unwrap();
        fs::create_dir(&cwd).unwrap();
        let entry = tmp.path().join("bailian.mjs");
        fs::write(&entry, []).unwrap();
        let path = bin.join("bl");
        symlink(&entry, &path).unwrap();
        let dirs = [bin];
        assert!(find(&dirs, &cwd).is_none());
        fs::set_permissions(&entry, fs::Permissions::from_mode(0o700)).unwrap();
        assert_eq!(find(&dirs, &cwd).unwrap().0, path);
        assert!(find(&dirs, tmp.path()).is_none());
        let aliases = tempfile::tempdir().unwrap();
        let alias = aliases.path().join("same project");
        symlink(tmp.path(), &alias).unwrap();
        assert!(find(&dirs, &alias).is_none());
        assert!(find(&dirs, &aliases.path().join("missing")).is_none());
    }

    // Synthetic PE headers only. No launcher or executable fixture is run.
    fn image(path: &Path, subsystem: u16) {
        let mut data = [0u8; 256];
        data[..2].copy_from_slice(b"MZ");
        data[60] = 64;
        data[64..68].copy_from_slice(b"PE\0\0");
        data[84] = 100;
        data[88..90].copy_from_slice(&0x20bu16.to_le_bytes());
        data[156..158].copy_from_slice(&subsystem.to_le_bytes());
        fs::write(path, data).unwrap();
    }

    #[test]
    fn windows_requires_a_console_image_or_the_fixed_npm_package_with_node() {
        let tmp = crate::test_paths::tempdir().unwrap();
        let prefix = tmp.path().join("npm");
        let node_dir = tmp.path().join("nodejs");
        let dirs = [prefix.clone(), node_dir.clone()];
        let package = prefix.join("node_modules/bailian-cli");
        let entry = package.join("dist/bailian.mjs");
        let manifest = package.join("package.json");
        let node = node_dir.join("node.exe");
        fs::create_dir_all(package.join("dist")).unwrap();
        fs::create_dir(&node_dir).unwrap();
        for name in ["bl.cmd", "bailian.ps1", "bl.exe"] {
            image(&prefix.join(name), 2);
        }
        fs::write(&entry, []).unwrap();
        fs::write(
            &manifest,
            br#"{"name":"bailian-cli","bin":{"bl":"dist/bailian.mjs"}}"#,
        )
        .unwrap();
        image(&node, 2);
        assert!(windows::find(&dirs).is_none());
        image(&node, 3);
        let (path, cmd) = windows::find(&dirs).unwrap();
        assert_eq!(path, entry);
        assert_eq!(cmd.get_program(), node.as_os_str());
        assert!(cmd.get_args().eq([entry.as_os_str()]));
        for invalid in [
            r#"{"name":"other","bin":{"bl":"dist/bailian.mjs"}}"#,
            r#"{"name":"bailian-cli","bin":{"bl":"../other.mjs"}}"#,
            r#"{"name":"bailian-cli","bin":{"other":"dist/bailian.mjs"}}"#,
        ] {
            fs::write(&manifest, invalid).unwrap();
            assert!(windows::find(&dirs).is_none());
        }
        let exe = prefix.join("bailian.exe");
        image(&exe, 3);
        assert_eq!(windows::find(&dirs).unwrap().0, exe);
    }
}
