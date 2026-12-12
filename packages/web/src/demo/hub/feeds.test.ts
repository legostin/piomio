import { describe, expect, it } from "vitest";
import type { Feed, UiEvent } from "@piomio/shared";
import { contentFor } from "../content";
import { iso, makeWorld } from "../world";
import { DemoHub } from "./hub";
import { registerRoutes } from "./routes";

function demo() {
  const hub = new DemoHub(makeWorld(contentFor("en")));
  registerRoutes(hub, "not in the demo");
  const call = async (method: string, path: string, body?: unknown) => await hub.handle(method, new URL(path, "http://demo"), body);
  return { hub, call };
}

const feed = (id: string): Feed => ({ id, title: id, brief: id, agentId: "bit", times: ["08:00"], weekdays: [], sources: [], enabled: true, unread: 0, createdAt: iso(), updatedAt: iso() });

describe("the demo hub's channels", () => {
  it("pins a channel after the ones pinned before it, and unpinning moves the next up", async () => {
    const { hub, call } = demo();
    for (const id of ["ai", "chess", "space"]) hub.upsertFeed(feed(id));
    const said: Array<[string, number | undefined]> = [];
    const heard = hub.emit.bind(hub);
    hub.emit = (e: UiEvent) => {
      if (e.type === "feed.updated") said.push([e.data.id, e.data.pinned]);
      heard(e);
    };
    const pins = async () => Object.fromEntries(((await call("GET", "/api/feeds")).body as Feed[]).map((f) => [f.id, f.pinned]));

    expect((await call("POST", "/api/feeds/chess/pin", { pinned: true })).body).toMatchObject({ id: "chess", pinned: 0 });
    // No body reads as "pin", as on the hub; one already pinned keeps its place and nobody is told.
    expect((await call("POST", "/api/feeds/space/pin")).body).toMatchObject({ id: "space", pinned: 1 });
    expect((await call("POST", "/api/feeds/chess/pin", { pinned: true })).body).toMatchObject({ pinned: 0 });
    expect(await pins()).toEqual({ ai: undefined, chess: 0, space: 1 });
    expect(said).toEqual([
      ["chess", 0],
      ["space", 1],
    ]);

    said.length = 0;
    expect(((await call("POST", "/api/feeds/chess/pin", { pinned: false })).body as Feed).pinned).toBeUndefined();
    expect(await pins()).toEqual({ ai: undefined, chess: undefined, space: 0 });
    expect(said.sort()).toEqual([
      ["chess", undefined],
      ["space", 0],
    ]);
    expect((await call("POST", "/api/feeds/nope/pin", { pinned: true })).status).toBe(409);
  });
});
