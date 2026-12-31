//! A placement belongs to the user. Window moves from a performance, including
//! late compositor notifications and the final flush on exit, never replace it.
//! Registry labels identify one opening, not a profile reused after a recall.
use super::{layout, platform, Registry};
use crate::core::Profiles;
use std::{
    collections::HashMap,
    sync::{
        atomic::{AtomicU64, Ordering},
        Arc, Mutex,
    },
};
use tauri::{AppHandle, Manager, PhysicalPosition, WebviewWindow};

mod native;
mod path;
#[cfg(test)]
mod placement;
pub(crate) mod quota;
pub(super) mod relay;
pub(super) mod release;
pub(crate) mod terrain;
pub(super) use native::predict;
pub(super) mod toss;
pub(super) mod wall;
pub(super) use native::{clamp_release, start};
type Point = PhysicalPosition<i32>;

#[derive(Clone, Debug)]
pub(crate) enum Kind {
    Wander { visit: Option<String> },
    Flee { x: f64, y: f64 },
    Escape,
    Toss(toss::Launch),
    Perch(terrain::Perch),
    Relay(Box<relay::Proposal>),
    Retreat,
    Chase,
    Nuzzle,
    Fly,
    Lift { from: (f64, f64), to: (f64, f64) },
}

#[derive(Clone, Copy, Default, Debug, PartialEq, Eq)]
pub(crate) enum Outcome {
    #[default]
    Running,
    Completed,
    Cancelled,
}

/// Presentation only. Keep the actual window, trajectory, and position native.
#[derive(Clone, Copy, serde::Serialize)]
pub(crate) struct LedgeCue {
    pub(super) walk: bool,
    anchor: f64,
    climb: bool,
    side: Option<&'static str>,
}

impl LedgeCue {
    fn for_motion(kind: &Kind) -> Option<Self> {
        let Kind::Perch(p) = kind else {
            return None;
        };
        (p.jump || p.climb || p.walking()).then_some(Self {
            walk: p.walking(),
            // The rendered grip follows the upper quarter of the moving
            // body during a climb. Jumps and strides use the foot baseline.
            anchor: if p.climb { 0.25 } else { 1. },
            climb: p.climb,
            side: if p.point.0 < 0. {
                Some("left")
            } else if p.point.0 > 0. {
                Some("right")
            } else {
                None
            },
        })
    }
}

#[derive(Default)]
struct Ticket {
    outcome: Mutex<Outcome>,
    confirmed_ms: AtomicU64,
    changed: tokio::sync::Notify,
    ledge: Option<LedgeCue>,
}
impl Ticket {
    fn status(&self) -> Outcome {
        *self.outcome.lock().unwrap()
    }

    // A later user action supersedes even a finished native frame until
    // both participants have acknowledged their social segment.
    fn revoke(&self) {
        *self.outcome.lock().unwrap() = Outcome::Cancelled;
        self.changed.notify_one();
    }

