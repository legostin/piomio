//! `piomio://pair?hub=<url>&code=<code>`: the link the hub's Machines page offers to connect this computer. The test
//! build's scheme is `piomio-test` (flavor.rs). `<scheme>://open?path=<a page of the hub>` is a link to a place (a
//! chat, a task: the menus' "Copy link"): it shows the hub window on that page. Those two are taken from the system
//! too (`parse`, `place`): the first only fills the setup window's form, the second only goes to a page.
//!
//! The hub window also uses `<scheme>://reset` and `<scheme>://quit` for its "This app" settings,
//! `<scheme>://pio?show=1|0` for Pio's bubble, `<scheme>://window?path=<a page of the hub>` to show that page in a
//! window of its own, `<scheme>://reauth` to be signed in again, `<scheme>://notifications[?do=ask|settings]` to
//! learn whether the system lets the app notify and `<scheme>://banners?key=…&d=…` to hand over what waits for the
//! person where no hub of the app's shows it (notify/page.rs); those are only taken from that window, never from the
//! system (`window_action`).

use serde::Serialize;
use tauri::Url;

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
pub struct PairLink {
  pub hub: String,
  pub code: String,
}

/// What the link asks for: `pair` in piomio://pair?… (its host) and in piomio:pair?… (its path).
fn what(link: &Url) -> &str {
  link.host_str().unwrap_or_else(|| link.path()).trim_matches('/')
}

pub fn parse(link: &Url, scheme: &str) -> Option<PairLink> {
  if link.scheme() != scheme || what(link) != "pair" {
    return None;
  }
  let (mut hub, mut code) = (None, None);
  for (k, v) in link.query_pairs() {
    match k.as_ref() {
      "hub" => hub = Some(v.into_owned()),
      "code" => code = Some(v.into_owned()),
      _ => {}
    }
  }
  let (hub, code) = (hub?, code?);
  let url = Url::parse(&hub).ok()?;
  if url.scheme() != "http" && url.scheme() != "https" {
    return None;
  }
  if code.is_empty() || code.len() > 64 || !code.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_') {
    return None;
  }
  Some(PairLink { hub, code })
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum WindowAction {
  Reset,
  Quit,
  /// Pio's bubble on or off (pio/).
  Pio(bool),
  /// The hub window, as the tray's "Open" shows it: the bubble's "Open chat".
  Open,
  /// The hub window on one of the hub's pages (its path): a link to a place, followed inside the app.
  Place(String),
  /// One of the hub's pages (its path) in a window of its own.
  Window(String),
  /// The page's session ended: the app signs its window in again with a fresh ticket.
  Reauth,
  /// What the system says about the app's notifications, for the page's line (notify.rs `on_page`).
  Notifications(NotifyAsk),
  /// What waits for the person, from the page in a hub window (notify.rs `on_page_banners`): the window's own key
  /// (window.rs) and the page's JSON, read and checked in notify/page.rs.
  Banners { key: String, data: String },
}

/// What the page wants about notifications.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum NotifyAsk {
  /// Only what the system says now.
  State,
  /// The system's own question, on the person's click.
  Ask,
  /// The system's settings for this app's notifications.
  Settings,
}

/// One of the hub's own pages: a path on its origin and nothing else (no other host, no scheme, no query). What a
/// notification's click opens and what a window of its own shows.
pub fn safe_path(path: &str) -> bool {
  path.len() <= 512 && path.starts_with('/') && !path.starts_with("//") && path.chars().all(|c| c.is_ascii_alphanumeric() || "/-_.%~".contains(c))
}

/// A page a link from outside the app may name: one of the hub's own (`safe_path`: a single leading `/`, no scheme,
/// host, query or backslash, 512 characters at most), with no `//` further in and no escaped backslash either, so
/// that nothing a browser or a server might read as another host gets through.
pub fn safe_place(path: &str) -> bool {
  safe_path(path) && !path.contains("//") && !path.to_ascii_lowercase().contains("%5c") && is_page(path)
}

