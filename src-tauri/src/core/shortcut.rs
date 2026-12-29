//! A floating window can read only the individually saved single-pet item.
//! The catalog picker and authors' library remain main-window operations.
use super::{Profiles, Shortcut};
use crate::packs::{catalog::ActionItem, Packs};
use serde::{Deserialize, Deserializer};
use tauri::{State, WebviewWindow};

pub(super) fn builtin<'de, D: Deserializer<'de>>(d: D) -> Result<String, D::Error> {
    let key = String::deserialize(d)?;
    if ai_fairy::actions::is_shortcut(&key) {
        Ok(key)
    } else {
        Err(serde::de::Error::custom("未知快捷动作"))
    }
}

pub(super) fn reference<'de, D: Deserializer<'de>>(d: D) -> Result<String, D::Error> {
    let name = String::deserialize(d)?;
    crate::packs::catalog::action_reference(&name).map_err(serde::de::Error::custom)?;
    Ok(name)
}

pub(super) fn validate_new(
    packs: &Packs,
    previous: &[Shortcut],
    next: &[Shortcut],
) -> Result<(), String> {
    for item in next {
        if let Shortcut::Library(key) = item {
            // Preserve missing references on unrelated edits, including
            // reordering. Every new selection has to pass the current host gate.
            if !previous.contains(item) {
                packs.shortcut_item(key)?;
            }
        }
    }
    Ok(())
}

fn approved(profiles: &Profiles, id: super::PetId, revision: u64, key: &str) -> Result<(), String> {
    let visual = profiles.visual(id)?;
    if visual.revision != revision
        || !visual
            .shortcuts
            .iter()
            .any(|s| matches!(s, Shortcut::Library(value) if value == key))
    {
        return Err("快捷动作已变化，请重新打开菜单".into());
    }
    Ok(())
}

#[tauri::command]
pub(crate) fn get_pet_shortcut(
    window: WebviewWindow,
    profiles: State<'_, Profiles>,
    packs: State<'_, Packs>,
    revision: u64,
    key: String,
) -> Result<ActionItem, String> {
    let owner = crate::desktop::pet_id(&window)?;
    approved(&profiles, owner, revision, &key)?;
    packs.shortcut_item(&key)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::core::{Config, PetId};
    use std::fs;
    use tempfile::tempdir;

    #[test]
    fn registered_legacy_shortcuts_round_trip_without_library_permissions() {
        let items = serde_json::json!([
            "ball", "snack", "sleep", "head", "spin", "jump", "heart", "bubble", "star"
        ]);
        let stored: Vec<Shortcut> = serde_json::from_value(items.clone()).unwrap();
        assert!(stored.iter().all(|s| matches!(s, Shortcut::Builtin(_))));
        assert_eq!(serde_json::to_value(&stored).unwrap(), items);
        assert_eq!(crate::core::default_shortcuts(), &stored[..3]);
        for invalid in [
            "shortcut:head",
            "ball ",
            "duet-open",
            "__proto__",
            "unknown",
        ] {
            assert!(serde_json::from_value::<Shortcut>(serde_json::json!(invalid)).is_err());
        }
    }

    #[test]
    fn custom_shortcut_survives_reopening_but_is_not_visible_to_other_owners() {
        let home = tempdir().unwrap();
        let key = "builtin/core:happy";
        let mut config = Config::default();
        let pet = config.require_mut(PetId::Codex).unwrap();
        pet.shortcuts = serde_json::from_str(r#"["head","builtin/core:happy"]"#).unwrap();
        fs::write(
            home.path().join("profiles.json"),
            serde_json::to_vec(&config).unwrap(),
        )
        .unwrap();
        let profiles = Profiles::open(home.path().into());
        let saved = profiles.visual(PetId::Codex).unwrap();
        assert_eq!(
            serde_json::to_value(&saved.shortcuts).unwrap(),
            serde_json::json!(["head", key])
        );
        approved(&profiles, PetId::Codex, 0, key).unwrap();
        assert!(approved(&profiles, PetId::Codex, 1, key).is_err());
        assert!(approved(&profiles, PetId::Antigravity, 0, key).is_err());
        assert!(approved(&profiles, PetId::Codex, 0, "builtin/core:idle").is_err());
        let packs = Packs::new(home.path().into());
        validate_new(&packs, &[], &saved.shortcuts).unwrap();
        for value in ["builtin/duet:wave", "missing/demo:wave"] {
            let missing = [Shortcut::Library(value.into())];
            assert!(validate_new(&packs, &[], &missing).is_err());
            assert!(validate_new(&packs, &missing, &missing).is_ok());
        }
    }
    #[test]
    fn only_a_bounded_source_and_normalized_action_can_form_a_key() {
        for value in [
            "missing",
            "../core:play",
            "file:///x",
            "a/a:b/c",
            "a/A:b",
            "/a:b",
            "a/b:",
        ] {
            assert!(
                serde_json::from_value::<Shortcut>(serde_json::json!(value)).is_err(),
                "{value}"
            );
        }
        for value in ["head", "pack-123/ice:toast", "library.v2/picnic:tea"] {
            let input = serde_json::json!(value);
            let shortcut = serde_json::from_value::<Shortcut>(input.clone()).unwrap();
            assert_eq!(serde_json::to_value(shortcut).unwrap(), input);
        }
    }
}
