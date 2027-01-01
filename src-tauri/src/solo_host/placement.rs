//! A ticket lets the same interactive window, including X11 captured drags,
//! verify one final placement, never nominate a screen position or a peer.
use super::*;
use drag::{correction, geometry, Geometry, Release};
use serde::Deserialize;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};
use tauri::PhysicalPosition;

type Point = PhysicalPosition<i32>;

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Check {
    schema: u8,
    ticket: u32,
    sample: Option<Release>,
}

struct Start {
    point: Point,
    view: Option<Geometry>,
    at: Instant,
}

#[derive(Default)]
pub(super) struct Tracker {
    active: bool,
    generation: u32,
    start: Option<Start>,
}

impl Tracker {
    pub(super) fn interact(&mut self, active: bool) {
        self.active = active;
        if !active {
            self.generation = self.generation.wrapping_add(1);
            self.start = None;
        }
    }

    fn begin(&mut self, start: Start) -> Result<u32> {
        if !self.active {
            return Err(DENIED);
        }
        self.generation = self.generation.wrapping_add(1).max(1);
        self.start = Some(start);
        Ok(self.generation)
    }

    fn current(&self, ticket: u32) -> bool {
        self.active && ticket != 0 && self.generation == ticket
    }

    fn tracking(&self, ticket: u32) -> bool {
        self.current(ticket)
            && self
                .start
                .as_ref()
                .is_some_and(|s| s.at.elapsed() <= Duration::from_secs(30))
    }

    fn take(&mut self, ticket: u32) -> Option<Start> {
        if !self.current(ticket) {
            return None;
        }
        self.start
            .take()
            .filter(|s| s.at.elapsed() <= Duration::from_secs(30))
    }
}

fn available(session: &Session, tracking: bool) -> bool {
    session.shown
        && !session.prefs().through
        && if session.compatible {
            // In compatibility mode there is only one ordinary window to move.
            tracking
        } else {
            session.copies.extra == 0
        }
}

fn visible(window: &WebviewWindow) -> bool {
    window.is_visible().unwrap_or(false) && !window.is_minimized().unwrap_or(true)
}

#[tauri::command]
pub(super) fn solo_drag(window: WebviewWindow, schema: u8) -> Result<Option<u32>> {
    owner(&window)?.require(Role::Pet)?;
    if schema != 1 {
        return Err(DENIED);
    }
    let tracking = window.state::<platform::Platform>().track_drag();
    if !tracking && (!cfg!(windows) || platform::compatible(window.app_handle(), MAIN)) {
        window.start_dragging().map_err(|_| WINDOW_ERROR)?;
        return Ok(None);
    }
    if !visible(&window) || !window.state::<platform::Platform>().can_position {
        return Err(DENIED);
    }
    let host = window.state::<Host>();
    let start = Start {
        point: window.outer_position().map_err(|_| WINDOW_ERROR)?,
        view: if tracking {
            None
        } else {
            geometry(&window, false)
        },
        at: Instant::now(),
    };
    let ticket = {
        let mut session = host.session();
        if !available(&session, tracking) {
            return Err(DENIED);
        }
        session.drag.begin(start)?
    };
    if tracking {
        return Ok(Some(ticket));
    }
    // Do not hold the session mutex over a native modal move loop.
    #[cfg(all(windows, debug_assertions))]
    super::input::trace::record(&window, "drag");
    if window.start_dragging().is_err() {
        let _ = host.session().drag.take(ticket);
        return Err(WINDOW_ERROR);
    }
    Ok(Some(ticket))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct DragMotion {
    schema: u8,
    ticket: u32,
    anchor: [f64; 2],
}

#[tauri::command]
pub(super) fn solo_track_drag(window: WebviewWindow, request: DragMotion) -> Result {
    owner(&window)?.require(Role::Pet)?;
    if request.schema != 1
        || !window.state::<platform::Platform>().track_drag()
        || !visible(&window)
    {
        return Err(DENIED);
    }
    let host = window.state::<Host>();
    {
        let session = host.session();
        if !available(&session, true) || !session.drag.tracking(request.ticket) {
            return Err(DENIED);
        }
    }
    drag::track(&window, request.anchor)
}

impl Start {
    fn settle(
        &self,
        sample: Option<&Release>,
        read: impl Fn() -> Result<Point>,
        observe: impl FnOnce() -> Option<(Geometry, u64)>,
        place: impl FnOnce(Point) -> Result,
    ) -> Result<Option<Point>> {
        let mut actual = read()?;
        if actual != self.point {
            return Ok(Some(actual));
        }
        let (Some(sample), Some(start)) = (sample, &self.view) else {
            return Ok(None);
        };
        // An OS move can win while native geometry is being sampled.
        // Always read back after that sample, even if the monitor changed.
        let observation = observe();
        actual = read()?;
        if actual != self.point {
            return Ok(Some(actual));
        }
        let Some((view, now)) = observation else {
            return Ok(None);
        };
        if view.screen == start.screen
            && view.scale == start.scale
            && view.size == start.size
            && view.origin == start.origin
        {
            if let Some(point) = correction(self.point, actual, &view, sample, now) {
                place(point)?;
                actual = read()?;
            }
        }
        Ok((actual != self.point).then_some(actual))
    }
}

#[tauri::command]
pub(super) async fn solo_confirm_drag(window: WebviewWindow, request: Check) -> Result<bool> {
    let host = window.try_state::<Host>().ok_or(DENIED)?;
    let _guard = host.changes.lock().await;
    owner(&window)?.require(Role::Pet)?;
    let tracking = window.state::<platform::Platform>().track_drag();
    if request.schema != 1
        || (!tracking && (!cfg!(windows) || platform::compatible(window.app_handle(), MAIN)))
    {
        return Err(DENIED);
    }
    let Some(start) = host.session().drag.take(request.ticket) else {
        return Ok(false);
    };
    let valid = || {
        if host.closing.load(Ordering::Acquire) || !visible(&window) {
            return false;
        }
        let session = host.session();
        available(&session, tracking) && session.drag.current(request.ticket)
    };
    if !valid() {
        return Ok(false);
    }
    let moved = start.settle(
        if tracking {
            None
        } else {
            request.sample.as_ref()
        },
        || window.outer_position().map_err(|_| WINDOW_ERROR),
        || {
            let view = geometry(&window, true)?;
            let now = SystemTime::now().duration_since(UNIX_EPOCH).ok()?;
            Some((view, now.as_millis() as u64))
        },
        |point| {
            let monitor = window
                .current_monitor()
                .ok()
                .flatten()
                .ok_or(WINDOW_ERROR)?;
            let area = surface::Area::from(&monitor);
            let size = window.outer_size().map_err(|_| WINDOW_ERROR)?;
            if !area.usable()
                || !area.intersects(size.to_logical(area.scale), point)
                || !valid()
                || window.outer_position().ok() != Some(start.point)
            {
                return Ok(());
            }
            window.set_position(point).map_err(|_| WINDOW_ERROR)
        },
    )?;
    let Some(point) = moved.filter(|_| !host.closing.load(Ordering::Acquire) && visible(&window))
    else {
        return Ok(false);
    };
    // Persist the measured physical point even if the user immediately
    // hides or exits before the ordinary 400 ms position sampler runs.
    let mut session = host.session();
    if !available(&session, tracking) || !session.drag.current(request.ticket) {
        return Ok(false);
    }
    session.moved([point.x, point.y]);
    Ok(true)
}

#[cfg(test)]
mod tests;
