//! A line can outlive its animation. The permission to append a diagnostic
//! stays on the original, bounded playing trace and is never serialized.
use super::*;

#[derive(Clone, Debug)]
pub(super) struct VoicePermit {
    pub(super) decision: String,
    pub(super) started: bool,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct VoiceReport {
    reason: String,
    #[serde(default)]
    metrics: BTreeMap<String, u8>,
}

impl VoiceReport {
    fn accepted(&self, started: bool) -> bool {
        let allowed = match self.reason.as_str() {
            "voice-expired" | "voice-cancelled" => true,
            "voice-failed" => started,
            "voice-audio" | "voice-system" | "voice-openai" | "voice-http" | "voice-script"
            | "voice-no-line" | "voice-muted" | "voice-busy" | "voice-unconfirmed"
            | "voice-unavailable" => !started,
            _ => false,
        };
        allowed
            && self.metrics.iter().all(|(key, &value)| match key.as_str() {
                "fixed" | "unsupported" => value <= 3,
                "speed" | "pitch" | "emotion" | "instructions" | "adjusted" | "fallback"
                | "needsGrant" => value <= 1,
                _ => false,
            })
    }
}

impl Host {
    /// Record at most one source and one subsequent failure per paint.
    /// No second action acknowledgement, state advancement or random draw.
    pub fn voice(&mut self, id: &str, now: u64, decision: &str, report: VoiceReport) -> bool {
        let Some(run) = self.runs.get_mut(id) else {
            return false;
        };
        let Some(trace) = run
            .traces
            .iter_mut()
            .rev()
            .find(|t| t.voice.as_ref().is_some_and(|v| v.decision == decision))
        else {
            return false;
        };
        let permit = trace.voice.as_mut().expect("matched voice receipt");
        // Automatic synthesis expires at 6 s, playback at 610 s.
        let lifetime = if permit.started { 620_000 } else { 3_000 };
        if now < trace.at || now - trace.at > lifetime || !report.accepted(permit.started) {
            return false;
        }
        if matches!(
            report.reason.as_str(),
            "voice-audio" | "voice-system" | "voice-openai" | "voice-http"
        ) {
            permit.started = true;
        } else {
            trace.voice = None;
        }
        let version = run.state.as_ref().map_or(trace.after, |s| s.version);
        let row = json!({"traceId":trace.trace_id,"kind":trace.kind,"source":trace.source,
            "at":now,"before":version,"after":version,"stage":"execution",
            "reason":report.reason,"metrics":report.metrics});
        self.trace(id, now, row)
    }
}
