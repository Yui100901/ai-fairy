//! Versioned, data-only action protocol shared by native validation and the web UI.
//! This module deliberately does not load media, touch windows, or execute scripts.
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, BTreeSet};

pub const FORMAT: &str = "ai-fairy-actions";
pub const VERSION: u32 = 1;
pub const MAX_ATOMS: usize = 256;
pub const MAX_COMPOSITES: usize = 128;
pub const MAX_RULES: usize = 256;
pub const MAX_SEGMENTS: usize = 16;
pub const MAX_STEPS: usize = 64;
pub const MAX_SLOTS: u8 = 3;
pub const MAX_PATH_MS: u32 = 60_000;
pub const ACTION_OPERATIONS: &[&str] = &[
    "catalog.query",
    "action.inspect",
    "session.start",
    "session.ack",
    "session.control",
    "library.validate",
    "library.publish",
    "binding.patch",
    "rule.patch",
];

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Library {
    pub format: String,
    pub version: u32,
    pub id: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub name: Option<String>,
    pub revision: u64,
    #[serde(default = "initial_major")]
    pub major: u32,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub dependencies: Vec<Requirement>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub hidden: Vec<String>,
    pub atoms: Vec<Atom>,
    pub composites: Vec<Composite>,
    pub rules: Vec<Rule>,
}

fn initial_major() -> u32 {
    1
}
#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Requirement {
    pub source_id: String,
    pub major: u32,
    pub actions: Vec<String>,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Atom {
    pub id: String,
    pub name: String,
    pub tags: Vec<String>,
    pub entries: Vec<String>,
    #[serde(default)]
    pub broadcast: bool,
    pub duration_ms: u32,
    pub markers: Vec<Marker>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub fallback: Option<String>,
    #[serde(default)]
    pub capabilities: Vec<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub required_slots: Option<u8>,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Marker {
    pub id: String,
    pub at_ms: u32,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Composite {
    pub id: String,
    pub name: String,
    pub tags: Vec<String>,
    pub entries: Vec<String>,
    pub slots: u8,
    pub segments: Vec<Segment>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub fallback: Option<String>,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Segment {
    pub id: String,
    pub start_ms: u32,
    pub duration_ms: u32,
    pub steps: Vec<Step>,
    #[serde(default)]
    pub next: Vec<Transition>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub choice: Option<TimedChoice>,
}
#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct TimedChoice {
    pub version: u8,
    pub slot: u8,
    pub question: String,
    pub at_ms: u32,
    pub duration_ms: u32,
    pub options: Vec<Answer>,
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        deserialize_with = "present"
    )]
    pub receive: Option<PropReceipt>,
}
fn present<'de, T: Deserialize<'de>, D: serde::Deserializer<'de>>(
    d: D,
) -> Result<Option<T>, D::Error> {
    T::deserialize(d).map(Some)
}
#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct PropReceipt {
    pub action: String,
    pub hotspot: String,
    pub option: String,
    pub at_ms: u32,
    pub duration_ms: u32,
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        deserialize_with = "present"
    )]
    pub idle_hotspot: Option<String>,
}
#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct Answer {
    pub id: String,
    pub label: String,
    pub target: String,
}

// Extend the existing event string with a closed, versioned grammar.
// It is data, never evaluated as an expression or a command.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Condition {
    Chance(u8),
    Bond(u8, u8, u8),
    Event,
}

pub fn condition(name: &str, slots: u8) -> Option<Condition> {
    if valid_local(name) {
        return Some(Condition::Event);
    }
    let number = |s: &str| s.parse::<u8>().ok().filter(|n| n.to_string() == s);
    match name.split(':').collect::<Vec<_>>().as_slice() {
        ["v1", "chance", p] => number(p)
            .filter(|p| (1..=100).contains(p))
            .map(Condition::Chance),
        ["v1", "bond", a, b, level] => {
            let (a, b, level) = (number(a)?, number(b)?, number(level)?);
            (a != b && a < slots.min(3) && b < slots.min(3) && matches!(level, 3 | 6))
                .then_some(Condition::Bond(a, b, level))
        }
        _ => None,
    }
}

