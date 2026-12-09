//! The person shows an agent a task in one app of this Mac. A small bar above every window (window "computer-teach":
//! ui/teach.html, never in a picture) asks first — nothing is recorded before its Start — then shows the goal, the
//! steps so far, the microphone, Highlight, Done and Cancel. Highlight puts a frame-drawing window over the screen
//! (window "computer-highlight": ui/highlight.html); the framed place becomes a step with its words, its controls
//! and a picture. What the person does in an app an agent works in is kept here too, per app, until the hub takes it.
//! The hub drives all of it by polling (`teach.*`, `record.take`); the two windows have five commands of their own.
//! The same bar in a second mode is an agent's request for the person's hands (`ask.*`): who asks what, Done and
//! Can't, and what of their doing is told. No Start, no Highlight, no microphone; it stays until it is answered. One
//! demonstration or request at a time.

use std::collections::HashMap;
use std::sync::{Condvar, Mutex};
use std::time::{Duration, Instant};

use tauri::AppHandle;

use super::guard::{self, Keeps, Open};
use super::person::WORKING;
use super::record::{AppRef, Ask, AskApp, AskPoll, AskResult, AskState, Lesson, Poll, Recorder, Recording, Step, TeachState, TAKEOVER_STEPS};
use super::tree::{Bounds, Element};
use crate::pio::Rect;

pub const BAR: &str = "computer-teach";
pub const HIGHLIGHT: &str = "computer-highlight";
pub const BAR_SIZE: (f64, f64) = (460.0, 44.0);
/// The bar as a request for the person's hands: the request may take two lines, with what is told under it.
pub const ASK_SIZE: (f64, f64) = (560.0, 64.0);
/// The bar's gap from the top of the screen's usable part.
const BAR_TOP: f64 = 8.0;
/// A framed place's picture: its longest side.
pub const IMAGE_SIDE: u32 = 1280;
/// A piece of speech bigger than this (base64 characters) is not kept.
const MAX_PIECE: usize = 4 * 1024 * 1024;

fn overlap(a: Rect, b: Rect) -> f64 {
  let w = (a.x + a.w).min(b.x + b.w) - a.x.max(b.x);
  let h = (a.y + a.h).min(b.y + b.h) - a.y.max(b.y);
  if w > 0.0 && h > 0.0 {
    w * h
  } else {
    0.0
  }
}

/// The screen most of the app's window is on; the main one when it has no window on any.
pub fn screen_of(window: Option<Rect>, screens: &[Rect], main: Rect) -> Rect {
  let Some(w) = window else { return main };
  let mut best = (0.0, main);
  for s in screens {
    let shared = overlap(w, *s);
    if shared > best.0 {
      best = (shared, *s);
    }
  }
  best.1
}

/// The corner of a bar `width` wide: the top middle of the screen the app's window is on.
pub fn place(width: f64, window: Option<Rect>, screens: &[Rect], main: Rect) -> (f64, f64) {
  let s = screen_of(window, screens, main);
  (s.x + ((s.w - width) / 2.0).max(0.0), s.y + BAR_TOP)
}

/// What a frame the person drew holds.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct Framed {
  /// The controls it meets: role and name.
  pub controls: Vec<(String, String)>,
  /// Their names and values and the window's words there, in reading order.
  pub text: String,
}

/// The controls and words of a window that a frame meets (screen points). `elements`: the window's controls and its
/// texts, as `tree` lists them.
pub fn framed(frame: Bounds, elements: &[Element]) -> Framed {
  let rect = |b: &Bounds| Rect { x: b.x, y: b.y, w: b.width, h: b.height };
  let mut met: Vec<(&Element, Bounds)> = elements.iter().filter_map(|e| e.bounds.map(|b| (e, b))).filter(|(_, b)| overlap(rect(&frame), rect(b)) > 0.0).collect();
  let mut out = Framed::default();
  for (e, _) in &met {
    let control = (e.role.clone(), e.name.clone());
    if !matches!(e.role.as_str(), "text" | "heading") && !out.controls.contains(&control) {
      out.controls.push(control);
    }
  }
  // Line by line, as it reads: the tree's own order goes by the app's layout, not by the place on the screen.
  met.sort_by(|(_, a), (_, b)| ((a.y / 10.0).floor(), a.x).partial_cmp(&((b.y / 10.0).floor(), b.x)).unwrap_or(std::cmp::Ordering::Equal));
  let mut words: Vec<&str> = vec![];
  for (e, _) in &met {
    // What a switch stands at ("on") is not a word of the place.
    let value = e.value.as_deref().filter(|_| !matches!(e.role.as_str(), "checkbox" | "radio" | "switch" | "tab" | "disclosure"));
    for w in [Some(e.name.as_str()), value].into_iter().flatten() {
      if !w.is_empty() && !words.contains(&w) {
        words.push(w);
      }
    }
  }
  out.text = words.join(" ");
  out
}

/// The part of a window's picture a frame covers, as a base64 JPEG at most `max_side` pixels a side. `bytes`: the
/// window's picture; `window`: where the window is on the screen. None when the frame misses the window.
pub fn crop(bytes: &[u8], window: Bounds, frame: Bounds, max_side: u32) -> Option<String> {
  use base64::Engine;
  let x0 = frame.x.max(window.x);
  let y0 = frame.y.max(window.y);
  let x1 = (frame.x + frame.width).min(window.x + window.width);
  let y1 = (frame.y + frame.height).min(window.y + window.height);
  if x1 <= x0 || y1 <= y0 || window.width <= 0.0 || window.height <= 0.0 {
    return None;
  }
  let img = image::load_from_memory_with_format(bytes, image::ImageFormat::Jpeg).ok()?;
  // The picture's pixels a screen point: two on a Retina screen.
  let (sx, sy) = (img.width() as f64 / window.width, img.height() as f64 / window.height);
  let px = (((x0 - window.x) * sx).round() as u32).min(img.width());
  let py = (((y0 - window.y) * sy).round() as u32).min(img.height());
  let pw = (((x1 - x0) * sx).round() as u32).min(img.width() - px);
  let ph = (((y1 - y0) * sy).round() as u32).min(img.height() - py);
  if pw == 0 || ph == 0 {
    return None;
  }
  let part = img.crop_imm(px, py, pw, ph);
  let f = super::picture::scale_for(pw, ph, max_side);
  let part = if f < 1.0 {
    part.resize_exact(((pw as f64 * f).round() as u32).max(1), ((ph as f64 * f).round() as u32).max(1), image::imageops::FilterType::Triangle)
  } else {
    part
  };
  let mut jpeg = Vec::new();
  image::codecs::jpeg::JpegEncoder::new_with_quality(&mut jpeg, 70).encode_image(&part.to_rgb8()).ok()?;
  Some(base64::engine::general_purpose::STANDARD.encode(jpeg))
}

/// An app as `teach.begin` needs to know it.
#[derive(Clone, Debug, PartialEq)]
pub struct Found {
  pub id: String,
  pub name: String,
  pub version: Option<String>,
  pub running: bool,
}

/// May a demonstration begin in `app`? Its refusals are the socket's: `closed` and `read-only` by the app's lists
/// (`open`: the kinds the person opened; an app of the five kinds is not shown in even then: a terminal would give
/// a password away as plain typing), `refused` while another goes on, then the Mac's own state and the app's.
pub fn may_begin(app: &str, own: &str, open: &Open, going: bool, locked: bool, trusted: bool, lookup: impl Fn(&str) -> Option<Found>) -> Result<Found, String> {
  if app.is_empty() {
    return Err("refused: the call names no app".into());
  }
  let found = lookup(app);
  let name = found.as_ref().map(|f| f.name.clone()).unwrap_or_else(|| app.to_string());
  // As for an agent's act: a look-only app is not shown in either.
  guard::check_plain(app, &name, own, open, "a demonstration is not recorded in")?;
  if going {
    return Err("refused: a demonstration is already going on".into());
  }
  if locked {
    return Err("locked: the Mac is locked".into());
  }
  if !trusted {
    return Err("permission:accessibility: Accessibility is off for Piomio".into());
  }
  found.filter(|f| f.running).ok_or_else(|| format!("not-running: {name} is not running"))
}

