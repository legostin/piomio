//! What the person does in an app, as steps in words: recorded while they show a task (the bar's Start to its Done)
//! and while they use an app an agent works in. The steps' names are the ones `tree` gives, so a recorded
//! "button «Save»" is what an agent's look at the window shows. Nothing typed into a password field, or while the
//! system's secure input is on, keeps a value. Pure: the watcher (watch.rs) feeds it; the merge rules are the browser
//! recorder's (plugins/browser/server/recorder.ts). The JSON is `ComputerStep` of packages/shared/src/computer.ts.

use std::collections::BTreeMap;
use std::time::{Duration, Instant};

use serde::Serialize;

use super::tree::clean;

/// Two clicks on the same control this close together are one double click.
const MULTI_CLICK_MS: u64 = 500;
const MAX_VALUE: usize = 500;
const MAX_SAY: usize = 2000;
const MAX_HIGHLIGHT: usize = 1500;
const MAX_CONTROLS: usize = 15;
const MAX_NAME: usize = 120;
/// The most steps a demonstration keeps, and what the person did in an app an agent works in.
pub const LESSON_STEPS: usize = 400;
pub const TAKEOVER_STEPS: usize = 100;
/// A demonstration nobody started, or no hub asked about, for this long is over.
pub const UNATTENDED: Duration = Duration::from_secs(120);
/// Pictures of framed places one demonstration keeps (each goes out in `teach.take`'s one answer).
const MAX_IMAGES: usize = 12;
/// Pieces of speech that wait for the hub at once.
const MAX_PIECES: usize = 20;
/// Fields a recorder remembers as secret.
const MAX_SEALED: usize = 50;

/// A control the person acted on, named as `tree` names it. `secure`: a password field (never a value).
#[derive(Clone, Debug, Default, PartialEq, Serialize)]
pub struct Target {
  pub role: String,
  pub name: String,
  #[serde(skip_serializing_if = "std::ops::Not::not")]
  pub secure: bool,
}

impl Target {
  pub fn new(role: &str, name: &str) -> Target {
    Target { role: role.to_string(), name: name.to_string(), secure: false }
  }

  fn same(&self, other: &Target) -> bool {
    self.role == other.role && self.name == other.name
  }
}

#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct Control {
  pub role: String,
  pub name: String,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Button {
  Right,
}

/// The system's open or save panel.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Panel {
  Open,
  Save,
}

/// One step; `at` is Unix time in milliseconds.
#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(tag = "kind", rename_all = "lowercase")]
pub enum Step {
  App {
    at: u64,
    app: String,
    name: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    version: Option<String>,
  },
  Window {
    at: u64,
    title: String,
  },
  Click {
    at: u64,
    target: Target,
    count: u32,
    #[serde(skip_serializing_if = "Option::is_none")]
    button: Option<Button>,
  },
  /// A menu item chosen (`path`: its titles from the menu bar down), by the mouse or by its shortcut (`keys`).
  Menu {
    at: u64,
    path: Vec<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    keys: Option<String>,
  },
  Type {
    at: u64,
    target: Target,
    #[serde(skip_serializing_if = "Option::is_none")]
    value: Option<String>,
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    secret: bool,
  },
  Key {
    at: u64,
    keys: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    target: Option<Target>,
    count: u32,
  },
  Scroll {
    at: u64,
    count: u32,
  },
  Drag {
    at: u64,
    #[serde(skip_serializing_if = "Option::is_none")]
    from: Option<Target>,
    #[serde(skip_serializing_if = "Option::is_none")]
    to: Option<Target>,
  },
  /// An open or save panel answered (`name`: the file's name, when the panel showed it).
  File {
    at: u64,
    panel: Panel,
    #[serde(skip_serializing_if = "Option::is_none")]
    name: Option<String>,
  },
  /// A place the person framed: its words, its controls and a picture (`image`: a key of the recording's images).
  Highlight {
    at: u64,
    text: String,
    controls: Vec<Control>,
    #[serde(skip_serializing_if = "Option::is_none")]
    image: Option<String>,
  },
  Say {
    at: u64,
    text: String,
  },
}

impl Step {
  pub fn at(&self) -> u64 {
    match self {
      Step::App { at, .. }
      | Step::Window { at, .. }
      | Step::Click { at, .. }
      | Step::Menu { at, .. }
      | Step::Type { at, .. }
      | Step::Key { at, .. }
      | Step::Scroll { at, .. }
      | Step::Drag { at, .. }
      | Step::File { at, .. }
      | Step::Highlight { at, .. }
      | Step::Say { at, .. } => *at,
    }
  }

  /// Something the person did: not where it happened, and not what they said.
  fn action(&self) -> bool {
    !matches!(self, Step::App { .. } | Step::Window { .. } | Step::Say { .. })
  }

