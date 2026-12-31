//! All geometry in physical desktop pixels. The planner checks swept windows,
//! not just their centres, and never shrinks a route past a forbidden region.
use super::{Kind, Point};

pub(super) type XY = (f64, f64);
type Pair = [XY; 2];
type Knots = Vec<(f64, Pair)>;
const REST: Pair = [(0., 0.); 2];

#[derive(Clone, Copy, Debug, PartialEq)]
pub(super) struct Rect {
    pub x: f64,
    pub y: f64,
    pub w: f64,
    pub h: f64,
}

impl Rect {
    fn valid(self) -> bool {
        self.x.is_finite()
            && self.y.is_finite()
            && self.w > 0.
            && self.h > 0.
            && (self.x + self.w).is_finite()
            && (self.y + self.h).is_finite()
    }

    pub fn at(self, offset: XY) -> Self {
        Self {
            x: self.x + offset.0,
            y: self.y + offset.1,
            ..self
        }
    }

    fn centre(self) -> XY {
        (self.x + self.w * 0.5, self.y + self.h * 0.5)
    }

    pub fn point(self) -> Point {
        Point::new(self.x.round() as i32, self.y.round() as i32)
    }

    pub(super) fn contains(self, child: Self) -> bool {
        self.x <= child.x
            && self.y <= child.y
            && self.x + self.w >= child.x + child.w
            && self.y + self.h >= child.y + child.h
    }

    pub(super) fn intersects(self, other: Self) -> bool {
        self.x < other.x + other.w
            && self.y < other.y + other.h
            && self.x + self.w > other.x
            && self.y + self.h > other.y
    }

    pub(super) fn sweep(self, other: Self) -> Self {
        Self {
            x: self.x.min(other.x).floor(),
            y: self.y.min(other.y).floor(),
            w: (self.x.max(other.x) + self.w).ceil() - self.x.min(other.x).floor(),
            h: (self.y.max(other.y) + self.h).ceil() - self.y.min(other.y).floor(),
        }
    }
}

#[derive(Clone, Debug)]
pub(super) struct Route {
    pub(super) knots: Knots,
    pub(super) flight: Option<super::toss::Flight>,
    pub lift: bool,
}

impl Route {
    pub fn sample(&self, fraction: f64) -> Pair {
        for edge in self.knots.windows(2) {
            let [(t0, from), (t1, to)] = edge else {
                unreachable!()
            };
            if fraction <= *t1 {
                let u = ((fraction - t0) / (t1 - t0)).clamp(0., 1.);
                let u = if self.flight.is_some() {
                    u
                } else {
                    u * u * (3. - 2. * u)
                };
                return std::array::from_fn(|i| {
                    (
                        from[i].0 + (to[i].0 - from[i].0) * u,
                        from[i].1 + (to[i].1 - from[i].1) * u,
                    )
                });
            }
        }
        self.knots.last().unwrap().1
    }

    pub(super) fn safe(&self, stage: &Stage, actors: &[Rect]) -> bool {
        self.knots.windows(2).all(|edge| {
            actors
                .iter()
                .enumerate()
                .all(|(i, &body)| stage.clear(body.at(edge[0].1[i]), body.at(edge[1].1[i])))
        })
    }
}

pub(super) struct Stage {
    pub work: Rect,
    pub scale: f64,
    pub obstacles: Vec<Rect>,
    pub visit: Option<Rect>,
}

impl Stage {
    pub fn bystander(&mut self, window: Rect, same_screen: bool, visit: bool) {
        if visit && same_screen {
            self.visit = Some(window);
        }
        // A window assigned to an adjacent monitor can straddle this work
        // area. Its entire physical rectangle remains an obstacle.
        self.obstacles.push(window);
    }

    // Only a release may start a few CSS pixels outside this work area.
    // Its one inward segment stays in the original footprint plus the
    // clamped window. Check the entire sweep, including the off-screen part.
    pub(super) fn toss_start(&self, from: Rect) -> Option<Rect> {
        let to = self.reentry(from)?;
        ((from.x - to.x).hypot(from.y - to.y) <= 8. * self.scale).then_some(to)
    }

