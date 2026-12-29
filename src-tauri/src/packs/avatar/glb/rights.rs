//! Consent is tied to the model bytes and public terms, independently of
//! the installed name. The normal wardrobe export remains closed to models.
use super::{inspect_model, parse, Declaration, Details, ModelType};
use crate::packs::avatar::install::Installed;
use ai_fairy::solo::digest;
use serde::{Deserialize, Serialize};
use std::path::Path;

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", tag = "kind", deny_unknown_fields)]
pub(crate) enum Decision {
    Flat {
        digest: String,
    },
    Include {
        digest: String,
        accepted: bool,
        grant: Option<String>,
    },
}

#[derive(Debug, PartialEq, Eq, Clone, Copy, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) enum Redistribution {
    Confirm,
    Denied,
    AdditionalGrant,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Terms {
    pub digest: String,
    pub name: String,
    pub authors: Vec<String>,
    pub license: String,
    pub conditions: Redistribution,
    pub images: usize,
    pub clips: usize,
    pub flat: bool,
}

pub(in crate::packs) struct Verified {
    pub model: Declaration,
    pub bytes: Vec<u8>,
    pub terms: Terms,
}

fn restriction(details: &Details, flag: Option<&serde_json::Value>) -> Redistribution {
    let text = details.license.to_lowercase();
    let denied = [
        "禁止再分发",
        "禁止二次分发",
        "不得再分发",
        "禁止转载",
        "no redistribution",
        "not for redistribution",
        "redistribution prohibited",
        "redistribution is prohibited",
        "may not redistribute",
        "do not redistribute",
        "再配布禁止",
        "再配布不可",
    ];
    if denied.iter().any(|term| text.contains(term))
        || flag.is_some_and(|v| {
            v.as_bool() == Some(false)
                || v.as_str().is_some_and(|s| {
                    matches!(
                        s.trim().to_ascii_lowercase().as_str(),
                        "false" | "no" | "deny" | "prohibited" | "forbidden"
                    )
                })
        })
    {
        return Redistribution::Denied;
    }
    if flag.and_then(|v| v.as_bool()) == Some(true)
        && !details.authors.is_empty()
        && !details.license.trim().is_empty()
    {
        Redistribution::Confirm
    } else {
        Redistribution::AdditionalGrant
    }
}

impl Installed {
    pub(in crate::packs) fn review(&self, dir: &Path, flat: bool) -> Result<Verified, String> {
        let bytes = self.read(dir)?;
        let model = Declaration {
            src: match self.details.kind {
                ModelType::Glb => "model.glb",
                ModelType::Vrm => "model.vrm",
            }
            .into(),
            kind: self.details.kind,
            clips: self.details.clips.clone(),
            view: self.details.view.clone(),
        };
        let (details, _, _) = inspect_model(&bytes, &model)?;
        if details != self.details {
            return Err("模型元数据已改变，请重新导入核对。".into());
        }
        let (doc, _) = parse(&bytes)?;
        let source = match details.kind {
            ModelType::Vrm => &doc["extensions"]["VRMC_vrm"]["meta"],
            ModelType::Glb => &doc["asset"]["extras"],
        };
        let conditions = restriction(&details, source.get("allowRedistribution"));
        let terms = Terms {
            digest: digest(&bytes),
            name: details.title,
            authors: details.authors,
            license: details.license,
            conditions,
            images: doc["images"].as_array().map_or(0, Vec::len),
            clips: details.animations.len(),
            flat,
        };
        Ok(Verified {
            model,
            bytes,
            terms,
        })
    }
}

impl Terms {
    pub(in crate::packs) fn authorize(
        &self,
        decision: Option<&Decision>,
    ) -> Result<Option<Vec<String>>, String> {
        const CHANGED: &str = "模型已变更，请重新预检并确认使用条件。";
        let Some(decision) = decision else {
            return Err("请先核对模型的独立分发许可。".into());
        };
        let (digest, accepted, grant) = match decision {
            Decision::Flat { digest } => {
                if digest != &self.digest {
                    return Err(CHANGED.into());
                }
                if !self.flat {
                    return Err("纯三维形象缺少可独立使用的二维待机动作。".into());
                }
                return Ok(None);
            }
            Decision::Include {
                digest,
                accepted,
                grant,
            } => (digest, accepted, grant.as_deref().map(str::trim)),
        };
        if digest != &self.digest {
            return Err(CHANGED.into());
        }
        if self.conditions == Redistribution::Denied {
            return Err("模型明确禁止再分发，不能加入独立程序。".into());
        }
        if !accepted {
            return Err("请确认模型、动作与贴图的使用及分发许可。".into());
        }
        if self.conditions == Redistribution::AdditionalGrant
            && grant.is_none_or(|s| s.chars().count() < 8)
        {
            return Err("模型许可信息不完整，请登记可核对的另行授权说明。".into());
        }
        let mut credits = vec![];
        if !self.name.is_empty() {
            credits.push(format!("模型 · {}", self.name));
        }
        credits.extend(self.authors.iter().map(|s| format!("模型作者 · {s}")));
        credits.extend(
            self.license
                .lines()
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(str::to_owned),
        );
        if let Some(text) = grant.filter(|s| !s.is_empty()) {
            if text.chars().count() > 1024 || text.chars().any(char::is_control) {
                return Err("请用 1024 字以内的纯文本说明另行授权。".into());
            }
            credits.push(format!("另行授权 · {text}"));
        }
        Ok(Some(credits))
    }
}
