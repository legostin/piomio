//! Acting in an app that is not in front. First what Accessibility offers (press a control, set a field, choose a menu
//! item): no pointer moves and no key goes through the person's keyboard. Where a control offers none, a mouse or key
//! event is posted to the app's own process, at the place in its window. The person's pointer and frontmost app stay
//! as they are. Every posted event carries a mark, so the app can tell its own input from the person's (person.rs).

#![cfg(target_os = "macos")]

use std::ffi::c_void;
use std::time::Duration;

use super::ax::El;
use super::keys::{self, MenuKey};
use super::tree::{self, Node};
use crate::pio::control::{Combo, KeyName};

type CGEventRef = *const c_void;

#[repr(C)]
#[derive(Clone, Copy)]
struct CGPoint {
  x: f64,
  y: f64,
}

#[link(name = "CoreGraphics", kind = "framework")]
extern "C" {
  fn CGEventSourceCreate(state: i32) -> *const c_void;
  fn CGEventCreateMouseEvent(source: *const c_void, kind: u32, at: CGPoint, button: u32) -> CGEventRef;
  fn CGEventCreateKeyboardEvent(source: *const c_void, key: u16, down: u8) -> CGEventRef;
  fn CGEventCreateScrollWheelEvent2(source: *const c_void, units: u32, wheels: u32, wheel1: i32, wheel2: i32, wheel3: i32) -> CGEventRef;
  fn CGEventSetFlags(event: CGEventRef, flags: u64);
  fn CGEventSetLocation(event: CGEventRef, at: CGPoint);
  fn CGEventSetIntegerValueField(event: CGEventRef, field: u32, value: i64);
  fn CGEventKeyboardSetUnicodeString(event: CGEventRef, len: usize, chars: *const u16);
  fn CGEventPostToPid(pid: i32, event: CGEventRef);
}

#[link(name = "CoreFoundation", kind = "framework")]
extern "C" {
  fn CFRelease(cf: *const c_void);
}

/// "PIOM": on every event this app posts.
pub const MARK: i64 = 0x5049_4F4D;
pub const FIELD_USER_DATA: u32 = 42;
const FIELD_CLICK_STATE: u32 = 1;
const FIELD_WINDOW: u32 = 91;
const FIELD_WINDOW_HANDLES: u32 = 92;

const LEFT_DOWN: u32 = 1;
const LEFT_UP: u32 = 2;
const RIGHT_DOWN: u32 = 3;
const RIGHT_UP: u32 = 4;
const LEFT_DRAGGED: u32 = 6;

/// A source of its own: the person's held keys do not leak into the agent's events, nor the agent's into theirs.
const SOURCE_PRIVATE: i32 = -1;
const BETWEEN: Duration = Duration::from_millis(30);

struct Event(CGEventRef);

impl Drop for Event {
  fn drop(&mut self) {
    if !self.0.is_null() {
      unsafe { CFRelease(self.0) }
    }
  }
}

impl Event {
  fn post(&self, pid: i32) {
    if !self.0.is_null() {
      unsafe {
        CGEventSetIntegerValueField(self.0, FIELD_USER_DATA, MARK);
        CGEventPostToPid(pid, self.0);
      }
    }
  }
}

fn source() -> *const c_void {
  unsafe { CGEventSourceCreate(SOURCE_PRIVATE) }
}

fn mouse(kind: u32, at: (f64, f64), right: bool, clicks: i64, window: Option<u32>) -> Event {
  let src = source();
  let e = unsafe { CGEventCreateMouseEvent(src, kind, CGPoint { x: at.0, y: at.1 }, if right { 1 } else { 0 }) };
  if !e.is_null() {
    unsafe {
      CGEventSetIntegerValueField(e, FIELD_CLICK_STATE, clicks);
      if let Some(w) = window {
        CGEventSetIntegerValueField(e, FIELD_WINDOW, w as i64);
        CGEventSetIntegerValueField(e, FIELD_WINDOW_HANDLES, w as i64);
      }
    }
  }
  if !src.is_null() {
    unsafe { CFRelease(src) }
  }
  Event(e)
}

