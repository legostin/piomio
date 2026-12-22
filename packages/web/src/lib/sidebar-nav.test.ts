import { describe, expect, it } from "vitest";
import type { AgentDef, Feed, GroupChat, TeamMember } from "@piomio/shared";
import { neighbour, shortcutTarget, sidebarPaths, type SidebarLists } from "./sidebar-nav.ts";
import { sideList } from "./side-list.ts";

const agent = (id: string, extra: Partial<AgentDef> = {}) => ({ id, name: id, ...extra }) as AgentDef;
const member = (agentId: string, at: string, extra: Partial<TeamMember> = {}) =>
  ({ agentId, conversationId: `c-${agentId}`, lastActivityAt: at, lastMessage: { role: "assistant", text: "x", createdAt: at }, running: false, unread: 0, ...extra }) as TeamMember;
const group = (id: string, title: string, at: string, extra: Partial<GroupChat> = {}) =>
  ({ conversationId: id, title, members: [], lastActivityAt: at, unread: 0, running: false, speaking: [], ...extra }) as GroupChat;
const feed = (id: string, createdAt: string, extra: Partial<Feed> = {}) => ({ id, title: id, createdAt, unread: 0, ...extra }) as Feed;

const lists: SidebarLists = {
  agents: [agent("dev"), agent("main"), agent("old", { archived: true }), agent("research"), agent("quiet")],
  members: [member("dev", "2026-12-01"), member("main", "2026-11-01"), member("research", "2026-12-04"), { ...member("quiet", "2026-12-09"), lastMessage: undefined }],
  groups: [group("g1", "A", "2026-11-01"), group("g2", "B", "2026-12-03"), group("g3", "C", "2026-12-02", { archived: true })],
  feeds: [feed("news", "2026-10-01", { lastPost: { title: "x", createdAt: "2026-12-02" } }), feed("gone", "2026-10-01", { archived: true })],
  defaultAgent: "main",
};

describe("the side column's chats", () => {
  it("nothing pinned: no tiles; the default agent leads the rows, then whoever was written to last, of any kind", () => {
    const { tiles, rows } = sideList(lists);
    expect(tiles).toEqual([]);
    expect(rows.map((c) => c.key)).toEqual(["agent:main", "agent:research", "group:g2", "feed:news", "agent:dev", "group:g1", "agent:quiet"]);
    expect(rows[0]).toMatchObject({ lead: true, path: "/" });
  });

  it("a dialog nobody wrote in goes to the end; a new channel stands where it was made", () => {
    const { rows } = sideList({ ...lists, feeds: [feed("fresh", "2026-12-20")] });
    expect(rows.map((c) => c.key).slice(0, 2)).toEqual(["agent:main", "feed:fresh"]);
    expect(rows.at(-1)?.key).toBe("agent:quiet");
  });

  it("the pinned become tiles after the default agent: agents, then group chats, then channels, each in the order pinned", () => {
    const pinned: SidebarLists = {
      ...lists,
      members: lists.members!.map((m) => (m.agentId === "dev" ? { ...m, pinned: 1 } : m.agentId === "quiet" ? { ...m, pinned: 0 } : m)),
      groups: lists.groups!.map((g) => (g.conversationId === "g1" ? { ...g, pinned: 0 } : g)),
      feeds: lists.feeds!.map((f) => (f.id === "news" ? { ...f, pinned: 0 } : f)),
    };
    const { tiles, rows } = sideList(pinned);
    expect(tiles.map((c) => c.key)).toEqual(["agent:main", "agent:quiet", "agent:dev", "group:g1", "feed:news"]);
    expect(rows.map((c) => c.key)).toEqual(["agent:research", "group:g2"]);
    // Somebody unpinned writes: the tiles do not move.
    const busy = { ...pinned, members: pinned.members!.map((m) => (m.agentId === "research" ? { ...m, lastActivityAt: "2026-12-12" } : m)) };
    expect(sideList(busy).tiles.map((c) => c.key)).toEqual(tiles.map((c) => c.key));
  });

  it("the always-on companion is a tile beside the default agent, even with nothing pinned", () => {
    const { tiles, rows } = sideList({ ...lists, agents: [...lists.agents!, agent("pio", { companion: true })] });
    expect(tiles.map((c) => c.key)).toEqual(["agent:main", "agent:pio"]);
    expect(rows.map((c) => c.key)).not.toContain("agent:main");
  });

  it("the archived wait apart: agents, group chats, channels; an archived agent's dialog has its own address", () => {
    const { archived, rows } = sideList({ ...lists, agents: [...lists.agents!.filter((a) => a.id !== "main"), agent("main", { archived: true })] });
    expect(archived.map((c) => c.key)).toEqual(["agent:main", "agent:old", "group:g3", "feed:gone"]);
    expect(archived[0]).toMatchObject({ path: "/agent/main" });
    expect(rows.some((c) => c.kind === "agent" && c.lead)).toBe(false);
  });

  it("before the lists are read there is nothing", () => {
    expect(sideList({ agents: null, members: null, groups: null, feeds: null, defaultAgent: undefined })).toMatchObject({ tiles: [], rows: [], archived: [], favorites: [] });
  });
});

describe("the chats the shortcuts walk through", () => {
  it("the column's order: tiles, then rows; nobody archived", () => {
    expect(sidebarPaths(lists)).toEqual(["/", "/agent/research", "/chat/g2", "/channels/news", "/agent/dev", "/chat/g1", "/agent/quiet"]);
  });

  it("pinned chats keep their numbers whatever is written elsewhere", () => {
    const pinned: SidebarLists = {
      ...lists,
      members: lists.members!.map((m) => (m.agentId === "dev" ? { ...m, pinned: 0 } : m)),
      groups: lists.groups!.map((g) => (g.conversationId === "g1" ? { ...g, pinned: 0 } : g)),
    };
    expect(sidebarPaths(pinned).slice(0, 3)).toEqual(["/", "/agent/dev", "/chat/g1"]);
    const busy: SidebarLists = { ...pinned, members: pinned.members!.map((m) => (m.agentId === "quiet" ? member("quiet", "2026-12-30") : m)) };
    expect(sidebarPaths(busy).slice(0, 4)).toEqual(["/", "/agent/dev", "/chat/g1", "/agent/quiet"]);
    expect(shortcutTarget("2", sidebarPaths(busy), "/", true)).toBe("/agent/dev");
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
