import { afterEach, describe, expect, it } from "vitest";
import en from "../.piomio-plugin/locales/en.json" with { type: "json" };
import ru from "../.piomio-plugin/locales/ru.json" with { type: "json" };
import { callLabel } from "../ui/src/call.tsx";
import { keyOf } from "../ui/src/screen.tsx";
import { renderTemplate } from "@piomio/shared";
import { askFor, askLine, errorText, KINDS, lessonFor, lessonLine, setHost, shownIn, statusOf, toLiveActivity, type AskView, type TeachView } from "../ui/src/host.ts";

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

describe("an agent's request for the person's hands, in the live view", () => {
  const ask: AskView = { id: "ask-1", what: "enter the code from the SMS", machine: "local", machineName: "MacBook", app: "com.apple.mail", appName: "Mail", agentId: "clerk", agentName: "Clerk", session: "s1", steps: 0 };
  const s = { stopped: false, paused: false, control: false, person: false, screen: false, readOnly: false };

  it("is one line: who asks, what, and where", () => {
    echo();
    asked.length = 0;
    expect(askLine(ask)).toBe('ui.ask.line {"agent":"Clerk","what":"enter the code from the SMS"} — ui.ask.whereApp {"app":"Mail","machine":"MacBook"}');
    expect(askLine({ ...ask, app: undefined, appName: undefined })).toBe('ui.ask.line {"agent":"Clerk","what":"enter the code from the SMS"} — ui.ask.where {"machine":"MacBook"}');
    // The session that asked says it waits, unless something else holds it first.
    expect(statusOf({ ...s, asking: true, busy: "click" }, "status")).toBe("ui.status.ask");
    expect(statusOf({ ...s, asking: true, control: true }, "status")).toBe("ui.status.user");
    expect(statusOf({ ...s, asking: true }, "activity")).toBeUndefined();
    // The window's title bar, with or without an agent at work in an app.
    expect(toLiveActivity({ running: false, attention: true, ask: { agent: "Clerk", machine: "MacBook" } })).toEqual({ active: false, attention: true, userControl: false, agentId: undefined, status: 'ui.activity.ask {"agent":"Clerk","machine":"MacBook"}' });
    expect(toLiveActivity({ running: true, busy: "click", app: "Mail", machine: "MacBook", attention: false }).status).toBe("Mail — MacBook");
    // A request is worth the person's eye, and is not the whole screen in an agent's hands.
    expect(toLiveActivity({ running: true, app: "Mail", machine: "MacBook", attention: true, ask: { agent: "Clerk", machine: "MacBook" } }).status).toBe('ui.activity.ask {"agent":"Clerk","machine":"MacBook"}');
    expect(toLiveActivity({ running: true, app: "Mail", machine: "MacBook", attention: true, screen: true }).status).toBe("ui.activity.screen");
    expect(callLabel("ask_person", { what: "enter the code from the SMS" })).toBe('ui.call.ask {"what":"enter the code from the SMS"}');
    expect(callLabel("ask_person", { answered: "done" })).toBe("ui.call.askAnswered");
    for (const key of [...asked, "ui.ask.done", "ui.ask.cannot", "ui.ask.failed"]) {
      expect(en, key).toHaveProperty([key]);
      expect(ru, key).toHaveProperty([key]);
    }
  });

  it("is the shown session's own, else one on its Mac, else any", () => {
    const other = { ...ask, id: "ask-2", session: "s9" };
    const studio = { ...ask, id: "ask-3", machine: "mach_1", machineName: "Studio", session: undefined };
    expect(askFor([studio, other, ask], { id: "s1", machine: "local" })?.id).toBe("ask-1");
    expect(askFor([studio, other], { id: "s1", machine: "local" })?.id).toBe("ask-2");
    expect(askFor([studio], { id: "s1", machine: "local" })?.id).toBe("ask-3");
    expect(askFor([studio])?.id).toBe("ask-3");
    expect(askFor(undefined, { id: "s1", machine: "local" })).toBeUndefined();
  });
});

describe("signing in and sending, as the chat and the live view say them", () => {
  it("never show the value or the item, only what kind of thing was typed", () => {
    echo();
    asked.length = 0;
    expect(callLabel("fill_secret", { vaultRef: "vault://login-mail", ref: "e5" })).toBe("ui.call.fillPassword");
    expect(callLabel("fill_secret", { vaultRef: "vault://login-mail", field: "username" })).toBe("ui.call.fillUsername");
    expect(callLabel("fill_secret", { vaultRef: "vault://login-mail", field: "totp" })).toBe("ui.call.fillCode");
    expect(callLabel("send", { text: "ls -la", app: "Terminal" })).toBe('ui.call.send {"text":"ls -la"}');
    expect(callLabel("access", { machine: "local", open: "terminals", on: true })).toBe('ui.call.access {"kind":"ui.limits.terminals"}');
    expect(callLabel("access", { machine: "local", open: "browsers", on: false })).toBe('ui.call.accessOff {"kind":"ui.limits.browsers"}');
    expect(callLabel("access", { machine: "local", open: "passwords", on: true })).toBe('ui.call.access {"kind":"passwords"}');
    expect(statusOf({ stopped: false, paused: false, control: false, person: false, screen: false, readOnly: false, busy: "fill_secret" }, "status")).toBe('ui.status.busy {"tool":"ui.tool.fill_secret"}');
    expect(statusOf({ stopped: false, paused: false, control: false, person: false, screen: false, readOnly: false, busy: "send" }, "status")).toBe('ui.status.busy {"tool":"ui.tool.send"}');
    expect(errorText({ id: "s1", text: "x", code: "teach.kind", machine: "MacBook", app: "Terminal" })).toBe('ui.error.teach.kind {"machine":"MacBook","app":"Terminal"}');
    for (const key of asked) {
      expect(en, key).toHaveProperty([key]);
      expect(ru, key).toHaveProperty([key]);
    }
  });
});

describe("the switches in settings", () => {
  it("have a name and a line for each kind and words for every state, in both catalogs", () => {
    const keys = [
      ...KINDS.flatMap((k) => [`ui.limits.${k}`, `ui.limits.${k}.hint`]),
      ...["offline", "old", "error"].map((s) => `ui.limits.state.${s}`),
      ...["title", "intro", "none", "never", "loadFailed", "failed", "switch"].map((k) => `ui.limits.${k}`),
    ];
    for (const key of keys) {
      expect(en, key).toHaveProperty([key]);
      expect(ru, key).toHaveProperty([key]);
    }
  });
});

describe("the cards for a switch and for Return", () => {
  it("fit the card whole, as the hub fills them from the call's own input", () => {
    for (const catalog of [en, ru] as Array<Record<string, string>>) {
      // The hub shows a card's first 300 characters, and a value's first 200.
      // A sentence per kind and per on / off: the hub picks it by the call's `open` and `on`.
      for (const kind of ["browsers", "editors", "settings", "terminals", "assistants"]) {
        for (const on of [true, false]) {
          const access = renderTemplate(catalog[`approval.access.${kind}.${on}`], { machine: "MacBook Pro (studio)", open: kind, on });
          expect(access.length, `${kind} ${on}`).toBeLessThanOrEqual(300);
          expect(access).toContain("MacBook Pro (studio)");
          expect(access).not.toMatch(/[{}]/);
        }
      }
      // The line Return sends comes first, so that a long description never pushes it off the card.
      const line = "x".repeat(200);
      const send = renderTemplate(catalog["approval.send"], { text: line, app: "Terminal", description: "y".repeat(500) }).slice(0, 300);
      expect(send).toContain(line);
      expect(send).toContain("Terminal");
    }
  });
});