/// One of the web app's own pages (packages/web/src/App.tsx): the start page, a chat, a task, a channel, a project.
/// Anything else the hub serves at its address (its API, sign-in callbacks, downloads, plugin files) is not a place
/// a link from outside may send the window to.
fn is_page(path: &str) -> bool {
  let mut parts = path.trim_start_matches('/').split('/');
  let (first, rest) = (parts.next().unwrap_or(""), parts.count());
  match first {
    "" => rest == 0,
    "agent" | "chat" | "tasks" | "channels" => rest == 1,
    "projects" => rest <= 4,
    _ => false,
  }
}

/// `<scheme>://open?path=<a page of the hub>`: the page to show the hub window on. The one link besides `pair` that
/// is taken from the system (clicked in another app), so it only ever names where to look: it carries no hub, no
/// action and nothing for the page to run.
pub fn place(link: &Url, scheme: &str) -> Option<String> {
  if link.scheme() != scheme || what(link) != "open" {
    return None;
  }
  let path = link.query_pairs().find(|(k, _)| k == "path")?.1.into_owned();
  safe_place(&path).then_some(path)
}

/// `<scheme>://reset` or `<scheme>://quit` from the hub window's settings; `<scheme>://pio?show=1|0` from its page
/// while the Pio plugin is on or goes off; `<scheme>://open` from the bubble's (with `?path=…`, a link to a place
/// followed in a hub window); `<scheme>://window?path=…` and `<scheme>://reauth` from any of the hub's pages, as is
/// `<scheme>://notifications[?do=ask|settings]`.
pub fn window_action(link: &Url, scheme: &str) -> Option<WindowAction> {
  if link.scheme() != scheme {
    return None;
  }
  match what(link) {
    "reset" => Some(WindowAction::Reset),
    "quit" => Some(WindowAction::Quit),
    // With a page it is a link to a place, and one that names no page of the hub is refused whole.
    "open" if link.query_pairs().any(|(k, _)| k == "path") => place(link, scheme).map(WindowAction::Place),
    "open" => Some(WindowAction::Open),
    "reauth" => Some(WindowAction::Reauth),
    "window" => {
      let path = link.query_pairs().find(|(k, _)| k == "path")?.1.into_owned();
      safe_path(&path).then_some(WindowAction::Window(path))
    }
    "pio" => match link.query_pairs().find(|(k, _)| k == "show")?.1.as_ref() {
      "1" => Some(WindowAction::Pio(true)),
      "0" => Some(WindowAction::Pio(false)),
      _ => None,
    },
    "notifications" => match link.query_pairs().find(|(k, _)| k == "do").map(|(_, v)| v.into_owned()).as_deref() {
      None => Some(WindowAction::Notifications(NotifyAsk::State)),
      Some("ask") => Some(WindowAction::Notifications(NotifyAsk::Ask)),
      Some("settings") => Some(WindowAction::Notifications(NotifyAsk::Settings)),
      _ => None,
    },
    "banners" => {
      let one = |name: &str| link.query_pairs().find(|(k, _)| k == name).map(|(_, v)| v.into_owned());
      let (key, data) = (one("key")?, one("d")?);
      (crate::notify::page::token_ok(&key) && data.len() <= crate::notify::page::DATA_MAX).then_some(WindowAction::Banners { key, data })
    }
    _ => None,
  }
}

#[cfg(test)]
mod tests {
  use super::*;

  fn p(s: &str) -> Option<PairLink> {
    parse(&Url::parse(s).unwrap(), "piomio")
  }

  #[test]
  fn reads_a_pairing_link() {
    assert_eq!(
      p("piomio://pair?hub=https%3A%2F%2Fbot.example.com&code=AB12CD34"),
      Some(PairLink { hub: "https://bot.example.com".into(), code: "AB12CD34".into() })
    );
    assert_eq!(p("piomio:pair?hub=http://192.168.1.5:8080&code=x-1").map(|l| l.hub), Some("http://192.168.1.5:8080".into()));
  }

