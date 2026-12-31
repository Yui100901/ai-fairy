use super::{clock, Error};
use serde::{Deserialize, Serialize};
use std::{
    collections::BTreeSet,
    fs,
    io::{self, Read, Write},
    path::Path,
};

pub(super) const LIMIT: usize = 256 * 1024;
const MAX_MS: i64 = 8_000_000_000_000_000;
const MAX_REVISION: u64 = 9_007_199_254_740_991;

#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) enum Kind {
    Once,
    Daily,
    Weekly,
    Yearly,
    Delay,
    Rest,
    Birthday,
    Holiday,
    Bond,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Rest {
    pub days: Vec<u8>,
    pub start: String,
    pub end: String,
    pub bubble: bool,
    pub voice: bool,
}

impl Rest {
    fn valid(&self, minutes: u32, solo: Option<&str>) -> bool {
        let (Some(start), Some(end)) = (clock::hour(&self.start), clock::hour(&self.end)) else {
            return false;
        };
        (end - start).whole_minutes() > i64::from(minutes)
            && (!self.voice || solo.is_none())
            && (1..=7).contains(&self.days.len())
            && self.days.iter().all(|d| *d < 7)
            && self.days.windows(2).all(|d| d[0] < d[1])
    }

    fn schedule(&self) -> (&[u8], &str, &str) {
        (&self.days, &self.start, &self.end)
    }
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct Entry {
    pub id: String,
    pub enabled: bool,
    pub target: String,
    pub partner: String,
    pub event: String,
    pub(super) kind: Kind,
    pub date: String,
    pub time: String,
    pub weekday: u8,
    pub minutes: u32,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(super) rest: Option<Rest>,
    pub window: u8,
    pub message: String,
    #[serde(default)]
    pub program: bool,
    pub action: String,
    pub ornament: String,
    pub digest: bool,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub(super) struct Plan {
    #[serde(flatten)]
    pub entry: Entry,
    pub since: i64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub through: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub delivered: Option<bool>,
    #[serde(
        skip_deserializing,
        skip_serializing_if = "Option::is_none",
        rename = "nextAt"
    )]
    pub next_at: Option<i64>,
    #[serde(skip_deserializing, skip_serializing_if = "Option::is_none")]
    pub waiting: Option<bool>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Missed {
    pub id: String,
    pub at: i64,
}

#[derive(Clone, Default, Debug, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct Diary {
    #[serde(default)]
    pub revision: u64,
    pub(super) plans: Vec<Plan>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(super) missed: Option<Missed>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub cooldown: Option<i64>,
}

#[derive(Deserialize)]
#[serde(tag = "type", rename_all = "camelCase", deny_unknown_fields)]
pub(crate) enum Change {
    Put { entry: Box<Entry> },
    Delete { id: String },
    Dismiss,
}

fn valid_ref(value: &str) -> bool {
    let Some((source, id)) = value.split_once('/') else {
        return false;
    };
    let Some((namespace, action)) = id.split_once(':') else {
        return false;
    };
    let name = |s: &str| {
        !s.is_empty()
            && s.len() <= 32
            && s.as_bytes()[0].is_ascii_lowercase()
            && s.bytes()
                .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || matches!(b, b'_' | b'-'))
    };
    !source.is_empty()
        && source.len() <= 64
        && !source.starts_with('.')
        && !source.ends_with('.')
        && source
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'_' | b'-' | b'.'))
        && name(namespace)
        && name(action)
}

impl Entry {
    pub(super) fn valid(&self, solo: Option<&str>) -> bool {
        let id = |s: &str| !s.is_empty() && s.len() <= 96 && !s.chars().any(char::is_control);
        let builtin = matches!(
            self.action.as_str(),
            "idle"
                | "happy"
                | "tired"
                | "sleep"
                | "listening"
                | "thinking"
                | "talking"
                | "touched"
                | "moving"
                | "dragging"
                | "playing"
                | "low"
                | "empty"
                | "done"
                | "restored"
        );
        id(&self.id)
            && id(&self.target)
            && (if self.kind == Kind::Bond {
                id(&self.partner) && self.partner != self.target && id(&self.event)
            } else {
                self.partner.is_empty() && self.event.is_empty()
            })
            && solo.is_none_or(|id| self.target == id && self.partner.is_empty())
            && clock::date(&self.date).is_some()
            && clock::hour(&self.time).is_some()
            && self.weekday < 7
            && (1..=525_600).contains(&self.minutes)
            && match (self.kind, &self.rest) {
                (Kind::Rest, Some(rest)) => !self.program && rest.valid(self.minutes, solo),
                (Kind::Rest, None) | (_, Some(_)) => false,
                (_, None) => true,
            }
            && (1..=120).contains(&self.window)
            && !self.message.trim().is_empty()
            && self.message.encode_utf16().count() <= 160
            && ((!self.program && builtin) || (solo.is_none() && valid_ref(&self.action)))
            && self.ornament.len() <= 32
    }
    pub(super) fn cast(&self) -> impl Iterator<Item = &str> {
        [self.target.as_str(), self.partner.as_str()]
            .into_iter()
            .filter(|s| !s.is_empty())
    }
}

