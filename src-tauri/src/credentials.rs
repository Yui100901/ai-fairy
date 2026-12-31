//! Small OS credential adapter shared by isolated application domains.
//! Keep the original TTS service name for backwards compatibility.
/// A recipient slot includes the verified release digest even if two
/// independent programs have copied the same system credential handle.
#[derive(Default)]
pub(crate) struct Partition(Option<String>, Option<std::path::PathBuf>);
impl Partition {
    #[cfg(any(feature = "solo-host", test))]
    pub(crate) fn new(
        scope: &ai_fairy::solo::scope::Scope,
        domain: ai_fairy::solo::scope::Domain,
    ) -> Self {
        Self(Some(scope.credential(domain)), None)
    }
    #[cfg(any(feature = "solo-host", test))]
    pub(crate) fn tracked(
        scope: &ai_fairy::solo::scope::Scope,
        domain: ai_fairy::solo::scope::Domain,
        dir: &std::path::Path,
    ) -> Self {
        Self(Some(scope.credential(domain)), Some(dir.to_owned()))
    }

    // An empty marker names only the opaque per-service account. Keep it
    // across interrupted profile rotation, never write a secret or endpoint.
    pub(crate) fn store(&self, domain: &str, id: &str, value: &str) -> bool {
        let marker = self.1.as_ref().map(|dir| dir.join(format!("key-{id}")));
        if let Some(path) = &marker {
            if std::fs::File::create_new(path)
                .and_then(|file| file.sync_all())
                .is_err()
            {
                return false;
            }
        }
        if put(domain, id, value) {
            return true;
        }
        if let Some(path) = marker {
            let _ = std::fs::remove_file(path);
        }
        false
    }
    pub(crate) fn retire(&self, domain: &str, id: &str) {
        let Some(dir) = &self.1 else {
            return remove(domain, id);
        };
        if platform::delete(domain, id) {
            let _ = std::fs::remove_file(dir.join(format!("key-{id}")));
        }
    }
    pub(crate) fn account(&self, name: &str) -> String {
        self.0
            .as_deref()
            .map_or_else(|| name.to_owned(), |prefix| format!("{prefix}-{name}"))
    }
}
#[cfg(any(feature = "solo-host", test))]
pub(crate) use platform::delete;
pub(crate) use platform::{put, read, remove};
fn name(domain: &str) -> &'static str {
    match domain {
        "tts" => "AI Fairy TTS",
        "chat" => "AI Fairy Chat",
        _ => "AI Fairy Memory",
    }
}

#[cfg(target_os = "windows")]
mod platform {
    use windows_sys::Win32::Security::Credentials::{
        CredDeleteW, CredFree, CredReadW, CredWriteW, CREDENTIALW, CRED_PERSIST_LOCAL_MACHINE,
        CRED_TYPE_GENERIC,
    };
    fn name(domain: &str, id: &str) -> Vec<u16> {
        format!("{}/{id}\0", super::name(domain))
            .encode_utf16()
            .collect()
    }

    pub(crate) fn put(domain: &str, id: &str, value: &str) -> bool {
        let mut target = name(domain, id);
        let credential = CREDENTIALW {
            Type: CRED_TYPE_GENERIC,
            TargetName: target.as_mut_ptr(),
            CredentialBlobSize: value.len() as u32,
            CredentialBlob: value.as_ptr().cast_mut(),
            Persist: CRED_PERSIST_LOCAL_MACHINE,
            ..Default::default()
        };
        // SAFETY: the API reads both bounded buffers synchronously.
        unsafe { CredWriteW(&credential, 0) != 0 }
    }
    pub(crate) fn read(domain: &str, id: &str) -> Option<String> {
        let mut record = std::ptr::null_mut();
        // SAFETY: the lookup target is terminated. Copy the returned blob
        // while its owner is live, then release that allocation exactly once.
        unsafe {
            if CredReadW(name(domain, id).as_ptr(), CRED_TYPE_GENERIC, 0, &mut record) == 0
                || record.is_null()
            {
                return None;
            }
            let count = (*record).CredentialBlobSize as usize;
            let bytes = (*record).CredentialBlob;
            let value = if !bytes.is_null() && (1..=2048).contains(&count) {
                std::str::from_utf8(std::slice::from_raw_parts(bytes, count))
                    .ok()
                    .map(str::to_owned)
            } else {
                None
            };
            CredFree(record.cast());
            value
        }
    }
    pub(crate) fn remove(domain: &str, id: &str) {
        let _ = delete(domain, id);
    }
    pub(crate) fn delete(domain: &str, id: &str) -> bool {
        use windows_sys::Win32::Foundation::ERROR_NOT_FOUND;
        let target = name(domain, id);
        // SAFETY: the terminated target remains alive throughout the call.
        unsafe {
            CredDeleteW(target.as_ptr(), CRED_TYPE_GENERIC, 0) != 0
                || std::io::Error::last_os_error().raw_os_error() == Some(ERROR_NOT_FOUND as i32)
        }
    }
}

