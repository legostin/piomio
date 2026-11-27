//! A window's controls as a flat list an agent can read and name: `[e12] button "Save"`. Built from the window's
//! Accessibility tree, in reading order; a password field is listed without what is in it. Written over a small
//! trait, so a made-up tree tests it.

use serde::Serialize;

pub const DEFAULT_MAX: usize = 150;
pub const MAX_MAX: usize = 500;
const MAX_NODES: usize = 5_000;
const MAX_DEPTH: usize = 64;
const MAX_VALUE: usize = 200;
const MAX_NAME: usize = 120;

#[derive(Clone, Copy, Debug, Default, PartialEq, Serialize)]
pub struct Bounds {
  pub x: f64,
  pub y: f64,
  pub width: f64,
  pub height: f64,
}

/// One control, as the socket's `tree` and `at` answer it.
#[derive(Clone, Debug, Default, PartialEq, Serialize)]
pub struct Element {
  #[serde(rename = "ref")]
  pub r#ref: String,
  pub role: String,
  pub name: String,
  #[serde(skip_serializing_if = "Option::is_none")]
  pub value: Option<String>,
  pub enabled: bool,
  #[serde(skip_serializing_if = "std::ops::Not::not")]
  pub focused: bool,
  #[serde(skip_serializing_if = "std::ops::Not::not")]
  pub selected: bool,
  #[serde(skip_serializing_if = "std::ops::Not::not")]
  pub secure: bool,
  #[serde(skip_serializing_if = "Option::is_none")]
  pub bounds: Option<Bounds>,
}

/// What the tree is read from: an Accessibility element, or a test's stand-in.
pub trait Node: Clone {
  fn role(&self) -> String;
  fn subrole(&self) -> String;
  fn text(&self, name: &str) -> Option<String>;
  fn flag(&self, name: &str) -> Option<bool>;
  fn bounds(&self) -> Option<Bounds>;
  fn children(&self) -> Vec<Self>;
  fn element(&self, name: &str) -> Option<Self>;
}

#[derive(Clone, Debug, Default)]
pub struct Opts {
  pub max: usize,
  /// Only controls of this role ("button", "text field", "text"…).
  pub role: Option<String>,
  /// Only controls whose name is this (`*` stands for anything; without one: contains).
  pub name: Option<String>,
}

pub struct Flat<N> {
  pub elements: Vec<Element>,
  /// The node behind each element, in the same order.
  pub nodes: Vec<N>,
  pub default_button: Option<String>,
  pub truncated: bool,
}

pub fn clean(s: &str) -> String {
  s.split_whitespace().collect::<Vec<_>>().join(" ")
}

fn cut(s: String, max: usize) -> String {
  if s.chars().count() > max {
    format!("{}…", s.chars().take(max).collect::<String>())
  } else {
    s
  }
}

/// A password field, by its role or subrole: never read.
pub fn secure(role: &str, subrole: &str) -> bool {
  role == "AXSecureTextField" || subrole == "AXSecureTextField"
}

/// The role an agent sees for a control, or none for what is not listed (groups, scroll areas, images).
pub fn kind(role: &str, subrole: &str) -> Option<&'static str> {
  if secure(role, subrole) {
    return Some("password field");
  }
  Some(match (role, subrole) {
    ("AXRadioButton", "AXTabButton") => "tab",
    (_, "AXSwitch") | (_, "AXToggle") => "switch",
    ("AXTextField", "AXSearchField") | ("AXSearchField", _) => "search field",
    ("AXButton", _) => "button",
    ("AXCheckBox", _) => "checkbox",
    ("AXRadioButton", _) => "radio",
    ("AXPopUpButton", _) => "popup",
    ("AXMenuButton", _) => "menu button",
    ("AXTextField", _) => "text field",
    ("AXTextArea", _) => "text area",
    ("AXComboBox", _) => "combo box",
    ("AXLink", _) => "link",
    ("AXRow", _) => "row",
    ("AXCell", _) => "cell",
    ("AXSlider", _) => "slider",
    ("AXIncrementor", _) => "stepper",
    ("AXDisclosureTriangle", _) => "disclosure",
    ("AXMenuItem", _) => "menu item",
    ("AXMenuBarItem", _) => "menu",
    ("AXColorWell", _) => "color well",
    ("AXHeading", _) => "heading",
    ("AXStaticText", _) => "text",
    _ => return None,
  })
}

/// Roles listed only when asked for by `role` (a window's words are its text, not its controls).
fn only_when_asked(kind: &str) -> bool {
  matches!(kind, "text" | "heading")
}

/// Roles that need a name to be worth a line.
fn needs_name(kind: &str) -> bool {
  matches!(kind, "row" | "cell" | "link" | "text" | "heading" | "menu item" | "menu")
}

