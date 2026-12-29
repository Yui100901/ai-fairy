use super::{groups, Config, GroupEdit, PetId, Profile, Recovery, Snapshot, Status, VERSION};
use serde::Deserialize;
use std::{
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
const MAX_BYTES: u64 = 128 * 1024;
const IO_ERROR: &str = "无法保存精灵设置，请检查目录权限和磁盘空间";

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Header {
    schema_version: u64,
}

// v0 only specified identities, names and optional built-in appearances.
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct LegacyPet {
    id: PetId,
    name: String,
    appearance: Option<PetId>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Legacy {
    #[serde(rename = "schemaVersion")]
    _version: u64,
    pets: Vec<LegacyPet>,
}

fn decode(bytes: &[u8]) -> Result<Config, Status> {
    let header: Header = serde_json::from_slice(bytes).map_err(|_| Status::Damaged)?;
    let mut config = match header.schema_version {
        0 => {
            let old: Legacy = serde_json::from_slice(bytes).map_err(|_| Status::Damaged)?;
            let mut seen = [false; 2];
            let mut next = Config::default();
            for item in old.pets {
                if item.id == PetId::Dsh || std::mem::replace(&mut seen[item.id as usize], true) {
                    return Err(Status::Damaged);
                }
                let pet = next.pet_mut(item.id);
                pet.name = item.name;
                pet.appearance = item.appearance.unwrap_or(item.id);
            }
            next
        }
        1 => {
            #[derive(Deserialize)]
            #[serde(deny_unknown_fields)]
            struct Pair {
                #[serde(rename = "schemaVersion")]
                _version: u64,
                pets: [Profile; 2],
            }
            let old: Pair = serde_json::from_slice(bytes).map_err(|_| Status::Damaged)?;
            let [first, second] = old.pets;
            Config {
                schema_version: VERSION,
                pets: [first, second, Profile::new(PetId::Dsh)],
                ..Default::default()
            }
        }
        // v2 profiles omitted shortcuts. Serde supplies the former menu, while
        // an explicitly empty list in v3 keeps all shortcuts hidden.
        2 | 3 => {
            #[derive(Deserialize)]
            #[serde(deny_unknown_fields)]
            struct Triple {
                #[serde(rename = "schemaVersion")]
                _version: u64,
                pets: [Profile; 3],
            }
            let old: Triple = serde_json::from_slice(bytes).map_err(|_| Status::Damaged)?;
            Config {
                pets: old.pets,
                ..Default::default()
            }
        }
        4 => {
            #[derive(Deserialize)]
            #[serde(deny_unknown_fields)]
            struct BeforeStudio {
                #[serde(rename = "schemaVersion")]
                _version: u64,
                pets: [Profile; 3],
                tts: super::TtsConfig,
            }
            let old: BeforeStudio = serde_json::from_slice(bytes).map_err(|_| Status::Damaged)?;
            Config {
                pets: old.pets,
                tts: old.tts,
                ..Default::default()
            }
        }
        5 => {
            #[derive(Deserialize)]
            #[serde(deny_unknown_fields)]
            struct BeforeChat {
                #[serde(rename = "schemaVersion")]
                _version: u64,
                pets: [Profile; 3],
                tts: super::TtsConfig,
                studio: super::Studio,
            }
            let old: BeforeChat = serde_json::from_slice(bytes).map_err(|_| Status::Damaged)?;
            Config {
                pets: old.pets,
                tts: old.tts,
                studio: old.studio,
                ..Default::default()
            }
        }
        VERSION => serde_json::from_slice(bytes).map_err(|_| Status::Damaged)?,
        _ => return Err(Status::Future),
    };
    if header.schema_version < VERSION {
        for pet in &mut config.pets {
            if header.schema_version < 4 {
                pet.tts = super::Preferences::migrate(&pet.voice);
            }
            if header.schema_version < 5 {
                pet.dialogue = Default::default();
                pet.grant = None;
            }
            pet.chat = super::chat::Binding {
                generation: pet.generation,
                ..Default::default()
            };
        }
    }
    config.tts.validate().map_err(|_| Status::Damaged)?;
    config.pets.sort_by_key(|pet| pet.id as usize);
    for (pet, expected) in config.pets.iter().zip(PetId::IDS) {
        if pet.id != expected || pet.validate().is_err() || pet.tts.validate(&config.tts).is_err() {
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

pub(super) struct Store {
    dir: PathBuf,
    pub(super) snapshot: Snapshot,
    // Compare the exact original bytes under a process lock, even for damaged files.
    original: Option<Vec<u8>>,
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
            Ok(config) => (config, Status::Ready),
            Err(reason) => (Config::default(), reason),
        };
        Self {
            dir,
            original: original.unwrap_or_default(),
            snapshot: Snapshot {
                config,
                groups: groups::defaults(),
                status,
                has_backup,
            },
        }
    }

    fn candidate(&self, id: PetId, revision: Option<u64>) -> Result<Snapshot, String> {
        if self.snapshot.status != Status::Ready {
            return Err("配置处于只读状态，请先处理恢复提示".into());
        }
        if revision.is_some_and(|expected| expected != self.snapshot.config.pet(id).revision) {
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
        let pet = next.config.pet_mut(id);
        apply(pet)?;
        if pet == self.snapshot.config.pet(id) {
            return Ok(self.snapshot.clone());
        }
        // Native drag events are independent of workbench form revisions.
        if revision.is_some() {
            pet.revision += 1;
        }
        pet.validate()?;
        if id == PetId::Dsh && !pet.dsh_enabled {
            next.groups.insert(id, groups::Group::default());
        }
        self.commit(next, false)
    }

    pub(super) fn edit_group(
        &mut self,
        id: PetId,
        revision: u64,
        edit: GroupEdit,
    ) -> Result<(Snapshot, Vec<PetId>), String> {
        let mut next = self.candidate(id, Some(revision))?;
        edit.apply(&mut next, id)?;
        let mut changed = Vec::new();
        let mut persist = false;
        for pet in &mut next.config.pets {
            let resized = self.snapshot.config.pet(pet.id).scale != pet.scale;
            if resized || self.snapshot.groups[&pet.id] != next.groups[&pet.id] {
                pet.revision += 1;
                pet.validate()?;
                changed.push(pet.id);
                persist |= resized;
            }
        }
        // Publish all members together only after any original sizes have
        // reached disk. Copy-only changes never rotate a settings backup.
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
        let config = match source {
            Recovery::Defaults => Config::default(),
            Recovery::Backup => read(&self.dir, BACKUP)
                .ok()
                .flatten()
                .and_then(|bytes| decode(&bytes).ok())
                .ok_or("没有可用的备份")?,
        };
        let next = Snapshot {
            config,
            groups: groups::defaults(),
            status: Status::Ready,
            has_backup: self.snapshot.has_backup,
        };
        self.commit(next, true)
    }

    pub(super) fn commit(
        &mut self,
        mut next: Snapshot,
        recovering: bool,
    ) -> Result<Snapshot, String> {
        next.config.refresh_chat(&self.snapshot.config, recovering);
        next.config.validate_chat()?;
        next.config.refresh_grants(recovering);
        next.config.validate_studio()?;
        let bytes = serde_json::to_vec_pretty(&next.config).map_err(|_| IO_ERROR)?;
        if bytes.len() as u64 > MAX_BYTES {
            return Err("配置超过 128 KiB，请精简模板或减少服务、作品数量".into());
        }
        // Verify the bytes we are about to commit with the same reader that
        // handles startup and backup recovery. Never rotate in an unreadable file.
        next.config.tts.validate()?;
        for p in &next.config.pets {
            p.tts.validate(&next.config.tts)?;
        }
        if decode(&bytes).as_ref() != Ok(&next.config) {
            return Err("无法回读精灵配置，请检查语音设置".into());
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
        replace(&self.dir, PRIMARY, &bytes)?;
        self.original = Some(bytes);
        self.snapshot = next;
        Ok(self.snapshot.clone())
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
