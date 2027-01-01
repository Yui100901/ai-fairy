//! The house and the standalone player share this single-actor selector.
//! Input tables are built from trusted manifests, never from an event body.
mod parts;
pub use parts::PartEffect;
use serde_json::{json, Value};
use std::{collections::BTreeMap, sync::LazyLock};

// The appearance controller and the native fallback share a single list.
// Only non-interactive toy shortcuts enter the automatic pool.
static TOYS: LazyLock<Vec<Value>> = LazyLock::new(|| {
    serde_json::from_str::<Vec<Value>>(include_str!("../../../src/pet/shortcuts.json"))
        .expect("bundled shortcuts")
        .into_iter()
        .filter(|item| item["toy"] == true && item["slots"] == 1)
        .collect()
});

#[derive(Default)]
pub struct SceneIndex {
    pub visual: u64,
    pub revision: u64,
    pub profile: Value,
    pub preset: Value,
    pub lines: Value,
    pub rules: Value,
    pub targets: Value,
}

fn list(v: &Value) -> &[Value] {
    v.as_array().map(Vec::as_slice).unwrap_or_default()
}
fn ms(v: &Value) -> u64 {
    v.as_u64().unwrap_or_default()
}
fn id(row: &Value) -> String {
    format!(
        "rule:{}:{}",
        row["sourceId"].as_str().unwrap_or(""),
        row["ruleId"].as_str().unwrap_or("")
    )
}

fn delay(base: u64, rate: f64) -> u64 {
    if base == 0 || rate <= 0. {
        return 0;
    }
    ((base as f64 / rate.clamp(0.5, 2.)).round() as u64).clamp(10_000, 3_600_000)
}

impl SceneIndex {
    fn field(&self, scene: &str, key: &str) -> &Value {
        let local = &self.profile["local"]["events"][scene][key];
        if local.is_null() {
            &self.preset["events"][scene][key]
        } else {
            local
        }
    }
    fn enabled(&self, scene: &str) -> bool {
        self.field(scene, "enabled") != false
    }
    fn interval(&self, module: &Value, rate: f64) -> u64 {
        let base = [
            &self.profile["local"]["idleSeconds"],
            &self.preset["idleSeconds"],
            &self.profile["seconds"],
        ]
        .into_iter()
        .find_map(Value::as_u64)
        .unwrap_or(90)
            * 1000;
        if base == 0 || !self.enabled("idle") {
            return 0;
        }
        let published = list(&self.rules)
            .iter()
            .filter(|r| r["event"] == "pet.idle" && r["enabled"] == true)
            .map(|r| match ms(&r["afterMs"]) {
                0 => base,
                other => other,
            })
            .min();
        let active = !list(&self.profile["group"]["copies"]).is_empty()
            || !self.field("idle", "action").is_null()
            || list(&self.lines)
                .iter()
                .any(|l| l["scene"] == "idle" && l["stage"].is_null())
            || list(&module["intents"])
                .iter()
                .any(|i| i["on"] == "pet.idle");
        delay(published.unwrap_or(if active { base } else { 0 }), rate)
    }
    fn target(&self, variant: &Value) -> Option<&Value> {
        list(&self.targets).iter().find(|item| {
            item["sourceId"] == variant["sourceId"] && item["actionId"] == variant["actionId"]
        })
    }
}

#[derive(Default)]
pub struct Scenes {
    index: SceneIndex,
    next: u64,
    interval: u64,
    rate: f64,
    since: u64,
    member: u64,
    serial: u64,
    previous: BTreeMap<String, String>,
    lines: BTreeMap<String, u64>,
    scenes: BTreeMap<String, u64>,
    rules: BTreeMap<String, u64>,
    tickets: BTreeMap<String, Ticket>,
    eligible: Vec<Value>,
    hotspots: BTreeMap<(u64, String), Contact>,
}

struct Contact {
    until: u64,
    awaiting_release: Option<&'static str>,
}

struct Ticket {
    scene: String,
    member: u64,
    line: Option<(String, u64)>,
    rule: Option<String>,
    part_effect: Option<PartEffect>,
    expires: u64,
    native: bool,
    playing: bool,
}

fn choose<'a>(rows: &[&'a Value], draw: impl FnOnce() -> f64) -> Option<&'a Value> {
    let total: u64 = rows.iter().map(|r| ms(&r["weight"])).sum();
    if total == 0 {
        return None;
    }
    let mut point = draw() * total as f64;
    for row in rows {
        point -= ms(&row["weight"]) as f64;
        if point < 0. {
            return Some(row);
        }
    }
    None
}

impl Scenes {
    pub fn install(&mut self, index: SceneIndex, effective: &Value, now: u64) -> u64 {
        let rate = effective["settings"]["idleRate"]["value"]
            .as_f64()
            .unwrap_or(1.);
        let interval = index.interval(&effective["module"], rate);
        let changed_parts = self.index.profile["interactions"] != index.profile["interactions"];
        if self.index.profile["look"] != index.profile["look"]
            || self.index.profile["library"] != index.profile["library"]
        {
            self.lines.clear();
            self.previous.clear();
            self.scenes.clear();
            self.rules.clear();
        } else if changed_parts {
            self.rules.retain(|id, _| !id.starts_with("part:"));
        }
        if self.index.visual != index.visual
            || changed_parts
            || self.index.revision != index.revision
            || self.interval != interval
            || self.index.profile.is_null()
        {
            self.tickets.clear();
            self.hotspots.clear();
            self.next = now + interval;
            self.since = now;
        }
        self.rate = rate;
        self.interval = interval;
        self.index = index;
        interval
    }

