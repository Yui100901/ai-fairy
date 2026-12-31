//! Each performance owns one native clock, including both windows of a lift.
//! Only one frame may be queued. A late frame must recheck its opening token.
use super::path::{Rect, Route, Stage};
use super::{
    layout, platform, Kind, Outcome, Profiles, Receipt, Registry, Rejection, State, Ticket, Track,
};
use crate::desktop::{
    life::travel::{Opening, Travel},
    members::Footprint,
    peer,
};
use std::{
    sync::Arc,
    time::{Duration, Instant},
};
use tauri::{AppHandle, Manager, WebviewWindow};

#[derive(Clone, Debug, PartialEq)]
struct Screen {
    key: String,
    work: Rect,
    scale: f64,
}

impl Screen {
    fn at(view: &WebviewWindow) -> Option<Self> {
        let m = view.current_monitor().ok()??;
        let scale = m.scale_factor();
        let work = m.work_area();
        if !scale.is_finite() || scale <= 0. || view.scale_factor().ok()? != scale {
            return None;
        }
        Some(Self {
            key: format!("{:?}:{:?}:{:?}", m.name(), work.position, work.size),
            work: Rect {
                x: work.position.x.into(),
                y: work.position.y.into(),
                w: work.size.width.into(),
                h: work.size.height.into(),
            },
            scale,
        })
    }

    fn place(&self, view: &WebviewWindow, area: Rect) -> bool {
        let point = area.point();
        if cfg!(any(target_os = "macos", target_os = "linux")) {
            view.set_position(point.to_logical::<f64>(self.scale))
                .is_ok()
        } else {
            view.set_position(point).is_ok()
        }
    }
}

fn bounds(view: &WebviewWindow) -> Option<Rect> {
    let p = view.outer_position().ok()?;
    let s = view.outer_size().ok()?;
    (s.width > 0 && s.height > 0).then_some(Rect {
        x: p.x.into(),
        y: p.y.into(),
        w: s.width.into(),
        h: s.height.into(),
    })
}

fn read(app: &AppHandle, label: &str, screen: &Screen) -> Option<(WebviewWindow, Rect)> {
    let id = app.state::<Registry>().owner(label)?;
    let view = app.get_webview_window(label)?;
    let profiles = app.state::<Profiles>();
    if platform::compatible(app, label)
        || !view.is_visible().ok()?
        || view.is_minimized().ok()?
        || !profiles.active_instance(id)
        || profiles.group_scales(id.as_str()).len() != 1
        || &Screen::at(&view)? != screen
    {
        return None;
    }
    let area = bounds(&view)?;
    Some((view, area))
}

fn bystanders(stage: &mut Stage, occupied: Vec<Footprint>, same_screen: bool, visit: bool) {
    for (i, (p, s)) in occupied.into_iter().enumerate() {
        // Visits target the original. Every member still blocks the sweep.
        stage.bystander(
            Rect {
                x: p.x.into(),
                y: p.y.into(),
                w: s.width.into(),
                h: s.height.into(),
            },
            same_screen,
            visit && i == 0,
        );
    }
}

fn stage(
    app: &AppHandle,
    screen: &Screen,
    labels: &[&str],
    visit: Option<&str>,
    zones: &[[f64; 4]],
) -> Option<Stage> {
    let work = screen.work;
    let scale = screen.scale;
    let mut stage = Stage {
        work,
        scale,
        visit: None,
        obstacles: zones
            .iter()
            .map(|[x, y, w, h]| Rect {
                x: work.x + x * scale,
                y: work.y + y * scale,
                w: w * scale,
                h: h * scale,
            })
            .collect(),
    };
    for pet in app.state::<Registry>().all() {
        if labels.contains(&pet.label.as_str()) {
            continue;
        }
        let view = app.get_webview_window(&pet.label)?;
        if !view.is_visible().ok()? || view.is_minimized().ok()? {
            continue;
        }
        let same_screen = &Screen::at(&view)? == screen;
        bystanders(
            &mut stage,
            peer(view, &pet).occupied()?,
            same_screen,
            visit == Some(pet.label.as_str()),
        );
    }
    Some(stage)
}

