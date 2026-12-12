//! Windows: the system's own toasts (Windows.UI.Notifications), written as XML (toast.rs). A toast carries its answer
//! buttons and, where the item takes one, a text box with Send, answered without opening the window; its own click
//! opens the hub window on the item; it is taken back by its tag once the item is answered elsewhere.
//!
//! The system finds the app by its AppUserModelID, which the installer puts on the app's Start menu shortcut (the
//! bundle identifier). What the person does with a toast comes back to this process through the toast's own
//! `Activated` event for as long as the app keeps the toast (`LIVE`) and is running.
//!
//! A toast left in the notification centre across a restart of the app has no such event any more. For it the app
//! is the toast activator of its AppUserModelID (`activator`): a COM class the system calls with the clicked
//! button's arguments and the text box's words, in the running app, or in the app it starts for that. Both ways end
//! in `notify::on_toast`, which tells a toast of this run from a late one and counts a click that came twice once.
//! Not for a build run from `target/`: its toasts show under PowerShell's id.

use std::collections::VecDeque;
use std::sync::{Mutex, OnceLock};

use tauri::{AppHandle, Manager};
use windows::core::{IInspectable, Interface, HSTRING};
use windows::Data::Xml::Dom::XmlDocument;
use windows::Foundation::{IPropertyValue, TypedEventHandler};
use windows::UI::Notifications::{ToastActivatedEventArgs, ToastNotification, ToastNotificationManager};

use super::late::Kept;
use super::toast::{self, Labels};
use super::{Note, KEEP};
use crate::i18n::texts;

/// Every toast of the app is in one group: a tag is taken back within it.
const GROUP: &str = "piomio";
/// Windows PowerShell's AppUserModelID: a build run from `target/` has no shortcut of its own, and shows under it.
const POWERSHELL: &str = "{1AC14E77-02E7-4E5D-B744-2EB1AE5198B7}\\WindowsPowerShell\\v1.0\\powershell.exe";

static APP_ID: OnceLock<String> = OnceLock::new();
/// The toasts shown, by note id, the newest last: a toast reports its clicks while its object lives.
static LIVE: Mutex<VecDeque<(String, ToastNotification)>> = Mutex::new(VecDeque::new());

pub fn init(app: &AppHandle) {
  let dev = std::env::current_exe()
    .ok()
    .and_then(|exe| exe.parent().map(|dir| dir.to_string_lossy().replace('/', "\\")))
    .is_some_and(|dir| dir.ends_with("\\target\\debug") || dir.ends_with("\\target\\release"));
  let _ = APP_ID.set(if dev { POWERSHELL.to_string() } else { app.config().identifier.clone() });
  if !dev {
    let name = app.config().product_name.clone().unwrap_or_else(|| "Piomio".into());
    let icon = app.path().app_local_data_dir().ok();
    if let Err(e) = activator::register(&app.config().identifier, &name, icon.as_deref()) {
      eprintln!("[piomio] toasts left by an earlier run will only open the app: {e}");
    }
  }
}

fn app_id() -> HSTRING {
  HSTRING::from(APP_ID.get().map(String::as_str).unwrap_or(POWERSHELL))
}

fn labels() -> Labels {
  let t = texts();
  Labels { allow: t.t("notify.allow"), deny: t.t("notify.deny"), send: t.t("notify.send"), placeholder: t.t("notify.placeholder") }
}

/// What the person did, from the event's arguments: the toast's `launch` or a button's `arguments`, and the text
/// box's words.
fn clicked(args: &Option<IInspectable>) -> Option<(String, Option<String>)> {
  let args = args.as_ref()?.cast::<ToastActivatedEventArgs>().ok()?;
  let arguments = args.Arguments().ok()?.to_string();
  let input = args
    .UserInput()
    .ok()
    .and_then(|set| set.Lookup(&HSTRING::from(toast::INPUT)).ok())
    .and_then(|value| value.cast::<IPropertyValue>().ok())
    .and_then(|value| value.GetString().ok())
    .map(|text| text.to_string());
  Some((arguments, input))
}

fn keep(id: &str, shown: ToastNotification) {
  let mut live = LIVE.lock().unwrap();
  live.retain(|(i, _)| i != id);
  live.push_back((id.to_string(), shown));
  while live.len() > KEEP {
    live.pop_front();
  }
}

