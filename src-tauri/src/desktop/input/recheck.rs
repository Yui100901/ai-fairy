//! The WebView can signal a crossing while it still owns input. Once input
//! passes through, only the existing native observer can bring it back.
//! Both paths coalesce and re-sample on the window thread before applying.
use super::{Mask, Masks};
use std::sync::{
    atomic::{AtomicBool, Ordering},
    Arc,
};

#[derive(Clone, Default)]
pub(super) struct Route {
    queued: Arc<AtomicBool>,
    pub(super) applied: Option<bool>,
}

// Identity belongs to one live window and is never supplied by a webview.
// Dropping a failed dispatch, including during shutdown, frees the slot.
struct Ticket {
    queued: Arc<AtomicBool>,
    #[cfg(any(debug_assertions, test))]
    probe: super::trace::Probe,
}

impl Ticket {
    fn current(&self, mask: &Mask) -> bool {
        if !Arc::ptr_eq(&self.queued, &mask.route.queued) {
            return false;
        }
        if !mask.automatic() {
            #[cfg(any(debug_assertions, test))]
            self.probe.note("route-stale", mask.revision, None);
            return false;
        }
        true
    }
}

impl Drop for Ticket {
    fn drop(&mut self) {
        self.queued.store(false, Ordering::Release);
    }
}

#[cfg(windows)]
fn mouse_buttons_down(mut state: impl FnMut(i32) -> i16) -> bool {
    use windows_sys::Win32::UI::Input::KeyboardAndMouse::{
        VK_LBUTTON, VK_MBUTTON, VK_RBUTTON, VK_XBUTTON1, VK_XBUTTON2,
    };
    // Query both physical sides even with swapped primary/secondary buttons.
    // Only the sign bit means down now. The low bit is historical.
    [VK_LBUTTON, VK_RBUTTON, VK_MBUTTON, VK_XBUTTON1, VK_XBUTTON2]
        .into_iter()
        .any(|button| state(i32::from(button)) < 0)
}

impl Mask {
    fn automatic(&self) -> bool {
        !self.through && !self.interacting && !self.rows.is_empty()
    }

    fn reserve(&self) -> Option<Ticket> {
        if !self.automatic() || self.route.queued.swap(true, Ordering::AcqRel) {
            return None;
        }
        Some(Ticket {
            queued: self.route.queued.clone(),
            #[cfg(any(debug_assertions, test))]
            probe: super::trace::Probe::default(),
        })
    }
}

impl Masks {
    fn route(
        &self,
        label: &str,
        ticket: Ticket,
        point: Option<(f64, f64)>,
        buttons_held: impl FnOnce() -> bool,
        apply: impl FnOnce(bool) -> bool,
    ) {
        let mask = self.read(label);
        if !ticket.current(&mask) {
            return;
        }
        let hole = point.is_some_and(|(x, y)| mask.transparent(x, y));
        #[cfg(any(debug_assertions, test))]
        let observed = mask.observed(point, hole);
        #[cfg(any(debug_assertions, test))]
        ticket.probe.note("route-sample", mask.revision, observed);
        // A press can start after this check was queued, before the WebView
        // crosses its drag threshold. Preserve both routes while held. Leave
        // the cache untouched so the observer retries with a fresh point.
        // Never hold the mask lock across a reentrant platform operation.
        if mask.route.applied == Some(hole) {
            return;
        }
        if buttons_held() {
            #[cfg(any(debug_assertions, test))]
            ticket.probe.note("route-held", mask.revision, observed);
            return;
        }
        let success = apply(hole);
        #[cfg(any(debug_assertions, test))]
        ticket.probe.result(mask.revision, observed, hole, success);
        if !success {
            return;
        }
        let mut entries = self.0.lock().unwrap();
        if let Some(current) = entries.get_mut(label) {
            if Arc::ptr_eq(&ticket.queued, &current.route.queued) {
                let fresh = current.revision == mask.revision;
                current.route.applied = fresh.then_some(hole);
                #[cfg(any(debug_assertions, test))]
                if !fresh {
                    drop(entries);
                    ticket.probe.note("route-stale", mask.revision, observed);
                }
            }
        }
    }
}

