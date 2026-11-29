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
}

export interface ViewState {
  sessions: SessionView[];
  current?: string;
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

/** One line of where a session stands, for the footer and the title bar. */
export function statusOf(s: Pick<SessionView, "stopped" | "paused" | "control" | "person" | "screen" | "busy" | "readOnly">, where: "status" | "activity"): string | undefined {
  const key = s.stopped ? "stopped" : s.paused ? "paused" : s.control ? "user" : s.person ? "person" : s.screen ? "screen" : undefined;
  if (key) return t(`ui.${where}.${key}`);
  if (where === "activity") return undefined;
  if (s.busy) return t("ui.status.busy", { tool: toolLabel(s.busy) });
  return t(s.readOnly ? "ui.status.readOnly" : "ui.status.agent");
}
