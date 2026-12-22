// The favorites are the hub's list. An address that answers something else is no hub with favorites: the store stays
// unread, and what draws by it (the star in a header, the tiles) goes by the pinned chats instead of breaking.
import { afterEach, describe, expect, it, vi } from "vitest";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.resetModules();
});

function page(answer: unknown): void {
  vi.stubGlobal("window", { addEventListener: () => {}, removeEventListener: () => {}, location: { pathname: "/", hash: "", search: "" } });
  vi.stubGlobal("location", { pathname: "/", hash: "", search: "", href: "http://hub.local/", protocol: "http:", host: "hub.local" });
  vi.stubGlobal("document", { addEventListener: () => {}, removeEventListener: () => {}, visibilityState: "visible", cookie: "", documentElement: { lang: "" } });
  vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify(answer), { status: 200 })));
}

describe("the favorites", () => {
  it("are the list the hub answers with", async () => {
    page([{ kind: "panel", ref: "tasks" }]);
    const { favorites, refreshFavorites } = await import("./favorites");
    await refreshFavorites();
    expect(favorites.get()).toEqual([{ kind: "panel", ref: "tasks" }]);
  });

  it("stay unread when the answer is not a list", async () => {
    page({ items: [], more: false });
    const { favorites, refreshFavorites } = await import("./favorites");
    await refreshFavorites();
    expect(favorites.get()).toBeNull();
  });
});
