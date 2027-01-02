// Synthetic static controls with an open gap and two large, differently colored grips.
use super::*;
use serde_json::json;

fn flat() -> Vec<u8> {
    let mut pixels = Vec::new();
    for y in 0..160 {
        for x in 0..160 {
            let rgba: [u8; 4] = match (x, y) {
                (24..62, 18..66) => [255, 0, 0, 255],
                (98..136, 18..66) => [0, 0, 255, 255],
                (24..136, 66..145) => [0, 210, 110, 255],
                _ => [0; 4],
            };
            pixels.extend(rgba);
        }
    }
    let mut png = Vec::new();
    let mut encoder = png::Encoder::new(&mut png, 160, 160);
    encoder.set_color(png::ColorType::Rgba);
    encoder.set_depth(png::BitDepth::Eight);
    encoder
        .write_header()
        .unwrap()
        .write_image_data(&pixels)
        .unwrap();
    png
}

fn model() -> Vec<u8> {
    let mut bin = Vec::new();
    let mut accessors = Vec::new();
    let mut primitives = Vec::new();
    let mut materials = Vec::new();
    for (index, (l, r, b, t, color)) in [
        (-56f32, -18., 14., 62., [1., 0., 0., 1.]),
        (18., 56., 14., 62., [0., 0., 1., 1.]),
        (-56., 56., -65., 14., [0., 1., 0.35, 1.]),
    ]
    .into_iter()
    .enumerate()
    {
        accessors.push(json!({"bufferView":0,"byteOffset":bin.len(),"count":6,
            "componentType":5126,"type":"VEC3","min":[l,b,0],"max":[r,t,0]}));
        for (x, y) in [(l, b), (r, b), (r, t), (r, t), (l, t), (l, b)] {
            for n in [x, y, 0f32] {
                bin.extend(n.to_le_bytes());
            }
        }
        materials.push(json!({"pbrMetallicRoughness":{"baseColorFactor":color},
            "doubleSided":true,"extensions":{"KHR_materials_unlit":{}}}));
        primitives.push(json!({"attributes":{"POSITION":index},"material":index}));
    }
    let info = json!({"asset":{"version":"2.0","copyright":"Generated QA fixture"},
        "scene":0,"scenes":[{"nodes":[0]}],"nodes":[{"mesh":0}],
        "meshes":[{"primitives":primitives}],"extensionsUsed":["KHR_materials_unlit"],
        "buffers":[{"byteLength":bin.len()}],"bufferViews":[{"buffer":0,"byteLength":bin.len()}],
        "accessors":accessors,"materials":materials});
    let mut text = serde_json::to_vec(&info).unwrap();
    text.resize(text.len().next_multiple_of(4), b' ');
    let mut output = b"glTF\x02\0\0\0".to_vec();
    output.extend(((28 + text.len() + bin.len()) as u32).to_le_bytes());
    for (tag, data) in [(b"JSON", text), (b"BIN\0", bin)] {
        output.extend((data.len() as u32).to_le_bytes());
        output.extend(tag);
        output.extend(data);
    }
    output
}

pub(super) fn controls(spatial: bool) -> (Bundle, Scope) {
    let (mut bundle, _) = embedded().unwrap();
    assert_eq!(bundle.manifest.preset, "offline");
    bundle.manifest.release = ai_fairy::solo::scope::new_release().unwrap();
    let appearance = if spatial {
        bundle.append("model.glb", &model()).unwrap();
        bundle.append("view.json", b"{}").unwrap();
        json!({"model":{"type":"glb","src":"model.glb"}})
    } else {
        bundle.append("pet.png", &flat()).unwrap();
        json!({"assets":{"picture":{"type":"image","src":"pet.png"}},"actions":{"idle":["picture"]}})
    };
    let manifest =
        json!({"format":"ai-fairy","schemaVersion":3,"name":"QA","appearance":"appearance.json"});
    for (key, value) in [("manifest.json", manifest), ("appearance.json", appearance)] {
        bundle
            .append(key, &serde_json::to_vec(&value).unwrap())
            .unwrap();
    }
    let scope = Scope::verified(&bundle.manifest, &bundle.payload).unwrap();
    (bundle, scope)
}

#[test]
fn isolated_controls_are_valid_and_separate() {
    let mut previous = String::new();
    for spatial in [false, true] {
        let (bundle, scope) = controls(spatial);
        assert_ne!(previous, scope.identifier());
        previous = scope.identifier();
        let dir = tempfile::tempdir().unwrap();
        let contents = Content::open(&bundle, dir.path()).unwrap();
        let info = serde_json::to_value(contents.summary).unwrap();
        assert_eq!(info["hasFlat"], !spatial);
        assert_eq!(!info["model"].is_null(), spatial);
        assert!(info["packId"].is_string());
    }
}
