//! Acting in an app that is not in front. First what Accessibility offers (press a control, set a field, choose a menu
//! item): no pointer moves and no key goes through the person's keyboard. Where a control offers none, a mouse or key
//! event is posted to the app's own process, at the place in its window. The person's pointer and frontmost app stay
//! as they are. Every posted event carries a mark, so the app can tell its own input from the person's (person.rs).

#![cfg(target_os = "macos")]

use std::ffi::c_void;
use std::time::Duration;

use super::ax::El;
use super::keys::{self, MenuKey};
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
  let units: Vec<u16> = text.encode_utf16().collect();
  for chunk in units.chunks(16) {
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
  text_events(pid, text);
  Ok(How::Event)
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
  if item.flag("AXEnabled") == Some(false) {
    return Err(format!("refused: \"{}\" is switched off now", path.join(" > ")));
  }
  if item.perform("AXPress") {
    Ok(How::Ax)
  } else {
    Err(format!("refused: \"{}\" did not take the choice", path.join(" > ")))
  }
}

fn walk_menu(e: &El, path: &mut Vec<String>, out: &mut Vec<MenuKey>, depth: u8) {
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
      out.push(MenuKey {
        path: path.clone(),
        ch: item.text("AXMenuItemCmdChar").filter(|c| !c.is_empty()),
        vk: item.number("AXMenuItemCmdVirtualKey").map(|n| n as u16).filter(|n| *n != 0),
        mods: item.number("AXMenuItemCmdModifiers").map(|n| n as u32).unwrap_or(0),
      });
    } else {
      walk_menu(&item, path, out, depth + 1);
    }
    path.pop();
  }
}

/// Every item of the app's menus with its shortcut (the Apple menu aside: it is the system's).
pub fn menus(app: &El) -> Vec<MenuKey> {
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
