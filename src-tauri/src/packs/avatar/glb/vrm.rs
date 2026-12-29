use super::{get, list, number, Check, Details, Value, REF};
use std::collections::BTreeSet;

const LICENSE: &str = "https://vrm.dev/licenses/1.0/";
const META: &str = "VRM 缺少名称、作者或有效的 1.0 使用条件";
const HUMANOID: &str = "VRM 必需的人形骨骼缺失或重复";

fn permissions(meta: &Value, info: &mut Details) -> Check<()> {
    if meta["licenseUrl"] != LICENSE {
        return Err(META);
    }
    let text = |v: &Value| {
        v.as_str()
            .filter(|s| !s.trim().is_empty() && s.len() <= 512)
            .map(str::to_owned)
            .ok_or(META)
    };
    info.title = text(&meta["name"])?;
    info.authors = list(meta, "authors")?
        .iter()
        .map(text)
        .collect::<Check<_>>()?;
    if !(1..=32).contains(&info.authors.len()) {
        return Err(META);
    }
    if let Some(version) = meta.get("version") {
        info.version = text(version)?;
    }
    // Keep only model terms, never turn license identifiers into requests.
    info.license = LICENSE.into();
    for key in [
        "copyrightInformation",
        "avatarPermission",
        "allowExcessivelyViolentUsage",
        "allowExcessivelySexualUsage",
        "commercialUsage",
        "allowPoliticalOrReligiousUsage",
        "allowAntisocialOrHateUsage",
        "creditNotation",
        "allowRedistribution",
        "modification",
        "otherLicenseUrl",
    ] {
        if let Some(item) = meta.get(key) {
            let value = match item {
                Value::Bool(flag) => flag.to_string(),
                Value::String(s) if s.len() <= 2048 => s.clone(),
                _ => return Err(META),
            };
            info.license.push_str(&format!("\n{key} = {value}"));
        }
    }
    Ok(())
}

fn humanoid(ext: &Value, nodes: &[Value]) -> Check<()> {
    let bones = ext["humanoid"]["humanBones"].as_object().ok_or(HUMANOID)?;
    let mut used = BTreeSet::new();
    for bone in bones.values() {
        get(nodes, &bone["node"])?;
        if !used.insert(number(&bone["node"])?) {
            return Err(HUMANOID);
        }
    }
    for key in [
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
    ] {
        if !bones.contains_key(key) {
            return Err(HUMANOID);
        }
    }
    Ok(())
}

fn expressions(doc: &Value, ext: &Value, info: &mut Details) -> Check<()> {
    let mut names = BTreeSet::new();
    for key in ["preset", "custom"] {
        let Some(set) = ext["expressions"].get(key) else {
            continue;
        };
        for (name, item) in set.as_object().ok_or(REF)? {
            if name.is_empty()
                || name.len() > 128
                || !names.insert(name)
                || names.len() > 128
                || !item.is_object()
            {
                return Err("VRM 表情名称无效、重复或超过 128 个");
            }
            for bind in list(item, "morphTargetBinds")? {
                let node = get(list(doc, "nodes")?, &bind["node"])?;
                let mesh = get(list(doc, "meshes")?, &node["mesh"])?;
                for p in list(mesh, "primitives")? {
                    get(list(p, "targets")?, &bind["index"])?;
                }
            }
            for group in ["materialColorBinds", "textureTransformBinds"] {
                for bind in list(item, group)? {
                    get(list(doc, "materials")?, &bind["material"])?;
                }
            }
            info.expressions.push(name.clone());
        }
    }
    Ok(())
}

fn secondary(doc: &Value, nodes: &[Value]) -> Check<()> {
    let spring = &doc["extensions"]["VRMC_springBone"];
    let colliders = list(spring, "colliders")?;
    let groups = list(spring, "colliderGroups")?;
    for collider in colliders {
        get(nodes, &collider["node"])?;
    }
    for group in groups {
        for id in list(group, "colliders")? {
            get(colliders, id)?;
        }
    }
    for chain in list(spring, "springs")? {
        if let Some(center) = chain.get("center") {
            get(nodes, center)?;
        }
        for joint in list(chain, "joints")? {
            get(nodes, &joint["node"])?;
        }
        for id in list(chain, "colliderGroups")? {
            get(groups, id)?;
        }
    }
    for node in nodes {
        let constraint = &node["extensions"]["VRMC_node_constraint"]["constraint"];
        for kind in ["roll", "aim", "rotation"] {
            if let Some(rule) = constraint.get(kind) {
                get(nodes, &rule["source"])?;
            }
        }
    }
    Ok(())
}

pub(super) fn inspect<'a>(
    doc: &Value,
    ext: &Value,
    info: &mut Details,
    images: &[&'a [u8]],
) -> Check<Option<&'a [u8]>> {
    if ext["specVersion"] != "1.0" {
        return Err("仅支持 VRM 1.0");
    }
    let meta = &ext["meta"];
    info.version = "1.0".into();
    permissions(meta, info)?;
    let nodes = list(doc, "nodes")?;
    humanoid(ext, nodes)?;
    expressions(doc, ext, info)?;
    secondary(doc, nodes)?;
    meta.get("thumbnailImage")
        .map(|id| get(images, id).copied())
        .transpose()
}
