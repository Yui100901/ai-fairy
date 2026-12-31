use super::*;
use crate::{
    adapters::chat::tests::{captured_turn, local, remember},
    core::{chat, Recovery},
    test_paths::tempdir,
};
use serde_json::{json, Value};
use std::fs;
use tempfile::TempDir;

struct House {
    profiles: Profiles,
    packs: Packs,
    memory: Memory,
    root: TempDir,
}
impl House {
    fn new() -> Self {
        let root = tempdir().unwrap();
        let path = root.path().to_path_buf();
        Self {
            profiles: Profiles::open(path.clone()),
            packs: Packs::new(path.clone()),
            memory: Memory::new(path),
            root,
        }
    }
    fn current(&self) -> Snapshot {
        self.profiles.store().unwrap().snapshot.clone()
    }
    fn change(&self, edit: Value) -> Snapshot {
        self.profiles
            .change_roster(
                self.current().config.roster_revision,
                serde_json::from_value(edit).unwrap(),
                &self.packs,
                &self.memory,
            )
            .unwrap()
    }
    fn reopen(&mut self) {
        self.profiles = Profiles::open(self.root.path().into());
        self.profiles.sync_private(&self.memory);
        assert_eq!(self.current().status, Status::Ready);
    }
    fn new_pet(&self) -> PetId {
        self.change(json!({"type":"create","name":"同名","appearance":"codex"}))
            .config
            .pets
            .last()
            .unwrap()
            .id
    }
}

#[test]
fn desktop_names_match_active_card_ids_across_moves_and_disabling() {
    let h = House::new();
    let a = h.new_pet();
    let title = |id| {
        h.profiles
            .desktop_pets()
            .into_iter()
            .find(|(i, _)| *i == id)
            .unwrap()
            .1
    };
    let visual = |id| serde_json::to_value(h.profiles.visual(id).unwrap()).unwrap();
    assert_eq!(title(a), "同名");
    assert!(visual(a).get("displayId").is_none());
    let b = h.new_pet();
    let id = a.as_str();
    let suffix = &id[id.len() - 8..];
    assert_eq!(title(a), format!("同名 · {suffix}"));
    assert_eq!(visual(a)["displayId"], suffix);
    assert_eq!(visual(a)["name"], "同名");
    assert_ne!(title(a), title(b));
    let previous = title(a);
    h.change(json!({"type":"move","petId":b,"index":0}));
    assert_eq!(title(a), previous);
    h.change(json!({"type":"enable","petId":b,"enabled":false}));
    assert_eq!(title(a), "同名");
    assert!(visual(a).get("displayId").is_none());
    h.change(json!({"type":"enable","petId":b,"enabled":true}));
    assert_eq!(title(a), previous);
    h.change(json!({"type":"remove","petId":b}));
    assert_eq!(title(a), "同名");
}

#[test]
fn desktop_names_resolve_matching_suffixes_and_keep_builtin_ids() {
    let h = House::new();
    let a = PetId::parse("pet-111111111111111111111111abcd1234").unwrap();
    let b = PetId::parse("pet-222222222222222222222222abcd1234").unwrap();
    {
        let mut store = h.profiles.store().unwrap();
        let pets = &mut store.snapshot.config.pets;
        let mut copy = pets[0].clone();
        for id in [a, b] {
            copy.id = id;
            pets.push(copy.clone());
        }
    }
    let names = h.profiles.desktop_pets();
    let find = |id| names.iter().find(|(i, _)| *i == id).unwrap().1.as_str();
    assert_eq!(find(PetId::Codex), "小白 · codex");
    for id in [a, b] {
        assert_eq!(find(id), format!("小白 · {}", id.as_str()));
    }
}

