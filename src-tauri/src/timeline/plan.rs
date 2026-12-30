//! Pure inspection. Only this module constructs a plan. The native host keeps
//! the plan, never accepting an executable plan back from a webview.
use crate::actions::{validate, Library, Segment, Step, MAX_PATH_MS, MAX_SLOTS};
use std::collections::{BTreeMap, BTreeSet};

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Actor {
    pub id: String,
    pub window: String,
    pub revision: u64,
    pub permitted: bool,
    /// Busy includes recording, sleep, direct manipulation and unavailable resources.
    pub busy: bool,
    pub capabilities: BTreeSet<String>,
    /// The adapter provides eligible variant counts after filtering by permission.
    pub variants: BTreeMap<String, u16>,
    pub contacts: BTreeSet<(String, String)>,
}

#[derive(Debug, PartialEq, Eq)]
pub enum Error {
    InvalidLibrary,
    InvalidSelection,
    Unsupported(String),
    UnknownAction,
    NeedsConfirmation,
    Stale,
    Occupied,
    Unavailable,
    InvalidTimeline,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Choice {
    pub chain: Vec<String>,
    pub variant: u16,
}

#[derive(Debug, Clone)]
pub struct Cue {
    pub step: Step,
    pub choice: Option<Choice>,
}

#[derive(Debug, Clone)]
pub struct Part {
    pub segment: Segment,
    pub slots: Vec<usize>,
    pub cues: Vec<Cue>,
}

impl Part {
    /// Sampling is side-effect free. Seeking cannot fire sounds or host commands.
    pub fn at(&self, ms: u32) -> impl Iterator<Item = &Cue> {
        self.cues.iter().filter(move |c| {
            let s = &c.step;
            ms < self.segment.duration_ms && s.at_ms <= ms && ms < s.at_ms + s.duration_ms
        })
    }
    /// The prop track represents a single shared object. A host-owned
    /// interval (no slot) represents flight.
    pub fn prop_at(&self, ms: u32) -> Option<Option<u8>> {
        self.at(ms)
            .find(|cue| cue.step.kind == "prop")
            .map(|cue| cue.step.slot)
    }
}

#[derive(Debug, Clone)]
pub struct Plan {
    pub(super) actors: Vec<Actor>,
    pub(super) parts: Vec<Part>,
    pub(super) revision: u64,
    pub(super) seed: u64,
    pub(super) action: String,
    pub(super) swapped: bool,
    pub(super) broadcast: bool,
    substitutions: usize,
}
impl Plan {
    pub fn roles(&self) -> &[Actor] {
        &self.actors
    }
    pub fn parts(&self) -> &[Part] {
        &self.parts
    }
    pub fn revision(&self) -> u64 {
        self.revision
    }
    pub fn seed(&self) -> u64 {
        self.seed
    }
    pub fn action(&self) -> &str {
        &self.action
    }
    pub fn broadcast(&self) -> bool {
        self.broadcast
    }
    pub fn needs_confirmation(&self) -> bool {
        self.substitutions > 0
    }
    pub fn swap_reason(&self) -> Option<&'static str> {
        self.swapped
            .then_some("按能力、接点与可用素材调整分工，优先使用原动作")
    }
}

fn choose(lib: &Library, actor: &Actor, step: &Step, seed: u64) -> Result<Option<Choice>, Error> {
    let Some(mut id) = step.action.as_deref() else {
        return if step.kind == "body" {
            Err(Error::InvalidTimeline)
        } else {
            Ok(None)
        };
    };
    let mut chain = Vec::new();
    loop {
        let atom = lib
            .atoms
            .iter()
            .find(|a| a.id == id)
            .ok_or(Error::UnknownAction)?;
        chain.push(id.to_owned());
        let count = actor.variants.get(id).copied().unwrap_or(0);
        let exact = step.marker.as_ref().is_none_or(|marker| {
            atom.markers.iter().any(|m| m.id == *marker)
                && actor.contacts.contains(&(id.to_owned(), marker.clone()))
        });
        if count > 0
            && exact
            && atom
                .capabilities
                .iter()
                .all(|cap| actor.capabilities.contains(cap))
        {
            return Ok(Some(Choice {
                chain,
                variant: (seed % u64::from(count)) as u16,
            }));
        }
        id = atom
            .fallback
            .as_deref()
            .ok_or_else(|| Error::Unsupported(format!("{}: {}", actor.id, chain.join(" → "))))?;
    }
}