  #[test]
  fn refuses_anything_else() {
    assert_eq!(p("piomio://other?hub=https://a.b&code=x"), None);
    assert_eq!(p("piomio://pair?hub=file:///etc/passwd&code=x"), None);
    assert_eq!(p("piomio://pair?hub=https://a.b"), None);
    assert_eq!(p("piomio://pair?hub=https://a.b&code=a%20b"), None);
    assert_eq!(p("https://pair?hub=https://a.b&code=x"), None);
    assert_eq!(p("piomio-test://pair?hub=https://a.b&code=x"), None);
  }

  #[test]
  fn the_test_build_takes_its_own_links() {
    let u = Url::parse("piomio-test://pair?hub=https://a.b&code=x").unwrap();
    assert_eq!(parse(&u, "piomio-test").map(|l| l.code), Some("x".into()));
  }

  #[test]
  fn reads_the_hub_window_actions() {
    let a = |s: &str, scheme: &str| window_action(&Url::parse(s).unwrap(), scheme);
    assert_eq!(a("piomio://reset", "piomio"), Some(WindowAction::Reset));
    assert_eq!(a("piomio-test://quit", "piomio-test"), Some(WindowAction::Quit));
    assert_eq!(a("piomio://reset", "piomio-test"), None);
    assert_eq!(a("piomio://pair?hub=https://a.b&code=x", "piomio"), None);
  }

  #[test]
  fn reads_the_pio_switch() {
    let a = |s: &str, scheme: &str| window_action(&Url::parse(s).unwrap(), scheme);
    assert_eq!(a("piomio://pio?show=1", "piomio"), Some(WindowAction::Pio(true)));
    assert_eq!(a("piomio://pio?show=0", "piomio"), Some(WindowAction::Pio(false)));
    assert_eq!(a("piomio-test://pio?show=1", "piomio-test"), Some(WindowAction::Pio(true)));
    assert_eq!(a("piomio:pio?show=0", "piomio"), Some(WindowAction::Pio(false)));
    assert_eq!(a("piomio://pio?show=1", "piomio-test"), None);
    assert_eq!(a("piomio://pio", "piomio"), None);
    assert_eq!(a("piomio://pio?show=yes", "piomio"), None);
    assert_eq!(p("piomio://pio?show=1"), None);
    assert_eq!(a("piomio://open", "piomio"), Some(WindowAction::Open));
    assert_eq!(a("piomio-test://open", "piomio"), None);
  }

  #[test]
  fn reads_a_window_of_its_own_and_the_sign_in_request() {
    let a = |s: &str| window_action(&Url::parse(s).unwrap(), "piomio");
    assert_eq!(a("piomio://window?path=%2Fchat%2Fc_1"), Some(WindowAction::Window("/chat/c_1".into())));
    assert_eq!(a("piomio://window?path=/agent/coder"), Some(WindowAction::Window("/agent/coder".into())));
    // An agent's id keeps its own escapes: the page encodes the whole path once more.
    assert_eq!(a("piomio://window?path=%2Fagent%2Fmy%2520agent"), Some(WindowAction::Window("/agent/my%20agent".into())));
    assert_eq!(a("piomio:window?path=%2Ftasks%2Ft_1"), Some(WindowAction::Window("/tasks/t_1".into())));
    assert_eq!(a("piomio://window"), None);
    assert_eq!(a("piomio://window?path="), None);
    assert_eq!(a("piomio://window?path=chat"), None);
    assert_eq!(a("piomio://window?path=%2F%2Fevil.example%2Fx"), None);
    assert_eq!(a("piomio://window?path=https%3A%2F%2Fevil.example"), None);
    assert_eq!(a("piomio://window?path=%2Fchat%2Fc_1%3Fx%3D1"), None);
    assert_eq!(a("piomio://window?path=%2Fchat%2Fc_1%23x"), None);
    assert_eq!(window_action(&Url::parse("piomio://window?path=/chat/c_1").unwrap(), "piomio-test"), None);
    assert_eq!(a("piomio://reauth"), Some(WindowAction::Reauth));
    assert_eq!(a("piomio:reauth"), Some(WindowAction::Reauth));
    assert_eq!(window_action(&Url::parse("piomio-test://reauth").unwrap(), "piomio"), None);
  }

