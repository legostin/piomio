//! The apps of this Mac: what runs (with its windows), what is installed, and starting one without bringing it
//! forward. An app is named by its bundle id.

#![cfg(target_os = "macos")]

use std::collections::{HashMap, HashSet};
use std::ffi::c_void;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::Mutex;
use std::time::{Duration, Instant};

use objc2_app_kit::{NSApplicationActivationPolicy, NSRunningApplication};
use objc2_core_foundation::{CFDictionary, CFNumber, CFString};
use objc2_core_graphics::{CGWindowListCopyWindowInfo, CGWindowListOption};
use serde::Serialize;

use super::ax::El;
use super::guard::{self, Open};

#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct Window {
  pub id: u32,
  pub title: String,
  pub minimized: bool,
}

/// `apps.list`'s and `apps.open`'s app. `kind`: the switch it belongs to, open or not; an open kind's apps carry
/// neither `closed` nor `read_only`.
#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct App {
  pub id: String,
  pub name: String,
  #[serde(skip_serializing_if = "Option::is_none")]
  pub version: Option<String>,
  pub running: bool,
  #[serde(skip_serializing_if = "Option::is_none")]
  pub closed: Option<guard::Closed>,
  #[serde(skip_serializing_if = "std::ops::Not::not")]
  pub read_only: bool,
  #[serde(skip_serializing_if = "Option::is_none")]
  pub kind: Option<guard::Kind>,
  pub windows: Vec<Window>,
}

/// A running app with a Dock icon.
#[derive(Clone, Debug)]
pub struct Running {
  pub pid: i32,
  pub id: String,
  pub name: String,
}

fn int(d: &CFDictionary, key: &str) -> Option<i64> {
  let key = CFString::from_str(key);
  let v = unsafe { d.value((&*key as *const CFString).cast()) };
  if v.is_null() {
    return None;
  }
  unsafe { (*(v as *const CFNumber)).as_i64() }
}

/// Every process that owns a window of any kind, on screen or not.
fn window_owners() -> Vec<i32> {
  objc2::rc::autoreleasepool(|_| {
    let Some(list) = CGWindowListCopyWindowInfo(CGWindowListOption::OptionAll, 0) else { return vec![] };
    let mut seen = HashSet::new();
    (0..list.count())
      .filter_map(|i| {
        let d = unsafe { list.value_at_index(i) } as *const c_void as *const CFDictionary;
        let pid = int(unsafe { d.as_ref() }?, "kCGWindowOwnerPID")? as i32;
        seen.insert(pid).then_some(pid)
      })
      .collect()
  })
}

fn regular(pid: i32) -> Option<Running> {
  objc2::rc::autoreleasepool(|_| {
    let a = NSRunningApplication::runningApplicationWithProcessIdentifier(pid)?;
    if a.activationPolicy() != NSApplicationActivationPolicy::Regular || a.isTerminated() {
      return None;
    }
    let id = a.bundleIdentifier().map(|b| b.to_string()).unwrap_or_default();
    let name = a.localizedName().map(|n| n.to_string()).unwrap_or_else(|| id.clone());
    Some(Running { pid, id, name })
  })
}

pub fn running() -> Vec<Running> {
  let mut out: Vec<Running> = window_owners().into_iter().filter_map(regular).collect();
  out.sort_by(|a, b| a.name.to_lowercase().cmp(&b.name.to_lowercase()));
  out
}

/// The running app with this bundle id (any case), if there is one.
pub fn find(bundle_id: &str) -> Option<Running> {
  running().into_iter().find(|a| a.id.eq_ignore_ascii_case(bundle_id))
}

/// A process's bundle id and name, whatever kind of process it is (the app under a point may be a system agent).
pub fn of_pid(pid: i32) -> Option<(String, String)> {
  objc2::rc::autoreleasepool(|_| {
    let a = NSRunningApplication::runningApplicationWithProcessIdentifier(pid)?;
    let id = a.bundleIdentifier().map(|b| b.to_string()).unwrap_or_default();
    let name = a.localizedName().map(|n| n.to_string()).unwrap_or_else(|| id.clone());
    Some((id, name))
  })
}

