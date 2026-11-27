//! macOS Accessibility, as computer use needs it: an app's elements with their attributes, their actions, the element
//! under a point. Thin and unsafe inside, plain Rust outside; every call may fail (an app that does not answer in
//! time, a control that has gone), and then says nothing rather than something wrong.

#![cfg(target_os = "macos")]

use std::ffi::c_void;

type CFTypeRef = *const c_void;
type CFIndex = isize;

#[repr(C)]
struct CFRange {
  location: CFIndex,
  length: CFIndex,
}

#[repr(C)]
#[derive(Clone, Copy, Default)]
struct CGPoint {
  x: f64,
  y: f64,
}

#[repr(C)]
#[derive(Clone, Copy, Default)]
struct CGSize {
  width: f64,
  height: f64,
}

#[link(name = "ApplicationServices", kind = "framework")]
extern "C" {
  fn AXUIElementCreateApplication(pid: i32) -> CFTypeRef;
  fn AXUIElementCreateSystemWide() -> CFTypeRef;
  fn AXUIElementCopyAttributeValue(element: CFTypeRef, attribute: CFTypeRef, value: *mut CFTypeRef) -> i32;
  fn AXUIElementSetAttributeValue(element: CFTypeRef, attribute: CFTypeRef, value: CFTypeRef) -> i32;
  fn AXUIElementIsAttributeSettable(element: CFTypeRef, attribute: CFTypeRef, settable: *mut u8) -> i32;
  fn AXUIElementPerformAction(element: CFTypeRef, action: CFTypeRef) -> i32;
  fn AXUIElementCopyActionNames(element: CFTypeRef, names: *mut CFTypeRef) -> i32;
  fn AXUIElementCopyElementAtPosition(app: CFTypeRef, x: f32, y: f32, element: *mut CFTypeRef) -> i32;
  fn AXUIElementGetPid(element: CFTypeRef, pid: *mut i32) -> i32;
  fn AXUIElementSetMessagingTimeout(element: CFTypeRef, seconds: f32) -> i32;
  fn AXValueGetValue(value: CFTypeRef, kind: u32, out: *mut c_void) -> u8;
  fn AXValueGetTypeID() -> usize;
  /// Not in the public headers, long relied on: an element's window as the window server numbers it.
  fn _AXUIElementGetWindow(element: CFTypeRef, window: *mut u32) -> i32;
}

#[link(name = "CoreFoundation", kind = "framework")]
extern "C" {
  static kCFBooleanTrue: CFTypeRef;
  static kCFBooleanFalse: CFTypeRef;
  fn CFRetain(cf: CFTypeRef) -> CFTypeRef;
  fn CFRelease(cf: CFTypeRef);
  fn CFEqual(a: CFTypeRef, b: CFTypeRef) -> u8;
  fn CFGetTypeID(cf: CFTypeRef) -> usize;
  fn CFStringGetTypeID() -> usize;
  fn CFArrayGetTypeID() -> usize;
  fn CFURLGetTypeID() -> usize;
  fn CFBooleanGetTypeID() -> usize;
  fn CFNumberGetTypeID() -> usize;
  fn CFBooleanGetValue(b: CFTypeRef) -> u8;
  fn CFNumberGetValue(n: CFTypeRef, kind: CFIndex, out: *mut c_void) -> u8;
  fn CFArrayGetCount(array: CFTypeRef) -> CFIndex;
  fn CFArrayGetValueAtIndex(array: CFTypeRef, index: CFIndex) -> CFTypeRef;
  fn CFStringGetLength(string: CFTypeRef) -> CFIndex;
  fn CFStringGetCharacters(string: CFTypeRef, range: CFRange, buffer: *mut u16);
  fn CFStringCreateWithBytes(alloc: CFTypeRef, bytes: *const u8, len: CFIndex, encoding: u32, external: u8) -> CFTypeRef;
  fn CFURLGetString(url: CFTypeRef) -> CFTypeRef;
}

const UTF8: u32 = 0x0800_0100;
const NUMBER_F64: CFIndex = 13;
const AX_POINT: u32 = 1;
const AX_SIZE: u32 = 2;
/// An app that does not answer within this long is skipped, element by element.
const TIMEOUT_S: f32 = 0.5;

/// A Core Foundation object this code owns: released when dropped.
struct Cf(CFTypeRef);

