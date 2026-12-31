//! Randomness is consumed only at discrete opportunities, never on a frame.
//! The history is bounded by the sliding budget, not by number of IPC polls.
use super::{Action, Affinity, Member, Mode, Motivation, Opportunity, Reason, Temperament};
use std::collections::VecDeque;

#[derive(Clone, Copy)]
pub(super) struct Limits {
    pub approach: u64,
    pub company: u64,
    pub pair: u64,
    pub same: u64,
    pub member: u64,
    pub quiet: u64,
    pub cap: usize,
}

impl Mode {
    pub(super) fn limits(self) -> Option<Limits> {
        let (approach, company, pair, same, member, quiet, cap) = match self {
            Self::Off => return None,
            Self::Quiet => (25, 8, 180, 600, 60, 90, 2),
            Self::Daily => (60, 22, 90, 300, 45, 35, 5),
            Self::Lively => (80, 40, 60, 180, 30, 20, 8),
        };
        Some(Limits {
            approach,
            company,
            pair: pair * 1000,
            same: same * 1000,
            member: member * 1000,
            quiet: quiet * 1000,
            cap,
        })
    }
}

pub(super) struct Random(pub u64);

impl Random {
    // Local, replayable sampling for animation choices only.
    fn draw(&mut self, below: u64) -> u64 {
        self.0 = self
            .0
            .wrapping_mul(6364136223846793005)
            .wrapping_add(1442695040888963407);
        ((u128::from(self.0) * u128::from(below)) >> 64) as u64
    }
}

#[derive(Clone, Debug)]
pub struct Decision {
    /// The state immediately before the participation and action draws.
    pub seed: u64,
    pub reason: Reason,
    pub ids: [String; 2],
    pub action: Option<Action>,
    pub inputs: Option<Inputs>,
}

#[derive(Clone, Debug)]
pub struct Inputs {
    pub versions: [Option<u64>; 2],
    pub invite: f64,
    pub chance: f64,
    pub candidates: Vec<(Action, f64, f64, u64)>,
}

struct Played {
    ids: [String; 2],
    when: u64,
    action: Action,
    segment: u8,
}

impl Played {
    fn same_pair(&self, a: &str, b: &str) -> bool {
        (self.ids[0] == a && self.ids[1] == b) || (self.ids[0] == b && self.ids[1] == a)
    }
}

#[derive(Default)]
pub(super) struct History {
    pub(super) declined: Option<([String; 2], &'static str)>,
    played: VecDeque<Played>,
    refused: VecDeque<(u64, [String; 2])>,
}

impl History {
    pub fn start(&mut self, now: u64, scene: &super::Scene) {
        self.played.push_back(Played {
            when: now,
            ids: scene.ids.clone(),
            action: scene.action,
            segment: scene.segment,
        });
    }

    pub fn refuse(&mut self, now: u64, a: &str, b: &str) {
        self.refused.push_back((now, super::proximity::pair(a, b)));
    }

    pub fn replace(&mut self, action: Action) {
        if let Some(last) = self.played.back_mut() {
            last.action = action;
        }
    }

    pub fn available(&mut self, now: u64, limits: Limits) -> bool {
        self.played.retain(|e| now.saturating_sub(e.when) < 600_000);
        self.refused
            .retain(|(when, _)| now.saturating_sub(*when) < 120_000);
        self.played.iter().filter(|e| e.segment == 0).count() < limits.cap
            && self
                .played
                .back()
                .is_none_or(|e| now.saturating_sub(e.when) >= limits.quiet)
    }

    fn participants(&self, id: &str) -> usize {
        self.played
            .iter()
            .filter(|e| e.ids.iter().any(|i| i == id))
            .count()
    }

    pub(super) fn eligible(
        &self,
        now: u64,
        limits: Limits,
        a: &Member,
        b: &Member,
        relay: bool,
    ) -> bool {
        let ids = super::proximity::pair(&a.id, &b.id);
        !self.refused.iter().any(|(_, p)| p == &ids)
            && !self.played.iter().any(|e| {
                let elapsed = now.saturating_sub(e.when);
                ((elapsed < limits.pair || (elapsed < 180_000 && e.action.warning()))
                    && e.same_pair(&a.id, &b.id))
                    || (elapsed < limits.member
                        && e.ids
                            .iter()
                            .any(|id| id == &b.id || (!relay && id == &a.id)))
            })
    }

