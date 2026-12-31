//! Resolve a user's release once in logical units. The window player samples
//! the immutable route at its own frame rate and checks each actual sweep too.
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

#[derive(Clone, Copy, Debug)]
pub(crate) struct Launch {
    pub velocity: [f64; 2],
    pub preset: Preset,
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
    let mut turns = vec![(0, vy >= 0.)];
    let mut peak: f64 = 0.;
    let mut bump = None;
    let mut seat = false;
    let mut last = body;
    for ms in (STEP..=LIMIT).step_by(STEP as usize) {
        let mut hit = false;
        x += vx * DT;
        if x < left || x > right {
            x = x.clamp(left, right);
            vx = if impacts.len() >= 3 { 0. } else { -vx * 0.32 };
            hit = true;
        }
        vy += gravity * DT;
        if glide && vy > 400. {
            vy = 400.;
            vx *= 0.986;
        }
        y += vy * DT;
        if y < top {
            y = top;
            vy = -vy * 0.16;
            hit = true;
        }
        let mut landed = false;
        let gentle = ms == STEP && launch.velocity == [0., 0.];
        let from = (last.x - body.x, last.y - body.y);
        let to = ((x * unit).round(), (y.min(floor) * unit).round());
        let mut landing = None;
        let quota = launch
            .quota
            .filter(|_| bump.is_none())
            .and_then(|bar| bar.crossing(last, body.at(to), gentle))
            .filter(|(_, y)| stage.clear(last, body.at((to.0, *y - body.y))));
        if let Some((contact, target)) = quota {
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
        } else if let Some((offset, support)) = supports.and_then(|s| {
            if gentle {
                if let Some(contact) = s.nearest(28. * unit, |d| stage.clear(last, body.at(d))) {
                    return Some(contact);
                }
            }
            s.crossing(from, to)
                .filter(|(p, _)| stage.clear(last, body.at(*p)))
        }) {
            x = offset.0 / unit;
            y = offset.1 / unit;
            landing = Some(support);
            peak = peak.max(vy);
            landed = true;
        } else if y >= floor {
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
        if landed {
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
                    hard: !seat && peak > 1000.,
                    seat,
                    bump,
                    spin: if ms > 480 && launch.velocity[0].abs() >= 650. {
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
                silhouette: None,
                quota: None,
            },
        )
        .unwrap()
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