pub(super) fn perch_space(app: &AppHandle, label: &str) -> Option<(Stage, Rect)> {
    let screen = Screen::at(&app.get_webview_window(label)?)?;
    let zones = app.state::<State>().1.lock().unwrap().clone();
    let actor = read(app, label, &screen)?.1;
    Some((stage(app, &screen, &[label], None, &zones)?, actor))
}

impl Track {
    fn prepare_toss(&mut self, stage: &Stage, rect: Rect) -> Result<Rect, Rejection> {
        if self.control.is_some() || self.running() {
            return Err(Rejection::Revoked);
        }
        self.released_at = (!stage.work.contains(rect)).then_some(rect.point());
        stage.toss_start(rect).ok_or(Rejection::Blocked)
    }

    fn approve_reentry(
        &mut self,
        stage: &Stage,
        current: Rect,
        target: super::Point,
    ) -> Option<Rect> {
        let placement = stage.reentry(current)?;
        if self.control.is_some()
            || self.running()
            || self.released_at != Some(current.point())
            || placement.point() != target
        {
            return None;
        }
        // Recovery is not a new user placement or a completed throw.
        self.temporary = true;
        self.issued = Some(target);
        Some(placement)
    }
}

// Layout normally owns clamping. A rejected or interrupted toss may still
// be sitting at its release origin when the 350 ms debounce expires. Re-read
// the same obstacles and occupied windows as the native player before moving.
pub(in crate::desktop) fn clamp_release(
    view: &WebviewWindow,
    point: super::Point,
    target: super::Point,
) -> bool {
    let guarded = view
        .state::<State>()
        .0
        .lock()
        .unwrap()
        .get(view.label())
        .is_some_and(|track| track.released_at == Some(point));
    if !guarded {
        return false;
    }
    let window = view.clone();
    // Keep the final ownership check and the write on the same main-thread
    // turn. A regrab may intervene while the compositor is backed up.
    let _ = view.run_on_main_thread(move || {
        let _ = recover_release(&window, point, target);
    });
    true
}

fn recover_release(view: &WebviewWindow, point: super::Point, target: super::Point) -> Option<()> {
    let app = view.app_handle();
    let label = view.label();
    let state = app.state::<State>();
    let screen = Screen::at(view)?;
    let zones = state.1.lock().unwrap().clone();
    let stage = stage(app, &screen, &[label], None, &zones)?;
    let (_, current) = read(app, label, &screen)?;
    let placement = {
        let current_zones = state.1.lock().unwrap();
        if current.point() != point || *current_zones != zones {
            return None;
        }
        let mut tracks = state.0.lock().unwrap();
        tracks
            .get_mut(label)?
            .approve_reentry(&stage, current, target)?
    };
    screen.place(view, placement).then_some(())
}

pub(in crate::desktop) fn predict(
    app: &AppHandle,
    labels: [&str; 2],
    intent: super::relay::Intent,
) -> Option<super::relay::Proposal> {
    let screen = Screen::at(&app.get_webview_window(labels[0])?)?;
    let zones = app.state::<State>().1.lock().unwrap().clone();
    let stage = stage(app, &screen, &labels, None, &zones)?;
    let a = read(app, labels[0], &screen)?.1;
    let b = read(app, labels[1], &screen)?.1;
    super::relay::predict(&stage, [a, b], intent)
}

