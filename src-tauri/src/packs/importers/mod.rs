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
mod v2;
mod v3;

use super::{
    decode::{child, not_link, Sheet},
    duet::flat_action,
    spec::{PackSpec, Source},
    Kind, Region,
};
pub(super) use manifest::safe;
use manifest::{info, text};
pub(super) use manifest::{metadata, unique_json};
use media::Media;
use std::{collections::BTreeSet, path::Path};

const LIMIT: usize = 256;
const RETIRED: &str =
    "已停止导入 fairy.json v1。请选择新版原生包的 manifest.json，已安装的角色不受影响。";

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

pub(super) fn standalone(file: &Path) -> Result<super::lines::Source, String> {
    let root = file.parent().ok_or("请选择台词文件。")?;
    match file.file_name().and_then(|s| s.to_str()) {
        Some(super::lines::SIDECAR) => super::lines::Source::open(root, 0),
        Some(native::OLD_BOOK) => native::old_book(root, 0),
        _ => Err("请选择 lines.json 或旧版 fairy.lines.json。".into()),
    }
}

fn manifest_entry(root: &Path, pack: &mut PackSpec) -> Result<(), String> {
    let data = metadata(root, "manifest.json").map_err(|e| format!("manifest.json · {e}"))?;
    // The native marker wins, even if the rest of the manifest is broken.
    if data.get("format").is_some() || data.get("appearance").is_some() {
        // An optional independent companion, never an extension of v2/v3.
        if optional(root, "psychology.json")? {
            let module = metadata(root, "psychology.json")?;
            if let Some(error) = ai_fairy::psychology::validate(&module).first() {
                return Err(format!(
                    "psychology.json · {} · {}",
                    error.path, error.message
                ));
            }
            pack.psychology = Some(module);
        }
        if data["schemaVersion"].as_u64() == Some(3) {
            v3::load(root, data, pack)
        } else {
            v2::load(root, data, pack)
        }
    } else if data.get("animations").is_some() {
        aboutme::load(root, pack, data)
    } else {
        Err("manifest.json · format 缺少原生标记且不是 AboutMe 清单。".into())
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
    manifest_entry(file.parent().ok_or("角色目录无效")?, pack)
}

fn validate(mut pack: PackSpec) -> Result<PackSpec, String> {
    if pack.model.is_some() && pack.actions.is_empty() && pack.assets.is_empty() {
        return Ok(pack);
    }
    let module = &pack.appearance_file;
    if !pack.actions.contains_key("idle") {
        return Err(format!("{module}.actions.idle · 角色缺少待机姿态。"));
    }
    if !(1..=LIMIT).contains(&pack.assets.len()) {
        return Err("角色包须包含 1 至 256 个资产。".into());
    }
    let mut used = BTreeSet::new();
    for (action, pool) in &mut pack.actions {
        if !flat_action(action) || !(1..=LIMIT).contains(&pool.len()) {
            return Err(format!(
                "{module}.actions.{action} · 动作名称无效或动作池不在 1 至 256 项范围内。"
            ));
        }
        let mut unique = BTreeSet::new();
        pool.retain(|id| unique.insert(id.clone()));
        for id in pool {
            if !pack.assets.contains_key(id) {
                return Err(format!(
                    "{module}.actions.{action} · 动作引用了未声明的资产 {id}。"
                ));
            }
            used.insert(id.clone());
        }
    }
    if let Some(custom) = &pack.action_pack {
        for key in custom.keys() {
            if !pack.assets.contains_key(&key) {
                return Err(format!("actionBindings · 未声明的资产 {key}"));
            }
            used.insert(key);
        }
    }
    if let Some(rig) = &pack.layers {
        rig.map(|key| matches!(pack.assets.get(key), Some(Source::Image { .. })).then_some(()))
            .map_err(|reason| format!("{module}.{reason}"))?;
        used.extend(rig.keys().cloned());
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
    let selected = not_link(path)?;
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
        Kind::Model => pack.model = Some(super::avatar::install::Source::single(path)?),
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
        Kind::Native if selected.is_file() => {
            let name = path.file_name().and_then(|s| s.to_str());
            // Reject a retired file without inspecting unrelated siblings.
            // Every supported entry still requires the full directory check.
            if name == Some("fairy.json") {
                return Err(RETIRED.into());
            }
            let root = parent()?;
            media::scan(root)?;
            match name {
                Some("manifest.json") => manifest_entry(root, &mut pack)?,
                Some("character.json") => crosspet::load(root, &mut pack)?,
                Some("pets.json") => indexed(root, &mut pack)?,
                _ => return Err("请选择 manifest.json 或受支持的第三方角色文件。".into()),
            }
        }
        Kind::Native | Kind::Folder => {
            if !selected.is_dir() {
                return Err("请选择角色目录".into());
            }
            media::scan(path)?;
            if optional(path, "manifest.json")? {
                manifest_entry(path, &mut pack)?;
            } else if optional(path, "character.json")? {
                crosspet::load(path, &mut pack)?;
            } else if optional(path, "pets.json")? {
                indexed(path, &mut pack)?;
            } else {
                dsh::load(path, &mut pack)?;
            }
        }
    }
    validate(pack)
}
