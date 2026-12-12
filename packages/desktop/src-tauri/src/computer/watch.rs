//! Watching the person in one app: what the tap sees (person.rs) becomes steps of a recording (record.rs). Only the
//! app someone records is looked at: the one the person shows a task in (after the bar's Start), the one an agent
//! asked for their hands in (while that bar is up), and an app an agent works in while the person uses it. Whatever
//! else the person does on the Mac is dropped unread. In an app of the five kinds the person may open (guard.rs)
//! only clicks and menu items are steps: what is typed into a terminal may be a password.
//! `rule` decides what an input is, over plain data; the rest here asks Accessibility what was under the pointer and
//! where the keyboard was, on a thread of its own: the tap only reads the element under a press.

use super::guard::Keeps;
use super::keys;
use super::record::{Panel, Target};

/// A press that ends further than this from where it began is a drag (screen points).
pub const DRAG: f64 = 8.0;

/// What the person did, as the tap saw it.
#[derive(Clone, Debug, PartialEq)]
pub enum Kind {
  Press { right: bool },
  /// The left button came up `moved` points from where it went down.
  Release { moved: f64 },
  Key { code: u16, flags: u64, chars: String },
  Scroll,
}

/// Whose window the input went to: the pointer's for the mouse, the app in front for keys.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Whose {
  /// The app that is recorded.
  Watched,
  /// This app: the bar, the frame the person draws.
  Own,
  Other,
}

/// An input with what Accessibility says about its place: the control under the pointer, or the one with the
/// keyboard for a key.
#[derive(Clone, Debug, PartialEq)]
pub struct Seen {
  pub input: Kind,
  pub whose: Whose,
  /// The control's role and name as `tree` gives them; no role: nothing there can be named.
  pub role: String,
  pub name: String,
  /// A password field.
  pub secure: bool,
  /// The system's secure input is on (asked at every key).
  pub secure_input: bool,
  /// An item of the menu bar itself ("File").
  pub menu_bar: bool,
  /// A menu item: its titles from the menu bar down.
  pub menu: Vec<String>,
  /// The menu item opens a submenu, or is switched off: pressing it chooses nothing.
  pub inert: bool,
  /// For a key with ⌘ or ⌃: the menu item it stands for.
  pub shortcut: Option<Vec<String>>,
  /// The place is in an open or save panel.
  pub panel: Option<Panel>,
  /// The press is on that panel's default button.
  pub default: bool,
  /// A save panel's file name.
  pub file: Option<String>,
}

impl Default for Seen {
  fn default() -> Self {
    Seen {
      input: Kind::Scroll,
      whose: Whose::Watched,
      role: String::new(),
      name: String::new(),
      secure: false,
      secure_input: false,
      menu_bar: false,
      menu: vec![],
      inert: false,
      shortcut: None,
      panel: None,
      default: false,
      file: None,
    }
  }
}

/// What an input becomes in the recording.
#[derive(Clone, Debug, PartialEq)]
pub enum Action {
  Nothing,
  Click { target: Target, right: bool },
  Menu { path: Vec<String>, keys: Option<String> },
  Key { keys: String, target: Option<Target> },
  /// Typing. `secure`: into a password field or while secure input is on; it carries no characters then.
  Text { chars: String, target: Target, secure: bool },
  /// The press before it ended here, far from where it began.
  Drag { to: Option<Target> },
  Scroll,
  File { panel: Panel, name: Option<String> },
}

/// What an input is, by where it went.
pub fn rule(s: &Seen) -> Action {
  if s.whose != Whose::Watched {
    return Action::Nothing;
  }
  let target = || (!s.role.is_empty()).then(|| Target { role: s.role.clone(), name: s.name.clone(), secure: s.secure });
  let chosen = || if s.inert { Action::Nothing } else { Action::Menu { path: s.menu.clone(), keys: None } };
  match &s.input {
    Kind::Scroll => Action::Scroll,
    Kind::Press { right } => {
      // Pressing the menu bar only opens a menu.
      if s.menu_bar {
        return Action::Nothing;
      }
      if !s.menu.is_empty() {
        return chosen();
      }
      if let (Some(panel), true, false) = (s.panel, s.default, *right) {
        return Action::File { panel, name: s.file.clone() };
      }
      target().map_or(Action::Nothing, |target| Action::Click { target, right: *right })
    }
    Kind::Release { moved } => {
      // Let go where it was pressed: the press said it all.
      if *moved <= DRAG {
        return Action::Nothing;
      }
      if !s.menu.is_empty() {
        return chosen();
      }
      if s.menu_bar {
        return Action::Nothing;
      }
      Action::Drag { to: target() }
    }
    Kind::Key { code, flags, chars } => {
      let named = keys::named(*code);
      // A secret: that something was typed, never what. Before anything else looks at the key.
      if (s.secure_input || s.secure) && !named {
        return target().map_or(Action::Nothing, |target| Action::Text { chars: String::new(), target, secure: true });
      }
      if flags & (keys::COMMAND | keys::CONTROL) != 0 {
        let Some(keys) = keys::spell(*code, *flags) else { return Action::Nothing };
        return match &s.shortcut {
          Some(path) => Action::Menu { path: path.clone(), keys: Some(keys) },
          None => Action::Key { keys, target: target() },
        };
      }
      if named {
        if let (Some(panel), 36 | 76) = (s.panel, *code) {
          return Action::File { panel, name: s.file.clone() };
        }
        return keys::spell(*code, *flags).map_or(Action::Nothing, |keys| Action::Key { keys, target: target() });
      }
      let typed = !chars.is_empty() && !chars.chars().any(char::is_control);
      match target() {
        Some(target) if typed => Action::Text { chars: chars.clone(), target, secure: false },
        _ => Action::Nothing,
      }
    }
  }
}

