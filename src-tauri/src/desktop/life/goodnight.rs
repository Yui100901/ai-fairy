//! One silent, one-sided reservation. A sleeper is busy for the whole round
//! and never enters a two-party scene or earns a settlement.
use ai_fairy::social::{Affinity, Member};
use serde::Deserialize;
use std::collections::BTreeMap;

const WAIT: u64 = 1_000;
const DISPLAY: u64 = 2_000;
const COOLDOWN: u64 = 45_000;
// Life polls idle windows every 210 ms. Allow two missed observations.
const FRESH: u64 = 630;

#[derive(Default, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct Signal {
    pub turn: Option<u64>,
    #[serde(default)]
    pub enter: bool,
}

#[derive(Default)]
struct Opening {
    label: String,
    revision: u64,
    seen: u64,
    turn: Option<u64>,
    ready: bool,
}

struct Visit {
    sleeper: String,
    peer: String,
    turn: u64,
    after: u64,
    start: Option<u64>,
    side: Option<&'static str>,
}

#[derive(Default)]
pub(super) struct Night {
    openings: BTreeMap<String, Opening>,
    visit: Option<Visit>,
    next: u64,
}

fn nearby(a: &Member, b: &Member, now: u64) -> bool {
    a.id != b.id
        && a.busy
        && a.respond
        && !b.busy
        && b.initiate
        && [a, b].into_iter().all(|m| {
            now.checked_sub(m.sampled_at)
                .is_some_and(|age| age <= FRESH)
        })
        && a.near(b)
}

impl Night {
    pub fn reserved(&self, id: &str) -> bool {
        self.visit.as_ref().is_some_and(|v| v.peer == id)
    }

    pub fn clear(&mut self) {
        self.visit = None;
        self.openings.clear();
    }

    pub fn retire(&mut self, id: &str) {
        self.openings.remove(id);
        if self
            .visit
            .as_ref()
            .is_some_and(|v| v.peer == id || v.sleeper == id)
        {
            self.visit = None;
        }
    }

    pub fn reset_pair(&mut self, a: &str, b: &str) {
        if self.visit.as_ref().is_some_and(|v| {
            [a, b].contains(&v.peer.as_str()) && [a, b].contains(&v.sleeper.as_str())
        }) {
            self.visit = None;
        }
    }

    pub fn observe(
        &mut self,
        m: &Member,
        signal: Option<&Signal>,
        samples: &BTreeMap<String, Member>,
        allowed: impl Fn(&Member) -> bool,
        relation: impl Fn(&str, &str) -> Affinity,
    ) {
        let now = m.sampled_at;
        let Some(signal) = signal.filter(|_| allowed(m)) else {
            // Keep the high water mark within this opening after a wake, so
            // an out-of-order deep notification cannot resurrect a visit.
            if let Some(o) = self.openings.get_mut(&m.id) {
                o.ready = false;
                o.turn = None;
                if let Some(round) = signal.and_then(|s| s.turn) {
                    o.seen = o.seen.max(round);
                }
            }
            if self
                .visit
                .as_ref()
                .is_some_and(|v| v.peer == m.id || v.sleeper == m.id)
            {
                self.visit = None;
            }
            return;
        };
        if self
            .openings
            .get(&m.id)
            .is_some_and(|o| o.label != m.label || o.revision != m.revision)
        {
            self.retire(&m.id);
        }
        let entry = self
            .openings
            .entry(m.id.clone())
            .or_insert_with(|| Opening {
                label: m.label.clone(),
                revision: m.revision,
                ..Opening::default()
            });
        let round = signal.turn.unwrap_or_default();
        let entering = m.busy && m.respond && signal.enter && round > entry.seen;
        entry.seen = entry.seen.max(round);
        entry.turn = (m.busy && round != 0 && round == entry.seen).then_some(round);
        entry.ready = !m.busy && m.initiate && signal.turn.is_none();

        if let Some(v) = &mut self.visit {
            let valid = samples
                .get(&v.sleeper)
                .zip(samples.get(&v.peer))
                .is_some_and(|(a, b)| {
                    allowed(a)
                        && allowed(b)
                        && nearby(a, b, now)
                        && self.openings.get(&a.id).and_then(|o| o.turn) == Some(v.turn)
                        && self.openings.get(&b.id).is_some_and(|o| o.ready)
                        && now < v.start.map_or(v.after + FRESH, |start| start + DISPLAY)
                });
            if !valid {
                self.visit = None;
            } else if v.start.is_none()
                && m.id == v.peer
                && samples[&v.sleeper].sampled_at >= v.after
            {
                // Require a fresh confirmation from the sleeper *after* the wait,
                // then the responder's own available sample before dispatch.
                v.start = Some(now);
                // Latch at dispatch. Small position changes during the nod
                // must not switch strips or restart the response.
                let sleeper = samples[&v.sleeper].body;
                let delta = sleeper.x + sleeper.width * 0.5 - (m.body.x + m.body.width * 0.5);
                v.side = (delta.abs() > 0.5).then_some(if delta < 0. { "left" } else { "right" });
                self.next = now + COOLDOWN;
            }
            return;
        }
        if !entering || now < self.next {
            return;
        }
        let peer = samples
            .values()
            .filter(|b| {
                self.openings.get(&b.id).is_some_and(|o| o.ready) && nearby(m, b, now) && allowed(b)
            })
            .filter_map(|b| {
                let bond = relation(&m.id, &b.id);
                (!bond.paused && !bond.avoiding).then_some((bond.score, m.body.gap(b.body), &b.id))
            })
            .min_by(|a, b| {
                b.0.cmp(&a.0)
                    .then_with(|| a.1.total_cmp(&b.1))
                    .then_with(|| a.2.cmp(b.2))
            });
        if let Some((_, _, peer)) = peer {
            self.visit = Some(Visit {
                sleeper: m.id.clone(),
                peer: peer.clone(),
                turn: round,
                after: now + WAIT,
                start: None,
                side: None,
            });
        }
    }

