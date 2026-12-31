//! One local-day counter per original. The clock is provided by the native
//! desktop or the isolated replay. Checking a candidate has no side effects.
use serde_json::Value;

#[derive(Clone, Copy, Debug, Default, Eq, Ord, PartialEq, PartialOrd)]
pub struct IdleUse {
    pub(super) day: i64,
    pub(super) starts: u32,
}

impl IdleUse {
    /// Only commit the returned count after the matching first frame.
    pub fn check(self, policy: &Value, local_seconds: i64) -> Result<Option<Self>, &'static str> {
        let day = local_seconds.div_euclid(86_400);
        let minute = local_seconds.rem_euclid(86_400) / 60;
        if let Some(window) = policy.get("window") {
            let start = window["startMinute"].as_f64().unwrap_or_default() as i64;
            let end = window["endMinute"].as_f64().unwrap_or_default() as i64;
            let allowed = if start < end {
                (start..end).contains(&minute)
            } else {
                minute >= start || minute < end
            };
            if !allowed {
                return Err("idle-window");
            }
        }
        let Some(limit) = policy["maxPerDay"].as_f64() else {
            return Ok(None);
        };
        if self.starts > 0 && day < self.day {
            return Err("idle-clock-reversed");
        }
        let starts = if day == self.day { self.starts } else { 0 };
        if starts >= limit as u32 {
            return Err("idle-daily-limit");
        }
        Ok(Some(Self {
            day,
            starts: starts + 1,
        }))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn boundaries_overnight_midnight_and_zero_are_hard_gates() {
        let mut usage = IdleUse::default();
        let policy = json!({"window":{"startMinute":540,"endMinute":1260},"maxPerDay":1});
        assert_eq!(usage.check(&policy, 539 * 60 + 59), Err("idle-window"));
        let first = usage.check(&policy, 540 * 60).unwrap().unwrap();
        assert_eq!(usage.check(&policy, 1260 * 60 - 1), Ok(Some(first)));
        assert_eq!(usage.check(&policy, 1260 * 60), Err("idle-window"));
        usage = first;
        assert_eq!(usage.check(&policy, 600 * 60), Err("idle-daily-limit"));
        let night = json!({"window":{"startMinute":1320,"endMinute":120},"maxPerDay":1});
        assert_eq!(usage.check(&night, 1320 * 60), Err("idle-daily-limit"));
        usage = usage.check(&night, 86_400).unwrap().unwrap();
        assert_eq!(usage.starts, 1);
        assert_eq!(usage.check(&night, 86_399), Err("idle-clock-reversed"));
        assert_eq!(usage.check(&night, 86_400 + 120 * 60), Err("idle-window"));
        assert_eq!(
            usage.check(&json!({"maxPerDay":0}), 172_800),
            Err("idle-daily-limit")
        );
        for minute in [0, 120, 1439] {
            assert_eq!(usage.check(&Value::Null, minute * 60), Ok(None));
            assert_eq!(
                usage.check(
                    &json!({"window":{"startMinute":120,"endMinute":120}}),
                    minute * 60
                ),
                Ok(None)
            );
        }
    }
}
