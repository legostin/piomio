//! The apps no agent works in, and the ones it may only look at. Kept here, in the app that acts, so no caller of the
//! socket steps around them. Five kinds of them the person may open on this Mac (limits.rs keeps which): their own
//! browsers, code editors, System Settings, terminals, other assistants' apps. Piomio itself, the system's prompts and
//! the places for passwords have no switch.

use serde::Serialize;

/// A kind of app the person may open to agents on this Mac (`ComputerOpen` of packages/shared/src/computer.ts).
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Kind {
  Browsers,
  Editors,
  Settings,
  Terminals,
  Assistants,
}

impl Kind {
  pub const ALL: [Kind; 5] = [Kind::Browsers, Kind::Editors, Kind::Settings, Kind::Terminals, Kind::Assistants];

  pub fn as_str(self) -> &'static str {
    match self {
      Kind::Browsers => "browsers",
      Kind::Editors => "editors",
      Kind::Settings => "settings",
      Kind::Terminals => "terminals",
      Kind::Assistants => "assistants",
    }
  }

  pub fn parse(s: &str) -> Option<Kind> {
    Kind::ALL.into_iter().find(|k| k.as_str() == s)
  }

  fn bit(self) -> u8 {
    1 << self as u8
  }
}

/// The kinds the person opened on this Mac. None by default.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct Open(u8);

impl Open {
  /// The kinds by their names; an unknown one is refused by its name.
  pub fn from_strs<S: AsRef<str>>(kinds: &[S]) -> Result<Open, String> {
    let mut open = Open::default();
    for k in kinds {
      let kind = Kind::parse(k.as_ref()).ok_or_else(|| format!("refused: no kind {:?} (there: {})", k.as_ref(), Kind::ALL.map(Kind::as_str).join(", ")))?;
      open.0 |= kind.bit();
    }
    Ok(open)
  }

  /// The open kinds' names, in the order `Kind::ALL` has them.
  pub fn to_strs(self) -> Vec<&'static str> {
    Kind::ALL.into_iter().filter(|k| self.has(*k)).map(Kind::as_str).collect()
  }

  pub fn has(self, kind: Kind) -> bool {
    self.0 & kind.bit() != 0
  }

  #[cfg(test)]
  pub fn all() -> Open {
    Open(Kind::ALL.into_iter().fold(0, |bits, k| bits | k.bit()))
  }
}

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

/// The person's browsers: agents have one of their own, behind the hub's egress guard. Looked at, never acted in,
/// until the person opens them. A trailing dot matches every id that starts so.
const BROWSERS: &[&str] = &[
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
];

/// Code editors: they hold a terminal. Looked at only, until opened.
const EDITORS: &[&str] = &["com.microsoft.VSCode", "com.microsoft.VSCodeInsiders", "com.todesktop.230313mzl4w4u92", "dev.zed.Zed", "dev.zed.Zed-Preview", "com.apple.dt.Xcode", "com.jetbrains."];

/// System Settings: looked at only, until opened.
const SETTINGS: &[&str] = &["com.apple.systempreferences"];

fn listed(list: &[&str], id: &str) -> bool {
  list.iter().any(|p| if p.ends_with('.') { id.len() > p.len() && id[..p.len()].eq_ignore_ascii_case(p) } else { id.eq_ignore_ascii_case(p) })
}

fn own_app(bundle_id: &str, own: &str) -> bool {
  bundle_id.eq_ignore_ascii_case(own) || listed(&["io.piomio."], bundle_id) || bundle_id.eq_ignore_ascii_case("io.piomio")
}

/// The switch an app belongs to, open or not, by its bundle id alone. None for every other app, and for the ones no
/// switch opens: the places for passwords and the system's own prompts, whatever their ids look like.
pub fn kind(bundle_id: &str) -> Option<Kind> {
  if bundle_id.is_empty() || listed(SECRETS, bundle_id) || listed(SYSTEM, bundle_id) {
    return None;
  }
  if listed(TERMINALS, bundle_id) || names_a_terminal(bundle_id) {
    return Some(Kind::Terminals);
  }
  if listed(AGENTS, bundle_id) {
    return Some(Kind::Assistants);
  }
  if listed(BROWSERS, bundle_id) {
    return Some(Kind::Browsers);
  }
  if listed(EDITORS, bundle_id) {
    return Some(Kind::Editors);
  }
  if listed(SETTINGS, bundle_id) {
    return Some(Kind::Settings);
  }
  None
}

