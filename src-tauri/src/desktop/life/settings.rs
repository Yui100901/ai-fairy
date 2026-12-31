use ai_fairy::social::{Mode, Temperament};
use serde::{Deserialize, Serialize};
use std::{
    collections::{BTreeMap, BTreeSet},
    io::Write,
    path::Path,
};

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct Preferences {
    pub paused: bool,
    pub fixed: bool,
    pub initiate: bool,
    pub respond: bool,
    pub temperament: Temperament,
    #[serde(rename = "move")]
    pub move_allowed: bool,
    pub wander: bool,
    pub contact: bool,
    pub lift: bool,
    pub threat: bool,
    pub gaze: bool,
    pub flee: bool,
    pub typing: bool,
    #[serde(default)]
    pub desktop_rhythm: bool,
    pub escape: bool,
    #[serde(default)]
    pub gravity: bool,
    #[serde(default)]
    pub perch: bool,
    #[serde(default)]
    pub follow_edge: bool,
    #[serde(default)]
    pub walk_edge: bool,
    #[serde(default)]
    pub leap: bool,
    #[serde(default)]
    pub climb: bool,
    #[serde(default)]
    pub catch: bool,
    #[serde(default)]
    pub return_throw: bool,
    #[serde(default)]
    pub rescue: bool,
    #[serde(default)]
    pub physics: super::motion::toss::Preset,
    #[serde(default)]
    pub caress: bool,
    #[serde(default)]
    pub affection: bool,
}

impl Preferences {
    pub(super) fn personal_activity(&self, windows: bool) -> bool {
        self.gaze
            || self.flee
            || self.typing
            || self.escape
            || self.gravity
            || (windows && (self.desktop_rhythm || self.perch))
    }
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct Ability {
    pub look: String,
    pub flies: bool,
    pub mass: u8,
    pub capacity: u8,
    x: f64,
    y: f64,
    mirror: bool,
    node: String,
}

#[derive(Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct Config {
    pub(super) revision: u64,
    pub(super) mode: Mode,
    pub(super) memory: bool,
    pub(super) reduced: bool,
    pub(super) pause_until: i64,
    pub(super) experimental: bool,
    pub(super) exclusions: Vec<[f64; 4]>,
    pub(super) pets: BTreeMap<String, Preferences>,
    pub(super) abilities: BTreeMap<String, Ability>,
}

impl Config {
    // A workbench save carries the whole roster, even when the user has
    // only paused one bystander. Keep other pairs and their receipts live.
    pub(super) fn global_change(&self, next: &Self) -> bool {
        self.mode != next.mode
            || self.memory != next.memory
            || self.reduced != next.reduced
            || self.pause_until != next.pause_until
            || self.experimental != next.experimental
            || self.exclusions != next.exclusions
    }

    pub(super) fn changed_for(&self, next: &Self, id: &str) -> bool {
        self.prefs(id) != next.prefs(id) || self.abilities.get(id) != next.abilities.get(id)
    }

