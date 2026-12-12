// What the Inbox's line about notifications is made of (state/attention-notify.ts keeps the state and does the asking).

import { type DesktopApp, desktopApp } from "./desktop";

/** What the system says about the desktop app's notifications. */
export type DesktopNotify = "allowed" | "denied" | "unasked";

/** The app's answer (a `piomio-desktop` event's detail) as what the system says, or undefined for any other event. */
export function desktopNotifyOf(detail: unknown): DesktopNotify | undefined {
  const d = detail as { type?: unknown; state?: unknown } | null;
  return d?.type === "notifications" && (d.state === "allowed" || d.state === "denied" || d.state === "unasked") ? d.state : undefined;
}

/** The app's link for what the page wants: what the system says now, its question ("ask"), its settings. Undefined
 * where the app has nothing to say. */
export function desktopNotifyLink(what?: "ask" | "settings", app: DesktopApp | undefined = desktopApp()): string | undefined {
  return app?.notifications ? `${app.scheme}://notifications${what ? `?do=${what}` : ""}` : undefined;
}

/** The one line about notifications the Inbox shows, if any: a plain browser that was never asked; the desktop app
 * while the system never asked ("desktop-ask") or said no ("desktop-off"), unless the person put that line away. */
export function notifyLine(browser: NotificationPermission | "unsupported", desktop: DesktopNotify | undefined, hidden: boolean): "browser" | "desktop-ask" | "desktop-off" | undefined {
  if (browser === "default") return "browser";
  if (hidden) return undefined;
  return desktop === "unasked" ? "desktop-ask" : desktop === "denied" ? "desktop-off" : undefined;
}

const ASK_LOOK_MS = 2000;
const ASK_LOOKS = 30;

/** Bring up the system's question (`tell("ask")`) and wait it out: the app is asked again every couple of seconds
 * while the question may still be up. A yes ends the wait; after a minute it ends by itself, and the line says what
 * the system says by then. */
export function askAndWait(
  tell: (what?: "ask") => void,
  state: () => DesktopNotify | undefined,
  done: () => void,
  later: (fn: () => void, ms: number) => unknown = setTimeout,
): void {
  tell("ask");
  let left = ASK_LOOKS;
  const look = () => {
    if (state() === "allowed" || left-- <= 0) return done();
    tell();
    later(look, ASK_LOOK_MS);
  };
  later(look, ASK_LOOK_MS);
}
