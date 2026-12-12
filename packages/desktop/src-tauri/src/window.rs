//! The hub's own web UI shows in "main" and, one conversation each, in the "chat-<n>" windows (no app commands but
//! dragging them on macOS); "setup" shows the app's own screens (ui/). Links that leave the hub's origin open in the
//! system browser; the hub's own downloads go into the Downloads folder; closing the hub window keeps the app in the
//! tray, closing a conversation's window drops it. Pio's bubble and its frame are in pio/.
//!
//! The app comes back as it was left: the hub window on the page it showed, the conversations' windows that were open
//! on theirs, each where it stood. The settings keep that (`main_frame`, `main_path`, `windows`), noted as the windows
//! move and as the person leaves them, and written when something changed (`save_left`).

use std::collections::HashMap;
use std::sync::atomic::{AtomicBool, AtomicU32, Ordering};
use std::sync::Mutex;

use tauri::ipc::CapabilityBuilder;
use tauri::webview::{DownloadEvent, NewWindowResponse, PageLoadEvent};
use tauri::{AppHandle, Manager, Url, WebviewUrl, WebviewWindow, WebviewWindowBuilder, Window, WindowEvent};
use tauri_plugin_opener::OpenerExt;

use crate::app::AppState;
use crate::deeplink::safe_path;
use crate::settings::{self, Frame, Mode, OwnWindow, Settings};

pub const MAIN: &str = "main";
pub const SETUP: &str = "setup";
/// A conversation in a window of its own: `chat-<n>` (the capability's `chat-*`).
const CHAT: &str = "chat-";

const MAIN_SIZE: (f64, f64) = (1200.0, 820.0);
const MAIN_MIN: (f64, f64) = (420.0, 520.0);
const CHAT_SIZE: (f64, f64) = (520.0, 760.0);
const CHAT_MIN: (f64, f64) = (380.0, 480.0);
/// Each new conversation window opens this far down and right of the window it came from.
const CASCADE: f64 = 28.0;
/// How much of a window's top edge stays on a screen, so the person can get hold of it.
const GRAB: (f64, f64) = (120.0, 48.0);
/// No more conversation windows than this come back with the app: the ones opened last.
const MAX_OWN: usize = 8;

/// The menu's "Clear cache" waits for the hub window's page to load (the window was closed).
static CLEAR_CACHE: AtomicBool = AtomicBool::new(false);
static NEXT_CHAT: AtomicU32 = AtomicU32::new(1);
/// The conversation windows that are open: (label, the page each was opened on).
static CHATS: Mutex<Vec<(String, String)>> = Mutex::new(Vec::new());
/// The hub's origin whose pages may drag the windows (macOS).
static DRAG: Mutex<Option<String>> = Mutex::new(None);
/// Each hub window's own key (by label): its top page learns it from `desktop_hello` and sends it back with what it
/// hands the app (`has_key`).
static KEYS: Mutex<Option<HashMap<String, String>>> = Mutex::new(None);
/// What the hub window's page is to be told once it has loaded (`tell_main`): the window was not open yet.
static FOR_MAIN: Mutex<Vec<String>> = Mutex::new(Vec::new());
/// What the app comes back to (the windows' places and pages) changed since it was last saved.
static LEFT_CHANGED: AtomicBool = AtomicBool::new(false);
/// The app is quitting or starting again: a window that closes now was not closed by the person.
static LEAVING: AtomicBool = AtomicBool::new(false);

pub fn is_chat(label: &str) -> bool {
  label.strip_prefix(CHAT).is_some_and(|n| !n.is_empty() && n.bytes().all(|b| b.is_ascii_digit()))
}

/// A window that shows the hub's pages.
pub fn is_hub(label: &str) -> bool {
  label == MAIN || is_chat(label)
}

/// An opaque backing even where WebKit has not painted yet (loading, resizing or rubber-band overscroll).
/// Matches the web UI's --canvas (packages/web/src/index.css: #f4f4f5 light, #0b0b0c dark). A transparent titlebar
/// must reveal our window, never the application behind it.
#[cfg(any(target_os = "macos", test))]
fn main_background(theme: tauri::Theme) -> tauri::window::Color {
  match theme {
    tauri::Theme::Dark => tauri::window::Color(11, 11, 12, 255),
    _ => tauri::window::Color(244, 244, 245, 255),
  }
}
/// The page clears what it keeps on this computer and says so (state/app.ts in the web UI); it may still be starting.
const CLEAR_CACHE_JS: &str = "(function f(n){ if (window.piomioClearCache) return void window.piomioClearCache(); if (n > 0) setTimeout(function(){ f(n - 1); }, 250); })(80)";

/// The menu's "Clear cache": the hub window's page clears its copy of the chats, lists and pictures, opening if closed.
pub fn clear_cache(app: &AppHandle) {
  if let Some(w) = app.get_webview_window(MAIN) {
    let _ = w.eval(CLEAR_CACHE_JS);
    show_main(app);
    return;
  }
  CLEAR_CACHE.store(true, Ordering::SeqCst);
  crate::app::open_ui(app);
}

/// What the hub's page learns about the window it is in. The version comes from the installed shell, even when its
/// page is served by a remote hub. `solo`: a conversation's own window, which shows that page alone (the address says
/// `solo=1` too, until the page goes elsewhere). `reauth`: `<scheme>://reauth` signs the window in again (the app runs
/// this hub itself). `notifications`: the app shows this hub's banners and can say whether the system lets it
/// (`<scheme>://notifications`, notify.rs). `banners`: the window's key, with which its page hands the app what waits
/// for the person when no hub of the app's shows it (`<scheme>://banners`, notify/page.rs); the script runs in the
/// window's top page only, so a frame inside it never learns the key.
fn desktop_hello(scheme: &str, test: bool, overlay: bool, version: &str, solo: bool, reauth: bool, notifications: bool, banners: &str) -> String {
  format!(
    "window.piomioDesktop = Object.freeze({{ scheme: {scheme:?}, test: {test}, overlayTitleBar: {overlay}, version: {version:?}, solo: {solo}, reauth: {reauth}, notifications: {notifications}, banners: {banners:?} }});"
  )
}

/// A fresh key for the hub window `label`.
fn new_key(label: &str) -> String {
  let key = crate::login::new_ticket();
  KEYS.lock().unwrap().get_or_insert_with(HashMap::new).insert(label.to_string(), key.clone());
  key
}

/// `key` is the one the hub window `label` was opened with.
pub fn has_key(label: &str, key: &str) -> bool {
  !key.is_empty() && KEYS.lock().unwrap().as_ref().and_then(|keys| keys.get(label)).is_some_and(|k| k == key)
}