/// What of an input's action may be kept in an app: everything, only where the person clicked and what they chose
/// (a click, a menu item, an answered file panel; never typing or keys), or nothing.
pub fn kept(action: Action, keeps: Keeps) -> Action {
  match (keeps, &action) {
    (Keeps::All, _) => action,
    (Keeps::Clicks, Action::Click { .. } | Action::Menu { .. } | Action::File { .. }) => action,
    _ => Action::Nothing,
  }
}

/// A name for something Accessibility lists by a role `tree` has no word for ("AXScrollArea" → "scroll area"), so a
/// press there still says where it was.
pub fn plain_role(ax: &str) -> String {
  let mut out = String::new();
  for c in ax.strip_prefix("AX").unwrap_or(ax).chars() {
    if c.is_uppercase() && !out.is_empty() {
      out.push(' ');
    }
    out.extend(c.to_lowercase());
  }
  out
}

#[cfg(target_os = "macos")]
pub use mac::{agent_acted, ask, flush, lesson, start};

#[cfg(target_os = "macos")]
mod mac {
  use std::collections::HashMap;
  use std::sync::atomic::{AtomicBool, AtomicU64, Ordering::SeqCst};
  use std::sync::mpsc::{self, Receiver, Sender, SyncSender};
  use std::sync::{Mutex, OnceLock};
  use std::time::{Duration, Instant};

  use tauri::{AppHandle, Manager};

  use super::super::ax::{self, El};
  use super::super::keys::MenuKey;
  use super::super::live::Computer;
  use super::super::person::{self, unix_ms, Activity, Input, InputKind, WORKING};
  use super::super::record::Recorder;
  use super::super::{act, apps, guard, teach, tree};
  use super::*;
  use crate::pio::control;

  /// The longest the tap waits for the element under a press. Kept by waiting on a thread of its own, not by
  /// Accessibility's own timeout: that one, set for the system-wide element, would shorten every other look of this
  /// app at the screen too.
  const PROBE: Duration = Duration::from_millis(150);
  /// A turning wheel is one scroll this often.
  const SCROLL_EVERY_MS: u64 = 250;
  /// An app's menus are read again for a shortcut after this long.
  const MENUS_FOR: Duration = Duration::from_secs(15);

  /// A demonstration is recording.
  static LESSON: AtomicBool = AtomicBool::new(false);
  /// A request for the person's hands is up: its own gate, not the ten minutes of an agent's app.
  static ASK: AtomicBool = AtomicBool::new(false);
  /// Until when (Unix ms) some app counts as an agent's.
  static AGENTS_UNTIL: AtomicU64 = AtomicU64::new(0);
  static LAST_SCROLL: AtomicU64 = AtomicU64::new(0);
  /// Where the left button went down, for the tap to tell a drag's end from a click's.
  static PRESSED: Mutex<Option<(f64, f64)>> = Mutex::new(None);
  static TX: OnceLock<Sender<Msg>> = OnceLock::new();
  type Probe = ((f64, f64), SyncSender<Option<El>>);
  static PROBES: OnceLock<SyncSender<Probe>> = OnceLock::new();
  static PROBING: AtomicBool = AtomicBool::new(false);

  enum Msg {
    /// An input, with the element under the pointer when the tap read one.
    Input(Input, Option<El>),
    /// Everything before this is in the recordings, and the fields typed into have said what they hold.
    Flush(SyncSender<()>),
  }

  /// Is anyone recording? The tap asks before it reads what a key was.
  fn wanted() -> bool {
    LESSON.load(SeqCst) || ASK.load(SeqCst) || unix_ms() < AGENTS_UNTIL.load(SeqCst)
  }

  /// The bar's Start (on) and the demonstration's end (off).
  pub fn lesson(on: bool) {
    LESSON.store(on, SeqCst);
  }

  /// A request for the person's hands went up (on), or was answered or withdrawn (off).
  pub fn ask(on: bool) {
    ASK.store(on, SeqCst);
  }

  /// An agent acted in an app: what the person does there counts for as long as the app is the agent's.
  pub fn agent_acted() {
    AGENTS_UNTIL.store(unix_ms() + WORKING.as_millis() as u64, SeqCst);
  }

  /// Waits until what the tap saw so far is recorded (two seconds at most).
  pub fn flush() {
    let Some(tx) = TX.get() else { return };
    let (done, wait) = mpsc::sync_channel(1);
    if tx.send(Msg::Flush(done)).is_ok() {
      let _ = wait.recv_timeout(Duration::from_secs(2));
    }
  }

  /// Starts the tap and the threads behind it; false without Accessibility (tried again at the next call).
  pub fn start(app: &AppHandle) -> bool {
    if !ax::trusted() {
      return false;
    }
    TX.get_or_init(|| {
      let (tx, rx) = mpsc::channel();
      let app = app.clone();
      let _ = std::thread::Builder::new().name("computer-watch".into()).spawn(move || Worker { app, ctxs: HashMap::new(), press: None }.run(rx));
      tx
    });
    PROBES.get_or_init(|| {
      let (tx, rx) = mpsc::sync_channel::<Probe>(1);
      let _ = std::thread::Builder::new().name("computer-probe".into()).spawn(move || {
        let system = El::system();
        for (at, reply) in rx {
          let el = system.as_ref().and_then(|s| s.at(at.0, at.1));
          PROBING.store(false, SeqCst);
          let _ = reply.try_send(el);
        }
      });
      tx
    });
    let app = app.clone();
    person::start(wanted, Box::new(move |input| on_input(&app, input)))
  }

  /// The element under a point, for the tap: asked on another thread and waited for only so long. None while an
  /// earlier look still hangs in an app that does not answer.
  fn probe(at: (f64, f64)) -> Option<El> {
    let tx = PROBES.get()?;
    if PROBING.swap(true, SeqCst) {
      return None;
    }
    let (reply, got) = mpsc::sync_channel(1);
    if tx.try_send((at, reply)).is_err() {
      PROBING.store(false, SeqCst);
      return None;
    }
    got.recv_timeout(PROBE).ok().flatten()
  }

