use super::{
    groups, Config, GroupEdit, PetId, Profile, ProfilePatch, Recovery, Snapshot, Status, VERSION,
};
use serde::Deserialize;
use std::{
    borrow::Cow,
    collections::BTreeSet,
    fs::{self, File, OpenOptions},
    io::{ErrorKind, Read, Write},
    path::{Path, PathBuf},
};
use tempfile::{Builder, NamedTempFile};

// On Unix a concurrent child spawn can temporarily inherit the open file
// description until exec. Closing the parent's descriptor alone would leave
// the advisory lock held during that interval. Explicitly unlock on all paths.
struct ConfigLock(File);

impl Drop for ConfigLock {
    fn drop(&mut self) {
        let _ = self.0.unlock();
    }
}

const PRIMARY: &str = "profiles.json";
const BACKUP: &str = "profiles.backup.json";
const LOCK: &str = "profiles.lock";
// Cap allocation by serialized size, independent of the number of profiles.
const MAX_BYTES: u64 = 16 * 1024 * 1024;
const IO_ERROR: &str = "无法保存精灵设置，请检查目录权限和磁盘空间";
const CHAT_ERROR: &str = "无法核实这只精灵的直连撤权记录，请检查设置目录并重新启动";

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Header {
    schema_version: u64,
}

fn decode(bytes: &[u8]) -> Result<Config, Status> {
    let header: Header = serde_json::from_slice(bytes).map_err(|_| Status::Damaged)?;
    if header.schema_version != VERSION {
        return Err(Status::Future);
    }
    let config: Config = serde_json::from_slice(bytes).map_err(|_| Status::Damaged)?;
    if config.roster_revision > super::MAX_JS_INTEGER {
        return Err(Status::Damaged);
    }
    config.tts.validate().map_err(|_| Status::Damaged)?;
    let mut ids = std::collections::BTreeSet::new();
    for p in &config.pets {
        if !ids.insert(p.id) || p.validate().is_err() || p.tts.validate(&config.tts).is_err() {
            return Err(Status::Damaged);
        }
    }
    config.validate_chat().map_err(|_| Status::Damaged)?;
    config.validate_studio().map_err(|_| Status::Damaged)?;
    Ok(config)
}

fn read(dir: &Path, name: &str) -> Result<Option<Vec<u8>>, Status> {
    // A file in place of the configuration directory can report NotFound on Windows.
    if dir.is_file() {
        return Err(Status::Unavailable);
    }
    let path = dir.join(name);
    match path.symlink_metadata() {
        Err(e) if e.kind() == ErrorKind::NotFound => return Ok(None),
        Ok(meta) if meta.is_file() && meta.len() <= MAX_BYTES => {}
        _ => return Err(Status::Unavailable),
    }
    let mut bytes = Vec::new();
    File::open(path)
        .and_then(|f| f.take(MAX_BYTES + 1).read_to_end(&mut bytes))
        .map_err(|_| Status::Unavailable)?;
    if bytes.len() as u64 > MAX_BYTES {
        return Err(Status::Unavailable);
    }
    Ok(Some(bytes))
}

#[cfg(any(feature = "solo-host", test))]
pub(super) fn cleanup_configs(dir: &Path) -> Result<Vec<Config>, Status> {
    let mut configs = Vec::new();
    for file in [PRIMARY, BACKUP] {
        if let Some(bytes) = read(dir, file)? {
            configs.push(decode(&bytes)?);
        }
    }
    Ok(configs)
}

fn staged_file(dir: &Path, prefix: &str, bytes: &[u8]) -> std::io::Result<NamedTempFile> {
    let mut pending = Builder::new().prefix(prefix).tempfile_in(dir)?;
    pending.write_all(bytes)?;
    pending.as_file().sync_all()?;
    Ok(pending)
}

fn replace(dir: &Path, name: &str, bytes: &[u8]) -> Result<(), String> {
    staged_file(dir, ".profiles-pending-", bytes)
        .and_then(|f| f.persist(dir.join(name)).map_err(|e| e.error))
        .map(|_| ())
        .map_err(|_| IO_ERROR.into())
}

