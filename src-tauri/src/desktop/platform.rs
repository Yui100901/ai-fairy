use serde::Serialize;
#[cfg(any(target_os = "linux", test))]
use std::sync::atomic::{AtomicBool, Ordering};
use std::{collections::HashSet, sync::Mutex};
use tauri::{AppHandle, Manager};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
enum Mode {
    Desktop,
    #[cfg(any(target_os = "linux", test))]
    Wayland,
    #[cfg(any(target_os = "linux", test))]
    Uncomposited,
    Compatibility,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Status {
    mode: Mode,
    tray: bool,
    can_position: bool,
    track_drag: bool,
}

// GTK objects must stay on the main thread. Cache only capability decisions.
// A compositor can support positioning without supporting transparent input.
pub(super) struct Platform {
    mode: Mode,
    pub can_position: bool,
    fallback: Mutex<HashSet<String>>,
    #[cfg(any(target_os = "linux", test))]
    remap_house: AtomicBool,
}

impl Platform {
    fn new(mode: Mode, can_position: bool) -> Self {
        Self {
            mode,
            can_position,
            fallback: Mutex::default(),
            #[cfg(any(target_os = "linux", test))]
            remap_house: AtomicBool::default(),
        }
    }

    #[cfg(any(target_os = "linux", test))]
    fn linux(backend: &str, composited: bool, rgba: bool, input_shape: bool) -> Self {
        match backend {
            "GdkWaylandDisplay" => Self::new(Mode::Wayland, false),
            "GdkX11Display" if composited && rgba && input_shape => Self::new(Mode::Desktop, true),
            "GdkX11Display" => Self::new(Mode::Uncomposited, true),
            _ => Self::new(Mode::Compatibility, false),
        }
    }

    // The Weston XWM can advertise ARGB + input shapes yet ignore both
    // application placement and keep-above. Other X11 window managers may
    // position via ConfigureWindow even without these optional EWMH hints.
    #[cfg(any(target_os = "linux", test))]
    fn limited_xwm(manager: Option<&str>, place: bool, above: bool) -> bool {
        manager == Some("Weston WM") && !place && !above
    }

    #[cfg(target_os = "linux")]
    fn detect() -> Self {
        use gdkx11::X11Screen;
        use gtk::{
            gdk::{Atom, Display},
            prelude::{Cast, ObjectExt},
        };
        let Some(display) = Display::default() else {
            return Self::new(Mode::Compatibility, false);
        };
        let screen = display.default_screen();
        if let Some(x11) = screen.downcast_ref::<X11Screen>() {
            if Self::limited_xwm(
                x11.window_manager_name().as_deref(),
                x11.supports_net_wm_hint(&Atom::intern("_NET_MOVERESIZE_WINDOW")),
                x11.supports_net_wm_hint(&Atom::intern("_NET_WM_STATE_ABOVE")),
            ) {
                return Self::new(Mode::Compatibility, false);
            }
        }
        // The actual GTK connection wins over WAYLAND_DISPLAY. XWayland can
        // expose both display variables and GDK_BACKEND may select either.
        Self::linux(
            display.type_().name(),
            screen.is_composited(),
            screen.rgba_visual().is_some(),
            display.supports_input_shapes(),
        )
    }

    #[cfg(not(target_os = "linux"))]
    fn detect() -> Self {
        Self::new(Mode::Desktop, true)
    }

    pub fn startup() -> Self {
        let mut platform = Self::detect();
        if std::env::args_os().skip(1).any(|a| a == "--compat") && platform.mode == Mode::Desktop {
            platform.mode = Mode::Compatibility;
        }
        platform
    }

    // xdg_toplevel.set_minimized is a request only. Wayland has no
    // unminimize request or reliable minimized state to query afterwards.
    #[cfg(any(target_os = "linux", test))]
    pub fn house_minimized(&self) {
        if self.mode == Mode::Wayland {
            self.remap_house.store(true, Ordering::Release);
        }
    }

    #[cfg(any(target_os = "linux", test))]
    pub fn take_house_remap(&self) -> bool {
        self.remap_house.swap(false, Ordering::AcqRel)
    }