  fn distance(a: (f64, f64), b: (f64, f64)) -> f64 {
    ((a.0 - b.0).powi(2) + (a.1 - b.1).powi(2)).sqrt()
  }

  /// On the tap's thread, for every input of the person's. Quick: it reads the element under a press (the app has
  /// not handled the press yet) and hands everything on.
  fn on_input(app: &AppHandle, input: Input) {
    let Some(st) = app.try_state::<Computer>() else { return };
    // While the person has handed the whole screen over, the input is the agent's own.
    if control::is_on(app) {
      return;
    }
    if matches!(input.kind, InputKind::Down | InputKind::RightDown | InputKind::Key) {
      let front = apps::frontmost().map(|(id, _)| id);
      if let Some(id) = &front {
        stand_back(&st, id);
      }
      // What a key typed leaves the tap only when it went to an app that is recorded.
      if input.kind == InputKind::Key && !(wanted() && front.is_some_and(|id| which(&st, &id).is_some())) {
        return;
      }
    }
    if !wanted() {
      return;
    }
    let el = match input.kind {
      InputKind::Down => {
        *PRESSED.lock().unwrap() = Some(input.at);
        probe(input.at)
      }
      InputKind::RightDown => probe(input.at),
      // Let go where it was pressed: the press said it all.
      InputKind::Up => match PRESSED.lock().unwrap().take() {
        Some(from) if distance(from, input.at) > DRAG => probe(input.at),
        _ => return,
      },
      InputKind::Scroll => {
        let now = unix_ms();
        if now.saturating_sub(LAST_SCROLL.load(SeqCst)) < SCROLL_EVERY_MS {
          return;
        }
        LAST_SCROLL.store(now, SeqCst);
        None
      }
      InputKind::Key => None,
    };
    if let Some(tx) = TX.get() {
      let _ = tx.send(Msg::Input(input, el));
    }
  }

  /// The person clicked or typed while `front`, an agent's app, is in front: the agent stands back, and the hub
  /// hears of it.
  fn stand_back(st: &Computer, front: &str) {
    if st.tracker.lock().unwrap().input(front, Instant::now()) {
      st.activity.push(Activity::Person { app: front.to_string(), at: unix_ms() });
    }
  }

  /// Which recording an app's input goes into.
  #[derive(Clone, Copy, PartialEq, Eq)]
  enum Which {
    /// The demonstration.
    Lesson,
    /// What the person does in the app an agent asked for their hands in, while the bar is up.
    Ask,
    /// What the person does in an app an agent works in.
    Takeover,
  }

  /// The recording `app`'s input goes into now: the demonstration's when it is the app shown, a request's when it
  /// is the app that names (told once, with the request's answer, not as a takeover too), an agent's app's
  /// otherwise. None: the app is not recorded. An app closed to agents never is.
  fn which(st: &Computer, app: &str) -> Option<Which> {
    if st.teach.recording().is_some_and(|a| a.eq_ignore_ascii_case(app)) {
      return Some(Which::Lesson);
    }
    let open = st.limits.get();
    if guard::closed(app, &st.own, &open).is_some() {
      return None;
    }
    if st.teach.asked_app().is_some_and(|a| a.eq_ignore_ascii_case(app)) {
      return Some(Which::Ask);
    }
    let agents = !guard::read_only(app, &open) && st.tracker.lock().unwrap().is_working(app, Instant::now());
    agents.then_some(Which::Takeover)
  }

  /// What the watcher remembers of one recorded app between inputs.
  struct Ctx {
    pid: i32,
    app: El,
    into: Which,
    /// The field the person types into, until its value is read.
    typing: Option<(El, Target)>,
    /// The control that had the keyboard at the last key, with its name.
    focus: Option<(El, Target)>,
    /// The password field the keyboard was found in: said once while it stays there.
    secret: Option<El>,
    menus: Option<(Instant, Vec<MenuKey>)>,
    /// A takeover's last window title.
    title: Option<String>,
  }

  /// A left press in a recorded app, until the button comes up.
  struct Press {
    app: String,
    pid: i32,
    at: (f64, f64),
    ms: u64,
    target: Option<Target>,
  }

  struct Worker {
    app: AppHandle,
    /// Bundle id (lowercase) → what is remembered of the app.
    ctxs: HashMap<String, Ctx>,
    press: Option<Press>,
  }

  fn title(e: &El) -> String {
    tree::clean(&e.text("AXTitle").unwrap_or_default())
  }

  /// What a press on a part of it (its label, a word in it) is a press on.
  const WHOLES: &[&str] = &[
    "button", "row", "link", "checkbox", "radio", "tab", "switch", "popup", "menu button", "menu item", "disclosure", "text field", "text area", "search field", "combo box",
  ];

