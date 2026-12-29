//! Translate picker input to a validated, import-only IR. Media decoding,
//! normalization and persistence are deliberately outside this module.
mod aboutme;
mod crosspet;
mod dsh;
mod manifest;
mod media;
mod native;
#[cfg(test)]
mod tests;

use super::{
    decode::{child, not_link, Sheet},
    spec::{PackSpec, Source},
    valid_action, Kind, Region,
};
pub(super) use manifest::metadata;
use manifest::{info, text};
use media::Media;
use std::{collections::BTreeSet, path::Path};

const LIMIT: usize = 256;

pub(super) fn valid_name(name: &str) -> bool {
    name.chars().any(|c| !c.is_whitespace() && !matches!(c, '\u{200b}'..='\u{200f}' | '\u{202a}'..='\u{202e}' | '\u{2060}'..='\u{206f}' | '\u{feff}'))
        && manifest::safe(&serde_json::Value::String(name.to_owned()), false)
}

fn optional(dir: &Path, file: &str) -> Result<bool, String> {
    match dir.join(file).symlink_metadata() {
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(false),
        Err(_) => Err("无法检查角色目录".into()),
        Ok(_) => Ok(true),
    }
}

fn indexed(root: &Path, pack: &mut PackSpec) -> Result<(), String> {
    let data = metadata(root, "pets.json")?;
    let entries = data["pets"].as_array().ok_or("无效的角色索引")?;
    let [only] = entries.as_slice() else {
        return Err("请选择其中一个包含 manifest.json 的角色子目录。".into());
    };
    let file = child(root, only["manifest"].as_str().ok_or("缺少角色清单路径")?)?;
    if file.file_name().and_then(|s| s.to_str()) != Some("manifest.json") {
        return Err("角色清单名称必须为 manifest.json".into());
    }
    aboutme::load(file.parent().ok_or("角色目录无效")?, pack)
}

fn validate(mut pack: PackSpec) -> Result<PackSpec, String> {
    if !pack.actions.contains_key("idle") {
        return Err("角色缺少待机姿态。".into());
    }
    if !(1..=LIMIT).contains(&pack.assets.len()) {
        return Err("角色包须包含 1 至 256 个资产。".into());
    }
    let mut used = BTreeSet::new();
    for (action, pool) in &mut pack.actions {
        if !valid_action(action) || !(1..=LIMIT).contains(&pool.len()) {
            return Err("动作名称无效或动作池不在 1 至 256 项范围内。".into());
        }
        let mut unique = BTreeSet::new();
        pool.retain(|id| unique.insert(id.clone()));
        for id in pool {
            if !pack.assets.contains_key(id) {
                return Err("动作引用了未声明的资产。".into());
            }
            used.insert(id.clone());
        }
    }
    let unused = pack.assets.len() - used.len();
    if unused > 0 {
        pack.assets.retain(|id, _| used.contains(id));
        pack.warnings
            .push(format!("已跳过 {unused} 个未被动作引用的资产。"));
    }
    Ok(pack)
}

pub(super) fn load(kind: Kind, path: &Path) -> Result<PackSpec, String> {
    let is_dir = not_link(path)?.is_dir();
    let mut pack = PackSpec::default();
    if let Some(name) = path
        .file_stem()
        .and_then(|s| s.to_str())
        .map(text)
        .filter(|s| !s.is_empty())
    {
        pack.display_name = name;
    }
    let parent = || path.parent().ok_or("角色目录无效");
    match kind {
        Kind::Image => {
            // A single picked image never grants access to its siblings.
            let dir = parent()?;
            let file = path
                .file_name()
                .and_then(|s| s.to_str())
                .ok_or("图片名称无效")?;
            let src = Media::new(dir).image(file)?;
            pack.assets
                .insert("idle".into(), Source::Image { src, audio: None });
            pack.actions.insert("idle".into(), vec!["idle".into()]);
        }
        Kind::Dsh => dsh::load(path, &mut pack)?,
        Kind::Native => {
            let root = if is_dir {
                path
            } else if path.file_name().is_some_and(|s| s == "fairy.json") {
                parent()?
            } else {
                return Err("请选择角色包根目录中的 fairy.json。".into());
            };
            media::scan(root)?;
            native::load(root, &mut pack)?;
        }
        Kind::Folder => {
            if !is_dir {
                return Err("请选择角色目录".into());
            }
            media::scan(path)?;
            if optional(path, "fairy.json")? {
                native::load(path, &mut pack)?;
            } else if optional(path, "character.json")? {
                crosspet::load(path, &mut pack)?;
            } else if optional(path, "manifest.json")? {
                aboutme::load(path, &mut pack)?;
            } else if optional(path, "pets.json")? {
                indexed(path, &mut pack)?;
            } else {
                dsh::load(path, &mut pack)?;
            }
        }
    }
    validate(pack)
}
