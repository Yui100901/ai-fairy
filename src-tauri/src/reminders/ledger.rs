//! A receipt belongs to one source, one account, one bucket and one reset cycle.
//! Only successful acknowledgements (or deliberate silent recoveries) close it.
use super::model::{name, FRESH, MAX};
use crate::{
    adapters::quota::{QuotaItem, Snapshot},
    core::PetId,
};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::collections::BTreeMap;

#[derive(Clone, Copy, Debug, Deserialize, Serialize, PartialEq, Eq, PartialOrd, Ord)]
#[serde(rename_all = "camelCase")]
pub(crate) enum Level {
    Restored,
    Low,
    Urgent,
    Empty,
}

#[derive(Clone, Debug, Serialize)]
pub(crate) struct Status {
    pub(super) level: Level,
    pub(super) by: Option<PetId>,
    pub(super) silent: bool,
    pub(super) waiting: bool,
    pub(super) skipped: Vec<PetId>,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct Mark {
    tier: Level,
    reset: Option<u64>,
    recovered: bool,
    by: Option<PetId>,
}

#[derive(Clone, Default, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Ledger {
    limits: BTreeMap<String, f64>,
    marks: BTreeMap<String, Mark>,
}

pub(super) struct Prepared {
    pub level: Level,
    pub index: usize,
    pub expires: u64,
    changes: Vec<(String, Mark)>,
}

pub(super) fn durable(snapshot: &Snapshot) -> bool {
    snapshot
        .account_ref
        .as_deref()
        .and_then(|s| s.strip_prefix("acct-"))
        .is_some_and(|s| (16..=64).contains(&s.len()) && s.bytes().all(|b| b.is_ascii_hexdigit()))
}
fn key(snapshot: &Snapshot, item: &QuotaItem) -> String {
    let row = serde_json::to_vec(&(
        name(snapshot.runtime),
        &snapshot.account_ref,
        &item.group,
        &item.id,
        &item.window,
        item.unit,
        &item.currency,
    ))
    .unwrap();
    use std::fmt::Write;
    let mut hex = String::with_capacity(64);
    for byte in Sha256::digest(row) {
        write!(hex, "{byte:02x}").unwrap();
    }
    hex
}

fn tier(value: f64, limit: f64) -> Option<Level> {
    if value == 0. {
        Some(Level::Empty)
    } else if value <= limit / 2. {
        Some(Level::Urgent)
    } else if value <= limit {
        Some(Level::Low)
    } else {
        None
    }
}
fn valid(value: f64, unit: &str) -> bool {
    value.is_finite()
        && value >= 0.
        && match unit {
            "percent" => value <= 100.,
            "currency" => true,
            "count" => value.fract() == 0. && value < 9_007_199_254_740_992.,
            _ => false,
        }
}

pub(super) fn clean(snapshot: &mut Snapshot) {
    let mut slots = BTreeMap::new();
    let mut items = Vec::new();
    let wallet = name(snapshot.runtime) == "dsh";
    for mut item in std::mem::take(&mut snapshot.items) {
        item.remaining = item.remaining.filter(|v| {
            valid(*v, item.unit) || (wallet && item.unit == "currency" && v.is_finite())
        });
        let slot = key(snapshot, &item);
        if let Some(i) = slots.get(&slot) {
            if item.remaining.is_some() {
                items[*i] = item;
            }
        } else {
            slots.insert(slot, items.len());
            items.push(item);
        }
    }
    snapshot.items = items;
}

