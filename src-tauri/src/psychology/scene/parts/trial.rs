//! A throwaway selector. Its tickets, contact history and selected effects
//! never enter a live opening. Only the presentation fields below may escape.
use super::{json, list, Scenes, Value};
use crate::psychology::scene::SceneIndex;

impl SceneIndex {
    pub fn preview_part(
        self,
        zone: &str,
        base: &str,
        accepts: &[String],
        gesture: &str,
        active: &[String],
        draw: impl FnMut() -> f64,
    ) -> Result<Value, String> {
        // sendPart in the pet window dispatches even a grip via the physical
        // head/body touch stage. A lift phase is a separate opportunity.
        let (kind, scene) = match base {
            "head" => ("pet.head", "head"),
            "body" => ("pet.interaction", "play"),
            _ => return Err("区域分类无效".into()),
        };
        let part = self.profile["interactions"]["zones"][zone]
            .as_str()
            .unwrap_or(base);
        let mut result = json!({"partId":part});
        let specific = base == "body" || matches!(gesture, "grip" | "release");
        let detail = json!({"member":0, "scene":scene, "stage":base, "specific":specific,
          "partId":part, "hotspot":zone, "gesture":gesture, "activeEmotions":active});
        let mut isolated = Scenes {
            index: self,
            ..Default::default()
        };
        isolated.validate_part(kind, scene, &detail)?;
        let permission = match gesture {
            "grip" | "release" => "grip",
            "prop" => "prop",
            _ => "touch",
        };
        if !accepts.iter().any(|a| a == permission) {
            result["reason"] = json!("此区域未接受该手势");
            return Ok(result);
        }
        if let Err(reason) = isolated.prepare(kind, 0, &detail, &mut Value::Null) {
            result["reason"] = json!(reason);
            return Ok(result);
        }
        let mut plan = json!({});
        isolated.scene(kind, 0, &detail, &mut plan, draw);
        let single = &plan["single"];
        let hit = &single["part"];
        if let Some(id) = hit["ruleId"].as_str() {
            result["ruleId"] = json!(id);
            let rule = list(&isolated.index.profile["interactions"]["rules"])
                .iter()
                .find(|r| r["id"] == id)
                .ok_or("部位规则已变化")?;
            result["matchedPart"] = rule["partId"].clone();
            if hit["blocked"] == true {
                result["reason"] = json!(match plan["reason"].as_str() {
                    Some("part-disabled") => "此手势已禁用",
                    Some("part-cooldown") => "此回应正在冷却",
                    _ => "指定的动作或台词不可用",
                });
                return Ok(result);
            }
            if let Some(emotion) = hit["emotion"].as_str() {
                result["emotion"] = json!(emotion);
            }
            if rule["lineId"].is_string() && single["line"].is_null() {
                result["reason"] = json!("指定台词未在本次回应中播放");
            } else if rule["action"].is_string() && single["textOnly"] == true {
                result["reason"] = json!("当前形象缺少对应动作，保留台词回应");
            }
        } else {
            result["reason"] = json!(if plan["chosen"].is_object() {
                "场景的专属动作优先"
            } else {
                "阶段或当前情绪不满足该手势的条件"
            });
        }
        if let Some(action) = plan["chosen"]["target"]["actionId"]
            .as_str()
            .or_else(|| hit["action"].as_str())
        {
            result["action"] = json!(action);
        } else if let Some(action) = single["action"]
            .as_str()
            .filter(|a| *a != "idle" && single["textOnly"] != true)
        {
            // A generic caption may carry a catalogue reference. Keep the
            // action ID, without exposing a source or prefixing it twice.
            result["action"] = match action.split_once('/') {
                Some((_, id)) => json!(id),
                None => json!(format!("core:{action}")),
            };
        }
        if let Some(text) = single["line"]["text"].as_str() {
            result["line"] = json!(text);
        }
        Ok(result)
    }
}