/// A click at a screen point, sent to the app that owns the window there.
pub fn click_at(pid: i32, at: (f64, f64), right: bool, count: u8, window: Option<u32>) {
  let (down, up) = if right { (RIGHT_DOWN, RIGHT_UP) } else { (LEFT_DOWN, LEFT_UP) };
  for n in 1..=count.clamp(1, 3) as i64 {
    mouse(down, at, right, n, window).post(pid);
    std::thread::sleep(BETWEEN);
    mouse(up, at, right, n, window).post(pid);
    std::thread::sleep(BETWEEN);
  }
}

pub fn drag(pid: i32, from: (f64, f64), to: (f64, f64), window: Option<u32>) {
  mouse(LEFT_DOWN, from, false, 1, window).post(pid);
  std::thread::sleep(BETWEEN);
  const STEPS: u32 = 12;
  for i in 1..=STEPS {
    let t = i as f64 / STEPS as f64;
    mouse(LEFT_DRAGGED, (from.0 + (to.0 - from.0) * t, from.1 + (to.1 - from.1) * t), false, 1, window).post(pid);
    std::thread::sleep(Duration::from_millis(15));
  }
  mouse(LEFT_UP, to, false, 1, window).post(pid);
}

/// Lines of scrolling at a point: down and right are positive, as an agent says them.
pub fn scroll(pid: i32, at: (f64, f64), dx: i32, dy: i32) {
  let src = source();
  // Unit 1: lines. The wheel's own sign is the other way round.
  let e = Event(unsafe { CGEventCreateScrollWheelEvent2(src, 1, 2, -dy, -dx, 0) });
  if !e.0.is_null() {
    unsafe { CGEventSetLocation(e.0, CGPoint { x: at.0, y: at.1 }) };
  }
  e.post(pid);
  if !src.is_null() {
    unsafe { CFRelease(src) }
  }
}

/// A key or shortcut, sent to the app. False for a key this layout table has no code for.
pub fn key(pid: i32, combo: &Combo) -> bool {
  let Some(code) = keys::code(combo.key) else { return false };
  let flags = keys::flags(&combo.mods);
  let src = source();
  for down in [1u8, 0u8] {
    let e = Event(unsafe { CGEventCreateKeyboardEvent(src, code, down) });
    if !e.0.is_null() {
      unsafe { CGEventSetFlags(e.0, flags) };
    }
    e.post(pid);
    std::thread::sleep(BETWEEN);
  }
  if !src.is_null() {
    unsafe { CFRelease(src) }
  }
  true
}

/// Text as key events that carry the characters themselves, whatever the keyboard layout. No line breaks: a posted
/// Return is a key press, and may send a message.
pub fn text_events(pid: i32, text: &str) {
  let src = source();
  // One character an event: an app reads the first character of a key press and drops the rest.
  let mut buf = [0u16; 2];
  for ch in text.chars() {
    let chunk: &[u16] = ch.encode_utf16(&mut buf);
    for down in [1u8, 0u8] {
      let e = Event(unsafe { CGEventCreateKeyboardEvent(src, 0, down) });
      if !e.0.is_null() {
        unsafe {
          CGEventSetFlags(e.0, 0);
          CGEventKeyboardSetUnicodeString(e.0, chunk.len(), chunk.as_ptr());
        }
      }
      e.post(pid);
    }
    std::thread::sleep(Duration::from_millis(12));
  }
  if !src.is_null() {
    unsafe { CFRelease(src) }
  }
}

/// How a step was done: by Accessibility, or by an event posted to the app.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum How {
  Ax,
  Event,
}

impl How {
  pub fn as_str(self) -> &'static str {
    match self {
      How::Ax => "ax",
      How::Event => "event",
    }
  }
}

fn centre(e: &El) -> Option<(f64, f64)> {
  let (x, y, w, h) = e.frame()?;
  (w > 0.0 && h > 0.0).then_some((x + w / 2.0, y + h / 2.0))
}

/// Presses a control: its own action when it has one, else a click in its middle.
pub fn press(pid: i32, e: &El, window: Option<u32>) -> Result<How, String> {
  let actions = e.actions();
  for a in ["AXPress", "AXPick", "AXConfirm", "AXOpen"] {
    if actions.iter().any(|x| x == a) && e.perform(a) {
      return Ok(How::Ax);
    }
  }
  let at = centre(e).ok_or("gone: the control is not on the screen")?;
  click_at(pid, at, false, 1, window);
  Ok(How::Event)
}

