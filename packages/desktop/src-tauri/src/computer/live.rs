//! The socket's methods on a Mac: each call checked (the app's lists, the permissions, the lock, the person at the
//! keyboard) and then done.

use std::collections::HashMap;
use std::ffi::c_void;
use std::os::unix::fs::PermissionsExt;
use std::os::unix::net::UnixListener;
use std::sync::atomic::{AtomicU64, Ordering::SeqCst};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use serde_json::{json, Value};
use tauri::{AppHandle, Manager};

use super::act::{self, How};
use super::apps::{self, Running};
use super::ax::{self, El};
use super::person::{Activity, Queue, Tracker};
use super::picture::{self, Frames, Geometry};
use super::rpc::{self, Backend};
use super::teach::{self, Teaching};
use super::tree::{self, Bounds, Node, Opts};
use super::{cursor, guard, keys, watch};
use crate::pio::control;
use crate::pio::Rect;

impl Node for El {
  fn role(&self) -> String {
    El::role(self)
  }
  fn subrole(&self) -> String {
    El::subrole(self)
  }
  fn text(&self, name: &str) -> Option<String> {
    El::text(self, name)
  }
  fn flag(&self, name: &str) -> Option<bool> {
    El::flag(self, name)
  }
  fn bounds(&self) -> Option<Bounds> {
    self.frame().map(|(x, y, width, height)| Bounds { x, y, width, height })
  }
  fn children(&self) -> Vec<Self> {
    El::children(self)
  }
  fn element(&self, name: &str) -> Option<Self> {
    El::element(self, name)
  }
}

/// How many looks at an app's windows keep their refs: a narrowed look (only the texts) must not make the refs of
/// the whole one before it stale.
const KEPT_TREES: usize = 8;

/// The controls of one `tree` of an app: refs `e<first>`… in order.
struct Generation {
  first: u64,
  nodes: Vec<El>,
  window: u32,
}

/// Where the agent last acted in an app (screen points), for its cursor in the live view.
struct Spot {
  at: (f64, f64),
  when: Instant,
}

/// This Mac's computer-use state.
pub struct Computer {
  /// This app's bundle id: closed to agents.
  pub(super) own: String,
  next_ref: AtomicU64,
  /// Each app's last few trees, oldest first.
  trees: Mutex<HashMap<String, Vec<Generation>>>,
  /// Where each app's last picture is on the screen ("" is the screen's own).
  pictures: Mutex<HashMap<String, Geometry>>,
  frames: Frames,
  spots: Mutex<HashMap<String, Spot>>,
  pub(super) tracker: Mutex<Tracker>,
  pub(super) activity: Queue,
  /// The demonstration the person gives, and what they do in the agents' apps.
  pub(super) teach: Teaching,
  /// Where the window to draw a frame in is, while it is up.
  pub(super) overlay: Mutex<Option<Rect>>,
}

#[link(name = "CoreGraphics", kind = "framework")]
extern "C" {
  fn CGSessionCopyCurrentDictionary() -> *const c_void;
}

#[link(name = "CoreFoundation", kind = "framework")]
extern "C" {
  fn CFDictionaryGetValue(dict: *const c_void, key: *const c_void) -> *const c_void;
  fn CFBooleanGetValue(b: *const c_void) -> u8;
  fn CFRelease(cf: *const c_void);
}

/// Is the screen locked (or no one logged in at it)?
pub(super) fn locked() -> bool {
  unsafe {
    let d = CGSessionCopyCurrentDictionary();
    if d.is_null() {
      return true;
    }
    let key = objc2_core_foundation::CFString::from_str("CGSSessionScreenIsLocked");
    let v = CFDictionaryGetValue(d, (&*key as *const objc2_core_foundation::CFString).cast());
    let yes = !v.is_null() && CFBooleanGetValue(v) != 0;
    CFRelease(d);
    yes
  }
}

fn key(app: &str) -> String {
  app.to_lowercase()
}

fn str_of<'a>(p: &'a Value, name: &str) -> Option<&'a str> {
  p.get(name).and_then(Value::as_str).filter(|s| !s.is_empty())
}

fn num(p: &Value, name: &str) -> Option<f64> {
  p.get(name).and_then(Value::as_f64).filter(|n| n.is_finite())
}