    /// A standalone release can resize its group without reinstalling
    /// content. Preserve the original clock and cooldowns across reopens.
    pub fn group(&mut self, mode: &str, extra: u8, now: u64) -> u64 {
        let group = json!({"mode":mode,"copies":vec![1;extra as usize]});
        if self.index.profile["group"] != group {
            self.index.profile["group"] = group;
            self.tickets.clear();
            let interval = self.index.interval(&Value::Null, self.rate);
            if self.interval != interval {
                self.interval = interval;
                self.next = now + interval;
                self.since = now;
            }
        }
        self.interval
    }

    fn pool(&self, kind: &str, now: u64, alone: bool) -> Option<Vec<Value>> {
        let mut rules = Vec::new();
        for rule in list(&self.index.rules)
            .iter()
            .filter(|row| row["enabled"] == true && row["event"] == kind)
        {
            let mut row = rule.clone();
            let target = self.index.target(rule);
            let actual = target
                .filter(|t| !t["actual"].is_null())
                .map(|t| &t["actual"]);
            row["unavailable"] =
                json!(target.is_none() || actual.is_some() && rule["allowFallback"] != true);
            row["action"] = json!(format!(
                "{}/{}",
                rule["sourceId"],
                actual.unwrap_or(rule)["actionId"]
            ));
            row["sinceLast"] = json!(self
                .rules
                .get(&id(rule))
                .map_or(u64::MAX, |n| now.saturating_sub(*n)));
            if kind == "pet.idle" {
                row["afterMs"] = json!(delay(ms(&row["afterMs"]), self.rate));
            }
            rules.push(row);
        }
        if rules.is_empty() {
            return None;
        }
        let ranked = rule_pool(
            &rules,
            &json!({"event":kind,"elapsed":now.saturating_sub(self.since),
            "alone":alone,"busy":false,"near":false,"familiar":false}),
        );
        Some(
            list(&ranked)
                .iter()
                .filter(|r| r["reason"] == "")
                .filter_map(|r| rules.get(r["order"].as_u64()? as usize).cloned())
                .collect(),
        )
    }

    /// Returns true when this event belongs to the one shared intent draw.
    /// A configured but unavailable rule never falls back to a second pool.
    pub fn prepare(
        &mut self,
        kind: &str,
        now: u64,
        detail: &Value,
        module: &mut Value,
    ) -> Result<bool, String> {
        let scene = scene_name(kind, detail)?;
        self.validate_part(kind, scene, detail)?;
        if !self.index.enabled(scene) || self.scenes.get(scene).is_some_and(|until| now < *until) {
            return Err("场景已关闭或正在冷却".into());
        }
        let group = &self.index.profile["group"];
        let count = list(&group["copies"]).len() + 1;
        if ms(&detail["member"]) >= count as u64 {
            return Err("分身已失效".into());
        }
        // A renderer may only remove occupied members from the current
        // group. It cannot grow the group or advance the shared cursor.
        if let Some(awake) = detail["awake"].as_str() {
            if kind != "pet.idle"
                || group["mode"] != "free"
                || awake.len() != count
                || !awake.contains('1')
                || !awake.bytes().all(|b| matches!(b, b'0' | b'1'))
            {
                return Err("分身占用状态已失效".into());
            }
        }
        if let Some(key) = detail["hotspot"]
            .as_str()
            .filter(|_| matches!(detail["stage"].as_str(), Some("body" | "head")))
        {
            // A shared host clock, but distinct physical contacts. Alternating
            // members or spots cannot re-arm an earlier contact prematurely.
            self.hotspots.retain(|_, contact| contact.until > now);
            let contact = (ms(&detail["member"]), key.to_owned());
            // validate_part checked the installed zone's part. A changed
            // mapping clears contacts on install. Never pair a base fallback.
            let stage = match (kind, scene, detail["stage"].as_str()) {
                ("pet.head", "head", Some("head")) => Some("head"),
                ("pet.interaction", "play", Some("body")) => Some("body"),
                _ => None,
            }
            .filter(|_| {
                detail["specific"] == true
                    && detail["mapped"] != true
                    && self.index.profile["interactions"]["zones"][key].is_string()
            });
            if let Some(previous) = self.hotspots.get(&contact) {
                if detail["gesture"] != "release"
                    || stage.is_none()
                    || previous.awaiting_release != stage
                {
                    return Err("部位重复触摸".into());
                }
            } else if self.hotspots.len() >= 32 {
                return Err("短时间内触摸部位过多".into());
            }
            // The confirmed drag may end before its first frame. Pair once
            // on admission, without committing any presentation cooldown.
            let result = self.prepare_draw(kind, scene, now, detail, module);
            let awaiting_release = if result.is_ok() && detail["gesture"] == "grip" {
                stage
            } else {
                None
            };
            self.hotspots.insert(
                contact,
                Contact {
                    until: now.saturating_add(650),
                    awaiting_release,
                },
            );
            return result;
        }
        self.prepare_draw(kind, scene, now, detail, module)
    }