/// The script that hands `detail` (JSON) to a hub page's `window.piomioBanner` (web state/banners.ts). The page may
/// still be starting: it is asked again for a while.
fn tell_js(detail: &str) -> String {
  format!("(function f(n){{ if (window.piomioBanner) return void window.piomioBanner({detail}); if (n > 0) setTimeout(function(){{ f(n - 1); }}, 250); }})(80)")
}

/// Tells the page in a hub window about the banners (`detail`: JSON). False when the window would not take it.
pub fn tell(w: &WebviewWindow, detail: &str) -> bool {
  w.eval(tell_js(detail)).is_ok()
}

/// Tells the hub window's page, now or once the window is open and its page has loaded.
pub fn tell_main(app: &AppHandle, detail: String) {
  match app.get_webview_window(MAIN) {
    Some(w) => {
      tell(&w, &detail);
    }
    None => {
      let mut waiting = FOR_MAIN.lock().unwrap();
      waiting.push(detail);
      // Only the newest few: nobody reads a pile of old reasons.
      let extra = waiting.len().saturating_sub(4);
      waiting.drain(..extra);
    }
  }
}

pub fn same_origin(a: &Url, b: &Url) -> bool {
  a.scheme() == b.scheme() && a.host_str() == b.host_str() && a.port_or_known_default() == b.port_or_known_default()
}

/// The app's own pages: tauri://localhost on macOS, http(s)://tauri.localhost on Windows.
pub fn is_local(u: &Url) -> bool {
  u.scheme() == "tauri" || u.host_str() == Some("tauri.localhost")
}

/// A hub window's page goes to `path` (one of its own routes) without loading again.
fn navigate(w: &WebviewWindow, path: &str) {
  let Ok(path) = serde_json::to_string(path) else { return };
  let _ = w.eval(format!("history.pushState(null, '', {path}); dispatchEvent(new PopStateEvent('popstate'))"));
}

/// The hub window's page goes to `path`, when the window exists.
pub fn navigate_main(app: &AppHandle, path: &str) {
  if let Some(w) = app.get_webview_window(MAIN) {
    navigate(&w, path);
  }
}

fn bring_forward(w: &WebviewWindow) {
  let _ = w.show();
  let _ = w.unminimize();
  let _ = w.set_focus();
}

/// Shows the hub window when it exists; false when it has to be opened first.
pub fn show_main(app: &AppHandle) -> bool {
  let Some(w) = app.get_webview_window(MAIN) else { return false };
  bring_forward(&w);
  dock(app, true);
  true
}

/// Every window that shows the hub's pages.
pub fn hub_windows(app: &AppHandle) -> Vec<WebviewWindow> {
  app.webview_windows().into_iter().filter(|(label, _)| is_hub(label)).map(|(_, w)| w).collect()
}

/// The hub window the person is in, if any.
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
pub fn focused_hub(app: &AppHandle) -> Option<WebviewWindow> {
  hub_windows(app).into_iter().find(|w| w.is_focused().unwrap_or(false))
}

/// The person is looking at `path` already: the hub window is in front (its page decides what to make of a message),
/// or that page's own window is.
pub fn in_front(app: &AppHandle, path: &str) -> bool {
  let watched = |label: &str| app.get_webview_window(label).is_some_and(|w| w.is_visible().unwrap_or(false) && w.is_focused().unwrap_or(false));
  if watched(MAIN) {
    return true;
  }
  let own: Vec<String> = CHATS.lock().unwrap().iter().filter(|(_, p)| p == path).map(|(label, _)| label.clone()).collect();
  own.iter().any(|label| watched(label))
}

/// The screens there are now, in points: what is left of each beside the menu bar, the Dock or the taskbar.
fn screens(app: &AppHandle) -> Vec<Frame> {
  let monitors = app.available_monitors().unwrap_or_default();
  monitors
    .iter()
    .map(|m| {
      let (scale, area) = (m.scale_factor(), m.work_area());
      Frame { x: area.position.x as f64 / scale, y: area.position.y as f64 / scale, w: area.size.width as f64 / scale, h: area.size.height as f64 / scale }
    })
    .collect()
}

/// `frame` as it opens on the screens there are now: no smaller than `min` and no larger than its screen, with its
/// top edge on that screen. None when it is on none of them (the screen it was left on is gone): the default place.
pub fn fit(frame: Frame, screens: &[Frame], min: (f64, f64)) -> Option<Frame> {
  if ![frame.x, frame.y, frame.w, frame.h].iter().all(|v| v.is_finite()) {
    return None;
  }
  let (w, h) = (frame.w.max(min.0), frame.h.max(min.1));
  let shared = |s: &Frame| {
    let across = (frame.x + w).min(s.x + s.w) - frame.x.max(s.x);
    let down = (frame.y + h).min(s.y + s.h) - frame.y.max(s.y);
    if across > 0.0 && down > 0.0 {
      across * down
    } else {
      0.0
    }
  };
  // The screen that shows most of it.
  let screen = screens.iter().filter(|s| s.w > 0.0 && s.h > 0.0).map(|s| (shared(s), s)).filter(|(area, _)| *area > 0.0).max_by(|a, b| a.0.total_cmp(&b.0))?.1;
  let (w, h) = (w.min(screen.w), h.min(screen.h));
  let grab = GRAB.0.min(w);
  Some(Frame {
    x: frame.x.clamp(screen.x - w + grab, screen.x + screen.w - grab),
    y: frame.y.clamp(screen.y, screen.y + (screen.h - GRAB.1).max(0.0)),
    w,
    h,
  })
}

/// A window's place in points. None while it is hidden, minimized or in full screen: those are not places to come
/// back to.
fn frame_of(window: &Window) -> Option<Frame> {
  let off = |r: tauri::Result<bool>| r.unwrap_or(true);
  if !window.is_visible().unwrap_or(false) || off(window.is_minimized()) || off(window.is_fullscreen()) {
    return None;
  }
  // Windows: a maximized window reports the whole screen and a corner off it.
  if cfg!(not(target_os = "macos")) && off(window.is_maximized()) {
    return None;
  }
  let (Ok(at), Ok(size), Ok(scale)) = (window.outer_position(), window.inner_size(), window.scale_factor()) else { return None };
  if scale <= 0.0 || size.width == 0 || size.height == 0 {
    return None;
  }
  Some(Frame { x: at.x as f64 / scale, y: at.y as f64 / scale, w: size.width as f64 / scale, h: size.height as f64 / scale })
}