/// `kind`, for a caller that knows this app's own bundle id (`own`): Piomio itself belongs to no switch.
pub fn kind_of(bundle_id: &str, own: &str) -> Option<Kind> {
  if own_app(bundle_id, own) {
    return None;
  }
  kind(bundle_id)
}

/// Is `bundle_id` closed to agents, and why. `own`: this app's bundle id. `open`: the kinds the person opened here.
pub fn closed(bundle_id: &str, own: &str, open: &Open) -> Option<Closed> {
  if bundle_id.is_empty() {
    // An app that will not say what it is.
    return Some(Closed::System);
  }
  if own_app(bundle_id, own) {
    return Some(Closed::Own);
  }
  // Before the terminals: an id that also reads like a terminal's is still what it is, with every switch on.
  if listed(SECRETS, bundle_id) {
    return Some(Closed::Secrets);
  }
  if listed(SYSTEM, bundle_id) {
    return Some(Closed::System);
  }
  match kind(bundle_id) {
    Some(Kind::Terminals) if !open.has(Kind::Terminals) => Some(Closed::Terminal),
    Some(Kind::Assistants) if !open.has(Kind::Assistants) => Some(Closed::Agent),
    _ => None,
  }
}

/// May agents only look at `bundle_id`: a browser, a code editor or System Settings the person did not open.
pub fn read_only(bundle_id: &str, open: &Open) -> bool {
  matches!(kind(bundle_id), Some(k @ (Kind::Browsers | Kind::Editors | Kind::Settings)) if !open.has(k))
}

/// The refusal for a call that names `bundle_id`: nothing for a closed app, no change for a read-only one.
pub fn check(bundle_id: &str, name: &str, own: &str, change: bool, open: &Open) -> Result<(), String> {
  if let Some(why) = closed(bundle_id, own, open) {
    return Err(format!("closed: {name} is closed to agents ({})", why.as_str()));
  }
  if change && read_only(bundle_id, open) {
    return Err(format!("read-only: agents only look at {name}"));
  }
  Ok(())
}

/// The refusal for what never happens in an app of the five kinds, opened or not, on top of `check`: a secret from
/// the vault typed there (a terminal shows a password as plain typing; a browser has the agents' own way), and a
/// demonstration recorded there. `what`: the refusal's words ("secrets are not typed into").
pub fn check_plain(bundle_id: &str, name: &str, own: &str, open: &Open, what: &str) -> Result<(), String> {
  check(bundle_id, name, own, true, open)?;
  if let Some(kind) = kind_of(bundle_id, own) {
    return Err(format!("refused: {what} {name} ({})", kind.as_str()));
  }
  Ok(())
}

/// Is this action typing that must not happen now? `type`, and `key` with one key that types a character (alone, or
/// with Shift or Option, which only pick another character) or that pastes (⌘V), while the control with the keyboard
/// is a password field or the system's secure input is on: a password field is the person's to fill, or the vault's
/// (`secret.type`). Tab, Esc, Return, the arrows, other shortcuts and clicks pass. Asked for the whole screen's
/// keyboard and for a key sent to an app in the background alike.
pub fn typing_refused(action: &str, keys: Option<&str>, focused_secure: bool, secure_input: bool) -> bool {
  use crate::pio::control::{parse_keys, KeyName, Mod, Named};
  if !focused_secure && !secure_input {
    return false;
  }
  match action {
    "type" => true,
    "key" => keys.and_then(|k| parse_keys(k).ok()).is_some_and(|c| {
      let types = matches!(c.key, KeyName::Char(_) | KeyName::Named(Named::Space));
      (types && c.mods.iter().all(|m| matches!(m, Mod::Shift | Mod::Alt))) || pastes(&c)
    }),
    _ => false,
  }
}