fn compile(
    lib: &Library,
    segment: &Segment,
    actors: &[Actor],
    seed: u64,
) -> Result<(Part, usize), Error> {
    let mut slots = BTreeSet::new();
    let mut cues = Vec::new();
    let mut substitutions = 0;
    let mut props = Vec::new();
    for (index, step) in segment.steps.iter().enumerate() {
        if step.duration_ms == 0 || step.at_ms >= segment.duration_ms {
            return Err(Error::InvalidTimeline);
        }
        if step.kind == "prop" {
            let end = step.at_ms + step.duration_ms;
            if props.iter().any(|&(a, b)| a < end && step.at_ms < b) {
                return Err(Error::InvalidTimeline);
            }
            props.push((step.at_ms, end));
        }
        let choice = if let Some(slot) = step.slot {
            let actor = &actors[slot as usize];
            let variant_seed = seed
                .wrapping_mul(6364136223846793005)
                .wrapping_add(index as u64)
                .rotate_right(11)
                ^ u64::from(slot);
            let result = if !matches!(step.kind.as_str(), "body" | "prop" | "dialogue")
                && !actor.capabilities.contains(&step.kind)
            {
                Err(Error::Unsupported(step.kind.clone()))
            } else {
                choose(lib, actor, step, variant_seed)
            };
            let choice = match result {
                Ok(value) => value,
                Err(Error::Unsupported(_)) if step.optional => {
                    substitutions += 1;
                    continue;
                }
                Err(error) => return Err(error),
            };
            slots.insert(slot as usize);
            if choice.as_ref().is_some_and(|c| c.chain.len() > 1) {
                substitutions += 1
            }
            choice
        } else if matches!(step.kind.as_str(), "prop" | "host") && step.action.is_none() {
            None
        } else {
            return Err(Error::InvalidTimeline);
        };
        cues.push(Cue {
            step: step.clone(),
            choice,
        });
    }
    if slots.is_empty() {
        return Err(Error::InvalidTimeline);
    }
    Ok((
        Part {
            segment: segment.clone(),
            slots: slots.into_iter().collect(),
            cues,
        },
        substitutions,
    ))
}

fn segments(lib: &Library, id: &str, n: usize) -> Result<Vec<Segment>, Error> {
    if let Some(c) = lib.composites.iter().find(|c| c.id == id) {
        if usize::from(c.slots) != n {
            return Err(Error::InvalidSelection);
        }
        let mut seen = BTreeSet::new();
        for s in &c.segments {
            if !seen.insert(&s.id)
                || s.next.iter().filter(|t| t.when.is_none()).count() > 1
                || s.next.iter().any(|t| {
                    !c.segments.iter().any(|target| {
                        target.id == t.id && target.start_ms >= s.start_ms + s.duration_ms
                    })
                })
            {
                return Err(Error::InvalidTimeline);
            }
        }
        if c.segments.first().is_none_or(|s| s.start_ms != 0) {
            return Err(Error::InvalidTimeline);
        }
        return Ok(c.segments.clone());
    }
    let a = lib
        .atoms
        .iter()
        .find(|a| a.id == id)
        .ok_or(Error::UnknownAction)?;
    if (n > 1 && !a.broadcast) || a.required_slots.unwrap_or(1) != 1 {
        return Err(Error::InvalidSelection);
    }
    Ok(vec![Segment {
        id: "single".into(),
        start_ms: 0,
        duration_ms: a.duration_ms,
        next: vec![],
        choice: None,
        steps: (0..n)
            .map(|i| Step {
                id: format!("actor{i}"),
                at_ms: 0,
                duration_ms: a.duration_ms,
                kind: "body".into(),
                action: Some(id.into()),
                marker: None,
                slot: Some(i as u8),
                optional: false,
                text: None,
                prop: None,
                route: None,
            })
            .collect(),
    }])
}

/// Selection order breaks ties. Locked slots retain their original identity.
pub fn inspect(
    library: &Library,
    id: &str,
    selected: &[Actor],
    locked: &[usize],
    seed: u64,
) -> Result<Plan, Error> {
    let n = selected.len();
    if !(1..=usize::from(MAX_SLOTS)).contains(&n)
        || locked.iter().any(|&i| i >= n)
        || selected
            .iter()
            .map(|a| &a.id)
            .collect::<BTreeSet<_>>()
            .len()
            != n
    {
        return Err(Error::InvalidSelection);
    }
    if selected
        .iter()
        .any(|a| a.busy || !a.permitted || a.id.is_empty() || a.window.is_empty())
    {
        return Err(Error::Unavailable);
    }
    let lib = validate(library.clone()).map_err(|_| Error::InvalidLibrary)?;
    let segments = segments(&lib, id, n)?;
    let used: BTreeSet<_> = segments
        .iter()
        .flat_map(|s| s.steps.iter().filter_map(|step| step.slot))
        .collect();
    if used.len() != n {
        return Err(Error::InvalidSelection);
    }
    let mut best: Result<Plan, Error> = Err(Error::InvalidTimeline);
    for order in [
        [0, 1, 2],
        [0, 2, 1],
        [1, 0, 2],
        [1, 2, 0],
        [2, 0, 1],
        [2, 1, 0],
    ] {
        if order[n..] != [0, 1, 2][n..] || locked.iter().any(|&i| order[i] != i) {
            continue;
        }
        let actors: Vec<_> = order[..n].iter().map(|&i| selected[i].clone()).collect();
        let mut substitutions = 0;
        let compiled = segments
            .iter()
            .map(|s| {
                if s.start_ms + s.duration_ms > MAX_PATH_MS {
                    return Err(Error::InvalidTimeline);
                }
                let (part, count) = compile(&lib, s, &actors, seed)?;
                substitutions += count;
                Ok(part)
            })
            .collect::<Result<Vec<_>, _>>();
        match compiled {
            Ok(parts)
                if best
                    .as_ref()
                    .ok()
                    .is_none_or(|p| p.substitutions > substitutions) =>
            {
                best = Ok(Plan {
                    actors,
                    parts,
                    revision: lib.revision,
                    seed,
                    action: id.into(),
                    swapped: order != [0, 1, 2],
                    broadcast: n > 1 && lib.atoms.iter().any(|a| a.id == id),
                    substitutions,
                });
                if substitutions == 0 {
                    break;
                }
            }
            Err(e) if best.is_err() && order == [0, 1, 2] => best = Err(e),
            _ => (),
        }
    }
    best
}