    pub fn fallback(&self, label: &str) {
        self.fallback.lock().unwrap().insert(label.to_owned());
    }

    pub fn remove(&self, label: &str) {
        self.fallback.lock().unwrap().remove(label);
    }

    fn mode_for(&self, label: &str) -> Mode {
        let fallback = self.fallback.lock().unwrap();
        if fallback.contains(label) || (label == super::MAIN && !fallback.is_empty()) {
            Mode::Compatibility
        } else {
            self.mode
        }
    }

    // Only the live GDK X11 backend can position windows on Linux.
    pub fn track_drag(&self) -> bool {
        cfg!(target_os = "linux") && self.can_position
    }

    pub fn status(&self, label: &str, tray: bool) -> Status {
        Status {
            mode: self.mode_for(label),
            tray,
            can_position: self.can_position,
            track_drag: self.track_drag(),
        }
    }
}

pub(super) fn compatible(app: &AppHandle, label: &str) -> bool {
    app.state::<Platform>().mode_for(label) != Mode::Desktop
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_known_limited_weston_xwm_loses_application_positioning() {
        let weston = Some("Weston WM");
        assert!(Platform::limited_xwm(weston, false, false));
        for (place, above) in [(true, false), (false, true), (true, true)] {
            assert!(!Platform::limited_xwm(weston, place, above));
        }
        for manager in [
            None,
            Some(""),
            Some("Xfwm4"),
            Some("Weston WM compatibility"),
        ] {
            assert!(!Platform::limited_xwm(manager, false, false));
        }
    }

    #[test]
    fn a18_linux_uses_the_live_backend_and_checks_every_transparency_requirement() {
        let x11 = Platform::linux("GdkX11Display", true, true, true);
        assert_eq!(x11.mode, Mode::Desktop);
        assert!(x11.can_position);
        assert_eq!(x11.track_drag(), cfg!(target_os = "linux"));
        for (composited, rgba, input) in [
            (false, true, true),
            (true, false, true),
            (true, true, false),
        ] {
            let basic = Platform::linux("GdkX11Display", composited, rgba, input);
            assert_eq!(basic.mode, Mode::Uncomposited);
            assert!(basic.can_position);
        }
        let wayland = Platform::linux("GdkWaylandDisplay", true, true, true);
        assert_eq!(wayland.mode, Mode::Wayland);
        assert!(!wayland.can_position);
        assert!(!wayland.track_drag());
        let unknown = Platform::linux("", true, true, true);
        assert_eq!(unknown.mode, Mode::Compatibility);
        assert!(!unknown.can_position);
        assert!(!unknown.track_drag());
    }

    #[test]
    fn only_wayland_needs_one_remap_after_minimizing_the_house() {
        for (backend, composited, remap) in [
            ("GdkWaylandDisplay", true, true),
            ("GdkX11Display", true, false),
            ("GdkX11Display", false, false),
            ("", false, false),
        ] {
            let platform = Platform::linux(backend, composited, true, true);
            assert!(!platform.take_house_remap());
            for _ in 0..3 {
                platform.house_minimized();
                platform.house_minimized();
                assert_eq!(platform.take_house_remap(), remap);
                assert!(!platform.take_house_remap());
            }
        }
    }

    #[test]
    fn a18_one_failed_overlay_does_not_disable_the_other_hit_map() {
        let platform = Platform::new(Mode::Desktop, true);
        platform.fallback("fairy-view-1");
        assert_eq!(platform.mode_for("fairy-view-1"), Mode::Compatibility);
        assert_eq!(platform.mode_for("fairy-view-2"), Mode::Desktop);
        let status = platform.status(super::super::MAIN, false);
        assert_eq!(
            serde_json::to_value(status).unwrap(),
            serde_json::json!({
                "mode": "compatibility", "tray": false, "canPosition": true,
                "trackDrag": cfg!(target_os = "linux")
            })
        );
        platform.remove("fairy-view-1");
        assert_eq!(platform.mode_for(super::super::MAIN), Mode::Desktop);
    }
}
