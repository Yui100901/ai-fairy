use super::*;
fn choose(m: &Value, opts: &Value) -> Value {
    let mut host = Host::simulation(initial("a", m, 1, 0), 5);
    host.report(&idle("e", 0), m, 1, 0, opts).unwrap()["decision"].take()
}

#[test]
fn published_slow_warmup_fixture_matches_strength_probabilities_and_choices() {
    let mut m: Value = serde_json::from_str(include_str!(
        "../../../../../schemas/psychology/slow-warmup.json"
    ))
    .unwrap();
    let mut host = Host::default();
    let event = MindEvent::new("a", "lift.shake.confirmed", "shock", 0);
    host.report(&event, &m, 1, 0, &Value::Null).unwrap();
    for (t, fear, p, chosen) in [
        (0, 50.7, 0.7392, "observe"),
        (30_000, 12.675, 0.2245, "play"),
    ] {
        let result = host
            .report(
                &idle(&format!("idle{t}"), t),
                &m,
                1,
                t,
                &json!({"seedRandom":0.5}),
            )
            .unwrap();
        near(host.current("a").unwrap().emotion["fear"], fear);
        let d = &result["decision"];
        assert_eq!(d["chosen"]["intentId"], chosen);
        assert!((number(&d["candidates"][0]["conditional"], 0.) - p).abs() < 0.0001);
    }
    m["appraisal"][0]["effects"][0]["multiply"]
        .as_array_mut()
        .unwrap()
        .push(json!(
            {"field":"relationship.trust","points":[[0,1],[100,0.3]]}
        ));
    for (options, expected) in [
        (Value::Null, 50.7),
        (json!({"relationship":{"trust":0}}), 50.7),
        (json!({"relationship":{"trust":100}}), 15.21),
    ] {
        let mut host = Host::default();
        host.report(&event, &m, 1, 0, &options).unwrap();
        near(host.current("a").unwrap().emotion["fear"], expected);
    }
}

#[test]
fn intent_weights_normalize_before_variants_and_zero_probability_never_draws() {
    let mut m = recipe();
    m["needs"] = json!({});
    m["intents"] = json!([
        {"id":"a","on":"pet.idle","weight":50,"expression":"play"},
        {"id":"b","on":"pet.idle","weight":30,"expression":"play"},
        {"id":"c","on":"pet.idle","weight":20,"preference":2,"expression":"more"}
    ]);
    m["expressions"]
        .as_array_mut()
        .unwrap()
        .push(json!({"id":"more","variants":[
        {"sourceId":"builtin","actionId":"core:idle","weight":1},
        {"sourceId":"builtin","actionId":"core:happy","weight":3}]}));
    let opts = json!({"chance":0.4,"seedRandom":0.3});
    let d = choose(&m, &opts);
    let c = &list(&d["candidates"])[2..];
    near(
        c.iter().map(|v| number(&v["conditional"], 0.)).sum(),
        1. / 3.,
    );
    near(
        c.iter().map(|v| number(&v["probability"], 0.)).sum(),
        2. / 15.,
    );
    near(d["quiet"].as_f64().unwrap(), 0.6);
    assert_eq!(d["chosen"]["intentId"], "c");
    let zero = choose(&m, &json!({"chance":0,"seedRandom":-1}));
    assert_eq!(zero["reason"], "quiet");
    assert!(zero.get("draw").is_none());
    let blocked = choose(&m, &json!({"blocked":"busy"}));
    assert_eq!(blocked["reason"], "busy");
    let empty = choose(&m, &json!({"targets":[]}));
    assert_eq!(empty["reason"], "empty");
    assert!(empty.get("draw").is_none());
    let preaccepted = choose(&m, &json!({"chance":0,"upstreamAccepted":true}));
    assert_eq!(preaccepted["reason"], "selected");
    let inherited = choose(&m, &json!({"inheritedChance":0.8,"silentWeight":120}));
    near(number(&inherited["chance"], 0.), 0.4);
}

#[test]
fn capability_filter_precedes_priority_and_deduplicates_resolved_targets_only_per_intent() {
    let mut m = recipe();
    m["intents"].as_array_mut().unwrap().extend([
        json!({"id":"rest","on":"pet.idle","weight":10,"expression":"play"}),
        json!({"id":"top","on":"pet.idle","weight":1,"expression":"play","priority":20}),
        json!({"id":"never","on":"pet.idle","weight":0,"expression":"play","priority":30}),
    ]);
    m["expressions"][0]["variants"][0]["allowFallback"] = json!(true);
    m["expressions"][0]["variants"]
        .as_array_mut()
        .unwrap()
        .extend([
            json!({"sourceId":"builtin","actionId":"core:idle","weight":3}),
            json!({"sourceId":"builtin","actionId":"core:happy","weight":1}),
        ]);
    let d = choose(
        &m,
        &json!({"blockedIntents":{"top":"budget"},"targets":[
            {"sourceId":"builtin","actionId":"core:playing","actual":{"sourceId":"builtin","actionId":"core:idle"}},
            {"sourceId":"builtin","actionId":"core:idle"},
            {"sourceId":"builtin","actionId":"core:happy","actual":{"sourceId":"builtin","actionId":"core:idle"}}
        ]}),
    );
    assert_eq!(list(&d["candidates"]).len(), 2);
    assert_eq!(d["candidates"][0]["intentId"], "play");
    assert_eq!(d["candidates"][1]["intentId"], "rest");
    for reason in ["duplicate", "fallback-denied", "budget", "weight"] {
        assert!(list(&d["excluded"]).iter().any(|v| v["reason"] == reason));
    }
    m["dependencies"] = json!([{"sourceId":"builtin","major":2,"actions":["core:idle"]}]);
    let d = choose(
        &m,
        &json!({"targets":[{"sourceId":"builtin","major":1,"actionId":"core:idle"}]}),
    );
    assert_eq!(d["reason"], "empty");
    assert!(list(&d["excluded"])
        .iter()
        .any(|v| v["reason"] == "dependency-version"));
}

