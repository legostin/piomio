//! The app's menu bar on macOS: what a Mac app is expected to have there, in the person's language, and the few
//! commands of its own, which act on the hub window in front. The page does the work where it is the page's: the
//! menu calls what the page leaves on `window` (`piomioOpenSettings`, `piomioShowShortcuts`) and uses its history.
//!
//! Every menu's events arrive in the same handlers, the tray's too (tray.rs, app.rs on_menu): this menu's ids all
//! start with `menu:`, and the tray's never do.

use std::sync::OnceLock;

use tauri::menu::{AboutMetadata, CheckMenuItem, Menu, MenuEvent, MenuItem, PredefinedMenuItem, Submenu, HELP_SUBMENU_ID, WINDOW_SUBMENU_ID};
use tauri::{AppHandle, Manager, WebviewWindow, Wry};
use tauri_plugin_opener::OpenerExt;

use crate::app::AppState;
use crate::i18n::texts;
use crate::settings::Appearance;
use crate::window;

const DOCS: &str = "https://piomio.io/docs";

/// The menu's own items (the rest are the system's: Hide, Undo, Minimize…).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Command {
  Settings,
  Quit,
  NewWindow,
  Reload,
  ActualSize,
  ZoomIn,
  ZoomOut,
  /// View → Appearance: the system's look, or light or dark whatever the system shows.
  LookSystem,
  LookLight,
  LookDark,
  Back,
  Forward,
  Docs,
  Shortcuts,
}

use Command::*;

const COMMANDS: [Command; 14] = [Settings, Quit, NewWindow, Reload, ActualSize, ZoomIn, ZoomOut, LookSystem, LookLight, LookDark, Back, Forward, Docs, Shortcuts];

/// The Appearance items with what each chooses: the tick moves between them.
static LOOKS: OnceLock<Vec<(Option<Appearance>, CheckMenuItem<Wry>)>> = OnceLock::new();

/// Ticks the Appearance item of the look in use.
pub fn show_appearance(choice: Option<Appearance>) {
  for (look, item) in LOOKS.get().into_iter().flatten() {
    let _ = item.set_checked(*look == choice);
  }
}

impl Command {
  /// (id, its text in the catalogs, its keys).
  fn spec(self) -> (&'static str, &'static str, Option<&'static str>) {
    match self {
      Settings => ("menu:settings", "menu.settings", Some("Cmd+,")),
      Quit => ("menu:quit", "menu.quit", Some("Cmd+Q")),
      NewWindow => ("menu:new-window", "menu.newWindow", Some("Cmd+N")),
      Reload => ("menu:reload", "menu.reload", Some("Cmd+R")),
      ActualSize => ("menu:actual-size", "menu.actualSize", Some("Cmd+0")),
      // The key that has the plus on it: no Shift, as in every browser.
      ZoomIn => ("menu:zoom-in", "menu.zoomIn", Some("Cmd+=")),
      ZoomOut => ("menu:zoom-out", "menu.zoomOut", Some("Cmd+-")),
      LookSystem => ("menu:look-system", "menu.appearanceSystem", None),
      LookLight => ("menu:look-light", "menu.appearanceLight", None),
      LookDark => ("menu:look-dark", "menu.appearanceDark", None),
      Back => ("menu:back", "menu.back", Some("Cmd+[")),
      Forward => ("menu:forward", "menu.forward", Some("Cmd+]")),
      Docs => ("menu:docs", "menu.docs", None),
      Shortcuts => ("menu:shortcuts", "menu.shortcuts", Some("Cmd+/")),
    }
  }

  fn of(id: &str) -> Option<Command> {
    COMMANDS.into_iter().find(|c| c.spec().0 == id)
  }

  /// The look an Appearance item chooses (none inside: the system's); None for every other command.
  fn look(self) -> Option<Option<Appearance>> {
    match self {
      LookSystem => Some(None),
      LookLight => Some(Some(Appearance::Light)),
      LookDark => Some(Some(Appearance::Dark)),
      _ => None,
    }
  }
}

/// The page's own way to its settings and to its list of shortcuts, when it has left one.
const SETTINGS_JS: &str = "window.piomioOpenSettings?.()";
const SHORTCUTS_JS: &str = "window.piomioShowShortcuts?.()";

/// "New Window": the page asks for the page it shows in a window of its own, the way its own button does
/// (`<scheme>://window?path=…`, deeplink.rs).
fn new_window_js(scheme: &str) -> String {
  format!("location.href = {scheme:?} + '://window?path=' + encodeURIComponent(location.pathname)")
}

