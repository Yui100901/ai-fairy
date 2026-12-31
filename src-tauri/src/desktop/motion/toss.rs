//! Resolve a user's release once in logical units. The window player samples
//! the immutable route at its own frame rate and checks each actual sweep too.
pub(crate) mod preview;
use super::{
    path::{Rect, Route, Stage},
    quota::{Bar, Contact},
    terrain::{Landing, Supports},
};
use serde::{Deserialize, Serialize};

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) enum Preset {
    #[default]
    Normal,
    Heavy,
    Spring,
    Glide,
}

#[derive(Clone, Copy, Debug, Default, Deserialize, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) enum SideImpact {
    #[default]
    Bounce,
    Peek,
    Stop,
}

#[derive(Clone, Copy, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct WallHit {
    pub at_ms: u64,
    pub right: bool,
    incoming: f64,
    outgoing: f64,
}

// Only the component normal to a side wall controls restitution. The launch
// vector is already bounded to 1800 logical px/s, so rebound tops out at 1260.
fn rebound(incoming: f64, hits: usize) -> f64 {
    if hits >= 3 {
        return 0.;
    }
    let magnitude = incoming.abs().min(1800.);
    -incoming.signum() * magnitude * (0.28 + 0.42 * magnitude / 1800.)
}

#[derive(Clone, Copy, Debug)]
pub(crate) struct Launch {
    pub velocity: [f64; 2],
    pub preset: Preset,
    pub side_impact: SideImpact,
    pub silhouette: Option<[f64; 4]>,
    pub quota: Option<Bar>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
pub(crate) struct Progress {
    falling: bool,
    quota: bool,
    hits: usize,
    step: usize,
}

#[derive(Clone, Debug, Serialize)]
pub(crate) struct Flight {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub progress: Option<Progress>,
    #[serde(skip)]
    turns: Vec<(u64, bool)>,
    pub ms: u64,
    pub impacts: Vec<u64>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub walls: Vec<WallHit>,
    #[serde(skip)]
    pub edge: Option<(SideImpact, bool)>,
    pub hard: bool,
    pub spin: i16,
    pub glide: bool,
    #[serde(skip)]
    pub(super) landing: Option<Landing>,
    #[serde(skip)]
    pub(super) seat: bool,
    #[serde(skip)]
    pub(super) bump: Option<u64>,
}

impl Flight {
    pub(super) fn step(&self, sent: f64, target: f64) -> f64 {
        self.walls
            .iter()
            .map(|hit| hit.at_ms as f64 / self.ms as f64)
            .find(|&at| sent < at && at <= target)
            .unwrap_or(target)
    }