/// The place of the hub window `label` as it is kept: the hub window's own, or that of a conversation's window that
/// is open. True when it changed.
fn keep_frame(s: &mut Settings, label: &str, frame: Frame) -> bool {
  let kept = if label == MAIN { Some(&mut s.main_frame) } else { own_mut(s, label).map(|own| &mut own.frame) };
  match kept {
    Some(kept) if *kept != Some(frame) => {
      *kept = Some(frame);
      true
    }
    _ => false,
  }
}

/// The conversation's window `label`, as the settings remember it.
fn own_mut<'a>(s: &'a mut Settings, label: &str) -> Option<&'a mut OwnWindow> {
  s.windows.iter_mut().find(|own| own.label.as_deref() == Some(label))
}

/// A hub window's place, kept in the settings (written by `save_left`).
fn note_frame(window: &Window) {
  let Some(frame) = frame_of(window) else { return };
  let Some(st) = window.app_handle().try_state::<AppState>() else { return };
  if keep_frame(&mut st.settings.lock().unwrap(), window.label(), frame) {
    LEFT_CHANGED.store(true, Ordering::SeqCst);
  }
}

/// The address a hub window's page shows now, if it shows one. macOS: asked of WebKit itself, since Tauri's `url()`
/// panics while the view has no page (its first load failed, or its process died).
#[cfg(target_os = "macos")]
fn page_url(w: &WebviewWindow) -> Option<Url> {
  let (tx, rx) = std::sync::mpsc::channel();
  w.with_webview(move |view| {
    // SAFETY: the window's own WKWebView, alive for this call on the main thread.
    let _ = tx.send(unsafe { (view.inner() as *const objc2::runtime::AnyObject).as_ref() }.and_then(address_of));
  })
  .ok()?;
  // Answered at once on the main thread, and from another as soon as the main one gets to it.
  Url::parse(&rx.recv_timeout(std::time::Duration::from_secs(1)).ok()??).ok()
}

/// The address an object answers as its `URL` (a web view's page), when it has one.
#[cfg(target_os = "macos")]
fn address_of(holder: &objc2::runtime::AnyObject) -> Option<String> {
  use objc2::rc::Retained;
  use objc2::runtime::AnyObject;
  // SAFETY: `URL` answers an NSURL or nil, and its `absoluteString` an NSString or nil.
  let url: Option<Retained<AnyObject>> = unsafe { objc2::msg_send![holder, URL] };
  let text: Option<Retained<objc2_foundation::NSString>> = unsafe { objc2::msg_send![&*url?, absoluteString] };
  text.map(|t| t.to_string())
}

#[cfg(not(target_os = "macos"))]
fn page_url(w: &WebviewWindow) -> Option<Url> {
  w.url().ok()
}

/// The hub's page an address shows (its path alone), when it is one a window may come back to.
fn page_path(url: &Url) -> Option<String> {
  let path = url.path();
  (matches!(url.scheme(), "http" | "https") && safe_path(path)).then(|| path.to_string())
}

/// The pages the hub's windows show (`seen`: label and path) as they are kept: the hub window's unless it is the
/// start page, and each open conversation window's. True when something changed.
fn keep_pages(s: &mut Settings, seen: &[(String, String)]) -> bool {
  let mut changed = false;
  for (label, path) in seen {
    if label == MAIN {
      let path = (path != "/").then(|| path.clone());
      if s.main_path != path {
        s.main_path = path;
        changed = true;
      }
    } else if let Some(own) = own_mut(s, label).filter(|own| own.path != *path) {
      own.path = path.clone();
      changed = true;
    }
  }
  changed
}

/// The pages the hub's windows show now, kept in the settings (written by `save_left`). The page moves between its
/// routes without telling the app, so this asks: as the person leaves a window and as the app quits.
fn note_pages(app: &AppHandle) {
  let Some(st) = app.try_state::<AppState>() else { return };
  // Asked before the settings are taken: a window answers on the main thread, which may be waiting for them.
  let seen: Vec<(String, String)> = hub_windows(app).iter().filter_map(|w| Some((w.label().to_string(), page_path(&page_url(w)?)?))).collect();
  if keep_pages(&mut st.settings.lock().unwrap(), &seen) {
    LEFT_CHANGED.store(true, Ordering::SeqCst);
  }
}

/// Writes down what the app comes back to when it changed: as a window is opened, put away, closed or left, and as
/// the app quits.
pub fn save_left(app: &AppHandle) {
  let Some(st) = app.try_state::<AppState>() else { return };
  if LEFT_CHANGED.swap(false, Ordering::SeqCst) {
    let s = st.settings.lock().unwrap();
    // Not after a reset, which deleted the settings and must not bring them back.
    if s.mode.is_some() {
      let _ = settings::save(&st.paths.config_dir, &s);
    }
  }
}

/// The app is about to quit or to start again (an update): the pages its windows show are noted while they can still
/// be asked, and the windows that close from here on stay remembered.
pub fn leave(app: &AppHandle) {
  LEAVING.store(true, Ordering::SeqCst);
  note_pages(app);
  save_left(app);
}

/// Which of the conversation windows the app remembers come back: those on one of the hub's pages, one for a page,
/// the newest `MAX_OWN`.
fn to_restore(left: Vec<OwnWindow>) -> Vec<OwnWindow> {
  let mut back: Vec<OwnWindow> = Vec::new();
  for own in left {
    if safe_path(&own.path) && !back.iter().any(|b| b.path == own.path) {
      back.push(own);
    }
  }
  let extra = back.len().saturating_sub(MAX_OWN);
  back.drain(..extra);
  back
}

/// The conversation windows that were open when the app last quit and are not back yet, for `restore_chat`: each is
/// handed out once, and remembered again by the window that opens for it.
pub fn take_left(app: &AppHandle) -> Vec<OwnWindow> {
  let st = app.state::<AppState>();
  let mut s = st.settings.lock().unwrap();
  let (left, open): (Vec<OwnWindow>, Vec<OwnWindow>) = std::mem::take(&mut s.windows).into_iter().partition(|own| own.label.is_none());
  s.windows = open;
  if !left.is_empty() {
    LEFT_CHANGED.store(true, Ordering::SeqCst);
  }
  to_restore(left)
}

/// The page the hub window opens on when it showed one that is not the start page the last time.
pub fn left_page(app: &AppHandle) -> Option<String> {
  app.state::<AppState>().settings.lock().unwrap().main_path.clone().filter(|p| safe_path(p))
}

/// The page zoom levels of the View menu.
#[cfg(any(target_os = "macos", test))]
const ZOOMS: [f64; 11] = [0.5, 0.67, 0.75, 0.8, 0.9, 1.0, 1.1, 1.25, 1.5, 1.75, 2.0];

