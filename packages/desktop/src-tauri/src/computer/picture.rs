//! Pictures of one window (the window itself, whatever covers it) and of the screen, as JPEG, and the frames a live
//! view asks for: a new one only when the window changed.

use std::collections::HashMap;
use std::sync::atomic::{AtomicU64, Ordering::SeqCst};
use std::sync::Mutex;

use base64::engine::general_purpose::STANDARD;
use base64::Engine;
use image::codecs::jpeg::JpegEncoder;
use image::imageops::FilterType;
use serde::Serialize;

use super::tree::Bounds;

pub const MAX_SIDE: u32 = 1440;
pub const FRAME_SIDE: u32 = 1280;
const QUALITY: u8 = 70;
const FRAME_QUALITY: u8 = 50;

/// A picture and how its pixels map to the screen: a screen point is `origin + pixel / scale`.
#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct Picture {
  pub jpeg: String,
  pub width: u32,
  pub height: u32,
  pub origin: Origin,
  pub scale: f64,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Serialize)]
pub struct Origin {
  pub x: f64,
  pub y: f64,
}

/// Where a picture's pixels are on the screen (kept per app after each picture, for clicks at a point).
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Geometry {
  pub origin: Origin,
  pub scale: f64,
}

impl Geometry {
  pub fn to_screen(&self, x: f64, y: f64) -> (f64, f64) {
    let s = if self.scale > 0.0 { self.scale } else { 1.0 };
    (self.origin.x + x / s, self.origin.y + y / s)
  }

  pub fn to_pixel(&self, x: f64, y: f64) -> (f64, f64) {
    ((x - self.origin.x) * self.scale, (y - self.origin.y) * self.scale)
  }
}

/// The factor that brings a `w`×`h` image within `max_side` (never enlarging it).
pub fn scale_for(w: u32, h: u32, max_side: u32) -> f64 {
  let side = w.max(h);
  if side == 0 || side <= max_side {
    1.0
  } else {
    max_side as f64 / side as f64
  }
}

/// Scales an image of `area` (screen points) down to `max_side` and encodes it.
pub fn finish(img: image::DynamicImage, area: Bounds, max_side: u32, quality: u8) -> Result<Picture, String> {
  let f = scale_for(img.width(), img.height(), max_side);
  let img = if f < 1.0 {
    let w = ((img.width() as f64 * f).round() as u32).max(1);
    let h = ((img.height() as f64 * f).round() as u32).max(1);
    img.resize_exact(w, h, FilterType::Triangle)
  } else {
    img
  };
  let rgb = img.to_rgb8();
  let mut jpeg = Vec::new();
  JpegEncoder::new_with_quality(&mut jpeg, quality).encode_image(&rgb).map_err(|e| e.to_string())?;
  let scale = if area.width > 0.0 { rgb.width() as f64 / area.width } else { 1.0 };
  Ok(Picture { jpeg: STANDARD.encode(jpeg), width: rgb.width(), height: rgb.height(), origin: Origin { x: area.x, y: area.y }, scale })
}

impl Picture {
  pub fn geometry(&self) -> Geometry {
    Geometry { origin: self.origin, scale: self.scale }
  }
}

/// FNV-1a over the bytes: two pictures of an unchanged window are the same bytes.
pub fn hash(bytes: &[u8]) -> u64 {
  bytes.iter().fold(0xcbf2_9ce4_8422_2325u64, |h, b| (h ^ *b as u64).wrapping_mul(0x0000_0100_0000_01b3))
}

/// The last frame given per window: its number and what it looked like.
#[derive(Default)]
pub struct Frames {
  last: Mutex<HashMap<u32, (u64, u64)>>,
  seq: AtomicU64,
}

impl Frames {
  /// The number for a frame with this hash: the last one's when nothing changed, a new one when it did.
  pub fn number(&self, window: u32, hash: u64) -> u64 {
    let mut last = self.last.lock().unwrap();
    match last.get(&window) {
      Some((seq, h)) if *h == hash => *seq,
      _ => {
        let seq = self.seq.fetch_add(1, SeqCst) + 1;
        last.insert(window, (seq, hash));
        seq
      }
    }
  }
}

