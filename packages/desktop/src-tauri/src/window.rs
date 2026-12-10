//! The hub's own web UI shows in "main" and, one conversation each, in the "chat-<n>" windows (no app commands but
//! dragging them on macOS); "setup" shows the app's own screens (ui/). Links that leave the hub's origin open in the
//! system browser; the hub's own downloads go into the Downloads folder; closing the hub window keeps the app in the
//! tray, closing a conversation's window drops it. Pio's bubble and its frame are in pio/.

use std::sync::atomic::{AtomicBool, AtomicU32, Ordering};
use std::sync::Mutex;

use tauri::ipc::CapabilityBuilder;
use tauri::webview::{DownloadEvent, NewWindowResponse, PageLoadEvent};
use tauri::{AppHandle, Manager, Url, WebviewUrl, WebviewWindow, WebviewWindowBuilder, Window, WindowEvent};
use tauri_plugin_opener::OpenerExt;

use crate::app::AppState;
use crate::settings::{self, Frame, Mode};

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

/// The menu's "Clear cache" waits for the hub window's page to load (the window was closed).
static CLEAR_CACHE: AtomicBool = AtomicBool::new(false);
static NEXT_CHAT: AtomicU32 = AtomicU32::new(1);
/// The conversation windows that are open: (label, the page each was opened on).
static CHATS: Mutex<Vec<(String, String)>> = Mutex::new(Vec::new());
/// The hub's origin whose pages may drag the windows (macOS).
static DRAG: Mutex<Option<String>> = Mutex::new(None);
/// The hub window moved or changed size since its place was last saved.
static FRAME_MOVED: AtomicBool = AtomicBool::new(false);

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
/// (`<scheme>://notifications`, notify.rs).
fn desktop_hello(scheme: &str, test: bool, overlay: bool, version: &str, solo: bool, reauth: bool, notifications: bool) -> String {
  format!(
    "window.piomioDesktop = Object.freeze({{ scheme: {scheme:?}, test: {test}, overlayTitleBar: {overlay}, version: {version:?}, solo: {solo}, reauth: {reauth}, notifications: {notifications} }});"
  )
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

/// The hub window's place in points, kept in the settings (written by `save_frame`). Not while it is hidden,
/// minimized or in full screen: those are not places to come back to.
fn note_frame(window: &Window) {
  let off = |r: tauri::Result<bool>| r.unwrap_or(true);
  if !window.is_visible().unwrap_or(false) || off(window.is_minimized()) || off(window.is_fullscreen()) {
    return;
  }
  // Windows: a maximized window reports the whole screen and a corner off it.
  if cfg!(not(target_os = "macos")) && off(window.is_maximized()) {
    return;
  }
  let (Ok(at), Ok(size), Ok(scale)) = (window.outer_position(), window.inner_size(), window.scale_factor()) else { return };
  if scale <= 0.0 || size.width == 0 || size.height == 0 {
    return;
  }
  let frame = Frame { x: at.x as f64 / scale, y: at.y as f64 / scale, w: size.width as f64 / scale, h: size.height as f64 / scale };
  let Some(st) = window.app_handle().try_state::<AppState>() else { return };
  let mut s = st.settings.lock().unwrap();
  if s.main_frame != Some(frame) {
    s.main_frame = Some(frame);
    FRAME_MOVED.store(true, Ordering::SeqCst);
  }
}

/// Writes the hub window's place down when it changed: as the window is put away or left, and as the app quits.
pub fn save_frame(app: &AppHandle) {
  let Some(st) = app.try_state::<AppState>() else { return };
  if FRAME_MOVED.swap(false, Ordering::SeqCst) {
    let s = st.settings.lock().unwrap();
    // Not after a reset, which deleted the settings and must not bring them back.
    if s.mode.is_some() {
      let _ = settings::save(&st.paths.config_dir, &s);
    }
  }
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
  // Banners are this hub's own (the hub the app runs writes them to the app): a window on another computer's hub has none.
  let notifications = reauth && crate::notify::tells_permission();
  let hello = desktop_hello(scheme, flavor.test, overlay, &app.package_info().version.to_string(), place.solo, reauth, notifications);
  let mut builder = WebviewWindowBuilder::new(app, label, WebviewUrl::External(url))
    .title(&app.package_info().name)
    .initialization_script(hello)
    .inner_size(place.size.0, place.size.1)
    .min_inner_size(place.min.0, place.min.1)
    // The page handles drags itself: kanban cards between columns, files dropped into the chat. Tauri's own file-drop
    // handler answers WebKit's dragging callbacks instead of passing them on, so the page would hear dragstart and never
    // dragover or drop.
    .disable_drag_drop_handler()
    .on_page_load(move |w, p| {
      if main && p.event() == PageLoadEvent::Finished && CLEAR_CACHE.swap(false, Ordering::SeqCst) {
        let _ = w.eval(CLEAR_CACHE_JS);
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
    Some(f) => Place { size: (f.w, f.h), min: MAIN_MIN, at: Some((f.x, f.y)), solo: false },
    None => Place { size: MAIN_SIZE, min: MAIN_MIN, at: None, solo: false },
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
  let label = format!("{CHAT}{}", NEXT_CHAT.fetch_add(1, Ordering::SeqCst));
  let steps = (1 + CHATS.lock().unwrap().len() % 8) as f64;
  let beside = app.get_webview_window(from).and_then(|w| {
    let (at, scale) = (w.outer_position().ok()?, w.scale_factor().ok()?);
    let frame = Frame { x: at.x as f64 / scale + CASCADE * steps, y: at.y as f64 / scale + CASCADE * steps, w: CHAT_SIZE.0, h: CHAT_SIZE.1 };
    fit(frame, &screens(app), CHAT_MIN)
  });
  let place = match beside {
    Some(f) => Place { size: (f.w, f.h), min: CHAT_MIN, at: Some((f.x, f.y)), solo: true },
    None => Place { size: CHAT_SIZE, min: CHAT_MIN, at: None, solo: true },
  };
  CHATS.lock().unwrap().push((label.clone(), path.to_string()));
  if let Err(e) = open_hub(app, &label, url, place) {
    forget_chat(&label);
    return Err(e);
  }
  dock(app, true);
  Ok(())
}

fn forget_chat(label: &str) {
  CHATS.lock().unwrap().retain(|(l, _)| l != label);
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

/// Drops the hub's windows (their pages belong to the previous mode or hub): the hub window and every conversation's.
pub fn close_hub(app: &AppHandle) {
  save_frame(app);
  for w in hub_windows(app) {
    let _ = w.destroy();
  }
  CHATS.lock().unwrap().clear();
}

/// Closing the hub window only hides it, closing a conversation's window drops it; closing the setup window before
/// anything was chosen quits. Pio's bubble closes only by its own "hide" or the hub window's page (pio/).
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
      save_frame(app);
      let _ = window.hide();
      hide_dock_if_idle(app, None);
    }
    WindowEvent::Moved(_) | WindowEvent::Resized(_) if label == MAIN => note_frame(window),
    WindowEvent::Focused(false) if label == MAIN => save_frame(app),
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
    assert_eq!(desktop_hello("piomio", false, true, "0.2.25", false, true, true),
      "window.piomioDesktop = Object.freeze({ scheme: \"piomio\", test: false, overlayTitleBar: true, version: \"0.2.25\", solo: false, reauth: true, notifications: true });");
    assert!(desktop_hello("piomio-test", true, false, "0.4.0", true, false, false).ends_with("solo: true, reauth: false, notifications: false });"));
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
