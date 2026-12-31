//! Desktop-independent runtime contracts and per-pet request routing.
#[path = "packs/actions.rs"]
pub mod actions;
pub mod bonds;
pub mod psychology;
pub mod session;
pub mod social;
pub mod solo;
#[cfg(test)]
mod test_paths;
pub mod timeline;
pub mod touch_affinity;

// The recipient reuses the complete normalizer and playback graph. Its
// command allowlist exposes only the read-only facade, never an installer,
// a house builder or an account. The binary tests the linked implementation.
#[cfg(all(feature = "solo-host", not(test)))]
extern crate self as ai_fairy;
#[cfg(all(feature = "solo-host", not(test)))]
macro_rules! codecs {
    ($($name:ident),*) => {$(
        #[allow(dead_code, unused_imports)]
        mod $name;
    )*};
}
#[cfg(all(feature = "solo-host", not(test)))]
codecs!(
    adapters,
    core,
    credentials,
    desktop,
    follow,
    packs,
    private_memory,
    tts,
    voice
);
#[cfg(all(feature = "solo-host", not(test)))]
pub use packs::recipient;

#[cfg(all(feature = "solo-host", not(test)))]
pub use crate::core::{recipient_links, recipient_services};
