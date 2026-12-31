//! A quota strip has its own screen rectangle. It is neither a registered
//! character nor a source of account data or a mouse target.
use super::{path::Rect, Point};
use crate::desktop::surface::{floating, Area};
use std::{
    collections::HashMap,
    sync::{
        atomic::{AtomicU64, Ordering},
        Mutex,
    },
    time::{Instant, SystemTime, UNIX_EPOCH},
};
use tauri::{AppHandle, LogicalSize, Manager, WebviewUrl, WebviewWindow};

const WIDTH: f64 = 182.;
const HEIGHT: f64 = 34.;
static SERIAL: AtomicU64 = AtomicU64::new(1);

#[derive(Clone, Copy, Debug, PartialEq)]
pub(crate) struct Bar {
    serial: u64,
    strip: Rect,
    body: [f64; 4],
    scale: f64,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) enum Contact {
    Top,
    Bottom,
}

impl Bar {
    /// Report only the direction of the strip, never the window coordinates.
    /// Match the visible body used for crossings, including transparent padding.
    fn tap_side(&self, origin: Point) -> &'static str {
        let [left, _, width, _] = self.body;
        let center = f64::from(origin.x) + (left + width * 0.5) * self.scale;
        if self.strip.x + self.strip.w * 0.5 < center {
            "left"
        } else {
            "right"
        }
    }

    /// Both the previous and next positions are physical window origins.
    /// Only a vertical crossing with the centre well inside the bar counts.
    pub(super) fn crossing(&self, from: Rect, to: Rect, gentle: bool) -> Option<(Contact, f64)> {
        let [left, top, width, height] = self.body.map(|v| v * self.scale);
        let margin = (width * 0.25).max(6. * self.scale);
        let seat = (self.strip.y - top - height).round();
        let bump = (self.strip.y + self.strip.h - top).ceil();
        let (side, y) = if (from.y <= seat && to.y >= seat && to.y > from.y)
            || (gentle && (seat - from.y).abs() <= 20. * self.scale)
        {
            (Contact::Top, seat)
        } else if from.y >= bump && to.y <= bump && to.y < from.y {
            (Contact::Bottom, bump)
        } else {
            return None;
        };
        let t = if from.y == to.y {
            1.
        } else {
            ((y - from.y) / (to.y - from.y)).clamp(0., 1.)
        };
        let inside = |x: f64| {
            let center = x + left + width * 0.5;
            center >= self.strip.x + margin && center <= self.strip.x + self.strip.w - margin
        };
        (inside(from.x + (to.x - from.x) * t) && inside(to.x)).then_some((side, y))
    }
}

#[derive(Clone)]
struct Pin {
    revision: u64,
    label: String,
    screen: Area,
    bar: Bar,
    until: u64,
    created: Instant,
    seat: Option<Point>,
}

#[derive(Default)]
pub(crate) struct Pins {
    active: Mutex<HashMap<String, Pin>>,
    deferred: Mutex<HashMap<String, Point>>,
    // Do not rebuild a failed native surface every 210 ms.
    failed: Mutex<HashMap<String, u64>>,
}

fn now() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as u64
}

fn fresh(until: u64) -> bool {
    let t = now();
    until > t && until <= t + 300_000
}

#[tauri::command]
pub(crate) fn quota_strip_ready(window: WebviewWindow, until: u64) {
    // A strip may confirm only its own currently rendered summary. A late
    // event from another revision cannot grant contact to a new opening.
    let state = window.state::<Pins>();
    let mut active = state.active.lock().unwrap();
    if let Some(pin) = active.values_mut().find(|p| p.label == window.label()) {
        pin.until = if fresh(until) { until } else { 0 };
    }
}

