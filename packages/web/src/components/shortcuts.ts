// Keys that work anywhere in the app: ⌘1–9 (Ctrl elsewhere) opens that chat of the side column, ⌘↑ and ⌘↓ the one
// above and below the open chat. The digits are the desktop app's only (a browser switches its tabs with them); in a
// field with text ⌘↑/↓ stay the caret's (the start and the end of the text). A key that leads nowhere is not taken.
// ⌘⇧U (Ctrl+Shift+U) opens the chat of what has waited for the person longest, then the next one: no browser on
// macOS or Windows keeps that combination from the page, and with ⌘ or Ctrl held it types nothing, so it works from a
// field too.

import { useEffect } from "react";
import { useLocation } from "wouter";
import { desktopApp, soloWindow } from "../lib/desktop";
import { BESIDE_MIN, besideToggle } from "../lib/beside";
import { beside, closeBeside, openBeside } from "../state/beside";
import { shortcutTarget, sidebarPaths } from "../lib/sidebar-nav";
import { agents, groups, session, team } from "../state/app";
import { favorites } from "../state/favorites";
import { feeds } from "../state/feeds";
import { nextWaitingPath } from "../lib/attention";
import { attention } from "../state/attention";

export const isMac = typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.platform);

/** The key the shortcuts are held with, as shown: "⌘" on a Mac, "Ctrl" elsewhere. */
export const MOD = isMac ? "⌘" : "Ctrl+";

/** The keys of "next waiting", as shown. */
export const NEXT_WAITING_KEYS = isMac ? "⌘⇧U" : "Ctrl+Shift+U";

/** Where "next waiting" leads from `loc`, if anything waits elsewhere. */
export function nextWaiting(loc: string): string | undefined {
  return nextWaitingPath(attention.get() ?? [], loc, session.get()?.defaultAgent);
}

/** The routes ⌘1–9 open right now. */
export function shortcutPaths(): string[] {
  return sidebarPaths({ agents: agents.get(), members: team.get(), groups: groups.get(), feeds: feeds.get(), defaultAgent: session.get()?.defaultAgent, favorites: favorites.get() });
}

function writing(target: EventTarget | null): boolean {
  const el = target as HTMLElement | null;
  if (!el) return false;
  if (el instanceof HTMLTextAreaElement || el instanceof HTMLInputElement) return el.value.length > 0;
  return el.isContentEditable === true;
}

export function useShortcuts(): void {
  const [loc, navigate] = useLocation();
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.isComposing) return;
      // With Alt the arrows switch chats even while a message is being written (alone they move through its text).
      const arrow = e.key === "ArrowUp" || e.key === "ArrowDown";
      if (e.altKey && (!arrow || e.shiftKey)) return;
      if (isMac ? !e.metaKey || e.ctrlKey : !e.ctrlKey || e.metaKey) return;
      if (document.querySelector("[role=dialog][aria-modal=true]")) return;
      if (e.shiftKey) {
        // By the key's place too: with another keyboard layout the letter is not "u".
        if (e.code !== "KeyU" && e.key.toLowerCase() !== "u") return;
        const waits = nextWaiting(loc);
        if (!waits) return;
        e.preventDefault();
        navigate(waits);
        return;
      }
      // Two pages in this window: the key puts the page on screen beside the main one, or closes the second page.
      if (e.key === "\\" || e.code === "Backslash") {
        if (e.altKey || soloWindow() || !window.matchMedia?.(BESIDE_MIN).matches) return;
        const split = besideToggle(loc, beside.get());
        if (!split) return;
        e.preventDefault();
        if ("close" in split) closeBeside();
        else openBeside(split.open);
        return;
      }
      if (e.key.startsWith("Arrow") && !e.altKey && writing(e.target)) return;
      const to = shortcutTarget(e.key, shortcutPaths(), loc, !!desktopApp());
      if (!to) return;
      e.preventDefault();
      if (to !== loc) navigate(to);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [loc, navigate]);
}
