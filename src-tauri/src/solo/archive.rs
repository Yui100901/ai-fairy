//! Fixed trailer after a platform's verified native runtime. Lengths are
//! checked before allocating either the manifest or the media payload.
use super::{content::Bundle, digest, read, Manifest, BUILD, MAX_MANIFEST, MAX_PAYLOAD};
use sha2::{Digest, Sha256};
use std::{
    fs::File,
    io::{Read, Seek, SeekFrom},
    path::Path,
};

const MAGIC: &[u8; 16] = b"FAIRY-SOLO-PACK1";
const RESOURCE: &[u8; 16] = b"FAIRY-SOLO-DATA1";
const HEADER: usize = 16 + 8 + 8 + 8;
const TRAILER: usize = HEADER + 32;
const CHUNK: usize = 64 * 1024;
const CORRUPT: &str = "独立程序内容不完整或已被更改，请向作者索取原文件。";
const IO: &str = "写入失败，请检查磁盘空间和文件权限。";
pub const CANCELLED: &str = "已取消导出";
pub const CAPABILITIES: &[&str] = &[
    "play",
    "audio",
    "systemVoice",
    "chat",
    "memory",
    "networkVoice",
    "follow",
    "autoStart",
    "quota",
    "work",
];

pub fn architecture() -> &'static str {
    match std::env::consts::ARCH {
        "x86_64" => "x64",
        "aarch64" => "arm64",
        _ => "unsupported",
    }
}

pub fn compatible(manifest: &Manifest) -> Result<(), &'static str> {
    let target = &manifest.runtime;
    if target.os != std::env::consts::OS || target.arch != architecture() {
        return Err("程序与当前系统或处理器架构不兼容。");
    }
    if target.build != BUILD || !(target.min..=target.max).contains(&BUILD) {
        return Err("独立运行时版本不匹配，请重新导出。");
    }
    if manifest
        .required
        .iter()
        .any(|c| !CAPABILITIES.contains(&c.as_str()))
    {
        return Err("模板缺少所选的必需功能。");
    }
    Ok(())
}

#[derive(serde::Serialize)]
pub struct TemplateInfo {
    pub system: &'static str,
    pub arch: &'static str,
    pub build: u32,
    pub bytes: usize,
    pub sha256: &'static str,
    pub capabilities: &'static [&'static str],
}

pub struct Template {
    pub(crate) bytes: &'static [u8],
    pub(crate) sha256: &'static str,
    pub(crate) system: &'static str,
    pub(crate) arch: &'static str,
    pub(crate) build: u32,
}
impl Template {
    pub fn info(&self) -> Result<TemplateInfo, &'static str> {
        if self.sha256 != digest(self.bytes) {
            return Err("内置运行时摘要不一致，请重新安装小屋。");
        }
        Ok(TemplateInfo {
            system: self.system,
            arch: self.arch,
            build: self.build,
            bytes: self.bytes.len(),
            sha256: self.sha256,
            capabilities: CAPABILITIES,
        })
    }

    pub fn check(&self, manifest: &Manifest) -> Result<(), &'static str> {
        compatible(manifest)?;
        if self.system != manifest.runtime.os
            || self.arch != manifest.runtime.arch
            || self.build != manifest.runtime.build
            || self.info().is_err()
        {
            return Err("内置运行时与预期版本或摘要不一致，请重新安装小屋。");
        }
        Ok(())
    }
}

fn copy_hash(
    file: &mut File,
    len: u64,
    cancelled: &impl Fn() -> bool,
) -> Result<Sha256, &'static str> {
    let mut remaining = len;
    let mut buffer = [0; CHUNK];
    let mut hash = Sha256::new();
    file.rewind().map_err(|_| CORRUPT)?;
    while remaining != 0 {
        if cancelled() {
            return Err(CANCELLED);
        }
        let n = remaining.min(CHUNK as u64) as usize;
        file.read_exact(&mut buffer[..n]).map_err(|_| CORRUPT)?;
        hash.update(&buffer[..n]);
        remaining -= n as u64;
    }
    Ok(hash)
}

/// Store a non-executable resource alongside a platform's native runtime.
/// Keep the same bounded manifest and payload reader as appended images.
/// Commit only a complete resource, without replacing an existing file.
pub fn save_resource(
    path: &Path,
    content: &Bundle,
    cancelled: &impl Fn() -> bool,
) -> Result<(), &'static str> {
    use std::io::Write;
    if cancelled() {
        return Err(CANCELLED);
    }
    let mut output = tempfile::NamedTempFile::new_in(path.parent().ok_or(IO)?).map_err(|_| IO)?;
    output.write_all(RESOURCE).map_err(|_| IO)?;
    let tmp = output.into_temp_path();
    append(&tmp, content, cancelled)?;
    if cancelled() {
        return Err(CANCELLED);
    }
    tmp.persist_noclobber(path).map_err(|_| IO)?;
    Ok(())
}

