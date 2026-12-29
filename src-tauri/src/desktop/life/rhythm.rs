//! Optional coarse activity estimate. Never retrieve keyboard state, events,
//! window titles, or input payloads. No system timestamp crosses the IPC boundary.
#[derive(Default)]
pub(super) struct Rhythm {
    previous: Option<(u64, u32, [f64; 2])>,
    streak: u8,
    last_change: u64,
    last_beat: Option<u64>,
}

impl Rhythm {
    pub fn observe(&mut self, now: u64, stamp: u32, cursor: [f64; 2]) -> bool {
        let Some((last, old, point)) = self.previous.replace((now, stamp, cursor)) else {
            return false;
        };
        if point != cursor || now.saturating_sub(last) > 650 {
            self.streak = 0;
            return false;
        }
        if old == stamp {
            return false;
        }
        self.streak = if now.saturating_sub(self.last_change) > 500 {
            1
        } else {
            self.streak.saturating_add(1)
        };
        self.last_change = now;
        if self.streak >= 3
            && self
                .last_beat
                .is_none_or(|at| now.saturating_sub(at) >= 350)
        {
            self.last_beat = Some(now);
            true
        } else {
            false
        }
    }
}

#[cfg(target_os = "windows")]
pub(super) fn activity(app: &tauri::AppHandle) -> Option<(u32, [f64; 2])> {
    use tauri::Manager;
    use windows_sys::Win32::UI::Input::KeyboardAndMouse::{GetLastInputInfo, LASTINPUTINFO};
    let main = app.get_webview_window(super::MAIN)?;
    if main.is_focused().ok()? {
        return None;
    }
    let pointer = main.cursor_position().ok()?;
    let mut event = LASTINPUTINFO {
        cbSize: std::mem::size_of::<LASTINPUTINFO>() as u32,
        dwTime: 0,
    };
    // SAFETY: the API writes one initialized, correctly sized LASTINPUTINFO.
    // It reports only the current session's most recent activity tick.
    (unsafe { GetLastInputInfo(&mut event) } != 0).then_some((event.dwTime, [pointer.x, pointer.y]))
}
#[cfg(not(target_os = "windows"))]
pub(super) fn activity(_: &tauri::AppHandle) -> Option<(u32, [f64; 2])> {
    None
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn stationary_activity_requires_a_run_then_coalesces_and_expires() {
        let mut pet = Rhythm::default();
        let mut other = Rhythm::default();
        let p = [17., 9.];
        assert!(!pet.observe(0, 100, p));
        assert!(!pet.observe(100, 101, p));
        assert!(!pet.observe(200, 102, p));
        assert!(pet.observe(300, 103, p));
        assert!(!other.observe(300, 103, p));
        assert!(!pet.observe(400, 104, p));
        assert!(!pet.observe(650, 104, p));
        assert!(pet.observe(700, 105, p));
        assert!(!pet.observe(4500, 107, p));
        for i in 1..6 {
            assert!(!pet.observe(4500 + i * 150, i as u32, [i as f64, 9.]));
        }
        assert!(!pet.observe(5500, 10, [5., 9.]));
    }
    #[test]
    fn isolated_activity_and_resuming_after_a_gap_do_not_start_typing() {
        let mut p = Rhythm::default();
        for (now, stamp) in [
            (0, u32::MAX),
            (100, 0),
            (200, 0),
            (700, 1),
            (900, 1),
            (1200, 1),
            (1350, 2),
            (1900, 3),
            (2500, 4),
        ] {
            assert!(!p.observe(now, stamp, [1., 1.]));
        }
    }
}
