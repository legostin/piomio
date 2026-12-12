//! What reaches the person shows as this computer's own notification while the app runs its hub: the hub writes one
//! line per notification on its stdout (packages/core/src/push.ts desktopNotifyLine), the supervisor hands it here.
//! Nothing leaves the computer. A click opens the hub window on that dialog or task. While the person is looking at
//! the hub window there is no banner: the message is already in front of them.
//!
//! A notification that waits for the person (`ask`) always shows, and answers right on the banner: Allow and Deny for
//! an approval, a typed reply, an agent's quick replies as buttons. The answer goes back to the hub as an `answer …`
//! line on its stdin (packages/core/src/desktop-login.ts DesktopAnswer). Two more lines come the same way as the
//! notifications: `clear` takes banners away once they are answered elsewhere, `badge` says how much waits.
//!
//! An answer that is not taken is never only a log line: the hub says so (`unanswered`), or the app could not pass it
//! on at all, and the hub window comes forward on the item with the reason on its page (`failed_event`).
//!
//! Only a hub that leads writes these lines (`feed`). An app whose window looks at another computer's hub, or whose
//! own hub is a standby replica, takes what waits from the page in its hub window instead (page.rs, `on_page_banners`):
//! the same banners with the same buttons, answered by that page through its own session. The plain ones (an agent's
//! message, a notification) come that way too: the hub that leads says which in an event the page hears, the same
//! words as its `notify` line. Never both at once.
//!
//! macOS shows none of it until the person allows the app's notifications, and says nothing when they have not: the
//! hub's page asks what the system says (`<scheme>://notifications`, deeplink.rs) and shows a line of its own.
//! Windows shows the system's toasts (win.rs, toast.rs) with the same buttons and a text box; Linux goes through the
//! notification plugin (`linux`), with buttons where the notification server shows them and no typed reply.
//!
//! A Windows toast stays in the notification centre when the app quits. Clicked after that, it reaches the app through
//! the system's activator (win.rs) with what the toast kept in its arguments, under the app's seal, and its answer is
//! a late one (late.rs, `on_toast`): it names the item and what was done, and the hub or the page that shows the
//! banners now answers it only for what still waits there. Arguments without the app's seal answer nothing.

use std::collections::VecDeque;
use std::sync::atomic::{AtomicBool, AtomicU32, Ordering};
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Manager};

use crate::deeplink::safe_path;

mod late;
pub mod page;
#[cfg_attr(not(any(windows, test)), allow(dead_code))]
mod registered;
#[cfg_attr(not(any(windows, test)), allow(dead_code))]
pub mod toast;
#[cfg(windows)]
mod win;

/// The hub's stdout lines that are for the app, not log: `<this>notify {json}`, `<this>clear {json}`,
/// `<this>badge {json}` (push.ts DESKTOP_NOTIFY_PREFIX and its neighbours), `<this>unanswered {json}` and
/// `<this>feed {json}` (desktop-login.ts). The supervisor keeps every line that
/// starts with it out of the log, whatever the word.
pub const PREFIX: &str = "\u{1e}piomio-";

/// What a banner offers besides the click (packages/core/src/attention.ts AttentionAsk).
#[derive(Clone, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(tag = "kind", rename_all = "lowercase")]
pub enum Ask {
  /// Allow and Deny.
  Approval { approval: String },
  /// A typed answer.
  Reply { conversation: String },
  /// The agent's quick replies (the first three as buttons) and a typed answer.
  Choices { message: String, conversation: String, options: Vec<String> },
}

#[derive(Clone, Debug, Deserialize, PartialEq)]
pub struct Note {
  pub id: String,
  pub title: String,
  pub body: String,
  #[serde(default)]
  pub agent: Option<String>,
  /// Where the hub's UI shows it: "/agent/<id>" or "/tasks/<id>".
  pub path: String,
  #[serde(default)]
  pub silent: bool,
  /// An ask the app cannot read leaves a plain notification, not none.
  #[serde(default, deserialize_with = "lenient_ask")]
  pub ask: Option<Ask>,
}

fn lenient_ask<'de, D: serde::Deserializer<'de>>(d: D) -> Result<Option<Ask>, D::Error> {
  let ask: Option<Ask> = serde_json::from_value(serde_json::Value::deserialize(d)?).ok();
  Ok(ask.filter(|a| !matches!(a, Ask::Choices { options, .. } if options.is_empty())))
}

/// A note from one of the hub's lines (the prefix and the word already taken off), or None for anything else.
pub fn parse(json: &str) -> Option<Note> {
  let n: Note = serde_json::from_str(json.trim()).ok()?;
  (!n.id.is_empty() && safe_path(&n.path)).then_some(n)
}

/// One of the hub's lines for the app.
#[derive(Clone, Debug, PartialEq)]
pub enum Line {
  Notify(Note),
  /// These banners are answered or gone: out of the Notification Centre.
  Clear(Vec<String>),
  /// How much waits for the person.
  Badge(u32),
  /// The hub did not take a banner's answer: why, in its own words.
  Unanswered { id: String, message: String },
  /// The hub shows the app its banners (it leads), or stopped (another replica leads).
  Feed(bool),
}

/// What the page is told of a reason at most.
const MESSAGE_MAX: usize = 500;

/// A line of the hub's without `PREFIX`: its word, then JSON. None for a word or JSON the app does not know.
pub fn parse_line(rest: &str) -> Option<Line> {
  let (word, json) = rest.trim().split_once(' ')?;
  let value = || serde_json::from_str::<serde_json::Value>(json).ok();
  match word {
    "notify" => parse(json).map(Line::Notify),
    "clear" => {
      let ids: Vec<String> = value()?.get("ids")?.as_array()?.iter().filter_map(|i| i.as_str()).filter(|i| !i.is_empty()).take(KEEP).map(String::from).collect();
      Some(Line::Clear(ids))
    }
    "badge" => Some(Line::Badge(u32::try_from(value()?.get("count")?.as_u64()?).unwrap_or(u32::MAX))),
    "unanswered" => {
      let v = value()?;
      let id = v.get("id")?.as_str().filter(|i| !i.is_empty())?.to_string();
      let message = v.get("message").and_then(|m| m.as_str()).unwrap_or_default().chars().take(MESSAGE_MAX).collect();
      Some(Line::Unanswered { id, message })
    }
    "feed" => Some(Line::Feed(value()?.get("on")?.as_bool()?)),
    _ => None,
  }
}

/// The banner's own click (not one of its buttons).
const TAP: &str = "tap";
const APPROVE: &str = "approve";
const DENY: &str = "deny";
const REPLY: &str = "reply";
/// A quick reply's button: `choose:<its index among the ask's options>`.
const CHOOSE: &str = "choose:";
/// How many of an agent's quick replies become buttons; the banner has room for few, and the typed reply is the fourth.
const CHOICE_BUTTONS: usize = 3;
/// What the hub takes of a typed reply (desktop-login.ts cuts there too).
const TEXT_MAX: usize = 8000;

/// What the person did on a banner.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Act {
  Approve,
  Deny,
  Reply(String),
  Choose(usize),
}

/// A button's identifier (and what was typed, for the reply) as what the person did.
pub fn act_of(action: &str, text: Option<&str>) -> Option<Act> {
  match action {
    APPROVE => Some(Act::Approve),
    DENY => Some(Act::Deny),
    REPLY => Some(Act::Reply(text?.to_string())),
    _ => action.strip_prefix(CHOOSE)?.parse().ok().map(Act::Choose),
  }
}

#[derive(Serialize)]
struct Answer<'a> {
  id: &'a str,
  action: &'static str,
  ask: &'a Ask,
  #[serde(skip_serializing_if = "Option::is_none")]
  text: Option<String>,
  #[serde(skip_serializing_if = "Option::is_none")]
  index: Option<usize>,
}