  /// Typing that left nothing in the field is no step.
  fn kept(&self) -> bool {
    !matches!(self, Step::Type { value, secret: false, .. } if value.as_deref().unwrap_or("").is_empty())
  }
}

fn cut(s: &str, max: usize) -> String {
  s.chars().take(max).collect()
}

/// Shift, Command and the like alone only change other keys.
fn modifier(keys: &str) -> bool {
  matches!(keys, "shift" | "cmd" | "command" | "ctrl" | "control" | "alt" | "option" | "fn" | "capslock")
}

fn arrow(keys: &str) -> bool {
  matches!(keys.rsplit('+').next().unwrap_or(""), "up" | "down" | "left" | "right")
}

/// The steps of one recording, merged as they come.
#[derive(Debug)]
pub struct Recorder {
  max: usize,
  steps: Vec<Step>,
  /// When the last click was recorded: a drag that began with that press takes its place.
  pressed: Option<u64>,
  /// Fields a secret was typed into: nothing typed there later, and nothing the field says it holds, is kept
  /// either. Not forgotten when the steps are handed out.
  sealed: Vec<Target>,
}

impl Recorder {
  /// A recording of at most `max` steps: what comes after is dropped.
  pub fn new(max: usize) -> Self {
    Recorder { max, steps: vec![], pressed: None, sealed: vec![] }
  }

  fn push(&mut self, s: Step) -> bool {
    if self.steps.len() >= self.max {
      return false;
    }
    self.steps.push(s);
    true
  }

  /// The app the recording is of.
  pub fn app(&mut self, id: &str, name: &str, version: Option<&str>, at: u64) {
    self.push(Step::App { at, app: id.to_string(), name: name.to_string(), version: version.map(str::to_string) });
  }

  /// The window the person works in: a step only when it differs from the last window step.
  pub fn window(&mut self, title: &str, at: u64) {
    let last = self.steps.iter().rev().find_map(|s| match s {
      Step::Window { title, .. } => Some(title.as_str()),
      _ => None,
    });
    if last == Some(title) {
      return;
    }
    self.push(Step::Window { at, title: title.to_string() });
  }

  /// A press of the mouse on `t`. The same control again within 500 ms a click so far is one more of the same click.
  pub fn click(&mut self, t: Target, right: bool, at: u64) {
    self.pressed = Some(at);
    if !right {
      if let Some(Step::Click { at: first, target, count, button: None }) = self.steps.last_mut() {
        if target.same(&t) && at.saturating_sub(*first) < MULTI_CLICK_MS * *count as u64 {
          *count += 1;
          return;
        }
      }
    }
    self.push(Step::Click { at, target: t, count: 1, button: right.then_some(Button::Right) });
  }

  fn is_sealed(&self, field: &Target) -> bool {
    self.sealed.iter().any(|t| t.same(field))
  }

  /// The step of typing into `field`: the one going on, or a new one that takes in the click that put the cursor
  /// there. None when the recording is full.
  fn typing(&mut self, field: &Target, secret: bool, at: u64) -> Option<usize> {
    if matches!(self.steps.last(), Some(Step::Type { target, .. }) if target.same(field)) {
      return Some(self.steps.len() - 1);
    }
    // The click that put the cursor into the field is part of typing there.
    let clicked = match self.steps.last() {
      Some(Step::Click { at, target, count: 1, button: None }) if target.same(field) => Some(*at),
      _ => None,
    };
    let at = match clicked {
      Some(clicked) => {
        self.steps.pop();
        clicked
      }
      None => at,
    };
    let value = if secret { None } else { Some(String::new()) };
    self.push(Step::Type { at, target: field.clone(), value, secret }).then(|| self.steps.len() - 1)
  }

  /// Characters typed into `field` (the focused control). A password field, or the system's secure input being on
  /// (`secure_input`), makes it a secret: the step says so and holds nothing, whatever was typed there before too,
  /// and the field stays a secret for the rest of the recording. With no characters it only marks the secret: macOS
  /// shows a watcher no keys while secure input is on.
  pub fn text(&mut self, chars: &str, field: &Target, secure_input: bool, at: u64) {
    if (field.secure || secure_input) && !self.is_sealed(field) && self.sealed.len() < MAX_SEALED {
      self.sealed.push(field.clone());
    }
    let secret = field.secure || secure_input || self.is_sealed(field);
    if chars.is_empty() && !secret {
      return;
    }
    let Some(i) = self.typing(field, secret, at) else { return };
    if let Step::Type { value, secret: is_secret, .. } = &mut self.steps[i] {
      if secret {
        *is_secret = true;
        *value = None;
      } else if !*is_secret {
        let v = value.get_or_insert_with(String::new);
        v.push_str(chars);
        *v = cut(v, MAX_VALUE);
      }
    }
  }