#[cfg(windows)]
pub(super) fn request(window: &tauri::WebviewWindow, _origin: &'static str) -> Result<(), String> {
    use tauri::Manager;
    use windows_sys::Win32::UI::Input::KeyboardAndMouse::GetAsyncKeyState;
    let Some(ticket) = window.state::<Masks>().read(window.label()).reserve() else {
        return Ok(());
    };
    #[cfg(debug_assertions)]
    let ticket = {
        let mut ticket = ticket;
        ticket.probe = super::trace::probe(window, _origin);
        ticket
    };
    let target = window.clone();
    window
        .run_on_main_thread(move || {
            let state = target.state::<Masks>();
            let latest = state.read(target.label());
            if !ticket.current(&latest) {
                return;
            }
            let point = (|| {
                let origin = target.inner_position().ok()?;
                let size = target.inner_size().ok()?;
                let scale = target.scale_factor().ok()?;
                let cursor = target.cursor_position().ok()?;
                super::local_pointer(cursor, origin, size, scale, scale)
            })();
            state.route(
                target.label(),
                ticket,
                point,
                || mouse_buttons_down(|button| unsafe { GetAsyncKeyState(button) }),
                |hole| target.set_ignore_cursor_events(hole).is_ok(),
            );
        })
        .map_err(|_| "无法复核精灵热区".to_string())
}

#[cfg(test)]
mod tests {
    use super::super::{local_pointer, Rows};
    use super::*;
    use tauri::{PhysicalPosition as Point, PhysicalSize as Size};

    const PET: &str = "fairy-view-1";

    fn display() -> Rows {
        let mut rows = vec![vec![]; 160];
        rows[40..132].fill(vec![40, 90, 98, 136]);
        rows
    }

    fn sample(masks: &Masks, p: Option<(f64, f64)>, writes: &mut Vec<bool>) {
        let ticket = masks.read(PET).reserve().unwrap();
        masks.route(
            PET,
            ticket,
            p,
            || false,
            |hole| {
                writes.push(hole);
                true
            },
        );
    }

    #[test]
    fn both_strip_columns_change_route_before_the_periodic_sample_and_keep_solid_pixels() {
        for scale in [1., 1.5] {
            let masks = Masks::default();
            let side = (160. * scale) as u32;
            let origin = Point::new(-2048, 1442);
            let point = |x: f64, y: f64| {
                local_pointer(
                    Point::new(
                        f64::from(origin.x) + x * scale,
                        f64::from(origin.y) + y * scale,
                    ),
                    origin,
                    Size::new(side, side),
                    scale,
                    scale,
                )
            };
            let solid = point(64., 64.);
            assert_eq!(solid, Some((64., 64.)));
            let mut writes = vec![];
            for x in [42., 118.] {
                // First frame after opening; no previous window state survives.
                masks.update(PET, |m| m.rows = Arc::new(display()));
                sample(&masks, point(-10., 12.), &mut writes);
                let column = point(x, 12.);
                sample(&masks, column, &mut writes);
                sample(&masks, column, &mut writes);
                sample(&masks, solid, &mut writes);
                sample(&masks, column, &mut writes);
                sample(&masks, solid, &mut writes);
                sample(&masks, point(92., 64.), &mut writes);
                sample(&masks, point(160., 64.), &mut writes);
                assert_eq!(writes, [false, true, false, true, false, true, false]);
                masks.remove(PET);
                writes.clear();
            }
        }
    }

