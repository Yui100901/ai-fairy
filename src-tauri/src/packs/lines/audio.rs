//! Drafts are memory-only. Installed audio tokens address the sorted set of
//! referenced clips in a specific book. Neither form accepts a renderer path.
use super::*;
use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine};
use sha2::{Digest, Sha256};
use std::io::Write;

pub(super) const MAX_AUDIO: u64 = 8 * 1024 * 1024;
pub(super) const AUDIO_ERROR: &str = "语音无效，请选择不超过 8 MiB、10 分钟的 WAV 或 MP3。";

#[derive(Clone)]
pub(in crate::packs) struct Clip {
    format: String,
    pub(super) data: Vec<u8>,
}

impl Clip {
    pub(super) fn format(path: &Path) -> Result<String, String> {
        path.extension()
            .and_then(|s| s.to_str())
            .map(str::to_ascii_lowercase)
            .filter(|s| matches!(s.as_str(), "wav" | "mp3"))
            .ok_or_else(|| AUDIO_ERROR.into())
    }

    fn checked(data: Vec<u8>, format: &str) -> Result<Self, String> {
        let data = crate::tts::validate_audio(data, format).map_err(|_| AUDIO_ERROR)?;
        Ok(Self {
            format: format.into(),
            data,
        })
    }

    pub(super) fn read(path: &Path) -> Result<Self, String> {
        let format = Self::format(path)?;
        Self::checked(bytes(path, MAX_AUDIO)?, &format)
    }

    pub(super) fn name(&self) -> String {
        let digest = URL_SAFE_NO_PAD.encode(Sha256::digest(&self.data));
        format!("line-{digest}.{}", self.format)
    }

    pub(super) fn valid_name(file: &str) -> bool {
        file.strip_prefix("line-")
            .and_then(|s| s.split_once('.'))
            .is_some_and(|(hash, ext)| {
                matches!(ext, "wav" | "mp3")
                    && hash.len() == 43
                    && URL_SAFE_NO_PAD.decode(hash).is_ok()
            })
    }

    pub(super) fn installed(dir: &Path, file: &str) -> Result<Self, String> {
        let clip = Self::read(&child(dir, file)?)?;
        if clip.name() != file {
            return Err("语音内容已变化，请重新导入。".into());
        }
        Ok(clip)
    }

    pub(super) fn export(&self, packs: &Packs, mut path: PathBuf) -> Result<(), String> {
        let _guard = packs.pending.try_lock().map_err(|_| BUSY)?;
        if packs.exiting.load(Ordering::Acquire) {
            return Err(EXPIRED.into());
        }
        let parent = path.parent().ok_or(WRITE_FAILED)?.to_owned();
        packs.check_destination(&parent)?;
        if path.extension().is_none() {
            path.set_extension(&self.format);
        }
        if Self::format(&path)? != self.format {
            return Err("请保留原语音文件的扩展名。".into());
        }
        let mut temp = tempfile::NamedTempFile::new_in(parent).map_err(|_| WRITE_FAILED)?;
        temp.write_all(&self.data).map_err(|_| WRITE_FAILED)?;
        temp.persist_noclobber(path)
            .map_err(|_| "保存失败，请选择未使用的文件名。")?;
        Ok(())
    }
}

impl Packs {
    pub fn stage_audio(&self, bytes: Vec<u8>, format: &str) -> Result<String, String> {
        self.keep_clip(Clip::checked(bytes, format)?)
    }

    pub(super) fn keep_clip(&self, clip: Clip) -> Result<String, String> {
        let mut drafts = self.drafts.lock().map_err(|_| BUSY)?;
        if self.exiting.load(Ordering::Acquire) {
            return Err(EXPIRED.into());
        }
        let total: u64 = drafts.values().map(|clip| clip.data.len() as u64).sum();
        if drafts.len() >= 256 || total + clip.data.len() as u64 > STORAGE {
            return Err("临时语音已满，请先保存台词库或清除未用语音。".into());
        }
        let mut key = [0u8; 16];
        getrandom::fill(&mut key).map_err(|_| WRITE_FAILED)?;
        let token = format!("draft-{}", URL_SAFE_NO_PAD.encode(key));
        drafts.insert(token.clone(), clip);
        Ok(token)
    }

    pub(super) fn clip(&self, audio: &str) -> Result<Clip, String> {
        if audio.starts_with("draft-") {
            return self
                .drafts
                .lock()
                .map_err(|_| BUSY)?
                .get(audio)
                .cloned()
                .ok_or_else(|| "临时语音已失效。".into());
        }
        let (id, key) = audio.split_once(':').ok_or(INVALID)?;
        let index = key.parse::<usize>().map_err(|_| INVALID)?;
        let file = self
            .book(id)?
            .ok_or(INVALID)?
            .clips()
            .into_iter()
            .nth(index)
            .ok_or(INVALID)?;
        Clip::installed(&child(&self.dir, id)?, &file)
    }

    pub(super) fn discard_clip(&self, audio: &str) -> Result<(), String> {
        self.drafts.lock().map_err(|_| BUSY)?.remove(audio);
        Ok(())
    }
}

pub(super) fn save_dialog(
    window: &WebviewWindow,
    packs: &Packs,
    audio: &str,
) -> Result<bool, String> {
    let clip = packs.clip(audio)?;
    let Some(file) = window
        .dialog()
        .file()
        .set_parent(window)
        .set_title("另存语音，请选择未使用的文件名")
        .set_file_name(format!("AI-Fairy.{}", clip.format))
        .add_filter(clip.format.to_ascii_uppercase(), &[&clip.format])
        .blocking_save_file()
    else {
        return Ok(false);
    };
    clip.export(packs, file.into_path().map_err(|_| "仅支持本地文件")?)?;
    Ok(true)
}
