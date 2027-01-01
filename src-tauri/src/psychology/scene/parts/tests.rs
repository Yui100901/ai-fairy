use super::*;
use crate::psychology::{
    scene::SceneIndex,
    state::{Activity, Host},
};

fn index(rules: Value) -> SceneIndex {
    SceneIndex {
        visual: 3,
        revision: 7,
        profile: json!({
            "look":"fox","library":"book","seconds":90,"alone":true,
            "group":{"copies":[1]},"interactions":{
                "zones":{"left":"ear-left","hand":"hand-left","ear3d":"ear-left"},
                "parents":{"ear-left":"head","hand-left":"arm-left","arm-left":"body"},
                "rules":rules
            }
        }),
        lines: json!([
            {"id":"from-book","scene":"play","weight":1,"text":"手！","voice":"audio","audio":"fixture","cooldown":5},
            {"id":"legacy","scene":"head","weight":1,"text":"old","voice":"silent","cooldown":0}
        ]),
        targets: json!([
            {"sourceId":"builtin","actionId":"core:touched"},
            {"sourceId":"book","actionId":"fox:story","scripted":true},
            {"sourceId":"book","actionId":"fox:hop","actual":{"sourceId":"book","actionId":"core:touched"}}
        ]),
        ..SceneIndex::default()
    }
}

fn scenes(rules: Value) -> Scenes {
    let mut s = Scenes::default();
    s.install(index(rules), &Value::Null, 0);
    s
}

fn ear() -> Value {
    json!({"member":0,"scene":"head","stage":"head","hotspot":"left","partId":"ear-left","gesture":"tap"})
}

fn body() -> Value {
    json!({"member":0,"scene":"play","stage":"body","partId":"body","gesture":"tap","specific":true})
}

#[test]
fn trial_projects_only_the_selected_reply_and_never_consumes_a_live_cooldown() {
    let rules = json!([
        {"id":"ear","partId":"ear-left","gesture":"tap","whenEmotion":"joy",
            "action":"core:touched","line":"你好","emotion":"curiosity","cooldownMs":3000},
        {"id":"pat","partId":"head","gesture":"tap","line":"摸摸头"},
        {"id":"hand","partId":"arm-left","gesture":"grip","lineId":"from-book"}
    ]);
    let mut live = scenes(rules.clone());
    let mut d = ear();
    d["activeEmotions"] = json!(["joy"]);
    let plan = select(&mut live, 1, d.clone(), 0.);
    assert!(live.receipt(plan["decisionId"].as_str().unwrap(), "playing", 2));
    let trial = |zone, active: &[String]| {
        index(rules.clone())
            .preview_part(zone, "head", &["touch".into()], "tap", active, || 0.)
            .unwrap()
    };
    for zone in ["left", "ear3d"] {
        assert_eq!(
            trial(zone, &["joy".into()]),
            json!({
                "ruleId":"ear","partId":"ear-left","matchedPart":"ear-left",
                "action":"core:touched","line":"你好","emotion":"curiosity"
            })
        );
        assert_eq!(
            trial(zone, &[]),
            json!({
                "ruleId":"pat","partId":"ear-left","matchedPart":"head","line":"摸摸头"
            })
        );
    }
    let hand = index(rules)
        .preview_part("hand", "body", &["grip".into()], "grip", &[], || 0.)
        .unwrap();
    assert_eq!(
        hand,
        json!({"ruleId":"hand","partId":"hand-left","matchedPart":"arm-left","line":"手！"})
    );
    assert_eq!(select(&mut live, 701, d, 0.)["reason"], "part-cooldown");
    assert_eq!(live.tickets.len(), 1);
}