    fn prepare_draw(
        &mut self,
        kind: &str,
        scene: &str,
        now: u64,
        detail: &Value,
        module: &mut Value,
    ) -> Result<bool, String> {
        self.eligible.clear();
        self.tickets.retain(|_, p| p.expires > now);
        if self.tickets.len() >= 32 {
            return Err("待确认的表现过多".into());
        }
        if kind == "pet.idle" {
            if self.interval == 0 || now < self.next {
                return Err("空闲机会未到".into());
            }
            self.next = now + self.interval;
        } else {
            self.next = now + self.interval;
        }
        if kind == "pet.interaction"
            || detail["mapped"] == true
            || self.part_disabled(scene, detail)
        {
            return Ok(false);
        }
        let active = !module.is_null();
        let Some(rows) = self.pool(kind, now, self.index.profile["alone"] == true) else {
            return Ok(active && list(&module["intents"]).iter().any(|r| r["on"] == kind));
        };
        if rows.is_empty() {
            return Err("没有符合条件的规则".into());
        }
        self.eligible = rows;
        if !active {
            return Ok(false);
        }
        let mut intents = Vec::new();
        let mut expressions = Vec::new();
        let mut dependencies = Vec::new();
        for row in &self.eligible {
            let key = id(row);
            intents.push(
                json!({"id":key,"expression":key,"on":kind,"weight":row["weight"],
                "priority":row["priority"],"cooldownMs":row["cooldownMs"]}),
            );
            expressions.push(json!({"id":key,"variants":[variant(row)]}));
            let major = self
                .index
                .target(row)
                .and_then(|t| t["major"].as_u64())
                .unwrap_or(1);
            let found = dependencies
                .iter_mut()
                .find(|d: &&mut Value| d["sourceId"] == row["sourceId"]);
            if let Some(source) = found {
                source["actions"]
                    .as_array_mut()
                    .unwrap()
                    .push(row["actionId"].clone());
            } else {
                dependencies.push(
                    json!({"sourceId":row["sourceId"],"major":major,"actions":[row["actionId"]]}),
                );
            }
        }
        module["intents"] = Value::Array(intents);
        module["expressions"] = Value::Array(expressions);
        module["dependencies"] = Value::Array(dependencies);
        Ok(true)
    }

    fn pick_line(
        &self,
        scene: &str,
        now: u64,
        detail: &Value,
        tag: Option<&str>,
        draw: impl FnOnce() -> f64,
    ) -> Option<&Value> {
        let selected = self.index.field(scene, "lineIds").as_array();
        let mut best = None;
        let mut tier = Vec::new();
        for line in list(&self.index.lines) {
            let key = line["id"].as_str()?;
            let stage = !line["stage"].is_null();
            let hotspot = !line["hotspot"].is_null();
            if line["scene"] != scene
                || tag.is_some_and(|t| t != key)
                || self.lines.get(key).is_some_and(|n| now < *n)
                || selected.is_some_and(|ids| !ids.contains(&line["id"]))
                || stage && detail["stage"] != line["stage"]
                || hotspot && detail["hotspot"] != line["hotspot"]
                || detail["specific"] == true && !stage && !hotspot
                || ms(&line["weight"]) == 0
            {
                continue;
            }
            let rank = (u8::from(stage) + u8::from(hotspot), ms(&line["priority"]));
            if best.is_none_or(|current| current < rank) {
                best = Some(rank);
                tier.clear();
            }
            if best == Some(rank) {
                tier.push(line);
            }
        }
        if tier.len() > 1 {
            tier.retain(|l| !self.previous.get(scene).is_some_and(|id| l["id"] == *id));
        }
        choose(&tier, draw)
    }

