// The side column's chats, as one list: every agent's dialog, the group chats and the channels together. What is pinned
// stands on top as tiles (faces only), in the order pinned, after the default agent and the always-on companion; the
// rest are rows, whoever was written to last first. With nothing pinned there are no tiles, and the default agent
// leads the rows. The archived wait apart, behind "Archive · N".

import type { AgentDef, Feed, GroupChat, TeamMember } from "@piomio/shared";
import { feedPath } from "./feeds";
import { agentPath, groupPath } from "./team";

export interface SideLists {
  agents: AgentDef[] | null;
  members: TeamMember[] | null;
  groups: GroupChat[] | null;
  feeds: Feed[] | null;
  defaultAgent: string | undefined;
}

export type SideChat =
  | { kind: "agent"; key: string; path: string; agent: AgentDef; member?: TeamMember; /** The default agent. */ lead?: true }
  | { kind: "group"; key: string; path: string; group: GroupChat }
  | { kind: "feed"; key: string; path: string; feed: Feed };

export interface SideList {
  tiles: SideChat[];
  rows: SideChat[];
  archived: SideChat[];
}

/** A chat's name, as its row shows it. */
export function chatName(c: SideChat): string {
  return c.kind === "agent" ? c.agent.name : c.kind === "group" ? c.group.title : c.feed.title;
}

/** The chat's place among the pinned of its kind, if it is pinned. */
function pinOf(c: SideChat): number | undefined {
  return c.kind === "agent" ? c.member?.pinned : c.kind === "group" ? c.group.pinned : c.feed.pinned;
}

/** When something last happened there; "" for a dialog nobody wrote in yet (it goes to the end, by name). */
export function chatActivity(c: SideChat): string {
  if (c.kind === "agent") return c.member?.lastMessage ? c.member.lastActivityAt : "";
  if (c.kind === "group") return c.group.lastActivityAt;
  return c.feed.lastPost?.createdAt ?? c.feed.createdAt;
}

/** How many messages (or posts) are unread there. */
export function chatUnread(c: SideChat): number {
  return c.kind === "agent" ? (c.member?.unread ?? 0) : c.kind === "group" ? c.group.unread : c.feed.unread;
}

const KIND_RANK = { agent: 0, group: 1, feed: 2 } as const;

const byName = (a: SideChat, b: SideChat) => chatName(a).localeCompare(chatName(b));

export function sideList(l: SideLists): SideList {
  const byAgent = new Map((l.members ?? []).map((m) => [m.agentId, m]));
  const agent = (a: AgentDef): SideChat => ({
    kind: "agent",
    key: `agent:${a.id}`,
    // An archived agent is never the default one: its dialog has its own address.
    path: agentPath(a.id, a.archived ? undefined : l.defaultAgent),
    agent: a,
    member: byAgent.get(a.id),
    ...(a.id === l.defaultAgent && !a.archived ? { lead: true as const } : {}),
  });
  const group = (g: GroupChat): SideChat => ({ kind: "group", key: `group:${g.conversationId}`, path: groupPath(g.conversationId), group: g });
  const feed = (f: Feed): SideChat => ({ kind: "feed", key: `feed:${f.id}`, path: feedPath(f.id), feed: f });

  const all = [...(l.agents ?? []).map(agent), ...(l.groups ?? []).map(group), ...(l.feeds ?? []).map(feed)];
  const gone = (c: SideChat) => (c.kind === "agent" ? !!c.agent.archived : c.kind === "group" ? !!c.group.archived : !!c.feed.archived);
  const active = all.filter((c) => !gone(c));
  const archived = all.filter(gone).sort((a, b) => KIND_RANK[a.kind] - KIND_RANK[b.kind] || byName(a, b));

  const lead = active.find((c) => c.kind === "agent" && c.lead);
  const companion = active.find((c) => c.kind === "agent" && c.agent.companion);
  const pinned = active
    .filter((c) => c !== lead && c !== companion && pinOf(c) !== undefined)
    // A pin's number is its place among its own kind: the agents first, then the group chats, then the channels.
    .sort((a, b) => KIND_RANK[a.kind] - KIND_RANK[b.kind] || pinOf(a)! - pinOf(b)! || byName(a, b));
  // Tiles only when there is something to put beside the default agent: one face alone is a row.
  const tiled = pinned.length > 0 || !!companion;
  const tiles = tiled ? [lead, companion, ...pinned].filter((c): c is SideChat => !!c) : [];
  const onTiles = new Set(tiles);
  const rows = active
    .filter((c) => !onTiles.has(c))
    .sort((a, b) => {
      if (a === lead) return -1;
      if (b === lead) return 1;
      const x = chatActivity(a);
      const y = chatActivity(b);
      if (x !== y) return x < y ? 1 : -1;
      return byName(a, b);
    });
  return { tiles, rows, archived };
}
