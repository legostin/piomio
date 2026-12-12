//! A banner's answer when the app that showed the banner is gone. A Windows toast stays in the notification centre
//! after the app quits, and the person may click one of its buttons once the app runs again (or click it to start the
//! app): the system then hands the click to the app's activator (win.rs), and the handler the toast had in memory is
//! no more. The toast kept what it is about in its arguments (`Kept`, written by toast.rs): the item's id, where its
//! click leads, and the mark of the page that handed it over, if one did.
//!
//! Any program the person runs can hand the app arguments of its own through the activator, so what a toast kept is
//! believed only with the app's seal on it: a MAC over all of it (`Kept::seal`), made with a secret the app keeps in
//! its own folder (`Secret`) and gives to nobody: not the hub, not a page, not its settings. Arguments without the
//! seal, or with one that does not fit them, open the window and answer nothing. What this leaves: a program that can
//! read the app's own files can make the seal itself, which is the boundary the hub's own data has too; and the seal
//! says the app wrote these arguments for a toast it showed, not that the person clicked it, so a program that can
//! read the toasts the system keeps for this person could hand one's arguments back. Neither can reach further than
//! the toast did: what the banner answers is not kept and is never taken from it. The answer names an item and what
//! was done, and whoever shows the banners now decides: the app's hub answers only an item its own list of what
//! waits still has under that id, as the item offers it now (core app.ts takeDesktopAnswer, a `late` answer); a page
//! answers only a banner that carries its own mark, for an item on its own list (web lib/banners.ts answerPlan).
//! Anything else opens the window on the item and says why.
//!
//! This file is the part that only computes, so it is tested on every system.

use std::collections::VecDeque;
use std::io::{self, Write};
use std::path::Path;
use std::time::{Duration, Instant};

use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use base64::Engine;
use ring::hmac;

use super::page::{id_ok, token_ok};
use super::{for_page, Act, REPLY, TEXT_MAX};
use crate::deeplink::safe_place;

/// An id and a page's address as a toast keeps them: every button of the toast carries both, and a toast's XML has
/// its limit, so longer ones are not kept (that toast then answers only while the app that showed it runs).
const ID_MAX: usize = 96;
const PATH_MAX: usize = 160;

/// What a toast keeps for the time after the app that showed it.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Kept {
  /// The item, the message or the notification the banner is about.
  pub id: String,
  /// The page of the hub its click leads to.
  pub path: String,
  /// A page handed the banner over: that page's mark on it (the same for as long as the page's storage lasts).
  pub nonce: Option<String>,
}

impl Kept {
  /// What the toast of `id` keeps, or None for what a toast's arguments cannot carry as they are: nothing in them is
  /// escaped, so an id is one of the hub's, a path one of the web app's own pages, a mark a random token.
  pub fn of(id: &str, path: &str, nonce: Option<&str>) -> Option<Kept> {
    let kept = Kept { id: id.to_string(), path: path.to_string(), nonce: nonce.map(String::from) };
    kept.ok().then_some(kept)
  }

  /// Also what is read back from a toast: its arguments may be anybody's.
  pub fn ok(&self) -> bool {
    id_ok(&self.id) && self.id.len() <= ID_MAX && safe_place(&self.path) && self.path.len() <= PATH_MAX && self.nonce.as_deref().is_none_or(token_ok)
  }

  /// All of it as the seal covers it: the seal's version, then each part with its length, so that no two toasts
  /// read the same (a part's end cannot move into the next, a missing mark is not an empty one).
  fn named(&self) -> Vec<u8> {
    let mut all = vec![SEAL_VERSION];
    for part in [Some(self.id.as_str()), Some(self.path.as_str()), self.nonce.as_deref()] {
      match part {
        Some(part) => {
          all.push(1);
          all.extend((part.len() as u32).to_be_bytes());
          all.extend(part.as_bytes());
        }
        None => all.push(0),
      }
    }
    all
  }