  /// What the field holds now, read from the app: the truth over the keystrokes (autocomplete, a selection
  /// replaced). Never for a secret.
  pub fn field_value(&mut self, field: &Target, value: &str) {
    if field.secure || self.is_sealed(field) {
      return;
    }
    let last = self.steps.iter_mut().rev().find(|s| matches!(s, Step::Type { .. }));
    if let Some(Step::Type { target, value: held, secret: false, .. }) = last {
      if target.same(field) {
        *held = Some(cut(value, MAX_VALUE));
      }
    }
  }

  /// A key that is not text, spelled as keys.rs reads it ("enter", "cmd+shift+t"). Backspace takes a character back
  /// from what is being typed; Tab is no step (the next field's typing says where it went); an arrow key again counts.
  pub fn key(&mut self, keys: &str, field: Option<&Target>, at: u64) {
    let keys = keys.to_lowercase();
    if modifier(&keys) {
      return;
    }
    if keys == "backspace" {
      if let (Some(Step::Type { target, value, secret, .. }), Some(f)) = (self.steps.last_mut(), field) {
        if target.same(f) {
          if !*secret {
            if let Some(v) = value {
              v.pop();
            }
          }
          return;
        }
      }
    }
    if keys == "tab" || keys == "shift+tab" {
      return;
    }
    if arrow(&keys) {
      if let Some(Step::Key { keys: last, target, count, .. }) = self.steps.last_mut() {
        if *last == keys && target.as_ref().map(|t| (&t.role, &t.name)) == field.map(|t| (&t.role, &t.name)) {
          *count += 1;
          return;
        }
      }
    }
    self.push(Step::Key { at, keys, target: field.cloned(), count: 1 });
  }

  /// A menu item chosen: its titles from the menu bar down, and the shortcut when it was chosen by one.
  pub fn menu(&mut self, path: Vec<String>, keys: Option<&str>, at: u64) {
    self.push(Step::Menu { at, path, keys: keys.map(str::to_string) });
  }

  pub fn scroll(&mut self, at: u64) {
    if let Some(Step::Scroll { count, .. }) = self.steps.last_mut() {
      *count += 1;
      return;
    }
    self.push(Step::Scroll { at, count: 1 });
  }

  /// A press that ended somewhere else. `at`: when the press was; the click recorded for it is replaced.
  pub fn drag(&mut self, from: Option<Target>, to: Option<Target>, at: u64) {
    if self.pressed.take() == Some(at) {
      let clicks = match self.steps.last_mut() {
        Some(Step::Click { count, button: None, .. }) => {
          *count -= 1;
          Some(*count)
        }
        _ => None,
      };
      if clicks == Some(0) {
        self.steps.pop();
      }
    }
    self.push(Step::Drag { at, from, to });
  }

  /// An open or save panel answered.
  pub fn file(&mut self, panel: Panel, name: Option<&str>, at: u64) {
    self.push(Step::File { at, panel, name: name.map(|n| cut(n, MAX_NAME)).filter(|n| !n.is_empty()) });
  }

  /// A place the person framed: its words, its controls (role, name) and the name of its picture.
  pub fn highlight(&mut self, text: &str, controls: Vec<(String, String)>, image: Option<&str>, at: u64) {
    let controls = controls.into_iter().take(MAX_CONTROLS).map(|(role, name)| Control { role, name }).collect();
    self.push(Step::Highlight { at, text: cut(&clean(text), MAX_HIGHLIGHT), controls, image: image.map(str::to_string) });
  }

  /// Words the person said, placed where they were said: the transcript comes in later than the steps after them.
  pub fn say(&mut self, text: &str, at: u64) {
    let text = cut(&clean(text), MAX_SAY);
    if text.is_empty() || self.steps.len() >= self.max {
      return;
    }
    let mut i = self.steps.len();
    while i > 0 && self.steps[i - 1].at() > at {
      i -= 1;
    }
    self.steps.insert(i, Step::Say { at, text });
  }

  /// What the person did so far: every step but the app, its windows and their words.
  pub fn actions(&self) -> usize {
    self.steps.iter().filter(|s| s.kept() && s.action()).count()
  }

  pub fn steps(&self) -> Vec<Step> {
    self.steps.iter().filter(|s| s.kept()).cloned().collect()
  }

  /// The steps, handed out: the recording starts over.
  pub fn drain(&mut self) -> Vec<Step> {
    self.pressed = None;
    std::mem::take(&mut self.steps).into_iter().filter(Step::kept).collect()
  }
}

/// Where a demonstration stands. "ask": the bar is up and waits for the person's Start (nothing is recorded yet);
/// "on": recording; "done" / "cancelled": ended and not yet taken; "off": none.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum TeachState {
  Ask,
  On,
  Done,
  Cancelled,
  Off,
}

