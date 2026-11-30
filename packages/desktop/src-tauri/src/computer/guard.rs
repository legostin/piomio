//! The apps no agent works in, and the ones it may only look at. Kept here, in the app that acts, so no caller of the
//! socket steps around them.

use serde::Serialize;

/// Why an app is closed to agents.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Closed {
  /// A shell: an agent there would step around every limit it has.
  Terminal,
  /// Piomio itself: its cards and settings are the person's.
  #[serde(rename = "self")]
  Own,
  /// Where passwords live.
  Secrets,
  /// The system's own permission and password prompts.
  System,
  /// Another assistant's app, which runs commands for whoever types into it.
  Agent,
}

impl Closed {
  pub fn as_str(self) -> &'static str {
    match self {
      Closed::Terminal => "terminal",
      Closed::Own => "self",
      Closed::Secrets => "secrets",
      Closed::System => "system",
      Closed::Agent => "agent",
    }
  }
}

const TERMINALS: &[&str] = &[
  "com.apple.Terminal",
  "com.googlecode.iterm2",
  "dev.warp.Warp-Stable",
  "net.kovidgoyal.kitty",
  "org.alacritty",
  "com.mitchellh.ghostty",
  "co.zeit.hyper",
  "com.github.wez.wezterm",
  "org.tabby",
  "com.raphaelamorim.rio",
];

/// Apps of other assistants that run commands on this computer: typing into one is typing into a shell.
const AGENTS: &[&str] = &["com.anthropic.claudefordesktop", "com.openai.codex", "com.openai.chat", "com.anysphere.sand", "ai.perplexity.mac", "com.google.antigravity"];

/// A terminal that is on no list, by its id: a part of it that starts or ends with "term" (cmuxterm, Terminal, termius).
fn names_a_terminal(id: &str) -> bool {
  id.to_ascii_lowercase().split(['.', '-', '_']).any(|part| part.starts_with("term") || part.ends_with("term") || part == "console" || part == "shell")
}

const SECRETS: &[&str] = &[
  "com.apple.keychainaccess",
  "com.apple.Passwords",
  "com.1password.1password",
  "com.agilebits.onepassword7",
  "com.bitwarden.desktop",
  "com.lastpass.LastPass",
  "org.keepassxc.keepassxc",
  "com.dashlane.dashlanephonefinal",
];

const SYSTEM: &[&str] = &["com.apple.SecurityAgent", "com.apple.coreservices.uiagent", "com.apple.LocalAuthentication.UIAgent", "com.apple.loginwindow"];

/// The person's browsers (agents have one of their own, behind the hub's egress guard), code editors (they hold a
/// terminal) and System Settings: looked at, never acted in. A trailing dot matches every id that starts so.
const READ_ONLY: &[&str] = &[
  "com.apple.Safari",
  "com.apple.SafariTechnologyPreview",
  "com.google.Chrome",
  "com.google.Chrome.",
  "org.mozilla.firefox",
  "org.mozilla.firefoxdeveloperedition",
  "org.mozilla.nightly",
  "com.microsoft.edgemac",
  "com.microsoft.edgemac.",
  "company.thebrowser.Browser",
  "company.thebrowser.dia",
  "com.brave.Browser",
  "com.brave.Browser.",
  "com.vivaldi.Vivaldi",
  "com.operasoftware.Opera",
  "org.chromium.Chromium",
  "com.kagi.kagimacOS",
  "com.openai.atlas",
  "ai.perplexity.comet",
  "com.microsoft.VSCode",
  "com.microsoft.VSCodeInsiders",
  "com.todesktop.230313mzl4w4u92",
  "dev.zed.Zed",
  "dev.zed.Zed-Preview",
  "com.apple.dt.Xcode",
  "com.jetbrains.",
  "com.apple.systempreferences",
];

fn listed(list: &[&str], id: &str) -> bool {
  list.iter().any(|p| if p.ends_with('.') { id.len() > p.len() && id[..p.len()].eq_ignore_ascii_case(p) } else { id.eq_ignore_ascii_case(p) })
}

