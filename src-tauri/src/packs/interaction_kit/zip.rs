//! Stored ZIP32, UTF-8, deterministic 1980-01-01 timestamps. Only the
//! generator assigns paths. Resources arrive once each, in manifest order.
use super::{check, Result, INVALID, STORAGE, WRITE_FAILED};
use crate::packs::decode::{check_size, MAX_JSON, MAX_SOURCE};
use flate2::Crc;
use serde::Deserialize;
use std::{
    collections::BTreeMap,
    io::{BufReader, Read, Seek, SeekFrom, Write},
    path::PathBuf,
};
use tempfile::NamedTempFile;

pub const HEADER: usize = 48;
pub const BLOCK: usize = 256 * 1024;
const DIRECTORY: u64 = 1024 * 1024;
const LIMIT: &str = "作品超过导出上限，请减少图片或缩小尺寸。";

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct Plan {
    pub version: u8,
    pub entries: Vec<Entry>,
}

#[derive(Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase", deny_unknown_fields)]
pub(crate) enum Entry {
    Manifest,
    Appearance,
    Bindings,
    Checklist,
    Readme,
    Art { key: String },
    Diagram { key: String },
}

impl Entry {
    fn name(&self) -> Result<String> {
        Ok(match self {
            Self::Manifest => "manifest.json".into(),
            Self::Appearance => "appearance.json".into(),
            Self::Bindings => "bindings.json".into(),
            Self::Readme => "README.md".into(),
            Self::Checklist => "guide/checklist.json".into(),
            Self::Art { key } | Self::Diagram { key } => {
                if !(1..=64).contains(&key.len())
                    || !key.as_bytes()[0].is_ascii_lowercase()
                    || !key
                        .bytes()
                        .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-')
                    || matches!(key.as_str(), "con" | "aux" | "prn" | "nul")
                    || ((key.starts_with("com") || key.starts_with("lpt"))
                        && key.len() == 4
                        && key.as_bytes()[3].is_ascii_digit())
                {
                    return Err(INVALID.into());
                }
                let folder = if matches!(self, Self::Art { .. }) {
                    "art"
                } else {
                    "guide"
                };
                format!("{folder}/{key}.png")
            }
        })
    }
}

impl Plan {
    pub fn names(self) -> Result<Vec<String>> {
        if self.version != 1 || !(3..=1024).contains(&self.entries.len()) {
            return Err(INVALID.into());
        }
        let names = self
            .entries
            .iter()
            .map(Entry::name)
            .collect::<Result<Vec<_>>>()?;
        if names.windows(2).any(|w| w[0] >= w[1])
            || !["manifest.json", "appearance.json", "art/idle.png"]
                .iter()
                .all(|key| names.iter().any(|s| s == key))
        {
            return Err(INVALID.into());
        }
        Ok(names)
    }
}

pub struct Packet<'a> {
    pub id: &'a str,
    index: usize,
    offset: u32,
    size: u32,
    data: &'a [u8],
}

impl<'a> Packet<'a> {
    pub fn parse(bytes: &'a [u8]) -> Result<Self> {
        if !(HEADER + 1..=HEADER + BLOCK).contains(&bytes.len()) || !bytes.starts_with(b"AFK1") {
            return Err(INVALID.into());
        }
        let number = |n| u32::from_le_bytes(bytes[n..n + 4].try_into().unwrap());
        Ok(Self {
            id: std::str::from_utf8(&bytes[4..36]).map_err(|_| INVALID)?,
            index: number(36) as usize,
            offset: number(40),
            size: number(44),
            data: &bytes[HEADER..],
        })
    }
}

struct Record {
    name: String,
    start: u32,
    size: u32,
    crc: u32,
}
impl Record {
    fn header(&self, central: bool) -> Vec<u8> {
        let mut bytes = Vec::with_capacity(46 + self.name.len());
        if central {
            bytes.extend_from_slice(b"PK\x01\x02\x14\x00");
        } else {
            bytes.extend_from_slice(b"PK\x03\x04");
        }
        bytes.extend_from_slice(&[20, 0, 0, 8, 0, 0, 0, 0, 33, 0]);
        for value in [self.crc, self.size, self.size] {
            bytes.extend_from_slice(&value.to_le_bytes());
        }
        bytes.extend_from_slice(&(self.name.len() as u16).to_le_bytes());
        bytes.extend_from_slice(&[0; 2]);
        if central {
            bytes.extend_from_slice(&[0; 10]);
            bytes.extend_from_slice(&self.start.to_le_bytes());
        }
        bytes.extend_from_slice(self.name.as_bytes());
        bytes
    }
}