    pub(super) fn prefs(&self, id: &str) -> Preferences {
        self.pets.get(id).cloned().unwrap_or_else(|| Preferences {
            respond: true,
            initiate: true,
            ..Default::default()
        })
    }
    pub fn valid(&self) -> bool {
        self.revision < 9_007_199_254_740_991
            && self.pause_until >= 0
            && self.exclusions.len() <= 16
            && self.exclusions.iter().all(|area| {
                area.iter().all(|v| (0.0..=1_000_000.).contains(v)) && area[2] > 0. && area[3] > 0.
            })
            && self.abilities.values().all(|a| {
                a.mass <= 3
                    && a.capacity <= 3
                    && (0.0..=1.).contains(&a.x)
                    && (0.0..=1.).contains(&a.y)
                    && !a.look.is_empty()
                    && a.look.len() <= 256
                    && a.node.len() <= 96
                    && !a.node.contains(char::is_control)
            })
    }
    pub fn retain(&mut self, ids: &BTreeSet<String>) {
        self.pets.retain(|id, _| ids.contains(id));
        self.abilities.retain(|id, _| ids.contains(id));
    }
    pub fn read(path: &Path) -> Self {
        std::fs::read(path)
            .ok()
            .filter(|v| v.len() <= 2 * 1024 * 1024)
            .and_then(|v| serde_json::from_slice(&v).ok())
            .filter(Self::valid)
            .unwrap_or_default()
    }
    pub fn write(&mut self, path: &Path) -> Result<(), String> {
        if !self.valid() {
            return Err("互动设置不合法".into());
        }
        let persist = || -> std::io::Result<()> {
            let mut file = tempfile::NamedTempFile::new_in(
                path.parent().ok_or(std::io::ErrorKind::NotFound)?,
            )?;
            let bytes = serde_json::to_vec(&self)?;
            if bytes.len() > 2 * 1024 * 1024 {
                return Err(std::io::ErrorKind::InvalidInput.into());
            }
            file.write_all(&bytes)?;
            file.as_file().sync_all()?;
            file.persist(path)?;
            Ok(())
        };
        persist().map_err(|_| "无法写入桌面互动设置".to_owned())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn only_supported_personal_activity_keeps_the_house_alive() {
        let mut p = Preferences::default();
        assert!(!p.personal_activity(true));
        p.perch = true;
        assert!(!p.personal_activity(false));
        assert!(p.personal_activity(true));
        p.perch = false;
        p.gravity = true;
        assert!(p.personal_activity(false));
    }

    #[test]
    fn editing_a_bystander_keeps_the_other_two_performing() {
        let base = Config {
            mode: Mode::Daily,
            ..Default::default()
        };
        let mut next = base.clone();
        next.revision += 1;
        next.pets.insert("a".into(), base.prefs("a"));
        next.pets.insert(
            "c".into(),
            Preferences {
                paused: true,
                ..base.prefs("c")
            },
        );
        assert!(!base.global_change(&next));
        assert!(!base.changed_for(&next, "a"));
        assert!(!base.changed_for(&next, "b"));
        assert!(base.changed_for(&next, "c"));
        next.exclusions.push([0., 0., 80., 80.]);
        assert!(base.global_change(&next));
        next.exclusions.clear();
        next.pause_until = 1800;
        assert!(base.global_change(&next));
    }

    #[test]
    fn existing_follow_grants_never_enable_walking() {
        let mut old = serde_json::to_value(Preferences::default()).unwrap();
        old["perch"] = true.into();
        old["followEdge"] = true.into();
        old.as_object_mut().unwrap().remove("walkEdge");
        let original: Preferences = serde_json::from_value(old.clone()).unwrap();
        assert!(original.follow_edge && !original.walk_edge);
        old["followEdge"] = false.into();
        old["walkEdge"] = true.into();
        let changed: Preferences = serde_json::from_value(old).unwrap();
        assert!(!changed.follow_edge && changed.walk_edge);
    }

    #[test]
    fn legacy_pets_do_not_enable_strokes() {
        let mut value = serde_json::to_value(Preferences::default()).unwrap();
        for key in ["catch", "returnThrow", "rescue"] {
            value.as_object_mut().unwrap().remove(key);
        }
        value.as_object_mut().unwrap().remove("gravity");
        value.as_object_mut().unwrap().remove("physics");
        value.as_object_mut().unwrap().remove("caress");
        value.as_object_mut().unwrap().remove("affection");
        let old: Preferences = serde_json::from_value(value.clone()).unwrap();
        assert!(!old.catch && !old.return_throw && !old.rescue);
        assert!(!old.caress && !old.affection && !old.gravity);
        value["caress"] = true.into();
        assert!(serde_json::from_value::<Preferences>(value).unwrap().caress);
    }

    #[test]
    fn no_movement_or_input_by_default_and_unknown_grants_fail_closed() {
        let temp = tempfile::tempdir().unwrap();
        let path = temp.path().join("desktop.json");
        let mut config = Config::read(&path);
        let p = config.prefs("a");
        assert_eq!(config.mode, Mode::Off);
        assert!(!p.move_allowed && !p.gaze && !p.typing && !p.escape && !p.flee && !p.lift);
        config
            .pets
            .insert("a".into(), Preferences { gaze: true, ..p });
        config.mode = Mode::Daily;
        config.write(&path).unwrap();
        let saved = Config::read(&path);
        assert!(saved.prefs("a").gaze && !saved.prefs("b").gaze);
        assert_eq!(
            serde_json::to_value(saved.prefs("a")).unwrap()["move"],
            false
        );
        config.exclusions.push([0., 0., 1., -1.]);
        assert!(config.write(&path).is_err());
        assert_eq!(Config::read(&path).mode, Mode::Daily);
        std::fs::write(&path, b"{}").unwrap();
        assert_eq!(Config::read(&path).mode, Mode::Off);
    }
}