/// What the bar shows of a demonstration.
#[derive(Clone, Debug, PartialEq)]
pub struct View {
  pub id: String,
  pub app: AppRef,
  pub goal: String,
  pub who: Option<String>,
  pub speech: bool,
  pub state: TeachState,
  pub steps: usize,
}

/// What the watch's look at a demonstration found.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Tick {
  /// Still up: look again.
  Going,
  /// This look cancelled it: the bar closes.
  Cancelled,
  /// It ended, or another one took its place.
  Gone,
}

/// What the person did in an app an agent works in, until the hub takes it.
struct Takeover {
  recorder: Recorder,
  last: Instant,
}

/// What the bar shows of a request for the person's hands.
#[derive(Clone, Debug, PartialEq)]
pub struct AskView {
  pub id: String,
  pub what: String,
  pub who: Option<String>,
  pub app: Option<AskApp>,
  /// What of the person's doing in the app is told, as it stood when the bar went up.
  pub keeps: Keeps,
  pub state: AskState,
}

#[derive(Default)]
struct Inner {
  /// The number the last demonstration ended on.
  seq: u64,
  lesson: Option<Lesson>,
  /// The number the last request for the person ended on.
  ask_seq: u64,
  ask: Option<Ask>,
  /// Bundle id (lowercase) → what the person did there.
  takeovers: HashMap<String, Takeover>,
}

impl Inner {
  fn seq(&self) -> u64 {
    self.lesson.as_ref().map_or(self.seq, Lesson::seq)
  }

  fn ask_seq(&self) -> u64 {
    self.ask.as_ref().map_or(self.ask_seq, Ask::seq)
  }

  /// A demonstration that was taken, or whose cancelling was said, is none; so is a request that was taken or
  /// withdrawn.
  fn settle(&mut self) {
    if self.lesson.as_ref().is_some_and(|l| l.state() == TeachState::Off) {
      self.seq = self.seq();
      self.lesson = None;
    }
    if self.ask.as_ref().is_some_and(|a| a.state() == AskState::Off) {
      self.ask_seq = self.ask_seq();
      self.ask = None;
    }
  }

  /// A request whose answer no hub came for gives way to what begins now.
  fn drop_stale_ask(&mut self, now: Instant) {
    if self.ask.as_ref().is_some_and(|a| !a.holds(now)) {
      self.ask_seq = self.ask_seq() + 1;
      self.ask = None;
    }
  }
}

/// This Mac's recordings: the one demonstration, and what the person did in the agents' apps. One at a time may
/// change them; a poll waits here for news.
#[derive(Default)]
pub struct Teaching {
  inner: Mutex<Inner>,
  news: Condvar,
}

impl Teaching {
  fn with<R>(&self, f: impl FnOnce(&mut Inner) -> R) -> R {
    let mut g = self.inner.lock().unwrap();
    let before = (g.seq(), g.ask_seq());
    let out = f(&mut g);
    if (g.seq(), g.ask_seq()) != before {
      self.news.notify_all();
    }
    out
  }

  fn lesson<R>(&self, f: impl FnOnce(&mut Lesson) -> R) -> Option<R> {
    self.with(|g| g.lesson.as_mut().map(f))
  }

  /// The bar goes up. Refused while another demonstration goes on or waits to be taken, and while a request waits
  /// for the person; one that was cancelled and that no hub asked about since gives way.
  pub fn begin(&self, id: String, app: AppRef, goal: String, who: Option<String>, speech: bool, now: Instant) -> Result<(), String> {
    self.with(|g| {
      if g.lesson.as_ref().is_some_and(Lesson::going) {
        return Err("refused: a demonstration is already going on".to_string());
      }
      if g.ask.as_ref().is_some_and(|a| a.holds(now)) {
        return Err("refused: busy: a request waits for the person on this Mac".to_string());
      }
      g.drop_stale_ask(now);
      g.seq = g.seq();
      g.lesson = Some(Lesson::new(id, app, goal, who, speech, g.seq, now));
      Ok(())
    })
  }

  pub fn going(&self) -> bool {
    self.lesson(|l| l.going()).unwrap_or(false)
  }

  pub fn state(&self) -> TeachState {
    self.lesson(|l| l.state()).unwrap_or(TeachState::Off)
  }

  pub fn view(&self) -> Option<View> {
    self.lesson(|l| View { id: l.id.clone(), app: l.app.clone(), goal: l.goal.clone(), who: l.who.clone(), speech: l.speech, state: l.state(), steps: l.actions() })
  }

  /// The app that is being recorded for a demonstration right now.
  pub fn recording(&self) -> Option<String> {
    self.lesson(|l| (l.state() == TeachState::On).then(|| l.app.id.clone())).flatten()
  }

  pub fn start(&self, at: u64) -> bool {
    self.lesson(|l| l.start(at)).unwrap_or(false)
  }

  pub fn finish(&self, at: u64) -> bool {
    self.lesson(|l| l.finish(at)).unwrap_or(false)
  }

  pub fn cancel(&self) -> bool {
    self.lesson(|l| l.cancel()).unwrap_or(false)
  }

  /// The watch's look at the demonstration `id`, every second.
  pub fn tick(&self, id: &str, now: Instant) -> Tick {
    self
      .lesson(|l| {
        if l.id != id || !l.going() {
          Tick::Gone
        } else if l.tick(now) {
          Tick::Cancelled
        } else {
          Tick::Going
        }
      })
      .unwrap_or(Tick::Gone)
  }

  /// A step of the demonstration, while it records. The count of the person's actions when this changed it.
  pub fn record(&self, f: impl FnOnce(&mut Recorder)) -> Option<usize> {
    self
      .lesson(|l| {
        let before = l.actions();
        l.record(f);
        (l.actions() != before).then(|| l.actions())
      })
      .flatten()
  }

  pub fn say(&self, text: &str, at: u64) -> bool {
    self.lesson(|l| l.say(text, at)).unwrap_or(false)
  }

  pub fn piece(&self, data: String, mime_type: String, duration_ms: u64, at: u64) -> bool {
    if data.is_empty() || data.len() > MAX_PIECE {
      return false;
    }
    self.lesson(|l| l.piece(data, mime_type, duration_ms, at)).unwrap_or(false)
  }

  pub fn image(&self, jpeg: String) -> Option<String> {
    self.lesson(|l| l.image(jpeg)).flatten()
  }

  /// `teach.poll`: what there is to say after `since`, waiting up to `wait` for it. Asking is what keeps a
  /// demonstration up.
  pub fn poll(&self, since: u64, wait: Duration) -> Poll {
    let mut g = self.inner.lock().unwrap();
    if let Some(l) = g.lesson.as_mut() {
      l.asked(Instant::now());
    }
    if g.seq() <= since {
      g = self.news.wait_timeout_while(g, wait, |g| g.seq() <= since).unwrap().0;
    }
    let poll = match g.lesson.as_mut() {
      Some(l) => {
        l.asked(Instant::now());
        l.poll()
      }
      None => Poll { seq: g.seq, state: TeachState::Off, steps: 0, speech: vec![] },
    };
    g.settle();
    poll
  }

  /// `teach.take`: the finished demonstration, once.
  pub fn take(&self) -> Option<Recording> {
    self.with(|g| {
      let taken = g.lesson.as_mut().and_then(Lesson::take);
      g.settle();
      taken
    })
  }

  /// A request for the person's hands: the bar goes up in its second mode. `refused: busy` while a demonstration or
  /// another request is up; an answer no hub came for gives way. `at`: Unix ms.
  #[allow(clippy::too_many_arguments)]
  pub fn ask_begin(&self, id: String, what: String, who: Option<String>, app: Option<AskApp>, keeps: Keeps, at: u64, now: Instant) -> Result<(), String> {
    self.with(|g| {
      if g.lesson.as_ref().is_some_and(Lesson::going) {
        return Err("refused: busy: a demonstration is going on on this Mac".to_string());
      }
      if g.ask.as_ref().is_some_and(|a| a.holds(now)) {
        return Err("refused: busy: another request waits for the person on this Mac".to_string());
      }
      g.drop_stale_ask(now);
      g.ask_seq = g.ask_seq();
      g.ask = Some(Ask::new(id, what, who, app, keeps, g.ask_seq, at, now));
      Ok(())
    })
  }

