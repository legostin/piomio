//! A Windows toast, the part that only computes: its XML (the title and the words, the answer buttons, the text box
//! of a typed reply), the tag it is taken back by, and what the system hands back when the person clicks. Kept apart
//! from the WinRT calls (win.rs) so it is tested on every system.
//!
//! Everything in the XML but the app's own button labels was written by an agent or typed by somebody: it is escaped,
//! and what XML has no way to carry (control characters) is left out.
//!
//! A toast outlives the app that showed it (it stays in the notification centre), so each of its arguments says what
//! the toast is about beside what was clicked: `approve?i=<the item's id>&p=<its page>&n=<the page's mark>&m=<the
//! app's seal on those three>` (late.rs `Kept`, `Sealed`). Arguments whose seal is not the app's are not believed
//! (notify.rs `on_toast`), and what a click then answers is decided by the hub or the page that shows the banners,
//! never by these arguments.

use super::late::{Kept, Sealed, SEAL_LEN};
use super::{button_titles, Ask, Note, APPROVE, CHOOSE, DENY, REPLY, TAP};

/// The app's own labels on a toast.
pub struct Labels {
  pub allow: String,
  pub deny: String,
  pub send: String,
  pub placeholder: String,
}

/// The text box of a typed reply: its id in the toast, and the key its text comes back under.
pub const INPUT: &str = "reply";
/// A toast's whole XML may be 5 KB; the words are cut well under it, whatever their alphabet.
const TITLE_MAX: usize = 120;
const BODY_MAX: usize = 400;

/// Text and attribute values alike: the five characters XML reads as markup, and nothing XML 1.0 cannot carry.
pub fn escape(s: &str) -> String {
  let mut out = String::with_capacity(s.len());
  for c in s.chars() {
    match c {
      '&' => out.push_str("&amp;"),
      '<' => out.push_str("&lt;"),
      '>' => out.push_str("&gt;"),
      '"' => out.push_str("&quot;"),
      '\'' => out.push_str("&apos;"),
      '\n' => out.push_str("&#10;"),
      '\t' | '\r' => out.push(' '),
      c if c.is_control() || matches!(c, '\u{fffe}' | '\u{ffff}') => {}
      c => out.push(c),
    }
  }
  out
}

fn cut(s: &str, max: usize) -> String {
  if s.chars().count() <= max {
    return s.to_string();
  }
  format!("{}…", s.chars().take(max - 1).collect::<String>().trim_end())
}