    pub fn show(&self, id: &str, now: u64) -> Option<u64> {
        let visit = self.visit.as_ref().filter(|v| v.peer == id)?;
        visit.start.filter(|start| now < start + DISPLAY)
    }

    pub fn side(&self, id: &str, now: u64) -> Option<&'static str> {
        self.show(id, now)?;
        self.visit.as_ref()?.side
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use ai_fairy::social::Rect;

    fn member(id: &str, x: f64) -> Member {
        Member {
            id: id.into(),
            label: id.into(),
            revision: 1,
            screen: "desk".into(),
            scale: 1.,
            initiate: true,
            respond: true,
            body: Rect {
                x,
                width: 80.,
                height: 100.,
                y: 0.,
            },
            ..Member::default()
        }
    }

    #[derive(Default)]
    struct Desk {
        members: BTreeMap<String, Member>,
        night: Night,
    }

    impl Desk {
        fn poll(&mut self, id: &str, now: u64, round: Option<u64>) {
            let m = self
                .members
                .entry(id.to_string())
                .or_insert_with(|| member(id, if id == "a" { 0. } else { 120. }));
            m.sampled_at = now;
            m.busy = round.is_some();
            let signal = Signal {
                turn: round,
                enter: round.is_some(),
            };
            let m = m.clone();
            self.night.observe(
                &m,
                Some(&signal),
                &self.members,
                |_| true,
                |_, _| Affinity::default(),
            );
        }
        fn pending() -> Self {
            let mut d = Self::default();
            d.poll("c", 0, None);
            d.poll("b", 0, None);
            d.poll("a", 0, Some(3));
            assert!(d.night.reserved("b") && !d.night.reserved("c"));
            d.poll("c", 100, Some(7)); // second simultaneous sleeper
            for now in [200, 400, 600, 800] {
                d.poll("b", now, None);
                d.poll("a", now, Some(3));
                assert_eq!(d.night.show("b", now), None);
            }
            d
        }
        fn playing() -> Self {
            let mut d = Self::pending();
            d.poll("b", 1000, None);
            assert_eq!(d.night.show("b", 1000), None);
            d.poll("a", 1001, Some(3));
            d.poll("b", 1050, None);
            assert_eq!(d.night.show("b", 1050), Some(1050));
            assert_eq!(d.night.show("a", 1050), None);
            d
        }
    }

    #[test]
    fn responder_faces_the_sleeper_for_one_uninterrupted_nod() {
        for (x, side) in [(0., Some("left")), (120., None), (220., Some("right"))] {
            let mut d = Desk::pending();
            d.members.get_mut("a").unwrap().body.x = x;
            d.poll("a", 1001, Some(3));
            assert_eq!(d.night.side("b", 1001), None);
            d.poll("b", 1050, None);
            assert_eq!(d.night.side("a", 1050), None);
            assert_eq!(d.night.side("b", 1050), side);
            d.members.get_mut("a").unwrap().body.x = 240. - x;
            d.poll("a", 1100, Some(3));
            assert_eq!(d.night.side("b", 1100), side);
            assert_eq!(d.night.side("b", 3050), None);
            d.poll("a", 1150, None);
            assert_eq!(d.night.side("b", 1150), None);
        }
    }