/// The line for the hub's stdin: `answer {"id","action","ask",…}`, the ask as the hub sent it. None for what that ask
/// does not offer (the hub would drop it): a yes to a question, an empty reply, an option that is not there.
pub fn answer_line(id: &str, ask: &Ask, act: &Act) -> Option<String> {
  let (action, text, index): (&'static str, Option<String>, Option<usize>) = match (act, ask) {
    (Act::Approve, Ask::Approval { .. }) => (APPROVE, None, None),
    (Act::Deny, Ask::Approval { .. }) => (DENY, None, None),
    (Act::Reply(text), Ask::Reply { .. } | Ask::Choices { .. }) if !text.trim().is_empty() => (REPLY, Some(text.trim().chars().take(TEXT_MAX).collect()), None),
    (Act::Choose(i), Ask::Choices { options, .. }) if *i < options.len() => ("choose", None, Some(*i)),
    _ => return None,
  };
  // One line: JSON escapes the line breaks of a typed reply, but not the two Unicode ones, which end a line for the
  // hub's reader all the same.
  let json = serde_json::to_string(&Answer { id, action, ask, text, index }).ok()?;
  Some(format!("answer {}", json.replace('\u{2028}', "\\u2028").replace('\u{2029}', "\\u2029")))
}

/// What a banner needs when the person comes back to it: where its click goes, what its buttons answer. On macOS it
/// travels in the notification itself, so a banner left in the Notification Centre still answers after a restart.
#[derive(Clone, Debug, Deserialize, Serialize, PartialEq)]
struct Meta {
  path: String,
  #[serde(default, skip_serializing_if = "Option::is_none")]
  ask: Option<Ask>,
  /// The banner is a page's (page.rs), not the hub's: its buttons are answered by that page.
  #[serde(default, skip_serializing_if = "Option::is_none")]
  page: Option<FromPage>,
}

/// Whose banner it is when a page handed it over: the window the page is in, and the page's own mark on it.
#[derive(Clone, Debug, Deserialize, Serialize, PartialEq)]
struct FromPage {
  window: String,
  nonce: String,
}

/// A page event's JSON as it goes into the page's script: one line. JSON keeps a line break out of a string, but not
/// the two Unicode ones, which older script engines read as the end of a line.
fn for_page(detail: serde_json::Value) -> String {
  detail.to_string().replace('\u{2028}', "\\u2028").replace('\u{2029}', "\\u2029")
}

/// What the page in a hub window is told (`window.piomioBanner`, web state/banners.ts): the person answered one of
/// the page's own banners. The page takes it only with its own nonce, for an item on its own list, and answers
/// through its own session. None for what the ask does not offer.
fn answer_event(id: &str, nonce: &str, path: &str, ask: &Ask, act: &Act) -> Option<String> {
  // The same rules as for the hub: nothing the ask does not offer, a reply cut and on one line.
  let line = answer_line(id, ask, act)?;
  let answer: serde_json::Value = serde_json::from_str(line.strip_prefix("answer ")?).ok()?;
  let mut detail = serde_json::json!({ "type": "answer", "id": id, "nonce": nonce, "path": path, "action": answer.get("action")? });
  for key in ["text", "index"] {
    if let Some(v) = answer.get(key) {
      detail[key] = v.clone();
    }
  }
  Some(for_page(detail))
}

/// What the page is told when a banner's answer was not taken: by the hub (`message`: its reason), or by the app
/// itself, which could not pass it on (no message: the page has words for that).
fn failed_event(id: &str, message: Option<&str>) -> String {
  let mut detail = serde_json::json!({ "type": "failed", "id": id });
  if let Some(m) = message.filter(|m| !m.trim().is_empty()) {
    detail["message"] = serde_json::Value::from(m.chars().take(MESSAGE_MAX).collect::<String>());
  }
  for_page(detail)
}

/// What a page is told about who shows the banners: `hub` (this app's own hub does: the page hands nothing over until
/// told otherwise) or `page` (nobody does: the page hands over what waits, starting with how much).
fn feed_event(hub: bool) -> String {
  for_page(serde_json::json!({ "type": "feed", "from": if hub { "hub" } else { "page" } }))
}

/// The newest banners by notification id (a restart forgets them; the click then opens the window).
static NOTES: Mutex<VecDeque<(String, Meta)>> = Mutex::new(VecDeque::new());
static APP: OnceLock<AppHandle> = OnceLock::new();
/// What the last `badge` line said: the Dock icon and the hub window come and go, the number stays.
static WAITING: AtomicU32 = AtomicU32::new(0);
/// The app's own hub shows the banners and the count (its last `feed` line): what a page hands over is then left out.
static HUB_FEEDS: AtomicBool = AtomicBool::new(false);
/// The hub window whose page hands over what waits (it did, with the window's key, while no hub of the app's shows
/// the banners): where a late answer to one of a page's banners goes.
static PAGE_FEEDS: Mutex<Option<String>> = Mutex::new(None);
/// Late answers held until the hub or a page shows the banners (the app was started by the click).
static HELD: Mutex<Option<late::Waiting>> = Mutex::new(None);
/// How long a late answer waits for that before the window opens on its item instead.
const LATE_WAIT: Duration = Duration::from_secs(90);
/// The clicks of the last seconds: one that comes twice counts once (`on_toast`).
#[cfg_attr(not(windows), allow(dead_code))]
static RECENT: Mutex<Option<late::Recent>> = Mutex::new(None);
/// The app's secret for the seal on what its toasts keep (late.rs); None when it could not be read or made: the
/// toasts then keep nothing, and answer while this run of the app lasts.
#[cfg_attr(not(windows), allow(dead_code))]
static SECRET: OnceLock<Option<late::Secret>> = OnceLock::new();

#[cfg_attr(not(windows), allow(dead_code))]
fn secret() -> Option<&'static late::Secret> {
  SECRET.get().and_then(Option::as_ref)
}
const KEEP: usize = 200;

fn remember(id: &str, meta: Meta) {
  let mut p = NOTES.lock().unwrap();
  p.retain(|(i, _)| i != id);
  p.push_back((id.to_string(), meta));
  while p.len() > KEEP {
    p.pop_front();
  }
}

fn meta_of(id: &str) -> Option<Meta> {
  NOTES.lock().unwrap().iter().rev().find(|(i, _)| i == id).map(|(_, m)| m.clone())
}

fn forget(id: &str) {
  NOTES.lock().unwrap().retain(|(i, _)| i != id);
}

/// What the system says about this app's notifications. Without a yes there is no banner and no number on the Dock
/// icon.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Permission {
  Allowed,
  Denied,
  /// The system has not asked the person yet.
  Unasked,
}

impl Permission {
  /// From macOS's UNAuthorizationStatus: 0 not determined, 1 denied, 2 authorized, 3 provisional, 4 ephemeral. A
  /// status this app does not know counts as allowed: the page then says nothing.
  #[cfg_attr(not(target_os = "macos"), allow(dead_code))]
  pub fn of_status(status: isize) -> Self {
    match status {
      0 => Self::Unasked,
      1 => Self::Denied,
      _ => Self::Allowed,
    }
  }

  /// What to tell the page. macOS says "denied" for an app that has never put its question (seen on macOS 27 with
  /// fresh bundle ids), and goes on saying it while the question is up, so a no counts only once this app has asked
  /// (`asked`); until then it is "not asked", and the page offers the question, not the settings.
  pub fn known(self, asked: bool) -> Self {
    match self {
      Self::Denied if !asked => Self::Unasked,
      p => p,
    }
  }

  fn word(self) -> &'static str {
    match self {
      Self::Allowed => "allowed",
      Self::Denied => "denied",
      Self::Unasked => "unasked",
    }
  }
}

/// This app has put the system's question about notifications (the system comes back at once, with a no until the
/// person says yes): from now on its "denied" is taken as said. Kept with the app's settings.
#[cfg(target_os = "macos")]
fn mark_asked() {
  let Some(st) = APP.get().and_then(|app| app.try_state::<crate::app::AppState>()) else { return };
  let mut s = st.settings.lock().unwrap();
  if s.notify_asked {
    return;
  }
  s.notify_asked = true;
  if s.mode.is_some() {
    let _ = crate::settings::save(&st.paths.config_dir, &s);
  }
}

