//! One review and at most one transfer in the house. Only hashes remain
//! between preview and confirmation. A chat portrait token is never accepted.
use super::{
    schema::{Pose, View},
    Scope,
};
use crate::core::chat::{keyring, photo};
use ai_fairy::session::Fault;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{
    sync::Mutex,
    time::{Duration, Instant},
};
use tokio::sync::oneshot;

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct Capture {
    pub(super) pose: Pose,
    pub(super) png: String,
}

#[derive(Serialize)]
pub(crate) struct Preview {
    pub(super) images: Vec<String>,
    pub(super) token: String,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct Confirm {
    pub(super) token: String,
    pub(super) images: Vec<String>,
    pub(super) permitted: bool,
    pub(super) confirmed: bool,
}

struct Ticket {
    scope: Scope,
    poses: Vec<Pose>,
    digests: Vec<[u8; 32]>,
    issued: Instant,
}

enum Phase {
    Review(Box<Ticket>),
    Running(oneshot::Sender<()>),
}

struct Slot {
    token: String,
    phase: Phase,
}

#[derive(Default)]
pub(crate) struct Jobs {
    preparing: Mutex<()>,
    slot: Mutex<Option<Slot>>,
}

fn digest(png: &str) -> [u8; 32] {
    Sha256::digest(png.as_bytes()).into()
}

impl Jobs {
    pub(super) fn issue(&self, scope: Scope, captures: Vec<Capture>) -> Result<Preview, Fault> {
        if !(1..=4).contains(&captures.len()) {
            return Err(Fault::Invalid);
        }
        let _guard = self.preparing.try_lock().map_err(|_| Fault::Busy)?;
        let mut poses = Vec::new();
        let mut images = Vec::new();
        let flat = captures[0].pose.view == View::Flat;
        for capture in captures {
            let pose = capture.pose;
            if pose.action.is_empty()
                || pose.action.len() > 128
                || pose.action.chars().any(char::is_control)
                || flat != (pose.view == View::Flat)
                || poses.contains(&pose)
            {
                return Err(Fault::Invalid);
            }
            poses.push(pose);
            images.push(photo::canonical(&capture.png, 1)?);
        }
        let token = keyring::random_id().map_err(|_| Fault::Failed)?;
        let mut slot = self.slot.lock().map_err(|_| Fault::Failed)?;
        if matches!(slot.as_ref().map(|s| &s.phase), Some(Phase::Running(_))) {
            return Err(Fault::Busy);
        }
        *slot = Some(Slot {
            token: token.clone(),
            phase: Phase::Review(Box::new(Ticket {
                scope,
                poses,
                digests: images.iter().map(|p| digest(p)).collect(),
                issued: Instant::now(),
            })),
        });
        Ok(Preview { images, token })
    }

    pub(super) fn consume(&self, confirm: Confirm) -> Result<Active<'_>, Fault> {
        let mut slot = self.slot.lock().map_err(|_| Fault::Failed)?;
        let pending = slot
            .as_mut()
            .filter(|s| s.token == confirm.token)
            .ok_or(Fault::Stale)?;
        let Phase::Review(ticket) = &pending.phase else {
            return Err(Fault::Stale);
        };
        if !confirm.permitted || !confirm.confirmed {
            return Err(Fault::Restricted);
        }
        if ticket.issued.elapsed() >= Duration::from_secs(300)
            || confirm.images.len() != ticket.digests.len()
            || !confirm
                .images
                .iter()
                .zip(&ticket.digests)
                .all(|(image, expected)| image.len() <= 1_200_000 && digest(image) == *expected)
        {
            return Err(Fault::Stale);
        }
        let (sender, cancel) = oneshot::channel();
        let Phase::Review(ticket) = std::mem::replace(&mut pending.phase, Phase::Running(sender))
        else {
            return Err(Fault::Stale);
        };
        Ok(Active {
            jobs: self,
            token: confirm.token,
            scope: ticket.scope,
            poses: ticket.poses,
            cancel,
            images: confirm.images,
        })
    }

    pub(super) fn discard(&self, token: &str) -> bool {
        let Ok(mut slot) = self.slot.lock() else {
            return false;
        };
        if slot.as_ref().is_none_or(|s| s.token != token) {
            return false;
        }
        if let Some(Slot {
            phase: Phase::Running(sender),
            ..
        }) = slot.take()
        {
            let _ = sender.send(());
        }
        true
    }
}

pub(super) struct Active<'a> {
    jobs: &'a Jobs,
    pub token: String,
    pub scope: Scope,
    pub poses: Vec<Pose>,
    pub cancel: oneshot::Receiver<()>,
    pub images: Vec<String>,
}

impl Drop for Active<'_> {
    fn drop(&mut self) {
        self.jobs.discard(&self.token);
    }
}
