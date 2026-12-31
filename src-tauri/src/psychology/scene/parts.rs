//! Semantic part selection is native and uses only the installed appearance
//! index. Gesture facts never carry a response, an emotion or an asset ID.
use super::{list, ms, variant, Scenes, Ticket};
use serde_json::{json, Value};

#[cfg(test)]
mod tests;
mod trial;

/// An opaque, single-use preference. It never enters a recipe or the IPC
/// reply. Only a successful first-frame receipt releases it to the host.
pub struct PartEffect {
    pub(crate) emotion: String,
}

fn key(rule: &Value) -> String {
    format!("part:{}", rule["id"].as_str().unwrap_or_default())
}

// Installed non-core references must name a binding on this exact pack.
// A standard ID only names a request. Its picture may not exist here.
fn pack_binding(rule: &Value) -> Option<&str> {
    rule["action"]
        .as_str()
        .filter(|id| !id.starts_with("core:"))
}

fn caption(value: &Value) -> Option<&str> {
    value.as_str().filter(|s| !s.trim().is_empty())
}

fn matches(rule: &Value, part: &str, detail: &Value) -> bool {
    rule["partId"] == part
        && rule["gesture"] == detail["gesture"]
        && (rule["stage"].is_null() || rule["stage"] == detail["stage"])
        && (rule["whenEmotion"].is_null()
            || list(&detail["activeEmotions"]).contains(&rule["whenEmotion"]))
}

fn rank(rule: &Value) -> (u64, u8) {
    let exact = u8::from(!rule["stage"].is_null()) + u8::from(!rule["whenEmotion"].is_null());
    (ms(&rule["priority"]), exact)
}

fn weight(rule: &Value) -> u64 {
    rule["weight"].as_u64().unwrap_or(1).clamp(1, 1000)
}

fn base(scene: &str) -> &'static str {
    if scene == "head" {
        "head"
    } else {
        "body"
    }
}

impl Scenes {
    pub(super) fn validate_part(
        &self,
        kind: &str,
        scene: &str,
        detail: &Value,
    ) -> Result<(), String> {
        const INVALID: &str = "触摸部位、手势或画面映射已变化";
        if detail["partId"].is_null() && detail["gesture"].is_null() {
            return Ok(());
        }
        let part = detail["partId"].as_str().ok_or(INVALID)?;
        let valid_scene = matches!(
            (kind, scene, detail["stage"].as_str()),
            (
                "pet.head" | "pet.interaction",
                "head",
                Some("head" | "clingy" | "soothed")
            ) | (
                "pet.interaction",
                "play",
                Some(
                    "body"
                        | "curious"
                        | "weary"
                        | "upset"
                        | "angry"
                        | "lift"
                        | "long"
                        | "swing"
                        | "shake"
                        | "release"
                )
            )
        );
        if !valid_scene
            || detail["scene"] != scene
            || !detail["member"].is_u64()
            || !matches!(
                detail["gesture"].as_str(),
                Some(
                    "tap"
                        | "double"
                        | "hold"
                        | "stroke"
                        | "tickle"
                        | "repeat"
                        | "grip"
                        | "release"
                        | "prop"
                )
            )
        {
            return Err(INVALID.into());
        }
        let mapped = detail["hotspot"]
            .as_str()
            .and_then(|zone| self.index.profile["interactions"]["zones"][zone].as_str());
        if mapped.unwrap_or(base(scene)) != part {
            return Err(INVALID.into());
        }
        Ok(())
    }

    fn rule_line(&self, scene: &str, detail: &Value, rule: &Value) -> Option<&Value> {
        let requested = rule["lineId"].as_str()?;
        self.index.profile["library"].as_str()?;
        let selected = self.index.field(scene, "lineIds").as_array();
        list(&self.index.lines).iter().find(|line| {
            line["id"] == requested
                && line["scene"] == scene
                && ms(&line["weight"]) > 0
                && selected.is_none_or(|ids| ids.contains(&line["id"]))
                && (line["stage"].is_null() || line["stage"] == detail["stage"])
                && (line["hotspot"].is_null() || line["hotspot"] == detail["hotspot"])
        })
    }

    fn part_target(&self, rule: &Value) -> Option<&Value> {
        let action = rule["actionId"]
            .as_str()
            .or_else(|| rule["action"].as_str())?;
        let source = rule["sourceId"]
            .as_str()
            .or_else(|| action.starts_with("core:").then_some("builtin"));
        let mut candidates = list(&self.index.targets)
            .iter()
            .filter(|t| t["actionId"] == action && source.is_none_or(|s| t["sourceId"] == s));
        let target = candidates.next()?;
        // An alternate core pose is no more evidence of this part response
        // than a generic idle still. Keep only the independent caption.
        if candidates.next().is_some()
            || (action.starts_with("core:") && !target["actual"].is_null())
        {
            return None;
        }
        Some(target)
    }

