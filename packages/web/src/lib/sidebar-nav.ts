// The chats of the sidebar's open tab as routes, in the order shown: what ⌘1–9 and ⌘↑/↓ walk through. Pinned chats
// come first in the order they were pinned (after the default agent, on the agents' tab), so their numbers stay the
// same whoever writes; the rest follow by their latest message (lib/team.ts teamOrder, groupOrder). Channels: the
// pinned first, then as they were made (lib/feeds.ts feedOrder).

import type { AgentDef, Feed, GroupChat, TeamMember } from "@piomio/shared";
import { feedOrder, feedPath } from "./feeds";
import { agentPath, groupOrder, groupPath, teamOrder } from "./team";

export interface SidebarLists {
  tab: "agents" | "groups" | "channels";
  agents: AgentDef[] | null;
  members: TeamMember[] | null;
  groups: GroupChat[] | null;
  feeds: Feed[] | null;
  defaultAgent: string | undefined;
}

export function sidebarPaths(l: SidebarLists): string[] {
  if (l.tab === "groups") return groupOrder((l.groups ?? []).filter((g) => !g.archived)).map((g) => groupPath(g.conversationId));
  if (l.tab === "channels") return feedOrder((l.feeds ?? []).filter((f) => !f.archived)).map((f) => feedPath(f.id));
  const byAgent = new Map((l.members ?? []).map((m) => [m.agentId, m]));
  return teamOrder(
    (l.agents ?? []).map((agent) => ({ agent, member: byAgent.get(agent.id) })),
    l.defaultAgent,
  ).map((e) => agentPath(e.agent.id, l.defaultAgent));
}

/** The route of an address, without its query and fragment ("" reads as "/"). */
function routeOf(path: string): string {
  return path.replace(/[?#].*$/, "") || "/";
}

/**
 * The chat next to the open one (`step` 1: below, -1: above), stopping at the ends. From a page that is not in the
 * list: the first one going down, the last going up.
 */
export function neighbour(paths: string[], current: string, step: 1 | -1): string | undefined {
  if (!paths.length) return undefined;
  const at = paths.indexOf(routeOf(current));
  if (at === -1) return step === 1 ? paths[0] : paths[paths.length - 1];
  return paths[at + step];
}

/**
 * Where a shortcut's key leads: a digit to that chat of the list, an arrow to the neighbour. Undefined when the key is
 * not a shortcut here or nothing is there, and then the key stays the browser's. The digits work only where `numbers`
 * says so (the desktop app: a browser switches its own tabs with them).
 */
export function shortcutTarget(key: string, paths: string[], current: string, numbers: boolean): string | undefined {
  if (/^[1-9]$/.test(key)) return numbers ? paths[Number(key) - 1] : undefined;
  if (key === "ArrowUp" || key === "ArrowDown") return neighbour(paths, current, key === "ArrowDown" ? 1 : -1);
  return undefined;
}