fn place(window: &WebviewWindow, revision: u64, id: &str, body: [f64; 4]) -> Option<Pin> {
    let screen = Area::from(&window.current_monitor().ok()??);
    let scale = screen.scale;
    let w = (scale * WIDTH).round();
    let h = (scale * HEIGHT).round();
    let sw = f64::from(screen.size.width);
    let sh = f64::from(screen.size.height);
    let actor = window.outer_size().ok()?;
    if !screen.usable() || sw < w + 32. * scale || sh < h + f64::from(actor.height) + 48. * scale {
        return None;
    }
    let center = f64::from(window.outer_position().ok()?.x) + f64::from(actor.width) * 0.5;
    let left = f64::from(screen.origin.x);
    let strip = Rect {
        x: (center - w * 0.5)
            .clamp(left + 12. * scale, left + sw - w - 12. * scale)
            .round(),
        y: f64::from(screen.origin.y)
            + (sh * 0.66)
                .max(f64::from(actor.height) + 16. * scale)
                .round(),
        w,
        h,
    };
    if strip.y + h > f64::from(screen.origin.y) + sh {
        return None;
    }
    let serial = SERIAL.fetch_add(1, Ordering::Relaxed);
    let label = format!("quota-{}-{serial}", window.label());
    let panel = floating(
        window.app_handle(),
        &label,
        WebviewUrl::App(format!("index.html?quota={id}&revision={revision}").into()),
        "额度摘要",
        LogicalSize::new(WIDTH, HEIGHT),
        false,
    )
    .build()
    .ok()?;
    let point = strip.point();
    let placed = if cfg!(any(target_os = "macos", target_os = "linux")) {
        panel.set_position(point.to_logical::<f64>(scale))
    } else {
        panel.set_position(point)
    };
    // Ignore input at the OS level before the very first visible frame.
    if placed.is_err() || panel.set_ignore_cursor_events(true).is_err() {
        let _ = panel.destroy();
        return None;
    }
    Some(Pin {
        revision,
        label,
        screen,
        bar: Bar {
            serial,
            strip,
            body,
            scale,
        },
        until: 0,
        created: Instant::now(),
        seat: None,
    })
}

impl Pin {
    fn valid(&self, app: &AppHandle, owner: &str) -> bool {
        let Some(panel) = app.get_webview_window(&self.label) else {
            return false;
        };
        let Some(actor) = app.get_webview_window(owner) else {
            return false;
        };
        let matches = |w: &WebviewWindow| {
            w.current_monitor().ok().flatten().is_some_and(|m| {
                Area::from(&m) == self.screen && w.scale_factor().ok() == Some(self.bar.scale)
            })
        };
        matches(&actor)
            && matches(&panel)
            && panel.is_visible().unwrap_or(false)
            && panel.outer_position().ok() == Some(self.bar.strip.point())
            && panel.outer_size().is_ok_and(|s| {
                f64::from(s.width) == self.bar.strip.w && f64::from(s.height) == self.bar.strip.h
            })
    }
}

pub(crate) fn remove(app: &AppHandle, owner: &str) {
    let state = app.state::<Pins>();
    state.failed.lock().unwrap().remove(owner);
    let pin = state.active.lock().unwrap().remove(owner);
    if let Some(pin) = pin {
        // Also called from preference retirement while Life is locked.
        let handle = app.clone();
        let label = owner.to_owned();
        let _ = app.run_on_main_thread(move || {
            if let Some(w) = handle.get_webview_window(&pin.label) {
                let _ = w.hide();
                let _ = w.destroy();
            }
            if let (Some(seat), Some(w)) = (pin.seat, handle.get_webview_window(&label)) {
                if w.outer_position().ok() == Some(seat) {
                    if super::controlled(&w) {
                        handle
                            .state::<Pins>()
                            .deferred
                            .lock()
                            .unwrap()
                            .insert(label, seat);
                    } else {
                        super::home(&handle, &label);
                    }
                }
            }
        });
    }
}

// A menu can own the native control during revocation. Defer restoration
// until it closes, and never rewind a drag that moved the actor away.
pub(super) fn released(app: &AppHandle, owner: &str, point: Option<Point>) {
    let prior = app.state::<Pins>().deferred.lock().unwrap().remove(owner);
    if prior.is_some() && prior == point {
        super::home(app, owner);
    }
}

pub(crate) struct Position {
    pub state: &'static str,
    pub side: &'static str,
}

