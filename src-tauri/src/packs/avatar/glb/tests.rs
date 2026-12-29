mod install;
mod picnic;
use super::*;
use serde_json::json;

fn declaration(kind: ModelType) -> Declaration {
    Declaration {
        kind,
        src: String::new(),
        clips: BTreeMap::new(),
        view: View::default(),
    }
}

fn encode(text: &str, bin: &[u8]) -> Vec<u8> {
    let mut bytes = b"glTF\x02\0\0\0\0\0\0\0".to_vec();
    for (tag, data, pad) in [(b"JSON", text.as_bytes(), b' '), (b"BIN\0", bin, 0)] {
        let len = data.len().next_multiple_of(4);
        bytes.extend((len as u32).to_le_bytes());
        bytes.extend(tag);
        bytes.extend(data);
        bytes.resize(bytes.len() + len - data.len(), pad);
    }
    let size = (bytes.len() as u32).to_le_bytes();
    bytes[8..12].copy_from_slice(&size);
    bytes
}

fn triangle() -> (Value, Vec<u8>) {
    let doc = json!({
        "asset":{"version":"2.0","copyright":"Demo"}, "scenes":[{"nodes":[0],"name":"Triangle"}],
        "nodes":[{"mesh":0}], "meshes":[{"primitives":[{"attributes":{"POSITION":0}}]}],
        "buffers":[{"byteLength":36}], "bufferViews":[{"buffer":0,"byteLength":36}],
        "accessors":[{"count":3,"componentType":5126,"type":"VEC3","bufferView":0,
            "min":[0,0,0],"max":[1,1,0]}]
    });
    let bin = [0f32, 0., 0., 1., 0., 0., 0., 1., 0.]
        .into_iter()
        .flat_map(f32::to_le_bytes)
        .collect();
    (doc, bin)
}

fn add_motion(doc: &mut Value, bin: &mut Vec<u8>) {
    bin.extend([0f32, 1., 2.5].into_iter().flat_map(f32::to_le_bytes));
    doc["buffers"][0]["byteLength"] = json!(48);
    doc["bufferViews"]
        .as_array_mut()
        .unwrap()
        .push(json!({"buffer":0,"byteOffset":36,"byteLength":12}));
    doc["accessors"].as_array_mut().unwrap().push(json!({"bufferView":1,"componentType":5126,"type":"SCALAR","count":3,"min":[0],"max":[2.5]}));
    doc["animations"] = json!([{"samplers":[{"input":1,"output":0}],"channels":[{"sampler":0,"target":{"node":0,"path":"translation"}}]}]);
}

#[test]
fn static_and_animated_glb_retain_real_clip_indices_and_times() {
    let (mut doc, mut bin) = triangle();
    let mut model = declaration(ModelType::Glb);
    let (info, _) = inspect(&encode(&doc.to_string(), &bin), &model).unwrap();
    assert_eq!(info.title, "Triangle");
    assert_eq!(info.license, "Demo");
    assert!(info.animations.is_empty());
    add_motion(&mut doc, &mut bin);
    model.clips.insert("touched".into(), 0);
    let (info, _) = inspect(&encode(&doc.to_string(), &bin), &model).unwrap();
    assert_eq!(
        info.animations,
        [Clip {
            name: String::new(),
            duration: 2.5
        }]
    );
    model.clips.insert("idle".into(), 1);
    assert!(inspect(&encode(&doc.to_string(), &bin), &model).is_err());
    model.clips.clear();
    for t in [1.0f32, -10., 601., f32::NAN] {
        bin[44..].copy_from_slice(&t.to_le_bytes());
        assert!(inspect(&encode(&doc.to_string(), &bin), &model).is_err());
    }
}

