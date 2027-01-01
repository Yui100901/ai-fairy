//! Linux login entries for the house and full recipients. The auto-launch
//! backend hardcodes ~/.config, which may belong to a different XDG profile.
use gtk::glib::{KeyFile, KeyFileFlags};
use std::{
    fs,
    io::{self, Read, Write},
    os::unix::fs::OpenOptionsExt,
    path::{Path, PathBuf},
};
use tauri::{AppHandle, Manager};

const ENTRY_LIMIT: u64 = 64 * 1024;
const GROUP: &str = "Desktop Entry";

pub(crate) struct Entry {
    file: PathBuf,
    name: String,
    exec: String,
}

pub(super) fn house(app: &AppHandle) -> Option<Entry> {
    let path = app
        .env()
        .appimage
        .map(PathBuf::from)
        .or_else(|| std::env::current_exe().ok())?;
    Entry::new(
        app.path().config_dir().ok()?,
        &app.package_info().name,
        &path,
        "--autostart",
    )
}

impl Entry {
    pub(crate) fn new(config: PathBuf, name: &str, path: &Path, arg: &'static str) -> Option<Self> {
        if !config.is_absolute() || !path.is_absolute() || name.is_empty() || name.contains('/') {
            return None;
        }
        // Exec quoting is decoded after the key file's own string escapes.
        let path = path.to_str()?;
        // GIO checks argv[0] before expanding %% to %. Put this path in
        // argv[2] in that case. env runs it directly, without a shell.
        let mut exec = if path.contains('%') {
            String::from("/usr/bin/env -- \"")
        } else {
            String::from("\"")
        };
        for c in path.chars() {
            match c {
                '"' | '`' | '$' | '\\' => exec.push('\\'),
                '%' => exec.push('%'),
                _ if c.is_control() => return None,
                _ => (),
            }
            exec.push(c);
        }
        exec.push_str("\" ");
        exec.push_str(arg);
        Some(Self {
            file: config.join("autostart").join(format!("{name}.desktop")),
            name: name.to_owned(),
            exec,
        })
    }

    // Accept existing entries produced by auto-launch as well. Never replace
    // an unrelated file or follow a symlink on behalf of the settings page.
    fn existing(&self) -> io::Result<Option<KeyFile>> {
        let file = match fs::OpenOptions::new()
            .read(true)
            .custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK)
            .open(&self.file)
        {
            Err(e) if e.kind() == io::ErrorKind::NotFound => return Ok(None),
            other => other?,
        };
        let meta = file.metadata()?;
        if !meta.is_file() || meta.len() > ENTRY_LIMIT {
            return Err(io::ErrorKind::InvalidData.into());
        }
        let mut data = String::new();
        file.take(ENTRY_LIMIT + 1).read_to_string(&mut data)?;
        if data.len() as u64 > ENTRY_LIMIT || data.contains('\0') {
            return Err(io::ErrorKind::InvalidData.into());
        }
        let entry = KeyFile::new();
        entry
            .load_from_data(&data, KeyFileFlags::NONE)
            .map_err(io::Error::other)?;
        if entry.string(GROUP, "Name").as_deref() != Ok(self.name.as_str())
            || entry.string(GROUP, "Comment").as_deref() != Ok(self.comment().as_str())
        {
            return Err(io::ErrorKind::AlreadyExists.into());
        }
        Ok(Some(entry))
    }

    fn comment(&self) -> String {
        format!("{} startup script", self.name)
    }

    // A desktop session may disable an entry without removing the file.
    pub(crate) fn is_registered(&self) -> io::Result<bool> {
        Ok(self.existing()?.is_some())
    }

    pub(crate) fn is_enabled(&self) -> io::Result<bool> {
        Ok(self.existing()?.is_some_and(|item| {
            !item.boolean(GROUP, "Hidden").unwrap_or(false)
                && item
                    .boolean(GROUP, "X-GNOME-Autostart-enabled")
                    .unwrap_or(true)
        }))
    }

    pub(crate) fn enable(&self) -> io::Result<()> {
        let exists = self.is_registered()?;
        let entry = KeyFile::new();
        entry.set_string(GROUP, "Type", "Application");
        entry.set_string(GROUP, "Name", &self.name);
        entry.set_string(GROUP, "Comment", &self.comment());
        entry.set_string(GROUP, "Exec", &self.exec);
        entry.set_boolean(GROUP, "Terminal", false);
        entry.set_boolean(GROUP, "StartupNotify", false);
        let dir = self.file.parent().expect("entry under autostart");
        fs::create_dir_all(dir)?;
        let mut temp = tempfile::NamedTempFile::new_in(dir)?;
        temp.write_all(entry.to_data().as_bytes())?;
        if exists {
            temp.persist(&self.file)?;
        } else {
            temp.persist_noclobber(&self.file)?;
        }
        Ok(())
    }

    pub(crate) fn disable(&self) -> io::Result<()> {
        if self.is_registered()? {
            fs::remove_file(&self.file)?;
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests;