// Keep the minimum valid generation outside both restorable profile files.
// PetId is validated before it can become part of a filename.
fn revocation(id: PetId) -> String {
    format!("chat-revoked-{}.json", id.as_str())
}

fn minimum_generation(dir: &Path, id: PetId) -> Result<u64, &'static str> {
    let Some(bytes) = read(dir, &revocation(id)).map_err(|_| CHAT_ERROR)? else {
        // Upgrades and pets that have never revoked a grant have no record.
        return Ok(1);
    };
    serde_json::from_slice::<u64>(&bytes)
        .ok()
        .filter(|n| (2..=super::MAX_JS_INTEGER).contains(n))
        .ok_or(CHAT_ERROR)
}

fn reconcile_grants(dir: &Path, config: &mut Config) {
    for pet in &mut config.pets {
        let binding = &mut pet.chat;
        match minimum_generation(dir, pet.id) {
            Ok(minimum) if binding.generation < minimum => {
                binding.generation = minimum;
                binding.authorized = false;
            }
            Err(_) => binding.authorized = false,
            Ok(_) => {}
        }
    }
}

pub(super) struct Store {
    dir: PathBuf,
    pub(super) snapshot: Snapshot,
    // Compare the exact original bytes under a process lock, even for damaged files.
    original: Option<Vec<u8>>,
    // These owners have no persistent private space. Keep their live revision
    // for routing, without writing it during unrelated settings changes.
    pub(super) temporary_private: BTreeSet<PetId>,
}

impl Store {
    pub(super) fn open(dir: PathBuf) -> Self {
        let backup = read(&dir, BACKUP);
        let has_backup = matches!(&backup, Ok(Some(bytes)) if decode(bytes).is_ok());
        let original = read(&dir, PRIMARY);
        let result = match &original {
            Ok(Some(bytes)) => decode(bytes),
            Ok(None) if matches!(backup, Ok(None)) => Ok(Config::default()),
            Ok(None) if has_backup => Err(Status::Damaged),
            _ => Err(Status::Unavailable),
        };
        let (config, status) = match result {
            Ok(mut config) => {
                reconcile_grants(&dir, &mut config);
                (config, Status::Ready)
            }
            Err(reason) => (Config::default(), reason),
        };
        let legacy_isolated = dir.file_name().is_some_and(|n| n == "v7")
            && dir
                .parent()
                .is_some_and(|p| p.join(PRIMARY).exists() || p.join(BACKUP).exists());
        Self {
            dir,
            original: original.unwrap_or_default(),
            temporary_private: BTreeSet::new(),
            snapshot: Snapshot {
                groups: groups::defaults(&config),
                legacy_isolated,
                config,
                status,
                has_backup,
            },
        }
    }

    #[cfg(any(test, feature = "solo-host"))]
    pub(super) fn is_empty(&self) -> bool {
        self.original.is_none() && self.snapshot.status == Status::Ready
    }

    fn candidate(&self, id: PetId, revision: Option<u64>) -> Result<Snapshot, String> {
        if self.snapshot.status != Status::Ready {
            return Err("配置处于只读状态，请先处理恢复提示".into());
        }
        let profile = self.snapshot.config.require(id)?;
        if revision.is_some_and(|expected| expected != profile.revision) {
            return Err("精灵设置已更改，请刷新后重试".into());
        }
        Ok(self.snapshot.clone())
    }

    pub(super) fn edit(
        &mut self,
        id: PetId,
        revision: Option<u64>,
        apply: impl FnOnce(&mut Profile) -> Result<(), String>,
    ) -> Result<Snapshot, String> {
        let mut next = self.candidate(id, revision)?;
        let pet = next.config.require_mut(id)?;
        apply(pet)?;
        if pet == self.snapshot.config.require(id)? {
            return Ok(self.snapshot.clone());
        }
        // Native drag events are independent of workbench form revisions.
        if revision.is_some() {
            pet.revision += 1;
        }
        pet.validate()?;
        if !pet.enabled {
            next.groups.insert(id, groups::Group::default());
        }
        self.commit(next, false)
    }