/// The zoom one step in (`step` 1) or out (-1) from `now`, or the actual size (0).
#[cfg(any(target_os = "macos", test))]
pub fn next_zoom(now: f64, step: i8) -> f64 {
  let near = |z: f64| (z - now).abs() < 0.005;
  match step {
    1 => ZOOMS.iter().copied().find(|z| *z > now && !near(*z)).unwrap_or(ZOOMS[ZOOMS.len() - 1]),
    -1 => ZOOMS.iter().rev().copied().find(|z| *z < now && !near(*z)).unwrap_or(ZOOMS[0]),
    _ => 1.0,
  }
}

/// The look as the windowing system names it.
#[cfg(any(target_os = "macos", test))]
pub fn theme_of(look: settings::Appearance) -> tauri::Theme {
  match look {
    settings::Appearance::Light => tauri::Theme::Light,
    settings::Appearance::Dark => tauri::Theme::Dark,
  }
}

/// Gives the app its look: the person's choice, or the system's (none). On macOS the look is the whole app's, so its
/// menus and every window take it, and the hub's pages follow it as their `prefers-color-scheme`.
#[cfg(target_os = "macos")]
pub fn apply_appearance(app: &AppHandle, look: Option<settings::Appearance>) {
  app.set_theme(look.map(theme_of));
  // The window's backing shows while a page loads: it changes with the look at once (back to the system's look, the
  // window says which that is in its ThemeChanged, on_event below).
  if let Some(theme) = look.map(theme_of) {
    for w in hub_windows(app) {
      let _ = w.set_background_color(Some(main_background(theme)));
    }
  }
  crate::menu::show_appearance(look);
}

/// The View menu's Appearance: applied now and remembered for the next start.
#[cfg(target_os = "macos")]
pub fn set_appearance(app: &AppHandle, look: Option<settings::Appearance>) {
  let st = app.state::<AppState>();
  {
    let mut s = st.settings.lock().unwrap();
    s.appearance = look;
    if s.mode.is_some() {
      let _ = settings::save(&st.paths.config_dir, &s);
    }
  }
  apply_appearance(app, look);
}

/// The View menu's zoom: every hub window's page, remembered for the windows to come and the next start.
#[cfg(target_os = "macos")]
pub fn zoom(app: &AppHandle, step: i8) {
  let st = app.state::<AppState>();
  let zoom = {
    let mut s = st.settings.lock().unwrap();
    let zoom = next_zoom(s.zoom.unwrap_or(1.0), step);
    s.zoom = (zoom != 1.0).then_some(zoom);
    if s.mode.is_some() {
      let _ = settings::save(&st.paths.config_dir, &s);
    }
    zoom
  };
  for w in hub_windows(app) {
    let _ = w.set_zoom(zoom);
  }
}

/// macOS: the hub's pages mark where their windows are dragged from (data-tauri-drag-region): the one app command the
/// hub's origin gets, with the double click that zooms the window, in the hub window and the conversations' alike.
fn grant_drag(app: &AppHandle, url: &Url) -> tauri::Result<()> {
  let origin = url.origin().ascii_serialization();
  let mut granted = DRAG.lock().unwrap();
  if granted.as_deref() == Some(origin.as_str()) {
    return Ok(());
  }
  app.add_capability(
    CapabilityBuilder::new("hub-window-drag")
      .local(false)
      .remote(origin.clone())
      .window(MAIN)
      .window(format!("{CHAT}*"))
      .permission("core:window:allow-start-dragging")
      .permission("core:window:allow-internal-toggle-maximize"),
  )?;
  *granted = Some(origin);
  Ok(())
}

/// Where a hub window opens.
struct Place {
  size: (f64, f64),
  min: (f64, f64),
  /// Its top-left corner in points; the system's choice without one.
  at: Option<(f64, f64)>,
  /// A conversation's own window.
  solo: bool,
  /// It takes the keyboard as it opens. Not the windows that come back with the app: the hub window keeps it.
  front: bool,
}

/// A window on the hub's pages at `url`: the hub window and the conversations' are the same but for their place.
fn open_hub(app: &AppHandle, label: &str, url: Url, place: Place) -> tauri::Result<WebviewWindow> {
  let origin = url.clone();
  let hub = url.clone();
  let browser = app.clone();
  let popups = app.clone();
  let from = label.to_string();
  let main = label == MAIN;
  let st = app.state::<AppState>();
  let flavor = st.paths.flavor.clone();
  let scheme = flavor.scheme();
  let (reauth, zoom) = {
    let s = st.settings.lock().unwrap();
    (s.mode == Some(Mode::Hub), s.zoom)
  };
  // macOS: no title bar strip. The window's buttons sit in the sidebar's top row, and the hub's page marks where the
  // window is dragged from. Not for a hub at an IPv6 address, which a capability's URL pattern cannot name.
  let overlay = cfg!(target_os = "macos") && url.host_str().is_some_and(|h| !h.starts_with('['));
  if overlay {
    grant_drag(app, &url)?;
  }
  // The hub's settings page offers "Quit" and "Reset Piomio…" when it runs in this window (deeplink.rs).
  // Banners come from the hub the app runs, or from the page itself where no hub of the app's shows them (a window on
  // another computer's hub, a hub that is a standby replica): either way the page may ask what the system allows.
  let notifications = crate::notify::tells_permission();
  let hello = desktop_hello(scheme, flavor.test, overlay, &app.package_info().version.to_string(), place.solo, reauth, notifications, &new_key(label));
  let mut builder = WebviewWindowBuilder::new(app, label, WebviewUrl::External(url))
    .title(&app.package_info().name)
    .initialization_script(hello)
    .inner_size(place.size.0, place.size.1)
    .min_inner_size(place.min.0, place.min.1)
    .focused(place.front)
    // The page handles drags itself: kanban cards between columns, files dropped into the chat. Tauri's own file-drop
    // handler answers WebKit's dragging callbacks instead of passing them on, so the page would hear dragstart and never
    // dragover or drop.
    .disable_drag_drop_handler()
    .on_page_load(move |w, p| {
      if main && p.event() == PageLoadEvent::Finished && CLEAR_CACHE.swap(false, Ordering::SeqCst) {
        let _ = w.eval(CLEAR_CACHE_JS);
      }
      if main && p.event() == PageLoadEvent::Finished {
        for detail in FOR_MAIN.lock().unwrap().drain(..) {
          let _ = w.eval(tell_js(&detail));
        }
      }
    })
    .on_navigation(move |u| {
      if same_origin(u, &origin) || u.scheme() == "about" || u.scheme() == "blob" {
        return true;
      }
      if u.scheme() == scheme {
        crate::app::on_window_link(&browser, &from, u);
        return false;
      }
      let _ = browser.opener().open_url(u.as_str(), None::<&str>);
      false
    })
    .on_new_window(move |u, _| {
      let _ = popups.opener().open_url(u.as_str(), None::<&str>);
      NewWindowResponse::Deny
    })
    // The media viewer's download button: WebKit saves the file into Downloads under a free name, and the page hears
    // when it is there (state/viewer.ts). Only the hub's own files.
    .on_download(move |webview, event| match event {
      DownloadEvent::Requested { url, .. } => same_origin(&url, &hub),
      DownloadEvent::Finished { path, success, .. } => {
        let name = path.as_ref().and_then(|p| p.file_name()).map(|n| n.to_string_lossy().into_owned()).unwrap_or_default();
        let detail = serde_json::json!({ "type": "download", "ok": success, "name": name });
        let _ = webview.eval(format!("window.dispatchEvent(new CustomEvent('piomio-desktop', {{ detail: {detail} }}))"));
        true
      }
      _ => true,
    });
  if let Some((x, y)) = place.at {
    builder = builder.position(x, y);
  }
  // The buttons' centre lines up with the search row and the conversation's top bar, 27.5 points down, and their left
  // edge with the mark under them, 12 points in (Layout.tsx). The first click on an inactive window reaches the page,
  // so the window drags from its top row without being clicked first.
  #[cfg(target_os = "macos")]
  let builder = {
    // These are the hub's windows; only Pio's separate companion windows are transparent.
    let builder = builder.transparent(false).background_color(main_background(tauri::Theme::Light));
    if overlay {
      builder
        .title_bar_style(tauri::TitleBarStyle::Overlay)
        .hidden_title(true)
        .traffic_light_position(tauri::LogicalPosition::new(12.0, 29.5))
        .accept_first_mouse(true)
    } else {
      builder
    }
  };
  let window = builder.build()?;
  #[cfg(target_os = "macos")]
  if let Ok(theme) = window.theme() {
    window.set_background_color(Some(main_background(theme)))?;
  }
  if let Some(zoom) = zoom {
    let _ = window.set_zoom(zoom);
  }
  Ok(window)
}

