import { describe, expect, it } from "vitest";
import { favoriteLook, pinsAmong, readFavorites, reconcileFavorites, seedFavorites, withFavorite, withoutFavorite, type Favorite } from "./favorites.ts";

const none = { agent: [], group: [], channel: [] };
const agent = (ref: string): Favorite => ({ kind: "agent", ref });

describe("the favorites before the person touched them", () => {
  it("are empty while nothing is pinned: the default agent is a row", () => {
    expect(seedFavorites(none, ["ada"])).toEqual([]);
  });

  it("are what was pinned, behind the default agent: agents, then groups, then channels", () => {
    expect(seedFavorites({ agent: ["leo"], group: ["g1"], channel: ["f1"] }, ["ada"])).toEqual([agent("ada"), agent("leo"), { kind: "group", ref: "g1" }, { kind: "channel", ref: "f1" }]);
  });

  it("lead with the companion too, and name a pinned default agent once", () => {
    expect(seedFavorites(none, ["ada", "pio"])).toEqual([agent("ada"), agent("pio")]);
    expect(seedFavorites({ ...none, agent: ["ada", "leo"] }, ["ada"])).toEqual([agent("ada"), agent("leo")]);
  });
});

describe("the kept favorites and the pinned lists", () => {
  const kept: Favorite[] = [{ kind: "page", ref: "pg_1", icon: "chart-bar" }, agent("leo"), { kind: "panel", ref: "tasks" }, { kind: "group", ref: "g1" }];

  it("agree: a chat unpinned elsewhere leaves, one pinned elsewhere comes in at the end", () => {
    expect(reconcileFavorites(kept, { agent: ["leo", "bit"], group: [], channel: ["f1"] })).toEqual([kept[0], kept[1], kept[2], agent("bit"), { kind: "channel", ref: "f1" }]);
  });

  it("drop what is gone", () => {
    expect(reconcileFavorites(kept, { agent: ["leo"], group: ["g1"], channel: [] }, (f) => f.kind !== "page")).toEqual(kept.slice(1));
  });

  it("give each kind of chat its pinned list, in the favorites' order", () => {
    expect(pinsAmong([agent("bit"), ...kept], "agent")).toEqual(["bit", "leo"]);
    expect(pinsAmong(kept, "channel")).toEqual([]);
  });
});

describe("changing a favorite", () => {
  const list: Favorite[] = [agent("ada"), { kind: "page", ref: "pg_1" }, agent("leo")];

  it("adds a new one at the end, or at the place asked", () => {
    expect(withFavorite(list, { kind: "panel", ref: "tasks" }).at(-1)).toEqual({ kind: "panel", ref: "tasks" });
    expect(withFavorite(list, { kind: "panel", ref: "tasks" }, 0)[0]).toEqual({ kind: "panel", ref: "tasks" });
  });

  it("moves one that is there, keeping its look", () => {
    const iconed = withFavorite(list, { kind: "page", ref: "pg_1", icon: "wallet", color: "green" });
    expect(iconed[1]).toEqual({ kind: "page", ref: "pg_1", icon: "wallet", color: "green" });
    expect(withFavorite(iconed, { kind: "page", ref: "pg_1" }, 2)).toEqual([agent("ada"), agent("leo"), iconed[1]]);
    expect(withFavorite(iconed, { kind: "page", ref: "pg_1" }, 99).at(-1)).toEqual(iconed[1]);
  });

  it("changes the colour alone, and gives back the thing's own picture", () => {
    const iconed = withFavorite(list, { kind: "page", ref: "pg_1", icon: "📊" });
    expect(withFavorite(iconed, { kind: "page", ref: "pg_1", color: "red" })[1]).toEqual({ kind: "page", ref: "pg_1", icon: "📊", color: "red" });
    expect(withFavorite(iconed, { kind: "page", ref: "pg_1", icon: null })[1]).toEqual({ kind: "page", ref: "pg_1" });
    // A colour means nothing without an icon.
    expect(withFavorite(list, { kind: "page", ref: "pg_1", color: "red" })[1]).toEqual({ kind: "page", ref: "pg_1" });
  });

  it("takes one out", () => {
    expect(withoutFavorite(list, { kind: "page", ref: "pg_1" })).toEqual([agent("ada"), agent("leo")]);
  });
});

describe("what was stored", () => {
  it("is read leniently: the malformed and the doubled are left out", () => {
    expect(readFavorites([agent("ada"), { kind: "nope", ref: "x" }, { kind: "page" }, agent("ada"), null, { kind: "page", ref: "pg_1", icon: "<b>", color: "puce" }])).toEqual([agent("ada"), { kind: "page", ref: "pg_1" }]);
    expect(readFavorites("x")).toEqual([]);
  });

  it("keeps an icon's name or an emoji, never markup", () => {
    expect(favoriteLook({ icon: " chart-bar ", color: "teal" })).toEqual({ icon: "chart-bar", color: "teal" });
    expect(favoriteLook({ icon: "🧾" })).toEqual({ icon: "🧾" });
    expect(favoriteLook({ icon: "a b" })).toEqual({});
    expect(favoriteLook({ color: "teal" })).toEqual({});
  });
});
