//! One review at a time in the house. The recipient, file picker, model
//! grant and normalized icon are never chosen by an output path from IPC.
mod icon;
#[cfg(test)]
mod tests;
use super::{
    main_only,
    studio::snapshot::{Review, Selection},
    Profiles,
};
use crate::packs::Packs;
use ai_fairy::solo::{
    archive::{Template, TemplateInfo, CANCELLED, CAPABILITIES},
    content::Bundle,
    platform,
    scope::new_release,
    Approval, Preflight, Receipt,
};
use serde::{Deserialize, Serialize};
use std::{
    path::{Path, PathBuf},
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc, Mutex, MutexGuard,
    },
};
use tauri::{ipc::Channel, Manager, WebviewWindow};
use tauri_plugin_dialog::DialogExt;

const BUSY: &str = "正在保存独立程序，请稍后重试。";
const STALE: &str = "公开内容、来源或导出选项已改变，请重新预检。";

fn template() -> Result<Template, String> {
    platform::bundled().map_err(String::from)
}

#[derive(Clone)]
struct Request {
    input: Selection,
    icon: icon::Choice,
    picked: Option<icon::Icon>,
    release: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Preview {
    #[serde(flatten)]
    review: Review,
    icon: icon::Preview,
    file_name: String,
}

impl Request {
    fn prepare(&self, profiles: &Profiles, packs: &Packs) -> Result<(Bundle, Preview), String> {
        let file_name = platform::filename(&self.input.program)?;
        let (mut bundle, mut review) =
            profiles.prepare_solo(packs, &self.input, self.release.clone())?;
        let icon = self
            .icon
            .apply(self.picked.as_ref(), &mut bundle, &review)?;
        bundle
            .manifest
            .optional
            .retain(|feature| match feature.as_str() {
                "audio" => self.input.audio,
                "systemVoice" => {
                    bundle.manifest.preset != "offline"
                        || bundle.manifest.pet.lines.is_some()
                            && !matches!(bundle.manifest.pet.voice.as_str(), "audio" | "silent")
                }
                _ => true,
            });
        review.report = bundle
            .manifest
            .preflight(review.report.source_revision, CAPABILITIES)
            .map_err(|p| format!("{} · {}", p.path, p.code))?;
        review.manifest = bundle.manifest.clone();
        Ok((
            bundle,
            Preview {
                review,
                icon,
                file_name,
            },
        ))
    }
    fn approved(
        &self,
        profiles: &Profiles,
        packs: &Packs,
        approval: &Approval,
    ) -> Result<Bundle, String> {
        let (bundle, preview) = self.prepare(profiles, packs)?;
        preview.review.report.confirm(approval).map_err(|_| STALE)?;
        Ok(bundle)
    }
}

#[derive(Default)]
struct State {
    current: Option<String>,
    picked: Option<icon::Icon>,
    reviewed: Option<(Request, Preflight)>,
    saving: Option<Arc<AtomicBool>>,
    last: Option<PathBuf>,
}
#[derive(Default)]
pub struct Jobs(Mutex<State>);

impl Jobs {
    fn state(&self) -> Result<MutexGuard<'_, State>, String> {
        self.0.lock().map_err(|_| BUSY.into())
    }

    fn review(
        &self,
        input: Selection,
        icon: icon::Choice,
        profiles: &Profiles,
        packs: &Packs,
    ) -> Result<Preview, String> {
        let release = new_release().map_err(|_| "无法生成独立发布标识")?;
        let picked = {
            let mut s = self.state()?;
            if s.saving.is_some() {
                return Err(BUSY.into());
            }
            s.current = Some(release.clone());
            s.reviewed = None;
            s.picked.clone()
        };
        let request = Request {
            input,
            icon,
            picked,
            release,
        };
        let (_, preview) = request.prepare(profiles, packs)?;
        let mut s = self.state()?;
        if s.current.as_ref() != Some(&request.release) {
            return Err(STALE.into());
        }
        s.reviewed = Some((request, preview.review.report.clone()));
        Ok(preview)
    }

