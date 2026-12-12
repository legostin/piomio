// System notifications of a plain browser tab: when something starts waiting while the page is hidden or its window
// is not in front, and the person allowed notifications, the browser shows one (the agent's name, what is asked); a
// click brings the window forward at the item's chat, and it goes when the item does. The desktop app and the phone
// app have their own (banners, pushes), so this is for neither. The permission is asked only from the Inbox's own
// line, on a click.
//
// The desktop app on macOS shows nothing until the system allows its notifications (no banner, no number on the Dock
// icon), and nothing there says so. The app tells this page what the system says, and the Inbox shows one line: the
// system's own question on a click while it was never asked, the way to its settings once the answer was no.

import { arrivals, interrupts } from "../lib/attention";
import { desktopApp } from "../lib/desktop";
import { mobileMode } from "../lib/mobile";
import { askAndWait, type DesktopNotify, desktopNotifyLink, desktopNotifyOf } from "../lib/notify-permission";
import { createStore } from "../lib/store";
import { agents } from "./app";
import { attention } from "./attention";

/** The page is in a plain browser that can notify. */
export function browserNotifies(): boolean {
  return !mobileMode && !desktopApp() && typeof Notification !== "undefined";
}

/** What the person said about notifications; "unsupported" where there are none to offer. */
export const notifyPermission = createStore<NotificationPermission | "unsupported">(browserNotifies() ? Notification.permission : "unsupported");

/** The Inbox's "Turn on": the browser's own question, on the person's click. */
export async function askToNotify(): Promise<void> {
  if (!browserNotifies()) return;
  try {
    notifyPermission.set(await Notification.requestPermission());
  } catch {
    /* the browser would not ask: the line stays */
  }
}

/** Follow the list from now on. What already waits when this starts is not news. Returns the stop. */
export function watchAttention(navigate: (path: string) => void): () => void {
  if (!browserNotifies()) return () => {};
  let known: Set<string> | undefined;
  const open = new Map<string, Notification>();
  const look = () => {
    const items = attention.get();
    if (!items) return;
    const now = new Set(items.map((i) => i.id));
    for (const [id, n] of open) {
      if (now.has(id)) continue;
      n.close();
      open.delete(id);
    }
    const fresh = arrivals(known, items).filter(interrupts);
    known = now;
    const away = document.visibilityState === "hidden" || !document.hasFocus();
    if (!away || Notification.permission !== "granted") return;
    for (const item of fresh) {
      try {
        // The tag makes a newer one for the same item replace the older.
        const n = new Notification(agents.get()?.find((a) => a.id === item.agentId)?.name ?? item.agentId, { body: item.title, tag: item.id });
        n.onclick = () => {
          window.focus();
          navigate(item.path);
          n.close();
        };
        n.onclose = () => open.get(item.id) === n && open.delete(item.id);
        open.set(item.id, n);
      } catch {
        /* a browser that only notifies from a service worker: nothing to show */
      }
    }
  };
  look();
  const off = attention.subscribe(look);
  return () => {
    off();
    for (const n of open.values()) n.close();
    open.clear();
  };
}

/** Undefined until the app has answered, and where it has nothing to say (another system, an older app, a hub on
 * another computer). */
export const desktopNotify = createStore<DesktopNotify | undefined>(undefined);

function tellDesktop(what?: "ask" | "settings"): void {
  const link = desktopNotifyLink(what);
  if (link) location.href = link;
}

/** The system's question is on the screen: the person clicked "Turn on". macOS goes on saying "denied" until they say
 * yes there, so the Inbox keeps its line away meanwhile. */
export const desktopNotifyAsking = createStore<boolean>(false);

/** "Turn on": the system's own question, on the person's click. */
export function askDesktopToNotify(): void {
  desktopNotifyAsking.set(true);
  askAndWait(tellDesktop, () => desktopNotify.get(), () => desktopNotifyAsking.set(false));
}
/** The system's settings for the app's notifications: a no is changed only there. */
export const openDesktopNotifySettings = () => tellDesktop("settings");

const HIDDEN = "ob.notify.desktop.hidden";

function readHidden(): boolean {
  try {
    return localStorage.getItem(HIDDEN) === "1";
  } catch {
    return false;
  }
}

/** The person put the desktop line away: it stays away. */
export const desktopNotifyHidden = createStore<boolean>(readHidden());

export function hideDesktopNotify(): void {
  desktopNotifyHidden.set(true);
  try {
    localStorage.setItem(HIDDEN, "1");
  } catch {
    /* no storage: away for this visit */
  }
}

/** Follow what the system says while the Inbox is open: asked now and each time the window comes back to the front
 * (the person may have just changed it in the system's settings). Returns the stop. */
export function watchDesktopNotify(w: Pick<Window, "addEventListener" | "removeEventListener"> = window, ask: () => void = tellDesktop): () => void {
  if (!desktopNotifyLink()) return () => {};
  const hear = (e: Event) => {
    const state = desktopNotifyOf((e as CustomEvent).detail);
    if (state) desktopNotify.set(state);
  };
  const again = () => ask();
  w.addEventListener("piomio-desktop", hear);
  w.addEventListener("focus", again);
  ask();
  return () => {
    w.removeEventListener("piomio-desktop", hear);
    w.removeEventListener("focus", again);
  };
}