    pub(super) fn edit_profile(
        &mut self,
        id: PetId,
        revision: u64,
        mut patch: ProfilePatch,
        validate: impl FnOnce(&Config, &Profile) -> Result<(), String>,
    ) -> Result<(Snapshot, Vec<PetId>), String> {
        let mut next = self.candidate(id, Some(revision))?;
        if let Some(scale) = patch.group_scale.take() {
            if patch.scale.is_some() || matches!(scale.target, groups::Target::Member(0)) {
                return Err("请只选择一个大小调节范围，原件使用单独的大小设置".into());
            }
            GroupEdit::Scale(scale).apply(&mut next, id)?;
        }
        let pet = next.config.require_mut(id)?;
        pet.apply(patch)?;
        validate(&self.snapshot.config, pet)?;
        self.commit_members(next)
    }

    pub(super) fn edit_group(
        &mut self,
        id: PetId,
        revision: u64,
        edit: GroupEdit,
    ) -> Result<(Snapshot, Vec<PetId>), String> {
        let mut next = self.candidate(id, Some(revision))?;
        edit.apply(&mut next, id)?;
        self.commit_members(next)
    }

    // Both edits preserve roster order. Each affected profile advances once,
    // even when the same save changes its settings and several copies.
    fn commit_members(&mut self, mut next: Snapshot) -> Result<(Snapshot, Vec<PetId>), String> {
        let mut changed = Vec::new();
        let mut persist = false;
        for (pet, before) in next.config.pets.iter_mut().zip(&self.snapshot.config.pets) {
            let edited = pet != before;
            if edited || self.snapshot.groups[&pet.id] != next.groups[&pet.id] {
                pet.revision += 1;
                pet.validate()?;
                changed.push(pet.id);
                persist |= edited;
            }
        }
        // Copy-only changes never rotate a settings backup.
        let snapshot = if persist {
            self.commit(next, false)?
        } else {
            self.snapshot = next;
            self.snapshot.clone()
        };
        Ok((snapshot, changed))
    }

    pub(super) fn recover(&mut self, source: Recovery) -> Result<Snapshot, String> {
        if self.snapshot.status != Status::Damaged {
            return Err("仅可恢复损坏的配置".into());
        }
        let mut config = match source {
            Recovery::Defaults => Config::default(),
            Recovery::Backup => read(&self.dir, BACKUP)
                .ok()
                .flatten()
                .and_then(|bytes| decode(&bytes).ok())
                .ok_or("没有可用的备份")?,
        };
        reconcile_grants(&self.dir, &mut config);
        let next = Snapshot {
            groups: groups::defaults(&config),
            legacy_isolated: self.snapshot.legacy_isolated,
            config,
            status: Status::Ready,
            has_backup: self.snapshot.has_backup,
        };
        self.commit(next, true)
    }

