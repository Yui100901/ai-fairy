//! Read-only, local projection for optional direct-chat tone. The caller
//! supplies field preferences, never values, labels or a prompt.
use super::{project, Activity, Mind, Snapshot};
use serde::{Deserialize, Serialize};

#[derive(Deserialize, Clone, Copy)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Options {
    public_trait: bool,
    feelings: u8,
    visible_event: bool,
    trait_first: bool,
    neutral_if_empty: bool,
    max_chars: usize,
}

/// Safe for diagnostics. No text, subjects or intensity values.
#[derive(Default, Clone, Copy, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Categories {
    pub public_trait: bool,
    pub feelings: u8,
    pub visible_event: bool,
}

/// Native-only. Keep the original's identity and both revisions attached
/// until a ticket has been consumed. This type cannot be supplied over IPC.
pub struct Projection {
    owner: String,
    stamp: (u64, u64),
    text: String,
    categories: Categories,
}

impl Projection {
    pub fn belongs_to(&self, owner: &str) -> bool {
        self.owner == owner
    }

    pub fn stamp(&self) -> (u64, u64) {
        self.stamp
    }

    pub fn text(&self) -> &str {
        &self.text
    }

    pub fn into_summary(self) -> (String, Categories) {
        (self.text, self.categories)
    }
}

