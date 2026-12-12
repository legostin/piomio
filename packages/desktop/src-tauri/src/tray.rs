//! The menu bar (macOS) or tray (Windows) icon: the hub's state and the app's commands.

use tauri::menu::{CheckMenuItem, Menu, MenuItem, PredefinedMenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{AppHandle, Manager, Wry};

use crate::flavor::Flavor;
use crate::i18n::{texts, Texts};
use crate::settings::Mode;
use crate::supervisor::Status;
use crate::update::{Got, Item};

pub struct Tray {
  pub status: MenuItem<Wry>,
  pub autostart: CheckMenuItem<Wry>,
  /// Updates: check now, or install the one that is ready (none in the test build or a dev run).
  pub update: Option<MenuItem<Wry>>,
  /// The menu itself: the "waiting for you" line is in it only while something waits.
  pub menu: Menu<Wry>,
  pub waiting: MenuItem<Wry>,
}

const ID: &str = "main";
const STATUS: &str = "status";
const WAITING: &str = "waiting";

pub fn build(app: &AppHandle, flavor: &Flavor, autostart: bool, updates: bool) -> tauri::Result<Tray> {
  let t = texts();
  let status = MenuItem::with_id(app, STATUS, t.t("tray.status.stopped"), false, None::<&str>)?;
  let waiting = MenuItem::with_id(app, WAITING, waiting_text(t, 0), false, None::<&str>)?;
  let autostart = CheckMenuItem::with_id(app, "autostart", t.t("tray.autostart"), true, autostart, None::<&str>)?;
  let update = if updates { Some(MenuItem::with_id(app, "update", update_text(t, &Item::Check), true, None::<&str>)?) } else { None };
  let menu = Menu::with_items(app, &[&status])?;
  if let Some(update) = &update {
    menu.append(update)?;
  }
  // The test build says so first: its own data and ports, next to the app.
  if flavor.test {
    let port = flavor.port.to_string();
    menu.prepend(&MenuItem::with_id(app, "test", t.f("tray.testBuild", &[("port", &port)]), false, None::<&str>)?)?;
  }
  menu.append_items(
    &[
      &PredefinedMenuItem::separator(app)?,
      &MenuItem::with_id(app, "open", t.t("tray.open"), true, None::<&str>)?,
      &autostart,
      &MenuItem::with_id(app, "logs", t.t("tray.logs"), true, None::<&str>)?,
      &MenuItem::with_id(app, "clear-cache", t.t("tray.clearCache"), true, None::<&str>)?,
      &MenuItem::with_id(app, "restart", t.t("tray.restart"), true, None::<&str>)?,
      &MenuItem::with_id(app, "setup", t.t("tray.setupAgain"), true, None::<&str>)?,
      &MenuItem::with_id(app, "reset", t.t("tray.reset"), true, None::<&str>)?,
      &PredefinedMenuItem::separator(app)?,
      &MenuItem::with_id(app, "quit", t.t("tray.quit"), true, None::<&str>)?,
    ],
  )?;
  let mut builder = TrayIconBuilder::with_id(ID)
    .tooltip(&flavor.name)
    .menu(&menu)
    .show_menu_on_left_click(cfg!(target_os = "macos"))
    .on_menu_event(|app, e| crate::app::on_menu(app, e.id().as_ref()))
    .on_tray_icon_event(|tray, e| {
      // Windows: a click opens the window, the right click shows the menu. macOS: the menu on any click.
      if !cfg!(target_os = "macos") {
        if let TrayIconEvent::Click { button: MouseButton::Left, button_state: MouseButtonState::Up, .. } = e {
          crate::app::open_ui(tray.app_handle());
        }
      }
    });
  // macOS: the 0_0 glyph as a template image, which the menu bar tints for light and dark; elsewhere the app icon.
  #[cfg(target_os = "macos")]
  {
    builder = builder.icon(tauri::image::Image::from_bytes(include_bytes!("../../../../packaging/assets/png/tray.png"))?).icon_as_template(true);
  }
  #[cfg(not(target_os = "macos"))]
  if let Some(icon) = app.default_window_icon() {
    builder = builder.icon(icon.clone());
  }
  builder.build(app)?;
  Ok(Tray { status, autostart, update, menu, waiting })
}

pub fn waiting_text(t: &Texts, count: u32) -> String {
  t.f("tray.waiting", &[("count", &count.to_string())])
}

/// How much waits for the person (the hub's `badge` line, notify.rs): a line under the state while it is more than
/// nothing, and on macOS the number next to the menu bar icon. Not from the main thread: the menu's calls wait for it.
pub fn set_waiting(app: &AppHandle, count: u32) {
  let Some(st) = app.try_state::<crate::app::AppState>() else { return };
  // Never hold the lock over the menu's calls.
  let handles = st.tray.lock().unwrap().as_ref().map(|t| (t.menu.clone(), t.waiting.clone()));
  if let Some((menu, item)) = handles {
    let shown = menu.get(WAITING).is_some();
    if count == 0 {
      if shown {
        let _ = menu.remove(&item);
      }
    } else {
      let _ = item.set_text(waiting_text(texts(), count));
      if !shown {
        let after_status = menu.items().ok().and_then(|items| items.iter().position(|i| i.id().as_ref() == STATUS)).map_or(0, |at| at + 1);
        let _ = menu.insert(&item, after_status);
      }
    }
  }
  if let Some(tray) = app.tray_by_id(ID) {
    let _ = tray.set_title((count > 0).then(|| count.to_string()));
  }
}

pub fn update_text(t: &Texts, item: &Item) -> String {
  match item {
    Item::Check => t.t("tray.update.check"),
    Item::Checking => t.t("tray.update.checking"),
    Item::Downloading(version, None) => t.f("tray.update.downloading", &[("version", version)]),
    Item::Downloading(version, Some(Got::Percent(percent))) => {
      t.f("tray.update.downloadingPercent", &[("version", version), ("percent", &percent.to_string())])
    }
    Item::Downloading(version, Some(Got::Megabytes(mb))) => t.f("tray.update.downloadingMb", &[("version", version), ("mb", &mb.to_string())]),
    Item::Install(version) => t.f("tray.update.install", &[("version", version)]),
    Item::Installing => t.t("tray.update.installing"),
    Item::Failed => t.t("tray.update.failed"),
  }
}

pub fn status_text(t: &Texts, status: &Status, mode: Option<Mode>, hub: Option<&str>) -> String {
  match (status, mode) {
    (Status::Running, Some(Mode::Node)) => t.f("tray.status.node", &[("hub", hub.unwrap_or(""))]),
    (Status::Starting, _) => t.t("tray.status.starting"),
    (Status::Running, _) => t.t("tray.status.running"),
    (Status::Restarting, _) => t.t("tray.status.restarting"),
    (Status::Failed, _) => t.t("tray.status.failed"),
    (Status::PortBusy(port), _) => t.f("tray.status.portBusy", &[("port", &port.to_string())]),
    (Status::Stopped, _) => t.t("tray.status.stopped"),
  }
}

#[cfg(test)]
mod tests {
  use super::*;

  #[test]
  fn describes_the_state() {
    let t = Texts::for_locale(Some("en"));
    assert_eq!(status_text(&t, &Status::Running, Some(Mode::Hub), None), "Running");
    assert_eq!(status_text(&t, &Status::Running, Some(Mode::Node), Some("https://bot.example.com")), "Computer of https://bot.example.com");
    assert_eq!(status_text(&t, &Status::PortBusy(8080), Some(Mode::Hub), None), "Port 8080 is taken");
  }

  #[test]
  fn says_how_much_waits() {
    assert_eq!(waiting_text(&Texts::for_locale(Some("en")), 2), "Waiting for you: 2");
    assert_eq!(waiting_text(&Texts::for_locale(Some("ru")), 11), "Ждут вас: 11");
  }

  #[test]
  fn says_how_much_of_an_update_is_downloaded() {
    let en = Texts::for_locale(Some("en"));
    let ru = Texts::for_locale(Some("ru"));
    let v = || "0.2.43".to_string();
    assert_eq!(update_text(&en, &Item::Downloading(v(), None)), "Downloading update 0.2.43…");
    assert_eq!(update_text(&en, &Item::Downloading(v(), Some(Got::Percent(20)))), "Downloading update 0.2.43… 20%");
    assert_eq!(update_text(&en, &Item::Downloading(v(), Some(Got::Megabytes(28)))), "Downloading update 0.2.43… 28 MB");
    assert_eq!(update_text(&ru, &Item::Downloading(v(), Some(Got::Percent(20)))), "Скачиваю обновление 0.2.43… 20%");
    assert_eq!(update_text(&ru, &Item::Downloading(v(), Some(Got::Megabytes(28)))), "Скачиваю обновление 0.2.43… 28 МБ");
  }
}
