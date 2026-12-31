//! A partner's role is derived from the settled segment, independently of
//! lexicographic SQLite ordering. Unknown levels stay unknown, even at score 6.
use super::{Bond, Clock, Event};
use crate::psychology::Snapshot;
use serde::{Deserialize, Serialize};
use serde_json::Value;

#[derive(Clone, Debug)]
pub struct Policy {
    pub(super) learning: super::growth::Learning,
    given: f64,
    received: f64,
    affection: f64,
    fear: f64,
    repeat: f64,
    half_life: i64,
    window: i64,
    cap: f64,
}
impl Policy {
    pub fn from_snapshot(settings: &Snapshot) -> Self {
        let optional = settings.module.as_ref().and_then(|m| m.get("relationship"));
        let get =
            |key: &str, default: f64| optional.and_then(|m| m[key].as_f64()).unwrap_or(default);
        Self {
            learning: super::growth::Learning::new(settings),
            given: get("trustGiven", 1.),
            received: get("trustReceived", 2.),
            affection: get("affection", 1.),
            fear: get("retreatFear", 12.),
            repeat: get("repeatFactor", 0.5),
            half_life: get("halfLifeMs", 60_000.) as i64,
            window: get("windowMs", 600_000.) as i64,
            cap: get("cap", 20.),
        }
    }
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Experience {
    pub root_id: String,
    pub kind: String,
    pub role: String,
    pub result: String,
    pub at: i64,
    pub expires: i64,
    pub salience: f64,
    // Derived from the enclosing pair on read. Don't store another copy.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub subject: Option<String>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Attitude {
    pub version: u8,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub affection: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub trust: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub fear: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub dependence: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub rivalry: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub resentment: Option<f64>,
    pub updated_at: i64,
    pub last_event: Event,
    pub experiences: Vec<Experience>,
    half_life_ms: i64,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(untagged)]
pub(super) enum Record {
    Current(Attitude),
    Other(Value),
}

impl Attitude {
    fn new(event: Event) -> Self {
        Self {
            version: 1,
            affection: None,
            trust: None,
            fear: None,
            dependence: None,
            rivalry: None,
            resentment: None,
            updated_at: 0,
            last_event: event,
            experiences: Vec::new(),
            half_life_ms: 60_000,
        }
    }

    fn valid(&self) -> bool {
        self.version == 1
            && self.updated_at >= 0
            && (1..=600_000).contains(&self.half_life_ms)
            && [
                self.affection,
                self.trust,
                self.fear,
                self.dependence,
                self.rivalry,
                self.resentment,
            ]
            .into_iter()
            .flatten()
            .all(|v| (0.0..=100.).contains(&v))
            && self.experiences.len() <= 5
            && self.experiences.iter().all(|e| {
                e.subject.is_none()
                    && !e.root_id.is_empty()
                    && e.root_id.len() <= 80
                    && matches!(e.role.as_str(), "initiator" | "responder")
                    && e.result == "completed"
                    && matches!(
                        e.kind.as_str(),
                        "social.retreat.completed"
                            | "social.cooperation.completed"
                            | "social.comfort.completed"
                            | "social.relay.completed"
                    )
                    && (0..=self.updated_at).contains(&e.at)
                    && e.expires > e.at
                    && e.expires - e.at <= 600_000
                    && (0.0..=1.).contains(&e.salience)
            })
    }

    fn relax(&mut self, at: i64) {
        // Time spent offline never accumulates negative reactions.
        if let Some(fear) = self.fear {
            let elapsed = at.saturating_sub(self.updated_at).max(0);
            let remaining = fear * 2_f64.powf(-(elapsed as f64) / self.half_life_ms.max(1) as f64);
            self.fear = Some(if remaining < 0.01 { 0. } else { remaining });
        }
        self.experiences.retain(|e| e.at <= at && at < e.expires);
    }

