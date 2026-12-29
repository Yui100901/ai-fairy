//! Provider-specific installation hints. Native PATH and manual executable
//! checks remain shared with Codex in discovery.
use super::{discovery::Source, Fault, Runtime};
use std::{
    env,
    path::{Path, PathBuf},
    process::Command,
};

#[cfg(any(windows, test))]
mod windows;

pub(super) fn candidates(runtime: Runtime) -> Vec<(PathBuf, Source)> {
    #[cfg(windows)]
    {
        let home = env::var_os("USERPROFILE").map(PathBuf::from);
        let local = env::var_os("LOCALAPPDATA").map(PathBuf::from);
        let roaming = env::var_os("APPDATA").map(PathBuf::from);
        let search = env::var_os("PATH").unwrap_or_default();
        let cwd = env::current_dir().ok();
        windows::installed(
            runtime,
            home.as_deref(),
            local.as_deref(),
            roaming.as_deref(),
            env::split_paths(&search)
                .take(128)
                .filter(|dir| super::discovery::on_search_path(dir, cwd.as_deref())),
        )
    }
    #[cfg(unix)]
    {
        // The official Unix agy installer can be invisible to a GUI's PATH.
        if runtime == Runtime::Antigravity {
            if let Some(home) = env::var_os("HOME") {
                let home = PathBuf::from(home);
                return [
                    (".gemini/bin/agy", Source::Desktop),
                    (".local/bin/agy", Source::Local),
                ]
                .into_iter()
                .map(|(path, source)| (home.join(path), source))
                .filter(|(path, _)| super::discovery::validate_manual(runtime, path))
                .collect();
            }
        }
        Vec::new()
    }
}

#[cfg(windows)]
pub(super) fn is_dsh_launcher(path: &Path) -> bool {
    windows::launcher(path).is_some()
}

// Revalidate the carrier on each invocation, including version and help.
// Never pass a script to CreateProcess, which can implicitly start cmd.exe.
pub(super) fn command(runtime: Runtime, path: &Path) -> Result<Command, Fault> {
    #[cfg(windows)]
    if !path
        .extension()
        .is_some_and(|s| s.eq_ignore_ascii_case("exe"))
    {
        if runtime != Runtime::Dsh {
            return Err(Fault::Unsupported);
        }
        return windows::launcher(path).ok_or(Fault::Unsupported);
    }
    #[cfg(unix)]
    let _ = runtime;
    Ok(Command::new(path))
}
