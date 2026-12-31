//! Threshold decisions consume native hub samples only. The webview sees rule
//! drafts and changes of state, never writes readings or delivery state.
mod delivery;
use super::{
    ledger::Level,
    model::{Mode, Presentation},
};
use crate::{
    core::PetId,
    metrics::{Metric, Reading},
};
pub(super) use delivery::{Engine, Routing};
use serde::{Deserialize, Serialize};
use std::collections::BTreeSet;

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq)]
#[serde(deny_unknown_fields)]
struct Quiet {
    from: u16,
    until: u16,
}
impl Quiet {
    fn includes(&self, minute: u16) -> bool {
        if self.from < self.until {
            (self.from..self.until).contains(&minute)
        } else {
            minute >= self.from || minute < self.until
        }
    }
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub(crate) struct Rule {
    enabled: bool,
    scope: String,
    unit: String,
    high: f64,
    low: f64,
    high_seconds: u32,
    low_seconds: u32,
    cooldown: u32,
    quiet: Option<Quiet>,
    feedback: Presentation,
}
impl Rule {
    fn scale(&self) -> f64 {
        match self.unit.as_str() {
            "MB/s" => 1_000_000.,
            "MiB/s" => 1_048_576.,
            _ => 1.,
        }
    }
    fn valid(&self, metric: Metric) -> bool {
        let rate = matches!(metric, Metric::Download | Metric::Upload);
        let scope = match metric {
            Metric::DiskFree => false,
            Metric::DiskUsed | Metric::Gpu | Metric::Vram | Metric::DiskBusy => {
                self.scope.len() == 64
                    && self
                        .scope
                        .bytes()
                        .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
            }
            _ => self.scope == "machine",
        };
        scope
            && self.high.is_finite()
            && self.low.is_finite()
            && self.low >= 0.
            && self.high > self.low
            && (if rate {
                self.scale() > 1. && self.high <= 1_000_000.
            } else {
                self.unit == "%" && self.high <= 100.
            })
            && (1..=86400).contains(&self.high_seconds)
            && (1..=86400).contains(&self.low_seconds)
            && self.cooldown <= 86400
            && self
                .quiet
                .as_ref()
                .is_none_or(|q| q.from < 1440 && q.until < 1440 && q.from != q.until)
            && self.feedback.valid()
    }
    fn same_threshold(&self, next: &Self) -> bool {
        self.scope == next.scope
            && self.unit == next.unit
            && self.high == next.high
            && self.low == next.low
            && self.high_seconds == next.high_seconds
            && self.low_seconds == next.low_seconds
    }
}

#[derive(Clone, Default)]
struct Live {
    last: Option<(u64, u64)>,
    since: Option<u64>,
    reason: &'static str,
    value: Option<f64>,
}

#[derive(Clone, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct Row {
    id: PetId,
    metric: Metric,
    rule: Rule,
    high: bool,
    cooldown: u64,
    by: Option<PetId>,
    #[serde(skip)]
    live: Live,
}

#[derive(Clone, Serialize)]
pub(crate) struct View {
    id: PetId,
    metric: Metric,
    rule: Rule,
    high: bool,
    by: Option<PetId>,
    reason: &'static str,
}

