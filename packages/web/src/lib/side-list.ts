// The side column's chats, as one list: every agent's dialog, the group chats and the channels together. The ones among
// the person's favorites stand on top as tiles (faces only), in the favorites' order, beside whatever else is kept
// there (lib/favorites.ts); the rest are rows, whoever was written to last first, the default agent leading them while
// it is not a favorite. The archived wait apart, behind "Archive · N".
//
// Until the favorites are read (and on a hub from before them) they are what is pinned, behind the default agent and
// the always-on companion: the list the hub itself starts from (seedFavorites).

import type { AgentDef, Favorite, FavoriteChatKind, Feed, GroupChat, TeamMember } from "@piomio/shared";
import { favoriteId, seedFavorites } from "@piomio/shared/favorites";
import { feedPath } from "./feeds";
import { agentPath, groupPath } from "./team";

export interface SideLists {
  agents: AgentDef[] | null;
  members: TeamMember[] | null;
  groups: GroupChat[] | null;
  feeds: Feed[] | null;
  defaultAgent: string | undefined;
  /** The person's favorites, once read. */
  favorites?: readonly Favorite[] | null;
}

export type SideChat =
  | { kind: "agent"; key: string; path: string; agent: AgentDef; member?: TeamMember; /** The default agent. */ lead?: true }
  | { kind: "group"; key: string; path: string; group: GroupChat }
  | { kind: "feed"; key: string; path: string; feed: Feed };

export interface SideList {
  /** The chats among the favorites, in the favorites' order. */
  tiles: SideChat[];
  rows: SideChat[];
  archived: SideChat[];
  /** The favorites the lists were made with: the ones read, or what is pinned until then. */
  favorites: readonly Favorite[];
  /** Every chat that is not archived, by its favorite's id (`agent:<id>`, `group:<conversation>`, `channel:<id>`). */
  chats: Map<string, SideChat>;
}

/** The chat as a favorite names it. */
export function chatFavorite(c: SideChat): { kind: FavoriteChatKind; ref: string } {
  return c.kind === "agent" ? { kind: "agent", ref: c.agent.id } : c.kind === "group" ? { kind: "group", ref: c.group.conversationId } : { kind: "channel", ref: c.feed.id };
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
  const chats = new Map(active.map((c) => [favoriteId(chatFavorite(c)), c]));
  // A pin's number is its place among its own kind.
  const pinned = (kind: SideChat["kind"]) =>
    active
      .filter((c) => c.kind === kind && pinOf(c) !== undefined)
      .sort((a, b) => pinOf(a)! - pinOf(b)! || byName(a, b))
      .map((c) => chatFavorite(c).ref);
  const favorites =
    l.favorites ??
    seedFavorites(
      { agent: pinned("agent"), group: pinned("group"), channel: pinned("feed") },
      [lead, companion].filter((c): c is SideChat => !!c).map((c) => chatFavorite(c).ref),
      (f) => chats.has(favoriteId(f)),
    );
  const tiles = favorites.map((f) => chats.get(favoriteId(f))).filter((c): c is SideChat => !!c);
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
  return { tiles, rows, archived, favorites, chats };
}