  pub fn ask_state(&self) -> AskState {
    self.with(|g| g.ask.as_ref().map_or(AskState::Off, Ask::state))
  }

  pub fn ask_view(&self) -> Option<AskView> {
    self.with(|g| g.ask.as_ref().map(|a| AskView { id: a.id.clone(), what: a.what.clone(), who: a.who.clone(), app: a.app.clone(), keeps: a.keeps(), state: a.state() }))
  }

  /// The app whose steps a request records right now: the one it names, while its bar is up.
  pub fn asked_app(&self) -> Option<String> {
    self.with(|g| g.ask.as_ref().filter(|a| a.waiting() && a.keeps() != Keeps::Nothing).and_then(|a| a.app.as_ref().map(|app| app.id.clone())))
  }

  /// Done (`done`) or Can't, pressed on the bar or said by the hub. False unless the bar was up.
  pub fn ask_answer(&self, done: bool, at: u64, now: Instant) -> bool {
    self.with(|g| g.ask.as_mut().is_some_and(|a| a.answer(done, at, now)))
  }

  /// The request is withdrawn, answered or not: its steps go. False when there was none.
  pub fn ask_cancel(&self) -> bool {
    self.with(|g| {
      let cancelled = g.ask.as_mut().is_some_and(Ask::cancel);
      g.settle();
      cancelled
    })
  }

  /// A step of the person's in the app a request names, while its bar is up. `keeps`: what may be kept of that app
  /// now.
  pub fn ask_record(&self, keeps: Keeps, f: impl FnOnce(&mut Recorder)) {
    self.with(|g| {
      if let Some(a) = g.ask.as_mut() {
        a.record(keeps, f);
      }
    })
  }

  /// `ask.poll`: what there is to say after `since`, waiting up to `wait` for it.
  pub fn ask_poll(&self, since: u64, wait: Duration) -> AskPoll {
    let mut g = self.inner.lock().unwrap();
    if g.ask_seq() <= since {
      g = self.news.wait_timeout_while(g, wait, |g| g.ask_seq() <= since).unwrap().0;
    }
    match g.ask.as_mut() {
      Some(a) => {
        a.asked(Instant::now());
        a.poll()
      }
      None => AskPoll { seq: g.ask_seq, state: AskState::Off, steps: 0 },
    }
  }

  /// `ask.take`: the answered request, once.
  pub fn ask_take(&self) -> Option<AskResult> {
    self.with(|g| {
      let taken = g.ask.as_mut().and_then(Ask::take);
      g.settle();
      taken
    })
  }

  /// A step of the person's in an app an agent works in. What they did there more than ten minutes ago, in any
  /// app, is dropped first. `clicks_only`: an app of the five kinds, where nothing typed is kept.
  pub fn took_over(&self, app: &str, now: Instant, clicks_only: bool, f: impl FnOnce(&mut Recorder)) {
    let mut g = self.inner.lock().unwrap();
    g.takeovers.retain(|_, t| now.duration_since(t.last) < WORKING);
    let t = g.takeovers.entry(app.to_lowercase()).or_insert_with(|| Takeover { recorder: if clicks_only { Recorder::clicks(TAKEOVER_STEPS) } else { Recorder::new(TAKEOVER_STEPS) }, last: now });
    f(&mut t.recorder);
    t.last = now;
  }

  /// `record.take`: what the person did in `app` since the last take.
  pub fn take_over(&self, app: &str, now: Instant) -> Vec<Step> {
    let mut g = self.inner.lock().unwrap();
    g.takeovers.retain(|_, t| now.duration_since(t.last) < WORKING);
    g.takeovers.remove(&app.to_lowercase()).map(|mut t| t.recorder.drain()).unwrap_or_default()
  }
}

/// The bar's Start: recording begins.
#[tauri::command]
pub fn computer_teach_start(app: AppHandle) {
  // Not from inside the window's own call: the answer goes first, the windows change after.
  #[cfg(target_os = "macos")]
  std::thread::spawn(move || native::start(&app));
  #[cfg(not(target_os = "macos"))]
  let _ = app;
}

/// The bar's Done ("done") and Cancel ("cancel"); as a request for the person's hands, its Done and Can't ("cannot").
#[tauri::command]
pub fn computer_teach_end(app: AppHandle, how: String) {
  #[cfg(target_os = "macos")]
  std::thread::spawn(move || {
    let _ = native::bar_end(&app, &how);
  });
  #[cfg(not(target_os = "macos"))]
  let _ = (app, how);
}

/// The bar's Highlight: the window to draw a frame in goes up (`on`), or away (Esc in it).
#[tauri::command]
pub fn computer_teach_highlight(app: AppHandle, on: bool) {
  #[cfg(target_os = "macos")]
  std::thread::spawn(move || native::highlight(&app, on));
  #[cfg(not(target_os = "macos"))]
  let _ = (app, on);
}

/// The frame the person drew, in points of the frame-drawing window.
#[tauri::command]
pub fn computer_teach_area(app: AppHandle, x: f64, y: f64, width: f64, height: f64) {
  #[cfg(target_os = "macos")]
  std::thread::spawn(move || native::area(&app, x, y, width, height));
  #[cfg(not(target_os = "macos"))]
  let _ = (app, x, y, width, height);
}

/// A piece of what the person said while the bar's microphone is on: base64 audio, kept for the hub's next poll.
#[tauri::command]
pub fn computer_teach_speech(app: AppHandle, data: String, mime_type: String, duration_ms: f64) {
  #[cfg(target_os = "macos")]
  native::speech(&app, data, mime_type, duration_ms);
  #[cfg(not(target_os = "macos"))]
  let _ = (app, data, mime_type, duration_ms);
}

#[cfg(target_os = "macos")]
pub use native::{ask_begin, ask_end, ask_poll, ask_take, begin, end, poll, record_take, say, steps, take};

#[cfg(target_os = "macos")]
mod native {
  use serde_json::{json, Value};
  use tauri::{AppHandle, Manager, WebviewUrl, WebviewWindowBuilder};

  use super::super::ax::{self, El};
  use super::super::live::{self, Computer};
  use super::super::person::unix_ms;
  use super::super::tree::{self, Opts};
  use super::super::{apps, picture, watch};
  use super::*;
  use crate::i18n::texts;
  use crate::pio::control::tidy;
  use crate::pio::work_area;

  fn rect((x, y, w, h): (f64, f64, f64, f64)) -> Rect {
    Rect { x, y, w, h }
  }

  /// The app's process and the window the person works in there, when it runs and shows one.
  fn window_of(app: &str) -> Option<(i32, Option<(apps::Window, El)>)> {
    let r = apps::find(app)?;
    Some((r.pid, El::app(r.pid).and_then(|el| apps::window(&el, None))))
  }

  /// The screen the app's window is on (the main one when no app is named, or it shows none), and the corner of a
  /// bar `width` wide there.
  fn stage(app: &AppHandle, of: Option<&str>, width: f64) -> (Rect, (f64, f64)) {
    let window = of.filter(|id| !id.is_empty()).and_then(window_of).and_then(|(_, w)| w).and_then(|(_, w)| w.frame()).map(rect);
    let screens: Vec<Rect> = app.available_monitors().unwrap_or_default().iter().map(work_area).collect();
    let main = app.primary_monitor().ok().flatten().map(|m| work_area(&m)).or(screens.first().copied()).unwrap_or(Rect { x: 0.0, y: 0.0, w: 1280.0, h: 800.0 });
    (screen_of(window, &screens, main), place(width, window, &screens, main))
  }

  /// Brings the app the person shows in to the front: pressing the bar took the keyboard from it.
  fn give_back(pid: i32) {
    use objc2_app_kit::{NSApplicationActivationOptions, NSRunningApplication};
    objc2::rc::autoreleasepool(|_| {
      if let Some(a) = NSRunningApplication::runningApplicationWithProcessIdentifier(pid) {
        a.activateWithOptions(NSApplicationActivationOptions::empty());
      }
    });
  }