/// The hub window, where it was left when that place is still on a screen.
pub fn open_main(app: &AppHandle, url: Url) -> tauri::Result<()> {
  if show_main(app) {
    return Ok(());
  }
  let left = app.state::<AppState>().settings.lock().unwrap().main_frame;
  let place = match left.and_then(|f| fit(f, &screens(app), MAIN_MIN)) {
    Some(f) => Place { size: (f.w, f.h), min: MAIN_MIN, at: Some((f.x, f.y)), solo: false, front: true },
    None => Place { size: MAIN_SIZE, min: MAIN_MIN, at: None, solo: false, front: true },
  };
  open_hub(app, MAIN, url, place)?;
  dock(app, true);
  Ok(())
}

/// Brings the window that `path` has of its own to the front, on that page again wherever it went since; false when
/// it has none.
pub fn show_chat(app: &AppHandle, path: &str) -> bool {
  let open = CHATS.lock().unwrap().iter().find(|(_, p)| p == path).map(|(label, _)| label.clone());
  let Some(w) = open.and_then(|label| app.get_webview_window(&label)) else { return false };
  navigate(&w, path);
  bring_forward(&w);
  dock(app, true);
  true
}

/// One of the hub's pages (`path`, which `url` shows) in a window of its own, a step down and right of the window
/// `from` it was asked from. A page that has its window already gets that one back in front.
pub fn open_chat(app: &AppHandle, from: &str, url: Url, path: &str) -> tauri::Result<()> {
  if show_chat(app, path) {
    return Ok(());
  }
  open_own(app, from, url, path, None, true)?;
  save_left(app);
  Ok(())
}

/// A conversation's window that was open when the app last quit (`take_left`), back on its page (which `url` shows)
/// where it stood, when that place is still on a screen. It does not take the keyboard from the hub window.
pub fn restore_chat(app: &AppHandle, url: Url, left: &OwnWindow) -> tauri::Result<()> {
  if CHATS.lock().unwrap().iter().any(|(_, p)| *p == left.path) {
    return Ok(());
  }
  open_own(app, MAIN, url, &left.path, left.frame, false)
}

/// A window of its own for `path`: at `left` when that is still on a screen, else a step down and right of the window
/// `from`. The settings remember it from here on, until the person closes it.
fn open_own(app: &AppHandle, from: &str, url: Url, path: &str, left: Option<Frame>, front: bool) -> tauri::Result<()> {
  let label = format!("{CHAT}{}", NEXT_CHAT.fetch_add(1, Ordering::SeqCst));
  let steps = (1 + CHATS.lock().unwrap().len() % 8) as f64;
  let screens = screens(app);
  let beside = || {
    let w = app.get_webview_window(from)?;
    let (at, scale) = (w.outer_position().ok()?, w.scale_factor().ok()?);
    let frame = Frame { x: at.x as f64 / scale + CASCADE * steps, y: at.y as f64 / scale + CASCADE * steps, w: CHAT_SIZE.0, h: CHAT_SIZE.1 };
    fit(frame, &screens, CHAT_MIN)
  };
  let frame = left.and_then(|f| fit(f, &screens, CHAT_MIN)).or_else(beside);
  let place = match frame {
    Some(f) => Place { size: (f.w, f.h), min: CHAT_MIN, at: Some((f.x, f.y)), solo: true, front },
    None => Place { size: CHAT_SIZE, min: CHAT_MIN, at: None, solo: true, front },
  };
  CHATS.lock().unwrap().push((label.clone(), path.to_string()));
  app.state::<AppState>().settings.lock().unwrap().windows.push(OwnWindow { path: path.to_string(), frame, label: Some(label.clone()) });
  LEFT_CHANGED.store(true, Ordering::SeqCst);
  if let Err(e) = open_hub(app, &label, url, place) {
    forget_chat(&label);
    forget_own(app, &label);
    return Err(e);
  }
  dock(app, true);
  Ok(())
}

fn forget_chat(label: &str) {
  CHATS.lock().unwrap().retain(|(l, _)| l != label);
}

/// The conversation's window `label` does not come back with the app: the person closed it.
fn forget_own(app: &AppHandle, label: &str) {
  let Some(st) = app.try_state::<AppState>() else { return };
  let mut s = st.settings.lock().unwrap();
  let before = s.windows.len();
  s.windows.retain(|own| own.label.as_deref() != Some(label));
  if s.windows.len() != before {
    LEFT_CHANGED.store(true, Ordering::SeqCst);
  }
}

