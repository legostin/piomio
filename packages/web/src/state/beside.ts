// The page beside the main one (two chats in one window). Kept on this device: the window comes back as it was.

import { createStore } from "../lib/store";
import { besideAllowed } from "../lib/beside";

const KEY = "ob.beside";

function read(): string | undefined {
  try {
    const path = localStorage.getItem(KEY);
    return path && besideAllowed(path) ? path : undefined;
  } catch {
    return undefined;
  }
}

/** The address of the page shown beside the main one; undefined: one page, as usual. */
export const beside = createStore<string | undefined>(read());

function keep(path: string | undefined): void {
  if (beside.get() === path) return;
  beside.set(path);
  try {
    if (path) localStorage.setItem(KEY, path);
    else localStorage.removeItem(KEY);
  } catch {
    /* private mode: until the page reloads */
  }
}

/** Puts a page beside the main one (or moves the second page there). */
export function openBeside(path: string): void {
  const clean = path.split(/[?#]/)[0];
  if (besideAllowed(clean)) keep(clean);
}

export function closeBeside(): void {
  keep(undefined);
}
