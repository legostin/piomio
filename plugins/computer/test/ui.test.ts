import { describe, expect, it } from "vitest";
import { keyOf } from "../ui/src/screen.tsx";
import { statusOf } from "../ui/src/host.ts";

const key = (k: string, mods: Partial<{ metaKey: boolean; ctrlKey: boolean; altKey: boolean; shiftKey: boolean }> = {}) => keyOf({ key: k, metaKey: false, ctrlKey: false, altKey: false, shiftKey: false, ...mods });

describe("the person's keys from the live view", () => {
  it("are text for a plain character, whatever the layout", () => {
    expect(key("a")).toEqual({ text: "a" });
    expect(key("Я", { shiftKey: true })).toEqual({ text: "Я" });
    expect(key("?", { shiftKey: true })).toEqual({ text: "?" });
  });

  it("are a named key or a shortcut otherwise", () => {
    expect(key("Enter")).toEqual({ keys: "enter" });
    expect(key("Tab", { shiftKey: true })).toEqual({ keys: "shift+tab" });
    expect(key("s", { metaKey: true })).toEqual({ keys: "cmd+s" });
    expect(key("S", { metaKey: true, shiftKey: true })).toEqual({ keys: "cmd+shift+s" });
    expect(key("ArrowDown", { altKey: true })).toEqual({ keys: "alt+down" });
    expect(key(" ")).toEqual({ keys: "space" });
    expect(key("F5")).toEqual({ keys: "f5" });
  });

  it("are nothing for a modifier alone", () => {
    expect(key("Shift", { shiftKey: true })).toBeNull();
    expect(key("Meta", { metaKey: true })).toBeNull();
    expect(key("Dead")).toBeNull();
  });
});

describe("where a session stands, in one line", () => {
  const s = { stopped: false, paused: false, control: false, person: false, screen: false, readOnly: false };
  it("puts what holds the agent first", () => {
    expect(statusOf({ ...s, busy: "click" }, "status")).toBe("ui.status.busy");
    expect(statusOf(s, "status")).toBe("ui.status.agent");
    expect(statusOf({ ...s, readOnly: true }, "status")).toBe("ui.status.readOnly");
    expect(statusOf({ ...s, paused: true, control: true }, "status")).toBe("ui.status.paused");
    expect(statusOf({ ...s, stopped: true, paused: true }, "status")).toBe("ui.status.stopped");
    expect(statusOf({ ...s, person: true }, "activity")).toBe("ui.activity.person");
    expect(statusOf(s, "activity")).toBeUndefined();
  });
});
