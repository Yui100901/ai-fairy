//! Immutable, release-scoped playback. The solo binary never opens the
//! house, a workspace catalog, a profile store, or a psychology database.
use super::{
    owner,
    session::{Copies, Mode},
    Content, Host, Role, DENIED,
};
use ai_fairy::psychology::scene::{SceneIndex, Scenes};
use serde::Deserialize;
use serde_json::{json, Value};
use std::{collections::BTreeMap, sync::Mutex, time::Instant};
use tauri::{Manager, WebviewWindow};

pub(super) struct Player {
    start: Instant,
    catalog: u64,
    state: Mutex<State>,
}
struct State {
    scenes: Scenes,
    seen: BTreeMap<String, u64>,
    copies: Copies,
    revision: u64,
}

impl Player {
    pub(super) fn new(content: &Content, seconds: u16) -> Self {
        let snapshot = json!(content.summary);
        let catalog = &snapshot["catalog"];
        let revision = catalog["revision"].as_u64().unwrap_or_default();
        let library = &snapshot["libraryId"];
        let mut scenes = Scenes::default();
        let lines = library
            .as_str()
            .and_then(|id| content.book(id).ok())
            .map(|mut b| b["lines"].take())
            .unwrap_or_default();
        let targets = approved(catalog);
        let index = SceneIndex {
            visual: 1,
            revision,
            profile: json!({"look":"release","local":snapshot["behavior"],
            "library":library,"seconds":seconds,"alone":true}),
            lines,
            targets: Value::Array(targets),
            rules: catalog["candidates"].clone(),
            ..Default::default()
        };
        scenes.install(index, &Value::Null, 0);
        Self {
            start: Instant::now(),
            catalog: revision,
            state: Mutex::new(State {
                scenes,
                seen: BTreeMap::new(),
                copies: Copies::default(),
                revision: 1,
            }),
        }
    }
}

#[derive(Deserialize)]
#[serde(
    tag = "op",
    rename_all = "camelCase",
    rename_all_fields = "camelCase",
    deny_unknown_fields
)]
pub(super) enum SceneRequest {
    View,
    Fact {
        revision: u64,
        kind: String,
        event_id: String,
        detail: Detail,
    },
    Receipt {
        revision: u64,
        decision_id: String,
        stage: String,
    },
}
#[derive(Deserialize, serde::Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct Detail {
    scene: String,
    member: u8,
    awake: Option<String>,
    stage: Option<String>,
    mapped: Option<bool>,
    hotspot: Option<String>,
    specific: Option<bool>,
}

#[tauri::command]
pub(super) fn solo_scene(window: WebviewWindow, request: SceneRequest) -> Result<Value, String> {
    owner(&window)?.require(Role::Pet)?;
    let host = window.state::<Host>();
    let session = host.session();
    let player = window.state::<Player>();
    let mut state = player.state.lock().map_err(|_| DENIED)?;
    let now = player.start.elapsed().as_millis() as u64;
    state.handle(
        request,
        session.copies,
        session.shown && !session.prefs().muted,
        player.catalog,
        now,
    )
}

// Program::install has verified the release, including every required media
// slot. Never accept candidate lists, book contents or weights from a window.
fn approved(catalog: &Value) -> Vec<Value> {
    catalog["items"]
        .as_array()
        .into_iter()
        .flatten()
        .filter(|i| {
            i["slots"] == 1
                && i["reason"].is_null()
                && i["entries"]
                    .as_array()
                    .is_some_and(|e| e.iter().any(|key| key == "rule"))
        })
        .map(|item| {
            let scripted = item["composite"]["segments"]
                .as_array()
                .into_iter()
                .flatten()
                .any(|segment| {
                    segment["steps"]
                        .as_array()
                        .into_iter()
                        .flatten()
                        .any(|s| s["kind"] == "dialogue")
                });
            json!({"sourceId":item["sourceId"],"actionId":item["actionId"],"scripted":scripted})
        })
        .collect()
}