impl Diary {
    pub(super) fn decode(bytes: &[u8], solo: Option<&str>) -> Result<Self, Error> {
        if bytes.len() > LIMIT {
            return Err(Error::Storage);
        }
        let mut book: Self = serde_json::from_slice(bytes).map_err(|_| Error::Storage)?;
        let mut keys = BTreeSet::new();
        if book.plans.len() > 64
            || book.revision >= MAX_REVISION
            || book.cooldown.is_some_and(|n| !(0..=MAX_MS).contains(&n))
            || book
                .missed
                .as_ref()
                .is_some_and(|m| !(0..=MAX_MS).contains(&m.at))
        {
            return Err(Error::Storage);
        }
        for plan in &mut book.plans {
            if !plan.entry.valid(solo)
                || !keys.insert(plan.entry.id.clone())
                || !(0..=MAX_MS).contains(&plan.since)
                || plan.through.as_ref().is_some_and(|v| v.len() > 32)
            {
                return Err(Error::Storage);
            }
            if !matches!(
                plan.entry.ornament.as_str(),
                "none" | "flower" | "bow" | "crown"
            ) {
                plan.entry.ornament = "none".into()
            }
        }
        Ok(book)
    }
    pub(super) fn load(
        path: &Path,
        solo: Option<&str>,
        legacy: Option<&str>,
    ) -> Result<(Self, bool), Error> {
        match path.symlink_metadata() {
            Ok(meta) if meta.is_file() && meta.len() <= LIMIT as u64 => {
                let mut bytes = Vec::new();
                fs::File::open(path)?
                    .take(LIMIT as u64 + 1)
                    .read_to_end(&mut bytes)?;
                Self::decode(&bytes, solo).map(|book| (book, false))
            }
            Err(e) if e.kind() == io::ErrorKind::NotFound => {
                let mut book = legacy
                    .map(|raw| Self::decode(raw.as_bytes(), solo))
                    .transpose()?
                    .unwrap_or_default();
                book.revision = 1;
                book.persist(path)?;
                Ok((book, legacy.is_some()))
            }
            _ => Err(Error::Storage),
        }
    }
    pub(super) fn persist(&self, path: &Path) -> Result<(), Error> {
        let dir = path.parent().ok_or(Error::Storage)?;
        fs::create_dir_all(dir)?;
        match path.symlink_metadata() {
            Ok(m) if !m.is_file() || m.permissions().readonly() => return Err(Error::Storage),
            Err(e) if e.kind() != io::ErrorKind::NotFound => return Err(Error::Storage),
            _ => (),
        }
        let bytes = serde_json::to_vec(self).map_err(|_| Error::Storage)?;
        if bytes.len() > LIMIT || self.revision >= MAX_REVISION {
            return Err(Error::Storage);
        }
        let mut pending = tempfile::NamedTempFile::new_in(dir)?;
        pending.write_all(&bytes)?;
        pending.as_file().sync_all()?;
        pending.persist(path).map_err(|_| Error::Storage)?;
        Ok(())
    }
    pub(super) fn edit(
        &self,
        revision: u64,
        change: Change,
        now: i64,
        solo: Option<&str>,
    ) -> Result<Self, Error> {
        if self.revision != revision {
            return Err(Error::Changed);
        }
        let mut next = self.clone();
        next.revision += 1;
        let (id, entry) = match change {
            Change::Dismiss => {
                next.missed = None;
                return Ok(next);
            }
            Change::Delete { id } => (id, None),
            Change::Put { entry } => {
                if !entry.valid(solo)
                    || !matches!(entry.ornament.as_str(), "none" | "flower" | "bow" | "crown")
                {
                    return Err(Error::Invalid);
                }
                (entry.id.clone(), Some(*entry))
            }
        };
        let existing = next.plans.iter().position(|p| p.entry.id == id);
        if let Some(entry) = entry {
            let mut plan = Plan {
                entry,
                since: now,
                through: None,
                delivered: None,
                next_at: None,
                waiting: None,
            };
            if let Some(index) = existing {
                let old = &next.plans[index];
                let p = &old.entry;
                let n = &plan.entry;
                if (
                    p.kind, &p.date, &p.time, p.minutes, p.weekday, &p.target, &p.partner, &p.event,
                ) == (
                    n.kind, &n.date, &n.time, n.minutes, n.weekday, &n.target, &n.partner, &n.event,
                ) && p.rest.as_ref().map(Rest::schedule) == n.rest.as_ref().map(Rest::schedule)
                    && (p.kind != Kind::Rest || p.enabled == n.enabled)
                {
                    plan.through = old.through.clone();
                    plan.delivered = old.delivered;
                    if p.enabled == n.enabled {
                        plan.since = old.since
                    }
                }
                next.plans[index] = plan;
            } else {
                if next.plans.len() >= 64 {
                    return Err(Error::Invalid);
                }
                next.plans.push(plan);
            }
        } else {
            next.plans.remove(existing.ok_or(Error::Changed)?);
        }
        if next.missed.as_ref().is_some_and(|m| m.id == id) {
            next.missed = None
        }
        Ok(next)
    }
}