/// Puts text into a field: as its value when the field lets that be set.
pub fn set(e: &El, text: &str) -> Result<How, String> {
  if e.settable("AXValue") && e.set_text("AXValue", text) {
    return Ok(How::Ax);
  }
  Err("refused: this control's value cannot be set; focus it and type".into())
}

pub fn focus(pid: i32, e: &El, window: Option<u32>) -> Result<How, String> {
  if e.settable("AXFocused") && e.set_flag("AXFocused", true) {
    return Ok(How::Ax);
  }
  let at = centre(e).ok_or("gone: the control is not on the screen")?;
  click_at(pid, at, false, 1, window);
  Ok(How::Event)
}

/// Types into the field that has the keyboard (after focusing `target`, when one is named): inserted where the caret
/// is through Accessibility, else as key events that carry the characters.
pub fn type_text(pid: i32, app: &El, target: Option<&El>, window: Option<u32>, text: &str) -> Result<How, String> {
  if let Some(t) = target {
    focus(pid, t, window)?;
    std::thread::sleep(Duration::from_millis(60));
  }
  let field = target.cloned().or_else(|| app.element("AXFocusedUIElement"));
  if let Some(f) = &field {
    if super::tree::secure(&f.role(), &f.subrole()) {
      return Err("refused: a password field is the person's to fill".into());
    }
    if f.settable("AXSelectedText") && f.set_text("AXSelectedText", text) {
      return Ok(How::Ax);
    }
  }
  if text.contains('\n') || text.contains('\r') {
    return Err("refused: this field takes text only as key presses, and a line break there is the Return key; type it line by line and use computer_key for Return".into());
  }
  // Keys go to whatever has the keyboard, not to the field named: never into a password field.
  if app.element("AXFocusedUIElement").is_some_and(|f| super::tree::secure(&f.role(), &f.subrole())) {
    return Err("refused: a password field is the person's to fill".into());
  }
  // A Tab among the keys may carry the keyboard into a password field: what follows it is not typed there.
  for (i, piece) in pieces(text).into_iter().enumerate() {
    if i > 0 {
      std::thread::sleep(Duration::from_millis(80));
      if app.element("AXFocusedUIElement").is_some_and(|f| super::tree::secure(&f.role(), &f.subrole())) {
        return Err("refused: a password field is the person's to fill".into());
      }
    }
    text_events(pid, piece);
  }
  Ok(How::Event)
}

/// A text typed as keys, cut after every key that may move the keyboard to another field (Tab, Return): where it is
/// then is looked at before the next piece.
pub fn pieces(text: &str) -> Vec<&str> {
  text.split_inclusive(['\t', '\n', '\r']).collect()
}

/// What `secret.type` types from the vault (`ComputerSecretField`).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Secret {
  Password,
  Username,
  Totp,
}

impl Secret {
  pub fn parse(s: &str) -> Option<Secret> {
    match s {
      "password" => Some(Secret::Password),
      "username" => Some(Secret::Username),
      "totp" => Some(Secret::Totp),
      _ => None,
    }
  }
}

/// May a secret of this kind go into `field` (the control named, else the one with the keyboard)? A password only
/// into a password field: it never goes where it can be read back. A user name or a one-time code only into a plain
/// text field. None of the refusals says what was to be typed.
pub fn secret_field<N: Node>(what: Secret, field: Option<&N>) -> Result<(), String> {
  let Some(f) = field else { return Err("refused: no field has the keyboard; name the field (ref)".into()) };
  let (role, subrole) = (f.role(), f.subrole());
  let is = tree::kind(&role, &subrole).unwrap_or("no field");
  match (what, tree::secure(&role, &subrole)) {
    (Secret::Password, true) => Ok(()),
    (Secret::Password, false) => Err(format!("refused: a password goes only into a password field, and this is {is}: it could be read back there")),
    (_, true) => Err("refused: this is a password field: only the password goes there".into()),
    (_, false) if matches!(is, "text field" | "combo box") => Ok(()),
    (_, false) => Err(format!("refused: a user name or a one-time code goes into a text field, and this is {is}")),
  }
}

/// Did a field change between two looks at it? When it cannot be looked at, the app's own yes is taken.
fn moved(before: &Option<String>, after: &Option<String>) -> bool {
  after.is_none() || before != after
}

/// Did setting a field's whole value take? `want`: what a look at it would say now.
fn taken(before: &Option<String>, after: &Option<String>, want: &str) -> bool {
  after.as_deref() == Some(want) || moved(before, after)
}