    // Only the shared native ticket advances this cursor. Report changes,
    // rather than streaming coordinates to the webview on every frame.
    pub fn observe(&mut self, ms: u64) -> bool {
        let turns = self.turns.partition_point(|t| t.0 <= ms);
        let hits = self.impacts.partition_point(|&time| time <= ms);
        let next = Progress {
            falling: self.turns[turns - 1].1,
            quota: self.bump.is_some_and(|hit| ms >= hit),
            hits,
            step: hits + turns,
        };
        self.progress.replace(next) != Some(next)
    }
}

const STEP: u64 = 10;
const DT: f64 = STEP as f64 / 1000.;
const LIMIT: u64 = 4000;

fn crossing(start: f64, delta: f64, low: f64, high: f64) -> f64 {
    if delta > 0. && start + delta >= high {
        ((high - start) / delta).clamp(0., 1.)
    } else if delta < 0. && start + delta <= low {
        ((low - start) / delta).clamp(0., 1.)
    } else {
        f64::INFINITY
    }
}

pub(super) fn plan(stage: &Stage, body: Rect, launch: Launch) -> Option<Route> {
    let supports = launch
        .silhouette
        .and_then(|local| Supports::read(local, body, stage.work, stage.scale));
    simulate(stage, body, launch, supports.as_ref())
}

pub(super) fn simulate(
    stage: &Stage,
    body: Rect,
    launch: Launch,
    supports: Option<&Supports>,
) -> Option<Route> {
    simulate_with(stage, body, launch, supports, rebound)
}

fn simulate_with(
    stage: &Stage,
    body: Rect,
    launch: Launch,
    supports: Option<&Supports>,
    reflect: fn(f64, usize) -> f64,
) -> Option<Route> {
    let [mut vx, mut vy] = launch.velocity;
    if !stage.clear(body, body) || !vx.is_finite() || !vy.is_finite() {
        return None;
    }
    let (gravity, bounce, turn) = match launch.preset {
        Preset::Normal => (2250., 0.29, 360),
        Preset::Heavy => (3300., 0.10, 0),
        Preset::Spring => (1950., 0.55, 360),
        Preset::Glide => (1400., 0., 0),
    };
    let glide = launch.preset == Preset::Glide;
    let factor = (vx.hypot(vy) / 1800.).max(1.);
    vx /= factor;
    vy = (vy / factor).max(-1100.);
    let dir = vx.signum() as i16;
    let (mut x, mut y) = (0., 0.);
    let unit = stage.scale;
    let left = (stage.work.x - body.x) / unit;
    let right = (stage.work.x + stage.work.w - body.w - body.x) / unit;
    let top = (stage.work.y - body.y) / unit;
    let floor = (stage.work.y + stage.work.h - body.h - body.y) / unit;
    if left > right || top > floor {
        return None;
    }
    let mut knots = vec![(0., [(0., 0.); 2])];
    let mut impacts = Vec::new();
    let mut walls = Vec::new();
    let mut edge = None;
    let mut turns = vec![(0, vy >= 0.)];
    let mut peak: f64 = 0.;
    let mut bump = None;
    let mut seat = false;
    let mut last = body;
    for ms in (STEP..=LIMIT).step_by(STEP as usize) {
        let mut hit = false;
        let horizontal = vx;
        let dx = horizontal * DT;
        vy += gravity * DT;
        if glide && vy > 400. {
            vy = 400.;
            vx *= 0.986;
        }
        let dy = vy * DT;
        // Cut the sweep at the first desktop boundary. A visible strip or
        // ledge crossed before (or exactly at) that point gets first refusal.
        let tx = crossing(x, dx, left, right);
        let ty = crossing(y, dy, top, floor);
        let t = tx.min(ty).min(1.);
        let from = (x * unit, y * unit);
        let to = (
            (x + dx * t).clamp(left, right) * unit,
            (y + dy * t).clamp(top, floor) * unit,
        );
        let gentle = ms == STEP && launch.velocity == [0., 0.];
        let quota = launch
            .quota
            .filter(|_| bump.is_none())
            .and_then(|bar| bar.crossing(body.at(from), body.at(to), gentle))
            .filter(|(_, target)| stage.clear(last, body.at((to.0, *target - body.y))));
        let ledge = supports.and_then(|s| {
            if gentle {
                if let Some(contact) = s.nearest(28. * unit, |d| stage.clear(last, body.at(d))) {
                    return Some(contact);
                }
            }
            s.crossing(from, to)
                .filter(|(p, _)| stage.clear(last, body.at(*p)))
        });
        let mut landing = None;
        let mut landed = false;
        if let Some((contact, target)) = quota.filter(|(_, target)| {
            ledge
                .as_ref()
                .is_none_or(|(d, _)| (*target - body.y - from.1).abs() <= (d.1 - from.1).abs())
        }) {
            let distance = target - body.y - from.1;
            let fraction = if dy == 0. {
                0.
            } else {
                (distance / (dy * unit)).clamp(0., t)
            };
            x = (x + dx * fraction).clamp(left, right);
            y = (target - body.y) / unit;
            match contact {
                Contact::Top => {
                    landed = true;
                    seat = true;
                }
                Contact::Bottom => {
                    bump = Some(ms);
                    vy = vy.abs() * 0.3;
                    hit = true;
                }
            }
        } else if let Some((offset, support)) = ledge {
            x = offset.0 / unit;
            y = offset.1 / unit;
            landing = Some(support);
            peak = peak.max(vy);
            landed = true;
        } else {
            x = (x + dx * t).clamp(left, right);
            y = (y + dy * t).clamp(top, floor);
            if tx == t {
                let at_right = horizontal > 0.;
                x = if at_right { right } else { left };
                if launch.side_impact == SideImpact::Bounce {
                    vx = reflect(horizontal, impacts.len());
                    // Keep the original vertical integration on an ordinary
                    // bounce. A second contact must wait for its own sweep.
                    let tail = (to.0, from.1 + dy * unit);
                    let near_bar = launch.quota.filter(|_| bump.is_none()).is_some_and(|bar| {
                        bar.crossing(body.at(to), body.at(tail), false).is_some()
                    });
                    let near_ledge = supports.is_some_and(|s| s.crossing(to, tail).is_some());
                    if !ty.is_finite() && !near_bar && !near_ledge {
                        y = from.1 / unit + dy;
                    }
                    hit = true;
                } else {
                    vx = 0.;
                    vy = 0.;
                    edge = Some((launch.side_impact, at_right));
                }
                walls.push(WallHit {
                    at_ms: ms,
                    right: at_right,
                    incoming: horizontal,
                    outgoing: vx,
                });
            }
            // At an exact corner, stop/peek terminates once; a rebound can
            // reflect both components but emits only one impact.
            if ty == t && edge.is_none() {
                if dy < 0. {
                    y = top;
                    vy = -vy * 0.16;
                    hit = true;
                } else {
                    y = floor;
                    peak = peak.max(vy);
                    if vy * bounce > 140. && impacts.len() < 3 {
                        vy *= -bounce;
                        vx *= if launch.preset == Preset::Spring {
                            0.68
                        } else {
                            0.52
                        };
                        hit = true;
                    } else {
                        landed = true;
                    }
                }
            }
        }
        if turns.last().is_some_and(|t| t.1 != (vy >= 0.)) {
            turns.push((ms, vy >= 0.));
        }
        if hit && impacts.len() < 4 {
            impacts.push(ms);
        }
        // Native positions are integers. Reject a blocked route before any
        // frame is sent, including when rounding would cross a narrow zone.
        let offset = ((x * unit).round(), (y * unit).round());
        let next = body.at(offset);
        if !stage.clear(last, next) {
            return None;
        }
        last = next;
        // Settle near-edge placements without a bounce or a one-frame jump.
        let ms = if gentle && (landing.is_some() || seat) {
            140
        } else {
            ms
        };
        knots.push((ms as f64, [offset, (0., 0.)]));
        if landed || edge.is_some() {
            for (t, _) in &mut knots {
                *t /= ms as f64;
            }
            return Some(Route {
                knots,
                lift: false,
                flight: Some(Flight {
                    progress: None,
                    turns,
                    ms,
                    impacts,
                    walls,
                    edge,
                    hard: edge.is_none() && !seat && peak > 1000.,
                    seat,
                    bump,
                    spin: if edge.is_none() && ms > 480 && launch.velocity[0].abs() >= 650. {
                        turn * dir
                    } else {
                        0
                    },
                    glide,
                    landing,
                }),
            });
        }
    }
    None
}

#[cfg(test)]
mod tests {
    use super::*;

