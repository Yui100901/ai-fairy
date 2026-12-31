//! Window identities, geometry and supporting surfaces never cross IPC.
mod stride;
use self::stride::{Gait, Stride};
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
            // GetWindowRect includes the invisible resize borders. Use
            // the visible frame for contact, and keep an unmeasurable
            // window as an occluder only.
            let measured = DwmGetWindowAttribute(
                hwnd,
                9,
                (&raw mut r).cast(),
                std::mem::size_of::<RECT>() as u32,
            ) >= 0;
            if !measured && GetWindowRect(hwnd, &mut r) == 0 {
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
                land: measured
                    && style & (WS_EX_TOOLWINDOW | WS_EX_NOACTIVATE | WS_EX_TRANSPARENT) == 0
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

#[derive(Clone, Copy, Debug, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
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

    // Ties must always land on the same side of the line, including on
    // negative monitors. Rounding +/-0.5 away from zero would oscillate.
    fn vertical(self, body: Rect, contact: f64) -> f64 {
        (self.height() - (body.y + body.h * contact) + 0.5).floor()
    }

    fn supports(self, all: &[Surface], foot: Rect, work: Rect) -> bool {
        self.supports_at(all, foot, work, 1.)
    }

    fn supports_at(self, all: &[Surface], foot: Rect, work: Rect, contact: f64) -> bool {
        let Some(index) = all.iter().position(|s| s.id == self.surface.id) else {
            return false;
        };
        let current = Ledge {
            surface: all[index],
            ..self
        };
        (current.height() - foot.y - foot.h * contact).abs() <= 1.
            && spans_at(all, index, self.edge, foot, work, contact)
                .iter()
                .any(|(l, h)| *l <= foot.x && *h >= foot.x + foot.w)
    }
}

#[derive(Clone, Copy)]
enum Movement {
    Settle,
    Jump,
    Climb,
    Walk(Gait),
}

#[derive(Clone, Copy, Debug)]
pub(crate) struct Perch {
    ledge: Ledge,
    pub(super) point: (f64, f64),
    pub(crate) jump: bool,
    pub(crate) climb: bool,
    gait: Option<Gait>,
    contact: f64,
    foot: Rect,
    work: Rect,
    generation: u64,
}

impl Perch {
    pub(crate) fn walking(self) -> bool {
        self.gait.is_some()
    }

    pub(crate) fn allowed(self, walk_edge: bool) -> bool {
        self.gait != Some(Gait::Automatic) || walk_edge
    }

    pub(super) fn duration_ms(self) -> u64 {
        if self.walking() {
            stride::CYCLE_MS
        } else {
            150
        }
    }

    // A foreground window may have split the line since planning. During
    // walking check the whole horizontal sweep, not only the destination.
    fn supported(self, all: &[Surface]) -> bool {
        let mut sweep = self.foot;
        if self.walking() {
            sweep.x -= self.point.0.max(0.);
            sweep.w += self.point.0.abs();
        }
        self.ledge.supports_at(all, sweep, self.work, self.contact)
    }
}

// Top to bottom in z order. Any covering window (even one that cannot
// support a pet) removes its span, including the space needed above it.
fn spans(all: &[Surface], index: usize, edge: Edge, body: Rect, work: Rect) -> Vec<(f64, f64)> {
    spans_at(all, index, edge, body, work, 1.)
}

