//! A renderer receives only its own authorized, short-lived social stimulus.
//! Receipt metadata remains on the native side until the state CAS succeeds.
use crate::psychology::state::MindEvent;
use serde::Serialize;
use std::collections::{BTreeMap, VecDeque};

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Signal {
    pub event_id: String,
    #[serde(skip_serializing)]
    pub root_id: String,
    pub kind: &'static str,
    #[serde(skip_serializing)]
    pub role: &'static str,
    #[serde(skip_serializing)]
    pub subject: Option<String>,
    #[serde(skip_serializing)]
    pub session_id: Option<String>,
    #[serde(skip_serializing)]
    pub experiences: Vec<crate::bonds::Experience>,
    #[serde(skip_serializing)]
    pub habit: Option<f64>,
    #[serde(skip_serializing)]
    pub relationship: BTreeMap<&'static str, f64>,
}

struct Pending {
    owners: [String; 2],
    sent: bool,
    until: u64,
    value: Signal,
}

#[derive(Default)]
pub struct Signals(VecDeque<Pending>);

impl Signals {
    pub fn offer(&mut self, now: u64, owner: &str, partner: &str, value: Signal) {
        self.0.retain(|s| s.until > now);
        if self.0.len() >= 32
            || self
                .0
                .iter()
                .any(|s| s.owners[0] == owner && s.value.event_id == value.event_id)
        {
            return;
        }
        self.0.push_back(Pending {
            owners: [owner.into(), partner.into()],
            sent: false,
            until: now.saturating_add(3000),
            value,
        });
    }
    pub fn take(&mut self, now: u64, id: &str) -> Option<Signal> {
        self.0.retain(|s| s.until > now);
        let signal = self.0.iter_mut().find(|s| s.owners[0] == id && !s.sent)?;
        signal.sent = true;
        Some(signal.value.clone())
    }
    pub fn authorized(&self, now: u64, id: &str, event: &str) -> Option<&Signal> {
        self.0
            .iter()
            .find(|s| s.sent && now < s.until && s.owners[0] == id && s.value.event_id == event)
            .map(|s| &s.value)
    }
    pub fn permits(&self, now: u64, id: &str, event: &MindEvent) -> bool {
        event.phase == "instant"
            && event.source == "social"
            && event.owner == id
            && self.0.iter().any(|s| {
                let value = &s.value;
                s.sent
                    && now < s.until
                    && s.owners[0] == id
                    && event.kind == value.kind
                    && value.event_id == event.event_id
                    && event.root_id.as_ref() == Some(&value.root_id)
                    && event.subject == value.subject
                    && event.session_id == value.session_id
                    && event.role.as_deref() == Some(value.role)
            })
    }
    pub fn consume(&mut self, id: &str, event: &MindEvent) {
        self.0
            .retain(|s| s.owners[0] != id || s.value.event_id != event.event_id)
    }
    pub fn revoke_pair(&mut self, a: &str, b: &str) {
        self.0
            .retain(|s| !s.owners.iter().all(|id| id == a || id == b));
    }
    pub fn retain(&mut self, ids: &std::collections::BTreeSet<String>) {
        self.0
            .retain(|s| s.owners.iter().all(|id| ids.contains(id)));
    }
    pub fn revoke(&mut self, id: &str) {
        self.0.retain(|s| s.owners.iter().all(|owner| owner != id))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    #[test]
    fn offered_to_one_role_once_and_revocable_by_either_owner() {
        let mut q = Signals::default();
        let v = Signal {
            root_id: "p".into(),
            event_id: "p-1".into(),
            subject: Some("b".into()),
            role: "initiator",
            kind: "social.cooperation.completed",
            session_id: None,
            experiences: vec![],
            habit: None,
            relationship: Default::default(),
        };
        let mut e: MindEvent = serde_json::from_value(
            json!({"rootId":"p","eventId":"p-1","subject":"b","owner":"a","role":"initiator",
            "source":"social","kind":v.kind,"phase":"instant","at":1,"expires":3001}),
        )
        .unwrap();
        q.offer(0, "a", "b", v.clone());
        q.offer(0, "c", "a", v.clone());
        q.revoke_pair("b", "c");
        assert_eq!(q.0.len(), 2);
        q.revoke_pair("a", "c");
        assert_eq!(q.0.len(), 1);
        assert!(!q.permits(2, "a", &e));
        assert!(q.take(2, "b").is_none());
        assert!(q.take(3, "a").is_some());
        assert!(q.take(4, "a").is_none());
        assert!(q.permits(4, "a", &e));
        assert!(!q.permits(3000, "a", &e));
        e.role = Some("responder".into());
        assert!(!q.permits(4, "a", &e));
        e.role = Some("initiator".into());
        e.kind = "social.retreat.completed".into();
        assert!(!q.permits(4, "a", &e));
        e.kind = v.kind.into();
        q.consume("a", &e);
        assert!(!q.permits(4, "a", &e));
        q.offer(5, "a", "b", v);
        q.take(6, "a");
        q.retain(&["a".to_owned()].into());
        assert!(!q.permits(6, "a", &e));
        q.revoke("b");
        assert!(!q.permits(6, "a", &e));
    }
}
