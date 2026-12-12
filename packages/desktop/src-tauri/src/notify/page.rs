//! Banners a hub window's page hands the app (web lib/banners.ts): the app runs no hub, or its hub is a standby
//! replica, so nothing comes over a hub's stdout, and the page in the window is what knows what waits, and hears
//! from its hub which plain banners to show (an agent's message, a notification: no `ask`). The page sends
//! `<scheme>://banners?key=<the window's key>&d=<JSON>`; the JSON is read here. Its text is untrusted (an agent wrote
//! the titles; the link itself could be forged by a frame inside the page): every field is checked and cut, and a
//! banner's click only ever leads to a page of the hub.
//!
//! A button on such a banner answers nothing by itself: the app tells the page which banner and which button
//! (`answer_event`), with the nonce the page put on that banner, and the page answers through its own session, from
//! its own list of what waits.

use serde::Deserialize;

use super::{Ask, Note, KEEP};

/// Banners per link; the page sends more in further links.
pub const SHOW_MAX: usize = 8;
const TITLE_MAX: usize = 200;
const BODY_MAX: usize = 1000;
const OPTION_MAX: usize = 300;
const OPTIONS_MAX: usize = 20;
const ID_MAX: usize = 200;
const COUNT_MAX: u32 = 9999;
/// What the app reads of one link's JSON at most.
pub const DATA_MAX: usize = 32 * 1024;

/// One link of the page's, read and checked.
#[derive(Clone, Debug, PartialEq)]
pub struct PageBanners {
  /// The page's mark on its banners: an answer comes back to the page with it, and the page takes no other.
  pub nonce: String,
  /// How much waits for the person, for the Dock icon.
  pub count: u32,
  pub show: Vec<Note>,
  /// These are answered or gone.
  pub clear: Vec<String>,
}

#[derive(Deserialize)]
struct Raw {
  nonce: String,
  #[serde(default)]
  count: u64,
  #[serde(default)]
  show: Vec<serde_json::Value>,
  #[serde(default)]
  clear: Vec<serde_json::Value>,
}

/// An id of the hub's: an item's ("approval:apr_1"), a message's, a chat's.
pub fn id_ok(id: &str) -> bool {
  !id.is_empty() && id.len() <= ID_MAX && id.chars().all(|c| c.is_ascii_alphanumeric() || ":_-.".contains(c))
}

/// The page's mark, and a window's key: a random token.
pub fn token_ok(t: &str) -> bool {
  (16..=128).contains(&t.len()) && t.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
}

/// One line of at most `max` characters: no control characters (a line break reads as a space).
fn line(s: &str, max: usize) -> String {
  let flat: String = s.chars().map(|c| if c.is_control() { ' ' } else { c }).collect();
  cut(flat.split_whitespace().collect::<Vec<_>>().join(" "), max)
}

/// Text of at most `max` characters that keeps its line breaks and nothing else below a space.
fn text(s: &str, max: usize) -> String {
  cut(s.chars().filter(|c| *c == '\n' || !c.is_control()).collect::<String>().trim().to_string(), max)
}

fn cut(s: String, max: usize) -> String {
  if s.chars().count() <= max {
    return s;
  }
  format!("{}…", s.chars().take(max - 1).collect::<String>().trim_end())
}

fn ask_ok(ask: Ask) -> Option<Ask> {
  match ask {
    Ask::Approval { approval } => id_ok(&approval).then_some(Ask::Approval { approval }),
    Ask::Reply { conversation } => id_ok(&conversation).then_some(Ask::Reply { conversation }),
    Ask::Choices { message, conversation, options } => {
      // The buttons answer by their place in the list: an option is cut, never dropped.
      let options: Vec<String> = options.iter().take(OPTIONS_MAX).map(|o| line(o, OPTION_MAX)).collect();
      (id_ok(&message) && id_ok(&conversation) && !options.is_empty() && options.iter().all(|o| !o.is_empty())).then_some(Ask::Choices { message, conversation, options })
    }
  }
}