  /// The control an element is, named as `tree` names it. `climb`: for a press, the nearest control around what was
  /// hit (a row for its text, a button for its label, a field for a word in it). Something `tree` has no word for
  /// goes by its plain role.
  fn target_of(el: &El, climb: bool) -> Option<(Target, El)> {
    let mut chain: Vec<(El, String, String)> = vec![];
    let mut cur = Some(el.clone());
    for _ in 0..if climb { 8 } else { 1 } {
      let Some(e) = cur else { break };
      let (role, subrole) = (e.role(), e.subrole());
      cur = e.parent();
      chain.push((e, role, subrole));
    }
    // A password field, or anything inside one: the field, and nothing of what is in it is read.
    if let Some((e, _, _)) = chain.iter().find(|(_, role, subrole)| tree::secure(role, subrole)) {
      return Some((Target { role: "password field".into(), name: tree::name_of(e, "password field"), secure: true }, e.clone()));
    }
    let mut part: Option<(Target, El)> = None;
    for (e, role, subrole) in &chain {
      let Some(kind) = tree::kind(role, subrole) else { continue };
      let target = Target::new(kind, &tree::name_of(e, kind));
      let is_part = matches!(kind, "text" | "heading" | "cell");
      match &part {
        None if !is_part => return Some((target, e.clone())),
        None if !target.name.is_empty() => part = Some((target, e.clone())),
        Some(_) if WHOLES.contains(&kind) && (!target.name.is_empty() || !matches!(kind, "button" | "row" | "link")) => return Some((target, e.clone())),
        _ => {}
      }
    }
    part.or_else(|| {
      let role = plain_role(&el.role());
      let name = [title(el), tree::clean(&el.text("AXDescription").unwrap_or_default())].into_iter().find(|n| !n.is_empty()).unwrap_or_default();
      (!role.is_empty()).then(|| (Target::new(&role, &name.chars().take(120).collect::<String>()), el.clone()))
    })
  }

  /// A menu's place for `Seen`: is it the menu bar itself; a menu bar item's path of titles; does pressing it choose
  /// nothing.
  fn menu_of(el: &El, seen: &mut Seen) {
    match el.role().as_str() {
      "AXMenuBar" | "AXMenuBarItem" => seen.menu_bar = true,
      "AXMenuItem" => {
        let mut path = vec![title(el)];
        let mut cur = el.parent();
        let mut bar = false;
        for _ in 0..12 {
          let Some(e) = cur else { break };
          match e.role().as_str() {
            "AXMenu" => {}
            "AXMenuItem" => path.push(title(&e)),
            "AXMenuBarItem" => {
              path.push(title(&e));
              bar = true;
              break;
            }
            _ => break,
          }
          cur = e.parent();
        }
        // A pop-up's or a context menu's item is no path from the menu bar: a click on the item.
        if bar && path.iter().all(|t| !t.is_empty()) {
          path.reverse();
          seen.menu = path;
          seen.inert = !el.children().is_empty() || el.flag("AXEnabled") == Some(false);
        }
      }
      _ => {}
    }
  }

  /// The system's open or save panel an element is in, with the panel's own element.
  fn file_panel(e: &El) -> Option<(Panel, El)> {
    let mut at = Some(e.clone());
    for _ in 0..40 {
      let cur = at?;
      let id = cur.text("AXIdentifier").unwrap_or_default();
      if id.contains("save-panel") {
        return Some((Panel::Save, cur));
      }
      if id.contains("open-panel") {
        return Some((Panel::Open, cur));
      }
      at = cur.parent();
    }
    None
  }

  /// The button Return presses in a panel: the panel's, or the sheet's or window's it is in.
  fn default_button(panel: &El) -> Option<El> {
    let mut at = Some(panel.clone());
    for _ in 0..4 {
      let cur = at?;
      if let Some(b) = cur.element("AXDefaultButton") {
        return Some(b);
      }
      at = cur.parent();
    }
    None
  }

  /// A save panel's file name: its name field's value.
  fn file_name(panel: &El) -> Option<String> {
    fn find(e: &El, depth: u8, left: &mut u16, first: &mut Option<El>) -> Option<El> {
      if depth > 10 || *left == 0 {
        return None;
      }
      *left -= 1;
      for c in e.children() {
        let (role, subrole) = (c.role(), c.subrole());
        if role == "AXTextField" && subrole != "AXSearchField" && !tree::secure(&role, &subrole) {
          if c.text("AXIdentifier").as_deref() == Some("saveAsNameTextField") {
            return Some(c);
          }
          first.get_or_insert(c);
        } else if let Some(found) = find(&c, depth + 1, left, first) {
          return Some(found);
        }
      }
      None
    }
    let (mut left, mut first) = (400u16, None);
    let field = find(panel, 0, &mut left, &mut first).or(first)?;
    field.text("AXValue").map(|v| tree::clean(&v)).filter(|v| !v.is_empty())
  }

  impl Worker {
    fn run(mut self, rx: Receiver<Msg>) {
      for msg in rx {
        match msg {
          Msg::Input(input, el) => self.input(input, el),
          Msg::Flush(done) => {
            self.flush_all(unix_ms());
            let _ = done.try_send(());
          }
        }
      }
    }

    fn state(&self) -> tauri::State<'_, Computer> {
      self.app.state::<Computer>()
    }

    fn which(&self, app: &str) -> Option<Which> {
      which(&self.state(), app)
    }

    /// What is remembered of a recorded app, made anew when the app started again or changed its recording.
    fn ctx(&mut self, key: &str, pid: i32, into: Which) -> Option<&mut Ctx> {
      if self.ctxs.get(key).is_none_or(|c| c.pid != pid || c.into != into) {
        let app = El::app(pid)?;
        self.ctxs.insert(key.to_string(), Ctx { pid, app, into, typing: None, focus: None, secret: None, menus: None, title: None });
      }
      self.ctxs.get_mut(key)
    }

    /// What may be kept of the person's doing in an app, for the recording it goes into. A demonstration is never
    /// in an app of the five kinds; a request's and a takeover's steps there are clicks only.
    fn keeps(&self, key: &str, into: Which) -> Keeps {
      if into == Which::Lesson {
        return Keeps::All;
      }
      let st = self.state();
      guard::keeps(Some(key), &st.own, &st.limits.get())
    }

    fn record(&self, key: &str, into: Which, f: impl FnOnce(&mut Recorder)) {
      let st = self.state();
      let keeps = self.keeps(key, into);
      if keeps == Keeps::Nothing {
        return;
      }
      match into {
        Which::Lesson => {
          if let Some(n) = st.teach.record(f) {
            teach::steps(&self.app, n);
          }
        }
        Which::Ask => st.teach.ask_record(keeps, f),
        Which::Takeover => st.teach.took_over(key, Instant::now(), keeps == Keeps::Clicks, f),
      }
    }