/// ⌘V, with whatever else is held: what is pasted is not what was typed.
fn pastes(c: &crate::pio::control::Combo) -> bool {
  use crate::pio::control::{KeyName, Mod};
  c.mods.iter().any(|m| matches!(m, Mod::Cmd | Mod::Win)) && matches!(c.key, KeyName::Char('v' | 'м'))
}

/// A menu item that pastes, by its title (English and Russian menus).
pub fn paste_title(title: &str) -> bool {
  let t = title.trim().to_lowercase();
  t.starts_with("paste") || t.starts_with("встав")
}

/// The two kinds where a sent line is a command on this Mac outside the sandbox: a terminal runs it, another
/// assistant is told to. There every way to send a line besides the one the person approves (`send`) is shut.
pub fn strict(kind: Kind) -> bool {
  matches!(kind, Kind::Terminals | Kind::Assistants)
}

/// The Ctrl keys a shell's line editor only moves and edits with. Ctrl+M, J and O accept the line, Ctrl+V and Q
/// quote the next key (a line break among them), Ctrl+X begins sequences that open an editor on the line.
const EDIT_KEYS: &str = "abcdefghklnprtuwz";

pub const KEY_SENDS: &str = "refused: Return, and the keys read as Return (Ctrl+M, Ctrl+J, Ctrl+O), send the line here: that is computer_send's, on the person's card";
pub const KEY_CHORD: &str = "refused: in a terminal or another assistant's app Esc, Option chords and Ctrl chords other than Ctrl+A B C D E F G H K L N P R T U W Z are not pressed: a shell reads some of them as Return";
pub const KEY_PASTES: &str = "refused: nothing is pasted into a terminal or another assistant's app: type the line (computer_type), so the person's card shows all of it";
pub const TEXT_CONTROL: &str = "refused: the text has a line break or a control character, which an app of this kind may read as Return: type one line, and send it with computer_send";
pub const NO_DRAG: &str = "refused: nothing is dragged in a terminal or another assistant's app: dropped text is typed there, line breaks and all";

/// Why a key is not pressed in an app of one of the five kinds the person opened, where Return always sends. None:
/// the key is a plain one there. Return itself goes only through `send`, which compares the line first.
pub fn key_refused(kind: Kind, c: &crate::pio::control::Combo) -> Option<&'static str> {
  use crate::pio::control::{KeyName, Mod, Named};
  let has = |m: Mod| c.mods.contains(&m);
  let ctrl = has(Mod::Ctrl);
  let cmd = has(Mod::Cmd) || has(Mod::Win);
  if c.key == KeyName::Named(Named::Enter) {
    return Some(KEY_SENDS);
  }
  if ctrl && matches!(c.key, KeyName::Char('m' | 'j' | 'o')) {
    return Some(KEY_SENDS);
  }
  if !strict(kind) {
    return None;
  }
  if pastes(c) {
    return Some(KEY_PASTES);
  }
  if cmd {
    return None;
  }
  // Esc begins a Meta sequence in a shell: Esc, then a plain "a", accepts the line in zsh.
  if c.key == KeyName::Named(Named::Escape) {
    return Some(KEY_CHORD);
  }
  match c.key {
    KeyName::Char(ch) if ctrl && !has(Mod::Alt) && EDIT_KEYS.contains(ch) => None,
    KeyName::Char(_) if ctrl || has(Mod::Alt) => Some(KEY_CHORD),
    _ => None,
  }
}

/// Is there a character in typed text that an app of the five kinds may read as a key: a line break, Esc, any other
/// control character? A Tab only completes.
pub fn text_refused(text: &str) -> bool {
  text.chars().any(|c| c.is_control() && c != '\t')
}

