//! Import a local dsh-pet species only. Instance IDs, prompts, providers and
//! playback policies never become AI Fairy profiles or runtime configuration.
use super::{
    bytes, child, decode, formats, motion, not_link, webm, Info, Pending, BROKEN, STORAGE,
    WRITE_FAILED,
};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use sha2::{Digest, Sha256};
use std::{
    collections::{BTreeMap, BTreeSet},
    fs,
    path::Path,
};

const LIMIT: usize = 256;
const MAX_MEDIA: u64 = 16 * 1024 * 1024;
const NAME: &str = "动画名应为当前角色目录内的文件名，不含路径或链接。";
const CONFIG: &str = "请选择同前缀的 *-config.json 和 *-animation 目录。";

#[derive(Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Movie {
    id: u16,
    picture: [u8; 32],
    sound: Option<[u8; 32]>,
}

impl Movie {
    fn path(&self, audio: bool) -> String {
        format!("{}-{}.webm", if audio { "sound" } else { "movie" }, self.id)
    }
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Videos {
    pub(super) photo: bool,
    pools: BTreeMap<String, Vec<Movie>>,
}

impl Videos {
    pub(super) fn valid(&self, actions: &[String]) -> bool {
        self.pools.contains_key("idle")
            && self.pools.len() == actions.len()
            && self.pools.iter().all(|(action, pool)| {
                actions.contains(action)
                    && !pool.is_empty()
                    && pool.len() <= LIMIT
                    && pool.iter().all(|video| usize::from(video.id) < LIMIT)
            })
    }

    pub(super) fn files(&self) -> BTreeSet<String> {
        let mut files = BTreeSet::new();
        for movie in self.pools.values().flatten() {
            files.insert(movie.path(false));
            if movie.sound.is_some() {
                files.insert(movie.path(true));
            }
        }
        files
    }

    pub(super) fn actions(&self) -> impl Iterator<Item = String> + '_ {
        self.pools.keys().cloned()
    }

    pub(super) fn options(&self, action: &str) -> Vec<Choice> {
        self.pools[action]
            .iter()
            .map(|m| Choice {
                id: m.id,
                audio: m.sound.is_some(),
            })
            .collect()
    }
}

#[derive(Serialize)]
pub(super) struct Choice {
    id: u16,
    audio: bool,
}

pub(super) fn read(
    dir: &Path,
    info: &Info,
    action: &str,
    id: u16,
    audio: bool,
) -> Result<Vec<u8>, String> {
    let key = motion::resolve(info, action);
    let movie = info
        .videos
        .as_ref()
        .and_then(|v| v.pools.get(key))
        .and_then(|pool| pool.iter().find(|movie| movie.id == id))
        .ok_or(BROKEN)?;
    let expected = if audio {
        movie.sound.ok_or(BROKEN)?
    } else {
        movie.picture
    };
    let data = bytes(&child(dir, &movie.path(audio))?, MAX_MEDIA)?;
    if <[u8; 32]>::from(Sha256::digest(&data)) != expected {
        return Err(BROKEN.into());
    }
    Ok(data)
}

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