/// A banner of the page's as the app shows it, or None for one it will not show: no id or title, a click that would
/// lead anywhere but one of the web app's own pages. An ask the app cannot read leaves a plain banner.
fn note(v: serde_json::Value) -> Option<Note> {
  let n: Note = serde_json::from_value(v).ok()?;
  let title = line(&n.title, TITLE_MAX);
  if !id_ok(&n.id) || title.is_empty() || !crate::deeplink::safe_place(&n.path) {
    return None;
  }
  Some(Note { id: n.id, title, body: text(&n.body, BODY_MAX), agent: n.agent.map(|a| line(&a, TITLE_MAX)).filter(|a| !a.is_empty()), path: n.path, silent: n.silent, ask: n.ask.and_then(ask_ok) })
}

/// The link's JSON (`d`), or None when it is not the page's: no nonce, not JSON, too long.
pub fn parse(json: &str) -> Option<PageBanners> {
  if json.len() > DATA_MAX {
    return None;
  }
  let raw: Raw = serde_json::from_str(json).ok()?;
  if !token_ok(&raw.nonce) {
    return None;
  }
  Some(PageBanners {
    nonce: raw.nonce,
    count: u32::try_from(raw.count).unwrap_or(COUNT_MAX).min(COUNT_MAX),
    show: raw.show.into_iter().take(SHOW_MAX).filter_map(note).collect(),
    clear: raw.clear.iter().filter_map(|i| i.as_str()).filter(|i| id_ok(i)).take(KEEP).map(String::from).collect(),
  })
}

#[cfg(test)]
mod tests {
  use super::*;

  const NONCE: &str = "n0nce-n0nce-n0nce-n0nce";

