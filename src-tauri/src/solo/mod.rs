//! Immutable single-pet envelope. This module never opens a path from a
//! manifest, decodes a media file or reads the house profile.
pub mod scope;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::collections::{BTreeMap, BTreeSet};

pub const BUILD: u32 = 1;
pub const FORMAT: &str = "ai-fairy-solo";
pub const VERSION: u32 = 1;
pub const MAX_MANIFEST: usize = 1024 * 1024;
pub const MAX_PAYLOAD: usize = 256 * MAX_MANIFEST;
pub const FEATURES: &[&str] = &[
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

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Problem {
    pub code: &'static str,
    pub path: String,
}

fn problem(code: &'static str, path: impl Into<String>) -> Problem {
    Problem {
        code,
        path: path.into(),
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Runtime {
    pub build: u32,
    pub min: u32,
    pub max: u32,
    pub os: String,
    pub arch: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct File {
    pub key: String,
    pub kind: String,
    pub offset: u64,
    pub length: u64,
    pub sha256: String,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Pet {
    pub name: String,
    pub builtin: String,
    pub scale: f64,
    pub shortcuts: Vec<String>,
    pub idle_seconds: u16,
    pub voice: String,
    /// v2 module references, not local identifiers or directories.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub pack: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub appearance: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub model: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub model_settings: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub actions: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub bindings: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub lines: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub persona: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub behavior: Option<String>,
    pub assets: Vec<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Manifest {
    pub format: String,
    pub version: u32,
    pub release: String,
    pub program: String,
    pub edition: String,
    pub runtime: Runtime,
    pub preset: String,
    pub required: Vec<String>,
    pub optional: Vec<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub icon: Option<String>,
    pub pet: Pet,
    pub credits: Vec<String>,
    pub files: Vec<File>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Preflight {
    pub source_revision: String,
    pub manifest_digest: String,
    pub payload_bytes: u64,
    pub missing_optional: Vec<String>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Approval {
    pub source_revision: String,
    pub manifest_digest: String,
    pub accepted: Vec<String>,
}

impl Preflight {
    pub fn confirm(&self, selection: &Approval) -> Result<(), Problem> {
        if selection.manifest_digest != self.manifest_digest
            || selection.source_revision != self.source_revision
        {
            return Err(problem("stale", "$.manifestDigest"));
        }
        if selection.accepted != self.missing_optional {
            return Err(problem("confirmation", "$.accepted"));
        }
        Ok(())
    }
}

/// Only a completed read-back can produce this receipt.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Receipt {
    pub manifest_digest: String,
    pub payload_bytes: u64,
}

pub fn digest(data: &[u8]) -> String {
    use std::fmt::Write;
    let mut hex = String::with_capacity(64);
    for byte in Sha256::digest(data) {
        write!(&mut hex, "{byte:02x}").expect("writing to a string");
    }
    hex
}

fn hex(s: &str, n: usize) -> bool {
    s.len() == n
        && s.bytes()
            .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
}

fn safe(s: &str, max: usize) -> bool {
    !s.is_empty()
        && s == s.trim()
        && s.chars().count() <= max
        && !s.chars().any(char::is_control)
        && !s.contains(['<', '>', '\\'])
        && !s.to_ascii_lowercase().contains("javascript:")
}

fn media_limit(kind: &str) -> Option<u64> {
    let mib = match kind {
        "json" => 1,
        "png" => 32,
        "webm" => 16,
        "mp3" | "wav" => 8,
        "glb" | "vrm" => 64,
        _ => return None,
    };
    Some(mib * MAX_MANIFEST as u64)
}

/// Flat ASCII keys avoid aliasing on Windows, macOS and Linux. In particular,
/// no separators, DOS devices, drive/stream prefixes or trailing dots.
fn valid_key(key: &str, kind: &str) -> bool {
    let Some((stem, ext)) = key.split_once('.') else {
        return false;
    };
    ext == kind
        && (1..=80).contains(&stem.len())
        && stem
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_'))
        && !matches!(
            stem.to_ascii_lowercase().as_str(),
            "con" | "prn" | "aux" | "nul"
        )
        && !(stem.len() == 4
            && matches!(&stem[..3].to_ascii_lowercase()[..], "lpt" | "com")
            && stem.as_bytes()[3].is_ascii_digit())
}

fn allowed(preset: &str) -> Result<&'static [&'static str], Problem> {
    match preset {
        "offline" => Ok(&FEATURES[..3]),
        "ai" => Ok(&FEATURES[..6]),
        "full" => Ok(FEATURES),
        _ => Err(problem("invalid", "$.preset")),
    }
}

/// Probe the envelope before deserializing known fields so future formats
/// always fail closed with an upgrade signal, even with extra fields.
pub fn read(json: &[u8]) -> Result<Manifest, Problem> {
    if json.len() > MAX_MANIFEST {
        return Err(problem("size", "$"));
    }
    #[derive(Deserialize)]
    struct Header {
        format: String,
        version: Option<u32>,
    }
    let header: Header = serde_json::from_slice(json).map_err(|_| problem("invalid", "$"))?;
    if header.format != FORMAT {
        return Err(problem("format", "$.format"));
    }
    if header.version != Some(VERSION) {
        return Err(problem("upgrade", "$.version"));
    }
    let manifest: Manifest = serde_json::from_slice(json).map_err(|e| {
        let detail = e.to_string();
        let code = if detail.starts_with("duplicate field") {
            "duplicate"
        } else {
            "invalid"
        };
        problem(code, format!("$@{}:{}", e.line(), e.column()))
    })?;
    manifest.validate()?;
    Ok(manifest)
}

impl Manifest {
    pub fn validate(&self) -> Result<u64, Problem> {
        let r = &self.runtime;
        if self.format != FORMAT {
            return Err(problem("format", "$.format"));
        }
        if self.version != VERSION {
            return Err(problem("upgrade", "$.version"));
        }
        if r.min == 0 || !(r.min..=r.max).contains(&r.build) || !(r.min..=r.max).contains(&BUILD) {
            return Err(problem("upgrade", "$.runtime"));
        }
        if !matches!(r.os.as_str(), "windows" | "linux" | "macos")
            || !matches!(r.arch.as_str(), "x64" | "arm64")
        {
            return Err(problem("target", "$.runtime"));
        }
        if !hex(&self.release, 32) {
            return Err(problem("invalid", "$.release"));
        }
        if !safe(&self.program, 48)
            || self.program.contains([':', '/', '*', '?', '"', '|'])
            || self.program.ends_with('.')
        {
            return Err(problem("invalid", "$.program"));
        }
        if self.edition.split('.').count() != 3
            || self.edition.split('.').any(|s| {
                s.is_empty()
                    || !s.bytes().all(|b| b.is_ascii_digit())
                    || s.parse::<u16>().is_err()
                    || s.len() > 5
            })
        {
            return Err(problem("invalid", "$.edition"));
        }
        let features = allowed(&self.preset)?;
        let mut capabilities = BTreeSet::new();
        for (field, items) in [("required", &self.required), ("optional", &self.optional)] {
            for (i, value) in items.iter().enumerate() {
                if !features.contains(&value.as_str()) || !capabilities.insert(value) {
                    return Err(problem("capability", format!("$.{field}[{i}]")));
                }
            }
        }
        if !self.required.iter().any(|v| v == "play") {
            return Err(problem("capability", "$.required"));
        }
        let p = &self.pet;
        if !safe(&p.name, 12)
            || p.name.contains("://")
            || !matches!(p.builtin.as_str(), "codex" | "antigravity" | "dsh")
            || (!(0.75..=1.5).contains(&p.scale)
                && (!(0.5..=5.0).contains(&p.scale) || (p.scale * 20.).round() / 20. != p.scale))
            || !matches!(p.idle_seconds, 0 | 10..=3600)
            || !matches!(
                p.voice.as_str(),
                "silent" | "line" | "audio" | "tts" | "preferTts" | "preferAudio"
            )
            || p.shortcuts.len() > 4
            || p.shortcuts.iter().enumerate().any(|(i, s)| {
                p.shortcuts[..i].contains(s)
                    || (crate::actions::action_reference(s).is_err()
                        && !matches!(
                            s.as_str(),
                            "ball"
                                | "snack"
                                | "sleep"
                                | "head"
                                | "spin"
                                | "jump"
                                | "heart"
                                | "bubble"
                                | "star"
                        ))
            })
        {
            return Err(problem("invalid", "$.pet"));
        }
        if self.credits.len() > 128 || self.credits.iter().any(|s| !safe(s, 2048)) {
            return Err(problem("invalid", "$.credits"));
        }
        if self.files.len() > 1024 || p.assets.len() > 1024 {
            return Err(problem("size", "$.files"));
        }
        let mut next = 0;
        let mut names = BTreeSet::new();
        let mut files = BTreeMap::new();
        for (i, file) in self.files.iter().enumerate() {
            let path = format!("$.files[{i}]");
            if !valid_key(&file.key, &file.kind) || !hex(&file.sha256, 64) {
                return Err(problem("invalid", path));
            }
            if !names.insert(file.key.to_ascii_lowercase()) {
                return Err(problem("duplicate", path));
            }
            if file.offset != next
                || file.length == 0
                || file.length > media_limit(&file.kind).unwrap_or(0)
            {
                return Err(problem("bounds", path));
            }
            next += file.length;
            if next > MAX_PAYLOAD as u64 {
                return Err(problem("size", path));
            }
            files.insert(file.key.as_str(), file.kind.as_str());
        }
        let mut take = |field: &str, key: &Option<String>, kinds: &[&str]| -> Result<(), Problem> {
            if let Some(key) = key {
                if !files
                    .remove(key.as_str())
                    .is_some_and(|kind| kinds.contains(&kind))
                {
                    return Err(problem("reference", field));
                }
            }
            Ok(())
        };
        take("$.icon", &self.icon, &["png"])?;
        for (field, key) in [
            ("pack", &p.pack),
            ("appearance", &p.appearance),
            ("lines", &p.lines),
            ("persona", &p.persona),
            ("behavior", &p.behavior),
            ("actions", &p.actions),
            ("bindings", &p.bindings),
            ("modelSettings", &p.model_settings),
        ] {
            take(&format!("$.pet.{field}"), key, &["json"])?;
        }
        take("$.pet.model", &p.model, &["glb", "vrm"])?;
        if p.pack.is_some() != p.appearance.is_some()
            || (p.model_settings.is_some() && p.model.is_none())
        {
            return Err(problem("reference", "$.pet"));
        }
        for (i, key) in p.assets.iter().enumerate() {
            let valid = match files.remove(key.as_str()) {
                Some("png" | "webm") => p.appearance.is_some() || p.model.is_some(),
                Some("mp3" | "wav") => p.lines.is_some(),
                _ => false,
            };
            if !valid {
                return Err(problem("reference", format!("$.pet.assets[{i}]")));
            }
        }
        if !files.is_empty() {
            return Err(problem("undeclared", "$.files"));
        }
        Ok(next)
    }

    pub fn preflight(
        &self,
        source_revision: String,
        supported: &[&str],
    ) -> Result<Preflight, Problem> {
        let payload_bytes = self.validate()?;
        if self
            .required
            .iter()
            .any(|f| !supported.contains(&f.as_str()))
        {
            return Err(problem("capability", "$.required"));
        }
        let json = serde_json::to_vec(self).map_err(|_| problem("invalid", "$"))?;
        if json.len() > MAX_MANIFEST {
            return Err(problem("size", "$"));
        }
        Ok(Preflight {
            source_revision,
            manifest_digest: digest(&json),
            payload_bytes,
            missing_optional: self
                .optional
                .iter()
                .filter(|f| !supported.contains(&f.as_str()))
                .cloned()
                .collect(),
        })
    }

    pub fn effective<'a>(
        &'a self,
        supported: &[&str],
        granted: &[&str],
    ) -> Result<Vec<&'a str>, Problem> {
        self.preflight(String::new(), supported)?;
        Ok(self
            .required
            .iter()
            .chain(&self.optional)
            .map(String::as_str)
            .filter(|f| {
                supported.contains(f) && (matches!(*f, "play" | "audio") || granted.contains(f))
            })
            .collect())
    }

    pub fn verify(&self, bytes: &[u8]) -> Result<Receipt, Problem> {
        let review = self.preflight(String::new(), FEATURES)?;
        if bytes.len() as u64 != review.payload_bytes {
            return Err(problem("bounds", "$.files"));
        }
        for (i, file) in self.files.iter().enumerate() {
            let data = &bytes[file.offset as usize..(file.offset + file.length) as usize];
            if digest(data) != file.sha256 {
                return Err(problem("digest", format!("$.files[{i}].sha256")));
            }
        }
        Ok(Receipt {
            manifest_digest: review.manifest_digest,
            payload_bytes: review.payload_bytes,
        })
    }
}

pub mod archive;
pub mod content;
#[cfg(windows)]
pub mod windows;

#[cfg(test)]
mod tests;