#[cfg(target_os = "macos")]
fn asked(app: &AppHandle) -> bool {
  app.try_state::<crate::app::AppState>().is_some_and(|st| st.settings.lock().unwrap().notify_asked)
}

/// The script that tells a hub page what the system says (web state/attention-notify.ts hears it).
pub fn page_event(p: Permission) -> String {
  let detail = serde_json::json!({ "type": "notifications", "state": p.word() });
  format!("window.dispatchEvent(new CustomEvent('piomio-desktop', {{ detail: {detail} }}))")
}

/// The app can say whether the system lets it notify: macOS, from its bundle.
pub fn tells_permission() -> bool {
  #[cfg(target_os = "macos")]
  return mac::bundled();
  #[cfg(not(target_os = "macos"))]
  false
}

/// The system's settings page for this app's notifications.
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
pub fn settings_url(bundle_id: &str) -> String {
  format!("x-apple.systempreferences:com.apple.Notifications-Settings.extension?id={bundle_id}")
}

/// The hub page in the window `from` asks about notifications (deeplink.rs NotifyAsk): it hears what the system says
/// now; `Ask` has the system put its question first (once: after that it answers at once with what the person chose),
/// and the answer reaches every hub window; `Settings` opens the system's page, where the person changes it.
pub fn on_page(app: &AppHandle, from: &str, what: crate::deeplink::NotifyAsk) {
  #[cfg(target_os = "macos")]
  {
    use crate::deeplink::NotifyAsk;
    if !mac::bundled() {
      return;
    }
    let (handle, from) = (app.clone(), from.to_string());
    match what {
      NotifyAsk::State => mac::permission(move |p| {
        if let Some(w) = handle.get_webview_window(&from) {
          let _ = w.eval(page_event(p.known(asked(&handle))));
        }
      }),
      NotifyAsk::Ask => mac::ask(move |p| {
        for w in crate::window::hub_windows(&handle) {
          let _ = w.eval(page_event(p.known(asked(&handle))));
        }
        // The Dock icon's number shows only once the system allows it.
        show_badge(&handle);
      }),
      NotifyAsk::Settings => {
        use tauri_plugin_opener::OpenerExt;
        let _ = app.opener().open_url(settings_url(&app.config().identifier), None::<&str>);
      }
    }
  }
  #[cfg(not(target_os = "macos"))]
  let _ = (app, from, what);
}

/// `private`: the app's own folder, where its settings are; the secret for its toasts' seals is kept there.
pub fn init(app: &AppHandle, private: &std::path::Path) {
  let _ = APP.set(app.clone());
  #[cfg(not(windows))]
  let _ = private;
  #[cfg(target_os = "macos")]
  mac::init();
  #[cfg(windows)]
  {
    // Before the app answers for its toasts: a click may come as soon as it does.
    let _ = SECRET.set(late::Secret::in_dir(private).map_err(|e| eprintln!("[piomio] toasts will not answer after a restart, no secret to seal them with: {e}")).ok());
    win::init(app);
  }
  #[cfg(not(any(target_os = "macos", windows)))]
  linux::init(app);
}

/// A line from the hub (without `PREFIX`). A notification shows unless the person is looking at it in a hub window;
/// one that waits for an answer always shows.
pub fn on_line(rest: &str) {
  let Some(app) = APP.get() else { return };
  match parse_line(rest) {
    Some(Line::Notify(note)) => {
      if note.ask.is_none() && crate::window::in_front(app, &note.path) {
        return;
      }
      let meta = Meta { path: note.path.clone(), ask: note.ask.clone(), page: None };
      remember(&note.id, meta.clone());
      show(app, &note, &meta);
    }
    Some(Line::Clear(ids)) => clear(app, &ids),
    Some(Line::Badge(count)) => set_waiting(app, count),
    Some(Line::Unanswered { id, message }) => not_taken(app, &id, meta_of(&id).map(|m| m.path), Some(&message)),
    Some(Line::Feed(on)) => hub_feeds(app, on),
    None => {}
  }
}

fn set_waiting(app: &AppHandle, count: u32) {
  WAITING.store(count, Ordering::SeqCst);
  crate::tray::set_waiting(app, count);
  show_badge(app);
}

/// The app's hub started or stopped showing the banners (its `feed` line; it is not running: `on` false). The pages
/// in the hub windows hear it: one whose hub shows nothing hands over what waits from now on, the others stop.
pub fn hub_feeds(app: &AppHandle, on: bool) {
  if HUB_FEEDS.swap(on, Ordering::SeqCst) == on {
    return;
  }
  for w in crate::window::hub_windows(app) {
    crate::window::tell(&w, &feed_event(on));
  }
  if on {
    // No page hands over any more; what waited for somebody to show the banners goes to the hub.
    *PAGE_FEEDS.lock().unwrap() = None;
    send_held(app);
  }
}

/// The page in the hub window `from` handed over what waits (`<scheme>://banners`, deeplink.rs): `key` is that
/// window's own (window.rs: only its top page has it, not a frame inside it and nothing outside the app), `data` the
/// link's JSON (page.rs). Left out while the app's own hub shows the banners, and the page is told so.
pub fn on_page_banners(app: &AppHandle, from: &str, key: &str, data: &str) {
  if !crate::window::has_key(from, key) {
    return;
  }
  let Some(w) = app.get_webview_window(from) else { return };
  if HUB_FEEDS.load(Ordering::SeqCst) {
    crate::window::tell(&w, &feed_event(true));
    return;
  }
  let Some(banners) = page::parse(data) else { return };
  // This window's page shows the banners from now on: what waited for somebody to do so goes to it.
  *PAGE_FEEDS.lock().unwrap() = Some(from.to_string());
  send_held(app);
  // A page takes back only what a page showed.
  let gone: Vec<String> = banners.clear.into_iter().filter(|id| meta_of(id).is_some_and(|m| m.page.is_some())).collect();
  for id in &gone {
    forget(id);
  }
  clear(app, &gone);
  for note in banners.show {
    let meta = Meta { path: note.path.clone(), ask: note.ask.clone(), page: Some(FromPage { window: from.to_string(), nonce: banners.nonce.clone() }) };
    remember(&note.id, meta.clone());
    show(app, &note, &meta);
  }
  set_waiting(app, banners.count);
}

/// A banner's answer was not taken: the hub window comes forward on the item (`path`, when the app still knows it),
/// and its page says why.
fn not_taken(app: &AppHandle, id: &str, path: Option<String>, message: Option<&str>) {
  crate::window::tell_main(app, failed_event(id, message));
  crate::app::open_ui_at(app, path);
}

/// The person clicked a banner (`TAP`) or one of its buttons. `carried`: what the banner itself kept (macOS). A
/// click opens the hub window there. An answer goes to the hub, or, for a banner a page handed over, to that page; one
/// that cannot be passed on (the hub is not running, that window is gone, the banner is too old to know its ask)
/// opens the hub window there and says so.
fn responded(id: &str, action: &str, text: Option<&str>, carried: Option<Meta>) {
  let Some(app) = APP.get() else { return };
  let meta = carried.filter(|m| safe_path(&m.path)).or_else(|| meta_of(id));
  let path = meta.as_ref().map(|m| m.path.clone());
  if action == TAP {
    crate::app::open_ui_at(app, path);
    return;
  }
  // The hub may say later that it did not take the answer: the app then still knows where the item is.
  if let Some(m) = &meta {
    remember(id, m.clone());
  }
  let sent = match meta.as_ref().and_then(|m| m.ask.as_ref().map(|ask| (m, ask))) {
    Some((m, ask)) => act_of(action, text).is_some_and(|act| match &m.page {
      Some(page) => answer_event(id, &page.nonce, &m.path, ask, &act).is_some_and(|detail| app.get_webview_window(&page.window).is_some_and(|w| crate::window::tell(&w, &detail))),
      None => answer_line(id, ask, &act).is_some_and(|l| app.try_state::<crate::app::AppState>().is_some_and(|st| st.supervisor.send_line(&l))),
    }),
    None => false,
  };
  if !sent {
    not_taken(app, id, path, None);
  }
}

