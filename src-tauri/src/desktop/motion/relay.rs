//! Rehearse both windows before reserving either. Until the meeting sample,
//! the thrown role follows the unmodified native trajectory. The two suffixes
//! are part of the same immutable route, never two concurrent writers.
use super::{
    path::{Rect, Route, Stage, XY},
    toss::{self, Launch},
};
use ai_fairy::social::{Relay, Response};

#[derive(Clone, Copy)]
pub(in crate::desktop) struct Intent {
    pub launch: Launch,
    pub response: Response,
    pub anchors: Option<[XY; 2]>,
}

#[derive(Clone, Debug)]
pub(crate) struct Proposal {
    pub cue: Relay,
    pub anchors: Option<[XY; 2]>,
    pub cost: u64,
    actors: [Rect; 2],
    route: Route,
}

impl Proposal {
    pub(super) fn step(&self, sent: f64, target: f64) -> f64 {
        for at in [self.cue.meet, self.cue.release] {
            let barrier = at as f64 / self.cue.duration as f64;
            if sent < barrier && target >= barrier {
                return barrier;
            }
        }
        target
    }

    pub(super) fn attached(&self, sent: f64) -> bool {
        self.cue.response.attached()
            && (self.cue.meet as f64 / self.cue.duration as f64
                ..=self.cue.release as f64 / self.cue.duration as f64)
                .contains(&sent)
    }

    pub(super) fn approve(&self, stage: &Stage, actors: [Rect; 2]) -> Option<Route> {
        (actors == self.actors && self.route.safe(stage, &actors)).then(|| self.route.clone())
    }
}

fn mul((x, y): XY, f: f64) -> XY {
    (x * f, y * f)
}

fn ease(t: f64) -> f64 {
    t * t * (3. - 2. * t)
}