#[test]
fn strict_container_and_references() {
    let (doc, bin) = triangle();
    let model = declaration(ModelType::Glb);
    let valid = encode(&doc.to_string(), &bin);
    for i in 0..valid.len() {
        assert!(inspect(&valid[..i], &model).is_err());
    }
    let repeated = doc.to_string().replacen('{', r#"{"scene":0,"scene":0,"#, 1);
    assert!(inspect(&encode(&repeated, &bin), &model).is_err());
    for (pointer, value) in [
        ("/asset/version", json!("1.0")),
        ("/buffers/0/byteLength", json!(40)),
        ("/bufferViews/0/byteLength", json!(35)),
        ("/accessors/0/count", json!(u64::MAX)),
        ("/meshes/0/primitives/0/attributes/POSITION", json!(1)),
        ("/nodes/0", json!({"mesh":0,"children":[0]})),
        ("/nodes", json!(vec![json!({}); 2049])),
        ("/nodes/0/mesh", json!(2)),
        (
            "/buffers/0",
            json!({"byteLength":36,"uri":"../not-read.bin"}),
        ),
    ] {
        let mut invalid = doc.clone();
        *invalid.pointer_mut(pointer).unwrap() = value;
        assert!(
            inspect(&encode(&invalid.to_string(), &bin), &model).is_err(),
            "{pointer}"
        );
    }
    for (field, value) in [
        (
            "images",
            json!([{"uri":"https://invalid.test/texture.png"}]),
        ),
        ("extensionsRequired", json!(["UNSUPPORTED"])),
        ("extensions", json!({"VRM":{}})),
        ("extras", json!({"script":"bad"})),
        ("textures", json!([{"source":0}])),
        ("materials", json!(vec![json!({}); 129])),
        ("skins", json!([{"joints":vec![0;513]}])),
    ] {
        let mut invalid = doc.clone();
        invalid[field] = value;
        assert!(
            inspect(&encode(&invalid.to_string(), &bin), &model).is_err(),
            "{field}"
        );
    }
}

fn humanoid() -> (Value, Vec<u8>, Vec<u8>) {
    let (mut doc, mut bin) = triangle();
    let mut bones = json!({});
    let mut nodes = vec![doc["nodes"][0].clone()];
    let names = [
        "hips",
        "spine",
        "head",
        "leftUpperLeg",
        "leftLowerLeg",
        "leftFoot",
        "rightUpperLeg",
        "rightLowerLeg",
        "rightFoot",
        "leftUpperArm",
        "leftLowerArm",
        "leftHand",
        "rightUpperArm",
        "rightLowerArm",
        "rightHand",
    ];
    for (i, key) in names.iter().enumerate() {
        bones[*key] = json!({"node":i});
        if i > 0 {
            nodes.push(json!({}));
        }
    }
    doc["nodes"] = json!(nodes);
    doc["scenes"][0]["nodes"] = json!((0..15).collect::<Vec<_>>());
    doc["extensions"] = json!({"VRMC_vrm":{
        "specVersion":"1.0", "humanoid":{"humanBones":bones},
        "meta":{"name":"Demo","authors":["Fixture"],"licenseUrl":"https://vrm.dev/licenses/1.0/",
            "allowRedistribution":false,"thumbnailImage":0}
    }});
    let png = crate::packs::decode::png(&image::RgbaImage::new(2, 2)).unwrap();
    bin.extend(&png);
    doc["buffers"][0]["byteLength"] = json!(bin.len());
    doc["bufferViews"]
        .as_array_mut()
        .unwrap()
        .push(json!({"buffer":0,"byteOffset":36,"byteLength":png.len()}));
    doc["images"] = json!([{"bufferView":1,"mimeType":"image/png"}]);
    (doc, bin, png)
}

#[test]
fn indexes_only_unambiguous_nodes_in_the_live_scene_and_real_humanoid_bones() {
    let (mut doc, bin, _) = humanoid();
    doc["nodes"][0]["name"] = json!("hand");
    doc["nodes"][1]["name"] = json!("hand");
    doc["nodes"][2]["name"] = json!("hair");
    doc["nodes"]
        .as_array_mut()
        .unwrap()
        .push(json!({"name":"outside"}));
    let data = encode(&doc.to_string(), &bin);
    let (_, _, joints) = inspect_model(&data, &declaration(ModelType::Vrm)).unwrap();
    assert!(joints.nodes.contains("hair"));
    assert!(!joints.nodes.contains("hand"));
    assert!(!joints.nodes.contains("outside"));
    assert!(joints.bones.contains("leftHand"));
    assert!(!joints.bones.contains("tail"));
}

#[test]
fn synthetic_vrm_metadata_requires_a_humanoid_and_preserves_terms_and_thumbnail() {
    let (doc, bin, png) = humanoid();
    let glb = encode(&doc.to_string(), &bin);
    assert!(inspect(&glb, &declaration(ModelType::Glb)).is_err());
    let model = declaration(ModelType::Vrm);
    let (info, image) = inspect(&glb, &model).unwrap();
    assert!(info.license.contains("allowRedistribution = false"));
    assert_eq!(info.authors, ["Fixture"]);
    assert_eq!(image.unwrap(), png);
    for pointer in [
        "/extensions/VRMC_vrm/humanoid/humanBones/head/node",
        "/extensions/VRMC_vrm/meta/thumbnailImage",
        "/extensions/VRMC_vrm/meta/licenseUrl",
        "/images/0/mimeType",
    ] {
        let mut invalid = doc.clone();
        *invalid.pointer_mut(pointer).unwrap() = json!(99);
        assert!(
            inspect(&encode(&invalid.to_string(), &bin), &model).is_err(),
            "{pointer}"
        );
    }
}

#[test]
fn repeated_geometry_and_bad_indices_are_rejected_before_rendering() {
    let (mut doc, mut bin) = triangle();
    let model = declaration(ModelType::Glb);
    bin.extend([0, 1, 2].repeat(300));
    doc["buffers"][0]["byteLength"] = json!(bin.len());
    doc["bufferViews"]
        .as_array_mut()
        .unwrap()
        .push(json!({"buffer":0,"byteOffset":36,"byteLength":900}));
    doc["accessors"]
        .as_array_mut()
        .unwrap()
        .push(json!({"bufferView":1,"componentType":5121,"type":"SCALAR","count":900}));
    doc["meshes"][0]["primitives"][0]["indices"] = json!(1);
    assert!(inspect(&encode(&doc.to_string(), &bin), &model).is_ok());
    bin[36] = 3;
    assert!(inspect(&encode(&doc.to_string(), &bin), &model).is_err());
    bin[36] = 0;
    doc["nodes"] = json!(vec![json!({"mesh":0}); 1001]);
    doc["scenes"][0]["nodes"] = json!((0..1001).collect::<Vec<_>>());
    assert!(inspect(&encode(&doc.to_string(), &bin), &model).is_err());
}

#[test]
fn only_decodable_embedded_images_are_allowed() {
    let (mut doc, mut bin) = triangle();
    let model = declaration(ModelType::Glb);
    let mut jpeg = std::io::Cursor::new(Vec::new());
    image::RgbImage::new(2, 2)
        .write_to(&mut jpeg, image::ImageFormat::Jpeg)
        .unwrap();
    bin.extend(jpeg.get_ref());
    doc["buffers"][0]["byteLength"] = json!(bin.len());
    doc["bufferViews"]
        .as_array_mut()
        .unwrap()
        .push(json!({"buffer":0,"byteOffset":36,"byteLength":jpeg.get_ref().len()}));
    doc["images"] = json!([{"bufferView":1,"mimeType":"image/jpeg"}]);
    doc["textures"] = json!([{"source":0}]);
    assert!(inspect(&encode(&doc.to_string(), &bin), &model).is_ok());
    doc["textures"][0]["source"] = json!(1);
    assert!(inspect(&encode(&doc.to_string(), &bin), &model).is_err());
    doc["textures"][0]["source"] = json!(0);
    doc["bufferViews"][1]["byteLength"] = json!(12);
    assert!(inspect(&encode(&doc.to_string(), &bin), &model).is_err());
}

#[test]
fn offline_matrix_agrees_with_native_inspection() {
    let dir = tempfile::tempdir().unwrap();
    let output = std::process::Command::new("node")
        .arg(concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/../scripts/generate-models.mjs"
        ))
        .arg(dir.path())
        .output()
        .unwrap();
    assert!(output.status.success());
    let folder = std::path::PathBuf::from(String::from_utf8(output.stdout).unwrap().trim());
    let read = |name: &str| std::fs::read(folder.join(name)).unwrap();
    let glb = declaration(ModelType::Glb);
    let still = inspect(&read("M01.glb"), &glb).unwrap().0;
    assert!(still.animations.is_empty());
    let animated = inspect(&read("M02.glb"), &glb).unwrap().0;
    assert_eq!(
        animated
            .animations
            .iter()
            .map(|clip| (clip.name.as_str(), clip.duration))
            .collect::<Vec<_>>(),
        [("Breathe", 2.0), ("Hop", 1.0), ("Hop", 1.5), ("", 3.0)]
    );
    let vrm = inspect(&read("M03.vrm"), &declaration(ModelType::Vrm))
        .unwrap()
        .0;
    assert_eq!(vrm.title, "Block Pilot");
    assert_eq!(vrm.expressions, ["happy"]);
    for n in 1..=7 {
        let name = format!("E{n:02}.glb");
        assert!(inspect(&read(&name), &glb).is_err(), "{name}");
    }
    for n in 4..=9 {
        let id = format!("M{n:02}");
        let appearance = serde_json::from_slice(&read(&format!("{id}/appearance.json"))).unwrap();
        let dir = folder.join(&id);
        let (_, spec) = crate::packs::avatar::declaration(&dir, &appearance).unwrap();
        if let Some(spec) = spec {
            let data = std::fs::read(dir.join(&spec.src)).unwrap();
            let meta = inspect(&data, &spec).unwrap().0;
            assert_eq!(
                meta.kind,
                if n == 9 {
                    ModelType::Vrm
                } else {
                    ModelType::Glb
                }
            );
        } else {
            assert_eq!(n, 8);
        }
    }
    install::round_trip_matrix(dir, &folder);
}
