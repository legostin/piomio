//! An agent's pointer on the Mac's own screen: an arrow with the agent's name where its last action landed, so the
//! person at the Mac sees who touched what. A small click-through window (ui/cursor.html), never in a picture, gone
//! after a few seconds. The person's own pointer is not moved.

use std::sync::atomic::{AtomicU64, Ordering::SeqCst};
use std::time::Duration;

use tauri::{AppHandle, LogicalPosition, Manager, WebviewUrl, WebviewWindowBuilder};

use crate::pio::Rect;

pub const CURSOR: &str = "computer-cursor";
const SIZE: (f64, f64) = (200.0, 46.0);
/// The arrow's tip inside the window, with the name to the right of it and below.
const TIP: (f64, f64) = (5.0, 5.0);
/// The tip's distance from the window's far edges when the name is on the other side (cursor.html's "fx" and "fy").
const TIP_FAR: (f64, f64) = (19.0, 19.0);
const SHOWN: Duration = Duration::from_secs(4);

static SHOWS: AtomicU64 = AtomicU64::new(0);

/// Where the window goes, and on which side of the arrow the name stands.
#[derive(Debug, PartialEq)]
pub struct Place {
  pub x: f64,
  pub y: f64,
  /// The name left of the arrow: no room for it on the right.
  pub flip_x: bool,
  /// The name above the arrow: no room for it below.
  pub flip_y: bool,
}

/// The window for an arrow whose tip is at `at`: the tip always sits on the point, the name moves to the side of the
/// arrow that is inside `screen`.
pub fn place(at: (f64, f64), screen: Rect) -> Place {
  let flip_x = at.0 - TIP.0 + SIZE.0 > screen.x + screen.w;
  let flip_y = at.1 - TIP.1 + SIZE.1 > screen.y + screen.h;
  Place {
    x: if flip_x { at.0 - (SIZE.0 - TIP_FAR.0) } else { at.0 - TIP.0 },
    y: if flip_y { at.1 - (SIZE.1 - TIP_FAR.1) } else { at.1 - TIP.1 },
    flip_x,
    flip_y,
  }
}

fn screen_of(app: &AppHandle, at: (f64, f64)) -> Option<Rect> {
  let all: Vec<Rect> = app.available_monitors().ok()?.iter().map(crate::pio::work_area).collect();
  all.iter().copied().find(|r| at.0 >= r.x && at.0 < r.x + r.w && at.1 >= r.y && at.1 < r.y + r.h).or(all.first().copied())
}

/// Shows the pointer at a screen point with the agent's name, for a few seconds.
pub fn show(app: &AppHandle, at: (f64, f64), name: &str) {
  let Some(screen) = screen_of(app, at) else { return };
  let Place { x, y, flip_x, flip_y } = place(at, screen);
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
  let sides = format!("{}{}", if flip_x { "fx " } else { "" }, if flip_y { "fy" } else { "" });
  // The page may still be loading the first time: set the name and the sides then too.
  let _ = w.eval(format!(
    "(() => {{ const set = () => {{ const n = document.getElementById('name'); if (n) n.textContent = {label}; document.documentElement.className = '{sides}'; }}; set(); document.addEventListener('DOMContentLoaded', set); }})()"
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
  fn sits_with_its_tip_on_the_point() {
    assert_eq!(place((500.0, 400.0), SCREEN), Place { x: 495.0, y: 395.0, flip_x: false, flip_y: false });
    assert_eq!(place((2.0, 30.0), SCREEN), Place { x: -3.0, y: 25.0, flip_x: false, flip_y: false });
  }

  #[test]
  fn the_name_moves_to_the_side_with_room_and_the_tip_stays() {
    // Near the right edge the name stands left of the arrow, near the bottom above it: the tip is still on the point.
    assert_eq!(place((1438.0, 400.0), SCREEN), Place { x: 1257.0, y: 395.0, flip_x: true, flip_y: false });
    assert_eq!(place((500.0, 898.0), SCREEN), Place { x: 495.0, y: 871.0, flip_x: false, flip_y: true });
    assert_eq!(place((1438.0, 898.0), SCREEN), Place { x: 1257.0, y: 871.0, flip_x: true, flip_y: true });
  }
}
