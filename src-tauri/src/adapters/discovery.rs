//! Native runtime lookup. Only the source category crosses IPC. The caller
//! checks the candidate's version and capabilities before trying any protocol.
use super::Runtime;
use serde::Serialize;
use std::{
    env,
    path::{Component, Path, PathBuf},
};

#[cfg(windows)]
mod packages;
#[cfg(test)]
mod tests;
#[cfg(any(windows, test))]
pub(super) mod windows;

#[derive(Copy, Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) enum Source {
    #[cfg_attr(not(any(windows, test)), allow(dead_code))]
    Desktop,
    #[cfg_attr(not(any(windows, test)), allow(dead_code))]
    Local,
    Path,
    Manual,
}

fn name(runtime: Runtime) -> &'static str {
    match runtime {
        Runtime::Codex => "codex",
        Runtime::Antigravity => "agy",
        Runtime::Dsh => "dsh",
    }
}

fn absolute(path: &Path) -> bool {
    path.is_absolute() && !path.components().any(|c| matches!(c, Component::ParentDir))
}

#[cfg(any(windows, test))]
pub(super) fn same_windows_path(a: &Path, b: &Path) -> bool {
    // Path components normalize mixed separators in PATH and desktop roots.
    a.components().count() == b.components().count()
        && a.components()
            .zip(b.components())
            .all(|(x, y)| x.as_os_str().eq_ignore_ascii_case(y.as_os_str()))
}

pub(super) fn on_search_path(dir: &Path, cwd: Option<&Path>) -> bool {
    if !absolute(dir) {
        return false;
    }
    #[cfg(windows)]
    {
        cwd.is_none_or(|p| !same_windows_path(p, dir))
    }
    #[cfg(unix)]
    {
        cwd != Some(dir)
    }
}

#[cfg(unix)]
fn unix_cli(runtime: Runtime, path: &Path) -> bool {
    use std::os::unix::fs::PermissionsExt;
    if !absolute(path) || path.file_name().is_none_or(|file| file != name(runtime)) {
        return false;
    }
    let Ok(real) = path.canonicalize() else {
        return false;
    };
    let Some(parent) = real.parent() else {
        return false;
    };
    !parent.ends_with("Contents/MacOS")
        && !parent.join("resources/app.asar").is_file()
        && !parent.join("resources/app/package.json").is_file()
        && real
            .metadata()
            .is_ok_and(|m| m.is_file() && m.permissions().mode() & 0o111 != 0)
}

pub(super) fn validate_manual(runtime: Runtime, path: &Path) -> bool {
    #[cfg(windows)]
    {
        windows::cli(runtime, path)
            || (runtime == Runtime::Dsh && super::installations::is_dsh_launcher(path))
    }
    #[cfg(unix)]
    {
        unix_cli(runtime, path)
    }
}

pub(super) fn candidates(runtime: Runtime) -> Vec<(PathBuf, Source)> {
    if runtime == Runtime::Codex {
        return native(runtime);
    }
    merge(super::installations::candidates(runtime), native(runtime))
}

fn merge(
    installed: Vec<(PathBuf, Source)>,
    native: Vec<(PathBuf, Source)>,
) -> Vec<(PathBuf, Source)> {
    let mut found: Vec<(PathBuf, Source)> = Vec::new();
    // Keep local and desktop layouts first. Reserve space for native PATH
    // executables even if many shell launcher markers are present.
    let limit = if native.is_empty() { 8 } else { 7 };
    for (path, source) in installed.into_iter().take(limit).chain(native) {
        if found.iter().any(|(p, _)| {
            #[cfg(windows)]
            {
                same_windows_path(p, &path)
            }
            #[cfg(unix)]
            {
                p == &path
            }
        }) {
            continue;
        }
        found.push((path, source));
        if found.len() == 8 {
            break;
        }
    }
    found
}

fn native(runtime: Runtime) -> Vec<(PathBuf, Source)> {
    let search = env::var_os("PATH").unwrap_or_default();
    let cwd = env::current_dir().ok();
    let dirs = env::split_paths(&search)
        .take(128)
        .filter(|p| on_search_path(p, cwd.as_deref()));
    #[cfg(windows)]
    {
        let mut result = windows::Candidates::new(runtime);
        if runtime == Runtime::Codex {
            let local = env::var_os("LOCALAPPDATA").map(PathBuf::from);
            let programs = env::var_os("ProgramFiles").map(PathBuf::from);
            result.codex(packages::roots(), local.as_deref(), programs.as_deref());
            if let Some(data) = env::var_os("APPDATA") {
                result.npm(&PathBuf::from(data).join("npm"));
            }
        }
        result.with_path(dirs)
    }
    #[cfg(unix)]
    {
        // Keep native Unix PATH launchers (including npm symlinks).
        let mut found = Vec::new();
        for dir in dirs {
            let path = dir.join(name(runtime));
            if unix_cli(runtime, &path) && !found.iter().any(|(p, _)| p == &path) {
                found.push((path, Source::Path));
                if found.len() == 8 {
                    break;
                }
            }
        }
        found
    }
}