#[test]
fn trial_distinguishes_permissions_conditions_priority_and_missing_media() {
    let rules = json!([
        {"id":"muted","partId":"ear-left","gesture":"tap","disabled":true},
        {"id":"parent","partId":"head","gesture":"tap","line":"不应出现"},
        {"id":"book","partId":"head","gesture":"double","lineId":"gone"},
        {"id":"mood","partId":"head","gesture":"stroke","whenEmotion":"joy","line":"开心"},
        {"id":"lift","partId":"head","gesture":"grip","stage":"lift","line":"抓起"},
        {"id":"cheer","partId":"head","gesture":"tickle","emotion":"joy"},
        {"id":"x","partId":"head","gesture":"release","weight":1,"action":"fox:one"},
        {"id":"y","partId":"head","gesture":"release","weight":3,"action":"fox:two"}
    ]);
    let trial = |gesture, permission: &str| {
        index(rules.clone())
            .preview_part("left", "head", &[permission.into()], gesture, &[], || 0.25)
            .unwrap()
    };
    assert_eq!(
        trial("tap", "touch"),
        json!({"partId":"ear-left","matchedPart":"ear-left","ruleId":"muted","reason":"此手势已禁用"})
    );
    assert_eq!(trial("double", "touch")["reason"], "指定的动作或台词不可用");
    let mismatch = trial("stroke", "touch");
    assert_eq!(mismatch["reason"], "阶段或当前情绪不满足该手势的条件");
    assert_eq!(mismatch["line"], "old");
    let grip = trial("grip", "grip");
    assert_eq!(grip["reason"], "阶段或当前情绪不满足该手势的条件");
    assert!(grip.get("line").is_none());
    for (action, expected) in [
        ("happy", "core:happy"),
        ("library/picnic:bite", "picnic:bite"),
    ] {
        let mut caption = index(rules.clone());
        caption.lines[1]["action"] = json!(action);
        let reply = caption
            .preview_part("left", "head", &["touch".into()], "stroke", &[], || 0.)
            .unwrap();
        assert_eq!(reply["action"], expected);
    }
    assert_eq!(trial("release", "touch")["reason"], "此区域未接受该手势");
    assert_eq!(trial("release", "grip")["action"], "fox:two");
    assert_eq!(trial("tickle", "touch")["action"], "core:touched");
    let mut custom = index(rules);
    custom.rules = json!([{"sourceId":"builtin","actionId":"core:touched","ruleId":"dedicated",
        "event":"pet.head","enabled":true,"priority":99,"weight":1}]);
    let custom = custom
        .preview_part("left", "head", &["touch".into()], "tickle", &[], || 0.)
        .unwrap();
    assert_eq!(custom["reason"], "场景的专属动作优先");
    assert!(custom.get("emotion").is_none());
    assert!(index(json!([]))
        .preview_part("left", "head", &["touch".into()], "invalid", &[], || 0.)
        .is_err());
}

fn select(s: &mut Scenes, at: u64, detail: Value, n: f64) -> Value {
    let kind = if detail["scene"] == "head" {
        "pet.head"
    } else {
        "pet.interaction"
    };
    let mut plan = json!({});
    assert!(!s.prepare(kind, at, &detail, &mut Value::Null).unwrap());
    let mut draws = 0;
    s.scene(kind, at, &detail, &mut plan, || {
        draws += 1;
        n
    });
    assert!(draws <= 1);
    plan
}

#[test]
fn native_zone_identity_is_authoritative_and_legacy_touches_do_not_change() {
    let mut s =
        scenes(json!([{"id":"ear","partId":"ear-left","gesture":"tap","action":"core:touched"}]));
    for (field, value) in [
        ("partId", json!("body")),
        ("gesture", json!("shell")),
        ("gesture", Value::Null),
        ("stage", json!("body")),
        ("hotspot", json!("unknown")),
        ("member", json!(7)),
    ] {
        let mut d = ear();
        d[field] = value;
        assert!(s.prepare("pet.head", 0, &d, &mut Value::Null).is_err());
    }
    let legacy = select(&mut s, 0, json!({"scene":"head","stage":"head"}), 0.);
    assert_eq!(legacy["single"]["line"]["id"], "legacy");
    assert!(legacy["single"].get("part").is_none());
    for zone in ["left", "ear3d"] {
        let mut d = ear();
        d["hotspot"] = json!(zone);
        let plan = select(&mut s, 10, d, 0.);
        assert_eq!(plan["single"]["part"]["ruleId"], "ear");
        assert_eq!(plan["chosen"]["target"]["actionId"], "core:touched");
        assert!(plan["single"]["part"].get("action").is_none());
    }
}

fn drag(mut hit: Value, gesture: &str) -> Value {
    hit["specific"] = json!(true);
    hit["gesture"] = json!(gesture);
    hit
}