    fn apply(&self, key: &str, into: Which, action: Action, ms: u64) {
      let action = kept(action, self.keeps(key, into));
      if action == Action::Nothing {
        return;
      }
      self.record(key, into, |r| match action {
        Action::Nothing => {}
        Action::Click { target, right } => r.click(target, right, ms),
        Action::Menu { path, keys } => r.menu(path, keys.as_deref(), ms),
        Action::Key { keys, target } => r.key(&keys, target.as_ref(), ms),
        Action::Text { chars, target, secure } => r.text(&chars, &target, secure, ms),
        // A drag is recorded where the button comes up, with where it went down (`release`).
        Action::Drag { to } => r.drag(None, to, ms),
        Action::Scroll => r.scroll(ms),
        Action::File { panel, name } => r.file(panel, name.as_deref(), ms),
      });
    }

    /// The window the person works in: a step when it is another one than before.
    fn window(&mut self, key: &str, ms: u64) {
      let Some(ctx) = self.ctxs.get_mut(key) else { return };
      let Some(now) = ctx.app.element("AXFocusedWindow").map(|w| title(&w)).filter(|t| !t.is_empty()) else { return };
      let into = ctx.into;
      // What the person does in an agent's app starts in the window the agent knows: only a change is a step. A
      // demonstration and a request say where they began.
      let news = into != Which::Takeover || ctx.title.as_ref().is_some_and(|t| *t != now);
      ctx.title = Some(now.clone());
      if news {
        self.record(key, into, |r| r.window(&now, ms));
      }
    }

    /// Before a press, Return, Tab and the end: what the field typed into holds now, the truth over the keystrokes.
    /// And a password field with the keyboard in it: macOS shows a watcher no key typed there, so that the keyboard
    /// was there is all that says a secret was typed.
    fn flush(&mut self, key: &str, ms: u64) {
      let Some(into) = self.ctxs.get(key).map(|c| c.into) else { return };
      // Where nothing typed is kept, the fields are not asked what they hold either.
      if self.keeps(key, into) != Keeps::All {
        if let Some(ctx) = self.ctxs.get_mut(key) {
          ctx.typing = None;
        }
        return;
      }
      let Some(ctx) = self.ctxs.get_mut(key) else { return };
      let typing = ctx.typing.take();
      let focused = ctx.app.element("AXFocusedUIElement").filter(|f| tree::secure(&f.role(), &f.subrole()));
      let secret = match focused {
        Some(f) if ctx.secret.as_ref() != Some(&f) => {
          ctx.secret = Some(f.clone());
          target_of(&f, false).map(|(t, _)| t)
        }
        Some(_) => None,
        None => {
          ctx.secret = None;
          None
        }
      };
      if let Some((el, target)) = typing {
        // A line's field says what it holds; a text area holds the whole text, not what was typed. Never a field
        // that is a password's, or while the system's secure input is on.
        let line = matches!(target.role.as_str(), "text field" | "search field" | "combo box");
        if line && !target.secure && !person::secure_input() && !tree::secure(&el.role(), &el.subrole()) {
          // A field that is empty by now (Return sent it) does not unsay what was typed.
          if let Some(value) = el.text("AXValue").filter(|v| !v.is_empty()) {
            self.record(key, into, |r| r.field_value(&target, &value));
          }
        }
      }
      if let Some(target) = secret {
        self.record(key, into, |r| r.text("", &target, true, ms));
      }
    }

    fn flush_all(&mut self, ms: u64) {
      // An app that is no longer recorded (the demonstration ended, the agent left) is forgotten.
      let keys: Vec<String> = self.ctxs.keys().cloned().collect();
      for key in keys {
        if self.which(&key) == self.ctxs.get(&key).map(|c| c.into) {
          self.flush(&key, ms);
        } else {
          self.ctxs.remove(&key);
        }
      }
    }

    fn input(&mut self, input: Input, el: Option<El>) {
      // While the person has handed the whole screen over, the input is the agent's own.
      if control::is_on(&self.app) {
        return;
      }
      let ms = unix_ms();
      match input.kind {
        InputKind::Down | InputKind::RightDown => self.press(&input, el, ms),
        InputKind::Up => self.release(&input, el),
        InputKind::Key => self.key(input, ms),
        InputKind::Scroll => {
          let Some((pid, id)) = apps::frontmost_pid() else { return };
          let (whose, which) = self.whose(pid, &id);
          if let Some(which) = which {
            self.apply(&id.to_lowercase(), which, rule(&Seen { input: Kind::Scroll, whose, ..Default::default() }), ms);
          }
        }
      }
    }

    /// Whose a process is: the recorded app's (and which recording its input goes into), this app's own, or
    /// another's.
    fn whose(&self, pid: i32, id: &str) -> (Whose, Option<Which>) {
      if pid == std::process::id() as i32 {
        return (Whose::Own, None);
      }
      match self.which(id) {
        Some(which) => (Whose::Watched, Some(which)),
        None => (Whose::Other, None),
      }
    }

    /// What Accessibility says about the element under the pointer, into `seen`; the control's own element.
    fn look(el: &El, seen: &mut Seen) -> Option<El> {
      menu_of(el, seen);
      let (target, control) = target_of(el, true)?;
      seen.role = target.role;
      seen.name = target.name;
      seen.secure = target.secure;
      if let Some((panel, root)) = file_panel(&control) {
        seen.panel = Some(panel);
        seen.default = default_button(&root).is_some_and(|b| b == control);
        if seen.default && panel == Panel::Save {
          seen.file = file_name(&root);
        }
      }
      Some(control)
    }

