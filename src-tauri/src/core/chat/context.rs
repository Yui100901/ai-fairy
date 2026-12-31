//! The encrypted store owns private versions. profiles.json can only mirror
//! them. A restored profile never selects an old database row or space.
use super::keyring;
use crate::adapters::chat::Context;
use crate::core::{main_only, PetId, Profiles, Status};
use crate::private_memory::{model::Fact, Edit, Memory, Snapshot};
use ai_fairy::session::{Fault, Sessions, Target};
use serde::Serialize;
use std::{
    collections::{BTreeMap, BTreeSet},
    sync::Mutex,
    time::{SystemTime, UNIX_EPOCH},
};
use tauri::{Emitter, Manager, WebviewWindow};

impl Profiles {
    // SQLite owns the content. A settings conflict must never replay an edit
    // that already committed, or leave the old authorization usable.
    pub(super) fn publish_private_edit(&self, id: PetId, updated: &Snapshot) -> Result<(), String> {
        let mut store = self.store()?;
        let binding = &mut store.snapshot.config.require_mut(id)?.chat;
        binding.persona_revision = updated.persona_revision;
        binding.memory_revision = updated.memory_revision;
        if updated.session_only {
            store.temporary_private.insert(id);
        } else {
            let next = store.snapshot.clone();
            if next.status != Status::Ready || store.commit(next, false).is_err() {
                // The content was saved. Return it and refresh the UI with
                // consent cleared, just as sync_private does after interruption.
                store.snapshot.config.require_mut(id)?.chat.authorized = false;
            }
        }
        Ok(())
    }

    pub(crate) fn sync_private(&self, memory: &Memory) {
        let Ok(mut store) = self.store() else { return };
        let Ok(retired) = memory.retired() else {
            store.snapshot.status = Status::Unavailable;
            return;
        };
        store
            .snapshot
            .groups
            .retain(|id, _| !retired.contains(id.as_str()));
        let config = &mut store.snapshot.config;
        config.pets.retain(|p| !retired.contains(p.id.as_str()));
        for p in &mut config.pets {
            let b = &mut p.chat;
            if let Ok(pair) = memory.versions(p.id.as_str()) {
                if (b.persona_revision, b.memory_revision) != pair {
                    b.authorized = false;
                    (b.persona_revision, b.memory_revision) = pair;
                }
            } else {
                b.authorized = false;
            }
        }
    }
}

#[tauri::command]
pub(crate) async fn private_profile(
    window: WebviewWindow,
    pet_id: PetId,
    session_only: bool,
    persona_only: Option<bool>,
) -> Result<Snapshot, String> {
    main_only(window.label())?;
    run_private_profile(
        window.app_handle().clone(),
        pet_id,
        session_only,
        persona_only,
    )
    .await
}

pub(crate) async fn run_private_profile(
    app: tauri::AppHandle,
    pet_id: PetId,
    session_only: bool,
    persona_only: Option<bool>,
) -> Result<Snapshot, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let previews = app.state::<Previews>();
        let _guard = previews.edits.lock().map_err(|_| "私人资料暂不可用")?;
        if !app.state::<Profiles>().active_instance(pet_id) {
            return Err("实例已停用或删除".into());
        }
        if persona_only.unwrap_or_default() {
            return app
                .state::<Memory>()
                .for_template(pet_id.as_str(), session_only);
        }
        app.state::<Memory>().load(pet_id.as_str(), session_only)
    })
    .await
    .map_err(|_| "无法读取本机资料")?
}

#[tauri::command]
pub(crate) async fn edit_private(
    window: WebviewWindow,
    pet_id: PetId,
    session_only: bool,
    revision: u64,
    space_id: String,
    edit: Edit,
    persona_only: Option<bool>,
) -> Result<Snapshot, String> {
    main_only(window.label())?;
    let result = run_edit_private(
        window.app_handle().clone(),
        pet_id,
        session_only,
        revision,
        space_id,
        edit,
        persona_only,
    )
    .await?;
    let _ = window.emit_to("main", "profiles-changed", ());
    Ok(result)
}