#[test]
fn one_hotspot_accepts_a_quick_release_even_before_the_grip_is_painted() {
    let mut hand = body();
    hand["hotspot"] = json!("hand");
    hand["partId"] = json!("hand-left");
    for hit in [ear(), hand] {
        for receipt in [None, Some("cancelled"), Some("playing")] {
            let mut s = scenes(json!([
                {"id":"up","partId":hit["partId"],"gesture":"grip","line":"抓起"},
                {"id":"down","partId":hit["partId"],"gesture":"release","line":"松手"}
            ]));
            let start = drag(hit.clone(), "grip");
            let end = drag(hit.clone(), "release");
            let kind = if hit["stage"] == "head" {
                "pet.head"
            } else {
                "pet.interaction"
            };
            let grip = select(&mut s, 100, start.clone(), 0.);
            assert_eq!(grip["single"]["line"]["text"], "抓起");
            if let Some(stage) = receipt {
                assert!(s.receipt(grip["decisionId"].as_str().unwrap(), stage, 101));
            }
            for duplicate in [&start, &hit] {
                assert!(s.prepare(kind, 102, duplicate, &mut Value::Null).is_err());
            }
            let release = select(&mut s, 150, end.clone(), 0.);
            assert_eq!(release["single"]["line"]["text"], "松手");
            assert_ne!(release["decisionId"], grip["decisionId"]);
            for duplicate in [&end, &start, &hit] {
                assert!(s.prepare(kind, 799, duplicate, &mut Value::Null).is_err());
            }
            // The release starts its own ordinary 650 ms contact guard.
            assert_eq!(
                select(&mut s, 800, end, 0.)["single"]["part"]["ruleId"],
                "down"
            );
        }
    }
}

#[test]
fn only_a_validated_grip_can_advance_its_own_contact_once_at_capacity() {
    let mut s = scenes(json!([]));
    let prepare = |s: &mut Scenes, at, d: &Value| s.prepare("pet.head", at, d, &mut Value::Null);
    let start = drag(ear(), "grip");
    let end = drag(ear(), "release");
    prepare(&mut s, 0, &start).unwrap();
    let mut other = ear();
    other["member"] = json!(1);
    prepare(&mut s, 1, &other).unwrap();
    for n in 0..30 {
        prepare(
            &mut s,
            2,
            &json!({"stage":"head","hotspot":format!("legacy-{n}")}),
        )
        .unwrap();
    }
    assert_eq!(s.hotspots.len(), 32);
    for (field, value) in [
        ("gesture", json!("unknown")),
        ("partId", json!("head")),
        ("member", json!(1)),
        ("member", json!(2)),
        ("specific", json!(false)),
        ("mapped", json!(true)),
        ("hotspot", json!("ear3d")),
    ] {
        let mut bad = end.clone();
        bad[field] = value;
        assert!(prepare(&mut s, 3, &bad).is_err());
    }
    let mut wrong_scene = end.clone();
    wrong_scene["stage"] = json!("body");
    wrong_scene["scene"] = json!("play");
    assert!(s
        .prepare("pet.interaction", 4, &wrong_scene, &mut Value::Null)
        .is_err());
    prepare(&mut s, 649, &end).unwrap();
    assert_eq!(s.hotspots.len(), 32);
    assert!(prepare(&mut s, 650, &end).is_err());
}

#[test]
fn quick_release_never_bypasses_scene_or_rule_gates_or_arms_a_base_fallback() {
    let mut s = scenes(json!([
        {"id":"up","partId":"ear-left","gesture":"grip","line":"抓起"},
        {"id":"down","partId":"ear-left","gesture":"release","disabled":true}
    ]));
    s.index.preset = json!({"events":{"head":{"cooldown":2}}});
    let start = drag(ear(), "grip");
    let end = drag(ear(), "release");
    let grip = select(&mut s, 0, start.clone(), 0.);
    assert!(s.receipt(grip["decisionId"].as_str().unwrap(), "playing", 1));
    for at in [50, 2000] {
        assert_eq!(
            s.prepare("pet.head", at, &end, &mut Value::Null)
                .unwrap_err(),
            "场景已关闭或正在冷却"
        );
    }
    select(&mut s, 2001, start.clone(), 0.);
    assert_eq!(
        select(&mut s, 2002, end.clone(), 0.)["reason"],
        "part-disabled"
    );

    let mut unknown = start.clone();
    unknown["hotspot"] = json!("unmapped");
    unknown["partId"] = json!("head");
    s.prepare("pet.head", 2003, &unknown, &mut Value::Null)
        .unwrap();
    unknown["gesture"] = json!("release");
    assert!(s
        .prepare("pet.head", 2004, &unknown, &mut Value::Null)
        .is_err());

    // Rejecting an unavailable opener keeps the ordinary guard but cannot arm a release.
    s.index.rules = json!([{"event":"pet.head","enabled":true,"sourceId":"absent","actionId":"x"}]);
    assert!(s
        .prepare("pet.head", 3000, &start, &mut Value::Null)
        .is_err());
    s.index.rules = Value::Null;
    assert!(s.prepare("pet.head", 3001, &end, &mut Value::Null).is_err());
}