#[derive(Default)]
struct Totals {
    local: u64,
    central: u64,
}
impl Totals {
    fn add(&mut self, name: &str, size: u32) -> Result<()> {
        let local = self.local + 30 + name.len() as u64 + u64::from(size);
        let central = self.central + 46 + name.len() as u64;
        if local > STORAGE || central > DIRECTORY || local + central + 22 > STORAGE + DIRECTORY {
            return Err(LIMIT.into());
        }
        self.local = local;
        self.central = central;
        Ok(())
    }
}

pub struct Archive {
    pub file: NamedTempFile,
    pub path: PathBuf,
    names: Vec<String>,
    records: Vec<Record>,
    current: Option<(Record, Crc, u32)>,
    totals: Totals,
    documents: BTreeMap<String, serde_json::Value>,
    artwork: BTreeMap<String, (u32, u32)>,
}

fn io<T>(result: std::io::Result<T>) -> Result<T> {
    result.map_err(|_| WRITE_FAILED.into())
}

impl Archive {
    pub fn new(path: PathBuf, names: Vec<String>) -> Result<Self> {
        let file = io(NamedTempFile::new_in(path.parent().ok_or(WRITE_FAILED)?))?;
        Ok(Self {
            path,
            file,
            names,
            records: vec![],
            current: None,
            totals: Totals::default(),
            documents: BTreeMap::new(),
            artwork: BTreeMap::new(),
        })
    }
    pub fn write(&mut self, packet: Packet<'_>, active: &dyn Fn() -> bool) -> Result<()> {
        let Packet {
            index,
            offset,
            size,
            data,
            ..
        } = packet;
        let name = self.names.get(index).ok_or(INVALID)?;
        let limit = if name.ends_with(".png") {
            MAX_SOURCE
        } else {
            MAX_JSON
        };
        if index != self.records.len()
            || u64::from(size) > limit
            || offset >= size
            || data.len() != ((size - offset) as usize).min(BLOCK)
        {
            return Err(INVALID.into());
        }
        if self.current.is_none() {
            let start = self.totals.local as u32;
            self.totals.add(name, size)?;
            let record = Record {
                name: name.clone(),
                size,
                start,
                crc: 0,
            };
            io(self.file.write_all(&record.header(false)))?;
            self.current = Some((record, Crc::new(), 0));
        }
        let (record, crc, position) = self.current.as_mut().ok_or(INVALID)?;
        if *position != offset || record.size != size {
            return Err(INVALID.into());
        }
        io(self.file.write_all(data))?;
        crc.update(data);
        *position += data.len() as u32;
        if *position == size {
            record.crc = crc.sum();
            io(self
                .file
                .seek(SeekFrom::Start(u64::from(record.start) + 14)))?;
            io(self.file.write_all(&record.crc.to_le_bytes()))?;
            let (record, _, _) = self.current.take().ok_or(INVALID)?;
            self.verify_entry(&record, active)?;
            io(self.file.seek(SeekFrom::Start(self.totals.local)))?;
            self.records.push(record);
        }
        Ok(())
    }

    // Verify the current file before accepting another one. No ZIP extraction,
    // no full sheet allocation, and no reference to the user's source paths.
    fn verify_entry(&mut self, record: &Record, active: &dyn Fn() -> bool) -> Result<()> {
        let start = self.totals.local - u64::from(record.size);
        io(self.file.seek(SeekFrom::Start(start)))?;
        if record.name.ends_with(".png") {
            let mut decoder = png::Decoder::new(BufReader::new(self.file.as_file_mut()));
            decoder.set_limits(png::Limits {
                bytes: 16 * 1024 * 1024,
            });
            let mut reader = decoder.read_info().map_err(|_| INVALID)?;
            let info = reader.info();
            check_size(info.width, info.height)?;
            let dimensions = (info.width, info.height);
            if info.animation_control.is_some() {
                return Err(INVALID.into());
            }
            while reader.next_row().map_err(|_| INVALID)?.is_some() {
                check(active())?;
            }
            reader.finish().map_err(|_| INVALID)?;
            if record.name.starts_with("art/") {
                self.artwork.insert(record.name.clone(), dimensions);
            }
        } else {
            let mut text = String::new();
            io(self.file.read_to_string(&mut text))?;
            if record.name != "README.md" {
                let value = serde_json::from_str(&text).map_err(|_| INVALID)?;
                if !record.name.starts_with("guide/") {
                    self.documents.insert(record.name.clone(), value);
                }
            }
        }
        Ok(())
    }