/// The app a demonstration is in.
#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct AppRef {
  pub id: String,
  pub name: String,
  #[serde(skip_serializing_if = "Option::is_none")]
  pub version: Option<String>,
}

/// A piece of the person's speech, for the hub to turn into words.
#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Speech {
  pub id: u64,
  /// Base64.
  pub data: String,
  pub mime_type: String,
  pub duration_ms: u64,
  /// When it began (Unix ms).
  pub at: u64,
}

/// `teach.poll`'s answer.
#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct Poll {
  pub seq: u64,
  pub state: TeachState,
  pub steps: usize,
  #[serde(skip_serializing_if = "Vec::is_empty")]
  pub speech: Vec<Speech>,
}

/// `teach.take`'s answer: the finished demonstration.
#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Recording {
  pub id: String,
  pub app: AppRef,
  pub started_at: u64,
  pub ended_at: u64,
  pub steps: Vec<Step>,
  /// Base64 JPEGs by the names the steps use.
  pub images: BTreeMap<String, String>,
}

/// One demonstration, from the hub's asking to the hub's taking it. The clock comes from the caller.
#[derive(Debug)]
pub struct Lesson {
  pub id: String,
  pub app: AppRef,
  pub goal: String,
  /// Who asks (an agent's name), when someone does.
  pub who: Option<String>,
  /// The hub can turn speech into words: the bar shows the microphone.
  pub speech: bool,
  state: TeachState,
  /// Grows with every change a poll would show.
  seq: u64,
  asked: Instant,
  polled: Instant,
  started_at: u64,
  ended_at: u64,
  recorder: Recorder,
  images: BTreeMap<String, String>,
  pieces: Vec<Speech>,
  next_piece: u64,
}

impl Lesson {
  /// The bar goes up and waits for Start. `seq`: the number the last demonstration ended on, so a hub that asks
  /// "since" never takes an older number for news.
  pub fn new(id: String, app: AppRef, goal: String, who: Option<String>, speech: bool, seq: u64, now: Instant) -> Lesson {
    Lesson {
      id,
      app,
      goal,
      who,
      speech,
      state: TeachState::Ask,
      seq: seq + 1,
      asked: now,
      polled: now,
      started_at: 0,
      ended_at: 0,
      recorder: Recorder::new(LESSON_STEPS),
      images: BTreeMap::new(),
      pieces: vec![],
      next_piece: 0,
    }
  }

  pub fn state(&self) -> TeachState {
    self.state
  }

  pub fn seq(&self) -> u64 {
    self.seq
  }

  /// Not ended yet, or ended and still to be taken: no other demonstration starts meanwhile.
  pub fn going(&self) -> bool {
    matches!(self.state, TeachState::Ask | TeachState::On | TeachState::Done)
  }

  pub fn actions(&self) -> usize {
    self.recorder.actions()
  }

  /// The person pressed Start: recording begins with the app. False unless the bar was waiting for it.
  pub fn start(&mut self, at: u64) -> bool {
    if self.state != TeachState::Ask {
      return false;
    }
    self.state = TeachState::On;
    self.started_at = at;
    self.seq += 1;
    let app = self.app.clone();
    self.recorder.app(&app.id, &app.name, app.version.as_deref(), at);
    true
  }

  /// Done: the recording waits to be taken. False unless it was recording.
  pub fn finish(&mut self, at: u64) -> bool {
    if self.state != TeachState::On {
      return false;
    }
    self.state = TeachState::Done;
    self.ended_at = at;
    self.seq += 1;
    true
  }

  /// Cancel: what was recorded goes. False when there was nothing to cancel.
  pub fn cancel(&mut self) -> bool {
    if !self.going() {
      return false;
    }
    self.state = TeachState::Cancelled;
    self.seq += 1;
    self.recorder = Recorder::new(LESSON_STEPS);
    self.images.clear();
    self.pieces.clear();
    true
  }

  /// The watch's look: a bar nobody pressed Start on for two minutes, or a demonstration no hub asked about for two
  /// minutes (it restarted, another one leads now), is cancelled. True when this look cancelled it.
  pub fn tick(&mut self, now: Instant) -> bool {
    let unstarted = self.state == TeachState::Ask && now.duration_since(self.asked) >= UNATTENDED;
    let unasked = now.duration_since(self.polled) >= UNATTENDED;
    (unstarted || unasked) && self.cancel()
  }

  /// A hub asked about it.
  pub fn asked(&mut self, now: Instant) {
    self.polled = now;
  }

  /// While recording: the recorder, for the person's next step. The number grows when a poll would show a change.
  pub fn record<R>(&mut self, f: impl FnOnce(&mut Recorder) -> R) -> Option<R> {
    if self.state != TeachState::On {
      return None;
    }
    let before = self.recorder.actions();
    let out = f(&mut self.recorder);
    if self.recorder.actions() != before {
      self.seq += 1;
    }
    Some(out)
  }

