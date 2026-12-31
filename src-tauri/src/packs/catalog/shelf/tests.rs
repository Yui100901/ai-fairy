use super::*;
use serde_json::json;
use tempfile::tempdir;

impl Shelf {
    fn draft(&mut self, library: Library) -> Result<(), String> {
        let hash = self
            .disk
            .read(&self.disk.draft_path(&library.id)?)
            .ok()
            .map(|bytes| digest(&bytes));
        self.save_document(
            Document {
                library,
                bindings: vec![],
            },
            hash.as_deref(),
        )
        .map(|_| ())
    }
    fn validate(&mut self, id: &str) -> Result<Review, String> {
        let packs = Packs::new(self.disk.root.parent().unwrap().to_owned());
        self.validate_document(id, &packs, None)
    }
}

fn sample() -> Library {
    serde_json::from_str(include_str!(
        "../../../../../schemas/ai-fairy-actions-v1.sample.json"
    ))
    .unwrap()
}
fn single(id: &str, version: u64) -> Library {
    let mut lib = sample();
    lib.id = id.into();
    lib.revision = version;
    lib.atoms.truncate(1);
    lib.atoms[0].fallback = None;
    lib.composites.clear();
    lib.rules.clear();
    lib
}
fn dependent() -> Library {
    let mut lib = sample();
    lib.id = "tea".into();
    lib.atoms.remove(0);
    lib.dependencies = vec![actions::Requirement {
        source_id: "food".into(),
        major: 1,
        actions: vec!["picnic:bite".into()],
    }];
    lib
}
fn submit(shelf: &mut Shelf, lib: Library) {
    let id = lib.id.clone();
    shelf.draft(lib).unwrap();
    let review = shelf.validate(&id).unwrap();
    shelf.publish(&review.token).unwrap()
}
fn demo(shelf: &Shelf, id: &str) -> Vec<String> {
    shelf
        .compiled
        .query(
            shelf.revision(),
            CatalogFilter {
                source_id: Some(id.into()),
                entry: Some("demo".into()),
                ..Default::default()
            },
        )
        .items
        .into_iter()
        .map(|item| item.entry.action_id)
        .collect()
}
#[test]
fn builtin_appearance_indexes_only_declared_available_fallbacks_and_requires_consent() {
    use ai_fairy::psychology::{
        scene::{SceneIndex, Scenes},
        state::{Host, MindEvent},
    };
    use serde_json::Value;
    let dir = tempdir().unwrap();
    let packs = Packs::new(dir.path().into());
    let mut tea = single("tea", 1);
    tea.dependencies.push(actions::Requirement {
        source_id: "builtin".into(),
        major: 1,
        actions: vec!["core:tired".into()],
    });
    let atom = &mut tea.atoms[0];
    atom.id = "tea:rest".into();
    atom.fallback = Some("core:tired".into());
    let mut preview = atom.clone();
    preview.id = "tea:preview".into();
    preview.entries = vec!["demo".into()];
    let mut missing = atom.clone();
    missing.id = "tea:missing".into();
    missing.fallback = None;
    let mut hidden = atom.clone();
    hidden.id = "tea:hidden".into();
    tea.hidden.push(hidden.id.clone());
    tea.atoms.extend([preview, missing, hidden]);
    submit(&mut packs.shelf().unwrap(), tea);

    let (revision, _, targets) = packs
        .scene_assets("codex", "classic", &Value::Null)
        .unwrap();
    let candidates = targets.as_array().unwrap();
    assert!(candidates.iter().any(|t| t["sourceId"] == "builtin"
        && t["actionId"] == "core:tired"
        && t["actual"].is_null()));
    let tea: Vec<_> = candidates
        .iter()
        .filter(|t| t["sourceId"] == "tea")
        .collect();
    assert_eq!(tea.len(), 1);
    assert_eq!(tea[0]["actionId"], "tea:rest");
    assert_eq!(
        tea[0]["actual"],
        json!({"sourceId":"tea","actionId":"core:tired"})
    );

    // Use the real index, including source/major checks, in the production selector.
    let choose = |declared: bool, allowed: bool| {
        let mut module = json!({"behavior":{"chance":1},
            "intents":[{"id":"rest","on":"pet.idle","expression":"rest","weight":1}],
            "expressions":[{"id":"rest","variants":[{"sourceId":"tea","actionId":"tea:rest","weight":1,"allowFallback":allowed}]}]});
        if declared {
            module["dependencies"] = json!([{"sourceId":"tea","major":1,"actions":["tea:rest"]}]);
        }
        let event = MindEvent::new("codex", "pet.idle", "idle", 90_000);
        let options = json!({"targets":targets,"catalogRevision":revision});
        Host::default()
            .report(&event, &module, 1, 90_000, &options)
            .unwrap()["decision"]
            .take()
    };
    let plan = choose(true, true);
    assert_eq!(plan["chosen"]["variant"]["actionId"], "tea:rest");
    assert_eq!(plan["chosen"]["target"], tea[0]["actual"]);
    for (decision, reason) in [
        (choose(false, true), "undeclared-action"),
        (choose(true, false), "fallback-denied"),
    ] {
        assert!(decision["chosen"].is_null());
        assert_eq!(decision["excluded"][0]["reason"], reason);
    }
    // Old single-pet rules share the same capability index and retain their
    // own explicit permission when the psychology module is disabled.
    for allowed in [false, true] {
        let mut scenes = Scenes::default();
        let index = SceneIndex {
            revision,
            profile: json!({"seconds":90}),
            targets: targets.clone(),
            rules: json!([{"ruleId":"test:idle","sourceId":"tea","actionId":"tea:rest","event":"pet.idle",
                "weight":1,"enabled":true,"allowFallback":allowed}]),
            ..Default::default()
        };
        scenes.install(index, &Value::Null, 0);
        let mut module = Value::Null;
        let result = scenes.prepare("pet.idle", 90_000, &Value::Null, &mut module);
        if !allowed {
            assert!(result.is_err());
            continue;
        }
        assert!(!result.unwrap());
        let mut plan = json!({});
        scenes.scene("pet.idle", 90_000, &Value::Null, &mut plan, || 0.);
        assert_eq!(plan["chosen"]["target"], tea[0]["actual"]);
    }
}

