//! Validate source files before the normalizer allocates or decodes any frame.
use super::super::{
    decode::{child, not_link},
    MAX_MEDIA, STORAGE,
};
use std::{
    collections::BTreeSet,
    fs,
    path::{Path, PathBuf},
};

const UNREADABLE: &str = "无法检查角色目录";

// Inspect unreferenced files too. A bounded iterative walk avoids both deep
// recursion and an unbounded traversal of an accidentally selected home folder.
pub(super) fn scan(root: &Path) -> Result<(), String> {
    let mut dirs = vec![root.to_path_buf()];
    let mut remaining = 16_384;
    while let Some(dir) = dirs.pop() {
        if !not_link(&dir)?.is_dir() {
            return Err(UNREADABLE.into());
        }
        for entry in fs::read_dir(&dir).map_err(|_| UNREADABLE)? {
            if remaining == 0 {
                return Err("目录内容过多，请仅选择角色所在的子目录。".into());
            }
            remaining -= 1;
            let name = entry
                .map_err(|_| UNREADABLE)?
                .file_name()
                .into_string()
                .map_err(|_| UNREADABLE)?;
            let path = child(&dir, &name)?;
            let meta = not_link(&path)?;
            if meta.is_dir() {
                dirs.push(path);
            } else if !meta.is_file() {
                return Err("角色目录仅允许普通文件和目录。".into());
            } else if name.rsplit_once('.').is_some_and(|(_, ext)| {
                matches!(
                    ext.to_ascii_lowercase().as_str(),
                    "js" | "mjs"
                        | "cjs"
                        | "ts"
                        | "html"
                        | "htm"
                        | "py"
                        | "ps1"
                        | "bat"
                        | "cmd"
                        | "sh"
                        | "exe"
                        | "dll"
                        | "vbs"
                        | "lua"
                )
            }) {
                return Err("角色目录包含脚本或可执行文件，请移除后重试。".into());
            }
        }
    }
    Ok(())
}

pub(super) struct Media<'a> {
    root: &'a Path,
    seen: BTreeSet<PathBuf>,
    pub(super) total: u64,
}

impl<'a> Media<'a> {
    pub(super) fn new(root: &'a Path) -> Self {
        Self {
            root,
            seen: BTreeSet::new(),
            total: 0,
        }
    }

    pub(super) fn image(&mut self, path: &str) -> Result<PathBuf, String> {
        self.file(path, false)
    }

    pub(super) fn webm(&mut self, path: &str) -> Result<PathBuf, String> {
        self.file(path, true)
    }

    fn file(&mut self, path: &str, webm: bool) -> Result<PathBuf, String> {
        let file = child(self.root, path)?;
        let ext = file
            .extension()
            .and_then(|s| s.to_str())
            .unwrap_or_default()
            .to_ascii_lowercase();
        let max = match (webm, ext.as_str()) {
            (false, "png" | "webp") => 32 * 1024 * 1024,
            (true, "webm") => MAX_MEDIA,
            (false, _) => return Err("仅支持 PNG 和 WebP 图片".into()),
            (true, _) => return Err("视频和音轨仅支持 WebM".into()),
        };
        let meta = not_link(&file)?;
        if !meta.is_file() || meta.len() > max {
            return Err("文件类型或大小超出限制".into());
        }
        if self.seen.insert(file.clone()) {
            self.total += meta.len();
            if self.total > STORAGE {
                return Err("单个角色的源媒体文件合计不得超过 256 MiB。".into());
            }
        }
        Ok(file)
    }
}