  /// The hub's words for a piece of speech: while recording, and after Done (they come in late).
  pub fn say(&mut self, text: &str, at: u64) -> bool {
    if !matches!(self.state, TeachState::On | TeachState::Done) {
      return false;
    }
    self.recorder.say(text, at);
    self.seq += 1;
    true
  }

  /// A piece of speech from the bar, kept until the next poll. False when it is not wanted (not recording, the hub
  /// writes down no speech, too many wait already).
  pub fn piece(&mut self, data: String, mime_type: String, duration_ms: u64, at: u64) -> bool {
    if self.state != TeachState::On || !self.speech || self.pieces.len() >= MAX_PIECES {
      return false;
    }
    self.next_piece += 1;
    self.pieces.push(Speech { id: self.next_piece, data, mime_type, duration_ms, at });
    self.seq += 1;
    true
  }

  /// Keeps a framed place's picture (a base64 JPEG) and names it for its step; none when it keeps enough already.
  pub fn image(&mut self, jpeg: String) -> Option<String> {
    if self.state != TeachState::On || self.images.len() >= MAX_IMAGES {
      return None;
    }
    let name = format!("{}.jpg", self.images.len() + 1);
    self.images.insert(name.clone(), jpeg);
    Some(name)
  }

  /// What a poll says now; the speech is handed out once. A cancelled demonstration is said once, then there is none.
  pub fn poll(&mut self) -> Poll {
    let poll = Poll { seq: self.seq, state: self.state, steps: self.recorder.actions(), speech: std::mem::take(&mut self.pieces) };
    if self.state == TeachState::Cancelled {
      self.state = TeachState::Off;
    }
    poll
  }

  /// The finished demonstration, once; then there is none.
  pub fn take(&mut self) -> Option<Recording> {
    if self.state != TeachState::Done {
      return None;
    }
    self.state = TeachState::Off;
    self.seq += 1;
    Some(Recording {
      id: self.id.clone(),
      app: self.app.clone(),
      started_at: self.started_at,
      ended_at: self.ended_at,
      steps: self.recorder.steps(),
      images: std::mem::take(&mut self.images),
    })
  }
}

#[cfg(test)]
mod tests {
  use super::*;

  fn t(role: &str, name: &str) -> Target {
    Target::new(role, name)
  }

  fn password() -> Target {
    Target { role: "password field".into(), name: "Password".into(), secure: true }
  }

  fn json(s: &Step) -> String {
    serde_json::to_string(s).unwrap()
  }