#[test]
fn read_only_builtin_and_independent_entry_revisions() {
    let dir = tempdir().unwrap();
    let p = Packs::new(dir.path().into());
    let mut shelf = p.shelf().unwrap();
    let entries = demo(&shelf, "builtin");
    assert_eq!(
        entries.iter().filter(|s| s.starts_with("social:")).count(),
        15
    );
    assert_eq!(
        entries
            .iter()
            .filter(|s| s.starts_with("interaction:"))
            .count(),
        30 + 12
    );
    assert_eq!(entries.len(), 41 + 15 + 30 + 12);
    assert!(shelf.draft(single("builtin", 1)).is_err());
    assert!(shelf.draft(single("../escape", 1)).is_err());
    let base = shelf.revision();
    submit(&mut shelf, single("food", 1));
    let old = shelf
        .compiled
        .query(shelf.revision(), CatalogFilter::default());
    assert_eq!(old.revision, base + 1);
    assert_eq!(demo(&shelf, "food"), ["picnic:bite"]);
    let mut second = single("food", 2);
    second.hidden.push("picnic:bite".into());
    submit(&mut shelf, second);
    assert_eq!(shelf.revision(), base + 2);
    assert!(demo(&shelf, "food").is_empty());
    assert_eq!(old.items.len(), entries.len() + 1);
    assert!(old
        .items
        .iter()
        .any(|item| item.entry.action_id == "picnic:bite"));
    let mut third = single("food", 3);
    third.atoms.clear();
    submit(&mut shelf, third);
    assert_eq!(shelf.revision(), base + 3);
    assert!(demo(&shelf, "food").is_empty());
    assert!(shelf.switch("food", Some(99), base + 3).is_err());
    assert!(shelf.switch("food", Some(1), base + 2).is_err());
    shelf.switch("food", Some(1), base + 3).unwrap();
    assert_eq!(demo(&shelf, "food"), ["picnic:bite"]);
    drop(shelf);
    drop(p);
    let p = Packs::new(dir.path().into());
    let shelf = p.shelf().unwrap();
    assert_eq!(shelf.revision(), base + 4);
    assert_eq!(demo(&shelf, "food"), ["picnic:bite"]);
    assert_eq!(shelf.authors().unwrap().versions["food"], [1, 2, 3]);
}

