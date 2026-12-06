// Computer use: what the desktop app on a Mac answers over its socket (packages/desktop/src-tauri/src/computer/), as
// the hub, a node and the `computer` plugin see it. Specs: docs/superpowers/specs/2026-11-27-computer-use-design.md,
// 2026-11-30-computer-use-access-design.md (sign-ins, asking the person, the switches)

/** Why no agent works in an app: a terminal, Piomio itself, a place for secrets, the system's own prompts, another assistant's app. */
export type ClosedWhy = "terminal" | "self" | "secrets" | "system" | "agent";

/**
 * A kind of app closed to agents, or only looked at, that the person may open on a Mac (off by default): their own
 * browsers, code editors, System Settings, terminals, other assistants' apps. Piomio itself, the system's prompts and
 * the places for passwords have no switch.
 */
export type ComputerOpen = "browsers" | "editors" | "settings" | "terminals" | "assistants";
export const COMPUTER_OPEN: readonly ComputerOpen[] = ["browsers", "editors", "settings", "terminals", "assistants"];

/** `limits.get` / `limits.set`: the kinds the person opened on this Mac. */
export interface ComputerLimits {
  open: ComputerOpen[];
}

export interface ComputerWindow {
  id: number;
  title: string;
  minimized: boolean;
}

/**
 * An app by its bundle id. `readOnly`: agents may look and read there, not act (browsers, code editors, System Settings).
 * `kind`: the switch the app belongs to, open or not; an open kind's apps carry neither `closed` nor `readOnly`.
 */
export interface ComputerApp {
  id: string;
  name: string;
  version?: string;
  running: boolean;
  closed?: ClosedWhy;
  readOnly?: true;
  kind?: ComputerOpen;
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
  app?: { id: string; name: string; closed?: ClosedWhy; readOnly?: true; kind?: ComputerOpen };
  element?: ComputerElement;
}

export type ComputerActivity =
  | { type: "person"; app: string; at: number }
  | { type: "control-ended"; why: "esc" | "timeout" | "ended" };

/** A control the person acted on, named as computer_snapshot names it. `secure`: a password field (never a value). */
export interface ComputerTarget {
  role: string;
  name: string;
  secure?: true;
}

/**
 * What the person did in an app, as steps in words: recorded on the Mac while they show a task (the bar's Start to its
 * Done) or use an app an agent works in. Only that app; nothing typed into a secure field or while the system's secure
 * input is on.
 */
export type ComputerStep =
  | { kind: "app"; at: number; app: string; name: string; version?: string }
  | { kind: "window"; at: number; title: string }
  | { kind: "click"; at: number; target: ComputerTarget; count: number; button?: "right" }
  /** A menu item chosen (`path`: its titles from the menu bar down), by the mouse or by its shortcut (`keys`). */
  | { kind: "menu"; at: number; path: string[]; keys?: string }
  | { kind: "type"; at: number; target: ComputerTarget; value?: string; secret?: true }
  | { kind: "key"; at: number; keys: string; target?: ComputerTarget; count: number }
  | { kind: "scroll"; at: number; count: number }
  | { kind: "drag"; at: number; from?: ComputerTarget; to?: ComputerTarget }
  /** An open or save panel answered (`name`: the file's name, when the panel showed it). */
  | { kind: "file"; at: number; panel: "open" | "save"; name?: string }
  /** A place the person framed: its words, its controls and a picture (`image`: a key of the recording's images). */
  | { kind: "highlight"; at: number; text: string; controls: Array<{ role: string; name: string }>; image?: string }
  | { kind: "say"; at: number; text: string };

/**
 * A demonstration on a Mac. "ask": the bar is up and waits for the person's Start (nothing is recorded yet); "on":
 * recording; "done" / "cancelled": ended and not yet taken; "off": none.
 */
export type ComputerTeachState = "ask" | "on" | "done" | "cancelled" | "off";

/** A piece of the person's speech while showing, for the hub to turn into words (`teach.say`). */
export interface ComputerSpeech {
  id: number;
  /** Base64. */
  data: string;
  mimeType: string;
  durationMs: number;
  /** When it began (Unix ms). */
  at: number;
}

