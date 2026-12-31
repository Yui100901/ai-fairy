//! Optional, per-original human interaction score. No partner IDs, scene
//! payloads, user names, positions, media or raw event identifiers. Never part
//! of a profile, a recipe, a character package or a recipient projection.
#[cfg(test)]
mod tests;

use rusqlite::{params, Connection, OptionalExtension, TransactionBehavior};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{
    collections::{BTreeSet, VecDeque},
    path::Path,
};

const RECENT: usize = 128;
const DAY: i64 = 86_400;
const MAX_REVISION: u64 = (1 << 53) - 1;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Policy {
    pub enabled: bool,
    pub cooldown_seconds: u32,
    pub cap: u16,
    pub daily_cap: u16,
    /// Zero disables decay. Each full period without credit costs one point.
    pub decay_days: u16,
}

impl Default for Policy {
    fn default() -> Self {
        Self {
            enabled: false,
            cooldown_seconds: 60,
            cap: 100,
            daily_cap: 10,
            decay_days: 7,
        }
    }
}

impl Policy {
    fn valid(self) -> bool {
        (1..=86_400).contains(&self.cooldown_seconds)
            && (1..=1_000).contains(&self.cap)
            && (1..=100).contains(&self.daily_cap)
            && self.decay_days <= 365
    }
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct View {
    pub revision: u64,
    pub policy: Policy,
    pub score: u16,
    pub earned_today: u16,
    pub cooldown_remaining: u32,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Outcome {
    Added,
    Disabled,
    Duplicate,
    CoolingDown,
    AtCap,
    DailyCap,
    Stale,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Error {
    Invalid,
    Unavailable,
    Stale,
}

impl From<rusqlite::Error> for Error {
    fn from(_: rusqlite::Error) -> Self {
        Self::Unavailable
    }
}

type Result<T> = std::result::Result<T, Error>;

#[derive(Clone, Copy)]
struct Clock {
    seconds: i64,
    day: i64,
}

#[derive(Default, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Record {
    revision: u64,
    policy: Policy,
    score: u16,
    earned: u16,
    day: i64,
    last: Option<i64>,
    decay_from: i64,
    recent: VecDeque<[u8; 16]>,
}

impl Record {
    fn advance(&mut self, now: Clock) {
        // A local date change can reset the daily allowance, but a backwards
        // clock jump must never grant a second allowance or undo a cooldown.
        if self.day < now.day && self.last.is_none_or(|last| last <= now.seconds) {
            self.day = now.day;
            self.earned = 0;
        }
        if self.policy.enabled && self.policy.decay_days > 0 && self.score > 0 {
            let period = DAY * i64::from(self.policy.decay_days);
            let elapsed = now.seconds.saturating_sub(self.decay_from).max(0);
            let lost = (elapsed / period).min(i64::from(self.score));
            self.score -= lost as u16;
            self.decay_from += lost * period;
        }
    }

    fn remaining(&self, now: Clock) -> u32 {
        let Some(last) = self.last.filter(|_| self.policy.enabled) else {
            return 0;
        };
        let elapsed = now.seconds.saturating_sub(last).max(0);
        (i64::from(self.policy.cooldown_seconds) - elapsed).max(0) as u32
    }

    fn view(&self, now: Clock) -> View {
        View {
            revision: self.revision,
            policy: self.policy,
            score: self.score,
            earned_today: self.earned,
            cooldown_remaining: self.remaining(now),
        }
    }

    fn edit(&mut self, now: Clock, revision: u64, policy: Option<Policy>) -> Result<View> {
        if revision != self.revision || revision >= MAX_REVISION {
            return Err(Error::Stale);
        }
        if let Some(next) = policy {
            if !next.valid() {
                return Err(Error::Invalid);
            }
            if next.enabled != self.policy.enabled || next.decay_days != self.policy.decay_days {
                // Disabled time does not count as unattended time.
                self.decay_from = now.seconds;
            }
            self.policy = next;
            self.score = self.score.min(next.cap);
        } else {
            *self = Self {
                policy: self.policy,
                ..Self::default()
            };
        }
        // Pending confirmations from before a clear or policy change expire.
        self.revision = revision + 1;
        Ok(self.view(now))
    }

    fn credit(&mut self, now: Clock, revision: u64, owner: &str, event: &str) -> Outcome {
        if self.revision != revision {
            return Outcome::Stale;
        }
        if !self.policy.enabled {
            return Outcome::Disabled;
        }
        let digest = Sha256::new()
            .chain_update(owner)
            .chain_update([0])
            .chain_update(event)
            .finalize();
        let mut stamp = [0; 16];
        stamp.copy_from_slice(&digest[..16]);
        if self.recent.contains(&stamp) {
            return Outcome::Duplicate;
        }
        if self.score >= self.policy.cap {
            return Outcome::AtCap;
        }
        if self.earned >= self.policy.daily_cap {
            return Outcome::DailyCap;
        }
        if self.remaining(now) > 0 {
            return Outcome::CoolingDown;
        }
        self.last = Some(now.seconds);
        self.decay_from = now.seconds;
        self.earned += 1;
        self.score += 1;
        // Even at the shortest cooldown this covers more than two minutes
        // of awards. A real scene must confirm its first frame within 3 s.
        if self.recent.len() == RECENT {
            self.recent.pop_front();
        }
        self.recent.push_back(stamp);
        Outcome::Added
    }
}

pub struct Ledger {
    db: Connection,
    #[cfg(test)]
    clock: Option<Clock>,
}

impl Ledger {
    pub fn open(path: &Path) -> Result<Self> {
        let db = Connection::open(path)?;
        db.execute_batch(
            "PRAGMA secure_delete=ON;
             CREATE TABLE IF NOT EXISTS originals(
               owner TEXT PRIMARY KEY NOT NULL,
               data TEXT NOT NULL CHECK(length(data) < 16384)
             );",
        )?;
        Ok(Self {
            db,
            #[cfg(test)]
            clock: None,
        })
    }

    fn now(&self) -> Result<Clock> {
        #[cfg(test)]
        if let Some(now) = self.clock {
            return Ok(now);
        }
        Ok(self.db.query_row(
            "SELECT unixepoch(), CAST(strftime('%Y%m%d','now','localtime') AS INTEGER)",
            [],
            |row| {
                Ok(Clock {
                    seconds: row.get(0)?,
                    day: row.get(1)?,
                })
            },
        )?)
    }

    fn load(db: &Connection, owner: &str, now: Clock) -> Result<Record> {
        if !(1..=64).contains(&owner.len())
            || !owner
                .bytes()
                .all(|c| c.is_ascii_alphanumeric() || c == b'-' || c == b'_')
        {
            return Err(Error::Invalid);
        }
        let raw: Option<String> = db
            .query_row("SELECT data FROM originals WHERE owner=?1", [owner], |r| {
                r.get(0)
            })
            .optional()?;
        let Some(raw) = raw else {
            return Ok(Record {
                day: now.day,
                ..Record::default()
            });
        };
        let mut record: Record = serde_json::from_str(&raw).map_err(|_| Error::Unavailable)?;
        if !record.policy.valid()
            || record.score > record.policy.cap
            || record.earned > 100
            || record.recent.len() > RECENT
            || !(1..=MAX_REVISION).contains(&record.revision)
            || record.decay_from < 0
            || record.last.is_some_and(|s| s < 0)
        {
            return Err(Error::Unavailable);
        }
        record.advance(now);
        Ok(record)
    }

    fn update<T>(
        &mut self,
        owner: &str,
        edit: impl FnOnce(&mut Record, Clock) -> Result<(T, bool)>,
    ) -> Result<T> {
        let now = self.now()?;
        let tx = self
            .db
            .transaction_with_behavior(TransactionBehavior::Immediate)?;
        let mut record = Self::load(&tx, owner, now)?;
        let (result, write) = edit(&mut record, now)?;
        if write {
            let raw = serde_json::to_string(&record).map_err(|_| Error::Unavailable)?;
            tx.execute(
                "INSERT INTO originals(owner,data) VALUES(?1,?2)
                ON CONFLICT(owner) DO UPDATE SET data=excluded.data",
                params![owner, raw],
            )?;
        }
        tx.commit()?;
        Ok(result)
    }

    /// Pure read. No identifiers or replay digests are exposed in View.
    pub fn view(&self, owner: &str) -> Result<View> {
        let now = self.now()?;
        Ok(Self::load(&self.db, owner, now)?.view(now))
    }

    pub fn configure(&mut self, owner: &str, revision: u64, policy: Policy) -> Result<View> {
        self.update(owner, |r, now| {
            Ok((r.edit(now, revision, Some(policy))?, true))
        })
    }

    pub fn clear(&mut self, owner: &str, revision: u64) -> Result<View> {
        self.update(owner, |r, now| Ok((r.edit(now, revision, None)?, true)))
    }

    /// Native-only. The original, policy revision and event ID must all come
    /// from a confirmed runtime ticket, never a webview's requested increment.
    pub fn confirm(&mut self, owner: &str, revision: u64, event_id: &str) -> Result<Outcome> {
        if !(1..=128).contains(&event_id.len()) || event_id.chars().any(char::is_control) {
            return Err(Error::Invalid);
        }
        self.update(owner, |r, now| {
            let outcome = r.credit(now, revision, owner, event_id);
            Ok((outcome, outcome == Outcome::Added))
        })
    }

    pub fn remove(&mut self, owner: &str) -> Result<()> {
        self.db
            .execute("DELETE FROM originals WHERE owner=?1", [owner])?;
        Ok(())
    }

    /// Startup repair after a roster removal or a crash during cleanup.
    pub fn retain(&mut self, owners: &BTreeSet<String>) -> Result<()> {
        let tx = self
            .db
            .transaction_with_behavior(TransactionBehavior::Immediate)?;
        let current: Vec<String> = tx
            .prepare("SELECT owner FROM originals")?
            .query_map([], |row| row.get(0))?
            .collect::<rusqlite::Result<_>>()?;
        for owner in current {
            if !owners.contains(&owner) {
                tx.execute("DELETE FROM originals WHERE owner=?1", [owner])?;
            }
        }
        tx.commit()?;
        Ok(())
    }
}
