use super::sample::{Kind, Raw, Status};
use serde::Serialize;
use sha2::{Digest, Sha256};

#[cfg(target_os = "linux")]
mod linux;
#[cfg(target_os = "linux")]
use linux as os;
#[cfg(target_os = "macos")]
mod macos;
#[cfg(target_os = "macos")]
use macos as os;
#[cfg(target_os = "windows")]
mod windows;
#[cfg(target_os = "windows")]
use windows as os;

/// The main window chooses an opaque key from local volumes. No command
/// accepts a path. Labels are generated from the OS slot, never user names.
#[derive(Clone, Serialize)]
pub(crate) struct Volume {
    pub(super) id: String,
    label: String,
}

struct Mount {
    volume: Volume,
    root: String,
}

pub(super) fn opaque(identity: impl AsRef<[u8]>) -> String {
    use std::fmt::Write;
    let mut id = String::with_capacity(64);
    for byte in Sha256::digest(identity) {
        write!(id, "{byte:02x}").unwrap();
    }
    id
}

impl Mount {
    fn new(root: String, label: String, identity: impl AsRef<[u8]>) -> Self {
        let id = opaque(identity);
        Self {
            volume: Volume { id, label },
            root,
        }
    }
}

pub(super) fn volumes() -> Result<Vec<Volume>, Status> {
    Ok(os::mounts()?
        .into_iter()
        .take(128)
        .map(|m| m.volume)
        .collect())
}

pub(super) fn sample(kind: Kind, volume: Option<&str>) -> Result<Raw, Status> {
    match kind {
        Kind::Gpu | Kind::Vram | Kind::DiskBusy => {
            super::devices::probe(kind, volume.ok_or(Status::Disabled)?)
        }
        Kind::Cpu => os::cpu(),
        Kind::Memory => os::memory(),
        Kind::Network => os::network().map(Raw::Network),
        Kind::Disk => {
            let id = volume.ok_or(Status::Disabled)?;
            let mount = os::mounts()?
                .into_iter()
                .find(|m| m.volume.id == id)
                .ok_or(Status::Missing)?;
            let bytes = os::capacity(&mount.root)?;
            // A removable volume can vanish or change identity during the call.
            if !os::mounts()?
                .iter()
                .any(|m| m.volume.id == id && m.root == mount.root)
            {
                return Err(Status::Missing);
            }
            Ok(bytes)
        }
    }
}