/// Nothing below these is a control of its own.
fn leaf(kind: &str) -> bool {
  matches!(kind, "text" | "heading" | "text field" | "text area" | "search field" | "password field" | "button" | "checkbox" | "radio" | "tab" | "switch" | "link" | "slider" | "stepper" | "disclosure" | "color well")
}

/// The first words found below a node (a row's or a cell's name), a few levels down.
fn words<N: Node>(n: &N, depth: usize, out: &mut Vec<String>) {
  if depth > 4 || out.len() >= 3 {
    return;
  }
  for c in n.children() {
    let role = c.role();
    if secure(&role, &c.subrole()) {
      continue;
    }
    if role == "AXStaticText" || role == "AXTextField" {
      if let Some(v) = c.text("AXValue").map(|v| clean(&v)).filter(|v| !v.is_empty()) {
        out.push(v);
        if out.len() >= 3 {
          return;
        }
      }
    } else {
      words(&c, depth + 1, out);
    }
  }
}

/// What a control is called: its title, else its description, placeholder or help; a row or cell by its words.
pub fn name_of<N: Node>(n: &N, kind: &str) -> String {
  if kind == "text" || kind == "heading" {
    let v = n.text("AXValue").or_else(|| n.text("AXTitle")).unwrap_or_default();
    return cut(clean(&v), MAX_NAME);
  }
  for a in ["AXTitle", "AXDescription", "AXPlaceholderValue", "AXHelp"] {
    if let Some(v) = n.text(a).map(|v| clean(&v)).filter(|v| !v.is_empty()) {
      return cut(v, MAX_NAME);
    }
  }
  if let Some(t) = n.element("AXTitleUIElement").and_then(|t| t.text("AXValue")).map(|v| clean(&v)).filter(|v| !v.is_empty()) {
    return cut(t, MAX_NAME);
  }
  if matches!(kind, "row" | "cell" | "link" | "button" | "popup") {
    let mut out = vec![];
    words(n, 0, &mut out);
    return cut(out.join(" · "), MAX_NAME);
  }
  String::new()
}

fn value_of<N: Node>(n: &N, kind: &str) -> Option<String> {
  match kind {
    "checkbox" | "radio" | "switch" | "tab" | "disclosure" => n.text("AXValue").map(|v| if v == "0" || v.is_empty() { "off".to_string() } else { "on".to_string() }),
    "text field" | "text area" | "search field" | "combo box" | "popup" | "slider" | "stepper" => n.text("AXValue").map(|v| cut(clean(&v), MAX_VALUE)).filter(|v| !v.is_empty()),
    _ => None,
  }
}

/// A node as a control with the ref `r`, or none when it is not one.
pub fn describe<N: Node>(n: &N, r: String) -> Option<Element> {
  let (role, subrole) = (n.role(), n.subrole());
  let kind = kind(&role, &subrole)?;
  let is_secure = secure(&role, &subrole);
  Some(Element {
    r#ref: r,
    role: kind.to_string(),
    name: name_of(n, kind),
    value: if is_secure { None } else { value_of(n, kind) },
    enabled: n.flag("AXEnabled").unwrap_or(true),
    focused: n.flag("AXFocused").unwrap_or(false),
    selected: n.flag("AXSelected").unwrap_or(false),
    secure: is_secure,
    bounds: n.bounds(),
  })
}

fn wanted(e: &Element, o: &Opts) -> bool {
  if let Some(role) = &o.role {
    if !e.role.eq_ignore_ascii_case(role.trim()) {
      return false;
    }
  } else if only_when_asked(&e.role) {
    return false;
  }
  if let Some(pattern) = &o.name {
    if !glob(&pattern.to_lowercase(), &e.name.to_lowercase()) {
      return false;
    }
  }
  true
}

/// `*` stands for anything; a pattern without one matches a name that contains it.
pub fn glob(pattern: &str, text: &str) -> bool {
  if !pattern.contains('*') {
    return text.contains(pattern.trim());
  }
  let parts: Vec<&str> = pattern.split('*').collect();
  let mut at = 0;
  for (i, part) in parts.iter().enumerate() {
    if part.is_empty() {
      continue;
    }
    match text[at..].find(part) {
      Some(found) => {
        if i == 0 && found != 0 {
          return false;
        }
        at += found + part.len();
      }
      None => return false,
    }
  }
  parts.last().is_some_and(|l| l.is_empty()) || at == text.len()
}

struct Walk<'a, N> {
  o: &'a Opts,
  max: usize,
  first: u64,
  out: Flat<N>,
  visited: usize,
}

