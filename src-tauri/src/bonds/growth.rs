//! Optional on-device development. Only Book::complete_with supplies evidence.
//! Never copy partner IDs, counts or learned traits into a public recipe.
mod write;
use super::{Book, Clock, Event, Policy};
use crate::psychology::Snapshot;
use rusqlite::{params, Connection, Result};
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, BTreeSet};
pub use write::{GrowthUpdate, GrowthWrite};

type Values = BTreeMap<String, f64>;
pub(super) type Changes = Vec<(String, Progress)>;

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Rule {
    id: String,
    on: String,
    #[serde(rename = "trait")]
    dimension: String,
    #[serde(skip)]
    base: f64,
    min_sessions: usize,
    min_days: usize,
    min_partners: usize,
    step: f64,
    limit: f64,
    half_life_ms: i64,
}

#[derive(Debug, Clone, Default)]
pub(super) struct Learning {
    grow: bool,
    rules: Vec<Rule>,
}
fn baseline(snapshot: &Snapshot, key: &str) -> f64 {
    snapshot.local["traits"][key]
        .as_f64()
        .or_else(|| snapshot.module.as_ref()?["traits"][key].as_f64())
        .unwrap_or(50.)
        .clamp(0., 100.)
}
fn bounded(value: f64, base: f64, limit: f64) -> f64 {
    let cap = limit.clamp(0., 15.);
    value.clamp((-cap).max(-base), cap.min(100. - base))
}

impl Learning {
    pub(super) fn new(snapshot: &Snapshot) -> Self {
        let mode = snapshot.local["growth"].as_str();
        if !snapshot.enabled
            || snapshot.problem.is_some()
            || !matches!(mode, Some("habits" | "enabled"))
        {
            return Self::default();
        }
        let Some(module) = snapshot.module.as_ref() else {
            return Self::default();
        };
        let mut rules =
            serde_json::from_value::<Vec<Rule>>(module["development"].clone()).unwrap_or_default();
        for rule in &mut rules {
            rule.base = baseline(snapshot, &rule.dimension);
        }
        if let Some(locks) = snapshot.local["locked"].as_array() {
            rules.retain(|r| !locks.iter().any(|k| k == &r.dimension))
        }
        Self {
            grow: mode == Some("enabled"),
            rules,
        }
    }
}

#[derive(Debug, Clone, Deserialize, Serialize)]
struct Habit {
    rule: String,
    subject: String,
    at: i64,
    half_life: i64,
    value: f64,
    sessions: usize,
    days: BTreeSet<i64>,
    // Habit-only evidence must never be retroactively counted as growth.
    #[serde(default)]
    growth_sessions: usize,
    #[serde(default)]
    growth_days: BTreeSet<i64>,
}
impl Habit {
    fn strength(&self, at: i64) -> f64 {
        let elapsed = at.saturating_sub(self.at).max(0);
        self.value * 0.5f64.powf(elapsed as f64 / self.half_life.max(1) as f64)
    }
}

#[derive(Debug, Clone, Default, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Progress {
    revision: u64,
    day: i64,
    offsets: Values,
    last_step: BTreeMap<String, i64>,
    habits: Vec<Habit>,
    // Per rule and channel, a story with multiple guests is one independent
    // session. The Book watermark already deduplicates segment outcomes.
    sessions: BTreeMap<String, (i64, u64)>,
}

#[derive(Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct GrowthView {
    pub revision: u64,
    pub offsets: Values,
    pub last_step: BTreeMap<String, i64>,
    pub habit_count: usize,
}

#[derive(Clone, Copy)]
struct Session<'a> {
    partner: &'a str,
    clock: Clock,
    id: (i64, u64),
    story: bool,
}