fn try_show(note: &Note, kept: Option<&Kept>) -> windows::core::Result<()> {
  let doc = XmlDocument::new()?;
  doc.LoadXml(&HSTRING::from(toast::xml(note, kept, &labels())))?;
  let shown = ToastNotification::CreateToastNotification(&doc)?;
  // A newer toast for the same item takes the older one's place.
  shown.SetTag(&HSTRING::from(toast::tag(&note.id)))?;
  shown.SetGroup(&HSTRING::from(GROUP))?;
  let id = note.id.clone();
  let handler = TypedEventHandler::<ToastNotification, IInspectable>::new(move |_, args| {
    if let Some((arguments, input)) = clicked(&args) {
      super::on_toast(Some(&id), &arguments, input.as_deref());
    }
    Ok(())
  });
  shown.Activated(&handler)?;
  ToastNotificationManager::CreateToastNotifierWithId(&app_id())?.Show(&shown)?;
  keep(&note.id, shown);
  Ok(())
}

/// `kept`: what the toast says it is about in its arguments, for a click after this run of the app.
pub fn show(note: &Note, kept: Option<&Kept>) {
  if let Err(e) = try_show(note, kept) {
    eprintln!("[piomio] a notification did not show: {e}");
  }
}

/// Takes these toasts off the screen and out of the notification centre.
pub fn clear(ids: &[String]) {
  if ids.is_empty() {
    return;
  }
  LIVE.lock().unwrap().retain(|(id, _)| !ids.contains(id));
  let Ok(history) = ToastNotificationManager::History() else { return };
  let (group, app) = (HSTRING::from(GROUP), app_id());
  for id in ids {
    // One that is not there (never shown, dismissed by the person) is an error nobody needs.
    let _ = history.RemoveGroupedTagWithId(&HSTRING::from(toast::tag(id)), &group, &app);
  }
}

/// The taskbar button's mark that something waits: a red dot.
pub fn dot() -> tauri::image::Image<'static> {
  const SIZE: u32 = 32;
  let (centre, radius) = ((SIZE as f32 - 1.0) / 2.0, SIZE as f32 / 2.0 - 2.0);
  let mut rgba = Vec::with_capacity((SIZE * SIZE * 4) as usize);
  for y in 0..SIZE {
    for x in 0..SIZE {
      let distance = ((x as f32 - centre).powi(2) + (y as f32 - centre).powi(2)).sqrt();
      // One pixel of soft edge.
      let alpha = ((radius - distance + 0.5).clamp(0.0, 1.0) * 255.0) as u8;
      rgba.extend_from_slice(&[232, 54, 46, alpha]);
    }
  }
  tauri::image::Image::new_owned(rgba, SIZE, SIZE)
}

mod activator {
  //! The app as the toast activator of its AppUserModelID: the system calls `Activate` with a clicked toast's
  //! arguments and what was typed into it, whether or not the toast's own object is still alive. Registered for the
  //! person alone (HKCU), the way the Windows App SDK registers an app that is not packaged: the class's server is
  //! this executable, and the AppUserModelID names the class as its `CustomActivator`, with the app's name and icon
  //! beside it. The uninstaller does not know these two keys: they stay behind, pointing at a file that is gone.
  //!
  //! Written against the documentation and compiled, never run: this code has not seen Windows.

  use std::ffi::c_void;
  use std::path::Path;

  use windows::core::{implement, Interface, Ref, BOOL, GUID, IUnknown, PCWSTR};
  use windows::Win32::Foundation::{CLASS_E_NOAGGREGATION, E_POINTER};
  use windows::Win32::System::Com::{CoInitializeEx, CoRegisterClassObject, IClassFactory, IClassFactory_Impl, CLSCTX_LOCAL_SERVER, COINIT_APARTMENTTHREADED, REGCLS_MULTIPLEUSE};
  use windows::Win32::UI::Notifications::{INotificationActivationCallback, INotificationActivationCallback_Impl, NOTIFICATION_USER_INPUT_DATA};
  use winreg::enums::HKEY_CURRENT_USER;
  use winreg::RegKey;

  use super::toast;

  /// The class ids: the app's and the test build's, which is installed beside it.
  const APP: GUID = GUID::from_u128(0x6f1d2c5e_8a34_4b0f_9d27_3c1e5a7b9f42);
  const TEST: GUID = GUID::from_u128(0x6f1d2c5e_8a34_4b0f_9d27_3c1e5a7b9f43);
  /// What the system starts the app with when a toast is clicked and the app is not running. The app starts as
  /// always; the click itself arrives through `Activate` once the class is registered.
  const STARTED: &str = "-ToastActivated";
  /// The app's icon as a file, which is how the registration names it.
  const ICON: &[u8] = include_bytes!("../../../../../packaging/assets/png/128x128.png");
  /// More typed fields than a toast of this app has.
  const INPUTS_MAX: u32 = 16;

