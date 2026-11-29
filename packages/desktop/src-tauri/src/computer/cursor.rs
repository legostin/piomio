//! An agent's cursor on the Mac's own screen: a dot with the agent's name where its last action landed, so the person
//! at the Mac sees who touched what. A small click-through window (ui/cursor.html), never in a picture, gone after a
//! few seconds. The person's own pointer is not moved.

use std::sync::atomic::{AtomicU64, Ordering::SeqCst};
use std::time::Duration;

use tauri::{AppHandle, LogicalPosition, Manager, WebviewUrl, WebviewWindowBuilder};

use crate::pio::Rect;

pub const CURSOR: &str = "computer-cursor";
const SIZE: (f64, f64) = (180.0, 34.0);
/// The dot's middle inside the window.
const HOT: (f64, f64) = (9.0, 9.0);
const SHOWN: Duration = Duration::from_secs(4);

static SHOWS: AtomicU64 = AtomicU64::new(0);

/// The window's corner for a dot at `at`, kept inside `screen`.
pub fn place(at: (f64, f64), screen: Rect) -> (f64, f64) {
  let x = (at.0 - HOT.0).clamp(screen.x, (screen.x + screen.w - SIZE.0).max(screen.x));
  let y = (at.1 - HOT.1).clamp(screen.y, (screen.y + screen.h - SIZE.1).max(screen.y));
  (x, y)
}

fn screen_of(app: &AppHandle, at: (f64, f64)) -> Option<Rect> {
  let all: Vec<Rect> = app.available_monitors().ok()?.iter().map(crate::pio::work_area).collect();
  all.iter().copied().find(|r| at.0 >= r.x && at.0 < r.x + r.w && at.1 >= r.y && at.1 < r.y + r.h).or(all.first().copied())
}

/// Shows the cursor at a screen point with the agent's name, for a few seconds.
pub fn show(app: &AppHandle, at: (f64, f64), name: &str) {
  let Some(screen) = screen_of(app, at) else { return };
  let (x, y) = place(at, screen);
  let w = match app.get_webview_window(CURSOR) {
    Some(w) => w,
    None => {
      let built = WebviewWindowBuilder::new(app, CURSOR, WebviewUrl::App("cursor.html".into()))
        .title("Piomio")
        .transparent(true)
        .decorations(false)
        .shadow(false)
        .resizable(false)
        .always_on_top(true)
        .visible_on_all_workspaces(true)
        .skip_taskbar(true)
        .focused(false)
        .focusable(false)
        .content_protected(true)
        .visible(false)
        .inner_size(SIZE.0, SIZE.1)
        .position(x, y)
        .on_navigation(crate::window::is_local)
        .build();
      match built {
        Ok(w) => {
          let _ = w.set_ignore_cursor_events(true);
          w
        }
        Err(e) => {
          eprintln!("piomio: the agent's cursor: {e}");
          return;
        }
      }
    }
  };
  let label = serde_json::to_string(&name.chars().take(40).collect::<String>()).unwrap_or_else(|_| "\"\"".into());
  // The page may still be loading the first time: set the name then too.
  let _ = w.eval(format!(
    "(() => {{ const set = () => {{ const n = document.getElementById('name'); if (n) n.textContent = {label}; }}; set(); document.addEventListener('DOMContentLoaded', set); }})()"
  ));
  let _ = w.set_position(LogicalPosition::new(x, y));
  let _ = w.show();
  let n = SHOWS.fetch_add(1, SeqCst) + 1;
  let app = app.clone();
  std::thread::spawn(move || {
    std::thread::sleep(SHOWN);
    // A later act moved it: that one hides it.
    if SHOWS.load(SeqCst) == n {
      if let Some(w) = app.get_webview_window(CURSOR) {
        let _ = w.hide();
      }
    }
  });
}

#[cfg(test)]
mod tests {
  use super::*;

  const SCREEN: Rect = Rect { x: 0.0, y: 25.0, w: 1440.0, h: 875.0 };

  #[test]
  fn sits_with_its_dot_on_the_point() {
    assert_eq!(place((500.0, 400.0), SCREEN), (491.0, 391.0));
  }

  #[test]
  fn stays_inside_the_screen_at_its_edges() {
    assert_eq!(place((1438.0, 898.0), SCREEN), (1260.0, 866.0));
    assert_eq!(place((2.0, 10.0), SCREEN), (0.0, 25.0));
  }
}