  fn close(app: &AppHandle, label: &str) {
    if let Some(w) = app.get_webview_window(label) {
      let _ = w.destroy();
    }
  }

  /// Closes a window and waits a moment for it to be gone, so one of its name can open right away.
  fn clear(app: &AppHandle, label: &str) {
    close(app, label);
    for _ in 0..40 {
      if app.get_webview_window(label).is_none() {
        break;
      }
      std::thread::sleep(Duration::from_millis(50));
    }
  }

  fn close_all(app: &AppHandle) {
    *app.state::<Computer>().overlay.lock().unwrap() = None;
    close(app, HIGHLIGHT);
    close(app, BAR);
  }

  /// Tells the bar's page what changed.
  fn tell(app: &AppHandle, detail: Value) {
    if let Some(w) = app.get_webview_window(BAR) {
      let _ = w.eval(format!("window.piomioTeach && (Object.assign(window.piomioTeach, {detail}), window.dispatchEvent(new CustomEvent('piomio-teach')))"));
    }
  }

  /// The bar's count of steps.
  pub fn steps(app: &AppHandle, n: usize) {
    tell(app, json!({ "steps": n }));
  }

  /// What a page of the two windows starts with: its texts in the person's language, and where things stand.
  fn hello(page: &str, view: &View) -> String {
    let t = texts();
    let (goal, name) = (view.goal.as_str(), view.app.name.as_str());
    // A lesson the person began from the live view names no goal yet: the bar says only where.
    let ask = match (&view.who, goal.is_empty()) {
      (Some(who), false) => t.f("computer.teach.ask", &[("who", who), ("goal", goal), ("app", name)]),
      (Some(who), true) => t.f("computer.teach.askApp", &[("who", who), ("app", name)]),
      (None, false) => t.f("computer.teach.show", &[("goal", goal), ("app", name)]),
      (None, true) => t.f("computer.teach.showApp", &[("app", name)]),
    };
    let data = json!({
      "page": page,
      "lang": t.lang(),
      "state": view.state,
      "ask": ask,
      "goal": goal,
      "steps": view.steps,
      "speech": view.speech,
      "texts": {
        "start": t.t("computer.teach.start"),
        "steps": t.t("computer.teach.steps"),
        "highlight": t.t("computer.teach.highlight"),
        "done": t.t("computer.teach.done"),
        "cancel": t.t("computer.teach.cancel"),
        "mic": t.t("computer.teach.mic"),
        "frame": t.t("computer.teach.frame"),
      },
    });
    format!("window.piomioTeach = {data};")
  }

  /// What the bar's page starts with as a request for the person's hands: who asks what, and what of their doing
  /// in the app is told (nothing said when nothing is).
  fn hello_ask(view: &AskView) -> String {
    let t = texts();
    let ask = match &view.who {
      Some(who) => t.f("computer.ask.asks", &[("who", who), ("what", &view.what)]),
      None => t.f("computer.ask.plain", &[("what", &view.what)]),
    };
    let name = view.app.as_ref().map(|a| a.name.as_str()).unwrap_or("");
    let note = match (view.keeps, &view.who) {
      (Keeps::Nothing, _) => None,
      (Keeps::All, Some(who)) => Some(t.f("computer.ask.told", &[("who", who), ("app", name)])),
      (Keeps::All, None) => Some(t.f("computer.ask.toldPlain", &[("app", name)])),
      (Keeps::Clicks, Some(who)) => Some(t.f("computer.ask.clicks", &[("who", who), ("app", name)])),
      (Keeps::Clicks, None) => Some(t.f("computer.ask.clicksPlain", &[("app", name)])),
    };
    let data = json!({
      "page": "bar",
      "mode": "ask",
      "lang": t.lang(),
      "state": view.state,
      "ask": ask,
      "note": note,
      "texts": { "done": t.t("computer.ask.done"), "cannot": t.t("computer.ask.cannot") },
    });
    format!("window.piomioTeach = {data};")
  }

  /// The bar: above every window and on every desktop, never in a picture, and its buttons take the first click.
  fn open_bar(app: &AppHandle, view: &View) -> tauri::Result<()> {
    open_bar_of(app, Some(&view.app.id), hello("bar", view), BAR_SIZE)
  }

  fn open_bar_of(app: &AppHandle, of: Option<&str>, script: String, size: (f64, f64)) -> tauri::Result<()> {
    clear(app, BAR);
    let (_, (x, y)) = stage(app, of, size.0);
    WebviewWindowBuilder::new(app, BAR, WebviewUrl::App("teach.html".into()))
      .title("Piomio")
      .initialization_script(script)
      .transparent(true)
      .decorations(false)
      .shadow(false)
      .resizable(false)
      .always_on_top(true)
      .visible_on_all_workspaces(true)
      .skip_taskbar(true)
      .focused(false)
      .accept_first_mouse(true)
      .content_protected(true)
      .inner_size(size.0, size.1)
      .position(x, y)
      .on_navigation(crate::window::is_local)
      .build()?;
    Ok(())
  }

  /// `teach.begin`: the bar goes up and asks. Nothing is recorded before its Start.
  pub fn begin(app: &AppHandle, p: &Value) -> Result<Value, String> {
    let st = app.state::<Computer>();
    let text = |name: &str| p.get(name).and_then(Value::as_str).map(tidy).filter(|s| !s.is_empty());
    let id = p.get("app").and_then(Value::as_str).unwrap_or("");
    let open = st.limits.get();
    let lookup = |id: &str| apps::one(id, &st.own, &open).map(|a| Found { id: a.id, name: a.name, version: a.version, running: a.running });
    let found = may_begin(id, &st.own, &open, st.teach.going(), live::locked(), ax::trusted(), lookup)?;
    // The tap that sees the person's input: without it there is nothing to record.
    if !watch::start(app) {
      return Err("permission:accessibility: Piomio cannot see the mouse and keyboard on this Mac yet".into());
    }
    let mut bytes = [0u8; 8];
    getrandom::fill(&mut bytes).map_err(|e| format!("refused: {e}"))?;
    let lesson: String = bytes.iter().map(|b| format!("{b:02x}")).collect();
    let speech = p.get("speech").and_then(Value::as_bool).unwrap_or(false);
    let of = AppRef { id: found.id, name: found.name, version: found.version };
    st.teach.begin(lesson.clone(), of, text("goal").unwrap_or_default(), text("who"), speech, Instant::now())?;
    let view = st.teach.view().ok_or("refused: the demonstration did not begin")?;
    if let Err(e) = open_bar(app, &view) {
      st.teach.cancel();
      return Err(format!("refused: the bar did not open: {e}"));
    }
    let (app, id) = (app.clone(), lesson.clone());
    std::thread::Builder::new().name("computer-teach".into()).spawn(move || watch_over(&app, &id)).map_err(|e| format!("refused: {e}"))?;
    Ok(json!({ "id": lesson }))
  }

  /// Every second: a bar nobody starts, or a demonstration no hub asks about, comes down by itself.
  fn watch_over(app: &AppHandle, id: &str) {
    loop {
      std::thread::sleep(Duration::from_secs(1));
      match app.state::<Computer>().teach.tick(id, Instant::now()) {
        Tick::Going => {}
        Tick::Cancelled => {
          watch::lesson(false);
          close_all(app);
          return;
        }
        Tick::Gone => return,
      }
    }
  }

  /// The bar's Start: the recording begins with the app and the window the person is in, and the app comes forward.
  pub fn start(app: &AppHandle) {
    let st = app.state::<Computer>();
    let at = unix_ms();
    if !st.teach.start(at) {
      return;
    }
    let Some(view) = st.teach.view() else { return };
    let found = window_of(&view.app.id);
    if let Some((_, Some((w, _)))) = &found {
      st.teach.record(|r| r.window(&w.title, at));
    }
    watch::lesson(true);
    tell(app, json!({ "state": "on", "steps": 0 }));
    if let Some((pid, _)) = found {
      give_back(pid);
    }
  }