    #[test]
    fn one_original_waits_for_new_observations_on_both_sides_and_one_desktop_cooldown() {
        let mut d = Desk::playing();
        for t in [1500, 2000, 2500, 3000, 3050] {
            d.poll("a", t, Some(3));
            d.poll("b", t, None);
            assert_eq!(d.night.show("b", t), (t < 3050).then_some(1050));
        }
        d.poll("b", 46049, None);
        d.poll("a", 46049, Some(4));
        d.poll("a", 46050, Some(4)); // a failed round must not replay after cooldown
        assert!(!d.night.reserved("b"));
        d.poll("a", 46050, Some(5));
        assert!(d.night.reserved("b"));
    }

    #[test]
    fn three_originals_choose_one_by_permission_then_score_gap_and_stable_id() {
        for (x, score, paused, avoiding, expected) in [
            (90., 0, false, false, "c"),  // no cooperation score: smaller gap
            (120., 0, false, false, "b"), // tie: independent of arrival order
            (144., 8, false, false, "c"), // exactly at the near threshold
            (145., 8, false, false, "b"), // one pixel beyond the threshold
            (90., 8, true, false, "b"),
            (90., 8, false, true, "b"),
        ] {
            let mut d = Desk::default();
            d.members.insert("c".into(), member("c", x));
            d.poll("c", 0, None);
            d.poll("b", 1, None);
            let mut a = member("a", 0.);
            a.busy = true;
            a.sampled_at = 2;
            d.night.observe(
                &a,
                Some(&Signal {
                    turn: Some(1),
                    enter: true,
                }),
                &d.members,
                |_| true,
                |_, peer| Affinity {
                    score: if peer == "c" { score } else { 0 },
                    paused: peer == "c" && paused,
                    avoiding: peer == "c" && avoiding,
                    ..Affinity::default()
                },
            );
            assert!(d.night.reserved(expected));
            assert_ne!(d.night.reserved("b"), d.night.reserved("c"));
        }
    }

    #[test]
    fn work_on_either_side_does_not_transfer_a_visit_to_the_other_awake_original() {
        for setup in [Desk::pending, Desk::playing] {
            for target in ["a", "b"] {
                let mut d = setup();
                let shown = d.night.show("b", 1100).is_some();
                d.poll("c", 1100, None);
                let mut interrupted = d.members[target].clone();
                interrupted.sampled_at = 1110;
                interrupted.busy = true;
                d.members.insert(target.into(), interrupted.clone());
                // Work is busy without a deep-sleep turn. Do not treat it as
                // another sleeper, or send the greeting to the spare peer.
                d.night
                    .observe(&interrupted, None, &d.members, |_| true, |_, _| panic!());
                assert!(d.night.visit.is_none());
                d.poll("b", 1200, None);
                for round in [3, 2, 3] {
                    d.poll("a", 1210, Some(round));
                    assert!(d.night.visit.is_none());
                }
                // Only a greeting that actually started consumes the cooldown.
                d.poll("a", 1220, Some(4));
                assert_eq!(d.night.reserved("b"), !shown);
                assert!(!d.night.reserved("c"));
            }
        }
    }

    #[test]
    fn wake_departure_mute_or_revoke_retire_in_either_phase_without_retry() {
        for phase in [Desk::pending, Desk::playing] {
            for interruption in 0..6 {
                let mut d = phase();
                match interruption {
                    0 => d.poll("a", 1100, None),
                    1 => d.night.retire("b"),
                    2 => d.night.clear(),
                    3 => d.night.reset_pair("a", "b"),
                    4 => d.poll("b", 1100, Some(1)),
                    _ => d.poll("a", 1100, Some(2)),
                }
                d.poll("b", 1200, None);
                let a = d.members.get_mut("a").unwrap();
                a.busy = true;
                a.sampled_at = 1200;
                let a = a.clone();
                d.night.observe(
                    &a,
                    Some(&Signal {
                        turn: Some(3),
                        enter: false,
                    }),
                    &d.members,
                    |_| true,
                    |_, _| panic!(),
                );
                assert!(d.night.visit.is_none());
            }
        }
    }

    #[test]
    fn different_screen_dpi_gap_busy_or_revocation_cannot_borrow_the_sleeper() {
        for miss in 0..7 {
            let mut d = Desk::default();
            d.poll("b", 0, None);
            let b = d.members.get_mut("b").unwrap();
            match miss {
                0 => b.screen = "other".into(),
                1 => b.scale = 2.,
                2 => b.body.x = 145.,
                3 => b.busy = true,
                4 => b.initiate = false,
                _ => (),
            };
            let mut a = member("a", 0.);
            a.busy = true;
            a.sampled_at = if miss == 5 { FRESH + 1 } else { 1 };
            d.night.observe(
                &a,
                Some(&Signal {
                    turn: Some(3),
                    enter: true,
                }),
                &d.members,
                |m| miss != 6 || m.id == "a",
                |_, _| panic!(),
            );
            assert!(d.night.visit.is_none());
        }
    }
}