enum Term {
    Trait(&'static str),
    Feeling(String),
    Event(&'static str),
}

fn adjective(recipe: &serde_json::Value) -> Option<Term> {
    // Public recipe only. Local trait locks and growth offsets are private.
    for (key, low, high) in [
        ("courage", "谨慎", "勇敢"),
        ("extraversion", "内向", "外向"),
        ("activity", "安静", "活泼"),
        ("sensitivity", "沉稳", "敏感"),
    ] {
        if let Some(value) = recipe["traits"][key].as_f64() {
            if value <= 30. || value >= 70. {
                return Some(Term::Trait(if value <= 30. { low } else { high }));
            }
        }
    }
    None
}

fn feelings(state: &Mind, limit: u8) -> impl Iterator<Item = Term> {
    let mut ranked = Vec::new();
    for (key, word) in [
        ("fear", "紧张"),
        ("joy", "开心"),
        ("anger", "生气"),
        ("surprise", "惊讶"),
        ("sadness", "难过"),
        ("curiosity", "好奇"),
        ("affection", "亲近"),
        ("embarrassment", "害羞"),
        ("boredom", "无聊"),
        ("jealousy", "吃醋"),
    ] {
        if let Some(&value) = state.emotion.get(key).filter(|&&v| v >= 15.) {
            ranked.push((value, word));
        }
    }
    ranked.sort_by(|a, b| b.0.total_cmp(&a.0));
    ranked.into_iter().take(limit.into()).map(|(value, word)| {
        let level = if value >= 70. {
            "很"
        } else if value >= 40. {
            "比较"
        } else {
            "有些"
        };
        Term::Feeling(format!("{level}{word}"))
    })
}

pub fn describe(
    owner: &str,
    config: &Snapshot,
    state: Option<&Mind>,
    now: u64,
    options: Options,
) -> Option<Projection> {
    let recipe = config.module.as_ref()?;
    if !config.enabled
        || config.problem.is_some()
        || owner.is_empty()
        || state.is_some_and(|s| {
            s.owner != owner || s.revision != config.revision || s.paused || now < s.at
        })
        || options.feelings > 2
        || !(6..=40).contains(&options.max_chars)
    {
        return None;
    }

    let mut terms = Vec::with_capacity(4);
    if options.public_trait && options.trait_first {
        terms.extend(adjective(recipe));
    }
    if let Some(s) = state.filter(|_| options.feelings > 0) {
        // Use the signed source ledger, including saturation. Activity only
        // affects needs, which are never eligible for this projection.
        let current = project(s, recipe, now, Activity::Awake);
        terms.extend(feelings(&current, options.feelings));
    }
    if options.public_trait && !options.trait_first {
        terms.extend(adjective(recipe));
    }
    if options.visible_event {
        terms.extend(state.and_then(|s| s.visible_event(now)).map(Term::Event));
    }

    let mut text = String::new();
    let mut used = 0;
    let mut categories = Categories::default();
    for term in terms {
        let word = match &term {
            Term::Trait(v) | Term::Event(v) => *v,
            Term::Feeling(v) => v.as_str(),
        };
        let len = word.chars().count() + usize::from(!text.is_empty());
        if used + len > options.max_chars {
            continue;
        }
        if !text.is_empty() {
            text.push('，');
        }
        used += len;
        text.push_str(word);
        match term {
            Term::Trait(_) => categories.public_trait = true,
            Term::Feeling(_) => categories.feelings += 1,
            Term::Event(_) => categories.visible_event = true,
        }
    }
    // An empty projection means no selected categories are available.
    // The approval layer can distinguish this from a disabled profile.
    if text.is_empty() && options.neutral_if_empty {
        text.push_str("情绪平稳");
    }
    Some(Projection {
        owner: owner.into(),
        stamp: (config.revision, state.map_or(0, |s| s.version)),
        text,
        categories,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::psychology::state::{initial, Host, MindEvent};
    use serde_json::json;

    fn model() -> Snapshot {
        Snapshot {
            enabled: true,
            revision: 2,
            module: Some(json!({
                "id":"private-template", "traits":{"courage":10,"activity":90},
                "appraisal":[{"id":"private-rule","on":"lift.shake.confirmed","effects":[
                    {"field":"emotion.fear","delta":60},
                    {"field":"emotion.joy","delta":20},
                    {"field":"emotion.surprise","delta":70}
                ]}]
            })),
            local: json!({"traits":{"courage":95}}),
            ..Snapshot::default()
        }
    }

    fn options() -> Options {
        Options {
            public_trait: true,
            feelings: 2,
            visible_event: true,
            trait_first: true,
            neutral_if_empty: false,
            max_chars: 24,
        }
    }

    fn event(host: &mut Host, config: &Snapshot, kind: &str, subject: &str) {
        let mut event = MindEvent::new("private-pet", kind, subject, 0);
        event.subject = Some(subject.into());
        host.report(&event, config.module.as_ref().unwrap(), 2, 0, &json!({}))
            .unwrap();
    }

    #[test]
    fn only_admitted_words_and_categories_leave_the_original() {
        let config = model();
        let mut host = Host::default();
        event(
            &mut host,
            &config,
            "lift.shake.confirmed",
            "private-partner",
        );
        let state = host.current("private-pet");
        let read = |now, options| describe("private-pet", &config, state, now, options).unwrap();
        let full = read(0, options());
        assert_eq!(full.text(), "谨慎，很惊讶，比较紧张，刚被晃动");
        assert!(full.belongs_to("private-pet"));
        assert_eq!(full.stamp(), (2, 1));
        assert_eq!(
            serde_json::to_value(full.into_summary().1).unwrap(),
            json!({"publicTrait":true,"feelings":2,"visibleEvent":true})
        );
        assert!(!read(3001, options()).categories.visible_event);
        let short = Options {
            max_chars: 6,
            trait_first: false,
            ..options()
        };
        assert_eq!(read(15_000, short).text(), "有些紧张");
        assert_eq!(
            read(
                15_000,
                Options {
                    trait_first: true,
                    ..short
                }
            )
            .text(),
            "谨慎"
        );
        assert_eq!(state.unwrap().at, 0);
        assert_eq!(state.unwrap().emotion["fear"], 60.);
        event(&mut host, &config, "work.started", "private-task");
        let work = describe(
            "private-pet",
            &config,
            host.current("private-pet"),
            0,
            options(),
        )
        .unwrap();
        assert_eq!(work.text(), "谨慎，很惊讶，比较紧张");
    }

    #[test]
    fn decay_uses_both_signed_sources_even_when_visible_intensity_clips() {
        let config = model();
        let mut host = Host::default();
        event(&mut host, &config, "lift.shake.confirmed", "first");
        event(&mut host, &config, "lift.shake.confirmed", "second");
        let state = host.current("private-pet");
        assert_eq!(state.unwrap().emotion["fear"], 100.);
        let limit = Options {
            public_trait: false,
            feelings: 1,
            ..options()
        };
        // 120 * 2^(-10/15) > 70. Decaying the clipped 100 would yield 63.
        let later = describe("private-pet", &config, state, 10_000, limit).unwrap();
        assert_eq!(later.text(), "很紧张");
    }

    #[test]
    fn rejects_invalid_sources_and_unrequested_fields() {
        let config = model();
        let mut state = initial("a", config.module.as_ref().unwrap(), 2, 1);
        assert!(describe("b", &config, Some(&state), 1, options()).is_none());
        assert!(describe("a", &config, Some(&state), 0, options()).is_none());
        state.paused = true;
        assert!(describe("a", &config, Some(&state), 1, options()).is_none());
        state.paused = false;
        state.revision = 3;
        assert!(describe("a", &config, Some(&state), 1, options()).is_none());
        assert!(describe("a", &Snapshot::default(), None, 0, options()).is_none());
        let read = |o| describe("a", &config, None, 0, o);
        assert!(read(Options {
            feelings: 3,
            ..options()
        })
        .is_none());
        assert!(read(Options {
            max_chars: 41,
            ..options()
        })
        .is_none());
        let empty = Options {
            public_trait: false,
            ..options()
        };
        assert!(read(empty).unwrap().text().is_empty());
        assert_eq!(
            read(Options {
                neutral_if_empty: true,
                ..empty
            })
            .unwrap()
            .text(),
            "情绪平稳"
        );
        assert!(serde_json::from_value::<Options>(json!({
            "publicTrait":true,"feelings":2,"visibleEvent":true,"traitFirst":true,
            "neutralIfEmpty":true,"maxChars":24,"emotion":{"fear":100}
        }))
        .is_err());
    }
}