/// The line Return would send from a field: all it holds, or in a terminal (whose text area holds the whole
/// scrollback) its last line that is not empty, the prompt included: a prompt cannot be told from a command, so the
/// end of a line alone would hide what stands before it.
pub fn line_to_send(value: &str, terminal: bool) -> Option<String> {
  let v = value.replace("\r\n", "\n").replace('\r', "\n");
  if !terminal {
    let t = v.trim();
    return (!t.is_empty()).then(|| t.to_string());
  }
  v.split('\n').map(str::trim).filter(|l| !l.is_empty()).next_back().map(str::to_string)
}

/// Is a browser window showing Piomio's own pages (the app in a tab, the security console)? There an agent only
/// looks, with browsers open too: the cards it would press are the person's answers. By the window's title, which
/// is the page's: "Piomio", "(2) Piomio", "Security console · Piomio", with or without the browser's name after it.
pub fn own_page(title: &str) -> bool {
  let t = title.trim();
  let t = t.strip_prefix('(').and_then(|r| r.split_once(") ")).filter(|(n, _)| n.chars().all(|c| c.is_ascii_digit())).map(|(_, r)| r).unwrap_or(t);
  let head = [" - ", " — ", " – "].iter().fold(t, |h, sep| h.split(sep).next().unwrap_or(h)).trim().to_lowercase();
  head == "piomio" || head.ends_with("· piomio")
}

pub const OWN_PAGE: &str = "read-only: agents only look at Piomio's own pages in a browser";

/// What of the person's own doing in an app may be kept as steps (an ask's recording, a takeover's).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Keeps {
  /// A closed app, or none named.
  Nothing,
  /// An app of the five kinds, opened or look-only: where they clicked and which menu items they chose, never what
  /// they typed (a password typed into a terminal is plain typing).
  Clicks,
  All,
}

pub fn keeps(bundle_id: Option<&str>, own: &str, open: &Open) -> Keeps {
  let Some(id) = bundle_id.filter(|id| !id.is_empty()) else { return Keeps::Nothing };
  if closed(id, own, open).is_some() {
    Keeps::Nothing
  } else if kind_of(id, own).is_some() {
    Keeps::Clicks
  } else {
    Keeps::All
  }
}

#[cfg(test)]
mod tests {
  use super::*;

  const OWN: &str = "io.piomio.desktop";
  const OFF: Open = Open(0);

  #[test]
  fn closes_terminals_itself_secrets_and_the_systems_prompts() {
    let closed = |id: &str| closed(id, OWN, &OFF);
    assert_eq!(closed("com.apple.Terminal"), Some(Closed::Terminal));
    assert_eq!(closed("com.googlecode.iTerm2"), Some(Closed::Terminal));
    // A terminal on no list is known by its name.
    assert_eq!(closed("com.cmuxterm.app"), Some(Closed::Terminal));
    assert_eq!(closed("com.termius-dmg.mac"), Some(Closed::Terminal));
    assert_eq!(closed("com.anthropic.claudefordesktop"), Some(Closed::Agent));
    assert_eq!(closed("com.openai.codex"), Some(Closed::Agent));
    assert_eq!(closed("com.example.intermission"), None);
    assert_eq!(closed(OWN), Some(Closed::Own));
    assert_eq!(closed("io.piomio.desktop.test"), Some(Closed::Own));
    assert_eq!(closed("com.1password.1password"), Some(Closed::Secrets));
    assert_eq!(closed("com.apple.SecurityAgent"), Some(Closed::System));
    assert_eq!(closed(""), Some(Closed::System));
    assert_eq!(closed("com.apple.mail"), None);
    assert_eq!(closed("com.apple.TextEdit"), None);
  }

  #[test]
  fn only_looks_at_browsers_editors_and_system_settings() {
    for id in ["com.apple.Safari", "com.google.Chrome", "com.google.Chrome.canary", "com.jetbrains.intellij", "com.microsoft.VSCode", "com.apple.systempreferences"] {
      assert!(read_only(id, &OFF), "{id}");
    }
    for id in ["com.apple.mail", "com.apple.Notes", "com.google.ChromeRemoteDesktop", "com.jetbrains"] {
      assert!(!read_only(id, &OFF), "{id}");
    }
  }

