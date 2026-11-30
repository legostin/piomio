//! Keys as the system numbers them, and which menu item a shortcut stands for. An agent's "cmd+enter" may be Mail's
//! "Send": the caller needs to know before the key is pressed.

use crate::pio::control::{Combo, KeyName, Mod, Named};

pub const SHIFT: u64 = 0x0002_0000;
pub const CONTROL: u64 = 0x0004_0000;
pub const OPTION: u64 = 0x0008_0000;
pub const COMMAND: u64 = 0x0010_0000;

/// The event flags of a shortcut's modifiers.
pub fn flags(mods: &[Mod]) -> u64 {
  mods.iter().fold(0, |f, m| {
    f | match m {
      Mod::Cmd | Mod::Win => COMMAND,
      Mod::Ctrl => CONTROL,
      Mod::Alt => OPTION,
      Mod::Shift => SHIFT,
    }
  })
}

/// A key's virtual key code on the US layout (what shortcuts are matched by), or none for a character it has no key for.
pub fn code(key: KeyName) -> Option<u16> {
  Some(match key {
    KeyName::Named(n) => match n {
      Named::Enter => 36,
      Named::Escape => 53,
      Named::Tab => 48,
      Named::Space => 49,
      Named::Backspace => 51,
      Named::Delete => 117,
      Named::Up => 126,
      Named::Down => 125,
      Named::Left => 123,
      Named::Right => 124,
      Named::Home => 115,
      Named::End => 119,
      Named::PageUp => 116,
      Named::PageDown => 121,
    },
    KeyName::F(n) => match n {
      1 => 122,
      2 => 120,
      3 => 99,
      4 => 118,
      5 => 96,
      6 => 97,
      7 => 98,
      8 => 100,
      9 => 101,
      10 => 109,
      11 => 103,
      12 => 111,
      _ => return None,
    },
    KeyName::Char(c) => match c.to_ascii_lowercase() {
      'a' => 0,
      's' => 1,
      'd' => 2,
      'f' => 3,
      'h' => 4,
      'g' => 5,
      'z' => 6,
      'x' => 7,
      'c' => 8,
      'v' => 9,
      'b' => 11,
      'q' => 12,
      'w' => 13,
      'e' => 14,
      'r' => 15,
      'y' => 16,
      't' => 17,
      '1' => 18,
      '2' => 19,
      '3' => 20,
      '4' => 21,
      '6' => 22,
      '5' => 23,
      '=' | '+' => 24,
      '9' => 25,
      '7' => 26,
      '-' => 27,
      '8' => 28,
      '0' => 29,
      ']' => 30,
      'o' => 31,
      'u' => 32,
      '[' => 33,
      'i' => 34,
      'p' => 35,
      'l' => 37,
      'j' => 38,
      '\'' => 39,
      'k' => 40,
      ';' => 41,
      '\\' => 42,
      ',' => 43,
      '/' => 44,
      'n' => 45,
      'm' => 46,
      '.' => 47,
      '`' => 50,
      _ => return None,
    },
  })
}

/// The US layout's characters by their key codes: what `code` reads backwards.
const CHARS: &[(u16, char)] = &[
  (0, 'a'), (1, 's'), (2, 'd'), (3, 'f'), (4, 'h'), (5, 'g'), (6, 'z'), (7, 'x'), (8, 'c'), (9, 'v'), (11, 'b'), (12, 'q'), (13, 'w'), (14, 'e'), (15, 'r'),
  (16, 'y'), (17, 't'), (18, '1'), (19, '2'), (20, '3'), (21, '4'), (22, '6'), (23, '5'), (24, '='), (25, '9'), (26, '7'), (27, '-'), (28, '8'), (29, '0'),
  (30, ']'), (31, 'o'), (32, 'u'), (33, '['), (34, 'i'), (35, 'p'), (37, 'l'), (38, 'j'), (39, '\''), (40, 'k'), (41, ';'), (42, '\\'), (43, ','), (44, '/'),
  (45, 'n'), (46, 'm'), (47, '.'), (50, '`'),
];