impl Ledger {
    pub fn valid(&self) -> bool {
        self.marks.len() <= MAX
            && self.limits.len() <= MAX
            && self
                .marks
                .keys()
                .chain(self.limits.keys())
                .all(|s| s.len() == 64 && s.bytes().all(|b| b.is_ascii_hexdigit()))
            && self.limits.values().all(|v| v.is_finite() && *v >= 0.)
            && self.marks.values().all(|m| m.tier != Level::Restored)
    }
    pub fn limit(&self, s: &Snapshot, i: &QuotaItem) -> Option<f64> {
        if i.unit == "percent" {
            Some(20.)
        } else {
            self.limits
                .get(&key(s, i))
                .copied()
                .filter(|v| valid(*v, i.unit))
        }
    }
    pub fn set_limit(
        &mut self,
        s: &Snapshot,
        i: &QuotaItem,
        value: Option<f64>,
    ) -> Result<(), &'static str> {
        if name(s.runtime) == "dsh"
            || !matches!(i.unit, "count" | "currency")
            || value.is_some_and(|v| !valid(v, i.unit))
        {
            return Err("额度阈值无效");
        }
        if value == self.limit(s, i) {
            return Ok(());
        }
        let k = key(s, i);
        self.marks.remove(&k);
        if let Some(v) = value {
            self.limits.insert(k, v);
        } else {
            self.limits.remove(&k);
        }
        if self.valid() {
            Ok(())
        } else {
            Err("本机阈值已达上限")
        }
    }
    pub fn prepare(&mut self, s: &Snapshot, now: u64) -> Option<Prepared> {
        if name(s.runtime) == "dsh"
            || s.observed_at > now
            || now >= s.observed_at.saturating_add(FRESH)
        {
            return None;
        }
        let mut changes = Vec::new();
        let mut low = false;
        for (index, i) in s.items.iter().enumerate() {
            let (Some(limit), Some(v)) = (self.limit(s, i), i.remaining) else {
                continue;
            };
            if i.reset_at.is_some_and(|t| t <= now) || !valid(v, i.unit) {
                continue;
            }
            let k = key(s, i);
            let prev = self.marks.get(&k);
            if let Some(level) = tier(v, limit) {
                low = true;
                if prev.is_some_and(|m| {
                    m.reset == i.reset_at && (m.reset.is_some() || !m.recovered) && m.tier >= level
                }) {
                    continue;
                }
                changes.push((
                    level,
                    index,
                    k,
                    Mark {
                        tier: level,
                        reset: i.reset_at,
                        recovered: false,
                        by: None,
                    },
                ));
            } else if let Some(m) = prev.filter(|m| !m.recovered) {
                changes.push((
                    Level::Restored,
                    index,
                    k,
                    Mark {
                        recovered: true,
                        by: None,
                        ..m.clone()
                    },
                ));
            }
        }
        // End independent recoveries silently while any other bucket is low.
        if low {
            changes.retain(|(level, _, k, m)| {
                if *level == Level::Restored {
                    self.marks.insert(k.clone(), m.clone());
                    false
                } else {
                    true
                }
            });
        }
        let &(level, index, ..) = changes.iter().max_by_key(|(l, ..)| *l)?;
        let expires = changes
            .iter()
            .filter_map(|(_, i, ..)| s.items[*i].reset_at)
            .fold(s.observed_at + FRESH, u64::min);
        Some(Prepared {
            level,
            index,
            expires,
            changes: changes.into_iter().map(|(_, _, k, m)| (k, m)).collect(),
        })
    }

    pub fn commit(&mut self, prepared: Prepared, by: Option<PetId>) {
        for (k, mut mark) in prepared.changes {
            mark.by = by;
            if self.marks.len() == MAX && !self.marks.contains_key(&k) {
                self.marks.pop_first();
            }
            self.marks.insert(k, mark);
        }
    }
    pub fn receipt(&self, s: &Snapshot, now: u64) -> Option<Status> {
        s.items
            .iter()
            .filter_map(|i| {
                let m = self.marks.get(&key(s, i))?;
                let low = tier(i.remaining?, self.limit(s, i)?).is_some();
                if i.reset_at.is_some_and(|t| t <= now)
                    || low == m.recovered
                    || (low && m.reset != i.reset_at)
                {
                    return None;
                }
                Some(Status {
                    level: if low { m.tier } else { Level::Restored },
                    by: m.by,
                    silent: m.by.is_none(),
                    waiting: false,
                    skipped: vec![],
                })
            })
            .max_by_key(|s| s.level)
    }
}
