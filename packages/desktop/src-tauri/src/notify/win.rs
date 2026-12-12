//! Windows: the system's own toasts (Windows.UI.Notifications), written as XML (toast.rs). A toast carries its answer
//! buttons and, where the item takes one, a text box with Send, answered without opening the window; its own click
//! opens the hub window on the item; it is taken back by its tag once the item is answered elsewhere.
//!
//! The system finds the app by its AppUserModelID, which the installer puts on the app's Start menu shortcut (the
//! bundle identifier). What the person does with a toast comes back to this process through the toast's own
//! `Activated` event, so a toast answers for as long as the app keeps it (`LIVE`) and is running; one left in the
//! notification centre across a restart of the app only opens the app.

use std::collections::VecDeque;
use std::sync::{Mutex, OnceLock};

use tauri::AppHandle;
use windows::core::{IInspectable, Interface, HSTRING};
use windows::Data::Xml::Dom::XmlDocument;
use windows::Foundation::{IPropertyValue, TypedEventHandler};
use windows::UI::Notifications::{ToastActivatedEventArgs, ToastNotification, ToastNotificationManager};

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
  toast::activation(&arguments, input.as_deref())
}

fn keep(id: &str, shown: ToastNotification) {
  let mut live = LIVE.lock().unwrap();
  live.retain(|(i, _)| i != id);
  live.push_back((id.to_string(), shown));
  while live.len() > KEEP {
    live.pop_front();
  }
}

fn try_show(note: &Note) -> windows::core::Result<()> {
  let doc = XmlDocument::new()?;
  doc.LoadXml(&HSTRING::from(toast::xml(note, &labels())))?;
  let shown = ToastNotification::CreateToastNotification(&doc)?;
  // A newer toast for the same item takes the older one's place.
  shown.SetTag(&HSTRING::from(toast::tag(&note.id)))?;
  shown.SetGroup(&HSTRING::from(GROUP))?;
  let id = note.id.clone();
  let handler = TypedEventHandler::<ToastNotification, IInspectable>::new(move |_, args| {
    if let Some((action, text)) = clicked(&args) {
      super::responded(&id, &action, text.as_deref(), None);
    }
    Ok(())
  });
  shown.Activated(&handler)?;
  ToastNotificationManager::CreateToastNotifierWithId(&app_id())?.Show(&shown)?;
  keep(&note.id, shown);
  Ok(())
}

pub fn show(note: &Note) {
  if let Err(e) = try_show(note) {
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
