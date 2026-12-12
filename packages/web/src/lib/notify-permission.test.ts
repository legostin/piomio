import { describe, expect, it } from "vitest";
import { desktopNotifyLink, desktopNotifyOf, notifyLine } from "./notify-permission";

const app = (over: object = {}) => ({ scheme: "piomio", test: false, overlayTitleBar: true, pio: false, notifications: true, ...over });

describe("the Inbox's line about notifications", () => {
  it("reads what the desktop app says about the system", () => {
    expect(desktopNotifyOf({ type: "notifications", state: "denied" })).toBe("denied");
    expect(desktopNotifyOf({ type: "notifications", state: "unasked" })).toBe("unasked");
    expect(desktopNotifyOf({ type: "notifications", state: "allowed" })).toBe("allowed");
    // The app's other events, and words this page does not know, say nothing.
    for (const odd of [{ type: "download", ok: true }, { type: "notifications", state: "maybe" }, { type: "notifications" }, null, undefined, "denied"]) {
      expect(desktopNotifyOf(odd)).toBeUndefined();
    }
  });

  it("asks only an app that can answer", () => {
    expect(desktopNotifyLink(undefined, app())).toBe("piomio://notifications");
    expect(desktopNotifyLink("ask", app())).toBe("piomio://notifications?do=ask");
    expect(desktopNotifyLink("settings", app({ scheme: "piomio-test" }))).toBe("piomio-test://notifications?do=settings");
    // An older app, Windows and Linux, a window on another computer's hub, a plain browser.
    expect(desktopNotifyLink("ask", app({ notifications: undefined }))).toBeUndefined();
    expect(desktopNotifyLink("ask", undefined)).toBeUndefined();
  });

  it("shows one line, and only while there is something to change", () => {
    // A plain browser that was never asked.
    expect(notifyLine("default", undefined, false)).toBe("browser");
    expect(notifyLine("granted", undefined, false)).toBeUndefined();
    expect(notifyLine("denied", undefined, false)).toBeUndefined();
    // The desktop app: the system never asked, or the answer was no.
    expect(notifyLine("unsupported", "unasked", false)).toBe("desktop-ask");
    expect(notifyLine("unsupported", "denied", false)).toBe("desktop-off");
    expect(notifyLine("unsupported", "allowed", false)).toBeUndefined();
    expect(notifyLine("unsupported", undefined, false)).toBeUndefined();
    // Put away, it stays away.
    expect(notifyLine("unsupported", "denied", true)).toBeUndefined();
    expect(notifyLine("unsupported", "unasked", true)).toBeUndefined();
  });
});