    fn can_repeat(&self, now: u64, limits: Limits, a: &Member, b: &Member, action: Action) -> bool {
        self.can_repeat_pair(now, limits, &a.id, &b.id, action)
    }

    pub(super) fn can_repeat_pair(
        &self,
        now: u64,
        limits: Limits,
        a: &str,
        b: &str,
        action: Action,
    ) -> bool {
        !self.played.iter().any(|e| {
            now.saturating_sub(e.when) < limits.same && e.same_pair(a, b) && e.action == action
        })
    }

    pub fn receiver<'a>(
        &self,
        now: u64,
        limits: Limits,
        [a, b]: [&Member; 2],
        members: &'a [Member],
        relation: impl Fn(&str, &str) -> Affinity,
        motivation: impl Fn(&str, &str) -> Option<Motivation>,
    ) -> Option<&'a Member> {
        if !b.initiate {
            return None;
        }
        members
            .iter()
            .filter(|c| {
                if c.id == a.id
                    || c.id == b.id
                    || c.label == a.label
                    || c.label == b.label
                    || c.busy
                    || c.reduced
                    || !c.respond
                    || !c.fresh(now)
                    || b.screen != c.screen
                    || b.scale != c.scale
                    || b.body.gap(c.body) > b.thresholds(c).0
                {
                    return false;
                }
                let bond = relation(&b.id, &c.id);
                !bond.paused
                    && !bond.avoiding
                    && self.eligible(now, limits, b, c, true)
                    && self.can_repeat(now, limits, b, c, Action::Paper)
                    && motivation(&b.id, &c.id)
                        .is_none_or(|m| m.invite > 0. && m.weight(Action::Paper) > 0.)
                    && motivation(&c.id, &b.id).is_none_or(|m| m.weight(Action::Paper) > 0.)
            })
            .min_by(|l, r| {
                b.body
                    .gap(l.body)
                    .total_cmp(&b.body.gap(r.body))
                    .then(l.id.cmp(&r.id))
            })
    }

    pub fn choose(
        &mut self,
        now: u64,
        limits: Limits,
        opportunities: Vec<Opportunity<'_>>,
        relation: impl Fn(&str, &str) -> Affinity,
        motivation: impl Fn(&str, &str) -> Option<Motivation>,
        random: &mut Random,
    ) -> Option<Decision> {
        let mut best = None;
        self.declined = None;
        for mut event in opportunities {
            let (a, b) = (event.first, event.second);
            let bond = relation(&a.id, &b.id);
            if bond.paused || bond.avoiding || !self.eligible(now, limits, a, b, false) {
                let reason = if bond.paused {
                    "pair-paused"
                } else if bond.avoiding {
                    "avoiding"
                } else {
                    "cooldown"
                };
                self.declined
                    .get_or_insert_with(|| ([a.id.clone(), b.id.clone()], reason));
                continue;
            }
            let mut sides = [motivation(&a.id, &b.id), motivation(&b.id, &a.id)];
            let mut inputs = None;
            let mut options;
            if sides.iter().all(Option::is_none) {
                options = choices(&event, bond);
            } else {
                let direct =
                    a.initiate && b.respond && sides[0].as_ref().is_none_or(|m| m.invite > 0.);
                let reverse = event.reason != Reason::Touch
                    && b.initiate
                    && a.respond
                    && sides[1].as_ref().is_none_or(|m| m.invite > 0.);
                if !direct && !reverse {
                    let reason = if !a.initiate && !b.initiate {
                        "no-initiator"
                    } else if !(a.initiate && b.respond
                        || event.reason != Reason::Touch && b.initiate && a.respond)
                    {
                        "no-response"
                    } else {
                        "no-invite"
                    };
                    self.declined
                        .get_or_insert_with(|| ([a.id.clone(), b.id.clone()], reason));
                    continue;
                }
                let priority = |m: &Member| {
                    (
                        self.played.iter().filter(|p| p.ids[0] == m.id).count(),
                        self.participants(&m.id),
                        m.id.clone(),
                    )
                };
                if !direct
                    || (reverse && event.reason != Reason::Welcome && priority(b) < priority(a))
                {
                    std::mem::swap(&mut event.first, &mut event.second);
                    std::mem::swap(&mut event.still_ms, &mut event.other_still_ms);
                    sides.swap(0, 1);
                }
                let mut actors = [event.first.clone(), event.second.clone()];
                // Bind a single direction before scoring. A refusal never
                // triggers another draw with the roles exchanged.
                actors[1].initiate = false;
                for (actor, motivation) in actors.iter_mut().zip(&sides) {
                    if let Some(m) = motivation {
                        actor.temperament = if m.courage >= 70. && m.weight(Action::Counter) > 0. {
                            Temperament::Brave
                        } else if m.courage <= 30. {
                            Temperament::Shy
                        } else {
                            Temperament::Calm
                        };
                    }
                }
                options = choices(
                    &Opportunity {
                        first: &actors[0],
                        second: &actors[1],
                        ..event
                    },
                    bond,
                );
                let invite = sides[0].as_ref().map_or(1., |m| m.invite);
                let mut candidates = vec![];
                options.retain_mut(|option| {
                    if !self.can_repeat(now, limits, a, b, option.action) {
                        return false;
                    }
                    let [offer, accept] = sides
                        .each_ref()
                        .map(|side| side.as_ref().map_or(1., |m| m.weight(option.action)));
                    let joint = (offer * accept).sqrt();
                    option.weight = if joint > 0. {
                        (1000. * option.weight as f64 * joint)
                            .round()
                            .clamp(1., 1e12) as u64
                    } else {
                        0
                    };
                    candidates.push((option.action, offer, accept, option.weight));
                    option.weight > 0
                });
                inputs = Some(Inputs {
                    versions: sides.map(|m| m.map(|m| m.version)),
                    invite,
                    chance: chance(limits, event.reason, invite),
                    candidates,
                });
            }
            options.retain(|choice| self.can_repeat(now, limits, a, b, choice.action));
            if options.is_empty() {
                self.declined.get_or_insert_with(|| {
                    (
                        [event.first.id.clone(), event.second.id.clone()],
                        "no-common-program",
                    )
                });
                continue;
            }
            let rank = (
                event.reason,
                self.participants(&a.id) + self.participants(&b.id),
                (event.gap / a.scale).round() as u64,
                random.draw(u64::MAX),
            );
            if best
                .as_ref()
                .is_none_or(|(previous, _, _, _)| rank < *previous)
            {
                best = Some((rank, event, options, inputs));
            }
        }
        let (_, event, options, inputs) = best?;
        self.declined = None;
        let seed = random.0;
        let chance = if event.reason == Reason::Company {
            limits.company
        } else {
            limits.approach
        };
        let mut ids = [event.first.id.clone(), event.second.id.clone()];
        let mut action = None;
        let joined = match &inputs {
            None => random.draw(100) < chance,
            Some(input) => random.draw(1_000_000) < (input.chance * 10_000.).round() as u64,
        };
        if joined {
            let mut ticket = random.draw(options.iter().map(|choice| choice.weight).sum());
            for choice in options {
                if ticket < choice.weight {
                    action = Some(choice.action);
                    if choice.reverse {
                        ids.swap(0, 1);
                    }
                    break;
                }
                ticket -= choice.weight;
            }
        }
        Some(Decision {
            seed,
            reason: event.reason,
            inputs,
            ids,
            action,
        })
    }
}