    fn desktop(scale: f64) -> (Stage, Rect) {
        let work = Rect {
            x: -2100.,
            y: -120.,
            w: 1200. * scale,
            h: 850. * scale,
        };
        let pet = Rect {
            x: work.x + 720. * scale,
            y: work.y + 110. * scale,
            w: 110. * scale,
            h: 120. * scale,
        };
        (
            Stage {
                work,
                scale,
                obstacles: vec![],
                visit: None,
            },
            pet,
        )
    }

    fn run(stage: &Stage, pet: Rect, preset: Preset, velocity: [f64; 2]) -> Route {
        plan(
            stage,
            pet,
            Launch {
                preset,
                velocity,
                side_impact: Default::default(),
                silhouette: None,
                quota: None,
            },
        )
        .unwrap()
    }

    fn throw(pet: Rect, stage: &Stage, velocity: [f64; 2], side_impact: SideImpact) -> Route {
        plan(
            stage,
            pet,
            Launch {
                preset: Preset::Normal,
                velocity,
                side_impact,
                silhouette: None,
                quota: None,
            },
        )
        .unwrap()
    }

    #[test]
    fn rehearsal_and_native_release_share_contact_and_final_samples() {
        #[derive(Deserialize)]
        #[serde(rename_all = "camelCase")]
        struct Case {
            preset: Preset,
            speed: f64,
            height: f64,
            at_ms: u64,
            incoming: f64,
            outgoing: f64,
            stop_height: f64,
            land_ms: u64,
            land_x: f64,
        }
        let fixtures: Vec<Case> =
            serde_json::from_str(include_str!("../../../../src/play/sideImpact.fixture.json"))
                .unwrap();
        let stage = Stage {
            work: Rect {
                x: 0.,
                y: 0.,
                w: 1200.,
                h: 700.,
            },
            scale: 1.,
            obstacles: vec![],
            visit: None,
        };
        for c in fixtures {
            let body = Rect {
                x: 550.,
                y: 600. - c.height,
                w: 100.,
                h: 100.,
            };
            for side_impact in [SideImpact::Bounce, SideImpact::Peek, SideImpact::Stop] {
                let route = plan(
                    &stage,
                    body,
                    Launch {
                        preset: c.preset,
                        velocity: [c.speed, -0.4 * c.speed.abs()],
                        side_impact,
                        silhouette: None,
                        quota: None,
                    },
                )
                .unwrap();
                let flight = route.flight.as_ref().unwrap();
                let hit = flight.walls[0];
                assert_eq!(hit.at_ms, c.at_ms);
                assert!((hit.incoming - c.incoming).abs() < 1e-6);
                let (x, y) = route.sample(1.)[0];
                if side_impact == SideImpact::Bounce {
                    assert!((hit.outgoing - c.outgoing).abs() < 1e-6);
                    assert_eq!(flight.ms, c.land_ms);
                    assert_eq!((x, y), (c.land_x, c.height));
                    assert!(flight.edge.is_none());
                } else {
                    assert_eq!(flight.ms, c.at_ms);
                    assert_eq!(hit.outgoing, 0.);
                    assert_eq!(flight.edge, Some((side_impact, c.speed > 0.)));
                    assert_eq!((x, c.height - y), (550. * c.speed.signum(), c.stop_height));
                }
            }
        }
    }