  #[test]
  fn reads_a_link_to_a_place() {
    let l = |s: &str| place(&Url::parse(s).unwrap(), "piomio");
    assert_eq!(l("piomio://open?path=%2Ftasks%2Ft_123"), Some("/tasks/t_123".into()));
    assert_eq!(l("piomio://open?path=/tasks/t_123"), Some("/tasks/t_123".into()));
    assert_eq!(l("piomio:open?path=%2Fchat%2Fc_1"), Some("/chat/c_1".into()));
    assert_eq!(l("piomio://open?path=%2F"), Some("/".into()));
    // An agent's id keeps its own escapes, as in a window of its own.
    assert_eq!(l("piomio://open?path=%2Fagent%2Fmy%2520agent"), Some("/agent/my%20agent".into()));
    assert_eq!(l("piomio://open?path=%2Fprojects%2Fp1%2Ft_9&from=mail"), Some("/projects/p1/t_9".into()));
    // Only a page of the hub: no other host, scheme, query, fragment or backslash, however it is written.
    for bad in [
      "piomio://open",
      "piomio://open?path=",
      "piomio://open?path=tasks",
      "piomio://open?path=%2F%2Fevil.example%2Fx",
      "piomio://open?path=%2Ftasks%2F%2Fevil.example",
      "piomio://open?path=https%3A%2F%2Fevil.example",
      "piomio://open?path=javascript%3Aalert(1)",
      "piomio://open?path=%2F%5Cevil.example",
      "piomio://open?path=%2F%255Cevil.example",
      "piomio://open?path=%2F%255cevil.example",
      "piomio://open?path=%2Ftasks%3Fx%3D1",
      "piomio://open?path=%2Ftasks%23x",
      "piomio://open?path=%2Fa%20b",
      "piomio://open?path=%2Fa%0Ab",
      "piomio://open?hub=https%3A%2F%2Fevil.example",
      "piomio://window?path=%2Ftasks%2Ft_1",
      "piomio://reset?path=%2Ftasks%2Ft_1",
      "https://open?path=%2Ftasks%2Ft_1",
    ] {
      assert_eq!(l(bad), None, "{bad}");
    }
    assert_eq!(l(&format!("piomio://open?path=%2F{}", "a".repeat(600))), None);
    // Only the web app's own pages: nothing else the hub serves at its address.
    for page in ["/", "/agent/ada", "/chat/c_1", "/tasks/t_1", "/channels/ch_1", "/projects", "/projects/p1", "/projects/p1/t_9", "/projects/p1/t_9/review/r_2"] {
      assert_eq!(l(&format!("piomio://open?path={page}")), Some(page.to_string()), "{page}");
    }
    for other in ["/api/auth/state", "/api/inbox", "/oauth/callback", "/oauth/mcp", "/download/piomio-node.mjs", "/mcp", "/node/ws", "/plugins/x/ui.js", "/pages/p_1", "/agent", "/agent/a/b", "/tasks", "/tasks/t_1/x", "/settings"] {
      assert_eq!(l(&format!("piomio://open?path={other}")), None, "{other}");
    }
    // Each build takes its own links.
    assert_eq!(l("piomio-test://open?path=%2Ftasks%2Ft_1"), None);
    assert_eq!(place(&Url::parse("piomio-test://open?path=%2Ftasks%2Ft_1").unwrap(), "piomio-test"), Some("/tasks/t_1".into()));
    // It is no pairing link, and none of what only the hub window may ask for comes with it.
    assert_eq!(p("piomio://open?path=%2Ftasks%2Ft_1"), None);
    assert_eq!(l("piomio://quit"), None);
  }