fn chance(limits: Limits, reason: Reason, invite: f64) -> f64 {
    if reason == Reason::Company {
        limits.company as f64
    } else {
        (limits.approach as f64 * invite).clamp(0., 100.)
    }
}

struct Choice {
    action: Action,
    weight: u64,
    reverse: bool,
}

fn choices(event: &Opportunity<'_>, bond: Affinity) -> Vec<Choice> {
    let (a, b) = (event.first, event.second);
    let mut options = Vec::new();
    let direct = a.initiate && b.respond;
    let reverse = b.initiate && a.respond;
    if !direct && !reverse {
        return options;
    }
    let mut add = |action: Action, weight, reverse| {
        let (actor, guest) = if reverse { (b, a) } else { (a, b) };
        if action.allowed(actor, guest, bond) {
            options.push(Choice {
                action,
                weight,
                reverse,
            });
        }
    };
    match event.reason {
        Reason::Touch => add(Action::Watch, 1, false),
        Reason::Welcome if direct => add(Action::Welcome, 1, false),
        _ => {
            let playful =
                a.temperament == Temperament::Playful || b.temperament == Temperament::Playful;
            // A rest spot belongs only to the longer-standing resident.
            // No warning on a tie, a joint nap, or an expired spot.
            if direct
                && event.reason == Reason::Approach
                && (30_000..=300_000).contains(&event.still_ms)
                && event.still_ms > event.other_still_ms
                && event.gap <= 1.2 * a.body.width
            {
                let response = match (bond.score >= 3, a.mobile && b.mobile, b.temperament) {
                    (true, _, _) => Action::Tease,
                    (false, false, _) => Action::Threat,
                    (_, _, Temperament::Brave) => Action::Counter,
                    _ => Action::Retreat,
                };
                add(
                    response,
                    if b.temperament == Temperament::Shy {
                        26
                    } else {
                        15
                    },
                    false,
                );
            }
            let feet = ((a.body.y + a.body.height) - (b.body.y + b.body.height)).abs();
            if feet <= 0.30 * a.body.height.min(b.body.height) {
                add(Action::Snuggle, 17, !direct);
                add(Action::Chase, if playful { 16 } else { 7 }, !direct);
            }
            if (a.flies && direct) || (b.flies && reverse) {
                let swap = !(a.flies && direct);
                add(Action::Carry, 54, swap);
                add(Action::Fly, 20, swap);
            }
            add(Action::Paper, if playful { 20 } else { 12 }, !direct);
            add(Action::Greet, 17, !direct);
            if event.reason == Reason::Approach {
                add(Action::Snack, if playful { 16 } else { 9 }, !direct);
            }
            add(
                Action::Rest,
                if event.reason == Reason::Company {
                    18
                } else {
                    8
                },
                !direct,
            );
            add(
                Action::Mimic,
                if playful { 24 } else { 14 } + u64::from(bond.score.min(6)),
                !direct,
            );
        }
    }
    options
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::social::Scene;

    fn started(when: u64, history: &mut History) {
        history.start(
            when,
            &Scene {
                interaction: 1,
                segment: 0,
                action: Action::Greet,
                ids: ["a".into(), "b".into()],
                start: Some(when),
                duration: 1600,
            },
        );
    }

    #[test]
    fn budgets_remember_members_pair_action_refusal_and_sliding_window() {
        let mut history = History::default();
        let m = |id: &str| Member {
            id: id.into(),
            ..Default::default()
        };
        let (a, b, c) = (m("a"), m("b"), m("c"));
        let daily = Mode::Daily.limits().unwrap();
        started(0, &mut history);
        assert!(!history.available(34_999, daily));
        assert!(history.available(35_000, daily));
        assert!(!history.eligible(44_999, daily, &b, &c, false));
        assert!(history.eligible(45_000, daily, &b, &c, false));
        assert!(!history.eligible(89_999, daily, &b, &a, false));
        assert!(history.eligible(90_000, daily, &b, &a, false));
        assert!(!history.can_repeat(299_999, daily, &b, &a, Action::Greet));
        assert!(history.can_repeat(300_000, daily, &b, &a, Action::Greet));
        assert!(history.can_repeat(90_000, daily, &b, &a, Action::Mimic));
        history.refuse(90_000, "a", "b");
        assert!(history.available(209_999, daily));
        assert!(!history.eligible(209_999, daily, &b, &a, false));
        assert!(history.available(210_000, daily));
        assert!(history.eligible(210_000, daily, &b, &a, false));
        for when in [210_000, 300_000, 390_000, 480_000] {
            started(when, &mut history);
        }
        assert!(!history.available(599_999, daily));
        assert!(history.available(600_000, daily));
    }

    #[test]
    fn replayable_draw_has_an_empty_outcome_and_never_exceeds_the_mode_limit() {
        for (mode, expected) in [(Mode::Quiet, 2), (Mode::Daily, 5), (Mode::Lively, 8)] {
            let limits = mode.limits().unwrap();
            let mut history = History::default();
            for i in 0..expected {
                assert!(history.available(i * limits.quiet, limits));
                started(i * limits.quiet, &mut history);
            }
            assert!(!history.available(expected * limits.quiet, limits));
            let mut a = Random(9);
            let mut b = Random(9);
            let mut draws = [false, false];
            for _ in 0..100 {
                let roll = a.draw(100);
                assert_eq!(roll, b.draw(100));
                draws[usize::from(roll >= limits.approach)] = true;
            }
            assert!(draws.iter().all(|v| *v));
        }
    }
}

