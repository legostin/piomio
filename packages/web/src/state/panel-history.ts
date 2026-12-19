// The settings panel in the browser's history. Opening a section or one of its items is a step of its own, so Back
// (the browser's, the desktop app's Go → Back and ⌘[, a mouse's back button, a swipe) first steps out of the panel or
// closes it, and only then leaves the page beneath it. Without this the panel changed nothing in the history: Back
// skipped over it and switched the chat under the open panel to the page before, usually the default agent's dialog.
//
// Every history entry carries the panel as it was there (`piomioPanel`); an entry the panel pushed also carries the
// panel it came from (`piomioPanelPrev`), so the panel's own Back and Close go back through the history when the
// entry before is where they lead, and the browser's Forward still works after them.

import type { Store } from "../lib/store";

export interface PanelLike {
  open: boolean;
  section: string;
  item?: string;
  tab?: string;
}

/** As much of the page as the sync needs (a fake one in tests). */
export interface PanelHistoryEnv {
  history: Pick<History, "state" | "pushState" | "replaceState" | "back">;
  location: { href: string };
  addEventListener(type: string, listener: () => void): void;
}

export interface PanelHistory<T extends PanelLike> {
  /** Moves the panel somewhere new: one step Back undoes. */
  forward(next: T): void;
  /** Leads the panel back (its Back, its Close): through the history when the entry before is that place. */
  backTo(target: T): void;
}

const KEY = "piomioPanel";
const PREV = "piomioPanelPrev";

/** Whether two panels show the same place (a tab inside an item is not a place of its own). */
export function samePanel(a: PanelLike, b: PanelLike): boolean {
  if (a.open !== b.open) return false;
  return !a.open || (a.section === b.section && (a.item ?? "") === (b.item ?? ""));
}

function isPanel(v: unknown): v is PanelLike {
  return !!v && typeof v === "object" && typeof (v as PanelLike).open === "boolean" && typeof (v as PanelLike).section === "string";
}

/**
 * Keeps `store` and the history in step from now on: the current entry always holds the panel, a page change made
 * with the panel open carries it along, and moving through the history puts back the panel of the entry reached
 * (closed where an entry has none: the panel was not open there). `closed` closes a panel, keeping what it showed.
 */
export function syncPanelHistory<T extends PanelLike>(store: Store<T>, env: PanelHistoryEnv, closed: (p: T) => T): PanelHistory<T> {
  const { history, location } = env;
  const entry = (): Record<string, unknown> => {
    const s: unknown = history.state;
    return s && typeof s === "object" ? (s as Record<string, unknown>) : {};
  };
  const stamp = () => {
    const e = entry();
    const p = store.get();
    if (JSON.stringify(e[KEY]) === JSON.stringify(p)) return;
    history.replaceState({ ...e, [KEY]: p }, "", location.href);
  };

  // A reload keeps the entry's panel: the panel comes back as it was.
  const kept = entry()[KEY];
  if (isPanel(kept)) store.set(kept as T);
  stamp();
  store.subscribe(stamp);
  // A page change (the router's push or replace) gets an entry without the panel: it carries the panel shown now.
  const onChange = () => {
    if (!(KEY in entry())) stamp();
  };
  env.addEventListener("pushState", onChange);
  env.addEventListener("replaceState", onChange);
  env.addEventListener("popstate", () => {
    const p = entry()[KEY];
    store.set(isPanel(p) ? (p as T) : closed(store.get()));
  });

  return {
    forward(next) {
      const now = store.get();
      if (!samePanel(now, next)) history.pushState({ ...entry(), [KEY]: next, [PREV]: now }, "", location.href);
      store.set(next);
    },
    backTo(target) {
      const prev = entry()[PREV];
      if (isPanel(prev) && samePanel(prev, target)) history.back();
      else store.set(target);
    },
  };
}
