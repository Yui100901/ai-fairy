//! Each standalone executable owns a browser profile. The confirmation
//! process must never keep that profile open while deleting its contents.
use super::{Result, WebviewWindow};
use std::{path::PathBuf, sync::mpsc, time::Duration};
use webview2_com::{CoTaskMemPWSTR, Microsoft::Web::WebView2::Win32::ICoreWebView2Environment7};
use windows_core::{Interface, PWSTR};

const OVERRIDE: &str = "WEBVIEW2_USER_DATA_FOLDER";
const LOCATION: &str = "无法确认本只精灵的 WebView2 数据目录。请更新 WebView2，或向管理员确认是否有指定数据目录的策略。";

/// Called at the Windows entry point, before starting Tauri. A launcher
/// override takes precedence over every per-window data_directory. Change
/// only this process, leaving the original folder and machine policy alone.
pub(super) fn isolate() {
    std::env::remove_var(OVERRIDE);
}

fn matches_directory(expected: &std::path::Path, actual: &std::path::Path) -> bool {
    actual.is_absolute() && same_file::is_same_file(expected, actual).unwrap_or(false)
}

pub(super) fn verify(view: &WebviewWindow, expected: PathBuf) -> Result {
    let (send, receive) = mpsc::channel();
    // Keep COM objects on the WebView thread. Tauri dispatches inline when
    // already on that thread. The settings panel can also open from a worker.
    let verified = view
        .with_webview(move |webview| {
            let Ok(environment) = webview.environment().cast::<ICoreWebView2Environment7>() else {
                return;
            };
            let mut folder = PWSTR::null();
            // SAFETY: the live environment writes one CoTaskMem UTF-16 string
            // into a valid out parameter, which is freed by the guard below.
            let result = unsafe { environment.UserDataFolder(&mut folder) };
            let path = CoTaskMemPWSTR::from(folder);
            if result.is_ok()
                && matches_directory(&expected, std::path::Path::new(&path.to_string()))
            {
                let _ = send.send(());
            }
        })
        .is_ok()
        && receive.recv_timeout(Duration::from_secs(5)).is_ok();
    if !verified {
        let _ = view.destroy();
        return Err(LOCATION);
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{env, process::Command};

    #[test]
    fn browser_override_is_scoped_to_standalone_process() {
        const SENTINEL: &str = "FAIRY_TEST_WEBVIEW_OVERRIDE";
        const OTHER: &str = "WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS";
        if env::var_os(SENTINEL).as_deref() == Some(std::ffi::OsStr::new("child")) {
            let folder = PathBuf::from(env::var_os(OVERRIDE).unwrap());
            assert_eq!(env::var(OTHER).unwrap(), "--test-only");
            isolate();
            isolate();
            assert_eq!(env::var_os(OVERRIDE), None);
            assert_eq!(env::var(OTHER).unwrap(), "--test-only");
            assert_eq!(std::fs::read(folder.join("keep")).unwrap(), b"caller");
            return;
        }
        let folder = tempfile::tempdir().unwrap();
        std::fs::write(folder.path().join("keep"), b"caller").unwrap();
        let inherited = env::var_os(OVERRIDE);
        let run = Command::new(env::current_exe().unwrap())
            .args([
                "--exact",
                "browser::tests::browser_override_is_scoped_to_standalone_process",
            ])
            .env(SENTINEL, "child")
            .env(OVERRIDE, folder.path())
            .env(OTHER, "--test-only")
            .output()
            .unwrap();
        assert!(run.status.success(), "{run:?}");
        assert!(String::from_utf8_lossy(&run.stdout).contains("1 passed"));
        assert_eq!(env::var_os(OVERRIDE), inherited);
        assert_eq!(std::fs::read_dir(folder.path()).unwrap().count(), 1);
    }

    #[test]
    fn user_data_must_match_the_requested_identity_or_confirmation_directory() {
        let a = tempfile::tempdir().unwrap();
        let b = tempfile::tempdir().unwrap();
        let confirmation = tempfile::tempdir().unwrap();
        assert!(matches_directory(
            a.path(),
            &a.path().canonicalize().unwrap()
        ));
        assert!(matches_directory(confirmation.path(), confirmation.path()));
        assert!(!matches_directory(a.path(), b.path()));
        assert!(!matches_directory(confirmation.path(), a.path()));
        assert!(!matches_directory(a.path(), &a.path().join("absent")));
        assert!(!matches_directory(a.path(), std::path::Path::new("")));
    }
}
