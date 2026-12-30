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

#[derive(Clone, Copy, Debug)]
pub(crate) struct Perch {
    surface: Surface,
    pub(super) point: (f64, f64),
    pub(crate) jump: bool,
    pub(crate) climb: bool,
    foot: Rect,
    work: Rect,
    generation: u64,
}

// Top to bottom in z order. Any covering window (even one that cannot
// support a pet) removes its span, including the space needed above it.
fn spans(all: &[Surface], index: usize, body: Rect, work: Rect) -> Vec<(f64, f64)> {
    let Surface { rect: r, land, .. } = all[index];
    if !land || r.h < 32. || r.y - body.h < work.y || r.y >= work.y + work.h {
        return vec![];
    }
    let mut free = vec![(r.x.max(work.x), (r.x + r.w).min(work.x + work.w))];
    for cover in &all[..index] {
        let c = cover.rect;
        if c.y > r.y || c.y + c.h <= r.y - body.h {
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
    surface: Surface,
    foot: Rect,
    work: Rect,
}

impl Landing {
    pub(super) fn live(self) -> bool {
        let Some(all) = windows() else { return false };
        let Some(i) = all.iter().position(|v| *v == self.surface) else {
            return false;
        };
        spans(&all, i, self.foot, self.work)
            .iter()
            .any(|(l, h)| *l <= self.foot.x && *h >= self.foot.x + self.foot.w)
    }
}

pub(super) struct Supports {
    visible: Vec<(Surface, f64, f64)>,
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
        for (i, &s) in all.iter().enumerate() {
            for (l, h) in spans(all, i, body, work) {
                visible.push((s, l, h));
            }
        }
        visible.sort_by(|a, b| a.0.rect.y.total_cmp(&b.0.rect.y));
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
        for &(surface, l, h) in &self.visible {
            let y = surface.rect.y - base;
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
                        surface,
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
    fn lose(&mut self) -> Step {
        self.turns = 0;
        if self.perch.take().is_some() {
            Step::Lost
        } else {
            Step::Idle
        }
    }
    fn choose(
        &mut self,
        all: &[Surface],
        body: Rect,
        work: Rect,
        scale: f64,
        prefs: Options,
    ) -> Step {
        let old = self.perch;
        if let Some(previous) = old {
            let Some(i) = all.iter().position(|s| s.id == previous.surface.id) else {
                return self.lose();
            };
            let r = all[i].rect;
            let dx = r.x - previous.surface.rect.x;
            let dy = r.y - previous.surface.rect.y;
            if work != previous.work
                || self.revision != prefs.revision
                || dx.hypot(dy) > 32. * scale
                || (body.x - previous.foot.x).hypot(body.y - previous.foot.y) > 12. * scale
                || (!prefs.follow && (dx != 0. || dy != 0.))
                || (body.w - previous.foot.w).abs() > 8. * scale
                || !spans(all, i, body, work)
                    .iter()
                    .any(|(l, h)| *l <= body.x + dx && *h >= body.x + dx + body.w)
            {
                return self.lose();
            }
            self.turns = self.turns.saturating_add(1);
            if dx != 0. || dy != 0. {
                return self.attach(all[i], body, work, (dx, dy), false, false);
            }
            if !prefs.jump || self.turns < 15 {
                return Step::Idle;
            }
            self.turns = 0;
        }
        let mut best = None;
        let mut nearest = f64::MAX;
        for (i, window) in all.iter().enumerate() {
            if old.is_some_and(|p| p.surface.id == window.id) {
                continue;
            }
            for (l, h) in spans(all, i, body, work) {
                let dx = body.x.clamp(l, (h - body.w).max(l)) - body.x;
                let dy = window.rect.y - body.y - body.h;
                let distance = dx.hypot(dy) / scale;
                let climb = old.is_none() && dy < -24. * scale;
                if (climb && (!prefs.climb || dx.abs() > 36. * scale))
                    || (old.is_none() && !climb && distance > 28.)
                    || distance > if old.is_some() { 168. } else { 112. }
                    || distance >= nearest
                {
                    continue;
                }
                nearest = distance;
                best = Some((*window, (dx, dy), climb));
            }
        }
        let Some((surface, delta, climb)) = best else {
            return Step::Idle;
        };
        self.revision = prefs.revision;
        self.attach(surface, body, work, delta, old.is_some(), climb)
    }
    fn attach(
        &mut self,
        surface: Surface,
        body: Rect,
        work: Rect,
        point: (f64, f64),
        jump: bool,
        climb: bool,
    ) -> Step {
        self.generation = self.generation.wrapping_add(1);
        let p = Perch {
            surface,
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
    let sessions = app.state::<Sessions>();
    let mut guard = sessions.0.lock().unwrap();
    let s = guard.entry(label.into()).or_default();
    if s.last
        .is_some_and(|t| t.elapsed() < Duration::from_millis(500))
    {
        return Step::Idle;
    }
    s.last = Some(Instant::now());
    let Some(all) = windows() else {
        return s.lose();
    };
    let rect = |[x, y, w, h]: [f64; 4]| Rect { x, y, w, h };
    s.choose(&all, rect(body), rect(work), scale, prefs)
}
impl Perch {
    pub(super) fn live(self, app: &AppHandle, label: &str, final_frame: bool) -> bool {
        let sessions = app.state::<Sessions>();
        let mut guard = sessions.0.lock().unwrap();
        let Some(s) = guard.get_mut(label) else {
            return false;
        };
        if s.perch
            .is_none_or(|p| p.generation != self.generation || p.surface != self.surface)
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
        let Some(i) = all.iter().position(|v| *v == self.surface) else {
            return false;
        };
        spans(&all, i, self.foot, self.work)
            .iter()
            .any(|(l, h)| *l <= self.foot.x && *h >= self.foot.x + self.foot.w)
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
            spans(&windows, 2, body, work),
            vec![(-1200., -1040.), (-690., -400.)]
        );
        assert!(spans(&windows, 3, body, work).is_empty());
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
        s.turns = 15;
        let Step::Move(jump) = s.choose(&windows, climb.foot, work, 1., prefs()) else {
            panic!()
        };
        assert!(jump.jump);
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
}
