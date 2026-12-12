// The hub's list of conversations is the latest ones only. A chat a page opens that the list does not hold (a group
// quiet for weeks, an archived agent's dialog) is asked for by itself and stays in the store through later lists.

import { afterEach, describe, expect, it, vi } from "vitest";

type Reply = { status: number; body?: unknown };

const conv = (id: string, over: Record<string, unknown> = {}) => ({ id, kind: "chat", title: id, agentId: "owl", createdAt: "2026-01-01T00:00:00.000Z", updatedAt: "2026-01-01T00:00:00.000Z", ...over });

/** A fresh state/app.ts with the hub answering `routes` (path → reply; a missing path is a 404). */
async function start(routes: Record<string, Reply>) {
  vi.resetModules();
  const listeners = { addEventListener: () => {}, removeEventListener: () => {} };
  const location = { pathname: "/", hash: "", search: "", href: "https://hub.local/", protocol: "https:", host: "hub.local" };
  vi.stubGlobal("window", { ...listeners, location });
  vi.stubGlobal("location", location);
  vi.stubGlobal("document", { ...listeners, visibilityState: "visible", cookie: "", documentElement: { lang: "" } });
  const fetch = vi.fn(async (url: string) => {
    const r = routes[url.split("?")[0]] ?? { status: 404, body: { error: "Conversation not found" } };
    return new Response(JSON.stringify(r.body ?? {}), { status: r.status });
  });
  vi.stubGlobal("fetch", fetch);
  const state = await import("./app");
  const asked = (path: string) => fetch.mock.calls.filter((c) => String(c[0]).split("?")[0] === path).length;
  return { state, routes, asked };
}

afterEach(() => vi.unstubAllGlobals());

describe("a conversation the list does not hold", () => {
  it("is asked for by its id, once, and put into the store", async () => {
    const old = conv("c_old", { kind: "group", title: "Quiet for weeks", members: ["owl", "fox"] });
    const { state, asked } = await start({ "/api/conversations/c_old": { status: 200, body: old } });
    state.conversations.set([conv("c_new", { updatedAt: "2026-12-01T00:00:00.000Z" })] as never);

    const [a, b] = await Promise.all([state.ensureConversation("c_old"), state.ensureConversation("c_old")]);
    expect(a).toEqual(old);
    expect(b).toEqual(old);
    expect(asked("/api/conversations/c_old")).toBe(1);
    expect(state.conversations.get().map((c) => c.id)).toEqual(["c_new", "c_old"]);

    await state.ensureConversation("c_old");
    expect(asked("/api/conversations/c_old")).toBe(1);
  });

  it("is not asked for when the store has it", async () => {
    const { state, asked } = await start({});
    state.conversations.set([conv("c1")] as never);
    expect(await state.ensureConversation("c1")).toMatchObject({ id: "c1" });
    expect(asked("/api/conversations/c1")).toBe(0);
  });

  it("is asked for once when the hub has none either, again after a failure", async () => {
    const { state, routes, asked } = await start({ "/api/conversations/c_err": { status: 500, body: { error: "boom" } } });
    expect(await state.ensureConversation("c_gone")).toBeUndefined();
    expect(await state.ensureConversation("c_gone")).toBeUndefined();
    expect(asked("/api/conversations/c_gone")).toBe(1);

    expect(await state.ensureConversation("c_err")).toBeUndefined();
    routes["/api/conversations/c_err"] = { status: 200, body: conv("c_err") };
    expect(await state.ensureConversation("c_err")).toMatchObject({ id: "c_err" });
    expect(asked("/api/conversations/c_err")).toBe(2);
  });

  it("stays through the next list, and leaves once the hub has deleted it", async () => {
    const old = conv("c_old", { title: "Old" });
    const { state, routes } = await start({
      "/api/conversations": { status: 200, body: [conv("c_new", { updatedAt: "2026-12-01T00:00:00.000Z" })] },
      "/api/conversations/c_old": { status: 200, body: old },
    });
    await state.ensureConversation("c_old");

    routes["/api/conversations/c_old"] = { status: 200, body: { ...old, title: "Renamed" } };
    await state.refreshConversations();
    expect(state.conversations.get().map((c) => c.id)).toEqual(["c_new", "c_old"]);
    await vi.waitFor(() => expect(state.conversations.get().find((c) => c.id === "c_old")?.title).toBe("Renamed"));

    delete routes["/api/conversations/c_old"];
    await state.refreshConversations();
    await vi.waitFor(() => expect(state.conversations.get().map((c) => c.id)).toEqual(["c_new"]));
  });

  it("waits for a list on its way instead of asking beside it", async () => {
    const { state, asked } = await start({ "/api/conversations": { status: 200, body: [conv("c1")] } });
    const listing = state.refreshConversations();
    expect(await state.ensureConversation("c1")).toMatchObject({ id: "c1" });
    await listing;
    expect(asked("/api/conversations/c1")).toBe(0);
  });
});

describe("an archived agent's dialog", () => {
  it("is asked for by the agent and put into the store", async () => {
    const dialog = conv("c_fox", { kind: "main", agentId: "fox" });
    const { state, asked } = await start({ "/api/agents/fox/dialog": { status: 200, body: dialog } });
    expect(await state.ensureAgentDialog("fox")).toEqual(dialog);
    expect(state.conversations.get()).toEqual([dialog]);
    await state.ensureAgentDialog("fox");
    expect(asked("/api/agents/fox/dialog")).toBe(1);
  });
});
