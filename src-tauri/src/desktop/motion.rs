//! A placement belongs to the user. Window moves from a performance, including
//! late compositor notifications and the final flush on exit, never replace it.
//! Registry labels identify one opening, not a profile reused after a recall.
use super::{layout, platform, Registry};
use crate::core::Profiles;
use std::{
    collections::HashMap,
    sync::{Arc, Mutex},
};
use tauri::{AppHandle, Manager, PhysicalPosition, WebviewWindow};

mod native;
mod path;
pub(crate) use native::start;
type Point = PhysicalPosition<i32>;

#[derive(Clone, Debug)]
pub(crate) enum Kind {
    Wander { visit: Option<String> },
    Flee { x: f64, y: f64 },
    Escape,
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

#[derive(Default)]
struct Ticket(Mutex<Outcome>);
impl Ticket {
    fn status(&self) -> Outcome {
        *self.0.lock().unwrap()
    }

    fn finish(&self, outcome: Outcome) {
        let mut state = self.0.lock().unwrap();
        if *state == Outcome::Running {
            *state = outcome;
        }
    }
}

#[derive(Default)]
struct Track {
    // Keep this flag after animation end. Position callbacks have no source ID
    // and can arrive arbitrarily late. A real drag or explicit recall releases it.
    temporary: bool,
    control: Option<Point>,
    ticket: Option<Arc<Ticket>>,
    issued: Option<Point>,
}

impl Track {
    fn running(&self) -> bool {
        self.ticket
            .as_ref()
            .is_some_and(|r| r.status() == Outcome::Running)
    }

    fn interrupt(&mut self) {
        if let Some(run) = self.ticket.take() {
            run.finish(Outcome::Cancelled);
        }
    }

    fn may_save(&mut self, point: Point) -> bool {
        if self.control.is_some_and(|start| start != point) && Some(point) != self.issued {
            self.temporary = false;
            self.issued = None;
        }
        !self.temporary
    }

    fn interact(&mut self, active: bool, point: Point) {
        if active {
            // Overlapping menu and drag requests must keep the first origin.
            self.control.get_or_insert(point);
        } else {
            self.may_save(point);
            self.control = None;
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

pub(crate) fn cancel(app: &AppHandle, label: &str) {
    if let Some(ticket) = app
        .state::<State>()
        .0
        .lock()
        .unwrap()
        .get(label)
        .and_then(|t| t.ticket.as_ref())
    {
        ticket.finish(Outcome::Cancelled);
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
                run.finish(Outcome::Cancelled)
            }
        }
        *zones = areas.to_vec();
    }
    true
}

pub(super) fn may_save(window: &WebviewWindow, point: Point) -> bool {
    window
        .state::<State>()
        .0
        .lock()
        .unwrap()
        .get_mut(window.label())
        .is_none_or(|track| track.may_save(point))
}

pub(super) fn interaction(window: &WebviewWindow, active: bool) {
    let point = window.outer_position().ok();
    let state = window.state::<State>();
    let mut tracks = state.0.lock().unwrap();
    let track = tracks.entry(window.label().to_owned()).or_default();
    if active {
        track.interrupt();
    }
    if let Some(point) = point {
        track.interact(active, point);
    } else if !active {
        track.control = None;
    }
}

pub(super) fn forget(app: &AppHandle, label: &str) {
    if let Some(mut track) = app.state::<State>().0.lock().unwrap().remove(label) {
        track.interrupt();
    }
}

pub(crate) fn home(app: &AppHandle, label: &str) {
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
    let Some(saved) = app.state::<Profiles>().position(pet.id.as_str()) else {
        return;
    };
    let state = app.state::<State>();
    {
        let mut tracks = state.0.lock().unwrap();
        let track = tracks.entry(label.to_owned()).or_default();
        if track.control.is_some() {
            return;
        }
        track.interrupt();
        track.temporary = true;
    }
    layout::place(&view, &pet, Some(&saved));
}

#[cfg(test)]
mod tests {
    use super::*;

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