impl<N: Node> Walk<'_, N> {
  fn visit(&mut self, n: &N, depth: usize, in_row: bool) {
    if self.out.truncated || depth > MAX_DEPTH {
      return;
    }
    if self.visited >= MAX_NODES {
      self.out.truncated = true;
      return;
    }
    self.visited += 1;
    let (role, subrole) = (n.role(), n.subrole());
    // A sheet or dialog over the window: Return presses its default button, not the window's.
    if role == "AXSheet" || subrole == "AXDialog" || subrole == "AXSystemDialog" {
      if let Some(b) = n.element("AXDefaultButton") {
        let name = name_of(&b, "button");
        if !name.is_empty() {
          self.out.default_button = Some(name);
        }
      }
    }
    let mut row = in_row;
    if let Some(kind) = kind(&role, &subrole) {
      // A cell of a row that is already listed says the same words again.
      let skip = (kind == "cell" && in_row) || self.o.role.is_none() && only_when_asked(kind);
      if !skip {
        let r = format!("e{}", self.first + self.out.elements.len() as u64);
        if let Some(e) = describe(n, r) {
          if (!needs_name(kind) || !e.name.is_empty()) && wanted(&e, self.o) {
            if self.out.elements.len() >= self.max {
              self.out.truncated = true;
              return;
            }
            self.out.elements.push(e);
            self.out.nodes.push(n.clone());
          }
        }
      }
      if leaf(kind) {
        return;
      }
      row = row || kind == "row";
    }
    for c in n.children() {
      self.visit(&c, depth + 1, row);
      if self.out.truncated {
        return;
      }
    }
  }
}

/// The window's controls, numbered from `first` (refs never repeat for an app: an old one is known to be stale).
pub fn flatten<N: Node>(window: &N, o: &Opts, first: u64) -> Flat<N> {
  let max = if o.max == 0 { DEFAULT_MAX } else { o.max.min(MAX_MAX) };
  let default_button = window.element("AXDefaultButton").map(|b| name_of(&b, "button")).filter(|n| !n.is_empty());
  let mut w = Walk { o, max, first, out: Flat { elements: vec![], nodes: vec![], default_button, truncated: false }, visited: 0 };
  for c in window.children() {
    w.visit(&c, 1, false);
    if w.out.truncated {
      break;
    }
  }
  w.out
}

#[cfg(test)]
pub mod tests {
  use super::*;
  use std::collections::HashMap;

  /// A made-up element.
  #[derive(Clone, Default)]
  pub struct Fake {
    pub role: &'static str,
    pub subrole: &'static str,
    pub attrs: HashMap<&'static str, String>,
    pub flags: HashMap<&'static str, bool>,
    pub kids: Vec<Fake>,
    pub default: Option<Box<Fake>>,
  }

  impl Fake {
    pub fn new(role: &'static str) -> Fake {
      Fake { role, ..Default::default() }
    }
    pub fn sub(mut self, s: &'static str) -> Fake {
      self.subrole = s;
      self
    }
    pub fn title(self, t: &str) -> Fake {
      self.attr("AXTitle", t)
    }
    pub fn attr(mut self, k: &'static str, v: &str) -> Fake {
      self.attrs.insert(k, v.to_string());
      self
    }
    pub fn flag(mut self, k: &'static str, v: bool) -> Fake {
      self.flags.insert(k, v);
      self
    }
    pub fn kids(mut self, k: Vec<Fake>) -> Fake {
      self.kids = k;
      self
    }
    pub fn default_button(mut self, b: Fake) -> Fake {
      self.default = Some(Box::new(b));
      self
    }
  }

  impl Node for Fake {
    fn role(&self) -> String {
      self.role.to_string()
    }
    fn subrole(&self) -> String {
      self.subrole.to_string()
    }
    fn text(&self, name: &str) -> Option<String> {
      self.attrs.get(name).cloned()
    }
    fn flag(&self, name: &str) -> Option<bool> {
      self.flags.get(name).copied()
    }
    fn bounds(&self) -> Option<Bounds> {
      None
    }
    fn children(&self) -> Vec<Self> {
      self.kids.clone()
    }
    fn element(&self, name: &str) -> Option<Self> {
      (name == "AXDefaultButton").then(|| self.default.as_deref().cloned()).flatten()
    }
  }

  fn text(v: &str) -> Fake {
    Fake::new("AXStaticText").attr("AXValue", v)
  }

