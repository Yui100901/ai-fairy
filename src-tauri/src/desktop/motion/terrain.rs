//! Window identities, geometry and supporting surfaces never cross IPC.
use super::path::Rect;
use std::{
    collections::HashMap,
    sync::Mutex,
    time::{Duration, Instant},
};
use tauri::{AppHandle, Manager};

#[derive(Clone, Copy, Debug, PartialEq)]
struct Surface {
    id: (usize, u32, u32),
    rect: Rect,
    land: bool,
}

#[cfg(windows)]
fn windows() -> Option<Vec<Surface>> {
    use windows_sys::Win32::{
        Foundation::{HWND, LPARAM, RECT},
        UI::WindowsAndMessaging::*,
    };
    #[link(name = "dwmapi")]
    unsafe extern "system" {
        fn DwmGetWindowAttribute(
            window: HWND,
            attribute: u32,
            out: *mut std::ffi::c_void,
            bytes: u32,
        ) -> i32;
    }
    unsafe extern "system" fn visit(hwnd: HWND, data: LPARAM) -> i32 {
        // SAFETY: EnumWindows invokes visit synchronously. The only data the
        // callback writes belongs to this call. No title, class or text API.
        unsafe {
            let out = &mut *(data as *mut Vec<Surface>);
            if out.len() >= 192 {
                return 0;
            }
            if IsWindowVisible(hwnd) == 0 || IsIconic(hwnd) != 0 {
                return 1;
            }
            let mut pid = 0;
            let tid = GetWindowThreadProcessId(hwnd, &mut pid);
            if pid == std::process::id() {
                return 1;
            }
            let mut cloaked = 0u32;
            if tid == 0 || DwmGetWindowAttribute(hwnd, 14, (&raw mut cloaked).cast(), 4) < 0 {
                return 0;
            }
            if cloaked != 0 {
                return 1;
            }
            let mut r: RECT = std::mem::zeroed();
            if GetWindowRect(hwnd, &mut r) == 0 {
                return 0;
            }
            if r.right <= r.left || r.bottom <= r.top {
                return 1;
            }
            let style = GetWindowLongW(hwnd, GWL_EXSTYLE) as u32;
            let frame = GetWindowLongW(hwnd, GWL_STYLE) as u32;
            out.push(Surface {
                id: (hwnd as usize, pid, tid),
                rect: Rect {
                    x: r.left.into(),
                    y: r.top.into(),
                    w: f64::from(r.right) - f64::from(r.left),
                    h: f64::from(r.bottom) - f64::from(r.top),
                },
                land: style & (WS_EX_TOOLWINDOW | WS_EX_NOACTIVATE | WS_EX_TRANSPARENT) == 0
                    && frame & WS_CAPTION == WS_CAPTION,
            });
            1
        }
    }
    let mut out = Vec::new();
    // SAFETY: out remains live while the synchronous callback runs.
    (unsafe { EnumWindows(Some(visit), (&raw mut out) as LPARAM) } != 0).then_some(out)
}
#[cfg(not(windows))]
fn windows() -> Option<Vec<Surface>> {
    None
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Edge {
    Top,
    Bottom,
}

#[derive(Clone, Copy, Debug, PartialEq)]
struct Ledge {
    surface: Surface,
    edge: Edge,
}

impl Ledge {
    fn height(self) -> f64 {
        let r = self.surface.rect;
        match self.edge {
            Edge::Top => r.y,
            Edge::Bottom => r.y + r.h,
        }
    }

    fn supports(self, all: &[Surface], foot: Rect, work: Rect) -> bool {
        let Some(index) = all.iter().position(|s| s.id == self.surface.id) else {
            return false;
        };
        let current = Ledge {
            surface: all[index],
            ..self
        };
        (current.height() - foot.y - foot.h).abs() <= 1.
            && spans(all, index, self.edge, foot, work)
                .iter()
                .any(|(l, h)| *l <= foot.x && *h >= foot.x + foot.w)
    }
}

#[derive(Clone, Copy, Debug)]
pub(crate) struct Perch {
    ledge: Ledge,
    pub(super) point: (f64, f64),
    pub(crate) jump: bool,
    pub(crate) climb: bool,
    foot: Rect,
    work: Rect,
    generation: u64,
}

// Top to bottom in z order. Any covering window (even one that cannot
// support a pet) removes its span, including the space needed above it.
fn spans(all: &[Surface], index: usize, edge: Edge, body: Rect, work: Rect) -> Vec<(f64, f64)> {
    let Surface { rect: r, land, .. } = all[index];
    let y = Ledge {
        surface: all[index],
        edge,
    }
    .height();
    if !land
        || r.h < 32.
        || y - body.h < work.y
        || y >= work.y + work.h
        || (edge == Edge::Bottom && r.h < body.h)
    {
        return vec![];
    }
    let mut free = vec![(r.x.max(work.x), (r.x + r.w).min(work.x + work.w))];
    for cover in &all[..index] {
        let c = cover.rect;
        if c.y > y || c.y + c.h <= y - body.h {
            continue;
        }
        free = free
            .into_iter()
            .flat_map(|(l, h)| [(l, h.min(c.x)), (l.max(c.x + c.w), h)])
            .filter(|(l, h)| h - l >= body.w)
            .collect();
    }
    free.retain(|(l, h)| h - l >= body.w);
    free
}

// Enumerate only for a permitted throw. Cache the visible spans for the
// entire trajectory instead of querying the desktop on every physics step.
#[derive(Debug, Clone, Copy)]
pub(super) struct Landing {
    ledge: Ledge,
    foot: Rect,
    work: Rect,
}

impl Landing {
    pub(super) fn live(self) -> bool {
        let Some(all) = windows() else { return false };
        self.ledge.supports(&all, self.foot, self.work)
    }
}

pub(super) struct Supports {
    visible: Vec<(Ledge, f64, f64)>,
    body: Rect,
    work: Rect,
}

impl Supports {
    pub(super) fn read(local: [f64; 4], actor: Rect, work: Rect, scale: f64) -> Option<Self> {
        let [x, y, w, h] = local.map(|v| v * scale);
        let body = Rect {
            x: actor.x + x,
            y: actor.y + y,
            w,
            h,
        };
        Some(Self::new(&windows()?, body, work))
    }

    fn new(all: &[Surface], body: Rect, work: Rect) -> Self {
        let mut visible = Vec::new();
        for (i, &surface) in all.iter().enumerate() {
            for edge in [Edge::Top, Edge::Bottom] {
                let ledge = Ledge { surface, edge };
                for (l, h) in spans(all, i, edge, body, work) {
                    visible.push((ledge, l, h));
                }
            }
        }
        visible.sort_by(|a, b| a.0.height().total_cmp(&b.0.height()));
        Self {
            visible,
            body,
            work,
        }
    }

    pub(super) fn crossing(
        &self,
        from: (f64, f64),
        to: (f64, f64),
        gentle: f64,
    ) -> Option<((f64, f64), Landing)> {
        let base = self.body.y + self.body.h;
        let dy = to.1 - from.1;
        if dy <= 0. && gentle == 0. {
            return None;
        }
        for &(ledge, l, h) in &self.visible {
            let y = ledge.height() - base;
            if y < from.1 - gentle || y > to.1 + gentle {
                continue;
            }
            // Sweep through the edge, including steps that skip over it.
            let fraction = if dy > 0. {
                ((y - from.1) / dy).clamp(0., 1.)
            } else {
                0.
            };
            let x = (from.0 + fraction * (to.0 - from.0)).round();
            let offset = (x, y.round());
            let foot = self.body.at(offset);
            if foot.x >= l && foot.x + foot.w <= h {
                return Some((
                    offset,
                    Landing {
                        ledge,
                        foot,
                        work: self.work,
                    },
                ));
            }
        }
        None
    }
}

#[derive(Default)]
pub(crate) struct Sessions(Mutex<HashMap<String, Session>>);
#[derive(Default)]
struct Session {
    perch: Option<Perch>,
    last: Option<Instant>,
    checked: Option<Instant>,
    revision: u64,
    generation: u64,
    turns: u8,
    interrupted: bool,
    remeasure: bool,
    avoid: Option<(usize, Instant)>,
}
#[derive(Clone, Copy)]
pub(crate) struct Options {
    pub follow: bool,
    pub jump: bool,
    pub climb: bool,
    pub revision: u64,
}
pub(crate) enum Step {
    Idle,
    Lost,
    Move(Perch),
}

impl Session {
    fn hold(&mut self, revision: u64) {
        if self.revision != revision {
            *self = Self::default();
            return;
        }
        // The first idle sample must query current geometry, even for a
        // short cue. Do not count the pause towards a voluntary jump.
        self.last = None;
        self.checked = None;
        self.turns = 0;
    }

    fn landed(&mut self, contact: Landing, revision: u64) {
        *self = Self {
            revision,
            generation: self.generation,
            ..Self::default()
        };
        self.attach(
            contact.ledge,
            contact.foot,
            contact.work,
            (0., 0.),
            false,
            false,
        );
    }

    fn lose(&mut self) -> Step {
        self.avoid = None;
        self.turns = 0;
        if self.perch.take().is_some() {
            Step::Lost
        } else {
            Step::Idle
        }
    }
    fn interrupt(&mut self) {
        self.perch = None;
        self.last = None;
        self.interrupted = true;
        self.remeasure = false;
        self.turns = 0;
    }

    fn missed(&mut self, p: Perch, moved: bool) {
        if self
            .perch
            .is_none_or(|v| v.generation != p.generation || v.ledge != p.ledge)
        {
            return;
        }
        if moved && !p.jump && !p.climb {
            // A second resize during a short correction is common. Keep the
            // relative contact, then plan from the actual intermediate frame.
            self.remeasure = true;
        } else {
            self.interrupt();
        }
    }

    fn due(&mut self, now: Instant) -> Option<Step> {
        if self
            .last
            .is_some_and(|t| now.saturating_duration_since(t) < Duration::from_millis(500))
        {
            return Some(Step::Idle);
        }
        self.last = Some(now);
        std::mem::take(&mut self.interrupted).then_some(Step::Lost)
    }

    #[cfg(test)]
    fn choose(
        &mut self,
        all: &[Surface],
        body: Rect,
        work: Rect,
        scale: f64,
        prefs: Options,
    ) -> Step {
        self.choose_safe(all, body, work, scale, prefs, |_, _, _| true)
    }

    fn choose_safe(
        &mut self,
        all: &[Surface],
        body: Rect,
        work: Rect,
        scale: f64,
        prefs: Options,
        safe: impl Fn((f64, f64), bool, bool) -> bool,
    ) -> Step {
        let remeasure = std::mem::take(&mut self.remeasure);
        let old = self.perch;
        let mut lost = false;
        if let Some(previous) = old {
            if work != previous.work
                || self.revision != prefs.revision
                || (!remeasure
                    && (body.x - previous.foot.x).hypot(body.y - previous.foot.y) > 12. * scale)
                || (body.w - previous.foot.w).abs() > 8. * scale
                || (body.h - previous.foot.h).abs() > 8. * scale
            {
                return self.lose();
            }
            let last = previous.ledge;
            let r = last.surface.rect;
            let mut nearby = None;
            if let Some(i) = all.iter().position(|s| s.id == last.surface.id) {
                let now = Ledge {
                    surface: all[i],
                    edge: last.edge,
                };
                let next = now.surface.rect;
                // Preserve the horizontal fraction of the usable width.
                // The bottom contact follows a height change, the top does not.
                let fraction =
                    ((previous.foot.x - r.x) / (r.w - previous.foot.w).max(1.)).clamp(0., 1.);
                let x = next.x + fraction * (next.w - body.w);
                let dy = now.height() - body.y - body.h;
                let resized = r.w != next.w || r.h != next.h;
                let limit = if resized { 168. } else { 32. };
                let mut distance = f64::MAX;
                for (l, h) in spans(all, i, last.edge, body, work) {
                    let left = x.clamp(l, (h - body.w).max(l));
                    let dx = left - body.x;
                    let correction = (x - left).abs();
                    if (!resized && correction > 1.)
                        || dx.hypot(dy) > limit * scale
                        || (!prefs.follow && dx.hypot(dy) > 0.5)
                        || correction >= distance
                        || !safe((dx, dy), false, false)
                    {
                        continue;
                    }
                    distance = correction;
                    nearby = Some((now, (dx, dy)));
                }
            }
            if let Some((ledge, (dx, dy))) = nearby {
                if dx.abs() > 0.5 || dy.abs() > 0.5 {
                    self.turns = 0;
                    return self.attach(ledge, body, work, (dx, dy), false, false);
                }
                self.perch = Some(Perch {
                    ledge,
                    foot: body,
                    ..previous
                });
                if ledge != last {
                    self.turns = 0;
                }
                self.turns = self.turns.saturating_add(1);
                if !prefs.jump || self.turns < 15 {
                    return Step::Idle;
                }
                self.turns = 0;
            } else {
                if !prefs.jump {
                    return self.lose();
                }
                lost = true;
            }
        }
        let mut best = None;
        let mut nearest = f64::MAX;
        let supports = Supports::new(all, body, work);
        for (ledge, l, h) in supports.visible {
            let handle = ledge.surface.id.0;
            // A replacement window that recycled this handle must not
            // inherit the previous window's state or be its own rescue.
            if old.is_some_and(|p| p.ledge.surface.id.0 == handle)
                || self
                    .avoid
                    .is_some_and(|(id, at)| id == handle && at.elapsed() < Duration::from_secs(3))
            {
                continue;
            }
            let dx = body.x.clamp(l, (h - body.w).max(l)) - body.x;
            let dy = ledge.height() - body.y - body.h;
            let distance = dx.hypot(dy) / scale;
            let climb = old.is_none() && dy < -24. * scale;
            if (climb && (!prefs.climb || dx.abs() > 36. * scale))
                || (old.is_none() && !climb && distance > 28.)
                || distance > if old.is_some() { 168. } else { 112. }
                || distance >= nearest
                || !safe((dx, dy), old.is_some(), climb)
            {
                continue;
            }
            nearest = distance;
            best = Some((ledge, (dx, dy), climb));
        }
        let Some((ledge, delta, climb)) = best else {
            return if lost { self.lose() } else { Step::Idle };
        };
        if let Some(p) = old {
            self.avoid = Some((p.ledge.surface.id.0, Instant::now()));
            self.turns = 0;
        }
        self.revision = prefs.revision;
        self.attach(ledge, body, work, delta, old.is_some(), climb)
    }
    fn attach(
        &mut self,
        ledge: Ledge,
        body: Rect,
        work: Rect,
        point: (f64, f64),
        jump: bool,
        climb: bool,
    ) -> Step {
        self.generation = self.generation.wrapping_add(1);
        let p = Perch {
            ledge,
            foot: body.at(point),
            work,
            point,
            jump,
            climb,
            generation: self.generation,
        };
        self.perch = Some(p);
        self.checked = None;
        if point == (0., 0.) {
            Step::Idle
        } else {
            Step::Move(p)
        }
    }
}
// Mark just the current opening. A subsequent user takeover clears this
// record before a new move can consume it.
pub(super) fn interrupted(app: &AppHandle, label: &str, perch: Option<Perch>, moved: bool) {
    let sessions = app.state::<Sessions>();
    let mut guard = sessions.0.lock().unwrap();
    if let Some(p) = perch {
        if let Some(s) = guard.get_mut(label) {
            s.missed(p, moved);
        }
    } else {
        guard.entry(label.into()).or_default().interrupt();
    }
}

pub(crate) fn hold(app: &AppHandle, label: &str, revision: u64) {
    let sessions = app.state::<Sessions>();
    let mut guard = sessions.0.lock().unwrap();
    if let Some(s) = guard.get_mut(label) {
        s.hold(revision);
    }
}

impl Landing {
    // Publish the confirmed contact before the renderer can receive its
    // landing receipt. A revoked ticket must never recreate a support.
    pub(super) fn finish(
        self,
        sessions: &Sessions,
        label: &str,
        revision: u64,
        ticket: &super::Ticket,
    ) {
        let mut guard = sessions.0.lock().unwrap();
        let mut outcome = ticket.outcome.lock().unwrap();
        if *outcome == super::Outcome::Running {
            guard
                .entry(label.into())
                .or_default()
                .landed(self, revision);
            *outcome = super::Outcome::Completed;
        }
    }
}

pub(crate) fn clear(app: &AppHandle, label: &str) {
    if let Some(s) = app.try_state::<Sessions>() {
        s.0.lock().unwrap().remove(label);
    }
}
pub(crate) fn sample(
    app: &AppHandle,
    label: &str,
    body: [f64; 4],
    work: [f64; 4],
    scale: f64,
    prefs: Options,
) -> Step {
    let space = super::native::perch_space(app, label);
    let sessions = app.state::<Sessions>();
    let mut guard = sessions.0.lock().unwrap();
    let s = guard.entry(label.into()).or_default();
    if let Some(step) = s.due(Instant::now()) {
        return step;
    }
    let Some(all) = windows() else {
        return s.lose();
    };
    let rect = |[x, y, w, h]: [f64; 4]| Rect { x, y, w, h };
    let Some((stage, actor)) = space else {
        return s.lose();
    };
    if stage.work != rect(work) || stage.scale != scale {
        return s.lose();
    }
    s.choose_safe(
        &all,
        rect(body),
        rect(work),
        scale,
        prefs,
        |delta, jump, climb| stage.perch_route(delta, jump, climb).safe(&stage, &[actor]),
    )
}
impl Perch {
    pub(super) fn live(self, app: &AppHandle, label: &str, final_frame: bool) -> bool {
        let sessions = app.state::<Sessions>();
        let mut guard = sessions.0.lock().unwrap();
        let Some(s) = guard.get_mut(label) else {
            return false;
        };
        if s.perch
            .is_none_or(|p| p.generation != self.generation || p.ledge != self.ledge)
        {
            return false;
        }
        if !final_frame
            && s.checked
                .is_some_and(|t| t.elapsed() < Duration::from_millis(125))
        {
            return true;
        }
        s.checked = Some(Instant::now());
        let Some(all) = windows() else { return false };
        self.ledge.supports(&all, self.foot, self.work)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    fn rect(x: f64, y: f64, w: f64, h: f64) -> Rect {
        Rect { x, y, w, h }
    }
    fn window(id: usize, x: f64, y: f64, w: f64) -> Surface {
        Surface {
            id: (id, 11, 12),
            rect: rect(x, y, w, 140.),
            land: true,
        }
    }
    fn prefs() -> Options {
        Options {
            jump: true,
            follow: true,
            climb: true,
            revision: 1,
        }
    }
    #[test]
    fn clips_multiple_occluders_and_rejects_the_narrow_gap_and_low_ceiling() {
        let work = rect(-1200., 0., 1200., 960.);
        let body = rect(-750., 240., 80., 60.);
        let windows = [
            window(3, -1040., 220., 200.),
            window(2, -790., 225., 100.),
            window(1, -1200., 300., 800.),
            window(4, -780., 30., 200.),
        ];
        assert_eq!(
            spans(&windows, 2, Edge::Top, body, work),
            vec![(-1200., -1040.), (-690., -400.)]
        );
        assert!(spans(&windows, 3, Edge::Top, body, work).is_empty());
    }
    #[test]
    fn short_playback_rechecks_retained_support_once_or_jumps_to_a_safe_replacement() {
        let work = rect(0., 0., 1200., 960.);
        let body = rect(230., 240., 80., 60.);
        let a = window(1, 200., 300., 160.);
        let b = window(2, 340., 300., 160.);
        let mut s = Session::default();
        let now = Instant::now();
        assert!(s.due(now).is_none());
        assert!(matches!(
            s.choose(&[a], body, work, 1., prefs()),
            Step::Idle
        ));
        s.turns = 14;
        s.hold(1);
        s.hold(1);
        assert!(s.due(now).is_none());
        assert!(matches!(
            s.choose(&[a, b], body, work, 1., prefs()),
            Step::Idle
        ));
        s.hold(1);
        let Step::Move(jump) = s.choose(&[b], body, work, 1., prefs()) else {
            panic!()
        };
        assert!(jump.jump);
        assert_eq!(jump.ledge.surface, b);
        s.hold(1);
        assert!(matches!(
            s.choose(&[], jump.foot, work, 1., prefs()),
            Step::Lost
        ));
        assert!(matches!(
            s.choose(&[], jump.foot, work, 1., prefs()),
            Step::Idle
        ));
        s.choose(&[a], body, work, 1., prefs());
        s.hold(2);
        assert!(s.perch.is_none());
        assert!(matches!(s.choose(&[], body, work, 1., prefs()), Step::Idle));
    }

    #[test]
    fn only_a_confirmed_toss_hands_its_support_to_the_landing_feedback() {
        use super::super::{Outcome, Ticket};
        let work = rect(0., 0., 1200., 960.);
        let body = rect(230., 200., 80., 60.);
        let a = window(1, 200., 300., 160.);
        let (_, landing) = Supports::new(&[a], body, work)
            .crossing((0., 0.), (0., 100.), 0.)
            .unwrap();
        let sessions = Sessions::default();
        let revoked = Ticket::default();
        revoked.revoke();
        landing.finish(&sessions, "a", 1, &revoked);
        assert!(sessions.0.lock().unwrap().is_empty());
        for visible in [false, true] {
            let ticket = Ticket::default();
            landing.finish(&sessions, "a", 1, &ticket);
            assert_eq!(ticket.status(), Outcome::Completed);
            let mut s = sessions.0.lock().unwrap().remove("a").unwrap();
            s.hold(1);
            assert_eq!(s.perch.unwrap().foot, landing.foot);
            if visible {
                assert!(matches!(
                    s.choose(&[a], landing.foot, work, 1., prefs()),
                    Step::Idle
                ));
                assert!(s.perch.is_some());
            } else {
                assert!(matches!(
                    s.choose(&[], landing.foot, work, 1., prefs()),
                    Step::Lost
                ));
                assert!(matches!(
                    s.choose(&[], landing.foot, work, 1., prefs()),
                    Step::Idle
                ));
            }
            landing.finish(&sessions, "a", 1, &ticket);
            assert!(sessions.0.lock().unwrap().is_empty());
        }
    }

    #[test]
    fn dropped_support_is_one_shot_even_if_a_handle_is_reused() {
        let work = rect(-1200., 0., 1200., 960.);
        let body = rect(-750., 240., 80., 60.);
        let surface = window(2, -1050., 300., 800.);
        let mut s = Session::default();
        assert!(matches!(
            s.choose(&[surface], body, work, 1., prefs()),
            Step::Idle
        ));
        assert!(s.perch.is_some());
        let reused = Surface {
            id: (2, 15, 1),
            ..surface
        };
        assert!(matches!(
            s.choose(&[reused], body, work, 1., prefs()),
            Step::Lost
        ));
        assert!(matches!(s.choose(&[], body, work, 1., prefs()), Step::Idle));
    }
    #[test]
    fn moves_in_bounded_physical_steps_for_sprite_and_projected_model_bodies() {
        for scale in [1., 1.5, 2.] {
            let work = rect(-1200., 0., 1200., 960.);
            let body = rect(-750., 300. - 60. * scale, 80. * scale, 60. * scale);
            let mut s = Session::default();
            s.choose(&[window(1, -1050., 300., 800.)], body, work, scale, prefs());
            let Step::Move(m) = s.choose(
                &[window(1, -1050. + 12. * scale, 300. + 3. * scale, 800.)],
                body,
                work,
                scale,
                prefs(),
            ) else {
                panic!()
            };
            assert_eq!(m.point, (12. * scale, 3. * scale));
            assert!(matches!(
                s.choose(
                    &[window(1, -1050., 520., 800.)],
                    m.foot,
                    work,
                    scale,
                    prefs()
                ),
                Step::Lost
            ));
        }
    }
    #[test]
    fn grants_and_revision_gate_climb_jump_and_follow() {
        let work = rect(0., 0., 800., 600.);
        let body = rect(50., 300., 60., 80.);
        let windows = [window(1, 20., 310., 140.), window(2, 190., 355., 130.)];
        let mut s = Session::default();
        assert!(matches!(
            s.choose(
                &windows,
                body,
                work,
                1.,
                Options {
                    climb: false,
                    ..prefs()
                }
            ),
            Step::Idle
        ));
        let Step::Move(climb) = s.choose(&windows, body, work, 1., prefs()) else {
            panic!()
        };
        assert!(climb.climb);
        use super::super::{Kind, LedgeCue};
        let cue = LedgeCue::for_motion(&Kind::Perch(climb)).unwrap();
        assert!(cue.climb && cue.side.is_none());
        s.turns = 15;
        let Step::Move(jump) = s.choose(&windows, climb.foot, work, 1., prefs()) else {
            panic!()
        };
        assert!(jump.jump);
        let cue = LedgeCue::for_motion(&Kind::Perch(jump)).unwrap();
        assert!(!cue.climb && cue.side == Some("right"));
        assert!(matches!(
            s.choose(
                &windows,
                jump.foot,
                work,
                1.,
                Options {
                    revision: 2,
                    ..prefs()
                }
            ),
            Step::Lost
        ));
        s.choose(&windows, climb.foot, work, 1., prefs());
        assert!(matches!(
            s.choose(
                &[window(1, 21., 311., 140.)],
                climb.foot,
                work,
                1.,
                Options {
                    follow: false,
                    ..prefs()
                }
            ),
            Step::Lost
        ));
    }

    #[test]
    fn descending_sweeps_find_the_first_clear_footprint_not_the_highest_z_order() {
        let work = rect(0., 0., 1200., 840.);
        let body = rect(210., 100., 60., 80.);
        let lower = window(1, 120., 520., 400.);
        let higher = window(2, 120., 300., 400.);
        let supports = Supports::new(&[lower, higher], body, work);
        let origin = (0., 0.);
        let end = (0., 400.);
        assert_eq!(supports.crossing(origin, end, 0.).unwrap().0, (0., 120.));
        assert!(supports.crossing(end, origin, 0.).is_none());
        let cover = Surface {
            land: false,
            ..window(3, 220., 290., 30.)
        };
        let clipped = Supports::new(&[cover, lower, higher], body, work);
        assert_eq!(clipped.crossing(origin, end, 0.).unwrap().0, (0., 340.));
        let narrow = Supports::new(&[window(4, 220., 300., 50.)], body, work);
        assert!(narrow.crossing(origin, end, 0.).is_none());
        let diagonal = supports.crossing(origin, (300., 240.), 0.).unwrap();
        assert_eq!(diagonal.0, (150., 120.));
    }

    #[test]
    fn gentle_placement_and_fast_descents_use_the_visible_body_and_never_relaunch() {
        use super::super::{
            path::Stage,
            toss::{simulate, Launch, Preset},
        };
        for scale in [1., 1.5, 2.] {
            let work = rect(-1200., 0., 1200., 960.);
            let stage = Stage {
                work,
                scale,
                obstacles: vec![],
                visit: None,
            };
            let actor = rect(-900., 50., 140. * scale, 180. * scale);
            let body = rect(
                actor.x + 20. * scale,
                actor.y + 10. * scale,
                80. * scale,
                90. * scale,
            );
            for (gap, velocity) in [(0., [0., 0.]), (22., [0., 0.]), (172., [0., 1750.])] {
                let y = body.y + body.h + gap * scale;
                let supports = Supports::new(&[window(1, -1050., y, 800.)], body, work);
                let launch = Launch {
                    velocity,
                    preset: Preset::Spring,
                    silhouette: None,
                };
                let route = simulate(&stage, actor, launch, Some(&supports)).unwrap();
                let end = route.sample(1.)[0];
                assert_eq!(end, (0., gap * scale));
                assert!(route.knots.iter().all(|(_, pair)| pair[0].1 <= end.1));
                let flight = route.flight.unwrap();
                assert!(flight.landing.is_some() && flight.impacts.is_empty());
                if gap <= 28. {
                    assert_eq!(flight.ms, 140);
                    assert!(!flight.hard);
                }
                let ordinary = simulate(&stage, actor, launch, None).unwrap();
                assert!(ordinary.sample(1.)[0].1 > end.1);
            }
        }
    }

    #[test]
    fn height_changes_keep_top_and_move_bottom_while_width_keeps_relative_place() {
        let work = rect(0., 0., 1200., 960.);
        let a = window(1, 100., 320., 440.);
        let mut taller = a;
        taller.rect.h += 30.;
        for edge in [Edge::Top, Edge::Bottom] {
            let y = Ledge { surface: a, edge }.height();
            let body = rect(280., y - 60., 80., 60.);
            let mut s = Session::default();
            s.choose(&[a], body, work, 1., prefs());
            let original = s.perch.unwrap();
            assert_eq!(original.ledge.edge, edge);
            assert_eq!(
                original.ledge.supports(&[taller], body, work),
                edge == Edge::Top
            );
            match (edge, s.choose(&[taller], body, work, 1., prefs())) {
                (Edge::Top, Step::Idle) => {}
                (Edge::Bottom, Step::Move(p)) => assert_eq!(p.point, (0., 30.)),
                _ => panic!("wrong vertical anchor"),
            }
            let foot = s.perch.unwrap().foot;
            let mut narrower = taller;
            narrower.rect.w -= 100.;
            let Step::Move(p) = s.choose(&[narrower], foot, work, 1., prefs()) else {
                panic!()
            };
            assert_eq!(p.point, (-50., 0.));
            assert!(!p.jump && !p.climb);
        }
    }

    #[test]
    fn resize_projects_to_nearest_uncovered_segment_or_loses_support() {
        let work = rect(0., 0., 1200., 960.);
        let body = rect(280., 260., 80., 60.);
        let mut s = Session::default();
        s.choose(&[window(1, 100., 320., 440.)], body, work, 1., prefs());
        let cover = Surface {
            land: false,
            ..window(2, 100., 230., 160.)
        };
        let Step::Move(p) = s.choose(
            &[cover, window(1, 100., 320., 340.)],
            body,
            work,
            1.,
            prefs(),
        ) else {
            panic!()
        };
        assert_eq!(p.point, (-20., 0.));
        assert!(!p.jump);
        assert!(matches!(
            s.choose(&[window(1, 100., 320., 60.)], p.foot, work, 1., prefs()),
            Step::Lost
        ));
    }

    #[test]
    fn losing_support_checks_real_jump_sweeps_and_skips_blocked_or_removed_windows() {
        use super::super::path::Stage;
        let work = rect(0., 0., 1200., 960.);
        let body = rect(230., 240., 80., 60.);
        let a = window(1, 200., 300., 160.);
        let close = window(2, 340., 300., 160.);
        let clear = window(3, 20., 300., 160.);
        let stage = Stage {
            work,
            scale: 1.,
            obstacles: vec![rect(340., 225., 20., 50.)],
            visit: None,
        };
        let safe = |p, j, c| stage.perch_route(p, j, c).safe(&stage, &[body]);
        let mut s = Session::default();
        s.choose(&[a], body, work, 1., prefs());
        let Step::Move(jump) = s.choose_safe(&[close, clear], body, work, 1., prefs(), safe) else {
            panic!()
        };
        assert!(jump.jump);
        assert_eq!(jump.ledge.surface.id, clear.id);
        assert!(jump.ledge.supports(&[clear], jump.foot, work));
        assert!(!jump.ledge.supports(&[], jump.foot, work));
        assert!(!jump
            .ledge
            .supports(&[window(3, 20., 350., 160.)], jump.foot, work));
        assert!(matches!(
            s.choose(&[a], jump.foot, work, 1., prefs()),
            Step::Lost
        ));
    }

    #[test]
    fn only_transfer_to_reachable_visible_window_when_granted() {
        let work = rect(0., 0., 1200., 960.);
        let body = rect(230., 240., 80., 60.);
        let a = window(1, 200., 300., 160.);
        let b = window(2, 340., 300., 160.);
        for (allow, other) in [
            (false, b),
            (true, window(2, 420., 300., 160.)),
            (true, window(2, 340., 300., 40.)),
        ] {
            let mut s = Session::default();
            s.choose(&[a], body, work, 1., prefs());
            assert!(matches!(
                s.choose(
                    &[other],
                    body,
                    work,
                    1.,
                    Options {
                        jump: allow,
                        ..prefs()
                    }
                ),
                Step::Lost
            ));
            assert!(s.perch.is_none());
        }
        let mut s = Session::default();
        s.choose(&[a], body, work, 1., prefs());
        let blocker = Surface {
            land: false,
            ..window(3, 205., 230., 130.)
        };
        let Step::Move(p) = s.choose(&[blocker, a, b], body, work, 1., prefs()) else {
            panic!()
        };
        assert_eq!(p.ledge.surface.id, b.id);
        assert!(p.jump);
    }

    #[test]
    fn interrupted_jump_hands_off_once_without_waiting_for_the_idle_clock() {
        let mut s = Session::default();
        let now = Instant::now();
        assert!(s.due(now).is_none());
        assert!(matches!(
            s.due(now + Duration::from_millis(499)),
            Some(Step::Idle)
        ));
        s.interrupt();
        assert!(matches!(
            s.due(now + Duration::from_millis(499)),
            Some(Step::Lost)
        ));
        assert!(matches!(
            s.due(now + Duration::from_millis(500)),
            Some(Step::Idle)
        ));
        assert!(s.due(now + Duration::from_millis(999)).is_none());
    }

    #[test]
    fn continuous_resize_replans_from_the_intermediate_frame_and_ignores_stale_misses() {
        let work = rect(0., 0., 1200., 960.);
        let body = rect(280., 260., 80., 60.);
        let mut s = Session::default();
        s.choose(&[window(1, 100., 320., 440.)], body, work, 1., prefs());
        let Step::Move(first) = s.choose(&[window(1, 100., 320., 340.)], body, work, 1., prefs())
        else {
            panic!()
        };
        s.missed(first, true);
        let midway = body.at((-25., 0.));
        let Step::Move(next) = s.choose(&[window(1, 100., 320., 300.)], midway, work, 1., prefs())
        else {
            panic!()
        };
        assert_eq!(next.point, (-45., 0.));
        s.missed(first, false);
        assert!(!s.interrupted);
        assert_eq!(s.perch.unwrap().generation, next.generation);
    }
}
