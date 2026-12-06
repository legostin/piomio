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

export interface PanelState {
  open: boolean;
  section: PanelSection | "home";
  /** The section's item open on its own page; Back returns to the section. */
  item?: string;
  /** The tab of an item that has tabs (an agent's page). */
  tab?: string;
}

export const panel = createStore<PanelState>({ open: false, section: "home" });

export function openPanel(section: PanelSection | "home" = "home"): void {
  panel.set({ open: true, section });
}

/** One item of a section on its own page (a plugin: `openPanelItem("plugins", "weather")`). */
export function openPanelItem(section: PanelSection, item: string): void {
  panel.set({ open: true, section, item });
}

/** Back: from an item to its section, from a section to the list of sections. */
export function panelBack(): void {
  panel.set((p) => (p.item ? { open: true, section: p.section } : { open: true, section: "home" }));
}

export function closePanel(): void {
  panel.set((p) => ({ ...p, open: false }));
}

export function togglePanel(): void {
  panel.set((p) => (p.open ? { ...p, open: false } : { open: true, section: "home" }));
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
  panel.set({ open: true, section: "agents", item: agentId, ...(tab ? { tab } : {}) });
}

/** The tab the open item shows now. */
export function setPanelTab(tab: string): void {
  panel.set((p) => (p.tab === tab ? p : { ...p, tab }));
}
