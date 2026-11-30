// Everything that is not the conversation itself lives in the settings panel next to the chat.
// Old page URLs (/brains, /plugins, …) still work: they open the matching panel section over the chat.

import type { ComponentType } from "react";
import { Activity, AlarmClock, Bot, Brain, ChartBar, Inbox, Laptop, ListChecks, Puzzle, Server, SlidersHorizontal, Smartphone, Sparkles, type LucideProps } from "lucide-react";
import type { MessageKey } from "../i18n";

export type CoreSection = "settings" | "agents" | "brains" | "plugins" | "machines" | "devices" | "mcp" | "skills" | "triggers" | "streams" | "tasks" | "notifications" | "spend";
/** A core section, or "plugin:<route key>" for a page a UI plugin added to the navigation. */
export type PanelSection = CoreSection | `plugin:${string}`;

export interface SectionDef {
  id: CoreSection;
  /** Legacy page URL that opens this section. */
  path: string;
  label: MessageKey;
  hint: MessageKey;
  icon: ComponentType<LucideProps>;
  group: "assistant" | "activity" | "connections" | "general";
}

export const SECTIONS: SectionDef[] = [
  { id: "agents", path: "/agents", label: "nav.agents", hint: "panel.hint.agents", icon: Bot, group: "assistant" },
  { id: "skills", path: "/skills", label: "nav.skills", hint: "panel.hint.skills", icon: Sparkles, group: "assistant" },
  // In the place the Triggers plugin's page had, at its address: a plugin page at a section's address gives way to it.
  { id: "triggers", path: "/triggers", label: "nav.triggers", hint: "panel.hint.triggers", icon: AlarmClock, group: "assistant" },
  { id: "streams", path: "/streams", label: "nav.streams", hint: "panel.hint.streams", icon: Activity, group: "assistant" },
  { id: "tasks", path: "/tasks", label: "nav.tasks", hint: "panel.hint.tasks", icon: ListChecks, group: "activity" },
  { id: "notifications", path: "/inbox", label: "nav.notifications", hint: "panel.hint.notifications", icon: Inbox, group: "activity" },
  { id: "spend", path: "/spend", label: "nav.spend", hint: "panel.hint.spend", icon: ChartBar, group: "activity" },
  { id: "plugins", path: "/plugins", label: "nav.plugins", hint: "panel.hint.plugins", icon: Puzzle, group: "connections" },
  { id: "brains", path: "/brains", label: "nav.brains", hint: "panel.hint.brains", icon: Brain, group: "connections" },
  { id: "machines", path: "/machines", label: "nav.machines", hint: "panel.hint.machines", icon: Laptop, group: "connections" },
  { id: "devices", path: "/devices", label: "nav.devices", hint: "panel.hint.devices", icon: Smartphone, group: "connections" },
  { id: "mcp", path: "/mcp-servers", label: "nav.mcp", hint: "panel.hint.mcp", icon: Server, group: "connections" },
  { id: "settings", path: "/settings", label: "nav.general", hint: "panel.hint.settings", icon: SlidersHorizontal, group: "general" },
];

export const GROUPS: Array<{ id: SectionDef["group"]; label: MessageKey }> = [
  { id: "assistant", label: "panel.group.assistant" },
  { id: "activity", label: "panel.group.activity" },
  { id: "connections", label: "panel.group.connections" },
  { id: "general", label: "panel.group.general" },
];

/** Page URLs of sections that became part of another: the integrations catalog is the Plugins catalog now. */
const MERGED: Record<string, CoreSection> = { "/integrations": "plugins", "/notifications": "notifications" };

/** The panel section a legacy page URL stands for, if any. */
export function sectionForPath(path: string): CoreSection | undefined {
  const p = path.replace(/\/+$/, "") || "/";
  return SECTIONS.find((s) => s.path === p)?.id ?? MERGED[p];
}

/**
 * Whether a plugin's page sits at a core section's address: the section has it (its URL opens the section) and the page
 * stays out of the navigation. The Triggers plugin's page at /triggers gave way to the core Triggers section this way.
 */
export function takenBySection(path: string): boolean {
  return sectionForPath(path.replace(/\/\*$/, "")) !== undefined;
}

export function sectionDef(id: PanelSection): SectionDef | undefined {
  return SECTIONS.find((s) => s.id === id);
}
