//! A Windows toast, the part that only computes: its XML (the title and the words, the answer buttons, the text box
//! of a typed reply), the tag it is taken back by, and what the system hands back when the person clicks. Kept apart
//! from the WinRT calls (win.rs) so it is tested on every system.
//!
//! Everything in the XML but the app's own button labels was written by an agent or typed by somebody: it is escaped,
//! and what XML has no way to carry (control characters) is left out.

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
fn reply(t: &Labels) -> (String, String) {
  (format!(r#"<input id="{INPUT}" type="text" placeHolderContent="{}"/>"#, escape(&t.placeholder)), action(&t.send, REPLY, true))
}

/// The toast for `note`. Its own click says `TAP`; each button says what `act_of` reads (`approve`, `deny`,
/// `choose:<n>`, `reply` with the text box's words). A note that asks stays on screen longer.
pub fn xml(note: &Note, t: &Labels) -> String {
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
      let (input, send) = reply(t);
      format!("<actions>{input}{send}</actions>")
    }
    Some(Ask::Choices { options, .. }) => {
      let (input, send) = reply(t);
      let buttons: String = button_titles(options).iter().enumerate().map(|(i, title)| action(title, &format!("{CHOOSE}{i}"), false)).collect();
      format!("<actions>{input}{buttons}{send}</actions>")
    }
  };
  let long = if note.ask.is_some() { r#" duration="long""# } else { "" };
  let audio = if note.silent { r#"<audio silent="true"/>"# } else { "" };
  format!(
    r#"<toast launch="{TAP}"{long}><visual><binding template="ToastGeneric"><text>{}</text><text>{}</text></binding></visual>{actions}{audio}</toast>"#,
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

/// What the system hands back for a click (`arguments`: the toast's `launch` or a button's `arguments`; `input`: the
/// text box's words) as the action `responded` takes and the typed text. None for a word this app never wrote.
pub fn activation(arguments: &str, input: Option<&str>) -> Option<(String, Option<String>)> {
  let word = arguments.trim();
  match word {
    TAP | APPROVE | DENY => Some((word.to_string(), None)),
    REPLY => Some((word.to_string(), Some(input.unwrap_or_default().to_string()))),
    _ => word.strip_prefix(CHOOSE).filter(|n| !n.is_empty() && n.len() <= 3 && n.bytes().all(|b| b.is_ascii_digit())).map(|_| (word.to_string(), None)),
  }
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

  #[test]
  fn a_plain_toast_opens_the_item() {
    assert_eq!(xml(&note(None), &labels()), r#"<toast launch="tap"><visual><binding template="ToastGeneric"><text>Coder</text><text>Run the tests</text></binding></visual></toast>"#);
    let quiet = Note { silent: true, agent: Some("Desk".into()), ..note(None) };
    assert_eq!(xml(&quiet, &labels()), r#"<toast launch="tap"><visual><binding template="ToastGeneric"><text>Desk: Coder</text><text>Run the tests</text></binding></visual><audio silent="true"/></toast>"#);
  }

  #[test]
  fn an_approval_has_its_two_buttons() {
    assert_eq!(
      xml(&note(Some(Ask::Approval { approval: "apr_1".into() })), &labels()),
      r#"<toast launch="tap" duration="long"><visual><binding template="ToastGeneric"><text>Coder</text><text>Run the tests</text></binding></visual><actions><action content="Allow" arguments="approve"/><action content="Deny" arguments="deny"/></actions></toast>"#
    );
  }

  #[test]
  fn a_question_takes_a_typed_reply_and_its_quick_replies() {
    let reply = xml(&note(Some(Ask::Reply { conversation: "c_1".into() })), &labels());
    assert!(reply.contains(r#"<actions><input id="reply" type="text" placeHolderContent="Message"/><action content="Send" arguments="reply" hint-inputId="reply"/></actions>"#), "{reply}");
    let options = vec!["Yes".to_string(), "No".to_string(), "Later".to_string(), "Never".to_string()];
    let choices = xml(&note(Some(Ask::Choices { message: "m_1".into(), conversation: "c_1".into(), options })), &labels());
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
    let out = xml(&evil, &labels());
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
    let out = xml(&long, &labels());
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
    assert_eq!(activation("tap", None), Some(("tap".into(), None)));
    assert_eq!(activation("approve", Some("ignored")), Some(("approve".into(), None)));
    assert_eq!(activation(" deny ", None), Some(("deny".into(), None)));
    assert_eq!(activation("reply", Some("On it")), Some(("reply".into(), Some("On it".into()))));
    assert_eq!(activation("reply", None), Some(("reply".into(), Some(String::new()))));
    assert_eq!(activation("choose:2", None), Some(("choose:2".into(), None)));
    for odd in ["", "choose:", "choose:x", "choose:-1", "choose:1 2", "choose:9999", "approve&x=1", "open", "reply:1"] {
      assert_eq!(activation(odd, Some("x")), None, "{odd}");
    }
    // The words then mean what a banner's buttons mean everywhere.
    let read = |a: &str, input: Option<&str>| activation(a, input).and_then(|(action, text)| act_of(&action, text.as_deref()));
    assert_eq!(read("approve", None), Some(Act::Approve));
    assert_eq!(read("choose:1", None), Some(Act::Choose(1)));
    assert_eq!(read("reply", Some("Later")), Some(Act::Reply("Later".into())));
    assert_eq!(read("tap", None), None);
  }
}