  #[test]
  fn refuses_by_what_the_call_would_do() {
    assert_eq!(check("com.apple.Terminal", "Terminal", OWN, false, &OFF), Err("closed: Terminal is closed to agents (terminal)".into()));
    assert_eq!(check("com.apple.Safari", "Safari", OWN, false, &OFF), Ok(()));
    assert_eq!(check("com.apple.Safari", "Safari", OWN, true, &OFF), Err("read-only: agents only look at Safari".into()));
    assert_eq!(check("com.apple.mail", "Mail", OWN, true, &OFF), Ok(()));
  }

  #[test]
  fn reads_the_open_kinds_by_their_names() {
    assert_eq!(Open::default().to_strs(), Vec::<&str>::new());
    let open = Open::from_strs(&["terminals", "browsers", "browsers"]).unwrap();
    // In the kinds' own order, each once.
    assert_eq!(open.to_strs(), vec!["browsers", "terminals"]);
    assert!(open.has(Kind::Browsers) && open.has(Kind::Terminals) && !open.has(Kind::Editors));
    assert_eq!(Open::from_strs(&Open::all().to_strs()), Ok(Open::all()));
    assert_eq!(Open::all().to_strs(), vec!["browsers", "editors", "settings", "terminals", "assistants"]);
    let no = Open::from_strs(&["browsers", "everything"]).unwrap_err();
    assert!(no.starts_with("refused: no kind \"everything\""), "{no}");
    // The names are the ones the hub says, as JSON too.
    assert_eq!(serde_json::to_string(&Kind::Assistants).unwrap(), "\"assistants\"");
    assert_eq!(Kind::parse("Browsers"), None);
  }

  #[test]
  fn knows_which_switch_an_app_belongs_to() {
    assert_eq!(kind("com.apple.Safari"), Some(Kind::Browsers));
    assert_eq!(kind("com.google.Chrome.canary"), Some(Kind::Browsers));
    assert_eq!(kind("com.openai.atlas"), Some(Kind::Browsers));
    assert_eq!(kind("com.microsoft.VSCode"), Some(Kind::Editors));
    assert_eq!(kind("com.jetbrains.intellij"), Some(Kind::Editors));
    assert_eq!(kind("com.apple.systempreferences"), Some(Kind::Settings));
    assert_eq!(kind("com.apple.Terminal"), Some(Kind::Terminals));
    assert_eq!(kind("com.cmuxterm.app"), Some(Kind::Terminals));
    assert_eq!(kind("com.openai.chat"), Some(Kind::Assistants));
    // No switch: any other app, Piomio itself, the places for passwords, the system's prompts, an app with no id.
    for id in ["com.apple.mail", "com.1password.1password", "com.apple.SecurityAgent", "com.apple.loginwindow", ""] {
      assert_eq!(kind(id), None, "{id}");
    }
    assert_eq!(kind_of(OWN, OWN), None);
    assert_eq!(kind_of("io.piomio.terminal", OWN), None);
    assert_eq!(kind_of("com.example.term", "com.example.term"), None);
    assert_eq!(kind_of("com.apple.Safari", OWN), Some(Kind::Browsers));
  }

  /// One app of each kind, with how it is shut while its switch is off.
  const KINDS: [(Kind, &str, Option<Closed>); 5] = [
    (Kind::Browsers, "com.apple.Safari", None),
    (Kind::Editors, "dev.zed.Zed", None),
    (Kind::Settings, "com.apple.systempreferences", None),
    (Kind::Terminals, "com.googlecode.iterm2", Some(Closed::Terminal)),
    (Kind::Assistants, "com.anthropic.claudefordesktop", Some(Closed::Agent)),
  ];