    #[test]
    fn traces_only_current_samples_and_never_treats_a_held_button_as_an_apply() {
        let masks = Masks::default();
        masks.update(PET, |m| m.rows = Arc::new(display()));
        let (probe, events) = super::super::trace::Probe::capture("web");
        let ticket = || {
            let mut ticket = masks.read(PET).reserve().unwrap();
            ticket.probe = probe.clone();
            ticket
        };
        let old = ticket();
        masks.remove(PET);
        masks.update(PET, |m| m.rows = Arc::new(display()));
        masks.route(PET, old, None, || panic!(), |_| panic!());
        assert!(events().is_empty());

        let first = ticket();
        masks.update(PET, |m| m.rows = Arc::new(display()));
        masks.route(PET, first, Some((91., 55.)), || true, |_| panic!());
        masks.route(PET, ticket(), None, || false, |_| false);
        masks.route(
            PET,
            ticket(),
            Some((42., 55.)),
            || false,
            |hole| {
                assert!(!hole);
                masks.update(PET, |m| m.rows = Arc::new(display()));
                true
            },
        );
        assert_eq!(masks.read(PET).route.applied, None);
        masks.route(PET, ticket(), Some((42., 55.)), || false, |_| true);
        masks.route(PET, ticket(), Some((42., 165.)), || panic!(), |_| panic!());
        let queued = ticket();
        masks.update(PET, |m| m.interacting = true);
        masks.route(PET, queued, None, || panic!(), |_| panic!());
        assert_eq!(
            events(),
            [
                ("route-sample", 2, "hole"),
                ("route-held", 2, "hole"),
                ("route-sample", 2, "unknown"),
                ("pass-error", 2, "unknown"),
                ("route-sample", 2, "solid"),
                ("pass-off", 2, "solid"),
                ("route-stale", 2, "solid"),
                ("route-sample", 3, "solid"),
                ("pass-off", 3, "solid"),
                ("route-sample", 3, "unknown"),
                ("route-stale", 4, "unknown"),
            ]
        );
    }

    #[test]
    fn held_button_keeps_both_routes_until_a_fresh_sample_after_release() {
        let solid = Some((89., 55.));
        let hole = Some((91., 55.));
        for (down, moved, first) in [(solid, hole, false), (hole, solid, true)] {
            let masks = Masks::default();
            masks.update(PET, |m| m.rows = Arc::new(display()));
            let mut writes = vec![];
            sample(&masks, down, &mut writes);
            // A hover check can be queued before press and run after it.
            // Two CSS pixels cross the gap without starting a drag.
            for _ in 0..3 {
                let queued = masks.read(PET).reserve().unwrap();
                masks.route(
                    PET,
                    queued,
                    moved,
                    || true,
                    |hole| {
                        writes.push(hole);
                        true
                    },
                );
            }
            assert_eq!(writes, [first]);
            assert_eq!(masks.read(PET).route.applied, Some(first));
            sample(&masks, moved, &mut writes);
            assert_eq!(writes, [first, !first]);
        }
    }

    #[test]
    fn held_pose_change_and_window_exit_never_queue_a_late_switch() {
        let masks = Masks::default();
        masks.update(PET, |m| m.rows = Arc::new(display()));
        let mut writes = vec![];
        let solid = Some((50., 64.));
        let strip = Some((50., 12.));
        sample(&masks, solid, &mut writes);

        // The pointer stays still, but the current pose clears its pixels.
        let ticket = masks.read(PET).reserve().unwrap();
        masks.update(PET, |m| m.rows = Arc::new(vec![vec![]; 160]));
        masks.route(
            PET,
            ticket,
            solid,
            || true,
            |_| panic!("switched mid-press"),
        );
        masks.update(PET, |m| m.rows = Arc::new(display()));
        let ticket = masks.read(PET).reserve().unwrap();
        masks.route(
            PET,
            ticket,
            solid,
            || panic!("unchanged route"),
            |_| unreachable!(),
        );
        assert_eq!(masks.read(PET).route.applied, Some(false));

        // A fresh move to the strip must still take effect immediately.
        sample(&masks, strip, &mut writes);
        let ticket = masks.read(PET).reserve().unwrap();
        masks.route(
            PET,
            ticket,
            None,
            || true,
            |_| panic!("stole lower window input"),
        );
        sample(&masks, strip, &mut writes);
        assert_eq!(writes, [false, true]);
        sample(&masks, None, &mut writes);
        assert_eq!(writes, [false, true, false]);
    }

