import { describe, expect, it } from "vitest";
import { fontSizeStep, shellLabels, terminalShortcut } from "./terminal-keys.ts";

const key = (code: string, mods: Partial<Record<"meta" | "ctrl" | "shift" | "alt", boolean>> = {}) => ({
  code,
  metaKey: !!mods.meta,
  ctrlKey: !!mods.ctrl,
  shiftKey: !!mods.shift,
  altKey: !!mods.alt,
});
const mac = { mac: true, desktop: false };
const macApp = { mac: true, desktop: true };
const pc = { mac: false, desktop: false };
const pcApp = { mac: false, desktop: true };

describe("terminal shortcuts", () => {
  it("on a Mac: ⌘F finds, ⌘K clears, ⌘= ⌘- ⌘0 size the text, by the key's place (any layout)", () => {
    expect(terminalShortcut(key("KeyF", { meta: true }), mac)).toBe("search");
    expect(terminalShortcut(key("KeyK", { meta: true }), mac)).toBe("clear");
    expect(terminalShortcut(key("Equal", { meta: true }), mac)).toBe("bigger");
    expect(terminalShortcut(key("Minus", { meta: true }), mac)).toBe("smaller");
    expect(terminalShortcut(key("Digit0", { meta: true }), mac)).toBe("resetSize");
  });

  it("keys the terminal's programs need stay theirs", () => {
    expect(terminalShortcut(key("KeyF", { ctrl: true }), mac)).toBeUndefined();
    expect(terminalShortcut(key("KeyK", { ctrl: true }), pc)).toBeUndefined();
    expect(terminalShortcut(key("KeyC", { ctrl: true }), pc)).toBeUndefined();
    expect(terminalShortcut(key("KeyF"), mac)).toBeUndefined();
    expect(terminalShortcut(key("KeyF", { meta: true, alt: true }), mac)).toBeUndefined();
  });

  it("elsewhere: Ctrl+Shift for find and clear, Ctrl for the size", () => {
    expect(terminalShortcut(key("KeyF", { ctrl: true, shift: true }), pc)).toBe("search");
    expect(terminalShortcut(key("KeyK", { ctrl: true, shift: true }), pc)).toBe("clear");
    expect(terminalShortcut(key("Equal", { ctrl: true }), pc)).toBe("bigger");
  });

  it("tabs by keys only in the desktop app (a browser keeps ⌘T, ⌘W and ⌘1–9 for its own tabs)", () => {
    expect(terminalShortcut(key("KeyT", { meta: true }), mac)).toBeUndefined();
    expect(terminalShortcut(key("Digit2", { meta: true }), mac)).toBeUndefined();
    expect(terminalShortcut(key("KeyT", { meta: true }), macApp)).toBe("newShell");
    expect(terminalShortcut(key("KeyW", { meta: true }), macApp)).toBe("closeTab");
    expect(terminalShortcut(key("Digit2", { meta: true }), macApp)).toEqual({ tab: 1 });
    expect(terminalShortcut(key("BracketLeft", { meta: true, shift: true }), macApp)).toBe("prevTab");
    expect(terminalShortcut(key("BracketRight", { meta: true, shift: true }), macApp)).toBe("nextTab");
    expect(terminalShortcut(key("KeyT", { ctrl: true, shift: true }), pcApp)).toBe("newShell");
    expect(terminalShortcut(key("PageDown", { ctrl: true }), pcApp)).toBe("nextTab");
  });

  it("a key that comes without its place (on-screen keyboards, automation) is read by its character", () => {
    const bare = (k: string, mods: Parameters<typeof key>[1]) => ({ ...key("", mods), key: k });
    expect(terminalShortcut(bare("=", { meta: true }), mac)).toBe("bigger");
    expect(terminalShortcut(bare("-", { meta: true }), mac)).toBe("smaller");
    expect(terminalShortcut(bare("f", { meta: true }), mac)).toBe("search");
    expect(terminalShortcut(bare("3", { meta: true }), macApp)).toEqual({ tab: 2 });
  });

  it("reads a real event, whose fields are getters on its prototype", () => {
    class Ev {
      get code() {
        return "";
      }
      get key() {
        return "=";
      }
      get metaKey() {
        return true;
      }
      get ctrlKey() {
        return false;
      }
      get shiftKey() {
        return false;
      }
      get altKey() {
        return false;
      }
    }
    expect(terminalShortcut(new Ev(), mac)).toBe("bigger");
  });

  it("text size moves by one point between 10 and 24", () => {
    expect(fontSizeStep(13, "bigger")).toBe(14);
    expect(fontSizeStep(24, "bigger")).toBe(24);
    expect(fontSizeStep(10, "smaller")).toBe(10);
    expect(fontSizeStep(18, "resetSize")).toBe(13);
  });
});

describe("shell tab names", () => {
  it("a run command by its name, a plain shell by the word for it, repeats numbered", () => {
    const labels = shellLabels(
      [
        { id: "a", title: "Fix the header" },
        { id: "b", title: "dev" },
        { id: "c", title: "Fix the header" },
        { id: "d", title: "dev" },
      ],
      ["dev", "test"],
      "shell",
    );
    expect(labels).toEqual({ a: "shell", b: "dev", c: "shell 2", d: "dev 2" });
  });
});
