//! User-selected desktop installs are only a comparison filter. Retain a
//! fingerprint, never the path, and don't start a process to inspect a file.
use super::{Presence, Provider};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{
    fs,
    io::{Read, Write},
    path::{Path, PathBuf},
};

const INVALID: &str =
    "请选择对应桌面应用的主程序（macOS 选 .app），不要选择 CLI、快捷方式或辅助程序。";
const WRITE: &str = "无法保存跟随设置，请检查本机配置目录权限。";
const FILE: &str = "follow-apps-v2.json";

type Key = [u8; 32];

#[derive(Default, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Installs {
    codex: Option<Key>,
    antigravity: Option<Key>,
    #[serde(skip_serializing_if = "Option::is_none")]
    dsh: Option<Key>,
}

// Names for actual desktop programs. CLI launchers such as dsh and agy are
// deliberately absent. The same list applies to automatic and manual installs.
pub(super) fn desktop_names(app: &str) -> &'static [&'static str] {
    match app {
        "codex" => &["Codex"],
        "antigravity" => &["Antigravity", "Antigravity IDE", "antigravity-ide"],
        "dsh" => &["DeepSeek Harness", "deepseek-harness"],
        _ => &[],
    }
}

fn key(path: &Path) -> Option<Key> {
    let path = path.to_str()?;
    #[cfg(windows)]
    let path = path
        .strip_prefix(r"\\?\")
        .unwrap_or(path)
        .replace('/', "\\")
        .to_lowercase();
    Some(Sha256::digest(path.as_bytes()).into())
}

fn desktop_name(app: &str, exe: &Path) -> bool {
    let Some(file) = exe.file_name().and_then(|s| s.to_str()) else {
        return false;
    };
    let normalized = exe
        .to_string_lossy()
        .replace('\\', "/")
        .to_ascii_lowercase();
    if normalized.split('/').any(|part| {
        matches!(
            part,
            "resources" | "node_modules" | "helpers" | "frameworks" | "app.asar.unpacked"
        )
    }) {
        return false;
    }
    desktop_names(app).iter().any(|name| {
        #[cfg(windows)]
        {
            file.eq_ignore_ascii_case(&format!("{name}.exe"))
        }
        #[cfg(not(windows))]
        {
            file.eq_ignore_ascii_case(name)
                || (file.eq_ignore_ascii_case("electron")
                    && normalized.ends_with(&format!(
                        "/{}.app/contents/macos/electron",
                        name.to_ascii_lowercase()
                    )))
        }
    })
}

#[cfg(windows)]
fn local(path: &Path) -> bool {
    use std::path::{Component, Prefix};
    path.is_absolute()
        && matches!(path.components().next(),Some(Component::Prefix(prefix)) if matches!(prefix.kind(),Prefix::Disk(_) | Prefix::VerbatimDisk(_)))
}

#[cfg(not(windows))]
fn local(path: &Path) -> bool {
    path.is_absolute()
}

fn resolve(app: Provider, path: &Path) -> Result<PathBuf, String> {
    if !local(path) {
        return Err(INVALID.into());
    }
    let path = path.canonicalize().map_err(|_| INVALID)?;
    if !local(&path) {
        return Err(INVALID.into());
    }
    let exe = if path.is_dir() && path.extension().is_some_and(|ext| ext == "app") {
        let bin = path.join("Contents/MacOS");
        desktop_names(app.as_str())
            .iter()
            .copied()
            .chain(["Electron"])
            .map(|name| bin.join(name))
            .find(|file| file.is_file())
            .ok_or(INVALID)?
    } else {
        path
    };
    if !desktop_name(app.as_str(), &exe) {
        return Err(INVALID.into());
    }
    let meta = exe.symlink_metadata().map_err(|_| INVALID)?;
    if !meta.is_file() {
        return Err(INVALID.into());
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        if meta.permissions().mode() & 0o111 == 0 {
            return Err(INVALID.into());
        }
    }
    // Supported desktop applications ship an Electron package. Ordinary
    // standalone CLI binaries of the same name have no such sibling.
    let parent = exe.parent().ok_or(INVALID)?;
    let assets = if parent.ends_with("Contents/MacOS") {
        let contents = parent.parent().ok_or(INVALID)?;
        if !contents.join("Info.plist").is_file() {
            return Err(INVALID.into());
        }
        contents.join("Resources")
    } else {
        parent.join("resources")
    };
    if !assets.join("app.asar").is_file() && !assets.join("app/package.json").is_file() {
        return Err(INVALID.into());
    }
    Ok(exe)
}

impl Installs {
    pub(super) fn update(&mut self, app: Provider, path: Option<&Path>) -> Result<(), String> {
        let slot = match app {
            Provider::Codex => &mut self.codex,
            Provider::Antigravity => &mut self.antigravity,
            Provider::Dsh => &mut self.dsh,
            Provider::Unbound => return Err(INVALID.into()),
        };
        let next = match path {
            None => None,
            Some(path) => Some(key(&resolve(app, path)?).ok_or(INVALID)?),
        };
        *slot = next;
        Ok(())
    }

    pub(super) fn flags(&self) -> Presence {
        Presence::from([
            ("codex", self.codex.is_some()),
            ("antigravity", self.antigravity.is_some()),
            ("dsh", self.dsh.is_some()),
        ])
    }

    // The stream contains only OS-reported executable names and paths.
    // Never dereference a path obtained from another running process.
    pub(super) fn matches(&self, app: &str, exe: &Path) -> Option<bool> {
        let expected = match app {
            "codex" => self.codex?,
            "antigravity" => self.antigravity?,
            "dsh" => self.dsh?,
            _ => return None,
        };
        Some(desktop_name(app, exe) && key(exe) == Some(expected))
    }

    pub(super) fn load(dir: &Path) -> Self {
        let path = dir.join(FILE);
        if !path
            .symlink_metadata()
            .is_ok_and(|m| m.is_file() && m.len() <= 1024)
        {
            return Self::default();
        }
        fs::File::open(path)
            .ok()
            .and_then(|f| serde_json::from_reader(f.take(1025)).ok())
            .unwrap_or_default()
    }

    pub(super) fn save(&self, dir: &Path) -> Result<(), String> {
        fs::create_dir_all(dir).map_err(|_| WRITE)?;
        let mut temp = tempfile::NamedTempFile::new_in(dir).map_err(|_| WRITE)?;
        let payload = serde_json::to_vec(self).map_err(|_| WRITE)?;
        temp.write_all(&payload)
            .and_then(|_| temp.as_file().sync_all())
            .map_err(|_| WRITE)?;
        temp.persist(dir.join(FILE)).map_err(|_| WRITE)?;
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn fake(dir: &Path, name: &str) -> PathBuf {
        fs::create_dir_all(dir).unwrap();
        let file = dir.join(format!("{name}{}", std::env::consts::EXE_SUFFIX));
        fs::write(&file, b"never executed").unwrap();
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            fs::set_permissions(&file, fs::Permissions::from_mode(0o700)).unwrap();
        }
        file
    }

    #[test]
    fn only_matching_custom_desktop_is_persisted_without_paths() {
        let temp = tempfile::tempdir().unwrap();
        let local = temp.path().join("portable-install");
        let file = fake(&local, "Codex").canonicalize().unwrap();
        let mut selected = Installs::default();
        assert!(selected.update(Provider::Codex, Some(&file)).is_err());
        fs::create_dir_all(local.join("resources")).unwrap();
        fs::write(local.join("resources/app.asar"), []).unwrap();
        selected.update(Provider::Codex, Some(&file)).unwrap();
        assert!(selected.update(Provider::Antigravity, Some(&file)).is_err());
        assert!(selected.update(Provider::Dsh, Some(&file)).is_err());
        for name in ["Codex Helper", "Updater", "codex-cli", "Electron"] {
            assert!(selected
                .update(Provider::Codex, Some(&fake(&local, name)))
                .is_err());
        }
        selected.save(temp.path()).unwrap();
        assert!(!fs::read_to_string(temp.path().join(FILE))
            .unwrap()
            .contains("portable-install"));
        let mut saved = Installs::load(temp.path());
        assert_eq!(saved.matches("codex", &file), Some(true));
        assert_eq!(
            saved.matches("codex", &fake(&temp.path().join("other"), "Codex")),
            Some(false)
        );
        assert_eq!(saved.matches("antigravity", &file), None);
        assert_eq!(
            serde_json::to_value(saved.flags()).unwrap(),
            serde_json::json!({"codex":true,"antigravity":false,"dsh":false})
        );
        saved.update(Provider::Codex, None).unwrap();
        saved.save(temp.path()).unwrap();
        assert_eq!(Installs::load(temp.path()).matches("codex", &file), None);
    }

    #[test]
    fn dsh_accepts_the_desktop_binary_and_excludes_cli_launchers() {
        let temp = tempfile::tempdir().unwrap();
        let dir = temp.path();
        fs::create_dir(dir.join("resources")).unwrap();
        fs::write(dir.join("resources/app.asar"), []).unwrap();
        let file = fake(dir, "DeepSeek Harness").canonicalize().unwrap();
        let mut selected = Installs::default();
        assert!(selected
            .update(Provider::Dsh, Some(&fake(dir, "dsh")))
            .is_err());
        selected.update(Provider::Dsh, Some(&file)).unwrap();
        selected.save(dir).unwrap();
        assert_eq!(Installs::load(dir).matches("dsh", &file), Some(true));
        selected.update(Provider::Dsh, None).unwrap();
        assert_eq!(selected.matches("dsh", &file), None);
    }

    #[cfg(not(windows))]
    #[test]
    fn bundle_resolution_uses_the_main_binary_and_rejects_nested_cli() {
        let temp = tempfile::tempdir().unwrap();
        let bundle = temp.path().join("Antigravity.app");
        let contents = bundle.join("Contents");
        let exe = fake(&contents.join("MacOS"), "Electron")
            .canonicalize()
            .unwrap();
        let cli = fake(&contents.join("Resources"), "Antigravity");
        fs::write(contents.join("Info.plist"), []).unwrap();
        fs::write(contents.join("Resources/app.asar"), []).unwrap();
        let mut installs = Installs::default();
        installs
            .update(Provider::Antigravity, Some(&bundle))
            .unwrap();
        assert_eq!(installs.matches("antigravity", &exe), Some(true));
        assert!(installs.update(Provider::Antigravity, Some(&cli)).is_err());
        assert!(installs.update(Provider::Codex, Some(&bundle)).is_err());
    }
}
