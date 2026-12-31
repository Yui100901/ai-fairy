//! Only the releasing window can spend its measured gesture. The client
//! learns whether to try slow docking, never gets to set launch strength.
use super::{State, Track};
use serde::{Deserialize, Serialize};
use std::{
    sync::atomic::{AtomicU32, Ordering},
    time::{Duration, Instant},
};
use tauri::{Manager, WebviewWindow};

const VALID_FOR: Duration = Duration::from_secs(2);
static NEXT: AtomicU32 = AtomicU32::new(1);

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct Fact {
    pub schema: u8,
    pub revision: u64,
    pub velocity: [f64; 2],
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Grant {
    schema: u8,
    request_id: u32,
    revision: u64,
    fast: bool,
}

pub(super) struct Pending {
    revision: u64,
    velocity: [f64; 2],
    issued: Instant,
}

pub(super) fn throw_velocity(velocity: [f64; 2]) -> [f64; 2] {
    if velocity[0].hypot(velocity[1]) >= 650. {
        velocity
    } else {
        [0., 0.]
    }
}

impl Track {
    fn prepare(&mut self, revision: u64, velocity: [f64; 2], now: Instant) -> Option<Grant> {
        let speed = velocity[0].hypot(velocity[1]);
        if !speed.is_finite() || self.control.is_some() || self.running() {
            return None;
        }
        let velocity = throw_velocity(velocity);
        let fast = velocity != [0., 0.];
        let request_id = NEXT.fetch_add(1, Ordering::Relaxed);
        if request_id == 0 {
            return None;
        }
        self.release = request_id;
        self.pending = Some(Pending {
            revision,
            velocity,
            issued: now,
        });
        Some(Grant {
            schema: 1,
            request_id,
            revision,
            fast,
        })
    }

    fn consume(&mut self, request_id: u32, revision: u64, now: Instant) -> Option<[f64; 2]> {
        if self.control.is_some() || self.running() || self.release != request_id || request_id == 0
        {
            return None;
        }
        let release = self.pending.take()?;
        (release.revision == revision && now.saturating_duration_since(release.issued) <= VALID_FOR)
            .then_some(release.velocity)
    }

    pub(super) fn disarm(&mut self) {
        self.pending = None;
        self.release = 0;
    }
}

pub(in crate::desktop) fn current(view: &WebviewWindow, request_id: u32) -> bool {
    view.state::<State>()
        .0
        .lock()
        .unwrap()
        .get(view.label())
        .is_some_and(|track| track.release == request_id)
}

// Menu/recording controls do not provide grip evidence.
pub(in crate::desktop) fn confirmed(view: &WebviewWindow, revision: u64) -> bool {
    let state = view.state::<State>();
    let mut tracks = state.0.lock().unwrap();
    let Some(control) = tracks
        .get_mut(view.label())
        .and_then(|t| t.control.as_mut())
    else {
        return false;
    };
    control.grip = Some(revision);
    true
}

pub(in crate::desktop) fn gripped(view: &WebviewWindow, revision: u64) -> bool {
    view.state::<State>()
        .0
        .lock()
        .unwrap()
        .get(view.label())
        .and_then(|t| t.control.as_ref())
        .and_then(|c| c.grip)
        == Some(revision)
}

pub(in crate::desktop) fn prepare(
    view: &WebviewWindow,
    revision: u64,
    velocity: [f64; 2],
) -> Option<Grant> {
    view.state::<State>()
        .0
        .lock()
        .unwrap()
        .entry(view.label().to_owned())
        .or_default()
        .prepare(revision, velocity, Instant::now())
}

pub(in crate::desktop) fn consume(
    view: &WebviewWindow,
    request_id: u32,
    revision: u64,
) -> Option<[f64; 2]> {
    view.state::<State>()
        .0
        .lock()
        .unwrap()
        .get_mut(view.label())?
        .consume(request_id, revision, Instant::now())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn only_one_matching_fresh_release_can_use_the_original_direction() {
        let now = Instant::now();
        let mut track = Track::default();
        assert!(track.prepare(2, [f64::NAN, 0.], now).is_none());
        let gentle = track.prepare(2, [649., 0.], now).unwrap();
        assert!(!gentle.fast);
        assert_eq!(
            serde_json::to_value(&gentle).unwrap(),
            serde_json::json!({
                "schema":1,"requestId":gentle.request_id,"revision":2,"fast":false
            })
        );
        assert_eq!(track.consume(gentle.request_id, 2, now), Some([0., 0.]));
        assert_eq!(track.consume(gentle.request_id, 2, now), None);
        let quick = track.prepare(2, [-390., 520.], now).unwrap();
        assert!(quick.fast);
        assert!(Track::default().consume(quick.request_id, 2, now).is_none());
        assert_eq!(track.consume(quick.request_id, 2, now), Some([-390., 520.]));
        let stale = track.prepare(2, [990., 0.], now).unwrap();
        assert!(track.consume(stale.request_id, 3, now).is_none());
        let late = track.prepare(2, [0., 0.], now).unwrap();
        assert!(track
            .consume(late.request_id, 2, now + Duration::from_secs(3))
            .is_none());
        let old = track.prepare(2, [980., 0.], now).unwrap();
        let current = track.prepare(2, [0., 0.], now).unwrap();
        assert!(track.consume(old.request_id, 2, now).is_none());
        track.interact(true, super::super::Point::new(0, 0));
        track.interact(false, super::super::Point::new(0, 0));
        assert!(track.consume(current.request_id, 2, now).is_none());
    }
}
