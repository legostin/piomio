//! The person at the Mac. An agent works in an app behind them; when the person clicks or types in that same app, the
//! agent stands back: its next act is refused for a few seconds after their last input, and the hub hears of it. A
//! listen-only event tap sees the person's input; what this app posts itself carries a mark and never counts.

use std::collections::{HashMap, VecDeque};
use std::sync::{Condvar, Mutex};
use std::time::{Duration, Instant};

use serde::Serialize;

/// How long after the person's last input in an app an agent keeps out of it.
pub const QUIET: Duration = Duration::from_secs(3);
/// An app counts as an agent's for this long after its last act there.
pub const WORKING: Duration = Duration::from_secs(10 * 60);
const KEPT: usize = 200;

#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(tag = "type", rename_all = "kebab-case")]
pub enum Activity {
  Person { app: String, at: u64 },
  ControlEnded { why: String },
  AppQuit { app: String },
}

/// Which apps agents work in, and when the person last used each.
#[derive(Default)]
pub struct Tracker {
  /// Bundle id (lowercase) → the last act there.
  working: HashMap<String, Instant>,
  /// Bundle id (lowercase) → the person's last input there.
  person: HashMap<String, Instant>,
}

impl Tracker {
  /// An agent acted in `app`.
  pub fn acted(&mut self, app: &str, now: Instant) {
    self.working.insert(app.to_lowercase(), now);
  }

  pub fn is_working(&self, app: &str, now: Instant) -> bool {
    self.working.get(&app.to_lowercase()).is_some_and(|t| now.duration_since(*t) < WORKING)
  }

  /// The person clicked or typed while `app` was in front. True when an agent works there (and so it matters), at
  /// most once a second.
  pub fn input(&mut self, app: &str, now: Instant) -> bool {
    if !self.is_working(app, now) {
      return false;
    }
    let key = app.to_lowercase();
    let fresh = self.person.get(&key).is_none_or(|t| now.duration_since(*t) >= Duration::from_secs(1));
    self.person.insert(key, now);
    fresh
  }

  /// Is the person using `app` right now?
  pub fn busy(&self, app: &str, now: Instant) -> bool {
    self.person.get(&app.to_lowercase()).is_some_and(|t| now.duration_since(*t) < QUIET)
  }
}

/// What happened on this Mac that the hub should know, numbered so a caller asks for what is new.
#[derive(Default)]
pub struct Queue {
  inner: Mutex<(u64, VecDeque<(u64, Activity)>)>,
  news: Condvar,
}

impl Queue {
  pub fn push(&self, a: Activity) {
    let mut q = self.inner.lock().unwrap();
    q.0 += 1;
    let seq = q.0;
    q.1.push_back((seq, a));
    while q.1.len() > KEPT {
      q.1.pop_front();
    }
    self.news.notify_all();
  }

  /// The events after `since`, waiting up to `wait` for one.
  pub fn after(&self, since: u64, wait: Duration) -> (u64, Vec<Activity>) {
    let mut q = self.inner.lock().unwrap();
    if !q.1.iter().any(|(s, _)| *s > since) {
      q = self.news.wait_timeout_while(q, wait, |q| !q.1.iter().any(|(s, _)| *s > since)).unwrap().0;
    }
    (q.0, q.1.iter().filter(|(s, _)| *s > since).map(|(_, a)| a.clone()).collect())
  }
}

pub fn unix_ms() -> u64 {
  std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_millis() as u64).unwrap_or(0)
}

/// Starts watching the person's input (macOS; needs Accessibility: without it the tap is refused and `start` says
/// so, to be tried again later). `on_input` runs for every mouse press and key press that is not this app's own.
#[cfg(target_os = "macos")]
pub fn start(on_input: Box<dyn Fn() + Send + Sync + 'static>) -> bool {
  mac::start(on_input)
}

#[cfg(target_os = "macos")]
mod mac {
  use std::ffi::c_void;
  use std::sync::mpsc;
  use std::sync::OnceLock;

  use super::super::act::{FIELD_USER_DATA, MARK};

  type CGEventRef = *const c_void;
  type Callback = extern "C" fn(proxy: *const c_void, kind: u32, event: CGEventRef, user: *mut c_void) -> CGEventRef;

  #[link(name = "CoreGraphics", kind = "framework")]
  extern "C" {
    fn CGEventTapCreate(tap: u32, place: u32, options: u32, events: u64, callback: Callback, user: *mut c_void) -> *const c_void;
    fn CGEventTapEnable(tap: *const c_void, enable: u8);
    fn CGEventGetIntegerValueField(event: CGEventRef, field: u32) -> i64;
  }

  #[link(name = "CoreFoundation", kind = "framework")]
  extern "C" {
    static kCFRunLoopCommonModes: *const c_void;
    fn CFMachPortCreateRunLoopSource(alloc: *const c_void, port: *const c_void, order: isize) -> *const c_void;
    fn CFRunLoopGetCurrent() -> *const c_void;
    fn CFRunLoopAddSource(run_loop: *const c_void, source: *const c_void, mode: *const c_void);
    fn CFRunLoopRun();
  }

