//! A settled wall belongs to the current native opening. Piggyback shape
//! checks and proximity deltas on life_sample, never a per-pet timer.
use super::{Outcome, Receipt, State, Track};
use crate::desktop::edge;
use serde::{Deserialize, Serialize};
use std::time::{Duration, Instant};
use tauri::{Manager, WebviewWindow};

#[derive(Clone, Debug, PartialEq)]
pub(in crate::desktop) struct Placement {
    pub revision: u64,
    pub screen: String,
    pub origin: [f64; 2],
    pub size: [f64; 2],
    pub scale: f64,
}

#[derive(Clone)]
pub(super) struct Rest {
    id: u32,
    at: std::sync::Arc<Placement>,
    peek: Option<bool>,
    checked: Instant,
    near: bool,
}

#[derive(Clone, Copy, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(in crate::desktop) struct Watch {
    request_id: u32,
    near: bool,
}

#[derive(Serialize, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub(in crate::desktop) struct Update {
    request_id: u32,
    near: Option<bool>,
}

fn delta(watch: Option<Watch>, rest: Option<&Rest>) -> Option<Update> {
    let watch = watch?;
    let near = rest
        .filter(|r| r.id == watch.request_id && r.peek.is_some())
        .map(|r| r.near);
    (near != Some(watch.near)).then_some(Update {
        request_id: watch.request_id,
        near,
    })
}

impl Track {
    fn accept(&mut self, request_id: u32) -> bool {
        if request_id == 0 || request_id <= self.release || self.control.is_some() || self.running()
        {
            return false;
        }
        self.release = request_id;
        true
    }
}

pub(in crate::desktop) fn accept(view: &WebviewWindow, request_id: u32) -> bool {
    view.state::<State>()
        .0
        .lock()
        .unwrap()
        .entry(view.label().to_owned())
        .or_default()
        .accept(request_id)
}

pub(in crate::desktop) fn current(view: &WebviewWindow, request_id: u32) -> bool {
    view.state::<State>()
        .0
        .lock()
        .unwrap()
        .get(view.label())
        .is_some_and(|track| track.release == request_id)
}

pub(in crate::desktop) fn settle(
    view: &WebviewWindow,
    ticket: &Receipt,
    request_id: u32,
    at: Placement,
    peek: Option<bool>,
) -> bool {
    let state = view.state::<State>();
    let mut tracks = state.0.lock().unwrap();
    if ticket.inspect(&tracks) != Outcome::Completed {
        return false;
    }
    let Some(track) = tracks.get_mut(view.label()) else {
        return false;
    };
    if track.release != request_id {
        return false;
    }
    track.wall = Some(Rest {
        id: request_id,
        at: at.into(),
        peek,
        checked: Instant::now(),
        near: false,
    });
    true
}

pub(in crate::desktop) fn sample(
    view: &WebviewWindow,
    watch: Option<Watch>,
    matches: impl FnOnce(&Placement) -> bool,
    muted: bool,
) -> (bool, Option<Update>) {
    let state = view.state::<State>();
    let label = view.label();
    let Some(mut rest) = state
        .0
        .lock()
        .unwrap()
        .get(label)
        .and_then(|t| t.wall.clone())
    else {
        return (false, delta(watch, None));
    };
    // Do not hold Track while calling the compositor.
    let mut valid = matches(&rest.at);
    if let Some(right) = rest
        .peek
        .filter(|_| valid && watch.is_some_and(|w| w.request_id == rest.id))
    {
        if rest.checked.elapsed() >= Duration::from_secs(3) {
            valid = edge::still_exterior(view, right);
            rest.checked = Instant::now();
        }
        rest.near = valid && !muted && edge::near(view, right, rest.near);
    }
    let mut tracks = state.0.lock().unwrap();
    let track = tracks
        .get_mut(label)
        .filter(|t| t.wall.as_ref().is_some_and(|r| r.id == rest.id));
    if let Some(track) = track {
        track.wall = valid.then_some(rest);
        (valid, delta(watch, track.wall.as_ref()))
    } else {
        (false, delta(watch, None))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn release_cannot_replay_and_only_an_applied_move_forgets_the_rest() {
        let mut track = Track::default();
        assert!(!track.accept(0));
        assert!(track.accept(7));
        assert!(!track.accept(7));
        assert!(!track.accept(6));
        let at = Placement {
            revision: 2,
            screen: "left".into(),
            origin: [1., 2.],
            size: [40., 90.],
            scale: 1.,
        };
        let rest = Rest {
            id: 7,
            at: at.into(),
            peek: Some(false),
            checked: Instant::now(),
            near: false,
        };
        let watch = Watch {
            request_id: 7,
            near: false,
        };
        assert_eq!(delta(None, Some(&rest)), None);
        assert_eq!(delta(Some(watch), Some(&rest)), None);
        assert_eq!(delta(Some(watch), None).unwrap().near, None);
        assert_eq!(
            delta(
                Some(Watch {
                    request_id: 6,
                    ..watch
                }),
                Some(&rest)
            )
            .unwrap()
            .near,
            None
        );
        track.wall = Some(Rest { near: true, ..rest });
        assert_eq!(
            delta(Some(watch), track.wall.as_ref()).unwrap().near,
            Some(true)
        );
        let p = super::super::Point::new(1, 2);
        track.interact(true, p);
        track.interact(false, p);
        assert!(track.wall.is_some());
        track.interact(true, p);
        track.interact(false, super::super::Point::new(9, 2));
        assert!(track.wall.is_none());
    }
}
