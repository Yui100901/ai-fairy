//! A group belongs to one profile. The original is always member zero and
//! keeps its persistent size. Copies have no binding, session or window ID.
use super::{PetId, Snapshot};
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;

#[derive(Debug, Default, Clone, Copy, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Activity {
    #[default]
    Sync,
    Free,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize)]
pub(super) struct Group {
    mode: Activity,
    pub(super) copies: Vec<f64>,
}

pub(super) type Groups = BTreeMap<PetId, Group>;

pub(super) fn defaults(config: &super::Config) -> Groups {
    config
        .pets
        .iter()
        .map(|p| (p.id, Group::default()))
        .collect()
}

#[derive(Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Scope {
    Group,
    All,
}

#[derive(Deserialize)]
#[serde(untagged)]
pub enum Target {
    Member(usize),
    Scope(Scope),
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct GroupScale {
    pub(super) target: Target,
    percent: u16,
}

#[derive(Deserialize)]
#[serde(tag = "type", rename_all = "lowercase", deny_unknown_fields)]
pub enum GroupEdit {
    Compose { count: usize, mode: Activity },
    Scale(GroupScale),
}

fn copy_count(count: usize) -> Result<usize, String> {
    if !(1..=64).contains(&count) {
        return Err("每组可召唤 1 至 64 只精灵".into());
    }
    Ok(count - 1)
}

pub(super) fn check_scale(scale: f64) -> Result<(), String> {
    if !(0.5..=5.0).contains(&scale) || scale != (scale * 20.0).round() / 20.0 {
        return Err("精灵大小须在 50% 至 500% 之间，每次调整 5%".into());
    }
    Ok(())
}

impl GroupEdit {
    pub(super) fn apply(self, next: &mut Snapshot, id: PetId) -> Result<(), String> {
        if !next.config.require(id)?.enabled {
            return Err("请先启用精灵".into());
        }
        match self {
            Self::Compose { count, mode } => {
                let copies = copy_count(count)?;
                let group = next.groups.entry(id).or_default();
                group.mode = if copies == 0 { Activity::Sync } else { mode };
                group.copies.resize(copies, next.config.require(id)?.scale);
            }
            Self::Scale(GroupScale { target, percent }) => {
                let scale = f64::from(percent) / 100.0;
                check_scale(scale)?;
                match target {
                    Target::Member(0) => next.config.require_mut(id)?.scale = scale,
                    Target::Member(index) => {
                        let copy = next
                            .groups
                            .entry(id)
                            .or_default()
                            .copies
                            .get_mut(index - 1)
                            .ok_or("副本已收回，请重新选择")?;
                        *copy = scale;
                    }
                    Target::Scope(scope) => {
                        for pet in &mut next.config.pets {
                            if (pet.id == id || matches!(scope, Scope::All)) && pet.enabled {
                                pet.scale = scale;
                                next.groups.entry(pet.id).or_default().copies.fill(scale);
                            }
                        }
                    }
                }
            }
        }
        Ok(())
    }
}

#[cfg(test)]
#[test]
fn count_limits_do_not_require_creating_a_group() {
    assert!(copy_count(0).is_err());
    assert_eq!(copy_count(1).unwrap(), 0);
    assert_eq!(copy_count(64).unwrap(), 63);
    assert!(copy_count(65).is_err());
}
