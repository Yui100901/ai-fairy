//! One local preference for the house. It must be available even when the
//! roster is empty or the desktop interaction settings cannot be loaded.
use super::MAIN;
use serde::{Deserialize, Serialize};
use std::{
    fs,
    io::{self, Read},
    path::{Path, PathBuf},
    sync::Mutex,
};
use tauri::{AppHandle, Manager, WebviewWindow};

const FILE: &str = "house-close.json";
const SAVE: &str = "无法保存关闭小屋时的设置，已保留原选项。请检查本机存储和权限后重试。";

#[derive(Debug, Default, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub(crate) enum Mode {
    #[default]
    Tray,
    Quit,
}

#[derive(Serialize, Deserialize)]
struct Preferences {
    #[serde(default)]
    mode: Mode,
}

fn read(path: &Path) -> Option<Mode> {
    let meta = path.symlink_metadata().ok()?;
    if !meta.is_file() || meta.len() > 4096 {
        return None;
    }
    let file = fs::File::open(path).ok()?.take(4096);
    Some(serde_json::from_reader::<_, Preferences>(file).ok()?.mode)
}

fn persist(path: &Path, mode: Mode) -> io::Result<()> {
    let directory = path.parent().ok_or(io::ErrorKind::NotFound)?;
    fs::create_dir_all(directory)?;
    // Atomic rename can replace a read-only file on Unix. Respect the
    // existing file's permissions and never replace a redirect or directory.
    match path.symlink_metadata() {
        Ok(meta) if !meta.is_file() || meta.permissions().readonly() => {
            return Err(io::ErrorKind::PermissionDenied.into());
        }
        Err(e) if e.kind() != io::ErrorKind::NotFound => return Err(e),
        _ => (),
    }
    let mut pending = tempfile::NamedTempFile::new_in(directory)?;
    serde_json::to_writer(&mut pending, &Preferences { mode })?;
    pending.as_file().sync_all()?;
    pending.persist(path)?;
    Ok(())
}

struct Store {
    path: Option<PathBuf>,
    mode: Mode,
}

impl Store {
    fn open(path: Option<PathBuf>) -> Self {
        let mode = path.as_deref().and_then(read).unwrap_or_default();
        Self { path, mode }
    }

    fn save(&mut self, mode: Mode) -> Result<(), String> {
        let path = self.path.as_deref().ok_or(SAVE)?;
        persist(path, mode).map_err(|_| SAVE)?;
        self.mode = mode;
        Ok(())
    }
}

pub(crate) fn install(app: &AppHandle) {
    let path = app
        .path()
        .app_local_data_dir()
        .ok()
        .map(|dir| dir.join("v7").join(FILE));
    app.manage(Mutex::new(Store::open(path)));
}

pub(crate) fn current(app: &AppHandle) -> Mode {
    let Some(state) = app.try_state::<Mutex<Store>>() else {
        return Mode::Tray;
    };
    let store = state.lock().unwrap_or_else(|error| error.into_inner());
    store.mode
}

fn main_only(label: &str) -> Result<(), String> {
    if label != MAIN {
        return Err("仅小屋可以管理关闭方式".into());
    }
    Ok(())
}

#[tauri::command]
pub(crate) fn house_close_mode(window: WebviewWindow) -> Result<Mode, String> {
    main_only(window.label())?;
    Ok(current(window.app_handle()))
}

#[tauri::command]
pub(crate) async fn set_house_close_mode(window: WebviewWindow, mode: Mode) -> Result<(), String> {
    main_only(window.label())?;
    let state = window.try_state::<Mutex<Store>>().ok_or(SAVE)?;
    // Serialize writes with the close handler's read. Only a completed
    // replacement can change what the next close request observes.
    let mut store = state.lock().map_err(|_| SAVE)?;
    store.save(mode)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn ipc_accepts_only_house_and_the_two_declared_modes() {
        assert!(main_only(MAIN).is_ok());
        for label in ["fairy-view-1", "solo-settings", "main-2", ""] {
            assert!(main_only(label).is_err());
        }
        for (mode, json) in [(Mode::Tray, r#""tray""#), (Mode::Quit, r#""quit""#)] {
            assert_eq!(serde_json::to_string(&mode).unwrap(), json);
            assert_eq!(serde_json::from_str::<Mode>(json).unwrap(), mode);
        }
        assert!(serde_json::from_str::<Mode>(r#""hide""#).is_err());
    }

    #[test]
    fn missing_old_or_invalid_preferences_default_to_tray_without_writing() {
        let root = tempfile::tempdir().unwrap();
        let path = root.path().join(FILE);
        let open = || Store::open(Some(path.clone()));
        assert_eq!(open().mode, Mode::Tray);
        assert!(!path.exists());
        for previous in ["{}", r#"{"mode":"unknown"}"#, "{"] {
            fs::write(&path, previous).unwrap();
            assert_eq!(open().mode, Mode::Tray);
            assert_eq!(fs::read_to_string(&path).unwrap(), previous);
        }
        let mut unavailable = Store::open(None);
        assert!(unavailable.save(Mode::Quit).is_err());
        assert_eq!(unavailable.mode, Mode::Tray);
    }

    #[test]
    fn both_choices_apply_immediately_and_survive_restart_independently() {
        let root = tempfile::tempdir().unwrap();
        let dir = root.path().join("v7");
        let open = || Store::open(Some(dir.join(FILE)));
        let mut store = open();
        store.save(Mode::Quit).unwrap();
        assert_eq!(store.mode, Mode::Quit);
        let other = dir.join("desktop-life.json");
        fs::write(&other, b"unrelated").unwrap();
        let mut restarted = open();
        assert_eq!(restarted.mode, Mode::Quit);
        restarted.save(Mode::Tray).unwrap();
        assert_eq!(restarted.mode, Mode::Tray);
        assert_eq!(open().mode, Mode::Tray);
        assert_eq!(fs::read(other).unwrap(), b"unrelated");
    }

    #[test]
    fn rejected_save_preserves_memory_and_file_and_can_be_retried() {
        let root = tempfile::tempdir().unwrap();
        let path = root.path().join(FILE);
        let mut store = Store::open(Some(path.clone()));
        store.save(Mode::Quit).unwrap();
        let previous = fs::read(&path).unwrap();
        let permissions = path.metadata().unwrap().permissions();
        let mut locked = permissions.clone();
        locked.set_readonly(true);
        fs::set_permissions(&path, locked).unwrap();
        assert!(store.save(Mode::Tray).is_err());
        assert_eq!(store.mode, Mode::Quit);
        assert_eq!(fs::read(&path).unwrap(), previous);
        fs::set_permissions(&path, permissions).unwrap();
        store.save(Mode::Tray).unwrap();
        assert_eq!(Store::open(Some(path)).mode, Mode::Tray);
    }
}