    // A later layout recovery may also have to bring back a more distant
    // release. It must pass exactly the same full-window occupancy checks.
    pub(super) fn reentry(&self, from: Rect) -> Option<Rect> {
        if !from.valid() || !self.work.valid() || from.w > self.work.w || from.h > self.work.h {
            return None;
        }
        let work = self.work;
        let to = Rect {
            x: from.x.clamp(work.x, work.x + (work.w - from.w)),
            y: from.y.clamp(work.y, work.y + (work.h - from.h)),
            ..from
        };
        let swept = from.sweep(to);
        (self.clear(to, to) && self.obstacles.iter().all(|r| !r.intersects(swept))).then_some(to)
    }

    pub fn clear(&self, from: Rect, to: Rect) -> bool {
        // Floating-point min/max can discard a NaN. Reject unknown geometry
        // before constructing a swept box or rounding a native position.
        if !self.scale.is_finite()
            || self.scale <= 0.
            || !self.work.valid()
            || !from.valid()
            || !to.valid()
            || from.w != to.w
            || from.h != to.h
        {
            return false;
        }
        let swept = from.sweep(to);
        self.work.contains(swept)
            && self
                .obstacles
                .iter()
                .all(|r| r.valid() && !r.intersects(swept))
    }

    // Evaluate candidates with the exact same swept window as the player.
    pub(super) fn perch_route(&self, (x, y): XY, jump: bool, climb: bool) -> Route {
        let middle = if climb {
            (0., y * 0.8)
        } else if jump {
            (x * 0.5, y.min(0.) - 36. * self.scale)
        } else {
            (x * 0.5, y * 0.5)
        };
        Route {
            knots: vec![
                (0., REST),
                (0.5, [middle, (0., 0.)]),
                (1., [(x, y), (0., 0.)]),
            ],
            flight: None,
            lift: false,
        }
    }

    pub fn plan(&self, actors: &[Rect], kind: &Kind, home: XY, seed: u8) -> Option<Route> {
        if !home.0.is_finite() || !home.1.is_finite() || self.visit.is_some_and(|r| !r.valid()) {
            return None;
        }
        let side = if seed & 1 == 0 { 1. } else { -1. };
        let options = match (actors, kind) {
            ([_], Kind::Perch(p)) => {
                let route = self.perch_route(p.point, p.jump, p.climb);
                return route.safe(self, actors).then_some(route);
            }
            ([a, b], Kind::Relay(proposal)) => return proposal.approve(self, [*a, *b]),
            ([a], Kind::Toss(grip)) => return super::toss::plan(self, *a, *grip),
            ([a], Kind::Wander { .. } | Kind::Flee { .. } | Kind::Escape) => {
                self.steps(*a, kind, home, side)?
            }
            ([a, b], _) => self.paired(*a, *b, kind, side)?,
            _ => return None,
        };
        options
            .into_iter()
            .map(|knots| Route {
                knots,
                flight: None,
                lift: matches!(kind, Kind::Lift { .. }),
            })
            .find(|route| route.safe(self, actors))
    }

