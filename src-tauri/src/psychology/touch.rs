//! Short-lived touch state. Used by both an opening and the isolated replay.
//! Only confirmed gesture edges reach this code. The clock and draw belong to
//! the caller so replay never consults the live owner or consumes its RNG.
use super::Snapshot;
use crate::social::Temperament;
use serde_json::{json, Value};

#[derive(Clone, Debug, Default)]
pub struct Touch {
    serial: u64,
    active: Option<Round>,
}

#[derive(Clone, Debug, Default)]
struct Round {
    last: u64,
    until: u64,
    count: u32,
    quick: u32,
    comfort: u8,
    mood: Option<&'static str>,
    locked: bool,
    shortened: bool,
}

pub fn fixed(snapshot: &Snapshot, key: &str) -> bool {
    match snapshot.local["overrides"][key]["mode"].as_str() {
        Some(mode) => mode != "relative",
        None => snapshot
            .module
            .as_ref()
            .is_some_and(|m| !m["behavior"][key].is_null()),
    }
}

fn value(input: &Value, key: &str) -> f64 {
    input[key].as_f64().unwrap_or_default()
}

struct Settings {
    patience: u32,
    anger: f64,
    cling: f64,
    calm: u64,
    comfort: u8,
}

fn settings(quick: u32, mind: &Value, module: &Value, snapshot: &Snapshot) -> Settings {
    if !snapshot.enabled {
        return Settings {
            patience: 13,
            anger: 0.,
            cling: 0.,
            calm: 60_000,
            comfort: 2,
        };
    }
    let base = &module["behavior"];
    let emotion = &mind["emotion"];
    let urgency = (quick.saturating_sub(1) as f64 / 8.).min(1.);
    let pressure =
        0.2 * urgency + 0.0035 * value(emotion, "anger") - 0.0015 * value(&mind["mood"], "valence");
    let mut patience = base["patience"].as_f64().unwrap_or(13.);
    if !fixed(snapshot, "patience") && patience > 0. {
        patience = (patience * (1. - pressure * 0.5)).round().clamp(5., 24.);
    }
    let adjust = |key: &str, delta: f64| {
        (value(base, key) + if fixed(snapshot, key) { 0. } else { delta }).clamp(0., 1.)
    };
    Settings {
        patience: patience as u32,
        anger: adjust("anger", pressure),
        cling: adjust(
            "cling",
            (value(emotion, "affection") - value(emotion, "fear")) / 250.,
        ),
        calm: base["calmMs"].as_f64().unwrap_or(60_000.) as u64,
        comfort: base["comfort"].as_f64().unwrap_or(2.) as u8,
    }
}

fn terminal(draw: f64, cfg: &Settings, legacy: Option<Temperament>) -> &'static str {
    if let Some(temperament) = legacy {
        if draw >= 0.8 {
            return "angry";
        }
        if draw >= 0.6 {
            return "clingy";
        }
        return match temperament {
            Temperament::Brave => "angry",
            Temperament::Playful => "clingy",
            _ => "upset",
        };
    }
    if draw < cfg.anger {
        "angry"
    } else if draw < 1. - (1. - cfg.anger) * cfg.cling {
        "upset"
    } else {
        "clingy"
    }
}

impl Touch {
    pub fn clear(&mut self) {
        self.active = None;
    }

