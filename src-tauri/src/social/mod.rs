//! Desktop encounters use one monotonic clock and original pet identities.
//! The caller supplies trusted native geometry; no window handles, profile
//! files, chat transcripts or audio services are available in this module.
mod proximity;
pub use proximity::{Member, Opportunity, Proximity, Reason, Rect, Temperament};
#[cfg(test)]
mod tests;
