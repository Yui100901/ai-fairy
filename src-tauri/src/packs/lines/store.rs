//! Standalone libraries own their media even when copied from a pack. A
//! private index pins the visible sidecar and defines the removal allowlist.
use super::*;

const LIB_MANIFEST: &str = "library.json";

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct Saved {
    id: String,
    bytes: u64,
    index: Index,
}

fn independent(id: &str) -> bool {
    id.strip_prefix("lib-")
        .is_some_and(|key| key.len() == 24 && key.bytes().all(|b| b.is_ascii_alphanumeric()))
}

impl Packs {
    fn saved(&self, id: &str) -> Result<Saved, String> {
        if !independent(id) {
            return Err(INVALID.into());
        }
        let path = child(&child(&self.dir, id)?, LIB_MANIFEST)?;
        let saved: Saved = serde_json::from_slice(&bytes(&path, MAX_JSON)?).map_err(|_| INVALID)?;
        if saved.id != id || !saved.index.valid() || saved.bytes > STORAGE {
            return Err(INVALID.into());
        }
        Ok(saved)
    }

    fn libraries(&self) -> Result<Vec<Saved>, String> {
        if !self.dir.try_exists().map_err(|_| INVALID)? {
            return Ok(vec![]);
        }
        not_link(&self.dir)?;
        let mut out = Vec::new();
        for file in fs::read_dir(&self.dir).map_err(|_| INVALID)? {
            let name = file.map_err(|_| INVALID)?.file_name();
            if let Some(saved) = name.to_str().and_then(|id| self.saved(id).ok()) {
                out.push(saved);
            }
        }
        Ok(out)
    }

    pub(super) fn summaries(&self) -> Result<Vec<BookSummary>, String> {
        let libs = self.libraries()?.into_iter().map(|s| (s.id, s.index));
        let packs = self
            .list()?
            .into_iter()
            .filter_map(|info| info.lines.map(|index| (info.pack_id, index)));
        let mut all: Vec<_> = libs
            .chain(packs)
            .map(|(id, index)| BookSummary {
                id,
                name: index.name,
                count: index.count,
                audio_count: index.clips.len(),
            })
            .collect();
        all.sort_by(|a, b| a.name.cmp(&b.name).then(a.id.cmp(&b.id)));
        Ok(all)
    }

    pub(in crate::packs) fn book(&self, id: &str) -> Result<Option<Book>, String> {
        let index = if valid_id(id) {
            let Some(index) = self.installed(id)?.lines else {
                return Ok(None);
            };
            index
        } else {
            self.saved(id).map_err(|_| INVALID)?.index
        };
        let dir = child(&self.dir, id)?;
        let book = Book::read(&dir).map_err(|_| INVALID)?;
        if book.index()? != index {
            return Err(INVALID.into());
        }
        Ok(Some(book))
    }

    // A visual-only pack legitimately has no dialogue.
    // A declared sidecar with unreadable clips must fail the same verification
    // whether it was explicitly selected or inherited from the look.
    pub fn check_selection(
        &self,
        pack: Option<&str>,
        selected: Option<&str>,
    ) -> Result<bool, String> {
        let bundled = if let Some(id) = pack {
            self.installed(id)
                .map_err(|_| "形象不存在或已损坏，请重新选择")?
                .lines
                .is_some()
        } else {
            false
        };
        match selected.or(pack.filter(|_| bundled)) {
            None | Some("none") => Ok(false),
            Some(id) if self.has_book(id) => Ok(true),
            _ => Err("台词库不存在或已损坏，请重新选择".into()),
        }
    }

    pub(crate) fn scene_lines(&self, id: &str) -> Result<serde_json::Value, String> {
        Ok(self
            .book(id)?
            .map(|book| serde_json::json!(book.library(id).book.lines))
            .unwrap_or_else(|| serde_json::json!([])))
    }

    pub fn has_book(&self, id: &str) -> bool {
        self.book(id).ok().flatten().is_some_and(|book| {
            let dir = self.dir.join(id);
            book.check_media(&dir, 0).is_ok()
                && book
                    .clips()
                    .iter()
                    .all(|name| Clip::installed(&dir, name).is_ok())
        })
    }