#[test]
fn a_disabled_child_never_leaks_into_a_parent_or_an_ordinary_caption() {
    let mut s = scenes(json!([
        {"id":"muted","partId":"ear-left","gesture":"tap","disabled":true},
        {"id":"parent","partId":"head","gesture":"tap","line":"no"},
        {"id":"arm","partId":"arm-left","gesture":"hold","line":"别松手"},
        {"id":"base","partId":"body","gesture":"hold","line":"body"}
    ]));
    s.index.rules = json!([{"sourceId":"builtin","actionId":"core:touched","ruleId":"generic",
        "event":"pet.head","enabled":true,"priority":99,"weight":1}]);
    let denied = select(&mut s, 0, ear(), 0.);
    assert_eq!(denied["reason"], "part-disabled");
    assert_eq!(denied["single"]["part"]["blocked"], true);
    assert!(denied.get("decisionId").is_none());
    assert!(denied.get("chosen").is_none());
    assert!(denied["single"].get("line").is_none());
    let mut hold = body();
    hold["hotspot"] = json!("hand");
    hold["partId"] = json!("hand-left");
    hold["gesture"] = json!("hold");
    let p = select(&mut s, 3, hold, 0.);
    assert_eq!(p["single"]["line"]["text"], "别松手");
    assert_eq!(p["single"]["part"]["inline"], true);
    assert_eq!(p["single"]["part"]["partId"], "hand-left");
    assert_eq!(p["single"]["part"]["ruleId"], "arm");
    assert!(p["single"].get("libraryId").is_none());
}

#[test]
fn stages_active_emotions_priority_and_weight_use_exactly_one_draw() {
    let mut s = scenes(json!([
        {"id":"wrong","partId":"body","gesture":"tap","stage":"shake","priority":100,"line":"wrong"},
        {"id":"plain","partId":"body","gesture":"tap","priority":2,"line":"default"},
        {"id":"low","partId":"body","gesture":"tap","priority":1,"stage":"body","whenEmotion":"joy","line":"low"},
        {"id":"a","partId":"body","gesture":"tap","priority":2,"weight":1,"whenEmotion":"joy","line":"a"},
        {"id":"b","partId":"body","gesture":"tap","priority":2,"weight":3,"whenEmotion":"joy","line":"b"}
    ]));
    let hit = |plan: Value| plan["single"]["part"]["ruleId"].clone();
    assert_eq!(hit(select(&mut s, 1, body(), 0.)), "plain");
    let mut d = body();
    d["activeEmotions"] = json!(["joy"]);
    assert_eq!(hit(select(&mut s, 2, d.clone(), 0.2499)), "a");
    assert_eq!(hit(select(&mut s, 3, d, 0.25)), "b");
}

#[test]
fn only_a_real_start_commits_shared_rule_and_library_cooldowns() {
    let mut s = scenes(
        json!([{"id":"hand","partId":"body","gesture":"tap","lineId":"from-book","cooldownMs":3000}]),
    );
    let first = select(&mut s, 1, body(), 0.);
    assert_eq!(first["single"]["libraryId"], "book");
    assert_eq!(first["single"]["line"]["audio"], "fixture");
    assert_eq!(first["single"]["textOnly"], true);
    let mut second = body();
    second["member"] = json!(1);
    assert_eq!(
        select(&mut s, 2, second.clone(), 0.)["reason"],
        "part-cooldown"
    );
    assert!(s.receipt(first["decisionId"].as_str().unwrap(), "cancelled", 3));
    let p = select(&mut s, 4, second, 0.);
    assert!(s.receipt(p["decisionId"].as_str().unwrap(), "playing", 5));
    assert_eq!(select(&mut s, 3005, body(), 0.)["reason"], "part-cooldown");
    assert_eq!(select(&mut s, 5005, body(), 0.)["reason"], "selected");
}

