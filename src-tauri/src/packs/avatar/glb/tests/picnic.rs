//! Run the public v3 author kit against synthetic animations, including
//! a real clip zero and a projected VRM hand without shipping a model.
use super::{add_motion, encode, humanoid, triangle};
use crate::packs::{Kind, Packs};
use serde_json::json;
use std::{fs, path::Path};
use tempfile::tempdir;

fn model(format: &str) -> Vec<u8> {
    let (mut doc, mut bin) = triangle();
    add_motion(&mut doc, &mut bin);
    if format == "glb" {
        doc["nodes"][0]["name"] = json!("hand");
    } else {
        let (rig, _, _) = humanoid();
        for field in ["nodes", "scenes", "extensions"] {
            doc[field] = rig[field].clone();
        }
        doc["extensions"]["VRMC_vrm"]["meta"]
            .as_object_mut()
            .unwrap()
            .remove("thumbnailImage");
    }
    encode(&doc.to_string(), &bin)
}

#[test]
fn picnic_model_samples_bind_the_documented_contact_on_the_first_clip() {
    let home = tempdir().unwrap();
    let kit = Path::new(env!("CARGO_MANIFEST_DIR")).join("../schemas/picnic");
    let packs = Packs::new(home.path().into());
    let mut actors = Vec::new();
    for format in ["glb", "vrm"] {
        let folder = tempdir().unwrap();
        let root = folder.path();
        for name in ["manifest.json", "actions.json"] {
            fs::copy(kit.join(name), root.join(name)).unwrap();
        }
        for name in ["appearance.json", "bindings.json"] {
            fs::copy(kit.join(format).join(name), root.join(name)).unwrap();
        }
        fs::write(root.join(format!("actor.{format}")), model(format)).unwrap();
        let id = packs.stage(root, Kind::Folder).unwrap().info.pack_id;
        packs.finish(&id, true).unwrap();
        actors.push((id, format));
    }
    drop(packs);
    let packs = Packs::new(home.path().into());
    for (id, format) in actors {
        let key = format!("{id}/picnic:snack");
        let card = packs.shortcut_item(&key).unwrap();
        assert_eq!(card.pack_id.as_ref(), Some(&id));
        assert_eq!(card.source_kind, "pack");
        let plan = json!(packs
            .atomic_plan(&id, "picnic:bite", false, None, Some(&id))
            .unwrap());
        assert_eq!(plan["model"]["type"], format);
        assert_eq!(plan["candidates"], json!([]));
        let slot = &plan["modelBinding"]["slots"][0];
        assert_eq!(slot["action"], "picnic:bite");
        let clip = &slot["clips"][0];
        assert_eq!(clip["index"], 0);
        assert_eq!(clip["cut"]["inMs"], 100);
        assert_eq!(clip["cut"]["outMs"], 1300);
        let markers = &clip["cut"]["markers"];
        assert_eq!(markers[0]["atMs"], 500);
        assert_eq!(markers[1]["atMs"], 900);
        let (key, name) = if format == "glb" {
            ("node", "hand")
        } else {
            ("bone", "rightHand")
        };
        assert_eq!(markers[0][key], name);
        assert_eq!(markers[1][key], name);
    }
}
