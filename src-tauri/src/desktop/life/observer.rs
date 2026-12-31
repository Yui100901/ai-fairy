//! A continuation is created exclusively from a completed retreat. It lives
//! inside the original life scheduler, never in a renderer callback or timer.
use super::{runtime::affinity, State, MAIN};
use ai_fairy::social::{
    observer::{Offer, Witness},
    Action, Member, Settlement,
};
use std::collections::BTreeMap;
use tauri::{AppHandle, Emitter};

#[derive(Default)]
pub(super) struct Observers {
    pending: Option<Offer>,
    response: Option<(u64, u64)>,
    cooldowns: BTreeMap<[String; 2], u64>,
}
impl Observers {
    pub fn revoke(&mut self, id: &str) {
        if self
            .pending
            .as_ref()
            .is_some_and(|p| p.actor == id || p.pair.iter().any(|s| s == id))
        {
            self.pending = None
        }
    }
    pub fn revoke_pair(&mut self, a: &str, b: &str) {
        if self.pending.as_ref().is_some_and(|p| {
            let involved = |id: &str| p.actor == id || p.pair.iter().any(|s| s == id);
            involved(a) && involved(b)
        }) {
            self.pending = None;
        }
    }
    pub fn retain(&mut self, ids: &std::collections::BTreeSet<String>) {
        self.cooldowns
            .retain(|pair, _| pair.iter().all(|id| ids.contains(id)));
        if self
            .pending
            .as_ref()
            .is_some_and(|p| !ids.contains(&p.actor) || p.pair.iter().any(|id| !ids.contains(id)))
        {
            self.pending = None;
        }
    }
    pub fn reset(&mut self) {
        self.pending = None;
        self.response = None
    }
    pub fn root(&self, scene: u64) -> Option<u64> {
        self.response
            .filter(|(id, _)| *id == scene)
            .map(|(_, root)| root)
    }
}
impl State {
    fn observation_trace(
        &mut self,
        app: &AppHandle,
        now: u64,
        owner: &str,
        root: u64,
        reason: &str,
        offer: Option<&Offer>,
    ) {
        if !self
            .psychology
            .as_ref()
            .and_then(|p| p.active(owner))
            .is_some_and(|s| s.local["tracking"] == true)
        {
            return;
        }
        let version = self.minds.current(owner).map_or(0, |m| m.version);
        let rows: Vec<_> = offer
            .iter()
            .map(|o| {
                serde_json::json!({"id":o.rule,"reason":"comfort-in-place",
            "metrics":{"intensity":o.intensity,"remainingMs":o.expires.saturating_sub(now)}})
            })
            .collect();
        if self.minds.trace(owner,now,serde_json::json!({
            "traceId":format!("pair-{}-{root}-0",self.book.as_ref().map_or(0,|b|b.launch())),
            "at":now,"kind":"social.retreat.completed","source":"social","before":version,"after":version,
            "stage":"decision","reason":reason,"rows":rows,
        })){let _=app.emit_to(MAIN,"psychology-state-changed",());}
    }

