//! `piomio://pair?hub=<url>&code=<code>`: the link the hub's Machines page offers to connect this computer. The test
//! build's scheme is `piomio-test` (flavor.rs). The hub window also uses `<scheme>://reset` and `<scheme>://quit` for
//! its "This app" settings, `<scheme>://pio?show=1|0` for Pio's bubble, `<scheme>://window?path=<a page of the hub>`
//! to show that page in a window of its own, `<scheme>://reauth` to be signed in again and
//! `<scheme>://notifications[?do=ask|settings]` to learn whether the system lets the app notify; those are only taken
//! from that window, never from the system (`window_action`).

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
  /// One of the hub's pages (its path) in a window of its own.
  Window(String),
  /// The page's session ended: the app signs its window in again with a fresh ticket.
  Reauth,
  /// What the system says about the app's notifications, for the page's line (notify.rs `on_page`).
  Notifications(NotifyAsk),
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

/// `<scheme>://reset` or `<scheme>://quit` from the hub window's settings; `<scheme>://pio?show=1|0` from its page
/// while the Pio plugin is on or goes off; `<scheme>://open` from the bubble's; `<scheme>://window?path=…` and
/// `<scheme>://reauth` from any of the hub's pages, as is `<scheme>://notifications[?do=ask|settings]`.
pub fn window_action(link: &Url, scheme: &str) -> Option<WindowAction> {
  if link.scheme() != scheme {
    return None;
  }
  match what(link) {
    "reset" => Some(WindowAction::Reset),
    "quit" => Some(WindowAction::Quit),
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