#[test]
fn ordered_roster_roundtrips_without_windows_and_rejects_stale_or_malformed_edits() {
    let mut h = House::new();
    for id in PetId::TEMPLATES {
        h.change(json!({"type":"remove","petId":id}));
    }
    let mut ids = Vec::new();
    for n in 0..=10 {
        if n > 0 {
            ids.push(h.new_pet());
        }
        if matches!(n, 0 | 1 | 3 | 5 | 10) {
            h.reopen();
            let snapshot = h.current();
            let pets = &snapshot.config.pets;
            assert_eq!(pets.len(), n);
            assert_eq!(snapshot.groups.len(), n);
            for (p, id) in pets.iter().zip(&ids) {
                assert_eq!(p.id, *id);
                assert_eq!(p.runtime, Provider::Unbound);
                assert_eq!(p.chat.choice.mode, chat::Mode::Off);
                assert!(p.enabled && p.account_ref.is_none() && !p.chat.authorized);
            }
        }
    }
    let a = ids[3];
    let b = ids[4];
    h.profiles
        .store()
        .unwrap()
        .edit(b, Some(0), |p| {
            p.name = "星光".into();
            p.appearance = Provider::Antigravity;
            Ok(())
        })
        .unwrap();
    h.change(json!({"type":"move","petId":b,"index":0}));
    let snapshot = h.change(json!({"type":"remove","petId":a}));
    assert!(h
        .profiles
        .change_roster(
            snapshot.config.roster_revision - 1,
            RosterEdit::Remove { pet_id: b },
            &h.packs,
            &h.memory
        )
        .is_err());
    assert!(h.profiles.visual(a).is_err());
    assert!(!ids.contains(&h.new_pet()));
    h.reopen();
    let snapshot = h.current();
    assert_eq!(snapshot.config.pets[0].id, b);
    assert_eq!(snapshot.config.pet(b).name, "星光");
    assert_eq!(snapshot.config.pet(b).appearance, Provider::Antigravity);
    assert!(snapshot.config.find(a).is_none());
    for bad in [
        "",
        "pet-1",
        "pet-aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa/",
        "pet-C0000000000000000000000000000000",
        "main",
    ] {
        assert!(serde_json::from_value::<PetId>(json!(bad)).is_err());
    }
    let path = h.root.path().join("profiles.json");
    let data = fs::read(&path).unwrap();
    fs::write(&path, b"another writer").unwrap();
    assert!(h
        .profiles
        .change_roster(
            snapshot.config.roster_revision,
            RosterEdit::Remove { pet_id: b },
            &h.packs,
            &h.memory
        )
        .is_err());
    assert!(!h.memory.retired().unwrap().contains(b.as_str()));
    assert_eq!(h.current(), snapshot);
    fs::write(path, data).unwrap();
}

#[test]
fn revocation_record_is_removed_only_after_the_identity_is_retired() {
    let h = House::new();
    let id = h.new_pet();
    let record = h
        .root
        .path()
        .join(format!("chat-revoked-{}.json", id.as_str()));
    fs::write(&record, b"3").unwrap();
    let file = h.root.path().join("profiles.json");
    let original = fs::read(&file).unwrap();
    fs::write(&file, b"another writer").unwrap();
    assert!(h
        .profiles
        .change_roster(
            h.current().config.roster_revision,
            RosterEdit::Remove { pet_id: id },
            &h.packs,
            &h.memory,
        )
        .is_err());
    assert!(!h.memory.retired().unwrap().contains(id.as_str()));
    assert_eq!(fs::read(&record).unwrap(), b"3");
    fs::write(&file, original).unwrap();
    h.change(json!({"type":"remove","petId":id}));
    assert!(h.memory.retired().unwrap().contains(id.as_str()));
    assert!(!record.exists());
}

#[test]
fn tombstones_win_over_a_restored_backup_or_an_interrupted_profile_publish() {
    let mut h = House::new();
    let id = h.new_pet();
    let other = h.new_pet();
    let file = h.root.path().join("profiles.json");
    let stale = fs::read(&file).unwrap();
    h.memory.retire(id.as_str()).unwrap();
    h.reopen();
    assert!(!h.profiles.active_instance(id));
    assert!(h.profiles.active_instance(other));
    fs::write(h.root.path().join("profiles.backup.json"), stale).unwrap();
    fs::write(file, b"broken").unwrap();
    h.profiles = Profiles::open(h.root.path().into());
    h.profiles
        .store()
        .unwrap()
        .recover(Recovery::Backup)
        .unwrap();
    h.profiles.sync_private(&h.memory);
    assert!(h.current().config.find(id).is_none());
    assert!(h.profiles.active_instance(other));
}