  /// With the app's seal, as a toast carries it.
  #[cfg_attr(not(any(windows, test)), allow(dead_code))]
  pub fn seal(self, secret: &Secret) -> Sealed {
    let mac = URL_SAFE_NO_PAD.encode(hmac::sign(&secret.key(), &self.named()));
    Sealed { kept: self, mac }
  }
}

/// How the seal is made: HMAC-SHA256 over `Kept::named`, which begins with this. Another way gets another number,
/// and the toasts sealed the old way stop answering.
const SEAL_VERSION: u8 = 1;
/// A seal's length: 32 bytes as base64url without padding.
pub const SEAL_LEN: usize = 43;

/// What a toast's arguments say it kept, with the seal they carry (none: an empty one). Nothing of it is believed
/// until `open` says so.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Sealed {
  pub kept: Kept,
  pub mac: String,
}

impl Sealed {
  /// What the toast kept, if the seal is the app's own for exactly this. The comparison takes the same time
  /// wherever the seals differ (ring's `verify`).
  pub fn open(self, secret: &Secret) -> Option<Kept> {
    if self.mac.len() != SEAL_LEN || !self.kept.ok() {
      return None;
    }
    let mac = URL_SAFE_NO_PAD.decode(&self.mac).ok()?;
    hmac::verify(&secret.key(), &self.kept.named(), &mac).ok().map(|_| self.kept)
  }
}

/// The app's secret for its toasts' seals: 32 random bytes, made once and kept in a file of the app's own folder,
/// beside its settings (the person's alone: on Windows that folder is in their profile, elsewhere the file is made
/// for its owner only). It never leaves this process: not to the hub, not to a page, not into the settings.
pub struct Secret([u8; 32]);

#[cfg_attr(not(any(windows, test)), allow(dead_code))]
const SECRET_FILE: &str = "toast.key";

impl Secret {
  /// The secret kept in `dir`, made now if there is none yet (or what is there is not one).
  #[cfg_attr(not(any(windows, test)), allow(dead_code))]
  pub fn in_dir(dir: &Path) -> io::Result<Secret> {
    let file = dir.join(SECRET_FILE);
    if let Some(key) = std::fs::read(&file).ok().and_then(|bytes| <[u8; 32]>::try_from(bytes).ok()) {
      return Ok(Secret(key));
    }
    let mut key = [0u8; 32];
    getrandom::fill(&mut key).map_err(|e| io::Error::other(e.to_string()))?;
    std::fs::create_dir_all(dir)?;
    // Whole or not at all: written beside, then put in place.
    let tmp = dir.join(format!("{SECRET_FILE}.tmp"));
    let _ = std::fs::remove_file(&tmp);
    let mut options = std::fs::OpenOptions::new();
    options.write(true).create_new(true);
    #[cfg(unix)]
    std::os::unix::fs::OpenOptionsExt::mode(&mut options, 0o600);
    let mut out = options.open(&tmp)?;
    out.write_all(&key)?;
    out.sync_all()?;
    drop(out);
    std::fs::rename(&tmp, &file)?;
    Ok(Secret(key))
  }

  fn key(&self) -> hmac::Key {
    hmac::Key::new(hmac::HMAC_SHA256, &self.0)
  }
}

/// Who shows the banners now: the app's own hub (its `feed` line), or the page in this window (it handed over what
/// waits with the window's key), or nobody yet.
#[derive(Clone, Copy, Debug)]
pub struct Feeds<'a> {
  pub hub: bool,
  pub page: Option<&'a str>,
}

/// Where a late answer goes.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Route {
  /// To the app's own hub: the line for its stdin.
  Hub(String),
  /// To the page in this window: the event's JSON.
  Page { window: String, detail: String },
  /// Nobody shows banners yet (the app has just started): held until somebody does.
  Wait,
  /// Not to be delivered: the window opens on the item and says so.
  Fail,
}