impl Progress {
    fn apply(
        &mut self,
        rule: &Rule,
        session: Session<'_>,
        grow: bool,
        active: impl Fn(&str) -> bool,
    ) -> bool {
        let Session {
            partner,
            clock,
            id,
            story,
        } = session;
        let at = clock.seconds.saturating_mul(1000);
        if !active(partner) || self.day > clock.day || clock.day <= 0 || at < 0 {
            return false;
        }
        let key = format!("{}:{}", u8::from(story), rule.id);
        if self.sessions.get(&key).is_some_and(|last| *last >= id) {
            return false;
        }
        if self
            .habits
            .iter()
            .any(|h| h.rule == rule.id && h.at > at && active(&h.subject))
        {
            return false;
        }
        if self.sessions.len() >= 256 && !self.sessions.contains_key(&key) {
            self.sessions.pop_first();
        }
        self.sessions.insert(key, id);
        self.day = clock.day;

        // A pause keeps the row intact. On resume the normal lifetime still
        // runs from the original observation, never from the resume date.
        self.habits
            .retain(|h| !active(&h.subject) || h.strength(at) >= 0.01);
        let position = self
            .habits
            .iter()
            .position(|h| h.rule == rule.id && h.subject == partner);
        let mut habit = position
            .map(|i| self.habits.remove(i))
            .unwrap_or_else(|| Habit {
                rule: rule.id.clone(),
                subject: partner.into(),
                at,
                half_life: rule.half_life_ms,
                value: 0.,
                sessions: 0,
                days: BTreeSet::new(),
                growth_sessions: 0,
                growth_days: BTreeSet::new(),
            });
        habit.sessions = (habit.sessions + 1).min(1000);
        habit.value = (habit.strength(at) + 10. / (habit.sessions as f64).sqrt()).min(100.);
        habit.half_life = rule.half_life_ms;
        habit.at = at;
        habit.days.insert(clock.day);
        if habit.days.len() > 365 {
            habit.days.pop_first();
        }
        if grow {
            habit.growth_sessions = (habit.growth_sessions + 1).min(1000);
            habit.growth_days.insert(clock.day);
            if habit.growth_days.len() > 365 {
                habit.growth_days.pop_first();
            }
        }
        self.habits.push(habit);
        if self.habits.len() > 256 {
            // The newly recorded partner is active, so there is always a
            // removable row without evicting a paused partner.
            if let Some(i) = self.habits.iter().position(|h| active(&h.subject)) {
                self.habits.remove(i);
            }
        }

        if !grow
            || self
                .last_step
                .get(&rule.dimension)
                .is_some_and(|day| *day >= clock.day)
        {
            return true;
        }
        let evidence = self
            .habits
            .iter()
            .filter(|h| h.rule == rule.id && h.growth_sessions > 0 && active(&h.subject));
        let days = evidence
            .clone()
            .flat_map(|h| &h.growth_days)
            .collect::<BTreeSet<_>>();
        if evidence.clone().count() >= rule.min_partners
            && days.len() >= rule.min_days
            && evidence.map(|h| h.growth_sessions).sum::<usize>() >= rule.min_sessions
        {
            let offset = self.offsets.entry(rule.dimension.clone()).or_default();
            let existing = bounded(*offset, rule.base, rule.limit);
            *offset = bounded(existing + rule.step.clamp(-1., 1.), rule.base, rule.limit);
            self.last_step.insert(rule.dimension.clone(), clock.day);
        }
        true
    }
}

pub(super) fn load(db: &Connection) -> Result<BTreeMap<String, Progress>> {
    db.execute_batch(
        "CREATE TABLE IF NOT EXISTS development(
        owner TEXT PRIMARY KEY, version INTEGER NOT NULL, data TEXT NOT NULL
    ) STRICT;",
    )?;
    let mut map = BTreeMap::new();
    let mut q = db.prepare("SELECT owner,data FROM development WHERE version=1")?;
    let mut rows = q.query([])?;
    while let Some(row) = rows.next()? {
        let data: String = row.get(1)?;
        if let Ok(p) = serde_json::from_str::<Progress>(&data) {
            map.insert(row.get(0)?, p);
        }
    }
    Ok(map)
}

pub(super) fn save(db: &Connection, updates: &Changes) -> Result<()> {
    for (owner, progress) in updates {
        let data = serde_json::to_string(progress).map_err(|_| rusqlite::Error::InvalidQuery)?;
        if db.execute(
            "INSERT INTO development VALUES (?1,1,?2) ON CONFLICT(owner)
            DO UPDATE SET data=excluded.data WHERE development.version=1",
            params![owner, data],
        )? != 1
        {
            return Err(rusqlite::Error::InvalidQuery);
        }
    }
    Ok(())
}