    pub fn scene(
        &mut self,
        kind: &str,
        now: u64,
        detail: &Value,
        plan: &mut Value,
        mut draw: impl FnMut() -> f64,
    ) {
        let Ok(scene) = scene_name(kind, detail) else {
            return;
        };
        let native = plan["chosen"].is_null();
        // Never perform a second draw alongside a selected psychology intent
        // or a dedicated story/action rule.
        if native
            && self.eligible.is_empty()
            && self.part_scene(scene, now, detail, plan, &mut draw)
        {
            return;
        }
        if native && !self.eligible.is_empty() {
            let choices = self.eligible.iter().collect::<Vec<_>>();
            let Some(row) = choose(&choices, &mut draw) else {
                return;
            };
            let target = self.index.target(row).unwrap();
            let actual = if target["actual"].is_null() {
                target
            } else {
                &target["actual"]
            };
            plan["chosen"] = json!({"intentId":id(row),"variant":variant(row),
                "target":{"actionId":actual["actionId"],"sourceId":actual["sourceId"]}});
        }
        let scripted = self
            .index
            .target(&plan["chosen"]["variant"])
            .is_some_and(|t| t["scripted"] == true);
        let tag = plan["voice"]["lineTag"]
            .as_str()
            .or_else(|| plan["chosen"]["variant"]["lineTag"].as_str());
        let line = if scripted {
            None
        } else {
            self.pick_line(scene, now, detail, tag, &mut draw)
        };
        let explicit = self
            .index
            .field(scene, "action")
            .as_str()
            .or_else(|| line.and_then(|l| l["action"].as_str()));
        let specific = detail["specific"] == true || kind == "pet.interaction";
        let group_toy =
            if line.is_none() && plan["chosen"].is_null() && (specific || explicit.is_none()) {
                if specific
                    || kind != "pet.idle"
                    || list(&self.index.profile["group"]["copies"]).is_empty()
                {
                    return;
                }
                TOYS.get((draw() * TOYS.len() as f64) as usize)
            } else {
                None
            };
        // A generic head caption can outlive the hit animation. Restore
        // hittable idle frames without masking a configured action or intent.
        let caption_only = scene == "head"
            && detail["stage"] == "head"
            && detail["hotspot"].is_string()
            && explicit.is_none()
            && plan["chosen"].is_null();
        let action = if let Some(toy) = group_toy {
            toy["action"].as_str().unwrap().trim_start_matches("core:")
        } else if specific || detail["mapped"] == true || caption_only {
            "idle"
        } else {
            explicit.unwrap_or(match scene {
                "summon" | "land" => "happy",
                "head" => "touched",
                "play" => "playing",
                _ => "idle",
            })
        };
        let member = if kind == "pet.idle" && self.index.profile["group"]["mode"] == "free" {
            let count = 1 + list(&self.index.profile["group"]["copies"]).len() as u64;
            let awake = detail["awake"].as_str();
            let Some(member) = (0..count)
                .map(|offset| (self.member + offset) % count)
                .find(|&i| awake.is_none_or(|mask| mask.as_bytes().get(i as usize) == Some(&b'1')))
            else {
                return;
            };
            member
        } else {
            ms(&detail["member"])
        };
        let mut single = json!({"action":action,"member":member});
        if caption_only {
            single["textOnly"] = json!(true);
        }
        if let Some(toy) = group_toy {
            single["shortcut"] = json!({"id":toy["id"].as_str().unwrap().trim_start_matches("shortcut:"),
                "durationMs":toy["durationMs"]});
        }
        if let Some(l) = line {
            single["line"] = l.clone();
            single["libraryId"] = self.index.profile["library"].clone();
            // A summon without an authored action still selects the default
            // pose. Only its own caption and an exact drawing can stand in
            // for motion. A recording can be selected by the saved per-pet
            // override even when the line has a different default voice.
            if kind == "pet.summon"
                && explicit.is_none()
                && plan["chosen"].is_null()
                && !specific
                && detail["mapped"] != true
                && list(&self.index.profile["group"]["copies"]).is_empty()
                && self.index.field(scene, "lineIds").is_null()
                && tag.is_none()
                && l["audio"].as_str().is_some_and(|token| !token.is_empty())
            {
                single["stillCaption"] = json!(true);
            }
        }
        let selected = line.map(|l| {
            (
                l["id"].as_str().unwrap().to_string(),
                ms(&l["cooldown"]) * 1000,
            )
        });
        plan["single"] = single;
        let ticket = Ticket {
            scene: scene.into(),
            member,
            line: selected,
            rule: plan["chosen"]["intentId"]
                .as_str()
                .filter(|s| s.starts_with("rule:"))
                .map(String::from),
            part_effect: None,
            expires: now + 3_000,
            playing: false,
            native,
        };
        self.propose(now, plan, ticket);
    }

    fn propose(&mut self, now: u64, plan: &mut Value, ticket: Ticket) {
        if ticket.native {
            self.serial += 1;
            plan["decisionId"] = json!(format!(
                "scene-{}-{}-{}",
                self.index.visual, now, self.serial
            ));
            plan["reason"] = json!("selected");
        }
        let Some(key) = plan["decisionId"].as_str() else {
            return;
        };
        self.tickets.insert(key.into(), ticket);
    }

    pub fn receipt(&mut self, key: &str, stage: &str, now: u64) -> bool {
        let Some(t) = self.tickets.get_mut(key) else {
            return false;
        };
        if t.expires <= now {
            return false;
        }
        let native = t.native;
        match stage {
            "playing" if !t.playing => {
                t.playing = true;
                t.expires = now + 63_000;
                self.since = now;
                if t.scene == "idle" {
                    self.member = t.member + 1;
                }
                let cooldown = ms(self.index.field(&t.scene, "cooldown")) * 1000;
                self.scenes.insert(t.scene.clone(), now + cooldown);
                if let Some((key, ms)) = &t.line {
                    self.lines.insert(key.clone(), now + ms);
                    self.previous.insert(t.scene.clone(), key.clone());
                }
                if let Some(rule) = &t.rule {
                    self.rules.insert(rule.clone(), now);
                }
            }
            "cancelled" | "completed" if stage == "cancelled" || t.playing => {
                if t.playing {
                    self.since = now;
                    self.next = now + self.interval;
                }
                self.tickets.remove(key);
            }
            _ => return false,
        }
        native
    }
}

fn variant(row: &Value) -> Value {
    json!({"sourceId":row["sourceId"],"actionId":row["actionId"],"weight":1,"allowFallback":row["allowFallback"]==true})
}

fn scene_name<'a>(kind: &'a str, detail: &'a Value) -> Result<&'a str, String> {
    let name = if kind == "pet.interaction" {
        detail["scene"].as_str()
    } else {
        kind.strip_prefix("pet.")
    };
    name.filter(|s| matches!(*s, "summon" | "idle" | "play" | "head" | "land"))
        .ok_or_else(|| "场景无效".into())
}

