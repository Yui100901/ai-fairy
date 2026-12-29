use super::Action;
use crate::actions::{builtin, Composite};
use std::{collections::HashMap, sync::LazyLock};

// Only compiled-in IDs are converted to native controller permissions.
// Custom libraries can rehearse a similarly named track but never select it.
static SCORES: LazyLock<HashMap<Action, &'static Composite>> = LazyLock::new(|| {
    builtin()
        .composites
        .iter()
        .filter_map(|score| {
            let key = score.id.strip_prefix("social:")?;
            let action = serde_json::from_value(serde_json::Value::String(key.into()))
                .expect("built-in social action");
            Some((action, score))
        })
        .collect()
});

impl Action {
    pub fn duration(self) -> u64 {
        SCORES[&self]
            .segments
            .iter()
            .map(|s| u64::from(s.start_ms) + u64::from(s.duration_ms))
            .max()
            .expect("nonempty validated score")
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn both_tracks_cover_every_branch_until_the_same_deadline() {
        assert_eq!(SCORES.len(), 15);
        for (action, score) in SCORES.iter() {
            assert_eq!(score.slots, 2);
            assert_eq!(score.entries, ["demo"]);
            assert_eq!(score.segments[0].start_ms, 0);
            for part in &score.segments {
                let end = part.start_ms + part.duration_ms;
                if part.next.is_empty() {
                    assert_eq!(u64::from(end), action.duration());
                }
                for edge in &part.next {
                    let next = score.segments.iter().find(|s| edge.id == s.id).unwrap();
                    assert_eq!(next.start_ms, end);
                    assert!(matches!(edge.when.as_deref(), None | Some("spotted")));
                }
                for slot in 0..2 {
                    let mut cursor = 0;
                    for step in part.steps.iter().filter(|s| s.slot == Some(slot)) {
                        match step.kind.as_str() {
                            "body" => {
                                assert_eq!(step.at_ms, cursor);
                                assert!(step.duration_ms > 0);
                                cursor += step.duration_ms;
                            }
                            "dialogue" => assert!(step.text.is_some()),
                            _ => panic!("unexpected desktop effect"),
                        }
                    }
                    assert_eq!(cursor, part.duration_ms, "{action:?}, role {slot}");
                }
            }
        }
    }
}
