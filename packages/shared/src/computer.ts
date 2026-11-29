// Computer use: what the desktop app on a Mac answers over its socket (packages/desktop/src-tauri/src/computer/), as
// the hub, a node and the `computer` plugin see it. Spec: docs/superpowers/specs/2026-11-27-computer-use-design.md

/** Why no agent works in an app: a terminal, Piomio itself, a place for secrets, the system's own prompts, another assistant's app. */
export type ClosedWhy = "terminal" | "self" | "secrets" | "system" | "agent";

export interface ComputerWindow {
  id: number;
  title: string;
  minimized: boolean;
}

/** An app by its bundle id. `readOnly`: agents may look and read there, not act (browsers, code editors, System Settings). */
export interface ComputerApp {
  id: string;
  name: string;
  version?: string;
  running: boolean;
  closed?: ClosedWhy;
  readOnly?: true;
  windows: ComputerWindow[];
}

/** Screen points. */
export interface ComputerBounds {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** A control of a window. `ref` holds for the tree's `gen`; a secure field never has a value. */
export interface ComputerElement {
  ref: string;
  role: string;
  name: string;
  value?: string;
  enabled: boolean;
  focused?: true;
  selected?: true;
  secure?: true;
  bounds?: ComputerBounds;
}

export interface ComputerTree {
  app: string;
  window: ComputerWindow & { bounds: ComputerBounds };
  gen: number;
  /** The name of the button Return presses in this window, when it has one. */
  defaultButton?: string;
  elements: ComputerElement[];
  /** The menu bar as title paths (["File", "Save…"]), when asked for. */
  menus?: string[][];
  truncated: boolean;
}

/** A JPEG (base64) of a window or the screen: a screen point is origin + pixel / scale. */
export interface ComputerPicture {
  jpeg: string;
  width: number;
  height: number;
  origin: { x: number; y: number };
  scale: number;
}

export type ComputerActKind = "press" | "set" | "focus" | "click" | "type" | "key" | "scroll" | "drag" | "menu";

/** What a key press would do, for deciding whether it needs the person's yes. */
export interface ComputerKeyInfo {
  /** The menu item the shortcut stands for, as a title path joined with " > ". */
  menuItem?: string;
  defaultButton?: string;
  focus: { role: string; search: boolean; panel: boolean; text: boolean };
}

/** What is at a point of the screen's last picture: the app there and, when one can be read, the control. */
export interface ComputerScreenAt {
  app?: { id: string; name: string; closed?: ClosedWhy; readOnly?: true };
  element?: ComputerElement;
}

export type ComputerActivity =
  | { type: "person"; app: string; at: number }
  | { type: "control-ended"; why: "esc" | "timeout" | "ended" };

export interface ComputerStatus {
  version: number;
  permissions: { screen: boolean; accessibility: boolean };
  locked: boolean;
  /** Whole-screen control is on (the red frame). */
  control: boolean;
}

/** A computer whose desktop app lets agents work in its apps (MachineInfo.computerUse). */
export interface ComputerUse {
  platform: "darwin";
  version: number;
}

/** The app's methods a hub may call on a computer (core method `computer.call`, node method `computer.call`). */
export const COMPUTER_METHODS = [
  "status",
  "settings.open",
  "apps.list",
  "apps.open",
  "tree",
  "text",
  "capture",
  "frame",
  "at",
  "act",
  "key.info",
  "panel.file",
  "control.begin",
  "control.end",
  "screen.act",
  "screen.at",
  "activity",
] as const;
export type ComputerMethod = (typeof COMPUTER_METHODS)[number];

export function isComputerMethod(m: unknown): m is ComputerMethod {
  return typeof m === "string" && (COMPUTER_METHODS as readonly string[]).includes(m);
}

/** The code an app's refusal starts with ("person: …" → "person"), or undefined for another error. */
export function computerErrorCode(message: string): string | undefined {
  return /^(permission:screen|permission:accessibility|locked|closed|read-only|not-running|no-window|stale|gone|person|control-off|refused)\b/.exec(message)?.[1];
}
