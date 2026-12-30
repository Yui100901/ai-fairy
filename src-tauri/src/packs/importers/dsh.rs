//! Import only the selected species. Ignore instances, providers, prompts and
//! playback policies. The shared normalizer handles video and audio tracks.
use super::{child, info, metadata, not_link, text, Media, PackSpec, Source, LIMIT};
use serde_json::Value;
use std::{collections::BTreeMap, fs, path::Path};

const NAME: &str = "动画名应为当前角色目录内的文件名，不含路径或链接。";
const CONFIG: &str = "请选择同前缀的 *-config.json 和 *-animation 目录。";

fn stem(raw: &str) -> Result<&str, String> {
    let name = raw.strip_suffix(".webm").unwrap_or(raw);
    if name.is_empty()
        || name.len() > 200
        || name.starts_with('.')
        || name.ends_with([' ', '.'])
        || name.contains(['/', '\\', ':', '*', '?', '"', '<', '>', '|'])
        || name.chars().any(char::is_control)
        || name.trim() != name
    {
        return Err(NAME.into());
    }
    Ok(name)
}

fn files(root: &Path) -> Result<Vec<String>, String> {
    let mut names = Vec::new();
    for entry in fs::read_dir(root).map_err(|_| CONFIG)? {
        if names.len() >= 512 {
            return Err("单个目录最多接受 512 项。".into());
        }
        let name = entry
            .map_err(|_| CONFIG)?
            .file_name()
            .into_string()
            .map_err(|_| NAME)?;
        names.push(name);
    }
    Ok(names)
}

type Pools = BTreeMap<&'static str, Vec<String>>;

fn add(pools: &mut Pools, action: &'static str, value: &Value) -> Result<(), String> {
    if value.is_null() {
        return Ok(());
    }
    let name = value
        .as_str()
        .or_else(|| value["name"].as_str())
        .ok_or("动画应包含名称")?;
    let name = stem(name)?.to_owned();
    let group = pools.entry(action).or_default();
    if !group.contains(&name) {
        if group.len() >= LIMIT {
            return Err("单个动作池过大。".into());
        }
        group.push(name);
    }
    Ok(())
}

fn append(pools: &mut Pools, action: &'static str, values: &Value) -> Result<(), String> {
    if values.is_null() {
        return Ok(());
    }
    let values = values.as_array().ok_or("动作池应为数组")?;
    if values.len() > LIMIT {
        return Err("单个动作池过大。".into());
    }
    for value in values {
        add(pools, action, value)?;
    }
    Ok(())
}

fn pools(a: &Value) -> Result<Pools, String> {
    let mut pools = Pools::new();
    for (source, action) in [
        ("idle", "idle"),
        ("drag", "dragging"),
        ("clicks", "touched"),
        ("turn", "moving"),
        ("impacts", "playing"),
        ("listening", "listening"),
    ] {
        append(&mut pools, action, &a[source])?;
    }
    append(&mut pools, "moving", &a["moves"]["actions"])?;
    for category in a["categories"].as_array().into_iter().flatten() {
        let action = match category["id"].as_str() {
            Some("思考" | "thinking") => "thinking",
            Some("聆听" | "listening") => "listening",
            Some("开心" | "happy") => "happy",
            _ => "playing",
        };
        append(&mut pools, action, &category["actions"])?;
    }
    for setup in a["sleep"].as_array().into_iter().flatten() {
        append(&mut pools, "sleep", &setup["loop"])?;
        // Check unsupported transition names too. Never interpret them as paths.
        for edge in ["start", "end"] {
            append(&mut Pools::new(), "sleep", &setup[edge])?;
        }
    }
    let events = &a["events"];
    append(&mut pools, "talking", &events["whisper"])?;
    let work = &events["workStatus"];
    for (index, action) in ["thinking", "thinking", "done", "listening", "done", "tired"]
        .into_iter()
        .enumerate()
    {
        add(&mut pools, action, &work[index])?;
    }
    let balance = &events["balance"];
    for (index, action) in ["restored", "restored", "happy", "low", "low", "empty"]
        .into_iter()
        .enumerate()
    {
        add(&mut pools, action, &balance[index])?;
    }
    if !pools.contains_key("idle") {
        return Err("视频包缺少 animations.idle 待机动作。".into());
    }
    Ok(pools)
}

pub(super) fn load(source: &Path, pack: &mut PackSpec) -> Result<(), String> {
    let (root, file) = if source.is_dir() {
        let mut entries = files(source)?
            .into_iter()
            .filter(|n| n.ends_with("-config.json"));
        let Some(file) = entries.next() else {
            if super::optional(source, "fairy.json")? {
                return Err(super::RETIRED.into());
            }
            return Err("目录中缺少 character.json、manifest.json 或 *-config.json。".into());
        };
        if entries.next().is_some() {
            return Err("有多个角色，请用「选择视频配置」指定一个 *-config.json。".into());
        }
        (source, file)
    } else {
        (
            source.parent().ok_or(CONFIG)?,
            source
                .file_name()
                .and_then(|s| s.to_str())
                .ok_or(CONFIG)?
                .to_owned(),
        )
    };
    not_link(root)?;
    let prefix = file.strip_suffix("-config.json").ok_or(CONFIG)?;
    if prefix != stem(prefix)? {
        return Err(CONFIG.into());
    }
    let data = metadata(root, &file)?;
    pack.display_name = text(prefix);
    info(pack, &data);
    let groups = pools(&data["animations"])?;
    if data["animations"]["sleep"]
        .as_array()
        .into_iter()
        .flatten()
        .any(|item| item.get("start").is_some() || item.get("end").is_some())
    {
        pack.warnings
            .push("睡眠动作只保留循环片段，已跳过入睡与唤醒过渡。".into());
    }
    let dir = child(root, &format!("{prefix}-animation")).map_err(|e| format!("{CONFIG} {e}"))?;
    super::media::scan(&dir)?;
    let available = files(&dir)?;
    for name in &available {
        if !not_link(&dir.join(name))?.is_file() {
            return Err("动画目录请仅放置平铺的文件。".into());
        }
    }
    let mut media = Media::new(&dir);
    let mut ids = BTreeMap::<String, String>::new();
    let first = groups["idle"][0].clone();
    for (action, names) in groups {
        let mut pool = Vec::new();
        for name in names {
            if let Some(id) = ids.get(&name) {
                pool.push(id.clone());
                continue;
            }
            if ids.len() >= LIMIT {
                return Err("最多导入 256 段视频。".into());
            }
            let filename = format!("{name}.webm");
            let src = media
                .webm(&filename)
                .map_err(|e| format!("{filename} · {e}"))?;
            let id = format!("movie-{}", ids.len());
            pack.assets
                .insert(id.clone(), Source::Video { src, poster: None });
            ids.insert(name, id.clone());
            pool.push(id);
        }
        pack.actions.insert(action.into(), pool);
    }
    for base in [first.as_str(), "idle", "poster"] {
        for ext in ["png", "webp"] {
            let name = format!("{base}.{ext}");
            if available.contains(&name) {
                pack.poster = Some(media.image(&name)?);
                return Ok(());
            }
        }
    }
    Ok(())
}