  fn link(rest: &str) -> String {
    format!(r#"{{"nonce":"{NONCE}",{rest}}}"#)
  }

  #[test]
  fn reads_what_the_page_hands_over() {
    let b = parse(&link(
      r#""count":2,"show":[{"id":"approval:apr_1","title":"Coder","body":"Run the tests\nin the repo","path":"/agent/coder","ask":{"kind":"approval","approval":"apr_1"}},{"id":"task:t_9","title":"Desk","body":"Window or aisle?","path":"/tasks/t_9","silent":true,"ask":{"kind":"reply","conversation":"c_1"}}],"clear":["question:m_2"]"#,
    ))
    .unwrap();
    assert_eq!((b.nonce.as_str(), b.count, b.clear), (NONCE, 2, vec!["question:m_2".to_string()]));
    assert_eq!(b.show[0], Note { id: "approval:apr_1".into(), title: "Coder".into(), body: "Run the tests\nin the repo".into(), agent: None, path: "/agent/coder".into(), silent: false, ask: Some(Ask::Approval { approval: "apr_1".into() }) });
    assert_eq!((b.show[1].silent, &b.show[1].ask), (true, &Some(Ask::Reply { conversation: "c_1".into() })));
    // Only how much waits: no banner.
    assert_eq!(parse(&link(r#""count":0"#)).unwrap(), PageBanners { nonce: NONCE.into(), count: 0, show: vec![], clear: vec![] });
  }

  #[test]
  fn refuses_a_link_that_is_not_the_pages() {
    for bad in ["", "{}", "[]", "nope", r#"{"nonce":"short","count":1}"#, r#"{"nonce":"has space has space has","count":1}"#, r#"{"nonce":7}"#, r#"{"count":1}"#] {
      assert_eq!(parse(bad), None, "{bad}");
    }
    assert_eq!(parse(&link(&format!(r#""count":1,"pad":"{}""#, "x".repeat(DATA_MAX)))), None);
    assert_eq!(parse(&link(r#""count":-1"#)), None);
    // A count beyond belief is cut, not believed.
    assert_eq!(parse(&link(r#""count":123456789012"#)).unwrap().count, 9999);
  }

  #[test]
  fn a_banner_only_leads_to_a_page_of_the_hub() {
    let one = |path: &str| parse(&link(&format!(r#""show":[{{"id":"n_1","title":"Desk","body":"b","path":"{path}"}}]"#))).unwrap().show.len();
    for ok in ["/", "/agent/desk", "/chat/c_1", "/tasks/t_1", "/projects/p1/t_9"] {
      assert_eq!(one(ok), 1, "{ok}");
    }
    for bad in ["", "tasks", "//evil.example/x", "https://evil.example", "javascript:alert(1)", "/api/auth/state", "/oauth/callback", "/tasks/t_1?x=1", "/agent/a/b", "/settings"] {
      assert_eq!(one(bad), 0, "{bad}");
    }
  }

  #[test]
  fn drops_a_banner_it_cannot_show_and_keeps_the_rest() {
    let b = parse(&link(
      r#""show":[{"id":"","title":"t","body":"b","path":"/tasks/t_1"},{"id":"n 1","title":"t","body":"b","path":"/tasks/t_1"},{"id":"n_2","title":" \n ","body":"b","path":"/tasks/t_1"},{"title":"t","body":"b","path":"/tasks/t_1"},7,{"id":"n_3","title":"Desk","body":"b","path":"/tasks/t_1"}],"clear":["ok:1","",7,"bad id","x y"]"#,
    ))
    .unwrap();
    assert_eq!(b.show.iter().map(|n| n.id.as_str()).collect::<Vec<_>>(), ["n_3"]);
    assert_eq!(b.clear, ["ok:1"]);
    // No more than a link's worth.
    let many: Vec<String> = (0..20).map(|i| format!(r#"{{"id":"n_{i}","title":"t","body":"b","path":"/tasks/t_1"}}"#)).collect();
    assert_eq!(parse(&link(&format!(r#""show":[{}]"#, many.join(",")))).unwrap().show.len(), SHOW_MAX);
  }

  #[test]
  fn cuts_and_cleans_the_words() {
    let long = "я".repeat(3000);
    let b = parse(&link(&format!(r#""show":[{{"id":"n_1","title":"Desk\u0007\n {long}","body":"a\u0000b\r\n{long}","agent":" Coder\t one ","path":"/tasks/t_1"}}]"#))).unwrap();
    let n = &b.show[0];
    assert_eq!(n.title.chars().count(), 200);
    assert!(n.title.starts_with("Desk я") && n.title.ends_with('…'), "{}", &n.title[..20]);
    assert_eq!(n.body.chars().count(), 1000);
    assert!(n.body.starts_with("ab\nя"));
    assert_eq!(n.agent.as_deref(), Some("Coder one"));
  }

  #[test]
  fn checks_what_a_banner_asks() {
    let ask = |ask: &str| parse(&link(&format!(r#""show":[{{"id":"n_1","title":"Desk","body":"b","path":"/tasks/t_1","ask":{ask}}}]"#))).unwrap().show.remove(0).ask;
    assert_eq!(ask(r#"{"kind":"choices","message":"m_1","conversation":"c_1","options":["Yes","  No\n now "]}"#), Some(Ask::Choices { message: "m_1".into(), conversation: "c_1".into(), options: vec!["Yes".into(), "No now".into()] }));
    // Unreadable, or naming something that is no id of the hub's: a plain banner.
    for odd in [
      r#"{"kind":"approval","approval":"apr 1"}"#,
      r#"{"kind":"approval","approval":""}"#,
      r#"{"kind":"reply","conversation":"../x"}"#,
      r#"{"kind":"choices","message":"m_1","conversation":"c_1","options":[]}"#,
      r#"{"kind":"choices","message":"m_1","conversation":"c_1","options":["Yes"," "]}"#,
      r#"{"kind":"choices","message":"m/1","conversation":"c_1","options":["Yes"]}"#,
      r#"{"kind":"vote"}"#,
      "7",
    ] {
      assert_eq!(ask(odd), None, "{odd}");
    }
    let many: Vec<String> = (0..40).map(|i| format!(r#""{i}""#)).collect();
    assert!(matches!(ask(&format!(r#"{{"kind":"choices","message":"m_1","conversation":"c_1","options":[{}]}}"#, many.join(","))), Some(Ask::Choices { options, .. }) if options.len() == 20));
  }

  #[test]
  fn knows_an_id_and_a_token() {
    for ok in ["approval:apr_1", "question:m_2", "notice:n-3.4", "c_1"] {
      assert!(id_ok(ok), "{ok}");
    }
    for bad in ["", "a b", "a/b", "a\"b", "a<b", "ы", &"x".repeat(201)] {
      assert!(!id_ok(bad), "{bad}");
    }
    assert!(token_ok("abcdefghijklmnop") && token_ok(&"A1-_".repeat(32)));
    for bad in ["", "short", "abcdefghijklmno!", "abcdefgh ijklmnop", &"x".repeat(129)] {
      assert!(!token_ok(bad), "{bad}");
    }
  }
}
