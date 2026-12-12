//! The app's own settings (<app config dir>/settings.json; no file means the first run) and the machine daemon's
//! pairing in ~/.piomio-node, written by `piomio-node pair`.

use std::fs;
use std::io;
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Mode {
  /// The hub runs on this computer.
  Hub,
  /// This computer is a machine of another hub.
  Node,
}

impl Mode {
  pub fn parse(s: &str) -> Option<Mode> {
    match s {
      "hub" => Some(Mode::Hub),
      "node" => Some(Mode::Node),
      _ => None,
    }
  }
}

/// A window's place on the desktop, in points: its top-left corner and the size of what it shows.
#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
pub struct Frame {
  pub x: f64,
  pub y: f64,
  pub w: f64,
  pub h: f64,
}

/// A page of the hub in a window of its own, as it was left: what comes back with the app.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct OwnWindow {
  /// The page it showed last: a path on the hub's origin.
  pub path: String,
  #[serde(default, skip_serializing_if = "Option::is_none")]
  pub frame: Option<Frame>,
  /// The window that shows it in this run (window.rs); none until it is back on screen. Never in the file.
  #[serde(skip)]
  pub label: Option<String>,
}

/// The app's look when it is not the system's (the View menu's Appearance).
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Appearance {
  Light,
  Dark,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct Settings {
  #[serde(default)]
  pub mode: Option<Mode>,
  /// Start at login: on by default; applied at every start, so an upgrade that dropped the entry gets it back.
  #[serde(default = "on")]
  pub autostart: bool,
  /// Pio's bubble over every app (pio/): the hub's page turns it on while its Pio plugin is on, the bubble's own
  /// "hide" turns it off.
  #[serde(default)]
  pub pio: bool,
  /// Where the bubble was left: its top-left corner in screen points.
  #[serde(default, skip_serializing_if = "Option::is_none")]
  pub pio_pos: Option<(f64, f64)>,
  /// Where the hub window was left (window.rs checks it against the screens there are now).
  #[serde(default, skip_serializing_if = "Option::is_none")]
  pub main_frame: Option<Frame>,
  /// The page the hub window showed last, when it is not the start page: where it opens the next time.
  #[serde(default, skip_serializing_if = "Option::is_none", deserialize_with = "understood")]
  pub main_path: Option<String>,
  /// The pages that were in windows of their own when the app quit, in the order they were opened (window.rs brings
  /// them back). A window the person closed is not here.
  #[serde(default, skip_serializing_if = "Vec::is_empty", deserialize_with = "understood")]
  pub windows: Vec<OwnWindow>,
  /// The hub windows' page zoom, when it is not the actual size (the View menu).
  #[serde(default, skip_serializing_if = "Option::is_none")]
  pub zoom: Option<f64>,
  /// Light or dark whatever the system shows; none follows the system. A word this app does not know follows it too.
  #[serde(default, skip_serializing_if = "Option::is_none", deserialize_with = "known_appearance")]
  pub appearance: Option<Appearance>,
  /// This app has put macOS's question about notifications at least once (notify.rs): only then is the system's
  /// "denied" taken as said.
  #[serde(default, skip_serializing_if = "is_false")]
  pub notify_asked: bool,
}

fn is_false(b: &bool) -> bool {
  !*b
}

fn known_appearance<'de, D: serde::Deserializer<'de>>(d: D) -> Result<Option<Appearance>, D::Error> {
  Ok(serde_json::from_value(serde_json::Value::deserialize(d)?).ok())
}

/// What the file says, or nothing when this app does not understand it: a remembered page must never cost the
/// settings that matter (a file that does not load is a first run).
fn understood<'de, D: serde::Deserializer<'de>, T: serde::de::DeserializeOwned + Default>(d: D) -> Result<T, D::Error> {
  Ok(serde_json::from_value(serde_json::Value::deserialize(d)?).unwrap_or_default())
}

fn on() -> bool {
  true
}

impl Default for Settings {
  fn default() -> Self {
    Settings { mode: None, autostart: true, pio: false, pio_pos: None, main_frame: None, main_path: None, windows: Vec::new(), zoom: None, appearance: None, notify_asked: false }
  }
}

pub fn file(config_dir: &Path) -> PathBuf {
  config_dir.join("settings.json")
}

pub fn load(config_dir: &Path) -> Settings {
  fs::read_to_string(file(config_dir)).ok().and_then(|s| serde_json::from_str(&s).ok()).unwrap_or_default()
}

pub fn save(config_dir: &Path, settings: &Settings) -> io::Result<()> {
  fs::create_dir_all(config_dir)?;
  let tmp = config_dir.join("settings.json.tmp");
  fs::write(&tmp, serde_json::to_vec_pretty(settings).map_err(io::Error::other)?)?;
  fs::rename(tmp, file(config_dir))
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
pub struct Existing {
  pub hub: String,
  pub name: String,
}

/// The pairing in <node home>/config.json ({hubUrl, machineId, name}), if this computer is paired.
pub fn existing_node(home: &Path) -> Option<Existing> {
  let v: serde_json::Value = serde_json::from_str(&fs::read_to_string(home.join("config.json")).ok()?).ok()?;
  Some(Existing {
    hub: v.get("hubUrl")?.as_str()?.to_string(),
    name: v.get("name").and_then(|n| n.as_str()).unwrap_or("").to_string(),
  })
}

#[cfg(test)]
mod tests {
  use super::*;

  fn dir(name: &str) -> PathBuf {
    let d = std::env::temp_dir().join(format!("owl-settings-{}-{name}", std::process::id()));
    let _ = fs::remove_dir_all(&d);
    d
  }

  #[test]
  fn first_run_has_no_mode_and_autostart_on() {
    assert_eq!(
      load(&dir("none")),
      Settings { mode: None, autostart: true, pio: false, pio_pos: None, main_frame: None, main_path: None, windows: Vec::new(), zoom: None, appearance: None, notify_asked: false }
    );
  }

  #[test]
  fn saves_and_loads() {
    let d = dir("roundtrip");
    let s = Settings {
      mode: Some(Mode::Node),
      autostart: false,
      pio: true,
      pio_pos: Some((1200.5, -40.0)),
      main_frame: Some(Frame { x: -1400.0, y: 60.5, w: 1100.0, h: 760.0 }),
      main_path: Some("/tasks/t_1".into()),
      windows: vec![
        OwnWindow { path: "/chat/c_1".into(), frame: Some(Frame { x: 40.0, y: 60.0, w: 520.0, h: 760.0 }), label: None },
        OwnWindow { path: "/agent/my%20agent".into(), frame: None, label: None },
      ],
      zoom: Some(1.25),
      appearance: Some(Appearance::Dark),
      notify_asked: true,
    };
    save(&d, &s).unwrap();
    assert_eq!(load(&d), s);
    assert!(fs::read_to_string(file(&d)).unwrap().contains("\"node\""));
  }

  #[test]
  fn a_look_this_app_does_not_know_follows_the_system() {
    let d = dir("look");
    fs::create_dir_all(&d).unwrap();
    fs::write(file(&d), r#"{"mode":"hub","appearance":"sepia","zoom":1.1}"#).unwrap();
    assert_eq!(load(&d), Settings { mode: Some(Mode::Hub), zoom: Some(1.1), ..Settings::default() });
    fs::write(file(&d), r#"{"mode":"hub","appearance":"light"}"#).unwrap();
    assert_eq!(load(&d).appearance, Some(Appearance::Light));
  }

  #[test]
  fn an_older_file_loads_without_what_came_later() {
    let d = dir("old");
    fs::create_dir_all(&d).unwrap();
    fs::write(file(&d), r#"{"mode":"hub","autostart":false}"#).unwrap();
    assert_eq!(load(&d), Settings { mode: Some(Mode::Hub), autostart: false, ..Settings::default() });
    assert!(!load(&d).notify_asked);
    // Kept once the app has asked the system about notifications, and left out of the file until then.
    save(&d, &Settings { mode: Some(Mode::Hub), notify_asked: true, ..Settings::default() }).unwrap();
    assert!(load(&d).notify_asked);
    save(&d, &Settings { mode: Some(Mode::Hub), ..Settings::default() }).unwrap();
    assert!(!fs::read_to_string(file(&d)).unwrap().contains("notify_asked"));
    save(&d, &load(&d)).unwrap();
    let text = fs::read_to_string(file(&d)).unwrap();
    assert!(!text.contains("pio_pos") && !text.contains("main_frame") && !text.contains("zoom") && !text.contains("appearance"), "{text}");
    assert!(!text.contains("main_path") && !text.contains("windows"), "{text}");
    let _ = fs::remove_dir_all(&d);
  }

  #[test]
  fn remembers_the_pages_without_the_windows_that_show_them() {
    let d = dir("pages");
    let left = OwnWindow { path: "/chat/c_1".into(), frame: Some(Frame { x: 1.0, y: 2.0, w: 520.0, h: 760.0 }), label: Some("chat-3".into()) };
    save(&d, &Settings { mode: Some(Mode::Hub), main_path: Some("/projects/p1".into()), windows: vec![left.clone()], ..Settings::default() }).unwrap();
    let text = fs::read_to_string(file(&d)).unwrap();
    assert!(!text.contains("label") && !text.contains("chat-3"), "{text}");
    let back = load(&d);
    assert_eq!(back.main_path.as_deref(), Some("/projects/p1"));
    assert_eq!(back.windows, vec![OwnWindow { label: None, ..left }]);
    let _ = fs::remove_dir_all(&d);
  }

  #[test]
  fn pages_this_app_cannot_read_do_not_cost_the_settings() {
    let d = dir("pages-broken");
    fs::create_dir_all(&d).unwrap();
    fs::write(file(&d), r#"{"mode":"node","autostart":false,"main_path":7,"windows":[{"path":"/chat/c_1"},{"frame":"wide"}]}"#).unwrap();
    assert_eq!(load(&d), Settings { mode: Some(Mode::Node), autostart: false, ..Settings::default() });
    fs::write(file(&d), r#"{"mode":"hub","windows":"all of them"}"#).unwrap();
    assert_eq!(load(&d), Settings { mode: Some(Mode::Hub), ..Settings::default() });
    // A window with no place opens where the app puts a new one.
    fs::write(file(&d), r#"{"mode":"hub","windows":[{"path":"/tasks/t_1"}]}"#).unwrap();
    assert_eq!(load(&d).windows, vec![OwnWindow { path: "/tasks/t_1".into(), frame: None, label: None }]);
    let _ = fs::remove_dir_all(&d);
  }

  #[test]
  fn a_broken_file_is_a_first_run() {
    let d = dir("broken");
    fs::create_dir_all(&d).unwrap();
    fs::write(file(&d), "{nope").unwrap();
    assert_eq!(load(&d).mode, None);
  }

  #[test]
  fn reads_an_existing_pairing() {
    let d = dir("node");
    assert_eq!(existing_node(&d), None);
    fs::create_dir_all(&d).unwrap();
    fs::write(d.join("config.json"), r#"{"hubUrl":"https://bot.example.com","machineId":"m1","name":"laptop"}"#).unwrap();
    assert_eq!(existing_node(&d), Some(Existing { hub: "https://bot.example.com".into(), name: "laptop".into() }));
  }

  #[test]
  fn parses_modes() {
    assert_eq!(Mode::parse("hub"), Some(Mode::Hub));
    assert_eq!(Mode::parse("node"), Some(Mode::Node));
    assert_eq!(Mode::parse("x"), None);
  }
}