  #[test]
  fn a_hub_window_follows_a_link_to_a_place() {
    let a = |s: &str| window_action(&Url::parse(s).unwrap(), "piomio");
    assert_eq!(a("piomio://open?path=%2Ftasks%2Ft_1"), Some(WindowAction::Place("/tasks/t_1".into())));
    // The bubble's "Open chat" names no page.
    assert_eq!(a("piomio://open"), Some(WindowAction::Open));
    assert_eq!(a("piomio://open?path=%2F%2Fevil.example"), None);
    assert_eq!(a("piomio://open?path="), None);
  }

  #[test]
  fn reads_what_the_page_asks_about_notifications() {
    let a = |s: &str| window_action(&Url::parse(s).unwrap(), "piomio");
    assert_eq!(a("piomio://notifications"), Some(WindowAction::Notifications(NotifyAsk::State)));
    assert_eq!(a("piomio://notifications?do=ask"), Some(WindowAction::Notifications(NotifyAsk::Ask)));
    assert_eq!(a("piomio:notifications?do=settings"), Some(WindowAction::Notifications(NotifyAsk::Settings)));
    assert_eq!(a("piomio://notifications?do=off"), None);
    assert_eq!(window_action(&Url::parse("piomio-test://notifications").unwrap(), "piomio"), None);
    assert_eq!(p("piomio://notifications?do=ask"), None);
  }

  #[test]
  fn reads_what_the_page_hands_over_for_banners() {
    let a = |s: &str| window_action(&Url::parse(s).unwrap(), "piomio");
    let key = "k".repeat(43);
    assert_eq!(
      a(&format!("piomio://banners?key={key}&d=%7B%22nonce%22%3A%22n%22%2C%22count%22%3A1%7D")),
      Some(WindowAction::Banners { key: key.clone(), data: r#"{"nonce":"n","count":1}"#.into() })
    );
    assert_eq!(a(&format!("piomio:banners?key={key}&d=x")), Some(WindowAction::Banners { key: key.clone(), data: "x".into() }));
    // Not without the window's key, and not more than a link's worth.
    assert_eq!(a("piomio://banners?d=%7B%7D"), None);
    assert_eq!(a(&format!("piomio://banners?key={key}")), None);
    assert_eq!(a("piomio://banners?key=short&d=x"), None);
    assert_eq!(a("piomio://banners?key=has%20space%20has%20space&d=x"), None);
    assert_eq!(a(&format!("piomio://banners?key={key}&d={}", "x".repeat(40_000))), None);
    assert_eq!(window_action(&Url::parse(&format!("piomio-test://banners?key={key}&d=x")).unwrap(), "piomio"), None);
    // Never from outside the app: the system's links are a pairing link or a place.
    assert_eq!(p(&format!("piomio://banners?key={key}&d=x")), None);
    assert_eq!(place(&Url::parse(&format!("piomio://banners?key={key}&d=x")).unwrap(), "piomio"), None);
  }

  #[test]
  fn knows_the_hubs_own_pages() {
    for ok in ["/", "/agent/coder", "/chat/c_1", "/tasks/t-1.2~x", "/agent/my%20agent"] {
      assert!(safe_path(ok), "{ok}");
    }
    for bad in ["", "chat", "//evil.example/x", "javascript:alert(1)", "/chat?x=1", "/chat#x", "/chat/\\evil", "/a b", "/a\nb"] {
      assert!(!safe_path(bad), "{bad}");
    }
    assert!(!safe_path(&format!("/{}", "a".repeat(600))));
  }
}