pub fn build(app: &AppHandle) -> tauri::Result<Menu<Wry>> {
  let t = texts();
  let name = app.package_info().name.clone();
  let named = |key: &str| t.f(key, &[("name", &name)]);
  let item = |c: Command| {
    let (id, text, keys) = c.spec();
    MenuItem::with_id(app, id, named(text), true, keys)
  };
  let line = || PredefinedMenuItem::separator(app);
  let about = AboutMetadata {
    name: Some(name.clone()),
    version: Some(app.package_info().version.to_string()),
    copyright: app.config().bundle.copyright.clone(),
    ..Default::default()
  };
  let own = Submenu::with_items(
    app,
    &name,
    true,
    &[
      &PredefinedMenuItem::about(app, Some(&named("menu.about")), Some(about))?,
      &line()?,
      &item(Settings)?,
      &line()?,
      &PredefinedMenuItem::services(app, Some(&t.t("menu.services")))?,
      &line()?,
      &PredefinedMenuItem::hide(app, Some(&named("menu.hide")))?,
      &PredefinedMenuItem::hide_others(app, Some(&t.t("menu.hideOthers")))?,
      &PredefinedMenuItem::show_all(app, Some(&t.t("menu.showAll")))?,
      &line()?,
      // The app's own Quit, like the tray's: the hub stops first (app.rs on_run_event).
      &item(Quit)?,
    ],
  )?;
  let file = Submenu::with_items(app, t.t("menu.file"), true, &[&item(NewWindow)?, &PredefinedMenuItem::close_window(app, Some(&t.t("menu.closeWindow")))?])?;
  let edit = Submenu::with_items(
    app,
    t.t("menu.edit"),
    true,
    &[
      &PredefinedMenuItem::undo(app, Some(&t.t("menu.undo")))?,
      &PredefinedMenuItem::redo(app, Some(&t.t("menu.redo")))?,
      &line()?,
      &PredefinedMenuItem::cut(app, Some(&t.t("menu.cut")))?,
      &PredefinedMenuItem::copy(app, Some(&t.t("menu.copy")))?,
      &PredefinedMenuItem::paste(app, Some(&t.t("menu.paste")))?,
      &PredefinedMenuItem::select_all(app, Some(&t.t("menu.selectAll")))?,
    ],
  )?;
  // The saved look is not read yet (the menu is built before the app's setup): setup moves the tick.
  let mut looks = Vec::new();
  for c in [LookSystem, LookLight, LookDark] {
    let (id, text, _) = c.spec();
    looks.push((c.look().flatten(), CheckMenuItem::with_id(app, id, t.t(text), true, c == LookSystem, None::<&str>)?));
  }
  let appearance = Submenu::with_items(app, t.t("menu.appearance"), true, &[&looks[0].1, &looks[1].1, &looks[2].1])?;
  let _ = LOOKS.set(looks);
  let view = Submenu::with_items(
    app,
    t.t("menu.view"),
    true,
    &[
      &item(Reload)?,
      &line()?,
      &item(ActualSize)?,
      &item(ZoomIn)?,
      &item(ZoomOut)?,
      &line()?,
      &appearance,
      &line()?,
      &PredefinedMenuItem::fullscreen(app, Some(&t.t("menu.fullScreen")))?,
    ],
  )?;
  let go = Submenu::with_items(app, t.t("menu.go"), true, &[&item(Back)?, &item(Forward)?])?;
  // Under these two ids the system adds its own: the list of windows, the search field (tauri's init_app_menu).
  let windows = Submenu::with_id_and_items(
    app,
    WINDOW_SUBMENU_ID,
    t.t("menu.window"),
    true,
    &[
      &PredefinedMenuItem::minimize(app, Some(&t.t("menu.minimize")))?,
      &PredefinedMenuItem::maximize(app, Some(&t.t("menu.zoom")))?,
      &line()?,
      &PredefinedMenuItem::bring_all_to_front(app, Some(&t.t("menu.bringAllToFront")))?,
    ],
  )?;
  let help = Submenu::with_id_and_items(app, HELP_SUBMENU_ID, t.t("menu.help"), true, &[&item(Docs)?, &item(Shortcuts)?])?;
  Menu::with_items(app, &[&own, &file, &edit, &view, &go, &windows, &help])
}

/// The hub window a command is for: the one in front, else the hub window when it is open.
fn target(app: &AppHandle) -> Option<WebviewWindow> {
  window::focused_hub(app).or_else(|| app.get_webview_window(window::MAIN))
}