    #[allow(clippy::too_many_arguments)]
    pub fn feed(
        &mut self,
        now: u64,
        kind: &str,
        mind: &Value,
        module: &Value,
        snapshot: &Snapshot,
        temperament: Temperament,
        draw: impl FnOnce() -> f64,
    ) -> Option<Value> {
        let poke = match kind {
            "touch.poke.confirmed" => true,
            "touch.soothe.confirmed" | "pet.head" => false,
            _ => return None,
        };
        let mut r = self
            .active
            .take()
            .filter(|r| now >= r.last && now < r.until)
            .unwrap_or_default();
        let before = r.mood;
        if poke {
            if r.count == 0 {
                self.serial += 1;
            }
            r.quick = if now - r.last <= 650 {
                r.quick.saturating_add(1)
            } else {
                1
            };
            r.last = now;
            r.count = r.count.saturating_add(1);
            r.comfort = 0;
        } else if r.mood.is_none() {
            return None;
        }
        let cfg = settings(r.quick, mind, module, snapshot);
        if !poke {
            let left = r.until - now;
            if cfg.comfort > 0 {
                r.comfort += 1;
                if r.comfort >= cfg.comfort || left <= 1_500 {
                    r.mood = Some("soothed");
                    r.until = now + 800;
                    r.count = 0;
                } else {
                    r.until = now + (left / 2).min(8_000);
                    r.shortened = true;
                }
            }
        } else if !r.locked {
            let n = cfg.patience;
            if n == 0 || cfg.calm == 0 {
                return None;
            }
            let curious = (3 * n).div_ceil(13);
            let weary = (6 * n).div_ceil(13);
            let until = now
                + if r.count < curious {
                    5_000
                } else if r.count < n {
                    20_000
                } else {
                    cfg.calm
                };
            r.until = if r.shortened {
                r.until.min(until)
            } else {
                until
            };
            if r.count >= n {
                r.locked = true;
                r.mood = Some(terminal(
                    draw(),
                    &cfg,
                    (!snapshot.enabled).then_some(temperament),
                ));
            } else if r.count >= weary {
                r.mood = Some("weary");
            } else if r.count >= curious && r.mood.is_none() {
                r.mood = Some("curious");
            }
        }
        let reply = json!({
            "round":self.serial,"count":r.count,"quick":r.quick,"mood":r.mood,
            "remainingMs":r.until-now,"announce":before!=r.mood,
            "locked":r.locked,"anger":cfg.anger,"intensity":r.quick.min(9).saturating_mul(12).min(100)
        });
        if r.count != 0 {
            self.active = Some(r);
        }
        Some(reply)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    const POKE: &str = "touch.poke.confirmed";
    const SOOTHE: &str = "touch.soothe.confirmed";

    fn exact() -> Snapshot {
        Snapshot {
            enabled: true,
            module: Some(
                json!({"behavior":{"patience":7,"anger":0.85,"cling":0.35,"calmMs":40_000,"comfort":4}}),
            ),
            ..Snapshot::default()
        }
    }

    fn feed(t: &mut Touch, now: u64, kind: &str, cfg: &Snapshot) -> Value {
        t.feed(
            now,
            kind,
            &Value::Null,
            cfg.module.as_ref().unwrap_or(&Value::Null),
            cfg,
            Temperament::Brave,
            || 0.4,
        )
        .unwrap_or_default()
    }

    #[test]
    fn exact_thresholds_and_one_draw_per_terminal() {
        let cfg = exact();
        for (draw, mood) in [
            (0.849, "angry"),
            (0.85, "upset"),
            (0.94749, "upset"),
            (0.94751, "clingy"),
        ] {
            let mut t = Touch::default();
            let mut draws = 0;
            for i in 1..=30 {
                let row = t
                    .feed(
                        i * 100,
                        POKE,
                        &json!({"emotion":{"anger":100}}),
                        cfg.module.as_ref().unwrap(),
                        &cfg,
                        Temperament::Brave,
                        || {
                            draws += 1;
                            draw
                        },
                    )
                    .unwrap();
                assert_eq!(
                    row["mood"].as_str(),
                    match i {
                        1 => None,
                        2 | 3 => Some("curious"),
                        4..=6 => Some("weary"),
                        _ => Some(mood),
                    }
                );
                assert_eq!(row["announce"], matches!(i, 2 | 4 | 7));
                if i >= 7 {
                    assert_eq!(row["remainingMs"], 40_700 - i * 100);
                }
            }
            assert_eq!(draws, 1);
        }
    }

    #[test]
    fn cadence_and_expiry_are_per_original_even_without_recipe() {
        let cfg = Snapshot::default();
        let (mut a, mut b) = (Touch::default(), Touch::default());
        for i in 1..=13 {
            let at = i * 100 + if i > 5 { 17_900 } else { 0 };
            let row = feed(&mut a, at, POKE, &cfg);
            assert_eq!(row["count"], i);
            assert_eq!(row["quick"], if i <= 5 { i } else { i - 5 });
            assert_eq!(
                row["remainingMs"],
                if i < 3 {
                    5000
                } else if i < 13 {
                    20000
                } else {
                    60000
                }
            );
            assert_eq!(
                row["mood"].as_str(),
                match i {
                    1 | 2 => None,
                    3..=5 => Some("curious"),
                    6..=12 => Some("weary"),
                    _ => Some("angry"),
                }
            );
            if i == 3 {
                assert_eq!(feed(&mut b, at, POKE, &cfg)["count"], 1);
            }
        }
        assert_eq!(feed(&mut a, 79_000, POKE, &cfg)["remainingMs"], 200);
        assert_eq!(feed(&mut a, 79_200, POKE, &cfg)["round"], 2);
        assert_eq!(feed(&mut b, 5_300, POKE, &cfg)["count"], 1);
        b.clear();
        assert_eq!(feed(&mut b, 5_301, POKE, &cfg)["count"], 1);
    }

    #[test]
    fn soothe_never_revives_a_shortened_deadline_or_crosses_rounds() {
        let cfg = exact();
        let mut t = Touch::default();
        for i in 1..=7 {
            feed(&mut t, i * 100, POKE, &cfg);
        }
        assert_eq!(feed(&mut t, 1_000, SOOTHE, &cfg)["remainingMs"], 8_000);
        assert_eq!(feed(&mut t, 1_200, POKE, &cfg)["remainingMs"], 7_800);
        assert_eq!(feed(&mut t, 7_500, SOOTHE, &cfg)["mood"], "soothed");
        assert!(feed(&mut t, 7_501, SOOTHE, &cfg).is_null());
        assert_eq!(feed(&mut t, 7_600, POKE, &cfg)["round"], 2);
    }

    #[test]
    fn fresh_round_has_no_mood_during_the_previous_soothing_pose() {
        // Keep the legacy sleeve/head replay aligned with the real native clock.
        let mut t = Touch::default();
        let cfg = Snapshot::default();
        for ms in [0, 100] {
            assert!(feed(&mut t, ms, POKE, &cfg)["mood"].is_null());
        }
        assert_eq!(feed(&mut t, 200, POKE, &cfg)["mood"], "curious");
        assert_eq!(feed(&mut t, 300, SOOTHE, &cfg)["announce"], false);
        let soothed = feed(&mut t, 400, SOOTHE, &cfg);
        assert_eq!(soothed["round"], 1);
        assert_eq!(soothed["mood"], "soothed");
        assert_eq!(soothed["remainingMs"], 800);
        let fresh = feed(&mut t, 600, POKE, &cfg);
        assert_eq!(fresh["round"], 2);
        assert_eq!(fresh["count"], 1);
        assert!(fresh["mood"].is_null());
        assert_eq!(fresh["announce"], false);
        assert!(feed(&mut t, 1200, POKE, &cfg)["mood"].is_null());
        assert_eq!(feed(&mut t, 1200, POKE, &cfg)["mood"], "curious");
    }

    #[test]
    fn pressure_changes_only_unpinned_responses() {
        let cfg = Snapshot {
            enabled: true,
            ..Default::default()
        };
        let module = exact().module.unwrap();
        let angry = json!({"emotion":{"anger":90}});
        let calm = settings(1, &Value::Null, &module, &cfg);
        let tense = settings(8, &angry, &module, &cfg);
        assert!(tense.patience < calm.patience && tense.anger > calm.anger);
        assert_eq!(settings(8, &angry, &module, &exact()).anger, 0.85);
    }
}
