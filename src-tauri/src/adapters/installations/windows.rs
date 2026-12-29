use super::{Runtime, Source};
use crate::adapters::discovery::windows::{cli, local, subsystem};
use std::{
    env,
    fs::File,
    io::Read,
    path::{Path, PathBuf},
    process::Command,
};

const DESKTOP: &str = "resources/runtime/cli/bin/dsh.cmd";
const ENTRY: &str = "resources/app.asar/dsh/node_modules/@deepseek-ai/dsh-desktop-host/lib/cli.js";

// Only the five-line launcher shipped by DeepSeek Harness is recognized.
// No part of the script is evaluated, parsed as arguments or given to a shell.
const SCRIPT: &str = r#"@echo off
setlocal DisableDelayedExpansion
set "ELECTRON_RUN_AS_NODE=1"
"%~dp0..\..\..\..\DeepSeek Harness.exe" --expose-internals "%~dp0..\..\..\app.asar\dsh\node_modules\@deepseek-ai\dsh-desktop-host\lib\cli.js" %*
exit /b %errorlevel%"#;

fn text(path: &Path) -> Option<String> {
    if !local(path) || !path.is_file() {
        return None;
    }
    let mut data = String::new();
    File::open(path)
        .ok()?
        .take(16_385)
        .read_to_string(&mut data)
        .ok()?;
    (data.len() <= 16_384).then_some(data)
}

fn image(path: &Path, kind: u16) -> bool {
    local(path) && path.is_file() && subsystem(path, kind).unwrap_or(false)
}

fn desktop(dir: &Path) -> Option<Command> {
    let root = dir.ancestors().nth(4)?;
    if !dir.ends_with("resources/runtime/cli/bin") {
        return None;
    }
    let host = root.join("DeepSeek Harness.exe");
    let archive = root.join("resources/app.asar");
    if !image(&host, 2) || !local(&archive) || !archive.is_file() {
        return None;
    }
    // app.asar is a file. Only Electron can resolve its virtual JS entry.
    let mut cmd = Command::new(host);
    cmd.env("ELECTRON_RUN_AS_NODE", "1")
        .arg("--expose-internals")
        .arg(root.join(ENTRY));
    Some(cmd)
}

fn npm(prefix: &Path, program_files: Option<&Path>) -> Option<Command> {
    let package = prefix.join("node_modules/@deepseek-ai/dsh");
    let manifest: serde_json::Value =
        serde_json::from_str(&text(&package.join("package.json"))?).ok()?;
    let entry = package.join("lib/bin.js");
    if manifest["name"] != "@deepseek-ai/dsh"
        || manifest["bin"]["dsh"] != "lib/bin.js"
        || !local(&entry)
        || !entry.is_file()
    {
        return None;
    }
    // npm's stock shim prefers a colocated Node. Support that and a normal
    // system install only. Never resolve a bare interpreter from cwd or PATH.
    let mut host = prefix.join("node.exe");
    if !image(&host, 3) {
        host = program_files?.join("nodejs/node.exe");
        if !image(&host, 3) {
            return None;
        }
    }
    let mut cmd = Command::new(host);
    cmd.arg(entry);
    Some(cmd)
}

