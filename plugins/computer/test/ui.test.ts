import { afterEach, describe, expect, it } from "vitest";
import en from "../.piomio-plugin/locales/en.json" with { type: "json" };
import ru from "../.piomio-plugin/locales/ru.json" with { type: "json" };
import { callLabel } from "../ui/src/call.tsx";
import { keyOf } from "../ui/src/screen.tsx";
import { errorText, lessonFor, lessonLine, setHost, shownIn, statusOf, type TeachView } from "../ui/src/host.ts";

/** A host whose translator shows which string was asked for and with what. */
const asked: string[] = [];
const echo = () =>
  setHost({
    i18n: {
      t: (key: string, params?: Record<string, string | number>) => {
        asked.push(key);
        return params ? `${key} ${JSON.stringify(params)}` : key;
      },
    },
  } as any);
// The other tests read keys as they are.
afterEach(() => setHost({ i18n: { t: (key: string) => key } } as any));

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

describe("a demonstration in the live view", () => {
  const lesson: TeachView = { id: "rec-1", goal: "export the invoice", machine: "local", machineName: "MacBook", app: "com.apple.mail", appName: "Mail", state: "on", steps: 3 };

  it("is one line: what is shown and how far, or that the Mac waits for Start", () => {
    echo();
    asked.length = 0;
    expect(lessonLine(lesson)).toBe('ui.teach.showing {"goal":"export the invoice"} — ui.teach.steps {"count":3}');
    expect(lessonLine({ ...lesson, goal: " " })).toBe('ui.teach.showingApp {"app":"Mail"} — ui.teach.steps {"count":3}');
    expect(lessonLine({ ...lesson, state: "ask" })).toBe('ui.teach.waiting {"machine":"MacBook"}');
    expect(statusOf({ stopped: false, paused: true, control: false, person: true, screen: false, readOnly: false }, "status", true)).toBe("ui.status.teach");
    expect(callLabel("teach", { goal: "export the invoice" })).toBe('ui.call.teach {"goal":"export the invoice"}');
    expect(callLabel("journal", { action: "list" })).toBe("ui.call.journal");
    expect(callLabel("journal", { action: "forget", day: "today" })).toBe("ui.call.journalForget");
    // Every string it asks for is in both catalogs, with Teach's own.
    for (const key of [...asked, "ui.teach.start", "ui.teach.done", "ui.teach.cancel", "ui.menu.more"]) {
      expect(en, key).toHaveProperty([key]);
      expect(ru, key).toHaveProperty([key]);
    }
  });

  it("is the one in the shown session's app, else on its Mac, else any", () => {
    const notes = { ...lesson, id: "rec-2", app: "com.apple.Notes", appName: "Notes" };
    const studio = { ...lesson, id: "rec-3", machine: "mach_1", machineName: "Studio" };
    expect(lessonFor([studio, notes, lesson], { machine: "local", app: "com.apple.Mail" })?.id).toBe("rec-1");
    expect(lessonFor([studio, notes], { machine: "local", app: "com.apple.mail" })?.id).toBe("rec-2");
    expect(lessonFor([studio], { machine: "local", app: "com.apple.mail" })?.id).toBe("rec-3");
    expect(lessonFor([studio])?.id).toBe("rec-3");
    expect(lessonFor(undefined, { machine: "local", app: "com.apple.mail" })).toBeUndefined();
    // Only a lesson in the session's own app makes its agent wait.
    expect(shownIn(lesson, { machine: "local", app: "com.apple.Mail" })).toBe(true);
    expect(shownIn(notes, { machine: "local", app: "com.apple.mail" })).toBe(false);
    expect(shownIn(undefined, { machine: "local", app: "com.apple.mail" })).toBe(false);
  });

  it("says in the person's language why one did not start, and other errors as they come", () => {
    echo();
    asked.length = 0;
    expect(errorText({ id: "s1", text: "Take control first." })).toBe("Take control first.");
    expect(errorText({ id: "s1", text: "Update the Piomio app on MacBook…", code: "teach.old", machine: "MacBook", app: "Mail" })).toBe('ui.error.teach.old {"machine":"MacBook","app":"Mail"}');
    expect(errorText({ id: "s1", text: "x", code: "teach.read-only", machine: "MacBook", app: "Safari" })).toBe('ui.error.teach.closed {"machine":"MacBook","app":"Safari"}');
    expect(errorText({ id: "", text: "x", code: "teach.stale" })).toBe('ui.error.teach.failed {"machine":"","app":""}');
    for (const code of ["busy", "locked", "permission", "closed"]) errorText({ id: "s1", text: "x", code: `teach.${code}` });
    expect(new Set(asked).size).toBe(6);
    for (const key of asked) {
      expect(en, key).toHaveProperty([key]);
      expect(ru, key).toHaveProperty([key]);
    }
  });
});