/// Shared with the live basic-rule scheduler. The caller supplies capability
/// facts and elapsed times. Same priority preserves declaration order.
pub fn rule_pool(rules: &[Value], input: &Value) -> Value {
    let mut order = (0..rules.len()).collect::<Vec<_>>();
    let priority = |i: usize| rules[i]["priority"].as_i64().unwrap_or(0);
    order.sort_by_key(|&i| std::cmp::Reverse(priority(i)));
    let mut tier = None;
    let mut actions = std::collections::BTreeSet::new();
    let mut results = vec![];
    for i in order {
        let r = &rules[i];
        let wait = r["sinceLast"]
            .as_u64()
            .or_else(|| input["sinceLast"].as_u64())
            .unwrap_or_default();
        let action = r["action"].as_str().unwrap_or_default();
        let reason = if r["hidden"] == true {
            "规则模板已隐藏"
        } else if r["event"] != input["event"] {
            "事件不匹配"
        } else if input["busy"] == true {
            "角色忙碌"
        } else if r["unavailable"] == true || action.is_empty() {
            "没有可用的单宠规则入口"
        } else if r["condition"]
            .as_str()
            .is_some_and(|k| k != "always" && input[k] != true)
        {
            "条件未满足"
        } else if r["afterMs"].as_u64().unwrap_or_default()
            > input["elapsed"].as_u64().unwrap_or_default()
        {
            "等待时间未满"
        } else if r["cooldownMs"].as_u64().unwrap_or_default() > wait {
            "仍在冷却"
        } else if r["weight"].as_f64().unwrap_or(1.) <= 0. {
            "权重为零"
        } else if *tier.get_or_insert(priority(i)) != priority(i) {
            "优先级较低"
        } else if !actions.insert(action) {
            "本次已选过同一目标"
        } else {
            ""
        };
        results.push(json!({"order":i,"reason":reason}));
    }
    Value::Array(results)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn rule_preview_explains_the_shared_schedulers_priority_order() {
        let r = json!({"action":"x","event":"pet.idle","priority":10,"condition":"near","cooldownMs":90000});
        let mut rules = vec![r; 4];
        rules[2]["priority"] = json!(5);
        rules[3]["weight"] = json!(0);
        let mut input = json!({"event":"pet.idle","near":true,"sinceLast":90000});
        let result = rule_pool(&rules, &input);
        assert_eq!(
            result
                .as_array()
                .unwrap()
                .iter()
                .map(|v| v["reason"].as_str().unwrap())
                .collect::<Vec<_>>(),
            ["", "本次已选过同一目标", "权重为零", "优先级较低"]
        );
        input["near"] = json!(false);
        assert_eq!(rule_pool(&rules, &input)[0]["reason"], "条件未满足");
        input["near"] = json!(true);
        input["sinceLast"] = json!(89999);
        assert_eq!(rule_pool(&rules, &input)[0]["reason"], "仍在冷却");
        rules[0]["hidden"] = json!(true);
        assert_eq!(rule_pool(&rules, &input)[0]["reason"], "规则模板已隐藏");
    }

    fn index() -> SceneIndex {
        SceneIndex {
            profile: json!({"look":"fox","library":"test","seconds":90,"alone":true}),
            visual: 1,
            revision: 3,
            ..Default::default()
        }
    }
    fn line(id: &str, rank: u64) -> Value {
        json!({"scene":"head","id":id,"priority":rank,"weight":1,"cooldown":0,"text":id,"voice":"silent"})
    }
    fn select(s: &mut Scenes, kind: &str, now: u64, detail: &Value, n: f64) -> Value {
        let mut module = Value::Null;
        if s.prepare(kind, now, detail, &mut module).is_err() {
            return Value::Null;
        }
        let mut plan = json!({});
        s.scene(kind, now, detail, &mut plan, || n);
        plan
    }
    fn confirm(s: &mut Scenes, p: &Value, at: u64) {
        let id = p["decisionId"].as_str().unwrap();
        assert!(s.receipt(id, "playing", at));
        assert!(!s.receipt(id, "playing", at));
        assert!(s.receipt(id, "completed", at + 1));
        assert!(!s.receipt(id, "completed", at + 1));
    }

    #[test]
    fn only_an_unbound_original_summon_recording_can_use_its_exact_still() {
        let mut s = Scenes::default();
        let mut i = index();
        i.lines = json!([{
            "scene":"summon","id":"hello","voice":"audio","audio":"hello.wav",
            "priority":1,"weight":1,"cooldown":0,"text":"早安"
        }]);
        let check = |s: &mut Scenes, at: u64, expected: bool| {
            let result = select(s, "pet.summon", at, &json!({}), 0.);
            assert_eq!(result["single"]["action"], "happy");
            assert_eq!(result["single"]["stillCaption"] == true, expected);
            confirm(s, &result, at);
        };
        s.install(i, &Value::Null, 0);
        check(&mut s, 1, true);
        s.group("sync", 1, 3);
        check(&mut s, 4, false);
        s.group("sync", 0, 6);
        check(&mut s, 7, true);
        s.index.lines[0]["action"] = json!("happy");
        check(&mut s, 9, false);
        s.index.lines[0]["action"] = Value::Null;
        s.index.preset = json!({"events":{"summon":{"action":"happy"}}});
        check(&mut s, 11, false);
        s.index.preset = Value::Null;
        check(&mut s, 13, true);
        s.index.profile["local"] = json!({"events":{"summon":{"action":"happy"}}});
        check(&mut s, 15, false);
        s.index.profile["local"]["events"]["summon"] = json!({"enabled":false});
        assert!(select(&mut s, "pet.summon", 17, &json!({}), 0.).is_null());
        s.index.profile["local"] = Value::Null;
        s.index.lines[0]["audio"] = Value::Null;
        check(&mut s, 19, false);
        s.index.lines[0]["audio"] = json!("hello.wav");
        check(&mut s, 21, true);
        s.index.lines[0]["voice"] = json!("silent");
        check(&mut s, 23, true);
        s.index.lines[0]["voice"] = json!("preferTts");
        check(&mut s, 25, true);
        s.index.preset = json!({"events":{"summon":{"lineIds":["hello"]}}});
        check(&mut s, 27, false);
        s.index.preset = Value::Null;
        let mut selected = json!({"chosen":{"intentId":"greeting"}});
        s.scene("pet.summon", 29, &json!({}), &mut selected, || 0.);
        assert_eq!(selected["single"]["line"]["id"], "hello");
        assert!(selected["single"]["stillCaption"].is_null());
        let mut directed = json!({"voice":{"lineTag":"hello"}});
        s.scene("pet.summon", 31, &json!({}), &mut directed, || 0.);
        assert_eq!(directed["single"]["line"]["id"], "hello");
        assert!(directed["single"]["stillCaption"].is_null());
        s.index.lines[0]["scene"] = json!("head");
        let other = select(&mut s, "pet.head", 33, &json!({}), 0.);
        assert_eq!(other["single"]["line"]["id"], "hello");
        assert!(other["single"]["stillCaption"].is_null());
    }

    #[test]
    fn automatic_toys_share_the_original_clock_and_only_rotate_after_paint() {
        let mut i = index();
        i.profile["group"] = json!({"mode":"free","copies":[1]});
        let mut s = Scenes::default();
        assert_eq!(s.install(i, &Value::Null, 0), 90_000);
        let idle = |s: &mut Scenes, at| select(s, "pet.idle", at, &Value::Null, 0.);
        assert!(idle(&mut s, 89_999).is_null());
        let first = idle(&mut s, 90_000);
        assert_eq!(
            first["single"],
            json!({"member":0,"action":"playing","shortcut":{"id":"ball","durationMs":2700}})
        );
        assert!(s.receipt(first["decisionId"].as_str().unwrap(), "cancelled", 90_010));
        let next = idle(&mut s, 180_000);
        assert_eq!(next["single"]["member"], 0);
        confirm(&mut s, &next, 180_000);
        assert_eq!(idle(&mut s, 270_001)["single"]["member"], 1);
    }

    #[test]
    fn free_group_skips_sleeping_members_within_one_turn_and_rejects_stale_masks() {
        let mut s = Scenes::default();
        s.install(index(), &Value::Null, 0);
        s.group("free", 2, 0);
        let idle =
            |s: &mut Scenes, at, mask| select(s, "pet.idle", at, &json!({"awake": mask}), 0.);
        for stale in ["000", "0001", "01", "11x"] {
            assert!(idle(&mut s, 90_000, stale).is_null());
        }
        let first = idle(&mut s, 90_000, "011");
        assert_eq!(first["single"]["member"], 1);
        assert!(idle(&mut s, 90_000, "111").is_null());
        confirm(&mut s, &first, 90_000);
        assert_eq!(idle(&mut s, 180_001, "011")["single"]["member"], 2);
        s.group("sync", 2, 200_000);
        assert!(idle(&mut s, 270_002, "011").is_null());
    }

    #[test]
    fn hotspot_delay_uses_host_time_for_each_member_and_spot() {
        let mut i = index();
        i.lines = json!([line("hello", 1)]);
        i.profile["group"] = json!({"mode":"free","copies":[1]});
        let mut s = Scenes::default();
        s.install(i, &Value::Null, 0);
        let head = |s: &mut Scenes, at, member: u8| {
            select(
                s,
                "pet.head",
                at,
                &json!({"stage":"head","hotspot":"ear","member":member}),
                0.,
            )
        };
        let first = head(&mut s, 0, 1);
        assert_eq!(first["single"]["line"]["id"], "hello");
        assert_eq!(first["single"]["action"], "idle");
        assert_eq!(first["single"]["textOnly"], true);
        assert_eq!(head(&mut s, 1, 0)["single"]["line"]["id"], "hello");
        let other = json!({"stage":"head","hotspot":"crown","member":1});
        assert_eq!(
            select(&mut s, "pet.head", 2, &other, 0.)["single"]["line"]["id"],
            "hello"
        );
        assert!(head(&mut s, 649, 1).is_null());
        assert_eq!(head(&mut s, 650, 1)["single"]["line"]["id"], "hello");
        assert!(head(&mut s, 650, 0).is_null());
        assert_eq!(head(&mut s, 651, 0)["single"]["line"]["id"], "hello");
    }

    #[test]
    fn rejected_member_cannot_fill_the_contact_cache_and_old_contacts_expire() {
        let mut s = Scenes::default();
        s.install(index(), &Value::Null, 0);
        let contact = |s: &mut Scenes, member: u8, spot: u8, at: u64| {
            let fact = json!({"stage":"body","scene":"head","member":member,"hotspot":format!("spot{spot}")});
            s.prepare("pet.interaction", at, &fact, &mut Value::Null)
        };
        assert!(contact(&mut s, 1, 0, 0).is_err());
        assert!(s.hotspots.is_empty());
        for spot in 0..32 {
            assert!(contact(&mut s, 0, spot, 0).is_ok());
        }
        assert!(contact(&mut s, 0, 32, 649).is_err());
        assert!(contact(&mut s, 0, 32, 650).is_ok());
        assert_eq!(s.hotspots.len(), 1);
    }

    #[test]
    fn head_hotspot_preserves_standard_and_catalog_actions_from_the_selected_line() {
        let detail = json!({"stage":"head","hotspot":"ear"});
        for action in ["happy", "library/picnic:bite"] {
            let mut i = index();
            let mut ear = line("ear", 1);
            ear["hotspot"] = json!("ear");
            ear["action"] = json!(action);
            i.lines = json!([line("general", 10), ear]);
            let mut s = Scenes::default();
            s.install(i, &Value::Null, 0);
            let plan = select(&mut s, "pet.head", 1, &detail, 0.);
            assert_eq!(plan["single"]["line"]["id"], "ear");
            assert_eq!(plan["single"]["action"], action);
            assert!(plan["single"]["textOnly"].is_null());
            confirm(&mut s, &plan, 2);
            assert!(select(&mut s, "pet.head", 650, &detail, 0.).is_null());
        }
    }

    #[test]
    fn head_caption_does_not_replace_an_explicit_action_or_chosen_target() {
        let mut i = index();
        i.lines = json!([line("hello", 1)]);
        i.lines[0]["action"] = json!("thinking");
        i.preset = json!({"events":{"head":{"action":"happy"}}});
        let mut s = Scenes::default();
        s.install(i, &Value::Null, 0);
        let detail = json!({"stage":"head","hotspot":"ear"});
        let explicit = select(&mut s, "pet.head", 1, &detail, 0.);
        assert_eq!(explicit["single"]["action"], "happy");
        assert!(explicit["single"]["textOnly"].is_null());

        let mut i = index();
        i.lines = json!([line("hello", 1)]);
        i.revision += 1;
        s.install(i, &Value::Null, 2);
        assert!(s.prepare("pet.head", 2, &detail, &mut Value::Null).is_ok());
        let chosen = json!({"intentId":"greet","target":{"actionId":"wave"}});
        let mut plan = json!({"chosen":chosen, "decisionId":"test"});
        s.scene("pet.head", 2, &detail, &mut plan, || 0.);
        assert_eq!(plan["chosen"], chosen);
        assert!(plan["single"]["textOnly"].is_null());
    }

    #[test]
    fn one_clock_with_clamps_zero_wait_and_no_remount_draw() {
        assert_eq!(delay(90_000, 0.75), 120_000);
        assert_eq!(delay(90_000, 1.5), 60_000);
        assert_eq!(delay(90_000, 0.), 0);
        assert_eq!(delay(1, 2.), 10_000);
        assert_eq!(delay(4_000_000, 0.5), 3_600_000);
        let mut s = Scenes::default();
        let fixture = || {
            let mut i = index();
            i.preset = json!({"events":{"idle":{"action":"happy"}}});
            i.profile["group"] = json!({"mode":"free","copies":[1,1]});
            i
        };
        let rate = json!({"settings":{"idleRate":{"value":1.5}}});
        assert_eq!(s.install(fixture(), &rate, 0), 60_000);
        assert_eq!(s.install(fixture(), &rate, 50_000), 60_000);
        let idle = |s: &mut Scenes, t| select(s, "pet.idle", t, &Value::Null, 0.);
        assert!(idle(&mut s, 59_999).is_null());
        let first = idle(&mut s, 60_000);
        assert_eq!(first["single"]["member"], 0);
        assert!(idle(&mut s, 60_000).is_null());
        confirm(&mut s, &first, 60_000);
        assert_eq!(idle(&mut s, 120_001)["single"]["member"], 1);
        let mut stopped = fixture();
        stopped.profile["local"] = json!({"idleSeconds":0});
        assert_eq!(s.install(stopped, &rate, 130_000), 0);
        assert!(idle(&mut s, 350_000).is_null());
    }

    #[test]
    fn live_projection_preserves_real_head_decisions() {
        use crate::psychology::state::{Host, MindEvent};
        fn round(read_before: bool, read_during: bool) -> Value {
            let mut i = index();
            i.preset = json!({"events":{"head":{"cooldown":2}}});
            i.lines = json!([line("one", 1), line("two", 1)]);
            let mut scenes = Scenes::default();
            let mut minds = Host::default();
            let mut module: Value =
                serde_json::from_str(include_str!("../../../schemas/psychology/slow-warmup.json"))
                    .unwrap();
            scenes.install(i, &module, 0);
            let inspect = |minds: &Host, at: u64, module: &Value| {
                let before = json!(minds.view("original", at, 7, true));
                for _ in 0..3 {
                    let projection = minds.projected("original", module, at, 7, true);
                    assert_eq!(projection.version, before["version"].as_u64().unwrap());
                }
                assert_eq!(before, json!(minds.view("original", at, 7, true)));
            };
            let detail = json!({"member":0,"scene":"head","stage":"head"});
            let mut results = vec![];
            let mut draws = 0;
            for (key, at) in [("tap-1", 100), ("tap-2", 2110)] {
                if read_before {
                    inspect(&minds, at, &module)
                }
                let e = MindEvent::new("original", "pet.head", key, at);
                let options = json!({"tracking":true,"seedRandom":0.24});
                assert!(minds.check_event(&e, &module, 7, at, &options).unwrap());
                assert!(!scenes
                    .prepare("pet.head", at, &detail, &mut module)
                    .unwrap());
                let fact = minds.report(&e, &module, 7, at, &options).unwrap();
                assert!(minds.check_event(&e, &module, 7, at, &options).is_err());
                let mut plan = json!({});
                scenes.scene("pet.head", at, &detail, &mut plan, || {
                    draws += 1;
                    0.24
                });
                assert_eq!(plan["single"]["action"], "touched");
                if read_during {
                    inspect(&minds, at + 5, &module)
                }
                confirm(&mut scenes, &plan, at + 10);
                let until = at + 2010;
                assert!(scenes
                    .prepare("pet.head", until - 1, &detail, &mut module)
                    .is_err());
                assert_eq!(scenes.scenes["head"], until);
                if read_before {
                    inspect(&minds, until - 1, &module)
                }
                results.push(json!([fact, plan, until]));
            }
            assert_eq!(minds.view("original", 4120, 7, true).version, 2);
            json!([results, draws, minds.view("original", 4120, 7, true)])
        }
        let closed = round(false, false);
        assert_eq!(closed, round(true, true));
        assert_eq!(closed, round(true, false));
    }

    #[test]
    fn line_priority_and_cooldown_are_committed_only_by_a_real_start() {
        let mut i = index();
        i.preset = json!({"events":{"head":{"lineIds":["general","ear","pair"],"cooldown":2}}});
        let mut ear = line("ear", 1);
        ear["hotspot"] = json!("ear");
        let mut pair = line("pair", 0);
        pair["stage"] = json!("head");
        pair["hotspot"] = json!("ear");
        pair["cooldown"] = json!(3);
        i.lines = json!([line("skip", 100), line("general", 99), ear, pair]);
        let mut s = Scenes::default();
        s.install(i, &Value::Null, 0);
        let head = |s: &mut Scenes, t| {
            select(
                s,
                "pet.head",
                t,
                &json!({"stage":"head","hotspot":"ear"}),
                0.,
            )
        };
        let cancel = head(&mut s, 1);
        assert!(s.receipt(cancel["decisionId"].as_str().unwrap(), "cancelled", 2));
        // Gesture de-duplication still applies to the cancelled input.
        // It does not consume the two-second scene or three-second line delay.
        assert!(head(&mut s, 650).is_null());
        let p = head(&mut s, 651);
        assert_eq!(p["single"]["line"]["id"], "pair");
        confirm(&mut s, &p, 651);
        assert!(head(&mut s, 2_650).is_null());
        assert_eq!(head(&mut s, 2_651)["single"]["line"]["id"], "ear");
        assert_eq!(head(&mut s, 3_651)["single"]["line"]["id"], "pair");
        let miss = select(
            &mut s,
            "pet.interaction",
            3_652,
            &json!({"scene":"head","stage":"soothed","specific":true}),
            0.,
        );
        assert!(miss["decisionId"].is_null());
    }

    #[test]
    fn one_weighted_draw_with_no_immediate_repetition_or_stale_commit() {
        let mut i = index();
        let mut b = line("b", 3);
        b["weight"] = json!(3);
        i.lines = json!([line("a", 3), b, line("low", 2)]);
        let mut s = Scenes::default();
        s.install(i, &Value::Null, 0);
        let choose = |s: &mut Scenes, now, n| select(s, "pet.head", now, &Value::Null, n);
        let p = choose(&mut s, 100, 0.25);
        assert_eq!(p["single"]["line"]["id"], "b");
        assert!(!s.receipt(p["decisionId"].as_str().unwrap(), "playing", 3_100));
        let p = choose(&mut s, 3_101, 0.2499);
        assert_eq!(p["single"]["line"]["id"], "a");
        confirm(&mut s, &p, 3_101);
        assert_eq!(choose(&mut s, 3_103, 0.)["single"]["line"]["id"], "b");
    }

    #[test]
    fn published_targets_share_wait_weight_tier_and_priority_with_the_trial() {
        let mut i = index();
        let rule = |id: &str, weight: u32, priority: i32| {
            json!({"sourceId":"tea","actionId":id,"ruleId":id,
            "event":"pet.idle","enabled":true,"priority":priority,"weight":weight,"cooldownMs":100_000,"afterMs":90_000})
        };
        i.rules = json!([
            rule("missing", 900, 2),
            rule("a", 3, 1),
            rule("a", 100, 1),
            rule("b", 2, 1),
            rule("c", 1, 1),
            rule("d", 100, 0)
        ]);
        i.targets = json!(["a", "b", "c", "d"].map(|id| json!({"sourceId":"tea","actionId":id})));
        let mut s = Scenes::default();
        assert_eq!(
            s.install(i, &json!({"settings":{"idleRate":{"value":1.5}}}), 0),
            60_000
        );
        let mut module = Value::Null;
        assert!(s
            .prepare("pet.idle", 59_999, &Value::Null, &mut module)
            .is_err());
        assert!(!s
            .prepare("pet.idle", 60_000, &Value::Null, &mut module)
            .unwrap());
        for (draw, key) in [
            (0., "a"),
            (0.4999, "a"),
            (0.5, "b"),
            (0.8333, "b"),
            (5. / 6., "c"),
            (0.99, "c"),
        ] {
            let mut p = json!({});
            let mut n = 0;
            s.scene("pet.idle", 60_000, &Value::Null, &mut p, || {
                n += 1;
                draw
            });
            assert_eq!(p["chosen"]["target"]["actionId"], key);
            assert_eq!(n, 1);
        }
    }
}