pub(super) fn launcher(path: &Path) -> Option<Command> {
    if !path.file_name()?.eq_ignore_ascii_case("dsh.cmd") {
        return None;
    }
    let marker = text(path)?;
    let dir = path.parent()?;
    if marker.replace("\r\n", "\n").trim_end() == SCRIPT {
        desktop(dir)
    } else if marker
        .trim_end()
        .ends_with(r#""%dp0%\node_modules\@deepseek-ai\dsh\lib\bin.js" %*"#)
    {
        let programs = env::var_os("ProgramFiles").map(PathBuf::from);
        npm(dir, programs.as_deref())
    } else {
        None
    }
}

pub(super) fn installed(
    runtime: Runtime,
    home: Option<&Path>,
    local_data: Option<&Path>,
    roaming: Option<&Path>,
    path: impl Iterator<Item = PathBuf>,
) -> Vec<(PathBuf, Source)> {
    let mut found = Vec::new();
    if runtime == Runtime::Antigravity {
        // The IDE updater can install a separate copy outside PATH.
        if let Some(home) = home {
            let path = home.join(".gemini/bin/agy.exe");
            if cli(runtime, &path) {
                found.push((path, Source::Desktop));
            }
        }
        if let Some(data) = local_data {
            let path = data.join("agy/bin/agy.exe");
            if cli(runtime, &path) {
                found.push((path, Source::Local));
            }
        }
    } else if runtime == Runtime::Dsh {
        let mut add = |path: PathBuf, source| {
            if found.len() < 8
                && !found
                    .iter()
                    .any(|(p, _)| crate::adapters::discovery::same_windows_path(p, &path))
                && launcher(&path).is_some()
            {
                found.push((path, source));
            }
        };
        if let Some(data) = local_data {
            add(
                data.join("Programs/DeepSeek Harness").join(DESKTOP),
                Source::Desktop,
            );
        }
        if let Some(data) = roaming {
            add(data.join("npm/dsh.cmd"), Source::Local);
        }
        for dir in path {
            add(dir.join("dsh.cmd"), Source::Path);
        }
    }
    found
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{ffi::OsStr, fs};

    // Synthetic PE headers and empty package fixtures. No executable is run.
    fn file(path: &Path, content: impl AsRef<[u8]>) {
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        fs::write(path, content).unwrap();
    }

    fn pe(path: &Path, subsystem: u16) {
        let mut data = [0u8; 256];
        data[..2].copy_from_slice(b"MZ");
        data[60] = 64;
        data[64..68].copy_from_slice(b"PE\0\0");
        data[64 + 20] = 100;
        data[64 + 24..64 + 26].copy_from_slice(&0x20bu16.to_le_bytes());
        data[64 + 92..64 + 94].copy_from_slice(&subsystem.to_le_bytes());
        file(path, data);
    }

    #[test]
    fn agy_uses_its_own_installation_and_requires_console_binary() {
        let temp = crate::test_paths::tempdir().unwrap();
        let local = temp.path().join("本地 用户");
        let bin = local.join("agy/bin/agy.exe");
        let home = temp.path().join("精灵 用户");
        let ide = home.join(".gemini/bin/agy.exe");
        let detect = || {
            installed(
                Runtime::Antigravity,
                Some(&home),
                Some(&local),
                None,
                std::iter::empty(),
            )
        };
        pe(&local.join("Programs/Antigravity/Antigravity.exe"), 2);
        pe(&bin, 2);
        assert!(detect().is_empty());
        pe(&bin, 3);
        assert_eq!(detect(), vec![(bin.clone(), Source::Local)]);
        pe(&ide, 3);
        assert_eq!(
            detect(),
            vec![(ide.clone(), Source::Desktop), (bin.clone(), Source::Local)]
        );
        fs::remove_file(bin).unwrap();
        assert_eq!(detect(), vec![(ide.clone(), Source::Desktop)]);
        fs::remove_file(ide).unwrap();
        assert!(detect().is_empty());
    }

    #[test]
    fn desktop_requires_the_exact_bundle_and_never_runs_the_marker() {
        let temp = crate::test_paths::tempdir().unwrap();
        let local = temp.path().join("本地 用户");
        let root = local.join("Programs/DeepSeek Harness");
        let marker = root.join(DESKTOP);
        let host = root.join("DeepSeek Harness.exe");
        let archive = root.join("resources/app.asar");
        let discover = || {
            installed(
                Runtime::Dsh,
                None,
                Some(&local),
                None,
                [marker.parent().unwrap().to_path_buf()].into_iter(),
            )
        };
        file(&marker, SCRIPT.replace('\n', "\r\n"));
        pe(&host, 2);
        assert!(discover().is_empty());
        file(&archive, b"fixture");
        assert_eq!(discover(), vec![(marker.clone(), Source::Desktop)]);
        let cmd = launcher(&marker).unwrap();
        assert_eq!(cmd.get_program(), host.as_os_str());
        assert_eq!(
            cmd.get_args().collect::<Vec<_>>(),
            [
                OsStr::new("--expose-internals"),
                root.join(ENTRY).as_os_str()
            ]
        );
        assert_eq!(
            cmd.get_envs().collect::<Vec<_>>(),
            [(OsStr::new("ELECTRON_RUN_AS_NODE"), Some(OsStr::new("1")))]
        );
        file(&marker, format!("{SCRIPT}\nextra"));
        assert!(discover().is_empty());
        file(&marker, SCRIPT);
        pe(&host, 3);
        assert!(launcher(&marker).is_none());
    }

    #[test]
    fn npm_requires_official_package_native_interpreter_and_fixed_entry() {
        let temp = crate::test_paths::tempdir().unwrap();
        let prefix = temp.path().join("自定义 npm");
        let marker = prefix.join("dsh.cmd");
        let dir = prefix.join("node_modules/@deepseek-ai/dsh");
        let package = dir.join("package.json");
        let entry = dir.join("lib/bin.js");
        let node = prefix.join("node.exe");
        file(
            &marker,
            r#"@ECHO off
"%_prog%"  "%dp0%\node_modules\@deepseek-ai\dsh\lib\bin.js" %*"#,
        );
        file(
            &package,
            r#"{"name":"@deepseek-ai/dsh","bin":{"dsh":"lib/bin.js"}}"#,
        );
        file(&entry, b"fixture");
        assert!(npm(&prefix, None).is_none());
        let system = temp.path().join("Program Files");
        pe(&system.join("nodejs/node.exe"), 3);
        let cmd = npm(&prefix, Some(&system)).unwrap();
        assert_eq!(cmd.get_program(), system.join("nodejs/node.exe"));
        pe(&node, 3);
        let discover = || {
            installed(
                Runtime::Dsh,
                None,
                None,
                None,
                [prefix.clone(), prefix.clone()].into_iter(),
            )
        };
        assert_eq!(discover(), vec![(marker.clone(), Source::Path)]);
        let cmd = launcher(&marker).unwrap();
        assert_eq!(cmd.get_program(), node.as_os_str());
        assert_eq!(cmd.get_args().collect::<Vec<_>>(), [entry.as_os_str()]);
        file(&package, r#"{"name":"other","bin":{"dsh":"lib/bin.js"}}"#);
        assert!(discover().is_empty());
        file(
            &package,
            r#"{"name":"@deepseek-ai/dsh","bin":{"dsh":"../other.js"}}"#,
        );
        assert!(discover().is_empty());
        file(&package, vec![b'x'; 16_385]);
        assert!(discover().is_empty());
        file(&marker, "@echo run something else");
        assert!(launcher(&marker).is_none());
        assert!(launcher(&prefix.join("dsh.ps1")).is_none());
    }
}