pub(crate) async fn run_edit_private(
    app: tauri::AppHandle,
    pet_id: PetId,
    session_only: bool,
    revision: u64,
    space_id: String,
    edit: Edit,
    persona_only: Option<bool>,
) -> Result<Snapshot, String> {
    let data = tauri::async_runtime::spawn_blocking(move || {
        let id = pet_id.as_str();
        let profiles = app.state::<Profiles>();
        let memory = app.state::<Memory>();
        let gate = app.state::<Previews>();
        // Revoke the old lease before mutating the space. Never put private
        // data into the profile backup, even temporarily. A crash between the
        // commit and projection is repaired by sync_private at next startup.
        let _guard = gate.edits.lock().map_err(|_| "私人资料暂不可用")?;
        if !profiles.active_instance(pet_id) {
            return Err("精灵已停用、删除或档案不可用".to_string());
        }
        let private = memory.for_template(id, session_only)?;
        let template = persona_only.unwrap_or_default();
        if private.space_id != space_id
            || private.revision != revision
            || private.session_only != session_only
            || (template && !matches!(edit, Edit::Persona { .. }))
        {
            return Err("私人空间或修订已变化，请刷新后重新确认".to_string());
        }
        let sessions = app.state::<Sessions>();
        sessions.invalidate(id);
        let mut updated = memory.edit(id, session_only, revision, edit)?;
        if template {
            updated.facts.clear();
        }
        profiles.publish_private_edit(pet_id, &updated)?;
        gate.pending
            .lock()
            .map_err(|_| "请刷新对话预览")?
            .remove(id);
        sessions.invalidate(id);
        Ok(updated)
    })
    .await
    .map_err(|_| "本机资料未保存")??;
    Ok(data)
}

fn now() -> Result<u64, Fault> {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|t| t.as_millis() as u64)
        .map_err(|_| Fault::Failed)
}

fn terms(text: &str) -> BTreeSet<String> {
    let mut result = BTreeSet::new();
    for word in text
        .split(|c: char| !c.is_alphanumeric())
        .filter(|w| !w.is_empty())
    {
        result.insert(word.to_lowercase());
        let chars: Vec<_> = word.chars().collect();
        for pair in chars.windows(2).filter(|p| p.iter().all(|c| !c.is_ascii())) {
            result.insert(pair.iter().collect());
        }
    }
    result
}

fn recall(data: &Snapshot, prompt: &str, time: u64) -> Vec<Fact> {
    if !data.enabled {
        return vec![];
    }
    let prompt = prompt.to_lowercase();
    let tokens = terms(&prompt);
    let mut ranked = Vec::new();
    for f in &data.facts {
        if f.expires_at.is_some_and(|t| t <= time) || f.text.chars().count() > 200 {
            continue;
        }
        let topic = f.topic.to_lowercase();
        let exact =
            prompt.contains(&topic) || f.tags.iter().any(|t| prompt.contains(&t.to_lowercase()));
        let score = terms(&format!("{} {} {}", topic, f.tags.join(" "), f.text))
            .intersection(&tokens)
            .count();
        if f.pinned || exact || score > 0 {
            ranked.push(((f.pinned, exact, score, f.updated_at), f));
        }
    }
    ranked.sort_by_key(|(rank, _)| std::cmp::Reverse(*rank));
    let mut seen = BTreeSet::new();
    ranked
        .into_iter()
        .map(|(_, f)| f)
        .filter(|f| seen.insert(f.topic.to_lowercase()))
        .take(3)
        .cloned()
        .collect()
}

struct Ticket {
    token: String,
    target: Target,
    prompt: String,
    facts: Vec<(String, u64)>,
    issued: u64,
}
#[derive(Default)]
pub(crate) struct Previews {
    pub(crate) summaries: super::sentiment::Approvals,
    pub(crate) photos: super::photo::Approvals,
    pending: Mutex<BTreeMap<String, Ticket>>,
    pub(crate) edits: Mutex<()>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Preview {
    pub(crate) preview_id: String,
    facts: Vec<Fact>,
    enabled: bool,
    persona_revision: u64,
    memory_revision: u64,
}

fn selected(facts: &[Fact]) -> Vec<(String, u64)> {
    facts.iter().map(|f| (f.id.clone(), f.updated_at)).collect()
}

fn check(data: &Snapshot, t: &Target) -> Result<(), Fault> {
    let d = t.direct.as_ref().ok_or(Fault::Invalid)?;
    if data.pet_id != t.pet_id
        || (data.persona_revision, data.memory_revision) != (d.persona_revision, d.memory_revision)
    {
        return Err(Fault::Stale);
    }
    Ok(())
}

impl Previews {
    pub(crate) fn discard(&self, id: PetId) {
        self.summaries.discard(id.as_str(), None);
        if let Ok(mut pending) = self.pending.lock() {
            pending.remove(id.as_str());
        }
    }