#[test]
fn fixed_weight_skips_utility_and_extreme_temperature_stays_finite() {
    let mut m = recipe();
    m["intents"][0]["score"] = json!([{"field":"traits.courage","points":[[0,100],[100,100]]}]);
    m["intents"][0]["fixedWeight"] = json!(2);
    m["intents"]
        .as_array_mut()
        .unwrap()
        .push(json!({"id":"other","on":"pet.idle","weight":1,"expression":"play"}));
    let d = choose(&m, &json!({"temperature":1e-300}));
    near(number(&d["candidates"][0]["conditional"], 0.), 2. / 3.);
    m["intents"][0]["fixedWeight"] = Value::Null;
    let d = choose(&m, &json!({"temperature":1e-300}));
    near(number(&d["candidates"][0]["conditional"], 0.), 1.);
    near(number(&d["candidates"][1]["conditional"], -1.), 0.);
    assert_eq!(
        choose(&m, &json!({"temperature":0}))["reason"],
        "temperature"
    );
}

#[test]
fn live_decisions_keep_native_scores_rejections_and_public_resources_only() {
    let mut module = recipe();
    module["intents"][0]["preference"] = json!(1.5);
    module["intents"][0]["score"] = json!([{"field":"traits.courage","points":[[0,2],[100,2]]}]);
    module["intents"].as_array_mut().unwrap().push(json!({
        "id":"later","on":"pet.idle","weight":1,"expression":"play","priority":-1}));
    module["expressions"][0]["variants"] = json!([
        {"sourceId":"builtin","actionId":"core:playing","allowFallback":true,"weight":1,
            "lineTag":"private-tag"},
        {"sourceId":"builtin","actionId":"core:happy","weight":1}
    ]);
    let opts = json!({"tracking":true,"temperature":0.75,"seedRandom":0.1,"targets":[
        {"sourceId":"builtin","actionId":"core:playing",
            "actual":{"sourceId":"builtin","actionId":"core:idle","lineId":"private-line","clipId":"private-clip"}}
    ]});
    let mut host = Host::default();
    let offer = host
        .report(&idle("first", 0), &module, 7, 0, &opts)
        .unwrap();
    let row = json!(host.view("a", 0, 7, true).traces.back().unwrap());
    assert_eq!(row["metrics"]["temperature"], 0.75);
    assert_eq!(row["metrics"]["draw"], 0.1);
    let first = &row["rows"][0];
    assert_eq!(first["metrics"]["preference"], 1.5);
    assert_eq!(first["metrics"]["chosen"], 1.0);
    assert_eq!(first["metrics"]["fallback"], 1.0);
    assert_eq!(
        first["metrics"]["utility"],
        offer["decision"]["chosen"]["utility"]
    );
    assert_eq!(first["terms"][0]["field"], "traits.courage");
    assert_eq!(first["terms"][0]["score"], 2.0);
    assert_eq!(first["requested"]["actionId"], "core:playing");
    assert_eq!(first["actual"]["actionId"], "core:idle");
    assert!(!row.to_string().contains("private"));
    for reason in ["priority", "unavailable"] {
        assert!(list(&row["rows"]).iter().any(|r| r["reason"] == reason));
    }
    let id = offer["decision"]["decisionId"].as_str().unwrap();
    host.ack("a", &module, 7, 1, id, "playing", &opts).unwrap();
    host.report(&idle("next", 50), &module, 7, 50, &opts)
        .unwrap();
    let row = json!(host.view("a", 50, 7, true).traces.back().unwrap());
    assert!(list(&row["rows"])
        .iter()
        .any(|r| r["reason"] == "cooldown" && r["metrics"]["remainingMs"] == 151.0));
}

#[test]
fn capped_live_decisions_keep_the_last_winner_in_order_and_disclose_truncation() {
    let mut module = recipe();
    module["needs"] = json!({});
    module["intents"] = json!((0..110)
        .map(|i| json!({"id":format!("intent-{i}"),
        "on":"pet.idle","weight":1,"expression":"play"}))
        .collect::<Vec<_>>());
    let mut host = Host::default();
    host.report(
        &idle("wide", 0),
        &module,
        7,
        0,
        &json!({"tracking":true,"seedRandom":0.999}),
    )
    .unwrap();
    let decision = json!(host.view("a", 0, 7, true).traces.back().unwrap());
    assert!(decision.to_string().len() <= 16_384);
    let rows = list(&decision["rows"]);
    assert!(rows.len() <= 64);
    assert_eq!(rows[0]["id"], "intent-0");
    assert_eq!(rows.last().unwrap()["id"], "intent-109");
    assert_eq!(decision["metrics"]["omitted"], (110 - rows.len()) as f64);
}
