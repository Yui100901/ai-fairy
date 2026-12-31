//! Local, bounded pair history. Only the native coordinator confirms a segment.
//! No names, model data, window coordinates or conversation text are stored.
mod attitude;
mod growth;
pub use attitude::{Attitude, Experience, Policy};
pub(crate) use growth::Simulation;
pub use growth::{GrowthUpdate, GrowthView, GrowthWrite};
use rusqlite::{params, Connection, Result};
use serde::{Deserialize, Serialize};
use std::{
    collections::{BTreeMap, BTreeSet},
    path::{Path, PathBuf},
};

#[derive(Clone, Copy, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum Event {
    Story,
    Rest,
    Mimic,
    Paper,
    Carry,
    Chase,
    Snuggle,
    Fly,
    Warn,
    Retreat,
    Counter,
    Tease,
    Comfort,
}

impl Event {
    fn warning(self) -> bool {
        matches!(
            self,
            Self::Warn | Self::Retreat | Self::Counter | Self::Tease
        )
    }
}

/// The first completion survives the five-entry activity window. Store
/// direction relative to the canonical pair, never a copy of either name.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Keepsake {
    event: Event,
    day: i64,
    reversed: bool,
}

impl Keepsake {
    pub fn anniversary(&self, event: &str) -> Option<i64> {
        (serde_json::to_value(self.event).ok()?.as_str()? == event).then_some(self.day)
    }
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Bond {
    #[serde(default, skip_serializing_if = "no_directions")]
    directions: [Option<attitude::Record>; 2],
    pub score: u8,
    pub paused: bool,
    pub recent: Vec<Event>,
    #[serde(default)]
    pub cards: Vec<Keepsake>,
    pub avoiding: Option<String>,
    pub until: i64,
    pub warned_day: i64,
    day: i64,
    earned: u8,
    last: i64,
    // The coordinator emits strictly ordered scenes, then ordered segments.
    // A durable launch serial allows an independent counter after a restart.
    watermark: (i64, u64, u8),
    #[serde(default)]
    story_watermark: (i64, u64, u8),
}

fn no_directions(pair: &[Option<attitude::Record>; 2]) -> bool {
    pair.iter().all(Option::is_none)
}

#[derive(Debug, Clone, Copy)]
pub struct Clock {
    pub seconds: i64,
    pub day: i64,
}

type Key = (String, String);
pub struct Book {
    path: PathBuf,
    db: Connection,
    launch: i64,
    pairs: BTreeMap<Key, Bond>,
    growth: BTreeMap<String, growth::Progress>,
    // A late callback from this launch cannot undo a clear. Never persisted.
    cleared: BTreeMap<Key, [(i64, u64, u8); 2]>,
}

fn key(a: &str, b: &str) -> Key {
    if a < b {
        (a.into(), b.into())
    } else {
        (b.into(), a.into())
    }
}

impl Book {
    pub fn open(path: &Path) -> Result<Self> {
        let db = Connection::open(path)?;
        db.execute_batch(
            "CREATE TABLE IF NOT EXISTS launches(serial INTEGER NOT NULL);
            INSERT INTO launches SELECT 0 WHERE NOT EXISTS(SELECT 1 FROM launches);
            UPDATE launches SET serial=serial+1;
            CREATE TABLE IF NOT EXISTS friends(a TEXT NOT NULL, b TEXT NOT NULL, data TEXT NOT NULL,
                PRIMARY KEY(a,b), CHECK(a<b));",
        )?;
        let launch = db.query_row("SELECT serial FROM launches", [], |r| r.get(0))?;
        let mut pairs = BTreeMap::new();
        {
            let mut query = db.prepare("SELECT a,b,data FROM friends")?;
            let mut rows = query.query([])?;
            while let Some(row) = rows.next()? {
                let json: String = row.get(2)?;
                let bond =
                    serde_json::from_str(&json).map_err(|_| rusqlite::Error::InvalidQuery)?;
                pairs.insert((row.get(0)?, row.get(1)?), bond);
            }
        }
        let growth = growth::load(&db)?;
        Ok(Self {
            growth,
            path: path.to_path_buf(),
            db,
            launch,
            pairs,
            cleared: BTreeMap::new(),
        })
    }

    pub fn launch(&self) -> i64 {
        self.launch
    }

    pub fn clock(&self) -> Result<Clock> {
        self.db.query_row(
            "SELECT unixepoch(), CAST(strftime('%Y%m%d','now','localtime') AS INTEGER)",
            [],
            |r| {
                Ok(Clock {
                    seconds: r.get(0)?,
                    day: r.get(1)?,
                })
            },
        )
    }

    pub fn entries(&self) -> impl Iterator<Item = (&Key, &Bond)> {
        self.pairs.iter()
    }
    pub fn get(&self, a: &str, b: &str) -> Option<&Bond> {
        self.pairs.get(&key(a, b))
    }