/// Types a secret from the vault into a field (after focusing `target`, when one is named), after `secret_field`
/// said it may go there. Three ways, in this order, each tried only when the one before did not take: the field's
/// whole value, text inserted where the caret is, key events that carry the characters, posted to the app. A
/// password field is never read: only how many characters it holds says whether a way took. Nothing here writes
/// `text` anywhere but into the field, and no refusal repeats it.
pub fn type_secret(pid: i32, app: &El, target: Option<&El>, window: Option<u32>, text: &str, what: Secret) -> Result<How, String> {
  if let Some(t) = target {
    secret_field(what, Some(t))?;
    focus(pid, t, window)?;
    std::thread::sleep(Duration::from_millis(60));
  }
  let field = target.cloned().or_else(|| app.element("AXFocusedUIElement"));
  secret_field(what, field.as_ref())?;
  let Some(f) = field else { return Err("refused: no field has the keyboard; name the field (ref)".into()) };
  let secure = what == Secret::Password;
  let look = |f: &El| if secure { f.number("AXNumberOfCharacters").map(|n| (n as u64).to_string()) } else { f.text("AXValue") };
  let want = if secure { text.encode_utf16().count().to_string() } else { text.to_string() };
  let before = look(&f);
  if f.settable("AXValue") && f.set_text("AXValue", text) && taken(&before, &look(&f), &want) {
    return Ok(How::Ax);
  }
  let before = look(&f);
  if f.settable("AXSelectedText") && f.set_text("AXSelectedText", text) && moved(&before, &look(&f)) {
    return Ok(How::Ax);
  }
  if !stays(text) {
    return Err(MOVES.into());
  }
  // Keys go to whatever has the keyboard, not to the field named: a click posted to an app behind others may not
  // have moved it. It has to be a field this kind of secret may go into, or nothing is typed.
  let has = app.element("AXFocusedUIElement");
  if target.is_some() && (has.is_none() || secret_field(what, has.as_ref()).is_err()) {
    return Err(UNFOCUSED.into());
  }
  let before = look(&f);
  text_events(pid, text);
  std::thread::sleep(Duration::from_millis(150));
  // Where the field says how much it holds and that did not change, the keys went nowhere: an app behind others may
  // not take them. Said, so the agent does not go on as if it had signed in.
  if before.is_some() && look(&f) == before {
    return Err(UNTAKEN.into());
  }
  Ok(How::Event)
}

/// The field named did not get the keyboard, so keys would land in another control.
pub const UNFOCUSED: &str = "refused: the field did not take the keyboard while the app is behind others, so nothing was typed";

/// The field took the secret no way an app behind others offers.
pub const UNTAKEN: &str = "refused: the field did not take the text while the app is behind others";

/// Why a secret with a Tab or a Return in it is not typed as keys.
pub const MOVES: &str = "refused: this field takes text only as key presses, and the secret has a Tab or a line break in it: typed as keys, the rest would go into another field";

/// Typed as keys, does all of a secret stay in the field it began in? Not with a Tab, a Return or another control
/// key in it: what follows would land in the next field, where it may be read.
pub fn stays(text: &str) -> bool {
  !text.chars().any(char::is_control)
}

fn title(e: &El) -> String {
  super::tree::clean(&e.text("AXTitle").unwrap_or_default())
}

/// Names match as people write them: case and a trailing "…" or "..." do not matter.
fn same_title(a: &str, b: &str) -> bool {
  let norm = |s: &str| s.trim().trim_end_matches('…').trim_end_matches("...").trim().to_lowercase();
  norm(a) == norm(b)
}

/// A menu's items: a bar item or a submenu item holds one AXMenu, whose children they are.
fn items(of: &El) -> Vec<El> {
  of.children().into_iter().flat_map(|c| if c.role() == "AXMenu" { c.children() } else { vec![c] }).collect()
}