    fn blocked(&self, scene: &str, now: u64, detail: &Value, rule: &Value) -> Option<&'static str> {
        let id = key(rule);
        let cooldown = ms(&rule["cooldownMs"]);
        if cooldown > 0
            && (self
                .rules
                .get(&id)
                .is_some_and(|at| now.saturating_sub(*at) < cooldown)
                || self
                    .tickets
                    .values()
                    .any(|t| !t.playing && t.rule.as_ref() == Some(&id)))
        {
            return Some("part-cooldown");
        }
        let target = self.part_target(rule);
        if rule["unavailable"] == true
            || target
                .is_some_and(|target| !target["actual"].is_null() && rule["allowFallback"] != true)
        {
            return Some("part-unavailable");
        }
        let needs_caption = if rule["action"].is_null() {
            rule["emotion"].is_null()
        } else {
            target.is_none() && pack_binding(rule).is_none()
        };
        if needs_caption && caption(&rule["line"]).is_none() {
            let Some(line) = self
                .rule_line(scene, detail, rule)
                .filter(|line| caption(&line["text"]).is_some())
            else {
                return Some("part-unavailable");
            };
            if self
                .lines
                .get(line["id"].as_str()?)
                .is_some_and(|until| now < *until)
            {
                return Some("part-cooldown");
            }
        }
        None
    }

    fn nearest_rules(&self, scene: &str, detail: &Value) -> Vec<&Value> {
        let Some(mut part) = detail["partId"].as_str() else {
            return Vec::new();
        };
        let index = &self.index.profile["interactions"];
        let rules = list(&index["rules"]);
        if rules.is_empty() {
            return Vec::new();
        }
        // At most 64 custom parts plus the built-in ancestry. A matching
        // disabled, unavailable or cooling child never falls through to a parent.
        for _ in 0..68 {
            let tier: Vec<_> = rules.iter().filter(|r| matches(r, part, detail)).collect();
            if !tier.is_empty() {
                return tier;
            }
            if matches!(part, "head" | "body") {
                break;
            }
            part = index["parents"][part].as_str().unwrap_or(base(scene));
        }
        Vec::new()
    }

    pub(super) fn part_disabled(&self, scene: &str, detail: &Value) -> bool {
        self.nearest_rules(scene, detail)
            .iter()
            .any(|row| row["disabled"] == true)
    }

    fn part_choice(
        &self,
        scene: &str,
        now: u64,
        detail: &Value,
        draw: impl FnOnce() -> f64,
    ) -> Option<(&Value, Option<&'static str>)> {
        let mut tier = Vec::new();
        let mut best = (0, 0);
        let mut skipped = None;
        for row in self.nearest_rules(scene, detail) {
            if row["disabled"] == true {
                return Some((row, Some("part-disabled")));
            }
            if let Some(reason) = self.blocked(scene, now, detail, row) {
                skipped.get_or_insert((row, Some(reason)));
                continue;
            }
            let priority = rank(row);
            if priority > best {
                best = priority;
                tier.clear();
            }
            if priority == best {
                tier.push(row)
            }
        }
        if tier.is_empty() {
            return skipped;
        }
        let total: u64 = tier.iter().map(|row| weight(row)).sum();
        let mut point = draw() * total as f64;
        tier.into_iter()
            .find(|row| {
                point -= weight(row) as f64;
                point < 0.
            })
            .map(|row| (row, None))
    }

    pub(super) fn part_scene(
        &mut self,
        scene: &str,
        now: u64,
        detail: &Value,
        plan: &mut Value,
        draw: impl FnOnce() -> f64,
    ) -> bool {
        let Some((rule, blocked)) = self.part_choice(scene, now, detail, draw) else {
            return false;
        };
        let member = ms(&detail["member"]);
        let mut part =
            json!({"ruleId":rule["id"], "partId":detail["partId"], "gesture":detail["gesture"]});
        if let Some(reason) = blocked {
            part["blocked"] = json!(true);
            plan["reason"] = json!(reason);
            plan["single"] = json!({"member":member,"part":part});
            return true;
        }
        let effect = rule["emotion"].as_str().map(|emotion| {
            part["emotion"] = json!(emotion);
            PartEffect {
                emotion: emotion.to_owned(),
            }
        });
        let target = self.part_target(rule);
        if let Some(target) = target {
            let actual = if target["actual"].is_null() {
                target
            } else {
                &target["actual"]
            };
            let mut v = variant(target);
            v["allowFallback"] = json!(rule["allowFallback"] == true);
            plan["chosen"] = json!({"intentId":key(rule),"variant":v,
                "target":{"actionId":actual["actionId"],"sourceId":actual["sourceId"]}});
        } else if let Some(action) = pack_binding(rule) {
            // Already validated against this exact installed pack. Never
            // synthesize a catalog source from an arbitrary binding string.
            part["action"] = json!(action);
        }
        let mut single = json!({"member":member,"action":"idle"});
        let mut line_usage = None;
        if !target.is_some_and(|t| t["scripted"] == true) {
            if let Some(text) = caption(&rule["line"]) {
                part["inline"] = json!(true);
                single["line"] = json!({"id":format!("part-{}",rule["id"].as_str().unwrap_or_default()),
                    "scene":scene,"text":text,"voice":"tts","priority":0,"weight":1,"cooldown":0});
            } else if let Some(line) = self.rule_line(scene, detail, rule) {
                if let Some(id) = line["id"]
                    .as_str()
                    .filter(|id| self.lines.get(*id).is_none_or(|end| now >= *end))
                {
                    single["line"] = line.clone();
                    single["libraryId"] = self.index.profile["library"].clone();
                    line_usage = Some((id.to_owned(), ms(&line["cooldown"]) * 1000));
                }
            }
        }
        if target.is_none() && part["action"].is_null() {
            if single["line"].is_null() {
                single["action"] = json!("touched");
            } else {
                single["textOnly"] = json!(true);
            }
        }
        single["part"] = part;
        plan["single"] = single;
        let ticket = Ticket {
            scene: scene.to_owned(),
            member,
            line: line_usage,
            rule: Some(key(rule)),
            part_effect: effect,
            expires: now + 3_000,
            native: true,
            playing: false,
        };
        self.propose(now, plan, ticket);
        true
    }

    pub fn take_part_effect(&mut self, decision_id: &str) -> Option<PartEffect> {
        self.tickets
            .get_mut(decision_id)
            .filter(|ticket| ticket.playing)?
            .part_effect
            .take()
    }
}
