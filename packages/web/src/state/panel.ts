// The settings panel beside the chat: open or closed, which section it shows ("home" = the section list), and the
// item of that section opened on a page of its own (a plugin of the Plugins catalog, an agent of the Agents list).

import { navigate } from "wouter/use-browser-location";
import { createStore } from "../lib/store";
import { errorText } from "../lib/api";
import type { PanelSection } from "../components/nav";
import type { AgentTab } from "../lib/agent-settings";
import { session } from "./app";
import { startSetup } from "./ask";
import { toast } from "./toast";
import { t } from "../i18n";
import { syncPanelHistory, type PanelHistory } from "./panel-history";

export interface PanelState {
  open: boolean;
  section: PanelSection | "home";
  /** The section's item open on its own page; Back returns to the section. */
  item?: string;
  /** The tab of an item that has tabs (an agent's page). */
  tab?: string;
}

export const panel = createStore<PanelState>({ open: false, section: "home" });

const closed = (p: PanelState): PanelState => (p.open ? { ...p, open: false } : p);

/** The panel's steps in the browser's history, once the app has turned it on (the demo keeps it off). */
let steps: PanelHistory<PanelState> | undefined;

/** Puts the panel's steps into the browser's history: Back steps out of the panel before it leaves the page. */
export function syncPanelWithHistory(): void {
  if (steps || typeof window === "undefined" || typeof history === "undefined") return;
  steps = syncPanelHistory(panel, { history, location, addEventListener: (type, listener) => window.addEventListener(type, listener) }, closed);
}

/** The panel goes somewhere new: a step Back undoes. */
function forward(next: PanelState): void {
  if (steps) steps.forward(next);
  else panel.set(next);
}

/** The panel's own Back and Close: the step back in the history where the entry before is that place. */
function backTo(target: PanelState): void {
  if (steps) steps.backTo(target);
  else panel.set(target);
}

export function openPanel(section: PanelSection | "home" = "home"): void {
  forward({ open: true, section });
}

/** A section opened by its address (/tasks): the address's own entry becomes the panel's, no step of its own. */
export function openPanelHere(section: PanelSection): void {
  panel.set({ open: true, section });
}

/** One item of a section on its own page (a plugin: `openPanelItem("plugins", "weather")`). */
export function openPanelItem(section: PanelSection, item: string): void {
  forward({ open: true, section, item });
}

/** Back: from an item to its section, from a section to the list of sections. */
export function panelBack(): void {
  const p = panel.get();
  backTo(p.item ? { open: true, section: p.section } : { open: true, section: "home" });
}

/** Closes the panel where something else happens next (a link followed, a chat opened): no step through the history. */
export function closePanel(): void {
  panel.set(closed);
}

/** The panel's Close, Escape, the scrim: back through the history where the panel was opened from this page. */
export function dismissPanel(): void {
  backTo(closed(panel.get()));
}

export function togglePanel(): void {
  if (panel.get().open) dismissPanel();
  else forward({ open: true, section: "home" });
}

/**
 * "Add agent": no form. The default agent's dialog opens with the request, and the agent asks for a name, writes a
 * description and shows the newcomer as a card where the user picks the look.
 */
/** "Add agent": a short setup chat with the default agent, which becomes the new agent's dialog. */
export function addAgent(): void {
  if (!session.get()) return;
  closePanel();
  startSetup("agent", navigate).catch((e) => toast(errorText(e), "error"));
}

/** An agent's settings: its own page in the Agents section, on `tab` when one is named (Profile otherwise). */
export function editAgent(agentId: string, tab?: AgentTab): void {
  forward({ open: true, section: "agents", item: agentId, ...(tab ? { tab } : {}) });
}

/** The tab the open item shows now. */
export function setPanelTab(tab: string): void {
  panel.set((p) => (p.tab === tab ? p : { ...p, tab }));
}