/// What was done, as both the hub and the page read it: the action's word, the typed words, the option's place. None
/// for an answer that says nothing (an empty reply).
fn said(act: &Act) -> Option<(&'static str, Option<String>, Option<usize>)> {
  match act {
    Act::Approve => Some(("approve", None, None)),
    Act::Deny => Some(("deny", None, None)),
    Act::Reply(text) if !text.trim().is_empty() => Some((REPLY, Some(text.trim().chars().take(TEXT_MAX).collect()), None)),
    Act::Reply(_) => None,
    Act::Choose(i) => Some(("choose", None, Some(*i))),
  }
}

fn with_answer(mut json: serde_json::Value, act: &Act) -> Option<serde_json::Value> {
  let (action, text, index) = said(act)?;
  json["action"] = action.into();
  if let Some(text) = text {
    json["text"] = text.into();
  }
  if let Some(index) = index {
    json["index"] = index.into();
  }
  Some(json)
}

/// The line for the hub's stdin: `answer {"id","action","late":true,…}`, with no ask (packages/core
/// desktop-login.ts). One line, whatever was typed.
pub fn late_line(id: &str, act: &Act) -> Option<String> {
  Some(format!("answer {}", for_page(with_answer(serde_json::json!({ "id": id, "late": true }), act)?)))
}

/// What the page is told (`window.piomioBanner`): the same event a live banner's answer is, with the mark the toast
/// kept. The page takes it only if the mark is its own.
pub fn late_event(kept: &Kept, nonce: &str, act: &Act) -> Option<String> {
  Some(for_page(with_answer(serde_json::json!({ "type": "answer", "id": kept.id, "nonce": nonce, "path": kept.path }), act)?))
}

/// Where the answer `act` to the banner `kept` goes now. The app's own hub takes any banner's answer by its id (a
/// banner a page handed over may be about an item of that same hub: it led elsewhere then). A page takes only a
/// banner with a page's mark: the app's own hub's banners carry none, and the page has no way to know them.
pub fn route(kept: &Kept, act: &Act, feeds: Feeds) -> Route {
  if said(act).is_none() {
    return Route::Fail;
  }
  if feeds.hub {
    return late_line(&kept.id, act).map_or(Route::Fail, Route::Hub);
  }
  match (feeds.page, kept.nonce.as_deref()) {
    (Some(window), Some(nonce)) => late_event(kept, nonce, act).map_or(Route::Fail, |detail| Route::Page { window: window.to_string(), detail }),
    (Some(_), None) => Route::Fail,
    (None, _) => Route::Wait,
  }
}

/// The answers held until somebody shows the banners: the app was started by the click, and its hub or its window's
/// page is not up yet.
#[derive(Default)]
pub struct Waiting {
  held: Vec<(Kept, Act, Instant)>,
}

impl Waiting {
  /// More than a person clicks while the app starts.
  pub const MAX: usize = 8;

  /// Holds the answer; a newer one for the same banner takes the older one's place. What falls out (the oldest,
  /// beyond `MAX`) comes back: it is not answered.
  pub fn hold(&mut self, kept: Kept, act: Act, now: Instant) -> Vec<Kept> {
    self.held.retain(|(k, _, _)| k.id != kept.id);
    self.held.push((kept, act, now));
    let extra = self.held.len().saturating_sub(Self::MAX);
    self.held.drain(..extra).map(|(k, _, _)| k).collect()
  }

  /// Takes what can go now, each with where it goes (never `Wait`).
  pub fn ready(&mut self, feeds: Feeds) -> Vec<(Kept, Route)> {
    let mut out = Vec::new();
    self.held.retain(|(kept, act, _)| match route(kept, act, feeds) {
      Route::Wait => true,
      to => {
        out.push((kept.clone(), to));
        false
      }
    });
    out
  }