fn shared_work(h: &House) -> (String, Value) {
    let pack = h.packs.fixture_id();
    let work = json!({"id":"fox","name":"同名","appearance":"codex","packId":pack,"scale":1.2,"shortcuts":["ball"],
        "persona":{"style":"公开模板"},"behavior":{"idleSeconds":45},"dialogue":{"voice":"line","idleSeconds":90}});
    h.profiles
        .edit_studio(
            &h.packs,
            0,
            serde_json::from_value(json!({"type":"save","work":work})).unwrap(),
        )
        .unwrap();
    let create = json!({"type":"create","name":"同名","appearance":"codex","workId":"fox","studioRevision":1});
    (pack, create)
}

#[tokio::test]
async fn same_pack_same_name_independent_settings_private_context_and_loopback_requests() {
    let mut h = House::new();
    let (server, service) = local().await;
    let sessions = Sessions::default();
    let (pack, create) = shared_work(&h);
    let a = h.change(create.clone()).config.pets[3].id;
    let b = h.change(create.clone()).config.pets[4].id;
    assert_ne!(a, b);
    for id in [a, b] {
        let p = h.current().config.pet(id).clone();
        assert_eq!(p.pack_id.as_ref(), Some(&pack));
        assert_eq!(p.behavior.unwrap().idle_seconds, Some(45));
        assert_eq!(h.memory.load(id.as_str(), true).unwrap().revision, 0);
    }
    remember(&h.memory, a.as_str(), "队长", "无糖茶");
    remember(&h.memory, b.as_str(), "老师", "热可可");
    h.profiles.sync_private(&h.memory);
    {
        let mut store = h.profiles.store().unwrap();
        let mut next = store.snapshot.clone();
        next.config.chat.default_service_id = Some(service.service_id.clone());
        next.config.chat.services.push(service);
        for id in [a, b] {
            next.config.require_mut(id).unwrap().chat.choice.mode = chat::Mode::Inherit;
        }
        next.config
            .require_mut(b)
            .unwrap()
            .behavior
            .as_mut()
            .unwrap()
            .idle_seconds = Some(60);
        let mut bound = store.commit(next, false).unwrap();
        for id in [a, b] {
            bound.config.require_mut(id).unwrap().chat.authorized = true;
        }
        store.commit(bound, false).unwrap();
        let (grouped, _) = store
            .edit_group(
                a,
                0,
                serde_json::from_value(json!({"type":"compose","count":2,"mode":"free"})).unwrap(),
            )
            .unwrap();
        assert_eq!(grouped.groups[&a].copies.len(), 1);
        assert!(grouped.groups[&b].copies.is_empty());
    }
    h.change(json!({"type":"move","petId":b,"index":0}));
    h.reopen();
    assert_eq!(
        h.current()
            .config
            .pet(b)
            .behavior
            .as_ref()
            .unwrap()
            .idle_seconds,
        Some(60)
    );
    assert!(h.current().groups[&a].copies.is_empty());
    let mut n = 0;
    for (id, model, own, address, other) in [
        (a, "local-model", "无糖茶", "队长", "热可可"),
        (b, "local-model", "热可可", "老师", "无糖茶"),
        (a, "new-a", "无糖茶", "队长", "热可可"),
        (b, "new-b", "热可可", "老师", "无糖茶"),
    ] {
        if model != "local-model" {
            let mut store = h.profiles.store().unwrap();
            let mut next = store.snapshot.clone();
            next.config.require_mut(id).unwrap().chat.choice.model = Some(model.into());
            let mut bound = store.commit(next, false).unwrap();
            assert!(!bound.config.pet(id).chat.authorized);
            bound.config.require_mut(id).unwrap().chat.authorized = true;
            store.commit(bound, false).unwrap();
        }
        let generation = h.current().config.pet(id).chat.generation;
        n += 1;
        let body = captured_turn(
            &server,
            &h.profiles,
            &h.memory,
            &sessions,
            (id.as_str(), generation, model),
            n,
        )
        .await;
        assert_eq!(body["model"], model);
        let sent = body.to_string();
        assert!(
            sent.contains(own)
                && sent.contains(address)
                && !sent.contains(other)
                && !sent.contains("公开模板")
        );
    }
    let copied = h.change(json!({"type":"copy","petId":a,"name":"同名"}));
    let copy = copied.config.pets.last().unwrap();
    assert_eq!(copy.pack_id, Some(pack));
    assert!(
        copy.grant.is_none() && !copy.chat.authorized && copy.chat.choice.mode == chat::Mode::Off
    );
    assert_eq!(h.memory.load(copy.id.as_str(), false).unwrap().revision, 0);
    h.change(json!({"type":"enable","petId":a,"enabled":false}));
    assert!(!h.profiles.active_instance(a));
    h.change(json!({"type":"enable","petId":a,"enabled":true}));
    assert_eq!(
        h.memory.load(a.as_str(), true).unwrap().facts[0].text,
        "无糖茶"
    );
    h.change(json!({"type":"remove","petId":a}));
    let replacement = h.change(create).config.pets.last().unwrap().id;
    assert_ne!(a, replacement);
    assert_eq!(
        h.memory.load(replacement.as_str(), false).unwrap().revision,
        0
    );
    let generation = h.current().config.pet(b).chat.generation;
    let sent = captured_turn(
        &server,
        &h.profiles,
        &h.memory,
        &sessions,
        (b.as_str(), generation, "new-b"),
        n + 1,
    )
    .await
    .to_string();
    assert!(sent.contains("热可可") && !sent.contains("无糖茶"));
    for file in ["profiles.json", "profiles.backup.json"] {
        let bytes = fs::read_to_string(h.root.path().join(file)).unwrap();
        for marker in ["队长", "无糖茶", "老师", "热可可"] {
            assert!(!bytes.contains(marker));
        }
    }
}

