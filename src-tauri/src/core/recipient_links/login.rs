//! One OS registration per release, never the shared house switch. Keep
//! only a fingerprint of the last explicitly registered program path.
#[cfg(target_os = "linux")]
use crate::follow::xdg::Entry as AutoLaunch;
#[cfg(not(target_os = "linux"))]
use auto_launch::{AutoLaunch, AutoLaunchBuilder};
use serde::Serialize;
use std::{
    fs,
    io::Write,
    path::{Path, PathBuf},
};
use tauri::AppHandle;
#[cfg(target_os = "linux")]
use tauri::Manager;

const REGISTRATION: &str = "无法更新本只的登录启动项，请检查系统权限。";
const MOVED: &str = "程序位置已改变，请先确认修复启动项。";
const LOCATION: &str = "此运行方式没有稳定的程序路径，无法登记登录启动。";

#[derive(Clone, Copy, Debug, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub(super) enum Status {
    Off,
    On,
    Moved,
    Unavailable,
}
pub(super) trait Registration {
    fn set(&self, enabled: bool) -> Result<(), String>;
    fn enabled(&self) -> Result<bool, String>;
    fn registered(&self) -> Result<bool, String> {
        self.enabled()
    }
}
impl Registration for AutoLaunch {
    fn set(&self, enabled: bool) -> Result<(), String> {
        if enabled {
            self.enable()
        } else {
            self.disable()
        }
        .map_err(|_| REGISTRATION.into())
    }
    fn enabled(&self) -> Result<bool, String> {
        self.is_enabled().map_err(|_| REGISTRATION.into())
    }
    #[cfg(target_os = "linux")]
    fn registered(&self) -> Result<bool, String> {
        self.is_registered().map_err(|_| REGISTRATION.into())
    }
}
fn executable(_app: &AppHandle) -> Option<PathBuf> {
    #[cfg(target_os = "linux")]
    let file = PathBuf::from(_app.env().appimage?);
    #[cfg(not(target_os = "linux"))]
    let file = std::env::current_exe().ok()?;
    (file.is_absolute() && file.is_file()).then_some(file)
}
pub(super) struct Login<T = AutoLaunch> {
    registration: T,
    mark: PathBuf,
    current: String,
}
impl Login {
    pub(super) fn new(app: &AppHandle, home: &Path, identifier: &str) -> Option<Self> {
        let file = executable(app)?;
        let path = file.to_str()?;
        // The verified AppImage path survives a temporary extraction.
        #[cfg(target_os = "linux")]
        let registration = AutoLaunch::new(
            app.path().config_dir().ok()?,
            identifier,
            &file,
            "--appimage-extract-and-run",
        )?;
        #[cfg(not(target_os = "linux"))]
        let registration = {
            let mut builder = AutoLaunchBuilder::new();
            builder.set_app_name(identifier).set_app_path(path);
            #[cfg(windows)]
            builder.set_windows_enable_mode(auto_launch::WindowsEnableMode::CurrentUser);
            builder.build().ok()?
        };
        Some(Self {
            registration,
            mark: home.join("login-location"),
            current: ai_fairy::solo::digest(path.as_bytes()),
        })
    }
}
impl<T: Registration> Login<T> {
    pub(super) fn unregister(&self) -> Result<(), String> {
        if self.registration.registered()? {
            self.registration.set(false)?;
            if self.registration.registered()? {
                return Err(REGISTRATION.into());
            }
        }
        Ok(())
    }
    pub(super) fn status(&self) -> Status {
        let saved = match self.mark.symlink_metadata() {
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Status::Off,
            Ok(meta) if meta.is_file() && meta.len() == 64 => fs::read_to_string(&self.mark).ok(),
            _ => None,
        };
        if saved.as_ref() != Some(&self.current) {
            return Status::Moved;
        }
        match self.registration.enabled() {
            Ok(true) => Status::On,
            Ok(false) => Status::Off,
            Err(_) => Status::Unavailable,
        }
    }
    pub(super) fn set(&self, enabled: bool, repair: bool) -> Result<(), String> {
        if !enabled {
            self.registration.set(false)?;
            match fs::remove_file(&self.mark) {
                Ok(()) => return Ok(()),
                Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(()),
                _ => return Err(REGISTRATION.into()),
            }
        }
        if self.status() == Status::Moved && !repair {
            return Err(MOVED.into());
        }
        let mut next = tempfile::NamedTempFile::new_in(self.mark.parent().ok_or(LOCATION)?)
            .map_err(|_| REGISTRATION)?;
        next.write_all(self.current.as_bytes())
            .and_then(|_| next.as_file().sync_all())
            .map_err(|_| REGISTRATION)?;
        self.registration.set(true)?;
        if !matches!(self.registration.enabled(), Ok(true)) || next.persist(&self.mark).is_err() {
            let _ = self.registration.set(false);
            return Err(REGISTRATION.into());
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::cell::Cell;
    #[derive(Default)]
    struct Fake {
        on: Cell<bool>,
        changes: Cell<usize>,
    }
    impl Registration for Fake {
        fn enabled(&self) -> Result<bool, String> {
            Ok(self.on.get())
        }
        fn set(&self, enabled: bool) -> Result<(), String> {
            self.changes.set(self.changes.get() + 1);
            self.on.set(enabled);
            Ok(())
        }
    }
    #[test]
    fn unregister_is_idempotent_even_after_moving_and_does_not_need_an_active_service() {
        let dir = tempfile::tempdir().unwrap();
        let slot = Login {
            registration: Fake::default(),
            mark: dir.path().join("login-location"),
            current: "a".repeat(64),
        };
        slot.set(true, false).unwrap();
        slot.unregister().unwrap();
        slot.unregister().unwrap();
        assert_eq!(slot.status(), Status::Off);
        assert_eq!(slot.registration.changes.get(), 2);
    }

    #[cfg(target_os = "linux")]
    #[test]
    fn cleanup_also_unregisters_a_desktop_disabled_entry() {
        let dir = tempfile::tempdir().unwrap();
        let slot = Login {
            registration: AutoLaunch::new(
                dir.path().into(),
                "solo",
                &dir.path().join("solo"),
                "--appimage-extract-and-run",
            )
            .unwrap(),
            mark: dir.path().join("login-location"),
            current: "a".repeat(64),
        };
        slot.set(true, false).unwrap();
        let file = dir.path().join("autostart/solo.desktop");
        fs::OpenOptions::new()
            .append(true)
            .open(&file)
            .unwrap()
            .write_all(b"Hidden=true\n")
            .unwrap();
        assert_eq!(slot.status(), Status::Off);
        slot.unregister().unwrap();
        assert!(!file.exists());
    }

    #[test]
    fn solo_login_never_registers_implicitly_and_requires_explicit_repair() {
        let dir = tempfile::tempdir().unwrap();
        let login = |id: &str| Login {
            registration: Fake::default(),
            mark: dir.path().join(id),
            current: "a".repeat(64),
        };
        let mut a = login("a");
        let b = login("b");
        assert_eq!(a.status(), Status::Off);
        assert_eq!(a.registration.changes.get(), 0);
        a.set(true, false).unwrap();
        b.set(true, false).unwrap();
        assert_eq!(a.status(), Status::On);
        a.current = "b".repeat(64);
        assert_eq!(a.status(), Status::Moved);
        assert!(a.set(true, false).is_err());
        assert_eq!(a.registration.changes.get(), 1);
        a.set(true, true).unwrap();
        assert_eq!(a.status(), Status::On);
        a.set(false, false).unwrap();
        assert_eq!(a.status(), Status::Off);
        assert_eq!(b.status(), Status::On);
    }
}