    fn apply(&mut self, policy: Policy, at: i64, root: &str, event: Event, initiator: bool) {
        if !self.valid() || self.updated_at > at {
            return;
        }
        self.relax(at);
        let kind = match event {
            Event::Retreat | Event::Counter => "social.retreat.completed",
            Event::Comfort => "social.comfort.completed",
            _ => "social.cooperation.completed",
        };
        let times = self
            .experiences
            .iter()
            .filter(|e| e.kind == kind && at.saturating_sub(e.at) < policy.window)
            .count();
        let factor = policy.repeat.powi(times.min(5) as i32);
        let add = |level: &mut Option<f64>, delta: f64| {
            *level = Some(
                (level.unwrap_or(0.) + (delta * factor).clamp(-policy.cap, policy.cap))
                    .clamp(0., 100.),
            );
        };
        if event.warning() {
            add(&mut self.fear, policy.fear);
        } else {
            add(
                &mut self.trust,
                if initiator {
                    policy.given
                } else {
                    policy.received
                },
            );
            add(&mut self.affection, policy.affection);
            match event {
                Event::Carry => add(&mut self.dependence, if initiator { 0. } else { 1. }),
                Event::Chase => add(&mut self.rivalry, 1.),
                Event::Snuggle => add(&mut self.resentment, -1.),
                _ => {}
            }
        }
        self.updated_at = at;
        self.half_life_ms = policy.half_life;
        self.last_event = event;
        self.experiences.insert(
            0,
            Experience {
                root_id: root.into(),
                kind: kind.into(),
                role: if initiator {
                    "initiator".into()
                } else {
                    "responder".into()
                },
                result: "completed".into(),
                at,
                expires: at.saturating_add(policy.window),
                salience: factor,
                subject: None,
            },
        );
        self.experiences.truncate(5);
    }
}

impl Bond {
    pub fn direction(&self, owner: &str, other: &str, now_ms: i64) -> Option<Attitude> {
        let Record::Current(record) = self.directions[usize::from(owner > other)].as_ref()? else {
            return None;
        };
        if owner == other || !record.valid() || record.updated_at > now_ms {
            return None;
        }
        let mut view = record.clone();
        view.relax(now_ms);
        for e in &mut view.experiences {
            e.subject = Some(other.to_owned());
        }
        Some(view)
    }

    /// Seeds a detached synthetic pair only. Never exposed by Book.
    pub(crate) fn seed_trust(&mut self, owner: &str, other: &str, trust: f64) {
        let mut attitude = Attitude::new(Event::Paper);
        attitude.trust = Some(trust);
        self.directions[usize::from(owner > other)] = Some(Record::Current(attitude));
    }

