//! Computer use: agents work in this Mac's apps through this app, which holds the system's permissions (Screen
//! Recording, Accessibility). The hub or the machine daemon this app runs reaches it over a Unix socket whose path and
//! token it finds in its environment; nothing else on the computer knows the token.
//! Specs: docs/superpowers/specs/2026-11-27-computer-use-design.md, 2026-11-30-computer-use-access-design.md
//! (sign-ins from the vault, asking the person, the switches). The methods: packages/shared/src/computer.ts.

// Off a Mac only the pure parts are built (and tested); nothing calls them there.
#![cfg_attr(not(target_os = "macos"), allow(dead_code))]

#[cfg(target_os = "macos")]
pub mod act;
#[cfg(target_os = "macos")]
pub mod apps;
pub mod ax;
#[cfg(target_os = "macos")]
pub mod cursor;
pub mod guard;
pub mod keys;
pub mod limits;
pub mod person;
pub mod picture;
pub mod record;
#[cfg(unix)]
pub mod rpc;
pub mod teach;
pub mod tree;
pub mod watch;

#[cfg(target_os = "macos")]
mod live;

use std::sync::OnceLock;

/// What `hello` and `status` say this app can do: 2 adds recording what the person shows (`teach.*`, `record.take`);
/// 3 adds typing from the vault, asking the person and the switches (`secret.type`, `ask.*`, `limits.*`).
pub const VERSION: u32 = 3;

/// The socket's path and token, once it listens.
static LINK: OnceLock<(String, String)> = OnceLock::new();

/// What the supervised hub or daemon gets in its environment: where this app listens and the token to say.
pub fn env() -> Vec<(String, String)> {
  match LINK.get() {
    Some((sock, token)) => vec![("PIOMIO_COMPUTER_SOCK".into(), sock.clone()), ("PIOMIO_COMPUTER_TOKEN".into(), token.clone())],
    None => vec![],
  }
}

/// Opens the socket (macOS; elsewhere this app cannot work in other apps yet, and says nothing).
pub fn start(app: &tauri::AppHandle) {
  #[cfg(target_os = "macos")]
  if let Some(link) = live::start(app) {
    let _ = LINK.set(link);
  }
  #[cfg(not(target_os = "macos"))]
  let _ = app;
}

/// The app quits: the socket's file goes with it.
pub fn stop() {
  if let Some((sock, _)) = LINK.get() {
    let _ = std::fs::remove_file(sock);
  }
}

/// Whole-screen control ended (Esc, the time limit, or it was given back): the hub hears why.
pub fn control_ended(app: &tauri::AppHandle, why: &str) {
  #[cfg(target_os = "macos")]
  live::control_ended(app, why);
  #[cfg(not(target_os = "macos"))]
  let _ = (app, why);
}