impl Book {
    fn active_partner(&self, owner: &str, partner: &str) -> bool {
        self.get(owner, partner).is_none_or(|pair| !pair.paused)
    }

    /// Avoid scanning the habit ledger when only the owner's offsets
    /// are needed to refresh a live policy.
    pub fn growth_offsets(&self, owner: &str) -> Option<&BTreeMap<String, f64>> {
        self.growth.get(owner).map(|row| &row.offsets)
    }

    pub fn development(&self, owner: &str) -> GrowthView {
        let Some(p) = self.growth.get(owner) else {
            return GrowthView::default();
        };
        GrowthView {
            revision: p.revision,
            offsets: p.offsets.clone(),
            last_step: p.last_step.clone(),
            habit_count: p
                .habits
                .iter()
                .filter(|h| self.active_partner(owner, &h.subject))
                .count(),
        }
    }
    pub fn habit(&self, owner: &str, partner: &str, at: i64) -> f64 {
        if !self.active_partner(owner, partner) {
            return 0.;
        }
        strength(self.growth.get(owner), partner, at)
    }
    /// Persist reduced headroom as soon as a revised base becomes active.
    /// Lowering that base again must not reveal a previously clipped surplus.
    pub fn reconcile_development(&mut self, owner: &str, snapshot: &Snapshot) -> Result<()> {
        if let Some(next) = self.clipped(owner, snapshot)? {
            let updates = vec![(owner.to_owned(), next)];
            save(&self.db, &updates)?;
            self.growth.extend(updates);
        }
        Ok(())
    }

    pub fn reset_development(
        &mut self,
        owner: &str,
        revision: u64,
        scope: &str,
    ) -> Result<GrowthView> {
        let row = self.reset_row(owner, revision, scope)?;
        let updates = vec![(owner.to_owned(), row)];
        save(&self.db, &updates)?;
        self.growth.extend(updates);
        Ok(self.development(owner))
    }

    pub(super) fn learn(
        &self,
        clock: Clock,
        ids: [&str; 2],
        receipt: (i64, u64, u8),
        event: Event,
        policies: &[Option<Policy>; 2],
    ) -> Changes {
        learn(
            &self.growth,
            clock,
            ids,
            receipt,
            event,
            policies,
            |owner, peer| self.active_partner(owner, peer),
        )
    }

    pub(super) fn filter_habits(&self, keep: impl Fn(&str, &str) -> bool) -> Changes {
        let mut changes = vec![];
        for (owner, row) in &self.growth {
            if row.habits.iter().all(|h| keep(owner, &h.subject)) {
                continue;
            }
            let mut next = row.clone();
            next.habits.retain(|h| keep(owner, &h.subject));
            next.revision += 1;
            changes.push((owner.clone(), next));
        }
        changes
    }
}

// This in-memory ledger has no database connection, and cannot reach a
// desktop Book. Both callers use the same evidence and receipt rules.
#[derive(Default)]
pub(crate) struct Simulation(BTreeMap<String, Progress>);

impl Simulation {
    pub(crate) fn settle(
        &mut self,
        clock: Clock,
        ids: [&str; 2],
        receipt: (i64, u64, u8),
        event: Event,
        policies: &[Option<Policy>; 2],
    ) {
        let updates = learn(&self.0, clock, ids, receipt, event, policies, |_, _| true);
        self.0.extend(updates);
    }
    pub(crate) fn view(&self, owner: &str) -> serde_json::Value {
        let empty = Progress::default();
        let p = self.0.get(owner).unwrap_or(&empty);
        serde_json::json!({"day":p.day,"offsets":p.offsets,"habitCount":p.habits.len(),
            "sessions":p.habits.iter().map(|h|h.sessions).sum::<usize>()})
    }
    pub(crate) fn habit(&self, owner: &str, partner: &str, at: i64) -> f64 {
        strength(self.0.get(owner), partner, at)
    }
}

