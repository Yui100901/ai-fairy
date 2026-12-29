//! Claude Code pushes an optional statusLine packet to this executable's stdin.
//! This process never opens Claude's settings, credentials or transcripts.
use super::{Fault, QuotaItem};
use serde::{Deserialize, Serialize};
use std::{
    env, fs,
    io::{self, IsTerminal, Read, Write},
    path::{Path, PathBuf},
    time::{SystemTime, UNIX_EPOCH},
};

const MAX_INPUT: u64 = 64 * 1024;
const MAX_CACHE: u64 = 1024;
const LIFETIME_MS: u64 = 5 * 60 * 1000;
const WINDOWS: [(&str, &str, &str); 3] = [
    ("five_hour", "5h", "5 小时"),
    ("seven_day", "7d", "7 天"),
    ("spend_limit", "spend", "支出上限"),
];

#[derive(Deserialize)]
struct StatusLine {
    rate_limits: Option<serde_json::Value>,
}

// This separate disk format cannot contain arbitrary strings from stdin.
// Each status update replaces all windows, including any that disappeared.
#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Snapshot {
    observed_at: u64,
    windows: [Option<Window>; 3],
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Window {
    remaining: f64,
    reset_at: Option<u64>,
}

fn bounded(input: impl Read, limit: u64) -> Result<Vec<u8>, Fault> {
    let mut bytes = Vec::new();
    input
        .take(limit + 1)
        .read_to_end(&mut bytes)
        .map_err(|_| Fault::Failed)?;
    if bytes.len() as u64 > limit {
        return Err(Fault::Invalid);
    }
    Ok(bytes)
}

fn parse(input: impl Read, now: u64) -> Result<Snapshot, Fault> {
    let packet: StatusLine =
        serde_json::from_slice(&bounded(input, MAX_INPUT)?).map_err(|_| Fault::Invalid)?;
    let limits = packet.rate_limits.ok_or(Fault::Missing)?;
    let windows = WINDOWS.map(|(key, _, _)| {
        let data = &limits[key];
        let used = data["used_percentage"].as_f64()?;
        // A gateway may explicitly report spend above its cap.
        if used < 0.0 || (used > 100.0 && key != "spend_limit") {
            return None;
        }
        let reset_at = match &data["resets_at"] {
            serde_json::Value::Null => None,
            value => {
                let seconds = value.as_u64().filter(|s| *s <= 253_402_300_799)?;
                let ms = seconds * 1000;
                if ms <= now {
                    return None;
                }
                Some(ms)
            }
        };
        Some(Window {
            remaining: (100.0 - used).max(0.0),
            reset_at,
        })
    });
    if windows.iter().all(Option::is_none) {
        return Err(Fault::Missing);
    }
    Ok(Snapshot {
        observed_at: now,
        windows,
    })
}

fn clock() -> Result<u64, Fault> {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .map_err(|_| Fault::Failed)
}

fn home() -> Result<PathBuf, Fault> {
    env::home_dir()
        .filter(|path| path.is_absolute())
        .ok_or(Fault::Missing)
}

fn io_fault(error: io::Error) -> Fault {
    match error.kind() {
        io::ErrorKind::NotFound => Fault::Missing,
        io::ErrorKind::PermissionDenied => Fault::Restricted,
        _ => Fault::Failed,
    }
}

fn private_metadata(path: &Path) -> Result<fs::Metadata, Fault> {
    let meta = path.symlink_metadata().map_err(io_fault)?;
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        use windows_sys::Win32::Storage::FileSystem::FILE_ATTRIBUTE_REPARSE_POINT;
        if meta.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT != 0 {
            return Err(Fault::Restricted);
        }
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        if meta.mode() & 0o077 != 0 {
            return Err(Fault::Restricted);
        }
    }
    if meta.is_symlink() {
        return Err(Fault::Restricted);
    }
    Ok(meta)
}

