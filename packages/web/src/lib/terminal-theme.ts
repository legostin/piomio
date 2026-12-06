// The terminal's colours: one palette for the light theme and one for the dark, on the app's code surfaces
// (--code-bg). Neutral Graphite greys, and ANSI colours muted enough to sit in the app yet each readable on its
// background (the test holds every one of the 16 to a 3:1 contrast); xterm lifts anything darker to 4.5:1.

import type { ITheme } from "@xterm/xterm";

export type TerminalMode = "light" | "dark";

const LIGHT: ITheme = {
  background: "#f6f6f7",
  foreground: "#1d1d21",
  cursor: "#18181b",
  cursorAccent: "#f6f6f7",
  selectionBackground: "rgba(24, 24, 27, 0.13)",
  selectionInactiveBackground: "rgba(24, 24, 27, 0.07)",
  scrollbarSliderBackground: "rgba(24, 24, 27, 0.12)",
  scrollbarSliderHoverBackground: "rgba(24, 24, 27, 0.22)",
  scrollbarSliderActiveBackground: "rgba(24, 24, 27, 0.3)",
  black: "#3f3f46",
  red: "#c0262d",
  green: "#2a7536",
  yellow: "#8a6100",
  blue: "#2a58c4",
  magenta: "#9b37ae",
  cyan: "#0c7180",
  white: "#6b6b74",
  brightBlack: "#6b6b74",
  brightRed: "#d1343b",
  brightGreen: "#2f8340",
  brightYellow: "#9a6c00",
  brightBlue: "#3466d6",
  brightMagenta: "#a945bd",
  brightCyan: "#11808f",
  brightWhite: "#52525b",
};

const DARK: ITheme = {
  background: "#0c0c0d",
  foreground: "#e6e6e9",
  cursor: "#fafafa",
  cursorAccent: "#0c0c0d",
  selectionBackground: "rgba(250, 250, 250, 0.17)",
  selectionInactiveBackground: "rgba(250, 250, 250, 0.09)",
  scrollbarSliderBackground: "rgba(250, 250, 250, 0.12)",
  scrollbarSliderHoverBackground: "rgba(250, 250, 250, 0.22)",
  scrollbarSliderActiveBackground: "rgba(250, 250, 250, 0.3)",
  black: "#61616b",
  red: "#f2777a",
  green: "#7bcf8e",
  yellow: "#e3c07e",
  blue: "#7fa6f5",
  magenta: "#cc95e8",
  cyan: "#66cbd3",
  white: "#d4d4d8",
  brightBlack: "#8b8b94",
  brightRed: "#ff9a9c",
  brightGreen: "#9be3a9",
  brightYellow: "#f2d699",
  brightBlue: "#a3c0ff",
  brightMagenta: "#ddb3f2",
  brightCyan: "#8fe0e6",
  brightWhite: "#fafafa",
};

export function terminalTheme(mode: TerminalMode): ITheme {
  return mode === "dark" ? DARK : LIGHT;
}

const DARK_QUERY = "(prefers-color-scheme: dark)";

/** The app's theme now (it follows the system's). */
export function currentMode(): TerminalMode {
  return typeof matchMedia === "function" && matchMedia(DARK_QUERY).matches ? "dark" : "light";
}

/** Calls back when the theme changes; returns the unsubscribe. */
export function onModeChange(fn: (mode: TerminalMode) => void): () => void {
  if (typeof matchMedia !== "function") return () => {};
  const q = matchMedia(DARK_QUERY);
  const h = () => fn(q.matches ? "dark" : "light");
  q.addEventListener("change", h);
  return () => q.removeEventListener("change", h);
}

function luminance(hex: string): number {
  const n = Number.parseInt(hex.replace("#", ""), 16);
  const ch = [(n >> 16) & 255, (n >> 8) & 255, n & 255].map((v) => {
    const s = v / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * ch[0]! + 0.7152 * ch[1]! + 0.0722 * ch[2]!;
}

/** WCAG contrast ratio of two #rrggbb colours. */
export function contrast(a: string, b: string): number {
  const [x, y] = [luminance(a), luminance(b)].sort((p, q) => q - p) as [number, number];
  return (x + 0.05) / (y + 0.05);
}
