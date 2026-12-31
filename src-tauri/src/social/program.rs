//! Explicit local role assignments for already-authorized native scenes.
//! This adapter can emit only an inert, single-role posture and text track.
//! In particular there is no motion, timing control, or reward callback.
use crate::actions::{builtin, Library};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::sync::LazyLock;

static CONTRACTS: LazyLock<Value> = LazyLock::new(|| {
    serde_json::from_str(include_str!(
        "../../../src/psychology/social/contracts.json"
    ))
    .expect("social contracts")
});

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Assignment {
    version: u8,
    enabled: bool,
    pub source_id: String,
    pub action_id: String,
    pub catalog_revision: u64,
    library_revision: u64,
    slots: Vec<u8>,
    handoffs: Vec<String>,
    pub allow_fallback: bool,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Track {
    pub program: String,
    pub action_id: String,
    pub slot: u8,
    pub segment: u8,
    duration_ms: u32,
    steps: Vec<Beat>,
    pub substituted: bool,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct Beat {
    #[serde(skip)]
    handoff: bool,
    at_ms: u32,
    duration_ms: u32,
    #[serde(skip_serializing_if = "Option::is_none")]
    action: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    text: Option<String>,
}

impl Track {
    // Run once at reservation, not on every poll. Missing custom posture
    // data must not silently turn into an idle placeholder and earn credit.
    pub fn supported(&self, mut available: impl FnMut(&str) -> bool) -> bool {
        let mut checked = std::collections::BTreeSet::new();
        self.steps
            .iter()
            .filter_map(|s| s.action.as_deref())
            .all(|id| !checked.insert(id) || available(id))
    }
    pub fn handoff_at(&self, elapsed: u64, duration: u64) -> bool {
        if elapsed >= duration {
            return false;
        }
        let at = elapsed * u64::from(self.duration_ms) / duration;
        self.steps.iter().any(|s| {
            s.handoff
                && at >= u64::from(s.at_ms)
                && at < u64::from(s.at_ms) + u64::from(s.duration_ms)
        })
    }
}

/// The partner without a personal binding still has to show the catch
/// on the default paper program. Resolve the marker from its actual score.
pub fn builtin_catch(elapsed: u64) -> bool {
    builtin()
        .composites
        .iter()
        .find(|c| c.id == "social:paper")
        .is_some_and(|c| {
            c.segments.iter().any(|part| {
                part.steps.iter().any(|s| {
                    let start = u64::from(part.start_ms) + u64::from(s.at_ms);
                    s.slot == Some(1)
                        && s.kind == "body"
                        && s.action.as_deref() == Some("core:playing")
                        && elapsed >= start
                        && elapsed < start + u64::from(s.duration_ms)
                })
            })
        })
}

fn portable(id: &str) -> bool {
    id.starts_with("core:") && builtin().atoms.iter().any(|atom| atom.id == id)
}
type Check<T> = Result<T, &'static str>;

impl Assignment {
    pub fn track(
        &self,
        program: &str,
        library: &Library,
        catalog: u64,
        segment: u8,
        role: u8,
    ) -> Check<Track> {
        let contract = &CONTRACTS["programs"][program];
        if CONTRACTS["version"] != self.version || !self.enabled || contract.is_null() {
            return Err("preview-only");
        }
        if self.catalog_revision != catalog || self.library_revision != library.revision {
            return Err("revision");
        }
        let action = library
            .composites
            .iter()
            .find(|item| {
                item.id == self.action_id
                    && !library.hidden.contains(&item.id)
                    && library.id == self.source_id
                    && item.entries.iter().any(|e| e == "demo")
            })
            .ok_or("removed")?;
        let count = contract["roles"].as_array().ok_or("roles")?.len();
        if role > 1
            || count != usize::from(action.slots)
            || self.slots.len() != count
            || !(0..action.slots).all(|i| self.slots.contains(&i))
        {
            return Err("roles");
        }
        if contract["handoffs"] != self.handoffs.len() {
            return Err("handoff");
        }
        if contract["segments"] != action.segments.len()
            || usize::from(segment) >= action.segments.len()
        {
            return Err("segments");
        }
        let mut track = None;
        // Validate every stage, even when the optional relay receiver is absent.
        for (i, part) in action.segments.iter().enumerate() {
            if part.choice.is_some()
                || part.next.len() > 1
                || part.next.iter().any(|n| {
                    n.when.is_some() || !action.segments.get(i + 1).is_some_and(|s| n.id == s.id)
                })
            {
                return Err("branch");
            }
            let pair = self.slots.get(i..i + 2).ok_or("roles")?;
            let mut step_ids = std::collections::BTreeSet::new();
            if part.steps.iter().any(|s| {
                s.slot.is_none_or(|slot| !pair.contains(&slot))
                    || !step_ids.insert(&s.id)
                    || (s.kind == "dialogue" && s.action.is_some())
                    || s.optional
                    || s.marker.is_some()
                    || s.prop.is_some()
                    || s.route.is_some()
                    || !matches!(s.kind.as_str(), "body" | "dialogue")
            }) {
                return Err("channel");
            }
            for (j, slot) in pair.iter().enumerate() {
                let mut steps: Vec<_> = part
                    .steps
                    .iter()
                    .filter(|s| s.slot == Some(*slot))
                    .collect();
                steps.sort_by_key(|s| s.at_ms);
                let mut end = 0;
                let mut received = false;
                let mut substituted = false;
                let mut beats = vec![];
                for step in steps {
                    let action = if step.kind == "body" {
                        if step.at_ms != end || step.duration_ms == 0 {
                            return Err("gap");
                        }
                        end = end.checked_add(step.duration_ms).ok_or("gap")?;
                        let id = step
                            .action
                            .as_ref()
                            .filter(|id| !library.hidden.contains(id))
                            .ok_or("body")?;
                        if id == "core:playing"
                            && step.at_ms > 0
                            && self.handoffs.get(i) == Some(&step.id)
                        {
                            received = true
                        }
                        Some(if portable(id) {
                            id.clone()
                        } else {
                            substituted = true;
                            library
                                .atoms
                                .iter()
                                .find(|a| a.id == *id && self.allow_fallback)
                                .and_then(|a| a.fallback.as_ref())
                                .filter(|id| portable(id) && !library.hidden.contains(id))
                                .cloned()
                                .ok_or("unsupported")?
                        })
                    } else {
                        None
                    };
                    beats.push(Beat {
                        handoff: j == 1 && received && self.handoffs.get(i) == Some(&step.id),
                        at_ms: step.at_ms,
                        duration_ms: step.duration_ms,
                        action,
                        text: if step.kind == "dialogue" {
                            step.text.clone()
                        } else {
                            None
                        },
                    });
                }
                if end == 0 || end != part.duration_ms {
                    return Err("gap");
                }
                if !self.handoffs.is_empty() && j == 1 && !received {
                    return Err("handoff");
                }
                if i == usize::from(segment) && j == usize::from(role) {
                    track = Some(Track {
                        program: program.into(),
                        action_id: self.action_id.clone(),
                        slot: *slot,
                        segment,
                        duration_ms: part.duration_ms,
                        steps: beats,
                        substituted,
                    })
                }
            }
        }
        track.ok_or("roles")
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn published_example_uses_portable_atoms_and_real_handoff_frames() {
        let lib = crate::actions::validate_json(include_str!(
            "../../../docs/psychology-social/actions.json"
        ))
        .unwrap();
        let value: Value =
            serde_json::from_str(include_str!("../../../docs/psychology-social/local.json"))
                .unwrap();
        assert!(crate::psychology::validate_local(&value).is_empty());
        for (key, entry) in value["programs"].as_object().unwrap() {
            let assignment: Assignment = serde_json::from_value(entry.clone()).unwrap();
            for role in 0..=1 {
                assignment.track(key, &lib, 7, 0, role).unwrap();
            }
            if key == "relay" {
                let track = assignment.track(key, &lib, 7, 1, 1).unwrap();
                assert!(!track.handoff_at(1199, 2400));
                assert!(track.handoff_at(1200, 2400));
                assert!(!track.handoff_at(2400, 2400));
            }
        }
        for recipe in [
            include_str!("../../../docs/psychology-social/watch.json"),
            include_str!("../../../docs/psychology-social/playful.json"),
            include_str!("../../../docs/psychology-social/paper.json"),
            include_str!("../../../docs/psychology-social/comfort.json"),
        ] {
            let issues = crate::psychology::validate(&serde_json::from_str(recipe).unwrap());
            assert!(issues.is_empty(), "{issues:?}");
        }
    }

    #[test]
    fn comfort_roles_and_lines_come_only_from_their_own_assignments() {
        use crate::psychology::Snapshot;
        use crate::social::observer::comfort_binding;
        let lib = crate::actions::validate_json(include_str!(
            "../../../docs/psychology-social/actions.json"
        ))
        .unwrap();
        let profile = |source: &str| Snapshot {
            enabled: true,
            local: serde_json::from_str(source).unwrap(),
            ..Default::default()
        };
        let helper = profile(include_str!("../../../docs/psychology-social/local.json"));
        let mut guest = profile(include_str!(
            "../../../docs/psychology-social/comfort-guest.json"
        ));
        assert!(crate::psychology::validate_local(&guest.local).is_empty());
        let track = |owner: &Snapshot, role| {
            let assignment: Assignment =
                serde_json::from_value(comfort_binding(owner).unwrap().clone()).unwrap();
            assignment
                .track("comfort-in-place", &lib, 7, 0, role)
                .unwrap()
        };
        let sender = track(&helper, 0);
        assert!(sender
            .steps
            .iter()
            .any(|s| s.text.as_deref() == Some("我在这里。")));
        let receiver = track(&guest, 1);
        assert_eq!(receiver.action_id, "park:wave");
        assert_eq!(receiver.slot, 1);
        assert!(receiver.steps.iter().all(|s| s.text.is_none()));
        let own = &mut guest.local["programs"]["comfort-in-place"];
        own["actionId"] = json!("park:hello");
        own["slots"] = json!([1, 0]);
        let swapped = track(&guest, 1);
        assert_eq!(swapped.slot, 0);
        let lines: Vec<_> = swapped
            .steps
            .iter()
            .filter_map(|s| s.text.as_deref())
            .collect();
        assert_eq!(lines, ["好久不见！"]);
    }

    fn bind(id: &str) -> Assignment {
        serde_json::from_value(json!({"version":1,"enabled":true,"sourceId":"builtin","actionId":id,
            "catalogRevision":2,"libraryRevision":builtin().revision,"slots":[0,1],"handoffs":[],"allowFallback":false})).unwrap()
    }
    #[test]
    fn an_explicit_binding_is_required_and_cannot_add_channels_or_hide_a_removed_action() {
        let mut a = bind("social:greet");
        let mut lib = builtin().clone();
        a.enabled = false;
        assert_eq!(a.track("greet", &lib, 2, 0, 1).unwrap_err(), "preview-only");
        a.enabled = true;
        a.slots.swap(0, 1);
        assert_eq!(a.track("greet", &lib, 2, 0, 1).unwrap().slot, 0);
        assert_eq!(a.track("greet", &lib, 3, 0, 1).unwrap_err(), "revision");
        assert!(a.track("relay", &lib, 2, 0, 1).is_err());
        lib.composites
            .iter_mut()
            .find(|c| c.id == a.action_id)
            .unwrap()
            .segments[0]
            .steps[0]
            .kind = "host".into();
        assert_eq!(a.track("greet", &lib, 2, 0, 0).unwrap_err(), "channel");
        lib.hidden.push(a.action_id.clone());
        assert_eq!(a.track("greet", &lib, 2, 0, 0).unwrap_err(), "removed");
    }
    #[test]
    fn handoff_must_be_the_receivers_real_catch_on_each_leg() {
        assert!(!builtin_catch(0));
        assert!(builtin_catch(1150));
        assert!(!builtin_catch(1700));
        let mut a = bind("social:paper");
        a.handoffs.push("pass-paper".into());
        assert_eq!(a.track("paper", builtin(), 2, 0, 0).unwrap_err(), "handoff");
        a.handoffs[0] = "body-encounter-1-1".into();
        let mut lib = builtin().clone();
        let track = a.track("paper", &lib, 2, 0, 1).unwrap();
        assert!(!track.supported(|id| id != "core:playing"));
        assert!(track.supported(|_| true));
        let mut duplicate = lib.clone();
        let part = &mut duplicate
            .composites
            .iter_mut()
            .find(|c| c.id == a.action_id)
            .unwrap()
            .segments[0];
        part.steps
            .iter_mut()
            .find(|s| s.id == "pass-paper")
            .unwrap()
            .id = a.handoffs[0].clone();
        assert!(a.track("paper", &duplicate, 2, 0, 1).is_err());
        let c = lib
            .composites
            .iter_mut()
            .find(|c| c.id == a.action_id)
            .unwrap();
        c.slots = 3;
        let mut leg = c.segments[0].clone();
        leg.id = "second".into();
        for step in &mut leg.steps {
            step.slot = step.slot.map(|n| n + 1);
            step.id.push('b')
        }
        c.segments.push(leg);
        a.slots.push(2);
        assert_eq!(a.track("relay", &lib, 2, 1, 0).unwrap_err(), "handoff");
        a.handoffs.push("body-encounter-1-1b".into());
        assert_eq!(a.track("relay", &lib, 2, 1, 1).unwrap().slot, 2);
    }
}
