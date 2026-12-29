//! Authored 2D duet slots. The shared catalog is compiled into the app.
//! No imported manifest can add a slot or change the alias table.
use std::{collections::BTreeMap, sync::LazyLock};

pub(super) static SLOTS: LazyLock<BTreeMap<String, Vec<String>>> = LazyLock::new(|| {
    serde_json::from_str(include_str!("../../../src/appearance/duetActions.json"))
        .expect("invalid bundled duet catalog")
});

pub(super) fn flat_action(name: &str) -> bool {
    super::valid_action(name) || SLOTS.contains_key(name)
}

pub(super) fn aboutme(id: &str) -> Option<&'static str> {
    let name = id.strip_prefix("点击回应-").unwrap_or(id);
    SLOTS
        .iter()
        .find_map(|(slot, aliases)| aliases.iter().any(|s| s == name).then_some(slot.as_str()))
}
