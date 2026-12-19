//! Host side of a Portal inside Zugoid for Mac: one window of this Mac shared into a conversation.
//!
//! The Server page only asks; `portal::portal_share` checks the link and asks the person in an app
//! dialog. This module launches the bundled `zugoid-portal-host` Swift helper, which captures the
//! chosen window, encodes it, and applies the guest's input. The helper is part of Zugoid.app; no
//! separate app is installed.

use std::path::PathBuf;
use std::process::{Command, Stdio};

use tauri::{AppHandle, Manager};

use crate::portal::{PortalLink, UNAVAILABLE};

fn host_binary() -> Result<PathBuf, String> {
    let current = std::env::current_exe().map_err(|error| error.to_string())?;
    let helper = current.parent().ok_or_else(|| UNAVAILABLE.to_string())?.join("zugoid-portal-host");
    helper.is_file().then_some(helper).ok_or_else(|| UNAVAILABLE.to_string())
}

/// In a built app the host pages live in `Contents/Resources/portal-web`; during `pnpm macos:dev`
/// they are read from the checkout next to the Rust crate.
fn web_directory(app: &AppHandle) -> Option<PathBuf> {
    if let Ok(resources) = app.path().resource_dir() {
        let dir = resources.join("portal-web");
        if dir.join("host.html").is_file() {
            return Some(dir);
        }
    }
    let dev = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../portal-host/Web");
    dev.join("host.html").is_file().then_some(dev)
}

/// Start hosting one Portal in the bundled helper.
pub async fn start(app: &AppHandle, link: &PortalLink) -> Result<(), String> {
    let helper = host_binary()?;
    let web = web_directory(app).ok_or_else(|| "The Portal host assets are missing from this build.".to_string())?;
    let mut command = Command::new(&helper);
    command
        .arg("--portal").arg(link.portal.as_str())
        .arg("--portal-key").arg(&link.host_key)
        .arg("--token").arg(&link.guest_key)
        .arg("--web").arg(&web)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null());
    command.spawn().map_err(|error| format!("Could not start the Portal host: {error}"))?;
    Ok(())
}
