//! Only approved settings, alert receipts and fixed Codex history
//! may survive a restart. History is never used for a reminder.
use super::{
    ledger::Ledger,
    model::{name, source, Legacy, Rules, MAX},
};
use crate::adapters::quota::{QuotaItem, Snapshot};
use serde::{Deserialize, Serialize};
use std::{
    fs,
    io::{ErrorKind, Read, Write},
    path::{Path, PathBuf},
};
use tempfile::NamedTempFile;

pub(super) const DAY: u64 = 86_400_000;
const IDS: [&str; 2] = ["codex/primary", "codex/secondary"];
const WINDOWS: [&str; 4] = ["5 小时", "7 天", "主要窗口", "次要窗口"];
const SIZE: u64 = 1_048_576;
#[derive(Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct History {
    account: String,
    time: u64,
    rows: Vec<(usize, usize, f64, Option<u64>)>,
}
impl History {
    fn view(&self, now: u64) -> Option<Snapshot> {
        if self.account.len() != 69
            || !self.account.starts_with("acct-")
            || !self.account[5..].bytes().all(|b| b.is_ascii_hexdigit())
            || self.time > now
            || now - self.time >= DAY
            || !(1..=2).contains(&self.rows.len())
        {
            return None;
        }
        let mut items = vec![];
        for &(id, window, remaining, reset_at) in &self.rows {
            let id = *IDS.get(id)?;
            if !(0.0..=100.0).contains(&remaining)
                || items.iter().any(|i: &QuotaItem| i.id == id)
                || reset_at.is_some_and(|t| !(1..=253402300799000).contains(&t))
            {
                return None;
            }
            items.push(QuotaItem {
                id: id.into(),
                group: "Codex".into(),
                window: WINDOWS.get(window)?.to_string(),
                unit: "percent",
                currency: None,
                remaining: Some(remaining),
                reset_at,
            });
        }
        Some(Snapshot {
            runtime: source("codex")?,
            account_ref: Some(self.account.clone()),
            observed_at: self.time,
            items,
        })
    }
}
#[derive(Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Store {
    version: u8,
    pub rules: Rules,
    pub ledger: Ledger,
    #[serde(default)]
    pub monitors: super::monitor::Book,
    recent: Option<History>,
}
impl Store {
    pub fn open(path: &Path, legacy: Legacy) -> Result<Self, ()> {
        let mut buf = vec![];
        let store = match fs::File::open(path) {
            Err(e) if e.kind() == ErrorKind::NotFound => {
                if legacy.hidden.len() > MAX || legacy.disabled.len() > 7 {
                    return Err(());
                }
                let mut rules = Rules::default();
                rules.disabled.extend(legacy.disabled);
                rules
                    .selected
                    .extend(legacy.hidden.into_iter().map(|id| (id, "off".into())));
                let first = Self {
                    version: 1,
                    rules,
                    ledger: Ledger::default(),
                    monitors: Default::default(),
                    recent: None,
                };
                first.write(path)?;
                first
            }
            Ok(file) => {
                file.take(SIZE + 1).read_to_end(&mut buf).map_err(|_| ())?;
                if buf.len() as u64 > SIZE {
                    return Err(());
                }
                serde_json::from_slice(&buf).map_err(|_| ())?
            }
            _ => return Err(()),
        };
        if store.version != 1
            || !store.rules.valid()
            || !store.ledger.valid()
            || !store.monitors.valid()
        {
            return Err(());
        }
        Ok(store)
    }
    fn write(&self, path: &Path) -> Result<(), ()> {
        if !self.rules.valid() || !self.ledger.valid() || !self.monitors.valid() {
            return Err(());
        }
        let data = serde_json::to_vec(self).map_err(|_| ())?;
        if data.len() as u64 > SIZE {
            return Err(());
        }
        let dir = path.parent().ok_or(())?;
        fs::create_dir_all(dir).map_err(|_| ())?;
        let mut file = NamedTempFile::new_in(dir).map_err(|_| ())?;
        file.write_all(&data).map_err(|_| ())?;
        file.as_file().sync_all().map_err(|_| ())?;
        file.persist(path).map_err(|_| ())?;
        Ok(())
    }
    pub async fn save(&self, path: PathBuf) -> Result<(), ()> {
        let save = self.clone();
        tauri::async_runtime::spawn_blocking(move || save.write(&path))
            .await
            .map_err(|_| ())?
    }
    pub fn remember(&mut self, s: &Snapshot, now: u64) {
        if name(s.runtime) != "codex" {
            return;
        }
        let history = History {
            account: s.account_ref.clone().unwrap_or_default(),
            time: s.observed_at,
            rows: s
                .items
                .iter()
                .filter_map(|i| {
                    if i.unit != "percent" {
                        return None;
                    }
                    Some((
                        IDS.iter().position(|id| *id == i.id)?,
                        WINDOWS.iter().position(|w| *w == i.window)?,
                        i.remaining?,
                        i.reset_at,
                    ))
                })
                .collect(),
        };
        self.recent = history.view(now).map(|_| history);
    }
    pub fn forget(&mut self) {
        self.recent = None
    }
    pub fn history(&self, confirmed: &str, now: u64) -> Option<Snapshot> {
        self.recent
            .as_ref()
            .filter(|h| h.account == confirmed)?
            .view(now)
    }
}
