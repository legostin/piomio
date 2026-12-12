// The keys of the app on one sheet: "?" opens it (outside a field), and so do the palette and the desktop app's Help
// menu (window.piomioShowShortcuts). Only keys that work where the person is: ⌘1–9 are the desktop app's.

import { useEffect } from "react";
import { createStore, useStore } from "../lib/store";
import { desktopApp } from "../lib/desktop";
import { openPanel } from "../state/panel";
import { isMac, MOD, NEXT_WAITING_KEYS } from "./shortcuts";
import { Modal } from "./ui";
import { t } from "../i18n";

const shown = createStore(false);

export function showShortcuts(): void {
  shown.set(true);
}

function typing(target: EventTarget | null): boolean {
  const el = target as HTMLElement | null;
  return !!el && (el instanceof HTMLTextAreaElement || el instanceof HTMLInputElement || el instanceof HTMLSelectElement || el.isContentEditable === true);
}

export function ShortcutsSheet() {
  const open = useStore(shown);
  useEffect(() => {
    // The desktop app's menu: Settings… and Keyboard Shortcuts call these.
    const w = window as unknown as { piomioShowShortcuts?: () => void; piomioOpenSettings?: () => void };
    w.piomioShowShortcuts = showShortcuts;
    w.piomioOpenSettings = () => openPanel("home");
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "?" || e.metaKey || e.ctrlKey || e.altKey || e.defaultPrevented || typing(e.target)) return;
      if (document.querySelector("[role=dialog][aria-modal=true]")) return;
      e.preventDefault();
      shown.set(true);
    };
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("keydown", onKey);
      delete w.piomioShowShortcuts;
      delete w.piomioOpenSettings;
    };
  }, []);
  const shift = isMac ? "⇧" : "Shift+";
  const rows: Array<[string, string]> = [
    [`${MOD}K`, t("shortcuts.palette")],
    [NEXT_WAITING_KEYS, t("shortcuts.nextWaiting")],
    [`${MOD}↑  ${MOD}↓`, t("shortcuts.prevNext")],
    [isMac ? "⌥⌘↑  ⌥⌘↓" : "Ctrl+Alt+↑  Ctrl+Alt+↓", t("shortcuts.prevNextWriting")],
    [`${MOD}\\`, t("shortcuts.beside")],
    ...(desktopApp() ? ([[`${MOD}1–9`, t("shortcuts.digits")], [`${MOD}F`, t("palette.findInChat")]] as Array<[string, string]>) : []),
    // The desktop app's menu (macOS).
    ...(desktopApp() && isMac ? ([["⌘N", t("shortcuts.newWindow")], ["⌘[  ⌘]", t("shortcuts.backForward")]] as Array<[string, string]>) : []),
    ["Enter", t("shortcuts.send")],
    [`${shift}Enter`, t("shortcuts.newline")],
    ["Esc", t("shortcuts.escape")],
    ["?", t("shortcuts.this")],
  ];
  return (
    <Modal open={open} onClose={() => shown.set(false)} title={t("shortcuts.title")}>
      <dl className="grid grid-cols-[auto_1fr] items-baseline gap-x-5 gap-y-2.5">
        {rows.map(([keys, what]) => (
          <div key={keys} className="contents">
            <dt>
              <kbd className="rounded-md border border-border bg-surface-2 px-1.5 py-0.5 font-mono text-[12px] whitespace-pre text-fg/80">{keys}</kbd>
            </dt>
            <dd className="text-[13.5px] leading-snug">{what}</dd>
          </div>
        ))}
      </dl>
    </Modal>
  );
}
