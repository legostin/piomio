//! Which kinds of closed apps the person opened to agents on this Mac (guard.rs has the kinds). Kept by this app, in
//! a file beside its own settings, so the setting stays with the Mac whichever hub leads; read once at the start.
//! A missing or broken file opens nothing. The hub reads and changes it with `limits.get` / `limits.set`.

use std::path::PathBuf;
use std::sync::Mutex;

use serde_json::{json, Value};

use super::guard::{Kind, Open};

pub const FILE: &str = "computer-limits.json";

pub struct Limits {
  /// Where the open kinds are kept; none when this app has no folder of its own to keep them in.
  path: Option<PathBuf>,
  open: Mutex<Open>,
}

/// What a kept file says is open. A kind this version does not know is passed over; anything that is not the file
/// this app writes opens nothing.
fn read(text: &str) -> Open {
  let Ok(v) = serde_json::from_str::<Value>(text) else { return Open::default() };
  let Some(list) = v.get("open").and_then(Value::as_array) else { return Open::default() };
  let known: Vec<&str> = list.iter().filter_map(Value::as_str).filter(|k| Kind::parse(k).is_some()).collect();
  Open::from_strs(&known).unwrap_or_default()
}

impl Limits {
  /// The limits as the file at `path` has them.
  pub fn load(path: Option<PathBuf>) -> Limits {
    let open = path.as_ref().and_then(|p| std::fs::read_to_string(p).ok()).map(|text| read(&text)).unwrap_or_default();
    Limits { path, open: Mutex::new(open) }
  }

  pub fn get(&self) -> Open {
    *self.open.lock().unwrap()
  }

  /// Opens exactly `open`. Written to the file first: a switch that could not be kept is not changed, so one the
  /// person turned off never comes back on at the next start.
  pub fn set(&self, open: Open) -> Result<Open, String> {
    let mut held = self.open.lock().unwrap();
    let path = self.path.as_ref().ok_or("refused: this Mac's app has no place to keep the setting")?;
    let write = || -> std::io::Result<()> {
      if let Some(dir) = path.parent() {
        std::fs::create_dir_all(dir)?;
      }
      // Whole or not at all: a file cut short would read as "nothing open", but never as something else.
      let tmp = path.with_extension("json.tmp");
      std::fs::write(&tmp, format!("{}\n", json!({ "open": open.to_strs() })))?;
      std::fs::rename(&tmp, path)
    };
    write().map_err(|e| format!("refused: the setting could not be kept: {e}"))?;
    *held = open;
    Ok(open)
  }

  /// `limits.get`'s and `limits.set`'s answer (`ComputerLimits`).
  pub fn json(open: Open) -> Value {
    json!({ "open": open.to_strs() })
  }

  /// `limits.set`'s params: `{open: [kind…]}`, each kind known.
  pub fn wanted(params: &Value) -> Result<Open, String> {
    let list = params.get("open").and_then(Value::as_array).ok_or("refused: limits.set takes open, a list of kinds")?;
    let names: Vec<&str> = list.iter().map(|k| k.as_str().ok_or("refused: a kind is a word")).collect::<Result<_, _>>()?;
    Open::from_strs(&names)
  }
}

#[cfg(test)]
mod tests {
  use super::*;

  /// A folder of this test's own under the system's temp dir; removed by `Drop`.
  struct Dir(PathBuf);

  impl Dir {
    fn new(name: &str) -> Dir {
      let dir = std::env::temp_dir().join(format!("piomio-limits-{}-{name}", std::process::id()));
      let _ = std::fs::remove_dir_all(&dir);
      Dir(dir)
    }
    fn file(&self) -> PathBuf {
      self.0.join("app").join(FILE)
    }
  }

  impl Drop for Dir {
    fn drop(&mut self) {
      let _ = std::fs::remove_dir_all(&self.0);
    }
  }

  #[test]
  fn what_is_set_is_there_after_a_restart() {
    let dir = Dir::new("restart");
    let limits = Limits::load(Some(dir.file()));
    assert_eq!(limits.get(), Open::default());
    let open = Open::from_strs(&["terminals", "browsers"]).unwrap();
    // The folder is made when there is something to keep.
    assert_eq!(limits.set(open), Ok(open));
    assert_eq!(limits.get(), open);
    assert_eq!(std::fs::read_to_string(dir.file()).unwrap(), "{\"open\":[\"browsers\",\"terminals\"]}\n");
    // The app starts again: the state comes from the file.
    let again = Limits::load(Some(dir.file()));
    assert_eq!(again.get(), open);
    assert_eq!(Limits::json(again.get()), json!({ "open": ["browsers", "terminals"] }));
    // Everything off again is kept too.
    assert_eq!(again.set(Open::default()), Ok(Open::default()));
    assert_eq!(Limits::load(Some(dir.file())).get(), Open::default());
    assert_eq!(Limits::json(Open::default()), json!({ "open": [] }));
  }

  #[test]
  fn a_missing_or_broken_file_opens_nothing() {
    let dir = Dir::new("broken");
    assert_eq!(Limits::load(Some(dir.file())).get(), Open::default());
    assert_eq!(Limits::load(None).get(), Open::default());
    std::fs::create_dir_all(dir.file().parent().unwrap()).unwrap();
    for text in ["", "not json", "{\"open\":[\"brow", "[\"browsers\"]", "{\"open\":\"browsers\"}", "{\"open\":true}", "{}"] {
      std::fs::write(dir.file(), text).unwrap();
      assert_eq!(Limits::load(Some(dir.file())).get(), Open::default(), "{text}");
    }
    // A kind a later version wrote is passed over; the ones known stay.
    std::fs::write(dir.file(), "{\"open\":[\"editors\",\"everything\",7]}").unwrap();
    assert_eq!(Limits::load(Some(dir.file())).get().to_strs(), vec!["editors"]);
  }

  #[test]
  fn a_switch_that_cannot_be_kept_is_not_changed() {
    let dir = Dir::new("unkept");
    let all = Open::from_strs(&["assistants"]).unwrap();
    // No folder to keep it in.
    let nowhere = Limits::load(None);
    assert!(nowhere.set(all).unwrap_err().starts_with("refused: "));
    assert_eq!(nowhere.get(), Open::default());
    // A file where the folder should be.
    std::fs::create_dir_all(&dir.0).unwrap();
    std::fs::write(dir.0.join("app"), "in the way").unwrap();
    let blocked = Limits::load(Some(dir.file()));
    assert!(blocked.set(all).unwrap_err().starts_with("refused: the setting could not be kept"));
    assert_eq!(blocked.get(), Open::default());
  }

  #[test]
  fn reads_what_the_hub_asks_to_open() {
    assert_eq!(Limits::wanted(&json!({ "open": ["settings", "editors"] })).map(Open::to_strs), Ok(vec!["editors", "settings"]));
    assert_eq!(Limits::wanted(&json!({ "open": [] })), Ok(Open::default()));
    // An unknown kind, or anything that is no list of words: refused, nothing changes.
    assert!(Limits::wanted(&json!({ "open": ["browsers", "secrets"] })).unwrap_err().starts_with("refused: no kind \"secrets\""));
    for bad in [json!({}), json!({ "open": "browsers" }), json!({ "open": [1] }), json!(null)] {
      assert!(Limits::wanted(&bad).unwrap_err().starts_with("refused: "), "{bad}");
    }
  }
}
