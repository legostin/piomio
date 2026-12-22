// View preferences of this browser (not hub settings), kept in localStorage.

import { createStore } from "../lib/store";

const DETAILS = "ob.chat.details";

function read(key: string): boolean {
  try {
    return localStorage.getItem(key) === "1";
  } catch {
    return false;
  }
}

/** Detailed mode: the chat also shows tool calls and results, notes for the model and which brain answered. */
export const showDetails = createStore<boolean>(read(DETAILS));

export function setShowDetails(on: boolean): void {
  showDetails.set(on);
  try {
    localStorage.setItem(DETAILS, on ? "1" : "0");
  } catch {
    /* private mode: the choice lasts until reload */
  }
}

const FOLDED = "ob.sidebar.folded";

function readFolded(): string[] {
  try {
    const v: unknown = JSON.parse(localStorage.getItem(FOLDED) ?? "[]");
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : [];
  } catch {
    return [];
  }
}

/**
 * What is folded in the side column: "chats" and "projects" for those sections, a project's id for its folder. Open
 * is the rule, so only what the person folded is kept.
 */
export const sidebarFolded = createStore<string[]>(readFolded());

export function setSidebarFolded(id: string, folded: boolean): void {
  sidebarFolded.set((list) => (folded ? (list.includes(id) ? list : [...list, id]) : list.filter((x) => x !== id)));
  try {
    localStorage.setItem(FOLDED, JSON.stringify(sidebarFolded.get()));
  } catch {
    /* private mode: the choice lasts until reload */
  }
}

const MACHINES = "ob.sidebar.machines";

/** The side column's computers are open (each with who works there); closed, their names on the bottom row. */
export const machinesOpen = createStore<boolean>(read(MACHINES));

export function setMachinesOpen(on: boolean): void {
  machinesOpen.set(on);
  try {
    localStorage.setItem(MACHINES, on ? "1" : "0");
  } catch {
    /* private mode: the choice lasts until reload */
  }
}

const FAVORITES = "ob.sidebar.favorites";

/** The favorites past the first row are unfolded ("N more" was pressed). */
export const favoritesOpen = createStore<boolean>(read(FAVORITES));

export function setFavoritesOpen(on: boolean): void {
  favoritesOpen.set(on);
  try {
    localStorage.setItem(FAVORITES, on ? "1" : "0");
  } catch {
    /* private mode: the choice lasts until reload */
  }
}
