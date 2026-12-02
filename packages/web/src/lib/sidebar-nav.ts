// The chats of the sidebar's open tab as routes, in the order shown: what ⌘1–9 and ⌘↑/↓ walk through.

import type { AgentDef, Feed, GroupChat, TeamMember } from "@piomio/shared";
import { feedPath } from "./feeds";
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
  if (l.tab === "channels") return (l.feeds ?? []).map((f) => feedPath(f.id));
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