  /// A button of the bar that ends what it is up for: a demonstration's Done and Cancel, or, as a request for the
  /// person's hands, its Done and Can't. Only the bar's own press answers a request this way: the hub's `teach.end`
  /// never does.
  pub fn bar_end(app: &AppHandle, how: &str) -> Result<(), String> {
    if app.state::<Computer>().teach.ask_state() == AskState::Waiting {
      return if matches!(how, "done" | "cannot") { ask_end(app, how) } else { Err("refused: how is done or cannot".into()) };
    }
    end(app, how)
  }

  /// `teach.end` and the bar's Done and Cancel. Done before Start has nothing to hand over: it cancels.
  pub fn end(app: &AppHandle, how: &str) -> Result<(), String> {
    if how != "done" && how != "cancel" {
      return Err("refused: how is done or cancel".into());
    }
    let st = app.state::<Computer>();
    let state = st.teach.state();
    if !matches!(state, TeachState::Ask | TeachState::On) {
      return Err("refused: no demonstration is going on".into());
    }
    if how == "done" && state == TeachState::On {
      // What the tap saw until now, and what the last field typed into holds.
      watch::flush();
      watch::lesson(false);
      st.teach.finish(unix_ms());
    } else {
      watch::lesson(false);
      st.teach.cancel();
    }
    close_all(app);
    Ok(())
  }

  /// The bar's Highlight: a window over the app's screen to draw a frame in; Esc there takes it away again.
  pub fn highlight(app: &AppHandle, on: bool) {
    let st = app.state::<Computer>();
    let Some(view) = st.teach.view().filter(|v| v.state == TeachState::On) else { return };
    if !on {
      *st.overlay.lock().unwrap() = None;
      close(app, HIGHLIGHT);
      if let Some((pid, _)) = window_of(&view.app.id) {
        give_back(pid);
      }
      return;
    }
    if st.overlay.lock().unwrap().is_some() {
      return;
    }
    clear(app, HIGHLIGHT);
    let (screen, _) = stage(app, Some(&view.app.id), BAR_SIZE.0);
    let built = WebviewWindowBuilder::new(app, HIGHLIGHT, WebviewUrl::App("highlight.html".into()))
      .title("Piomio")
      .initialization_script(hello("highlight", &view))
      .transparent(true)
      .decorations(false)
      .shadow(false)
      .resizable(false)
      .always_on_top(true)
      .skip_taskbar(true)
      // It takes the keyboard: Esc leaves.
      .focused(true)
      .accept_first_mouse(true)
      .content_protected(true)
      .inner_size(screen.w, screen.h)
      .position(screen.x, screen.y)
      .on_navigation(crate::window::is_local)
      .build();
    match built {
      Ok(w) => {
        *st.overlay.lock().unwrap() = Some(screen);
        let _ = w.set_focus();
      }
      Err(e) => eprintln!("piomio: the frame-drawing window: {e}"),
    }
  }

  /// The person drew a frame: what the app's window shows there becomes a step. Only the app's own window is looked
  /// at and pictured, whatever else the frame is over.
  pub fn area(app: &AppHandle, x: f64, y: f64, width: f64, height: f64) {
    let st = app.state::<Computer>();
    let at = unix_ms();
    let screen = st.overlay.lock().unwrap().take();
    close(app, HIGHLIGHT);
    let Some(view) = st.teach.view().filter(|v| v.state == TeachState::On) else { return };
    let Some((pid, window)) = window_of(&view.app.id) else { return };
    if let (Some(screen), Some((w, win))) = (screen, window) {
      let ok = [x, y, width, height].iter().all(|v| v.is_finite()) && width >= 4.0 && height >= 4.0;
      if let (true, Some(area)) = (ok, win.frame().map(rect)) {
        let frame = Bounds { x: screen.x + x, y: screen.y + y, width, height };
        if overlap(Rect { x: frame.x, y: frame.y, w: frame.width, h: frame.height }, area) > 0.0 {
          // The window's controls, then its words: two kinds of look at the same tree.
          let mut elements = vec![];
          for role in [None, Some("text"), Some("heading")] {
            elements.extend(tree::flatten(&win, &Opts { max: tree::MAX_MAX, role: role.map(str::to_string), name: None }, 1).elements);
          }
          let found = framed(frame, &elements);
          let bounds = Bounds { x: area.x, y: area.y, width: area.w, height: area.h };
          // Without Screen Recording, or with the window minimized, the step has no picture.
          let picture = if w.minimized { None } else { picture::shoot_window(w.id).ok().and_then(|bytes| crop(&bytes, bounds, frame, IMAGE_SIDE)) };
          let image = picture.and_then(|jpeg| st.teach.image(jpeg));
          if let Some(n) = st.teach.record(|r| r.highlight(&found.text, found.controls, image.as_deref(), at)) {
            steps(app, n);
          }
        }
      }
    }
    give_back(pid);
  }

  /// A piece of speech from the bar's page.
  pub fn speech(app: &AppHandle, data: String, mime_type: String, duration_ms: f64) {
    let ms = if duration_ms.is_finite() { duration_ms.clamp(0.0, 120_000.0) as u64 } else { 0 };
    let mime: String = mime_type.chars().take(100).collect();
    app.state::<Computer>().teach.piece(data, mime, ms, unix_ms().saturating_sub(ms));
  }

  /// `teach.poll`.
  pub fn poll(app: &AppHandle, p: &Value) -> Result<Value, String> {
    let since = p.get("since").and_then(Value::as_u64).unwrap_or(0);
    serde_json::to_value(app.state::<Computer>().teach.poll(since, Duration::from_secs(1))).map_err(|e| e.to_string())
  }

  /// `teach.say`: the hub's words for a piece of speech, placed by when it began.
  pub fn say(app: &AppHandle, p: &Value) -> Result<Value, String> {
    let text = p.get("text").and_then(Value::as_str).unwrap_or("");
    let at = p.get("at").and_then(Value::as_f64).filter(|n| n.is_finite() && *n >= 0.0).map(|n| n as u64).unwrap_or_else(unix_ms);
    if app.state::<Computer>().teach.say(text, at) {
      Ok(Value::Null)
    } else {
      Err("refused: no demonstration is going on".into())
    }
  }

  /// `teach.take`.
  pub fn take(app: &AppHandle) -> Result<Value, String> {
    let taken = app.state::<Computer>().teach.take().ok_or("refused: nothing to take")?;
    serde_json::to_value(taken).map_err(|e| e.to_string())
  }

  /// `record.take`: what the person did in an app an agent works in, since the last take.
  pub fn record_take(app: &AppHandle, p: &Value) -> Result<Value, String> {
    let st = app.state::<Computer>();
    let id = p.get("app").and_then(Value::as_str).filter(|s| !s.is_empty()).ok_or("refused: the call names no app")?;
    guard::check(id, &apps::name_of(id), &st.own, false, &st.limits.get())?;
    // What the tap saw until now, and what the last field typed into holds.
    watch::flush();
    Ok(json!({ "steps": st.teach.take_over(id, Instant::now()) }))
  }

  /// `ask.begin`: the bar goes up as a request for the person's hands, and stays until it is answered. The app it
  /// names may be closed to agents, or not run, or there may be none: what the person does is recorded only in a
  /// named app agents may at least look at (in one of the five kinds: clicks, never typing).
  pub fn ask_begin(app: &AppHandle, p: &Value) -> Result<Value, String> {
    let st = app.state::<Computer>();
    let text = |name: &str| p.get(name).and_then(Value::as_str).map(tidy).filter(|s| !s.is_empty());
    let what = text("what").ok_or("refused: ask.begin takes what: the request, in one line")?;
    let of = text("app").map(|id| match apps::find(&id) {
      Some(r) => AskApp { id: r.id, name: r.name },
      None => AskApp { name: apps::name_of(&id), id },
    });
    let keeps = guard::keeps(of.as_ref().map(|a| a.id.as_str()), &st.own, &st.limits.get());
    let mut bytes = [0u8; 8];
    getrandom::fill(&mut bytes).map_err(|e| format!("refused: {e}"))?;
    let id: String = bytes.iter().map(|b| format!("{b:02x}")).collect();
    st.teach.ask_begin(id.clone(), what, text("who"), of, keeps, unix_ms(), Instant::now())?;
    let view = st.teach.ask_view().ok_or("refused: the request did not begin")?;
    if let Err(e) = open_bar_of(app, view.app.as_ref().map(|a| a.id.as_str()), hello_ask(&view), ASK_SIZE) {
      st.teach.ask_cancel();
      return Err(format!("refused: the bar did not open: {e}"));
    }
    // The tap that sees the person's input, only where something of it is kept: without it (no Accessibility yet)
    // the request still stands, and its answer comes with no steps.
    if keeps != Keeps::Nothing {
      watch::start(app);
      watch::ask(true);
    }
    Ok(json!({ "id": id }))
  }