#[test]
fn missing_core_action_keeps_only_a_real_caption_and_one_effect() {
    let rules = json!([{"id":"ear","partId":"ear-left","gesture":"tap","action":"core:happy",
        "line":"耳尖收到一封信。","emotion":"joy","cooldownMs":1000}]);
    let mut s = scenes(rules.clone());
    s.index.profile["library"] = Value::Null;
    s.index.targets = json!([{"sourceId":"builtin","actionId":"core:idle"}]);
    let plan = select(&mut s, 0, ear(), 0.);
    assert_eq!(plan["single"]["textOnly"], true);
    assert_eq!(plan["single"]["line"]["text"], "耳尖收到一封信。");
    assert_eq!(plan["single"]["part"]["inline"], true);
    assert_eq!(plan["single"]["part"]["emotion"], "joy");
    assert!(plan.get("chosen").is_none());
    assert!(plan["single"]["part"].get("action").is_none());
    assert!(plan["single"].get("libraryId").is_none());
    let key = plan["decisionId"].as_str().unwrap();
    assert!(s.take_part_effect(key).is_none());
    assert!(s.receipt(key, "cancelled", 1));
    assert!(!s.receipt(key, "playing", 2));
    let stale = select(&mut s, 700, ear(), 0.);
    let key = stale["decisionId"].as_str().unwrap();
    assert!(!s.receipt(key, "playing", 3700));
    assert!(s.take_part_effect(key).is_none());
    let reply = select(&mut s, 3701, ear(), 0.);
    let key = reply["decisionId"].as_str().unwrap();
    assert!(s.receipt(key, "playing", 3702));
    assert!(!s.receipt(key, "playing", 3702));
    assert_eq!(s.take_part_effect(key).unwrap().emotion, "joy");
    assert!(s.take_part_effect(key).is_none());
    assert_eq!(select(&mut s, 4401, ear(), 0.)["reason"], "part-cooldown");
    let trial = index(rules)
        .preview_part("left", "head", &["touch".into()], "tap", &[], || 0.)
        .unwrap();
    assert_eq!(trial["line"], "耳尖收到一封信。");
    assert_eq!(trial["reason"], "当前形象缺少对应动作，保留台词回应");
    assert!(trial.get("action").is_none());
}

#[test]
fn missing_core_action_requires_usable_text_even_when_an_emotion_is_set() {
    for extra in [
        json!({}),
        json!({"emotion":"joy"}),
        json!({"lineId":"gone"}),
        json!({"lineId":"from-book"}),
        json!({"line":" "}),
        json!({"line":"no","unavailable":true}),
    ] {
        let mut rule =
            json!({"id":"ear","partId":"ear-left","gesture":"tap","action":"core:happy"});
        rule.as_object_mut()
            .unwrap()
            .extend(extra.as_object().unwrap().clone());
        let mut s =
            scenes(json!([rule,{"id":"parent","partId":"head","gesture":"tap","line":"no"}]));
        let plan = select(&mut s, 0, ear(), 0.);
        assert_eq!(plan["reason"], "part-unavailable");
        assert_eq!(plan["single"]["part"]["blocked"], true);
        assert!(plan["single"].get("line").is_none());
        assert!(plan.get("decisionId").is_none());
        assert!(s.tickets.is_empty());
    }
}

#[test]
fn missing_core_action_respects_library_selection_and_cooldown() {
    let mut s = scenes(json!([{"id":"tap","partId":"body","gesture":"tap",
        "lineId":"from-book","action":"core:happy","emotion":"joy"}]));
    s.index.targets = json!([{"sourceId":"builtin","actionId":"core:happy",
        "actual":{"sourceId":"builtin","actionId":"core:touched"}}]);
    let plan = select(&mut s, 0, body(), 0.);
    assert_eq!(plan["single"]["textOnly"], true);
    assert_eq!(plan["single"]["libraryId"], "book");
    assert_eq!(plan["single"]["line"]["audio"], "fixture");
    assert!(plan.get("chosen").is_none());
    assert!(plan["single"]["part"].get("action").is_none());
    assert!(s.receipt(plan["decisionId"].as_str().unwrap(), "playing", 1));
    assert_eq!(select(&mut s, 3000, body(), 0.)["reason"], "part-cooldown");
    s.index.profile["library"] = Value::Null;
    assert_eq!(
        select(&mut s, 5002, body(), 0.)["reason"],
        "part-unavailable"
    );
}