/// The process of the app that has the keyboard. Accessibility is asked first: it answers for this very moment,
/// while NSWorkspace's word on who is in front reaches a background app like this one late, or not until this app
/// itself is clicked. (Seen on macOS 27: keys typed into another app counted as the earlier app's.)
fn front_pid() -> Option<i32> {
  if let Some(pid) = El::system().and_then(|s| s.element("AXFocusedApplication")).and_then(|a| a.pid()) {
    return Some(pid);
  }
  objc2::rc::autoreleasepool(|_| Some(objc2_app_kit::NSWorkspace::sharedWorkspace().frontmostApplication()?.processIdentifier()))
}

/// The app in front.
pub fn frontmost() -> Option<(String, String)> {
  of_pid(front_pid()?)
}

/// The app in front: its process and its bundle id.
pub fn frontmost_pid() -> Option<(i32, String)> {
  let pid = front_pid()?;
  Some((pid, of_pid(pid)?.0))
}

/// An app's windows, as Accessibility lists them (none without the permission).
pub fn windows(app: &El) -> Vec<(Window, El)> {
  app
    .elements("AXWindows")
    .into_iter()
    .filter_map(|w| {
      let id = w.window_id()?;
      let title = super::tree::clean(&w.text("AXTitle").unwrap_or_default());
      let minimized = w.flag("AXMinimized").unwrap_or(false);
      Some((Window { id, title, minimized }, w))
    })
    .collect()
}

/// The window a call means: the one it names, else the focused or main one, else the first that is not minimized.
pub fn window(app: &El, id: Option<u32>) -> Option<(Window, El)> {
  let all = windows(app);
  if let Some(id) = id {
    return all.into_iter().find(|(w, _)| w.id == id);
  }
  for attr in ["AXFocusedWindow", "AXMainWindow"] {
    if let Some(found) = app.element(attr).and_then(|w| w.window_id()).and_then(|id| all.iter().find(|(w, _)| w.id == id)) {
      return Some(found.clone());
    }
  }
  all.iter().find(|(w, _)| !w.minimized).or(all.first()).cloned()
}

#[derive(Clone, Debug)]
struct Installed {
  id: String,
  name: String,
  version: Option<String>,
}

fn read_plist(app: &Path) -> Option<Installed> {
  let v = plist::Value::from_file(app.join("Contents").join("Info.plist")).ok()?;
  let d = v.as_dictionary()?;
  let s = |k: &str| d.get(k).and_then(|v| v.as_string()).map(str::to_string).filter(|s| !s.is_empty());
  let id = s("CFBundleIdentifier")?;
  let name = app.file_stem().map(|n| n.to_string_lossy().to_string()).or_else(|| s("CFBundleName")).unwrap_or_else(|| id.clone());
  Some(Installed { id, name, version: s("CFBundleShortVersionString") })
}

fn scan(dir: &Path, depth: u8, out: &mut Vec<Installed>) {
  let Ok(entries) = std::fs::read_dir(dir) else { return };
  for e in entries.flatten() {
    let p = e.path();
    if p.extension().is_some_and(|x| x == "app") {
      if let Some(i) = read_plist(&p) {
        out.push(i);
      }
    } else if depth > 0 && p.is_dir() {
      scan(&p, depth - 1, out);
    }
  }
}

fn app_dirs() -> Vec<PathBuf> {
  let mut dirs = vec![PathBuf::from("/Applications"), PathBuf::from("/System/Applications")];
  if let Some(home) = std::env::var_os("HOME") {
    dirs.push(PathBuf::from(home).join("Applications"));
  }
  dirs
}

/// What is installed, read from the apps' own Info.plist; looked up again after a minute.
fn installed() -> Vec<Installed> {
  static CACHE: Mutex<Option<(Instant, Vec<Installed>)>> = Mutex::new(None);
  let mut cache = CACHE.lock().unwrap();
  if let Some((at, list)) = cache.as_ref() {
    if at.elapsed() < Duration::from_secs(60) {
      return list.clone();
    }
  }
  let mut list = vec![];
  for dir in app_dirs() {
    scan(&dir, 1, &mut list);
  }
  *cache = Some((Instant::now(), list.clone()));
  list
}