  /// `ask.poll`.
  pub fn ask_poll(app: &AppHandle, p: &Value) -> Result<Value, String> {
    let since = p.get("since").and_then(Value::as_u64).unwrap_or(0);
    serde_json::to_value(app.state::<Computer>().teach.ask_poll(since, Duration::from_secs(1))).map_err(|e| e.to_string())
  }

  /// `ask.end`, and the bar's Done and Can't: "done" / "cannot" answer the request as the person's press does
  /// (the hub says so when they answered in the chat), "cancel" withdraws it with what was recorded. With no
  /// request up, nothing happens.
  pub fn ask_end(app: &AppHandle, how: &str) -> Result<(), String> {
    if !matches!(how, "done" | "cannot" | "cancel") {
      return Err("refused: how is done, cannot or cancel".into());
    }
    let st = app.state::<Computer>();
    let up = st.teach.ask_state() == AskState::Waiting;
    if how == "cancel" {
      st.teach.ask_cancel();
    } else if up {
      // What the tap saw until now, and what the last field typed into holds.
      watch::flush();
      st.teach.ask_answer(how == "done", unix_ms(), Instant::now());
    }
    if up {
      watch::ask(false);
      close(app, BAR);
    }
    Ok(())
  }

  /// `ask.take`.
  pub fn ask_take(app: &AppHandle) -> Result<Value, String> {
    let taken = app.state::<Computer>().teach.ask_take().ok_or("refused: nothing to take: the person has not answered")?;
    serde_json::to_value(taken).map_err(|e| e.to_string())
  }
}

#[cfg(test)]
mod tests {
  use super::*;

  const MAIN: Rect = Rect { x: 0.0, y: 25.0, w: 1440.0, h: 875.0 };
  const SECOND: Rect = Rect { x: 1440.0, y: 0.0, w: 1920.0, h: 1080.0 };

  #[test]
  fn the_bar_sits_at_the_top_middle_of_the_apps_screen() {
    let both = [MAIN, SECOND];
    let place = |window: Option<Rect>, screens: &[Rect], main: Rect| place(BAR_SIZE.0, window, screens, main);
    assert_eq!(place(Some(Rect { x: 200.0, y: 100.0, w: 800.0, h: 600.0 }), &both, MAIN), (490.0, 33.0));
    // A window on the second screen.
    assert_eq!(place(Some(Rect { x: 1600.0, y: 100.0, w: 800.0, h: 600.0 }), &both, MAIN), (2170.0, 8.0));
    // Across the edge between the two: the screen most of it is on.
    assert_eq!(place(Some(Rect { x: 1300.0, y: 100.0, w: 800.0, h: 600.0 }), &both, MAIN), (2170.0, 8.0));
    assert_eq!(place(Some(Rect { x: 1000.0, y: 100.0, w: 800.0, h: 600.0 }), &both, MAIN), (490.0, 33.0));
    // Partly off the screen's edge, with no screen there.
    assert_eq!(place(Some(Rect { x: -300.0, y: 100.0, w: 800.0, h: 600.0 }), &[MAIN], MAIN), (490.0, 33.0));
    // No window, or one on no screen: the main screen.
    assert_eq!(place(None, &both, MAIN), (490.0, 33.0));
    assert_eq!(place(Some(Rect { x: 9000.0, y: 100.0, w: 800.0, h: 600.0 }), &both, SECOND), (2170.0, 8.0));
    // A screen narrower than the bar: its left edge.
    let narrow = Rect { x: 100.0, y: 0.0, w: 400.0, h: 300.0 };
    assert_eq!(place(None, &[narrow], narrow), (100.0, 8.0));
  }

  fn el(role: &str, name: &str, value: Option<&str>, b: (f64, f64, f64, f64)) -> Element {
    Element { role: role.into(), name: name.into(), value: value.map(str::to_string), enabled: true, bounds: Some(Bounds { x: b.0, y: b.1, width: b.2, height: b.3 }), ..Default::default() }
  }

  #[test]
  fn a_frame_holds_the_controls_and_words_it_meets() {
    let elements = vec![
      el("button", "Pay", None, (300.0, 400.0, 80.0, 30.0)),
      el("text field", "Amount", Some("1 200"), (100.0, 400.0, 150.0, 30.0)),
      el("checkbox", "Remember", Some("on"), (100.0, 440.0, 150.0, 20.0)),
      el("button", "Cancel", None, (300.0, 600.0, 80.0, 30.0)),
      Element { role: "password field".into(), name: "Card code".into(), secure: true, bounds: Some(Bounds { x: 100.0, y: 470.0, width: 150.0, height: 30.0 }), ..Default::default() },
      Element { role: "button".into(), name: "Nowhere".into(), ..Default::default() },
      el("text", "Total due", None, (100.0, 360.0, 150.0, 20.0)),
      el("text", "Thanks", None, (100.0, 700.0, 150.0, 20.0)),
      el("row", "Total due", None, (90.0, 355.0, 300.0, 30.0)),
    ];
    let f = framed(Bounds { x: 80.0, y: 350.0, width: 320.0, height: 160.0 }, &elements);
    assert_eq!(
      f.controls,
      vec![
        ("button".to_string(), "Pay".to_string()),
        ("text field".to_string(), "Amount".to_string()),
        ("checkbox".to_string(), "Remember".to_string()),
        ("password field".to_string(), "Card code".to_string()),
        ("row".to_string(), "Total due".to_string()),
      ]
    );
    // Top to bottom, left to right; the same words once; a switch's "on" is not a word of the place.
    assert_eq!(f.text, "Total due Amount 1 200 Pay Remember Card code");
    // A frame that only touches a control's edge does not meet it; one over nothing holds nothing.
    assert_eq!(framed(Bounds { x: 380.0, y: 300.0, width: 50.0, height: 50.0 }, &elements), Framed::default());
    assert_eq!(framed(Bounds { x: 2000.0, y: 0.0, width: 50.0, height: 50.0 }, &elements), Framed::default());
  }

  fn jpeg(w: u32, h: u32) -> Vec<u8> {
    let mut out = Vec::new();
    image::codecs::jpeg::JpegEncoder::new_with_quality(&mut out, 80).encode_image(&image::DynamicImage::new_rgb8(w, h).to_rgb8()).unwrap();
    out
  }

  fn size(b64: &str) -> (u32, u32) {
    use base64::Engine;
    let bytes = base64::engine::general_purpose::STANDARD.decode(b64).unwrap();
    let img = image::load_from_memory_with_format(&bytes, image::ImageFormat::Jpeg).unwrap();
    (img.width(), img.height())
  }