pub(super) fn predict(stage: &Stage, [a, b]: [Rect; 2], intent: Intent) -> Option<Proposal> {
    let Intent {
        launch,
        response,
        anchors,
    } = intent;
    let scale = stage.scale;
    let solo = toss::plan(stage, a, launch)?;
    let mut flight = solo.flight.clone()?;
    // A paired suffix must not bypass or outlive a reserved window landing.
    if flight.landing.is_some() || flight.seat || flight.bump.is_some() {
        return None;
    }
    let contact = response.attached();
    // Only an earlier, physical catch can supersede an end at the wall.
    if flight.edge.is_some() && !contact {
        return None;
    }
    let [first, second] = if contact {
        anchors?.map(|p| mul(p, scale))
    } else {
        [(a.w / 2., a.h / 2.), (b.w / 2., b.h / 2.)]
    };
    let mut best = None;
    for ms in (180..=flight.ms).step_by(10) {
        let p = solo.sample(ms as f64 / flight.ms as f64)[0];
        let dx = a.x + p.0 + first.0 - b.x - second.0;
        let dy = a.y + p.1 + first.1 - b.y - second.1;
        let dist = dx.hypot(dy) / scale;
        if dist > 250. || (contact && dist > 0.55 * ms as f64) {
            continue;
        }
        let cost = ms + (dist * 3.) as u64;
        if best.is_none_or(|(old, ..): (u64, u64, XY, XY)| old > cost) {
            best = Some((cost, ms, p, (dx, dy)));
        }
    }
    let (cost, meet, caught, reach) = best?;
    if flight.edge.is_some() && meet >= flight.ms {
        return None;
    }
    let side = if a.x < b.x { -1. } else { 1. };
    let release = meet
        + if response == Response::Rescue {
            450
        } else {
            280
        };
    let floor = stage.work.y + stage.work.h - a.h - a.y;
    let end_x = if contact {
        let gap = 18. * scale;
        let left = b.x - gap - a.w;
        let right = b.x + b.w + gap;
        let near = if side < 0. { left } else { right };
        let goal = if response == Response::Return {
            a.x
        } else {
            near
        };
        let goal = if goal + a.w <= b.x || goal >= b.x + b.w {
            goal
        } else {
            near
        };
        goal - a.x
    } else {
        0.
    };
    let after = if contact {
        let length = (floor - caught.1).hypot(end_x - caught.0) / scale;
        ((length / 0.8).ceil() as u64).max(480).div_ceil(10) * 10
    } else {
        flight.ms.saturating_sub(release).max(320)
    };
    let duration = release + after;
    if duration > 4500 {
        return None;
    }
    let mut knots = Vec::new();
    for ms in (0..=duration).step_by(10) {
        let mut p = solo.sample((ms as f64 / flight.ms as f64).min(1.))[0];
        let approach = ease((ms as f64 / meet as f64).min(1.));
        let t = ms.saturating_sub(release) as f64 / after as f64;
        let mut q = (0., 0.);
        if contact {
            q = mul(reach, approach * (1. - ease(t)));
            if ms >= meet {
                let arc = if response == Response::Return {
                    105. * scale
                } else {
                    0.
                };
                p = (
                    caught.0 + (end_x - caught.0) * ease(t),
                    caught.1 + (floor - caught.1) * ease(t) - 4. * arc * t * (1. - t),
                );
            }
        } else {
            if response == Response::Dodge {
                q = (
                    -side * (b.w + 42. * scale).min(200. * scale) * approach * (1. - ease(t)),
                    0.,
                );
            }
            // Preserve a gap on near-direct throws even when the responder
            // stays put. A vertical drop without a safe lane fails closed.
            let gap = 12. * scale;
            if a.x + a.w + gap <= b.x {
                p.0 = p.0.min(b.x - gap - a.w - a.x);
            } else if b.x + b.w + gap <= a.x {
                p.0 = p.0.max(b.x + b.w + gap - a.x);
            }
            if a.at(p).intersects(b.at(q)) {
                return None;
            }
        }
        knots.push((ms as f64 / duration as f64, [p, q]));
    }
    if contact {
        flight.impacts.retain(|ms| *ms < meet);
        flight.walls.retain(|hit| hit.at_ms < meet);
        flight.edge = None;
        flight.hard = false;
        flight.spin = 0;
    }
    flight.ms = duration;
    let route = Route {
        knots,
        lift: false,
        flight: Some(flight),
    };
    route.safe(stage, &[a, b]).then_some(Proposal {
        cue: Relay {
            response,
            meet,
            release,
            duration,
        },
        cost,
        anchors: contact.then_some(anchors).flatten(),
        actors: [a, b],
        route,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::desktop::motion::toss::Preset;

    fn fixture(response: Response) -> (Stage, [Rect; 2], Intent) {
        let stage = Stage {
            work: Rect {
                x: -1600.,
                y: 0.,
                w: 1600.,
                h: 900.,
            },
            scale: 1.,
            obstacles: vec![],
            visit: None,
        };
        let a = Rect {
            x: -1300.,
            y: 80.,
            w: 90.,
            h: 110.,
        };
        let b = if response == Response::Rescue {
            a.at((60., 400.))
        } else {
            a.at((460., 240.))
        };
        let velocity = if response == Response::Rescue {
            [0., 0.]
        } else {
            [1000., 0.]
        };
        (
            stage,
            [a, b],
            Intent {
                response,
                launch: Launch {
                    velocity,
                    preset: Preset::Normal,
                    side_impact: Default::default(),
                    silhouette: None,
                    quota: None,
                },
                anchors: Some([(50., 80.), (40., 55.)]),
            },
        )
    }

    #[test]
    fn only_a_confirmed_earlier_catch_supersedes_a_wall() {
        let (mut stage, actors, mut intent) = fixture(Response::Catch);
        stage.work.w = 960.;
        intent.launch.side_impact = toss::SideImpact::Peek;
        let solo = toss::plan(&stage, actors[0], intent.launch)
            .unwrap()
            .flight
            .unwrap();
        assert!(solo.edge.is_some());
        let proposal = predict(&stage, actors, intent).unwrap();
        assert!(proposal.cue.meet < solo.ms);
        let caught = proposal.route.flight.unwrap();
        assert!(caught.walls.is_empty() && caught.edge.is_none());
        intent.response = Response::Dodge;
        assert!(predict(&stage, actors, intent).is_none());
    }

    #[test]
    fn attached_routes_share_a_position_clock_and_land_without_rethrowing() {
        for response in [Response::Catch, Response::Return, Response::Rescue] {
            let (stage, actors, intent) = fixture(response);
            let [a, b] = actors;
            let plan = predict(&stage, actors, intent).unwrap();
            let route = plan.approve(&stage, actors).unwrap();
            let baseline = toss::plan(&stage, a, intent.launch).unwrap();
            let cue = plan.cue;
            let meet = plan.step(0., 1.);
            assert!(plan.attached(meet));
            assert_eq!(
                plan.step(meet, 1.),
                cue.release as f64 / cue.duration as f64
            );
            for ms in (0..cue.meet).step_by(10) {
                let p = route.sample(ms as f64 / cue.duration as f64)[0];
                let q = baseline.sample(ms as f64 / baseline.flight.as_ref().unwrap().ms as f64)[0];
                assert!((p.0 - q.0).hypot(p.1 - q.1) < 0.001);
            }
            for ms in (cue.meet..=cue.release).step_by(20) {
                let [p, q] = route.sample(ms as f64 / cue.duration as f64);
                assert!((a.x + p.0 + 50. - b.x - q.0 - 40.).abs() < 0.01);
                assert!((a.y + p.1 + 80. - b.y - q.1 - 55.).abs() < 0.01);
            }
            let [p, q] = route.sample(1.);
            assert_eq!(a.at(p).y + a.h, stage.work.h);
            assert_eq!(q, (0., 0.));
            assert!(!a.at(p).intersects(b));
            if response == Response::Return {
                assert_eq!(p.0, 0.);
            }
        }
    }

    #[test]
    fn avoidance_has_no_contact_and_a_blocked_or_replaced_route_is_rejected() {
        for response in [Response::Dodge, Response::Startle] {
            let (mut stage, [a, b], intent) = fixture(response);
            let b = b.at((130., -60.));
            let plan = predict(&stage, [a, b], intent).unwrap();
            assert!(plan.anchors.is_none());
            assert!(plan.approve(&stage, [a, b.at((10., 0.))]).is_none());
            for (_, [p, q]) in &plan.route.knots {
                assert!(!a.at(*p).intersects(b.at(*q)));
                if response == Response::Startle {
                    assert_eq!(*q, (0., 0.));
                }
            }
            stage.obstacles.push(a.at((250., 90.)));
            assert!(plan.approve(&stage, [a, b]).is_none());
            assert!(predict(&stage, [a, b], intent).is_none());
        }
    }
}