impl State {
    fn handle(
        &mut self,
        request: SceneRequest,
        copies: Copies,
        available: bool,
        catalog: u64,
        now: u64,
    ) -> Result<Value, String> {
        if self.copies != copies {
            self.copies = copies;
            self.revision += 1;
        }
        let mode = match copies.mode {
            Mode::Free => "free",
            Mode::Sync => "sync",
        };
        let idle = self.scenes.group(mode, copies.extra, now);
        match request {
            SceneRequest::View => {
                Ok(json!({"revision":self.revision,"catalogRevision":catalog,"idleMs":idle}))
            }
            SceneRequest::Receipt {
                revision,
                decision_id,
                stage,
            } => {
                if revision != self.revision || (stage != "cancelled" && !available) {
                    return Err(DENIED.into());
                }
                Ok(json!(self.scenes.receipt(&decision_id, &stage, now)))
            }
            SceneRequest::Fact {
                kind,
                event_id,
                detail,
                revision,
            } => {
                self.seen.retain(|_, until| *until > now);
                if !available
                    || revision != self.revision
                    || detail.member > copies.extra
                    || !matches!(
                        kind.as_str(),
                        "pet.idle"
                            | "pet.summon"
                            | "pet.head"
                            | "pet.play"
                            | "pet.land"
                            | "pet.interaction"
                    )
                    || event_id.is_empty()
                    || event_id.len() > 80
                    || kind.len() > 32
                    || detail.scene.len() > 10
                    || detail.awake.as_ref().is_some_and(|s| s.len() > 65)
                    || detail.stage.as_ref().is_some_and(|s| s.len() > 32)
                    || detail.hotspot.as_ref().is_some_and(|s| s.len() > 96)
                    || self.seen.len() >= 1024
                    || self.seen.contains_key(&event_id)
                {
                    return Err(DENIED.into());
                }
                self.seen.insert(event_id, now + 60_000);
                let detail = json!(detail);
                let mut plan = json!({"kind":kind,"reason":"quiet","version":0,"revision":revision,"catalogRevision":catalog});
                if self
                    .scenes
                    .prepare(&kind, now, &detail, &mut Value::Null)
                    .is_ok()
                {
                    self.scenes.scene(&kind, now, &detail, &mut plan, || {
                        ((getrandom::u64().unwrap_or(7) >> 11) as f64) / 9_007_199_254_740_992.
                    });
                }
                Ok(plan)
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn player() -> State {
        let catalog = json!({"items":[
            {"sourceId":"cafe","actionId":"tea:pause","slots":1,"entries":["rule"]},
            {"sourceId":"cafe","actionId":"tea:pair","slots":2,"entries":["rule"]},
            {"sourceId":"cafe","actionId":"tea:demo","slots":1,"entries":["demo"]},
            {"sourceId":"cafe","actionId":"tea:hidden","slots":1,"entries":["rule"],"reason":"hidden"}
        ]});
        let targets = approved(&catalog);
        assert_eq!(targets.len(), 1);
        let mut scenes = Scenes::default();
        scenes.install(SceneIndex{
            visual:1,revision:7,targets:Value::Array(targets),
            profile:json!({"alone":true,"seconds":90,"library":"test"}),
            lines:json!([{"scene":"idle","id":"hello","priority":1,"weight":1,"text":"休息一下","cooldown":180}]),
            rules:json!([{"event":"pet.idle","actionId":"tea:pause","sourceId":"cafe","ruleId":"pause","enabled":true,"weight":1,"afterMs":90000}]),
            ..Default::default()
        },&Value::Null,0);
        State {
            scenes,
            seen: BTreeMap::new(),
            copies: Copies::default(),
            revision: 1,
        }
    }
    fn fact(id: &str) -> SceneRequest {
        serde_json::from_value(
            json!({"op":"fact","kind":"pet.idle","eventId":id,"revision":1,
            "detail":{"scene":"idle","member":0}}),
        )
        .unwrap()
    }
    fn acknowledge(plan: &Value, stage: &str) -> SceneRequest {
        SceneRequest::Receipt {
            revision: 1,
            decision_id: plan["decisionId"].as_str().unwrap().into(),
            stage: stage.into(),
        }
    }
    #[test]
    fn one_original_clock_and_actual_playback_control_line_cooldown() {
        let mut state = player();
        let mut run = |request, at| {
            state
                .handle(request, Copies::default(), true, 7, at)
                .unwrap()
        };
        assert_eq!(run(SceneRequest::View, 50_000)["idleMs"], 90000);
        assert_eq!(run(fact("early"), 89_999)["reason"], "quiet");
        let first = run(fact("first"), 90_000);
        assert_eq!(first["chosen"]["target"]["actionId"], "tea:pause");
        assert_eq!(first["single"]["line"]["id"], "hello");
        assert_eq!(run(acknowledge(&first, "cancelled"), 90_005), true);
        let second = run(fact("second"), 180_000);
        assert_eq!(second["single"]["line"]["id"], "hello");
        assert_eq!(run(acknowledge(&second, "playing"), 180_005), true);
        assert_eq!(run(acknowledge(&second, "playing"), 180_006), false);
        assert_eq!(run(acknowledge(&second, "completed"), 181_000), true);
        assert_eq!(run(fact("third"), 270_999)["reason"], "quiet");
        assert!(run(fact("fourth"), 271_000)["single"]["line"].is_null());
    }
    #[test]
    fn stale_copy_and_untrusted_window_data_cannot_supply_choices() {
        let mut s = player();
        let original = Copies::default();
        assert!(s
            .handle(fact("hidden"), original, false, 7, 90_000)
            .is_err());
        let first = s.handle(fact("first"), original, true, 7, 90_000).unwrap();
        assert!(s.handle(fact("first"), original, true, 7, 90_001).is_err());
        let updated = Copies {
            mode: Mode::Free,
            extra: 1,
        };
        assert!(s
            .handle(acknowledge(&first, "playing"), updated, true, 7, 90_005)
            .is_err());
        assert!(s.handle(fact("other"), updated, true, 7, 90_006).is_err());
        assert_eq!(
            s.handle(SceneRequest::View, updated, true, 7, 90_007)
                .unwrap()["revision"],
            2
        );
        let forged = json!({"op":"fact","kind":"pet.head","eventId":"1","revision":2,
            "detail":{"scene":"head","member":0,"actionId":"tea:pause","weight":10}});
        assert!(serde_json::from_value::<SceneRequest>(forged).is_err());
    }
}