fn strength(progress: Option<&Progress>, partner: &str, at: i64) -> f64 {
    progress
        .into_iter()
        .flat_map(|p| &p.habits)
        .filter(|h| h.subject == partner && at >= h.at)
        .map(|h| h.strength(at))
        .filter(|value| *value >= 0.01)
        .fold(0., f64::max)
}

fn learn(
    growth: &BTreeMap<String, Progress>,
    clock: Clock,
    ids: [&str; 2],
    receipt: (i64, u64, u8),
    event: Event,
    policies: &[Option<Policy>; 2],
    active: impl Fn(&str, &str) -> bool,
) -> Changes {
    let mut updates = vec![];
    if event.warning() || event == Event::Rest {
        return updates;
    }
    for (i, entry) in policies.iter().enumerate() {
        let Some(policy) = entry else { continue };
        let learning = &policy.learning;
        if learning.rules.is_empty() {
            continue;
        }
        let session = Session {
            partner: ids[1 - i],
            clock,
            id: (receipt.0, receipt.1),
            story: event == Event::Story,
        };
        let mut next = growth.get(ids[i]).cloned().unwrap_or_default();
        let mut changed = false;
        for rule in &learning.rules {
            if !(rule.on == "social.cooperation.completed" && event != Event::Comfort)
                && !(event == Event::Comfort && rule.on == "social.comfort.completed")
                && !(event == Event::Paper && receipt.2 > 0 && rule.on == "social.relay.completed")
            {
                continue;
            }
            changed |= next.apply(rule, session, learning.grow, |peer| active(ids[i], peer));
        }
        if changed {
            next.revision += 1;
            updates.push((ids[i].into(), next))
        }
    }
    updates
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn policy(mode: &str, locked: bool) -> Option<Policy> {
        let mut local = json!({"growth":mode});
        if locked {
            local["locked"] = json!(["extraversion"]);
        }
        Some(Policy::from_snapshot(&Snapshot {
            enabled: true,
            local,
            module: Some(
                json!({"development":[{"id":"cooperate","on":"social.cooperation.completed",
                "trait":"extraversion","minSessions":5,"minDays":3,"minPartners":2,
                "step":1,"limit":15,"halfLifeMs":864000000}]}),
            ),
            ..Default::default()
        }))
    }
    fn submit(
        book: &mut Book,
        day: i64,
        scene: u64,
        partner: &str,
        mode: &str,
        lock: bool,
    ) -> Result<bool> {
        let clock = Clock {
            seconds: day * 86400,
            day,
        };
        book.complete_with(
            clock,
            ["alpha", partner],
            scene,
            0,
            Event::Paper,
            [policy(mode, lock), None],
        )
    }
    #[test]
    fn paused_evidence_cannot_supply_a_partner_a_day_or_a_session() {
        // With beta the rule qualifies in each case. Without beta, exactly
        // one of the three independent thresholds remains unmet.
        for (missing, active) in [
            (
                "partner",
                vec![(1, "c"), (1, "c"), (2, "c"), (2, "c"), (3, "c")],
            ),
            (
                "day",
                vec![(2, "c"), (2, "c"), (2, "d"), (3, "c"), (3, "d")],
            ),
            ("session", vec![(1, "c"), (2, "c"), (2, "d"), (3, "c")]),
        ] {
            let dir = tempfile::tempdir().unwrap();
            let path = dir.path().join("paused.sqlite");
            let mut book = Book::open(&path).unwrap();
            let at = 3 * 86_400_000;
            assert!(submit(&mut book, 1, 1, "beta", "enabled", false).unwrap());
            let original = book.habit("alpha", "beta", at);
            assert!(original > 0.);
            book.pause("beta", "alpha", true).unwrap();
            assert!(!submit(&mut book, 1, 2, "beta", "enabled", false).unwrap());
            assert_eq!(book.development("alpha").revision, 1);
            assert_eq!(book.development("alpha").habit_count, 0);
            drop(book);
            let mut book = Book::open(&path).unwrap();
            for (i, (day, peer)) in active.into_iter().enumerate() {
                assert!(submit(&mut book, day, i as u64 + 1, peer, "enabled", false).unwrap());
            }
            assert_eq!(book.habit("alpha", "beta", at), 0.);
            assert!(book.habit("alpha", "c", at) > 0.);
            let paused = book.development("alpha");
            assert!(paused.offsets.is_empty(), "{missing}");
            assert!(paused.last_step.is_empty());
            book.pause("alpha", "beta", false).unwrap();
            let resumed = book.development("alpha");
            assert_eq!(resumed.habit_count, paused.habit_count + 1);
            assert_eq!(resumed.revision, paused.revision);
            assert_eq!(book.habit("alpha", "beta", at), original);
            assert!(resumed.offsets.is_empty());
            assert!(submit(&mut book, 3, 9, "c", "enabled", false).unwrap());
            assert_eq!(book.development("alpha").offsets["extraversion"], 1.);
            assert!(!submit(&mut book, 3, 9, "c", "enabled", false).unwrap());
        }
    }

    #[test]
    fn resume_does_not_refresh_an_expired_habit() {
        let mut book = Book::open(std::path::Path::new(":memory:")).unwrap();
        submit(&mut book, 1, 1, "beta", "enabled", false).unwrap();
        book.pause("alpha", "beta", true).unwrap();
        for day in 500..=504 {
            submit(&mut book, day, day as u64, "gamma", "enabled", false).unwrap();
        }
        assert_eq!(book.growth["alpha"].habits.len(), 2);
        book.pause("alpha", "beta", false).unwrap();
        assert_eq!(book.habit("alpha", "beta", 505 * 86_400_000), 0.);
        submit(&mut book, 505, 505, "gamma", "enabled", false).unwrap();
        assert!(book.development("alpha").offsets.is_empty());
        assert_eq!(book.development("alpha").habit_count, 1);
    }

    #[test]
    fn growth_requires_independent_partners_and_survives_restarts() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("growth.sqlite");
        let mut book = Book::open(&path).unwrap();
        for _ in 0..100 {
            submit(&mut book, 1, 1, "beta", "enabled", false).unwrap();
        }
        assert_eq!(book.development("alpha").revision, 1);
        assert_eq!(book.development("beta").habit_count, 0);
        assert_eq!(book.habit("alpha", "beta", 86400000), 10.);
        for (day, scene, peer) in [
            (1, 2, "gamma"),
            (2, 3, "beta"),
            (2, 4, "gamma"),
            (3, 5, "beta"),
            (3, 6, "gamma"),
        ] {
            assert!(submit(&mut book, day, scene, peer, "enabled", false).unwrap());
        }
        assert_eq!(book.development("alpha").offsets["extraversion"], 1.);
        drop(book);
        let mut book = Book::open(&path).unwrap();
        for (seq, day, mode, locked) in [
            (1, 3, "enabled", false),
            (2, 2, "enabled", false),
            (3, 4, "enabled", true),
            (4, 5, "off", false),
            (5, 6, "habits", false),
        ] {
            submit(&mut book, day, seq, "beta", mode, locked).unwrap();
        }
        assert_eq!(book.development("alpha").offsets["extraversion"], 1.);
        for day in 7..30 {
            submit(
                &mut book,
                day,
                day as u64,
                if day % 2 == 0 { "beta" } else { "gamma" },
                "enabled",
                false,
            )
            .unwrap();
        }
        assert_eq!(book.development("alpha").offsets["extraversion"], 15.);
        book.forget("alpha", "beta").unwrap();
        assert_eq!(book.habit("alpha", "beta", 30 * 86400000), 0.);
        assert!(book.habit("alpha", "gamma", 30 * 86400000) > 0.);
        assert!(!submit(&mut book, 30, 28, "beta", "enabled", false).unwrap());
        let revision = book.development("alpha").revision;
        assert!(book
            .reset_development("alpha", revision - 1, "habits")
            .is_err());
        let cleared = book.reset_development("alpha", revision, "habits").unwrap();
        assert_eq!(cleared.habit_count, 0);
        assert_eq!(cleared.offsets["extraversion"], 15.);
        let reset = book
            .reset_development("alpha", cleared.revision, "extraversion")
            .unwrap();
        assert!(reset.offsets.is_empty());
        book.retain(&BTreeSet::from(["gamma".to_string()])).unwrap();
        drop(book);
        assert_eq!(Book::open(&path).unwrap().development("alpha").revision, 0);
    }
    #[test]
    fn failed_growth_write_rolls_back_pair_receipt_and_cache() {
        let mut book = Book::open(std::path::Path::new(":memory:")).unwrap();
        book.db.execute_batch("CREATE TRIGGER refuse BEFORE INSERT ON development BEGIN SELECT RAISE(ABORT,'simulated failure'); END;").unwrap();
        assert!(submit(&mut book, 1, 1, "beta", "enabled", false).is_err());
        assert!(book.get("alpha", "beta").is_none());
        assert_eq!(book.development("alpha").revision, 0);
        let n: i64 = book
            .db
            .query_row("SELECT count(*) FROM friends", [], |row| row.get(0))
            .unwrap();
        assert_eq!(n, 0);
        book.db.execute_batch("DROP TRIGGER refuse").unwrap();
        assert!(submit(&mut book, 1, 1, "beta", "enabled", false).unwrap());
        assert_eq!(book.development("alpha").revision, 1);
        assert_eq!(book.get("alpha", "beta").unwrap().score, 1);
    }

    fn profile(base: f64, step: f64) -> Snapshot {
        Snapshot {
            enabled: true,
            local: json!({"growth":"enabled","traits":{"extraversion":base}}),
            module: Some(json!({"traits":{"extraversion":50},"development":[
            {"id":"cooperate","on":"social.cooperation.completed","trait":"extraversion",
             "minSessions":5,"minDays":3,"minPartners":2,"step":step,"limit":15,"halfLifeMs":864000000}]})),
            ..Default::default()
        }
    }
    #[test]
    fn psychology_growth_storage_is_limited_by_remaining_trait_headroom() {
        for (base, step, expected) in [(98., 1., 2.), (2., -1., -2.)] {
            let dir = tempfile::tempdir().unwrap();
            let path = dir.path().join("headroom.sqlite");
            let mut book = Book::open(&path).unwrap();
            let mut snapshot = profile(base, step);
            for i in 1..=16 {
                let day = (i + 1) / 2;
                let peer = if i % 2 == 0 { "gamma" } else { "beta" };
                let clock = Clock {
                    day,
                    seconds: day * 86_400,
                };
                book.complete_with(
                    clock,
                    ["alpha", peer],
                    i as u64,
                    0,
                    Event::Paper,
                    [Some(Policy::from_snapshot(&snapshot)), None],
                )
                .unwrap();
                let values = book.development("alpha").offsets;
                if i < 5 {
                    assert!(values.is_empty())
                } else if i <= 6 {
                    assert_eq!(values["extraversion"], step)
                } else {
                    assert_eq!(values["extraversion"], expected)
                }
            }
            drop(book);
            let mut book = Book::open(&path).unwrap();
            assert_eq!(book.development("alpha").offsets["extraversion"], expected);
            snapshot.local["traits"]["extraversion"] = json!(base + step);
            book.reconcile_development("alpha", &snapshot).unwrap();
            snapshot.local["traits"]["extraversion"] = json!(50);
            book.reconcile_development("alpha", &snapshot).unwrap();
            drop(book);
            assert_eq!(
                Book::open(&path).unwrap().development("alpha").offsets["extraversion"],
                step
            );
        }
    }
    #[test]
    fn psychology_habits_do_not_turn_into_queued_growth_after_opt_in() {
        let mut book = Book::open(std::path::Path::new(":memory:")).unwrap();
        for i in 1..=5 {
            submit(
                &mut book,
                i,
                i as u64,
                if i % 2 == 0 { "beta" } else { "gamma" },
                "habits",
                false,
            )
            .unwrap();
        }
        submit(&mut book, 6, 6, "beta", "enabled", true).unwrap();
        submit(&mut book, 7, 7, "gamma", "enabled", false).unwrap();
        assert!(book.development("alpha").offsets.is_empty());
        assert_eq!(book.development("alpha").habit_count, 2);
    }
}