    fn finish(&self, outcome: Outcome) {
        let mut state = self.outcome.lock().unwrap();
        if *state == Outcome::Running {
            *state = outcome;
            self.changed.notify_one();
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) enum Rejection {
    // Only a physically blocked route permits one fresh pre-flight check.
    Blocked,
    Revoked,
}

// Keep the identity of this run after its last frame. A later movement of
// the same window must never satisfy an older social completion receipt.
pub(super) struct Receipt {
    pub(super) flight: Option<toss::Flight>,
    ticket: Arc<Ticket>,
    labels: Vec<String>,
}

impl Receipt {
    fn inspect(&self, tracks: &HashMap<String, Track>) -> Outcome {
        if self.labels.iter().all(|label| {
            tracks
                .get(label)
                .is_some_and(|track| track.control.is_none() && track.owns(&self.ticket))
        }) {
            self.ticket.status()
        } else {
            Outcome::Cancelled
        }
    }

    pub fn status(&self, app: &AppHandle) -> Outcome {
        self.inspect(&app.state::<State>().0.lock().unwrap())
    }

    pub async fn changed(&self) {
        self.ticket.changed.notified().await;
    }

    pub fn confirmed_ms(&self) -> u64 {
        self.ticket.confirmed_ms.load(Ordering::Relaxed)
    }

    pub fn cancel(&self) {
        self.ticket.revoke();
    }
}

struct Control {
    start: Option<Point>,
    grip: Option<u64>,
}

#[derive(Debug, Eq, PartialEq)]
enum Home {
    Wait,
    Remember,
    Restore,
}

#[derive(Default)]
struct Track {
    // Keep this flag after animation end. Position callbacks have no source ID
    // and can arrive arbitrarily late. A real drag or explicit recall releases it.
    temporary: bool,
    release: u32,
    // The grant may be spent or revoked before the layout timer runs.
    // Keep protecting that exact origin until a real move supersedes it.
    released_at: Option<Point>,
    pending: Option<release::Pending>,
    wall: Option<wall::Rest>,
    control: Option<Control>,
    ticket: Option<Arc<Ticket>>,
    issued: Option<Point>,
    deferred: Option<native::Rollback>,
}

impl Track {
    fn owns(&self, ticket: &Arc<Ticket>) -> bool {
        self.ticket
            .as_ref()
            .is_some_and(|other| Arc::ptr_eq(other, ticket))
    }

    fn running(&self) -> bool {
        self.ticket
            .as_ref()
            .is_some_and(|r| r.status() == Outcome::Running)
    }

    fn interrupt(&mut self) {
        self.disarm();
        self.wall = None;
        self.deferred = None;
        if let Some(run) = self.ticket.take() {
            run.finish(Outcome::Cancelled);
        }
    }

    fn home(&mut self) -> Home {
        if self.control.is_some() {
            return Home::Wait;
        }
        if !self.temporary {
            return Home::Remember;
        }
        self.interrupt();
        Home::Restore
    }

    fn may_save(&mut self, point: Point) -> bool {
        let start = self.control.as_ref().and_then(|c| c.start);
        if start.is_some_and(|p| p != point) && Some(point) != self.issued {
            // Only a real move relinquishes ownership of the cancelled frame.
            self.interrupt();
            self.released_at = None;
            self.temporary = false;
            self.issued = None;
        }
        !self.temporary
    }

    fn may_remember(&mut self, point: Point, inside: bool) -> bool {
        self.may_save(point) && (inside || self.released_at != Some(point))
    }

    fn interact(&mut self, active: bool, point: Point) -> Option<native::Rollback> {
        if active {
            self.disarm();
            // Overlapping menu and drag requests must keep the first origin.
            self.control.get_or_insert(Control {
                start: Some(point),
                grip: None,
            });
            if let Some(ticket) = &self.ticket {
                ticket.revoke();
            }
            None
        } else {
            self.may_save(point);
            self.control = None;
            self.deferred.take()
        }
    }
}

#[derive(Default)]
pub(super) struct State(Mutex<HashMap<String, Track>>, Mutex<Vec<[f64; 4]>>);

pub(crate) fn outcome(app: &AppHandle, label: &str) -> Option<Outcome> {
    Some(
        app.state::<State>()
            .0
            .lock()
            .unwrap()
            .get(label)?
            .ticket
            .as_ref()?
            .status(),
    )
}

pub(super) fn ledge_cue(app: &AppHandle, label: &str) -> Option<LedgeCue> {
    let state = app.state::<State>();
    let tracks = state.0.lock().unwrap();
    let track = tracks.get(label)?;
    if !track.running() || track.control.is_some() {
        return None;
    }
    track.ticket.as_ref()?.ledge
}

pub(super) fn retire(app: &AppHandle, label: &str) {
    if let Some(track) = app.state::<State>().0.lock().unwrap().get_mut(label) {
        track.disarm();
        track.wall = None;
        if let Some(ticket) = &track.ticket {
            ticket.revoke();
        }
    }
}

pub(crate) fn cancel(app: &AppHandle, label: &str) {
    if let Some(ticket) = app
        .state::<State>()
        .0
        .lock()
        .unwrap()
        .get(label)
        .and_then(|t| t.ticket.as_ref())
    {
        ticket.revoke();
    }
}

fn valid_zones(areas: &[[f64; 4]]) -> bool {
    areas.len() <= 16
        && areas.iter().all(|area| {
            area.iter().all(|v| (0.0..=1_000_000.).contains(v)) && area[2] > 0. && area[3] > 0.
        })
}

/// Rectangles relative to the work area in logical pixels on each display.
/// Reject invalid updates without weakening existing restrictions.
pub(crate) fn set_exclusions(app: &AppHandle, areas: &[[f64; 4]]) -> bool {
    if !valid_zones(areas) {
        return false;
    }
    let state = app.state::<State>();
    let mut zones = state.1.lock().unwrap();
    if *zones != areas {
        for item in state.0.lock().unwrap().values() {
            if let Some(run) = &item.ticket {
                run.revoke()
            }
        }
        *zones = areas.to_vec();
    }
    true
}

pub(super) fn controlled(window: &WebviewWindow) -> bool {
    window
        .state::<State>()
        .0
        .lock()
        .unwrap()
        .get(window.label())
        .is_some_and(|track| track.control.is_some())
}

pub(super) fn drag_origin(window: &WebviewWindow) -> Option<Point> {
    window
        .state::<State>()
        .0
        .lock()
        .unwrap()
        .get(window.label())?
        .control
        .as_ref()?
        .start
}

pub(super) fn may_save(window: &WebviewWindow, point: Point, inside: bool) -> bool {
    window
        .state::<State>()
        .0
        .lock()
        .unwrap()
        .get_mut(window.label())
        .is_none_or(|track| track.may_remember(point, inside))
}

pub(super) fn interaction(window: &WebviewWindow, active: bool, releasing: bool) {
    let point = window.outer_position().ok();
    let state = window.state::<State>();
    let mut tracks = state.0.lock().unwrap();
    let track = tracks.entry(window.label().to_owned()).or_default();
    let moving = track.running();
    let moved = !active && track.control.as_ref().is_some_and(|c| c.start != point);
    let rollback = if let Some(point) = point {
        let rollback = track.interact(active, point);
        if releasing {
            track.released_at = Some(point);
        }
        rollback
    } else {
        // An unknown position cannot distinguish a drag from a menu.
        track.interrupt();
        track.control = active.then_some(Control {
            start: None,
            grip: None,
        });
        None
    };
    drop(tracks);
    // A stationary menu owns the input but can still change posture on
    // its support. A genuine drag must never resume the old contact.
    if moved || point.is_none() {
        terrain::clear(window.app_handle(), window.label());
    } else if active {
        terrain::suspend(window.app_handle(), window.label(), moving);
    }
    if let Some(rollback) = rollback {
        rollback.restore(window.app_handle(), window.label());
    }
    if !active {
        quota::released(window.app_handle(), window.label(), point);
    }
}

pub(super) fn forget(app: &AppHandle, label: &str) {
    quota::released(app, label, None);
    if let Some(mut track) = app.state::<State>().0.lock().unwrap().remove(label) {
        track.interrupt();
    }
    terrain::clear(app, label);
}

pub(crate) fn home(app: &AppHandle, label: &str) {
    terrain::clear(app, label);
    let registry = app.state::<Registry>();
    let Some(pet) = registry.owner(label).and_then(|id| registry.lookup(id)) else {
        return;
    };
    if pet.label != label || platform::compatible(app, label) {
        return;
    }
    let Some(view) = app.get_webview_window(label) else {
        return;
    };
    let state = app.state::<State>();
    let action = state
        .0
        .lock()
        .unwrap()
        .entry(label.to_owned())
        .or_default()
        .home();
    match action {
        Home::Wait => {}
        // Home may beat the debounced layout watcher. The last user
        // placement is already home and must win over the older profile.
        Home::Remember => layout::remember(&view, &pet),
        Home::Restore => {
            if let Some(saved) = app.state::<Profiles>().position(pet.id.as_str()) {
                layout::place(&view, &pet, Some(&saved));
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn receipt_requires_its_original_ticket_in_both_openings() {
        let old = Arc::new(Ticket::default());
        let mut tracks: HashMap<String, _> = ["a", "b"]
            .map(|label| {
                (
                    label.into(),
                    Track {
                        ticket: Some(old.clone()),
                        ..Track::default()
                    },
                )
            })
            .into();
        let receipt = Receipt {
            flight: None,
            ticket: old.clone(),
            labels: vec!["a".into(), "b".into()],
        };
        assert_eq!(receipt.inspect(&tracks), Outcome::Running);
        old.finish(Outcome::Completed);
        assert_eq!(receipt.inspect(&tracks), Outcome::Completed);
        let fresh = Arc::new(Ticket::default());
        tracks.get_mut("b").unwrap().ticket = Some(fresh.clone());
        fresh.finish(Outcome::Completed);
        assert_eq!(receipt.inspect(&tracks), Outcome::Cancelled);
        receipt.cancel();
        assert_eq!(fresh.status(), Outcome::Completed);
        tracks.remove("a");
        assert_eq!(receipt.inspect(&tracks), Outcome::Cancelled);
    }

    #[test]
    fn user_takeover_between_last_frame_and_receipt_is_permanent() {
        let ticket = Arc::new(Ticket::default());
        let mut tracks: HashMap<String, _> = ["a", "b"]
            .map(|label| {
                (
                    label.into(),
                    Track {
                        ticket: Some(ticket.clone()),
                        ..Track::default()
                    },
                )
            })
            .into();
        let receipt = Receipt {
            flight: None,
            ticket: ticket.clone(),
            labels: vec!["a".into(), "b".into()],
        };
        ticket.finish(Outcome::Completed);
        let point = Point::new(-100, 50);
        tracks.get_mut("b").unwrap().interact(true, point);
        assert_eq!(receipt.inspect(&tracks), Outcome::Cancelled);
        tracks.get_mut("b").unwrap().interact(false, point);
        ticket.finish(Outcome::Completed);
        assert_eq!(receipt.inspect(&tracks), Outcome::Cancelled);
    }

    #[test]
    fn shared_ticket_cannot_complete_after_one_member_takes_over() {
        let ticket = Arc::new(Ticket::default());
        let mut first = Track {
            ticket: Some(ticket.clone()),
            ..Track::default()
        };
        let second = Track {
            ticket: Some(ticket.clone()),
            ..Track::default()
        };
        assert!(second.running());
        first.interrupt();
        ticket.finish(Outcome::Completed);
        assert!(!second.running());
        assert_eq!(ticket.status(), Outcome::Cancelled);
        assert!(first.ticket.is_none());
    }

    #[test]
    fn zones_reject_malformed_or_unbounded_collections() {
        assert!(valid_zones(&[[0., 0., 80., 120.]]));
        assert!(!valid_zones(&[[0., 0., f64::NAN, 1.]]));
        assert!(!valid_zones(&[[0., 0., 1., 0.]]));
        assert!(!valid_zones(&[[0., 0., 1., 1.]; 17]));
    }

    #[test]
    fn idle_flush_menu_close_and_late_move_never_save_a_stage_point() {
        let mut track = Track::default();
        let home = Point::new(-680, 32);
        let stage = Point::new(-800, 57);
        assert!(track.may_save(home));
        track.temporary = true;
        assert!(!track.may_save(stage));
        track.interact(true, stage);
        track.interact(false, stage);
        assert!(!track.may_save(stage));
        assert!(!track.may_save(home));
        assert!(!track.may_save(stage));
        assert!(Track::default().may_save(home)); // a new opening
    }

    #[test]
    fn a_delayed_animation_frame_during_mouse_down_is_not_a_drag() {
        let before = Point::new(400, 35);
        let pending = Point::new(406, 35);
        let mut track = Track {
            temporary: true,
            issued: Some(pending),
            ..Track::default()
        };
        track.interact(true, before);
        assert!(!track.may_save(pending));
        track.interact(false, pending);
        assert!(!track.may_save(pending));
    }

    #[test]
    fn home_before_layout_debounce_respects_the_latest_drag() {
        let mut track = Track {
            temporary: true,
            ..Track::default()
        };
        let a = Point::new(250, 110);
        let b = Point::new(363, 235);
        track.interact(true, a);
        assert_eq!(track.home(), Home::Wait);
        track.interact(false, a);
        assert_eq!(track.home(), Home::Restore);
        track.interact(true, a);
        track.interact(false, b);
        assert_eq!(track.home(), Home::Remember);
        assert!(track.may_save(b));
    }

    #[test]
    fn manual_position_wins_after_an_ordinary_drag_or_midair_regrab() {
        let end = Point::new(815, 160);
        for midair in [false, true] {
            for intermediate in [0, 10] {
                let old = Arc::new(Ticket::default());
                let mut track = Track {
                    temporary: midair,
                    issued: midair.then_some(Point::new(578, 129)),
                    ticket: midair.then(|| old.clone()),
                    ..Track::default()
                };
                track.interact(true, Point::new(578, 129));
                for i in 1..=intermediate {
                    assert!(track.may_save(Point::new(578 + i, 129)));
                }
                track.interact(false, end);
                old.finish(Outcome::Completed);
                if midair {
                    assert_eq!(old.status(), Outcome::Cancelled);
                }
                // Immediate recall, settled debounce and subsequent exit flush.
                for _ in 0..3 {
                    assert!(track.may_save(end));
                    assert_eq!(track.home(), Home::Remember);
                }
            }
        }
    }

    #[test]
    fn manual_takeover_wins_even_on_exit_before_pointer_release() {
        let a = Point::new(400, 100);
        let b = Point::new(483, 221);
        for release in [false, true] {
            let mut track = Track {
                temporary: true,
                ..Track::default()
            };
            track.interact(true, a);
            track.interact(true, b);
            if release {
                track.interact(false, b);
            }
            assert!(track.may_save(b));
        }
    }
}
