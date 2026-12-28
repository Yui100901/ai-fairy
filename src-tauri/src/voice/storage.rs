//! All installation paths, origins, file counts and byte budgets come from
//! the compiled catalog. The WebView cannot install a URL or executable.
use super::{package, Fault};
use std::{
    fs,
    io::Write,
    path::{Path, PathBuf},
    time::Duration,
};
use tokio::sync::oneshot;

pub(super) fn active(root: &Path) -> PathBuf {
    root.join("active")
}

fn io(_: std::io::Error) -> Fault {
    Fault::Failed
}

pub(super) fn recover(root: &Path) -> Result<(), Fault> {
    let previous = root.join("previous");
    if !active(root).exists() && previous.is_dir() {
        fs::rename(previous, active(root)).map_err(io)?;
    }
    Ok(())
}

fn remove_dir(dir: &Path) -> Result<(), Fault> {
    match fs::remove_dir_all(dir) {
        Err(e) if e.kind() != std::io::ErrorKind::NotFound => Err(io(e)),
        _ => Ok(()),
    }
}

pub(super) fn uninstall(root: &Path) -> Result<(), Fault> {
    // Delete the rollback copy first so a removed component cannot appear
    // to be an interrupted installation on the following launch.
    remove_dir(&root.join("previous"))?;
    remove_dir(&active(root))
}

fn replace(root: &Path, stage: &Path) -> Result<(), Fault> {
    let previous = root.join("previous");
    recover(root)?;
    remove_dir(&previous)?;
    let destination = active(root);
    if destination.exists() {
        fs::rename(&destination, &previous).map_err(io)?;
    }
    if let Err(e) = fs::rename(stage, &destination) {
        recover(root)?;
        return Err(io(e));
    }
    remove_dir(&previous)
}

async fn download(
    client: &reqwest::Client,
    src: &package::Download,
    dir: &Path,
) -> Result<(), Fault> {
    let mut response = client
        .get(&src.url)
        .send()
        .await
        .and_then(|r| r.error_for_status())
        .map_err(|e| {
            if e.is_timeout() {
                Fault::Timeout
            } else {
                Fault::Network
            }
        })?;
    if response.content_length().is_some_and(|n| n != src.bytes) {
        return Err(Fault::Invalid);
    }
    let mut file = fs::File::create_new(dir.join(&src.name)).map_err(io)?;
    let mut left = src.bytes;
    while let Some(chunk) = response.chunk().await.map_err(|_| Fault::Network)? {
        left = left.checked_sub(chunk.len() as u64).ok_or(Fault::Invalid)?;
        file.write_all(&chunk).map_err(io)?;
    }
    if left != 0 {
        return Err(Fault::Invalid);
    }
    Ok(())
}

pub(super) async fn install(root: &Path, mut cancel: oneshot::Receiver<()>) -> Result<(), Fault> {
    let info = package::info().ok_or(Fault::Unsupported)?;
    fs::create_dir_all(root).map_err(io)?;
    let stage = tempfile::Builder::new()
        .prefix("install-")
        .tempdir_in(root)
        .map_err(io)?;
    let source = stage.path().join("source");
    let candidate = stage.path().join("candidate");
    fs::create_dir(&source).map_err(io)?;
    fs::create_dir(&candidate).map_err(io)?;
    let client = reqwest::Client::builder()
        .https_only(true)
        .connect_timeout(Duration::from_secs(15))
        .timeout(Duration::from_secs(180))
        .redirect(reqwest::redirect::Policy::limited(6))
        .build()
        .map_err(|_| Fault::Network)?;
    for file in &info.downloads {
        tokio::select! {
            biased;
            _=&mut cancel=>return Err(Fault::Cancelled),
            result=download(&client,file,&source)=>result?,
        }
    }
    // Never detach a background operation that can publish an installation.
    // Extraction and all digest checks happen before the atomic swap.
    let ready = tauri::async_runtime::spawn_blocking(move || {
        package::install(&source, &candidate)?;
        Ok::<_, Fault>((stage, candidate))
    })
    .await
    .map_err(|_| Fault::Failed)??;
    if !matches!(cancel.try_recv(), Err(oneshot::error::TryRecvError::Empty)) {
        return Err(Fault::Cancelled);
    }
    replace(root, &ready.1)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn failed_swap_and_restart_restore_previous_install_until_explicit_removal() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        let live = active(root);
        fs::create_dir(&live).unwrap();
        fs::write(live.join("test"), "old").unwrap();
        assert!(replace(root, &root.join("missing")).is_err());
        assert_eq!(fs::read(live.join("test")).unwrap(), b"old");
        let next = root.join("next");
        fs::create_dir(&next).unwrap();
        fs::write(next.join("test"), "new").unwrap();
        replace(root, &next).unwrap();
        fs::rename(&live, root.join("previous")).unwrap();
        recover(root).unwrap();
        assert_eq!(fs::read(live.join("test")).unwrap(), b"new");
        fs::write(root.join("sibling"), "untouched").unwrap();
        uninstall(root).unwrap();
        recover(root).unwrap();
        assert!(!live.exists());
        assert!(root.join("sibling").is_file());
    }
}