fn need_ax() -> Result<(), String> {
  if ax::trusted() {
    Ok(())
  } else {
    Err("permission:accessibility: Accessibility is off for Piomio".into())
  }
}

struct Live {
  app: AppHandle,
}

impl Live {
  fn state(&self) -> tauri::State<'_, Computer> {
    self.app.state::<Computer>()
  }

  /// The running app a call names, allowed for what the call does.
  fn target(&self, p: &Value, change: bool) -> Result<(Running, El), String> {
    let id = str_of(p, "app").ok_or("refused: the call names no app")?;
    let st = self.state();
    guard::check(id, &apps::name_of(id), &st.own, change)?;
    if locked() {
      return Err("locked: the Mac is locked".into());
    }
    need_ax()?;
    let r = apps::find(id).ok_or_else(|| format!("not-running: {} is not running", apps::name_of(id)))?;
    let el = El::app(r.pid).ok_or_else(|| format!("not-running: {} does not answer", r.name))?;
    Ok((r, el))
  }

  fn window(&self, el: &El, r: &Running, p: &Value) -> Result<(apps::Window, El), String> {
    let id = num(p, "window").map(|n| n as u32);
    apps::window(el, id).ok_or_else(|| format!("no-window: {} shows no window", r.name))
  }

  fn tree(&self, p: &Value) -> Result<Value, String> {
    let (r, el) = self.target(p, false)?;
    let (w, win) = self.window(&el, &r, p)?;
    let st = self.state();
    let o = Opts { max: num(p, "max").map(|n| n as usize).unwrap_or(0), role: str_of(p, "role").map(str::to_string), name: str_of(p, "name").map(str::to_string) };
    // Refs go on from the last tree's: an old one is known to be old.
    let first = st.next_ref.load(SeqCst);
    let flat = tree::flatten(&win, &o, first);
    st.next_ref.store(first + flat.elements.len() as u64 + 1, SeqCst);
    let (x, y, width, height) = win.frame().unwrap_or((0.0, 0.0, 0.0, 0.0));
    let menus = p.get("menus").and_then(Value::as_bool).unwrap_or(false).then(|| act::menus(&el).into_iter().map(|m| m.path).collect::<Vec<_>>());
    let out = json!({
      "app": r.id,
      "window": { "id": w.id, "title": w.title, "minimized": w.minimized, "bounds": Bounds { x, y, width, height } },
      "gen": first,
      "defaultButton": flat.default_button,
      "elements": flat.elements,
      "menus": menus,
      "truncated": flat.truncated,
    });
    let mut trees = st.trees.lock().unwrap();
    let kept = trees.entry(key(&r.id)).or_default();
    kept.push(Generation { first, nodes: flat.nodes, window: w.id });
    if kept.len() > KEPT_TREES {
      kept.remove(0);
    }
    drop(trees);
    Ok(strip_nulls(out))
  }

  /// The control a ref names in the app's last tree.
  fn resolve(&self, app: &str, r: &str) -> Result<(El, u32), String> {
    let n: u64 = r.strip_prefix('e').and_then(|n| n.parse().ok()).ok_or_else(|| format!("gone: no control {r}"))?;
    let st = self.state();
    let trees = st.trees.lock().unwrap();
    let kept = trees.get(&key(app)).filter(|k| !k.is_empty()).ok_or("stale: take a tree of the window first")?;
    if n < kept[0].first {
      return Err(format!("stale: {r} is from an older look at the window"));
    }
    let g = kept.iter().rev().find(|g| n >= g.first).ok_or_else(|| format!("gone: no control {r}"))?;
    let el = g.nodes.get((n - g.first) as usize).ok_or_else(|| format!("gone: no control {r}"))?;
    // A control that left its window answers nothing.
    if el.role().is_empty() {
      return Err(format!("gone: {r} is no longer in the window"));
    }
    Ok((el.clone(), g.window))
  }

  fn window_of_last_tree(&self, app: &str) -> Option<u32> {
    self.state().trees.lock().unwrap().get(&key(app)).and_then(|k| k.last()).map(|g| g.window)
  }

  /// A point of the app's last picture, on the screen.
  fn point(&self, app: &str, p: &Value, x: &str, y: &str) -> Result<Option<(f64, f64)>, String> {
    let (Some(px), Some(py)) = (num(p, x), num(p, y)) else { return Ok(None) };
    let st = self.state();
    let g = st.pictures.lock().unwrap().get(&key(app)).copied().ok_or("refused: a point is a place in the window's last picture; take one first")?;
    Ok(Some(g.to_screen(px, py)))
  }

  fn text(&self, p: &Value) -> Result<Value, String> {
    let (r, _) = self.target(p, false)?;
    let t = crate::pio::ax::read(r.pid as u32, r.name.clone()).map_err(|e| format!("no-window: {e}"))?;
    serde_json::to_value(t).map_err(|e| e.to_string())
  }

  fn shoot(&self, p: &Value, frame: bool) -> Result<(apps::Window, Vec<u8>, Bounds, String), String> {
    let (r, el) = self.target(p, false)?;
    let (w, win) = self.window(&el, &r, p)?;
    if w.minimized {
      return Err(format!("no-window: {}'s window is minimized", r.name));
    }
    let (x, y, width, height) = win.frame().ok_or_else(|| format!("no-window: {} shows no window", r.name))?;
    let bytes = picture::shoot_window(w.id)?;
    let _ = frame;
    Ok((w, bytes, Bounds { x, y, width, height }, r.id))
  }

  fn capture(&self, p: &Value) -> Result<Value, String> {
    let max = num(p, "maxSide").map(|n| n as u32).unwrap_or(picture::MAX_SIDE);
    if p.get("screen").and_then(Value::as_bool).unwrap_or(false) {
      if locked() {
        return Err("locked: the Mac is locked".into());
      }
      let c = crate::pio::screen::capture("screen", Some(max)).map_err(|e| if e.contains("Screen Recording") { format!("permission:screen: {e}") } else { format!("refused: {e}") })?;
      let g = Geometry { origin: picture::Origin { x: c.origin.x, y: c.origin.y }, scale: c.scale };
      self.state().pictures.lock().unwrap().insert(String::new(), g);
      return serde_json::to_value(c).map_err(|e| e.to_string());
    }
    let (_, bytes, area, id) = self.shoot(p, false)?;
    let pic = picture::picture(&bytes, area, max, false)?;
    self.state().pictures.lock().unwrap().insert(key(&id), pic.geometry());
    serde_json::to_value(pic).map_err(|e| e.to_string())
  }

  fn frame(&self, p: &Value) -> Result<Value, String> {
    let since = num(p, "since").map(|n| n as u64).unwrap_or(0);
    let max = num(p, "maxSide").map(|n| n as u32).unwrap_or(picture::FRAME_SIDE);
    let end = Instant::now() + Duration::from_secs(1);
    loop {
      let (w, bytes, area, id) = self.shoot(p, true)?;
      let st = self.state();
      let seq = st.frames.number(w.id, picture::hash(&bytes));
      let cursor = st.spots.lock().unwrap().get(&key(&id)).filter(|s| s.when.elapsed() < Duration::from_secs(4)).map(|s| s.at);
      if seq > since {
        let pic = picture::picture(&bytes, area, max, true)?;
        let g = pic.geometry();
        st.pictures.lock().unwrap().insert(key(&id), g);
        let cursor = cursor.map(|c| g.to_pixel(c.0, c.1)).map(|(x, y)| json!({ "x": x.round(), "y": y.round() }));
        return Ok(strip_nulls(json!({ "seq": seq, "picture": pic, "title": w.title, "cursor": cursor })));
      }
      if Instant::now() >= end {
        return Ok(json!({ "seq": seq, "title": w.title }));
      }
      std::thread::sleep(Duration::from_millis(250));
    }
  }

  /// The control under a point of the app's last picture: the nearest thing there that is a control.
  fn at(&self, p: &Value) -> Result<Value, String> {
    let (r, el) = self.target(p, false)?;
    let at = self.point(&r.id, p, "x", "y")?.ok_or("refused: at takes x and y")?;
    Ok(control_at(&el, at).map(|e| serde_json::to_value(e).unwrap_or(Value::Null)).unwrap_or(Value::Null))
  }

  fn act(&self, p: &Value) -> Result<Value, String> {
    let (r, el) = self.target(p, true)?;
    let st = self.state();
    if st.tracker.lock().unwrap().busy(&r.id, Instant::now()) {
      return Err(format!("person: the person is using {} now", r.name));
    }
    ensure_tap(&self.app);
    let kind = str_of(p, "kind").ok_or("refused: act takes a kind")?;
    let target = match str_of(p, "ref") {
      Some(rf) => Some(self.resolve(&r.id, rf)?),
      None => None,
    };
    let window = target.as_ref().map(|t| t.1).or_else(|| self.window_of_last_tree(&r.id)).or_else(|| apps::window(&el, None).map(|w| w.0.id));
    let point = self.point(&r.id, p, "x", "y")?;
    // Keys, menus and typing with no field named go to the app's main window: it has to be this session's.
    let to_front = || -> Result<(), String> {
      let Some(id) = window else { return Ok(()) };
      let (_, win) = apps::window(&el, Some(id)).ok_or_else(|| format!("no-window: that window of {} is gone", r.name))?;
      act::front(&el, &win, id)
    };
    let mut spot = target.as_ref().and_then(|t| t.0.frame()).map(|(x, y, w, h)| (x + w / 2.0, y + h / 2.0)).or(point);
    let how = match kind {
      "press" => act::press(r.pid, &target.as_ref().ok_or("refused: press takes a ref")?.0, window)?,
      "set" => act::set(&target.as_ref().ok_or("refused: set takes a ref")?.0, str_of(p, "text").unwrap_or(""))?,
      "focus" => act::focus(r.pid, &target.as_ref().ok_or("refused: focus takes a ref")?.0, window)?,
      "menu" => {
        let path: Vec<String> = p.get("path").and_then(Value::as_array).map(|a| a.iter().filter_map(|v| v.as_str().map(str::to_string)).collect()).unwrap_or_default();
        spot = None;
        to_front()?;
        act::menu(&el, &path)?
      }
      "click" => {
        let count = num(p, "count").map(|n| n as u8).unwrap_or(1);
        let right = str_of(p, "button") == Some("right");
        match (&target, point) {
          // A plain click on a control is its press: no event, no pointer.
          (Some(t), _) if count <= 1 && !right => act::press(r.pid, &t.0, window)?,
          (Some(t), _) => {
            let at = t.0.frame().map(|(x, y, w, h)| (x + w / 2.0, y + h / 2.0)).ok_or("gone: the control is not on the screen")?;
            act::click_at(r.pid, at, right, count, window);
            How::Event
          }
          (None, Some(at)) => {
            // The control there is pressed through the app when it lets itself be: an app behind others often does
            // not take a click that is only posted to it.
            let pressed = !right && count <= 1 && act::pressable_at(&el, at).is_some_and(|e| e.perform("AXPress"));
            if pressed {
              How::Ax
            } else {
              act::click_at(r.pid, at, right, count, window);
              How::Event
            }
          }
          (None, None) => return Err("refused: click takes a ref or x and y".into()),
        }
      }
      "type" => {
        if target.is_none() {
          to_front()?;
          if window.is_some_and(|id| !act::focus_in(&el, id)) {
            return Err("refused: no field of this window has the keyboard; name the field (ref)".into());
          }
        }
        act::type_text(r.pid, &el, target.as_ref().map(|t| &t.0), window, p.get("text").and_then(Value::as_str).unwrap_or(""))?
      }
      "key" => {
        let combo = control::parse_keys(str_of(p, "keys").ok_or("refused: key takes keys")?).map_err(|e| format!("refused: {e}"))?;
        to_front()?;
        if let Some(c) = act::plain_char(&combo) {
          act::type_text(r.pid, &el, None, window, &c.to_string())?
        } else if act::shortcut(&el, &combo)? {
          How::Ax
        } else if act::key(r.pid, &combo) {
          How::Event
        } else {
          return Err("refused: there is no such key on this keyboard".into());
        }
      }
      "scroll" => {
        let at = spot.or_else(|| apps::window(&el, window).and_then(|w| w.1.frame()).map(|(x, y, w, h)| (x + w / 2.0, y + h / 2.0))).ok_or("no-window: nothing to scroll")?;
        act::scroll(r.pid, at, num(p, "dx").unwrap_or(0.0) as i32, num(p, "dy").unwrap_or(0.0) as i32);
        How::Event
      }
      "drag" => {
        let from = point.ok_or("refused: drag takes x, y, toX and toY")?;
        let to = self.point(&r.id, p, "toX", "toY")?.ok_or("refused: drag takes x, y, toX and toY")?;
        act::drag(r.pid, from, to, window);
        spot = Some(to);
        How::Event
      }
      other => return Err(format!("refused: no kind {other}")),
    };
    st.tracker.lock().unwrap().acted(&r.id, Instant::now());
    watch::agent_acted();
    if let Some(at) = spot {
      st.spots.lock().unwrap().insert(key(&r.id), Spot { at, when: Instant::now() });
      // On the Mac's own screen only where the app's window is what shows there: not over what covers it.
      if El::system().and_then(|s| s.at(at.0, at.1)).and_then(|e| e.pid()) == Some(r.pid) {
        cursor::show(&self.app, at, str_of(p, "by").unwrap_or(""));
      }
    }
    Ok(json!({ "how": how.as_str() }))
  }

  fn key_info(&self, p: &Value) -> Result<Value, String> {
    let (r, el) = self.target(p, false)?;
    let combo = control::parse_keys(str_of(p, "keys").ok_or("refused: key.info takes keys")?).map_err(|e| format!("refused: {e}"))?;
    let f = act::focus_of(&el);
    // The menus are read only for what could be a shortcut: a bare letter is typed, not chosen.
    let item = if combo.mods.is_empty() && !keys::is_return(&combo) { None } else { keys::menu_item(&act::menus(&el), &combo) };
    let default = apps::window(&el, None).and_then(|(_, w)| tree::flatten(&w, &Opts { max: 1, ..Default::default() }, 0).default_button);
    let _ = r;
    Ok(strip_nulls(json!({ "menuItem": item, "defaultButton": default, "focus": { "role": f.role, "search": f.search, "panel": f.panel, "text": f.text } })))
  }

  /// Answers the open or save panel that is up with a path: Go to Folder, the path, Return twice.
  fn panel_file(&self, p: &Value) -> Result<Value, String> {
    let (r, el) = self.target(p, true)?;
    let path = str_of(p, "path").ok_or("refused: panel.file takes a path")?;
    if !path.starts_with('/') && !path.starts_with("~/") {
      return Err("refused: the path must start at / or ~/".into());
    }
    let focused = el.element("AXFocusedUIElement");
    if !focused.as_ref().is_some_and(act::in_file_panel) {
      return Err(format!("no-window: {} shows no open or save panel now", r.name));
    }
    let st = self.state();
    if st.tracker.lock().unwrap().busy(&r.id, Instant::now()) {
      return Err(format!("person: the person is using {} now", r.name));
    }
    let go = control::parse_keys("cmd+shift+g").map_err(|e| e.to_string())?;
    let enter = control::parse_keys("enter").map_err(|e| e.to_string())?;
    act::key(r.pid, &go);
    std::thread::sleep(Duration::from_millis(500));
    act::text_events(r.pid, path);
    std::thread::sleep(Duration::from_millis(300));
    act::key(r.pid, &enter);
    std::thread::sleep(Duration::from_millis(500));
    act::key(r.pid, &enter);
    st.tracker.lock().unwrap().acted(&r.id, Instant::now());
    watch::agent_acted();
    Ok(Value::Null)
  }

  fn control_begin(&self, p: &Value) -> Result<Value, String> {
    if locked() {
      return Err("locked: the Mac is locked".into());
    }
    need_ax()?;
    let reason = str_of(p, "reason").unwrap_or("").to_string();
    let who = str_of(p, "who").map(str::to_string);
    let ok = tauri::async_runtime::block_on(control::begin(self.app.clone(), reason, who)).map_err(|e| format!("refused: {e}"))?;
    Ok(json!({ "ok": ok }))
  }

  /// The mouse and keyboard themselves, while the person has handed the screen over. Never in a closed app, and only
  /// looking in a read-only one: by the app under the point, or the one in front for keys.
  fn screen_act(&self, p: &Value) -> Result<Value, String> {
    let st = self.state();
    if !control::is_on(&self.app) {
      return Err("control-off: whole-screen control is off".into());
    }
    let g = st.pictures.lock().unwrap().get("").copied();
    let map = |x: &str, y: &str| -> Result<Option<(f64, f64)>, String> {
      match (num(p, x), num(p, y)) {
        (Some(px), Some(py)) => Ok(Some(g.ok_or("refused: a point is a place in the screen's last picture; take one first")?.to_screen(px, py))),
        _ => Ok(None),
      }
    };
    let at = map("x", "y")?;
    let to = map("toX", "toY")?;
    let action = str_of(p, "action").ok_or("refused: screen.act takes an action")?;
    if action == "open" {
      return Err("refused: start an app with apps.open".into());
    }
    let under = |pt: (f64, f64)| El::system().and_then(|s| s.at(pt.0, pt.1)).and_then(|e| e.pid()).and_then(apps::of_pid);
    let targets: Vec<(String, String)> = match (at, to) {
      (Some(a), Some(b)) => [under(a), under(b)].into_iter().flatten().collect(),
      (Some(a), None) => under(a).into_iter().collect(),
      _ => apps::frontmost().into_iter().collect(),
    };
    // Looking moves nothing: the pointer may pass over anything.
    if action != "move" {
      for (id, name) in &targets {
        guard::check(id, name, &st.own, true)?;
      }
    }
    let a = control::Act {
      action: action.to_string(),
      x: at.map(|a| a.0),
      y: at.map(|a| a.1),
      to_x: to.map(|a| a.0),
      to_y: to.map(|a| a.1),
      text: p.get("text").and_then(Value::as_str).map(str::to_string),
      keys: str_of(p, "keys").map(str::to_string),
      dx: num(p, "dx"),
      dy: num(p, "dy"),
      target: None,
    };
    tauri::async_runtime::block_on(control::act(self.app.clone(), a)).map_err(|e| if e == control::OFF { "control-off: whole-screen control is off".to_string() } else { format!("refused: {e}") })?;
    Ok(Value::Null)
  }
}