/// A Windows toast was clicked: `arguments` (its own or a button's) and the text box's words, as the system hands
/// them back. They come from the toast's own event while the app that showed it runs (`shown`: that toast's item),
/// and through the system's activator at any time, also after a restart (win.rs); a click that comes both ways
/// counts once. A toast this run of the app showed answers as ever (`responded`). One left by an earlier run answers
/// late, by what it kept (`late_answer`).
///
/// The activator is open to every program the person runs, so what comes through it names a toast only under the
/// app's seal (late.rs): arguments with no seal or a wrong one (another program's, an older version's toast, a toast
/// that kept nothing) open the window and answer nothing. The toast's own event needs no proof of which toast it is,
/// and believes what the arguments kept only if they are sealed and about that same toast.
#[cfg_attr(not(windows), allow(dead_code))]
fn on_toast(shown: Option<&str>, arguments: &str, input: Option<&str>) {
  let Some(app) = APP.get() else { return };
  let Some(clicked) = toast::activation(arguments, input) else {
    if shown.is_none() {
      crate::app::open_ui(app);
    }
    return;
  };
  let kept = clicked.kept.and_then(|sealed| sealed.open(secret()?)).filter(|k| shown.is_none_or(|id| id == k.id));
  let Some(id) = shown.map(String::from).or_else(|| kept.as_ref().map(|k| k.id.clone())) else {
    crate::app::open_ui(app);
    return;
  };
  let key = format!("{id}\u{1f}{}\u{1f}{}", clicked.action, clicked.text.as_deref().unwrap_or_default());
  if !RECENT.lock().unwrap().get_or_insert_with(Default::default).first(&key, Instant::now()) {
    return;
  }
  // This run showed it and knows what it answers (a plain banner has only its click).
  let live = meta_of(&id).is_some_and(|m| clicked.action == TAP || m.ask.is_some());
  match kept {
    Some(kept) if !live => late_answer(app, kept, &clicked.action, clicked.text.as_deref()),
    _ => responded(&id, &clicked.action, clicked.text.as_deref(), None),
  }
}

/// A click on a toast an earlier run of the app left behind. Its own click opens the hub window on the item. An
/// answer goes to whoever shows the banners now, who takes it only for what still waits there (late.rs); while
/// nobody does (the app has just started) it is held. One that cannot be delivered opens the hub window on the item
/// and says so.
#[cfg_attr(not(windows), allow(dead_code))]
fn late_answer(app: &AppHandle, kept: late::Kept, action: &str, text: Option<&str>) {
  if action == TAP {
    crate::app::open_ui_at(app, Some(kept.path));
    return;
  }
  // The hub may say later that it did not take the answer: the app then knows where the item is.
  remember(&kept.id, Meta { path: kept.path.clone(), ask: None, page: None });
  let Some(act) = act_of(action, text) else { return not_taken(app, &kept.id, Some(kept.path), None) };
  let page = PAGE_FEEDS.lock().unwrap().clone();
  match late::route(&kept, &act, late::Feeds { hub: HUB_FEEDS.load(Ordering::SeqCst), page: page.as_deref() }) {
    late::Route::Wait => {
      let dropped = HELD.lock().unwrap().get_or_insert_with(Default::default).hold(kept, act, Instant::now());
      for k in dropped {
        not_taken(app, &k.id, Some(k.path), None);
      }
      let app = app.clone();
      std::thread::spawn(move || {
        std::thread::sleep(LATE_WAIT + Duration::from_secs(1));
        let over = HELD.lock().unwrap().get_or_insert_with(Default::default).expired(Instant::now(), LATE_WAIT);
        for k in over {
          not_taken(&app, &k.id, Some(k.path), None);
        }
      });
    }
    to => send_late(app, kept, to),
  }
}

/// Passes a late answer on; one that does not go (the hub is not running, that window is gone) is not taken.
fn send_late(app: &AppHandle, kept: late::Kept, to: late::Route) {
  let sent = match to {
    late::Route::Hub(line) => app.try_state::<crate::app::AppState>().is_some_and(|st| st.supervisor.send_line(&line)),
    late::Route::Page { window, detail } => app.get_webview_window(&window).is_some_and(|w| crate::window::tell(&w, &detail)),
    late::Route::Wait | late::Route::Fail => false,
  };
  if !sent {
    not_taken(app, &kept.id, Some(kept.path), None);
  }
}

/// Somebody shows the banners now: the late answers that waited for it go there.
fn send_held(app: &AppHandle) {
  let page = PAGE_FEEDS.lock().unwrap().clone();
  let feeds = late::Feeds { hub: HUB_FEEDS.load(Ordering::SeqCst), page: page.as_deref() };
  // Taken out first: passing one on may open a window, and must not hold the list meanwhile.
  let ready = HELD.lock().unwrap().as_mut().map(|w| w.ready(feeds)).unwrap_or_default();
  for (kept, to) in ready {
    send_late(app, kept, to);
  }
}

/// The Dock icon's badge on macOS, the taskbar button's red dot on Windows: again whenever the icon or the hub window
/// comes back.
pub fn show_badge(app: &AppHandle) {
  let count = WAITING.load(Ordering::SeqCst);
  #[cfg(target_os = "macos")]
  {
    let label = (count > 0).then(|| count.to_string());
    let _ = app.run_on_main_thread(move || mac::dock_badge(label));
  }
  #[cfg(windows)]
  if let Some(w) = app.get_webview_window(crate::window::MAIN) {
    let _ = w.set_overlay_icon((count > 0).then(win::dot));
  }
  #[cfg(not(any(target_os = "macos", windows)))]
  let _ = (app, count);
}

/// A category of its own for every list of quick replies in use: the system knows a banner's buttons by its category,
/// and the set it is given replaces the one before, so the lists still on screen stay in it.
#[cfg_attr(windows, allow(dead_code))]
#[derive(Default)]
struct Choices {
  /// (category id, button titles), the most recently used last.
  lists: VecDeque<(String, Vec<String>)>,
}

#[cfg_attr(windows, allow(dead_code))]
impl Choices {
  /// Older lists go: their banners keep the click and lose the buttons.
  const KEEP: usize = 24;

  /// The category for these options; true when the set changed and has to be registered again.
  fn category(&mut self, options: &[String]) -> (String, bool) {
    let titles = button_titles(options);
    let id = category_id(&titles);
    if let Some(at) = self.lists.iter().position(|(i, _)| *i == id) {
      let list = self.lists.remove(at).expect("in range");
      self.lists.push_back(list);
      return (id, false);
    }
    self.lists.push_back((id.clone(), titles));
    while self.lists.len() > Self::KEEP {
      self.lists.pop_front();
    }
    (id, true)
  }
}

/// The first quick replies as button titles: one line each, cut to what a button shows.
fn button_titles(options: &[String]) -> Vec<String> {
  const MAX: usize = 40;
  options
    .iter()
    .take(CHOICE_BUTTONS)
    .map(|o| {
      let line = o.split_whitespace().collect::<Vec<_>>().join(" ");
      if line.chars().count() > MAX {
        format!("{}…", line.chars().take(MAX - 1).collect::<String>().trim_end())
      } else {
        line
      }
    })
    .collect()
}

/// The same titles give the same category (FNV-1a over them), so a repeated question registers nothing new.
#[cfg_attr(windows, allow(dead_code))]
fn category_id(titles: &[String]) -> String {
  let mut h: u64 = 0xcbf2_9ce4_8422_2325;
  for b in titles.iter().flat_map(|t| t.bytes().chain([0x1f])) {
    h = (h ^ u64::from(b)).wrapping_mul(0x0000_0100_0000_01b3);
  }
  format!("piomio.choices.{h:016x}")
}

#[cfg(target_os = "macos")]
fn show(_app: &AppHandle, note: &Note, meta: &Meta) {
  mac::show(note, meta);
}