pub(in crate::desktop) fn start(app: &AppHandle, travel: Travel) -> Result<Receipt, Rejection> {
    let labels = travel.labels();
    if !(600..=10_000).contains(&travel.ms)
        || !(1..=2).contains(&labels.len())
        || labels.first() == labels.get(1)
    {
        return Err(Rejection::Revoked);
    }
    let mut run = Performance::prepare(app, travel)?;
    let receipt = Receipt {
        flight: run.route.flight.clone(),
        ticket: run.ticket.clone(),
        labels: run.labels.clone(),
    };
    let token = run.ticket.clone();
    let host = app.clone();
    tauri::async_runtime::spawn(async move {
        loop {
            let (tx, rx) = tokio::sync::oneshot::channel();
            let handle = host.clone();
            if host
                .run_on_main_thread(move || match run.tick(&handle) {
                    Some(true) => {
                        let _ = tx.send(run);
                    }
                    Some(false) => run.complete(&handle),
                    None => run.abort(&handle),
                })
                .is_err()
            {
                token.finish(Outcome::Cancelled);
                break;
            }
            let Ok(next) = rx.await else {
                token.finish(Outcome::Cancelled);
                break;
            };
            run = next;
            tokio::time::sleep(Duration::from_millis(33)).await;
        }
    });
    Ok(receipt)
}

const MAX_FRAME_GAP: Duration = Duration::from_millis(150);

fn first_frame(start: Instant, now: Instant) -> Option<Instant> {
    (now.saturating_duration_since(start) <= MAX_FRAME_GAP).then_some(start.min(now))
}

struct Performance {
    travel: Travel,
    ticket: Arc<Ticket>,
    labels: Vec<String>,
    screen: Screen,
    route: Route,
    actors: Vec<Rect>,
    correction: Option<Rect>,
    zones: Vec<[f64; 4]>,
    duration: Duration,
    start: Instant,
    last: Instant,
    sent: f64,
    retry: bool,
    missed: bool,
}

impl Performance {
    fn prepare(app: &AppHandle, travel: Travel) -> Result<Self, Rejection> {
        let denied = Rejection::Revoked;
        let labels = travel.labels();
        let kind = &travel.kind;
        let ms = travel.ms;
        let screen = Screen::at(&app.get_webview_window(labels[0]).ok_or(denied)?).ok_or(denied)?;
        if !travel.authorized(app, &screen.key, screen.scale, true) {
            return Err(denied);
        }
        let state = app.state::<State>();
        let zones = state.1.lock().unwrap().clone();
        let visit = if let Kind::Wander { visit } = kind {
            visit.as_deref()
        } else {
            None
        };
        let stage = stage(app, &screen, &labels, visit, &zones).ok_or(denied)?;
        {
            let tracks = state.0.lock().unwrap();
            if labels.iter().any(|&label| {
                tracks
                    .get(label)
                    .is_some_and(|t| t.control.is_some() || t.running())
            }) {
                return Err(denied);
            }
        }
        let mut actors = Vec::new();
        let mut home = (0., 0.);
        let mut correction = None;
        for (i, &label) in labels.iter().enumerate() {
            let (view, rect) = read(app, label, &screen).ok_or(denied)?;
            let registry = app.state::<Registry>();
            let id = registry.owner(label).ok_or(denied)?;
            let pet = registry.lookup(id).ok_or(denied)?;
            if pet.label != label {
                return Err(denied);
            }
            if matches!(kind, Kind::Toss(_)) && labels.len() == 1 {
                // Re-read the real origin here as well: a compositor may
                // finish its last drag after pointer release, and support
                // loss can trigger a drop without a pointer grant.
                let mut tracks = state.0.lock().unwrap();
                let track = tracks.get_mut(label).ok_or(denied)?;
                let start = track.prepare_toss(&stage, rect)?;
                if start != rect {
                    // A correction starts at the verified contact. Never
                    // save the out-of-bounds origin as a manual placement.
                    correction = Some(rect);
                    actors.push(start);
                    continue;
                }
            }
            // Flush a recent drag before arming suppression. This is a no-op
            // when the window is already at a temporary activity point.
            layout::remember(&view, &pet);
            let saved = app
                .state::<Profiles>()
                .position(id.as_str())
                .ok_or(denied)?;
            if i == 0 {
                home = (
                    screen.work.x + saved.x * screen.scale,
                    screen.work.y + saved.y * screen.scale,
                );
            }
            actors.push(rect);
        }
        if let Kind::Perch(p) = kind {
            if !p.live(app, labels[0], true) {
                return Err(Rejection::Blocked);
            }
        }
        let route = stage
            .plan(&actors, kind, home, getrandom::u32().unwrap_or(0) as u8)
            .ok_or(Rejection::Blocked)?;
        let ms = match kind {
            Kind::Perch(p) if !p.jump && !p.climb => p.duration_ms(),
            _ => route.flight.as_ref().map_or(ms, |flight| flight.ms),
        };
        let start = travel.start_time(app).ok_or(denied)?;
        let last = first_frame(start, Instant::now()).ok_or(denied)?;
        let ticket = Arc::new(Ticket {
            ledge: super::LedgeCue::for_motion(kind),
            ..Ticket::default()
        });
        {
            let current = state.1.lock().unwrap();
            let mut tracks = state.0.lock().unwrap();
            if *current != zones
                || labels.iter().any(|&label| {
                    app.state::<Registry>().owner(label).is_none()
                        || tracks
                            .get(label)
                            .is_some_and(|t| t.control.is_some() || t.running())
                })
            {
                return Err(denied);
            }
            for &label in &labels {
                let track = tracks.entry(label.to_owned()).or_default();
                track.pending = None;
                track.wall = None;
                track.temporary = true;
                track.issued = None;
                track.ticket = Some(ticket.clone());
            }
        }
        Ok(Self {
            ticket,
            labels: labels.iter().map(|s| (*s).to_owned()).collect(),
            travel,
            screen,
            route,
            actors,
            correction,
            zones,
            duration: Duration::from_millis(ms),
            start,
            last,
            sent: 0.,
            retry: false,
            missed: false,
        })
    }