#[cfg(target_os = "macos")]
mod platform {
    use security_framework::passwords::{
        delete_generic_password, get_generic_password, set_generic_password,
    };

    pub(crate) fn put(domain: &str, id: &str, value: &str) -> bool {
        set_generic_password(super::name(domain), id, value.as_bytes()).is_ok()
    }
    pub(crate) fn read(domain: &str, id: &str) -> Option<String> {
        String::from_utf8(get_generic_password(super::name(domain), id).ok()?).ok()
    }
    pub(crate) fn remove(domain: &str, id: &str) {
        let _ = delete(domain, id);
    }
    pub(crate) fn delete(domain: &str, id: &str) -> bool {
        match delete_generic_password(super::name(domain), id) {
            Ok(()) => true,
            Err(error) => error.code() == -25300, // errSecItemNotFound
        }
    }
}

#[cfg(not(any(target_os = "windows", target_os = "macos")))]
mod platform {
    use std::{
        io::{Read, Write},
        process::{Command, Stdio},
        time::{Duration, Instant},
    };
    // libsecret's helper talks to the user's Secret Service. A missing helper,
    // locked store or headless session never falls back to a plaintext file.
    fn run(domain: &str, action: &str, id: &str, secret: Option<&str>) -> Option<String> {
        let mut command = Command::new("/usr/bin/secret-tool");
        command.arg(action);
        if secret.is_some() {
            command.arg(format!("--label={}", super::name(domain)));
        }
        command.args(["application", &format!("ai-fairy-{domain}"), "slot", id]);
        bounded(command, secret, Duration::from_secs(5))
    }

    fn bounded(mut command: Command, secret: Option<&str>, limit: Duration) -> Option<String> {
        let mut child = command
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .spawn()
            .ok()?;
        let wrote = match (secret, child.stdin.take()) {
            (Some(value), Some(mut input)) => input.write_all(value.as_bytes()).is_ok(),
            (None, _) => true,
            _ => false,
        };
        let started = Instant::now();
        while wrote && started.elapsed() < limit {
            match child.try_wait() {
                Ok(Some(status)) if status.success() => {
                    let mut output = String::new();
                    child
                        .stdout
                        .take()?
                        .take(2050)
                        .read_to_string(&mut output)
                        .ok()?;
                    return Some(output.trim_end_matches('\n').to_owned());
                }
                Ok(Some(_)) => return None,
                Ok(None) => std::thread::sleep(Duration::from_millis(20)),
                Err(_) => break,
            }
        }
        let _ = child.kill();
        let _ = child.wait();
        None
    }
    #[test]
    fn helper_uses_stdin_and_terminates_on_timeout() {
        // No keyring accesses. Test one successful pipe and one stalled process.
        let output = bounded(
            Command::new("cat"),
            Some("test-value"),
            Duration::from_secs(2),
        );
        assert_eq!(output.as_deref(), Some("test-value"));
        let mut child = Command::new("sleep");
        child.arg("10");
        let start = Instant::now();
        assert!(bounded(child, None, Duration::from_millis(40)).is_none());
        assert!(start.elapsed() < Duration::from_secs(5));
    }

    pub(crate) fn put(domain: &str, id: &str, value: &str) -> bool {
        run(domain, "store", id, Some(value)).is_some()
    }
    pub(crate) fn read(domain: &str, id: &str) -> Option<String> {
        run(domain, "lookup", id, None)
    }
    pub(crate) fn remove(domain: &str, id: &str) {
        let _ = run(domain, "clear", id, None);
    }
    pub(crate) fn delete(domain: &str, id: &str) -> bool {
        if run(domain, "clear", id, None).is_some() {
            return true;
        }
        // "clear" can also fail when an earlier attempt already removed
        // the item. Require an explicit empty match in both locked and
        // unlocked sets. Never retrieve the secret to test for absence.
        if !id.starts_with("solo-")
            || !id
                .bytes()
                .all(|c| c.is_ascii_alphanumeric() || c == b'-' || c == b'_')
        {
            return false;
        }
        let mut command = Command::new("/usr/bin/gdbus");
        command.args([
            "call",
            "--session",
            "--dest",
            "org.freedesktop.secrets",
            "--object-path",
            "/org/freedesktop/secrets",
            "--method",
            "org.freedesktop.Secret.Service.SearchItems",
            &format!("{{'application': 'ai-fairy-{domain}', 'slot': '{id}'}}"),
        ]);
        bounded(command, None, Duration::from_secs(5))
            .is_some_and(|answer| answer == "(@ao [], @ao [])")
    }
}
