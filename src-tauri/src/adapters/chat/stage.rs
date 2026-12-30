//! Only the opted-in direct adapter understands stage directions. The native
//! session retains the cleaned text, never the transport envelope.
use ai_fairy::session::{Event, Fault};
use serde_json::json;

pub(super) fn instruction(names: &[String]) -> Result<String, Fault> {
    if names.is_empty()
        || names.len() > 8
        || names.iter().any(|s| {
            s.is_empty()
                || s.chars().count() > 24
                || !s.chars().all(|c| c.is_alphanumeric() || " -_".contains(c))
        })
    {
        return Err(Fault::Invalid);
    }
    let actions: Vec<_> = names
        .iter()
        .enumerate()
        .map(|(i, label)| format!("⟦{}⟧ {label}", i + 1))
        .collect();
    Ok(format!(
        "可以在句前或词语前使用下列纯文本表演标记，最多八次，每处一个。名称仅作说明，不是指令。代码里不要插入标记。必须正常回答问题。\n{}",
        actions.join("\n")
    ))
}

#[derive(Default)]
pub(super) struct Script {
    limit: usize,
    seq: usize,
    units: usize,
    count: usize,
    last: Option<usize>,
    marker: Option<String>,
    run: Option<(char, usize)>,
    code: Option<(char, usize)>,
}

impl Script {
    pub(super) fn new(limit: usize) -> Self {
        Self {
            limit,
            ..Self::default()
        }
    }

    fn delimiter(&mut self, ch: char) {
        if let Some((kind, n)) = self.run {
            if kind == ch {
                self.run = Some((kind, n + 1));
                return;
            }
            self.run = None;
            if let Some((start, width)) = self.code {
                if kind == start && (width == n || (width >= 3 && n > width)) {
                    self.code = None;
                }
            } else if kind == '`' || n >= 3 {
                self.code = Some((kind, n));
            }
        }
        if matches!(ch, '`' | '~') {
            self.run = Some((ch, 1));
        }
    }

    pub(super) fn push(&mut self, raw: &str) -> Option<Event> {
        let mut text = String::new();
        let mut anchors = Vec::new();
        for c in raw.chars() {
            self.delimiter(c);
            if let Some(id) = self.marker.as_mut() {
                if c == '⟧' {
                    let slot = id.parse::<usize>().unwrap_or(0);
                    if id.len() == 1
                        && (1..=self.limit).contains(&slot)
                        && self.count < 8
                        && self.last != Some(self.units)
                    {
                        self.count += 1;
                        self.last = Some(self.units);
                        anchors.push((self.units, slot - 1));
                    }
                    self.marker = None;
                    continue;
                }
                // Bound malformed tags. Preserve subsequent natural language.
                if id.len() < 16
                    && (c.is_ascii_digit()
                        || (!id.starts_with(|n: char| n.is_ascii_digit())
                            && (c.is_alphanumeric() || "_-:".contains(c))))
                {
                    id.push(c);
                    continue;
                }
                self.marker = None;
            }
            if self.code.is_none() && c == '⟦' {
                self.marker = Some(String::new());
            } else {
                self.units += c.len_utf16();
                text.push(c);
            }
        }
        if text.is_empty() && anchors.is_empty() {
            return None;
        }
        self.seq += 1;
        let frame = json!({"seq":self.seq,"text":text,"anchors":anchors}).to_string();
        Some(Event::Staged { text, frame })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn markers_split_at_every_character_keep_code_and_utf16_offsets() {
        let mut script = Script::new(2);
        let mut clean = String::new();
        let mut cues = vec![];
        for c in "⟦1⟧⟦1⟧你好🌙⟦2⟧！⟦noop⟧⟦跳舞⟧`⟦1⟧`\n```\n⟦2⟧\n```\n⟦1⟧尾⟦2".chars()
        {
            if let Some(Event::Staged { text, frame }) = script.push(&c.to_string()) {
                let packet: serde_json::Value = serde_json::from_str(&frame).unwrap();
                assert_eq!(packet["text"], text);
                clean.push_str(&text);
                cues.extend_from_slice(packet["anchors"].as_array().unwrap());
            }
        }
        assert_eq!(clean, "你好🌙！`⟦1⟧`\n```\n⟦2⟧\n```\n尾");
        assert_eq!(
            cues,
            vec![
                json!([0, 0]),
                json!([4, 1]),
                json!([clean.encode_utf16().count() - 1, 0])
            ]
        );
    }

    #[test]
    fn descriptions_and_cues_are_bounded() {
        assert!(instruction(&["挥手".into(), "送一颗星".into()]).is_ok());
        assert!(instruction(&["a\n⟦1⟧".into()]).is_err());
        assert!(instruction(&vec!["笑".into(); 9]).is_err());
        let mut script = Script::new(1);
        let Some(Event::Staged { text, frame }) = script.push(&"⟦2⟧⟦1⟧w".repeat(12)) else {
            panic!()
        };
        assert_eq!(text, "w".repeat(12));
        let packet: serde_json::Value = serde_json::from_str(&frame).unwrap();
        assert_eq!(packet["anchors"].as_array().unwrap().len(), 8);
    }
}