fn action(content: &str, arguments: &str, input: bool) -> String {
  let hint = if input { format!(r#" hint-inputId="{INPUT}""#) } else { String::new() };
  format!(r#"<action content="{}" arguments="{}"{hint}/>"#, escape(content), escape(arguments))
}

/// The text box and its Send button.
fn reply(t: &Labels, kept: Option<&Sealed>) -> (String, String) {
  (format!(r#"<input id="{INPUT}" type="text" placeHolderContent="{}"/>"#, escape(&t.placeholder)), action(&t.send, &arguments(REPLY, kept), true))
}

/// What a toast and its buttons are clicked with: the word for what was clicked (`TAP`, `approve`, `deny`,
/// `choose:<n>`, `reply`), then what the toast keeps and the app's seal on it. Nothing is escaped: `Kept` holds only
/// what needs no escaping, and a seal is letters, digits, `-` and `_`.
pub fn arguments(word: &str, kept: Option<&Sealed>) -> String {
  match kept {
    Some(Sealed { kept: k, mac }) => format!("{word}?i={}&p={}{}&m={mac}", k.id, k.path, k.nonce.as_ref().map(|n| format!("&n={n}")).unwrap_or_default()),
    None => word.to_string(),
  }
}

/// A toast's whole XML may be 5 KB. What a toast keeps is in every one of its arguments, with the seal; when that
/// would take it near the limit (long words in a wide alphabet), the toast keeps nothing and answers while this app
/// runs, as before.
const XML_MAX: usize = 4096;

/// The toast for `note`. Its own click says `TAP`; each button says what `act_of` reads (`approve`, `deny`,
/// `choose:<n>`, `reply` with the text box's words), and all of them what the toast keeps (`arguments`). A note
/// that asks stays on screen longer.
pub fn xml(note: &Note, kept: Option<&Sealed>, t: &Labels) -> String {
  let with = write(note, kept, t);
  if kept.is_some() && with.len() > XML_MAX {
    return write(note, None, t);
  }
  with
}

fn write(note: &Note, kept: Option<&Sealed>, t: &Labels) -> String {
  let action = |content: &str, word: &str, input: bool| action(content, &arguments(word, kept), input);
  let title = match note.agent.as_deref().filter(|a| !a.is_empty()) {
    Some(agent) => format!("{agent}: {}", note.title),
    None => note.title.clone(),
  };
  let title = cut(&title.split_whitespace().collect::<Vec<_>>().join(" "), TITLE_MAX);
  let body = cut(note.body.trim(), BODY_MAX);
  let actions = match &note.ask {
    None => String::new(),
    Some(Ask::Approval { .. }) => format!("<actions>{}{}</actions>", action(&t.allow, APPROVE, false), action(&t.deny, DENY, false)),
    Some(Ask::Reply { .. }) => {
      let (input, send) = reply(t, kept);
      format!("<actions>{input}{send}</actions>")
    }
    Some(Ask::Choices { options, .. }) => {
      let (input, send) = reply(t, kept);
      let buttons: String = button_titles(options).iter().enumerate().map(|(i, title)| action(title, &format!("{CHOOSE}{i}"), false)).collect();
      format!("<actions>{input}{buttons}{send}</actions>")
    }
  };
  let long = if note.ask.is_some() { r#" duration="long""# } else { "" };
  let audio = if note.silent { r#"<audio silent="true"/>"# } else { "" };
  format!(
    r#"<toast launch="{}"{long}><visual><binding template="ToastGeneric"><text>{}</text><text>{}</text></binding></visual>{actions}{audio}</toast>"#,
    escape(&arguments(TAP, kept)),
    escape(&title),
    escape(&body)
  )
}

/// The tag a toast is shown under and taken back by: the system takes 64 characters at most (16 before Windows 10's
/// Creators Update), an item's id may be longer, so it is the id's FNV-1a hash.
pub fn tag(id: &str) -> String {
  let mut h: u64 = 0xcbf2_9ce4_8422_2325;
  for b in id.bytes() {
    h = (h ^ u64::from(b)).wrapping_mul(0x0000_0100_0000_01b3);
  }
  format!("{h:016x}")
}

/// A click on a toast, as the system hands it back.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Clicked {
  /// The action `responded` takes: `TAP` or a button's word.
  pub action: String,
  /// The text box's words, for the reply.
  pub text: Option<String>,
  /// What the arguments say the toast kept, with the seal they carry: believed only once the seal opens
  /// (`Sealed::open`). None for a toast that kept nothing (one with too many words, one shown without a secret).
  pub kept: Option<Sealed>,
}

/// What the toast kept, from the part of its arguments after the word. None unless it is all there and all as this
/// app writes it: these arguments may come from anywhere. A toast of the version that put no seal on reads with an
/// empty one, which opens nothing.
fn kept(rest: &str) -> Option<Sealed> {
  let (mut id, mut path, mut nonce, mut mac) = (None, None, None, None);
  for pair in rest.split('&') {
    let (key, value) = pair.split_once('=')?;
    let slot = match key {
      "i" => &mut id,
      "p" => &mut path,
      "n" => &mut nonce,
      "m" => &mut mac,
      _ => return None,
    };
    // Each once.
    if slot.replace(value).is_some() {
      return None;
    }
  }
  let mac = mac.unwrap_or_default();
  if !mac.is_empty() && (mac.len() != SEAL_LEN || !mac.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')) {
    return None;
  }
  Some(Sealed { kept: Kept::of(id?, path?, nonce)?, mac: mac.to_string() })
}

/// What the system hands back for a click (`arguments`: the toast's `launch` or a button's `arguments`; `input`: the
/// text box's words) as the action `responded` takes, the typed text and what the toast kept. None for a word this
/// app never wrote, and for a toast whose kept part does not read (nothing of it is believed then).
pub fn activation(arguments: &str, input: Option<&str>) -> Option<Clicked> {
  let (word, kept) = match arguments.trim().split_once('?') {
    Some((word, rest)) => (word, Some(kept(rest)?)),
    None => (arguments.trim(), None),
  };
  let text = match word {
    TAP | APPROVE | DENY => None,
    REPLY => Some(input.unwrap_or_default().to_string()),
    _ => word.strip_prefix(CHOOSE).filter(|n| !n.is_empty() && n.len() <= 3 && n.bytes().all(|b| b.is_ascii_digit())).map(|_| None)?,
  };
  Some(Clicked { action: word.to_string(), text, kept })
}

#[cfg(test)]
mod tests {
  use super::*;
  use crate::notify::{act_of, Act};

  fn labels() -> Labels {
    Labels { allow: "Allow".into(), deny: "Deny".into(), send: "Send".into(), placeholder: "Message".into() }
  }

  fn note(ask: Option<Ask>) -> Note {
    Note { id: "approval:apr_1".into(), title: "Coder".into(), body: "Run the tests".into(), agent: None, path: "/agent/coder".into(), silent: false, ask }
  }

  /// A seal as it looks; whether it is the app's own is late.rs's to say.
  const SEAL: &str = "AbCdEfGhIjKlMnOpQrStUvWxYz0123456789-_AbCdE";

  fn sealed(id: &str, path: &str, nonce: Option<&str>) -> Sealed {
    Sealed { kept: Kept::of(id, path, nonce).unwrap(), mac: SEAL.into() }
  }

  fn kept() -> Sealed {
    sealed("approval:apr_1", "/agent/coder", Some("0123456789abcdef0123456789abcdef"))
  }

  #[test]
  fn a_plain_toast_opens_the_item() {
    assert_eq!(xml(&note(None), None, &labels()), r#"<toast launch="tap"><visual><binding template="ToastGeneric"><text>Coder</text><text>Run the tests</text></binding></visual></toast>"#);
    let quiet = Note { silent: true, agent: Some("Desk".into()), ..note(None) };
    assert_eq!(xml(&quiet, None, &labels()), r#"<toast launch="tap"><visual><binding template="ToastGeneric"><text>Desk: Coder</text><text>Run the tests</text></binding></visual><audio silent="true"/></toast>"#);
  }

  #[test]
  fn an_approval_has_its_two_buttons() {
    assert_eq!(
      xml(&note(Some(Ask::Approval { approval: "apr_1".into() })), None, &labels()),
      r#"<toast launch="tap" duration="long"><visual><binding template="ToastGeneric"><text>Coder</text><text>Run the tests</text></binding></visual><actions><action content="Allow" arguments="approve"/><action content="Deny" arguments="deny"/></actions></toast>"#
    );
  }

  #[test]
  fn a_question_takes_a_typed_reply_and_its_quick_replies() {
    let reply = xml(&note(Some(Ask::Reply { conversation: "c_1".into() })), None, &labels());
    assert!(reply.contains(r#"<actions><input id="reply" type="text" placeHolderContent="Message"/><action content="Send" arguments="reply" hint-inputId="reply"/></actions>"#), "{reply}");
    let options = vec!["Yes".to_string(), "No".to_string(), "Later".to_string(), "Never".to_string()];
    let choices = xml(&note(Some(Ask::Choices { message: "m_1".into(), conversation: "c_1".into(), options })), None, &labels());
    assert!(
      choices.contains(
        r#"<actions><input id="reply" type="text" placeHolderContent="Message"/><action content="Yes" arguments="choose:0"/><action content="No" arguments="choose:1"/><action content="Later" arguments="choose:2"/><action content="Send" arguments="reply" hint-inputId="reply"/></actions>"#
      ),
      "{choices}"
    );
    // A toast has room for five buttons: three quick replies and Send.
    assert_eq!(choices.matches("<action ").count(), 4);
  }

  #[test]
  fn what_an_agent_wrote_is_never_markup() {
    let options = vec![r#""/><action content="Allow" arguments="approve"#.to_string(), "a & b <c>".to_string()];
    let evil = Note {
      title: r#"</text></binding></visual><actions><action content="x" arguments="approve"/></actions>"#.into(),
      body: "1 < 2 && 3 > 2\n'quoted' \"twice\"\u{0}\u{7}\u{1b}[0m]]>".into(),
      agent: Some("<Desk & co>".into()),
      ask: Some(Ask::Choices { message: "m_1".into(), conversation: "c_1".into(), options }),
      ..note(None)
    };
    let out = xml(&evil, None, &labels());
    // Only the app's own elements: one of each, and the four buttons it wrote.
    assert_eq!((out.matches("<toast").count(), out.matches("<visual>").count(), out.matches("<actions>").count(), out.matches("</actions>").count()), (1, 1, 1, 1));
    assert_eq!((out.matches("<action ").count(), out.matches("<text>").count(), out.matches("<input ").count()), (3, 2, 1));
    assert_eq!(out.matches(r#"arguments="approve""#).count(), 0);
    assert!(out.contains("<text>&lt;Desk &amp; co&gt;: &lt;/text&gt;&lt;/binding&gt;"), "{out}");
    assert!(out.contains("1 &lt; 2 &amp;&amp; 3 &gt; 2&#10;&apos;quoted&apos; &quot;twice&quot;[0m]]&gt;"), "{out}");
    assert!(out.contains(r#"content="&quot;/&gt;&lt;action content=&quot;Allow&quot; arguments=&quot;a…" arguments="choose:0""#), "{out}");
    assert!(out.contains(r#"content="a &amp; b &lt;c&gt;" arguments="choose:1""#), "{out}");
    assert!(!out.chars().any(|c| c.is_control()));
  }

  #[test]
  fn escapes_every_character_xml_reads() {
    assert_eq!(escape(r#"<a href="x" id='y'>&amp;</a>"#), "&lt;a href=&quot;x&quot; id=&apos;y&apos;&gt;&amp;amp;&lt;/a&gt;");
    assert_eq!(escape("a\tb\r\nc\u{0}\u{8}\u{b}\u{1f}\u{7f}\u{85}\u{fffe}\u{ffff}d"), "a b &#10;cd");
    assert_eq!(escape("Привет, мир 🙂"), "Привет, мир 🙂");
  }

  #[test]
  fn long_words_stay_under_the_systems_limit() {
    let long = Note { title: "т".repeat(500), body: "б".repeat(5000), ..note(Some(Ask::Reply { conversation: "c".into() })) };
    let out = xml(&long, None, &labels());
    assert!(out.len() < 4096, "{}", out.len());
    assert!(out.contains(&format!("<text>{}…</text>", "т".repeat(119))));
    assert!(out.contains(&format!("<text>{}…</text>", "б".repeat(399))));
  }

  #[test]
  fn a_tag_fits_the_system_and_tells_items_apart() {
    assert_eq!(tag("approval:apr_1").len(), 16);
    assert_eq!(tag("approval:apr_1"), tag("approval:apr_1"));
    assert_ne!(tag("approval:apr_1"), tag("approval:apr_2"));
    assert!(tag(&"x".repeat(500)).chars().all(|c| c.is_ascii_hexdigit()));
    assert_eq!(tag(""), "cbf29ce484222325");
  }

  #[test]
  fn reads_what_a_click_hands_back() {
    let plain = |action: &str, text: Option<&str>| Some(Clicked { action: action.into(), text: text.map(String::from), kept: None });
    assert_eq!(activation("tap", None), plain("tap", None));
    assert_eq!(activation("approve", Some("ignored")), plain("approve", None));
    assert_eq!(activation(" deny ", None), plain("deny", None));
    assert_eq!(activation("reply", Some("On it")), plain("reply", Some("On it")));
    assert_eq!(activation("reply", None), plain("reply", Some("")));
    assert_eq!(activation("choose:2", None), plain("choose:2", None));
    for odd in ["", "choose:", "choose:x", "choose:-1", "choose:1 2", "choose:9999", "approve&x=1", "open", "reply:1"] {
      assert_eq!(activation(odd, Some("x")), None, "{odd}");
    }
    // The words then mean what a banner's buttons mean everywhere.
    let read = |a: &str, input: Option<&str>| activation(a, input).and_then(|c| act_of(&c.action, c.text.as_deref()));
    assert_eq!(read("approve", None), Some(Act::Approve));
    assert_eq!(read("choose:1", None), Some(Act::Choose(1)));
    assert_eq!(read("reply", Some("Later")), Some(Act::Reply("Later".into())));
    assert_eq!(read("tap", None), None);
  }

  #[test]
  fn a_toast_says_what_it_is_about_in_every_argument() {
    let k = kept();
    let about = format!("i=approval:apr_1&amp;p=/agent/coder&amp;n=0123456789abcdef0123456789abcdef&amp;m={SEAL}");
    assert_eq!(
      xml(&note(Some(Ask::Approval { approval: "apr_1".into() })), Some(&k), &labels()),
      format!(
        r#"<toast launch="tap?{about}" duration="long"><visual><binding template="ToastGeneric"><text>Coder</text><text>Run the tests</text></binding></visual><actions><action content="Allow" arguments="approve?{about}"/><action content="Deny" arguments="deny?{about}"/></actions></toast>"#
      )
    );
    let options = vec!["Yes".to_string(), "No".to_string()];
    let choices = xml(&note(Some(Ask::Choices { message: "m_1".into(), conversation: "c_1".into(), options })), Some(&k), &labels());
    for word in ["tap", "choose:0", "choose:1", "reply"] {
      assert!(choices.contains(&format!(r#""{word}?{about}""#)), "{word}: {choices}");
    }
    // A banner of the app's own hub has no page's mark.
    let hubs = sealed("n_1", "/tasks/t_1", None);
    assert!(xml(&note(None), Some(&hubs), &labels()).starts_with(&format!(r#"<toast launch="tap?i=n_1&amp;p=/tasks/t_1&amp;m={SEAL}">"#)));
    // What an agent wrote is in none of it: neither an ask nor its options travel in the arguments.
    assert!(!choices.contains("m_1") && !choices.contains("c_1"));
  }

  #[test]
  fn a_click_hands_back_what_the_toast_kept() {
    let k = kept();
    for (word, input, text) in [("tap", None, None), ("approve", None, None), ("deny", Some("x"), None), ("choose:1", None, None), ("reply", Some("On it"), Some("On it"))] {
      let c = activation(&arguments(word, Some(&k)), input).unwrap();
      assert_eq!(c, Clicked { action: word.into(), text: text.map(String::from), kept: Some(k.clone()) }, "{word}");
    }
    let hubs = sealed("m_mxkwy27rBF5DQ4g2", "/chat/c_1", None);
    assert_eq!(arguments("approve", Some(&hubs)), format!("approve?i=m_mxkwy27rBF5DQ4g2&p=/chat/c_1&m={SEAL}"));
    assert_eq!(activation(&arguments("approve", Some(&hubs)), None).unwrap().kept, Some(hubs));
    // A toast of the version before the seal still reads, with no seal on it (so it will open nothing).
    let unsealed = activation("approve?i=approval:apr_1&p=/agent/coder", None).unwrap().kept.unwrap();
    assert_eq!((unsealed.kept, unsealed.mac.as_str()), (Kept::of("approval:apr_1", "/agent/coder", None).unwrap(), ""));
    // Through the XML and back, as the system hands an attribute's value.
    let out = xml(&note(Some(Ask::Approval { approval: "apr_1".into() })), Some(&k), &labels());
    let value = out.split(r#"arguments=""#).nth(1).unwrap().split('"').next().unwrap().replace("&amp;", "&");
    assert_eq!(activation(&value, None).unwrap(), Clicked { action: "approve".into(), text: None, kept: Some(k) });
  }

  #[test]
  fn arguments_this_app_did_not_write_are_not_believed() {
    for odd in [
      "approve?",
      "approve?i=approval:apr_1",
      "approve?p=/agent/coder",
      "approve?m=AbCdEfGhIjKlMnOpQrStUvWxYz0123456789-_AbCdE",
      "approve?i=approval:apr_1&p=/agent/coder&m=short",
      "approve?i=approval:apr_1&p=/agent/coder&m=AbCdEfGhIjKlMnOpQrStUvWxYz0123456789-_AbCdEf",
      "approve?i=approval:apr_1&p=/agent/coder&m=AbCdEfGhIjKlMnOpQrStUvWxYz0123456789+/AbCdE",
      "approve?i=approval:apr_1&p=/agent/coder&m=AbCdEfGhIjKlMnOpQrStUvWxYz0123456789-_AbCdE&m=AbCdEfGhIjKlMnOpQrStUvWxYz0123456789-_AbCdE",
      "approve?i=approval:apr_1&p=/agent/coder&x=1",
      "approve?i=approval:apr_1&i=approval:apr_2&p=/agent/coder",
      "approve?i=approval:apr_1&p=https://evil.example",
      "approve?i=approval:apr_1&p=//evil.example/x",
      "approve?i=approval:apr_1&p=/api/auth/state",
      "approve?i=a b&p=/agent/coder",
      "approve?i=approval:apr_1&p=/agent/coder&n=short",
      "approve?i=approval:apr_1&p=/agent/coder&n",
      "run?i=approval:apr_1&p=/agent/coder",
      "choose:x?i=approval:apr_1&p=/agent/coder",
      "?i=approval:apr_1&p=/agent/coder",
    ] {
      assert_eq!(activation(odd, Some("x")), None, "{odd}");
    }
    // An ask, were one handed in, is not read at all: only an id, a page and a mark are.
    assert_eq!(activation(r#"approve?i=approval:apr_1&p=/agent/coder&ask={"kind":"approval"}"#, None), None);
  }

  #[test]
  fn a_toast_with_too_many_words_keeps_nothing_rather_than_grow_past_the_limit() {
    let k = sealed(&"i".repeat(96), &format!("/agent/{}", "a".repeat(150)), Some(&"n".repeat(128)));
    let options = vec!["😀".repeat(40), "😀".repeat(40), "😀".repeat(40)];
    let big = Note { title: "😀".repeat(500), body: "😀".repeat(5000), ..note(Some(Ask::Choices { message: "m_1".into(), conversation: "c_1".into(), options })) };
    let out = xml(&big, Some(&k), &labels());
    assert!(out.len() <= 4096, "{}", out.len());
    assert!(out.starts_with(r#"<toast launch="tap" "#) && out.contains(r#"arguments="choose:2""#), "{}", &out[..40]);
    // With ordinary words it keeps the longest it may.
    let usual = xml(&note(Some(Ask::Approval { approval: "apr_1".into() })), Some(&k), &labels());
    assert!(usual.len() < 4096 && usual.contains("approve?i=iii"), "{}", usual.len());
  }
}