/// Chooses a menu item by its titles from the menu bar down, without opening the menus on screen.
pub fn menu(app: &El, path: &[String]) -> Result<How, String> {
  let bar = app.element("AXMenuBar").ok_or("no-window: the app shows no menu bar")?;
  let mut at: Vec<El> = bar.children();
  let mut found: Option<El> = None;
  for (i, want) in path.iter().enumerate() {
    let next = at.iter().find(|e| same_title(&title(e), want)).cloned().ok_or_else(|| {
      let have: Vec<String> = at.iter().map(title).filter(|t| !t.is_empty()).take(30).collect();
      format!("gone: no menu item \"{want}\" (there: {})", have.join(", "))
    })?;
    if i + 1 < path.len() {
      at = items(&next);
    }
    found = Some(next);
  }
  let item = found.ok_or("refused: an empty menu path")?;
  // A menu itself is never pressed: that opens it on the person's screen, over what they are doing.
  if path.len() < 2 || item.role() == "AXMenuBarItem" || !items(&item).is_empty() {
    return Err(format!("refused: \"{}\" is a menu, not an item of one; name the item", path.join(" > ")));
  }
  if item.flag("AXEnabled") == Some(false) {
    return Err(off(&path.join(" > ")));
  }
  if item.perform("AXPress") {
    Ok(How::Ax)
  } else {
    Err(format!("refused: \"{}\" did not take the choice", path.join(" > ")))
  }
}

/// A menu item that is switched off. An app behind others switches off the commands that act on its front window
/// (Save, Close, Export, Print): pressing one does nothing, and says nothing.
fn off(item: &str) -> String {
  format!("refused: \"{item}\" is switched off now. An app that is not in front switches off the commands that need its window in front (save, close, export, print): if this is one, it needs the whole screen")
}

fn walk_menu(e: &El, path: &mut Vec<String>, out: &mut Vec<(MenuKey, El)>, depth: u8) {
  if depth > 5 || out.len() > 2_000 {
    return;
  }
  for item in items(e) {
    let t = title(&item);
    if t.is_empty() {
      continue;
    }
    path.push(t);
    let kids = item.children();
    if kids.is_empty() {
      let key = MenuKey {
        path: path.clone(),
        ch: item.text("AXMenuItemCmdChar").filter(|c| !c.is_empty()),
        vk: item.number("AXMenuItemCmdVirtualKey").map(|n| n as u16).filter(|n| *n != 0),
        mods: item.number("AXMenuItemCmdModifiers").map(|n| n as u32).unwrap_or(0),
      };
      out.push((key, item));
    } else {
      walk_menu(&item, path, out, depth + 1);
    }
    path.pop();
  }
}

/// Every item of the app's menus with its shortcut (the Apple menu aside: it is the system's), and the item itself.
pub fn menu_items(app: &El) -> Vec<(MenuKey, El)> {
  let Some(bar) = app.element("AXMenuBar") else { return vec![] };
  let mut out = vec![];
  for top in bar.children().into_iter().skip(1) {
    let t = title(&top);
    if t.is_empty() {
      continue;
    }
    let mut path = vec![t];
    walk_menu(&top, &mut path, &mut out, 0);
  }
  out
}

pub fn menus(app: &El) -> Vec<MenuKey> {
  menu_items(app).into_iter().map(|(k, _)| k).collect()
}

/// A shortcut done as what it stands for: an app behind others does not take ⌘ shortcuts from posted keys, but its
/// menu item can be chosen. False when no item has this shortcut, or it did not take the choice; refused when the item
/// is switched off.
pub fn shortcut(app: &El, combo: &Combo) -> Result<bool, String> {
  if !combo.mods.iter().any(|m| matches!(m, crate::pio::control::Mod::Cmd | crate::pio::control::Mod::Win | crate::pio::control::Mod::Ctrl)) {
    return Ok(false);
  }
  let Some((key, item)) = menu_items(app).into_iter().find(|(k, _)| keys::stands_for(k, combo)) else { return Ok(false) };
  if item.flag("AXEnabled") == Some(false) {
    return Err(off(&key.path.join(" > ")));
  }
  Ok(item.perform("AXPress"))
}

/// The control at a screen point that can be pressed through the app: the element there, or one just above it.
pub fn pressable_at(app: &El, at: (f64, f64)) -> Option<El> {
  let mut cur = app.at(at.0, at.1);
  for _ in 0..3 {
    let e = cur?;
    if e.actions().iter().any(|a| a == "AXPress") {
      return Some(e);
    }
    cur = e.parent();
  }
  None
}

