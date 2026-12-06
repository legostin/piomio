// The terminal's own keys, read by the key's place (e.code) so they work in any keyboard layout. On a Mac they are ⌘
// keys, which programs in a terminal never get anyway; elsewhere find and clear take Ctrl+Shift, as Ctrl+F and Ctrl+K
// belong to the shell. Tab keys (new, close, 1–9, previous/next) only in the desktop app: a browser keeps them.

export type TerminalAction = "search" | "clear" | "bigger" | "smaller" | "resetSize" | "newShell" | "closeTab" | "prevTab" | "nextTab" | { tab: number };

export interface KeyLike {
  code: string;
  key?: string;
  metaKey: boolean;
  ctrlKey: boolean;
  shiftKey: boolean;
  altKey: boolean;
}

/** The key's place from its character, for events that come without one (on-screen keyboards, automation). */
function placeOf(e: KeyLike): string {
  if (e.code || !e.key) return e.code;
  const k = e.key;
  if (k === "=" || k === "+") return "Equal";
  if (k === "-" || k === "_") return "Minus";
  if (k === "[" || k === "{") return "BracketLeft";
  if (k === "]" || k === "}") return "BracketRight";
  if (/^[0-9]$/.test(k)) return `Digit${k}`;
  if (/^[a-z]$/i.test(k)) return `Key${k.toUpperCase()}`;
  return k;
}

export function terminalShortcut(ev: KeyLike, o: { mac: boolean; desktop: boolean }): TerminalAction | undefined {
  if (ev.altKey) return undefined;
  // Field by field: a KeyboardEvent's fields are getters, which a spread would not copy.
  const e = { code: placeOf(ev), metaKey: ev.metaKey, ctrlKey: ev.ctrlKey, shiftKey: ev.shiftKey };
  const mod = o.mac ? e.metaKey && !e.ctrlKey : e.ctrlKey && !e.metaKey;
  if (!mod) return undefined;
  // What takes Shift on other systems (Ctrl+F, Ctrl+K, Ctrl+T, Ctrl+W are the shell's) and not on a Mac.
  const shifted = !o.mac;
  if (e.code === "KeyF" && e.shiftKey === shifted) return "search";
  if (e.code === "KeyK" && e.shiftKey === shifted) return "clear";
  // ⌘= and ⌘+ (Shift+= on many layouts) alike.
  if (e.code === "Equal" || e.code === "NumpadAdd") return "bigger";
  if (!e.shiftKey) {
    if (e.code === "Minus" || e.code === "NumpadSubtract") return "smaller";
    if (e.code === "Digit0" || e.code === "Numpad0") return "resetSize";
  }
  if (!o.desktop) return undefined;
  if (e.code === "KeyT" && e.shiftKey === shifted) return "newShell";
  if (e.code === "KeyW" && e.shiftKey === shifted) return "closeTab";
  if (o.mac && e.shiftKey && e.code === "BracketLeft") return "prevTab";
  if (o.mac && e.shiftKey && e.code === "BracketRight") return "nextTab";
  if (!o.mac && !e.shiftKey && e.code === "PageUp") return "prevTab";
  if (!o.mac && !e.shiftKey && e.code === "PageDown") return "nextTab";
  const digit = /^Digit([1-9])$/.exec(e.code);
  if (digit && !e.shiftKey) return { tab: Number(digit[1]) - 1 };
  return undefined;
}

export const FONT_DEFAULT = 13;
const FONT_MIN = 10;
const FONT_MAX = 24;

export function fontSizeStep(size: number, a: "bigger" | "smaller" | "resetSize"): number {
  if (a === "resetSize") return FONT_DEFAULT;
  return Math.min(FONT_MAX, Math.max(FONT_MIN, size + (a === "bigger" ? 1 : -1)));
}

/** Tab names for shell terminals: a run command by its name, a plain shell by `plain`; repeats get a number. */
export function shellLabels(terms: ReadonlyArray<{ id: string; title: string }>, runNames: readonly string[], plain: string): Record<string, string> {
  const seen = new Map<string, number>();
  const out: Record<string, string> = {};
  for (const x of terms) {
    const base = runNames.includes(x.title) ? x.title : plain;
    const n = (seen.get(base) ?? 0) + 1;
    seen.set(base, n);
    out[x.id] = n === 1 ? base : `${base} ${n}`;
  }
  return out;
}