  const SESSION_TAP: u32 = 1;
  const HEAD_INSERT: u32 = 0;
  const LISTEN_ONLY: u32 = 1;
  const LEFT_DOWN: u32 = 1;
  const RIGHT_DOWN: u32 = 3;
  const KEY_DOWN: u32 = 10;
  /// The system switched the tap off (it was slow, or the person's input was held): switched on again.
  const TAP_DISABLED_BY_TIMEOUT: u32 = 0xFFFF_FFFE;
  const TAP_DISABLED_BY_USER: u32 = 0xFFFF_FFFF;

  static ON_INPUT: OnceLock<Box<dyn Fn() + Send + Sync>> = OnceLock::new();
  static TAP: OnceLock<usize> = OnceLock::new();

  extern "C" fn callback(_proxy: *const c_void, kind: u32, event: CGEventRef, _user: *mut c_void) -> CGEventRef {
    if kind == TAP_DISABLED_BY_TIMEOUT || kind == TAP_DISABLED_BY_USER {
      if let Some(tap) = TAP.get() {
        unsafe { CGEventTapEnable(*tap as *const c_void, 1) };
      }
      return event;
    }
    if !event.is_null() && unsafe { CGEventGetIntegerValueField(event, FIELD_USER_DATA) } != MARK {
      if let Some(f) = ON_INPUT.get() {
        f();
      }
    }
    event
  }

  pub fn start(on_input: Box<dyn Fn() + Send + Sync + 'static>) -> bool {
    if TAP.get().is_some() {
      return true;
    }
    let _ = ON_INPUT.set(on_input);
    let (tx, rx) = mpsc::channel::<bool>();
    std::thread::Builder::new()
      .name("computer-person".into())
      .spawn(move || unsafe {
        let mask = (1u64 << LEFT_DOWN) | (1u64 << RIGHT_DOWN) | (1u64 << KEY_DOWN);
        let tap = CGEventTapCreate(SESSION_TAP, HEAD_INSERT, LISTEN_ONLY, mask, callback, std::ptr::null_mut());
        if tap.is_null() {
          let _ = tx.send(false);
          return;
        }
        let _ = TAP.set(tap as usize);
        let source = CFMachPortCreateRunLoopSource(std::ptr::null(), tap, 0);
        CFRunLoopAddSource(CFRunLoopGetCurrent(), source, kCFRunLoopCommonModes);
        CGEventTapEnable(tap, 1);
        let _ = tx.send(true);
        CFRunLoopRun();
      })
      .ok();
    rx.recv_timeout(std::time::Duration::from_secs(2)).unwrap_or(false)
  }
}

#[cfg(test)]
mod tests {
  use super::*;

  #[test]
  fn the_persons_input_counts_only_where_an_agent_works() {
    let t0 = Instant::now();
    let mut t = Tracker::default();
    assert!(!t.input("com.apple.mail", t0));
    assert!(!t.busy("com.apple.mail", t0));
    t.acted("com.apple.Mail", t0);
    assert!(t.is_working("com.apple.mail", t0 + Duration::from_secs(60)));
    assert!(t.input("com.apple.mail", t0 + Duration::from_secs(60)));
    // Typing on: one notice a second, but busy all along.
    assert!(!t.input("com.apple.mail", t0 + Duration::from_millis(60_300)));
    assert!(t.busy("com.apple.MAIL", t0 + Duration::from_secs(62)));
    assert!(!t.busy("com.apple.mail", t0 + Duration::from_secs(64)));
    assert!(!t.busy("com.apple.Notes", t0 + Duration::from_secs(61)));
    // Long after the agent's last act the app is the person's alone again.
    assert!(!t.input("com.apple.mail", t0 + WORKING + Duration::from_secs(1)));
  }

  #[test]
  fn activity_is_numbered_and_asked_for_since_a_number() {
    let q = Queue::default();
    assert_eq!(q.after(0, Duration::from_millis(10)), (0, vec![]));
    q.push(Activity::Person { app: "com.apple.mail".into(), at: 1 });
    q.push(Activity::ControlEnded { why: "esc".into() });
    let (seq, all) = q.after(0, Duration::from_millis(10));
    assert_eq!(seq, 2);
    assert_eq!(all.len(), 2);
    assert_eq!(q.after(1, Duration::from_millis(10)).1, vec![Activity::ControlEnded { why: "esc".into() }]);
    assert_eq!(q.after(2, Duration::from_millis(10)).1, vec![]);
    assert_eq!(serde_json::to_string(&all[0]).unwrap(), r#"{"type":"person","app":"com.apple.mail","at":1}"#);
    assert_eq!(serde_json::to_string(&all[1]).unwrap(), r#"{"type":"control-ended","why":"esc"}"#);
  }

  #[test]
  fn a_wait_ends_when_something_happens() {
    let q = std::sync::Arc::new(Queue::default());
    let q2 = q.clone();
    let t = std::thread::spawn(move || q2.after(0, Duration::from_secs(5)));
    std::thread::sleep(Duration::from_millis(50));
    q.push(Activity::AppQuit { app: "x".into() });
    let (seq, events) = t.join().unwrap();
    assert_eq!((seq, events.len()), (1, 1));
  }
}