/// What a key code is called, as `parse_keys` reads it ("enter", "f5", "t"): the person's key in the words an agent
/// would press it with. None for a key this table has no name for.
pub fn name(code: u16) -> Option<String> {
  let named = match code {
    36 | 76 => "enter",
    53 => "esc",
    48 => "tab",
    49 => "space",
    51 => "backspace",
    117 => "delete",
    126 => "up",
    125 => "down",
    123 => "left",
    124 => "right",
    115 => "home",
    119 => "end",
    116 => "pageup",
    121 => "pagedown",
    122 => "f1",
    120 => "f2",
    99 => "f3",
    118 => "f4",
    96 => "f5",
    97 => "f6",
    98 => "f7",
    100 => "f8",
    101 => "f9",
    109 => "f10",
    103 => "f11",
    111 => "f12",
    _ => return CHARS.iter().find(|(c, _)| *c == code).map(|(_, ch)| ch.to_string()),
  };
  Some(named.to_string())
}

/// A key that is never text: it moves, confirms, leaves or deletes.
pub fn named(code: u16) -> bool {
  code != 49 && !CHARS.iter().any(|(c, _)| *c == code) && name(code).is_some()
}

/// A key with the modifiers held, as `parse_keys` reads it: "cmd+shift+t".
pub fn spell(code: u16, flags: u64) -> Option<String> {
  let key = name(code)?;
  let mods = [(COMMAND, "cmd"), (CONTROL, "ctrl"), (OPTION, "alt"), (SHIFT, "shift")];
  let mut out: Vec<&str> = mods.iter().filter(|(f, _)| flags & f != 0).map(|(_, m)| *m).collect();
  out.push(&key);
  Some(out.join("+"))
}

/// Return or Enter, with or without modifiers: the key that says "do it".
pub fn is_return(c: &Combo) -> bool {
  c.key == KeyName::Named(Named::Enter)
}

/// A menu item's shortcut, as Accessibility gives it.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct MenuKey {
  /// The item's titles from the menu bar down: ["Message", "Send"].
  pub path: Vec<String>,
  /// AXMenuItemCmdChar: the key's character ("S", "\r").
  pub ch: Option<String>,
  /// AXMenuItemCmdVirtualKey, for keys with no character.
  pub vk: Option<u16>,
  /// AXMenuItemCmdModifiers: 1 Shift, 2 Option, 4 Control, 8 "no Command".
  pub mods: u32,
}

fn ax_mods(mods: &[Mod]) -> u32 {
  let f = flags(mods);
  (if f & SHIFT != 0 { 1 } else { 0 }) | (if f & OPTION != 0 { 2 } else { 0 }) | (if f & CONTROL != 0 { 4 } else { 0 }) | (if f & COMMAND != 0 { 0 } else { 8 })
}

/// Does pressing `combo` choose this menu item?
pub fn stands_for(item: &MenuKey, combo: &Combo) -> bool {
  if item.mods & 0xF != ax_mods(&combo.mods) {
    return false;
  }
  let vk = code(combo.key);
  if let (Some(a), Some(b)) = (item.vk, vk) {
    if a == b || (a == 76 && b == 36) {
      return true;
    }
  }
  let Some(ch) = item.ch.as_deref().filter(|c| !c.is_empty()) else { return false };
  match combo.key {
    KeyName::Char(c) => ch.to_lowercase() == c.to_lowercase().to_string(),
    KeyName::Named(Named::Enter) => ch == "\r" || ch == "\n" || ch == "\u{3}",
    KeyName::Named(Named::Backspace) => ch == "\u{8}" || ch == "\u{7f}",
    KeyName::Named(Named::Tab) => ch == "\t",
    KeyName::Named(Named::Space) => ch == " ",
    KeyName::Named(Named::Escape) => ch == "\u{1b}",
    _ => false,
  }
}

