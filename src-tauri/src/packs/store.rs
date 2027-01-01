//! Preview is private. A successful commit atomically publishes only normalized data.
use super::*;

impl Packs {
    pub fn new(data: PathBuf) -> Self {
        Self {
            dir: data.join("packs-v2"),
            actions: Mutex::new(catalog::Shelf::new(data.join("actions-v1"))),
            pending: Mutex::new(None),
            drafts: Mutex::default(),
            exiting: AtomicBool::new(false),
        }
    }

    pub(super) fn installed(&self, id: &str) -> Result<Info, String> {
        if !valid_id(id) {
            return Err(BROKEN.into());
        }
        not_link(&self.dir)?;
        let dir = child(&self.dir, id)?;
        let info = serde_json::from_slice::<Info>(&bytes(&child(&dir, MANIFEST)?, MAX_JSON)?)
            .map_err(|_| BROKEN)?;
        info.validate(id)?;
        Ok(info)
    }

    pub fn contains(&self, pack_id: &str) -> bool {
        self.installed(pack_id).is_ok()
    }

    // A corrupt manifest or a broken link is absent from the inventory but
    // is not a missing installation. Serialize with finish() until commit.
    pub(crate) fn with_missing_installation<T>(
        &self,
        id: &str,
        commit: impl FnOnce() -> Result<T, String>,
    ) -> Result<T, String> {
        if !valid_id(id) {
            return Err("形象安装编号无效".into());
        }
        let pending = self.pending.try_lock().map_err(|_| BUSY)?;
        if pending.as_ref().is_some_and(|p| p.info.pack_id == id) {
            return Err(BUSY.into());
        }
        match self.dir.symlink_metadata() {
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => return commit(),
            _ => not_link(&self.dir)?,
        };
        match self.dir.join(id).symlink_metadata() {
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => commit(),
            _ => Err("安装副本仍在或无法确认已移除，已保留部位设计。".into()),
        }
    }

    pub(super) fn list(&self) -> Result<Vec<Info>, String> {
        match self.dir.symlink_metadata() {
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(vec![]),
            _ => {
                not_link(&self.dir)?;
            }
        }
        let mut out = Vec::new();
        for item in fs::read_dir(&self.dir).map_err(|_| BROKEN)? {
            let id = item.map_err(|_| BROKEN)?.file_name();
            if let Some(info) = id.to_str().and_then(|key| self.installed(key).ok()) {
                out.push(info);
            }
        }
        out.sort_by(|a, b| {
            a.display_name
                .cmp(&b.display_name)
                .then(a.pack_id.cmp(&b.pack_id))
        });
        Ok(out)
    }

    // Tauri exits the process without dropping all managed state. Wait for a
    // pending write to finish, then drop only our private preview directory.
    // A file picker that returns after this point must not stage another pack.
    pub fn shutdown(&self) {
        self.exiting.store(true, Ordering::Release);
        let mut pending = self.pending.lock().unwrap_or_else(|e| e.into_inner());
        *pending = None;
        self.drafts
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .clear();
    }

    pub(super) fn stage(&self, source: &Path, kind: Kind) -> Result<Preview, String> {
        let mut pending = self.pending.try_lock().map_err(|_| BUSY)?;
        if self.exiting.load(Ordering::Acquire) {
            return Err(EXPIRED.into());
        }
        let token = Builder::new()
            .prefix("pack-")
            .rand_bytes(24)
            .tempdir()
            .map_err(|_| WRITE_FAILED)?;
        let id = token
            .path()
            .file_name()
            .and_then(|s| s.to_str())
            .ok_or(WRITE_FAILED)?
            .to_owned();
        let (info, inputs) = receipt::Inputs::collect(source, || {
            let spec = importers::load(kind, source)?;
            normalize::normalize(spec, id.clone(), token.path())
        })?;
        info.validate(&id)?;
        let pack = Pending {
            info,
            dir: token,
            inputs,
        };
        let duplicate = self
            .list()?
            .iter()
            .any(|item| item.display_name == pack.info.display_name);
        let mut preview = Preview {
            duplicate,
            max_bytes: STORAGE,
            max_packs: MAX_PACKS,
            info: pack.info.clone(),
            preview: pack.info.thumbnail(pack.dir.path())?,
        };
        if duplicate {
            preview
                .info
                .warnings
                .push("已有同名角色。新旧副本各自保留，其他精灵的绑定不会改变。".into());
        }
        *pending = Some(Arc::new(pack));
        Ok(preview)
    }

