use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, HashMap, HashSet};

const STABLE: u64 = 500;
const DWELL: u64 = 1_500;
const REARM: u64 = 2_000;
pub(super) const FRESH: u64 = 1_200;

#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct Rect {
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
}

impl Rect {
    fn valid(self) -> bool {
        self.width > 0.
            && self.height > 0.
            && (self.x + self.width).is_finite()
            && (self.y + self.height).is_finite()
    }

    /// Euclidean distance between the two *bodies*, not window centers.
    pub fn gap(self, other: Self) -> f64 {
        let axis = |a: f64, w: f64, b: f64, v: f64| (a - b - v).max(b - a - w).max(0.);
        axis(self.x, self.width, other.x, other.width).hypot(axis(
            self.y,
            self.height,
            other.y,
            other.height,
        ))
    }
}

#[derive(Clone, Copy, Debug, Default, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum Temperament {
    #[default]
    Calm,
    Playful,
    Shy,
    Brave,
}

/// One stable body sample per visible original. A group supplies one sample;
/// copies never get their own ID. All dimensions are in physical pixels.
#[derive(Clone, Debug, Default)]
pub struct Member {
    pub id: String,
    pub label: String,
    pub revision: u64,
    pub screen: String,
    pub scale: f64,
    pub body: Rect,
    pub sampled_at: u64,
    pub busy: bool,
    /// Effective desktop and system reduced-motion preference.
    pub reduced: bool,
    /// Monotonic gesture counter within this opening, not a continuous flag.
    pub touch: u64,
    pub initiate: bool,
    pub respond: bool,
    pub temperament: Temperament,
    pub mobile: bool,
    pub contact: bool,
    pub threat: bool,
    pub flies: bool,
    /// Zero when the current pose lacks a usable anchor or permission.
    pub capacity: u8,
    pub mass: u8,
}

impl Member {
    pub(super) fn fresh(&self, now: u64) -> bool {
        !self.id.is_empty()
            && !self.label.is_empty()
            && !self.screen.is_empty()
            && self.scale.is_finite()
            && self.scale > 0.
            && self.body.valid()
            && now
                .checked_sub(self.sampled_at)
                .is_some_and(|age| age <= FRESH)
    }

    /// Same-monitor entry distance, in physical pixels at this opening's DPI.
    pub fn near(&self, other: &Self) -> bool {
        !self.screen.is_empty()
            && self.screen == other.screen
            && self.scale > 0.
            && self.scale == other.scale
            && self.body.gap(other.body) <= self.thresholds(other).0
    }

    pub(super) fn thresholds(&self, other: &Self) -> (f64, f64) {
        let width = (self.body.width + other.body.width) / (2. * self.scale);
        (
            (0.8 * width).clamp(40., 144.) * self.scale,
            (1.25 * width).clamp(64., 224.) * self.scale,
        )
    }
}

#[derive(Clone, Copy, Debug, Eq, PartialEq, Ord, PartialOrd)]
pub enum Reason {
    Touch,
    Welcome,
    Approach,
    Company,
}

#[derive(Debug)]
pub struct Opportunity<'a> {
    /// First is the tapped pet, the existing resident welcoming a newcomer,
    /// or the pet that has stayed in place longest. No role is reserved yet.
    pub first: &'a Member,
    pub second: &'a Member,
    pub reason: Reason,
    pub gap: f64,
    pub still_ms: u64,
    pub other_still_ms: u64,
}

struct Track {
    member: Member,
    opened: u64,
    still: u64,
    tap: Option<u64>,
}

impl Track {
    fn new(member: &Member, now: u64) -> Self {
        Self {
            member: member.clone(),
            opened: now,
            still: now,
            tap: None,
        }
    }

    fn update(&mut self, member: &Member, now: u64) {
        let old = &self.member;
        if old.label != member.label
            || old.revision != member.revision
            || old.screen != member.screen
            || old.scale != member.scale
        {
            *self = Self::new(member, now);
            return;
        }
        if old.busy || member.busy || old.body != member.body {
            self.still = now;
        }
        if member.touch > old.touch {
            // The local head tap gets to finish first. Collapse repeat clicks.
            self.tap = Some(now);
        }
        self.member.clone_from(member);
    }

    fn stable(&self, now: u64) -> bool {
        !self.member.busy && now.saturating_sub(self.still) >= STABLE
    }
}

#[derive(Default)]
struct Pair {
    dwelling: Option<u64>,
    due: Option<u64>,
    apart: Option<u64>,
    nearby: bool,
}