// A seat has both a part above the sill and dangling legs. Even on the
// lower edge the whole drawing must remain reachable and unobstructed.
fn spans_at(
    all: &[Surface],
    index: usize,
    edge: Edge,
    body: Rect,
    work: Rect,
    contact: f64,
) -> Vec<(f64, f64)> {
    let above = body.h * contact;
    let below = body.h - above;
    let Surface { rect: r, land, .. } = all[index];
    let y = Ledge {
        surface: all[index],
        edge,
    }
    .height();
    if !land
        || r.h < 32.
        || y - above < work.y
        || y + below > work.y + work.h
        || y >= work.y + work.h
        || (edge == Edge::Bottom && r.h < above)
    {
        return vec![];
    }
    let mut free = vec![(r.x.max(work.x), (r.x + r.w).min(work.x + work.w))];
    for cover in &all[..index] {
        let c = cover.rect;
        if c.y > y + below || c.y + c.h <= y - above {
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

// Only the native window origin moves in whole pixels. Preserve the
// fractional silhouette offset and round *inward* at both span endpoints.
// A geometrically wide enough sliver may contain no legal native position.
fn horizontal(body: Rect, x: f64, left: f64, right: f64) -> Option<f64> {
    let min = (left - body.x).ceil();
    let max = (right - (body.x + body.w)).floor();
    (min <= max).then(|| (x - body.x).round().clamp(min, max))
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

    // A gentle drop is a placement, not a swept fall. Prefer the closest
    // reachable contact, even if a different visible ledge is higher.
    pub(super) fn nearest(
        &self,
        radius: f64,
        safe: impl Fn((f64, f64)) -> bool,
    ) -> Option<((f64, f64), Landing)> {
        let b = self.body;
        let mut best = None;
        let mut nearest = f64::INFINITY;
        for &(ledge, l, h) in &self.visible {
            let Some(dx) = horizontal(b, b.x, l, h) else {
                continue;
            };
            let dy = ledge.vertical(b, 1.);
            let distance = dx.hypot(dy);
            if distance > radius || distance >= nearest || !safe((dx, dy)) {
                continue;
            }
            nearest = distance;
            best = Some((
                (dx, dy),
                Landing {
                    ledge,
                    foot: b.at((dx, dy)),
                    work: self.work,
                },
            ));
        }
        best
    }

    pub(super) fn crossing(
        &self,
        from: (f64, f64),
        to: (f64, f64),
    ) -> Option<((f64, f64), Landing)> {
        let base = self.body.y + self.body.h;
        let dy = to.1 - from.1;
        if dy <= 0. {
            return None;
        }
        for &(ledge, l, h) in &self.visible {
            let y = ledge.height() - base;
            if y < from.1 || y > to.1 {
                continue;
            }
            // Sweep through the edge, including steps that skip over it.
            let fraction = ((y - from.1) / dy).clamp(0., 1.);
            let x = (from.0 + fraction * (to.0 - from.0)).round();
            let offset = (x, ledge.vertical(self.body, 1.));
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

#[derive(Clone, Copy, Debug, PartialEq, Eq, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) enum Command {
    Hang,
    Sit,
    Stand,
    Left,
    Right,
    Stop,
    Leave,
}

#[derive(Clone, Copy, Default, Debug, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
enum Pose {
    #[default]
    Stand,
    Sit,
    Hang,
}

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Support {
    walk_blocked: bool,
    edge: Edge,
    pose: Pose,
    anchor: f64,
    blocked: bool,
}

#[derive(Default)]
pub(crate) struct Sessions(Mutex<HashMap<String, Session>>);
#[derive(Default)]
struct Session {
    perch: Option<Perch>,
    pose: Pose,
    manual: bool,
    stride: Stride,
    return_seat: Option<f64>,
    walk_blocked: bool,
    blocked: bool,
    detached: bool,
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
    pub walk: bool,
    pub jump: bool,
    pub climb: bool,
    pub revision: u64,
    pub action: Option<Command>,
    pub sit_anchor: Option<f64>,
    pub hang_hands: Option<[[f64; 2]; 2]>,
}

impl Options {
    // Coordinates are normalized within the visible silhouette. Both hands
    // must be distinct, reachable and level on the same horizontal support.
    fn hand_contact(self, body: Rect, scale: f64) -> Option<f64> {
        let hands @ [[x1, y1], [x2, y2]] = self.hang_hands?;
        let contact = (y1 + y2) * 0.5;
        (hands
            .into_iter()
            .flatten()
            .all(|v| (0.0..=1.0).contains(&v))
            && (x2 - x1).abs() * body.w >= scale
            && (y2 - y1).abs() * body.h <= 2. * scale
            && contact < 1.)
            .then_some(contact)
    }
}

pub(crate) enum Step {
    Idle,
    Lost,
    Move(Perch),
}

impl Session {
    fn support(&self, revision: u64) -> Option<Support> {
        let p = self.perch?;
        (self.revision == revision && !self.detached).then_some(Support {
            edge: p.ledge.edge,
            pose: self.pose,
            anchor: p.contact,
            blocked: self.blocked,
            walk_blocked: self.walk_blocked,
        })
    }

    fn depart(&mut self, revision: u64) -> bool {
        if self.support(revision).is_none() {
            return false;
        }
        *self = Self {
            revision,
            generation: self.generation,
            detached: true,
            ..Self::default()
        };
        true
    }

    fn reset_pose(&mut self) {
        self.pose = Pose::Stand;
        self.manual = false;
        self.stride = Stride::default();
        self.return_seat = None;
        self.walk_blocked = false;
        self.blocked = false;
    }

    // Walking temporarily stands a seated actor up. A subsequent manual
    // stop (including the end of a one-way walk) may restore the same seat
    // only if its geometry still passes the regular posture checks.
    fn intent(
        &mut self,
        prefs: Options,
        contact: f64,
        body: Rect,
        scale: f64,
    ) -> Option<(Pose, f64)> {
        if let Some(command) = prefs.action {
            self.turns = 0;
            self.manual = true;
            self.walk_blocked = false;
            self.blocked = false;
            match command {
                Command::Left | Command::Right => {
                    self.stride.start(
                        self.last.unwrap_or_else(Instant::now),
                        command == Command::Right,
                    );
                    if self.pose != Pose::Stand {
                        self.return_seat = (self.pose == Pose::Sit).then_some(contact);
                        return Some((Pose::Stand, 1.));
                    }
                }
                Command::Hang => {
                    self.stride.stop();
                    self.return_seat = None;
                    let anchor = prefs.hand_contact(body, scale);
                    self.blocked = anchor.is_none();
                    return anchor.map(|contact| (Pose::Hang, contact));
                }
                Command::Sit | Command::Stand => {
                    self.stride.stop();
                    self.return_seat = None;
                    return Some(if command == Command::Sit {
                        (
                            Pose::Sit,
                            prefs
                                .sit_anchor
                                .filter(|y| (0.0..=1.0).contains(y))
                                .unwrap_or(1.),
                        )
                    } else {
                        (Pose::Stand, 1.)
                    });
                }
                Command::Stop => self.stride.stop(),
                Command::Leave => return None,
            }
        }
        if self.stride == Stride::Stopped {
            return self.return_seat.take().map(|anchor| (Pose::Sit, anchor));
        }
        None
    }

    fn suspend(&mut self, moving: bool) {
        self.hold(self.revision, moving);
    }

    fn hold(&mut self, revision: u64, moving: bool) {
        if self.revision != revision {
            *self = Self::default();
            return;
        }
        if let Some(p) = self.perch.filter(|_| moving) {
            if p.jump || p.climb {
                self.interrupt();
            } else {
                // The menu may interrupt a short correction between frames.
                // Recheck the actual location before resuming the contact.
                self.remeasure = true;
            }
        }
        // Do not resume a stale direction after a menu or other takeover.
        if matches!(self.stride, Stride::Heading { .. }) {
            self.stride = if self.manual {
                Stride::Stopped
            } else {
                Stride::Fresh
            };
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
            Movement::Settle,
        );
    }

    fn lose(&mut self) -> Step {
        self.reset_pose();
        self.avoid = None;
        self.turns = 0;
        if self.perch.take().is_some() {
            Step::Lost
        } else {
            Step::Idle
        }
    }
    fn interrupt(&mut self) {
        self.reset_pose();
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
        if p.walking() {
            // A bystander can enter the route after approval. Stop at the
            // actual frame and let the next sample recheck the support.
            self.suspend(true);
            self.walk_blocked = true;
        } else if moved && !p.jump && !p.climb {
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
        if self.detached {
            return Step::Idle;
        }
        let remeasure = std::mem::take(&mut self.remeasure);
        let old = self.perch;
        let mut lost = false;
        if let Some(mut previous) = old {
            if remeasure && previous.walking() {
                previous.foot.x = body.x;
            }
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
                let dy = now.vertical(body, previous.contact);
                let resized = r.w != next.w || r.h != next.h;
                // Interrupting an in-place sit/stand transition (including
                // standing up for a walk) must not require window-follow
                // permission. Never enlarge its approved displacement.
                let local_correction = remeasure
                    && last == now
                    && self.manual
                    && !previous.walking()
                    && previous.point.0 == 0.;
                let limit = if local_correction {
                    previous.point.1.abs() + 1.
                } else if resized {
                    168. * scale
                } else {
                    32. * scale
                };
                let mut distance = f64::MAX;
                for (l, h) in spans_at(all, i, last.edge, body, work, previous.contact) {
                    let Some(dx) = horizontal(body, x, l, h) else {
                        continue;
                    };
                    let correction = (x - body.x - dx).abs();
                    let moved = dx != 0. || dy != 0.;
                    if (!resized && correction > 1.)
                        || dx.hypot(dy) > limit
                        || (moved && !prefs.follow && !local_correction)
                        || correction >= distance
                        || (moved && !safe((dx, dy), false, false))
                    {
                        continue;
                    }
                    distance = correction;
                    nearby = Some((now, (dx, dy), (l, h)));
                }
            }
            if let Some((ledge, (dx, dy), span)) = nearby {
                // Validate follow permission against the *old* contact.
                // Sitting or standing is a local action, not permission to
                // follow a window otherwise disallowed by the user.
                let mut offset = (dx, dy);
                let mut perch = previous;
                if let Some((pose, contact)) = self.intent(prefs, previous.contact, body, scale) {
                    let delta = (dx, ledge.vertical(body, contact));
                    self.blocked = !ledge.supports_at(all, body.at(delta), work, contact)
                        || !safe(delta, false, false);
                    if self.blocked {
                        self.stride.stop();
                        self.return_seat = None;
                    } else {
                        self.pose = pose;
                        perch.contact = contact;
                        self.perch = Some(perch);
                        offset = delta;
                    }
                }
                if offset != (0., 0.) {
                    self.turns = 0;
                    return self.attach(ledge, body, work, offset, Movement::Settle);
                }
                self.perch = Some(Perch {
                    ledge,
                    foot: body,
                    jump: false,
                    climb: false,
                    gait: None,
                    ..perch
                });
                if ledge != last {
                    self.turns = 0;
                }
                if self.pose == Pose::Stand
                    && (ledge == last
                        || matches!(prefs.action, Some(Command::Right | Command::Left)))
                {
                    let now = self.last.unwrap_or_else(Instant::now);
                    let ready =
                        matches!(self.stride, Stride::Heading { after, .. } if after <= now);
                    if let Some((dx, gait)) =
                        self.stride
                            .advance(now, prefs.walk, (body.x, body.w), span, scale, |dx| {
                                safe((dx, 0.), false, false)
                            })
                    {
                        self.walk_blocked = false;
                        self.turns = 0;
                        return self.attach(ledge, body, work, (dx, 0.), Movement::Walk(gait));
                    }
                    if ready {
                        self.walk_blocked = true;
                    }
                }
                self.turns = self.turns.saturating_add(1);
                if self.manual || prefs.walk || !prefs.jump || self.turns < 15 {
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
        if old.is_none() {
            if let Some((delta, hit)) = supports.nearest(28. * scale, |d| safe(d, false, false)) {
                self.revision = prefs.revision;
                self.reset_pose();
                return self.attach(hit.ledge, body, work, delta, Movement::Settle);
            }
        }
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
            let Some(dx) = horizontal(body, body.x, l, h) else {
                continue;
            };
            let dy = ledge.vertical(body, 1.);
            let distance = dx.hypot(dy) / scale;
            let climb = old.is_none();
            if (climb && (!prefs.climb || dy >= -24. * scale || dx.abs() > 36. * scale))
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
        self.reset_pose();
        self.attach(
            ledge,
            body,
            work,
            delta,
            if climb {
                Movement::Climb
            } else {
                Movement::Jump
            },
        )
    }
    fn attach(
        &mut self,
        ledge: Ledge,
        body: Rect,
        work: Rect,
        point: (f64, f64),
        movement: Movement,
    ) -> Step {
        self.generation = self.generation.wrapping_add(1);
        let p = Perch {
            ledge,
            contact: if self.pose != Pose::Stand {
                self.perch.map_or(1., |p| p.contact)
            } else {
                1.
            },
            foot: body.at(point),
            work,
            point,
            jump: matches!(movement, Movement::Jump),
            climb: matches!(movement, Movement::Climb),
            gait: match movement {
                Movement::Walk(gait) => Some(gait),
                _ => None,
            },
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
pub(in crate::desktop) fn interrupted(
    app: &AppHandle,
    label: &str,
    perch: Option<Perch>,
    moved: bool,
) {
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

pub(in crate::desktop) fn suspend(app: &AppHandle, label: &str, moving: bool) {
    let Some(sessions) = app.try_state::<Sessions>() else {
        return;
    };
    let mut guard = sessions.0.lock().unwrap();
    if let Some(s) = guard.get_mut(label) {
        s.suspend(moving);
    }
}

pub(crate) fn hold(app: &AppHandle, label: &str, revision: u64, moving: bool) {
    let sessions = app.state::<Sessions>();
    let mut guard = sessions.0.lock().unwrap();
    if let Some(s) = guard.get_mut(label) {
        s.hold(revision, moving);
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
pub(crate) fn support(app: &AppHandle, label: &str, revision: u64) -> Option<Support> {
    app.state::<Sessions>()
        .0
        .lock()
        .unwrap()
        .get(label)?
        .support(revision)
}

pub(crate) fn detached(app: &AppHandle, label: &str, revision: u64) -> bool {
    app.state::<Sessions>()
        .0
        .lock()
        .unwrap()
        .get(label)
        .is_some_and(|s| s.detached && s.revision == revision)
}

pub(crate) fn depart(app: &AppHandle, label: &str, revision: u64) -> bool {
    app.state::<Sessions>()
        .0
        .lock()
        .unwrap()
        .get_mut(label)
        .is_some_and(|s| s.depart(revision))
}

// Use an isolated session for a drag preview. It receives only the same
// local body as normal sampling. No candidate is retained after release.
pub(crate) fn preview(
    app: &AppHandle,
    label: &str,
    body: [f64; 4],
    work: [f64; 4],
    scale: f64,
    prefs: Options,
) -> &'static str {
    let mut preview = Session::default();
    observe(
        &mut preview,
        super::native::perch_space(app, label),
        body,
        work,
        scale,
        prefs,
    );
    match preview.perch.map(|p| p.ledge.edge) {
        Some(Edge::Top) => "top",
        Some(Edge::Bottom) => "bottom",
        None => "none",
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
    if s.detached {
        if s.revision == prefs.revision {
            return Step::Idle;
        }
        *s = Session::default();
    }
    if prefs.action.is_some() {
        s.last = None;
    }
    if let Some(step) = s.due(Instant::now()) {
        return step;
    }
    observe(s, space, body, work, scale, prefs)
}

fn observe(
    s: &mut Session,
    space: Option<(super::path::Stage, Rect)>,
    body: [f64; 4],
    work: [f64; 4],
    scale: f64,
    prefs: Options,
) -> Step {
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
        self.supported(&all)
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
            walk: false,
            climb: true,
            revision: 1,
            action: None,
            sit_anchor: None,
            hang_hands: None,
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
        s.hold(1, false);
        s.hold(1, false);
        assert!(s.due(now).is_none());
        assert!(matches!(
            s.choose(&[a, b], body, work, 1., prefs()),
            Step::Idle
        ));
        s.hold(1, false);
        let Step::Move(jump) = s.choose(&[b], body, work, 1., prefs()) else {
            panic!()
        };
        assert!(jump.jump);
        assert_eq!(jump.ledge.surface, b);
        s.hold(1, false);
        assert!(matches!(
            s.choose(&[], jump.foot, work, 1., prefs()),
            Step::Lost
        ));
        assert!(matches!(
            s.choose(&[], jump.foot, work, 1., prefs()),
            Step::Idle
        ));
        s.choose(&[a], body, work, 1., prefs());
        s.hold(2, false);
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
            .crossing((0., 0.), (0., 100.))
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
            s.hold(1, false);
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
            assert_eq!(m.point, (12. * scale, (3. * scale).round()));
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
        assert_eq!(cue.anchor, 0.25);
        s.turns = 15;
        let Step::Move(jump) = s.choose(&windows, climb.foot, work, 1., prefs()) else {
            panic!()
        };
        assert!(jump.jump);
        let cue = LedgeCue::for_motion(&Kind::Perch(jump)).unwrap();
        assert_eq!(cue.anchor, 1.);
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
        assert_eq!(supports.crossing(origin, end).unwrap().0, (0., 120.));
        assert!(supports.crossing(end, origin).is_none());
        let cover = Surface {
            land: false,
            ..window(3, 220., 290., 30.)
        };
        let clipped = Supports::new(&[cover, lower, higher], body, work);
        assert_eq!(clipped.crossing(origin, end).unwrap().0, (0., 340.));
        let narrow = Supports::new(&[window(4, 220., 300., 50.)], body, work);
        assert!(narrow.crossing(origin, end).is_none());
        let diagonal = supports.crossing(origin, (300., 240.)).unwrap();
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
                    side_impact: Default::default(),
                    silhouette: None,
                    quota: None,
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
    fn descending_ledge_must_be_reached_no_later_than_the_side() {
        use super::super::{
            path::Stage,
            toss::{simulate, Launch, Preset, SideImpact},
        };
        let work = rect(0., 0., 1200., 960.);
        let stage = Stage {
            work,
            scale: 1.,
            obstacles: vec![],
            visit: None,
        };
        let actor = rect(1055., 50., 140., 180.);
        let body = rect(1075., 60., 80., 90.);
        for gap in [4., 5., 6.] {
            let supports = Supports::new(&[window(1, 750., 150. + gap, 450.)], body, work);
            let route = simulate(
                &stage,
                actor,
                Launch {
                    preset: Preset::Normal,
                    velocity: [1000., 977.5],
                    side_impact: SideImpact::Stop,
                    silhouette: None,
                    quota: None,
                },
                Some(&supports),
            )
            .unwrap();
            let flight = route.flight.unwrap();
            assert_eq!(flight.ms, 10);
            assert_eq!(flight.landing.is_some(), gap <= 5.);
            assert_eq!(flight.edge.is_some(), gap > 5.);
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

    #[test]
    fn sit_stand_and_menu_hold_use_the_same_visible_edge_even_without_follow() {
        for scale in [1., 1.5] {
            let work = rect(-1600., 0., 1600., 1080.);
            let mut a = window(1, -1200., 400., 600.);
            a.rect.h = 300.;
            for edge in [Edge::Top, Edge::Bottom] {
                let line = Ledge { surface: a, edge }.height();
                for size in [0.5, 1., 2.] {
                    let extent = 80. * scale * size;
                    for x in [-1200., -960., -600. - extent] {
                        let actor = rect(x, line - extent, extent, extent);
                        let mut s = Session::default();
                        let no_follow = Options {
                            follow: false,
                            ..prefs()
                        };
                        assert!(matches!(
                            s.choose(&[a], actor, work, scale, no_follow),
                            Step::Idle
                        ));
                        let origin = s.support(1).unwrap();
                        assert_eq!(origin.edge, edge);
                        assert_eq!(origin.pose, Pose::Stand);
                        assert_eq!(origin.anchor, 1.);
                        s.suspend(false);
                        let sit = Options {
                            action: Some(Command::Sit),
                            sit_anchor: Some(0.7),
                            ..no_follow
                        };
                        let Step::Move(m) = s.choose(&[a], actor, work, scale, sit) else {
                            panic!()
                        };
                        assert_eq!(m.point, (0., 24. * scale * size));
                        assert_eq!(m.foot.y + m.foot.h * m.contact, line);
                        assert!(m.foot.y + m.foot.h > line);
                        assert!(m.ledge.supports_at(&[a], m.foot, work, m.contact));
                        assert_eq!(s.support(1).unwrap().pose, Pose::Sit);
                        s.suspend(false);
                        assert_eq!(s.support(1).unwrap().anchor, 0.7);
                        for _ in 0..18 {
                            assert!(matches!(
                                s.choose(&[a], m.foot, work, scale, no_follow),
                                Step::Idle
                            ));
                        }
                        let stand = Options {
                            action: Some(Command::Stand),
                            ..no_follow
                        };
                        let Step::Move(upright) = s.choose(&[a], m.foot, work, scale, stand) else {
                            panic!()
                        };
                        assert_eq!(upright.foot, actor);
                        assert_eq!(upright.contact, 1.);
                        assert!(!s.support(1).unwrap().blocked);
                    }
                }
            }
        }
    }

    #[test]
    fn keep_standing_if_the_legs_would_be_clipped_covered_or_the_move_has_no_clear_path() {
        let bottom = window(1, 100., 320., 400.);
        let actor = rect(140., 380., 80., 80.);
        let cover = Surface {
            land: false,
            ..window(2, 170., 470., 30.)
        };
        let sit = Options {
            action: Some(Command::Sit),
            sit_anchor: Some(0.7),
            ..prefs()
        };
        for (all, height, allowed) in [
            (vec![bottom], 472., true),
            (vec![cover, bottom], 960., true),
            (vec![bottom], 960., false),
        ] {
            let work = rect(0., 0., 1200., height);
            let mut s = Session::default();
            s.choose(&all, actor, work, 1., prefs());
            assert!(matches!(
                s.choose_safe(&all, actor, work, 1., sit, |d, _, _| allowed
                    || d == (0., 0.)),
                Step::Idle
            ));
            let status = s.support(1).unwrap();
            assert!(status.blocked);
            assert_eq!(status.pose, Pose::Stand);
            assert_eq!(status.anchor, 1.);
        }
    }

    fn grip() -> Options {
        Options {
            action: Some(Command::Hang),
            hang_hands: Some([[0.2, 0.245], [0.8, 0.255]]),
            ..prefs()
        }
    }

    #[test]
    fn hand_contact_moves_the_body_on_either_edge_and_survives_a_menu_pause() {
        for scale in [1., 1.5] {
            let work = rect(-1200., 0., 1200., 960.);
            let a = window(1, -980., 300., 600.);
            for y in [300., 440.] {
                let h = 80. * scale;
                let body = rect(-900., y - h, h, h);
                let opts = Options {
                    follow: false,
                    walk: true,
                    ..prefs()
                };
                let mut s = Session::default();
                s.choose(&[a], body, work, scale, opts);
                let Step::Move(hang) = s.choose(&[a], body, work, scale, grip()) else {
                    panic!()
                };
                assert_eq!(hang.point, (0., h * 0.75));
                assert_eq!(hang.foot.y + h * hang.contact, y);
                assert!(hang.supported(&[a]));
                assert!(!hang.walking() && !hang.jump && !hang.climb);
                // Interrupt halfway through a vertical transition. Restoring
                // the local target does not require follow permission.
                s.suspend(true);
                let actual = body.at((0., 12.));
                let Step::Move(rest) = s.choose(&[a], actual, work, scale, opts) else {
                    panic!()
                };
                assert_eq!(rest.foot, hang.foot);
                for _ in 0..16 {
                    assert!(matches!(
                        s.choose(&[a], rest.foot, work, scale, opts),
                        Step::Idle
                    ));
                }
                let status = s.support(1).unwrap();
                assert_eq!(status.pose, Pose::Hang);
                assert_eq!(status.anchor, 0.25);
                assert!(!status.blocked);
                let right = Options {
                    action: Some(Command::Right),
                    ..opts
                };
                let Step::Move(up) = s.choose(&[a], rest.foot, work, scale, right) else {
                    panic!()
                };
                assert_eq!(up.foot, body);
                assert_eq!(s.pose, Pose::Stand);
                assert!(
                    matches!(s.choose(&[a], up.foot, work, scale, opts), Step::Move(p) if p.walking())
                );
            }
        }
    }

    #[test]
    fn hang_can_take_over_an_unfinished_return_to_the_seat() {
        let body = rect(130., 220., 80., 80.);
        let work = rect(0., 0., 1200., 900.);
        let a = window(1, 100., 300., 300.);
        let mut s = Session::default();
        s.choose(&[a], body, work, 1., prefs());
        let sit = Options {
            action: Some(Command::Sit),
            sit_anchor: Some(0.7),
            ..prefs()
        };
        let Step::Move(old) = s.choose(&[a], body, work, 1., sit) else {
            panic!()
        };
        s.suspend(true);
        let actual = body.at((0., 7.));
        let request = Options {
            follow: false,
            ..grip()
        };
        let Step::Move(p) = s.choose(&[a], actual, work, 1., request) else {
            panic!()
        };
        assert_eq!(p.point, (0., 53.));
        s.missed(old, true);
        assert_eq!(s.support(1).unwrap().pose, Pose::Hang);
    }

    #[test]
    fn missing_or_unusable_hands_keep_the_previous_seat() {
        let work = rect(0., 0., 1200., 900.);
        let a = window(1, 100., 300., 300.);
        let body = rect(130., 220., 80., 80.);
        let mut s = Session::default();
        s.choose(&[a], body, work, 1., prefs());
        let sit = Options {
            action: Some(Command::Sit),
            sit_anchor: Some(0.7),
            ..prefs()
        };
        let Step::Move(seat) = s.choose(&[a], body, work, 1., sit) else {
            panic!()
        };
        for hang_hands in [
            None,
            Some([[0.3, 0.2], [0.3, 0.2]]),
            Some([[0.3, 0.2], [-0.1, 0.2]]),
            Some([[0.3, 0.2], [0.7, f64::NAN]]),
            Some([[0.3, 0.2], [0.7, 0.3]]),
            Some([[0.3, 1.], [0.7, 1.]]),
        ] {
            let command = Options {
                hang_hands,
                ..grip()
            };
            assert!(matches!(
                s.choose(&[a], seat.foot, work, 1., command),
                Step::Idle
            ));
            let status = s.support(1).unwrap();
            assert!(status.blocked && status.pose == Pose::Sit);
            assert_eq!(status.anchor, 0.7);
        }
        assert!(matches!(
            s.choose(&[a], seat.foot, work, 1., grip()),
            Step::Move(_)
        ));
        assert!(!s.support(1).unwrap().blocked);
    }

    #[test]
    fn hanging_checks_the_lower_clearance_and_the_full_window_sweep() {
        let a = window(1, 100., 300., 300.);
        let body = rect(130., 360., 80., 80.);
        let cover = Surface {
            land: false,
            ..window(2, 170., 460., 32.)
        };
        for (all, height, peer) in [
            (vec![a], 490., false),
            (vec![cover, a], 960., false),
            (vec![a], 960., true),
        ] {
            let work = rect(0., 0., 1200., height);
            let mut s = Session::default();
            s.choose(&all, body, work, 1., prefs());
            let step = s.choose_safe(&all, body, work, 1., grip(), |d, _, _| !peer || d.1 <= 0.);
            assert!(matches!(step, Step::Idle));
            let status = s.support(1).unwrap();
            assert!(status.blocked && status.pose == Pose::Stand);
        }
    }

    #[test]
    fn hang_follows_only_when_enabled_and_never_survives_release_or_switch() {
        let work = rect(0., 0., 1200., 900.);
        let a = window(1, 100., 300., 300.);
        let body = rect(130., 220., 80., 80.);
        let moved = Surface {
            rect: a.rect.at((12., -4.)),
            ..a
        };
        for follow in [false, true] {
            let opts = Options {
                follow,
                jump: false,
                ..prefs()
            };
            let attach = || {
                let mut s = Session::default();
                s.choose(&[a], body, work, 1., opts);
                let Step::Move(p) = s.choose(&[a], body, work, 1., grip()) else {
                    panic!()
                };
                (s, p)
            };
            let (mut s, p) = attach();
            let next = s.choose(&[moved], p.foot, work, 1., opts);
            if follow {
                let Step::Move(shift) = next else { panic!() };
                assert_eq!(shift.point, (12., -4.));
                assert_eq!(s.support(1).unwrap().pose, Pose::Hang);
                assert!(matches!(
                    s.choose(&[], shift.foot, work, 1., opts),
                    Step::Lost
                ));
            } else {
                assert!(matches!(next, Step::Lost));
            }
            assert!(s.support(1).is_none());
            let (mut s, p) = attach();
            s.suspend(true);
            assert!(s.depart(1) && !s.depart(1));
            assert!(matches!(s.choose(&[a], p.foot, work, 1., opts), Step::Idle));
            assert!(s.support(1).is_none());
            let (mut s, p) = attach();
            assert!(matches!(
                s.choose(
                    &[a],
                    p.foot,
                    work,
                    1.,
                    Options {
                        revision: 2,
                        ..opts
                    }
                ),
                Step::Lost
            ));
            assert!(s.support(2).is_none() && s.support(1).is_none());
        }
    }

    #[test]
    fn fractional_endpoints_keep_the_real_pixel_and_allow_a_step_inward() {
        for origin in [-1200., 0.] {
            let work = rect(origin, 0., 1200., 900.);
            let a = window(1, origin + 100., 300., 320.);
            for y in [300., 440.] {
                for (end, sign, action) in [
                    (origin + 100., 1., Command::Right),
                    (origin + 340., -1., Command::Left),
                ] {
                    for (scale, gap) in [(1., 0.4), (1.5, 0.6), (1.5, 0.5)] {
                        let body = rect(end - sign * gap, y - 80. - gap, 80., 80.);
                        let (offset, hit) = Supports::new(&[a], body, work)
                            .nearest(28. * scale, |_| true)
                            .unwrap();
                        assert_eq!(offset, (sign, gap.round()));
                        assert_eq!(hit.foot, body.at(offset));
                        assert!(hit.ledge.supports(&[a], hit.foot, work));
                        for follow in [false, true] {
                            let opts = Options {
                                follow,
                                jump: false,
                                ..prefs()
                            };
                            let mut s = Session::default();
                            let Step::Move(p) = s.choose(&[a], body, work, scale, opts) else {
                                panic!()
                            };
                            assert_eq!(p.foot, hit.foot);
                            let actual = body.at((p.point.0.round(), p.point.1.round()));
                            assert!(matches!(
                                s.choose(&[a], actual, work, scale, opts),
                                Step::Idle
                            ));
                            let walk = Options {
                                action: Some(action),
                                ..opts
                            };
                            let Step::Move(step) = s.choose(&[a], actual, work, scale, walk) else {
                                panic!("inward step blocked at {end}")
                            };
                            assert!(step.walking() && sign * step.point.0 > 0.);
                            assert!(step.supported(&[a]));
                        }
                    }
                }
            }
        }
    }

    #[test]
    fn pixel_alignment_does_not_grant_follow_or_cross_an_obstacle() {
        let work = rect(0., 0., 1200., 900.);
        let a = window(1, 100., 300., 320.);
        let body = rect(99.6, 219.5, 80., 80.);
        // Reuse the same right boundary as the support check. Subtracting
        // width and x separately would round a tiny negative residual to -1.
        let flush = rect(339.6, 220., 80.4, 80.);
        let mut s = Session::default();
        assert!(matches!(
            s.choose(&[a], flush, work, 1., prefs()),
            Step::Idle
        ));
        let inward = Options {
            action: Some(Command::Left),
            ..prefs()
        };
        assert!(matches!(s.choose(&[a], flush, work, 1., inward), Step::Move(p) if p.walking()));

        let supports = Supports::new(&[a], body, work);
        // The only legal endpoint requires a full pixel. Check that sweep
        // against peers, even if the ideal target would have cleared them.
        assert!(supports.nearest(28., |d| d.0 < 1.).is_none());
        let narrow = window(2, 100., 300., 80.);
        assert!(Supports::new(&[narrow], body, work)
            .nearest(28., |_| true)
            .is_none());
        let (_, hit) = supports.nearest(28., |_| true).unwrap();
        let cover = Surface {
            land: false,
            ..window(3, 90., 214., 110.)
        };
        for follow in [false, true] {
            let opts = Options {
                follow,
                jump: false,
                ..prefs()
            };
            let mut s = Session::default();
            for shift in [(1., 0.), (0., 1.), (0., -1.)] {
                s.landed(hit, 1);
                let moved = Surface {
                    rect: a.rect.at(shift),
                    ..a
                };
                let result = s.choose(&[moved], hit.foot, work, 1.5, opts);
                if follow {
                    assert!(matches!(result, Step::Move(p) if p.point == shift));
                } else {
                    assert!(matches!(result, Step::Lost));
                }
            }
            s.landed(hit, 1);
            assert!(matches!(
                s.choose(&[cover, a], hit.foot, work, 1.5, opts),
                Step::Lost
            ));
        }
    }

    #[test]
    fn gravity_and_free_placement_prefer_the_nearest_edge_and_allow_an_end_correction() {
        let work = rect(0., 0., 1200., 900.);
        let body = rect(92., 300., 80., 80.);
        let upper = window(1, 100., 220., 500.);
        let lower = window(2, 100., 386., 500.);
        // When the upper window is in front it covers the room
        // above the nearer edge. Reversing Z-order frees both.
        let hidden = Supports::new(&[upper, lower], body, work);
        assert_eq!(
            hidden.nearest(28., |_| true).unwrap().1.ledge.edge,
            Edge::Bottom
        );
        let all = [lower, upper];
        let preview = Supports::new(&all, body, work);
        let (offset, landed) = preview.nearest(28., |_| true).unwrap();
        assert_eq!(offset, (8., 6.));
        let mut s = Session::default();
        let Step::Move(p) = s.choose(&all, body, work, 1., prefs()) else {
            panic!()
        };
        assert_eq!(p.ledge, landed.ledge);
        assert_eq!(p.point, offset);
        assert_eq!(s.support(1).unwrap().edge, Edge::Top);
        use super::super::{
            path::Stage,
            toss::{simulate, Launch, Preset},
        };
        let stage = Stage {
            work,
            scale: 1.,
            obstacles: vec![],
            visit: None,
        };
        let quiet = Launch {
            velocity: [0., 0.],
            preset: Preset::Spring,
            side_impact: Default::default(),
            silhouette: None,
            quota: None,
        };
        let route = simulate(&stage, body, quiet, Some(&preview)).unwrap();
        assert_eq!(route.sample(1.)[0], offset);
        assert_eq!(
            preview.nearest(28., |d| d.1 <= 0.).unwrap().1.ledge.edge,
            Edge::Bottom
        );
    }

    #[test]
    fn leave_is_one_shot_and_manual_pose_is_scoped_to_a_confirmed_revision_and_opening() {
        let work = rect(0., 0., 1200., 900.);
        let body = rect(110., 220., 80., 80.);
        let all = [window(1, 100., 300., 160.), window(2, 290., 300., 180.)];
        for anchor in [None, Some(1.), Some(-1.), Some(1.3), Some(f64::NAN)] {
            let mut s = Session::default();
            s.choose(&all, body, work, 1., prefs());
            let fallback = Options {
                action: Some(Command::Sit),
                sit_anchor: anchor,
                ..prefs()
            };
            assert!(matches!(
                s.choose(&all, body, work, 1., fallback),
                Step::Idle
            ));
            assert_eq!(s.support(1).unwrap().anchor, 1.);
            assert!(s.support(2).is_none());
            assert!(!s.depart(2));
            for _ in 0..20 {
                assert!(matches!(
                    s.choose(&all, body, work, 1., prefs()),
                    Step::Idle
                ));
            }
            assert!(s.depart(1));
            assert!(!s.depart(1));
            s.suspend(false);
            assert!(matches!(
                s.choose(&all, body, work, 1., prefs()),
                Step::Idle
            ));
            assert!(s.support(1).is_none());
            let mut reopened = Session::default();
            reopened.choose(&all, body, work, 1., prefs());
            assert_eq!(reopened.support(1).unwrap().pose, Pose::Stand);
        }
    }

    #[test]
    fn interrupted_sit_rechecks_the_actual_frame_and_lost_support_discards_the_pose() {
        let work = rect(0., 0., 1200., 900.);
        let body = rect(110., 220., 80., 80.);
        let a = window(1, 100., 300., 160.);
        let mut s = Session::default();
        s.choose(&[a], body, work, 1., prefs());
        let sit = Options {
            action: Some(Command::Sit),
            sit_anchor: Some(0.7),
            ..prefs()
        };
        let Step::Move(p) = s.choose(&[a], body, work, 1., sit) else {
            panic!()
        };
        s.suspend(true);
        let Step::Move(resume) = s.choose(
            &[a],
            body.at((0., 7.)),
            work,
            1.,
            Options {
                follow: false,
                jump: false,
                ..prefs()
            },
        ) else {
            panic!()
        };
        assert_eq!(resume.foot, p.foot);
        s.missed(p, false);
        assert_eq!(s.support(1).unwrap().pose, Pose::Sit);
        assert!(matches!(
            s.choose(&[], p.foot, work, 1., prefs()),
            Step::Lost
        ));
        assert!(s.support(1).is_none());
        assert!(matches!(
            s.choose(&[], p.foot, work, 1., prefs()),
            Step::Idle
        ));
        s.choose(&[a], body, work, 1., prefs());
        assert_eq!(s.support(1).unwrap().pose, Pose::Stand);
    }

    #[test]
    fn granting_autonomous_steps_does_not_grant_follow_and_vice_versa() {
        use super::super::{Kind, LedgeCue};
        let work = rect(-1200., 0., 1200., 950.);
        for edge in [Edge::Top, Edge::Bottom] {
            for width in [240., 500.] {
                let surface = window(1, -900., 320., width);
                let y = Ledge { surface, edge }.height();
                let body = rect(-860., y - 80., 80., 80.);
                for follow in [false, true] {
                    for walk in [false, true] {
                        let opts = Options {
                            follow,
                            walk,
                            jump: false,
                            ..prefs()
                        };
                        let mut s = Session::default();
                        let now = Instant::now();
                        s.choose(&[surface], body, work, 1., opts);
                        assert!(s.due(now).is_none());
                        assert!(matches!(
                            s.choose(&[surface], body, work, 1., opts),
                            Step::Idle
                        ));
                        assert!(s.due(now + Duration::from_secs(2)).is_none());
                        let current = match s.choose(&[surface], body, work, 1., opts) {
                            Step::Move(p) if walk => {
                                assert!(p.allowed(true) && !p.allowed(false));
                                assert_eq!(p.duration_ms(), 667);
                                assert_eq!(p.foot.y + p.foot.h, y);
                                assert!(p.point.0 > 0. && p.point.1 == 0.);
                                let cue = LedgeCue::for_motion(&Kind::Perch(p)).unwrap();
                                assert!(cue.walk && !cue.climb && cue.side == Some("right"));
                                p.foot
                            }
                            Step::Idle if !walk => body,
                            _ => panic!("walk preference was not respected"),
                        };
                        let shifted = Surface {
                            rect: surface.rect.at((10., 0.)),
                            ..surface
                        };
                        match s.choose(&[shifted], current, work, 1., opts) {
                            Step::Move(p) if follow => {
                                assert!(!p.walking());
                                assert!((p.point.0 - 10.).abs() < 0.01);
                                assert!(LedgeCue::for_motion(&Kind::Perch(p)).is_none());
                            }
                            Step::Lost if !follow => {}
                            _ => panic!("follow preference was not respected"),
                        }
                    }
                }
            }
        }
    }

    #[test]
    fn a_menu_revokes_the_unfinished_distance_and_reversal_starts_at_the_actual_frame() {
        use super::super::{Kind, LedgeCue};
        let work = rect(0., 0., 1200., 900.);
        let body = rect(320., 220., 80., 80.);
        let surface = window(1, 100., 300., 600.);
        let mut s = Session::default();
        let options = Options {
            follow: false,
            jump: false,
            ..prefs()
        };
        let command = |action| Options {
            action: Some(action),
            ..options
        };
        s.choose(&[surface], body, work, 1., options);
        let Step::Move(run) = s.choose(&[surface], body, work, 1., command(Command::Right)) else {
            panic!()
        };
        assert!(run.walking() && run.allowed(false));
        s.suspend(true);
        let actual = body.at((11., 0.));
        let Step::Move(back) = s.choose(&[surface], actual, work, 1., command(Command::Left))
        else {
            panic!()
        };
        assert_eq!(back.foot, actual.at(back.point));
        let cue = LedgeCue::for_motion(&Kind::Perch(back)).unwrap();
        assert!(cue.walk && cue.side == Some("left"));
        s.missed(run, true);
        assert_eq!(s.perch.unwrap().generation, back.generation);
        s.suspend(true);
        let released = actual.at((-7., 0.));
        assert!(matches!(
            s.choose(&[surface], released, work, 1., command(Command::Stop)),
            Step::Idle
        ));
        assert_eq!(s.perch.unwrap().foot, released);
        assert!(matches!(
            s.choose(&[surface], released, work, 1., options),
            Step::Idle
        ));
        assert!(s.depart(1));
        assert!(matches!(
            s.choose(&[surface], released, work, 1., options),
            Step::Idle
        ));
        assert!(s.support(1).is_none());
    }

    #[test]
    fn stop_restores_a_seat_without_follow_or_an_outdated_horizontal_correction() {
        let work = rect(0., 0., 1200., 900.);
        let body = rect(110., 140., 80., 160.);
        let a = window(1, 100., 300., 320.);
        let mut s = Session::default();
        let opts = Options {
            follow: false,
            walk: true,
            ..prefs()
        };
        let command = |action| Options {
            action: Some(action),
            sit_anchor: Some(0.7),
            ..opts
        };
        s.choose(&[a], body, work, 1., opts);
        let Step::Move(seated) = s.choose(&[a], body, work, 1., command(Command::Sit)) else {
            panic!()
        };
        let Step::Move(stand) = s.choose(&[a], seated.foot, work, 1., command(Command::Right))
        else {
            panic!()
        };
        assert!(!stand.walking());
        assert_eq!(stand.foot, body);
        let Step::Move(run) = s.choose(&[a], stand.foot, work, 1., opts) else {
            panic!()
        };
        assert!(run.walking());
        let Step::Move(rest) = s.choose(&[a], run.foot, work, 1., command(Command::Stop)) else {
            panic!()
        };
        assert_eq!(rest.foot, seated.foot.at(run.point));
        assert_eq!(rest.contact, 0.7);
        s.suspend(true);
        let interim = run.foot.at((0., 9.));
        let Step::Move(resume) = s.choose(&[a], interim, work, 1., opts) else {
            panic!()
        };
        assert_eq!(resume.foot, rest.foot);
        for _ in 0..18 {
            assert!(matches!(
                s.choose(&[a], rest.foot, work, 1., opts),
                Step::Idle
            ));
        }
        assert_eq!(s.support(1).unwrap().pose, Pose::Sit);
    }

    #[test]
    fn narrow_sill_obstruction_and_peer_blocking_do_not_push_the_actor_off_the_window() {
        use super::super::path::Stage;
        let work = rect(0., 0., 1200., 900.);
        let body = rect(110., 220., 80., 80.);
        let a = window(1, 100., 300., 600.);
        let opts = Options {
            follow: false,
            jump: false,
            ..prefs()
        };
        let right = Options {
            action: Some(Command::Right),
            ..opts
        };
        let mut s = Session::default();
        s.choose(&[a], body, work, 1., opts);
        let stage = Stage {
            work,
            scale: 1.,
            obstacles: vec![rect(213., 215., 140., 100.)],
            visit: None,
        };
        let safe = |p, j, c| stage.perch_route(p, j, c).safe(&stage, &[body]);
        let Step::Move(p) = s.choose_safe(&[a], body, work, 1., right, safe) else {
            panic!()
        };
        assert_eq!(p.point, (23., 0.));
        let cover = Surface {
            land: false,
            ..window(2, 111., 218., 4.)
        };
        assert!(p.ledge.supports(&[cover, a], p.foot, work));
        assert!(!p.supported(&[cover, a]));
        s.missed(p, true);
        let actual = body.at((9., 0.));
        assert!(matches!(s.choose(&[a], actual, work, 1., opts), Step::Idle));
        assert_eq!(s.perch.unwrap().foot, actual);
        assert!(s.support(1).unwrap().walk_blocked);
        let narrow = window(1, 119., 300., 86.);
        assert!(matches!(
            s.choose(&[narrow], actual, work, 1., right),
            Step::Idle
        ));
        assert!(s.support(1).unwrap().walk_blocked);
        assert!(matches!(s.choose(&[], actual, work, 1., opts), Step::Lost));
        assert!(matches!(s.choose(&[], actual, work, 1., opts), Step::Idle));
        assert!(s.support(1).is_none());
    }

    #[test]
    fn short_feedback_keeps_the_actual_walk_frame_and_rechecks_the_seat_before_restoring_it() {
        let work = rect(0., 0., 1200., 900.);
        let a = window(1, 100., 350., 640.);
        let body = rect(320., 190., 120., 160.);
        let opts = Options {
            follow: false,
            jump: false,
            ..prefs()
        };
        let command = |action| Options {
            action: Some(action),
            sit_anchor: Some(0.72),
            ..opts
        };
        for survives in [true, false] {
            let mut s = Session::default();
            s.choose(&[a], body, work, 1., opts);
            let Step::Move(seat) = s.choose(&[a], body, work, 1., command(Command::Sit)) else {
                panic!()
            };
            assert!(seat.point.1 > 28.);
            s.hold(1, false);
            s.suspend(false);
            assert_eq!(s.support(1).unwrap().pose, Pose::Sit);
            let Step::Move(stand) = s.choose(&[a], seat.foot, work, 1., command(Command::Right))
            else {
                panic!()
            };
            let Step::Move(walk) = s.choose(&[a], stand.foot, work, 1., opts) else {
                panic!()
            };
            assert!(walk.walking());
            let actual = stand.foot.at((15., 0.));
            s.hold(1, true);
            s.hold(1, false);
            if survives {
                let Step::Move(restored) = s.choose(&[a], actual, work, 1., opts) else {
                    panic!()
                };
                assert_eq!(restored.foot.x, actual.x);
                assert_eq!(restored.contact, 0.72);
                assert_eq!(s.support(1).unwrap().pose, Pose::Sit);
                assert!(!restored.walking());
                s.hold(2, false);
                assert!(s.support(1).is_none());
            } else {
                assert!(matches!(s.choose(&[], actual, work, 1., opts), Step::Lost));
                assert!(s.support(1).is_none());
            }
        }
    }
}