    fn store(&mut self, k: Key, bond: Bond, updates: growth::Changes) -> Result<()> {
        // Commit the two owners and pair receipt together before replacing the cache.
        let tx = self.db.transaction()?;
        let data = serde_json::to_string(&bond).map_err(|_| rusqlite::Error::InvalidQuery)?;
        tx.execute(
            "INSERT OR REPLACE INTO friends VALUES (?1,?2,?3)",
            params![k.0, k.1, data],
        )?;
        growth::save(&tx, &updates)?;
        tx.commit()?;
        self.growth.extend(updates);
        self.pairs.insert(k, bond);
        Ok(())
    }

    pub fn pause(&mut self, a: &str, b: &str, paused: bool) -> Result<()> {
        let mut pair = self.get(a, b).cloned().unwrap_or_default();
        pair.paused = paused;
        self.store(key(a, b), pair, vec![])
    }

    pub fn forget(&mut self, a: &str, b: &str) -> Result<()> {
        let k = key(a, b);
        let updates = self.filter_habits(|actor, subject| {
            !((actor == a && subject == b) || (actor == b && subject == a))
        });
        let tx = self.db.transaction()?;
        tx.execute("DELETE FROM friends WHERE a=?1 AND b=?2", params![k.0, k.1])?;
        growth::save(&tx, &updates)?;
        tx.commit()?;
        self.growth.extend(updates);
        if let Some(pair) = self.pairs.remove(&k) {
            let watermarks = self.cleared.entry(k).or_default();
            watermarks[0] = watermarks[0].max(pair.watermark);
            watermarks[1] = watermarks[1].max(pair.story_watermark);
        }
        Ok(())
    }

    /// Include disabled originals. A disabled pet may later return.
    pub fn retain(&mut self, ids: &BTreeSet<String>) -> Result<()> {
        let keep = |(a, b): &Key| ids.contains(a) && ids.contains(b);
        let updates = self.filter_habits(|_, partner| ids.contains(partner));
        let tx = self.db.transaction()?;
        growth::save(&tx, &updates)?;
        for owner in self.growth.keys().filter(|id| !ids.contains(*id)) {
            tx.execute("DELETE FROM development WHERE owner=?1", params![owner])?;
        }
        for (a, b) in self.pairs.keys().filter(|k| !keep(k)) {
            tx.execute("DELETE FROM friends WHERE a=?1 AND b=?2", params![a, b])?;
        }
        tx.commit()?;
        self.growth.extend(updates);
        self.growth.retain(|id, _| ids.contains(id));
        self.pairs.retain(|k, _| keep(k));
        self.cleared.retain(|k, _| keep(k));
        Ok(())
    }

    pub fn complete(
        &mut self,
        clock: Clock,
        ids: [&str; 2],
        scene: u64,
        segment: u8,
        event: Event,
    ) -> Result<bool> {
        self.complete_with(clock, ids, scene, segment, event, [None, None])
    }

    pub fn complete_with(
        &mut self,
        clock: Clock,
        ids: [&str; 2],
        scene: u64,
        segment: u8,
        event: Event,
        policies: [Option<Policy>; 2],
    ) -> Result<bool> {
        self.complete_episode(clock, ids, (scene, segment), event, policies, scene)
    }