    fn press(&mut self, input: &Input, el: Option<El>, ms: u64) {
      let right = input.kind == InputKind::RightDown;
      // A new press ends the one before it, wherever it lands: a frame drawn over the screen, or a drag in another
      // app, must not read as a drag from the recorded app's last click.
      if !right {
        self.press = None;
      }
      let Some(el) = el else { return };
      let Some(pid) = el.pid() else { return };
      let id = apps::of_pid(pid).map(|(id, _)| id).unwrap_or_default();
      let (whose, which) = self.whose(pid, &id);
      let key = id.to_lowercase();
      let mut seen = Seen { input: Kind::Press { right }, whose, ..Default::default() };
      // Only the recorded app's controls are looked at, and first of all: a menu's item is gone once it is chosen.
      if let Some(which) = which {
        if self.ctx(&key, pid, which).is_some() {
          Self::look(&el, &mut seen);
        }
      }
      let action = rule(&seen);
      // A press anywhere but on the bar (its Done reads the last field itself) ends the typing before it. A click
      // into a password field goes first: the secret typed there comes after it.
      let ends = whose != Whose::Own;
      if ends && !seen.secure {
        self.flush_all(ms);
      }
      if let Some(which) = which {
        self.window(&key, ms);
        if !right {
          let target = (!seen.role.is_empty()).then(|| Target { role: seen.role.clone(), name: seen.name.clone(), secure: seen.secure });
          self.press = Some(Press { app: key.clone(), pid, at: input.at, ms, target });
        }
        self.apply(&key, which, action, ms);
      }
      if ends && seen.secure {
        self.flush_all(ms);
      }
    }

    /// The left button came up far from where it went down (the tap passes no other release on).
    fn release(&mut self, input: &Input, el: Option<El>) {
      let Some(press) = self.press.take() else { return };
      let Some(into) = self.which(&press.app) else { return };
      let mut seen = Seen { input: Kind::Release { moved: distance(press.at, input.at) }, ..Default::default() };
      // Let go outside the app: a drag to nowhere that can be named.
      if let Some(el) = el.filter(|e| e.pid() == Some(press.pid)) {
        Self::look(&el, &mut seen);
      }
      match kept(rule(&seen), self.keeps(&press.app, into)) {
        Action::Drag { to } => self.record(&press.app, into, |r| r.drag(press.target, to, press.ms)),
        other => self.apply(&press.app, into, other, unix_ms()),
      }
    }

    /// The control with the keyboard, named; the window when the app says no more.
    fn focus(&mut self, key: &str) -> Option<(El, Target)> {
      let ctx = self.ctxs.get_mut(key)?;
      let Some(f) = ctx.app.element("AXFocusedUIElement") else {
        let w = ctx.app.element("AXFocusedWindow")?;
        let target = Target::new("window", &title(&w));
        return Some((w, target));
      };
      if let Some((el, target)) = &ctx.focus {
        if *el == f {
          return Some((f, target.clone()));
        }
      }
      let (target, _) = target_of(&f, false)?;
      ctx.focus = Some((f.clone(), target.clone()));
      Some((f, target))
    }

    /// The menu item a key with ⌘ or ⌃ stands for, as `key.info` finds it.
    fn shortcut(&mut self, key: &str, code: u16, flags: u64) -> Option<Vec<String>> {
      let combo = control::parse_keys(&keys::spell(code, flags)?).ok()?;
      let ctx = self.ctxs.get_mut(key)?;
      if ctx.menus.as_ref().is_none_or(|(read, _)| read.elapsed() >= MENUS_FOR) {
        ctx.menus = Some((Instant::now(), act::menus(&ctx.app)));
      }
      ctx.menus.as_ref()?.1.iter().find(|m| keys::stands_for(m, &combo)).map(|m| m.path.clone())
    }

    fn key(&mut self, input: Input, ms: u64) {
      let Some((pid, id)) = apps::frontmost_pid() else { return };
      // A key goes to the app in front: only the recorded app's is looked at.
      let (Whose::Watched, Some(into)) = self.whose(pid, &id) else { return };
      let key = id.to_lowercase();
      // The app itself must say it is in front too: what is typed into another app is never this one's, even in a
      // moment when the system's word on who is in front lags behind.
      match self.ctx(&key, pid, into) {
        Some(ctx) if ctx.app.flag("AXFrontmost") != Some(false) => {}
        _ => return,
      }
      self.window(&key, ms);
      let (code, flags) = (input.keycode, input.flags);
      let enter = matches!(code, 36 | 76);
      // Return and Tab leave the field: what it holds is read first.
      if enter || code == 48 {
        self.flush(&key, ms);
      }
      let focus = self.focus(&key);
      let mut seen = Seen { input: Kind::Key { code, flags, chars: input.chars }, secure_input: input.secure, ..Default::default() };
      if let Some((_, t)) = &focus {
        seen.role = t.role.clone();
        seen.name = t.name.clone();
        seen.secure = t.secure;
      }
      if flags & (keys::COMMAND | keys::CONTROL) != 0 && !input.secure && !seen.secure {
        seen.shortcut = self.shortcut(&key, code, flags);
      }
      if let (true, Some((el, _))) = (enter, &focus) {
        if let Some((panel, root)) = file_panel(el) {
          seen.panel = Some(panel);
          if panel == Panel::Save {
            // The name is typed where the keyboard is, as a rule: no need to look for its field.
            let here = (!seen.secure && el.role() == "AXTextField" && el.subrole() != "AXSearchField").then(|| el.text("AXValue")).flatten();
            seen.file = here.map(|v| tree::clean(&v)).filter(|v| !v.is_empty()).or_else(|| file_name(&root));
          }
        }
      }
      let action = kept(rule(&seen), self.keeps(&key, into));
      if let (Action::Text { secure, .. }, Some(ctx)) = (&action, self.ctxs.get_mut(&key)) {
        ctx.typing = if *secure { None } else { focus };
      }
      self.apply(&key, into, action, ms);
    }
  }
}

