// Keep process identities private to this module. Only boolean presence for
// selected applications and a restart signal reach the follow policy.
use super::{install::desktop_names, Binding, Installs, Presence};
use crate::core::Mode;
use std::{
    collections::{BTreeMap, BTreeSet},
    path::Path,
};
use sysinfo::{ProcessRefreshKind, ProcessesToUpdate, System, UpdateKind};

fn matches_executable(app: &str, path: &Path) -> bool {
    let path = path
        .to_string_lossy()
        .replace('\\', "/")
        .to_ascii_lowercase();
    // A CLI named codex is often inside resources/ or a node_modules shim.
    // Require a desktop install layout, and never guess from the name alone.
    if path.contains("/resources/") || path.contains("/node_modules/") {
        return false;
    }
    let Some((parent, file)) = path.rsplit_once('/') else {
        return false;
    };
    let stem = file.strip_suffix(".exe").unwrap_or(file);
    let names = desktop_names(app);
    let main = names.iter().any(|name| name.eq_ignore_ascii_case(stem));
    if names.iter().any(|name| {
        parent.ends_with(&format!(
            "/{}.app/contents/macos",
            name.to_ascii_lowercase()
        ))
    }) {
        return main || stem == "electron";
    }
    if !main {
        return false;
    }
    let directory = parent.rsplit('/').next().unwrap_or("");
    let desktop_dir = |dir: &str| names.iter().any(|name| name.eq_ignore_ascii_case(dir));
    desktop_dir(directory)
        || (app == "codex"
            && directory == "app"
            && (parent.contains("/openai.codex_") || parent.ends_with("/codex/app")))
        || (directory.starts_with("app-")
            && parent
                .rsplit_once('/')
                .is_some_and(|(root, _)| desktop_dir(root.rsplit('/').next().unwrap_or(""))))
}

fn candidate(app: &str, stem: &str) -> bool {
    // Linux process names can be truncated to 15 bytes. Always validate the
    // full executable path after narrowing down the candidate processes.
    desktop_names(app).iter().any(|name| {
        name.eq_ignore_ascii_case(stem)
            || (stem.len() == 15
                && name
                    .get(..15)
                    .is_some_and(|prefix| prefix.eq_ignore_ascii_case(stem)))
    })
}

