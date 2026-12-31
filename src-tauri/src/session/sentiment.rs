//! One local approval per original. The caller must verify the active
//! direct-chat binding and service both before issue and before consumption.
//! The preview grants no access to a service or to conversation history.
use super::{Fault, Target};
pub use crate::psychology::state::sentiment::{describe, Categories, Options, Projection};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{
    collections::BTreeMap,
    sync::Mutex,
    time::{Duration, Instant},
};

const TTL: Duration = Duration::from_secs(45);
const MAX_PENDING: usize = 128;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Preview {
    token: String,
    text: String,
    revision: u64,
    version: u64,
    expires_ms: u64,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Confirmation {
    token: String,
    confirmed: bool,
}

struct Ticket {
    token: String,
    target: Target,
    draft: [u8; 32],
    service_revision: u64,
    values: Projection,
    issued: Instant,
}

#[derive(Default)]
pub struct Approvals(Mutex<BTreeMap<String, Ticket>>);

impl Approvals {
    pub fn issue(
        &self,
        target: Target,
        text: &str,
        service_revision: u64,
        values: Projection,
    ) -> Result<Preview, Fault> {
        if target.direct.is_none()
            || !target.valid()
            || !values.belongs_to(&target.pet_id)
            || text.len() > 32_000
            || text.trim().is_empty()
            || text.chars().count() > 8000
            || values.text().is_empty()
        {
            return Err(Fault::Invalid);
        }
        let mut bytes = [0; 16];
        getrandom::fill(&mut bytes).map_err(|_| Fault::Failed)?;
        let token = format!("{:032x}", u128::from_le_bytes(bytes));
        let (revision, version) = values.stamp();
        let preview = Preview {
            token: token.clone(),
            text: values.text().to_owned(),
            revision,
            version,
            expires_ms: TTL.as_millis() as u64,
        };
        let draft = Sha256::digest(text).into();
        let mut map = self.0.lock().map_err(|_| Fault::Failed)?;
        map.retain(|_, v| v.issued.elapsed() < TTL);
        if map.len() >= MAX_PENDING && !map.contains_key(&target.pet_id) {
            return Err(Fault::Busy);
        }
        map.insert(
            target.pet_id.clone(),
            Ticket {
                token,
                target,
                draft,
                service_revision,
                values,
                issued: Instant::now(),
            },
        );
        Ok(preview)
    }

    pub fn discard(&self, owner: &str, token: Option<&str>) {
        if let Ok(mut map) = self.0.lock() {
            if token.is_none_or(|value| map.get(owner).is_some_and(|row| row.token == value)) {
                map.remove(owner);
            }
        }
    }

    pub fn consume(
        &self,
        target: &Target,
        text: &str,
        service_revision: u64,
        confirm: Confirmation,
        revision: (u64, u64),
    ) -> Result<(String, Categories), Fault> {
        let ticket = {
            let mut map = self.0.lock().map_err(|_| Fault::Failed)?;
            // A late callback from a replaced preview must not consume the
            // new ticket. A matching token is spent even on a rejected send.
            if map
                .get(&target.pet_id)
                .is_none_or(|row| row.token != confirm.token)
            {
                return Err(Fault::Invalid);
            }
            map.remove(&target.pet_id).ok_or(Fault::Invalid)?
        };
        if !confirm.confirmed
            || ticket.target != *target
            || ticket.service_revision != service_revision
            || ticket.issued.elapsed() >= TTL
            || ticket.values.stamp() != revision
            || text.len() > 32_000
            || ticket.draft != <[u8; 32]>::from(Sha256::digest(text))
        {
            return Err(Fault::Invalid);
        }
        Ok(ticket.values.into_summary())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::psychology::Snapshot;
    use serde_json::json;

    fn target() -> Target {
        serde_json::from_value(json!({
            "petId":"codex", "runtime":"codex", "generation":1, "sessionId":"one",
            "direct":{"serviceId":"remote","revision":1,"model":"abc","personaRevision":0,"memoryRevision":0}
        })).unwrap()
    }

    fn projection(owner: &str, with_trait: bool) -> Projection {
        let config = Snapshot {
            enabled: true,
            revision: 2,
            module: Some(json!({"traits":{"courage":10}})),
            ..Snapshot::default()
        };
        let options = serde_json::from_value(json!({
            "publicTrait":with_trait,"feelings":2,"visibleEvent":true,"traitFirst":true,
            "neutralIfEmpty":false,"maxChars":24
        }))
        .unwrap();
        describe(owner, &config, None, 0, options).unwrap()
    }

    fn confirm(token: &str) -> Confirmation {
        Confirmation {
            confirmed: true,
            token: token.to_owned(),
        }
    }

    #[test]
    fn no_free_text_official_accounts_recording_targets_or_foreign_projections() {
        let previews = Approvals::default();
        let issue = |t, p| previews.issue(t, "草稿", 7, p);
        let projected = || projection("codex", true);
        let mut official = target();
        official.direct = None;
        assert!(issue(official, projected()).is_err());
        let mut recording = target();
        recording.session_id = Some("voice-draft".into());
        assert!(issue(recording, projected()).is_err());
        let mut account = target();
        account.account_ref = Some("official".into());
        assert!(issue(account, projected()).is_err());
        assert!(issue(target(), projection("antigravity", true)).is_err());
        assert!(issue(target(), projection("codex", false)).is_err());
        assert!(previews.issue(target(), "  ", 7, projected()).is_err());
        assert!(previews
            .issue(target(), &"字".repeat(8001), 7, projected())
            .is_err());
        assert!(previews.0.lock().unwrap().is_empty());
        assert!(serde_json::from_value::<Confirmation>(
            json!({"token":"a","confirmed":true,"text":"free input"})
        )
        .is_err());
        let preview = issue(target(), projected()).unwrap();
        assert_eq!(
            serde_json::to_value(&preview).unwrap(),
            json!({
                "token":preview.token,"text":"谨慎","revision":2,"version":0,"expiresMs":45_000
            })
        );
    }

    #[test]
    fn only_the_confirmed_current_exact_preview_can_be_consumed_once() {
        let previews = Approvals::default();
        let issue = || {
            previews
                .issue(target(), "草稿", 7, projection("codex", true))
                .unwrap()
                .token
        };
        let valid = |token: &str| previews.consume(&target(), "草稿", 7, confirm(token), (2, 0));
        let first = issue();
        assert_eq!(valid(&first).unwrap().0, "谨慎");
        assert!(valid(&first).is_err());
        let unconfirmed = issue();
        assert!(previews
            .consume(
                &target(),
                "草稿",
                7,
                Confirmation {
                    confirmed: false,
                    ..confirm(&unconfirmed)
                },
                (2, 0)
            )
            .is_err());
        assert!(valid(&unconfirmed).is_err());
        for (draft, service, stamp) in [
            ("编辑", 7, (2, 0)),
            ("草稿", 8, (2, 0)),
            ("草稿", 7, (2, 1)),
            ("草稿", 7, (3, 0)),
        ] {
            let token = issue();
            assert!(previews
                .consume(&target(), draft, service, confirm(&token), stamp)
                .is_err());
            assert!(valid(&token).is_err());
        }
        let mut other = target();
        other.pet_id = "antigravity".into();
        let mut rebound = target();
        rebound.generation += 1;
        let mut another_model = target();
        another_model.direct.as_mut().unwrap().model = "different".into();
        let mut another_service = target();
        another_service.direct.as_mut().unwrap().service_id = "elsewhere".into();
        let mut new_session = target();
        new_session.session_id = Some("two".into());
        for changed in [other, rebound, another_model, another_service, new_session] {
            assert!(previews
                .consume(&changed, "草稿", 7, confirm(&issue()), (2, 0))
                .is_err());
        }
        let expired = issue();
        previews.0.lock().unwrap().get_mut("codex").unwrap().issued -= TTL;
        assert!(valid(&expired).is_err());
        let skipped = issue();
        previews.discard("codex", Some(&skipped));
        assert!(valid(&skipped).is_err());
        let old = issue();
        let current = issue();
        previews.discard("codex", Some(&old));
        assert!(valid(&old).is_err());
        assert!(valid(&current).is_ok());
        let skipped = issue();
        previews.discard("codex", None);
        assert!(valid(&skipped).is_err());
    }

    #[test]
    fn simultaneous_sends_share_only_one_ticket() {
        let previews = Approvals::default();
        let token = previews
            .issue(target(), "草稿", 7, projection("codex", true))
            .unwrap()
            .token;
        std::thread::scope(|scope| {
            let send = || {
                previews
                    .consume(&target(), "草稿", 7, confirm(&token), (2, 0))
                    .is_ok()
            };
            let first = scope.spawn(send);
            let second = scope.spawn(send);
            assert_ne!(first.join().unwrap(), second.join().unwrap());
        });
    }
}
