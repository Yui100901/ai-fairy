//! Build from a closed set of freshly exported public modules, never by
//! recursively copying an installation or an author profile directory.
use super::{digest, media_limit, problem, valid_key, File, Manifest, Problem, MAX_PAYLOAD};
use std::{collections::BTreeSet, fs, io::Read, path::Path};

pub struct Bundle {
    pub manifest: Manifest,
    pub payload: Vec<u8>,
}

impl Bundle {
    pub fn new(manifest: Manifest) -> Result<Self, Problem> {
        if !manifest.files.is_empty() {
            return Err(problem("invalid", "$.files"));
        }
        manifest.validate()?;
        Ok(Self {
            manifest,
            payload: vec![],
        })
    }
    pub fn append(&mut self, key: &str, bytes: &[u8]) -> Result<(), Problem> {
        let kind = key.rsplit_once('.').map_or("", |(_, ext)| ext);
        if !valid_key(key, kind)
            || bytes.is_empty()
            || bytes.len() as u64 > media_limit(kind).unwrap_or(0)
            || self.manifest.files.len() >= 1024
            || self.payload.len().saturating_add(bytes.len()) > MAX_PAYLOAD
        {
            return Err(problem("bounds", "$.files"));
        }
        if self
            .manifest
            .files
            .iter()
            .any(|f| f.key.eq_ignore_ascii_case(key))
        {
            return Err(problem("duplicate", "$.files"));
        }
        let p = &mut self.manifest.pet;
        let id = Some(key.to_string());
        match (key, kind) {
            ("manifest.json", _) => p.pack = id,
            ("appearance.json", _) => p.appearance = id,
            ("lines.json", _) => p.lines = id,
            ("behavior.json", _) => p.behavior = id,
            ("persona.json", _) => p.persona = id,
            ("actions.json", _) => p.actions = id,
            ("bindings.json", _) => p.bindings = id,
            ("view.json", _) => p.model_settings = id,
            ("icon.png", _) => self.manifest.icon = id,
            (_, "glb" | "vrm") if p.model.is_none() => p.model = id,
            (_, "png" | "webm" | "mp3" | "wav") => p.assets.push(key.to_owned()),
            _ => return Err(problem("undeclared", "$.files")),
        }
        self.manifest.files.push(File {
            key: key.into(),
            kind: kind.into(),
            length: bytes.len() as u64,
            offset: self.payload.len() as u64,
            sha256: digest(bytes),
        });
        self.payload.extend_from_slice(bytes);
        Ok(())
    }
    /// root is a new staging directory owned by the exporter. Load only the
    /// named files from its writer, checking each length before allocation.
    pub fn collect(&mut self, root: &Path, keys: BTreeSet<String>) -> Result<(), Problem> {
        if keys.len() > 1024 {
            return Err(problem("size", "$.files"));
        }
        for key in keys {
            let kind = key.rsplit_once('.').map_or("", |(_, ext)| ext);
            let bounds = || problem("bounds", "$.files");
            if !valid_key(&key, kind) {
                return Err(bounds());
            }
            let path = root.join(&key);
            let metadata = path.symlink_metadata().map_err(|_| bounds())?;
            let limit = media_limit(kind)
                .ok_or_else(bounds)?
                .min((MAX_PAYLOAD - self.payload.len()) as u64);
            if !metadata.is_file() || metadata.len() > limit {
                return Err(bounds());
            }
            let mut bytes = Vec::new();
            fs::File::open(path)
                .and_then(|f| f.take(limit + 1).read_to_end(&mut bytes))
                .map_err(|_| bounds())?;
            if bytes.len() as u64 != metadata.len() {
                return Err(bounds());
            }
            self.append(&key, &bytes)?;
        }
        self.manifest.verify(&self.payload)?;
        Ok(())
    }
    pub fn file(&self, key: &str) -> Option<&[u8]> {
        let f = self.manifest.files.iter().find(|f| f.key == key)?;
        let end = f.offset.checked_add(f.length)?;
        let start = usize::try_from(f.offset).ok()?;
        let bytes = self.payload.get(start..usize::try_from(end).ok()?)?;
        (digest(bytes) == f.sha256).then_some(bytes)
    }
}

#[cfg(test)]
mod tests {
    use super::super::read;
    use super::*;

    fn sample() -> Bundle {
        Bundle::new(read(include_bytes!("../../../docs/solo.sample.json")).unwrap()).unwrap()
    }

    #[test]
    fn solo_content_collects_writer_receipts_only_and_rejects_truncation() {
        let dir = tempfile::tempdir().unwrap();
        fs::write(dir.path().join("persona.json"), b"{}").unwrap();
        fs::write(dir.path().join("private.json"), b"credentials").unwrap();
        let mut bundle = sample();
        bundle
            .collect(dir.path(), BTreeSet::from(["persona.json".into()]))
            .unwrap();
        assert_eq!(bundle.payload, b"{}");
        assert_eq!(bundle.file("persona.json"), Some(b"{}".as_slice()));
        assert_eq!(bundle.file("private.json"), None);
        assert!(bundle.append("persona.json", b"{}").is_err());
        assert!(bundle.append("other.json", b"{}").is_err());
        bundle.append("bindings.json", b"{}").unwrap();
        assert_eq!(
            bundle.manifest.pet.bindings.as_deref(),
            Some("bindings.json")
        );
        assert!(bundle.append("../persona.json", b"{}").is_err());
        assert!(bundle.append("icon.png", &[]).is_err());
        bundle.payload.truncate(1);
        assert!(bundle.file("persona.json").is_none());
    }
}