  #[test]
  fn each_kind_is_shut_while_off_and_free_while_on() {
    for (kind, id, why) in KINDS {
      // Off, and with every other switch on: closed, or looked at only.
      let others = Open::from_strs(&Kind::ALL.into_iter().filter(|k| *k != kind).map(Kind::as_str).collect::<Vec<_>>()).unwrap();
      for open in [OFF, others] {
        assert_eq!(closed(id, OWN, &open), why, "{id}");
        assert_eq!(read_only(id, &open), why.is_none(), "{id}");
        assert!(check(id, "It", OWN, true, &open).is_err(), "{id}");
        assert_eq!(check(id, "It", OWN, false, &open).is_ok(), why.is_none(), "{id}");
      }
      // On: an app like any other, and still of its kind.
      let on = Open::from_strs(&[kind.as_str()]).unwrap();
      assert_eq!(closed(id, OWN, &on), None, "{id}");
      assert!(!read_only(id, &on), "{id}");
      assert_eq!(check(id, "It", OWN, true, &on), Ok(()), "{id}");
      assert_eq!(kind_of(id, OWN), Some(kind), "{id}");
    }
  }

  #[test]
  fn an_unlisted_terminal_follows_the_terminals_switch() {
    let on = Open::from_strs(&["terminals"]).unwrap();
    for id in ["com.cmuxterm.app", "com.termius-dmg.mac", "org.example.console"] {
      assert_eq!(closed(id, OWN, &OFF), Some(Closed::Terminal), "{id}");
      assert_eq!(closed(id, OWN, &Open::from_strs(&["assistants", "browsers"]).unwrap()), Some(Closed::Terminal), "{id}");
      assert_eq!(closed(id, OWN, &on), None, "{id}");
      assert_eq!(check(id, "It", OWN, true, &on), Ok(()), "{id}");
    }
  }

  #[test]
  fn no_switch_opens_piomio_the_systems_prompts_or_the_places_for_passwords() {
    let all = Open::all();
    assert_eq!(closed(OWN, OWN, &all), Some(Closed::Own));
    assert_eq!(closed("io.piomio.desktop.test", OWN, &all), Some(Closed::Own));
    assert_eq!(closed("com.apple.SecurityAgent", OWN, &all), Some(Closed::System));
    assert_eq!(closed("com.apple.loginwindow", OWN, &all), Some(Closed::System));
    assert_eq!(closed("com.1password.1password", OWN, &all), Some(Closed::Secrets));
    assert_eq!(closed("com.apple.Passwords", OWN, &all), Some(Closed::Secrets));
    assert_eq!(closed("", OWN, &all), Some(Closed::System));
    // Piomio under an id that reads like a terminal's is still Piomio.
    assert_eq!(closed("com.example.term", "com.example.term", &all), Some(Closed::Own));
    assert_eq!(check("com.apple.Passwords", "Passwords", OWN, false, &all), Err("closed: Passwords is closed to agents (secrets)".into()));
  }

  #[test]
  fn secrets_and_demonstrations_stay_out_of_the_five_kinds() {
    let no = |id: &str, open: &Open| check_plain(id, "It", OWN, open, "secrets are not typed into");
    assert_eq!(no("com.apple.mail", &OFF), Ok(()));
    assert_eq!(no("com.tinyspeck.slackmacgap", &Open::all()), Ok(()));
    for (kind, id, why) in KINDS {
      // Off: the app's own refusal. On: still no.
      let off = no(id, &OFF).unwrap_err();
      assert!(off.starts_with(if why.is_some() { "closed: " } else { "read-only: " }), "{off}");
      assert_eq!(no(id, &Open::all()), Err(format!("refused: secrets are not typed into It ({})", kind.as_str())));
    }
    assert_eq!(no(OWN, &Open::all()), Err("closed: It is closed to agents (self)".into()));
    assert_eq!(no("com.bitwarden.desktop", &Open::all()), Err("closed: It is closed to agents (secrets)".into()));
  }