/// Runs `js` in the page the command is for, shown first when it was put away. With no hub window open the app
/// opens what it shows now instead.
fn in_page(app: &AppHandle, js: &str) {
  match target(app) {
    Some(w) => {
      if !w.is_visible().unwrap_or(true) {
        window::show_main(app);
      }
      let _ = w.eval(js);
    }
    None => crate::app::open_ui(app),
  }
}

pub fn on_event(app: &AppHandle, event: MenuEvent) {
  let Some(command) = Command::of(event.id().as_ref()) else { return };
  match command {
    Quit => app.exit(0),
    Settings => in_page(app, SETTINGS_JS),
    Shortcuts => in_page(app, SHORTCUTS_JS),
    NewWindow => in_page(app, &new_window_js(app.state::<AppState>().paths.flavor.scheme())),
    Docs => {
      let _ = app.opener().open_url(DOCS, None::<&str>);
    }
    ActualSize => window::zoom(app, 0),
    ZoomIn => window::zoom(app, 1),
    ZoomOut => window::zoom(app, -1),
    LookSystem | LookLight | LookDark => window::set_appearance(app, command.look().flatten()),
    Reload | Back | Forward => {
      let Some(w) = window::focused_hub(app) else { return };
      let _ = match command {
        Reload => w.reload(),
        Back => w.eval("history.back()"),
        _ => w.eval("history.forward()"),
      };
    }
  }
}

#[cfg(test)]
mod tests {
  use super::*;
  use crate::i18n::Texts;

  #[test]
  fn every_command_has_its_own_id() {
    for (i, c) in COMMANDS.into_iter().enumerate() {
      let (id, _, _) = c.spec();
      assert_eq!(Command::of(id), Some(c));
      assert!(id.starts_with("menu:"), "{id}");
      assert!(!COMMANDS[..i].iter().any(|other| other.spec().0 == id), "{id} twice");
    }
    // The tray's items (tray.rs) are never this menu's, nor the other way round.
    for tray in ["status", "waiting", "test", "update", "open", "autostart", "logs", "clear-cache", "restart", "setup", "reset", "quit"] {
      assert_eq!(Command::of(tray), None, "{tray}");
    }
  }

  #[test]
  fn no_two_commands_share_their_keys() {
    let keys: Vec<&str> = COMMANDS.into_iter().filter_map(|c| c.spec().2).collect();
    for (i, k) in keys.iter().enumerate() {
      assert!(k.starts_with("Cmd+") && k.len() == 5, "{k}");
      assert!(!keys[..i].contains(k), "{k} twice");
      // The system's own: Hide, Close Window, Minimize, the Edit menu's.
      assert!(!["Cmd+H", "Cmd+W", "Cmd+M", "Cmd+Z", "Cmd+X", "Cmd+C", "Cmd+V", "Cmd+A"].contains(k), "{k}");
    }
  }

  #[test]
  fn has_the_menus_texts_in_both_languages() {
    let (en, ru) = (Texts::for_locale(Some("en")), Texts::for_locale(Some("ru")));
    let system = [
      "about", "services", "hide", "hideOthers", "showAll", "file", "closeWindow", "edit", "undo", "redo", "cut", "copy", "paste", "selectAll", "view", "appearance", "fullScreen", "go",
      "window", "minimize", "zoom", "bringAllToFront", "help",
    ];
    let keys = system.iter().map(|k| format!("menu.{k}")).chain(COMMANDS.into_iter().map(|c| c.spec().1.to_string()));
    for key in keys {
      assert_ne!(en.t(&key), key);
      assert_ne!(ru.t(&key), en.t(&key), "{key}");
    }
    assert_eq!(en.f("menu.about", &[("name", "Piomio")]), "About Piomio");
    assert_eq!(ru.f("menu.quit", &[("name", "Piomio Test")]), "Выйти из Piomio Test");
  }

  #[test]
  fn the_appearance_items_choose_a_look() {
    assert_eq!(LookSystem.look(), Some(None));
    assert_eq!(LookLight.look(), Some(Some(Appearance::Light)));
    assert_eq!(LookDark.look(), Some(Some(Appearance::Dark)));
    for c in COMMANDS.into_iter().filter(|c| ![LookSystem, LookLight, LookDark].contains(c)) {
      assert_eq!(c.look(), None, "{c:?}");
    }
  }

  #[test]
  fn asks_the_page_for_a_window_of_its_own() {
    assert_eq!(new_window_js("piomio-test"), "location.href = \"piomio-test\" + '://window?path=' + encodeURIComponent(location.pathname)");
  }
}
