//! Legacy entry conversion and the appearance reader shared by both formats.
use super::super::lines;
use super::{info, metadata, text, Media, PackSpec, Region, Sheet, Source, LIMIT};
use serde::{Deserialize, Deserializer};
use serde_json::Value;
use std::path::Path;

// A missing optional path is valid. An explicit null is not a string.
fn path<'de, D: Deserializer<'de>>(d: D) -> Result<Option<String>, D::Error> {
    String::deserialize(d).map(Some)
}

#[derive(Deserialize)]
#[serde(
    tag = "type",
    rename_all = "lowercase",
    rename_all_fields = "camelCase",
    deny_unknown_fields
)]
enum Asset {
    Image {
        src: String,
        #[serde(default, deserialize_with = "path")]
        audio: Option<String>,
    },
    Spritesheet {
        src: String,
        frame_width: u32,
        frame_height: u32,
        columns: u32,
        rows: u32,
        frame_count: u32,
        fps: f64,
        #[serde(default, deserialize_with = "path")]
        audio: Option<String>,
    },
    Video {
        src: String,
        #[serde(default, deserialize_with = "path")]
        poster: Option<String>,
    },
}

impl Asset {
    fn resolve(self, media: &mut Media<'_>) -> Result<Source, String> {
        match self {
            Self::Image { src, audio } => Ok(Source::Image {
                src: media.image(&src).map_err(|e| format!("src · {e}"))?,
                audio: audio
                    .map(|s| media.webm(&s))
                    .transpose()
                    .map_err(|e| format!("audio · {e}"))?,
            }),
            Self::Spritesheet {
                src,
                frame_width,
                frame_height,
                columns,
                rows,
                frame_count,
                fps,
                audio,
            } => {
                let sheet = Sheet {
                    frame_width,
                    frame_height,
                    columns,
                    rows,
                    frame_count,
                    fps,
                };
                sheet.preflight()?;
                Ok(Source::Sheet {
                    src: media.image(&src).map_err(|e| format!("src · {e}"))?,
                    sheet,
                    audio: audio
                        .map(|s| media.webm(&s))
                        .transpose()
                        .map_err(|e| format!("audio · {e}"))?,
                })
            }
            Self::Video { src, poster } => Ok(Source::Video {
                src: media.webm(&src).map_err(|e| format!("src · {e}"))?,
                poster: poster
                    .map(|s| media.image(&s))
                    .transpose()
                    .map_err(|e| format!("poster · {e}"))?,
            }),
        }
    }
}

pub(super) fn only(value: &Value, allowed: &[&str]) -> bool {
    value
        .as_object()
        .is_some_and(|obj| obj.keys().all(|k| allowed.contains(&k.as_str())))
}

fn regions(data: &Value) -> Result<Vec<Region>, String> {
    let Some(items) = data.get("regions") else {
        return Ok(Vec::new());
    };
    let items = items
        .as_array()
        .filter(|v| v.len() <= 2)
        .ok_or("最多支持 head 和 body 两个热区。")?;
    let mut out = Vec::new();
    for item in items {
        if !only(item, &["id", "x", "y", "width", "height"]) {
            return Err("角色热区格式无效".into());
        }
        let region: Region =
            serde_json::from_value(item.clone()).map_err(|_| "角色热区格式无效")?;
        if !region.valid() || out.iter().any(|r: &Region| r.id == region.id) {
            return Err("角色热区重复、名称无效或超出画布边界。".into());
        }
        out.push(region);
    }
    Ok(out)
}

fn valid_id(id: &str) -> bool {
    (1..=64).contains(&id.len())
        && id
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'_' | b'-'))
}

pub(super) fn load(root: &Path, pack: &mut PackSpec) -> Result<(), String> {
    let mut data = metadata(root, "fairy.json")?;
    if data["schemaVersion"].as_u64() != Some(1) {
        return Err("仅支持 schemaVersion 为整数 1 的 fairy.json。".into());
    }
    if !only(
        &data,
        &[
            "schemaVersion",
            "name",
            "author",
            "license",
            "attribution",
            "poster",
            "regions",
            "assets",
            "actions",
        ],
    ) {
        return Err("fairy.json 包含未声明的字段。".into());
    }
    if data["name"].as_str().is_none_or(|s| text(s).is_empty()) {
        return Err("请填写角色名称。".into());
    }
    for key in ["name", "author", "license", "attribution"] {
        if let Some(value) = data.get(key) {
            let s = value.as_str().ok_or("角色名称与署名须为文本。")?;
            if s.chars().filter(|c| !c.is_control()).count() > 96 {
                return Err("角色名称及各署名字段最多支持 96 个字符。".into());
            }
        }
    }
    info(pack, &data);
    pack.appearance_file = "fairy.json".into();
    pack.lines_file = OLD_BOOK.into();
    let used = appearance(root, &mut data, pack)?;
    if super::optional(root, OLD_BOOK)? {
        pack.lines = Some(old_book(root, used)?);
    }
    Ok(())
}

pub(super) const OLD_BOOK: &str = "fairy.lines.json";

pub(super) fn old_book(root: &Path, used: u64) -> Result<lines::Source, String> {
    let mut data = metadata(root, OLD_BOOK)?;
    if data
        .as_object_mut()
        .and_then(|obj| obj.remove("schemaVersion"))
        .and_then(|v| v.as_u64())
        != Some(1)
    {
        return Err("仅支持 schemaVersion 为整数 1 的 fairy.lines.json。".into());
    }
    lines::Source::from_value(root, data, used)
}

pub(super) fn appearance(
    root: &Path,
    data: &mut Value,
    pack: &mut PackSpec,
) -> Result<u64, String> {
    pack.regions = regions(data).map_err(|e| format!("regions · {e}"))?;
    let mut media = Media::new(root);
    if let Some(poster) = data.get("poster") {
        pack.poster = Some(
            media
                .image(poster.as_str().ok_or("poster 兜底图路径无效")?)
                .map_err(|e| format!("poster · {e}"))?,
        );
    }
    if pack.model.is_some() && data.get("assets").is_none() {
        return Ok(media.total);
    }
    let assets = data["assets"]
        .as_object_mut()
        .filter(|items| (1..=LIMIT).contains(&items.len()))
        .ok_or("assets 角色包须声明 1 至 256 个资产。")?;
    for (id, asset) in assets {
        if !valid_id(id) {
            return Err("资产编号仅支持 1 至 64 个英文字母、数字、下划线或连字符。".into());
        }
        let item: Asset = serde_json::from_value(asset.take())
            .map_err(|_| format!("assets.{id} · 资产类型或字段无效"))?;
        let source = item
            .resolve(&mut media)
            .map_err(|e| format!("assets.{id} · {e}"))?;
        pack.assets.insert(id.clone(), source);
    }
    pack.actions = serde_json::from_value(data["actions"].take())
        .map_err(|_| "actions 必须将每个动作映射到资产编号数组。")?;
    Ok(media.total)
}
