//! A Finder application encloses an unchanged native host and signed resources.
//! The host reads its own bundle; no external pet path enters the launch API.
mod identity;
#[cfg(any(test, feature = "embed-solo"))]
mod macho;
mod signature;

#[cfg(target_os = "macos")]
mod bundle;
#[cfg(all(target_os = "macos", not(feature = "embed-solo")))]
pub use super::platform::unavailable::export;
#[cfg(all(target_os = "macos", feature = "embed-solo"))]
pub use bundle::{bundled, export};
#[cfg(target_os = "macos")]
pub use bundle::{inspect, open};
#[cfg(target_os = "macos")]
pub use identity::icon;