impl Drop for Cf {
  fn drop(&mut self) {
    if !self.0.is_null() {
      unsafe { CFRelease(self.0) }
    }
  }
}

fn cfstr(s: &str) -> Cf {
  Cf(unsafe { CFStringCreateWithBytes(std::ptr::null(), s.as_ptr(), s.len() as CFIndex, UTF8, 0) })
}

fn string(v: CFTypeRef) -> Option<String> {
  if v.is_null() {
    return None;
  }
  unsafe {
    let id = CFGetTypeID(v);
    let s = if id == CFStringGetTypeID() {
      v
    } else if id == CFURLGetTypeID() {
      CFURLGetString(v)
    } else if id == CFBooleanGetTypeID() {
      return Some(if CFBooleanGetValue(v) != 0 { "1".into() } else { "0".into() });
    } else if id == CFNumberGetTypeID() {
      let mut n = 0f64;
      CFNumberGetValue(v, NUMBER_F64, (&mut n as *mut f64).cast());
      return Some(if n.fract() == 0.0 { format!("{}", n as i64) } else { format!("{n}") });
    } else {
      return None;
    };
    if s.is_null() {
      return None;
    }
    let len = CFStringGetLength(s);
    let mut buf = vec![0u16; len.max(0) as usize];
    CFStringGetCharacters(s, CFRange { location: 0, length: len }, buf.as_mut_ptr());
    Some(String::from_utf16_lossy(&buf))
  }
}

/// An element of some app's interface (or the app itself, or the whole system).
pub struct El(CFTypeRef);

// Accessibility elements are tokens for calls into another process; the API is callable from any thread.
unsafe impl Send for El {}
unsafe impl Sync for El {}

impl Clone for El {
  fn clone(&self) -> Self {
    El(unsafe { CFRetain(self.0) })
  }
}

impl Drop for El {
  fn drop(&mut self) {
    unsafe { CFRelease(self.0) }
  }
}

impl PartialEq for El {
  fn eq(&self, other: &Self) -> bool {
    unsafe { CFEqual(self.0, other.0) != 0 }
  }
}

impl El {
  /// The app with this process id. Chromium and Electron apps build their tree only for someone who asks for it.
  pub fn app(pid: i32) -> Option<El> {
    let e = unsafe { AXUIElementCreateApplication(pid) };
    if e.is_null() {
      return None;
    }
    unsafe {
      AXUIElementSetMessagingTimeout(e, TIMEOUT_S);
      let manual = cfstr("AXManualAccessibility");
      AXUIElementSetAttributeValue(e, manual.0, kCFBooleanTrue);
    }
    Some(El(e))
  }

  pub fn system() -> Option<El> {
    let e = unsafe { AXUIElementCreateSystemWide() };
    (!e.is_null()).then(|| El(e))
  }

  fn raw(&self, name: &str) -> Option<Cf> {
    let k = cfstr(name);
    let mut out: CFTypeRef = std::ptr::null();
    let err = unsafe { AXUIElementCopyAttributeValue(self.0, k.0, &mut out) };
    (err == 0 && !out.is_null()).then(|| Cf(out))
  }

  /// A text, number or yes/no attribute as text ("1"/"0" for yes/no).
  pub fn text(&self, name: &str) -> Option<String> {
    self.raw(name).and_then(|v| string(v.0))
  }

  pub fn flag(&self, name: &str) -> Option<bool> {
    let v = self.raw(name)?;
    unsafe { (CFGetTypeID(v.0) == CFBooleanGetTypeID()).then(|| CFBooleanGetValue(v.0) != 0) }
  }

  pub fn number(&self, name: &str) -> Option<f64> {
    let v = self.raw(name)?;
    unsafe {
      if CFGetTypeID(v.0) != CFNumberGetTypeID() {
        return None;
      }
      let mut n = 0f64;
      (CFNumberGetValue(v.0, NUMBER_F64, (&mut n as *mut f64).cast()) != 0).then_some(n)
    }
  }

  /// An attribute that is another element (the focused window, a default button, a parent).
  pub fn element(&self, name: &str) -> Option<El> {
    let v = self.raw(name)?;
    // Not a string, an array or a value: an element. Keep it past `v`.
    unsafe {
      let id = CFGetTypeID(v.0);
      if id == CFStringGetTypeID() || id == CFArrayGetTypeID() || id == AXValueGetTypeID() || id == CFNumberGetTypeID() || id == CFBooleanGetTypeID() {
        return None;
      }
      Some(El(CFRetain(v.0)))
    }
  }