#[cfg(windows)]
fn show(_app: &AppHandle, note: &Note, meta: &Meta) {
  // What the toast keeps for the time after this run of the app, under the app's seal (late.rs).
  let kept = secret().and_then(|secret| Some(late::Kept::of(&note.id, &meta.path, meta.page.as_ref().map(|p| p.nonce.as_str()))?.seal(secret)));
  win::show(note, kept.as_ref());
}

#[cfg(not(any(target_os = "macos", windows)))]
fn show(app: &AppHandle, note: &Note, _meta: &Meta) {
  linux::show(app, note);
}

/// Takes these banners back: they are answered or gone.
fn clear(app: &AppHandle, ids: &[String]) {
  #[cfg(target_os = "macos")]
  {
    let _ = app;
    mac::clear(ids);
  }
  #[cfg(windows)]
  {
    let _ = app;
    win::clear(ids);
  }
  #[cfg(not(any(target_os = "macos", windows)))]
  linux::clear(app, ids);
}

/// The notification plugin knows a notification by a number: this one stands for the hub's id (FNV-1a, folded into
/// what is positive in 32 bits).
#[cfg_attr(any(target_os = "macos", windows), allow(dead_code))]
fn numeric_id(id: &str) -> i32 {
  let mut h: u64 = 0xcbf2_9ce4_8422_2325;
  for b in id.bytes() {
    h = (h ^ u64::from(b)).wrapping_mul(0x0000_0100_0000_01b3);
  }
  ((h ^ (h >> 31)) & 0x7fff_ffff) as i32
}

#[cfg(not(any(target_os = "macos", windows)))]
mod linux {
  //! Linux, through the notification plugin (the freedesktop notification server): a click opens the hub window
  //! there, an approval has its two buttons and a question its quick replies where the server shows actions, and a
  //! banner is closed once its item is answered elsewhere. The server has no text box: a typed reply is given in the
  //! window the click opens.

  use std::sync::Mutex;

  use tauri::AppHandle;
  use tauri_plugin_notification::{Action, ActionType, NotificationExt};

  use super::{numeric_id, Ask, Choices, Note, APPROVE, CHOOSE, DENY};
  use crate::i18n::texts;

  const APPROVAL: &str = "piomio.approval";
  /// The notification's own id travels with it: the plugin's ids are numbers.
  const NOTE: &str = "note";

  static CHOICES: Mutex<Choices> = Mutex::new(Choices { lists: std::collections::VecDeque::new() });

  pub fn init(app: &AppHandle) {
    let t = texts();
    let n = app.notification();
    let buttons = vec![Action::builder(APPROVE, t.t("notify.allow")).build(), Action::builder(DENY, t.t("notify.deny")).build()];
    let _ = n.register_action_types(vec![ActionType::builder(APPROVAL).actions(buttons).build()]);
    // With a handler the plugin reports what the person does with a banner (`TAP` is its word for the banner's own
    // click too), shows an action type's buttons, and can close a banner it showed.
    let _ = n.on_action(|performed| {
      let id = performed.notification().and_then(|n| n.extra().get(NOTE)).and_then(|v| v.as_str());
      if let Some(id) = id {
        super::responded(id, performed.action_id(), None, None);
      }
    });
  }

  /// The action type whose buttons this ask needs; a new list of quick replies is registered first.
  fn action_type(app: &AppHandle, ask: &Ask) -> Option<String> {
    match ask {
      Ask::Approval { .. } => Some(APPROVAL.into()),
      Ask::Reply { .. } => None,
      Ask::Choices { options, .. } => {
        let mut choices = CHOICES.lock().unwrap();
        let (id, changed) = choices.category(options);
        if changed {
          let titles = choices.lists.back().map(|(_, titles)| titles.clone()).unwrap_or_default();
          let buttons = titles.iter().enumerate().map(|(i, title)| Action::builder(format!("{CHOOSE}{i}"), title).build()).collect();
          let _ = app.notification().register_action_types(vec![ActionType::builder(&id).actions(buttons).build()]);
        }
        Some(id)
      }
    }
  }

  pub fn show(app: &AppHandle, note: &Note) {
    let title = match &note.agent {
      Some(a) if !a.is_empty() => format!("{a}: {}", note.title),
      _ => note.title.clone(),
    };
    let mut b = app.notification().builder().id(numeric_id(&note.id)).title(title).body(&note.body).extra(NOTE, &note.id);
    if let Some(kind) = note.ask.as_ref().and_then(|ask| action_type(app, ask)) {
      b = b.action_type_id(kind);
    }
    if !note.silent {
      b = b.sound("Default");
    }
    let _ = b.show();
  }

  /// Closes the banners of these items that the server still shows.
  pub fn clear(app: &AppHandle, ids: &[String]) {
    if !ids.is_empty() {
      let _ = app.notification().remove_active(ids.iter().map(|id| numeric_id(id)).collect());
    }
  }
}

#[cfg(target_os = "macos")]
mod mac {
  //! The system's UserNotifications: they need the app's bundle (a dev run from `tauri dev` has none and shows none).

  use std::ptr::NonNull;
  use std::sync::Mutex;

  use block2::RcBlock;
  use objc2::rc::Retained;
  use objc2::runtime::{AnyObject, Bool, ProtocolObject};
  use objc2::{define_class, msg_send, AllocAnyThread, MainThreadMarker};
  use objc2_app_kit::NSApp;
  use objc2_foundation::{NSArray, NSDictionary, NSError, NSObject, NSObjectProtocol, NSSet, NSString};
  use objc2_user_notifications::{
    UNAuthorizationOptions, UNMutableNotificationContent, UNNotification, UNNotificationAction, UNNotificationActionOptions, UNNotificationCategory,
    UNNotificationCategoryOptions, UNNotificationContent, UNNotificationDefaultActionIdentifier, UNNotificationDismissActionIdentifier,
    UNNotificationPresentationOptions, UNNotificationRequest, UNNotificationResponse, UNNotificationSettings, UNNotificationSound, UNTextInputNotificationAction,
    UNTextInputNotificationResponse, UNUserNotificationCenter, UNUserNotificationCenterDelegate,
  };

  use super::{Ask, Choices, Meta, Note, Permission, APPROVE, CHOOSE, DENY, REPLY, TAP};
  use crate::i18n::texts;

  const APPROVAL_CATEGORY: &str = "piomio.approval";
  const REPLY_CATEGORY: &str = "piomio.reply";
  /// The notification's userInfo key for its `Meta`, as JSON.
  const INFO: &str = "piomio";

  static CHOICES: Mutex<Choices> = Mutex::new(Choices { lists: std::collections::VecDeque::new() });

  fn ns(s: &str) -> Retained<NSString> {
    NSString::from_str(s)
  }

  define_class!(
    #[unsafe(super(NSObject))]
    #[name = "PiomioNotificationDelegate"]
    struct Delegate;

    unsafe impl NSObjectProtocol for Delegate {}

    unsafe impl UNUserNotificationCenterDelegate for Delegate {
      // The app is in front but the hub window is not (another window, the tray): the banner shows all the same.
      #[unsafe(method(userNotificationCenter:willPresentNotification:withCompletionHandler:))]
      fn will_present(&self, _center: &UNUserNotificationCenter, _n: &UNNotification, done: &block2::DynBlock<dyn Fn(UNNotificationPresentationOptions)>) {
        done.call((UNNotificationPresentationOptions::Banner | UNNotificationPresentationOptions::List | UNNotificationPresentationOptions::Sound,));
      }

      // A click on the banner, one of its buttons (with the typed text, for the reply), or its dismissal.
      #[unsafe(method(userNotificationCenter:didReceiveNotificationResponse:withCompletionHandler:))]
      fn did_receive(&self, _center: &UNUserNotificationCenter, response: &UNNotificationResponse, done: &block2::DynBlock<dyn Fn()>) {
        let request = response.notification().request();
        let id = request.identifier().to_string();
        let action = response.actionIdentifier();
        // SAFETY: the framework's own constant strings.
        let (tap, dismissed) = unsafe { (&*action == UNNotificationDefaultActionIdentifier, &*action == UNNotificationDismissActionIdentifier) };
        if !dismissed {
          let action = if tap { TAP.to_string() } else { action.to_string() };
          let text = response.downcast_ref::<UNTextInputNotificationResponse>().map(|r| r.userText().to_string());
          super::responded(&id, &action, text.as_deref(), carried(&request.content()));
        }
        done.call(());
      }
    }
  );