fn describe(id: &str, name: &str, version: Option<String>, running: bool, windows: Vec<Window>, own: &str, open: &Open) -> App {
  App { id: id.to_string(), name: name.to_string(), version, running, closed: guard::closed(id, own, open), read_only: guard::read_only(id, open), kind: guard::kind_of(id, own), windows }
}

/// Running apps first, by name; with `all`, the installed ones that do not run after them. `open`: the kinds the
/// person opened on this Mac.
pub fn list(all: bool, own: &str, open: &Open) -> Vec<App> {
  let known: HashMap<String, Installed> = installed().into_iter().map(|i| (i.id.to_lowercase(), i)).collect();
  let live = running();
  let mut out: Vec<App> = live
    .iter()
    .map(|r| {
      // A closed app's windows are not looked at either.
      let wins = if guard::closed(&r.id, own, open).is_some() { vec![] } else { El::app(r.pid).map(|e| windows(&e).into_iter().map(|(w, _)| w).collect()).unwrap_or_default() };
      describe(&r.id, &r.name, known.get(&r.id.to_lowercase()).and_then(|i| i.version.clone()), true, wins, own, open)
    })
    .collect();
  if all {
    let have: HashSet<String> = live.iter().map(|r| r.id.to_lowercase()).collect();
    let mut rest: Vec<&Installed> = known.values().filter(|i| !have.contains(&i.id.to_lowercase())).collect();
    rest.sort_by(|a, b| a.name.to_lowercase().cmp(&b.name.to_lowercase()));
    out.extend(rest.into_iter().map(|i| describe(&i.id, &i.name, i.version.clone(), false, vec![], own, open)));
  }
  out
}

/// One app as `list` gives it; none when it neither runs nor is installed.
pub fn one(bundle_id: &str, own: &str, open: &Open) -> Option<App> {
  if let Some(r) = find(bundle_id) {
    let version = installed().into_iter().find(|i| i.id.eq_ignore_ascii_case(&r.id)).and_then(|i| i.version);
    // A closed app's windows are not looked at.
    let wins = if guard::closed(&r.id, own, open).is_some() { vec![] } else { El::app(r.pid).map(|e| windows(&e).into_iter().map(|(w, _)| w).collect()).unwrap_or_default() };
    return Some(describe(&r.id, &r.name, version, true, wins, own, open));
  }
  installed().into_iter().find(|i| i.id.eq_ignore_ascii_case(bundle_id)).map(|i| describe(&i.id, &i.name, i.version, false, vec![], own, open))
}

/// A name for a refusal about an app that may not even run.
pub fn name_of(bundle_id: &str) -> String {
  find(bundle_id).map(|r| r.name).or_else(|| installed().into_iter().find(|i| i.id.eq_ignore_ascii_case(bundle_id)).map(|i| i.name)).unwrap_or_else(|| bundle_id.to_string())
}

/// Starts the app behind what the person is doing (`open -g`), and waits for it to show a window.
pub fn open(bundle_id: &str, own: &str, limits: &Open) -> Result<App, String> {
  let out = Command::new("/usr/bin/open").args(["-g", "-b", bundle_id]).output().map_err(|e| format!("refused: {e}"))?;
  if !out.status.success() {
    return Err(format!("not-running: no app {bundle_id} on this Mac"));
  }
  let end = Instant::now() + Duration::from_secs(10);
  loop {
    if let Some(app) = one(bundle_id, own, limits).filter(|a| a.running) {
      if !app.windows.is_empty() || !super::ax::trusted() || Instant::now() >= end {
        return Ok(app);
      }
    } else if Instant::now() >= end {
      return Err(format!("not-running: {bundle_id} did not start"));
    }
    std::thread::sleep(Duration::from_millis(200));
  }
}