    // Some(true) schedules one more frame, Some(false) confirms both endpoints,
    // None cancels. A stalled compositor cannot trigger a catch-up flight.
    fn tick(&mut self, app: &AppHandle) -> Option<bool> {
        let now = Instant::now();
        if self.ticket.status() != Outcome::Running
            || now.duration_since(self.last) > MAX_FRAME_GAP
            || !self
                .travel
                .authorized(app, &self.screen.key, self.screen.scale, false)
            || *app.state::<State>().1.lock().unwrap() != self.zones
        {
            return None;
        }
        self.last = now;
        let labels: Vec<_> = self.labels.iter().map(String::as_str).collect();
        let stage = stage(app, &self.screen, &labels, None, &self.zones)?;
        if let Kind::Toss(launch) = &self.travel.kind {
            if self
                .route
                .flight
                .as_ref()
                .is_some_and(|f| f.seat || f.bump.is_some())
            {
                let label = labels[0];
                let revision = self.travel.opening(label)?.revision;
                if super::quota::current(app, label, revision) != launch.quota {
                    return None;
                }
            }
        }
        // Place the verified contact first. Do not skip this corner when
        // a slow compositor would advance straight to a later flight leg.
        let correction = self.correction;
        let previous = self.route.sample(self.sent);
        let next = next_fraction(
            self.sent,
            now.saturating_duration_since(self.start).as_secs_f64() / self.duration.as_secs_f64(),
            self.route.lift,
        );
        // Even on a slow compositor, visit the exact side contact before
        // advancing to the reflected leg and publishing its impact cue.
        let next = self
            .route
            .flight
            .as_ref()
            .map_or(next, |f| f.step(self.sent, next));
        let next = if correction.is_some() { 0. } else { next };
        if next >= 1.
            && self
                .route
                .flight
                .as_ref()
                .and_then(|f| f.landing)
                .is_some_and(|p| !p.live())
        {
            self.missed = true;
            return None;
        }
        if let Kind::Perch(p) = &self.travel.kind {
            if !p.live(app, labels[0], next >= 1.) {
                self.missed = true;
                return None;
            }
        }
        let relay = if let Kind::Relay(proposal) = &self.travel.kind {
            Some(proposal)
        } else {
            None
        };
        let next = relay.map_or(next, |p| p.step(self.sent, next));
        let positions = self.route.sample(next);
        let mut first: Option<Rect> = None;
        let mut writes = Vec::new();
        let mut errors = [(0., 0.); 2];
        for (i, &label) in labels.iter().enumerate() {
            let (view, current) = read(app, label, &self.screen)?;
            let initial = self.actors[i];
            if initial.w != current.w || initial.h != current.h {
                return None;
            }
            let expected = initial.at(previous[i]);
            errors[i] = (current.x - expected.x, current.y - expected.y);
            let target = initial.at(positions[i]);
            if let Some(released) = correction {
                if current != released || stage.toss_start(current)? != target {
                    return None;
                }
                errors[i] = (0., 0.);
            } else if !stage.clear(current, target) {
                return None;
            }
            if relay.is_some_and(|p| !p.cue.response.attached()) {
                let sweep = current.sweep(target);
                if first.is_some_and(|r| r.intersects(sweep)) {
                    return None;
                }
                first = Some(sweep);
            }
            if target.point() != current.point() {
                writes.push((view, target));
            }
        }
        let [a, b] = errors;
        let drift = relay.is_some_and(|p| p.attached(self.sent))
            && (a.0 - b.0).hypot(a.1 - b.1) > 8. * self.screen.scale;
        if drift || !confirmed(errors, self.screen.scale, self.sent, self.route.lift) {
            if self.retry {
                return None;
            }
            self.retry = true;
            return Some(true);
        }
        self.retry = false;
        // Publish progress only after checking the previous placement. A late
        // frame or a failed native move must not advance the impact cue.
        if let Some(flight) = &self.route.flight {
            self.ticket.confirmed_ms.store(
                (self.sent * flight.ms as f64).round() as u64,
                std::sync::atomic::Ordering::Relaxed,
            );
            self.ticket.changed.notify_one();
        }
        if self.sent >= 1. {
            return Some(false);
        }
        for (view, rect) in writes {
            {
                let state = app.state::<State>();
                let mut tracks = state.0.lock().unwrap();
                let track = tracks.get_mut(view.label())?;
                if self.ticket.status() != Outcome::Running
                    || !track.owns(&self.ticket)
                    || track.control.is_some()
                {
                    return None;
                }
                track.issued = Some(rect.point());
            }
            if !self.screen.place(&view, rect) {
                return None;
            }
        }
        if self.correction.take().is_some() {
            self.start = now;
        }
        self.sent = next;
        Some(true)
    }