/// Is `id` the window an element (the focused window, a sheet on it, the focused control) belongs to? A sheet has a
/// window number of its own: it counts through the window it hangs from.
fn within(e: &El, id: u32) -> bool {
  let mut cur = Some(e.clone());
  for _ in 0..40 {
    let Some(c) = cur else { return false };
    if c.role() == "AXWindow" {
      return c.window_id() == Some(id);
    }
    cur = c.parent();
  }
  false
}

/// Makes `window` the one the app's keys and menus act on, without bringing the app forward. Keys and menu items go
/// to an app's main window: an agent's must not land in another document the person has open there.
pub fn front(app: &El, window: &El, id: u32) -> Result<(), String> {
  let has = |a: &El| ["AXFocusedWindow", "AXMainWindow"].iter().any(|attr| a.element(attr).is_some_and(|w| within(&w, id)));
  if has(app) {
    return Ok(());
  }
  window.set_flag("AXMain", true);
  window.perform("AXRaise");
  for _ in 0..10 {
    std::thread::sleep(Duration::from_millis(40));
    if has(app) {
      return Ok(());
    }
  }
  Err("refused: another window of the app has the keyboard, and this one did not take it in the background".into())
}

/// Does the app's keyboard focus sit in `window`?
pub fn focus_in(app: &El, id: u32) -> bool {
  app.element("AXFocusedUIElement").is_some_and(|f| within(&f, id))
}

/// Where the keyboard is: the focused control, and whether it sits in an open or save panel.
pub struct Focus {
  pub role: String,
  pub search: bool,
  pub panel: bool,
  pub text: bool,
}

pub fn focus_of(app: &El) -> Focus {
  let Some(f) = app.element("AXFocusedUIElement") else { return Focus { role: String::new(), search: false, panel: false, text: false } };
  let (role, subrole) = (f.role(), f.subrole());
  let search = role == "AXSearchField" || subrole == "AXSearchField";
  let text = matches!(role.as_str(), "AXTextField" | "AXTextArea" | "AXComboBox" | "AXSearchField");
  Focus { role, search, panel: in_file_panel(&f), text }
}

/// Is the element inside the system's open or save panel (a sheet or a window of its own)?
pub fn in_file_panel(e: &El) -> bool {
  let mut at = Some(e.clone());
  for _ in 0..40 {
    let Some(cur) = at else { return false };
    let id = cur.text("AXIdentifier").unwrap_or_default();
    if id.contains("open-panel") || id.contains("save-panel") {
      return true;
    }
    at = cur.parent();
  }
  false
}

/// A key with no modifiers that has a character of its own is typed text, not a shortcut.
pub fn plain_char(c: &Combo) -> Option<char> {
  match c.key {
    KeyName::Char(ch) if c.mods.is_empty() => Some(ch),
    _ => None,
  }
}

#[cfg(test)]
mod tests {
  use super::super::guard::{self, Open};
  use super::super::tree::tests::Fake;
  use super::*;

  fn plain() -> Fake {
    Fake::new("AXTextField").title("User name")
  }

  fn password() -> Fake {
    Fake::new("AXTextField").sub("AXSecureTextField").title("Password")
  }

  #[test]
  fn reads_what_kind_of_secret_is_asked_for() {
    assert_eq!(Secret::parse("password"), Some(Secret::Password));
    assert_eq!(Secret::parse("username"), Some(Secret::Username));
    assert_eq!(Secret::parse("totp"), Some(Secret::Totp));
    assert_eq!(Secret::parse("Password"), None);
    assert_eq!(Secret::parse(""), None);
  }

  #[test]
  fn a_password_goes_only_into_a_password_field() {
    assert_eq!(secret_field(Secret::Password, Some(&password())), Ok(()));
    assert_eq!(secret_field(Secret::Password, Some(&Fake::new("AXSecureTextField"))), Ok(()));
    // Anywhere else it could be read back: a plain field, a search field, a text area, a button, nothing at all.
    let no = secret_field(Secret::Password, Some(&plain())).unwrap_err();
    assert_eq!(no, "refused: a password goes only into a password field, and this is text field: it could be read back there");
    for other in [Fake::new("AXTextField").sub("AXSearchField"), Fake::new("AXTextArea"), Fake::new("AXComboBox"), Fake::new("AXButton"), Fake::new("AXGroup"), Fake::new("AXWebArea")] {
      assert!(secret_field(Secret::Password, Some(&other)).unwrap_err().starts_with("refused: a password goes only into a password field"), "{}", other.role);
    }
    assert_eq!(secret_field::<Fake>(Secret::Password, None), Err("refused: no field has the keyboard; name the field (ref)".into()));
  }

