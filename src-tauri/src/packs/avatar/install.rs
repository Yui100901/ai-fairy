//! Source paths are short-lived picker input. Installation owns one fixed
//! binary file, separate from numbered 2D candidates and the cover image.
use super::{glb, Declaration, ModelType};
use crate::packs::{child, decode, model::digest, valid_action, BROKEN};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::path::{Path, PathBuf};

pub(in crate::packs) const FILE: &str = "model-0.bin";
pub(in crate::packs) struct Source {
    pub standalone: bool,
    pub path: PathBuf,
    pub model: Declaration,
}

impl Source {
    pub fn single(path: &Path) -> Result<Self, String> {
        let name = path
            .file_name()
            .and_then(|s| s.to_str())
            .ok_or("模型名称无效")?;
        let path = child(path.parent().ok_or("请选择本机模型文件")?, name)?;
        let kind = match path
            .extension()
            .and_then(|s| s.to_str())
            .map(str::to_ascii_lowercase)
            .as_deref()
        {
            Some("glb") => ModelType::Glb,
            Some("vrm") => ModelType::Vrm,
            _ => return Err("请选择自包含的 .glb 或 .vrm 模型".into()),
        };
        Ok(Self {
            standalone: true,
            path,
            model: Declaration {
                src: name.into(),
                kind,
                clips: Default::default(),
                view: Default::default(),
            },
        })
    }
}

#[derive(Deserialize, Serialize, Clone)]
#[serde(deny_unknown_fields)]
pub(in crate::packs) struct Installed {
    pub details: glb::Details,
    #[serde(with = "digest")]
    pub sha256: [u8; 32],
    #[serde(default)]
    pub joints: glb::Joints,
}

impl Installed {
    // An opaque local handle, separate from public model metadata.
    pub fn revision(&self, pack_id: &str) -> String {
        use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine};
        let digest = Sha256::new()
            .chain_update(pack_id)
            .chain_update(self.sha256)
            .finalize();
        URL_SAFE_NO_PAD.encode(digest)
    }
    pub fn valid(&self) -> bool {
        let model = &self.details;
        self.joints.nodes.len() <= 2048
            && self.joints.indices.iter().all(|i| *i < 2048)
            && self.joints.bones.len() <= 2048
            && model.asset_id == 0
            && model.view.valid()
            && model.animations.len() <= 128
            && model
                .animations
                .iter()
                .all(|clip| (0.0..=600.0).contains(&clip.duration))
            && model
                .clips
                .iter()
                .all(|(key, &i)| valid_action(key) && (i as usize) < model.animations.len())
            && model.expressions.len() <= 128
            && (model.kind == ModelType::Glb
                || (!model.authors.is_empty() && !model.license.is_empty()))
    }

    // Verify after copying from staging and again on demand. Listing a
    // wardrobe or resolving an action never loads the binary.
    pub fn read(&self, dir: &Path) -> Result<Vec<u8>, String> {
        let bytes = decode::bytes(&child(dir, FILE)?, glb::MAX_FILE)?;
        if <[u8; 32]>::from(Sha256::digest(&bytes)) != self.sha256 {
            return Err(BROKEN.into());
        }
        Ok(bytes)
    }
}
