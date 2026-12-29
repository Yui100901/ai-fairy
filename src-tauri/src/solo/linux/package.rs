use super::{
    squashfs::{self, Entry},
    CANCELLED, INVALID, IO, PACK,
};
use crate::solo::{
    archive::{self, Template},
    content::Bundle,
    platform::{self, Output},
    Manifest, BUILD,
};
use std::{fs::Permissions, io::Cursor, os::unix::fs::PermissionsExt, path::Path};

const EXISTS: &str = "同名文件已存在，请更改程序名或输出文件夹。";
const ICON: &str = "请选择 16 至 256 像素的正方形 PNG 图标。";

struct Parts<'a> {
    runtime: &'a [u8],
    license: &'a [u8],
    dependencies: &'a [u8],
    host: &'a [u8],
}

fn elf(bytes: &[u8], runtime: bool) -> bool {
    if bytes.len() < 64 || &bytes[..7] != b"\x7fELF\x02\x01\x01" {
        return false;
    }
    let word = |i: usize| u16::from_le_bytes(bytes[i..i + 2].try_into().unwrap());
    let quad = |i: usize| u64::from_le_bytes(bytes[i..i + 8].try_into().unwrap());
    matches!(word(16), 2 | 3)
        && word(18) == 62
        && quad(24) != 0
        && (&bytes[8..11] == b"AI\x02") == runtime
        && (!runtime
            || quad(40).checked_add(u64::from(word(58)) * u64::from(word(60)))
                == Some(bytes.len() as u64))
}

fn parts(bytes: &[u8]) -> Result<Parts<'_>, &'static str> {
    let (header, body) = bytes.split_at_checked(28).ok_or(INVALID)?;
    if &header[..16] != b"FAIRY-LNX-X64-01" {
        return Err(INVALID);
    }
    let size = |i: usize| u32::from_le_bytes(header[i..i + 4].try_into().unwrap()) as usize;
    let (runtime, body) = body.split_at_checked(size(16)).ok_or(INVALID)?;
    let (license, body) = body.split_at_checked(size(20)).ok_or(INVALID)?;
    let (dependencies, host) = body.split_at_checked(size(24)).ok_or(INVALID)?;
    if !elf(runtime, true) || !elf(host, false) || license.is_empty() || dependencies.is_empty() {
        return Err(INVALID);
    }
    Ok(Parts {
        runtime,
        license,
        dependencies,
        host,
    })
}

pub fn bundled() -> Result<Template, &'static str> {
    let bytes = include_bytes!("../../../gen/solo-template/linux-x64.bin");
    parts(bytes)?;
    Ok(Template {
        bytes,
        sha256: env!("FAIRY_SOLO_SHA256"),
        build: BUILD,
        system: "linux",
        arch: "x64",
    })
}

fn icon(bundle: &Bundle) -> Result<Vec<u8>, &'static str> {
    let bytes: &[u8] = match &bundle.manifest.icon {
        Some(name) => bundle.file(name).ok_or(ICON)?,
        None => include_bytes!("../../../gen/icons/icon.png"),
    };
    let (width, height) =
        image::ImageReader::with_format(Cursor::new(bytes), image::ImageFormat::Png)
            .into_dimensions()
            .map_err(|_| ICON)?;
    if !(16..=256).contains(&width) || height != width {
        return Err(ICON);
    }
    let decoded =
        image::load_from_memory_with_format(bytes, image::ImageFormat::Png).map_err(|_| ICON)?;
    let mut clean = Cursor::new(Vec::new());
    decoded
        .write_to(&mut clean, image::ImageFormat::Png)
        .map_err(|_| ICON)?;
    Ok(clean.into_inner())
}

// Name and edition have already passed Manifest::verify. In particular,
// neither permits control characters or backslashes. Exec is always fixed.
fn desktop(manifest: &Manifest) -> String {
    format!(
        "[Desktop Entry]\nType=Application\nName={}\nExec=fairy-solo\nIcon=fairy-solo\n\
         Terminal=false\nCategories=Utility;\nX-AppImage-Version={}\nX-AppImage-Architecture=x86_64\n",
        manifest.program, manifest.edition
    )
}

pub fn export(
    template: &Template,
    dir: &Path,
    bundle: &Bundle,
    cancelled: &impl Fn() -> bool,
    progress: &impl Fn(&'static str),
) -> Result<Output, &'static str> {
    if cancelled() {
        return Err(CANCELLED);
    }
    template.check(&bundle.manifest)?;
    let parts = parts(template.bytes)?;
    let receipt = bundle
        .manifest
        .verify(&bundle.payload)
        .map_err(|_| INVALID)?;
    let name = platform::filename(&bundle.manifest.program)?;
    if !dir.is_absolute() || !dir.is_dir() {
        return Err(IO);
    }
    let destination = dir.join(&name);
    if destination.try_exists().map_err(|_| IO)? {
        return Err(EXISTS);
    }
    let icon = icon(bundle)?;
    let desktop = desktop(&bundle.manifest);
    let credits = bundle.manifest.credits.join("\n") + "\n";
    let launcher = include_str!("../../../solo/linux/AppRun").replace("\r\n", "\n");
    progress("writing");
    let staging = tempfile::Builder::new()
        .prefix(".fairy-export-")
        .tempdir_in(dir)
        .map_err(|_| IO)?;
    let content = staging.path().join("content.pack");
    archive::save_resource(&content, bundle, cancelled)?;
    let mut image = tempfile::NamedTempFile::new_in(staging.path()).map_err(|_| IO)?;
    let entries = [
        Entry::bytes("AppRun", 0o755, launcher.as_bytes()),
        Entry::bytes(".DirIcon", 0o644, &icon),
        Entry::bytes("fairy-solo.png", 0o644, &icon),
        Entry::bytes("fairy-solo.desktop", 0o644, desktop.as_bytes()),
        Entry::bytes("usr/bin/fairy-solo", 0o755, parts.host),
        Entry::bytes(
            "usr/share/fairy-solo/credits.txt",
            0o644,
            credits.as_bytes(),
        ),
        Entry::bytes(
            "usr/share/fairy-solo/dependencies.txt",
            0o644,
            parts.dependencies,
        ),
        Entry::bytes("usr/share/fairy-solo/runtime-LICENSE", 0o644, parts.license),
        Entry::resource(PACK, &content),
    ];
    squashfs::write(image.as_file_mut(), parts.runtime, &entries, cancelled)?;
    progress("checking");
    squashfs::verify(image.as_file_mut(), parts.runtime, &entries, cancelled)?;
    image
        .as_file()
        .set_permissions(Permissions::from_mode(0o755))
        .map_err(|_| IO)?;
    let metadata = image.as_file().metadata().map_err(|_| IO)?;
    if metadata.permissions().mode() & 0o777 != 0o755 {
        return Err("输出目录不支持必要的执行权限，请更换 Linux 文件系统上的目录。");
    }
    if cancelled() {
        return Err(CANCELLED);
    }
    image
        .persist_noclobber(destination)
        .map_err(|e| match e.error.kind() {
            std::io::ErrorKind::AlreadyExists => EXISTS,
            _ => IO,
        })?;
    Ok(Output {
        name,
        bytes: metadata.len(),
        signed: false,
        signature: None,
        receipt,
    })
}

#[cfg(test)]
mod tests;
