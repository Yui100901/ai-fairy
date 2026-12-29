use super::{buffers::Accessor, get, list, number, optional, Check, Clip, Value, REF};
use std::collections::BTreeSet;

const GEOMETRY: &str = "模型只支持有效三角网格，单场景最多 300000 个三角形";
const GRAPH: &str = "模型节点层级重复、成环或深度超过 128";
const MOTION: &str = "动画无效或超过 128 段、单段 600 秒、总计 500000 个关键帧";

fn texture_refs(value: &Value, textures: &[Value]) -> Check<()> {
    if let Some(items) = value.as_object() {
        for (name, item) in items {
            if name.ends_with("Texture") {
                get(textures, &item["index"])?;
            } else {
                texture_refs(item, textures)?;
            }
        }
    }
    Ok(())
}

fn mesh_counts(doc: &Value, data: &[Accessor<'_>]) -> Check<Vec<usize>> {
    let materials = list(doc, "materials")?;
    if materials.len() > 128 {
        return Err("模型材质超过 128 个");
    }
    for material in materials {
        texture_refs(material, list(doc, "textures")?)?;
    }
    let mut total = 0;
    let mut counts = vec![];
    for mesh in list(doc, "meshes")? {
        let mut count = 0;
        for p in list(mesh, "primitives")? {
            if optional(p, "mode", 4)? != 4 {
                return Err(GEOMETRY);
            }
            if let Some(index) = p.get("material") {
                get(materials, index)?;
            }
            let attrs = &p["attributes"];
            let vertices = get(data, &attrs["POSITION"])?;
            if vertices.components != 3 || vertices.component_type != 5126 {
                return Err(GEOMETRY);
            }
            let targets = list(p, "targets")?;
            if targets.len() > 128 {
                return Err("单网格变形目标超过 128 个");
            }
            for set in std::iter::once(attrs).chain(targets) {
                for idx in set.as_object().ok_or(REF)?.values() {
                    if get(data, idx)?.count != vertices.count {
                        return Err(GEOMETRY);
                    }
                }
            }
            let indices = p.get("indices").map(|v| get(data, v)).transpose()?;
            let n = indices.map_or(vertices.count, |i| i.count);
            if !n.is_multiple_of(3) || n / 3 > 300_000 - total {
                return Err(GEOMETRY);
            }
            if let Some(accessor) = indices {
                accessor.check_indices(vertices.count)?;
            }
            count += n / 3;
            total += n / 3;
        }
        if count == 0 {
            return Err(GEOMETRY);
        }
        counts.push(count);
    }
    Ok(counts)
}

fn skins(doc: &Value, nodes: &[Value], data: &[Accessor<'_>]) -> Check<()> {
    let mut bones = 0;
    for skin in list(doc, "skins")? {
        let joints = list(skin, "joints")?;
        bones += joints.len();
        if joints.is_empty() || bones > 512 {
            return Err("缺少骨骼或总数超过 512 根");
        }
        for idx in joints {
            get(nodes, idx)?;
        }
        if let Some(idx) = skin.get("skeleton") {
            get(nodes, idx)?;
        }
        if let Some(idx) = skin.get("inverseBindMatrices") {
            let matrices = get(data, idx)?;
            if matrices.components != 16
                || matrices.count < joints.len()
                || matrices.component_type != 5126
            {
                return Err("骨骼矩阵无效");
            }
        }
    }
    Ok(())
}

pub(super) fn scene<'a>(doc: &'a Value, data: &[Accessor<'_>]) -> Check<&'a Value> {
    let nodes = list(doc, "nodes")?;
    if nodes.len() > 2048 {
        return Err("模型节点超过 2048 个");
    }
    let triangles = mesh_counts(doc, data)?;
    skins(doc, nodes, data)?;
    let mut parents = vec![None; nodes.len()];
    for (i, node) in nodes.iter().enumerate() {
        if let Some(id) = node.get("mesh") {
            get(&triangles, id)?;
        }
        if let Some(id) = node.get("camera") {
            get(list(doc, "cameras")?, id)?;
        }
        if let Some(id) = node.get("skin") {
            get(list(doc, "skins")?, id)?;
        }
        for child in list(node, "children")? {
            let parent = parents.get_mut(number(child)?).ok_or(REF)?;
            if parent.replace(i).is_some() {
                return Err(GRAPH);
            }
        }
    }
    // Check unused subtrees too. Loader implementations can prepare scenes
    // other than the default eagerly, including nodes outside that scene.
    for &first in &parents {
        let mut at = first;
        let mut depth = 0;
        while let Some(parent) = at {
            depth += 1;
            if depth > 128 {
                return Err(GRAPH);
            }
            at = parents[parent];
        }
    }
    let scenes = list(doc, "scenes")?;
    let selected = optional(doc, "scene", 0)?;
    let mut visits = 0;
    for (i, scene) in scenes.iter().enumerate() {
        let mut roots = BTreeSet::new();
        let mut stack = vec![];
        for index in list(scene, "nodes")? {
            let n = number(index)?;
            if parents.get(n).ok_or(REF)?.is_some() || !roots.insert(n) {
                return Err(GRAPH);
            }
            stack.push(n);
        }
        let mut total = 0;
        while let Some(n) = stack.pop() {
            visits += 1;
            if visits > 8192 {
                return Err("模型场景实例过多");
            }
            let node = &nodes[n];
            if let Some(id) = node.get("mesh") {
                total += get(&triangles, id)?;
                if total > 300_000 {
                    return Err(GEOMETRY);
                }
            }
            for child in list(node, "children")? {
                stack.push(number(child)?);
            }
        }
        if i == selected && total == 0 {
            return Err("模型默认场景没有网格");
        }
    }
    scenes.get(selected).ok_or("缺少有效的默认场景")
}

fn sampler<'a>(
    item: &Value,
    data: &'a [Accessor<'a>],
) -> Check<(&'a Accessor<'a>, &'a Accessor<'a>, usize)> {
    let input = get(data, &item["input"])?;
    let output = get(data, &item["output"])?;
    let scale = match item.get("interpolation").map(Value::as_str) {
        None | Some(Some("LINEAR" | "STEP")) => 1,
        Some(Some("CUBICSPLINE")) => 3,
        _ => return Err(MOTION),
    };
    if output.component_type != 5126 {
        return Err(MOTION);
    }
    Ok((input, output, scale))
}

pub(super) fn animations(
    doc: &Value,
    data: &[Accessor<'_>],
    budget: &mut usize,
) -> Check<Vec<Clip>> {
    let items = list(doc, "animations")?;
    if items.len() > 128 {
        return Err(MOTION);
    }
    let mut clips = vec![];
    let mut keys = 0;
    for animation in items {
        let mut duration = 0f32;
        let samples = list(animation, "samplers")?;
        let channels = list(animation, "channels")?;
        if samples.is_empty() || channels.is_empty() {
            return Err(MOTION);
        }
        for sample in samples {
            let (input, _, _) = sampler(sample, data)?;
            keys += input.count;
            if keys > 500_000 {
                return Err(MOTION);
            }
            let mut previous = -1.0;
            for time in input.scalar()? {
                if !(0.0..=600.0).contains(&time) || time <= previous {
                    return Err(MOTION);
                }
                previous = time;
            }
            duration = duration.max(previous);
        }
        for channel in channels {
            let (input, output, scale) = sampler(get(samples, &channel["sampler"])?, data)?;
            super::buffers::charge(budget, 4 * (input.count + output.count * output.components))?;
            let target = &channel["target"];
            let node = get(list(doc, "nodes")?, &target["node"])?;
            let (components, multiplier) = match target["path"].as_str() {
                Some("translation" | "scale") => (3, 1),
                Some("rotation") => (4, 1),
                Some("weights") => {
                    let mesh = get(list(doc, "meshes")?, &node["mesh"])?;
                    let p = list(mesh, "primitives")?.first().ok_or(REF)?;
                    (1, list(p, "targets")?.len())
                }
                _ => return Err(MOTION),
            };
            if output.components != components
                || Some(output.count) != (input.count * scale).checked_mul(multiplier)
            {
                return Err(MOTION);
            }
        }
        let name = animation["name"].as_str().unwrap_or_default().to_owned();
        if name.chars().count() > 256 {
            return Err("动画名称过长");
        }
        clips.push(Clip {
            name,
            duration: duration.into(),
        });
    }
    Ok(clips)
}