  /// Takes what has waited `after` or longer: nobody came to show the banners.
  pub fn expired(&mut self, now: Instant, after: Duration) -> Vec<Kept> {
    let mut out = Vec::new();
    self.held.retain(|(kept, _, since)| {
      let over = now.saturating_duration_since(*since) >= after;
      if over {
        out.push(kept.clone());
      }
      !over
    });
    out
  }

  #[cfg(test)]
  fn len(&self) -> usize {
    self.held.len()
  }
}

/// One click may reach the app twice: by the toast's own event (while the app that showed it runs) and through the
/// system's activator. The second within `TWICE` is the same click.
#[derive(Default)]
pub struct Recent {
  seen: VecDeque<(String, Instant)>,
}

impl Recent {
  pub const TWICE: Duration = Duration::from_secs(3);

  /// True the first time `key` (the banner, the button, the typed words) comes; false for its repeat.
  pub fn first(&mut self, key: &str, now: Instant) -> bool {
    self.seen.retain(|(_, at)| now.saturating_duration_since(*at) < Self::TWICE);
    if self.seen.iter().any(|(k, _)| k == key) {
      return false;
    }
    self.seen.push_back((key.to_string(), now));
    true
  }
}

#[cfg(test)]
mod tests {
  use super::*;

  const NONCE: &str = "0123456789abcdef0123456789abcdef";

  fn hubs() -> Kept {
    Kept::of("approval:apr_1", "/agent/coder", None).unwrap()
  }

  fn pages() -> Kept {
    Kept::of("question:m_1", "/chat/c_1", Some(NONCE)).unwrap()
  }

  const HUB: Feeds = Feeds { hub: true, page: None };
  const PAGE: Feeds = Feeds { hub: false, page: Some("main") };
  const NOBODY: Feeds = Feeds { hub: false, page: None };

  fn json(s: &str) -> serde_json::Value {
    serde_json::from_str(s).unwrap()
  }

  #[test]
  fn a_toast_keeps_only_what_its_arguments_can_carry() {
    assert_eq!(hubs(), Kept { id: "approval:apr_1".into(), path: "/agent/coder".into(), nonce: None });
    assert_eq!(pages().nonce.as_deref(), Some(NONCE));
    assert!(Kept::of("m_mxkwy27rBF5DQ4g2", "/projects/p1/t_9/review/r_2", Some(NONCE)).is_some());
    // No id of the hub's, no page of the web app's, no token: not kept.
    for (id, path, nonce) in [
      ("", "/agent/coder", None),
      ("a b", "/agent/coder", None),
      ("a&p=/", "/agent/coder", None),
      ("a?x", "/agent/coder", None),
      ("approval:apr_1", "", None),
      ("approval:apr_1", "//evil.example/x", None),
      ("approval:apr_1", "/api/auth/state", None),
      ("approval:apr_1", "/agent/a&n=x", None),
      ("approval:apr_1", "/agent/coder", Some("short")),
      ("approval:apr_1", "/agent/coder", Some("has space has space has")),
      ("approval:apr_1", "/agent/coder", Some("0123456789abcdef&i=other")),
    ] {
      assert_eq!(Kept::of(id, path, nonce), None, "{id} {path} {nonce:?}");
    }
    // Nor what would not fit a toast five times over.
    assert_eq!(Kept::of(&"x".repeat(97), "/agent/coder", None), None);
    assert_eq!(Kept::of("n_1", &format!("/agent/{}", "a".repeat(160)), None), None);
  }

  fn secret(byte: u8) -> Secret {
    Secret([byte; 32])
  }