    pub(super) fn finish(&self, id: &str, commit: bool) -> Result<(), String> {
        let mut lock = self.pending.try_lock().map_err(|_| BUSY)?;
        let pack = lock
            .as_ref()
            .filter(|p| p.info.pack_id == id)
            .ok_or(EXPIRED)?;
        if commit {
            pack.inputs.verify()?;
            fs::create_dir_all(&self.dir).map_err(|_| WRITE_FAILED)?;
            not_link(&self.dir)?;
            let all = self.list()?;
            let total = all
                .iter()
                .fold(pack.info.bytes, |n, item| n.saturating_add(item.bytes));
            // These are durable user imports, not a disposable cache. Never
            // remove an older binding to make space for a new one.
            if all.len() >= MAX_PACKS || total > STORAGE {
                return Err("本地角色空间已满，请移除不用的形象后重试。".into());
            }
            let dest = self.dir.join(id);
            if dest.try_exists().map_err(|_| WRITE_FAILED)? {
                return Err(EXPIRED.into());
            }
            let temp = Builder::new()
                .prefix(".import-")
                .tempdir_in(&self.dir)
                .map_err(|_| WRITE_FAILED)?;
            let mut copied = 0u64;
            for name in pack.info.files()? {
                let path = child(pack.dir.path(), &name)?;
                let size = not_link(&path)?.len();
                copied = copied
                    .checked_add(size)
                    .filter(|n| *n <= pack.info.bytes)
                    .ok_or(WRITE_FAILED)?;
                if fs::copy(path, temp.path().join(name)).map_err(|_| WRITE_FAILED)? != size {
                    return Err(WRITE_FAILED.into());
                }
            }
            if copied != pack.info.bytes {
                return Err(WRITE_FAILED.into());
            }
            if let Some(model) = &pack.info.model {
                // Recheck the staged binary copy, not just the picker source.
                model.read(temp.path())?;
            }
            let info = serde_json::to_vec(&pack.info).map_err(|_| WRITE_FAILED)?;
            if info.len() as u64 > MAX_JSON {
                return Err("角色清单过大".into());
            }
            fs::write(temp.path().join(MANIFEST), info).map_err(|_| WRITE_FAILED)?;
            fs::rename(temp.path(), dest).map_err(|_| WRITE_FAILED)?;
        }
        *lock = None;
        Ok(())
    }

    // The app-owned manifest starts with the import time. Only a successful
    // saved selection updates it, never a preview or a frame read. Losing this
    // best-effort ordering hint cannot roll back a successful profile write.
    pub(crate) fn mark_used(&self, id: &str) {
        let Ok(info) = self.installed(id) else {
            return;
        };
        if let Ok(file) = fs::OpenOptions::new()
            .write(true)
            .open(self.dir.join(id).join(info.manifest()))
        {
            let _ = file.set_modified(std::time::SystemTime::now());
        }
    }

    pub(super) fn inventory(&self, profiles: &Profiles) -> Result<Vec<Installed>, String> {
        Ok(self
            .list()?
            .into_iter()
            .map(|info| {
                let protection = profiles.pack_protection(&info.pack_id);
                let last_used_at = not_link(&self.dir.join(&info.pack_id).join(info.manifest()))
                    .ok()
                    .and_then(|m| m.modified().ok())
                    .and_then(|time| time.duration_since(std::time::UNIX_EPOCH).ok())
                    .and_then(|d| u64::try_from(d.as_millis()).ok());
                Installed {
                    default_library_id: profiles.default_book(&info.pack_id),
                    in_use: protection.is_some(),
                    can_remove: protection.is_none() && self.removable_files(&info).is_ok(),
                    protection,
                    last_used_at,
                    info,
                }
            })
            .collect())
    }

    pub(super) fn remove_if_unused(&self, profiles: &Profiles, id: &str) -> Result<(), String> {
        // A saved binding may have changed since the user opened the dialog.
        let _guard = crate::core::PACK_WRITES
            .lock()
            .map_err(|_| "角色包暂不可用")?;
        if profiles.pack_referenced(id) {
            return Err("形象正在使用、保留用于撤销或配置不可用，请检查绑定。".into());
        }
        self.remove(id)
    }

    pub(super) fn removable_files(&self, info: &Info) -> Result<Vec<PathBuf>, String> {
        Self::known_files(
            &self.dir.join(&info.pack_id),
            info.manifest(),
            &info.files()?,
        )
    }

    pub(super) fn known_files(
        dir: &Path,
        manifest: &str,
        permitted: &BTreeSet<String>,
    ) -> Result<Vec<PathBuf>, String> {
        let mut files = Vec::new();
        // Never recursively delete unrecognised files, even inside our own directory.
        for item in fs::read_dir(dir).map_err(|_| BROKEN)? {
            let file = item.map_err(|_| BROKEN)?;
            let name = file.file_name();
            if !not_link(&file.path())?.is_file() {
                return Err(BROKEN.into());
            }
            if name == manifest {
                continue;
            }
            if !name.to_str().is_some_and(|n| permitted.contains(n)) {
                return Err("目录含有额外文件，已停止移除。".into());
            }
            files.push(file.path());
        }
        Ok(files)
    }

    pub(super) fn remove(&self, id: &str) -> Result<(), String> {
        let _guard = self.pending.try_lock().map_err(|_| BUSY)?;
        let info = self.installed(id).map_err(|_| BROKEN)?;
        let dir = self.dir.join(id);
        Self::remove_files(&dir, info.manifest(), self.removable_files(&info)?)
    }

    pub(super) fn remove_files(
        dir: &Path,
        manifest: &str,
        files: Vec<PathBuf>,
    ) -> Result<(), String> {
        for file in files {
            fs::remove_file(file).map_err(|_| "无法移除本地副本")?;
        }
        fs::remove_file(dir.join(manifest))
            .and_then(|_| fs::remove_dir(dir))
            .map_err(|_| "无法移除本地副本".into())
    }
}