#[cfg(test)]
mod tests {
  use super::*;
  use crate::computer::person::HIDDEN_KEY;
  use crate::pio::control::parse_keys;

  fn press() -> Seen {
    Seen { input: Kind::Press { right: false }, role: "button".into(), name: "Save".into(), ..Default::default() }
  }

  fn key(keys: &str, chars: &str) -> Seen {
    let c = parse_keys(keys).unwrap();
    let input = Kind::Key { code: keys::code(c.key).unwrap(), flags: keys::flags(&c.mods), chars: chars.into() };
    Seen { input, role: "text field".into(), name: "Subject".into(), ..Default::default() }
  }

  fn path(p: &[&str]) -> Vec<String> {
    p.iter().map(|s| s.to_string()).collect()
  }

  #[test]
  fn only_the_watched_app_is_recorded() {
    assert_eq!(rule(&press()), Action::Click { target: Target::new("button", "Save"), right: false });
    assert_eq!(rule(&Seen { input: Kind::Press { right: true }, ..press() }), Action::Click { target: Target::new("button", "Save"), right: true });
    // Another app, and this app's own bar.
    assert_eq!(rule(&Seen { whose: Whose::Other, ..press() }), Action::Nothing);
    assert_eq!(rule(&Seen { whose: Whose::Own, ..press() }), Action::Nothing);
    assert_eq!(rule(&Seen { whose: Whose::Other, ..key("a", "a") }), Action::Nothing);
    assert_eq!(rule(&Seen { whose: Whose::Own, ..key("esc", "") }), Action::Nothing);
    assert_eq!(rule(&Seen { whose: Whose::Other, input: Kind::Scroll, ..Default::default() }), Action::Nothing);
    assert_eq!(rule(&Seen { input: Kind::Scroll, ..Default::default() }), Action::Scroll);
    // A press where nothing can be named.
    assert_eq!(rule(&Seen { role: String::new(), name: String::new(), ..press() }), Action::Nothing);
  }

  #[test]
  fn a_menu_item_is_a_choice_and_the_menu_bar_is_nothing() {
    let bar = Seen { role: "menu".into(), name: "File".into(), menu_bar: true, ..press() };
    assert_eq!(rule(&bar), Action::Nothing);
    let item = Seen { role: "menu item".into(), name: "Export as PDF…".into(), menu: path(&["File", "Export as PDF…"]), ..press() };
    assert_eq!(rule(&item), Action::Menu { path: path(&["File", "Export as PDF…"]), keys: None });
    // One that only opens a submenu.
    assert_eq!(rule(&Seen { inert: true, ..item.clone() }), Action::Nothing);
    // Pressed on the bar, let go on the item: the same choice.
    assert_eq!(rule(&Seen { input: Kind::Release { moved: 120.0 }, ..item.clone() }), Action::Menu { path: path(&["File", "Export as PDF…"]), keys: None });
    // Let go where it was pressed: the press said it already.
    assert_eq!(rule(&Seen { input: Kind::Release { moved: 2.0 }, ..item }), Action::Nothing);
    // A menu that is not the menu bar's (a pop-up's, a context menu) cannot be chosen by a path: a click on its item.
    let popup = Seen { role: "menu item".into(), name: "Helvetica".into(), ..press() };
    assert_eq!(rule(&popup), Action::Click { target: Target::new("menu item", "Helvetica"), right: false });
  }

  #[test]
  fn a_shortcut_is_the_menu_item_it_stands_for() {
    let save = Seen { shortcut: Some(path(&["File", "Save…"])), ..key("cmd+s", "s") };
    assert_eq!(rule(&save), Action::Menu { path: path(&["File", "Save…"]), keys: Some("cmd+s".into()) });
    // No item has it: a key.
    let target = Some(Target::new("text field", "Subject"));
    assert_eq!(rule(&key("cmd+shift+k", "K")), Action::Key { keys: "cmd+shift+k".into(), target: target.clone() });
    assert_eq!(rule(&key("ctrl+a", "\u{1}")), Action::Key { keys: "ctrl+a".into(), target: target.clone() });
    // Keys that are not text.
    assert_eq!(rule(&key("enter", "\r")), Action::Key { keys: "enter".into(), target: target.clone() });
    assert_eq!(rule(&key("shift+tab", "\u{19}")), Action::Key { keys: "shift+tab".into(), target: target.clone() });
    assert_eq!(rule(&key("alt+left", "")), Action::Key { keys: "alt+left".into(), target });
    assert_eq!(rule(&Seen { role: String::new(), name: String::new(), ..key("esc", "\u{1b}") }), Action::Key { keys: "esc".into(), target: None });
  }

  #[test]
  fn typing_is_text_into_the_focused_field() {
    let field = Target::new("text field", "Subject");
    assert_eq!(rule(&key("h", "h")), Action::Text { chars: "h".into(), target: field.clone(), secure: false });
    // What the key typed, not the key: another layout, Shift, Option.
    assert_eq!(rule(&key("shift+h", "Р")), Action::Text { chars: "Р".into(), target: field.clone(), secure: false });
    assert_eq!(rule(&key("alt+2", "™")), Action::Text { chars: "™".into(), target: field.clone(), secure: false });
    assert_eq!(rule(&key("space", " ")), Action::Text { chars: " ".into(), target: field, secure: false });
    // A key that typed nothing, and typing with no field to name.
    assert_eq!(rule(&key("h", "")), Action::Nothing);
    assert_eq!(rule(&Seen { role: String::new(), name: String::new(), ..key("h", "h") }), Action::Nothing);
  }