    fn verify_documents(&self) -> Result<()> {
        let doc = |key: &str| {
            self.documents
                .get(key)
                .and_then(|v| v.as_object())
                .ok_or(INVALID)
        };
        let manifest = doc("manifest.json")?;
        let look = doc("appearance.json")?;
        if manifest.get("format").and_then(|v| v.as_str()) != Some("ai-fairy")
            || manifest.get("schemaVersion").and_then(|v| v.as_u64()) != Some(3)
            || manifest.get("appearance").and_then(|v| v.as_str()) != Some("appearance.json")
            || !manifest
                .get("name")
                .and_then(|v| v.as_str())
                .is_some_and(|n| !n.trim().is_empty())
            || manifest.keys().any(|k| {
                !matches!(
                    k.as_str(),
                    "format"
                        | "schemaVersion"
                        | "appearance"
                        | "name"
                        | "author"
                        | "license"
                        | "actionBindings"
                )
            })
            || look
                .keys()
                .any(|k| !matches!(k.as_str(), "assets" | "actions" | "regions" | "hotspots"))
            || look.get("actions").and_then(|a| a["idle"][0].as_str()) != Some("idle")
        {
            return Err(INVALID.into());
        }
        let assets = look
            .get("assets")
            .and_then(|v| v.as_object())
            .ok_or(INVALID)?;
        if assets.len() != self.artwork.len() {
            return Err(INVALID.into());
        }
        for (key, asset) in assets {
            let name = format!("art/{key}.png");
            let &(width, height) = self.artwork.get(&name).ok_or(INVALID)?;
            if asset["src"] != name {
                return Err(INVALID.into());
            }
            match asset["type"].as_str() {
                Some("image") if asset.as_object().is_some_and(|o| o.len() == 2) => {}
                Some("spritesheet") => {
                    let sheet: crate::packs::decode::Sheet =
                        serde_json::from_value(asset.clone()).map_err(|_| INVALID)?;
                    sheet.check(width, height)?;
                }
                _ => return Err(INVALID.into()),
            }
        }
        if self.documents.contains_key("bindings.json") {
            if manifest.get("actionBindings").and_then(|v| v.as_str()) != Some("bindings.json") {
                return Err(INVALID.into());
            }
            for variants in doc("bindings.json")?.values() {
                for candidate in variants.as_array().ok_or(INVALID)? {
                    if !assets.contains_key(candidate["asset"].as_str().ok_or(INVALID)?) {
                        return Err(INVALID.into());
                    }
                }
            }
        } else if manifest.contains_key("actionBindings") {
            return Err(INVALID.into());
        }
        Ok(())
    }

    pub fn finish(&mut self, active: &dyn Fn() -> bool) -> Result<()> {
        if self.records.len() != self.names.len() || self.current.is_some() {
            return Err(INVALID.into());
        }
        self.verify_documents()?;
        for record in &self.records {
            check(active())?;
            io(self.file.write_all(&record.header(true)))?;
        }
        let count = self.records.len() as u16;
        let mut end = Vec::from(*b"PK\x05\x06\0\0\0\0");
        for value in [count, count] {
            end.extend_from_slice(&value.to_le_bytes());
        }
        for value in [self.totals.central, self.totals.local] {
            end.extend_from_slice(&(value as u32).to_le_bytes());
        }
        end.extend_from_slice(&[0; 2]);
        io(self.file.write_all(&end))?;
        io(self.file.as_file().sync_all())?;
        if io(self.file.as_file().metadata())?.len() != self.totals.local + self.totals.central + 22
        {
            return Err(WRITE_FAILED.into());
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests;