impl Live {
  /// What is at a point of the screen's last picture: the app there, and its control when one can be read (never in
  /// a closed app).
  fn screen_at(&self, p: &Value) -> Result<Value, String> {
    let st = self.state();
    let g = st.pictures.lock().unwrap().get("").copied().ok_or("refused: a point is a place in the screen's last picture; take one first")?;
    let (Some(x), Some(y)) = (num(p, "x"), num(p, "y")) else { return Err("refused: screen.at takes x and y".into()) };
    let at = g.to_screen(x, y);
    need_ax()?;
    let Some(sys) = El::system() else { return Ok(json!({})) };
    let Some(pid) = sys.at(at.0, at.1).and_then(|e| e.pid()) else { return Ok(json!({})) };
    let Some((id, name)) = apps::of_pid(pid) else { return Ok(json!({})) };
    let closed = guard::closed(&id, &st.own);
    let element = if closed.is_some() { None } else { control_at(&sys, at) };
    let read_only = guard::read_only(&id).then_some(true);
    Ok(strip_nulls(json!({ "app": { "id": id, "name": name, "closed": closed, "readOnly": read_only }, "element": element })))
  }
}

/// The nearest control at a screen point: the element there, or the first thing above it that is one.
fn control_at(app: &El, at: (f64, f64)) -> Option<tree::Element> {
  let mut cur = app.at(at.0, at.1);
  for _ in 0..8 {
    let e = cur?;
    if let Some(d) = tree::describe(&e, String::new()) {
      if d.role != "text" || !d.name.is_empty() {
        return Some(d);
      }
    }
    cur = e.parent();
  }
  None
}

