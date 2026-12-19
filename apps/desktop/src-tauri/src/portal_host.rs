//! Host side of a Portal inside Zugoid for Mac: one window of this Mac shared into a conversation.
//!
//! The Server page only asks; `portal::portal_share` checks the link and asks the person in an app
//! dialog. This module owns what happens after that: window selection, capture, input and the relay
//! connection. The capture host is built on macOS screen capture and the embedded computer-use
//! driver so Zugoid itself is the host and no separate app is installed.

use tauri::AppHandle;

use crate::portal::{PortalLink, UNAVAILABLE};

/// Start hosting one Portal in this app.
pub async fn start(_app: &AppHandle, _link: &PortalLink) -> Result<(), String> {
    Err(UNAVAILABLE.into())
}