    pub fn line_matches(&self, library_id: &str, id: &str, text: &str, force_tts: bool) -> bool {
        self.book(library_id).ok().flatten().is_some_and(|book| {
            book.lines.iter().any(|line| {
                line.id == id
                    && line.text == text
                    && (force_tts
                        || matches!(line.voice.as_str(), "tts" | "preferTts" | "preferAudio"))
            })
        })
    }

    pub(in crate::packs) fn save_library(
        &self,
        book: Book,
        source: Option<&Path>,
    ) -> Result<Library, String> {
        let _guard = self.pending.try_lock().map_err(|_| BUSY)?;
        if self.exiting.load(Ordering::Acquire) {
            return Err(EXPIRED.into());
        }
        fs::create_dir_all(&self.dir).map_err(|_| WRITE_FAILED)?;
        not_link(&self.dir)?;
        let libs = self.libraries()?;
        if libs.len() >= MAX_PACKS {
            return Err("独立台词库已达 256 个，请移除未使用的台词库。".into());
        }
        let temp = Builder::new()
            .prefix(".lib-")
            .rand_bytes(24)
            .tempdir_in(&self.dir)
            .map_err(|_| WRITE_FAILED)?;
        let id = temp
            .path()
            .file_name()
            .and_then(|s| s.to_str())
            .and_then(|s| s.strip_prefix('.'))
            .filter(|s| independent(s))
            .ok_or(WRITE_FAILED)?;
        let dir = self.dir.join(id);
        let mut size = 0;
        let stored = book.write(temp.path(), &mut size, |token| match source {
            Some(root) => Clip::read(&child(root, token)?),
            None => self.clip(token),
        })?;
        if libs.iter().fold(size, |n, lib| n.saturating_add(lib.bytes)) > STORAGE {
            return Err("独立台词库合计超过 256 MiB，请移除未使用的台词库。".into());
        }
        let saved = Saved {
            id: id.into(),
            bytes: size,
            index: stored.index()?,
        };
        let data = serde_json::to_vec(&saved).map_err(|_| WRITE_FAILED)?;
        fs::write(temp.path().join(LIB_MANIFEST), data).map_err(|_| WRITE_FAILED)?;
        if self.exiting.load(Ordering::Acquire) || dir.try_exists().map_err(|_| WRITE_FAILED)? {
            return Err(WRITE_FAILED.into());
        }
        fs::rename(temp.path(), dir).map_err(|_| WRITE_FAILED)?;
        Ok(stored.library(id))
    }

    pub(in crate::packs) fn import_library(&self, file: &Path) -> Result<Library, String> {
        let root = file.parent().ok_or(INVALID)?;
        let source = importers::standalone(file)?;
        self.save_library(source.book, Some(root))
    }

    pub(in crate::packs) fn delete_library(
        &self,
        profiles: &Profiles,
        id: &str,
    ) -> Result<(), String> {
        let _bindings = crate::core::PACK_WRITES.lock().map_err(|_| BUSY)?;
        if !independent(id) {
            return Err("原配台词库随形象一起管理。".into());
        }
        if profiles.book_referenced(id) {
            return Err("台词库正在被作品、精灵或形象默认设置使用，或配置不可用。".into());
        }
        let _pending = self.pending.try_lock().map_err(|_| BUSY)?;
        if self.exiting.load(Ordering::Acquire) {
            return Err(EXPIRED.into());
        }
        let mut files = self.saved(id)?.index.clips;
        files.insert(SIDECAR.into());
        let dir = child(&self.dir, id)?;
        let files = Self::known_files(&dir, LIB_MANIFEST, &files)?;
        Self::remove_files(&dir, LIB_MANIFEST, files)
    }

    pub(in crate::packs) fn write_library(
        &self,
        id: &str,
        book: Book,
        root: &Path,
        used: &mut u64,
    ) -> Result<(), String> {
        let dir = child(&self.dir, id)?;
        book.write(root, used, |file| Clip::installed(&dir, file))?;
        Ok(())
    }

    #[cfg(test)]
    pub(crate) fn test_book(&self) -> String {
        let book = serde_json::from_value(serde_json::json!({
            "name":"测试台词", "lines":[{"id":"hello","text":"你好","scene":"summon",
            "priority":0,"weight":1,"cooldown":0,"voice":"tts"}]
        }))
        .unwrap();
        self.save_library(book, None).unwrap().id
    }
}