  #[test]
  fn a_secret_is_typing_without_its_characters() {
    // The system's secure input is on: whatever the key was, it is not kept.
    let on = Seen { secure_input: true, ..key("h", "h") };
    assert_eq!(rule(&on), Action::Text { chars: String::new(), target: Target::new("text field", "Subject"), secure: true });
    // As the tap gives such a key: with neither its code nor its characters, whatever is held with it.
    let hidden = Seen { input: Kind::Key { code: HIDDEN_KEY, flags: keys::COMMAND, chars: String::new() }, secure_input: true, ..key("h", "") };
    assert_eq!(rule(&hidden), Action::Text { chars: String::new(), target: Target::new("text field", "Subject"), secure: true });
    // A password field, should its keys be seen at all.
    let password = Target { role: "password field".into(), name: "Password".into(), secure: true };
    let field = Seen { role: "password field".into(), name: "Password".into(), secure: true, ..key("h", "h") };
    assert_eq!(rule(&field), Action::Text { chars: String::new(), target: password.clone(), secure: true });
    assert_eq!(rule(&Seen { shortcut: Some(path(&["Edit", "Paste"])), ..Seen { role: "password field".into(), name: "Password".into(), secure: true, ..key("cmd+v", "v") } }), Action::Text { chars: String::new(), target: password.clone(), secure: true });
    // Return there is still Return, and a click into the field is a click.
    assert_eq!(rule(&Seen { secure_input: true, ..Seen { role: "password field".into(), name: "Password".into(), secure: true, ..key("enter", "") } }), Action::Key { keys: "enter".into(), target: Some(password.clone()) });
    assert_eq!(rule(&Seen { role: "password field".into(), name: "Password".into(), secure: true, ..press() }), Action::Click { target: password, right: false });
  }

  #[test]
  fn an_app_of_the_five_kinds_keeps_clicks_and_no_typing() {
    let line = Target::new("text area", "shell");
    let click = Action::Click { target: line.clone(), right: false };
    let menu = Action::Menu { path: path(&["Shell", "New Tab"]), keys: Some("cmd+t".into()) };
    let file = Action::File { panel: Panel::Open, name: Some("notes.txt".into()) };
    let typed = [
      Action::Text { chars: "hunter2".into(), target: line.clone(), secure: false },
      Action::Text { chars: String::new(), target: line.clone(), secure: true },
      Action::Key { keys: "enter".into(), target: Some(line.clone()) },
      Action::Key { keys: "ctrl+c".into(), target: None },
      Action::Scroll,
      Action::Drag { to: Some(line.clone()) },
    ];
    for a in [&click, &menu, &file] {
      assert_eq!(kept(a.clone(), Keeps::Clicks), *a);
      assert_eq!(kept(a.clone(), Keeps::All), *a);
      // A closed app, or a request that names none: nothing at all.
      assert_eq!(kept(a.clone(), Keeps::Nothing), Action::Nothing);
    }
    for a in typed {
      assert_eq!(kept(a.clone(), Keeps::Clicks), Action::Nothing, "{a:?}");
      assert_eq!(kept(a.clone(), Keeps::Nothing), Action::Nothing, "{a:?}");
      assert_eq!(kept(a.clone(), Keeps::All), a);
    }
    // What a key typed into a terminal becomes, from the tap to the step: nothing.
    let typed = Seen { role: "text area".into(), name: "shell".into(), ..key("h", "h") };
    assert_eq!(rule(&typed), Action::Text { chars: "h".into(), target: line, secure: false });
    assert_eq!(kept(rule(&typed), Keeps::Clicks), Action::Nothing);
    assert_eq!(kept(rule(&Seen { role: "text area".into(), ..key("enter", "\r") }), Keeps::Clicks), Action::Nothing);
    assert_eq!(kept(rule(&press()), Keeps::Clicks), Action::Click { target: Target::new("button", "Save"), right: false });
  }

  #[test]
  fn names_what_tree_has_no_word_for_by_its_role() {
    assert_eq!(plain_role("AXScrollArea"), "scroll area");
    assert_eq!(plain_role("AXImage"), "image");
    assert_eq!(plain_role("AXWebArea"), "web area");
    assert_eq!(plain_role(""), "");
  }

  #[test]
  fn a_press_that_ends_far_away_is_a_drag() {
    let up = |moved: f64| Seen { input: Kind::Release { moved }, role: "row".into(), name: "Archive".into(), ..Default::default() };
    // Three points apart: the click the press already was.
    assert_eq!(rule(&up(3.0)), Action::Nothing);
    assert_eq!(rule(&up(40.0)), Action::Drag { to: Some(Target::new("row", "Archive")) });
    // Let go over nothing that can be named, or outside the app.
    assert_eq!(rule(&Seen { role: String::new(), name: String::new(), ..up(40.0) }), Action::Drag { to: None });
    assert_eq!(rule(&Seen { whose: Whose::Other, ..up(40.0) }), Action::Nothing);
  }

  #[test]
  fn answering_an_open_or_save_panel_is_a_file_step() {
    let save = Seen { panel: Some(Panel::Save), default: true, file: Some("report.pdf".into()), ..press() };
    assert_eq!(rule(&save), Action::File { panel: Panel::Save, name: Some("report.pdf".into()) });
    // Another button of the panel is a click.
    assert_eq!(rule(&Seen { default: false, name: "New Folder".into(), ..save }), Action::Click { target: Target::new("button", "New Folder"), right: false });
    // Return while the keyboard is in the panel.
    let open = Seen { panel: Some(Panel::Open), ..key("enter", "\r") };
    assert_eq!(rule(&open), Action::File { panel: Panel::Open, name: None });
    assert_eq!(rule(&Seen { panel: Some(Panel::Open), ..key("down", "") }), Action::Key { keys: "down".into(), target: Some(Target::new("text field", "Subject")) });
  }
}