    pub(crate) fn issue(
        &self,
        data: &Snapshot,
        target: Target,
        prompt: String,
    ) -> Result<Preview, Fault> {
        check(data, &target)?;
        if prompt.trim().is_empty() || prompt.chars().count() > 8000 {
            return Err(Fault::Invalid);
        }
        let issued = now()?;
        let facts = recall(data, &prompt, issued);
        let token = keyring::random_id().map_err(|_| Fault::Failed)?;
        self.pending.lock().map_err(|_| Fault::Failed)?.insert(
            target.pet_id.clone(),
            Ticket {
                token: token.clone(),
                target,
                prompt,
                facts: selected(&facts),
                issued,
            },
        );
        Ok(Preview {
            preview_id: token,
            facts,
            enabled: data.enabled,
            persona_revision: data.persona_revision,
            memory_revision: data.memory_revision,
        })
    }

    pub(crate) fn context(
        &self,
        memory: &Memory,
        t: &Target,
        prompt: &str,
        token: Option<String>,
        omit: bool,
    ) -> Result<Context, Fault> {
        let _guard = self.edits.lock().map_err(|_| Fault::Failed)?;
        let data = memory
            .for_chat(&t.pet_id, !omit)
            .map_err(|_| Fault::Restricted)?;
        check(&data, t)?;
        let time = now()?;
        let facts = if omit {
            vec![]
        } else {
            recall(&data, prompt, time)
        };
        if !omit && (data.enabled || token.is_some()) {
            let mut pending = self.pending.lock().map_err(|_| Fault::Failed)?;
            let ticket = pending.get(&t.pet_id).ok_or(Fault::Stale)?;
            if Some(&ticket.token) != token.as_ref()
                || ticket.target != *t
                || ticket.prompt != prompt
                || ticket.facts != selected(&facts)
                || time.saturating_sub(ticket.issued) > 300_000
            {
                return Err(Fault::Stale);
            }
            pending.remove(&t.pet_id);
        }
        let persona = if data.persona == Default::default() {
            String::new()
        } else {
            format!(
                "本只精灵的人设（遵守应用约束）：{}",
                serde_json::to_string(&data.persona).map_err(|_| Fault::Invalid)?
            )
        };
        Ok(Context {
            persona,
            facts: facts.into_iter().map(|f| f.text).collect(),
            omit_history: omit,
        })
    }
}

#[tauri::command]
pub(crate) async fn preview_chat(
    window: WebviewWindow,
    target: Target,
    text: String,
) -> Result<Preview, Fault> {
    main_only(window.label()).map_err(|_| Fault::Restricted)?;
    run_preview_chat(window.app_handle().clone(), target, text).await
}

pub(crate) async fn run_preview_chat(
    app: tauri::AppHandle,
    target: Target,
    text: String,
) -> Result<Preview, Fault> {
    tauri::async_runtime::spawn_blocking(move || {
        let profiles = app.state::<Profiles>();
        let previews = app.state::<Previews>();
        let _guard = previews.edits.lock().map_err(|_| Fault::Failed)?;
        profiles.direct_service(&target)?;
        let data = app
            .state::<Memory>()
            .for_chat(&target.pet_id, true)
            .map_err(|_| Fault::Restricted)?;
        profiles.direct_service(&target)?;
        app.state::<Previews>().issue(&data, target, text)
    })
    .await
    .map_err(|_| Fault::Failed)?
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::{json, Value};
    fn edit(m: &Memory, p: &str, revision: u64, v: Value) -> Snapshot {
        m.edit(p, true, revision, serde_json::from_value(v).unwrap())
            .unwrap()
    }
    fn prepare(m: &Memory, p: &str, address: &str, drink: &str) -> (Snapshot, Target) {
        edit(
            m,
            p,
            0,
            json!({"type":"persona","persona":{"address":address}}),
        );
        edit(m, p, 1, json!({"type":"enabled","enabled":true}));
        let data = edit(
            m,
            p,
            2,
            json!({"type":"put","topic":"饮料","tags":["偏好"],"text":drink,"pinned":false,"source":"manual"}),
        );
        let t=serde_json::from_value(json!({"petId":p,"runtime":"codex","generation":1,"sessionId":"one",
            "direct":{"serviceId":"a","revision":1,"model":"test","personaRevision":1,"memoryRevision":2}})).unwrap();
        (data, t)
    }
    #[test]
    fn preview_is_per_pet_exact_single_use_and_invalidated_by_forgetting() {
        let dir = tempfile::tempdir().unwrap();
        let m = Memory::new(dir.path().into());
        let previews = Previews::default();
        let (a, ta) = prepare(&m, "codex", "队长", "喜欢无糖茶");
        let (b, tb) = prepare(&m, "antigravity", "老师", "喜欢热可可");
        let q = "我的饮料偏好呢？";
        let pa = previews.issue(&a, ta.clone(), q.into()).unwrap();
        let pb = previews.issue(&b, tb.clone(), q.into()).unwrap();
        assert!(previews
            .context(&m, &tb, q, Some(pa.preview_id.clone()), false)
            .is_err());
        assert!(previews
            .context(&m, &ta, "别的问题", Some(pa.preview_id.clone()), false)
            .is_err());
        assert!(previews.context(&m, &ta, q, None, false).is_err());
        let ca = previews
            .context(&m, &ta, q, Some(pa.preview_id.clone()), false)
            .unwrap();
        assert!(
            ca.persona.contains("队长")
                && !ca.persona.contains("老师")
                && ca.facts == ["喜欢无糖茶"]
        );
        assert!(previews
            .context(&m, &ta, q, Some(pa.preview_id), false)
            .is_err());
        let omitted = previews.context(&m, &ta, q, None, true).unwrap();
        assert!(omitted.facts.is_empty() && omitted.omit_history);
        let fresh = previews.issue(&a, ta.clone(), q.into()).unwrap();
        edit(&m, "codex", 3, json!({"type":"delete","id":a.facts[0].id}));
        assert!(previews
            .context(&m, &ta, q, Some(fresh.preview_id), false)
            .is_err());
        let cb = previews
            .context(&m, &tb, q, Some(pb.preview_id), false)
            .unwrap();
        assert!(
            cb.persona.contains("老师")
                && !cb.persona.contains("队长")
                && cb.facts == ["喜欢热可可"]
        );
    }
    #[test]
    fn relevance_expiry_deduplication_and_global_fact_budget() {
        let dir = tempfile::tempdir().unwrap();
        let m = Memory::new(dir.path().into());
        let (mut data, _) = prepare(&m, "codex", "队长", "喜欢无糖茶");
        assert!(recall(&data, "明天气温", 0).is_empty());
        assert_eq!(recall(&data, "无糖的", 0).len(), 1);
        let mut f = data.facts[0].clone();
        f.expires_at = Some(1);
        f.pinned = true;
        data.facts[0] = f.clone();
        assert!(recall(&data, "饮料", 1).is_empty());
        for i in 0..7 {
            f.expires_at = None;
            f.topic = format!("主题{}", i / 2);
            f.updated_at = i;
            f.text = "甲".repeat(200);
            data.facts.push(f.clone());
        }
        let items = recall(&data, "饮料", 5);
        assert_eq!(
            items.iter().map(|f| f.updated_at).collect::<Vec<_>>(),
            vec![6, 5, 3]
        );
        assert_eq!(
            items.iter().map(|f| f.text.chars().count()).sum::<usize>(),
            600
        );
        data.enabled = false;
        assert!(recall(&data, "饮料", 5).is_empty());
    }
}