  #[test]
  fn a_frames_picture_is_its_part_of_the_windows() {
    // A 200×100-point window at (100, 50), pictured at two pixels a point.
    let window = Bounds { x: 100.0, y: 50.0, width: 200.0, height: 100.0 };
    let pic = jpeg(400, 200);
    let inside = crop(&pic, window, Bounds { x: 150.0, y: 75.0, width: 100.0, height: 50.0 }, 1280).unwrap();
    assert_eq!(size(&inside), (200, 100));
    // Past the window's edge: only what is the window's.
    let over = crop(&pic, window, Bounds { x: 250.0, y: 100.0, width: 400.0, height: 400.0 }, 1280).unwrap();
    assert_eq!(size(&over), (100, 100));
    // Never bigger than asked.
    let small = crop(&pic, window, Bounds { x: 0.0, y: 0.0, width: 1000.0, height: 1000.0 }, 100).unwrap();
    assert_eq!(size(&small), (100, 50));
    // Beside the window, or not a picture at all.
    assert_eq!(crop(&pic, window, Bounds { x: 400.0, y: 50.0, width: 100.0, height: 50.0 }, 1280), None);
    assert_eq!(crop(b"not a picture", window, window, 1280), None);
  }

  const OWN: &str = "ai.piomio.app";

  fn lookup(id: &str) -> Option<Found> {
    let found = |name: &str, running: bool| Some(Found { id: id.to_string(), name: name.to_string(), version: Some("1.0".into()), running });
    match id {
      "com.apple.TextEdit" => found("TextEdit", true),
      "com.apple.mail" => found("Mail", false),
      "com.apple.Terminal" => found("Terminal", true),
      "com.apple.Safari" => found("Safari", true),
      _ => None,
    }
  }

  #[test]
  fn a_demonstration_begins_only_where_agents_may_work() {
    let begin = |app: &str, going: bool, locked: bool, trusted: bool| may_begin(app, OWN, &Open::default(), going, locked, trusted, lookup);
    assert_eq!(begin("com.apple.TextEdit", false, false, true).map(|f| f.name), Ok("TextEdit".to_string()));
    // Closed apps are never recorded; look-only apps are not taught in.
    assert_eq!(begin("com.apple.Terminal", false, false, true), Err("closed: Terminal is closed to agents (terminal)".into()));
    assert_eq!(begin(OWN, false, false, true), Err(format!("closed: {OWN} is closed to agents (self)")));
    assert_eq!(begin("com.apple.Safari", false, false, true), Err("read-only: agents only look at Safari".into()));
    // One at a time.
    assert_eq!(begin("com.apple.TextEdit", true, false, true), Err("refused: a demonstration is already going on".into()));
    assert_eq!(begin("com.apple.TextEdit", false, true, true), Err("locked: the Mac is locked".into()));
    assert_eq!(begin("com.apple.TextEdit", false, false, false), Err("permission:accessibility: Accessibility is off for Piomio".into()));
    assert_eq!(begin("com.apple.mail", false, false, true), Err("not-running: Mail is not running".into()));
    assert_eq!(begin("com.example.none", false, false, true), Err("not-running: com.example.none is not running".into()));
    assert_eq!(begin("", false, false, true), Err("refused: the call names no app".into()));
    // An app of the five kinds the person opened is still not shown in: its typing may be a password's.
    let opened = |app: &str| may_begin(app, OWN, &Open::all(), false, false, true, lookup);
    assert_eq!(opened("com.apple.Terminal"), Err("refused: a demonstration is not recorded in Terminal (terminals)".into()));
    assert_eq!(opened("com.apple.Safari"), Err("refused: a demonstration is not recorded in Safari (browsers)".into()));
    assert_eq!(opened(OWN), Err(format!("closed: {OWN} is closed to agents (self)")));
    assert_eq!(opened("com.apple.TextEdit").map(|f| f.name), Ok("TextEdit".to_string()));
  }

  fn textedit() -> AppRef {
    AppRef { id: "com.apple.TextEdit".into(), name: "TextEdit".into(), version: None }
  }

  #[test]
  fn one_demonstration_at_a_time() {
    let t = Teaching::default();
    let now = Instant::now();
    assert_eq!(t.state(), TeachState::Off);
    assert_eq!(t.poll(0, Duration::from_millis(5)).state, TeachState::Off);
    t.begin("a".into(), textedit(), "show".into(), None, false, now).unwrap();
    assert_eq!(t.begin("b".into(), textedit(), "show".into(), None, false, now), Err("refused: a demonstration is already going on".into()));
    assert_eq!(t.recording(), None);
    assert!(t.start(1_000));
    assert_eq!(t.recording().as_deref(), Some("com.apple.TextEdit"));
    // Only what changes the count of the person's actions says so.
    assert_eq!(t.record(|r| r.window("Untitled", 1_000)), None);
    assert_eq!(t.record(|r| r.scroll(1_500)), Some(1));
    assert!(t.finish(2_000));
    // Done and not yet taken: still no other.
    assert!(t.begin("b".into(), textedit(), "show".into(), None, false, now).is_err());
    assert_eq!(t.take().map(|r| r.steps.len()), Some(3));
    assert_eq!(t.take(), None);
    assert_eq!(t.state(), TeachState::Off);
    // The next one's numbers go on from the last one's.
    let before = t.poll(0, Duration::from_millis(5)).seq;
    t.begin("b".into(), textedit(), "show".into(), None, false, now).unwrap();
    let p = t.poll(before, Duration::from_millis(5));
    assert!(p.seq > before);
    assert_eq!(p.state, TeachState::Ask);
    // Cancelled: said once, then none; and one that nobody heard of gives way to the next.
    assert!(t.cancel());
    assert_eq!(t.poll(0, Duration::from_millis(5)).state, TeachState::Cancelled);
    assert_eq!(t.poll(0, Duration::from_millis(5)).state, TeachState::Off);
    t.begin("c".into(), textedit(), "show".into(), None, false, now).unwrap();
    t.cancel();
    t.begin("d".into(), textedit(), "show".into(), None, false, now).unwrap();
    assert_eq!(t.view().map(|v| (v.id, v.state)), Some(("d".to_string(), TeachState::Ask)));
    assert_eq!(t.tick("c", now), Tick::Gone);
    assert_eq!(t.tick("d", now), Tick::Going);
    assert_eq!(t.tick("d", now + Duration::from_secs(120)), Tick::Cancelled);
    assert_eq!(t.tick("d", now + Duration::from_secs(121)), Tick::Gone);
  }

  #[test]
  fn a_poll_waits_for_news() {
    let t = std::sync::Arc::new(Teaching::default());
    t.begin("a".into(), textedit(), "show".into(), None, true, Instant::now()).unwrap();
    let seq = t.poll(0, Duration::from_millis(5)).seq;
    // Nothing new: it answers when its wait is over, with the same number.
    let began = Instant::now();
    assert_eq!(t.poll(seq, Duration::from_millis(60)).seq, seq);
    assert!(began.elapsed() >= Duration::from_millis(50));
    // News ends the wait.
    let t2 = t.clone();
    let waiting = std::thread::spawn(move || t2.poll(seq, Duration::from_secs(5)));
    std::thread::sleep(Duration::from_millis(50));
    t.start(1);
    let p = waiting.join().unwrap();
    assert_eq!(p.state, TeachState::On);
    assert!(p.seq > seq);
    // A piece of speech is news too, and too big a piece is not kept.
    assert!(t.piece("AAAA".into(), "audio/mp4".into(), 10, 5));
    assert!(!t.piece("A".repeat(MAX_PIECE + 1), "audio/mp4".into(), 10, 5));
    assert_eq!(t.poll(p.seq, Duration::from_millis(5)).speech.len(), 1);
  }

  #[test]
  fn what_the_person_did_in_an_agents_app_is_kept_per_app_for_ten_minutes() {
    let t = Teaching::default();
    let t0 = Instant::now();
    t.took_over("com.apple.Mail", t0, false, |r| r.scroll(1));
    t.took_over("com.apple.mail", t0 + Duration::from_secs(60), false, |r| r.click(crate::computer::record::Target::new("button", "Reply"), false, 2));
    t.took_over("com.apple.Notes", t0 + Duration::from_secs(60), false, |r| r.scroll(3));
    assert_eq!(t.take_over("com.apple.MAIL", t0 + Duration::from_secs(61)).len(), 2);
    assert_eq!(t.take_over("com.apple.mail", t0 + Duration::from_secs(62)), vec![]);
    // Ten minutes after the last of it, it is gone.
    assert_eq!(t.take_over("com.apple.notes", t0 + Duration::from_secs(60) + WORKING), vec![]);
    // No demonstration is touched by any of this.
    assert_eq!(t.state(), TeachState::Off);
  }