  #[test]
  fn a_double_click_is_one_step() {
    let mut r = Recorder::new(LESSON_STEPS);
    r.click(t("row", "Invoice 12"), false, 1_000);
    r.click(t("row", "Invoice 12"), false, 1_300);
    assert_eq!(r.steps(), vec![Step::Click { at: 1_000, target: t("row", "Invoice 12"), count: 2, button: None }]);
    // Later, on another control, or with the other button: a click of its own.
    r.click(t("row", "Invoice 12"), false, 5_000);
    r.click(t("button", "Open"), false, 5_100);
    r.click(t("button", "Open"), true, 5_200);
    let counts: Vec<u32> = r.steps().iter().map(|s| if let Step::Click { count, .. } = s { *count } else { 0 }).collect();
    assert_eq!(counts, vec![2, 1, 1, 1]);
    assert_eq!(json(&r.steps()[3]), r#"{"kind":"click","at":5200,"target":{"role":"button","name":"Open"},"count":1,"button":"right"}"#);
  }

  #[test]
  fn a_click_into_a_field_and_typing_there_are_one_step() {
    let mut r = Recorder::new(LESSON_STEPS);
    let subject = t("text field", "Subject");
    r.click(subject.clone(), false, 1_000);
    r.text("he", &subject, false, 1_400);
    r.text("llo", &subject, false, 1_500);
    assert_eq!(r.steps(), vec![Step::Type { at: 1_000, target: subject.clone(), value: Some("hello".into()), secret: false }]);
    // Backspace takes a character back; Tab is no step; modifiers alone are nothing.
    r.key("backspace", Some(&subject), 1_600);
    r.key("tab", Some(&subject), 1_700);
    r.key("shift", Some(&subject), 1_800);
    assert_eq!(r.steps(), vec![Step::Type { at: 1_000, target: subject.clone(), value: Some("hell".into()), secret: false }]);
    // A double click there is not the click that put the cursor in.
    let body = t("text area", "");
    r.click(body.clone(), false, 2_000);
    r.click(body.clone(), false, 2_100);
    r.text("x", &body, false, 2_500);
    assert_eq!(r.steps().len(), 3);
  }

  #[test]
  fn typing_that_left_nothing_is_no_step() {
    let mut r = Recorder::new(LESSON_STEPS);
    let f = t("text field", "Name");
    r.text("a", &f, false, 1);
    r.key("backspace", Some(&f), 2);
    assert_eq!(r.steps(), vec![]);
    assert_eq!(r.actions(), 0);
    assert_eq!(r.drain(), vec![]);
  }

  #[test]
  fn a_password_keeps_no_value() {
    // A password field.
    let mut r = Recorder::new(LESSON_STEPS);
    r.click(password(), false, 1_000);
    r.text("hunter2", &password(), false, 1_200);
    r.field_value(&password(), "hunter2");
    r.key("backspace", Some(&password()), 1_300);
    assert_eq!(r.steps(), vec![Step::Type { at: 1_000, target: password(), value: None, secret: true }]);
    assert_eq!(json(&r.steps()[0]), r#"{"kind":"type","at":1000,"target":{"role":"password field","name":"Password","secure":true},"secret":true}"#);
    // The system's secure input on in a field that does not say it is one: what was typed before goes too, and
    // neither later keys nor the field's own value come back.
    let mut r = Recorder::new(LESSON_STEPS);
    let pin = t("text field", "PIN");
    r.text("12", &pin, false, 1);
    r.text("34", &pin, true, 2);
    r.text("56", &pin, false, 3);
    r.field_value(&pin, "123456");
    assert_eq!(r.steps(), vec![Step::Type { at: 1, target: pin.clone(), value: None, secret: true }]);
    assert!(!format!("{:?}{}", r.steps(), json(&r.steps()[0])).contains("12"));
    // Back in that field later, with other steps between: it stays a secret for the whole recording, and for what
    // is recorded after its steps were handed out.
    r.click(t("button", "Show"), false, 10);
    r.text("7", &pin, false, 11);
    r.field_value(&pin, "1234567");
    assert_eq!(r.steps()[2], Step::Type { at: 11, target: pin.clone(), value: None, secret: true });
    assert_eq!(r.drain().len(), 3);
    r.text("8", &pin, false, 12);
    r.field_value(&pin, "12345678");
    assert_eq!(r.steps(), vec![Step::Type { at: 12, target: pin.clone(), value: None, secret: true }]);
    // No keys seen at all (macOS hides them while secure input is on): the step still says a secret was typed.
    let mut r = Recorder::new(LESSON_STEPS);
    r.text("", &password(), true, 7);
    assert_eq!(r.steps(), vec![Step::Type { at: 7, target: password(), value: None, secret: true }]);
    assert_eq!(r.actions(), 1);
  }

  #[test]
  fn the_fields_own_value_replaces_what_the_keys_spelled() {
    let mut r = Recorder::new(LESSON_STEPS);
    let to = t("text field", "To");
    r.text("ann", &to, false, 1);
    r.field_value(&to, "Ann Lee <ann@example.com>");
    r.click(t("button", "Send"), false, 2);
    // The last typing is still the one meant, with other steps after it; another field's value changes nothing.
    r.field_value(&t("text field", "Cc"), "nobody");
    r.field_value(&to, &"x".repeat(600));
    let steps = r.steps();
    let Step::Type { value, .. } = &steps[0] else { panic!("{steps:?}") };
    assert_eq!(value.as_ref().unwrap().chars().count(), 500);
    assert_eq!(steps.len(), 2);
  }

  #[test]
  fn keys_menus_scrolling_and_files_are_steps() {
    let mut r = Recorder::new(LESSON_STEPS);
    let list = t("row", "Inbox");
    r.key("down", Some(&list), 1);
    r.key("down", Some(&list), 2);
    r.key("Enter", Some(&list), 3);
    r.key("down", Some(&list), 4);
    r.scroll(5);
    r.scroll(6);
    r.menu(vec!["File".into(), "Export as PDF…".into()], None, 7);
    r.menu(vec!["File".into(), "Save…".into()], Some("cmd+s"), 8);
    r.file(Panel::Save, Some("report.pdf"), 9);
    r.file(Panel::Open, None, 10);
    let s = r.steps();
    assert_eq!(s[0], Step::Key { at: 1, keys: "down".into(), target: Some(list.clone()), count: 2 });
    assert_eq!(json(&s[1]), r#"{"kind":"key","at":3,"keys":"enter","target":{"role":"row","name":"Inbox"},"count":1}"#);
    assert_eq!(json(&s[3]), r#"{"kind":"scroll","at":5,"count":2}"#);
    assert_eq!(json(&s[4]), r#"{"kind":"menu","at":7,"path":["File","Export as PDF…"]}"#);
    assert_eq!(json(&s[5]), r#"{"kind":"menu","at":8,"path":["File","Save…"],"keys":"cmd+s"}"#);
    assert_eq!(json(&s[6]), r#"{"kind":"file","at":9,"panel":"save","name":"report.pdf"}"#);
    assert_eq!(json(&s[7]), r#"{"kind":"file","at":10,"panel":"open"}"#);
    assert_eq!(r.actions(), 8);
  }

  #[test]
  fn a_drag_takes_the_place_of_the_click_that_began_it() {
    let mut r = Recorder::new(LESSON_STEPS);
    r.click(t("row", "report.pdf"), false, 1_000);
    r.drag(Some(t("row", "report.pdf")), Some(t("row", "Archive")), 1_000);
    assert_eq!(r.steps().len(), 1);
    assert_eq!(json(&r.steps()[0]), r#"{"kind":"drag","at":1000,"from":{"role":"row","name":"report.pdf"},"to":{"role":"row","name":"Archive"}}"#);
    // A press that was no click of the recording (a menu's, say) leaves the step before it alone.
    r.drag(None, None, 2_000);
    assert_eq!(r.steps().len(), 2);
    assert_eq!(json(&r.steps()[1]), r#"{"kind":"drag","at":2000}"#);
    // The second press of a double click that became a drag: the first click stays.
    let mut r = Recorder::new(LESSON_STEPS);
    r.click(t("text area", ""), false, 3_000);
    r.click(t("text area", ""), false, 3_200);
    r.drag(Some(t("text area", "")), None, 3_200);
    assert_eq!(r.steps()[0], Step::Click { at: 3_000, target: t("text area", ""), count: 1, button: None });
    assert_eq!(r.steps().len(), 2);
  }

  #[test]
  fn words_land_where_they_were_said() {
    let mut r = Recorder::new(LESSON_STEPS);
    r.app("com.apple.TextEdit", "TextEdit", Some("1.19"), 100);
    r.window("Untitled", 100);
    r.window("Untitled", 150);
    r.click(t("button", "Bold"), false, 200);
    r.click(t("button", "Italic"), false, 900);
    r.say("  first make it\n bold ", 500);
    r.say("", 600);
    r.window("Untitled 2", 950);
    let kinds: Vec<String> = r.steps().iter().map(|s| json(s).split('"').nth(3).unwrap().to_string()).collect();
    assert_eq!(kinds, vec!["app", "window", "click", "say", "click", "window"]);
    assert_eq!(json(&r.steps()[0]), r#"{"kind":"app","at":100,"app":"com.apple.TextEdit","name":"TextEdit","version":"1.19"}"#);
    assert_eq!(json(&r.steps()[1]), r#"{"kind":"window","at":100,"title":"Untitled"}"#);
    assert_eq!(json(&r.steps()[3]), r#"{"kind":"say","at":500,"text":"first make it bold"}"#);
    // The app, its windows and the words are not actions.
    assert_eq!(r.actions(), 2);
  }

  #[test]
  fn a_framed_place_is_a_step_with_its_controls_and_picture() {
    let mut r = Recorder::new(LESSON_STEPS);
    r.highlight("Total  due\n1 200", vec![("button".into(), "Pay".into())], Some("1.jpg"), 5);
    r.highlight("", vec![], None, 6);
    assert_eq!(json(&r.steps()[0]), r#"{"kind":"highlight","at":5,"text":"Total due 1 200","controls":[{"role":"button","name":"Pay"}],"image":"1.jpg"}"#);
    assert_eq!(json(&r.steps()[1]), r#"{"kind":"highlight","at":6,"text":"","controls":[]}"#);
  }

  #[test]
  fn a_recording_is_cut_at_its_most_steps() {
    let mut r = Recorder::new(LESSON_STEPS);
    for i in 0..401u64 {
      r.click(t("button", &format!("b{i}")), false, i * 1_000);
    }
    assert_eq!(r.steps().len(), 400);
    r.say("too late", 1);
    r.menu(vec!["File".into(), "Close".into()], None, 500_000);
    assert_eq!(r.steps().len(), 400);
    // What the person does in an agent's app keeps fewer.
    let mut r = Recorder::new(TAKEOVER_STEPS);
    for i in 0..150u64 {
      r.click(t("button", &format!("b{i}")), false, i * 1_000);
    }
    assert_eq!(r.drain().len(), 100);
    assert_eq!(r.steps(), vec![]);
  }

  fn lesson(now: Instant) -> Lesson {
    let app = AppRef { id: "com.apple.TextEdit".into(), name: "TextEdit".into(), version: None };
    Lesson::new("l1".into(), app, "make the title bold".into(), Some("Ada".into()), true, 7, now)
  }

  #[test]
  fn a_bar_nobody_starts_is_cancelled_after_two_minutes() {
    let t0 = Instant::now();
    let mut l = lesson(t0);
    assert_eq!(l.state(), TeachState::Ask);
    // The hub keeps asking: that does not keep an unstarted bar up.
    l.asked(t0 + Duration::from_secs(100));
    assert!(!l.tick(t0 + Duration::from_secs(119)));
    assert_eq!(l.state(), TeachState::Ask);
    assert!(l.tick(t0 + Duration::from_secs(120)));
    assert_eq!(l.state(), TeachState::Cancelled);
    assert!(!l.tick(t0 + Duration::from_secs(500)));
    // Said once, then there is none.
    assert_eq!(l.poll().state, TeachState::Cancelled);
    assert_eq!(l.poll().state, TeachState::Off);
    assert!(!l.going());
  }

  #[test]
  fn a_demonstration_no_hub_asks_about_is_cancelled_after_two_minutes() {
    let t0 = Instant::now();
    let mut l = lesson(t0);
    assert!(l.start(1_000));
    l.record(|r| r.click(t("button", "Bold"), false, 2_000));
    l.asked(t0 + Duration::from_secs(60));
    // Asked 119 seconds ago: still on.
    assert!(!l.tick(t0 + Duration::from_secs(179)));
    assert_eq!(l.state(), TeachState::On);
    assert!(l.tick(t0 + Duration::from_secs(180)));
    assert_eq!(l.state(), TeachState::Cancelled);
    // What was recorded went with it.
    assert_eq!(l.actions(), 0);
    assert_eq!(l.take(), None);
    // A finished one nobody takes goes the same way.
    let mut l = lesson(t0);
    l.start(1);
    l.finish(2);
    assert!(l.tick(t0 + Duration::from_secs(120)));
    assert_eq!(l.state(), TeachState::Cancelled);
  }

  #[test]
  fn a_demonstration_goes_from_start_to_taken() {
    let t0 = Instant::now();
    let mut l = lesson(t0);
    let asked = l.poll();
    assert_eq!((asked.seq, asked.state, asked.steps), (8, TeachState::Ask, 0));
    // Nothing is recorded before Start.
    assert_eq!(l.record(|r| r.click(t("button", "Bold"), false, 1)), None);
    assert!(!l.piece("AAAA".into(), "audio/mp4".into(), 900, 1));
    assert!(!l.finish(5));
    assert!(l.start(1_000));
    assert!(!l.start(1_001));
    l.record(|r| r.window("Untitled", 1_000));
    let on = l.poll();
    assert_eq!((on.state, on.steps), (TeachState::On, 0));
    l.record(|r| r.click(t("button", "Bold"), false, 2_000));
    assert!(l.poll().seq > on.seq);
    assert!(l.piece("AAAA".into(), "audio/mp4".into(), 900, 1_500));
    let p = l.poll();
    assert_eq!(serde_json::to_string(&p).unwrap(), format!(r#"{{"seq":{},"state":"on","steps":1,"speech":[{{"id":1,"data":"AAAA","mimeType":"audio/mp4","durationMs":900,"at":1500}}]}}"#, p.seq));
    // Handed out once.
    assert_eq!(serde_json::to_string(&l.poll()).unwrap(), format!(r#"{{"seq":{},"state":"on","steps":1}}"#, p.seq));
    assert_eq!(l.image("QUJD".into()).as_deref(), Some("1.jpg"));
    assert!(l.finish(9_000));
    assert_eq!(l.record(|r| r.scroll(9_500)), None);
    // The words of the last piece come in after Done.
    assert!(l.say("make it bold", 1_500));
    assert_eq!(l.poll().state, TeachState::Done);
    let rec = l.take().unwrap();
    assert_eq!(l.take(), None);
    assert_eq!(l.state(), TeachState::Off);
    let v = serde_json::to_value(&rec).unwrap();
    assert_eq!(v["id"], "l1");
    assert_eq!(v["app"], serde_json::json!({ "id": "com.apple.TextEdit", "name": "TextEdit" }));
    assert_eq!((v["startedAt"].as_u64(), v["endedAt"].as_u64()), (Some(1_000), Some(9_000)));
    assert_eq!(v["images"], serde_json::json!({ "1.jpg": "QUJD" }));
    let kinds: Vec<&str> = v["steps"].as_array().unwrap().iter().map(|s| s["kind"].as_str().unwrap()).collect();
    assert_eq!(kinds, vec!["app", "window", "say", "click"]);
  }

  #[test]
  fn cancel_drops_what_was_recorded() {
    let mut l = lesson(Instant::now());
    l.start(1);
    l.record(|r| r.text("secret plan", &t("text area", ""), false, 2));
    l.image("QUJD".into());
    l.piece("AAAA".into(), "audio/mp4".into(), 1, 3);
    assert!(l.cancel());
    assert!(!l.cancel());
    let p = l.poll();
    assert_eq!((p.state, p.steps, p.speech.len()), (TeachState::Cancelled, 0, 0));
    assert!(!l.say("late words", 2));
    assert_eq!(l.take(), None);
  }
}
