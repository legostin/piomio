// The chats of the side column as routes, in the order shown: what ⌘1–9 and ⌘↑/↓ walk through. The tiles come first
// (the default agent, the always-on companion, then the pinned in the order they were pinned), so their numbers stay
// the same whoever writes; the rows follow by their latest message (lib/side-list.ts).

import { sideList, type SideLists } from "./side-list";

export type SidebarLists = SideLists;

export function sidebarPaths(l: SidebarLists): string[] {
  const { tiles, rows } = sideList(l);
  return [...tiles, ...rows].map((c) => c.path);
}

/** The route of an address, without its query and fragment ("" reads as "/"). */
function routeOf(path: string): string {
  return path.replace(/[?#].*$/, "") || "/";
}

/**
 * The chat next to the open one (`step` 1: below, -1: above), stopping at the ends. From a page that is not in the
 * list: the first one going down, the last going up.
 */
export function neighbour(paths: string[], current: string, step: 1 | -1): string | undefined {
  if (!paths.length) return undefined;
  const at = paths.indexOf(routeOf(current));
  if (at === -1) return step === 1 ? paths[0] : paths[paths.length - 1];
  return paths[at + step];
}

/**
 * Where a shortcut's key leads: a digit to that chat of the list, an arrow to the neighbour. Undefined when the key is
 * not a shortcut here or nothing is there, and then the key stays the browser's. The digits work only where `numbers`
 * says so (the desktop app: a browser switches its own tabs with them).
 */
export function shortcutTarget(key: string, paths: string[], current: string, numbers: boolean): string | undefined {
  if (/^[1-9]$/.test(key)) return numbers ? paths[Number(key) - 1] : undefined;
  if (key === "ArrowUp" || key === "ArrowDown") return neighbour(paths, current, key === "ArrowDown" ? 1 : -1);
  return undefined;
}