/** `teach.poll`: answers on a change or after 1 s. `steps` counts the person's actions; `speech` is handed out once. */
export interface ComputerTeachPoll {
  seq: number;
  state: ComputerTeachState;
  steps: number;
  speech?: ComputerSpeech[];
}

/** `teach.take`: the finished demonstration, handed out once. `images`: base64 JPEGs by the names the steps use. */
export interface ComputerTeachRecording {
  id: string;
  app: { id: string; name: string; version?: string };
  startedAt: number;
  endedAt: number;
  steps: ComputerStep[];
  images: Record<string, string>;
}

/** The version of the app's methods that can record what the person shows (`teach.*`, `record.take`). */
export const COMPUTER_TEACH_VERSION = 2;

/** What `secret.type` types: a password goes only into a secure field, a username or a one-time code only into a plain one. */
export type ComputerSecretField = "password" | "username" | "totp";

/**
 * An agent's request for the person's hands on a Mac. "waiting": the bar is up; "done" / "cannot": the person
 * answered and the answer is not yet taken; "off": none.
 */
export type ComputerAskState = "waiting" | "done" | "cannot" | "off";

/** `ask.poll`: answers on a change or after 1 s. `steps` counts what the person did in the named app. */
export interface ComputerAskPoll {
  seq: number;
  state: ComputerAskState;
  steps: number;
}

/**
 * `ask.take`: the answered request, handed out once. `steps`: what the person did in the named app meanwhile (none
 * when no app was named or the app is closed to agents; in an app of a ComputerOpen kind never what they typed).
 */
export interface ComputerAskResult {
  id: string;
  state: "done" | "cannot";
  app?: { id: string; name: string };
  askedAt: number;
  endedAt: number;
  steps: ComputerStep[];
}

/** The version of the app's methods for sign-ins from the vault, asking the person and the switches (`secret.type`, `ask.*`, `limits.*`). */
export const COMPUTER_ACCESS_VERSION = 3;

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
  // Since version 2 (COMPUTER_TEACH_VERSION): the person shows a task, and what they do in an app an agent works in.
  "teach.begin",
  "teach.poll",
  "teach.say",
  "teach.end",
  "teach.take",
  "record.take",
  // Since version 3 (COMPUTER_ACCESS_VERSION). secret.type {app, ref?, text, field, screen?}: its params are never logged.
  "secret.type",
  "ask.begin",
  "ask.poll",
  "ask.end",
  "ask.take",
  "limits.get",
  "limits.set",
  // send {app, text} → {sent, held?}: Return in an app of the five kinds, pressed only when the field that has the
  // keyboard holds exactly `text` (a terminal: its whole last line). `act` and `screen.act` refuse Return there.
  "send",
] as const;
export type ComputerMethod = (typeof COMPUTER_METHODS)[number];

/**
 * The methods only the hub's own computer plugin calls, whatever permission another plugin was granted: they flip
 * the person's switches, type a secret, put a request to the person on the Mac's screen, send a line. The same goes
 * for `person: true` in a call's params (the person's own hand from the live view, which the Mac holds to fewer rules).
 */
export const COMPUTER_OWN_METHODS: readonly ComputerMethod[] = ["limits.set", "secret.type", "ask.begin", "ask.poll", "ask.end", "ask.take", "send"];

/** `send`'s answer: `held` is what the field holds when it is not the line asked for (nothing was pressed). */
export interface ComputerSent {
  sent: boolean;
  held?: string;
}

export function isComputerMethod(m: unknown): m is ComputerMethod {
  return typeof m === "string" && (COMPUTER_METHODS as readonly string[]).includes(m);
}

/** The code an app's refusal starts with ("person: …" → "person"), or undefined for another error. */
export function computerErrorCode(message: string): string | undefined {
  return /^(permission:screen|permission:accessibility|locked|closed|read-only|not-running|no-window|stale|gone|person|control-off|refused)\b/.exec(message)?.[1];
}