fn safe(value: &Value) -> bool {
    match value {
        Value::Object(items) => items.iter().all(|(k, v)| {
            !matches!(
                k.to_ascii_lowercase().as_str(),
                "script"
                    | "scripts"
                    | "plugin"
                    | "plugins"
                    | "command"
                    | "exec"
                    | "onload"
                    | "html"
            ) && safe(v)
        }),
        Value::Array(items) => items.iter().all(safe),
        Value::String(s) => {
            let s = s.trim().to_ascii_lowercase();
            !s.contains("://")
                && !["//", "\\\\", "javascript:", "data:", "file:"]
                    .iter()
                    .any(|p| s.starts_with(p))
                && !s.contains("<script")
        }
        _ => true,
    }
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
        let ext = name.rsplit('.').next().unwrap_or("").to_ascii_lowercase();
        if matches!(
            ext.as_str(),
            "js" | "mjs"
                | "cjs"
                | "ts"
                | "html"
                | "py"
                | "ps1"
                | "bat"
                | "cmd"
                | "sh"
                | "exe"
                | "dll"
                | "vbs"
                | "lua"
        ) {
            return Err("角色目录包含脚本或可执行文件，请移除后重试。".into());
        }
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
    for value in values.as_array().ok_or("动作池应为数组")? {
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

fn store(pack: &mut Pending, name: &str, data: &[u8]) -> Result<[u8; 32], String> {
    pack.info.bytes += data.len() as u64;
    if pack.info.bytes > STORAGE || data.len() as u64 > MAX_MEDIA {
        return Err("动作超出本地视频空间限制。".into());
    }
    fs::write(pack.strips.path().join(name), data).map_err(|_| WRITE_FAILED)?;
    Ok(Sha256::digest(data).into())
}

pub(super) fn load(source: &Path, pack: &mut Pending) -> Result<(), String> {
    let (root, file) = if source.is_dir() {
        let mut entries = files(source)?
            .into_iter()
            .filter(|n| n.ends_with("-config.json"));
        let file = entries
            .next()
            .ok_or("目录中缺少 character.json、manifest.json 或 *-config.json。")?;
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
    let data = formats::metadata(root, &file)?;
    if !safe(&data) {
        return Err("请移除配置中的脚本、插件或远程链接。".into());
    }
    pack.info.display_name = prefix.to_owned();
    formats::info(pack, &data);
    let groups = pools(&data["animations"])?;
    let dir = child(root, &format!("{prefix}-animation")).map_err(|e| format!("{CONFIG} {e}"))?;
    let available = files(&dir)?;
    for name in &available {
        if !not_link(&dir.join(name))?.is_file() {
            return Err("动画目录请仅放置平铺的文件。".into());
        }
    }
    let mut movies: BTreeMap<String, Movie> = BTreeMap::new();
    let mut videos = Videos {
        photo: false,
        pools: BTreeMap::new(),
    };
    let mut muted = false;
    let mut source_size = 0u64;
    for (action, names) in groups {
        let mut pool = Vec::new();
        for name in names {
            if let Some(movie) = movies.get(&name) {
                pool.push(movie.clone());
                continue;
            }
            if movies.len() >= LIMIT {
                return Err("最多导入 256 段视频。".into());
            }
            let filename = format!("{name}.webm");
            let video = child(&dir, &filename)
                .and_then(|path| bytes(&path, MAX_MEDIA))
                .map_err(|e| format!("{filename} · {e}"))?;
            source_size += video.len() as u64;
            if source_size > STORAGE {
                return Err("单个角色的视频源文件合计不得超过 256 MiB。".into());
            }
            let media = webm::split(&video).map_err(|e| format!("{filename} · {e}"))?;
            let id = movies.len() as u16;
            let mut movie = Movie {
                id,
                picture: [0; 32],
                sound: None,
            };
            movie.picture = store(pack, &movie.path(false), &media.video)?;
            if let Some(audio) = media.audio {
                movie.sound = Some(store(pack, &movie.path(true), &audio)?);
            }
            muted |= media.muted;
            movies.insert(name, movie.clone());
            pool.push(movie);
        }
        videos.pools.insert(action.into(), pool);
    }
    let first = stem(data["animations"]["idle"][0].as_str().unwrap_or("idle"))?;
    for base in [first, "idle", "poster"] {
        for ext in ["png", "webp"] {
            let name = format!("{base}.{ext}");
            if !videos.photo && available.contains(&name) {
                pack.frames
                    .insert("idle".into(), decode::frame(&child(&dir, &name)?)?);
                videos.photo = true;
            }
        }
    }
    if muted {
        pack.info
            .warnings
            .push("部分音轨无法读取，相应动作将静音播放。".into());
    }
    pack.info.videos = Some(videos);
    Ok(())
}