    fn complete(&self, app: &AppHandle) {
        if let Kind::Toss(launch) = &self.travel.kind {
            if let Some(bar) = launch
                .quota
                .filter(|_| self.route.flight.as_ref().is_some_and(|f| f.seat))
            {
                let point = self.actors[0].at(self.route.sample(1.)[0]).point();
                super::quota::finish(app, &self.labels[0], bar, point);
            }
        }
        if let (Kind::Toss(_), Some(landing)) = (
            &self.travel.kind,
            self.route.flight.as_ref().and_then(|f| f.landing),
        ) {
            let label = &self.labels[0];
            if let Some(opening) = self.travel.opening(label) {
                landing.finish(
                    &app.state::<super::terrain::Sessions>(),
                    label,
                    opening.revision,
                    &self.ticket,
                );
                return;
            }
        }
        self.ticket.finish(Outcome::Completed);
    }

    fn abort(&self, app: &AppHandle) {
        let running = self.ticket.status() == Outcome::Running;
        self.ticket.finish(Outcome::Cancelled);
        // A vanished destination cannot safely rewind to a vanished source.
        // Hand off once from the last confirmed frame unless already revoked.
        if matches!(self.travel.kind, Kind::Perch(_)) || self.missed {
            if running {
                let perch = match self.travel.kind {
                    Kind::Perch(p) => Some(p),
                    _ => None,
                };
                super::terrain::interrupted(app, &self.labels[0], perch, self.missed);
            }
            return;
        }
        for (label, &target) in self.labels.iter().zip(&self.actors) {
            let Some(opening) = self.travel.opening(label) else {
                continue;
            };
            Rollback {
                opening,
                ticket: self.ticket.clone(),
                screen: self.screen.clone(),
                target,
                partner: self.labels.iter().find(|other| *other != label).cloned(),
            }
            .restore(app, label);
        }
    }
}