#[cfg(target_os = "macos")]
pub use mac::shoot_window;

#[cfg(target_os = "macos")]
mod mac {
  use std::process::Command;
  use std::sync::atomic::{AtomicU64, Ordering::SeqCst};

  use objc2_core_graphics::CGPreflightScreenCaptureAccess;

  fn temp_file() -> std::path::PathBuf {
    static N: AtomicU64 = AtomicU64::new(0);
    std::env::temp_dir().join(format!("piomio-computer-{}-{}.jpg", std::process::id(), N.fetch_add(1, SeqCst)))
  }

  fn shoot(how: &[String]) -> Result<Vec<u8>, String> {
    if !CGPreflightScreenCaptureAccess() {
      return Err("permission:screen: Screen Recording is off for Piomio".into());
    }
    let file = temp_file();
    let out = Command::new("/usr/sbin/screencapture").args(["-x", "-t", "jpg"]).args(how).arg(&file).output();
    let bytes = std::fs::read(&file);
    let _ = std::fs::remove_file(&file);
    let out = out.map_err(|e| format!("refused: {e}"))?;
    bytes.map_err(|_| {
      let why = String::from_utf8_lossy(&out.stderr).trim().to_string();
      if why.is_empty() { "no-window: the window gave no picture (is it minimized?)".to_string() } else { format!("no-window: {why}") }
    })
  }

  /// The window's own picture (`-l`: by its number, so what covers it is not in it; `-o`: without its shadow) as the
  /// bytes the system wrote: hashed to tell a changed window, decoded only when a picture is wanted.
  pub fn shoot_window(id: u32) -> Result<Vec<u8>, String> {
    shoot(&["-o".to_string(), "-l".to_string(), id.to_string()])
  }
}

/// Decodes what `shoot_*` wrote and fits it into `max_side`.
pub fn picture(bytes: &[u8], area: Bounds, max_side: u32, frame: bool) -> Result<Picture, String> {
  let img = image::load_from_memory_with_format(bytes, image::ImageFormat::Jpeg).map_err(|e| format!("refused: {e}"))?;
  finish(img, area, max_side.clamp(64, 4096), if frame { FRAME_QUALITY } else { QUALITY })
}

#[cfg(test)]
mod tests {
  use super::*;

  #[test]
  fn maps_a_pictures_pixel_to_the_screen_and_back() {
    let g = Geometry { origin: Origin { x: 100.0, y: 50.0 }, scale: 2.0 };
    assert_eq!(g.to_screen(40.0, 20.0), (120.0, 60.0));
    assert_eq!(g.to_pixel(120.0, 60.0), (40.0, 20.0));
    assert_eq!(Geometry { origin: Origin::default(), scale: 0.0 }.to_screen(5.0, 6.0), (5.0, 6.0));
  }

  #[test]
  fn fits_a_picture_within_its_side_and_keeps_its_place() {
    let img = image::DynamicImage::new_rgb8(2000, 1000);
    let p = finish(img, Bounds { x: 10.0, y: 20.0, width: 1000.0, height: 500.0 }, 500, QUALITY).unwrap();
    assert_eq!((p.width, p.height), (500, 250));
    assert_eq!(p.origin, Origin { x: 10.0, y: 20.0 });
    assert_eq!(p.scale, 0.5);
    assert_eq!(scale_for(800, 600, 1440), 1.0);
  }

  #[test]
  fn numbers_a_frame_anew_only_when_the_window_changed() {
    let f = Frames::default();
    let a = f.number(7, hash(b"one"));
    assert_eq!(f.number(7, hash(b"one")), a);
    let b = f.number(7, hash(b"two"));
    assert!(b > a);
    assert!(f.number(8, hash(b"two")) > b);
    assert_ne!(hash(b"one"), hash(b"two"));
  }
}
