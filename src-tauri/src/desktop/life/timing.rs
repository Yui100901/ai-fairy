//! Recent paired frame timestamps in process time only. No identities,
//! screen data, pointer samples or wall-clock times leave the coordinator.
use super::travel::fresh;
use ai_fairy::social::Cue;
use serde::{Deserialize, Serialize};
use std::collections::VecDeque;

const LIMIT: usize = 128;

#[derive(Clone, Copy, Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct FirstFrame {
    interaction: u64,
    segment: u8,
    start: u64,
    at: u64,
}

struct Segment {
    key: (u64, u8, u64),
    frames: [Option<u64>; 2],
}

#[derive(Default)]
pub(super) struct Timings(VecDeque<Segment>);

#[derive(Serialize)]
struct Pair {
    planned: u64,
    frames: [u64; 2],
    skew: u64,
}

#[derive(Serialize)]
pub(super) struct Summary {
    paired: usize,
    unpaired: usize,
    p50: Option<u64>,
    p95: Option<u64>,
    max: Option<u64>,
    last: Option<Pair>,
}

impl Timings {
    // The caller resolves a fresh active cue from the registered window.
    // The participant may never choose a slot or acknowledge its partner.
    pub(super) fn observe(&mut self, now: u64, cue: &Cue, sample: FirstFrame) -> bool {
        let key = (sample.interaction, sample.segment, sample.start);
        if cue.interaction != sample.interaction
            || cue.segment != sample.segment
            || cue.start != Some(sample.start)
            || cue.role > 1
            || !fresh(now, sample.at)
            || sample.at < sample.start
            || sample.at - sample.start >= cue.duration
        {
            return false;
        }
        if self.0.back().is_none_or(|entry| entry.key != key) {
            if self.0.len() == LIMIT {
                self.0.pop_front();
            }
            self.0.push_back(Segment {
                key,
                frames: [None; 2],
            });
        }
        if let Some(entry) = self.0.back_mut() {
            let slot = &mut entry.frames[usize::from(cue.role)];
            if slot.is_none() {
                *slot = Some(sample.at);
                return true;
            }
        }
        false
    }

    pub(super) fn summary(&self) -> Summary {
        let mut last = None;
        let mut skew = Vec::with_capacity(self.0.len());
        for entry in &self.0 {
            if let [Some(a), Some(b)] = entry.frames {
                let delay = a.abs_diff(b);
                skew.push(delay);
                last = Some(Pair {
                    planned: entry.key.2,
                    frames: [a, b],
                    skew: delay,
                });
            }
        }
        skew.sort_unstable();
        let paired = skew.len();
        let percentile = |p: usize| {
            let rank = (paired * p).div_ceil(100);
            skew.get(rank.saturating_sub(1)).copied()
        };
        Summary {
            paired,
            unpaired: self.0.len() - paired,
            p50: percentile(50),
            p95: percentile(95),
            max: skew.last().copied(),
            last,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use ai_fairy::social::Action;

    fn cue(role: u8) -> Cue {
        Cue {
            role,
            action: Action::Paper,
            interaction: 7,
            segment: 0,
            start: Some(1000),
            duration: 2400,
            relay: None,
            spotted: false,
        }
    }
    fn stamp(at: u64) -> FirstFrame {
        FirstFrame {
            interaction: 7,
            segment: 0,
            start: 1000,
            at,
        }
    }

    #[test]
    fn filters_foreign_late_and_duplicate_starts_and_never_pairs_different_legs() {
        let mut store = Timings::default();
        let first = cue(0);
        for frame in [
            FirstFrame {
                interaction: 6,
                ..stamp(1050)
            },
            FirstFrame {
                segment: 1,
                ..stamp(1050)
            },
            FirstFrame {
                start: 999,
                ..stamp(1050)
            },
            stamp(999),
            stamp(1201),
        ] {
            store.observe(1200, &first, frame);
        }
        store.observe(2500, &first, stamp(1100));
        store.observe(3400, &first, stamp(3400));
        store.observe(
            1200,
            &Cue {
                start: None,
                ..cue(0)
            },
            stamp(1050),
        );
        assert!(store.0.is_empty());
        assert!(store.summary().p95.is_none());

        store.observe(1200, &first, stamp(1090));
        store.observe(1200, &first, stamp(1199));
        store.observe(1200, &cue(1), stamp(1010));
        store.observe(
            4200,
            &Cue {
                segment: 1,
                start: Some(4000),
                ..cue(1)
            },
            FirstFrame {
                segment: 1,
                start: 4000,
                ..stamp(4010)
            },
        );
        let summary = store.summary();
        assert_eq!((summary.paired, summary.unpaired), (1, 1));
        assert_eq!(summary.p95, Some(80));
        assert_eq!(summary.last.unwrap().frames, [1090, 1010]);
    }

    #[test]
    fn nearest_rank_counts_only_matched_pairs_and_evicts_oldest() {
        let mut store = Timings::default();
        for interaction in 1..=130 {
            for role in 0..2 {
                let cue = Cue {
                    interaction,
                    ..cue(role)
                };
                let at = 1000 + if role == 1 { interaction } else { 0 };
                store.observe(
                    1200,
                    &cue,
                    FirstFrame {
                        interaction,
                        ..stamp(at)
                    },
                );
            }
        }
        let summary = store.summary();
        assert_eq!((summary.paired, summary.unpaired), (128, 0));
        assert_eq!(
            (summary.p50, summary.p95, summary.max),
            (Some(66), Some(124), Some(130))
        );
        let json = serde_json::to_string(&summary).unwrap();
        for excluded in ["interaction", "segment", "pointer", "label", "petId"] {
            assert!(!json.contains(excluded));
        }
    }
}