  /// An attribute that is a list of elements (children, windows).
  pub fn elements(&self, name: &str) -> Vec<El> {
    let Some(list) = self.raw(name) else { return vec![] };
    unsafe {
      if CFGetTypeID(list.0) != CFArrayGetTypeID() {
        return vec![];
      }
      (0..CFArrayGetCount(list.0)).map(|i| El(CFRetain(CFArrayGetValueAtIndex(list.0, i)))).collect()
    }
  }

  pub fn children(&self) -> Vec<El> {
    self.elements("AXChildren")
  }

  /// Where it is on the screen, in points: (x, y, width, height).
  pub fn frame(&self) -> Option<(f64, f64, f64, f64)> {
    let p = self.raw("AXPosition")?;
    let s = self.raw("AXSize")?;
    let mut point = CGPoint::default();
    let mut size = CGSize::default();
    unsafe {
      if AXValueGetValue(p.0, AX_POINT, (&mut point as *mut CGPoint).cast()) == 0 || AXValueGetValue(s.0, AX_SIZE, (&mut size as *mut CGSize).cast()) == 0 {
        return None;
      }
    }
    Some((point.x, point.y, size.width, size.height))
  }

  pub fn settable(&self, name: &str) -> bool {
    let k = cfstr(name);
    let mut yes = 0u8;
    unsafe { AXUIElementIsAttributeSettable(self.0, k.0, &mut yes) == 0 && yes != 0 }
  }

  pub fn set_text(&self, name: &str, value: &str) -> bool {
    let (k, v) = (cfstr(name), cfstr(value));
    unsafe { AXUIElementSetAttributeValue(self.0, k.0, v.0) == 0 }
  }

  pub fn set_flag(&self, name: &str, value: bool) -> bool {
    let k = cfstr(name);
    unsafe { AXUIElementSetAttributeValue(self.0, k.0, if value { kCFBooleanTrue } else { kCFBooleanFalse }) == 0 }
  }

  pub fn actions(&self) -> Vec<String> {
    let mut out: CFTypeRef = std::ptr::null();
    if unsafe { AXUIElementCopyActionNames(self.0, &mut out) } != 0 || out.is_null() {
      return vec![];
    }
    let list = Cf(out);
    unsafe { (0..CFArrayGetCount(list.0)).filter_map(|i| string(CFArrayGetValueAtIndex(list.0, i))).collect() }
  }

  /// Does what a click on it would ("AXPress"), opens its menu ("AXShowMenu")… False when the control will not.
  pub fn perform(&self, action: &str) -> bool {
    let a = cfstr(action);
    unsafe { AXUIElementPerformAction(self.0, a.0) == 0 }
  }

  /// The element at a screen point, asked of an app (its own windows) or of the system (whatever is on top).
  pub fn at(&self, x: f64, y: f64) -> Option<El> {
    let mut out: CFTypeRef = std::ptr::null();
    let err = unsafe { AXUIElementCopyElementAtPosition(self.0, x as f32, y as f32, &mut out) };
    (err == 0 && !out.is_null()).then(|| El(out))
  }

  pub fn pid(&self) -> Option<i32> {
    let mut pid = 0i32;
    (unsafe { AXUIElementGetPid(self.0, &mut pid) } == 0).then_some(pid)
  }

  /// A window element's number, as the window server and `screencapture -l` know it.
  pub fn window_id(&self) -> Option<u32> {
    let mut id = 0u32;
    (unsafe { _AXUIElementGetWindow(self.0, &mut id) } == 0 && id != 0).then_some(id)
  }

  pub fn role(&self) -> String {
    self.text("AXRole").unwrap_or_default()
  }

  pub fn subrole(&self) -> String {
    self.text("AXSubrole").unwrap_or_default()
  }

  pub fn parent(&self) -> Option<El> {
    self.element("AXParent")
  }
}

#[link(name = "ApplicationServices", kind = "framework")]
extern "C" {
  fn AXIsProcessTrusted() -> u8;
}

pub fn trusted() -> bool {
  unsafe { AXIsProcessTrusted() != 0 }
}
