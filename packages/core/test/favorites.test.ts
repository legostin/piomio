// The favorites (favorites.ts, Hub.setFavorite / removeFavorite): one ordered list of what the person keeps at the top
// of the side column, which the pinned chats are part of. The API the column uses and the agents' tools.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { mkdtempSync } from "node:fs";
import { freePort } from "@piomio/testkit";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Conversation, Favorite, TeamMember } from "@piomio/shared";
import { Hub, loadConfig } from "../src/index.ts";
import { agentFromMarkdown } from "../src/agents.ts";

const fixtures = join(import.meta.dirname, "fixtures");

/** Minimal browser-like client: one cookie jar, Origin header, CSRF header when known. */
class Client {
  cookie = "";
  csrf = "";
  base: string;
  constructor(base: string) {
    this.base = base;
  }
  async raw(method: string, path: string, body?: unknown): Promise<{ status: number; json: any }> {
    const r = await fetch(this.base + path, {
      method,
      headers: {
        ...(body !== undefined ? { "content-type": "application/json" } : {}),
        origin: this.base,
        ...(this.cookie ? { cookie: this.cookie } : {}),
        ...(this.csrf ? { "x-csrf": this.csrf } : {}),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const sc = r.headers.get("set-cookie");
    if (sc) this.cookie = sc.split(";")[0];
    const text = await r.text();
    let json: any = text;
    try {
      json = JSON.parse(text);
    } catch {
      /* not json */
    }
    return { status: r.status, json };
  }
  async req(method: string, path: string, body?: unknown): Promise<any> {
    const r = await this.raw(method, path, body);
    if (r.status >= 400) throw new Error(`${method} ${path} → ${r.status} ${JSON.stringify(r.json)}`);
    return r.json;
  }
}

describe("the favorites", () => {
  let hub: Hub;
  let web: Client;

  const make = (id: string, name: string) =>
    hub.saveAgent(agentFromMarkdown(id, `---\nname: ${name}\ndescription: ${name} helps\nbrains: [fake@local]\n---\nYou are ${name}.`, "user"), "user");
  const favorites = async (): Promise<Favorite[]> => web.req("GET", "/api/favorites");
  const ids = (list: Favorite[]) => list.map((f) => `${f.kind}:${f.ref}`);
  const team = async (): Promise<TeamMember[]> => web.req("GET", "/api/team");
  const call = async (name: string, input: unknown) => {
    const r = await hub.tools.get(name)!.invoke(input, {
      sessionId: "s",
      agentId: "assistant",
      callId: "c",
      tainted: false,
      background: false,
      workspace: "",
      machineId: "local",
      conversationId: hub.store.agentConversation("assistant").id,
    });
    return { text: r.content.map((c) => (c.type === "text" ? c.text : "")).join(""), isError: !!r.isError };
  };

  beforeAll(async () => {
    const [port, consolePort, egressPort] = [await freePort(), await freePort(), await freePort()];
    const config = loadConfig(
      { PIOMIO_PORT: String(port), PIOMIO_DEVICES: "0", PIOMIO_CONSOLE_PORT: String(consolePort), PIOMIO_EGRESS_PORT: String(egressPort), TZ: "UTC" },
      { dataDir: mkdtempSync(join(tmpdir(), "owl-favorites-")), builtinPluginsDirs: [join(fixtures, "plugins")], builtinAgentsDir: join(fixtures, "agents") },
    );
    hub = new Hub(config);
    await hub.start();
    web = new Client(config.publicUrl);
    await web.req("POST", "/api/auth/setup", { token: hub.auth.setupToken, password: "integration-pass-1" });
    web.csrf = (await web.req("GET", "/api/bootstrap")).csrf;
    make("scout", "Scout");
    make("writer", "Writer");
  });

  afterAll(async () => {
    await hub?.stop();
  });

  it("are empty while nothing is pinned", async () => {
    expect(await favorites()).toEqual([]);
  });

  it("start as what was pinned before them, behind the default agent, and follow the pin menus", async () => {
    // Pins from before the favorites: only the chats' own lists hold them.
    hub.agentsState.set("pinned", "writer", true);
    const group: Conversation = await web.req("POST", "/api/conversations", { kind: "group", title: "Alpha", members: ["assistant", "scout"] });
    hub.groupsState.pin(group.id, true);
    expect(ids(await favorites())).toEqual(["agent:assistant", "agent:writer", `group:${group.id}`]);
    // Nothing was written yet: the default agent is not pinned, as before.
    expect((await team()).find((m) => m.agentId === "assistant")?.pinned).toBeUndefined();
    await web.req("POST", `/api/groups/${group.id}/pin`, { pinned: false });
    expect(ids(await favorites())).toEqual(["agent:assistant", "agent:writer"]);
  });

  it("take anything the person opens often, with an icon of their own, and tell every client", async () => {
    const page = hub.pages.create({ title: "Spend this month", code: "export default function P() { return null }" }, { agentId: "assistant", conversationId: hub.store.agentConversation("assistant").id });
    const heard: Favorite[][] = [];
    const off = hub.bus.on("favorites.updated", (list) => heard.push(list));
    try {
      let list: Favorite[] = await web.req("POST", "/api/favorites", { kind: "page", ref: page.id, icon: "chart-bar", color: "violet" });
      expect(list.at(-1)).toEqual({ kind: "page", ref: page.id, icon: "chart-bar", color: "violet" });
      list = await web.req("POST", "/api/favorites", { kind: "panel", ref: "tasks", at: 1 });
      expect(ids(list)).toEqual(["agent:assistant", "panel:tasks", "agent:writer", `page:${page.id}`]);
      list = await web.req("POST", "/api/favorites", { kind: "plugin", ref: "memory:/memory" });
      expect(ids(list).at(-1)).toBe("plugin:memory:/memory");
      expect(heard.at(-1)).toEqual(list);
      expect(await favorites()).toEqual(list);
      // The picture goes back to the thing's own.
      list = await web.req("POST", "/api/favorites", { kind: "page", ref: page.id, icon: null });
      expect(list.find((f) => f.kind === "page")).toEqual({ kind: "page", ref: page.id });
    } finally {
      off();
    }
    expect((await web.raw("POST", "/api/favorites", { kind: "page", ref: "pg_nope" })).status).toBe(404);
    expect((await web.raw("POST", "/api/favorites", { kind: "panel", ref: "nope" })).status).toBe(404);
    expect((await web.raw("POST", "/api/favorites", { kind: "nope", ref: "x" })).status).toBe(400);
  });

  it("pin a chat that becomes a favorite, in the favorites' order, and unpin one taken out", async () => {
    let list: Favorite[] = await web.req("POST", "/api/favorites", { kind: "agent", ref: "scout", at: 0 });
    expect(ids(list).slice(0, 2)).toEqual(["agent:scout", "agent:assistant"]);
    // The pinned agents are the favorites' agents, in their order: the phone app reads these.
    expect(hub.agentsState.get().pinned).toEqual(["scout", "assistant", "writer"]);
    const t = await team();
    expect(["scout", "assistant", "writer"].map((id) => t.find((m) => m.agentId === id)?.pinned)).toEqual([0, 1, 2]);
    list = await web.req("POST", "/api/favorites/remove", { kind: "agent", ref: "writer" });
    expect(hub.agentsState.get().pinned).toEqual(["scout", "assistant"]);
    // Unpinned from its own menu, it leaves the favorites; pinned again, it comes in at the end.
    await web.req("POST", "/api/agents/scout/pin", { pinned: false });
    expect(ids(await favorites())).not.toContain("agent:scout");
    await web.req("POST", "/api/agents/scout/pin", { pinned: true });
    expect(ids(await favorites()).at(-1)).toBe("agent:scout");
  });

  it("forget what is deleted", async () => {
    const group: Conversation = await web.req("POST", "/api/conversations", { kind: "group", title: "Beta", members: ["assistant", "scout"] });
    await web.req("POST", "/api/favorites", { kind: "group", ref: group.id, at: 0 });
    expect(hub.groupsState.pinned()).toEqual([group.id]);
    const heard: Favorite[][] = [];
    const off = hub.bus.on("favorites.updated", (list) => heard.push(list));
    try {
      hub.deleteGroup(group.id, "user");
      expect(ids(await favorites())).not.toContain(`group:${group.id}`);
      expect(ids(heard.at(-1) ?? [{ kind: "group", ref: group.id }])).not.toContain(`group:${group.id}`);
    } finally {
      off();
    }
  });

  it("are the agents' to change in the chat, when the person asks", async () => {
    expect((await call("hub_favorite_set", { kind: "panel", ref: "streams", icon: "📈", place: 1 })).text).toMatch(/streams is in the favorites, place 1 of \d+/);
    expect((await favorites())[0]).toEqual({ kind: "panel", ref: "streams", icon: "📈" });
    expect((await call("hub_favorite_list", {})).text).toMatch(/^1\. panel streams — streams \(icon 📈\)\n2\. /);
    expect((await call("hub_favorite_set", { kind: "agent", ref: "nobody" })).isError).toBe(true);
    expect((await call("hub_favorite_remove", { kind: "panel", ref: "streams" })).text).toBe("streams is out of the favorites.");
    expect((await call("hub_favorite_remove", { kind: "panel", ref: "streams" })).isError).toBe(true);
    expect(hub.tools.get("hub_favorite_set")!.descriptor.effect).toBe("local-write");
    expect(hub.tools.get("hub_favorite_list")!.descriptor.effect).toBe("read");
  });
});

describe("the favorites before the list is kept", () => {
  let hub: Hub;

  beforeAll(async () => {
    const [port, consolePort, egressPort] = [await freePort(), await freePort(), await freePort()];
    const config = loadConfig(
      { PIOMIO_PORT: String(port), PIOMIO_DEVICES: "0", PIOMIO_CONSOLE_PORT: String(consolePort), PIOMIO_EGRESS_PORT: String(egressPort), TZ: "UTC" },
      { dataDir: mkdtempSync(join(tmpdir(), "owl-favorites-seed-")), builtinPluginsDirs: [join(fixtures, "plugins")], builtinAgentsDir: join(fixtures, "agents") },
    );
    hub = new Hub(config);
    await hub.start();
    hub.saveAgent(agentFromMarkdown("scout", "---\nname: Scout\ndescription: Scout helps\nbrains: [fake@local]\n---\nYou are Scout.", "user"), "user");
  });

  afterAll(async () => {
    await hub?.stop();
  });

  it("let the default agent be unpinned like any other, though it stood there without a pin", () => {
    hub.agentsState.set("pinned", "scout", true);
    expect(hub.listFavorites().map((f) => f.ref)).toEqual(["assistant", "scout"]);
    hub.pinAgent("assistant", false, "user");
    expect(hub.listFavorites().map((f) => f.ref)).toEqual(["scout"]);
    // And pinned back: last, as a pin puts it.
    hub.pinAgent("assistant", true, "user");
    expect(hub.listFavorites().map((f) => f.ref)).toEqual(["scout", "assistant"]);
  });

  it("take a first pin alone: the default agent stays a row", async () => {
    hub.pinAgent("assistant", false, "user");
    hub.pinAgent("scout", false, "user");
    hub.settings.setKey("favorites", null);
    expect(hub.listFavorites()).toEqual([]);
    hub.pinAgent("scout", true, "user");
    expect(hub.listFavorites()).toEqual([{ kind: "agent", ref: "scout" }]);
  });
});