/// The setup window, reloaded when it is already open so it shows the current state.
pub fn open_setup(app: &AppHandle) -> tauri::Result<()> {
  if let Some(w) = app.get_webview_window(SETUP) {
    w.eval("location.reload()")?;
    w.show()?;
    w.set_focus()?;
  } else {
    WebviewWindowBuilder::new(app, SETUP, WebviewUrl::App("index.html".into()))
      .title(&app.package_info().name)
      .inner_size(560.0, 660.0)
      .resizable(false)
      .center()
      .on_navigation(is_local)
      .build()?;
  }
  dock(app, true);
  Ok(())
}

pub fn close_setup(app: &AppHandle) {
  if let Some(w) = app.get_webview_window(SETUP) {
    let _ = w.close();
  }
}

/// Drops the hub's windows (their pages belong to the previous mode or hub): the hub window and every conversation's,
/// and the pages the app would have come back to.
pub fn close_hub(app: &AppHandle) {
  if let Some(st) = app.try_state::<AppState>() {
    let mut s = st.settings.lock().unwrap();
    if s.main_path.take().is_some() || !s.windows.is_empty() {
      s.windows.clear();
      LEFT_CHANGED.store(true, Ordering::SeqCst);
    }
  }
  save_left(app);
  for w in hub_windows(app) {
    let _ = w.destroy();
  }
  CHATS.lock().unwrap().clear();
}

/// Closing the hub window only hides it, closing a conversation's window drops it (it does not come back with the
/// app); closing the setup window before anything was chosen quits. Pio's bubble closes only by its own "hide" or the
/// hub window's page (pio/).
pub fn on_event(window: &Window, event: &WindowEvent) {
  let app = window.app_handle();
  let label = window.label();
  match event {
    #[cfg(target_os = "macos")]
    WindowEvent::ThemeChanged(theme) if is_hub(label) => {
      if let Some(w) = app.get_webview_window(label) {
        let _ = w.set_background_color(Some(main_background(*theme)));
      }
    }
    WindowEvent::CloseRequested { api, .. } if label == MAIN => {
      api.prevent_close();
      note_frame(window);
      note_pages(app);
      save_left(app);
      let _ = window.hide();
      hide_dock_if_idle(app, None);
    }
    // The person closed it. As the app quits its windows go without being asked, and stay remembered.
    WindowEvent::CloseRequested { .. } if is_chat(label) && !LEAVING.load(Ordering::SeqCst) => {
      forget_own(app, label);
      save_left(app);
    }
    WindowEvent::Moved(_) | WindowEvent::Resized(_) if is_hub(label) => note_frame(window),
    WindowEvent::Focused(false) if is_hub(label) => {
      note_pages(app);
      save_left(app);
    }
    WindowEvent::Destroyed if is_chat(label) => {
      forget_chat(label);
      hide_dock_if_idle(app, Some(label));
    }
    WindowEvent::CloseRequested { api, .. } if label == crate::pio::PIO => api.prevent_close(),
    WindowEvent::Moved(_) if label == crate::pio::PIO => crate::pio::on_moved(window),
    WindowEvent::Destroyed if label == crate::pio::PIO => crate::pio::on_closed(app),
    WindowEvent::Destroyed if label == SETUP => {
      let first_run = app.try_state::<AppState>().map(|s| s.settings.lock().unwrap().mode.is_none()).unwrap_or(true);
      if let Some(s) = app.try_state::<AppState>() {
        *s.reset.lock().unwrap() = false;
      }
      if first_run {
        app.exit(0);
      } else {
        hide_dock_if_idle(app, Some(SETUP));
      }
    }
    _ => {}
  }
}

/// No Dock icon once none of the app's windows shows: not the hub window, a conversation's or the setup screens.
/// `gone`: the window that is closing right now.
fn hide_dock_if_idle(app: &AppHandle, gone: Option<&str>) {
  let visible = app
    .webview_windows()
    .iter()
    .any(|(label, w)| (is_hub(label) || label == SETUP) && Some(label.as_str()) != gone && w.is_visible().unwrap_or(false));
  if !visible {
    dock(app, false);
  }
}

/// macOS: a Dock icon only while a window is open; the menu bar icon stays. The icon comes back with its badge, and
/// on Windows the hub window's taskbar button with its mark (notify.rs).
pub fn dock(app: &AppHandle, visible: bool) {
  #[cfg(target_os = "macos")]
  let _ = app.set_activation_policy(if visible { tauri::ActivationPolicy::Regular } else { tauri::ActivationPolicy::Accessory });
  if visible {
    crate::notify::show_badge(app);
  }
}

#[cfg(test)]
mod tests {
  use super::*;

  #[test]
  fn the_main_window_backing_is_opaque_in_both_appearances() {
    for theme in [tauri::Theme::Light, tauri::Theme::Dark] {
      assert_eq!(main_background(theme).3, 255, "the desktop behind the hub must never show through");
    }
    assert_ne!(main_background(tauri::Theme::Light), main_background(tauri::Theme::Dark));
  }

  #[test]
  fn the_backing_is_the_pages_canvas() {
    assert_eq!(main_background(tauri::Theme::Light), tauri::window::Color(0xf4, 0xf4, 0xf5, 255));
    assert_eq!(main_background(tauri::Theme::Dark), tauri::window::Color(0x0b, 0x0b, 0x0c, 255));
  }

  #[test]
  fn names_the_look_for_the_windows() {
    assert_eq!(theme_of(settings::Appearance::Light), tauri::Theme::Light);
    assert_eq!(theme_of(settings::Appearance::Dark), tauri::Theme::Dark);
  }

  #[test]
  fn announces_the_installed_shell_version() {
    assert_eq!(desktop_hello("piomio", false, true, "0.2.25", false, true, true, "k-1_2"),
      "window.piomioDesktop = Object.freeze({ scheme: \"piomio\", test: false, overlayTitleBar: true, version: \"0.2.25\", solo: false, reauth: true, notifications: true, banners: \"k-1_2\" });");
    assert!(desktop_hello("piomio-test", true, false, "0.4.0", true, false, false, "k").ends_with("solo: true, reauth: false, notifications: false, banners: \"k\" });"));
  }
  #[test]
  fn a_hub_window_has_a_key_of_its_own() {
    let a = new_key("chat-901");
    let b = new_key("chat-902");
    assert!(a.len() >= 32 && a != b);
    assert!(has_key("chat-901", &a) && has_key("chat-902", &b));
    assert!(!has_key("chat-901", &b) && !has_key("chat-903", &a) && !has_key("chat-901", ""));
    // Opened again, the window has a new one.
    let again = new_key("chat-901");
    assert!(has_key("chat-901", &again) && !has_key("chat-901", &a));
  }