    pub(super) fn witness_retreat(
        &mut self,
        app: &AppHandle,
        now: u64,
        members: &[Member],
        scene: &Settlement,
    ) {
        if scene.action != Action::Retreat || scene.segment != 0 || self.observers.pending.is_some()
        {
            return;
        }
        let Some(guest) = members.iter().find(|m| m.id == scene.ids[1]) else {
            return;
        };
        let Some(actor) = members.iter().find(|m| m.id == scene.ids[0]) else {
            return;
        };
        // At most one observer sees the cue. Stable distance and ID order
        // prevent probing each possible helper until one consents.
        let Some(helper) = members
            .iter()
            .filter(|m| {
                !scene.ids.contains(&m.id)
                    && !m.busy
                    && !m.reduced
                    && m.initiate
                    && m.near(guest)
                    && m.near(actor)
                    && self
                        .psychology
                        .as_ref()
                        .and_then(|p| p.active(&m.id))
                        .and_then(|s| s.module.as_ref())
                        .and_then(|module| module["social"].as_array())
                        .is_some_and(|rules| {
                            rules.iter().any(|r| r["on"] == "social.retreat.completed")
                        })
                    && !self.book.as_ref().is_some_and(|b| {
                        [guest, actor]
                            .iter()
                            .any(|other| b.get(&m.id, &other.id).is_some_and(|p| p.paused))
                    })
            })
            .min_by(|a, b| {
                a.body
                    .gap(guest.body)
                    .total_cmp(&b.body.gap(guest.body))
                    .then(a.id.cmp(&b.id))
            })
        else {
            return;
        };
        let Some(profiles) = self.psychology.as_ref() else {
            return;
        };
        let (Some(helper_profile), Some(guest_profile)) =
            (profiles.active(&helper.id), profiles.active(&guest.id))
        else {
            return;
        };
        let at = super::unix().saturating_mul(1000);
        let trust_to_helper = self
            .direction(&guest.id, &helper.id, at)
            .and_then(|d| d.trust);
        let toward_guest = self.direction(&helper.id, &guest.id, at);
        let toward_actor = self.direction(&helper.id, &actor.id, at);
        let fear = toward_actor.and_then(|d| d.fear).unwrap_or(0.);
        let rest = self
            .minds
            .current(&helper.id)
            .and_then(|m| m.needs.get("rest"))
            .copied()
            .unwrap_or(0.);
        let factor = toward_guest
            .and_then(|d| d.trust)
            .map_or(1., |t| 0.9 + t * 0.001)
            - fear * 0.003
            - rest * 0.002;
        let witness = Witness {
            helper,
            guest,
            helper_profile,
            guest_profile,
            trust_to_helper,
            distance_factor: 1. - 0.3 * helper.body.gap(guest.body) / (144. * helper.scale),
            relationship_factor: factor,
        };
        match witness.observe(now, scene) {
            Err(reason) => {
                self.observation_trace(app, now, &helper.id, scene.interaction, reason, None)
            }
            Ok(offer) => {
                self.observers.cooldowns.retain(|_, expiry| *expiry > now);
                if self.observers.cooldowns.contains_key(&offer.pair)
                    || self.observers.cooldowns.len() >= 128
                {
                    self.observation_trace(
                        app,
                        now,
                        &helper.id,
                        scene.interaction,
                        "cooldown",
                        Some(&offer),
                    );
                    return;
                }
                self.observation_trace(
                    app,
                    now,
                    &helper.id,
                    scene.interaction,
                    "observed",
                    Some(&offer),
                );
                self.observers.pending = Some(offer);
            }
        }
    }

    pub(super) fn continue_observation(
        &mut self,
        app: &AppHandle,
        now: u64,
        members: &[Member],
        muted: bool,
    ) {
        let Some(offer) = self.observers.pending.take() else {
            return;
        };
        let [helper, guest] = &offer.pair;
        let book = self.book.as_ref();
        let pair = affinity(
            book,
            book.and_then(|b| b.clock().ok()),
            self.config.memory,
            helper,
            guest,
        );
        let result = if muted || !self.config.memory {
            Err("disabled")
        } else {
            self.engine
                .comfort(now, self.config.mode, members, pair, &offer)
        };
        match result {
            Ok(None) => self.observers.pending = Some(offer),
            Err(reason) => {
                self.observation_trace(app, now, helper, offer.root, reason, Some(&offer))
            }
            Ok(Some(id)) => {
                self.observers.response = Some((id, offer.root));
                self.observers
                    .cooldowns
                    .insert(offer.pair.clone(), now.saturating_add(offer.cooldown));
                self.observation_trace(app, now, helper, offer.root, "accepted", Some(&offer));
            }
        }
    }
}