// A fast restart can happen entirely between two five-second polls. A new
// window alongside an old one, or closing only one of many, is not a restart.
#[derive(Default)]
pub(super) struct Sample(BTreeMap<&'static str, BTreeSet<(u32, u64)>>);

impl Sample {
    pub(super) fn presence(&self) -> Presence {
        self.0
            .iter()
            .map(|(&name, instances)| (name, !instances.is_empty()))
            .collect()
    }

    pub(super) fn restarted(&self, previous: &Self, app: &str) -> bool {
        match (self.0.get(app), previous.0.get(app)) {
            (Some(now), Some(last)) => !now.is_empty() && !last.is_empty() && now.is_disjoint(last),
            _ => false,
        }
    }

    #[cfg(test)]
    pub(super) fn mock<const N: usize>(items: [(&'static str, &[(u32, u64)]); N]) -> Self {
        Self(
            items
                .into_iter()
                .map(|(name, runs)| (name, runs.iter().copied().collect()))
                .collect(),
        )
    }
}

pub(super) fn scan(bindings: &[Binding], installs: &Installs) -> Option<Sample> {
    let mut result = Sample(
        bindings
            .iter()
            .filter(|(_, mode, app)| *mode == Mode::Follow && *app != super::Provider::Unbound)
            .map(|(_, _, app)| (app.as_str(), BTreeSet::new()))
            .collect(),
    );
    if result.0.is_empty() {
        return Some(result);
    }

    let mut system = System::new();
    // Don't open working directories, read command lines or enumerate threads.
    let fields = ProcessRefreshKind::nothing().without_tasks();
    let count = system.refresh_processes_specifics(ProcessesToUpdate::All, true, fields);
    if count == 0 {
        return None;
    }
    let matches = system
        .processes()
        .values()
        .filter(|process| {
            let name = process.name().to_string_lossy().to_ascii_lowercase();
            let stem = name.strip_suffix(".exe").unwrap_or(&name);
            (stem == "electron" || result.0.keys().any(|app| candidate(app, stem)))
                && process
                    .parent()
                    .is_none_or(|pid| pid.as_u32() != std::process::id())
        })
        .map(|p| p.pid())
        .collect::<Vec<_>>();
    if !matches.is_empty() {
        system.refresh_processes_specifics(
            ProcessesToUpdate::Some(&matches),
            true,
            fields.with_exe(UpdateKind::Always),
        );
    }
    for &pid in &matches {
        let Some(p) = system.process(pid) else {
            continue;
        };
        let Some(exe) = p.exe() else { continue };
        // Electron subprocesses normally share the main executable.
        if p.parent()
            .and_then(|id| system.process(id))
            .and_then(|parent| parent.exe())
            == Some(exe)
        {
            continue;
        }
        for (app, instances) in &mut result.0 {
            let matched = installs
                .matches(app, exe)
                .unwrap_or_else(|| matches_executable(app, exe));
            if !matched {
                continue;
            }
            // On Windows dsh.cmd can run the desktop binary in standalone
            // Node mode. Only accept an Electron process with a renderer or
            // helper using the same image. No arguments or environment read.
            if cfg!(windows)
                && *app == "dsh"
                && !matches.iter().any(|child| {
                    system
                        .process(*child)
                        .is_some_and(|c| c.parent() == Some(pid) && c.exe() == Some(exe))
                })
            {
                continue;
            }
            instances.insert((pid.as_u32(), p.start_time()));
        }
    }
    Some(result)
}

#[cfg(not(windows))]
pub(super) fn fullscreen() -> bool {
    false
}

#[cfg(windows)]
pub(super) fn fullscreen() -> bool {
    use windows_sys::Win32::{
        Foundation::RECT,
        Graphics::Gdi::{
            GetMonitorInfoW, MonitorFromWindow, MONITORINFO, MONITOR_DEFAULTTONEAREST,
        },
        UI::WindowsAndMessaging::{
            GetClassNameW, GetDesktopWindow, GetForegroundWindow, GetShellWindow, GetWindowRect,
            IsIconic, IsWindowVisible, IsZoomed,
        },
    };
    // SAFETY: these calls only query OS-owned HWND/HMONITOR values, use
    // initialized, correctly sized local buffers and tolerate a disappearing
    // foreground window. No window title or document content is requested.
    unsafe {
        let window = GetForegroundWindow();
        if window.is_null()
            || window == GetDesktopWindow()
            || window == GetShellWindow()
            || IsIconic(window) != 0
            || IsWindowVisible(window) == 0
            || IsZoomed(window) != 0
        {
            return false;
        }
        let mut class = [0u16; 128];
        let n = GetClassNameW(window, class.as_mut_ptr(), class.len() as i32);
        if n <= 0
            || matches!(
                String::from_utf16_lossy(&class[..n as usize]).as_str(),
                "WorkerW" | "Progman" | "Shell_TrayWnd" | "Shell_SecondaryTrayWnd"
            )
        {
            return false;
        }
        let mut rect = RECT::default();
        let mut info = MONITORINFO {
            cbSize: std::mem::size_of::<MONITORINFO>() as u32,
            ..Default::default()
        };
        let monitor = MonitorFromWindow(window, MONITOR_DEFAULTTONEAREST);
        if monitor.is_null()
            || GetMonitorInfoW(monitor, &mut info) == 0
            || GetWindowRect(window, &mut rect) == 0
        {
            return false;
        }
        let screen = info.rcMonitor;
        rect.left <= screen.left
            && rect.top <= screen.top
            && rect.right >= screen.right
            && rect.bottom >= screen.bottom
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_desktop_layouts_match() {
        for (app, path) in [
            (
                "codex",
                r"C:\Program Files\WindowsApps\OpenAI.Codex_1.0_x64\app\Codex.exe",
            ),
            ("codex", "/Applications/Codex.app/Contents/MacOS/Codex"),
            (
                "antigravity",
                "/Applications/Antigravity.app/Contents/MacOS/Electron",
            ),
            ("antigravity", "/usr/share/antigravity/antigravity"),
            ("antigravity", r"C:\Apps\Antigravity\Antigravity.exe"),
            (
                "antigravity",
                r"C:\Apps\Antigravity IDE\Antigravity IDE.exe",
            ),
            ("dsh", r"C:\Programs\DeepSeek Harness\DeepSeek Harness.exe"),
            (
                "dsh",
                "/Applications/DeepSeek Harness.app/Contents/MacOS/Electron",
            ),
            ("dsh", "/opt/DeepSeek Harness/deepseek-harness"),
        ] {
            assert!(matches_executable(app, Path::new(path)), "{path}");
        }
        for path in [
            "/opt/codex/bin/codex",
            "/usr/bin/codex",
            "/usr/bin/agy",
            "/usr/share/antigravity/crashpad_handler",
            "/tmp/codex/update.exe",
            "/codex/resources/codex/codex.exe",
            "/node_modules/codex/codex",
            "/Applications/Codex.app/Contents/Frameworks/Codex Helper",
            r"C:\Programs\DeepSeek Harness\resources\runtime\cli\bin\dsh.cmd",
            r"C:\Programs\DeepSeek Harness\dsh.exe",
            "/opt/deepseek-harness/bin/dsh",
        ] {
            for app in ["codex", "antigravity", "dsh"] {
                assert!(!matches_executable(app, Path::new(path)), "{path}");
            }
        }
    }

    #[test]
    fn desktop_candidates_include_truncated_process_names_but_not_cli_aliases() {
        assert!(candidate("dsh", "DeepSeek Harness"));
        assert!(candidate("dsh", "deepseek-harnes"));
        assert!(candidate("antigravity", "antigravity-ide"));
        assert!(!candidate("dsh", "dsh"));
        assert!(!candidate("antigravity", "agy"));
    }
}