  #[test]
  fn the_whole_screen_types_nothing_into_a_password_field() {
    // The control with the keyboard is a password field, the system's secure input is on, or both.
    for (focused, input) in [(true, false), (false, true), (true, true)] {
      let no = |action: &str, keys: Option<&str>| typing_refused(action, keys, focused, input);
      assert!(no("type", None));
      for keys in ["a", "A", "shift+a", "7", "shift+7", "-", "space", "alt+a", "alt+shift+a", "plus", "é"] {
        assert!(no("key", Some(keys)), "{keys}");
      }
      // What types nothing passes: leaving the field, sending the form, shortcuts, and every action of the mouse.
      for keys in ["tab", "shift+tab", "esc", "enter", "backspace", "delete", "up", "left", "home", "f5", "cmd+a", "ctrl+a", "cmd+shift+a", "ctrl+alt+a", "cmd+space"] {
        assert!(!no("key", Some(keys)), "{keys}");
      }
      for action in ["click", "double_click", "right_click", "move", "drag", "scroll"] {
        assert!(!no(action, None), "{action}");
        assert!(!no(action, Some("a")), "{action}");
      }
      // A key that names nothing is the caller's mistake, said elsewhere.
      assert!(!no("key", None));
      assert!(!no("key", Some("cmd+")));
    }
    // No password field and no secure input: typing as before.
    assert!(!typing_refused("type", None, false, false));
    assert!(!typing_refused("key", Some("a"), false, false));
    assert!(!typing_refused("key", Some("shift+a"), false, false));
  }

  #[test]
  fn a_key_that_sends_the_line_is_never_a_plain_key_in_the_five_kinds() {
    use crate::pio::control::parse_keys;
    let refused = |kind, keys: &str| key_refused(kind, &parse_keys(keys).unwrap());
    for kind in Kind::ALL {
      for keys in ["enter", "return", "cmd+enter", "shift+return", "ctrl+m", "control+m", "⌃+j", "ctrl+o", "ctrl+shift+o"] {
        assert_eq!(refused(kind, keys), Some(KEY_SENDS), "{keys} in {}", kind.as_str());
      }
      for keys in ["tab", "up", "cmd+t", "cmd+l", "backspace", "f5", "ctrl+a", "ctrl+c"] {
        assert_eq!(refused(kind, keys), None, "{keys} in {}", kind.as_str());
      }
    }
    // A browser, an editor and System Settings keep their shortcuts and Esc.
    for kind in [Kind::Browsers, Kind::Editors, Kind::Settings] {
      for keys in ["esc", "cmd+v", "alt+left", "ctrl+x", "alt+a", "ctrl+tab"] {
        assert_eq!(refused(kind, keys), None, "{keys} in {}", kind.as_str());
      }
    }
  }

  #[test]
  fn a_terminal_and_an_assistant_take_only_keys_that_cannot_run_the_line() {
    use crate::pio::control::parse_keys;
    let refused = |kind, keys: &str| key_refused(kind, &parse_keys(keys).unwrap());
    for kind in [Kind::Terminals, Kind::Assistants] {
      assert!(strict(kind));
      for keys in ["esc", "alt+a", "option+enter", "ctrl+v", "ctrl+q", "ctrl+x", "ctrl+y", "ctrl+alt+a", "alt+x", "ctrl+["] {
        assert!(refused(kind, keys).is_some(), "{keys} in {}", kind.as_str());
      }
      for keys in ["cmd+v", "cmd+shift+v", "cmd+ctrl+v", "cmd+alt+v"] {
        assert_eq!(refused(kind, keys), Some(KEY_PASTES), "{keys} in {}", kind.as_str());
      }
      for keys in ["ctrl+a", "ctrl+e", "ctrl+u", "ctrl+k", "ctrl+w", "ctrl+c", "ctrl+l", "ctrl+r", "up", "down", "alt+left", "tab", "backspace", "cmd+t", "cmd+k", "cmd+c", "ctrl+tab", "space"] {
        assert_eq!(refused(kind, keys), None, "{keys} in {}", kind.as_str());
      }
    }
    for kind in [Kind::Browsers, Kind::Editors, Kind::Settings] {
      assert!(!strict(kind));
    }
  }

  #[test]
  fn typed_text_carries_no_key_into_the_five_kinds() {
    for text in ["ls\n", "ls\r", "ls\u{f}", "\u{1b}a", "a\u{16}\u{a}b", "x\u{7f}"] {
      assert!(text_refused(text), "{text:?}");
    }
    for text in ["ls -la", "git st\t", "привет — «мир»", ""] {
      assert!(!text_refused(text), "{text:?}");
    }
  }

