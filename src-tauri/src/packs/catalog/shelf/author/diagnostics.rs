//! Author checks mirror the stage scheduler. Unsupported capabilities remain
//! visible in the review so a creator can choose a different cast or fallback.
use super::*;

pub(super) fn review(doc: &Document) -> Result<Vec<String>, String> {
    let library = &doc.library;
    let mut warnings = Vec::new();
    for (i, atom) in library.atoms.iter().enumerate() {
        if atom.fallback.is_none()
            && !atom.id.starts_with("core:")
            && !atom.id.starts_with("duet:")
            && !doc
                .bindings
                .iter()
                .any(|b| b.action_id == atom.id && b.candidates.is_some())
        {
            warnings.push(format!(
                "$.atoms[{i}] · {} 未在本库绑定形象或回退，请核对角色包是否提供此动作",
                atom.name
            ));
        }
        let mut markers = BTreeSet::new();
        let mut last = None;
        for (j, m) in atom.markers.iter().enumerate() {
            if !markers.insert(&m.id)
                || m.at_ms >= atom.duration_ms
                || last.is_some_and(|t| t >= m.at_ms)
            {
                return Err(format!(
                    "$.atoms[{i}].markers[{j}] · 标记须有唯一编号并在动作结束前依次出现"
                ));
            }
            last = Some(m.at_ms);
        }
    }
    for (i, group) in library.composites.iter().enumerate() {
        for (j, part) in group.segments.iter().enumerate() {
            let path = format!("$.composites[{i}].segments[{j}]");
            if j == 0 && part.start_ms != 0 {
                return Err(format!("{path}.startMs · 第一段须从 0 毫秒开始"));
            }
            let mut conditions = BTreeSet::new();
            for (k, edge) in part.next.iter().enumerate() {
                let route = format!("{path}.next[{k}]");
                if edge
                    .when
                    .as_deref()
                    .is_some_and(|value| value != "near" && !value.starts_with("v1:"))
                    || !conditions.insert(&edge.when)
                {
                    return Err(format!(
                        "{route}.when · 仅支持默认、指针靠近、概率和关系分支，条件不能重复"
                    ));
                }
                if group.segments.iter().any(|s| {
                    s.id == edge.id && s.start_ms < part.start_ms.saturating_add(part.duration_ms)
                }) {
                    return Err(format!("{route}.id · 目标段必须在当前段结束后开始"));
                }
            }
            let mut tracks: BTreeMap<_, Vec<_>> = BTreeMap::new();
            let mut ids = BTreeSet::new();
            for (k, step) in part.steps.iter().enumerate() {
                let path = format!("{path}.steps[{k}]");
                if !ids.insert(&step.id) {
                    return Err(format!("{path}.id · 本段步骤编号重复"));
                }
                if step.duration_ms == 0 || step.at_ms >= part.duration_ms {
                    return Err(format!("{path}.atMs · 请在分段内设置正时长的动作"));
                }
                if step.at_ms.saturating_add(step.duration_ms) > part.duration_ms {
                    warnings.push(format!("{path} · 分段结束时会截断该轨道"));
                }
                match step.kind.as_str() {
                    "body" | "dialogue" if step.slot.is_none() => {
                        return Err(format!("{path}.slot · 请选择角色"))
                    }
                    "body" if step.action.is_none() => {
                        return Err(format!("{path}.action · 请选择原子动作"))
                    }
                    "prop" | "dialogue" => {
                        let slot = if step.kind == "prop" { None } else { step.slot };
                        let track = tracks.entry((slot, &step.kind)).or_default();
                        let end = step.at_ms.saturating_add(step.duration_ms);
                        if track
                            .iter()
                            .any(|&(start, stop)| start < end && step.at_ms < stop)
                        {
                            return Err(format!("{path} · 同一道具或同角色对白轨道不能重叠"));
                        }
                        track.push((step.at_ms, end));
                    }
                    "body" => {}
                    kind => warnings.push(format!("{path} · 请核对演示器是否支持 {kind} 能力")),
                }
            }
            if !part.steps.iter().any(|s| s.slot.is_some()) {
                return Err(format!("{path}.steps · 至少安排一位出场角色"));
            }
        }
    }
    for (i, rule) in library.rules.iter().enumerate() {
        if !matches!(
            rule.event.as_str(),
            "pet.summon" | "pet.head" | "pet.idle" | "pet.play" | "pet.land" | "pet.arrive"
        ) {
            return Err(format!("$.rules[{i}].event · 请使用已注册事件"));
        }
        if library.atoms.iter().any(|a| {
            a.id == rule.action
                && (a.required_slots.unwrap_or(1) != 1 || !a.entries.iter().any(|e| e == "rule"))
        }) || library.composites.iter().any(|c| {
            c.id == rule.action && (c.slots != 1 || !c.entries.iter().any(|e| e == "rule"))
        }) {
            warnings.push(format!(
                "$.rules[{i}].action · 目标未提供单宠规则入口，无法直接启用"
            ));
        }
    }
    Ok(warnings)
}
