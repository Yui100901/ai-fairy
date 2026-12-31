//! Match the short in-session stream and durable partner history by subject,
//! using each clock independently. The same root contributes at most once.
//! Live views and simulations query the same evidence with explicit clocks.
use crate::{
    bonds::{Attitude, Experience},
    psychology::{state::Mind, Snapshot},
};
use std::collections::BTreeSet;

#[derive(Clone, Copy, Debug, Default)]
pub struct Recall {
    pub cooperation: Option<f64>,
    pub threat: Option<f64>,
}

pub fn recall(
    config: &Snapshot,
    mind: Option<&Mind>,
    subject: &str,
    attitude: Option<&Attitude>,
    now: u64,
    unix_now: i64,
) -> Recall {
    recall_before(config, mind, subject, attitude, now, unix_now, None)
}

/// A recently persisted completion may already be present when the renderer
/// acknowledges delivery of its corresponding stimulus. Exclude that root.
pub fn recall_before(
    config: &Snapshot,
    mind: Option<&Mind>,
    subject: &str,
    attitude: Option<&Attitude>,
    now: u64,
    unix_now: i64,
    current_root: Option<&str>,
) -> Recall {
    let policy = config.module.as_ref().and_then(|m| m.get("relationship"));
    let role = policy.and_then(|p| p["memoryRole"].as_str());
    let window = policy
        .and_then(|p| p["windowMs"].as_i64())
        .unwrap_or(120_000)
        .clamp(1, 600_000);
    let repeat = policy
        .and_then(|p| p["repeatFactor"].as_f64())
        .unwrap_or(0.5)
        .clamp(0., 1.);
    let cap = policy
        .and_then(|p| p["cap"].as_f64())
        .unwrap_or(100.)
        .clamp(0., 100.);
    let mut rows: Vec<(i64, Experience)> = mind
        .into_iter()
        .flat_map(|m| m.events_for(subject))
        .map(|r| (now as i64, r))
        .collect();
    if let Some(attitude) = attitude {
        rows.extend(
            attitude
                .experiences
                .iter()
                .take(5)
                .filter(|row| row.result == "completed" && row.subject.as_deref() == Some(subject))
                .cloned()
                .map(|r| (unix_now, r)),
        );
    }
    rows.sort_by_key(|(stamp, row)| stamp.saturating_sub(row.at));
    let mut seen = BTreeSet::new();
    let mut scores = [None, None];
    let mut counts = [0, 0];
    for (stamp, row) in rows {
        if role.is_some_and(|required| row.role != required)
            || current_root == Some(row.root_id.as_str())
            || row.root_id.is_empty()
            || row.at < 0
            || row.at > stamp
            || row.expires <= stamp
            || !row.salience.is_finite()
        {
            continue;
        }
        let remaining = row
            .expires
            .min(row.at.saturating_add(window))
            .saturating_sub(stamp);
        if remaining <= 0 {
            continue;
        }
        let index = match row.kind.as_str() {
            "social.threat.started" | "social.retreat.completed" => 1,
            "social.cooperation.completed"
            | "social.relay.completed"
            | "social.comfort.completed"
                if row.result == "completed" =>
            {
                0
            }
            _ => continue,
        };
        if !seen.insert(row.root_id) {
            continue;
        }
        let weight = 100.
            * row.salience.clamp(0., 1.)
            * (remaining as f64 / window as f64)
            * repeat.powi(counts[index]);
        scores[index] = Some((scores[index].unwrap_or(0.) + weight).min(cap));
        counts[index] += 1;
    }
    Recall {
        cooperation: scores[0],
        threat: scores[1],
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::{json, Value};
    #[test]
    fn no_cross_partner_reads_double_counting_or_time_travel() {
        let profile = Snapshot::default();
        let rows = vec![
            ("r1", "b", 60000, "social.cooperation.completed"),
            ("r1", "b", 60000, "social.cooperation.completed"),
            ("r2", "b", 60000, "social.relay.completed"),
            ("r3", "c", 119999, "social.retreat.completed"),
            ("r4", "b", 120001, "social.retreat.completed"),
        ]
        .into_iter()
        .map(|(root, id, at, kind)| {
            json!({"rootId":root,"kind":kind,"subject":id,"role":"initiator","result":"completed",
            "at":at,"expires":at+120000,"salience":1})
        })
        .collect::<Vec<_>>();
        let attitude: Attitude =
            serde_json::from_value(json!({"version":1,"updatedAt":120000,"lastEvent":"paper",
            "experiences":rows,"halfLifeMs":60000}))
            .unwrap();
        let result = recall(&profile, None, "b", Some(&attitude), 60000, 120000);
        assert_eq!(result.cooperation, Some(75.));
        assert_eq!(
            recall_before(
                &profile,
                None,
                "b",
                Some(&attitude),
                60000,
                120000,
                Some("r1")
            )
            .cooperation,
            Some(50.)
        );
        assert_eq!(result.threat, None);
        assert_eq!(
            recall(&profile, None, "b", Some(&attitude), 60000, 180000).cooperation,
            None
        );
        let responders = Snapshot {
            module: Some(json!({"relationship":{"memoryRole":"responder"}})),
            ..Default::default()
        };
        assert_eq!(
            recall(&responders, None, "b", Some(&attitude), 60000, 120000).cooperation,
            None
        );
        let initiators = Snapshot {
            module: Some(json!({"relationship":{"memoryRole":"initiator"}})),
            ..Default::default()
        };
        assert_eq!(
            recall(&initiators, None, "b", Some(&attitude), 60000, 120000).cooperation,
            Some(75.)
        );
        let short = Snapshot {
            module: Some(json!({"relationship":{"windowMs":10000}})),
            ..Default::default()
        };
        assert_eq!(
            recall(&short, None, "b", Some(&attitude), 60000, 120000).cooperation,
            None
        );
    }

    #[test]
    fn active_root_is_never_a_prior_experience_in_either_clock_domain() {
        use crate::psychology::state::{Host, MindEvent};
        let profile = Snapshot::default();
        let mut host = Host::default();
        let mut event = MindEvent::new("a", "social.cooperation.completed", "delivered", 1_000);
        event.subject = Some("b".into());
        event.root_id = Some("round-1".into());
        host.report(&event, &json!({}), 1, 1_000, &Value::Null)
            .unwrap();
        let stored:Attitude=serde_json::from_value(json!({"version":1,
            "updatedAt":120000,"lastEvent":"paper","halfLifeMs":60000,
            "experiences":[{"rootId":"round-1","kind":"social.cooperation.completed","subject":"b","role":"initiator","result":"completed","at":120000,"expires":240000,"salience":1}]
        })).unwrap();
        for durable in [None, Some(&stored)] {
            let before = recall_before(
                &profile,
                host.current("a"),
                "b",
                durable,
                1000,
                120000,
                Some("round-1"),
            );
            assert_eq!(before.cooperation, None);
            let later = recall_before(
                &profile,
                host.current("a"),
                "b",
                durable,
                61000,
                180000,
                Some("round-2"),
            );
            assert_eq!(later.cooperation, Some(50.));
        }
    }
}
