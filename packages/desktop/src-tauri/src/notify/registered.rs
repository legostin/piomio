//! What the app writes to the registry (HKCU) on Windows so that a toast answers after a restart (win.rs
//! `activator`): the class the system calls, and the app's notification id that names it. The names are in one file,
//! packaging/windows/toast-activator.json, which the installer's hooks read too (packaging/windows/generate.mjs): the
//! uninstaller deletes exactly the keys named here. Each build has its own class (the test build is installed
//! beside the app).
//!
//! This file only computes, so it is tested on every system.

const NAMES: &str = include_str!("../../../../../packaging/windows/toast-activator.json");

/// The registry names of one build of the app.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Registered {
  /// The activator's class id.
  pub class: u128,
  /// The class id as the registry writes it: `{XXXXXXXX-XXXX-XXXX-XXXX-XXXXXXXXXXXX}`.
  pub clsid: String,
  /// The class's key under HKCU; its `LocalServer32` says how the system starts the app.
  pub class_key: String,
  /// The key of the app's notification id under HKCU: the name and the icon of its toasts, and the class as their
  /// `CustomActivator`.
  pub app_key: String,
}

/// The names for the app with this identifier (its AppUserModelID), or None for one that has no class of its own.
pub fn of(identifier: &str) -> Option<Registered> {
  let names: serde_json::Value = serde_json::from_str(NAMES).ok()?;
  let text = names["classes"].get(identifier)?.as_str()?;
  let class = class_id(text)?;
  if identifier.is_empty() || !identifier.chars().all(|c| c.is_ascii_alphanumeric() || c == '.' || c == '-') {
    return None;
  }
  Some(Registered {
    class,
    clsid: format!("{{{text}}}"),
    class_key: names["classKey"].as_str()?.replace("<class>", text),
    app_key: names["appKey"].as_str()?.replace("<app>", identifier),
  })
}

/// `XXXXXXXX-XXXX-XXXX-XXXX-XXXXXXXXXXXX` in capitals, as a number.
fn class_id(text: &str) -> Option<u128> {
  let groups: Vec<&str> = text.split('-').collect();
  let shaped = groups.iter().map(|g| g.len()).eq([8, 4, 4, 4, 12]) && text.chars().all(|c| c == '-' || c.is_ascii_digit() || ('A'..='F').contains(&c));
  shaped.then(|| u128::from_str_radix(&groups.concat(), 16).ok()).flatten()
}

#[cfg(test)]
mod tests {
  use super::*;

  #[test]
  fn names_what_the_app_registers_and_the_uninstaller_deletes() {
    // The same words packages/core/test/desktop-packaging.test.ts expects in the uninstaller's hook.
    assert_eq!(
      of("ai.piomio.app"),
      Some(Registered {
        class: 0x6F1D2C5E_8A34_4B0F_9D27_3C1E5A7B9F42,
        clsid: "{6F1D2C5E-8A34-4B0F-9D27-3C1E5A7B9F42}".into(),
        class_key: r"Software\Classes\CLSID\{6F1D2C5E-8A34-4B0F-9D27-3C1E5A7B9F42}".into(),
        app_key: r"Software\Classes\AppUserModelId\ai.piomio.app".into(),
      })
    );
    let test = of("ai.piomio.test").unwrap();
    assert_eq!(test.class, 0x6F1D2C5E_8A34_4B0F_9D27_3C1E5A7B9F43);
    assert_eq!(test.class_key, r"Software\Classes\CLSID\{6F1D2C5E-8A34-4B0F-9D27-3C1E5A7B9F43}");
    assert_eq!(test.app_key, r"Software\Classes\AppUserModelId\ai.piomio.test");
    // Each build its own class; a build nobody named has none, and registers nothing.
    assert_ne!(of("ai.piomio.app").unwrap().class, test.class);
    for other in ["", "ai.piomio.other", "classes", r"ai.piomio.app\x"] {
      assert_eq!(of(other), None, "{other}");
    }
  }

  #[test]
  fn reads_a_class_id_only_in_its_one_shape() {
    assert_eq!(class_id("00000000-0000-0000-0000-00000000000A"), Some(10));
    for odd in ["", "6F1D2C5E8A344B0F9D273C1E5A7B9F42", "{6F1D2C5E-8A34-4B0F-9D27-3C1E5A7B9F42}", "6f1d2c5e-8a34-4b0f-9d27-3c1e5a7b9f42", "6F1D2C5E-8A34-4B0F-9D27-3C1E5A7B9F4", "6F1D2C5E-8A34-4B0F-9D273C1E5A7B9F42-", "+F1D2C5E-8A34-4B0F-9D27-3C1E5A7B9F42"] {
      assert_eq!(class_id(odd), None, "{odd}");
    }
  }
}