    fn steps(&self, a: Rect, kind: &Kind, home: XY, side: f64) -> Option<Vec<Knots>> {
        let mut options = Vec::new();
        let stride = a.w * 0.68;
        let (x, y) = a.centre();
        let mut moves = Vec::new();
        if let Kind::Flee { x: px, y: py } = kind {
            let dx = x - a.x - px * self.scale;
            let dy = y - a.y - py * self.scale;
            let length = dx.hypot(dy);
            if !length.is_finite() {
                return None;
            }
            if length > 1. {
                moves.push((stride * dx / length, stride * dy / length));
                // A corner can block the diagonal, but never sidestep
                // towards the cursor or move across a blocked edge.
                if dx.abs() > 1. {
                    moves.push((stride * dx.signum(), 0.));
                }
                if dy.abs() > 1. {
                    moves.push((0., stride * dy.signum()));
                }
            } else {
                moves.extend([(side * stride, 0.), (-side * stride, 0.)]);
            }
        } else {
            if let (Kind::Wander { .. }, Some(friend)) = (kind, self.visit) {
                let (tx, ty) = friend.centre();
                let distance = (tx - x).hypot(ty - y);
                let gap = (tx - x).abs() - (a.w + friend.w) * 0.5;
                let step = stride.min(gap - 0.08 * a.w);
                if step > 4. * self.scale && distance < 3. * a.w {
                    moves.push((step * (tx - x) / distance, step * (ty - y) / distance));
                }
            }
            moves.extend([(side * stride, 0.), (-side * stride, 0.)]);
        }
        for delta in moves {
            let next = a.at(delta);
            if (next.x - home.0).hypot(next.y - home.1) <= a.w * 1.5 {
                options.push(vec![(0., REST), (1., [delta, (0., 0.)])]);
            }
        }
        Some(options)
    }

