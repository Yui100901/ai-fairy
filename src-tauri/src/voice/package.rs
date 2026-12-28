//! Only this compiled-in catalog can authorize native code. Never use a path,
//! digest, archive name or manifest supplied by the renderer or the download.
use super::Fault;
use flate2::read::DeflateDecoder;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{
    collections::HashMap,
    fs::{self, File},
    io::{self, Read, Write},
    path::Path,
};

#[derive(Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Download {
    pub url: String,
    pub bytes: u64,
    pub sha256: String,
    pub name: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Info {
    pub version: String,
    pub source: String,
    pub model: String,
    pub model_source: String,
    pub license: String,
    pub disk_bytes: u64,
    pub downloads: Vec<Download>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Manifest {
    version: String,
    source: String,
    model: String,
    model_source: String,
    license: String,
    model_files: [Download; 2],
    platforms: HashMap<String, Platform>,
}

#[derive(Deserialize)]
struct Platform {
    wheel: Download,
    libraries: [Library; 2],
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Library {
    name: String,
    bytes: u64,
    sha256: String,
    deflate_offset: usize,
    compressed_bytes: usize,
}

fn catalog() -> Result<(Manifest, Platform), Fault> {
    use std::env::consts::{ARCH, OS};
    let mut manifest: Manifest =
        serde_json::from_str(include_str!("manifest.json")).map_err(|_| Fault::Invalid)?;
    if cfg!(all(target_os = "linux", not(target_env = "gnu"))) {
        return Err(Fault::Unsupported);
    }
    let platform = manifest
        .platforms
        .remove(&format!("{OS}-{ARCH}"))
        .ok_or(Fault::Unsupported)?;
    Ok((manifest, platform))
}

pub(super) fn info() -> Option<Info> {
    let (manifest, platform) = catalog().ok()?;
    let disk_bytes = manifest.model_files.iter().map(|f| f.bytes).sum::<u64>()
        + platform.libraries.iter().map(|f| f.bytes).sum::<u64>();
    let mut downloads = vec![platform.wheel];
    downloads.extend(manifest.model_files);
    Some(Info {
        version: manifest.version,
        source: manifest.source,
        model: manifest.model,
        model_source: manifest.model_source,
        license: manifest.license,
        disk_bytes,
        downloads,
    })
}

fn io_fault(err: io::Error) -> Fault {
    match err.kind() {
        io::ErrorKind::NotFound => Fault::Missing,
        io::ErrorKind::PermissionDenied => Fault::Restricted,
        _ => Fault::Failed,
    }
}

fn metadata(path: &Path) -> Result<fs::Metadata, Fault> {
    let meta = path.symlink_metadata().map_err(io_fault)?;
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        use windows_sys::Win32::Storage::FileSystem::FILE_ATTRIBUTE_REPARSE_POINT;
        if meta.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT != 0 {
            return Err(Fault::Restricted);
        }
    }
    if meta.is_symlink() {
        return Err(Fault::Restricted);
    }
    Ok(meta)
}

fn directory(root: &Path, count: usize) -> Result<(), Fault> {
    if !metadata(root)?.is_dir()
        || root.read_dir().map_err(io_fault)?.take(count + 1).count() != count
    {
        return Err(Fault::Invalid);
    }
    Ok(())
}

fn input(root: &Path, name: &str, bytes: u64) -> Result<File, Fault> {
    let path = root.join(name);
    let meta = metadata(&path)?;
    if !meta.is_file() || meta.len() != bytes {
        return Err(Fault::Invalid);
    }
    File::open(path).map_err(io_fault)
}

// Enforce the limit while expanding the stream. The extra byte detects a
// matching prefix with trailing data, and never gets written to disk.
fn checked_copy(
    input: impl Read,
    mut output: impl Write,
    bytes: u64,
    expected: &str,
) -> Result<(), Fault> {
    let mut hash = Sha256::new();
    let mut reader = input.take(bytes + 1);
    let mut buf = [0; 32 * 1024];
    let mut remaining = bytes;
    loop {
        let n = reader.read(&mut buf).map_err(|_| Fault::Invalid)?;
        if n == 0 {
            break;
        }
        remaining = remaining.checked_sub(n as u64).ok_or(Fault::Invalid)?;
        hash.update(&buf[..n]);
        output.write_all(&buf[..n]).map_err(io_fault)?;
    }
    use std::fmt::Write as _;
    let mut actual = String::with_capacity(64);
    for byte in hash.finalize() {
        write!(actual, "{byte:02x}").map_err(|_| Fault::Failed)?;
    }
    if remaining != 0 || actual != expected {
        return Err(Fault::Invalid);
    }
    Ok(())
}

fn stage(from: &Path, to: &Path, models: &[Download; 2], platform: &Platform) -> Result<(), Fault> {
    directory(from, 3)?;
    directory(to, 0)?;
    let wheel = &platform.wheel;
    let mut archive = Vec::with_capacity(wheel.bytes as usize);
    checked_copy(
        input(from, &wheel.name, wheel.bytes)?,
        &mut archive,
        wheel.bytes,
        &wheel.sha256,
    )?;
    // The wheel is pinned byte-for-byte. Only expand two known raw DEFLATE
    // members using their build-specific offsets. Never follow ZIP paths,
    // run Python, extract other members, or trust a size from the archive.
    for lib in &platform.libraries {
        let member = archive
            .get(lib.deflate_offset..)
            .and_then(|tail| tail.get(..lib.compressed_bytes))
            .ok_or(Fault::Invalid)?;
        let out = File::create_new(to.join(&lib.name)).map_err(io_fault)?;
        checked_copy(DeflateDecoder::new(member), &out, lib.bytes, &lib.sha256)?;
        out.sync_all().map_err(io_fault)?;
    }
    drop(archive);
    for model in models {
        let source = input(from, &model.name, model.bytes)?;
        let out = File::create_new(to.join(&model.name)).map_err(io_fault)?;
        checked_copy(source, &out, model.bytes, &model.sha256)?;
        out.sync_all().map_err(io_fault)?;
    }
    verify_files(to, models, platform)
}

fn verify_files(root: &Path, models: &[Download; 2], platform: &Platform) -> Result<(), Fault> {
    // Also reject unrelated siblings in the loader's private search directory.
    directory(root, 4)?;
    for (name, bytes, hash) in models.iter().map(|f| (&f.name, f.bytes, &f.sha256)).chain(
        platform
            .libraries
            .iter()
            .map(|f| (&f.name, f.bytes, &f.sha256)),
    ) {
        checked_copy(input(root, name, bytes)?, io::sink(), bytes, hash)?;
    }
    Ok(())
}

/// The caller owns both temporary directories. Publish the staging directory
/// only on success, and discard the whole directory on any failure.
pub(super) fn install(from: &Path, to: &Path) -> Result<(), Fault> {
    let (manifest, platform) = catalog()?;
    stage(from, to, &manifest.model_files, &platform)
}

pub(super) fn verify(root: &Path) -> Result<(), Fault> {
    let (manifest, platform) = catalog()?;
    verify_files(root, &manifest.model_files, &platform)
}

#[cfg(test)]
mod tests;
