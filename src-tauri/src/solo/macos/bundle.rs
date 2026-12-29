use super::{
    identity::{Identity, ENTRY, PET},
    signature,
};
use crate::solo::{
    archive,
    content::Bundle,
    platform::{Output, Signature},
};
use std::{fs, os::unix::fs::PermissionsExt, path::Path};

const INCOMPLETE: &str = "单宠应用结构不完整或公开资源已改变，请重新获取完整的 .app。";
const MACOS: &str = "Contents/MacOS";
const SIGNATURE: &str = "_CodeSignature/CodeResources";

fn regular(path: &Path) -> Result<fs::Metadata, &'static str> {
    path.symlink_metadata()
        .ok()
        .filter(|m| m.is_file() && m.len() <= 512 * 1024 * 1024)
        .ok_or(INCOMPLETE)
}

fn read(
    app: &Path,
    cancelled: &impl Fn() -> bool,
    check_ticket: bool,
) -> Result<(Bundle, Output), &'static str> {
    if !app.is_absolute()
        || !app.symlink_metadata().is_ok_and(|m| m.is_dir())
        || !app
            .extension()
            .and_then(|s| s.to_str())
            .is_some_and(|e| e.eq_ignore_ascii_case("app"))
    {
        return Err(INCOMPLETE);
    }
    for folder in [
        "Contents",
        MACOS,
        "Contents/Resources",
        "Contents/_CodeSignature",
    ] {
        if !app
            .join(folder)
            .symlink_metadata()
            .is_ok_and(|m| m.is_dir())
        {
            return Err(INCOMPLETE);
        }
    }
    let contents = app.join("Contents");
    let entry = app.join(MACOS).join(ENTRY);
    let executable = regular(&entry)?;
    if executable.permissions().mode() & 0o111 == 0 {
        return Err("缺少独立程序的执行权限，请重新获取完整的 .app。");
    }
    let file = fs::File::open(entry).map_err(|_| INCOMPLETE)?;
    super::macho::check(std::io::BufReader::new(file))?;
    let payload = contents.join(PET);
    let mut bytes =
        executable.len() + regular(&contents.join(SIGNATURE))?.len() + regular(&payload)?.len();
    let bundle = archive::open_resource(&payload, cancelled)?;
    let identity = Identity::build(&bundle)?;
    for (relative, expected) in identity.files {
        let path = contents.join(relative);
        let size = regular(&path)?.len();
        if size != expected.len() as u64 || fs::read(&path).map_err(|_| INCOMPLETE)? != expected {
            return Err(INCOMPLETE);
        }
        bytes += size;
    }
    if cancelled() {
        return Err(archive::CANCELLED);
    }
    let signature = signature::verify(app, &identity.id, check_ticket)?;
    let output = Output {
        name: app
            .file_name()
            .ok_or(INCOMPLETE)?
            .to_string_lossy()
            .into_owned(),
        bytes,
        signed: !matches!(signature, Signature::AdHoc),
        signature: Some(signature),
        receipt: bundle
            .manifest
            .verify(&bundle.payload)
            .map_err(|_| INCOMPLETE)?,
    };
    Ok((bundle, output))
}

pub fn open(exe: &Path) -> Result<Bundle, &'static str> {
    let app = exe.ancestors().nth(3).ok_or(INCOMPLETE)?;
    if exe != app.join(MACOS).join(ENTRY) {
        return Err(INCOMPLETE);
    }
    read(app, &|| false, false).map(|(bundle, _)| bundle)
}

/// Explicit developer inspection only. Neither exporting nor starting a pet
/// requests ticket validation or calls the Xcode tools.
pub fn inspect(app: &Path, check_ticket: bool) -> Result<Output, &'static str> {
    read(app, &|| false, check_ticket).map(|(_, output)| output)
}

#[cfg(feature = "embed-solo")]
mod writer {
    use super::*;
    use crate::solo::{
        archive::{Template, CANCELLED},
        macos::macho,
        platform, BUILD,
    };
    use rustix::fs::{renameat_with, RenameFlags, CWD};
    use std::io::Write;

    const IO: &str = "无法写入目标文件夹。请检查磁盘空间、权限及文件系统是否支持安全移动应用。";
    const EXISTS: &str = "同名应用或文件已存在，请更改程序名或输出文件夹。";

    pub fn bundled() -> Result<Template, &'static str> {
        let template = Template {
            bytes: include_bytes!("../../../gen/solo-template/macos-arm64.bin"),
            sha256: env!("FAIRY_SOLO_SHA256"),
            system: "macos",
            arch: "arm64",
            build: BUILD,
        };
        macho::check(std::io::Cursor::new(template.bytes))?;
        Ok(template)
    }

    fn write(
        path: &Path,
        data: &[u8],
        mode: u32,
        cancelled: &impl Fn() -> bool,
    ) -> Result<(), &'static str> {
        let mut file = fs::File::create_new(path).map_err(|_| IO)?;
        for chunk in data.chunks(64 * 1024) {
            if cancelled() {
                return Err(CANCELLED);
            }
            file.write_all(chunk).map_err(|_| IO)?;
        }
        file.set_permissions(fs::Permissions::from_mode(mode))
            .and_then(|_| file.sync_all())
            .map_err(|_| IO)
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
        macho::check(std::io::Cursor::new(template.bytes))?;
        let name = platform::filename(&bundle.manifest.program)?;
        if !dir.is_absolute() || !dir.is_dir() {
            return Err(IO);
        }
        let dest = dir.join(&name);
        match dest.symlink_metadata() {
            Ok(_) => return Err(EXISTS),
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
            Err(_) => return Err(IO),
        }
        let identity = Identity::build(bundle)?;
        progress("writing");
        let stage = tempfile::Builder::new()
            .prefix(".fairy-solo-")
            .tempdir_in(dir)
            .map_err(|_| IO)?;
        let app = stage.path().join(&name);
        let contents = app.join("Contents");
        fs::create_dir_all(app.join(MACOS)).map_err(|_| IO)?;
        fs::create_dir(contents.join("Resources")).map_err(|_| IO)?;
        write(
            &app.join(MACOS).join(ENTRY),
            template.bytes,
            0o755,
            cancelled,
        )?;
        let resource = contents.join(PET);
        archive::save_resource(&resource, bundle, cancelled)?;
        fs::set_permissions(resource, fs::Permissions::from_mode(0o444)).map_err(|_| IO)?;
        for (relative, data) in identity.files {
            write(&contents.join(relative), &data, 0o444, cancelled)?;
        }
        if cancelled() {
            return Err(CANCELLED);
        }
        signature::sign(&app, &identity.id)?;
        progress("checking");
        let (actual, output) = read(&app, cancelled, false)?;
        if !matches!(output.signature, Some(Signature::AdHoc))
            || actual.manifest != bundle.manifest
            || actual.payload != bundle.payload
        {
            return Err(INCOMPLETE);
        }
        if cancelled() {
            return Err(CANCELLED);
        }
        // Move a complete signed directory in a single no-replace operation.
        // If the volume lacks this guarantee, leave any existing item intact.
        renameat_with(CWD, &app, CWD, &dest, RenameFlags::NOREPLACE).map_err(|error| {
            if error == rustix::io::Errno::EXIST {
                EXISTS
            } else {
                IO
            }
        })?;
        Ok(output)
    }
}
#[cfg(feature = "embed-solo")]
pub use writer::{bundled, export};