  impl Delegate {
    fn new() -> Retained<Self> {
      unsafe { msg_send![Self::alloc(), init] }
    }
  }

  pub fn bundled() -> bool {
    std::env::current_exe().map(|p| p.to_string_lossy().contains(".app/Contents/MacOS/")).unwrap_or(false)
  }

  pub fn init() {
    if !bundled() {
      return;
    }
    let center = UNUserNotificationCenter::currentNotificationCenter();
    // The center keeps its delegate weakly: this one lives as long as the app.
    let delegate = Delegate::new();
    center.setDelegate(Some(ProtocolObject::from_ref(&*delegate)));
    std::mem::forget(delegate);
    register(&CHOICES.lock().unwrap());
  }

  fn button(id: &str, title: &str, options: UNNotificationActionOptions) -> Retained<UNNotificationAction> {
    UNNotificationAction::actionWithIdentifier_title_options(&ns(id), &ns(title), options)
  }

  /// "Reply": the banner opens a text field with a Send button.
  fn reply_button() -> Retained<UNNotificationAction> {
    let t = texts();
    Retained::into_super(UNTextInputNotificationAction::actionWithIdentifier_title_options_textInputButtonTitle_textInputPlaceholder(
      &ns(REPLY),
      &ns(&t.t("notify.reply")),
      UNNotificationActionOptions::empty(),
      &ns(&t.t("notify.send")),
      &ns(&t.t("notify.placeholder")),
    ))
  }

  fn category(id: &str, buttons: &[Retained<UNNotificationAction>]) -> Retained<UNNotificationCategory> {
    UNNotificationCategory::categoryWithIdentifier_actions_intentIdentifiers_options(
      &ns(id),
      &NSArray::from_retained_slice(buttons),
      &NSArray::new(),
      UNNotificationCategoryOptions::empty(),
    )
  }

  /// Tells the system every kind of banner there is: the two fixed ones and the lists of quick replies in use. None of
  /// the buttons brings the app to the front: the answer goes to the hub in the background.
  fn register(choices: &Choices) {
    let t = texts();
    let plain = UNNotificationActionOptions::empty();
    let mut all = vec![
      category(APPROVAL_CATEGORY, &[button(APPROVE, &t.t("notify.allow"), plain), button(DENY, &t.t("notify.deny"), UNNotificationActionOptions::Destructive)]),
      category(REPLY_CATEGORY, &[reply_button()]),
    ];
    for (id, titles) in &choices.lists {
      let mut buttons: Vec<_> = titles.iter().enumerate().map(|(i, title)| button(&format!("{CHOOSE}{i}"), title, plain)).collect();
      buttons.push(reply_button());
      all.push(category(id, &buttons));
    }
    UNUserNotificationCenter::currentNotificationCenter().setNotificationCategories(&NSSet::from_retained_slice(&all));
  }

  /// The category whose buttons this ask needs, registered first when it is a new list of quick replies.
  fn category_of(ask: &Ask) -> String {
    match ask {
      Ask::Approval { .. } => APPROVAL_CATEGORY.into(),
      Ask::Reply { .. } => REPLY_CATEGORY.into(),
      Ask::Choices { options, .. } => {
        let mut choices = CHOICES.lock().unwrap();
        let (id, changed) = choices.category(options);
        if changed {
          register(&choices);
        }
        id
      }
    }
  }

  /// What the banner kept for its click and its buttons.
  fn carried(content: &UNNotificationContent) -> Option<Meta> {
    let info = content.userInfo();
    // SAFETY: -[NSDictionary objectForKey:] takes an object and gives an object or nil.
    let value: Option<Retained<AnyObject>> = unsafe { msg_send![&*info, objectForKey: &*ns(INFO)] };
    let json = value?.downcast::<NSString>().ok()?.to_string();
    serde_json::from_str(&json).ok()
  }

  pub fn show(note: &Note, meta: &Meta) {
    if !bundled() {
      return;
    }
    let content = UNMutableNotificationContent::new();
    content.setTitle(&ns(&note.title));
    if let Some(agent) = note.agent.as_deref().filter(|a| !a.is_empty()) {
      content.setSubtitle(&ns(agent));
      content.setThreadIdentifier(&ns(agent));
    }
    content.setBody(&ns(&note.body));
    if !note.silent {
      content.setSound(Some(&UNNotificationSound::defaultSound()));
    }
    if let Some(ask) = &note.ask {
      content.setCategoryIdentifier(&ns(&category_of(ask)));
    }
    if let Ok(json) = serde_json::to_string(meta) {
      let info = NSDictionary::<NSString, NSString>::from_slices(&[&*ns(INFO)], &[&*ns(&json)]);
      // SAFETY: a dictionary of strings is a property list, which is what userInfo takes.
      let _: () = unsafe { msg_send![&*content, setUserInfo: &*info] };
    }
    let request = UNNotificationRequest::requestWithIdentifier_content_trigger(&ns(&note.id), &content, None);
    // The first time macOS asks the person; after that it answers at once with what they chose. The badge is asked
    // for with the rest: the Dock icon's number is the person's to switch off in the same place.
    let center = UNUserNotificationCenter::currentNotificationCenter();
    let then = RcBlock::new(move |granted: Bool, _err: *mut NSError| {
      super::mark_asked();
      if granted.as_bool() {
        UNUserNotificationCenter::currentNotificationCenter().addNotificationRequest_withCompletionHandler(&request, None);
      }
    });
    center.requestAuthorizationWithOptions_completionHandler(UNAuthorizationOptions::Alert | UNAuthorizationOptions::Sound | UNAuthorizationOptions::Badge, &then);
  }

  /// What the system says now about the app's notifications. `then` runs on a thread of the system's.
  pub fn permission(then: impl Fn(Permission) + Send + 'static) {
    let block = RcBlock::new(move |settings: NonNull<UNNotificationSettings>| {
      // SAFETY: the system hands a valid settings object for the length of the call.
      let status = unsafe { settings.as_ref() }.authorizationStatus();
      then(Permission::of_status(status.0));
    });
    UNUserNotificationCenter::currentNotificationCenter().getNotificationSettingsWithCompletionHandler(&block);
  }

  /// The system's own question (banners, sounds, the Dock icon's number), then what it says. Asked before, it answers
  /// at once with what the person chose then.
  pub fn ask(then: impl Fn(Permission) + Send + Clone + 'static) {
    let block = RcBlock::new(move |_granted: Bool, _err: *mut NSError| {
      super::mark_asked();
      permission(then.clone())
    });
    UNUserNotificationCenter::currentNotificationCenter()
      .requestAuthorizationWithOptions_completionHandler(UNAuthorizationOptions::Alert | UNAuthorizationOptions::Sound | UNAuthorizationOptions::Badge, &block);
  }

  /// Takes these banners out of the Notification Centre (and off the screen).
  pub fn clear(ids: &[String]) {
    if !bundled() || ids.is_empty() {
      return;
    }
    let ids: Vec<_> = ids.iter().map(|i| ns(i)).collect();
    UNUserNotificationCenter::currentNotificationCenter().removeDeliveredNotificationsWithIdentifiers(&NSArray::from_retained_slice(&ids));
  }

  /// The number on the Dock icon; none for nothing. On the main thread.
  pub fn dock_badge(label: Option<String>) {
    let Some(mtm) = MainThreadMarker::new() else { return };
    let label = label.map(|l| ns(&l));
    NSApp(mtm).dockTile().setBadgeLabel(label.as_deref());
  }
}

#[cfg(test)]
mod tests {
  use super::*;

  fn approval() -> Ask {
    Ask::Approval { approval: "apr_1".into() }
  }

  fn choices() -> Ask {
    Ask::Choices { message: "m_1".into(), conversation: "c_1".into(), options: vec!["Yes".into(), "No".into()] }
  }