  fn mail() -> Option<AskApp> {
    Some(AskApp { id: "com.apple.mail".into(), name: "Mail".into() })
  }

  fn ask(t: &Teaching, id: &str, now: Instant) -> Result<(), String> {
    t.ask_begin(id.into(), "enter the code".into(), Some("Ada".into()), mail(), Keeps::All, 1_000, now)
  }

  #[test]
  fn one_request_or_demonstration_at_a_time() {
    let t = Teaching::default();
    let now = Instant::now();
    assert_eq!(t.ask_state(), AskState::Off);
    assert_eq!(t.ask_poll(0, Duration::from_millis(5)), AskPoll { seq: 0, state: AskState::Off, steps: 0 });
    assert_eq!(t.ask_take(), None);
    assert!(!t.ask_cancel());
    ask(&t, "a", now).unwrap();
    // Busy with a request: no second one, and no demonstration.
    assert_eq!(ask(&t, "b", now), Err("refused: busy: another request waits for the person on this Mac".into()));
    assert_eq!(t.begin("l".into(), textedit(), "show".into(), None, false, now), Err("refused: busy: a request waits for the person on this Mac".into()));
    assert_eq!(t.ask_view().map(|v| (v.id, v.state, v.keeps)), Some(("a".to_string(), AskState::Waiting, Keeps::All)));
    assert_eq!(t.asked_app().as_deref(), Some("com.apple.mail"));
    // Hours later it still holds the Mac: the bar has no time limit.
    assert!(ask(&t, "b", now + Duration::from_secs(5 * 3600)).is_err());
    // Answered and not yet taken: still busy, and nothing more is recorded.
    assert!(t.ask_answer(true, 2_000, now));
    assert!(!t.ask_answer(false, 2_100, now));
    assert_eq!(t.asked_app(), None);
    assert!(ask(&t, "b", now + Duration::from_secs(60)).is_err());
    assert!(t.begin("l".into(), textedit(), "show".into(), None, false, now + Duration::from_secs(60)).is_err());
    let taken = t.ask_take().unwrap();
    assert_eq!((taken.id.as_str(), taken.state), ("a", AskState::Done));
    assert_eq!(t.ask_take(), None);
    assert_eq!(t.ask_state(), AskState::Off);
    // Busy with a demonstration: no request, from the bar's going up until the recording is taken.
    t.begin("l".into(), textedit(), "show".into(), None, false, now).unwrap();
    assert_eq!(ask(&t, "b", now), Err("refused: busy: a demonstration is going on on this Mac".into()));
    t.start(1);
    t.finish(2);
    assert!(ask(&t, "b", now).is_err());
    t.take().unwrap();
    ask(&t, "b", now).unwrap();
    // The next request's numbers go on from the last one's.
    let p = t.ask_poll(0, Duration::from_millis(5));
    assert_eq!(p.state, AskState::Waiting);
    assert!(p.seq > 2);
    // Withdrawn: off at once, and the Mac is free.
    assert!(t.ask_cancel());
    assert_eq!(t.ask_poll(p.seq, Duration::from_millis(5)).state, AskState::Off);
    t.begin("m".into(), textedit(), "show".into(), None, false, now).unwrap();
  }

  #[test]
  fn an_answer_no_hub_comes_for_gives_way() {
    let t = Teaching::default();
    let now = Instant::now();
    ask(&t, "a", now).unwrap();
    t.ask_record(Keeps::All, |r| r.scroll(1_500));
    t.ask_answer(false, 2_000, now);
    let seq = t.ask_poll(0, Duration::from_millis(5)).seq;
    // Two minutes after the last time a hub asked: the next request takes its place, and its numbers go on.
    let later = Instant::now() + Duration::from_secs(121);
    ask(&t, "b", later).unwrap();
    let p = t.ask_poll(seq, Duration::from_millis(5));
    assert_eq!((p.state, p.steps), (AskState::Waiting, 0));
    assert!(p.seq > seq);
    assert_eq!(t.ask_view().map(|v| v.id), Some("b".to_string()));
    // A demonstration takes a stale answer's place the same way.
    t.ask_answer(true, 3_000, later);
    t.begin("l".into(), textedit(), "show".into(), None, false, later + Duration::from_secs(121)).unwrap();
    assert_eq!(t.ask_state(), AskState::Off);
    assert_eq!(t.ask_take(), None);
  }

  #[test]
  fn an_ask_poll_waits_for_the_persons_answer() {
    let t = std::sync::Arc::new(Teaching::default());
    ask(&t, "a", Instant::now()).unwrap();
    let seq = t.ask_poll(0, Duration::from_millis(5)).seq;
    let began = Instant::now();
    assert_eq!(t.ask_poll(seq, Duration::from_millis(60)).seq, seq);
    assert!(began.elapsed() >= Duration::from_millis(50));
    // A step of the person's is news, and so is their answer.
    t.ask_record(Keeps::All, |r| r.click(crate::computer::record::Target::new("button", "Continue"), false, 1_500));
    let p = t.ask_poll(seq, Duration::from_millis(5));
    assert_eq!((p.state, p.steps), (AskState::Waiting, 1));
    let t2 = t.clone();
    let waiting = std::thread::spawn(move || t2.ask_poll(p.seq, Duration::from_secs(5)));
    std::thread::sleep(Duration::from_millis(50));
    t.ask_answer(true, 2_000, Instant::now());
    let answered = waiting.join().unwrap();
    assert_eq!(answered.state, AskState::Done);
    assert!(answered.seq > p.seq);
    // A demonstration's poll hears nothing of it.
    assert_eq!(t.poll(0, Duration::from_millis(5)).state, TeachState::Off);
  }

  #[test]
  fn nothing_is_recorded_for_a_request_with_no_app_or_a_closed_one() {
    let t = Teaching::default();
    let now = Instant::now();
    t.ask_begin("a".into(), "allow the prompt".into(), None, None, Keeps::All, 1_000, now).unwrap();
    assert_eq!(t.asked_app(), None);
    t.ask_record(Keeps::All, |r| r.scroll(1_500));
    t.ask_answer(true, 2_000, now);
    assert_eq!(t.ask_take().map(|r| (r.app, r.steps)), Some((None, vec![])));
    let keychain = Some(AskApp { id: "com.apple.keychainaccess".into(), name: "Keychain Access".into() });
    t.ask_begin("b".into(), "unlock the keychain".into(), None, keychain.clone(), guard::keeps(Some("com.apple.keychainaccess"), OWN, &Open::all()), 1_000, now).unwrap();
    // Not looked at by the watcher at all.
    assert_eq!(t.asked_app(), None);
    t.ask_record(Keeps::All, |r| r.scroll(1_500));
    t.ask_answer(true, 2_000, now);
    assert_eq!(t.ask_take().map(|r| (r.app, r.steps)), Some((keychain, vec![])));
  }

  #[test]
  fn a_takeover_in_an_app_of_the_five_kinds_keeps_clicks_only() {
    let t = Teaching::default();
    let t0 = Instant::now();
    let line = crate::computer::record::Target::new("text area", "shell");
    t.took_over("com.apple.Terminal", t0, true, |r| r.click(line.clone(), false, 1));
    t.took_over("com.apple.Terminal", t0, true, |r| r.text("hunter2", &line, false, 2));
    t.took_over("com.apple.Terminal", t0, true, |r| r.key("enter", Some(&line), 3));
    let steps = t.take_over("com.apple.terminal", t0);
    assert_eq!(steps.len(), 1);
    assert!(!serde_json::to_string(&steps).unwrap().contains("hunter2"));
  }

  #[test]
  fn the_ask_bar_is_centred_by_its_own_width() {
    assert_eq!(place(ASK_SIZE.0, None, &[MAIN, SECOND], MAIN), (440.0, 33.0));
    assert_eq!(place(ASK_SIZE.0, Some(Rect { x: 1600.0, y: 100.0, w: 800.0, h: 600.0 }), &[MAIN, SECOND], MAIN), (2120.0, 8.0));
  }
}