impl Row {
    fn interrupt(&mut self, reason: &'static str) {
        self.live = Live {
            reason,
            ..Live::default()
        }
    }
    // A stale or missing sample cannot move either edge. Only the confirmed
    // high flag, last speaker and cooldown survive a restart.
    fn sample(&mut self, reading: &Reading, now: u64) -> bool {
        let Some(value) = reading.value.filter(|value| {
            value.is_finite()
                && *value >= 0.
                && reading.current(now)
                && self.rule.scope == reading.scope
                && self.metric == reading.metric
        }) else {
            self.interrupt(reading.reason.unwrap_or("读数已过期或来源已更换"));
            return false;
        };
        let at = reading.sampled_at;
        if let Some((last, expiry)) = self.live.last {
            if at == last {
                return false;
            }
            if at < last || at >= expiry {
                self.interrupt("采样中断");
                if at < last {
                    return false;
                }
            }
        }
        if self.live.last.is_none() {
            self.live.reason = "";
        }
        let value = value / self.rule.scale();
        self.live.value = Some(value);
        self.live.last = Some((at, reading.expires_at));
        let (matches, seconds) = if self.high {
            (value <= self.rule.low, self.rule.low_seconds)
        } else {
            (value >= self.rule.high, self.rule.high_seconds)
        };
        if !matches {
            self.live.since = None;
            if self.live.reason.is_empty()
                || self.live.reason == "持续计时中"
                || self.live.reason == "冷却中"
            {
                self.live.reason = if self.high {
                    "保持高位"
                } else {
                    "未超限"
                }
            }
            return false;
        }
        let start = *self.live.since.get_or_insert(at);
        if at - start < u64::from(seconds) * 1000 {
            self.live.reason = "持续计时中";
            return false;
        }
        if !self.high && at < self.cooldown {
            self.live.reason = "冷却中";
            return false;
        }
        self.high = !self.high;
        self.by = None;
        self.live.since = None;
        self.live.reason = "等待签收";
        if self.high {
            self.cooldown = at.saturating_add(u64::from(self.rule.cooldown) * 1000)
        }
        true
    }
    fn suppressed(&self, minute: Option<u16>) -> Option<&'static str> {
        if self.rule.feedback.mode == Mode::Display {
            Some("仅显示读数")
        } else if !self.high && self.rule.feedback.silent {
            Some("恢复静默")
        } else if self
            .rule
            .quiet
            .as_ref()
            .is_some_and(|q| minute.is_none_or(|m| q.includes(m)))
        {
            Some("安静时段")
        } else {
            None
        }
    }
    fn level(&self) -> Level {
        if self.high {
            Level::Low
        } else {
            Level::Restored
        }
    }
    fn motion(&self) -> String {
        if self.high
            && matches!(
                self.metric,
                Metric::Cpu | Metric::Memory | Metric::Gpu | Metric::Vram | Metric::DiskBusy
            )
            && self.live.value.is_some_and(|v| v >= 95.)
        {
            return "idle".into();
        }
        self.rule
            .feedback
            .motion(self.level())
            .unwrap_or_else(|| if self.high { "tired" } else { "happy" }.into())
    }
    fn text(&self) -> String {
        let metric = match self.metric {
            Metric::Cpu => "CPU 总使用率",
            Metric::Gpu => "GPU 使用率",
            Metric::Vram => "本地显存已用",
            Metric::DiskBusy => "物理磁盘繁忙度",
            Metric::Memory => "物理内存已用",
            Metric::DiskUsed => "本地卷已用",
            Metric::DiskFree => "本地卷可用",
            Metric::Upload => "上传速率",
            Metric::Download => "下载速率",
        };
        let state = if self.high {
            "持续超限"
        } else {
            "已回落"
        };
        format!(
            "{metric}{state} · {:.1} {}",
            self.live.value.expect("validated reading"),
            self.rule.unit
        )
    }
}

#[derive(Clone, Default, Deserialize, Serialize)]
pub(super) struct Book(Vec<Row>);
impl Book {
    pub fn valid(&self) -> bool {
        let mut keys = BTreeSet::new();
        self.0.len() <= 128
            && self.0.iter().all(|r| {
                keys.insert((r.id, r.metric)) && r.rule.valid(r.metric) && r.cooldown < 1 << 53
            })
    }
    pub fn edit(
        &mut self,
        id: PetId,
        metric: Metric,
        value: Option<Rule>,
    ) -> Result<(), &'static str> {
        let index = self.0.iter().position(|r| r.id == id && r.metric == metric);
        let Some(rule) = value else {
            self.0.remove(index.ok_or("规则已经删除")?);
            return Ok(());
        };
        if !rule.valid(metric) || (index.is_none() && self.0.len() >= 128) {
            return Err(
                "请核对指标、设备、单位与时段。恢复值必须低于触发值，持续时间须为 1–86400 秒。",
            );
        }
        if let Some(index) = index {
            let old = self.0.remove(index);
            if old.rule.same_threshold(&rule) {
                self.0.insert(
                    index,
                    Row {
                        rule,
                        live: Live::default(),
                        ..old
                    },
                );
                return Ok(());
            }
        }
        self.0.push(Row {
            id,
            metric,
            rule,
            high: false,
            cooldown: 0,
            by: None,
            live: Live::default(),
        });
        Ok(())
    }

    fn views(&self) -> Vec<View> {
        self.0
            .iter()
            .map(|r| View {
                id: r.id,
                metric: r.metric,
                rule: r.rule.clone(),
                high: r.high,
                by: r.by,
                reason: r.live.reason,
            })
            .collect()
    }
}
