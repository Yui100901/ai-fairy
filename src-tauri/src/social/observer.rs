//! A single, non-recursive response to a confirmed retreat. The observer
//! reads its own traits; acceptance is evaluated by the guest separately.
use super::{Action, Affinity, Engine, Member, Mode, Play, Settlement};
use crate::psychology::{state, Snapshot};
use serde_json::Value;

pub struct Witness<'a> {
    pub helper: &'a Member,
    pub guest: &'a Member,
    pub helper_profile: &'a Snapshot,
    pub guest_profile: &'a Snapshot,
    pub trust_to_helper: Option<f64>,
    pub distance_factor: f64,
    pub relationship_factor: f64,
}

#[derive(Clone, Debug)]
pub struct Offer {
    pub root: u64,
    pub actor: String,
    pub pair: [String; 2],
    pub expires: u64,
    pub rule: String,
    pub cooldown: u64,
    pub intensity: f64,
    revisions: [u64; 2],
    openings: [String; 2],
}

fn allowed(members: [&Member; 2], now: u64) -> bool {
    let [helper, guest] = members;
    helper.id != guest.id
        && helper.label != guest.label
        && helper.initiate
        && guest.respond
        && helper.near(guest)
        && members
            .iter()
            .all(|m| !m.busy && !m.reduced && m.fresh(now))
}
fn consents(policy: &Value, profile: &Value, intensity: f64, trust: Option<f64>) -> bool {
    state::matches_with(policy, |field| match field {
        "cue.intensity" => Some(intensity),
        "self.relationship.toHelper.trust" => trust,
        _ => profile["module"]["traits"][field.strip_prefix("self.traits.")?].as_f64(),
    })
}
/// Each original grants access to its own score only. For replay this
/// value contains just the synthetic permission, never desktop assets.
pub fn comfort_binding(profile: &Snapshot) -> Result<&Value, &'static str> {
    let binding = &profile.local["programs"]["comfort-in-place"];
    match binding["enabled"].as_bool() {
        Some(true) => Ok(binding),
        Some(false) => Err("program-disabled"),
        None => Err("program-unbound"),
    }
}

impl Witness<'_> {
    /// Receives the actual barrier result. No command can propose a synthetic cue.
    pub fn observe(&self, now: u64, result: &Settlement) -> Result<Offer, &'static str> {
        let (helper, guest) = (self.helper, self.guest);
        if result.action != Action::Retreat
            || result.segment != 0
            || result.ids[1] != guest.id
            || result.ids.contains(&helper.id)
            || result.interaction == 0
        {
            return Err("echo");
        }
        let members = [helper, guest];
        if !allowed(members, now) {
            return Err("unavailable");
        }
        let cfg = self.helper_profile;
        let helper_policy = state::resolve(cfg, &Value::Null);
        let guest_policy = state::resolve(self.guest_profile, &Value::Null);
        if guest_policy.is_null()
            || helper_policy["module"]["behavior"]["invite"]
                .as_f64()
                .unwrap_or(0.)
                <= 0.
        {
            return Err("disabled");
        }
        let intensity = (50.
            * self.distance_factor.clamp(0., 1.)
            * self.relationship_factor.clamp(0., 1.)
            * (0.5
                + helper_policy["module"]["traits"]["sensitivity"]
                    .as_f64()
                    .unwrap_or(50.)
                    / 100.))
            .clamp(0., 100.);
        if !intensity.is_finite() || intensity < 1. {
            return Err("intensity");
        }
        let rules = cfg
            .module
            .as_ref()
            .and_then(|m| m["social"].as_array())
            .ok_or("no-recipe")?;
        let mut reason = "no-recipe";
        for rule in rules
            .iter()
            .filter(|r| r["on"] == "social.retreat.completed" && r["program"] == "comfort-in-place")
        {
            if !consents(&rule["offer"], &helper_policy, intensity, None) {
                reason = "not-offered";
                continue;
            }
            if !consents(
                &rule["accept"],
                &guest_policy,
                intensity,
                self.trust_to_helper,
            ) {
                reason = "refused";
                continue;
            }
            comfort_binding(cfg)?;
            comfort_binding(self.guest_profile)?;
            let ttl = rule["limits"]["ttlMs"]
                .as_u64()
                .unwrap_or_default()
                .min(180000);
            return Ok(Offer {
                root: result.interaction,
                actor: result.ids[0].clone(),
                pair: members.map(|m| m.id.clone()),
                openings: members.map(|m| m.label.clone()),
                revisions: members.map(|m| m.revision),
                expires: now.saturating_add(ttl),
                rule: rule["id"].as_str().unwrap_or_default().into(),
                cooldown: rule["limits"]["cooldownMs"].as_u64().unwrap_or_default(),
                intensity,
            });
        }
        Err(reason)
    }
}

