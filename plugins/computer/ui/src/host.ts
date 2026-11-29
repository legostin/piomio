// What every part of the computer's UI shares: the host, translations, the backend's messages and their types.

import type { PiomioUI } from "@piomio/ui";

/** An agent's work in one app of a computer (server/view.ts SessionView). */
export interface SessionView {
  id: string;
  agentId: string;
  agentName: string;
  machine: string;
  machineName: string;
  app: string;
  appName: string;
  busy?: string;
  paused: boolean;
  stopped: boolean;
  control: boolean;
  screen: boolean;
  readOnly: boolean;
  person: boolean;
  /** The person can show a task in this app (the Mac's app records, and agents may act here). */
  canTeach?: boolean;
}

/** A demonstration going on (server/teaching.ts TeachView): the person shows a task in an app on a Mac, at that Mac. */
export interface TeachView {
  id: string;
  goal: string;
  machine: string;
  machineName: string;
  app: string;
  appName: string;
  /** "ask": the bar on the Mac waits for the person's Start; nothing is recorded yet. */
  state: "ask" | "on";
  steps: number;
}

export interface ViewState {
  sessions: SessionView[];
  current?: string;
  teach?: TeachView[];
}

/** The backend's "error" event. `code`: one it can say in the person's language; `text`: its words as they are. */
export interface ViewError {
  id: string;
  text: string;
  code?: string;
  machine?: string;
  app?: string;
}

/** The backend's "activity" event: sent on every change, whether or not anyone watches. */
export interface Activity {
  running: boolean;
  busy?: string;
  agentId?: string;
  app?: string;
  machine?: string;
  control?: boolean;
  paused?: boolean;
  stopped?: boolean;
  person?: boolean;
  attention: boolean;
}

export interface Frame {
  id: string;
  data: string;
  width: number;
  height: number;
  title: string;
  /** Where the agent last acted, in the picture's pixels. */
  cursor?: { x: number; y: number };
}

export let host: PiomioUI;
export let t: PiomioUI["i18n"]["t"] = (key) => key;

export function setHost(ui: PiomioUI): void {
  host = ui;
  t = (key, params) => ui.i18n.t(key, params);
}

export const send = (payload: Record<string, unknown>) => host.plugin.send(payload);

/** This open view among the person's devices. */
export const viewerId = Math.random().toString(36).slice(2);

export const cut = (s: string, n: number) => (s.length > n ? s.slice(0, n - 1) + "…" : s);

/** A phone or tablet: a system keyboard that needs a text field. */
export const touchScreen = () => typeof window !== "undefined" && !!window.matchMedia?.("(pointer: coarse)").matches;

/** Tools with a label for "what the agent does now" (ui.tool.<name>). */
const TOOLS = new Set(["snapshot", "text", "look", "wait", "click", "type", "key", "menu", "scroll", "drag", "submit", "file", "screen"]);
export const toolLabel = (name: string) => (TOOLS.has(name) ? t(`ui.tool.${name}`) : name);

/** One line of where a session stands, for the footer and the title bar. `teach`: the person is showing a task in its app. */
export function statusOf(s: Pick<SessionView, "stopped" | "paused" | "control" | "person" | "screen" | "busy" | "readOnly">, where: "status" | "activity", teach = false): string | undefined {
  if (teach && where === "status") return t("ui.status.teach");
  const key = s.stopped ? "stopped" : s.paused ? "paused" : s.control ? "user" : s.person ? "person" : s.screen ? "screen" : undefined;
  if (key) return t(`ui.${where}.${key}`);
  if (where === "activity") return undefined;
  if (s.busy) return t("ui.status.busy", { tool: toolLabel(s.busy) });
  return t(s.readOnly ? "ui.status.readOnly" : "ui.status.agent");
}

/** The demonstration the view says a line about: the one in the shown session's app, else on its Mac, else any. */
export function lessonFor(teach: TeachView[] | undefined, s?: Pick<SessionView, "machine" | "app">): TeachView | undefined {
  const all = teach ?? [];
  return (s && (all.find((l) => l.machine === s.machine && l.app.toLowerCase() === s.app.toLowerCase()) ?? all.find((l) => l.machine === s.machine))) ?? all[0];
}

/** Is the person showing a task in this session's app? Its agent waits meanwhile. */
export const shownIn = (l: TeachView | undefined, s: Pick<SessionView, "machine" | "app">) => !!l && l.machine === s.machine && l.app.toLowerCase() === s.app.toLowerCase();

/** A demonstration in one line: what is shown and how many steps so far, or that the Mac waits for Start. */
export function lessonLine(l: TeachView): string {
  if (l.state === "ask") return t("ui.teach.waiting", { machine: l.machineName });
  const goal = l.goal.trim();
  return `${goal ? t("ui.teach.showing", { goal }) : t("ui.teach.showingApp", { app: l.appName })} — ${t("ui.teach.steps", { count: l.steps })}`;
}

/** The reasons a demonstration does not start that the view says in the person's language. */
const TEACH_ERRORS: Record<string, string> = { old: "old", busy: "busy", locked: "locked", permission: "permission", closed: "closed", "read-only": "closed" };

/** An error for the view's line: in the person's language when the backend says what kind it is, else its words. */
export function errorText(e: ViewError): string {
  if (!e.code?.startsWith("teach.")) return e.text;
  return t(`ui.error.teach.${TEACH_ERRORS[e.code.slice("teach.".length)] ?? "failed"}`, { machine: e.machine ?? "", app: e.app ?? "" });
}