    #[cfg(windows)]
    #[test]
    fn only_live_mouse_button_bits_delay_routing_until_the_last_release() {
        // Windows virtual keys for left, right, middle and both X buttons.
        let mut queried = vec![];
        assert!(!mouse_buttons_down(|key| {
            queried.push(key);
            1 // recently pressed but already released
        }));
        assert_eq!(queried, [1, 2, 4, 5, 6]);
        for key in queried {
            assert!(mouse_buttons_down(|k| if k == key { i16::MIN } else { 0 }));
        }
        let mut held = vec![1, 6];
        let pressed =
            |buttons: &[i32]| mouse_buttons_down(|k| if buttons.contains(&k) { -1 } else { 0 });
        assert!(pressed(&held));
        held.pop();
        assert!(pressed(&held));
        held.clear();
        assert!(!pressed(&held));
    }

    #[test]
    fn dispatch_uses_latest_pose_and_never_writes_over_capture_or_forced_routing() {
        let masks = Masks::default();
        masks.update(PET, |m| m.rows = Arc::new(display()));
        let point = Some((60., 12.));
        let old = masks.read(PET).reserve().unwrap();
        assert!(masks.read(PET).reserve().is_none());
        masks.update(PET, |m| m.rows = Arc::new(vec![vec![0, 150]; 100]));
        masks.route(
            PET,
            old,
            point,
            || false,
            |through| {
                assert!(!through);
                true
            },
        );
        assert_eq!(masks.read(PET).route.applied, Some(false));
        for lock in 0..3 {
            masks.update(PET, |m| {
                m.rows = Arc::new(display());
                m.interacting = false;
                m.through = false;
            });
            let queued = masks.read(PET).reserve().unwrap();
            masks.update(PET, |m| match lock {
                0 => m.interacting = true,
                1 => m.through = true,
                _ => m.rows = Arc::default(),
            });
            assert!(masks.read(PET).reserve().is_none());
            masks.route(
                PET,
                queued,
                point,
                || panic!("inactive route"),
                |_| panic!("stale worker stole input"),
            );
            assert_eq!(masks.read(PET).route.applied, None);
        }
    }

    #[test]
    fn stale_windows_failed_dispatch_and_reentrant_updates_cannot_poison_the_cache() {
        let masks = Masks::default();
        masks.update(PET, |m| m.rows = Arc::new(display()));
        let old = masks.read(PET).reserve().unwrap();
        masks.remove(PET);
        masks.update(PET, |m| m.rows = Arc::new(display()));
        masks.route(
            PET,
            old,
            None,
            || panic!("closed window"),
            |_| panic!("retired window wrote to its replacement"),
        );
        drop(masks.read(PET).reserve().unwrap());
        let first = masks.read(PET).reserve().unwrap();
        masks.route(PET, first, None, || false, |_| false);
        assert_eq!(masks.read(PET).route.applied, None);
        let second = masks.read(PET).reserve().unwrap();
        masks.route(
            PET,
            second,
            None,
            || false,
            |_| {
                assert!(masks.0.try_lock().is_ok());
                assert!(masks.read(PET).reserve().is_none());
                masks.update(PET, |m| m.interacting = true);
                true
            },
        );
        assert_eq!(masks.read(PET).route.applied, None);
        masks.update(PET, |m| m.interacting = false);
        let mut writes = vec![];
        sample(&masks, Some((60., 12.)), &mut writes);
        assert_eq!(writes, [true]);
    }
}