fn cache_path(home: &Path, create: bool) -> Result<PathBuf, Fault> {
    let directory = home.join(".ai-fairy");
    if create {
        let builder = fs::DirBuilder::new();
        #[cfg(unix)]
        let builder = {
            use std::os::unix::fs::DirBuilderExt;
            let mut private = builder;
            private.mode(0o700);
            private
        };
        if let Err(error) = builder.create(&directory) {
            if error.kind() != io::ErrorKind::AlreadyExists {
                return Err(io_fault(error));
            }
        }
    }
    if !private_metadata(&directory)?.is_dir() {
        return Err(Fault::Restricted);
    }
    let path = directory.join("claude-quota-v1.json");
    match private_metadata(&path) {
        Ok(meta) if meta.is_file() => Ok(path),
        Ok(_) => Err(Fault::Restricted),
        Err(Fault::Missing) if create => Ok(path),
        Err(error) => Err(error),
    }
}

fn update(home: &Path, input: impl Read, now: u64) -> Result<String, Fault> {
    let snapshot = parse(input, now).inspect_err(|_| {
        // Missing rate_limits is normal before the first response and after logout.
        if let Ok(path) = cache_path(home, false) {
            let _ = fs::remove_file(path);
        }
    })?;
    let path = cache_path(home, true)?;
    let bytes = serde_json::to_vec(&snapshot).map_err(|_| Fault::Failed)?;
    if bytes.len() as u64 > MAX_CACHE {
        return Err(Fault::Invalid);
    }
    let mut staged =
        tempfile::NamedTempFile::new_in(path.parent().ok_or(Fault::Invalid)?).map_err(io_fault)?;
    staged.write_all(&bytes).map_err(io_fault)?;
    staged
        .persist(path)
        .map_err(|error| io_fault(error.error))?;

    let mut line = String::from("Claude remaining");
    for ((_, short, _), window) in WINDOWS.into_iter().zip(snapshot.windows) {
        if let Some(window) = window {
            line.push_str(&format!(" {short} {:.1}%", window.remaining));
        }
    }
    Ok(line)
}

pub(crate) fn run_if_requested() {
    let mut args = env::args_os().skip(1);
    if args.next().as_deref() != Some(std::ffi::OsStr::new("--claude-quota-statusline")) {
        return;
    }
    if args.next().is_some() || io::stdin().is_terminal() {
        std::process::exit(2);
    }
    if let (Ok(home), Ok(now)) = (home(), clock()) {
        if let Ok(line) = update(&home, io::stdin().lock(), now) {
            let _ = writeln!(io::stdout().lock(), "{line}");
        }
    }
    std::process::exit(0);
}

fn load(home: &Path, now: u64) -> Result<(u64, Vec<QuotaItem>), Fault> {
    let file = fs::File::open(cache_path(home, false)?).map_err(io_fault)?;
    let snapshot: Snapshot =
        serde_json::from_slice(&bounded(file, MAX_CACHE)?).map_err(|_| Fault::Invalid)?;
    if now
        .checked_sub(snapshot.observed_at)
        .is_none_or(|age| age >= LIFETIME_MS)
    {
        return Err(Fault::Stale);
    }
    let mut rows = Vec::new();
    for ((_, short, label), window) in WINDOWS.into_iter().zip(snapshot.windows) {
        let Some(window) = window else { continue };
        if !(0.0..=100.0).contains(&window.remaining)
            || window.reset_at.is_some_and(|ms| ms > 253_402_300_799_999)
        {
            return Err(Fault::Invalid);
        }
        if window.reset_at.is_some_and(|ms| ms <= now) {
            continue;
        }
        rows.push(QuotaItem {
            id: format!("claude/{short}"),
            group: "Claude Code".to_owned(),
            window: label.to_owned(),
            unit: "percent",
            currency: None,
            remaining: Some(window.remaining),
            reset_at: window.reset_at,
        });
    }
    if rows.is_empty() {
        return Err(Fault::Stale);
    }
    Ok((snapshot.observed_at, rows))
}

pub(super) fn read() -> Result<(u64, Vec<QuotaItem>), Fault> {
    load(&home()?, clock()?)
}

pub(super) fn available() -> bool {
    read().is_ok()
}

#[cfg(test)]
mod tests;