#[test]
fn dependent_keys_relink_without_affecting_unrelated_actors() {
    let dir = tempdir().unwrap();
    let p = Packs::new(dir.path().into());
    let mut s = p.shelf().unwrap();
    submit(&mut s, single("food", 1));
    submit(&mut s, single("other", 1));
    submit(&mut s, dependent());
    let choices = s.compiled.query(
        s.revision(),
        CatalogFilter {
            action_id: Some("picnic:bite".into()),
            ..Default::default()
        },
    );
    assert_eq!(choices.items.len(), 2);
    assert_eq!(s.compiled.users("food")[0].id, "picnic:snack");
    let event = s.compiled.query(
        s.revision(),
        CatalogFilter {
            event: Some("pet.arrive".into()),
            ..Default::default()
        },
    );
    assert_eq!(event.items.len(), 1);
    let first = s.compiled.locks["tea"][0].clone();
    assert_eq!(first.version, 1);
    assert_eq!(first.content_sha256.len(), 64);
    let old = s.compiled.linked["tea"].clone();
    assert!(old.atoms.iter().any(|a| a.id == "picnic:bite"));
    let bad = |s: &Shelf| s.compiled.items["tea:picnic:snack"].reason.is_some();
    let mut incompatible = single("food", 2);
    incompatible.major = 2;
    submit(&mut s, incompatible);
    assert!(bad(&s));
    assert!(s.compiled.items["tea:picnic:arrive"].reason.is_some());
    assert!(s.compiled.items["tea:duet:pass-paper"].reason.is_none());
    assert_eq!(s.compiled.locks["tea"][0].version, 2);
    let revision = s.revision();
    s.switch("food", None, revision).unwrap();
    assert!(bad(&s));
    s.switch("food", Some(1), revision + 1).unwrap();
    assert!(!bad(&s));
    assert_eq!(s.compiled.locks["tea"][0], first);
    let mut cycle = single("food", 3);
    cycle.dependencies = vec![actions::Requirement {
        source_id: "tea".into(),
        major: 1,
        actions: vec!["picnic:snack".into()],
    }];
    s.draft(cycle).unwrap();
    assert!(s.validate("food").unwrap_err().contains("循环"));
    assert_eq!(old.atoms.len(), 3);
}
#[test]
fn changed_draft_or_import_and_failed_write_never_switch_snapshot() {
    let dir = tempdir().unwrap();
    let p = Packs::new(dir.path().into());
    let mut s = p.shelf().unwrap();
    let file = dir.path().join("actions.json");
    let raw = encoded(&single("food", 1)).unwrap();
    fs::write(&file, &raw).unwrap();
    let review = s.import(&file).unwrap();
    fs::write(&file, [raw.clone(), vec![b' ']].concat()).unwrap();
    assert!(s.publish(&review.token).is_err());
    let token = s.import(&file).unwrap().token;
    s.publish(&token).unwrap();
    assert!(s.publish(&token).is_err());
    assert_eq!(s.sources["food"].kind, "library");
    for invalid in [
        r#"{"id":"food","id":"secret"}"#,
        r#"{"runtime":"/local/path"}"#,
    ] {
        fs::write(&file, invalid).unwrap();
        assert!(s.import(&file).is_err())
    }
    let mut private = json!(single("food", 2));
    private["credential"] = json!("secret");
    fs::write(&file, serde_json::to_vec(&private).unwrap()).unwrap();
    assert!(s.import(&file).is_err());
    s.draft(single("food", 2)).unwrap();
    let review = s.validate("food").unwrap();
    let path = s.disk.draft_path("food").unwrap();
    fs::write(path, b"{}").unwrap();
    assert!(s.publish(&review.token).is_err());
    s.draft(single("food", 2)).unwrap();
    let review = s.validate("food").unwrap();
    let conflict = s.disk.root.join(SNAPSHOTS_DIR).join("food/2.json");
    fs::create_dir(conflict).unwrap();
    assert!(s.publish(&review.token).is_err());
    assert_eq!(s.sources["food"].library.revision, 1);
    assert_eq!(s.disk.index().unwrap(), s.index);
}
#[test]
fn standalone_exchange_preserves_declared_dependencies_not_local_state() {
    let dir = tempdir().unwrap();
    let store = Packs::new(dir.path().into());
    let revision = {
        let mut shelf = store.shelf().unwrap();
        submit(&mut shelf, single("food", 1));
        submit(&mut shelf, dependent());
        shelf.revision()
    };
    let transfer = tempdir().unwrap();
    assert!(store
        .write_public_actions(transfer.path(), "tea", revision - 1)
        .is_err());
    assert!(store
        .write_public_actions(transfer.path(), "builtin", revision)
        .is_err());
    assert!(fs::read_dir(transfer.path()).unwrap().next().is_none());
    let name = store
        .write_public_actions(transfer.path(), "tea", revision)
        .unwrap();
    let folder = transfer.path().join(name);
    let file = folder.join("actions.json");
    assert_eq!(fs::read_dir(folder).unwrap().count(), 1);
    // This comparison checks every field against the original public definition.
    // No extra links, contextual overrides or private metadata may be attached.
    assert_eq!(fs::read(&file).unwrap(), encoded(&dependent()).unwrap());
    let recipient = tempdir().unwrap();
    let other = Packs::new(recipient.path().into());
    let mut shelf = other.shelf().unwrap();
    let review = shelf.import(&file).unwrap();
    assert!(!review.warnings.is_empty());
    shelf.publish(&review.token).unwrap();
    let key = "tea:picnic:snack";
    assert!(shelf.compiled.items[key].reason.is_some());
    submit(&mut shelf, single("food", 1));
    assert!(shelf.compiled.items[key].reason.is_none());
    assert_eq!(shelf.compiled.locks["tea"][0].source_id, "food");
    assert_eq!(
        encoded(&shelf.sources["tea"].library).unwrap(),
        encoded(&dependent()).unwrap()
    );
}

#[test]
fn another_commit_or_modified_dependency_invalidates_review() {
    let dir = tempdir().unwrap();
    let p = Packs::new(dir.path().into());
    let mut s = p.shelf().unwrap();
    submit(&mut s, single("food", 1));
    s.draft(dependent()).unwrap();
    let review = s.validate("tea").unwrap();
    submit(&mut s, single("other", 1));
    assert!(s.publish(&review.token).is_err());
    let review = s.validate("tea").unwrap();
    fs::write(s.disk.root.join(SNAPSHOTS_DIR).join("food/1.json"), b"{}").unwrap();
    assert!(s.publish(&review.token).is_err());
    assert_eq!(s.sources["food"].library.revision, 1);
    assert!(!s.sources.contains_key("tea"));
}