  #[test]
  fn tells_a_page_that_may_still_be_starting() {
    let js = tell_js(r#"{"type":"failed","id":"n_1"}"#);
    assert_eq!(js, r#"(function f(n){ if (window.piomioBanner) return void window.piomioBanner({"type":"failed","id":"n_1"}); if (n > 0) setTimeout(function(){ f(n - 1); }, 250); })(80)"#);
  }


  #[test]
  fn knows_the_hubs_windows() {
    assert!(is_hub("main") && is_hub("chat-1") && is_hub("chat-42"));
    assert!(is_chat("chat-7") && !is_chat("main"));
    for other in ["setup", "pio", "chat-", "chat-x", "chat-1x", "computer-teach", "chat"] {
      assert!(!is_hub(other), "{other}");
    }
  }

  const LAPTOP: Frame = Frame { x: 0.0, y: 25.0, w: 1512.0, h: 920.0 };
  /// A second screen to the left of the first, taller.
  const LEFT: Frame = Frame { x: -2560.0, y: -200.0, w: 2560.0, h: 1415.0 };

  #[test]
  fn a_window_comes_back_where_it_was_left() {
    let left = Frame { x: 120.0, y: 80.0, w: 1100.0, h: 760.0 };
    assert_eq!(fit(left, &[LAPTOP], MAIN_MIN), Some(left));
    let other = Frame { x: -2000.0, y: 100.0, w: 1400.0, h: 900.0 };
    assert_eq!(fit(other, &[LAPTOP, LEFT], MAIN_MIN), Some(other));
    // Across two screens: the one that shows most of it keeps it, where it was.
    let across = Frame { x: -300.0, y: 100.0, w: 1200.0, h: 700.0 };
    assert_eq!(fit(across, &[LAPTOP, LEFT], MAIN_MIN), Some(across));
  }

  #[test]
  fn a_window_never_comes_back_off_the_screens() {
    // Its screen is gone: the default place.
    assert_eq!(fit(Frame { x: -2000.0, y: 100.0, w: 1400.0, h: 900.0 }, &[LAPTOP], MAIN_MIN), None);
    assert_eq!(fit(Frame { x: 5000.0, y: 5000.0, w: 800.0, h: 600.0 }, &[LAPTOP, LEFT], MAIN_MIN), None);
    assert_eq!(fit(Frame { x: 100.0, y: 100.0, w: 800.0, h: 600.0 }, &[], MAIN_MIN), None);
    assert_eq!(fit(Frame { x: f64::NAN, y: 100.0, w: 800.0, h: 600.0 }, &[LAPTOP], MAIN_MIN), None);
    assert_eq!(fit(Frame { x: 100.0, y: 100.0, w: f64::INFINITY, h: 600.0 }, &[LAPTOP], MAIN_MIN), None);
    // Its top edge under the menu bar or below the screen: back onto it.
    let high = fit(Frame { x: 200.0, y: -300.0, w: 900.0, h: 700.0 }, &[LAPTOP], MAIN_MIN).unwrap();
    assert_eq!((high.x, high.y), (200.0, 25.0));
    let low = fit(Frame { x: 200.0, y: 930.0, w: 900.0, h: 700.0 }, &[LAPTOP], MAIN_MIN).unwrap();
    assert_eq!(low.y, 25.0 + 920.0 - GRAB.1);
    // Nearly all of it past an edge: enough comes back to get hold of.
    let right = fit(Frame { x: 1500.0, y: 100.0, w: 900.0, h: 700.0 }, &[LAPTOP], MAIN_MIN).unwrap();
    assert_eq!(right.x, 1512.0 - GRAB.0);
    let far_left = fit(Frame { x: -890.0, y: 100.0, w: 900.0, h: 700.0 }, &[LAPTOP], MAIN_MIN).unwrap();
    assert_eq!(far_left.x, -900.0 + GRAB.0);
  }

  #[test]
  fn a_window_fits_its_screen() {
    // Left on a larger screen that is gone, still over this one: no larger than this one.
    let big = fit(Frame { x: -100.0, y: 0.0, w: 2400.0, h: 1300.0 }, &[LAPTOP], MAIN_MIN).unwrap();
    assert_eq!((big.w, big.h, big.y), (1512.0, 920.0, 25.0));
    assert!(big.x >= -1512.0 + GRAB.0 && big.x <= 1512.0 - GRAB.0);
    // A size from a broken file: no smaller than the window may be.
    let tiny = fit(Frame { x: 100.0, y: 100.0, w: 10.0, h: -5.0 }, &[LAPTOP], MAIN_MIN).unwrap();
    assert_eq!((tiny.w, tiny.h), MAIN_MIN);
    // A screen smaller than the smallest window.
    let small = Frame { x: 0.0, y: 0.0, w: 300.0, h: 200.0 };
    assert_eq!(fit(Frame { x: 10.0, y: 10.0, w: 500.0, h: 700.0 }, &[small], CHAT_MIN), Some(Frame { x: 10.0, y: 10.0, w: 300.0, h: 200.0 }));
    assert_eq!(fit(Frame { x: 10.0, y: 10.0, w: 500.0, h: 700.0 }, &[Frame { x: 0.0, y: 0.0, w: 0.0, h: 0.0 }], CHAT_MIN), None);
  }

  fn own(path: &str, label: Option<&str>) -> OwnWindow {
    OwnWindow { path: path.into(), frame: None, label: label.map(Into::into) }
  }

  #[test]
  fn reads_the_page_a_window_shows() {
    let path = |s: &str| page_path(&Url::parse(s).unwrap());
    assert_eq!(path("http://127.0.0.1:41780/chat/c_1?solo=1#desktop=abc"), Some("/chat/c_1".into()));
    assert_eq!(path("https://bot.example.com/agent/my%20agent"), Some("/agent/my%20agent".into()));
    assert_eq!(path("http://127.0.0.1:41780/"), Some("/".into()));
    // Letters outside ASCII arrive escaped, as the page's own links have them.
    assert_eq!(path("http://127.0.0.1:41780/agent/кодер"), Some("/agent/%D0%BA%D0%BE%D0%B4%D0%B5%D1%80".into()));
    for other in ["about:blank", "blob:http://127.0.0.1:41780/1b2c", "piomio://window?path=/chat/c_1", "http://127.0.0.1:41780//evil.example/x", "http://127.0.0.1:41780/a;b"] {
      assert_eq!(path(other), None, "{other}");
    }
    assert_eq!(path(&format!("http://127.0.0.1:41780/{}", "a".repeat(600))), None);
  }

  #[cfg(target_os = "macos")]
  #[test]
  fn asks_for_an_address_that_may_not_be_there() {
    use objc2::rc::Retained;
    use objc2::runtime::AnyObject;
    use objc2::{class, msg_send};
    // A request stands in for the web view: both answer `URL` with an NSURL, or with nil when they have none.
    let text = objc2_foundation::NSString::from_str("http://127.0.0.1:41780/chat/c_1?solo=1");
    let url: Retained<AnyObject> = unsafe { msg_send![class!(NSURL), URLWithString: &*text] };
    let request: Retained<AnyObject> = unsafe { msg_send![class!(NSURLRequest), requestWithURL: &*url] };
    assert_eq!(address_of(&request).as_deref(), Some("http://127.0.0.1:41780/chat/c_1?solo=1"));
    let empty: Retained<AnyObject> = unsafe { msg_send![class!(NSMutableURLRequest), new] };
    assert_eq!(address_of(&empty), None);
  }

  #[test]
  fn keeps_the_pages_the_windows_show() {
    let mut s = Settings { windows: vec![own("/chat/c_1", Some("chat-1")), own("/tasks/t_9", None)], ..Settings::default() };
    let seen = |pairs: &[(&str, &str)]| pairs.iter().map(|(l, p)| (l.to_string(), p.to_string())).collect::<Vec<_>>();
    assert!(keep_pages(&mut s, &seen(&[("main", "/tasks/t_1"), ("chat-1", "/chat/c_2")])));
    assert_eq!(s.main_path.as_deref(), Some("/tasks/t_1"));
    // The window that is open follows its page; the one that is not back yet keeps the page it was left on.
    assert_eq!(s.windows, vec![own("/chat/c_2", Some("chat-1")), own("/tasks/t_9", None)]);
    // Nothing moved: nothing to write.
    assert!(!keep_pages(&mut s, &seen(&[("main", "/tasks/t_1"), ("chat-1", "/chat/c_2")])));
    // A window that could not be asked keeps what it had; a window nobody remembers adds nothing.
    assert!(!keep_pages(&mut s, &seen(&[("chat-7", "/chat/c_7")])));
    assert_eq!((s.main_path.as_deref(), s.windows.len()), (Some("/tasks/t_1"), 2));
    // The start page is nothing to remember.
    assert!(keep_pages(&mut s, &seen(&[("main", "/")])));
    assert_eq!(s.main_path, None);
    assert!(!keep_pages(&mut s, &seen(&[("main", "/")])));
  }

  #[test]
  fn keeps_the_places_of_the_windows_that_are_open() {
    let mut s = Settings { windows: vec![own("/chat/c_1", Some("chat-1")), own("/chat/c_2", None)], ..Settings::default() };
    let at = Frame { x: 10.0, y: 40.0, w: 520.0, h: 760.0 };
    assert!(keep_frame(&mut s, "main", at));
    assert!(!keep_frame(&mut s, "main", at));
    assert_eq!(s.main_frame, Some(at));
    assert!(keep_frame(&mut s, "chat-1", at));
    assert!(!keep_frame(&mut s, "chat-1", at));
    assert!(!keep_frame(&mut s, "chat-2", at));
    assert_eq!(s.windows.iter().map(|o| o.frame).collect::<Vec<_>>(), vec![Some(at), None]);
  }

  #[test]
  fn brings_back_the_windows_that_were_open() {
    let paths = |left: Vec<OwnWindow>| to_restore(left).into_iter().map(|o| o.path).collect::<Vec<_>>();
    assert_eq!(paths(vec![own("/chat/c_1", None), own("/tasks/t_1", None)]), vec!["/chat/c_1", "/tasks/t_1"]);
    assert_eq!(paths(vec![]), Vec::<String>::new());
    // One window for a page, and none for what is not a page of the hub (an edited file).
    assert_eq!(paths(vec![own("/chat/c_1", None), own("/chat/c_1", None), own("//evil.example/x", None), own("https://evil.example", None), own("", None), own("/chat/c_1?x=1", None)]), vec!["/chat/c_1"]);
    // No more than a screenful: the ones opened last.
    let many: Vec<OwnWindow> = (1..=11).map(|n| own(&format!("/chat/c_{n}"), None)).collect();
    let back = paths(many);
    assert_eq!(back.len(), MAX_OWN);
    assert_eq!((back[0].as_str(), back[MAX_OWN - 1].as_str()), ("/chat/c_4", "/chat/c_11"));
    // Its place comes along, for `fit` to check against the screens there are now.
    let at = Frame { x: -2000.0, y: 100.0, w: 520.0, h: 760.0 };
    let back = to_restore(vec![OwnWindow { frame: Some(at), ..own("/chat/c_1", None) }]);
    assert_eq!(back[0].frame, Some(at));
    assert_eq!(fit(at, &[LAPTOP], CHAT_MIN), None);
    assert_eq!(fit(at, &[LAPTOP, LEFT], CHAT_MIN), Some(at));
  }

  #[test]
  fn zooms_a_step_at_a_time() {
    assert_eq!(next_zoom(1.0, 1), 1.1);
    assert_eq!(next_zoom(1.1, 1), 1.25);
    assert_eq!(next_zoom(1.0, -1), 0.9);
    assert_eq!(next_zoom(2.0, 1), 2.0);
    assert_eq!(next_zoom(0.5, -1), 0.5);
    assert_eq!(next_zoom(1.75, 0), 1.0);
    // From a level that is none of the steps (an edited file).
    assert_eq!(next_zoom(1.2, 1), 1.25);
    assert_eq!(next_zoom(1.2, -1), 1.1);
    assert_eq!(next_zoom(9.0, -1), 2.0);
    // Every step in has its step back out.
    let mut z = 0.5;
    for _ in 0..20 {
      let up = next_zoom(z, 1);
      if up != z {
        assert_eq!(next_zoom(up, -1), z);
      }
      z = up;
    }
    assert_eq!(z, 2.0);
  }

  #[test]
  fn compares_origins() {
    let hub = Url::parse("http://localhost:8080/#desktop=x").unwrap();
    assert!(same_origin(&Url::parse("http://localhost:8080/chat").unwrap(), &hub));
    assert!(!same_origin(&Url::parse("http://localhost:8081/").unwrap(), &hub));
    assert!(!same_origin(&Url::parse("https://example.com/").unwrap(), &hub));
    assert!(same_origin(&Url::parse("https://bot.example.com/x").unwrap(), &Url::parse("https://bot.example.com:443/").unwrap()));
  }

  #[test]
  fn knows_its_own_pages() {
    assert!(is_local(&Url::parse("tauri://localhost/index.html").unwrap()));
    assert!(is_local(&Url::parse("http://tauri.localhost/index.html").unwrap()));
    assert!(!is_local(&Url::parse("http://localhost:8080/").unwrap()));
  }
}
