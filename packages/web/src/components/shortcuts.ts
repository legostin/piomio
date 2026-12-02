// Keys that work anywhere in the app: ⌘1–9 (Ctrl elsewhere) opens that chat of the sidebar's tab, ⌘↑ and ⌘↓ the one
// above and below the open chat. In a field with text ⌘↑/↓ stay the caret's (the start and the end of the text).

import { useEffect } from "react";
import { useLocation } from "wouter";
import { neighbour, sidebarPaths } from "../lib/sidebar-nav";
import { agents, groups, session, team } from "../state/app";
import { feeds } from "../state/feeds";
import { sidebarTab } from "../state/prefs";

export const isMac = typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.platform);

/** The key the shortcuts are held with, as shown: "⌘" on a Mac, "Ctrl" elsewhere. */
export const MOD = isMac ? "⌘" : "Ctrl+";

/** The routes ⌘1–9 open right now. */
export function shortcutPaths(): string[] {
  return sidebarPaths({ tab: sidebarTab.get(), agents: agents.get(), members: team.get(), groups: groups.get(), feeds: feeds.get(), defaultAgent: session.get()?.defaultAgent });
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
      if (e.defaultPrevented || e.altKey || e.shiftKey || e.isComposing) return;
      if (isMac ? !e.metaKey || e.ctrlKey : !e.ctrlKey || e.metaKey) return;
      if (document.querySelector("[role=dialog][aria-modal=true]")) return;
      let to: string | undefined;
      if (/^[1-9]$/.test(e.key)) to = shortcutPaths()[Number(e.key) - 1];
      else if ((e.key === "ArrowUp" || e.key === "ArrowDown") && !writing(e.target)) to = neighbour(shortcutPaths(), loc, e.key === "ArrowDown" ? 1 : -1);
      else return;
      e.preventDefault();
      if (to && to !== loc) navigate(to);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [loc, navigate]);
}