/// Is `bundle_id` closed to agents, and why. `own`: this app's bundle id.
pub fn closed(bundle_id: &str, own: &str) -> Option<Closed> {
  if bundle_id.is_empty() {
    // An app that will not say what it is.
    return Some(Closed::System);
  }
  if bundle_id.eq_ignore_ascii_case(own) || listed(&["io.piomio."], bundle_id) || bundle_id.eq_ignore_ascii_case("io.piomio") {
    return Some(Closed::Own);
  }
  if listed(TERMINALS, bundle_id) || names_a_terminal(bundle_id) {
    return Some(Closed::Terminal);
  }
  if listed(AGENTS, bundle_id) {
    return Some(Closed::Agent);
  }
  if listed(SECRETS, bundle_id) {
    return Some(Closed::Secrets);
  }
  if listed(SYSTEM, bundle_id) {
    return Some(Closed::System);
  }
  None
}

pub fn read_only(bundle_id: &str) -> bool {
  listed(READ_ONLY, bundle_id)
}

/// The refusal for a call that names `bundle_id`: nothing for a closed app, no change for a read-only one.
pub fn check(bundle_id: &str, name: &str, own: &str, change: bool) -> Result<(), String> {
  if let Some(why) = closed(bundle_id, own) {
    return Err(format!("closed: {name} is closed to agents ({})", why.as_str()));
  }
  if change && read_only(bundle_id) {
    return Err(format!("read-only: agents only look at {name}"));
  }
  Ok(())
}

#[cfg(test)]
mod tests {
  use super::*;

  const OWN: &str = "io.piomio.desktop";

  #[test]
  fn closes_terminals_itself_secrets_and_the_systems_prompts() {
    assert_eq!(closed("com.apple.Terminal", OWN), Some(Closed::Terminal));
    assert_eq!(closed("com.googlecode.iTerm2", OWN), Some(Closed::Terminal));
    // A terminal on no list is known by its name.
    assert_eq!(closed("com.cmuxterm.app", OWN), Some(Closed::Terminal));
    assert_eq!(closed("com.termius-dmg.mac", OWN), Some(Closed::Terminal));
    assert_eq!(closed("com.anthropic.claudefordesktop", OWN), Some(Closed::Agent));
    assert_eq!(closed("com.openai.codex", OWN), Some(Closed::Agent));
    assert_eq!(closed("com.example.intermission", OWN), None);
    assert_eq!(closed(OWN, OWN), Some(Closed::Own));
    assert_eq!(closed("io.piomio.desktop.test", OWN), Some(Closed::Own));
    assert_eq!(closed("com.1password.1password", OWN), Some(Closed::Secrets));
    assert_eq!(closed("com.apple.SecurityAgent", OWN), Some(Closed::System));
    assert_eq!(closed("", OWN), Some(Closed::System));
    assert_eq!(closed("com.apple.mail", OWN), None);
    assert_eq!(closed("com.apple.TextEdit", OWN), None);
  }

  #[test]
  fn only_looks_at_browsers_editors_and_system_settings() {
    for id in ["com.apple.Safari", "com.google.Chrome", "com.google.Chrome.canary", "com.jetbrains.intellij", "com.microsoft.VSCode", "com.apple.systempreferences"] {
      assert!(read_only(id), "{id}");
    }
    for id in ["com.apple.mail", "com.apple.Notes", "com.google.ChromeRemoteDesktop", "com.jetbrains"] {
      assert!(!read_only(id), "{id}");
    }
  }

  #[test]
  fn refuses_by_what_the_call_would_do() {
    assert_eq!(check("com.apple.Terminal", "Terminal", OWN, false), Err("closed: Terminal is closed to agents (terminal)".into()));
    assert_eq!(check("com.apple.Safari", "Safari", OWN, false), Ok(()));
    assert_eq!(check("com.apple.Safari", "Safari", OWN, true), Err("read-only: agents only look at Safari".into()));
    assert_eq!(check("com.apple.mail", "Mail", OWN, true), Ok(()));
  }
}
