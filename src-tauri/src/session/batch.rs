//! One small queue per active turn. No background task, lock or timer while empty.
use super::Fault;
use std::time::Duration;
use tokio::time::Instant;

const BYTES: usize = 8 * 1024;
const FRAMES: usize = 1024;
const WINDOW: Duration = Duration::from_millis(16);

#[derive(Default)]
pub(super) struct Batch {
    frames: Vec<String>,
    bytes: usize,
    plain: bool,
    visible: bool,
    pub deadline: Option<Instant>,
}

impl Batch {
    pub fn push(
        &mut self,
        frame: String,
        plain: bool,
        visible: bool,
        emit: &mut impl FnMut(Vec<String>) -> Result<(), Fault>,
    ) -> Result<(), Fault> {
        if self.bytes + frame.len() > BYTES || self.deadline.is_some_and(|at| at <= Instant::now())
        {
            self.flush(emit)?;
        }
        if self.frames.is_empty() {
            self.deadline = Some(Instant::now() + WINDOW);
        }
        self.bytes += frame.len();
        // Adjacent plain text can share a string. JSON envelopes must remain
        // individually parseable, including frames containing only anchors.
        if plain && self.plain && !self.frames.is_empty() {
            self.frames.last_mut().unwrap().push_str(&frame);
        } else {
            self.frames.push(frame);
        }
        self.plain = plain;
        let immediate = !self.visible || self.bytes >= BYTES || self.frames.len() >= FRAMES;
        self.visible |= visible;
        if immediate {
            self.flush(emit)?;
        }
        Ok(())
    }

    pub fn flush(
        &mut self,
        emit: &mut impl FnMut(Vec<String>) -> Result<(), Fault>,
    ) -> Result<(), Fault> {
        if !self.frames.is_empty() {
            self.deadline = None;
            self.bytes = 0;
            emit(std::mem::take(&mut self.frames))?;
        }
        Ok(())
    }
}
