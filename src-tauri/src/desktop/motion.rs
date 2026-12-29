//! A placement belongs to the user. Window moves from a performance, including
//! late compositor notifications and the final flush on exit, never replace it.
//! Registry labels identify one opening, not a profile reused after a recall.
use super::{layout, platform, Registry};
use crate::core::Profiles;
use std::{collections::HashMap, sync::Mutex};
use tauri::{AppHandle, Manager, PhysicalPosition, WebviewWindow};

type Point = PhysicalPosition<i32>;

#[derive(Default)]
struct Track {
    // Keep this flag after animation end. Position callbacks have no source ID
    // and can arrive arbitrarily late. A real drag or explicit recall releases it.
    temporary: bool,
    control: Option<Point>,
}

impl Track {
    fn may_save(&mut self, point: Point) -> bool {
        if self.control.is_some_and(|start| start != point) {
            self.temporary = false;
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
pub(super) struct State(Mutex<HashMap<String, Track>>);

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
    if let Some(point) = point {
        track.interact(active, point);
    } else if !active {
        track.control = None;
    }
}

pub(super) fn forget(app: &AppHandle, label: &str) {
    app.state::<State>().0.lock().unwrap().remove(label);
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
        track.temporary = true;
    }
    layout::place(&view, &pet, Some(&saved));
}

#[cfg(test)]
mod tests {
    use super::*;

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
