use ai_fairy::social::{Mode, Temperament};
use serde::{Deserialize, Serialize};
use std::{
    collections::{BTreeMap, BTreeSet},
    io::Write,
    path::Path,
};

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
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
}

#[derive(Clone, Debug, Serialize, Deserialize)]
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