    /// A continuation has its own deduplication watermark, but the same
    /// originating cue as the previous encounter in the experience history.
    pub fn complete_episode(
        &mut self,
        clock: Clock,
        ids: [&str; 2],
        (scene, segment): (u64, u8),
        event: Event,
        policies: [Option<Policy>; 2],
        root: u64,
    ) -> Result<bool> {
        let [a, b] = ids;
        let mut pair = self.get(a, b).cloned().unwrap_or_default();
        let receipt = (self.launch, scene, segment);
        let watermark = if event == Event::Story {
            &mut pair.story_watermark
        } else {
            &mut pair.watermark
        };
        if a == b
            || pair.paused
            || receipt <= *watermark
            || self
                .cleared
                .get(&key(a, b))
                .is_some_and(|v| receipt <= v[usize::from(event == Event::Story)])
        {
            return Ok(false);
        }
        *watermark = receipt;
        if clock.day > pair.day {
            pair.day = clock.day;
            pair.earned = 0;
        }
        if event.warning() {
            if pair.warned_day >= clock.day {
                return Ok(false);
            }
            pair.warned_day = clock.day;
            if matches!(event, Event::Retreat | Event::Counter) {
                pair.avoiding = Some(if event == Event::Counter { a } else { b }.into());
                pair.until = clock.seconds + 180;
            }
        } else if event != Event::Rest
            && clock.day == pair.day
            && pair.score < 6
            && pair.earned < 3
            && (pair.last == 0 || clock.seconds >= pair.last + 60)
        {
            pair.last = clock.seconds;
            pair.earned += 1;
            pair.score += 1;
        }
        // One card per event and unordered pair, in the same write as the
        // receipt. Simple warnings and yielding do not grant a keepsake.
        if (!event.warning() || event == Event::Counter)
            && !pair.cards.iter().any(|c| c.event == event)
        {
            pair.cards.insert(
                0,
                Keepsake {
                    event,
                    day: clock.day,
                    reversed: a > b,
                },
            );
        }
        let updates = self.learn(clock, ids, receipt, event, &policies);
        pair.update_attitudes(clock, ids, (self.launch, root, segment), event, policies);
        pair.recent.insert(0, event);
        pair.recent.truncate(5);
        self.store(key(a, b), pair, updates)?;
        Ok(true)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    const AB: [&str; 2] = ["a", "b"];
    fn at(seconds: i64, day: i64) -> Clock {
        Clock { seconds, day }
    }
    #[test]
    fn cards_are_firsts_and_survive_rollover_without_changing_the_budget() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("cards.sqlite");
        let mut book = Book::open(&path).unwrap();
        let clock = at(100, 20261229);
        assert!(book.complete(clock, ["b", "a"], 1, 0, Event::Rest).unwrap());
        assert_eq!(book.get("a", "b").unwrap().score, 0);
        assert!(!book.complete(clock, AB, 1, 0, Event::Paper).unwrap());
        for scene in 2..9 {
            assert!(book.complete(clock, AB, scene, 0, Event::Paper).unwrap());
        }
        assert!(book.get("b", "c").is_none());
        drop(book);
        let mut book = Book::open(&path).unwrap();
        let pair = book.get("b", "a").unwrap();
        assert_eq!(pair.recent, vec![Event::Paper; 5]);
        assert_eq!(pair.cards.len(), 2);
        assert!(pair.cards[1].reversed);
        assert_eq!(pair.cards[1].day, clock.day);
        assert_eq!(pair.score, 1);
        let mut old = serde_json::to_value(pair).unwrap();
        old.as_object_mut().unwrap().remove("cards");
        assert!(serde_json::from_value::<Bond>(old)
            .unwrap()
            .cards
            .is_empty());
        book.pause("b", "a", true).unwrap();
        assert!(!book.complete(clock, AB, 9, 0, Event::Counter).unwrap());
        book.pause("a", "b", false).unwrap();
        assert!(book.complete(clock, AB, 10, 0, Event::Counter).unwrap());
        assert_eq!(book.get("a", "b").unwrap().cards.len(), 3);
        book.forget("a", "b").unwrap();
        assert!(Book::open(&path).unwrap().get("a", "b").is_none());
    }

    #[test]
    fn one_receipt_per_pair_and_segment_with_a_durable_daily_budget() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("pairs.sqlite");
        let mut book = Book::open(&path).unwrap();
        assert!(book.clock().unwrap().day > 20000101);
        assert!(book.complete(at(100, 1), AB, 1, 0, Event::Mimic).unwrap());
        assert!(!book
            .complete(at(160, 1), ["b", "a"], 1, 0, Event::Mimic)
            .unwrap());
        for (id, t) in [(2, 159), (3, 160), (4, 220), (5, 280)] {
            book.complete(at(t, 1), AB, id, 0, Event::Paper).unwrap();
        }
        assert_eq!(book.get("b", "a").unwrap().score, 3);
        drop(book);
        let mut book = Book::open(&path).unwrap();
        for (i, t, day) in [
            (1, 300, 1),
            (2, 301, 2),
            (3, 302, 1),
            (4, 361, 2),
            (5, 421, 2),
            (6, 481, 3),
        ] {
            book.complete(at(t, day), AB, i, 0, Event::Carry).unwrap();
        }
        let pair = book.get("a", "b").unwrap();
        assert_eq!((pair.score, pair.recent.len()), (6, 5));
        assert!(book.get("a", "c").is_none());
    }

    #[test]
    fn warning_is_directional_and_never_awards_or_deducts_points() {
        let mut book = Book::open(Path::new(":memory:")).unwrap();
        book.complete(at(100, 1), AB, 1, 0, Event::Paper).unwrap();
        book.complete(at(200, 1), AB, 2, 0, Event::Retreat).unwrap();
        assert!(!book.complete(at(600, 1), AB, 3, 0, Event::Counter).unwrap());
        let pair = book.get("a", "b").unwrap();
        assert_eq!(
            (pair.score, pair.avoiding.as_deref(), pair.until),
            (1, Some("b"), 380)
        );
        assert!(book.get("b", "c").is_none());
        assert!(!book
            .complete(at(300, 1), ["b", "b"], 3, 0, Event::Mimic)
            .unwrap());
    }

    #[test]
    fn pause_clear_and_removal_affect_only_actual_participants() {
        let mut book = Book::open(Path::new(":memory:")).unwrap();
        book.pause("a", "b", true).unwrap();
        assert!(!book.complete(at(100, 1), AB, 1, 0, Event::Mimic).unwrap());
        book.pause("b", "a", false).unwrap();
        book.complete(at(100, 1), AB, 2, 0, Event::Paper).unwrap();
        book.complete(at(101, 1), ["b", "c"], 2, 1, Event::Paper)
            .unwrap();
        book.retain(&BTreeSet::from(["c".into(), "b".into()]))
            .unwrap();
        assert!(book.get("a", "b").is_none());
        assert_eq!(book.get("c", "b").unwrap().score, 1);
        book.forget("c", "b").unwrap();
        assert_eq!(book.entries().count(), 0);
    }
}