/// The menu item a shortcut stands for, as "Message > Send".
pub fn menu_item(items: &[MenuKey], combo: &Combo) -> Option<String> {
  items.iter().find(|i| stands_for(i, combo)).map(|i| i.path.join(" > "))
}

#[cfg(test)]
mod tests {
  use super::*;
  use crate::pio::control::parse_keys;

  fn item(path: &[&str], ch: Option<&str>, vk: Option<u16>, mods: u32) -> MenuKey {
    MenuKey { path: path.iter().map(|s| s.to_string()).collect(), ch: ch.map(str::to_string), vk, mods }
  }

  fn menus() -> Vec<MenuKey> {
    vec![
      item(&["File", "Save…"], Some("S"), None, 0),
      item(&["File", "Save As…"], Some("S"), None, 1),
      item(&["Message", "Send"], Some("D"), None, 1),
      item(&["Message", "Send Again"], Some("\r"), None, 0),
      item(&["File", "Move to Trash"], None, Some(51), 0),
      item(&["View", "Show Sidebar"], Some("S"), None, 4 | 0),
      item(&["Edit", "Start Dictation"], None, None, 0),
    ]
  }

  fn of(keys: &str) -> Option<String> {
    menu_item(&menus(), &parse_keys(keys).unwrap())
  }

  #[test]
  fn finds_the_menu_item_a_shortcut_stands_for() {
    assert_eq!(of("cmd+s").as_deref(), Some("File > Save…"));
    assert_eq!(of("cmd+shift+s").as_deref(), Some("File > Save As…"));
    assert_eq!(of("cmd+shift+d").as_deref(), Some("Message > Send"));
    assert_eq!(of("cmd+enter").as_deref(), Some("Message > Send Again"));
    assert_eq!(of("cmd+backspace").as_deref(), Some("File > Move to Trash"));
    assert_eq!(of("cmd+ctrl+s").as_deref(), Some("View > Show Sidebar"));
  }

  #[test]
  fn finds_none_for_a_key_no_item_has() {
    assert_eq!(of("cmd+k"), None);
    // Without Command it is a letter, not the shortcut.
    assert_eq!(of("s"), None);
    assert_eq!(of("enter"), None);
    assert_eq!(of("cmd+alt+s"), None);
  }

  #[test]
  fn knows_the_keys_codes_and_flags() {
    assert_eq!(code(parse_keys("enter").unwrap().key), Some(36));
    assert_eq!(code(parse_keys("cmd+a").unwrap().key), Some(0));
    assert_eq!(code(parse_keys("f5").unwrap().key), Some(96));
    assert_eq!(code(KeyName::Char('я')), None);
    assert_eq!(flags(&parse_keys("cmd+shift+t").unwrap().mods), COMMAND | SHIFT);
    assert!(is_return(&parse_keys("cmd+enter").unwrap()));
    assert!(!is_return(&parse_keys("tab").unwrap()));
  }

  #[test]
  fn spells_a_pressed_key_as_it_would_be_asked_for() {
    // What the person pressed reads back as the same key.
    for keys in ["cmd+s", "cmd+shift+t", "enter", "esc", "tab", "f5", "cmd+alt+left", "ctrl+a", "cmd+ctrl+s", "alt+shift+backspace", "cmd+,", "cmd+="] {
      let c = parse_keys(keys).unwrap();
      assert_eq!(spell(code(c.key).unwrap(), flags(&c.mods)).as_deref(), Some(keys));
    }
    // The keypad's Enter is Enter; other flags (caps lock, the keypad's) do not count.
    assert_eq!(spell(76, 0x0001_0000 | 0x0020_0000).as_deref(), Some("enter"));
    assert_eq!(spell(200, COMMAND), None);
    assert!(named(36) && named(51) && named(123) && named(96));
    assert!(!named(0) && !named(49) && !named(200));
  }
}
