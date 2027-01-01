//! The title-bar button and Alt+F4 share this path. Neither the roster nor
//! desktop interaction grants own the lifetime of the application.
use super::{close_mode::Mode, MAIN};
use std::sync::atomic::{AtomicBool, Ordering};

#[derive(Default)]
pub(super) struct Lifecycle {
    exiting: AtomicBool,
    #[cfg(any(target_os = "linux", test))]
    remap: AtomicBool,
}

impl Lifecycle {
    pub(super) fn begin_exit(&self) {
        self.exiting.store(true, Ordering::Release);
    }

    pub(super) fn exiting(&self) -> bool {
        self.exiting.load(Ordering::Acquire)
    }

    // xdg_toplevel.set_minimized is a request only. Wayland has no
    // unminimize request or reliable minimized state to query afterwards.
    #[cfg(any(target_os = "linux", test))]
    pub(super) fn minimized(&self, mode: super::platform::Mode) {
        if mode == super::platform::Mode::Wayland {
            self.remap.store(true, Ordering::Release);
        }
    }

    #[cfg(any(target_os = "linux", test))]
    pub(super) fn take_remap(&self) -> bool {
        self.remap.swap(false, Ordering::AcqRel)
    }
}

#[cfg(windows)]
pub(super) fn ending_session() -> bool {
    use windows_sys::Win32::UI::WindowsAndMessaging::{GetSystemMetrics, SM_SHUTTINGDOWN};
    // SAFETY: a read-only session metric with no pointers or owned handles.
    unsafe { GetSystemMetrics(SM_SHUTTINGDOWN) != 0 }
}

#[cfg(not(windows))]
pub(super) fn ending_session() -> bool {
    false
}

pub(crate) fn activate_main(main: &tauri::WebviewWindow) {
    #[cfg(target_os = "linux")]
    {
        use tauri::Manager;
        // Only remap on an explicit request to retrieve the dismissed
        // house. Keep the same WebView, drafts and floating windows.
        if main
            .try_state::<Lifecycle>()
            .is_some_and(|house| house.take_remap())
        {
            let _ = main.hide();
        }
    }
    let _ = main.unminimize();
    let _ = main.show();
    super::layout::restore_main(main);
    let _ = main.set_focus();
}

pub(super) fn intercept(label: &str, mode: Mode, exiting: bool) -> bool {
    label == MAIN && matches!(mode, Mode::Tray) && !exiting
}

// Hide, don't destroy or recreate the WebView. A trayless compositor
// needs a visible task-switcher entry even if native minimization fails.
pub(super) fn dismiss(
    tray: bool,
    hide: impl FnOnce() -> bool,
    minimize: impl FnOnce() -> bool,
    restore: impl FnOnce(),
) -> Option<&'static str> {
    if tray && hide() {
        return None;
    }
    if minimize() {
        return Some("minimized");
    }
    restore();
    Some("visible")
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::cell::Cell;

    #[test]
    fn only_wayland_needs_one_remap_after_minimizing_the_house() {
        use super::super::platform::Mode as Backend;
        for mode in [
            Backend::Wayland,
            Backend::Desktop,
            Backend::Uncomposited,
            Backend::Compatibility,
        ] {
            let house = Lifecycle::default();
            assert!(!house.take_remap());
            for _ in 0..3 {
                house.minimized(mode);
                house.minimized(mode);
                assert_eq!(house.take_remap(), mode == Backend::Wayland);
                assert!(!house.take_remap());
                assert!(!house.exiting());
            }
            house.begin_exit();
            assert!(!house.take_remap());
            assert!(house.exiting());
        }
    }

    #[test]
    fn title_bar_close_never_catches_pets_explicit_quit_or_session_exit() {
        let house = Lifecycle::default();
        assert!(intercept(MAIN, Mode::Tray, house.exiting()));
        assert!(!intercept(MAIN, Mode::Quit, house.exiting()));
        assert!(!intercept("pet-1", Mode::Tray, false));
        assert!(!intercept("child", Mode::Tray, false));
        house.begin_exit();
        assert!(!intercept(MAIN, Mode::Tray, house.exiting()));
    }

    #[test]
    fn closing_only_the_house_keeps_the_same_view_through_three_cycles() {
        let visible = Cell::new(true);
        for _ in 0..3 {
            let notice = dismiss(
                true,
                || visible.replace(false),
                || panic!("hidden windows must leave the taskbar"),
                || panic!("do not reopen on close"),
            );
            assert_eq!(notice, None);
            assert!(!visible.replace(true));
        }
    }

    #[test]
    fn unavailable_tray_or_failed_hide_falls_back_to_taskbar_then_visible() {
        for tray in [true, false] {
            for minimized in [true, false] {
                let hide_called = Cell::new(false);
                let restored = Cell::new(false);
                let result = dismiss(
                    tray,
                    || hide_called.replace(true),
                    || minimized,
                    || restored.set(true),
                );
                assert_eq!(hide_called.get(), tray);
                assert_eq!(restored.get(), !minimized);
                assert_eq!(
                    result,
                    Some(if minimized { "minimized" } else { "visible" })
                );
            }
        }
    }
}