  fn lines(f: &Flat<Fake>) -> Vec<String> {
    f.elements.iter().map(|e| format!("{} {} {:?}{}", e.r#ref, e.role, e.name, e.value.as_ref().map(|v| format!(" = {v}")).unwrap_or_default())).collect()
  }

  fn window() -> Fake {
    Fake::new("AXWindow").default_button(Fake::new("AXButton").title("Save")).kids(vec![
      Fake::new("AXToolbar").kids(vec![Fake::new("AXButton").attr("AXDescription", "New  Note"), Fake::new("AXTextField").sub("AXSearchField").attr("AXPlaceholderValue", "Search")]),
      Fake::new("AXGroup").kids(vec![
        text("Shopping"),
        Fake::new("AXTextField").title("Name").attr("AXValue", "Milk"),
        Fake::new("AXTextField").sub("AXSecureTextField").title("Password").attr("AXValue", "hunter2"),
        Fake::new("AXCheckBox").title("Done").attr("AXValue", "1"),
        Fake::new("AXButton").title("Save"),
        Fake::new("AXButton").title("Delete").flag("AXEnabled", false),
      ]),
      Fake::new("AXOutline").kids(vec![
        Fake::new("AXRow").flag("AXSelected", true).kids(vec![Fake::new("AXCell").kids(vec![text("Inbox"), text("12")])]),
        Fake::new("AXRow").kids(vec![Fake::new("AXCell").kids(vec![Fake::new("AXCheckBox").title("Flag").attr("AXValue", "0")])]),
      ]),
    ])
  }

  #[test]
  fn lists_controls_in_reading_order_with_refs_that_go_on_from_the_last_tree() {
    let f = flatten(&window(), &Opts::default(), 41);
    assert_eq!(
      lines(&f),
      vec![
        "e41 button \"New Note\"",
        "e42 search field \"Search\"",
        "e43 text field \"Name\" = Milk",
        "e44 password field \"Password\"",
        "e45 checkbox \"Done\" = on",
        "e46 button \"Save\"",
        "e47 button \"Delete\"",
        "e48 row \"Inbox · 12\"",
        "e49 checkbox \"Flag\" = off",
      ]
    );
    assert_eq!(f.nodes.len(), f.elements.len());
    assert_eq!(f.default_button.as_deref(), Some("Save"));
    assert!(!f.truncated);
    let delete = &f.elements[6];
    assert!(!delete.enabled);
    assert!(f.elements[7].selected);
  }

  #[test]
  fn never_gives_a_password_fields_value() {
    let f = flatten(&window(), &Opts::default(), 1);
    let p = f.elements.iter().find(|e| e.role == "password field").unwrap();
    assert!(p.secure);
    assert_eq!(p.value, None);
    assert!(!serde_json::to_string(&f.elements).unwrap().contains("hunter2"));
  }

  #[test]
  fn filters_by_role_and_name_and_lists_text_only_when_asked() {
    let buttons = flatten(&window(), &Opts { role: Some("Button".into()), ..Default::default() }, 1);
    assert_eq!(buttons.elements.iter().map(|e| e.name.as_str()).collect::<Vec<_>>(), vec!["New Note", "Save", "Delete"]);
    let named = flatten(&window(), &Opts { name: Some("sa*".into()), ..Default::default() }, 1);
    assert_eq!(named.elements.iter().map(|e| e.name.as_str()).collect::<Vec<_>>(), vec!["Save"]);
    let contains = flatten(&window(), &Opts { name: Some("note".into()), ..Default::default() }, 1);
    assert_eq!(contains.elements.len(), 1);
    let words = flatten(&window(), &Opts { role: Some("text".into()), ..Default::default() }, 1);
    assert_eq!(words.elements.iter().map(|e| e.name.as_str()).collect::<Vec<_>>(), vec!["Shopping", "Inbox", "12"]);
  }

  #[test]
  fn stops_at_the_most_it_may_list_and_says_so() {
    let f = flatten(&window(), &Opts { max: 3, ..Default::default() }, 1);
    assert_eq!(f.elements.len(), 3);
    assert!(f.truncated);
  }

  #[test]
  fn takes_a_sheets_default_button_over_the_windows() {
    let w = Fake::new("AXWindow")
      .default_button(Fake::new("AXButton").title("Save"))
      .kids(vec![Fake::new("AXSheet").default_button(Fake::new("AXButton").title("Send")).kids(vec![Fake::new("AXButton").title("Send"), Fake::new("AXButton").title("Cancel")])]);
    assert_eq!(flatten(&w, &Opts::default(), 1).default_button.as_deref(), Some("Send"));
  }

  #[test]
  fn matches_names_with_a_star() {
    assert!(glob("save*", "save as…"));
    assert!(glob("*trash", "move to trash"));
    assert!(glob("mo*tr*", "move to trash"));
    assert!(!glob("save*", "do not save"));
    assert!(!glob("*trash", "trash can"));
    assert!(glob("ave", "save"));
  }
}
