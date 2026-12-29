//! The workbench and pack schemas intentionally do not include these types.
use super::{random_id, CONFLICT};
use serde::{Deserialize, Serialize};

const MAX_REVISION: u64 = (1 << 53) - 1;
pub(super) const MAX_FACTS: usize = 128;
const INVALID: &str = "请检查人设、主题、标签和事实长度，事实须为 1 至 200 字";

#[derive(Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct Persona {
    pub address: String,
    pub relationship: String,
    pub personality: String,
    pub style: String,
    pub boundaries: String,
    pub instructions: String,
    pub examples: String,
}

fn valid(value: &str, limit: usize) -> bool {
    value.chars().count() <= limit
        && !value
            .chars()
            .any(|c| c.is_control() && !matches!(c, '\t' | '\n' | '\r'))
}

impl Persona {
    fn validate(&self) -> Result<(), String> {
        if !valid(&self.address, 64)
            || !valid(&self.relationship, 128)
            || !valid(&self.personality, 500)
            || !valid(&self.style, 500)
            || !valid(&self.boundaries, 500)
            || !valid(&self.instructions, 1000)
            || !valid(&self.examples, 1000)
        {
            return Err(INVALID.into());
        }
        Ok(())
    }
}

#[derive(Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) enum Source {
    Manual,
    User,
}

#[derive(Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct Fact {
    pub id: String,
    pub topic: String,
    pub text: String,
    pub tags: Vec<String>,
    pub source: Source,
    pub pinned: bool,
    pub updated_at: u64,
    pub expires_at: Option<u64>,
}

#[derive(Clone, Default, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Snapshot {
    pub pet_id: String,
    pub session_only: bool,
    pub revision: u64,
    pub persona_revision: u64,
    pub memory_revision: u64,
    pub space_id: String,
    pub enabled: bool,
    pub persona: Persona,
    pub facts: Vec<Fact>,
    // The local reference is never accepted from IPC or an asset.
    #[serde(skip)]
    pub(super) persona_ref: String,
}

#[derive(Deserialize)]
#[serde(
    tag = "type",
    rename_all = "camelCase",
    rename_all_fields = "camelCase",
    deny_unknown_fields
)]
pub(crate) enum Edit {
    Persona {
        persona: Persona,
    },
    Fresh {
        persona: Persona,
    },
    NewSpace {},
    Enabled {
        enabled: bool,
    },
    Put {
        enable: Option<bool>,
        id: Option<String>,
        topic: String,
        text: String,
        tags: Vec<String>,
        source: Source,
        pinned: bool,
        expires_at: Option<u64>,
    },
    Delete {
        id: String,
    },
    Clear {},
}

impl Snapshot {
    pub(super) fn empty(id: &str, session_only: bool) -> Self {
        Self {
            pet_id: id.into(),
            session_only,
            ..Self::default()
        }
    }

    fn renew_space(&mut self) -> Result<(), String> {
        self.space_id = random_id()?;
        self.enabled = false;
        self.facts.clear();
        Ok(())
    }

    pub(super) fn apply(&mut self, revision: u64, edit: Edit) -> Result<(), String> {
        if self.revision != revision || revision >= MAX_REVISION {
            return Err(CONFLICT.into());
        }
        if self.revision == 0 {
            self.persona_ref = random_id()?;
            self.space_id = random_id()?;
        }
        let changes_facts = !matches!(edit, Edit::Persona { .. });
        match edit {
            Edit::Persona { persona } => {
                persona.validate()?;
                self.persona = persona;
                self.persona_revision += 1;
            }
            Edit::Fresh { persona } => {
                persona.validate()?;
                self.renew_space()?;
                self.persona_ref = random_id()?;
                self.persona = persona;
                self.persona_revision += 1;
            }
            Edit::NewSpace {} => self.renew_space()?,
            Edit::Enabled { enabled } => self.enabled = enabled,
            Edit::Delete { id } => {
                let index = self.facts.iter().position(|f| f.id == id).ok_or(CONFLICT)?;
                self.facts.remove(index);
            }
            Edit::Clear {} => self.facts.clear(),
            Edit::Put {
                enable,
                id,
                topic,
                text,
                tags,
                source,
                pinned,
                expires_at,
            } => {
                if enable == Some(true)
                    && self.memory_revision == 0
                    && source == Source::User
                    && id.is_none()
                {
                    self.enabled = true;
                }
                if !self.enabled {
                    return Err("本只精灵的长期记忆未开启".into());
                }
                let topic = topic.trim();
                let text = text.trim();
                if topic.is_empty()
                    || text.is_empty()
                    || !valid(topic, 64)
                    || !valid(text, 200)
                    || tags.len() > 12
                    || tags
                        .iter()
                        .any(|tag| tag.trim().is_empty() || !valid(tag, 32))
                    || expires_at.is_some_and(|t| t > MAX_REVISION)
                {
                    return Err(INVALID.into());
                }
                let index = id
                    .as_deref()
                    .map(|id| self.facts.iter().position(|f| f.id == id).ok_or(CONFLICT))
                    .transpose()?;
                if self.facts.iter().enumerate().any(|(i, f)| {
                    Some(i) != index
                        && (f.topic.to_lowercase() == topic.to_lowercase() || f.text == text)
                }) {
                    return Err("已有同主题或相同事实，请选择原条目纠正".into());
                }
                let fact = Fact {
                    id: match id {
                        Some(id) => id,
                        None => random_id()?,
                    },
                    topic: topic.into(),
                    text: text.into(),
                    tags,
                    source,
                    pinned,
                    expires_at,
                    updated_at: std::time::SystemTime::now()
                        .duration_since(std::time::UNIX_EPOCH)
                        .map_err(|_| "请检查本机时间")?
                        .as_millis() as u64,
                };
                if let Some(index) = index {
                    self.facts[index] = fact;
                } else if self.facts.len() < MAX_FACTS {
                    self.facts.push(fact);
                } else {
                    return Err("本只精灵的记忆已达 128 条，请先整理".into());
                }
            }
        }
        self.revision += 1;
        self.memory_revision += u64::from(changes_facts);
        Ok(())
    }
}