pub(crate) fn sync(
    window: &WebviewWindow,
    id: &str,
    revision: u64,
    body: Option<[f64; 4]>,
) -> Option<Position> {
    let app = window.app_handle();
    let owner = window.label();
    let state = app.state::<Pins>();
    let Some(body) = body else {
        remove(app, owner);
        return None;
    };
    if state.failed.lock().unwrap().get(owner) == Some(&revision) {
        return None;
    }
    let old = state.active.lock().unwrap().get(owner).cloned();
    if let Some(pin) = old {
        let expired = (pin.until != 0 || pin.created.elapsed().as_secs() >= 5) && !fresh(pin.until);
        if pin.revision != revision || expired || !pin.valid(app, owner) {
            remove(app, owner);
            if pin.revision == revision {
                state.failed.lock().unwrap().insert(owner.into(), revision);
            }
            return None;
        }
        let point = window.outer_position().ok()?;
        let mut active = state.active.lock().unwrap();
        let current = active.get_mut(owner)?;
        current.bar.body = body;
        if current.seat != Some(point) {
            current.seat = None;
        }
        return fresh(current.until).then_some(Position {
            state: if current.seat.is_some() {
                "seat"
            } else {
                "fixed"
            },
            side: current.bar.tap_side(point),
        });
    }
    if let Some(pin) = place(window, revision, id, body) {
        let label = pin.label.clone();
        state.active.lock().unwrap().insert(owner.into(), pin);
        if app
            .get_webview_window(&label)
            .is_some_and(|w| w.show().is_ok())
        {
            return None;
        }
        remove(app, owner);
    }
    state.failed.lock().unwrap().insert(owner.into(), revision);
    None
}

pub(crate) fn current(app: &AppHandle, owner: &str, revision: u64) -> Option<Bar> {
    let pin = app
        .state::<Pins>()
        .active
        .lock()
        .unwrap()
        .get(owner)?
        .clone();
    (pin.revision == revision && fresh(pin.until) && pin.valid(app, owner)).then_some(pin.bar)
}

