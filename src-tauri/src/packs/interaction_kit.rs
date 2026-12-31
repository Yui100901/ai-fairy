//! One house-owned export. Each acknowledged chunk is written on a blocking
//! worker. The registry never holds a lock over I/O, decoding or the picker.
mod zip;
use super::{main_only, Packs, BUSY, EXPIRED, STORAGE, WRITE_FAILED};
use std::sync::{atomic::AtomicBool, Arc, Mutex};
use std::{io::Write, path::PathBuf, sync::atomic::Ordering};
use tauri::{
    ipc::{InvokeBody, Request},
    Manager, WebviewWindow,
};
use tauri_plugin_dialog::DialogExt;
use zip::{Archive, Packet, Plan};

pub(super) fn public_recipe(module: &serde_json::Value) -> Result<Vec<u8>, String> {
    super::public::validate_psychology(module)?;
    let bytes = serde_json::to_vec(module).map_err(|_| WRITE_FAILED)?;
    if bytes.len() > 131072 {
        return Err("心理配方超过 128 KiB".into());
    }
    Ok(bytes)
}

#[tauri::command]
pub(crate) async fn export_psychology_recipe(
    window: WebviewWindow,
    module: serde_json::Value,
) -> Result<bool, String> {
    main_only(window.label())?;
    let bytes = public_recipe(&module)?;
    tauri::async_runtime::spawn_blocking(move || {
        let Some(file) = window
            .dialog()
            .file()
            .set_parent(&window)
            .set_title("保存公开心理配方，请使用新文件名")
            .set_file_name("psychology.json")
            .add_filter("JSON", &["json"])
            .blocking_save_file()
        else {
            return Ok(false);
        };
        save_as(
            &window.state::<Packs>(),
            file.into_path().map_err(|_| "仅支持本地文件")?,
            &bytes,
            "json",
        )?;
        Ok(true)
    })
    .await
    .map_err(|_| WRITE_FAILED)?
}

fn save_as(packs: &Packs, mut path: PathBuf, bytes: &[u8], extension: &str) -> Result<(), String> {
    let _pending = packs.pending.try_lock().map_err(|_| BUSY)?;
    if packs.exiting.load(Ordering::Acquire) {
        return Err(EXPIRED.into());
    }
    if path.extension().is_none() {
        path.set_extension(extension);
    }
    if !path
        .extension()
        .is_some_and(|ext| ext.eq_ignore_ascii_case(extension))
    {
        return Err(format!("请保留 .{extension} 扩展名。"));
    }
    let parent = path.parent().ok_or(WRITE_FAILED)?;
    packs.check_destination(parent)?;
    let mut temp = tempfile::NamedTempFile::new_in(parent).map_err(|_| WRITE_FAILED)?;
    temp.write_all(bytes).map_err(|_| WRITE_FAILED)?;
    temp.persist_noclobber(path)
        .map_err(|_| "保存失败，请选择未使用的文件名。")?;
    Ok(())
}

const INVALID: &str = "互动创作包的版本、资源或分块无效。";
type Result<T, E = String> = std::result::Result<T, E>;

fn check(active: bool) -> Result<()> {
    active
        .then_some(())
        .ok_or_else(|| "本次导出已取消或过期。".into())
}

fn destination(packs: &Packs, mut path: PathBuf) -> Result<PathBuf> {
    check(!packs.exiting.load(Ordering::Acquire))?;
    if path.extension().is_none() {
        path.set_extension("zip");
    }
    if !path
        .extension()
        .is_some_and(|ext| ext.eq_ignore_ascii_case("zip"))
    {
        return Err("请保留 .zip 扩展名。".into());
    }
    let parent = path.parent().ok_or(WRITE_FAILED)?;
    packs.check_destination(parent)?;
    if path.symlink_metadata().is_ok() {
        return Err("保存失败，请选择未使用的文件名。".into());
    }
    let parent = parent.canonicalize().map_err(|_| WRITE_FAILED)?;
    Ok(parent.join(path.file_name().ok_or(WRITE_FAILED)?))
}

#[derive(Default)]
pub(crate) struct Jobs {
    slot: Mutex<Option<Arc<Job>>>,
    exiting: AtomicBool,
}
struct Job {
    id: String,
    active: AtomicBool,
    writing: AtomicBool,
    archive: Mutex<Option<Archive>>,
}