    #[test]
    fn wall_strength_depends_only_on_horizontal_speed_and_is_bounded() {
        let (stage, pet) = desktop(1.);
        for side in [-1., 1.] {
            let at = pet.at((if side < 0. { -719. } else { 369. }, 0.));
            let launch = |speed: f64, vy: f64| {
                throw(at, &stage, [speed * side, vy], SideImpact::Bounce)
                    .flight
                    .unwrap()
            };
            let light = launch(100., 700.);
            let graze = launch(100., 1700.);
            let heavy = launch(1800., 0.);
            let first = light.walls[0];
            assert_eq!(first.right, side > 0.);
            assert_eq!(first.incoming, 100. * side);
            assert_eq!(first.outgoing, graze.walls[0].outgoing);
            assert!(first.outgoing * side < 0. && first.outgoing.abs() < 32.);
            assert_eq!(heavy.walls[0].outgoing, -1260. * side);
            let barrier = light.step(0., 0.9);
            assert_eq!(barrier, 10. / light.ms as f64);
            assert_eq!(light.step(barrier, 0.9), 0.9);
        }
        let (mut stage, pet) = desktop(1.);
        stage.work.x = pet.x - 4.;
        stage.work.w = pet.w + 8.;
        let flight = throw(pet, &stage, [1800., 0.], SideImpact::Bounce)
            .flight
            .unwrap();
        assert_eq!(flight.walls.len(), 4);
        assert_eq!(flight.walls.last().unwrap().outgoing, 0.);
        for pair in flight.walls.windows(2) {
            assert_ne!(pair[0].right, pair[1].right);
            assert!(pair[1].outgoing.abs() < pair[0].outgoing.abs());
        }
    }

    #[test]
    fn wall_finish_stays_at_first_contact_height_and_settles_a_corner_once() {
        for scale in [1., 2.] {
            let (stage, pet) = desktop(scale);
            for strategy in [SideImpact::Peek, SideImpact::Stop] {
                for side in [-1., 1.] {
                    let at = pet.at(((if side < 0. { -715. } else { 365. }) * scale, 0.));
                    let launch = |dy: f64, vy: f64| {
                        throw(
                            at.at((0., dy * scale)),
                            &stage,
                            [1000. * side, vy],
                            strategy,
                        )
                    };
                    for dy in [0., 615.] {
                        let route = launch(dy, 977.5);
                        assert_eq!(route.sample(1.)[0], (5. * scale * side, 5. * scale));
                        let flight = route.flight.unwrap();
                        assert_eq!(flight.ms, 10);
                        assert_eq!(flight.edge, Some((strategy, side > 0.)));
                        assert!(!flight.hard && flight.spin == 0 && flight.impacts.is_empty());
                        assert_eq!(flight.walls[0].outgoing, 0.);
                    }
                    let floor = launch(619., 300.).flight.unwrap();
                    assert!(floor.walls.is_empty() && floor.edge.is_none());
                }
            }
        }
    }

