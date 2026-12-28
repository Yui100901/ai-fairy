// A system snapshot stays inside this module. Only boolean presence for the
// explicitly selected applications leaves the scan.
use super::{Binding, Installs, Presence};
use crate::core::Mode;
use std::path::Path;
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
    if parent.ends_with(&format!("/{app}.app/contents/macos")) {
        return stem == app || stem == "electron";
    }
    if stem != app {
        return false;
    }
    let directory = parent.rsplit('/').next().unwrap_or("");
    directory == app
        || (app == "codex"
            && directory == "app"
            && (parent.contains("/openai.codex_") || parent.ends_with("/codex/app")))
        || (directory.starts_with("app-")
            && parent
                .rsplit_once('/')
                .is_some_and(|(root, _)| root.ends_with(&format!("/{app}"))))
}

pub(super) fn scan(bindings: &[Binding], installs: &Installs) -> Presence {
    let mut result: Presence = bindings
        .iter()
        .filter(|(_, mode, _)| *mode == Mode::Follow)
        .map(|(_, _, app)| (app.as_str(), false))
        .collect();
    if result.is_empty() {
        return result;
    }

    let mut system = System::new();
    // Don't open working directories, read command lines or enumerate threads.
    let fields = ProcessRefreshKind::nothing().without_tasks();
    let count = system.refresh_processes_specifics(ProcessesToUpdate::All, true, fields);
    if count == 0 {
        return Presence::new();
    }
    let matches = system
        .processes()
        .values()
        .filter(|process| {
            let name = process.name().to_string_lossy().to_ascii_lowercase();
            let stem = name.strip_suffix(".exe").unwrap_or(&name);
            (stem == "electron" || result.contains_key(stem))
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
    for pid in matches {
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
        for (app, running) in &mut result {
            *running |= installs
                .matches(app, exe)
                .unwrap_or_else(|| matches_executable(app, exe));
        }
    }
    result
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
        ] {
            for app in ["codex", "antigravity"] {
                assert!(!matches_executable(app, Path::new(path)), "{path}");
            }
        }
    }
}