pub(super) fn finish(app: &AppHandle, owner: &str, bar: Bar, point: Point) {
    let state = app.state::<Pins>();
    if let Some(pin) = state
        .active
        .lock()
        .unwrap()
        .get_mut(owner)
        .filter(|p| p.bar == bar)
    {
        pin.seat = Some(point);
    };
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::desktop::motion::{
        path::Stage,
        toss::{plan, Launch, Preset},
    };

    fn scene(scale: f64) -> (Stage, Rect, Bar) {
        let stage = Stage {
            work: Rect {
                x: -1800.,
                y: -50.,
                w: 900. * scale,
                h: 900. * scale,
            },
            obstacles: vec![],
            visit: None,
            scale,
        };
        let actor = Rect {
            x: stage.work.x + 200. * scale,
            y: 50.,
            w: 120. * scale,
            h: 140. * scale,
        };
        let bar = Bar {
            serial: 1,
            strip: Rect {
                x: actor.x - 30. * scale,
                y: actor.y + 300. * scale,
                w: WIDTH * scale,
                h: HEIGHT * scale,
            },
            scale,
            body: [20., 10., 80., 100.],
        };
        (stage, actor, bar)
    }
    fn toss(bar: Bar, y: f64) -> Launch {
        Launch {
            preset: Preset::Spring,
            velocity: [0., y],
            side_impact: Default::default(),
            silhouette: None,
            quota: Some(bar),
        }
    }

    #[test]
    fn tap_faces_the_strip_from_the_visible_center_on_either_monitor() {
        for scale in [1., 1.25, 1.5, 2.] {
            let (_, actor, mut bar) = scene(scale);
            for offset in [0., 3960.] {
                let pet = actor.at((offset, 0.));
                bar.strip.x = pet.x - 30. * scale;
                bar.body[0] = 20.;
                assert_eq!(bar.tap_side(pet.point()), "right");
                assert_eq!(bar.tap_side(pet.at((8. * scale, 0.)).point()), "left");
                // Same window position, but an asymmetric silhouette. A tie
                // consistently uses the right hand without exposing geometry.
                bar.body[0] = 21.;
                assert_eq!(bar.tap_side(pet.point()), "right");
                bar.body[0] = 22.;
                assert_eq!(bar.tap_side(pet.point()), "left");
            }
        }
    }

    #[test]
    fn quota_beats_a_tied_wall_but_cannot_reach_past_it() {
        use super::super::toss::SideImpact;
        let (mut stage, actor, bar) = scene(1.);
        stage.work.w = actor.x - stage.work.x + actor.w + 5.;
        let launch = Launch {
            velocity: [1000., 980.5],
            side_impact: SideImpact::Peek,
            ..toss(bar, 0.)
        };
        for distance in [4., 5., 6.] {
            let at = actor.at((0., 190. - distance));
            let flight = plan(&stage, at, launch).unwrap().flight.unwrap();
            assert_eq!(flight.seat, distance <= 5.);
            assert_eq!(flight.edge.is_some(), distance > 5.);
            assert_eq!(flight.ms, 10);
        }
    }

    #[test]
    fn landing_uses_visible_feet_and_one_independent_screen_position_across_dpi() {
        for scale in [1., 1.5, 2.] {
            let (stage, actor, bar) = scene(scale);
            for y in [0., 188.] {
                let at = actor.at((0., y * scale));
                let route = plan(&stage, at, toss(bar, 0.)).unwrap();
                let flight = route.flight.as_ref().unwrap();
                assert!(flight.seat && !flight.hard && flight.bump.is_none());
                assert_eq!(at.at(route.sample(1.)[0]).y + 110. * scale, bar.strip.y);
            }
            let side = actor.at((90. * scale, 0.));
            let route = plan(&stage, side, toss(bar, 0.)).unwrap();
            let f = route.flight.unwrap();
            assert!(!f.seat && f.bump.is_none());
        }
    }

    #[test]
    fn upward_contact_rebounds_once_and_ignores_the_same_bar_after_the_hit() {
        let (stage, actor, bar) = scene(1.);
        let below = actor.at((0., 420.));
        let route = plan(&stage, below, toss(bar, -1000.)).unwrap();
        let mut flight = route.flight.unwrap();
        let t = flight.bump.unwrap();
        assert!(!flight.seat);
        assert!(flight.impacts.contains(&t));
        assert!(flight.observe(t - 1));
        assert!(flight.observe(t));
        assert!(!flight.observe(t));
        assert!(flight.impacts.iter().any(|i| *i > t));
    }

    #[test]
    fn only_the_first_confirmed_underside_hit_signals_a_quota_bump() {
        let (stage, actor, bar) = scene(1.);
        for (start, speed, expected) in [(0., 0., 0), (420., -1000., 1), (420., 0., 0)] {
            let mut flight = plan(&stage, actor.at((0., start)), toss(bar, speed))
                .unwrap()
                .flight
                .unwrap();
            let mut latched = false;
            let mut bumps = 0;
            for ms in (0..flight.ms).step_by(16).chain([flight.ms]) {
                if !flight.observe(ms) {
                    continue;
                }
                // The webview consumes the rising edge, including when a
                // delayed sample crosses both the bar and a later rebound.
                let progress = serde_json::to_value(flight.progress).unwrap();
                let hit = progress["quota"].as_bool().unwrap();
                assert_eq!(hit, flight.bump.is_some_and(|at| ms >= at));
                if hit && !latched {
                    bumps += 1;
                }
                latched = hit;
            }
            assert_eq!(bumps, expected);
        }
    }

    #[test]
    fn missing_clearance_or_a_side_sweep_does_not_snap_the_actor_to_a_seat() {
        let (stage, actor, mut bar) = scene(1.);
        let right = actor.at((154., 180.));
        let left = actor.at((-120., 180.));
        assert!(bar.crossing(left, right, false).is_none());
        bar.strip.y = stage.work.y + 100.;
        let start = Rect {
            y: stage.work.y,
            ..actor
        };
        let f = plan(&stage, start, toss(bar, 0.)).unwrap().flight.unwrap();
        assert!(!f.seat);
        assert!(!fresh(0));
        assert!(!fresh(now() + 301_000));
        assert!(fresh(now() + 60_000));
    }
}
