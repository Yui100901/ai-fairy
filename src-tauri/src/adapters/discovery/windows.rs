//! Windows desktop layouts are observations, not a stable installation API.
//! All metadata access is bounded to known locations and one directory level.
use super::{absolute, name, same_windows_path, Runtime, Source};
use std::{
    cmp::Reverse,
    fs,
    io::{Read, Seek, SeekFrom},
    path::{Path, PathBuf},
};

#[cfg(windows)]
pub(in crate::adapters) fn local(path: &Path) -> bool {
    local_disk_tree(path, 0)
}

#[cfg(windows)]
fn local_disk_tree(path: &Path, depth: u8) -> bool {
    use std::{
        os::windows::fs::MetadataExt,
        path::{Component, Prefix},
    };
    use windows_sys::Win32::Storage::FileSystem::{GetDriveTypeW, FILE_ATTRIBUTE_REPARSE_POINT};

    if !absolute(path) {
        return false;
    }
    let Some(Component::Prefix(prefix)) = path.components().next() else {
        return false;
    };
    let (Prefix::Disk(drive) | Prefix::VerbatimDisk(drive)) = prefix.kind() else {
        return false; // UNC and device paths
    };
    let root = [u16::from(drive), 58, 92, 0];
    // SAFETY: root is a null-terminated drive root. Allow removable, fixed
    // and RAM disks only, never remote drive mappings.
    if !matches!(unsafe { GetDriveTypeW(root.as_ptr()) }, 2 | 3 | 6) {
        return false;
    }
    // Redirected profile directories can be local junctions. Check their
    // destination before descending, but never run a linked file or alias.
    for ancestor in path.ancestors().collect::<Vec<_>>().into_iter().rev() {
        let Ok(m) = ancestor.symlink_metadata() else {
            return false;
        };
        if m.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT != 0
            && (ancestor == path
                || depth >= 3
                || !ancestor
                    .read_link()
                    .is_ok_and(|target| local_disk_tree(&target, depth + 1)))
        {
            return false;
        }
    }
    true
}

#[cfg(not(windows))]
pub(in crate::adapters) fn local(path: &Path) -> bool {
    absolute(path) && path.ancestors().all(|p| !p.is_symlink())
}

pub(in crate::adapters) fn cli(runtime: Runtime, path: &Path) -> bool {
    let expected = format!("{}.exe", name(runtime));
    if !path
        .file_name()
        .is_some_and(|s| s.eq_ignore_ascii_case(&expected))
        || !local(path)
        || !path.is_file()
    {
        return false;
    }
    let Some(parent) = path.parent() else {
        return false;
    };
    // The desktop executable is also named Codex.exe on some releases.
    // Never run it just to find out whether it understands --version.
    if parent.join("resources/app.asar").is_file()
        || parent.join("resources/app/package.json").is_file()
    {
        return false;
    }
    subsystem(path, 3).unwrap_or(false)
}

// Read only fixed header fields, never load the image. The Windows subsystem
// is at offset 68 in both PE32 and PE32+ optional headers (Microsoft PE/COFF).
pub(in crate::adapters) fn subsystem(path: &Path, expected: u16) -> std::io::Result<bool> {
    let mut file = fs::File::open(path)?;
    let mut dos = [0; 64];
    file.read_exact(&mut dos)?;
    let offset = u32::from_le_bytes(dos[60..64].try_into().unwrap());
    if &dos[..2] != b"MZ" || !(64..=1_048_576).contains(&offset) {
        return Ok(false);
    }
    file.seek(SeekFrom::Start(u64::from(offset)))?;
    let mut pe = [0; 24 + 70];
    file.read_exact(&mut pe)?;
    Ok(&pe[..4] == b"PE\0\0"
        && u16::from_le_bytes([pe[20], pe[21]]) >= 70
        && matches!(u16::from_le_bytes([pe[24], pe[25]]), 0x10b | 0x20b)
        && u16::from_le_bytes([pe[92], pe[93]]) == expected)
}

pub(super) struct Candidates {
    runtime: Runtime,
    found: Vec<(PathBuf, Source)>,
}

impl Candidates {
    pub(super) fn new(runtime: Runtime) -> Self {
        Self {
            runtime,
            found: Vec::new(),
        }
    }

