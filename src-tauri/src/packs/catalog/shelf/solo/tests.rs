use super::*;
use serde_json::json;

impl Packs {
    pub(crate) fn solo_publish_menu(&self, id: &str, version: u64) {
        let mut shelf = self.shelf().unwrap();
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("actions.json");
        let mut publish = |lib: Value| {
            fs::write(&file, lib.to_string()).unwrap();
            let token = shelf.import(&file).unwrap().token;
            shelf.publish(&token).unwrap();
        };
        publish(json!({
            "format":"ai-fairy-actions","version":1,"id":"oven","revision":version,
            "atoms":[{"id":"picnic:bite","name":"咬一口","tags":[],"entries":["shortcut","rule"],
                "durationMs":1200,"markers":[]}],
            "composites":[],"rules":[]
        }));
        if version > 1 {
            return;
        }
        publish(json!({
            "format":"ai-fairy-actions","version":1,"id":"cafe","revision":1,
            "dependencies":[{"sourceId":"oven","major":1,"actions":["picnic:bite"]}],
            "atoms":[],"rules":[],
            "composites":[{"id":"picnic:meal","name":"下午茶","tags":[],"entries":["rule","shortcut"],"slots":1,
                "segments":[{"id":"eat","startMs":0,"durationMs":1200,
                    "steps":[{"id":"bite","atMs":0,"durationMs":1200,"kind":"body","action":"picnic:bite","slot":0}]}]}]
        }));
        let mut next = shelf.index.clone();
        let mut rule:RuleOverride=serde_json::from_value(json!({
            "petId":"codex","appearanceId":id,"ruleId":"local:idle","sourceId":"cafe","actionId":"picnic:meal",
            "enabled":true,"event":"pet.idle","priority":10,"weight":1,"order":0,"cooldownMs":0,"afterMs":0
        })).unwrap();
        next.rules.push(rule.clone());
        rule.rule_id = "local:friend".into();
        rule.condition = Some("near".into());
        next.rules.push(rule);
        shelf.update(next).unwrap();
    }

    pub(crate) fn solo_revoke_menu(&self) {
        let mut shelf = self.shelf().unwrap();
        let revision = shelf.revision();
        shelf.switch("oven", None, revision).unwrap()
    }

    pub(crate) fn solo_disable_binding(&self, id: &str) {
        let mut shelf = self.shelf().unwrap();
        let mut next = shelf.index.clone();
        next.layers.push(Layer {
            pet_id: "codex".into(),
            appearance_id: id.into(),
            source_id: id.into(),
            action_id: "picnic:bite".into(),
            work: false,
            candidates: None,
        });
        shelf.update(next).unwrap();
    }
}

#[test]
fn solo_rejects_a_hidden_second_slot_and_demo_only_action() {
    let mut lib = actions::validate_json(include_str!(
        "../../../../../../schemas/ai-fairy-actions-v1.sample.json"
    ))
    .unwrap();
    lib.composites.clear();
    lib.rules.clear();
    lib.atoms.truncate(2);
    lib.atoms[0].fallback = None;
    assert!(single(&lib).unwrap_err().contains("仅供演示"));
    lib.atoms.truncate(1);
    lib.composites.push(serde_json::from_value(json!({
        "id":"solo:secret","slots":1,"name":"分支","tags":[],"entries":["shortcut"],
        "segments":[
            {"id":"main","startMs":0,"durationMs":1000,"steps":[
                {"kind":"body","action":"picnic:bite","slot":0,"id":"one","atMs":0,"durationMs":1000}
            ]},
            {"id":"other","startMs":1000,"durationMs":1000,"steps":[
                {"kind":"body","action":"picnic:bite","slot":1,"id":"two","atMs":0,"durationMs":1000}
            ]}
        ]
    })).unwrap());
    let error = single(&lib).unwrap_err();
    assert!(error.contains("other") && error.contains("two"), "{error}");
    let steps = &mut lib.composites[0].segments[1].steps;
    steps[0].slot = Some(0);
    for toy in ["cookie", "star"] {
        steps.push(
            serde_json::from_value(json!({
                "kind":"prop","slot":0,"id":toy,"atMs":250,"durationMs":500
            }))
            .unwrap(),
        );
    }
    assert!(single(&lib).unwrap_err().contains("一件手持道具"));
}

#[test]
fn timed_choices_survive_the_solo_snapshot_with_both_reachable_targets() {
    let mut lib = actions::validate_json(include_str!(
        "../../../../../../schemas/ai-fairy-actions-v1.story.json"
    ))
    .unwrap();
    assert!(single(&lib).unwrap_err().contains("永久角色"));
    lib.composites.truncate(1);
    let mut selected = empty(&lib);
    compiler::include(&mut selected, &lib, "picnic:snack", &mut BTreeSet::new()).unwrap();
    let loaded = actions::validate_json(&serde_json::to_string(&selected).unwrap()).unwrap();
    single(&loaded).unwrap();
    let parts = &loaded.composites[0].segments;
    let options = &parts[0].choice.as_ref().unwrap().options;
    assert_eq!(options.len(), 2);
    assert_eq!(options[1].target, parts[2].id);
    let mut failed = loaded;
    failed.composites[0].segments[2].steps[0].action = Some("picnic:missing".into());
    assert!(single(&failed).unwrap_err().contains("hidden → keep"));
}