fn branch_targets(
    part: &Segment,
    group: &Composite,
    path: &str,
    out: &mut Vec<Diagnostic>,
) -> Vec<String> {
    let extended = part.choice.is_some()
        || part
            .next
            .iter()
            .any(|e| e.when.as_deref().is_some_and(|w| w.starts_with("v1:")));
    let mut error = |field: &str, message: &str| {
        diagnostic(out, "invalid-branch", format!("{path}.{field}"), message)
    };
    let mut targets = Vec::new();
    let forward = |id: &str| {
        group
            .segments
            .iter()
            .any(|s| s.id == id && s.start_ms >= part.start_ms.saturating_add(part.duration_ms))
    };
    if extended && part.next.iter().filter(|e| e.when.is_none()).count() != 1 {
        error("next", "互动分段必须有一个默认出口");
    }
    let mut seen = BTreeSet::new();
    if part.next.len() > 16 {
        error("next", "同一段最多 16 条分支");
    }
    for (i, edge) in part.next.iter().enumerate() {
        targets.push(edge.id.clone());
        if !valid_local(&edge.id) || (extended && !forward(&edge.id)) {
            error(&format!("next[{i}].id"), "分支必须跳转到当前段结束后的分段");
        }
        if !seen.insert(&edge.when)
            || edge
                .when
                .as_deref()
                .is_some_and(|w| condition(w, group.slots).is_none())
        {
            error(&format!("next[{i}].when"), "分支条件无效或重复");
        }
    }
    if let Some(q) = &part.choice {
        let plain = |value: &str, length| {
            let lower = value.to_ascii_lowercase();
            label(value, length)
                && ![
                    "<",
                    ">",
                    "://",
                    "www.",
                    "javascript:",
                    "data:",
                    "mailto:",
                    "file:",
                ]
                .iter()
                .any(|x| lower.contains(x))
        };
        if q.version != 1 || !plain(&q.question, 96) {
            error(
                "choice.question",
                "限时选择须使用版本 1 和 1–96 字公开纯文本问题",
            );
        }
        if q.slot >= group.slots
            || !part
                .steps
                .iter()
                .any(|s| s.slot == Some(q.slot) && !s.optional)
        {
            error("choice.slot", "提问者须为本段出场的必选角色");
        }
        if q.duration_ms == 0 || q.at_ms.saturating_add(q.duration_ms) > part.duration_ms {
            error("choice.durationMs", "选择时段必须在本段时长内");
        }
        let mut ids = BTreeSet::new();
        if !(1..=3).contains(&q.options.len()) {
            error("choice.options", "请选择 1–3 个选项");
        }
        for (i, choice) in q.options.iter().enumerate() {
            targets.push(choice.target.clone());
            if !valid_local(&choice.id)
                || !ids.insert(&choice.id)
                || !plain(&choice.label, 24)
                || !forward(&choice.target)
            {
                error(
                    &format!("choice.options[{i}]"),
                    "选项须有唯一编号、1–24 字纯文本和有效的后继段",
                );
            }
        }
        if let Some(receive) = &q.receive {
            let zone = |id: &str| {
                (1..=64).contains(&id.len())
                    && id
                        .bytes()
                        .all(|c| c.is_ascii_alphanumeric() || matches!(c, b'-' | b'_'))
            };
            if group.slots != 1
                || !zone(&receive.hotspot)
                || receive.idle_hotspot.as_deref().is_some_and(|id| !zone(id))
            {
                error(
                    "choice.receive.hotspot",
                    "仅单宠剧情可绑定道具，请填写有效热区编号",
                );
            }
            if !ids.contains(&receive.option) {
                error("choice.receive.option", "签收选项不存在");
            }
            let start = receive.at_ms.max(q.at_ms);
            let end = receive.at_ms.saturating_add(receive.duration_ms);
            let close = end.min(q.at_ms.saturating_add(q.duration_ms));
            if end > part.duration_ms
                || !part.steps.iter().any(|step| {
                    step.kind == "body"
                        && step.slot == Some(0)
                        && step.action.as_ref() == Some(&receive.action)
                        && start.max(step.at_ms)
                            < close.min(step.at_ms.saturating_add(step.duration_ms))
                })
            {
                error(
                    "choice.receive.atMs",
                    "签收时段须在本段内，且与提问及指定身体动作同时出现",
                );
            }
        }
    }
    targets
}

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Transition {
    pub id: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub when: Option<String>,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Step {
    pub id: String,
    pub at_ms: u32,
    pub duration_ms: u32,
    pub kind: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub action: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub marker: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub slot: Option<u8>,
    #[serde(default)]
    pub optional: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub text: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub prop: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub route: Option<String>,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Rule {
    pub id: String,
    pub name: String,
    pub entries: Vec<String>,
    pub event: String,
    pub action: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub priority: Option<i32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub weight: Option<u16>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub cooldown_ms: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub after_ms: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub condition: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Diagnostic {
    pub code: &'static str,
    pub path: String,
    pub message: String,
}

fn diagnostic(
    out: &mut Vec<Diagnostic>,
    code: &'static str,
    path: impl Into<String>,
    message: impl Into<String>,
) {
    out.push(Diagnostic {
        code,
        path: path.into(),
        message: message.into(),
    });
}

fn valid_segment(value: &str) -> bool {
    !value.is_empty()
        && value.len() <= 32
        && value.bytes().enumerate().all(|(i, byte)| {
            (i == 0 && byte.is_ascii_lowercase())
                || (i > 0
                    && (byte.is_ascii_lowercase()
                        || byte.is_ascii_digit()
                        || byte == b'_'
                        || byte == b'-'))
        })
}

pub fn action_reference(key: &str) -> Result<(&str, &str), String> {
    let (source, action) = key.split_once('/').ok_or("需要指定动作来源")?;
    valid_source_id(source)?;
    if !valid_id(action) {
        return Err("动作编号无效".into());
    }
    Ok((source, action))
}

pub fn valid_source_id(value: &str) -> Result<(), String> {
    if value.is_empty()
        || value.len() > 64
        || value.starts_with('.')
        || value.ends_with('.')
        || !value.bytes().all(|byte| {
            byte.is_ascii_alphabetic()
                || byte.is_ascii_digit()
                || matches!(byte, b'-' | b'_' | b'.')
        })
    {
        return Err("动作来源 ID 不合法".into());
    }
    Ok(())
}

fn valid_id(value: &str) -> bool {
    let mut parts = value.split(':');
    parts.next().is_some_and(valid_segment)
        && parts.next().is_some_and(valid_segment)
        && parts.next().is_none()
}

fn valid_local(value: &str) -> bool {
    valid_segment(value)
}

fn entries_valid(entries: &[String], rule: bool) -> bool {
    !entries.is_empty()
        && entries.iter().all(|entry| {
            if rule {
                entry == "rule"
            } else {
                matches!(entry.as_str(), "demo" | "shortcut" | "rule")
            }
        })
}

fn add_reference(
    references: &mut BTreeMap<String, Vec<String>>,
    source: &str,
    target: Option<&String>,
) {
    if let Some(target) = target {
        references
            .entry(source.to_owned())
            .or_default()
            .push(target.clone());
    }
}

fn visit(
    source: &str,
    references: &BTreeMap<String, Vec<String>>,
    visiting: &mut BTreeSet<String>,
    visited: &mut BTreeSet<String>,
    diagnostics: &mut Vec<Diagnostic>,
) {
    if visiting.contains(source) {
        diagnostic(
            diagnostics,
            "cycle",
            format!("$.actions[{source}]"),
            "动作引用不能形成循环",
        );
        return;
    }
    if !visited.insert(source.to_owned()) {
        return;
    }
    visiting.insert(source.to_owned());
    for target in references.get(source).into_iter().flatten() {
        visit(target, references, visiting, visited, diagnostics);
    }
    visiting.remove(source);
}

#[derive(Deserialize)]
struct Shortcut {
    id: String,
    #[serde(default)]
    default: bool,
}

static SHORTCUTS: std::sync::LazyLock<Vec<Shortcut>> = std::sync::LazyLock::new(|| {
    serde_json::from_str(include_str!("../../../src/pet/shortcuts.json"))
        .expect("bundled shortcuts")
});

/// Only the saved compact key is accepted for a built-in controller.
/// Published single actions go through the separate library reference gate.
pub fn is_shortcut(key: &str) -> bool {
    SHORTCUTS
        .iter()
        .any(|row| row.id.strip_prefix("shortcut:") == Some(key))
}

pub fn default_shortcuts() -> impl Iterator<Item = &'static str> {
    SHORTCUTS
        .iter()
        .filter(|row| row.default)
        .filter_map(|row| row.id.strip_prefix("shortcut:"))
}

// Only the bundled catalog supplies interaction phases. A pack may bind the
// stable IDs to media, never register a new event or choose a window target.
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Interaction {
    key: String,
    name: String,
    duration_ms: u32,
    fallback: String,
    directional: bool,
}

fn interaction_atoms() -> Vec<Atom> {
    let rows: Vec<Interaction> = serde_json::from_str(include_str!(
        "../../../src/appearance/interactionCatalog.json"
    ))
    .expect("bundled interaction phases");
    let mut atoms = Vec::new();
    for row in rows {
        let base = Atom {
            id: format!("interaction:{}", row.key),
            name: row.name,
            duration_ms: row.duration_ms,
            fallback: Some(row.fallback),
            entries: vec!["demo".into()],
            tags: vec!["互动".into()],
            broadcast: false,
            markers: vec![],
            capabilities: vec![],
            required_slots: None,
        };
        atoms.push(base.clone());
        if row.directional {
            for (side, suffix) in [("left", "左"), ("right", "右")] {
                atoms.push(Atom {
                    id: format!("{}-{side}", base.id),
                    name: format!("{} · {suffix}", base.name),
                    fallback: Some(base.id.clone()),
                    ..base.clone()
                });
            }
        }
    }
    atoms
}

/// Both the native scheduler and the detached catalog see the same immutable
/// build data. Installed libraries never supply encounter timing or movement.
pub fn builtin() -> &'static Library {
    #[derive(Deserialize)]
    struct Encounters {
        composites: Vec<Composite>,
    }
    static LIBRARY: std::sync::LazyLock<Library> = std::sync::LazyLock::new(|| {
        let mut base: Library =
            serde_json::from_str(include_str!("../../../src/appearance/builtinActions.json"))
                .expect("bundled action atoms");
        let encounters: Encounters =
            serde_json::from_str(include_str!("../../../src/social/library.json"))
                .expect("bundled social scores");
        base.atoms.extend(interaction_atoms());
        base.composites.extend(encounters.composites);
        validate(base).expect("invalid bundled actions")
    });
    &LIBRARY
}

pub fn validate_json(input: &str) -> Result<Library, Vec<Diagnostic>> {
    let library: Library = serde_json::from_str(input).map_err(|error| {
        vec![Diagnostic {
            code: "invalid-json",
            path: "$".to_owned(),
            message: error.to_string(),
        }]
    })?;
    validate(library)
}

fn label(value: &str, limit: usize) -> bool {
    !value.trim().is_empty()
        && value.chars().count() <= limit
        && !value.chars().any(char::is_control)
}

pub fn validate(library: Library) -> Result<Library, Vec<Diagnostic>> {
    let mut diagnostics = Vec::new();
    if library.format != FORMAT {
        diagnostic(
            &mut diagnostics,
            "invalid-format",
            "$.format",
            "动作库格式不匹配",
        );
    }
    if library.version != VERSION {
        diagnostic(
            &mut diagnostics,
            "unsupported-version",
            "$.version",
            "只支持动作库 v1",
        );
    }
    if !valid_segment(&library.id) {
        diagnostic(
            &mut diagnostics,
            "invalid-library-id",
            "$.id",
            "动作库 ID 不合法",
        );
    }
    if library.name.as_deref().is_some_and(|name| !label(name, 80)) {
        diagnostic(
            &mut diagnostics,
            "invalid-name",
            "$.name",
            "请填写 1–80 字的库名",
        );
    }
    if library.atoms.len() > MAX_ATOMS {
        diagnostic(&mut diagnostics, "limit", "$.atoms", "原子动作数量超限");
    }
    if library.composites.len() > MAX_COMPOSITES {
        diagnostic(
            &mut diagnostics,
            "limit",
            "$.composites",
            "组合动作数量超限",
        );
    }
    if library.rules.len() > MAX_RULES {
        diagnostic(&mut diagnostics, "limit", "$.rules", "规则数量超限");
    }

    if library.revision > 9_007_199_254_740_991 || library.major == 0 {
        diagnostic(
            &mut diagnostics,
            "invalid-version",
            "$.revision",
            "版本号或修订号无效",
        );
    }
    let mut ids = BTreeSet::new();
    let mut sources = BTreeSet::new();
    if library.dependencies.len() > 32 {
        diagnostic(
            &mut diagnostics,
            "limit",
            "$.dependencies",
            "依赖超过 32 个来源",
        )
    }
    for (i, dep) in library.dependencies.iter().enumerate() {
        if !valid_segment(&dep.source_id)
            || dep.source_id == library.id
            || dep.major == 0
            || !sources.insert(&dep.source_id)
            || !(1..=256).contains(&dep.actions.len())
            || dep
                .actions
                .iter()
                .any(|id| !valid_id(id) || !ids.insert(id.clone()))
        {
            diagnostic(
                &mut diagnostics,
                "invalid-dependency",
                format!("$.dependencies[{i}]"),
                "依赖来源或动作 ID 无效、重复或自引用",
            )
        }
    }
    let mut references = BTreeMap::new();
    for (index, atom) in library.atoms.iter().enumerate() {
        let path = format!("$.atoms[{index}]");
        if !valid_id(&atom.id) {
            diagnostic(
                &mut diagnostics,
                "invalid-id",
                format!("{path}.id"),
                "动作 ID 不合法",
            );
        }
        if !ids.insert(atom.id.clone()) {
            diagnostic(
                &mut diagnostics,
                "duplicate-id",
                format!("{path}.id"),
                "动作 ID 已存在",
            );
        }
        if !label(&atom.name, 80) {
            diagnostic(
                &mut diagnostics,
                "invalid-name",
                format!("{path}.name"),
                "名称不能为空且最多 80 字符",
            );
        }
        if atom.tags.len() > 16 || atom.tags.iter().any(|tag| tag.trim().is_empty()) {
            diagnostic(
                &mut diagnostics,
                "invalid-list",
                format!("{path}.tags"),
                "标签数量或内容不合法",
            );
        }
        if !entries_valid(&atom.entries, false) {
            diagnostic(
                &mut diagnostics,
                "invalid-entry",
                format!("{path}.entries"),
                "入口不合法",
            );
        }
        if atom.duration_ms == 0 || atom.duration_ms > MAX_PATH_MS {
            diagnostic(
                &mut diagnostics,
                "invalid-number",
                format!("{path}.durationMs"),
                "时长超出范围",
            );
        }
        if atom
            .required_slots
            .is_some_and(|slots| !(1..=MAX_SLOTS).contains(&slots))
        {
            diagnostic(
                &mut diagnostics,
                "invalid-number",
                format!("{path}.requiredSlots"),
                "角色数量超出范围",
            );
        }
        let mut previous = 0;
        for (marker_index, marker) in atom.markers.iter().enumerate() {
            let marker_path = format!("{path}.markers[{marker_index}]");
            if !valid_local(&marker.id) {
                diagnostic(
                    &mut diagnostics,
                    "invalid-marker",
                    format!("{marker_path}.id"),
                    "标记 ID 不合法",
                );
            }
            if marker.at_ms > atom.duration_ms {
                diagnostic(
                    &mut diagnostics,
                    "invalid-number",
                    format!("{marker_path}.atMs"),
                    "标记超出动作时长",
                );
            }
            if marker_index > 0 && marker.at_ms < previous {
                diagnostic(
                    &mut diagnostics,
                    "marker-order",
                    format!("{marker_path}.atMs"),
                    "标记必须按时间递增",
                );
            }
            previous = marker.at_ms;
        }
        add_reference(&mut references, &atom.id, atom.fallback.as_ref());
    }
    for (index, composite) in library.composites.iter().enumerate() {
        let path = format!("$.composites[{index}]");
        if !valid_id(&composite.id) {
            diagnostic(
                &mut diagnostics,
                "invalid-id",
                format!("{path}.id"),
                "动作 ID 不合法",
            );
        }
        if !ids.insert(composite.id.clone()) {
            diagnostic(
                &mut diagnostics,
                "duplicate-id",
                format!("{path}.id"),
                "动作 ID 已存在",
            );
        }
        if !label(&composite.name, 80) {
            diagnostic(
                &mut diagnostics,
                "invalid-name",
                format!("{path}.name"),
                "名称不能为空且最多 80 字符",
            );
        }
        if !entries_valid(&composite.entries, false) {
            diagnostic(
                &mut diagnostics,
                "invalid-entry",
                format!("{path}.entries"),
                "入口不合法",
            );
        }
        if !(1..=MAX_SLOTS).contains(&composite.slots) {
            diagnostic(
                &mut diagnostics,
                "invalid-number",
                format!("{path}.slots"),
                "角色数量超出范围",
            );
        }
        if composite.segments.is_empty() || composite.segments.len() > MAX_SEGMENTS {
            diagnostic(
                &mut diagnostics,
                "limit",
                format!("{path}.segments"),
                "分段数量超限",
            );
        }
        let mut end = 0u32;
        let segment_ids: BTreeSet<String> = composite
            .segments
            .iter()
            .map(|segment| segment.id.clone())
            .collect();
        if segment_ids.len() != composite.segments.len() {
            diagnostic(
                &mut diagnostics,
                "duplicate-id",
                format!("{path}.segments"),
                "分段 ID 已存在",
            );
        }
        let mut transitions: BTreeMap<String, Vec<String>> = BTreeMap::new();
        for (segment_index, segment) in composite.segments.iter().enumerate() {
            let segment_path = format!("{path}.segments[{segment_index}]");
            if !valid_local(&segment.id) {
                diagnostic(
                    &mut diagnostics,
                    "invalid-segment",
                    format!("{segment_path}.id"),
                    "分段 ID 不合法",
                );
            }
            if segment.duration_ms == 0 {
                diagnostic(
                    &mut diagnostics,
                    "invalid-number",
                    format!("{segment_path}.durationMs"),
                    "分段时长必须大于零",
                );
            }
            end = end.max(segment.start_ms.saturating_add(segment.duration_ms));
            transitions.insert(
                segment.id.clone(),
                branch_targets(segment, composite, &segment_path, &mut diagnostics),
            );
            for transition in &segment.next {
                if !segment_ids.contains(&transition.id) {
                    diagnostic(
                        &mut diagnostics,
                        "unknown-reference",
                        format!("{segment_path}.next"),
                        format!("分支目标不存在：{}", transition.id),
                    );
                }
            }
            if segment.steps.len() > MAX_STEPS {
                diagnostic(
                    &mut diagnostics,
                    "limit",
                    format!("{segment_path}.steps"),
                    "步骤数量超限",
                );
            }
            let mut tracks: BTreeMap<String, Vec<(u32, u32)>> = BTreeMap::new();
            for (step_index, step) in segment.steps.iter().enumerate() {
                let step_path = format!("{segment_path}.steps[{step_index}]");
                if !valid_local(&step.id) {
                    diagnostic(
                        &mut diagnostics,
                        "invalid-step",
                        format!("{step_path}.id"),
                        "步骤 ID 不合法",
                    );
                }
                if step.at_ms > MAX_PATH_MS
                    || step.duration_ms > MAX_PATH_MS
                    || step.at_ms.saturating_add(step.duration_ms) > MAX_PATH_MS
                {
                    diagnostic(
                        &mut diagnostics,
                        "invalid-number",
                        format!("{step_path}.atMs"),
                        "步骤超出 60 秒限制",
                    );
                }
                if !matches!(
                    step.kind.as_str(),
                    "body"
                        | "gaze"
                        | "expression"
                        | "prop"
                        | "dialogue"
                        | "sound"
                        | "motion"
                        | "host"
                ) {
                    diagnostic(
                        &mut diagnostics,
                        "invalid-kind",
                        format!("{step_path}.kind"),
                        "步骤能力不支持",
                    );
                }
                if step
                    .text
                    .as_deref()
                    .is_some_and(|text| step.kind != "dialogue" || !label(text, 180))
                {
                    diagnostic(
                        &mut diagnostics,
                        "invalid-text",
                        format!("{step_path}.text"),
                        "仅对白轨道可填 1–180 字的文字",
                    );
                }
                if step.prop.as_deref().is_some_and(|prop| {
                    step.kind != "prop" || !matches!(prop, "star" | "plane" | "cookie")
                }) {
                    diagnostic(
                        &mut diagnostics,
                        "invalid-prop",
                        format!("{step_path}.prop"),
                        "仅道具轨道支持星星、纸飞机或饼干",
                    );
                }
                if step
                    .route
                    .as_deref()
                    .is_some_and(|route| step.kind != "prop" || !matches!(route, "arc" | "line"))
                {
                    diagnostic(
                        &mut diagnostics,
                        "invalid-route",
                        format!("{step_path}.route"),
                        "仅道具轨道支持弧线或直线",
                    );
                }
                if step.slot.is_some_and(|slot| slot >= composite.slots) {
                    diagnostic(
                        &mut diagnostics,
                        "invalid-number",
                        format!("{step_path}.slot"),
                        "步骤角色槽超出范围",
                    );
                }
                if step
                    .marker
                    .as_ref()
                    .is_some_and(|marker| !valid_local(marker))
                {
                    diagnostic(
                        &mut diagnostics,
                        "invalid-marker",
                        format!("{step_path}.marker"),
                        "步骤标记不合法",
                    );
                }
                if matches!(step.kind.as_str(), "body" | "motion") {
                    if let Some(slot) = step.slot {
                        let key = format!("{slot}:{}", step.kind);
                        let ranges = tracks.entry(key).or_default();
                        let range = (step.at_ms, step.at_ms.saturating_add(step.duration_ms));
                        if ranges
                            .iter()
                            .any(|(start, finish)| range.0 < *finish && *start < range.1)
                        {
                            diagnostic(
                                &mut diagnostics,
                                "track-overlap",
                                format!("{segment_path}.steps"),
                                "同一角色的身体轨道不能重叠",
                            );
                        }
                        ranges.push(range);
                    }
                }
                if let Some(action) = &step.action {
                    add_reference(&mut references, &composite.id, Some(action));
                }
            }
        }
        if let Some(first) = composite.segments.first() {
            let mut reachable = BTreeSet::new();
            let mut queue = vec![first.id.clone()];
            while let Some(current) = queue.pop() {
                if !reachable.insert(current.clone()) {
                    continue;
                }
                queue.extend(transitions.get(&current).into_iter().flatten().cloned());
            }
            for segment_id in &segment_ids {
                if !reachable.contains(segment_id) {
                    diagnostic(
                        &mut diagnostics,
                        "unreachable-segment",
                        format!("{path}.segments"),
                        format!("存在不可达分段：{segment_id}"),
                    );
                }
            }
            fn visit_segment(
                current: &str,
                transitions: &BTreeMap<String, Vec<String>>,
                visiting: &mut BTreeSet<String>,
                visited: &mut BTreeSet<String>,
                diagnostics: &mut Vec<Diagnostic>,
                path: &str,
            ) {
                if visiting.contains(current) {
                    diagnostic(diagnostics, "cycle", path, "分段分支不能形成循环");
                    return;
                }
                if !visited.insert(current.to_owned()) {
                    return;
                }
                visiting.insert(current.to_owned());
                for target in transitions.get(current).into_iter().flatten() {
                    visit_segment(target, transitions, visiting, visited, diagnostics, path);
                }
                visiting.remove(current);
            }
            visit_segment(
                &first.id,
                &transitions,
                &mut BTreeSet::new(),
                &mut BTreeSet::new(),
                &mut diagnostics,
                &format!("{path}.segments"),
            );
        }
        if end > MAX_PATH_MS {
            diagnostic(
                &mut diagnostics,
                "limit",
                format!("{path}.segments"),
                "组合最长路径不得超过 60 秒",
            );
        }
        add_reference(&mut references, &composite.id, composite.fallback.as_ref());
    }
    for (index, rule) in library.rules.iter().enumerate() {
        let path = format!("$.rules[{index}]");
        if !valid_id(&rule.id) {
            diagnostic(
                &mut diagnostics,
                "invalid-id",
                format!("{path}.id"),
                "动作 ID 不合法",
            );
        }
        if !ids.insert(rule.id.clone()) {
            diagnostic(
                &mut diagnostics,
                "duplicate-id",
                format!("{path}.id"),
                "动作 ID 已存在",
            );
        }
        if !label(&rule.name, 80) {
            diagnostic(
                &mut diagnostics,
                "invalid-name",
                format!("{path}.name"),
                "名称不能为空且最多 80 字符",
            );
        }
        if !entries_valid(&rule.entries, true) {
            diagnostic(
                &mut diagnostics,
                "invalid-entry",
                format!("{path}.entries"),
                "规则只能从 rule 入口触发",
            );
        }
        if rule.event.is_empty()
            || rule.event.len() > 64
            || !rule.event.bytes().all(|b| {
                b.is_ascii_lowercase() || b.is_ascii_digit() || matches!(b, b'.' | b'_' | b'-')
            })
        {
            diagnostic(
                &mut diagnostics,
                "invalid-event",
                format!("{path}.event"),
                "事件名称不合法",
            );
        }
        if rule
            .priority
            .is_some_and(|priority| !(-1000..=1000).contains(&priority))
        {
            diagnostic(
                &mut diagnostics,
                "invalid-number",
                format!("{path}.priority"),
                "优先级超出范围",
            );
        }
        for (field, value, limit) in [
            ("weight", rule.weight.map(u32::from), 1000),
            ("cooldownMs", rule.cooldown_ms, 86_400_000),
            ("afterMs", rule.after_ms, 86_400_000),
        ] {
            if value.is_some_and(|v| v > limit) {
                diagnostic(
                    &mut diagnostics,
                    "invalid-number",
                    format!("{path}.{field}"),
                    format!("必须是 0–{limit} 的整数"),
                );
            }
        }
        if rule
            .condition
            .as_deref()
            .is_some_and(|condition| !matches!(condition, "always" | "near" | "familiar" | "alone"))
        {
            diagnostic(
                &mut diagnostics,
                "invalid-condition",
                format!("{path}.condition"),
                "请选择已支持的触发条件",
            );
        }
        add_reference(&mut references, &rule.id, Some(&rule.action));
    }
    let mut hidden = BTreeSet::new();
    if library
        .hidden
        .iter()
        .any(|id| !ids.contains(id) || !hidden.insert(id))
    {
        diagnostic(
            &mut diagnostics,
            "invalid-hidden",
            "$.hidden",
            "隐藏的动作编号不存在或重复",
        );
    }
    for (source, targets) in &references {
        for target in targets {
            if !ids.contains(target) {
                diagnostic(
                    &mut diagnostics,
                    "unknown-reference",
                    format!("$.actions[{source}]"),
                    format!("引用的动作不存在：{target}"),
                );
            }
        }
    }
    let mut visiting = BTreeSet::new();
    let mut visited = BTreeSet::new();
    for source in references.keys() {
        visit(
            source,
            &references,
            &mut visiting,
            &mut visited,
            &mut diagnostics,
        );
    }
    if diagnostics.is_empty() {
        Ok(library)
    } else {
        Err(diagnostics)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn accepts_contract_fixture() {
        let input = include_str!("../../../schemas/ai-fairy-actions-v1.sample.json");
        assert!(validate_json(input).is_ok());
    }

    #[test]
    fn author_options_are_portable_and_limited_to_their_track() {
        let input = include_str!("../../../schemas/ai-fairy-actions-v1.sample.json");
        let mut library = validate_json(input).unwrap();
        library.name = Some("森林点心".into());
        let steps = &mut library.composites[0].segments[0].steps;
        let prop = steps.iter_mut().find(|s| s.kind == "prop").unwrap();
        prop.prop = Some("cookie".into());
        prop.route = Some("arc".into());
        steps
            .iter_mut()
            .find(|s| s.kind == "dialogue")
            .unwrap()
            .text = Some("一起分享吧！".into());
        let rule = &mut library.rules[0];
        rule.weight = Some(0);
        rule.condition = Some("near".into());
        rule.cooldown_ms = Some(0);
        rule.after_ms = Some(90_000);
        let mut roundtrip = validate_json(&serde_json::to_string(&library).unwrap()).unwrap();
        assert_eq!(roundtrip.rules[0].weight, Some(0));
        assert_eq!(roundtrip.rules[0].cooldown_ms, Some(0));
        let step = &mut roundtrip.composites[0].segments[0].steps[0];
        step.text = Some("错误轨道".into());
        step.prop = Some("star".into());
        step.route = Some("free".into());
        let rule = &mut roundtrip.rules[0];
        rule.condition = Some("x > y".into());
        rule.weight = Some(1001);
        rule.cooldown_ms = Some(86_400_001);
        rule.after_ms = Some(86_400_001);
        let errors = validate(roundtrip).unwrap_err();
        for suffix in [
            ".text",
            ".prop",
            ".route",
            ".condition",
            ".weight",
            ".cooldownMs",
            ".afterMs",
        ] {
            assert!(errors.iter().any(|d| d.path.ends_with(suffix)), "{suffix}");
        }
    }

    #[test]
    fn rejects_unknown_fields_and_duplicate_ids() {
        let mut value: serde_json::Value = serde_json::from_str(include_str!(
            "../../../schemas/ai-fairy-actions-v1.sample.json"
        ))
        .unwrap();
        value["atoms"][0]["extra"] = true.into();
        value["atoms"][0]["id"] = "core:playing".into();
        let result = validate_json(&value.to_string()).unwrap_err();
        assert!(result.iter().any(|item| item.code == "invalid-json"));
    }

    #[test]
    fn rejects_cycles_and_reversed_markers() {
        let mut value: serde_json::Value = serde_json::from_str(include_str!(
            "../../../schemas/ai-fairy-actions-v1.sample.json"
        ))
        .unwrap();
        value["atoms"][0]["markers"] =
            serde_json::json!([{ "id": "late", "atMs": 100 }, { "id": "early", "atMs": 10 }]);
        value["atoms"][0]["fallback"] = "picnic:snack".into();
        value["composites"][0]["fallback"] = "picnic:bite".into();
        let result = validate_json(&value.to_string()).unwrap_err();
        assert!(result.iter().any(|item| item.code == "marker-order"));
        assert!(result.iter().any(|item| item.code == "cycle"));
    }
}