    fn add(&mut self, dir: &Path, source: Source) {
        let path = dir.join(format!("{}.exe", name(self.runtime)));
        // Leave room for relocated installations and at least one PATH
        // entry even if several stale desktop updates remain on disk.
        let limit = match source {
            Source::Desktop => 4,
            Source::Local => 7,
            Source::Path | Source::Manual => 8,
        };
        if self.found.len() < limit
            && !self.found.iter().any(|(p, _)| same_windows_path(p, &path))
            && cli(self.runtime, &path)
        {
            self.found.push((path, source));
        }
    }

    fn desktop(&mut self, dir: &Path) {
        for layout in ["app/resources", "resources"] {
            self.add(&dir.join(layout), Source::Desktop);
        }
    }

    pub(super) fn codex(
        &mut self,
        packages: Vec<PathBuf>,
        local_data: Option<&Path>,
        program_files: Option<&Path>,
    ) {
        for root in packages {
            self.desktop(&root);
        }
        let programs = local_data.map(|d| d.join("Programs"));
        for root in [programs.as_deref(), program_files].into_iter().flatten() {
            for folder in ["OpenAI/Codex", "Codex", "OpenAI/ChatGPT", "ChatGPT"] {
                let dir = root.join(folder);
                self.desktop(&dir);
                for updated in versions(&dir, true) {
                    self.desktop(&updated);
                }
            }
        }
        if let Some(data) = local_data {
            let bin = data.join("OpenAI/Codex/bin");
            for child in versions(&bin, false) {
                self.add(&child, Source::Local);
            }
            self.add(&bin, Source::Local);
            self.add(&data.join("Programs/OpenAI/Codex/bin"), Source::Local);
        }
    }

    pub(super) fn npm(&mut self, prefix: &Path) {
        let (arch, triple) = match std::env::consts::ARCH {
            "x86_64" => ("x64", "x86_64-pc-windows-msvc"),
            "aarch64" => ("arm64", "aarch64-pc-windows-msvc"),
            _ => return,
        };
        let scope = prefix.join("node_modules/@openai");
        let package = format!("codex-win32-{arch}");
        for root in [
            scope.join("codex/node_modules/@openai").join(&package),
            scope.join(&package),
            scope.join("codex"),
        ] {
            self.add(
                &root.join("vendor").join(triple).join("codex"),
                Source::Local,
            );
        }
    }

    pub(super) fn with_path(
        mut self,
        dirs: impl Iterator<Item = PathBuf>,
    ) -> Vec<(PathBuf, Source)> {
        for dir in dirs {
            self.add(&dir, Source::Path);
        }
        self.found
    }
}

// Standard desktop updates use app-<version>. Relocated installations use
// either a version or an opaque build hash. Sort hashes by modification time.
fn versions(root: &Path, desktop: bool) -> Vec<PathBuf> {
    if !local(root) {
        return Vec::new();
    }
    let Ok(entries) = fs::read_dir(root) else {
        return Vec::new();
    };
    let mut out = Vec::new();
    for entry in entries.take(64).flatten() {
        let path = entry.path();
        let Some(raw) = path.file_name().and_then(|s| s.to_str()) else {
            continue;
        };
        let label = if desktop {
            let Some(version) = raw.strip_prefix("app-") else {
                continue;
            };
            version
        } else {
            raw.strip_prefix('v').unwrap_or(raw)
        };
        let hash = !desktop
            && (8..=64).contains(&label.len())
            && label.bytes().all(|b| b.is_ascii_hexdigit());
        let version: Option<Vec<u32>> = label
            .split('-')
            .next()
            .unwrap_or_default()
            .split('.')
            .map(|part| part.parse::<u32>().ok())
            .collect();
        if (!hash && version.is_none()) || !local(&path) || !path.is_dir() {
            continue;
        }
        let changed = entry.metadata().and_then(|m| m.modified()).ok();
        out.push((if hash { None } else { version }, changed, path));
    }
    out.sort_by_key(|(version, modified, _)| Reverse((version.clone(), *modified)));
    out.into_iter().take(4).map(|(_, _, path)| path).collect()
}