  #[test]
  fn a_user_name_and_a_code_go_only_into_a_plain_text_field() {
    for what in [Secret::Username, Secret::Totp] {
      assert_eq!(secret_field(what, Some(&plain())), Ok(()));
      assert_eq!(secret_field(what, Some(&Fake::new("AXComboBox"))), Ok(()));
      assert_eq!(secret_field(what, Some(&password())), Err("refused: this is a password field: only the password goes there".into()));
      assert_eq!(secret_field(what, Some(&Fake::new("AXSecureTextField"))), Err("refused: this is a password field: only the password goes there".into()));
      // Not a search field (it would send it), a text area, or what is no field.
      for other in [Fake::new("AXTextField").sub("AXSearchField"), Fake::new("AXTextArea"), Fake::new("AXButton"), Fake::new("AXGroup")] {
        assert!(secret_field(what, Some(&other)).unwrap_err().starts_with("refused: a user name or a one-time code goes into a text field"), "{}", other.role);
      }
      assert!(secret_field::<Fake>(what, None).is_err());
    }
  }

  #[test]
  fn a_secret_is_never_typed_into_an_app_of_the_five_kinds_or_a_closed_one() {
    const OWN: &str = "ai.piomio.app";
    let app = |id: &str, open: &Open| guard::check_plain(id, "It", OWN, open, "secrets are not typed into");
    assert_eq!(app("com.tinyspeck.slackmacgap", &Open::default()), Ok(()));
    // Opened or not: a terminal would show it as plain typing; a browser has the agents' own way.
    for (id, kind) in [("com.apple.Terminal", "terminals"), ("com.apple.Safari", "browsers"), ("com.microsoft.VSCode", "editors"), ("com.apple.systempreferences", "settings"), ("com.openai.chat", "assistants")] {
      assert!(app(id, &Open::default()).is_err(), "{id}");
      assert_eq!(app(id, &Open::all()), Err(format!("refused: secrets are not typed into It ({kind})")));
    }
    for id in [OWN, "com.apple.Passwords", "com.apple.SecurityAgent", ""] {
      assert!(app(id, &Open::all()).unwrap_err().starts_with("closed: "), "{id}");
    }
  }

  #[test]
  fn a_secret_typed_as_keys_has_no_key_that_leaves_the_field() {
    assert!(stays("hunter2 with spaces & ünïcode"));
    for moving in ["ann\thunter2", "hunter2\n", "a\rb", "a\u{1b}b"] {
      assert!(!stays(moving));
    }
    // The refusal says nothing of the secret.
    assert!(!MOVES.contains("hunter2"));
  }

  #[test]
  fn text_typed_as_keys_is_cut_where_the_keyboard_may_move() {
    assert_eq!(pieces("ann@example.com"), vec!["ann@example.com"]);
    assert_eq!(pieces("ann\thunter2"), vec!["ann\t", "hunter2"]);
    assert_eq!(pieces("a\tb\nc\r\nd"), vec!["a\t", "b\n", "c\r", "\n", "d"]);
    assert_eq!(pieces("ann\t"), vec!["ann\t"]);
    assert_eq!(pieces(""), Vec::<&str>::new());
  }

  #[test]
  fn a_way_of_typing_took_when_the_field_says_so_or_cannot_say() {
    let s = |v: &str| Some(v.to_string());
    // The whole value: the field holds what was wanted (even when it did before), or it changed at all.
    assert!(taken(&s("0"), &s("8"), "8"));
    assert!(taken(&s("8"), &s("8"), "8"));
    assert!(taken(&s("3"), &s("9"), "8"));
    // Nothing changed and it is not what was wanted: the next way is tried.
    assert!(!taken(&s("0"), &s("0"), "8"));
    assert!(!taken(&s("old"), &s("old"), "ann@example.com"));
    // A field that does not say what it holds: the app's own yes is taken, so nothing is typed twice.
    assert!(taken(&s("0"), &None, "8"));
    assert!(taken(&None, &None, "8"));
    // Inserted at the caret: only a change says it took.
    assert!(moved(&s("0"), &s("8")));
    assert!(!moved(&s("5"), &s("5")));
    assert!(moved(&None, &s("5")));
    assert!(moved(&s("5"), &None));
  }
}