impl Jobs {
    fn start(&self) -> Result<Arc<Job>> {
        let mut slot = self.slot.lock().map_err(|_| BUSY)?;
        check(!self.exiting.load(Ordering::Acquire))?;
        if slot.is_some() {
            return Err(BUSY.into());
        }
        let mut bytes = [0u8; 16];
        getrandom::fill(&mut bytes).map_err(|_| WRITE_FAILED)?;
        let job = Arc::new(Job {
            id: format!("{:032x}", u128::from_le_bytes(bytes)),
            active: AtomicBool::new(true),
            writing: AtomicBool::new(false),
            archive: Mutex::new(None),
        });
        *slot = Some(job.clone());
        Ok(job)
    }
    fn acquire(&self, id: &str) -> Result<Arc<Job>> {
        let slot = self.slot.lock().map_err(|_| BUSY)?;
        let job = slot
            .as_ref()
            .filter(|j| j.id == id && j.live())
            .ok_or(EXPIRED)?;
        if job.writing.swap(true, Ordering::AcqRel) {
            return Err(BUSY.into());
        }
        Ok(job.clone())
    }
    fn release(&self, id: Option<&str>) {
        // Keep the slot reserved until the old worker has released its file.
        // Drop the registry lock before waiting on that worker.
        let job = {
            let slot = self.slot.lock().unwrap_or_else(|e| e.into_inner());
            let Some(job) = slot.as_ref().filter(|j| id.is_none_or(|id| j.id == id)) else {
                return;
            };
            job.active.store(false, Ordering::Release);
            Arc::clone(job)
        };
        job.archive.lock().unwrap_or_else(|e| e.into_inner()).take();
        let mut slot = self.slot.lock().unwrap_or_else(|e| e.into_inner());
        if slot.as_ref().is_some_and(|other| Arc::ptr_eq(&job, other)) {
            slot.take();
        }
    }
    fn acquire_packet(&self, bytes: &[u8]) -> Result<Arc<Job>> {
        match Packet::parse(bytes) {
            Ok(packet) => self.acquire(packet.id),
            Err(error) => {
                if let Some(id) = bytes.get(4..36).and_then(|v| std::str::from_utf8(v).ok()) {
                    self.release(Some(id));
                }
                Err(error)
            }
        }
    }
    pub fn close(&self) {
        self.release(None);
    }
    pub fn shutdown(&self) {
        self.exiting.store(true, Ordering::Release);
        self.close();
    }
}

impl Job {
    fn live(&self) -> bool {
        self.active.load(Ordering::Acquire)
    }
    fn open(&self, packs: &Packs, path: PathBuf, names: Vec<String>) -> Result<()> {
        let mut slot = self.archive.lock().map_err(|_| BUSY)?;
        check(self.live())?;
        *slot = Some(Archive::new(destination(packs, path)?, names)?);
        Ok(())
    }
    fn chunk(&self, bytes: &[u8]) -> Result<()> {
        let mut archive = self.archive.lock().map_err(|_| BUSY)?;
        check(self.live())?;
        let packet = Packet::parse(bytes)?;
        check(packet.id == self.id)?;
        archive
            .as_mut()
            .ok_or(EXPIRED)?
            .write(packet, &|| self.live())?;
        check(self.live())
    }
    fn save(&self, packs: &Packs) -> Result<()> {
        let mut slot = self.archive.lock().map_err(|_| BUSY)?;
        let mut archive = slot.take().ok_or(EXPIRED)?;
        check(self.live())?;
        archive.finish(&|| self.live())?;
        let path = destination(packs, archive.path.clone())?;
        check(path == archive.path && self.active.swap(false, Ordering::AcqRel))?;
        archive
            .file
            .persist_noclobber(path)
            .map_err(|_| "保存失败，请选择未使用的文件名。")?;
        Ok(())
    }
}

#[tauri::command]
pub(crate) async fn begin_interaction_kit(
    window: WebviewWindow,
    plan: Plan,
) -> Result<Option<String>> {
    main_only(window.label())?;
    let names = plan.names()?;
    let jobs = window.state::<Jobs>();
    let job = jobs.start()?;
    let id = job.id.clone();
    let owner = window.clone();
    let result = tauri::async_runtime::spawn_blocking(move || {
        let Some(file) = owner
            .dialog()
            .file()
            .set_parent(&owner)
            .set_title("保存互动创作包，请使用新文件名")
            .set_file_name("ai-fairy-kit.zip")
            .add_filter("ZIP", &["zip"])
            .blocking_save_file()
        else {
            return Ok(None);
        };
        job.open(
            &owner.state::<Packs>(),
            file.into_path().map_err(|_| "仅支持本地文件")?,
            names,
        )?;
        Ok(Some(job.id.clone()))
    })
    .await
    .unwrap_or_else(|_| Err(WRITE_FAILED.into()));
    if !matches!(result, Ok(Some(_))) {
        jobs.release(Some(&id));
    }
    result
}

#[tauri::command]
pub(crate) async fn write_interaction_chunk(
    window: WebviewWindow,
    request: Request<'_>,
) -> Result<()> {
    main_only(window.label())?;
    let InvokeBody::Raw(bytes) = request.body() else {
        return Err(INVALID.into());
    };
    let jobs = window.state::<Jobs>();
    let job = jobs.acquire_packet(bytes)?;
    let worker = job.clone();
    let payload = bytes.clone();
    let result = tauri::async_runtime::spawn_blocking(move || worker.chunk(&payload))
        .await
        .unwrap_or_else(|_| Err(WRITE_FAILED.into()));
    if result.is_err() {
        jobs.release(Some(&job.id));
    }
    job.writing.store(false, Ordering::Release);
    result
}

#[tauri::command]
pub(crate) async fn finish_interaction_kit(window: WebviewWindow, id: String) -> Result<()> {
    main_only(window.label())?;
    let jobs = window.state::<Jobs>();
    let job = jobs.acquire(&id)?;
    let owner = window.clone();
    let result = tauri::async_runtime::spawn_blocking(move || job.save(&owner.state::<Packs>()))
        .await
        .unwrap_or_else(|_| Err(WRITE_FAILED.into()));
    jobs.release(Some(&id));
    result
}

#[tauri::command]
pub(crate) async fn cancel_interaction_kit(window: WebviewWindow, id: String) -> Result<()> {
    main_only(window.label())?;
    tauri::async_runtime::spawn_blocking(move || window.state::<Jobs>().release(Some(&id)))
        .await
        .map_err(|_| WRITE_FAILED.into())
}

#[cfg(test)]
mod tests;