  #[test]
  fn a_toasts_seal_opens_only_for_what_the_app_sealed() {
    let ours = secret(7);
    for kept in [hubs(), pages()] {
      let sealed = kept.clone().seal(&ours);
      assert_eq!(sealed.mac.len(), SEAL_LEN);
      assert!(sealed.mac.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_'), "{}", sealed.mac);
      assert_eq!(sealed.clone().open(&ours), Some(kept.clone()));
      // The same toast, the same seal; another toast, another.
      assert_eq!(kept.clone().seal(&ours), sealed);
      // Another item, another page, another mark, a mark taken away or put on: not what was sealed.
      let other = |change: fn(&mut Kept)| {
        let mut k = kept.clone();
        change(&mut k);
        Sealed { kept: k, mac: sealed.mac.clone() }
      };
      assert_eq!(other(|k| k.id = "approval:apr_2".into()).open(&ours), None);
      assert_eq!(other(|k| k.path = "/agent/other".into()).open(&ours), None);
      assert_eq!(other(|k| k.nonce = Some("f".repeat(32))).open(&ours), None);
      assert_eq!(other(|k| k.nonce = k.nonce.as_ref().map_or(Some("0".repeat(32)), |_| None)).open(&ours), None);
      // No seal, a cut one, a longer one, one that is not a seal at all, one changed in a single place.
      let with = |mac: String| Sealed { kept: kept.clone(), mac };
      assert_eq!(with(String::new()).open(&ours), None);
      assert_eq!(with(sealed.mac[..SEAL_LEN - 1].to_string()).open(&ours), None);
      assert_eq!(with(sealed.mac[..22].to_string()).open(&ours), None);
      assert_eq!(with(format!("{}A", sealed.mac)).open(&ours), None);
      assert_eq!(with("!".repeat(SEAL_LEN)).open(&ours), None);
      for at in [0, 20, SEAL_LEN - 2] {
        let mut mac = sealed.mac.clone().into_bytes();
        mac[at] = if mac[at] == b'A' { b'B' } else { b'A' };
        assert_eq!(with(String::from_utf8(mac).unwrap()).open(&ours), None, "{at}");
      }
      // Another app's secret (another computer's, a reset app's) does not open it, nor seal for it.
      assert_eq!(sealed.clone().open(&secret(8)), None);
      assert_eq!(Sealed { kept: kept.clone(), mac: kept.clone().seal(&secret(8)).mac }.open(&ours), None);
    }
    assert_ne!(hubs().seal(&ours).mac, pages().seal(&ours).mac);
  }

  #[test]
  fn the_seal_tells_the_parts_apart_and_is_the_documented_one() {
    let ours = secret(7);
    // The end of one part cannot pass for the start of the next.
    let a = Kept { id: "a".into(), path: "/agent/bc".into(), nonce: None };
    let b = Kept { id: "a/agent/b".into(), path: "c".into(), nonce: None };
    assert_ne!(a.named(), b.named());
    // No mark and an empty mark are two things.
    assert_ne!(Kept { nonce: Some(String::new()), ..a.clone() }.named(), a.named());
    assert_eq!(a.named(), [&[1u8, 1, 0, 0, 0, 1][..], b"a", &[1, 0, 0, 0, 9], b"/agent/bc", &[0]].concat());
    // HMAC-SHA256 as RFC 4231 has it (its second case), so the seal is the standard one.
    let rfc = hmac::sign(&hmac::Key::new(hmac::HMAC_SHA256, b"Jefe"), b"what do ya want for nothing?");
    assert_eq!(rfc.as_ref()[..4], [0x5b, 0xdc, 0xc1, 0x46]);
    assert_eq!(URL_SAFE_NO_PAD.decode(a.clone().seal(&ours).mac).unwrap(), hmac::sign(&ours.key(), &a.named()).as_ref());
    // Something that would not be kept is not opened either, whatever its seal.
    let odd = Kept { id: "a b".into(), path: "/agent/coder".into(), nonce: None };
    assert_eq!(odd.clone().seal(&ours).open(&ours), None);
  }

  #[test]
  fn the_secret_is_made_once_and_kept_for_the_person_alone() {
    let dir = std::env::temp_dir().join(format!("piomio-toast-key-{}", crate::login::new_ticket()));
    let made = Secret::in_dir(&dir.join("app")).unwrap();
    let file = dir.join("app").join(SECRET_FILE);
    assert_eq!(std::fs::read(&file).unwrap(), made.0);
    assert_ne!(made.0, [0u8; 32]);
    #[cfg(unix)]
    assert_eq!(std::os::unix::fs::PermissionsExt::mode(&std::fs::metadata(&file).unwrap().permissions()) & 0o777, 0o600);
    // The next start reads the same one: yesterday's toasts still open.
    let sealed = hubs().seal(&made);
    let again = Secret::in_dir(&dir.join("app")).unwrap();
    assert_eq!(again.0, made.0);
    assert_eq!(sealed.clone().open(&again), Some(hubs()));
    // A file that is not a secret is replaced by one; what the old one sealed is then closed.
    std::fs::write(&file, b"short").unwrap();
    let fresh = Secret::in_dir(&dir.join("app")).unwrap();
    assert_ne!(fresh.0, made.0);
    assert_eq!(std::fs::read(&file).unwrap(), fresh.0);
    assert_eq!(sealed.open(&fresh), None);
    // Another folder (another build of the app), another secret.
    assert_ne!(Secret::in_dir(&dir.join("other")).unwrap().0, fresh.0);
    assert!(!dir.join("app").join(format!("{SECRET_FILE}.tmp")).exists());
    std::fs::remove_dir_all(&dir).unwrap();
  }

  #[test]
  fn the_apps_hub_answers_by_the_items_id_alone() {
    assert_eq!(route(&hubs(), &Act::Approve, HUB), Route::Hub(r#"answer {"action":"approve","id":"approval:apr_1","late":true}"#.into()));
    assert_eq!(route(&hubs(), &Act::Deny, HUB), Route::Hub(r#"answer {"action":"deny","id":"approval:apr_1","late":true}"#.into()));
    let Route::Hub(line) = route(&pages(), &Act::Choose(1), HUB) else { panic!() };
    assert_eq!(json(line.strip_prefix("answer ").unwrap()), serde_json::json!({ "id": "question:m_1", "action": "choose", "index": 1, "late": true }));
    // What the banner answered is never said: no ask travels with a late answer.
    assert!(!line.contains("ask"));
    // The hub leads even though a page handed over before: the hub's word counts.
    assert!(matches!(route(&pages(), &Act::Approve, Feeds { hub: true, page: Some("main") }), Route::Hub(_)));
  }

  #[test]
  fn a_typed_reply_is_one_line_and_no_longer_than_the_hub_takes() {
    let Route::Hub(line) = route(&pages(), &Act::Reply(format!("  On it\r\nsoon\u{2028}{} ", "я".repeat(9000))), HUB) else { panic!() };
    assert!(!line.contains(['\n', '\r', '\u{2028}', '\u{2029}']));
    let answer = json(line.strip_prefix("answer ").unwrap());
    assert_eq!((answer["action"].as_str(), answer["text"].as_str().map(|t| t.chars().count())), (Some("reply"), Some(8000)));
    assert!(answer["text"].as_str().unwrap().starts_with("On it\r\nsoon\u{2028}я"));
    // Nothing typed: nothing to deliver, whoever shows the banners.
    for feeds in [HUB, PAGE, NOBODY] {
      assert_eq!(route(&pages(), &Act::Reply("  \n ".into()), feeds), Route::Fail);
    }
  }

  #[test]
  fn a_page_answers_only_a_banner_with_a_pages_mark() {
    let Route::Page { window, detail } = route(&pages(), &Act::Choose(0), PAGE) else { panic!() };
    assert_eq!(window, "main");
    assert_eq!(json(&detail), serde_json::json!({ "type": "answer", "id": "question:m_1", "nonce": NONCE, "path": "/chat/c_1", "action": "choose", "index": 0 }));
    let Route::Page { detail, .. } = route(&pages(), &Act::Reply("</script>'\"\n`${x}`".into()), PAGE) else { panic!() };
    assert!(!detail.contains('\n'));
    assert_eq!(json(&detail)["text"], "</script>'\"\n`${x}`");
    // A banner of the app's own hub carries no mark: the page cannot know it.
    assert_eq!(route(&hubs(), &Act::Approve, PAGE), Route::Fail);
  }

  #[test]
  fn an_answer_waits_while_nobody_shows_the_banners() {
    assert_eq!(route(&hubs(), &Act::Approve, NOBODY), Route::Wait);
    assert_eq!(route(&pages(), &Act::Reply("Later".into()), NOBODY), Route::Wait);
  }

  #[test]
  fn held_answers_go_once_somebody_shows_the_banners() {
    let t0 = Instant::now();
    let mut w = Waiting::default();
    assert!(w.hold(hubs(), Act::Approve, t0).is_empty());
    assert!(w.hold(pages(), Act::Choose(1), t0).is_empty());
    assert!(w.ready(NOBODY).is_empty());
    assert_eq!(w.len(), 2);
    // A page comes first: its own banner goes to it; the hub's banner is not the page's to answer.
    let ready = w.ready(PAGE);
    assert_eq!(ready.len(), 2);
    assert_eq!(ready[0], (hubs(), Route::Fail));
    assert!(matches!(&ready[1], (k, Route::Page { window, .. }) if *k == pages() && window == "main"));
    assert_eq!(w.len(), 0);
    // The hub comes first: both go to it.
    w.hold(hubs(), Act::Approve, t0);
    w.hold(pages(), Act::Choose(1), t0);
    assert!(w.ready(HUB).iter().all(|(_, to)| matches!(to, Route::Hub(_))));
    assert_eq!(w.len(), 0);
  }

  #[test]
  fn a_held_answer_is_given_up_after_a_while_and_the_newest_click_counts() {
    let t0 = Instant::now();
    let mut w = Waiting::default();
    w.hold(hubs(), Act::Deny, t0);
    // Clicked again, the other button: one answer for that banner, the last.
    w.hold(hubs(), Act::Approve, t0 + Duration::from_secs(5));
    assert_eq!(w.len(), 1);
    assert!(w.expired(t0 + Duration::from_secs(30), Duration::from_secs(60)).is_empty());
    assert_eq!(w.expired(t0 + Duration::from_secs(65), Duration::from_secs(60)), vec![hubs()]);
    assert_eq!(w.len(), 0);
    // No pile: the oldest fall out, and are told so.
    let many: Vec<Kept> = (0..Waiting::MAX + 2).map(|i| Kept::of(&format!("approval:apr_{i}"), "/agent/coder", None).unwrap()).collect();
    let dropped: Vec<Kept> = many.iter().flat_map(|k| w.hold(k.clone(), Act::Approve, t0)).collect();
    assert_eq!(dropped, many[..2]);
    assert_eq!(w.len(), Waiting::MAX);
    let hub = w.ready(HUB);
    assert!(matches!(&hub[0], (k, Route::Hub(line)) if *k == many[2] && line.contains("approval:apr_2")));
  }

  #[test]
  fn one_click_that_comes_twice_counts_once() {
    let t0 = Instant::now();
    let mut r = Recent::default();
    assert!(r.first("approval:apr_1 approve", t0));
    assert!(!r.first("approval:apr_1 approve", t0 + Duration::from_millis(200)));
    // Another banner, another button: their own clicks.
    assert!(r.first("approval:apr_2 approve", t0 + Duration::from_millis(200)));
    assert!(r.first("approval:apr_1 deny", t0 + Duration::from_millis(300)));
    // Later it is a new click (a toast shown again for the same item).
    assert!(r.first("approval:apr_1 approve", t0 + Recent::TWICE + Duration::from_millis(1)));
  }
}