/// Optional fields are left out, not null.
fn strip_nulls(v: Value) -> Value {
  match v {
    Value::Object(m) => Value::Object(m.into_iter().filter(|(_, v)| !v.is_null()).map(|(k, v)| (k, strip_nulls(v))).collect()),
    other => other,
  }
}

/// The tap that sees the person's input needs Accessibility: tried again until it is there.
fn ensure_tap(app: &AppHandle) {
  watch::start(app);
}

impl Backend for Live {
  fn call(&self, method: &str, p: Value) -> Result<Value, String> {
    let st = self.state();
    match method {
      "status" => {
        let perms = crate::pio::screen::permissions();
        ensure_tap(&self.app);
        Ok(json!({ "version": super::VERSION, "permissions": { "screen": perms.screen, "accessibility": perms.accessibility }, "locked": locked(), "control": control::is_on(&self.app) }))
      }
      "settings.open" => {
        let pane = str_of(&p, "pane").ok_or("refused: settings.open takes a pane")?;
        if pane != "screen" && pane != "accessibility" {
          return Err(format!("refused: no pane {pane}"));
        }
        crate::pio::screen::open_settings(&self.app, pane).map_err(|e| format!("refused: {e}"))?;
        Ok(Value::Null)
      }
      "apps.list" => {
        let all = p.get("installed").and_then(Value::as_bool).unwrap_or(false);
        Ok(json!({ "apps": apps::list(all, &st.own) }))
      }
      "apps.open" => {
        let id = str_of(&p, "app").ok_or("refused: apps.open takes an app")?;
        guard::check(id, &apps::name_of(id), &st.own, true)?;
        if locked() {
          return Err("locked: the Mac is locked".into());
        }
        serde_json::to_value(apps::open(id, &st.own)?).map_err(|e| e.to_string())
      }
      "tree" => self.tree(&p),
      "text" => self.text(&p),
      "capture" => self.capture(&p),
      "frame" => self.frame(&p),
      "at" => self.at(&p),
      "act" => self.act(&p),
      "key.info" => self.key_info(&p),
      "panel.file" => self.panel_file(&p),
      "control.begin" => self.control_begin(&p),
      "control.end" => {
        control::end(&self.app, control::Why::Ended);
        Ok(Value::Null)
      }
      "screen.act" => self.screen_act(&p),
      "screen.at" => self.screen_at(&p),
      "activity" => {
        let since = num(&p, "since").map(|n| n as u64).unwrap_or(0);
        let (seq, events) = st.activity.after(since, Duration::from_secs(1));
        Ok(json!({ "seq": seq, "events": events }))
      }
      "teach.begin" => teach::begin(&self.app, &p),
      "teach.poll" => teach::poll(&self.app, &p),
      "teach.say" => teach::say(&self.app, &p),
      "teach.end" => teach::end(&self.app, str_of(&p, "how").unwrap_or("")).map(|_| Value::Null),
      "teach.take" => teach::take(&self.app),
      "record.take" => teach::record_take(&self.app, &p),
      other => Err(format!("refused: no method {other}")),
    }
  }
}

