import { describe, expect, it } from "vitest";
import type { AgentDef, Favorite, PageView, Project } from "@piomio/shared";
import { dropPlace, favoriteTiles, pluginRef, shownTiles, tileName, type FavoriteThings } from "./favorites";
import { sideList } from "./side-list";
import { FAVORITE_PANELS } from "@piomio/shared/favorites";
import { SECTIONS } from "../components/nav";

const agent = (id: string, extra: object = {}) => ({ id, name: id.toUpperCase(), description: "", prompt: "", brains: [], source: "user", ...extra }) as unknown as AgentDef;
const lists = sideList({ agents: [agent("ada"), agent("leo"), agent("old", { archived: true })], members: [], groups: [], feeds: [], defaultAgent: "ada", favorites: [] });
const things: FavoriteThings = {
  chats: lists.chats,
  pages: [{ id: "pg_1", title: "Spend", agentId: "ada", url: "/p/pg_1/t/", version: 1 } as PageView],
  projects: [{ id: "prj_1", name: "Shop" } as Project],
  routes: [{ pluginId: "memory", key: "memory#1", path: "/memory", title: "Memory", icon: "brain", nav: true }],
  liveViews: [{ pluginId: "browser", key: "browser#2", id: "browser", title: "Browser", icon: "globe" }],
};
const favorites: Favorite[] = [
  { kind: "agent", ref: "leo" },
  { kind: "page", ref: "pg_1", icon: "chart-bar" },
  { kind: "page", ref: "pg_gone" },
  { kind: "project", ref: "prj_1" },
  { kind: "panel", ref: "tasks" },
  { kind: "plugin", ref: "memory:/memory" },
  { kind: "plugin", ref: "off:/page" },
  { kind: "live", ref: "browser:browser" },
  { kind: "agent", ref: "old" },
];

describe("the favorites' tiles", () => {
  const tiles = favoriteTiles(favorites, things);

  it("are the favorites whose thing is there, in their order", () => {
    expect(tiles.map((x) => x.id)).toEqual(["agent:leo", "page:pg_1", "project:prj_1", "panel:tasks", "plugin:memory:/memory", "live:browser:browser"]);
  });

  it("say only their name", () => {
    expect(tiles.map((x) => tileName(x, (s) => `panel ${s}`))).toEqual(["LEO", "Spend", "Shop", "panel tasks", "Memory", "Browser"]);
  });

  it("wait for the pages and the projects to be read", () => {
    expect(favoriteTiles(favorites, { ...things, pages: null, projects: null }).map((x) => x.id)).toEqual(["agent:leo", "panel:tasks", "plugin:memory:/memory", "live:browser:browser"]);
  });

  it("show the first six, the rest behind “more”", () => {
    const seven = [1, 2, 3, 4, 5, 6, 7];
    expect(shownTiles(seven, 6, false)).toEqual({ first: [1, 2, 3, 4, 5, 6], more: [] });
    expect(shownTiles(seven, 6, true).more).toEqual([7]);
  });

  it("take a dropped one to the place of the one it is dropped on, counted in the whole list", () => {
    expect(dropPlace(favorites, "project:prj_1")).toBe(3);
    expect(dropPlace(favorites, "nope")).toBeUndefined();
  });

  it("read a plugin's ref up to its first colon", () => {
    expect(pluginRef("memory:/memory")).toEqual({ pluginId: "memory", rest: "/memory" });
    expect(pluginRef("web:a:b")).toEqual({ pluginId: "web", rest: "a:b" });
  });
});

describe("the app's sections", () => {
  it("can each be a favorite, and nothing else is offered as a panel", () => {
    expect(SECTIONS.map((s) => s.id).sort()).toEqual([...FAVORITE_PANELS].sort());
  });
});

describe("the side column's chats with favorites", () => {
  const all = { agents: [agent("ada"), agent("leo"), agent("bit")], members: [{ agentId: "leo", pinned: 0 }] as never, groups: [], feeds: [], defaultAgent: "ada" };

  it("go by what is pinned until the favorites are read: the default agent, then the pinned", () => {
    expect(sideList(all).tiles.map((c) => c.key)).toEqual(["agent:ada", "agent:leo"]);
    expect(sideList(all).rows.map((c) => c.key)).toEqual(["agent:bit"]);
  });

  it("follow the favorites once read: their order, and the default agent a row when it is not one", () => {
    const l = sideList({ ...all, favorites: [{ kind: "agent", ref: "bit" }, { kind: "panel", ref: "tasks" }, { kind: "agent", ref: "leo" }] });
    expect(l.tiles.map((c) => c.key)).toEqual(["agent:bit", "agent:leo"]);
    expect(l.rows.map((c) => c.key)).toEqual(["agent:ada"]);
  });

  it("have no tiles with no favorites", () => {
    expect(sideList({ ...all, favorites: [] }).tiles).toEqual([]);
  });
});