    pub(super) fn commit(&mut self, next: Snapshot, recovering: bool) -> Result<Snapshot, String> {
        self.commit_checked(next, recovering, || Ok(None))
    }
    pub(super) fn commit_checked(
        &mut self,
        mut next: Snapshot,
        recovering: bool,
        before_publish: impl FnOnce() -> Result<Option<PetId>, String>,
    ) -> Result<Snapshot, String> {
        if recovering {
            next.config.roster_revision += 1;
        }
        next.config.refresh_chat(&self.snapshot.config, recovering);
        next.config.validate_chat()?;
        next.config.refresh_grants(recovering);
        next.config.validate_studio()?;
        let mut disk = Cow::Borrowed(&next.config);
        if !self.temporary_private.is_empty() {
            for p in &mut disk.to_mut().pets {
                if self.temporary_private.contains(&p.id) {
                    p.chat.persona_revision = 0;
                    p.chat.memory_revision = 0;
                }
            }
        }
        let bytes = serde_json::to_vec_pretty(disk.as_ref()).map_err(|_| IO_ERROR)?;
        if bytes.len() as u64 > MAX_BYTES {
            return Err("配置超过 16 MiB，请精简模板或减少服务、作品数量".into());
        }
        // Verify the bytes we are about to commit with the same reader that
        // handles startup and backup recovery. Never rotate in an unreadable file.
        next.config.tts.validate()?;
        for p in &next.config.pets {
            p.tts.validate(&next.config.tts)?;
        }
        if decode(&bytes).as_ref() != Ok(disk.as_ref()) {
            return Err(super::READBACK_ERROR.into());
        }
        fs::create_dir_all(&self.dir).map_err(|_| IO_ERROR)?;
        let lock = OpenOptions::new()
            .write(true)
            .create(true)
            .truncate(false)
            .open(self.dir.join(LOCK))
            .map_err(|_| IO_ERROR)?;
        lock.try_lock()
            .map_err(|_| "其他窗口正在保存精灵设置，请重试")?;
        let _held = ConfigLock(lock);
        if read(&self.dir, PRIMARY).map_err(|_| IO_ERROR)? != self.original {
            return Err("配置已由其他程序更改，请重新启动后重试".into());
        }
        if let Some(original) = &self.original {
            if recovering {
                // Keep damaged data intact for manual recovery. Never rotate it into backup.
                staged_file(&self.dir, "profiles.corrupt-", original)
                    .and_then(|file| file.keep().map_err(|e| e.error))
                    .map_err(|_| IO_ERROR)?;
            } else {
                if let Some(backup) = read(&self.dir, BACKUP).map_err(|_| IO_ERROR)? {
                    if matches!(decode(&backup), Err(Status::Future)) {
                        return Err("备份由更新版本创建，已停止写入".into());
                    }
                }
                replace(&self.dir, BACKUP, original)?;
                next.has_backup = true;
            }
        }
        let staged = staged_file(&self.dir, ".profiles-pending-", &bytes).map_err(|_| IO_ERROR)?;
        if let Some(retired) = before_publish()? {
            // Only a committed identity tombstone makes this record redundant.
            // A pet missing from an older backup has not necessarily been deleted.
            let _ = fs::remove_file(self.dir.join(revocation(retired)));
        }
        self.commit_chat_grants(&next.config)?;
        staged
            .persist(self.dir.join(PRIMARY))
            .map_err(|_| IO_ERROR)?;
        self.original = Some(bytes);
        self.snapshot = next;
        Ok(self.snapshot.clone())
    }

    // Under profiles.lock, revoke before publishing the profile. If publishing
    // fails, the old file and the running process must both reject the old grant.
    fn commit_chat_grants(&mut self, next: &Config) -> Result<(), String> {
        for pet in &mut self.snapshot.config.pets {
            let Some(updated) = next.find(pet.id) else {
                continue;
            };
            let binding = &updated.chat;
            if pet.chat.authorized == binding.authorized {
                continue;
            }
            if binding.generation < minimum_generation(&self.dir, pet.id)? {
                return Err(CHAT_ERROR.into());
            }
            if !binding.authorized {
                replace(
                    &self.dir,
                    &revocation(pet.id),
                    binding.generation.to_string().as_bytes(),
                )?;
                pet.chat.authorized = false;
                pet.chat.generation = binding.generation;
            }
        }
        Ok(())
    }
}

#[cfg(all(test, unix))]
#[test]
fn writer_unlocks_even_with_an_inherited_file_descriptor() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join(LOCK);
    let file = File::create(&path).unwrap();
    file.try_lock().unwrap();
    let inherited = file.try_clone().unwrap();
    let other = OpenOptions::new().write(true).open(&path).unwrap();
    assert!(other.try_lock().is_err());
    drop(ConfigLock(file));
    other.try_lock().unwrap();
    drop(inherited);
}