#[cfg(test)]
mod combinations {
    use super::*;
    use crate::social::Rect;
    fn options(a: &Member, b: &Member, bond: Affinity, rest: u64) -> Vec<Action> {
        let event = Opportunity {
            first: a,
            second: b,
            reason: Reason::Approach,
            gap: 30.,
            still_ms: rest,
            other_still_ms: 2_000,
        };
        choices(&event, bond)
            .into_iter()
            .map(|c| c.action)
            .collect()
    }

    #[test]
    fn a_rest_spot_needs_time_consent_and_an_unwarned_guest() {
        let a = Member {
            initiate: true,
            respond: true,
            mobile: true,
            threat: true,
            body: Rect {
                x: 0.,
                y: 0.,
                width: 100.,
                height: 100.,
            },
            ..Default::default()
        };
        let mut b = Member {
            temperament: Temperament::Shy,
            ..a.clone()
        };
        let mut bond = Affinity::default();
        let warning =
            |b: &Member, bond, rest| options(&a, b, bond, rest).into_iter().find(|c| c.warning());
        assert_eq!(warning(&b, bond, 29_999), None);
        assert_eq!(warning(&b, bond, 30_000), Some(Action::Retreat));
        assert_eq!(warning(&b, bond, 300_001), None);
        b.temperament = Temperament::Brave;
        assert_eq!(warning(&b, bond, 30_000), Some(Action::Counter));
        b.mobile = false;
        assert_eq!(warning(&b, bond, 30_000), Some(Action::Threat));
        bond.score = 3;
        assert_eq!(warning(&b, bond, 30_000), Some(Action::Tease));
        bond.warned = true;
        assert_eq!(warning(&b, bond, 30_000), None);
        b.threat = false;
        bond.warned = false;
        assert_eq!(warning(&b, bond, 30_000), None);
    }