    #[test]
    fn dropped_and_delayed_frames_agree_at_rest_across_dpi() {
        for scale in [1., 1.5, 2.] {
            let (stage, pet) = desktop(scale);
            let drop = run(&stage, pet, Preset::Normal, [0., 0.]);
            assert_eq!(drop.sample(1.)[0], (0., 620. * scale));
            let fling = run(&stage, pet, Preset::Spring, [1750., -850.]);
            assert!(fling.sample(0.02)[0].1 < 0.);
            let info = fling.flight.as_ref().unwrap();
            assert!(!info.impacts.is_empty() && info.impacts.len() <= 4 && info.ms <= LIMIT);
            for gap in [16, 33, 112] {
                let mut last = pet;
                for elapsed in (0..info.ms).step_by(gap).chain([info.ms]) {
                    let current = pet.at(fling.sample(elapsed as f64 / info.ms as f64)[0]);
                    assert!(stage.clear(last, current));
                    last = current;
                }
                assert_eq!(last, pet.at(fling.sample(1.)[0]));
                assert_eq!(last.y + pet.h, stage.work.y + stage.work.h);
            }
        }
    }

    #[test]
    fn cues_follow_confirmed_turns_and_collisions_only() {
        let (stage, pet) = desktop(1.);
        let mut throw = run(&stage, pet, Preset::Spring, [0., -400.])
            .flight
            .unwrap();
        assert!(throw.observe(0));
        assert!(!throw.progress.unwrap().falling);
        assert!(!throw.observe(0));
        let impact = throw.impacts[0];
        assert!(throw.observe(impact - 1));
        assert!(throw.progress.unwrap().falling);
        assert_eq!(throw.progress.unwrap().hits, 0);
        assert!(throw.observe(impact));
        assert!(!throw.progress.unwrap().falling);
        assert_eq!(throw.progress.unwrap().hits, 1);
        assert!(!throw.observe(impact));
        let mut drop = run(&stage, pet, Preset::Normal, [0., 0.]).flight.unwrap();
        assert!(drop.observe(0));
        assert!(drop.progress.unwrap().falling);
        assert_eq!(drop.progress.unwrap().hits, 0);
    }

    #[test]
    fn glide_stops_gently_and_heavy_falls_hard() {
        let (stage, pet) = desktop(1.);
        let glide = run(&stage, pet, Preset::Glide, [900., 0.]).flight.unwrap();
        let heavy = run(&stage, pet, Preset::Heavy, [900., 0.]).flight.unwrap();
        assert!(!glide.hard && glide.glide && glide.ms > heavy.ms && heavy.hard);
        assert_eq!(glide.spin, 0);
        let near = pet.at((0., 619.));
        let gentle = run(&stage, near, Preset::Normal, [0., 0.]).flight.unwrap();
        assert!(!gentle.hard && gentle.impacts.is_empty());
        assert!(gentle.ms < 100);
    }

    #[test]
    fn blocked_sweep_and_stale_geometry_never_arm_a_flight() {
        let (mut stage, pet) = desktop(1.);
        let launch = Launch {
            velocity: [0., 0.],
            preset: Preset::Normal,
            side_impact: Default::default(),
            silhouette: None,
            quota: None,
        };
        stage.obstacles.push(Rect {
            x: pet.x + pet.w - 1.,
            y: pet.y + 350.,
            w: 1.,
            h: 1.,
        });
        assert!(plan(&stage, pet, launch).is_none());
        stage.obstacles.clear();
        assert!(plan(
            &stage,
            pet,
            Launch {
                velocity: [f64::NAN, 0.],
                ..launch
            }
        )
        .is_none());
        stage.work.w = 90.;
        assert!(plan(&stage, pet, launch).is_none());
        stage.work.w = 0.;
        assert!(plan(&stage, pet, launch).is_none());
    }
}