pub(crate) fn append(
    path: &Path,
    content: &Bundle,
    cancelled: &impl Fn() -> bool,
) -> Result<(), &'static str> {
    use std::io::Write;
    compatible(&content.manifest)?;
    content
        .manifest
        .verify(&content.payload)
        .map_err(|_| CORRUPT)?;
    let json = serde_json::to_vec(&content.manifest).map_err(|_| CORRUPT)?;
    if json.len() > MAX_MANIFEST {
        return Err(CORRUPT);
    }
    let mut file = File::options()
        .read(true)
        .write(true)
        .open(path)
        .map_err(|_| IO)?;
    let size = file.metadata().map_err(|_| IO)?.len();
    let mut hash = copy_hash(&mut file, size, cancelled)?;
    for part in [&json, &content.payload] {
        for chunk in part.chunks(CHUNK) {
            if cancelled() {
                return Err(CANCELLED);
            }
            hash.update(chunk);
            file.write_all(chunk).map_err(|_| IO)?;
        }
    }
    let mut header = MAGIC.to_vec();
    for len in [size, json.len() as u64, content.payload.len() as u64] {
        header.extend_from_slice(&len.to_le_bytes());
    }
    hash.update(&header);
    file.write_all(&header)
        .and_then(|_| file.write_all(&hash.finalize()))
        .and_then(|_| file.sync_all())
        .map_err(|_| IO)
}

pub fn open(path: &Path, cancelled: &impl Fn() -> bool) -> Result<Bundle, &'static str> {
    read_package(path, cancelled, false)
}

/// Only the fixed resource header is allowed for a sidecar. Reject native
/// images, oversized prefixes and symbolic links before reading the payload.
pub fn open_resource(path: &Path, cancelled: &impl Fn() -> bool) -> Result<Bundle, &'static str> {
    let meta = path.symlink_metadata().map_err(|_| CORRUPT)?;
    let limit = RESOURCE.len() + MAX_MANIFEST + MAX_PAYLOAD + TRAILER;
    if !meta.is_file() || meta.len() > limit as u64 {
        return Err(CORRUPT);
    }
    read_package(path, cancelled, true)
}

fn read_package(
    path: &Path,
    cancelled: &impl Fn() -> bool,
    resource: bool,
) -> Result<Bundle, &'static str> {
    let mut file = File::open(path).map_err(|_| CORRUPT)?;
    if resource {
        let mut magic = [0; RESOURCE.len()];
        file.read_exact(&mut magic).map_err(|_| CORRUPT)?;
        if &magic != RESOURCE {
            return Err(CORRUPT);
        }
    }
    let end = file
        .seek(SeekFrom::End(-(TRAILER as i64)))
        .map_err(|_| CORRUPT)?;
    let mut trailer = [0; TRAILER];
    file.read_exact(&mut trailer).map_err(|_| CORRUPT)?;
    if &trailer[..16] != MAGIC {
        return Err(CORRUPT);
    }
    let len = |i: usize| u64::from_le_bytes(trailer[i..i + 8].try_into().unwrap());
    let (prefix, json, media) = (len(16), len(24), len(32));
    if prefix == 0
        || (resource && prefix != RESOURCE.len() as u64)
        || json == 0
        || json > MAX_MANIFEST as u64
        || media > MAX_PAYLOAD as u64
        || prefix.checked_add(json).and_then(|v| v.checked_add(media)) != Some(end)
    {
        return Err(CORRUPT);
    }
    let hash = copy_hash(&mut file, end + HEADER as u64, cancelled)?;
    if hash.finalize().as_slice() != &trailer[HEADER..] {
        return Err(CORRUPT);
    }
    file.seek(SeekFrom::Start(prefix)).map_err(|_| CORRUPT)?;
    let mut data = vec![0; json as usize];
    file.read_exact(&mut data).map_err(|_| CORRUPT)?;
    let manifest = read(&data).map_err(|err| match err.code {
        "upgrade" => "内嵌清单版本不兼容，请重新导出。",
        _ => CORRUPT,
    })?;
    compatible(&manifest)?;
    if manifest.validate().map_err(|_| CORRUPT)? != media {
        return Err(CORRUPT);
    }
    let mut payload = vec![0; media as usize];
    for chunk in payload.chunks_mut(CHUNK) {
        if cancelled() {
            return Err(CANCELLED);
        }
        file.read_exact(chunk).map_err(|_| CORRUPT)?;
    }
    manifest.verify(&payload).map_err(|_| CORRUPT)?;
    Ok(Bundle { manifest, payload })
}

#[cfg(test)]
mod tests;