    #[test]
    fn user_permissions_mass_and_anchor_availability_are_hard_gates() {
        let mut a = Member {
            initiate: true,
            respond: true,
            mobile: true,
            flies: true,
            capacity: 2,
            contact: true,
            body: Rect {
                x: 0.,
                y: 0.,
                width: 100.,
                height: 100.,
            },
            ..Default::default()
        };
        let mut b = Member {
            flies: false,
            capacity: 0,
            mass: 1,
            ..a.clone()
        };
        let familiar = Affinity {
            score: 3,
            ..Default::default()
        };
        let pair = |a: &Member, b: &Member| options(a, b, familiar, 2000);
        assert!(!options(&a, &b, Affinity::default(), 2_000).contains(&Action::Carry));
        assert!(pair(&a, &b).contains(&Action::Carry));
        assert!(pair(&a, &b).contains(&Action::Snuggle));
        b.body.y += 50.;
        assert!(!pair(&a, &b).contains(&Action::Snuggle));
        assert!(!pair(&a, &b).contains(&Action::Chase));
        for mass in [0, 3] {
            b.mass = mass;
            assert!(!pair(&a, &b).contains(&Action::Carry));
            assert!(pair(&a, &b).contains(&Action::Fly));
        }
        b.mass = 1;
        a.contact = false;
        assert!(!pair(&a, &b).contains(&Action::Carry));
        b.mobile = false;
        assert!(!pair(&a, &b).iter().any(|a| a.moves()));
        a.contact = true;
        b.mobile = true;
        a.initiate = false;
        assert!(!pair(&a, &b).contains(&Action::Fly));
        assert!(!pair(&a, &b).contains(&Action::Carry));
    }
}