    fn paired(&self, a: Rect, b: Rect, kind: &Kind, side: f64) -> Option<Vec<Knots>> {
        let mut options = Vec::new();
        let (x, y) = a.centre();
        let (bx, by) = b.centre();
        let direction = if bx >= x { 1. } else { -1. };
        let step = 0.5 * a.w.min(b.w);
        let feet = ((a.y + a.h) - (b.y + b.h)).abs();
        let level = feet <= 0.30 * a.h.min(b.h);
        match kind {
            Kind::Retreat => {
                let len = (bx - x).hypot(by - y);
                let delta = if len > 1. {
                    (step * (bx - x) / len, step * (by - y) / len)
                } else {
                    (step * direction, 0.)
                };
                let back = [(0., 0.), delta];
                options.push(vec![
                    (0., REST),
                    (0.28, REST),
                    (0.52, back),
                    (0.70, back),
                    (1., REST),
                ]);
            }
            Kind::Chase if level => {
                let run = (1.5 * step * direction, 0.);
                options.push(vec![
                    (0., REST),
                    (0.22, REST),
                    (0.40, [(0., 0.), run]),
                    (0.57, [run, run]),
                    (0.74, [(0., 0.), run]),
                    (1., REST),
                ]);
            }
            Kind::Nuzzle if level => {
                let nudge = ((bx - x).abs() - (a.w + b.w) * 0.34) * 0.5;
                if nudge > 0. && nudge <= step {
                    let touch = [(direction * nudge, 0.), (-direction * nudge, 0.)];
                    options.push(vec![(0., REST), (0.42, touch), (0.63, touch), (1., REST)]);
                }
            }
            Kind::Fly => {
                for sign in [side, -side] {
                    let alongside = [(sign * step, -0.55 * step), (sign * step, 0.)];
                    options.push(vec![
                        (0., REST),
                        (0.16, REST),
                        (0.5, alongside),
                        (0.82, REST),
                        (1., REST),
                    ]);
                }
            }
            Kind::Lift { from, to } => {
                for (r, p) in [(a, from), (b, to)] {
                    if !(0.0..=r.w).contains(&(p.0 * self.scale))
                        || !(0.0..=r.h).contains(&(p.1 * self.scale))
                    {
                        return None;
                    }
                }
                let align = (
                    b.x - a.x + (to.0 - from.0) * self.scale,
                    b.y - a.y + (to.1 - from.1) * self.scale,
                );
                if align.0.hypot(align.1) > 2.0 * a.w.max(b.w) {
                    return None;
                }
                // Contact, lift and land share one clock and one arc.
                // Both windows stop at each handshake before continuing.
                let together = |dx, dy| [(align.0 + dx, align.1 + dy), (dx, dy)];
                let dock = together(0., 0.);
                for sign in [side, -side] {
                    let arc = together(step * sign, -step * 0.75);
                    options.push(vec![
                        (0., REST),
                        (0.20, REST),
                        (0.33, dock),
                        (0.36, dock),
                        (0.53, arc),
                        (0.72, dock),
                        (0.79, dock),
                        (1., REST),
                    ]);
                }
            }
            _ => return None,
        }
        Some(options)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    fn stage() -> Stage {
        Stage {
            work: Rect {
                x: -1500.,
                y: 30.,
                w: 1500.,
                h: 900.,
            },
            scale: 1.5,
            obstacles: Vec::new(),
            visit: None,
        }
    }
    fn pet(x: f64) -> Rect {
        Rect {
            x,
            y: 450.,
            w: 180.,
            h: 190.,
        }
    }

    #[test]
    fn only_small_inward_toss_corrections_can_cross_the_work_boundary() {
        for scale in [1., 1.5, 2.] {
            let mut area = stage();
            area.scale = scale;
            for (x, y, tx, ty) in [
                (-1500. - 6. * scale, 450., -1500., 450.),
                (-180. + 6. * scale, 450., -180., 450.),
                (-800., 30. - 6. * scale, -800., 30.),
                (-800., 740. + 6. * scale, -800., 740.),
            ] {
                let from = Rect { y, ..pet(x) };
                let target = Rect { y: ty, ..pet(tx) };
                assert!(!area.clear(from, target));
                assert_eq!(area.toss_start(from), Some(target));
                area.bystander(Rect { x, y, w: 1., h: 1. }, false, false);
                assert!(area.toss_start(from).is_none());
                area.obstacles.clear();
            }
            assert!(area.toss_start(pet(-1500. - 9. * scale)).is_none());
            assert!(area.toss_start(pet(f64::NAN)).is_none());
            let from = pet(-1500. - 4. * scale);
            let entry = area.toss_start(from).unwrap();
            // Also reject a newly blocked target on the second live check.
            area.bystander(
                Rect {
                    x: entry.x + 179.,
                    y: entry.y,
                    w: 2.,
                    h: 2.,
                },
                true,
                false,
            );
            assert!(area.toss_start(from).is_none());
        }
    }

    #[test]
    fn unknown_or_changing_geometry_fails_before_native_rounding() {
        let a = pet(-800.);
        let mut area = stage();
        assert!(area.clear(a, a));
        for bad in [
            Rect { x: f64::NAN, ..a },
            Rect {
                y: f64::INFINITY,
                ..a
            },
            Rect { w: 0., ..a },
            Rect { h: -1., ..a },
        ] {
            assert!(!area.clear(a, bad));
            assert!(!area.clear(bad, a));
            area.obstacles.push(bad);
            assert!(!area.clear(a, a));
            area.obstacles.clear();
        }
        assert!(!area.clear(a, Rect { h: a.h + 1., ..a }));
        assert!(area.plan(&[a], &Kind::Escape, (f64::NAN, a.y), 1).is_none());
        for scale in [0., f64::NAN, -1., f64::INFINITY] {
            area.scale = scale;
            assert!(area.plan(&[a], &Kind::Escape, (a.x, a.y), 1).is_none());
        }
    }

    #[test]
    fn adjacent_monitor_window_is_an_obstacle_but_never_a_visit_target() {
        let mut area = stage();
        let actor = pet(-310.);
        let target = pet(-180.);
        assert!(area.clear(actor, target));
        area.bystander(pet(-30.), false, true);
        assert!(area.visit.is_none());
        assert!(area.clear(actor, actor));
        assert!(!area.clear(actor, target));
    }

    #[test]
    fn full_window_sweep_rejects_a_subpixel_bystander_between_clear_endpoints() {
        let a = pet(-1000.);
        let b = pet(-500.);
        let mut area = stage();
        area.obstacles.push(Rect {
            x: -780.2,
            y: a.y + a.h - 0.01,
            w: 0.1,
            h: 1.,
        });
        assert!(area.clear(a, a) && area.clear(b, b));
        assert!(!area.clear(a, b));
        assert!(!area.clear(b, a));
    }

    #[test]
    fn wander_bounded_by_manual_home_stops_before_friend_and_never_chases_it() {
        let a = pet(-800.);
        let b = pet(-535.);
        let mut area = stage();
        area.visit = Some(b);
        area.obstacles.push(b);
        let wander = Kind::Wander {
            visit: Some("B".into()),
        };
        let route = area.plan(&[a], &wander, (a.x, a.y), 1).unwrap();
        let end = a.at(route.sample(1.)[0]);
        assert!(end.x > a.x && end.x + end.w < b.x);
        let other = area.plan(&[a], &wander, (a.x - 240., a.y), 0).unwrap();
        assert!(other.sample(1.)[0].0 < 0.);
    }

    #[test]
    fn cursor_escape_is_directional_and_never_pushes_through_an_edge() {
        let a = pet(-800.);
        let flee = Kind::Flee {
            x: 5.,
            y: 190. / 3.,
        };
        let area = stage();
        assert!(area.plan(&[a], &flee, (a.x, a.y), 0).unwrap().sample(1.)[0].0 > 0.);
        let edge = pet(-180.);
        assert!(area.plan(&[edge], &flee, (edge.x, edge.y), 0).is_none());
        assert!(
            area.plan(&[edge], &Kind::Escape, (edge.x, edge.y), 0)
                .unwrap()
                .sample(1.)[0]
                .0
                < 0.
        );
        assert!(area
            .plan(&[a], &Kind::Flee { x: f64::NAN, y: 0. }, (a.x, a.y), 1)
            .is_none());
    }

    #[test]
    fn stage_checks_between_endpoints_and_full_window_at_every_waypoint() {
        let a = pet(-800.);
        let mut area = stage();
        area.obstacles.push(Rect {
            x: -585.,
            y: 450.,
            w: 4.,
            h: 4.,
        });
        assert!(!area.clear(a, pet(-400.))); // endpoints are both clear
        assert!(area
            .plan(&[a, pet(-530.)], &Kind::Nuzzle, (a.x, a.y), 0)
            .is_none());
        let edge = pet(-181.);
        assert!(area
            .plan(&[pet(-385.), edge], &Kind::Retreat, (a.x, a.y), 0)
            .is_none());
        let high = Rect { y: 40., ..a };
        assert!(area
            .plan(&[high, pet(-550.)], &Kind::Fly, (a.x, a.y), 0)
            .is_none());
        assert!(area
            .plan(&[high, pet(-550.)], &Kind::Chase, (a.x, a.y), 0)
            .is_none());
    }

    #[test]
    fn paired_steps_finish_at_the_pre_action_location() {
        let a = pet(-1000.);
        let b = pet(-745.);
        for kind in [Kind::Nuzzle, Kind::Chase, Kind::Retreat, Kind::Fly] {
            let route = stage().plan(&[a, b], &kind, (a.x, a.y), 0).unwrap();
            assert_ne!(route.sample(0.5), REST);
            assert_eq!(route.sample(1.), REST);
        }
    }

    #[test]
    fn lift_scales_both_anchors_and_lands_before_detaching() {
        let a = pet(-1000.);
        let b = pet(-750.);
        let area = stage();
        let lift = Kind::Lift {
            from: (100., 100.),
            to: (20., 10.),
        };
        let route = area.plan(&[a, b], &lift, (a.x, a.y), 0).unwrap();
        assert!(route.lift);
        for f in [0.33, 0.42, 0.55, 0.61, 0.72, 0.78] {
            let [u, v] = route.sample(f);
            let x = a.at(u);
            let y = b.at(v);
            assert!((x.x + 150. - y.x - 30.).abs() < 0.001);
            assert!((x.y + 150. - y.y - 15.).abs() < 0.001);
        }
        assert!(route.sample(0.55)[1].1 < 0.);
        assert_eq!(route.sample(0.78)[1], (0., 0.));
        assert_eq!(route.sample(1.), REST);
        let invalid = Kind::Lift {
            from: (130., 100.),
            to: (20., 10.),
        };
        assert!(area.plan(&[a, b], &invalid, (a.x, a.y), 0).is_none());
    }
}