    pub(crate) fn update_attitudes(
        &mut self,
        clock: Clock,
        ids: [&str; 2],
        receipt: (i64, u64, u8),
        event: Event,
        policies: [Option<Policy>; 2],
    ) {
        if event == Event::Rest || clock.day < self.day {
            return;
        }
        let (launch, scene, segment) = receipt;
        let channel = if event == Event::Story {
            "story"
        } else {
            "pair"
        };
        let root = format!("{channel}-{launch}-{scene}-{segment}");
        for (i, policy) in policies.into_iter().enumerate() {
            let Some(policy) = policy else { continue };
            // Only a confirmed retreat changes the yielding party. A tease,
            // spectator or refusal is never recorded as a loss of trust.
            if event.warning() && !matches!((event, i), (Event::Retreat, 1) | (Event::Counter, 0)) {
                continue;
            }
            let index = usize::from(ids[i] > ids[1 - i]);
            let record =
                self.directions[index].get_or_insert_with(|| Record::Current(Attitude::new(event)));
            if let Record::Current(attitude) = record {
                attitude.apply(
                    policy,
                    clock.seconds.saturating_mul(1000),
                    &root,
                    event,
                    i == 0,
                );
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::super::Book;
    use super::*;
    use serde_json::json;

    const AB: [&str; 2] = ["a", "b"];
    fn clock(t: i64) -> Clock {
        Clock { seconds: t, day: 1 }
    }
    fn policy() -> Option<Policy> {
        Some(Policy::from_snapshot(&Snapshot::default()))
    }

    #[test]
    fn a_sorted_key_is_not_a_role_and_disabling_one_side_never_backfills_it() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("partners.sqlite");
        let mut book = Book::open(&path).unwrap();
        book.complete(clock(100), AB, 1, 0, Event::Paper).unwrap();
        let old = book.get("a", "b").unwrap();
        assert!(old.direction("a", "b", 100000).is_none());
        assert!(serde_json::to_value(old)
            .unwrap()
            .get("directions")
            .is_none());
        book.complete_with(clock(160), ["b", "a"], 2, 0, Event::Paper, [None, policy()])
            .unwrap();
        let pair = book.get("a", "b").unwrap();
        assert_eq!(pair.score, 2);
        assert_eq!(pair.direction("a", "b", 160000).unwrap().trust, Some(2.));
        assert!(pair.direction("b", "a", 160000).is_none());
        book.complete_with(clock(220), AB, 3, 0, Event::Paper, [policy(), policy()])
            .unwrap();
        book.complete_with(
            clock(240),
            ["a", "c"],
            4,
            0,
            Event::Paper,
            [policy(), policy()],
        )
        .unwrap();
        drop(book);
        let book = Book::open(&path).unwrap();
        let pair = book.get("b", "a").unwrap();
        assert_eq!(pair.direction("a", "b", 240000).unwrap().trust, Some(2.5));
        let b = pair.direction("b", "a", 240000).unwrap();
        assert_eq!(b.trust, Some(2.));
        assert_eq!(b.experiences.len(), 1);
        assert_eq!(b.experiences[0].role, "responder");
        assert_eq!(b.experiences[0].subject.as_deref(), Some("a"));
        assert_eq!(
            book.get("a", "c")
                .unwrap()
                .direction("a", "c", 240000)
                .unwrap()
                .trust,
            Some(1.)
        );
    }

    #[test]
    fn receipts_are_atomic_and_clearing_rejects_late_replays() {
        let mut book = Book::open(std::path::Path::new(":memory:")).unwrap();
        let submit = |book: &mut Book, event| {
            book.complete_with(clock(100), AB, 1, 0, event, [policy(), policy()])
        };
        book.db.execute_batch("PRAGMA query_only=ON").unwrap();
        assert!(submit(&mut book, Event::Paper).is_err());
        assert!(book.get("a", "b").is_none());
        book.db.execute_batch("PRAGMA query_only=OFF").unwrap();
        assert!(submit(&mut book, Event::Paper).unwrap());
        assert!(!submit(&mut book, Event::Paper).unwrap());
        assert!(submit(&mut book, Event::Story).unwrap());
        let pair = book.get("a", "b").unwrap();
        assert_eq!((pair.score, pair.cards.len()), (1, 2));
        assert_eq!(
            pair.direction("a", "b", 100000).unwrap().experiences.len(),
            2
        );
        book.forget("b", "a").unwrap();
        assert!(!submit(&mut book, Event::Paper).unwrap());
        assert!(!submit(&mut book, Event::Story).unwrap());
        assert!(book.get("a", "b").is_none());
    }

    #[test]
    fn comfort_can_soothe_one_episode_without_clearing_the_other_pairs_avoidance() {
        let mut book = Book::open(std::path::Path::new(":memory:")).unwrap();
        let helper = ["c", "b"];
        assert!(book
            .complete_with(clock(1), AB, 1, 0, Event::Retreat, [policy(), policy()])
            .unwrap());
        let until = book.get("a", "b").unwrap().until;
        assert!(book
            .complete_episode(
                clock(70),
                helper,
                (2, 0),
                Event::Comfort,
                [policy(), policy()],
                1
            )
            .unwrap());
        assert!(!book
            .complete_episode(
                clock(71),
                helper,
                (2, 0),
                Event::Comfort,
                [policy(), policy()],
                1
            )
            .unwrap());
        let ab = book.get("a", "b").unwrap();
        assert_eq!(ab.until, until);
        let cb = book.get("b", "c").unwrap();
        assert!(book.get("a", "c").is_none());
        let prior = ab.direction("b", "a", 70000).unwrap();
        let next = cb.direction("b", "c", 70000).unwrap();
        assert_eq!(next.experiences.len(), 1);
        assert_eq!(next.experiences[0].kind, "social.comfort.completed");
        assert_eq!(prior.experiences[0].root_id, next.experiences[0].root_id);
    }

    #[test]
    fn only_retreating_pet_has_fear_and_old_records_expire_without_a_read_side_effect() {
        let mut book = Book::open(std::path::Path::new(":memory:")).unwrap();
        book.complete_with(clock(70), AB, 1, 0, Event::Retreat, [policy(), policy()])
            .unwrap();
        let pair = book.get("a", "b").unwrap();
        assert_eq!(pair.score, 0);
        assert!(pair.direction("a", "b", 70000).is_none());
        assert!(pair.direction("b", "a", 60000).is_none());
        assert_eq!(pair.direction("b", "a", 130000).unwrap().fear, Some(6.));
        assert!(pair
            .direction("b", "a", 670000)
            .unwrap()
            .experiences
            .is_empty());
        assert_eq!(pair.direction("b", "a", 70000).unwrap().fear, Some(12.));
    }

    #[test]
    fn damaged_direction_cannot_grant_trust_or_replace_a_different_pair() {
        let mut book = Book::open(std::path::Path::new(":memory:")).unwrap();
        book.complete_with(clock(1), AB, 1, 0, Event::Paper, [policy(), policy()])
            .unwrap();
        let initial = serde_json::to_value(book.get("a", "b").unwrap()).unwrap();
        for (field, bad) in [("trust", json!(150)), ("halfLifeMs", json!(0))] {
            let mut data = initial.clone();
            data["directions"][0][field] = bad;
            let pair: Bond = serde_json::from_value(data).unwrap();
            assert!(pair.direction("a", "b", 1000).is_none());
            assert_eq!(pair.direction("b", "a", 1000).unwrap().trust, Some(2.));
            assert_eq!(pair.score, 1);
        }
        let mut data = initial;
        data["directions"][0]["experiences"][0]["subject"] = json!("other");
        let pair: Bond = serde_json::from_value(data).unwrap();
        assert!(pair.direction("a", "b", 1000).is_none());
    }

    #[test]
    fn policy_caps_and_unknown_versions_are_independent_of_cards_and_legacy_budget() {
        let mut book = Book::open(std::path::Path::new(":memory:")).unwrap();
        let custom = Policy::from_snapshot(&Snapshot {
            module: Some(json!({"relationship":{"trustGiven":10,"cap":2,"repeatFactor":0}})),
            ..Default::default()
        });
        for i in 1..=8 {
            book.complete_with(
                clock(90 + i),
                AB,
                i as u64,
                0,
                Event::Paper,
                [Some(custom.clone()), None],
            )
            .unwrap();
        }
        let pair = book.get("a", "b").unwrap();
        let a = pair.direction("a", "b", 100000).unwrap();
        assert_eq!(a.trust, Some(2.));
        assert_eq!(a.experiences.len(), 5);
        let mut future = serde_json::to_value(pair).unwrap();
        future["directions"][0] = json!({"version":99,"future":true});
        let pair: Bond = serde_json::from_value(future).unwrap();
        assert!(pair.direction("a", "b", 100000).is_none());
        assert_eq!(pair.cards.len(), 1);
        assert_eq!(
            serde_json::to_value(pair).unwrap()["directions"][0]["version"],
            99
        );
    }
}
