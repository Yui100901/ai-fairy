//! A picker selection is valid only while its consumed files still match.
//! All importers read through decode::bytes on one synchronous worker. Scope
//! collection to that worker so playback and other pickers cannot contribute.
use super::{bytes, child, not_link, BTreeMap, Path, PathBuf, STORAGE};
use sha2::{Digest, Sha256};
use std::cell::RefCell;

const CHANGED: &str = "源文件已更改或不可读，请取消导入并重新预览。";

pub(super) struct Inputs {
    root: PathBuf,
    files: BTreeMap<String, (u64, [u8; 32])>,
    used: u64,
}

thread_local! {
    static ACTIVE: RefCell<Option<Inputs>> = const { RefCell::new(None) };
}

pub(super) fn record(path: &Path, data: &[u8]) -> Result<(), String> {
    ACTIVE.with_borrow_mut(|active| {
        let Some(inputs) = active.as_mut() else {
            return Ok(());
        };
        let key = path
            .strip_prefix(&inputs.root)
            .ok()
            .and_then(Path::to_str)
            .ok_or(CHANGED)?
            .replace(std::path::MAIN_SEPARATOR, "/");
        let value = (data.len() as u64, Sha256::digest(data).into());
        match inputs.files.insert(key, value) {
            Some(old) if value != old => return Err(CHANGED.into()),
            Some(_) => return Ok(()),
            None => inputs.used += value.0,
        }
        if inputs.used > STORAGE {
            return Err("所有引用的清单、媒体与语音合计不得超过 256 MiB。".into());
        }
        Ok(())
    })
}

impl Inputs {
    pub(super) fn collect<T>(
        path: &Path,
        read: impl FnOnce() -> Result<T, String>,
    ) -> Result<(T, Self), String> {
        let root = if not_link(path)?.is_dir() {
            path
        } else {
            path.parent().ok_or(CHANGED)?
        };
        struct Clear;
        impl Drop for Clear {
            fn drop(&mut self) {
                ACTIVE.take();
            }
        }
        let _clear = Clear;
        ACTIVE.set(Some(Self {
            root: root.to_owned(),
            files: BTreeMap::new(),
            used: 0,
        }));
        let item = read()?;
        Ok((item, ACTIVE.take().ok_or(CHANGED)?))
    }

    pub(super) fn verify(&self) -> Result<(), String> {
        for (key, (len, hash)) in &self.files {
            let data = child(&self.root, key)
                .and_then(|file| bytes(&file, *len))
                .map_err(|_| CHANGED)?;
            if data.len() as u64 != *len || <[u8; 32]>::from(Sha256::digest(&data)) != *hash {
                return Err(CHANGED.into());
            }
        }
        Ok(())
    }
}
