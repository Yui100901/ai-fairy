//! A new secret receives a fresh reference. The old one remains usable until
//! the caller commits the profile or removes the staged reference on failure.
use super::{
    endpoint,
    model::{Kind, Service},
};
use sha2::{Digest, Sha256};
use std::{collections::HashMap, sync::Mutex};

const UNAVAILABLE: &str = "系统凭据存储不可用，请解锁或选择仅本次使用。";
const MISSING: &str = "ttsCredential";

#[derive(Default)]
pub(super) struct Vault(Mutex<HashMap<String, String>>);

pub(super) fn valid_secret(service: &Service, value: &str) -> bool {
    (1..=2048).contains(&value.len())
        && value.trim() == value
        && (service.kind == Kind::Openai || service.secret_header.is_some())
        && value
            .bytes()
            .all(|b| b.is_ascii_graphic() || (b == b' ' && service.kind == Kind::Http))
}

pub(super) fn valid_ref(value: &str) -> bool {
    value.split_once('-').is_some_and(|(scope, token)| {
        matches!(scope, "session" | "system")
            && token.len() == 32
            && token.bytes().all(|b| b.is_ascii_hexdigit())
    })
}

// Include the complete destination, not only the host. A copied reference
// cannot authorize a different URL, service, auth scheme or header name.
fn account(service: &Service, key: &str) -> Option<String> {
    if !valid_ref(key) {
        return None;
    }
    let scope = [
        service.service_id.as_str(),
        endpoint(service).ok()?.as_str(),
        if service.kind == Kind::Openai {
            "Bearer"
        } else {
            "Custom"
        },
        service
            .secret_header
            .as_deref()
            .unwrap_or_default()
            .to_ascii_lowercase()
            .as_str(),
        key,
    ]
    .join("\0");
    use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine};
    Some(URL_SAFE_NO_PAD.encode(Sha256::digest(scope)))
}

impl Vault {
    pub(super) fn put(
        &self,
        service: &Service,
        value: &str,
        session: bool,
    ) -> Result<String, String> {
        if !valid_secret(service, value) {
            return Err("请输入有效密钥，自定义服务需指定密钥请求头。".into());
        }
        let mut token = [0; 16];
        getrandom::fill(&mut token).map_err(|_| UNAVAILABLE)?;
        let scope = if session { "session" } else { "system" };
        let key = format!("{scope}-{:032x}", u128::from_le_bytes(token));
        let id = account(service, &key).ok_or(UNAVAILABLE)?;
        if session {
            self.0
                .lock()
                .map_err(|_| UNAVAILABLE)?
                .insert(id, value.to_owned());
        } else if !platform::put(&id, value) {
            return Err(UNAVAILABLE.into());
        }
        Ok(key)
    }

    pub(super) fn read(&self, service: &Service) -> Result<Option<String>, &'static str> {
        let Some(key) = &service.credential else {
            return Ok(None);
        };
        let id = account(service, key).ok_or(MISSING)?;
        let value = if key.starts_with("session-") {
            self.0.lock().map_err(|_| MISSING)?.get(&id).cloned()
        } else {
            platform::read(&id)
        };
        value
            .filter(|v| valid_secret(service, v))
            .map(Some)
            .ok_or(MISSING)
    }

    pub(super) fn remove(&self, service: &Service) {
        let Some(key) = &service.credential else {
            return;
        };
        let Some(id) = account(service, key) else {
            return;
        };
        if key.starts_with("session-") {
            if let Ok(mut map) = self.0.lock() {
                map.remove(&id);
            }
        } else {
            platform::remove(&id);
        }
    }

    pub(super) fn clear_session(&self) {
        if let Ok(mut map) = self.0.lock() {
            map.clear();
        }
    }
}

#[cfg(target_os = "windows")]
mod platform {
    use windows_sys::Win32::Security::Credentials::{
        CredDeleteW, CredFree, CredReadW, CredWriteW, CREDENTIALW, CRED_PERSIST_LOCAL_MACHINE,
        CRED_TYPE_GENERIC,
    };
    fn name(id: &str) -> Vec<u16> {
        format!("AI Fairy TTS/{id}\0").encode_utf16().collect()
    }

    pub(super) fn put(id: &str, value: &str) -> bool {
        let mut target = name(id);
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
    pub(super) fn read(id: &str) -> Option<String> {
        let mut record = std::ptr::null_mut();
        // SAFETY: the lookup target is terminated. Copy the returned blob
        // while its owner is live, then release that allocation exactly once.
        unsafe {
            if CredReadW(name(id).as_ptr(), CRED_TYPE_GENERIC, 0, &mut record) == 0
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
    pub(super) fn remove(id: &str) {
        // SAFETY: the terminated target remains alive throughout the call.
        unsafe {
            CredDeleteW(name(id).as_ptr(), CRED_TYPE_GENERIC, 0);
        }
    }
}

#[cfg(target_os = "macos")]
mod platform {
    use security_framework::passwords::{
        delete_generic_password, get_generic_password, set_generic_password,
    };
    const DOMAIN: &str = "AI Fairy TTS";
    pub(super) fn put(id: &str, value: &str) -> bool {
        set_generic_password(DOMAIN, id, value.as_bytes()).is_ok()
    }
    pub(super) fn read(id: &str) -> Option<String> {
        String::from_utf8(get_generic_password(DOMAIN, id).ok()?).ok()
    }
    pub(super) fn remove(id: &str) {
        let _ = delete_generic_password(DOMAIN, id);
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
    fn run(action: &str, id: &str, secret: Option<&str>) -> Option<String> {
        let mut command = Command::new("/usr/bin/secret-tool");
        command.arg(action);
        if secret.is_some() {
            command.arg("--label=AI Fairy TTS");
        }
        command.args(["application", "ai-fairy-tts", "slot", id]);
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

    pub(super) fn put(id: &str, value: &str) -> bool {
        run("store", id, Some(value)).is_some()
    }
    pub(super) fn read(id: &str) -> Option<String> {
        run("lookup", id, None)
    }
    pub(super) fn remove(id: &str) {
        let _ = run("clear", id, None);
    }
}