#[test]
fn model_view_is_copied_independently_when_creating_from_work_or_another_pet() {
    let mut h = House::new();
    for id in PetId::TEMPLATES {
        h.change(json!({"type":"remove","petId":id}));
    }
    let pack = h.packs.mixed_glb_fixture();
    let settings = json!({
        "packId":pack, "mode":"2d", "lightweight":true,
        "view":{"yaw":-80.0,"zoom":1.2,"x":0.25,"y":-0.25},
        "clips":{"idle":0,"touched":null}
    });
    let work = json!({"id":"one","name":"小星","appearance":"codex","packId":pack,
        "modelSettings":settings,"scale":1.0,"shortcuts":[],"dialogue":{"voice":"line","idleSeconds":90}});
    h.profiles
        .edit_studio(
            &h.packs,
            0,
            serde_json::from_value(json!({"type":"save","work":work})).unwrap(),
        )
        .unwrap();
    let create = |edit| h.change(edit).config.pets.last().unwrap().id;
    let a = create(json!({
        "type":"create","name":"星","appearance":"codex","workId":"one","studioRevision":1
    }));
    let b = create(json!({"type":"copy","name":"月","petId":a}));
    let c = create(json!({
        "type":"create","name":"光","appearance":"codex","packId":pack,"modelSettings":settings
    }));
    h.reopen();
    for id in [a, b, c] {
        let pet = h.current().config.pet(id).clone();
        assert_eq!(serde_json::to_value(pet.model_settings).unwrap(), settings);
        assert!(pet.previous_look.is_none());
        assert_eq!(pet.runtime, Provider::Unbound);
    }
    h.profiles
        .store()
        .unwrap()
        .edit(a, Some(0), |pet| {
            pet.apply(serde_json::from_value(json!({"modelSettings":null})).unwrap())
        })
        .unwrap();
    h.reopen();
    let current = h.current();
    assert!(current.config.pet(a).model_settings.is_none());
    assert!(current.config.pet(b).model_settings.is_some());
    assert_eq!(
        current.config.pet(b).model_settings,
        current.config.pet(c).model_settings
    );
}