  #[test]
  fn reads_the_hubs_line() {
    let n = parse(r#"{"id":"n_1","title":"Build is green","body":"All pass.","agent":"Coder","path":"/agent/coder","silent":true}"#).unwrap();
    assert_eq!(n, Note { id: "n_1".into(), title: "Build is green".into(), body: "All pass.".into(), agent: Some("Coder".into()), path: "/agent/coder".into(), silent: true, ask: None });
    assert!(parse("not json").is_none());
    // The click opens only the hub's own pages.
    assert!(parse(r#"{"id":"n","title":"t","body":"b","path":"//evil.example/x"}"#).is_none());
    assert!(parse(r#"{"id":"n","title":"t","body":"b","path":"javascript:alert(1)"}"#).is_none());
    assert!(parse(r#"{"id":"n","title":"t","body":"b","path":"/tasks/t_1"}"#).is_some());
    assert!(parse(r#"{"id":"","title":"t","body":"b","path":"/tasks/t_1"}"#).is_none());
  }

  #[test]
  fn reads_what_a_banner_asks() {
    let note = |ask: &str| parse(&format!(r#"{{"id":"approval:apr_1","title":"t","body":"b","path":"/agent/a","ask":{ask}}}"#)).unwrap();
    assert_eq!(note(r#"{"kind":"approval","approval":"apr_1"}"#).ask, Some(approval()));
    assert_eq!(note(r#"{"kind":"reply","conversation":"c_1"}"#).ask, Some(Ask::Reply { conversation: "c_1".into() }));
    assert_eq!(note(r#"{"kind":"choices","message":"m_1","conversation":"c_1","options":["Yes","No"]}"#).ask, Some(choices()));
    // An ask the app cannot read leaves a plain notification.
    for odd in [r#"{"kind":"vote"}"#, r#"{"kind":"approval"}"#, r#""approval""#, "null", "7", r#"{"kind":"choices","message":"m","conversation":"c","options":[]}"#] {
      let n = note(odd);
      assert_eq!((n.ask, n.id.as_str()), (None, "approval:apr_1"), "{odd}");
    }
  }

  #[test]
  fn tells_the_hubs_lines_apart() {
    assert!(matches!(parse_line(r#"notify {"id":"n","title":"t","body":"b","path":"/tasks/t_1"}"#), Some(Line::Notify(n)) if n.id == "n"));
    assert_eq!(parse_line(r#"clear {"ids":["approval:apr_1","question:m_2",""]}"#), Some(Line::Clear(vec!["approval:apr_1".into(), "question:m_2".into()])));
    assert_eq!(parse_line(r#"clear {"ids":[]}"#), Some(Line::Clear(vec![])));
    assert_eq!(parse_line(r#"badge {"count":2}"#), Some(Line::Badge(2)));
    assert_eq!(parse_line(r#"badge {"count":0}"#), Some(Line::Badge(0)));
    assert_eq!(parse_line("badge {\"count\":3}\r"), Some(Line::Badge(3)));
    for odd in ["", "notify", "notify {nope", "clear {}", r#"clear {"ids":"n"}"#, r#"badge {"count":-1}"#, r#"badge {"count":1.5}"#, r#"badge {"count":"2"}"#, r#"other {"count":2}"#] {
      assert_eq!(parse_line(odd), None, "{odd}");
    }
  }

  #[test]
  fn reads_what_the_hub_says_about_an_answer_and_about_who_shows_the_banners() {
    assert_eq!(
      parse_line(r#"unanswered {"id":"approval:apr_1","message":"This approval has already been handled (denied)"}"#),
      Some(Line::Unanswered { id: "approval:apr_1".into(), message: "This approval has already been handled (denied)".into() })
    );
    assert_eq!(parse_line(r#"unanswered {"id":"n_1"}"#), Some(Line::Unanswered { id: "n_1".into(), message: String::new() }));
    assert!(matches!(parse_line(&format!(r#"unanswered {{"id":"n_1","message":"{}"}}"#, "я".repeat(900))), Some(Line::Unanswered { message, .. }) if message.chars().count() == 500));
    assert_eq!(parse_line(r#"feed {"on":true}"#), Some(Line::Feed(true)));
    assert_eq!(parse_line(r#"feed {"on":false}"#), Some(Line::Feed(false)));
    for odd in [r#"unanswered {"id":""}"#, r#"unanswered {"message":"x"}"#, "unanswered {", r#"feed {"on":1}"#, "feed {}", r#"feed {"on":"true"}"#] {
      assert_eq!(parse_line(odd), None, "{odd}");
    }
  }

  #[test]
  fn tells_the_page_which_of_its_banners_was_answered() {
    let json = |s: Option<String>| serde_json::from_str::<serde_json::Value>(&s.unwrap()).unwrap();
    assert_eq!(
      json(answer_event("approval:apr_1", "nonce-1", "/agent/coder", &approval(), &Act::Approve)),
      serde_json::json!({ "type": "answer", "id": "approval:apr_1", "nonce": "nonce-1", "path": "/agent/coder", "action": "approve" })
    );
    assert_eq!(json(answer_event("question:m_1", "n", "/chat/c_1", &choices(), &Act::Choose(1)))["index"], 1);
    let reply = json(answer_event("question:m_1", "n", "/chat/c_1", &choices(), &Act::Reply(format!("  On it\u{2028}{} ", "я".repeat(9000)))));
    assert_eq!((reply["action"].as_str(), reply["text"].as_str().map(|t| t.chars().count())), (Some("reply"), Some(8000)));
    // What goes into the page's script is one line, whatever was typed, and reads back as it was typed.
    let typed = answer_event("n", "n", "/chat/c_1", &Ask::Reply { conversation: "c".into() }, &Act::Reply("</script>'\"\n\u{2028}`${x}`".into())).unwrap();
    assert!(!typed.contains(['\n', '\r', '\u{2028}', '\u{2029}']), "{typed}");
    assert_eq!(serde_json::from_str::<serde_json::Value>(&typed).unwrap()["text"], "</script>'\"\n\u{2028}`${x}`");
    // Nothing the ask does not offer reaches the page.
    assert_eq!(answer_event("n", "n", "/chat/c_1", &approval(), &Act::Reply("yes".into())), None);
    assert_eq!(answer_event("n", "n", "/chat/c_1", &choices(), &Act::Choose(2)), None);
    assert_eq!(answer_event("n", "n", "/chat/c_1", &choices(), &Act::Approve), None);
  }

  #[test]
  fn tells_the_page_why_an_answer_was_not_taken_and_who_shows_the_banners() {
    assert_eq!(failed_event("approval:apr_1", Some("Approval not found")), r#"{"id":"approval:apr_1","message":"Approval not found","type":"failed"}"#);
    assert_eq!(failed_event("n_1", None), r#"{"id":"n_1","type":"failed"}"#);
    assert_eq!(failed_event("n_1", Some("  ")), r#"{"id":"n_1","type":"failed"}"#);
    assert!(!failed_event("n_1", Some("a\nb\u{2028}c")).contains(['\n', '\u{2028}']));
    assert_eq!(feed_event(true), r#"{"from":"hub","type":"feed"}"#);
    assert_eq!(feed_event(false), r#"{"from":"page","type":"feed"}"#);
  }

  #[test]
  fn a_pages_banner_keeps_whose_it_is() {
    let meta = Meta { path: "/agent/coder".into(), ask: Some(approval()), page: Some(FromPage { window: "main".into(), nonce: "nonce-1".into() }) };
    let json = serde_json::to_string(&meta).unwrap();
    assert_eq!(serde_json::from_str::<Meta>(&json).unwrap(), meta);
    // A banner of the hub's, and one an older app left in the Notification Centre, has no page.
    assert_eq!(serde_json::from_str::<Meta>(r#"{"path":"/agent/a","ask":{"kind":"approval","approval":"apr_1"}}"#).unwrap().page, None);
  }

  #[test]
  fn an_id_has_a_number_for_the_notification_plugin() {
    assert_eq!(numeric_id("approval:apr_1"), numeric_id("approval:apr_1"));
    assert_ne!(numeric_id("approval:apr_1"), numeric_id("approval:apr_2"));
    for id in ["", "n", "approval:apr_1", &"x".repeat(300), "я"] {
      assert!(numeric_id(id) >= 0, "{id}");
    }
  }

  #[test]
  fn reads_a_banners_buttons() {
    assert_eq!(act_of("approve", None), Some(Act::Approve));
    assert_eq!(act_of("deny", None), Some(Act::Deny));
    assert_eq!(act_of("reply", Some("Later")), Some(Act::Reply("Later".into())));
    assert_eq!(act_of("reply", None), None);
    assert_eq!(act_of("choose:2", None), Some(Act::Choose(2)));
    for odd in ["choose:", "choose:x", "choose:-1", "tap", "", "com.apple.UNNotificationDismissActionIdentifier"] {
      assert_eq!(act_of(odd, None), None, "{odd}");
    }
  }

  #[test]
  fn writes_the_answer_for_the_hub() {
    assert_eq!(
      answer_line("approval:apr_1", &approval(), &Act::Approve).unwrap(),
      r#"answer {"id":"approval:apr_1","action":"approve","ask":{"kind":"approval","approval":"apr_1"}}"#
    );
    assert_eq!(answer_line("n", &approval(), &Act::Deny).unwrap(), r#"answer {"id":"n","action":"deny","ask":{"kind":"approval","approval":"apr_1"}}"#);
    assert_eq!(
      answer_line("question:m_1", &choices(), &Act::Choose(1)).unwrap(),
      r#"answer {"id":"question:m_1","action":"choose","ask":{"kind":"choices","message":"m_1","conversation":"c_1","options":["Yes","No"]},"index":1}"#
    );
    assert_eq!(
      answer_line("n", &Ask::Reply { conversation: "c_1".into() }, &Act::Reply("  On it.\nTomorrow \"early\"  ".into())).unwrap(),
      r#"answer {"id":"n","action":"reply","ask":{"kind":"reply","conversation":"c_1"},"text":"On it.\nTomorrow \"early\""}"#
    );
    assert!(answer_line("n", &choices(), &Act::Reply("Maybe".into())).unwrap().ends_with(r#""text":"Maybe"}"#));
    // Whatever is typed, the answer is one line, and no longer than the hub takes.
    let long = answer_line("n", &Ask::Reply { conversation: "c".into() }, &Act::Reply(format!("a\r\nb\u{2028}{}", "я".repeat(9000)))).unwrap();
    assert!(!long.contains(['\n', '\r', '\u{2028}', '\u{2029}']));
    assert!(long.contains("a\\r\\nb\\u2028я"), "{}", &long[..120]);
    let text = serde_json::from_str::<serde_json::Value>(long.strip_prefix("answer ").unwrap()).unwrap()["text"].as_str().unwrap().to_string();
    assert_eq!(text.chars().count(), 8000);
  }

  #[test]
  fn answers_only_what_the_ask_offers() {
    let reply = Ask::Reply { conversation: "c_1".into() };
    assert_eq!(answer_line("n", &reply, &Act::Approve), None);
    assert_eq!(answer_line("n", &choices(), &Act::Deny), None);
    assert_eq!(answer_line("n", &approval(), &Act::Reply("yes".into())), None);
    assert_eq!(answer_line("n", &reply, &Act::Reply("  \n ".into())), None);
    assert_eq!(answer_line("n", &reply, &Act::Choose(0)), None);
    assert_eq!(answer_line("n", &choices(), &Act::Choose(2)), None);
  }

  #[test]
  fn remembers_where_a_click_goes_and_what_it_answers() {
    remember("n_a", Meta { path: "/agent/a".into(), ask: None, page: None });
    remember("approval:apr_9", Meta { path: "/tasks/b".into(), ask: Some(approval()), page: None });
    assert_eq!(meta_of("n_a").map(|m| m.path).as_deref(), Some("/agent/a"));
    assert_eq!(meta_of("approval:apr_9").and_then(|m| m.ask), Some(approval()));
    assert_eq!(meta_of("n_zzz"), None);
    // The newest wins, and takes the older one's place.
    remember("n_a", Meta { path: "/agent/a2".into(), ask: None, page: None });
    assert_eq!(meta_of("n_a").map(|m| m.path).as_deref(), Some("/agent/a2"));
    assert_eq!(NOTES.lock().unwrap().iter().filter(|(i, _)| i == "n_a").count(), 1);
  }

  #[test]
  fn a_banner_carries_what_its_buttons_answer() {
    let meta = Meta { path: "/chat/c_1".into(), ask: Some(choices()), page: None };
    let json = serde_json::to_string(&meta).unwrap();
    assert_eq!(serde_json::from_str::<Meta>(&json).unwrap(), meta);
    assert_eq!(serde_json::to_string(&Meta { path: "/agent/a".into(), ask: None, page: None }).unwrap(), r#"{"path":"/agent/a"}"#);
  }

  #[test]
  fn reads_what_the_system_says_about_notifications() {
    assert_eq!(Permission::of_status(0), Permission::Unasked);
    // macOS says "denied" before the app has asked: the no counts once it has.
    assert_eq!(Permission::Denied.known(false), Permission::Unasked);
    assert_eq!(Permission::Denied.known(true), Permission::Denied);
    assert_eq!(Permission::Allowed.known(false), Permission::Allowed);
    assert_eq!(Permission::Unasked.known(true), Permission::Unasked);
    assert_eq!(Permission::of_status(1), Permission::Denied);
    for allowed in [2, 3, 4, 9] {
      assert_eq!(Permission::of_status(allowed), Permission::Allowed, "{allowed}");
    }
  }

  #[test]
  fn tells_the_page_what_the_system_says() {
    assert_eq!(page_event(Permission::Denied), r#"window.dispatchEvent(new CustomEvent('piomio-desktop', { detail: {"state":"denied","type":"notifications"} }))"#);
    assert!(page_event(Permission::Unasked).contains(r#""state":"unasked""#));
    assert!(page_event(Permission::Allowed).contains(r#""state":"allowed""#));
    assert_eq!(settings_url("ai.piomio.app"), "x-apple.systempreferences:com.apple.Notifications-Settings.extension?id=ai.piomio.app");
  }

  #[test]
  fn quick_replies_become_buttons() {
    let options: Vec<String> = ["Yes", "  Not\n now ", "Ask me again tomorrow morning when the build has finished running", "Fourth"].iter().map(|s| s.to_string()).collect();
    let titles = button_titles(&options);
    assert_eq!(titles.len(), 3);
    assert_eq!(titles[..2], ["Yes".to_string(), "Not now".to_string()]);
    assert_eq!(titles[2], "Ask me again tomorrow morning when the…");
    assert_eq!(button_titles(&["x".repeat(60)])[0].chars().count(), 40);
  }

  #[test]
  fn a_list_of_quick_replies_has_one_category() {
    let list = |a: &[&str]| a.iter().map(|s| s.to_string()).collect::<Vec<_>>();
    let mut c = Choices::default();
    let (yes_no, new) = c.category(&list(&["Yes", "No"]));
    assert!(new && yes_no.starts_with("piomio.choices."), "{yes_no}");
    assert_eq!(c.category(&list(&["Yes", "No"])), (yes_no.clone(), false));
    let (other, new) = c.category(&list(&["No", "Yes"]));
    assert!(new && other != yes_no);
    // Where one title ends is part of it.
    assert_ne!(category_id(&list(&["ab", "c"])), category_id(&list(&["a", "bc"])));
    // The lists in use stay; the oldest go.
    for i in 0..Choices::KEEP {
      c.category(&list(&["Yes", "No"]));
      c.category(&list(&[&format!("Option {i}")]));
    }
    assert_eq!(c.lists.len(), Choices::KEEP);
    assert!(c.lists.iter().any(|(id, _)| *id == yes_no));
    assert!(!c.lists.iter().any(|(id, _)| *id == other));
  }
}