impl Pair {
    fn observe(
        &mut self,
        now: u64,
        inside: bool,
        both_stable: bool,
        tap: bool,
        welcome: bool,
    ) -> Option<Reason> {
        self.nearby = true;
        self.apart = None;
        if !inside || !both_stable {
            self.dwelling = None;
            return None;
        }
        let reason = if tap {
            Reason::Touch
        } else if let Some(due) = self.due {
            if now < due {
                return None;
            }
            Reason::Company
        } else {
            if now - *self.dwelling.get_or_insert(now) < DWELL {
                return None;
            }
            if welcome {
                Reason::Welcome
            } else {
                Reason::Approach
            }
        };
        // Latch the encounter even if it later loses arbitration or draws
        // "do nothing". Moving through the hysteresis band must not reroll.
        self.due = Some(now.saturating_add(180_000));
        Some(reason)
    }
}

pub(super) fn pair(a: &str, b: &str) -> [String; 2] {
    if a < b {
        [a.into(), b.into()]
    } else {
        [b.into(), a.into()]
    }
}

#[derive(Default)]
pub struct Proximity {
    tracks: HashMap<String, Track>,
    pairs: HashMap<[String; 2], Pair>,
    previous: Option<u64>,
}

impl Proximity {
    pub fn observe<'a>(&mut self, now: u64, members: &'a [Member]) -> Vec<Opportunity<'a>> {
        if self.previous.is_some_and(|t| now < t || now - t > FRESH) {
            // Resume starts a new observation, never catch up missed timers.
            *self = Self::default();
        }
        self.previous = Some(now);
        let mut seen = HashSet::new();
        let mut live = BTreeMap::new();
        for m in members {
            if m.fresh(now) && seen.insert(&m.label) {
                live.entry(&m.id).or_insert(m);
            }
        }
        self.tracks.retain(|id, _| live.contains_key(id));
        self.pairs.retain(|ids, state| {
            state.nearby = false;
            ids.iter().all(|id| {
                live.get(id).is_some_and(|m| {
                    self.tracks.get(id).is_some_and(|old| {
                        old.member.label == m.label
                            && old.member.revision == m.revision
                            && old.member.screen == m.screen
                            && old.member.scale == m.scale
                    })
                })
            })
        });
        for m in live.values() {
            self.tracks
                .entry(m.id.clone())
                .and_modify(|t| t.update(m, now))
                .or_insert_with(|| Track::new(m, now));
        }

        // Sweep by screen and left edge. Distant pairs never acquire state.
        let mut ordered: Vec<_> = live.into_values().collect();
        ordered.sort_by(|a, b| a.screen.cmp(&b.screen).then(a.body.x.total_cmp(&b.body.x)));
        let mut events = Vec::new();
        for (i, &left) in ordered.iter().enumerate() {
            for &right in &ordered[i + 1..] {
                if left.screen != right.screen
                    || right.body.x - left.body.x - left.body.width > 224. * left.scale
                {
                    break;
                }
                if left.scale != right.scale {
                    continue;
                }
                let gap = left.body.gap(right.body);
                let (enter, leave) = left.thresholds(right);
                if gap > leave {
                    continue;
                }
                let (a, b) = (&self.tracks[&left.id], &self.tracks[&right.id]);
                let state = self.pairs.entry(pair(&left.id, &right.id)).or_default();
                let tap = |t: &Track| t.tap.is_some_and(|when| now - when <= 8_000);
                let older = a.opened.min(b.opened);
                let newer = a.opened.max(b.opened);
                let welcome = newer - older >= STABLE && now - newer <= 10_000;
                let Some(reason) = state.observe(
                    now,
                    gap <= enter,
                    a.stable(now) && b.stable(now),
                    tap(a) || tap(b),
                    welcome,
                ) else {
                    continue;
                };
                let left_first = match reason {
                    Reason::Touch => tap(a),
                    Reason::Welcome => a.opened == older,
                    _ => a.still <= b.still,
                };
                let (first, second) = if left_first {
                    (left, right)
                } else {
                    (right, left)
                };
                events.push(Opportunity {
                    first,
                    second,
                    gap,
                    reason,
                    still_ms: now - self.tracks[&first.id].still,
                    other_still_ms: now - self.tracks[&second.id].still,
                });
            }
        }
        self.pairs.retain(|[a, b], state| {
            if state.nearby {
                return true;
            }
            state.dwelling = None;
            if self.tracks[a].member.busy || self.tracks[b].member.busy {
                state.apart = None;
                return true;
            }
            now - *state.apart.get_or_insert(now) < REARM
        });
        for t in self.tracks.values_mut() {
            if t.stable(now) {
                t.tap = None;
            }
        }
        events
    }
}