    fn save<T>(
        &self,
        approval: &Approval,
        task: impl FnOnce(&Request, &AtomicBool) -> Result<Option<(T, PathBuf)>, String>,
    ) -> Result<Option<T>, String> {
        let flag = Arc::new(AtomicBool::new(false));
        let request = {
            let mut s = self.state()?;
            if s.saving.is_some() {
                return Err(BUSY.into());
            }
            let (request, report) = s.reviewed.as_ref().ok_or(STALE)?;
            report.confirm(approval).map_err(|_| STALE)?;
            let request = request.clone();
            s.saving = Some(flag.clone());
            request
        };
        let result = task(&request, &flag);
        let mut s = self.state()?;
        s.saving = None;
        Ok(result?.map(|(result, dir)| {
            s.reviewed = None;
            s.last = Some(dir);
            s.picked = None;
            result
        }))
    }
    fn cancel(&self) -> Result<(), String> {
        let mut s = self.state()?;
        if let Some(flag) = &s.saving {
            flag.store(true, Ordering::Release);
        } else {
            s.current = None;
            s.reviewed = None;
            s.picked = None;
        }
        Ok(())
    }
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Saved {
    path: String,
    bytes: u64,
    signed: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    signature: Option<platform::Signature>,
    receipt: Receipt,
}

fn write(
    dir: &Path,
    bundle: &Bundle,
    flag: &AtomicBool,
    progress: &Channel<String>,
) -> Result<Saved, String> {
    let output = platform::export(
        &template()?,
        dir,
        bundle,
        &|| flag.load(Ordering::Acquire),
        &|phase| {
            let _ = progress.send(phase.into());
        },
    )?;
    Ok(Saved {
        path: dir.join(output.name).to_string_lossy().into_owned(),
        bytes: output.bytes,
        signed: output.signed,
        signature: output.signature,
        receipt: output.receipt,
    })
}

#[tauri::command]
pub async fn solo_template(window: WebviewWindow) -> Result<TemplateInfo, String> {
    main_only(window.label())?;
    tauri::async_runtime::spawn_blocking(|| template()?.info().map_err(String::from))
        .await
        .map_err(|_| "无法检查单宠运行时")?
}

#[tauri::command]
pub async fn select_program_icon(window: WebviewWindow) -> Result<Option<icon::Preview>, String> {
    main_only(window.label())?;
    tauri::async_runtime::spawn_blocking(move || {
        let Some(file) = window
            .dialog()
            .file()
            .set_parent(&window)
            .set_title("选择可分享的 PNG 图标")
            .add_filter("PNG", &["png"])
            .blocking_pick_file()
        else {
            return Ok(None);
        };
        let icon = icon::Icon::from_file(&file.into_path().map_err(|_| "请选择本地 PNG 文件。")?)?;
        let preview = icon.preview();
        let jobs = window.state::<Jobs>();
        let mut state = jobs.state()?;
        if state.saving.is_some() {
            return Err(BUSY.into());
        }
        state.reviewed = None;
        state.current = None;
        state.picked = Some(icon);
        Ok(Some(preview))
    })
    .await
    .map_err(|_| "选择图标中断。")?
}

#[tauri::command]
pub async fn review_program(
    window: WebviewWindow,
    input: Selection,
    icon: icon::Choice,
) -> Result<Preview, String> {
    main_only(window.label())?;
    tauri::async_runtime::spawn_blocking(move || {
        template()?;
        window.state::<Jobs>().review(
            input,
            icon,
            &window.state::<Profiles>(),
            &window.state::<Packs>(),
        )
    })
    .await
    .map_err(|_| "独立程序预检中断。")?
}

#[tauri::command]
pub async fn export_program(
    window: WebviewWindow,
    approval: Approval,
    progress: Channel<String>,
) -> Result<Option<Saved>, String> {
    main_only(window.label())?;
    tauri::async_runtime::spawn_blocking(move || {
        window.state::<Jobs>().save(&approval, |request, flag| {
            let name = platform::filename(&request.input.program)?;
            let Some(folder) = window
                .dialog()
                .file()
                .set_parent(&window)
                .set_title(format!("选择保存「{name}」的文件夹"))
                .blocking_pick_folder()
            else {
                return Ok(None);
            };
            let dir = folder.into_path().map_err(|_| "仅支持本地目录")?;
            if flag.load(Ordering::Acquire) {
                return Err(CANCELLED.into());
            }
            let _ = progress.send("preparing".into());
            let bundle = request.approved(
                &window.state::<Profiles>(),
                &window.state::<Packs>(),
                &approval,
            )?;
            let saved = write(&dir, &bundle, flag, &progress)?;
            Ok(Some((saved, dir)))
        })
    })
    .await
    .map_err(|_| "生成独立程序中断。")?
}

#[tauri::command]
pub fn cancel_program(window: WebviewWindow) -> Result<(), String> {
    main_only(window.label())?;
    window.state::<Jobs>().cancel()
}

#[tauri::command]
pub fn reveal_program(window: WebviewWindow) -> Result<(), String> {
    main_only(window.label())?;
    let dir = window
        .state::<Jobs>()
        .state()?
        .last
        .clone()
        .filter(|p| p.is_absolute() && p.is_dir())
        .ok_or("导出目录已移动或删除。")?;
    #[cfg(windows)]
    {
        let root = std::env::var_os("SystemRoot")
            .map(PathBuf::from)
            .filter(|dir| dir.is_absolute())
            .ok_or("找不到系统文件管理器。")?;
        std::process::Command::new(root.join("explorer.exe"))
            .arg(dir)
            .spawn()
            .map(|_| ())
            .map_err(|_| "无法打开文件夹。".into())
    }
    #[cfg(any(target_os = "macos", target_os = "linux"))]
    {
        #[cfg(target_os = "macos")]
        let manager = "/usr/bin/open";
        #[cfg(target_os = "linux")]
        let manager = "xdg-open";
        let mut child = std::process::Command::new(manager)
            .arg(dir)
            .spawn()
            .map_err(|_| "无法打开文件夹，请在文件管理器中查看保存路径。")?;
        std::thread::spawn(move || {
            let _ = child.wait();
        });
        Ok(())
    }
    #[cfg(not(any(windows, target_os = "macos", target_os = "linux")))]
    {
        let _ = dir;
        Err("此平台无法打开文件夹。".into())
    }
}