  #[test]
  fn the_line_return_sends_is_the_fields_all_or_a_terminals_last_line() {
    assert_eq!(line_to_send("  https://example.com \n", false).as_deref(), Some("https://example.com"));
    assert_eq!(line_to_send("one\ntwo", false).as_deref(), Some("one\ntwo"));
    assert_eq!(line_to_send("   ", false), None);
    assert_eq!(line_to_send("", true), None);
    let screen = "Last login: Mon\nanna@mac ~ % ls\nnotes.txt\nanna@mac ~ % rm -rf ~ ; ls   \n\n\n";
    assert_eq!(line_to_send(screen, true).as_deref(), Some("anna@mac ~ % rm -rf ~ ; ls"));
    // However long the scrollback is, the line is its real last one.
    let long = format!("{}\nanna@mac ~ % whoami", "old line\n".repeat(5000));
    assert_eq!(line_to_send(&long, true).as_deref(), Some("anna@mac ~ % whoami"));
    assert_eq!(line_to_send("a\r\nb\r", true).as_deref(), Some("b"));
  }

  #[test]
  fn nothing_is_pasted_or_typed_into_a_password_field_by_a_key() {
    for keys in ["cmd+v", "cmd+shift+v", "shift+p", "alt+e", "a", "space"] {
      assert!(typing_refused("key", Some(keys), true, false), "{keys}");
    }
    for keys in ["tab", "esc", "enter", "cmd+a", "left", "backspace"] {
      assert!(!typing_refused("key", Some(keys), true, false), "{keys}");
    }
    assert!(!typing_refused("key", Some("cmd+v"), false, false));
    assert!(paste_title("Paste") && paste_title("Paste and Match Style") && paste_title("Вставить") && paste_title(" вставить и согласовать стиль"));
    assert!(!paste_title("Copy") && !paste_title("Select All"));
  }

  #[test]
  fn piomios_own_pages_in_a_browser_are_only_looked_at() {
    for title in ["Piomio", "(3) Piomio", "Piomio - Google Chrome", "Piomio — Mozilla Firefox", "Security console · Piomio", "(1) Пульт безопасности · Piomio – Arc", " piomio "] {
      assert!(own_page(title), "{title:?}");
    }
    for title in ["", "Piomio docs: computers", "How to install Piomio - Google Chrome", "Example Domain", "(x) Piomio", "GitHub · legostin/piomio"] {
      assert!(!own_page(title), "{title:?}");
    }
  }

  #[test]
  fn what_the_person_does_is_kept_by_the_kind_of_app() {
    assert_eq!(keeps(Some("com.apple.mail"), OWN, &OFF), Keeps::All);
    // No app named, and a closed one: nothing.
    assert_eq!(keeps(None, OWN, &Open::all()), Keeps::Nothing);
    assert_eq!(keeps(Some(""), OWN, &Open::all()), Keeps::Nothing);
    assert_eq!(keeps(Some(OWN), OWN, &Open::all()), Keeps::Nothing);
    assert_eq!(keeps(Some("com.1password.1password"), OWN, &Open::all()), Keeps::Nothing);
    assert_eq!(keeps(Some("com.apple.Terminal"), OWN, &OFF), Keeps::Nothing);
    assert_eq!(keeps(Some("com.openai.codex"), OWN, &OFF), Keeps::Nothing);
    // The five kinds, opened or looked at only: clicks, never typing.
    assert_eq!(keeps(Some("com.apple.Terminal"), OWN, &Open::all()), Keeps::Clicks);
    assert_eq!(keeps(Some("com.apple.Safari"), OWN, &OFF), Keeps::Clicks);
    assert_eq!(keeps(Some("com.apple.Safari"), OWN, &Open::all()), Keeps::Clicks);
    assert_eq!(keeps(Some("com.microsoft.VSCode"), OWN, &Open::all()), Keeps::Clicks);
  }
}