#[test]
fn catalog_and_pack_bindings_are_distinct_and_scripted_or_existing_intents_win() {
    let row = |id: &str, action: &str| json!({"id":id,"partId":"body","gesture":"tap","action":action,"line":"fallback"});
    let mut s = scenes(json!([row("binding", "fox:tail")]));
    let direct = select(&mut s, 0, body(), 0.);
    assert_eq!(direct["single"]["part"]["action"], "fox:tail");
    assert!(direct.get("chosen").is_none());
    let mut s = scenes(json!([row("story", "fox:story")]));
    let story = select(&mut s, 0, body(), 0.);
    assert_eq!(story["chosen"]["target"]["sourceId"], "book");
    assert!(story["single"].get("line").is_none());
    let mut s = scenes(json!([row("missing", "fox:hop")]));
    assert_eq!(select(&mut s, 0, body(), 0.)["reason"], "part-unavailable");
    let mut chosen = json!({"decisionId":"mind-1","chosen":{"intentId":"mind","variant":{"sourceId":"book","actionId":"fox:story"}}});
    s.scene("pet.interaction", 4, &body(), &mut chosen, || {
        panic!("no second draw")
    });
    assert_eq!(chosen["chosen"]["intentId"], "mind");
    assert!(chosen["single"].get("part").is_none());
    let mut i =
        index(json!([{"id":"ear","partId":"ear-left","gesture":"tap","action":"fox:tail"}]));
    i.rules = json!([{"sourceId":"book","actionId":"fox:story","ruleId":"story","event":"pet.head","enabled":true,"priority":1,"weight":1}]);
    s.install(i, &Value::Null, 5);
    let picked = select(&mut s, 6, ear(), 0.);
    assert_eq!(picked["chosen"]["target"]["actionId"], "fox:story");
    assert!(picked["single"].get("part").is_none());
}

fn preference(s: &mut Scenes, at: u64) -> PartEffect {
    let plan = select(s, at, body(), 0.);
    let id = plan["decisionId"].as_str().unwrap();
    assert!(s.take_part_effect(id).is_none());
    assert!(s.receipt(id, "playing", at));
    let effect = s.take_part_effect(id).unwrap();
    assert!(s.take_part_effect(id).is_none());
    assert!(!s.receipt(id, "playing", at));
    effect
}

#[test]
fn one_painted_preference_uses_sensitivity_limits_and_decay_without_a_second_event() {
    let mut s = scenes(json!([{"id":"mood","partId":"body","gesture":"tap","emotion":"joy"}]));
    let mut host = Host::default();
    let module = json!({"response":{"joy":{"enter":2,"exit":1,"maxDelta":3,"halfLifeMs":1000}}});
    let cancelled = select(&mut s, 0, body(), 0.);
    let id = cancelled["decisionId"].as_str().unwrap();
    assert!(s.receipt(id, "cancelled", 0));
    assert!(s.take_part_effect(id).is_none());
    assert!(host.current("x").is_none());
    assert!(host.part_started("x", &module, 2, 1, preference(&mut s, 1)));
    let state = host.current("x").unwrap();
    assert_eq!(state.emotion["joy"], 3.);
    assert!(state.active_emotions().iter().any(|e| e == "joy"));
    let snapshot = serde_json::to_value(state).unwrap();
    assert_eq!(snapshot["recent"], json!([]));
    assert_eq!(snapshot["history"], json!([]));
    assert!(!host.part_started("x", &module, 3, 2, preference(&mut s, 2)));
    let later = host.projected("x", &module, 2001, 2, false).state.unwrap();
    assert!(later.emotion["joy"] < 1.);
    assert!(!later.active_emotions().iter().any(|e| e == "joy"));
    host.activity("x", 2001, Activity::Offline);
    assert!(!host.part_started("x", &module, 2, 2001, preference(&mut s, 2001)));
    assert!(!host.part_started("off", &Value::Null, 0, 0, preference(&mut s, 2010)));
    let plain = json!({});
    assert!(host.part_started("y", &plain, 2, 1, preference(&mut s, 2100)));
    let first = host.current("y").unwrap().emotion["joy"];
    assert!(host.part_started("y", &plain, 2, 1, preference(&mut s, 2101)));
    assert!((host.current("y").unwrap().emotion["joy"] - first * 1.5).abs() < 0.0001);
}