pub fn control_ended(app: &AppHandle, why: &str) {
  if let Some(st) = app.try_state::<Computer>() {
    st.activity.push(Activity::ControlEnded { why: why.to_string() });
  }
}

/// Sockets of copies of this app that were killed before they could remove theirs.
fn sweep(dir: &std::path::Path) {
  let Ok(entries) = std::fs::read_dir(dir) else { return };
  for e in entries.flatten() {
    let name = e.file_name().to_string_lossy().to_string();
    let Some(pid) = name.strip_prefix("piomio-computer-").and_then(|n| n.strip_suffix(".sock")).and_then(|n| n.parse::<i32>().ok()) else { continue };
    // Signal 0 asks only whether the process is there.
    if unsafe { libc::kill(pid, 0) } != 0 {
      let _ = std::fs::remove_file(e.path());
    }
  }
}

/// Opens the socket and answers it; the path and the token for the supervised process.
pub fn start(app: &AppHandle) -> Option<(String, String)> {
  let own = app.config().identifier.clone();
  app.manage(Computer {
    own,
    next_ref: AtomicU64::new(1),
    trees: Mutex::new(HashMap::new()),
    pictures: Mutex::new(HashMap::new()),
    frames: Frames::default(),
    spots: Mutex::new(HashMap::new()),
    tracker: Mutex::new(Tracker::default()),
    activity: Queue::default(),
    teach: Teaching::default(),
    overlay: Mutex::new(None),
  });
  let path = std::env::temp_dir().join(format!("piomio-computer-{}.sock", std::process::id()));
  let _ = std::fs::remove_file(&path);
  sweep(&std::env::temp_dir());
  let listener = match UnixListener::bind(&path) {
    Ok(l) => l,
    Err(e) => {
      eprintln!("piomio: computer use: {e}");
      return None;
    }
  };
  // Only this user's processes may connect at all; the token tells which of them this app started.
  let _ = std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o600));
  let mut bytes = [0u8; 32];
  getrandom::fill(&mut bytes).expect("system random generator");
  let token: String = bytes.iter().map(|b| format!("{b:02x}")).collect();
  let backend: Arc<dyn Backend> = Arc::new(Live { app: app.clone() });
  let for_thread = token.clone();
  std::thread::Builder::new().name("computer-socket".into()).spawn(move || rpc::listen(listener, for_thread, backend)).ok()?;
  Some((path.to_string_lossy().to_string(), token))
}