#[test]
fn cross_525_same_pack_and_preset_keep_private_traits_and_touch_after_reopening() {
    use crate::core::NetworkStrip;
    use ai_fairy::{
        psychology::{
            self,
            state::{apply_template, resolve, Host, MindEvent},
            touch::Touch,
        },
        social::Temperament,
    };
    let mut h = House::new();
    let (pack, create) = shared_work(&h);
    let a = h.change(create.clone()).config.pets.last().unwrap().id;
    let b = h.change(create).config.pets.last().unwrap().id;
    assert_ne!(a, b);
    let mut shared: Value = serde_json::from_str(include_str!(
        "../../../../schemas/psychology/slow-warmup.json"
    ))
    .unwrap();
    shared["traits"]["courage"] = json!(90);
    shared["behavior"] = json!({"patience":13,"comfort":2,"anger":0.4});
    let preset = psychology::Preset {
        name: "共享起点".into(),
        module: shared,
        history: vec![],
    };
    let database = h.root.path().join("isolated-minds.sqlite");
    {
        let mut minds = psychology::Store::open(&database).unwrap();
        for id in [a, b] {
            assert_eq!(h.current().config.pet(id).pack_id.as_ref(), Some(&pack));
            let mut copy = apply_template(&minds.read(id.as_str()), &preset, false);
            if id == a {
                copy.local["traits"]["courage"] = json!(20);
                copy.local["overrides"] = json!({
                    "patience":{"mode":"fixed","value":7},"anger":{"mode":"fixed","value":0.85},
                    "comfort":{"mode":"fixed","value":1},"chance":{"mode":"off"}
                });
            }
            minds
                .save(id.as_str(), 0, true, copy.module, Some(copy.local))
                .unwrap();
        }
        let mut profiles = h.profiles.store().unwrap();
        let revision = profiles.snapshot.config.pet(a).revision;
        profiles
            .edit_profile(
                a,
                revision,
                serde_json::from_value(json!({"packId":null,"networkStrip":"always"})).unwrap(),
                |_, _| Ok(()),
            )
            .unwrap();
    }
    h.change(json!({"type":"move","petId":b,"index":0}));
    h.reopen();
    let minds = psychology::Store::open(&database).unwrap();
    let mut host = Host::default();
    for id in [a, b] {
        let snapshot = minds.active(id.as_str()).unwrap();
        assert_eq!(snapshot.module.as_ref(), Some(&preset.module));
        let resolved = resolve(snapshot, &Value::Null);
        let module = &resolved["module"];
        let pet = h.current().config.pet(id).clone();
        assert_eq!(pet.pack_id.is_none(), id == a);
        assert_eq!(pet.network_strip == NetworkStrip::Always, id == a);
        assert_eq!(resolved["settings"]["chance"]["off"], id == a);
        let event = MindEvent::new(id.as_str(), "lift.shake.confirmed", "lift-1", 0);
        host.report(&event, module, snapshot.revision, 0, &Value::Null)
            .unwrap();
        let fear = host.current(id.as_str()).unwrap().emotion["fear"];
        assert!((fear - if id == a { 50.7 } else { 23.4 }).abs() < 1e-7);
        let mut touch = Touch::default();
        let mut draws = 0;
        let mut feed = |at, kind| {
            touch
                .feed(
                    at,
                    kind,
                    &Value::Null,
                    module,
                    snapshot,
                    Temperament::Calm,
                    || {
                        draws += 1;
                        0.849
                    },
                )
                .unwrap()
        };
        for i in 1..=7 {
            let state = feed(i * 300, "touch.poke.confirmed");
            assert_eq!(state["locked"], id == a && i == 7);
            assert_eq!(state["anger"], if id == a { 0.85 } else { 0.4 });
            if i == 7 && id == a {
                assert_eq!(state["mood"], "angry");
            }
        }
        let head = feed(2400, "pet.head");
        assert_eq!(head["mood"] == "soothed", id == a);
        assert_eq!(draws, usize::from(id == a));
    }
}