/// An interrupted menu or recording owns the window until release. A genuine
/// drag, explicit home, or newer performance invalidates the rollback ticket.
pub(super) struct Rollback {
    opening: Opening,
    ticket: Arc<Ticket>,
    screen: Screen,
    target: Rect,
    partner: Option<String>,
}

impl Rollback {
    fn owns(&self, track: &Track) -> bool {
        track.owns(&self.ticket)
    }

    fn original_partner(&self, track: &Track) -> bool {
        track.control.is_none() && self.owns(track)
    }

    fn ready(self, track: &mut Track) -> Option<Self> {
        if !self.owns(track) {
            return None;
        }
        if track.control.is_some() {
            track.deferred = Some(self);
            return None;
        }
        Some(self)
    }

    fn safe(&self, current: Rect, stage: &Stage) -> bool {
        current.w == self.target.w
            && current.h == self.target.h
            && stage.clear(current, self.target)
    }

    pub(super) fn restore(self, app: &AppHandle, label: &str) {
        // A deferred menu release can arrive after a recall or wardrobe change.
        if !self.opening.current(app, label) {
            return;
        }
        let state = app.state::<State>();
        let Some(rollback) = state
            .0
            .lock()
            .unwrap()
            .get_mut(label)
            .and_then(|track| self.ready(track))
        else {
            return;
        };
        // A lift may overlap its original partner, but never ignore a window
        // that has since been moved by its user or claimed by another run.
        let mut labels = vec![label];
        if let Some(other) = &rollback.partner {
            if state
                .0
                .lock()
                .unwrap()
                .get(other)
                .is_some_and(|track| rollback.original_partner(track))
            {
                labels.push(other);
            }
        }
        let zones = state.1.lock().unwrap().clone();
        let Some(stage) = stage(app, &rollback.screen, &labels, None, &zones) else {
            return;
        };
        let Some((view, current)) = read(app, label, &rollback.screen) else {
            return;
        };
        if !rollback.safe(current, &stage) || current == rollback.target {
            return;
        }
        let rollback = {
            let current_zones = state.1.lock().unwrap();
            let mut tracks = state.0.lock().unwrap();
            let Some(track) = tracks.get_mut(label) else {
                return;
            };
            if *current_zones != zones {
                return;
            }
            let Some(ready) = rollback.ready(track) else {
                return;
            };
            track.issued = Some(ready.target.point());
            ready
        };
        rollback.screen.place(&view, rollback.target);
    }
}

// During attachment the anchor error is relative. Two windows off by seven
// pixels in opposite directions must never be judged aligned.
fn confirmed(errors: [(f64, f64); 2], scale: f64, sent: f64, lift: bool) -> bool {
    let [a, b] = errors;
    let tolerance = if sent >= 1. { 1.5 } else { 8. };
    errors.iter().all(|(x, y)| x.hypot(*y) <= tolerance * scale)
        && (!lift || !(0.33..=0.79).contains(&sent) || (a.0 - b.0).hypot(a.1 - b.1) <= 8. * scale)
}