impl Engine {
    /// The existing scheduler owns quiet periods, per-pair/per-member budgets,
    /// and the barrier. Only temporary cooldown can defer this one opportunity.
    pub fn comfort(
        &mut self,
        now: u64,
        mode: Mode,
        members: &[Member],
        bond: Affinity,
        offer: &Offer,
    ) -> Result<Option<u64>, &'static str> {
        let limits = mode.limits().ok_or("disabled")?;
        if self.active.is_some() {
            return Err("busy");
        }
        if bond.paused || bond.avoiding {
            return Err("forbidden");
        }
        if now >= offer.expires
            || self
                .last
                .is_some_and(|last| now < last || now - last > super::proximity::FRESH)
        {
            return Err("expired");
        }
        let owner = |i: usize| {
            members
                .iter()
                .find(|m| {
                    m.id == offer.pair[i]
                        && m.label == offer.openings[i]
                        && m.revision == offer.revisions[i]
                })
                .ok_or("retired")
        };
        let owners = [owner(0)?, owner(1)?];
        if !allowed(owners, now) || !Action::Greet.allowed(owners[0], owners[1], bond) {
            return Err("unavailable");
        }
        if !self.history.available(now, limits)
            || !self
                .history
                .eligible(now, limits, owners[0], owners[1], false)
            || !self.history.can_repeat_pair(
                now,
                limits,
                &offer.pair[0],
                &offer.pair[1],
                Action::Greet,
            )
        {
            return Ok(None);
        }
        self.serial = self.serial.checked_add(1).ok_or("expired")?;
        self.active = Some(Play::reserve(now, self.serial, 0, Action::Greet, owners));
        Ok(Some(self.serial))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::social::{Ack, Rect};
    use serde_json::json;
    fn member(id: &str) -> Member {
        Member {
            id: id.into(),
            label: id.into(),
            scale: 1.,
            screen: "desk".into(),
            initiate: true,
            respond: true,
            body: Rect {
                x: 0.,
                y: 0.,
                width: 100.,
                height: 100.,
            },
            ..Default::default()
        }
    }
    fn retreat() -> Settlement {
        Settlement {
            action: Action::Retreat,
            interaction: 12,
            segment: 0,
            ids: ["a".into(), "b".into()],
        }
    }
    fn recipe() -> Snapshot {
        Snapshot {
            enabled: true,
            local: json!({"programs":{"comfort-in-place":{"enabled":true}}}),
            module: Some(json!({"traits":{"friendliness":80},"social":[{
                "id":"first","on":"social.retreat.completed","program":"comfort-in-place",
                "offer":{"all":[{"field":"self.traits.friendliness","gte":65},{"field":"cue.intensity","gte":30}]},
                "accept":{"all":[{"field":"self.relationship.toHelper.trust","gte":60}]},
                "limits":{"ttlMs":120000,"cooldownMs":180000}
            }]})),
            ..Default::default()
        }
    }
    fn offer(
        members: &[Member; 2],
        trust: Option<f64>,
        scene: &Settlement,
    ) -> Result<Offer, &'static str> {
        Witness {
            helper: &members[0],
            guest: &members[1],
            helper_profile: &recipe(),
            guest_profile: &recipe(),
            distance_factor: 1.,
            relationship_factor: 1.,
            trust_to_helper: trust,
        }
        .observe(0, scene)
    }

    #[test]
    fn neither_owner_can_lend_the_other_a_comfort_assignment() {
        let helper = member("c");
        let guest = member("b");
        let observe = |c: &Snapshot, b: &Snapshot| {
            Witness {
                helper: &helper,
                guest: &guest,
                helper_profile: c,
                guest_profile: b,
                distance_factor: 1.,
                relationship_factor: 1.,
                trust_to_helper: Some(75.),
            }
            .observe(0, &retreat())
        };
        let enabled = recipe();
        let mut other = recipe();
        assert!(observe(&enabled, &other).is_ok());
        other.local["programs"]["comfort-in-place"]["enabled"] = json!(false);
        assert_eq!(observe(&enabled, &other).unwrap_err(), "program-disabled");
        assert_eq!(observe(&other, &enabled).unwrap_err(), "program-disabled");
        other.local["programs"]
            .as_object_mut()
            .unwrap()
            .remove("comfort-in-place");
        assert_eq!(observe(&enabled, &other).unwrap_err(), "program-unbound");
        assert_eq!(observe(&other, &enabled).unwrap_err(), "program-unbound");
    }
    #[test]
    fn direction_must_be_guest_to_helper_and_never_a_second_hop() {
        let mut m = [member("c"), member("b")];
        assert_eq!(offer(&m, Some(75.), &retreat()).unwrap().intensity, 50.);
        assert_eq!(offer(&m, Some(59.), &retreat()).unwrap_err(), "refused");
        assert_eq!(offer(&m, None, &retreat()).unwrap_err(), "refused");
        assert_eq!(
            offer(
                &m,
                Some(75.),
                &Settlement {
                    action: Action::Greet,
                    ..retreat()
                }
            )
            .unwrap_err(),
            "echo"
        );
        m[0] = member("a");
        assert_eq!(offer(&m, Some(75.), &retreat()).unwrap_err(), "echo");
        m[0] = member("c");
        m[0].screen = "far".into();
        assert!(offer(&m, Some(75.), &retreat()).is_err());
    }
    #[test]
    fn only_one_idle_stationary_pair_can_accept_and_completion_requires_both_acks() {
        let mut m = [member("c"), member("b")];
        let cue = offer(&m, Some(75.), &retreat()).unwrap();
        let mut engine = Engine::new(2);
        let mode = Mode::Daily;
        let scene = engine
            .comfort(0, mode, &m, Affinity::default(), &cue)
            .unwrap()
            .unwrap();
        assert_eq!(
            engine
                .comfort(0, mode, &m, Affinity::default(), &cue)
                .unwrap_err(),
            "busy"
        );
        for actor in &m {
            engine.ack(0, actor, scene, 0, Ack::Ready)
        }
        let end = engine.scene().unwrap().start.unwrap() + Action::Greet.duration();
        for actor in &mut m {
            actor.sampled_at = end
        }
        engine.ack(end, &m[0], scene, 0, Ack::Done);
        assert!(engine
            .tick(end, mode, &m, |_, _| Affinity::default())
            .is_none());
        engine.ack(end, &m[1], scene, 0, Ack::Done);
        let settled = engine
            .tick(end, mode, &m, |_, _| Affinity::default())
            .unwrap();
        assert_eq!(settled.ids, ["c", "b"]);
        assert!(engine
            .tick(end, mode, &m, |_, _| Affinity::default())
            .is_none());
        assert_eq!(
            engine
                .comfort(end, mode, &m, Affinity::default(), &cue)
                .unwrap(),
            None
        );
        assert_eq!(
            engine
                .comfort(120000, mode, &m, Affinity::default(), &cue)
                .unwrap_err(),
            "expired"
        );
    }
}
