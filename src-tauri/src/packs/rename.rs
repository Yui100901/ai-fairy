//! Change only the installed manifest's display name. No profile, source
//! file or media path depends on this name, even when two copies share it.
use super::{
    bytes, child, importers, not_link, Packs, BROKEN, BUSY, EXPIRED, MAX_JSON, WRITE_FAILED,
};
use std::{fs, io::Write, path::Path, sync::atomic::Ordering, time::SystemTime};

fn replace(dir: &Path, path: &Path, data: &[u8], used: SystemTime) -> std::io::Result<()> {
    let mut staged = tempfile::Builder::new()
        .prefix(".rename-")
        .tempfile_in(dir)?;
    staged.write_all(data)?;
    staged.as_file().sync_all()?;
    // Close the writing handle before restoring the timestamp on Windows.
    let staged = staged.into_temp_path();
    fs::OpenOptions::new()
        .write(true)
        .open(&staged)?
        .set_modified(used)?;
    staged.persist(path).map_err(|e| e.error)
}

impl Packs {
    pub(super) fn rename(&self, id: &str, name: &str) -> Result<(), String> {
        if name.chars().any(char::is_control) {
            return Err("形象名称不能包含控制字符。".into());
        }
        let name = name.trim();
        if !(1..=96).contains(&name.chars().count()) || !importers::valid_name(name) {
            return Err("请输入 1 至 96 个字符的形象名称，请勿包含链接或脚本。".into());
        }
        // Same lock order as remove_if_unused. Saving a selection updates
        // the manifest's mtime and must not race the replacement below.
        let _bindings = crate::core::PACK_WRITES.lock().map_err(|_| BUSY)?;
        let _pending = self.pending.try_lock().map_err(|_| BUSY)?;
        if self.exiting.load(Ordering::Acquire) {
            return Err(EXPIRED.into());
        }
        let info = self.installed(id)?;
        if name == info.display_name {
            return Ok(());
        }
        let dir = child(&self.dir, id)?;
        let path = child(&dir, info.manifest())?;
        let used = not_link(&path)?.modified().map_err(|_| BROKEN)?;
        // Preserve v1's own schema instead of writing the in-memory v2
        // playback projection over its action, clip and video tables.
        let mut manifest: serde_json::Value =
            serde_json::from_slice(&bytes(&path, MAX_JSON)?).map_err(|_| BROKEN)?;
        if manifest["packId"] != id || manifest["displayName"] != info.display_name {
            return Err(BROKEN.into());
        }
        manifest["displayName"] = name.into();
        let data = serde_json::to_vec(&manifest).map_err(|_| WRITE_FAILED)?;
        if data.len() as u64 > MAX_JSON {
            return Err("角色清单过大。".into());
        }
        replace(&dir, &path, &data, used).map_err(|_| WRITE_FAILED.into())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{
        core::Profiles,
        packs::{Kind, LEGACY, MANIFEST},
    };
    use image::{Rgba, RgbaImage};
    use serde_json::{json, Value};
    use std::time::{Duration, UNIX_EPOCH};
    use tempfile::tempdir;

    fn install(packs: &Packs, file: &Path) -> String {
        let id = packs.stage(file, Kind::Image).unwrap().info.pack_id;
        packs.finish(&id, true).unwrap();
        id
    }

    #[test]
    fn namesakes_keep_id_usage_active_and_undo_protection_across_restart() {
        let home = tempdir().unwrap();
        let root = home.path();
        let file = root.join("moon.png");
        RgbaImage::from_pixel(2, 2, Rgba([8, 1, 2, 255]))
            .save(&file)
            .unwrap();
        let source = fs::read(&file).unwrap();
        let packs = Packs::new(root.into());
        let first = install(&packs, &file);
        let second = install(&packs, &file);
        let profile = |id: &str| {
            json!({
                "id":id,"name":"昵称","appearance":"codex","scale":1.0,"voice":"",
                "alerts":true,"mode":"manual","app":id,"runtime":id,"generation":1,"revision":0
            })
        };
        let mut pet = profile("codex");
        pet["packId"] = json!(first);
        pet["previousLook"] = json!({"appearance":"codex","packId":second});
        let config = json!({"schemaVersion":1,"pets":[pet,profile("antigravity")]}).to_string();
        fs::write(root.join("profiles.json"), &config).unwrap();
        let profiles = Profiles::open(root.into());
        let manifest = packs.dir.join(&first).join(MANIFEST);
        let used = UNIX_EPOCH + Duration::from_secs(1_600_000_000);
        fs::OpenOptions::new()
            .write(true)
            .open(&manifest)
            .unwrap()
            .set_modified(used)
            .unwrap();
        let before = packs.still(&first, Some(0), false).unwrap();
        let name = "云".repeat(96);
        packs.rename(&first, &format!("  {name} ")).unwrap();
        assert_eq!(packs.installed(&second).unwrap().display_name, "moon");
        packs.rename(&second, &name).unwrap();
        let reopened = Packs::new(root.into());
        let all = reopened.inventory(&profiles).unwrap();
        assert_eq!(all.len(), 2);
        assert!(all
            .iter()
            .all(|p| p.info.display_name == name && !p.can_remove));
        let active = all.iter().find(|p| p.info.pack_id == first).unwrap();
        assert_eq!(active.protection, Some("active"));
        assert_eq!(active.last_used_at, Some(1_600_000_000_000));
        let previous = all.iter().find(|p| p.info.pack_id == second).unwrap();
        assert_eq!(previous.protection, Some("previous"));
        assert_eq!(reopened.still(&first, Some(0), false).unwrap(), before);
        assert_eq!(
            fs::read_to_string(root.join("profiles.json")).unwrap(),
            config
        );
        assert_eq!(fs::read(file).unwrap(), source);
    }

    #[test]
    fn legacy_rename_preserves_schema_and_rejects_invalid_or_busy_edits() {
        let home = tempdir().unwrap();
        let packs = Packs::new(home.path().into());
        let id = "pack-0123456789abcdefghijklmn";
        let dir = packs.dir.join(id);
        fs::create_dir_all(&dir).unwrap();
        RgbaImage::from_pixel(2, 2, Rgba([8, 1, 2, 255]))
            .save(dir.join("idle.png"))
            .unwrap();
        let path = dir.join(LEGACY);
        let mut original = json!({
            "packId":id,"displayName":"旧形象","attribution":"作者","actions":["idle"],
            "warnings":[],"regions":[],"bytes":100,"clips":{"idle":{"frameCount":2,"fps":12.5}}
        });
        fs::write(&path, original.to_string()).unwrap();
        for invalid in [" ", "a\nb", "https://example.test", &"甲".repeat(97)] {
            assert!(packs.rename(id, invalid).is_err());
        }
        assert!(packs.rename("../bad", "新形象").is_err());
        let lock = packs.pending.lock().unwrap();
        assert_eq!(packs.rename(id, "新形象").unwrap_err(), BUSY);
        drop(lock);
        assert_eq!(fs::read_to_string(&path).unwrap(), original.to_string());
        packs.rename(id, "新形象").unwrap();
        original["displayName"] = json!("新形象");
        assert_eq!(
            serde_json::from_slice::<Value>(&fs::read(path).unwrap()).unwrap(),
            original
        );
        assert_eq!(packs.installed(id).unwrap().display_name, "新形象");
        assert!(!dir.join(MANIFEST).exists());
        packs.shutdown();
        assert!(packs.rename(id, "已退出").is_err());
    }

    #[test]
    fn failed_replacement_cleans_up_staged_manifest() {
        let dir = tempdir().unwrap();
        let blocked = dir.path().join(MANIFEST);
        fs::create_dir(&blocked).unwrap();
        assert!(replace(dir.path(), &blocked, b"{}", SystemTime::now()).is_err());
        assert!(blocked.is_dir());
        assert_eq!(dir.path().read_dir().unwrap().count(), 1);
    }
}