  #[implement(INotificationActivationCallback)]
  struct Activator;

  impl INotificationActivationCallback_Impl for Activator_Impl {
    fn Activate(&self, _app: &PCWSTR, invoked: &PCWSTR, data: *const NOTIFICATION_USER_INPUT_DATA, count: u32) -> windows::core::Result<()> {
      // SAFETY: the system hands terminated strings (or null) and `count` entries at `data`, valid for this call.
      let (arguments, input) = unsafe { (text(*invoked), typed(data, count)) };
      // Off the system's call, which comes on the main thread: answering may open a window, which needs that thread.
      std::thread::spawn(move || crate::notify::on_toast(None, &arguments, input.as_deref()));
      Ok(())
    }
  }

  /// SAFETY: `s` is null or a terminated UTF-16 string.
  unsafe fn text(s: PCWSTR) -> String {
    if s.is_null() {
      return String::new();
    }
    unsafe { s.to_string() }.unwrap_or_default()
  }

  /// The text box's words among what was typed into the toast.
  /// SAFETY: `data` is null or points at `count` entries.
  unsafe fn typed(data: *const NOTIFICATION_USER_INPUT_DATA, count: u32) -> Option<String> {
    if data.is_null() || count == 0 || count > INPUTS_MAX {
      return None;
    }
    let inputs = unsafe { std::slice::from_raw_parts(data, count as usize) };
    inputs.iter().find(|i| unsafe { text(i.Key) } == toast::INPUT).map(|i| unsafe { text(i.Value) })
  }

  #[implement(IClassFactory)]
  struct Factory;

  impl IClassFactory_Impl for Factory_Impl {
    fn CreateInstance(&self, outer: Ref<IUnknown>, iid: *const GUID, object: *mut *mut c_void) -> windows::core::Result<()> {
      if iid.is_null() || object.is_null() {
        return Err(E_POINTER.into());
      }
      // SAFETY: `object` is where the caller takes the interface, checked above.
      unsafe { *object = std::ptr::null_mut() };
      if !outer.is_null() {
        return Err(CLASS_E_NOAGGREGATION.into());
      }
      let activator: INotificationActivationCallback = Activator.into();
      // SAFETY: both pointers are the caller's, checked above.
      unsafe { activator.query(iid, object) }.ok()
    }

    fn LockServer(&self, _lock: BOOL) -> windows::core::Result<()> {
      Ok(())
    }
  }

  /// Makes this process the one the system calls for the toasts of `aumid`, and says where it is for the time it
  /// does not run. In this order: the system is pointed at the class only once this process answers for it, so a
  /// failure on the way leaves the toasts as they were (their own events, while the app runs).
  pub fn register(aumid: &str, name: &str, data_dir: Option<&Path>) -> Result<(), Box<dyn std::error::Error>> {
    let class = if aumid.ends_with(".test") { TEST } else { APP };
    let clsid = format!("{{{class:?}}}");
    let exe = std::env::current_exe()?;
    let classes = RegKey::predef(HKEY_CURRENT_USER).create_subkey(r"Software\Classes")?.0;
    classes.create_subkey(format!(r"CLSID\{clsid}\LocalServer32"))?.0.set_value("", &format!("\"{}\" {STARTED}", exe.display()))?;
    let app = classes.create_subkey(format!(r"AppUserModelId\{aumid}"))?.0;
    let registered = (|| -> windows::core::Result<()> {
      // SAFETY: plain COM calls on the app's main thread, which the window toolkit has set up for COM already (the
      // call then says so and changes nothing). The system keeps the factory for the life of the process.
      unsafe {
        let _ = CoInitializeEx(None, COINIT_APARTMENTTHREADED);
        let factory: IClassFactory = Factory.into();
        CoRegisterClassObject(&class, &factory, CLSCTX_LOCAL_SERVER, REGCLS_MULTIPLEUSE)?;
      }
      Ok(())
    })();
    if let Err(e) = registered {
      // Nobody answers for the class: the system must not be sent to it.
      let _ = app.delete_value("CustomActivator");
      return Err(e.into());
    }
    app.set_value("DisplayName", &name)?;
    if let Some(dir) = data_dir {
      let icon = dir.join("toast-icon.png");
      if std::fs::create_dir_all(dir).and_then(|_| std::fs::write(&icon, ICON)).is_ok() {
        app.set_value("IconUri", &icon.display().to_string())?;
      }
    }
    app.set_value("CustomActivator", &clsid)?;
    Ok(())
  }
}
