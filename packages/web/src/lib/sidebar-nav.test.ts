import { describe, expect, it } from "vitest";
import type { AgentDef, Feed, GroupChat, TeamMember } from "@piomio/shared";
import { neighbour, shortcutTarget, sidebarPaths, type SidebarLists } from "./sidebar-nav.ts";

const agent = (id: string, extra: Partial<AgentDef> = {}) => ({ id, name: id, ...extra }) as AgentDef;
const member = (agentId: string, at: string, extra: Partial<TeamMember> = {}) =>
  ({ agentId, conversationId: `c-${agentId}`, lastActivityAt: at, lastMessage: { role: "assistant", text: "x", createdAt: at }, running: false, unread: 0, ...extra }) as TeamMember;

const lists: SidebarLists = {
  tab: "agents",
  agents: [agent("dev"), agent("main"), agent("old", { archived: true }), agent("pio", { companion: true }), agent("research")],
  members: [member("dev", "2026-12-01"), member("main", "2026-11-01"), member("research", "2026-12-02")],
  groups: [
    { conversationId: "g1", title: "A", members: [], lastActivityAt: "2026-11-01", unread: 0, running: false, speaking: [] } as unknown as GroupChat,
    { conversationId: "g2", title: "B", members: [], lastActivityAt: "2026-12-01", unread: 0, running: false, speaking: [] } as unknown as GroupChat,
    { conversationId: "g3", title: "C", members: [], lastActivityAt: "2026-12-02", unread: 0, running: false, speaking: [], archived: true } as unknown as GroupChat,
  ],
  feeds: [{ id: "news" } as Feed],
  defaultAgent: "main",
};

describe("the chats the shortcuts walk through", () => {
  it("the agents' tab: the default agent first, then by the latest message; nobody archived, no companion", () => {
    expect(sidebarPaths(lists)).toEqual(["/", "/agent/research", "/agent/dev"]);
  });

  it("the groups' and the channels' tabs", () => {
    expect(sidebarPaths({ ...lists, tab: "groups" })).toEqual(["/chat/g2", "/chat/g1"]);
    expect(sidebarPaths({ ...lists, tab: "channels" })).toEqual(["/channels/news"]);
  });

  it("pinned chats keep their numbers whatever is written elsewhere; the rest follow by the latest message", () => {
    const pinned: SidebarLists = {
      ...lists,
      agents: [agent("dev"), agent("main"), agent("ops"), agent("research")],
      members: [member("dev", "2026-12-01", { pinned: 1 }), member("main", "2026-11-01"), member("ops", "2026-10-01", { pinned: 0 }), member("research", "2026-12-02")],
      groups: [...(lists.groups ?? []).map((g) => (g.conversationId === "g1" ? { ...g, pinned: 0 } : g)), { conversationId: "g4", title: "D", members: [], lastActivityAt: "2026-12-05", unread: 0, running: false, speaking: [] } as unknown as GroupChat],
    };
    expect(sidebarPaths(pinned)).toEqual(["/", "/agent/ops", "/agent/dev", "/agent/research"]);
    expect(sidebarPaths({ ...pinned, tab: "groups" })).toEqual(["/chat/g1", "/chat/g4", "/chat/g2"]);
    // Somebody unpinned writes: the pinned ones' numbers do not move.
    const busy: SidebarLists = {
      ...pinned,
      members: pinned.members!.map((m) => (m.agentId === "research" ? { ...m, lastActivityAt: "2026-12-12" } : m)),
      groups: pinned.groups!.map((g) => (g.conversationId === "g2" ? { ...g, lastActivityAt: "2026-12-12" } : g)),
    };
    expect(sidebarPaths(busy).slice(0, 3)).toEqual(["/", "/agent/ops", "/agent/dev"]);
    expect(shortcutTarget("2", sidebarPaths(busy), "/", true)).toBe("/agent/ops");
    expect(sidebarPaths({ ...busy, tab: "groups" })).toEqual(["/chat/g1", "/chat/g2", "/chat/g4"]);
    expect(shortcutTarget("1", sidebarPaths({ ...busy, tab: "groups" }), "/", true)).toBe("/chat/g1");
  });

  it("the channels' tab: the pinned first in the order pinned, then as they were made; none from the archive", () => {
    const feed = (id: string, createdAt: string, extra: Partial<Feed> = {}) => ({ id, title: id, createdAt, ...extra }) as Feed;
    const channels: SidebarLists = {
      ...lists,
      tab: "channels",
      feeds: [feed("ai", "2026-11-01"), feed("chess", "2026-11-02", { pinned: 1 }), feed("old", "2026-10-01", { archived: true, pinned: 0 }), feed("space", "2026-11-03", { pinned: 0 }), feed("wine", "2026-11-04")],
    };
    expect(sidebarPaths(channels)).toEqual(["/channels/space", "/channels/chess", "/channels/ai", "/channels/wine"]);
    expect(shortcutTarget("1", sidebarPaths(channels), "/", true)).toBe("/channels/space");
  });

  it("the chat above and below the open one, stopping at the ends", () => {
    const paths = ["/", "/agent/research", "/agent/dev"];
    expect(neighbour(paths, "/", 1)).toBe("/agent/research");
    expect(neighbour(paths, "/agent/research?x=1", -1)).toBe("/");
    expect(neighbour(paths, "/", -1)).toBeUndefined();
    expect(neighbour(paths, "/agent/dev", 1)).toBeUndefined();
    // From a page outside the list: the first one going down, the last going up.
    expect(neighbour(paths, "/tasks", 1)).toBe("/");
    expect(neighbour(paths, "/tasks", -1)).toBe("/agent/dev");
    expect(neighbour([], "/", 1)).toBeUndefined();
  });

  it("the number keys are the desktop app's; in a browser they stay its own", () => {
    const paths = ["/", "/agent/research", "/agent/dev"];
    expect(shortcutTarget("2", paths, "/", true)).toBe("/agent/research");
    expect(shortcutTarget("1", paths, "/", true)).toBe("/");
    expect(shortcutTarget("2", paths, "/", false)).toBeUndefined();
    // No such chat: nothing to open, the key is not taken.
    expect(shortcutTarget("7", paths, "/", true)).toBeUndefined();
    expect(shortcutTarget("0", paths, "/", true)).toBeUndefined();
  });

  it("the arrows work everywhere", () => {
    const paths = ["/", "/agent/research", "/agent/dev"];
    expect(shortcutTarget("ArrowDown", paths, "/", false)).toBe("/agent/research");
    expect(shortcutTarget("ArrowUp", paths, "/agent/dev", true)).toBe("/agent/research");
    expect(shortcutTarget("ArrowUp", paths, "/", false)).toBeUndefined();
    expect(shortcutTarget("k", paths, "/", true)).toBeUndefined();
  });
});