fn next_fraction(sent: f64, elapsed: f64, lift: bool) -> f64 {
    let target = elapsed.min(1.);
    if lift {
        for barrier in [0.33, 0.72] {
            if sent < barrier && target >= barrier {
                return barrier;
            }
        }
    }
    target
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rejected_toss_and_late_layout_checks_preserve_the_last_manual_home() {
        use super::super::toss::{Launch, Preset};
        let mut stage = Stage {
            work: Rect {
                x: -1500.,
                y: 30.,
                w: 1500.,
                h: 900.,
            },
            scale: 1.,
            obstacles: vec![],
            visit: None,
        };
        let released = Rect {
            x: -1504.,
            y: 450.,
            w: 180.,
            h: 190.,
        };
        let contact = released.at((4., 0.));
        let obstacle = Rect {
            x: -1321.,
            y: 470.,
            w: 1.,
            h: 20.,
        };
        let toss = Kind::Toss(Launch {
            velocity: [0., 0.],
            preset: Preset::Normal,
            side_impact: Default::default(),
            silhouette: None,
            quota: None,
        });
        let origin = released.point();
        let target = contact.point();
        let home = super::super::Point::new(-940, 225);
        let mut track = Track::default();
        track.interact(true, home);
        track.interact(false, origin);
        assert!(!released.intersects(obstacle));
        assert!(contact.intersects(obstacle));
        stage.bystander(obstacle, false, false);
        assert_eq!(
            track.prepare_toss(&stage, released),
            Err(Rejection::Blocked)
        );
        assert!(!track.may_remember(origin, false));
        // Both the debounce and periodic retries must revalidate occupancy,
        // even after an intervening menu disarmed the original grant.
        for _ in 0..2 {
            assert!(track.approve_reentry(&stage, released, target).is_none());
            assert!(!track.may_remember(origin, false));
            assert!(track.issued.is_none());
            track.interact(true, origin);
            track.interact(false, origin);
        }
        stage.obstacles.clear();
        let mut normal = Track::default();
        let start = normal.prepare_toss(&stage, released).unwrap();
        assert_eq!(start, contact);
        assert!(!normal.may_remember(origin, false));
        let route = stage.plan(&[start], &toss, (0., 0.), 0).unwrap();
        assert_eq!(contact.at(route.sample(0.)[0]), contact);
        assert_eq!(contact.at(route.sample(1.)[0]).y, 740.);
        assert!(track.approve_reentry(&stage, released, home).is_none());
        assert_eq!(
            track.approve_reentry(&stage, released, target),
            Some(contact)
        );
        assert!(!track.may_remember(target, true));
        assert!(track.ticket.is_none());
        // An actual regrab retires a queued correction for the old origin.
        track.interact(true, target);
        assert!(track.approve_reentry(&stage, released, target).is_none());
        track.interact(false, home);
        assert!(track.may_remember(home, true));
        assert!(track.approve_reentry(&stage, released, target).is_none());
    }

    #[test]
    fn a_drop_and_a_sweep_can_cross_a_group_gap_but_not_a_member() {
        use super::super::toss::{plan, Launch, Preset};
        let mut stage = Stage {
            work: Rect {
                x: 0.,
                y: 0.,
                w: 1920.,
                h: 1040.,
            },
            obstacles: vec![],
            scale: 1.,
            visit: None,
        };
        bystanders(
            &mut stage,
            crate::desktop::members::separated_members(1.),
            true,
            true,
        );
        let body = Rect {
            x: 850.,
            y: 300.,
            w: 176.,
            h: 200.,
        };
        let launch = Launch {
            velocity: [0., 0.],
            preset: Preset::Normal,
            side_impact: Default::default(),
            silhouette: None,
            quota: None,
        };
        let route = plan(&stage, body, launch).unwrap();
        assert_eq!(route.sample(1.)[0], (0., 540.));
        assert_eq!(stage.visit, Some(stage.obstacles[0]));
        assert!(stage.clear(body.at((-850., 0.)), body.at((894., 0.))));
        assert!(!stage.clear(body, body.at((-850., -300.))));
        assert!(!stage.clear(body, body.at((894., 540.))));
        assert!(plan(&stage, body.at((894., 0.)), launch).is_none());
    }

    fn interrupted() -> (Track, Rollback) {
        let ticket = Arc::new(Ticket::default());
        let track = Track {
            ticket: Some(ticket.clone()),
            temporary: true,
            ..Track::default()
        };
        let target = Rect {
            x: 100.,
            y: 50.,
            w: 100.,
            h: 140.,
        };
        let screen = Screen {
            key: "primary".into(),
            work: Rect {
                x: 0.,
                y: 0.,
                w: 800.,
                h: 600.,
            },
            scale: 1.,
        };
        (
            track,
            Rollback {
                opening: (&ai_fairy::social::Member::default()).into(),
                ticket,
                screen,
                target,
                partner: None,
            },
        )
    }

    #[test]
    fn planning_latency_and_future_epochs_do_not_shift_the_pair_clock() {
        let epoch = Instant::now();
        let after = |ms| epoch + Duration::from_millis(ms);
        assert_eq!(first_frame(epoch, after(80)), Some(epoch));
        assert_eq!(first_frame(epoch, after(150)), Some(epoch));
        assert_eq!(first_frame(epoch, after(151)), None);
        assert_eq!(first_frame(after(100), epoch), Some(epoch));
    }

    #[test]
    fn a_controlled_partner_cannot_be_ignored_during_return() {
        let (mut track, rollback) = interrupted();
        assert!(rollback.original_partner(&track));
        let point = rollback.target.point();
        track.interact(true, point);
        assert!(!rollback.original_partner(&track));
        track.interact(false, rollback.target.at((20., 0.)).point());
        assert!(!rollback.original_partner(&track));
        track.ticket = Some(Arc::new(Ticket::default()));
        assert!(!rollback.original_partner(&track));
    }

    #[test]
    fn menu_or_recording_defers_a_safe_return_until_release() {
        for early_release in [false, true] {
            let (mut track, rollback) = interrupted();
            let current = rollback.target.at((120., 0.));
            let point = current.point();
            track.interact(true, point);
            assert_eq!(rollback.ticket.status(), Outcome::Cancelled);
            let rollback = if early_release {
                assert!(track.interact(false, point).is_none());
                rollback
            } else {
                assert!(rollback.ready(&mut track).is_none());
                track.interact(false, point).unwrap()
            };
            let rollback = rollback.ready(&mut track).unwrap();
            let mut stage = Stage {
                work: rollback.screen.work,
                scale: 1.,
                obstacles: vec![],
                visit: None,
            };
            assert!(rollback.safe(current, &stage));
            stage.obstacles.push(rollback.target);
            assert!(!rollback.safe(current, &stage));
            assert!(!track.may_save(point));
        }
    }

    #[test]
    fn dragging_from_a_menu_invalidates_pending_and_late_returns() {
        for early_release in [false, true] {
            let (mut track, rollback) = interrupted();
            let start = rollback.target.at((120., 0.)).point();
            let end = rollback.target.at((135., 55.)).point();
            track.interact(true, start);
            track.interact(true, start);
            if early_release {
                assert!(track.interact(false, end).is_none());
                assert!(rollback.ready(&mut track).is_none());
            } else {
                assert!(rollback.ready(&mut track).is_none());
                assert!(track.interact(false, end).is_none());
            }
            assert!(track.deferred.is_none());
            assert!(track.may_save(end));
        }
    }

    #[test]
    fn slow_frames_cannot_skip_alignment_landing_or_endpoint_confirmation() {
        assert_eq!(next_fraction(0.28, 0.52, true), 0.33);
        assert_eq!(next_fraction(0.33, 0.52, true), 0.52);
        assert_eq!(next_fraction(0.65, 0.86, true), 0.72);
        assert_eq!(next_fraction(0.72, 0.86, true), 0.86);
        assert_eq!(next_fraction(0.28, 0.52, false), 0.52);
        assert!(!confirmed([(7., 0.), (-7., 0.)], 1., 0.33, true));
        assert!(confirmed([(7., 0.), (-7., 0.)], 2., 0.33, true));
        assert!(!confirmed([(2., 0.), (0., 0.)], 1., 1., false));
        assert!(confirmed([(1., 0.), (0., 0.)], 1., 1., false));
    }
}