#[cfg(test)]
mod psychology_tests {
    use super::*;
    use crate::psychology::Snapshot;
    use serde_json::json;
    fn mot(invite: f64) -> Motivation {
        let cfg = Snapshot {
            enabled: true,
            module: Some(json!({"behavior":{"invite":invite}})),
            ..Default::default()
        };
        Motivation::new(&cfg, None, None, None, 0, Default::default())
    }
    #[test]
    fn company_is_independent_and_approach_is_capped() {
        let daily = Mode::Daily.limits().unwrap();
        assert_eq!(chance(daily, Reason::Approach, 0.5), 30.);
        assert_eq!(chance(daily, Reason::Approach, 1.35), 81.);
        assert_eq!(
            chance(Mode::Lively.limits().unwrap(), Reason::Approach, 1.5),
            100.
        );
        assert_eq!(chance(daily, Reason::Company, 0.5), 22.);
    }
    #[test]
    fn can_catch_when_initiation_is_zero_but_refusal_and_missing_permissions_win() {
        let member = |id: &str| Member {
            id: id.into(),
            initiate: true,
            respond: true,
            scale: 1.,
            ..Default::default()
        };
        let mut history = History::default();
        let mut rng = Random(42);
        let mut choose = |a: &Member, b: &Member, first: f64, second: f64| {
            history.choose(
                0,
                Mode::Lively.limits().unwrap(),
                vec![Opportunity {
                    first: a,
                    second: b,
                    reason: Reason::Approach,
                    gap: 0.,
                    still_ms: 0,
                    other_still_ms: 0,
                }],
                |_, _| Affinity::default(),
                |owner, _| Some(mot(if owner == "a" { first } else { second })),
                &mut rng,
            )
        };
        let (mut a, b) = (member("a"), member("b"));
        let d = choose(&a, &b, 0., 1.5).unwrap();
        assert_eq!(d.ids, ["b", "a"]);
        let rows = d.inputs.unwrap().candidates;
        assert!(rows.iter().any(|row| row.0 == Action::Paper && row.3 > 0));
        assert!(!rows.iter().any(|row| row.0.moves()));
        assert!(choose(&a, &b, 0., 0.).is_none());
        a.respond = false;
        assert!(choose(&a, &b, 0., 1.).is_none());
        let d = choose(&a, &b, 1., 1.).unwrap();
        assert_eq!(d.ids, ["a", "b"]);
    }
    #[test]
    fn refusal_consumes_no_draw_and_keeps_the_original_direction() {
        let mut history = History::default();
        let mut random = Random(15);
        let a = Member {
            id: "a".into(),
            initiate: true,
            ..Default::default()
        };
        let b = Member {
            id: "b".into(),
            respond: false,
            ..Default::default()
        };
        let events = vec![Opportunity {
            first: &a,
            second: &b,
            reason: Reason::Approach,
            gap: 0.,
            still_ms: 0,
            other_still_ms: 0,
        }];
        let result = history.choose(
            10,
            Mode::Daily.limits().unwrap(),
            events,
            |_, _| Affinity::default(),
            |_, _| Some(mot(1.)),
            &mut random,
        );
        assert!(result.is_none());
        assert_eq!(
            history.declined,
            Some((["a".into(), "b".into()], "no-response"))
        );
        assert_eq!(random.0, 15);
    }

    #[test]
    fn directed_trust_and_explicit_zero_are_not_shared_with_the_other_role() {
        let attitude = |trust| {
            serde_json::from_value(json!({"version":1,"updatedAt":0,"halfLifeMs":90000,"lastEvent":"paper","trust":trust,"experiences":[]})).unwrap()
        };
        let cfg = Snapshot {
            enabled: true,
            module: Some(json!({})),
            ..Default::default()
        };
        let score = |trust| {
            Motivation::new(
                &cfg,
                None,
                Some(&attitude(trust)),
                None,
                0,
                Default::default(),
            )
            .weight(Action::Paper)
        };
        assert!(score(80.) > score(0.));
        let cfg = Snapshot {
            enabled: true,
            module: Some(json!({
                "expressions":[{"id":"only","variants":[{"sourceId":"builtin","actionId":"social:paper","weight":1}]}],
                "intents":[{"on":"social.encounter","expression":"only","weight":10,"fixedWeight":0}]
            })),
            ..Default::default()
        };
        assert_eq!(
            Motivation::new(&cfg, None, None, None, 0, Default::default()).weight(Action::Paper),
            0.
        );
    }
}
