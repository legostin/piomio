// The client knows only the latest conversations (GET /api/conversations is the 200 most recently updated ones, and
// every task makes one). A chat that has been quiet for long is asked for by itself: GET /api/conversations/:id; an
// archived agent's dialog by its agent: GET /api/agents/:id/dialog.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { freePort } from "@piomio/testkit";
import type { Conversation } from "@piomio/shared";
import { Hub, loadConfig } from "../src/index.ts";

const fixtures = join(import.meta.dirname, "fixtures");

describe("one conversation by its id", () => {
  let hub: Hub;
  let port: number;
  let cookie: string;
  const get = (path: string, headers: Record<string, string> = { cookie }) => fetch(`http://127.0.0.1:${port}${path}`, { headers });

  beforeAll(async () => {
    const [p, consolePort, egressPort] = [await freePort(), await freePort(), await freePort()];
    port = p;
    const env = { PIOMIO_PORT: String(port), PIOMIO_CONSOLE_PORT: String(consolePort), PIOMIO_EGRESS_PORT: String(egressPort), TZ: "UTC" };
    hub = new Hub(loadConfig(env, { dataDir: mkdtempSync(join(tmpdir(), "piomio-conv-")), builtinPluginsDir: join(fixtures, "plugins"), builtinAgentsDir: join(fixtures, "agents") }));
    await hub.start();
    cookie = `piomio_session=${hub.auth.createSession("main").token}`;
  }, 60_000);
  afterAll(async () => {
    await hub?.stop().catch(() => {});
  });

  it("answers with a chat the list no longer holds, in the list's shape", async () => {
    const agent = hub.settings.get().defaultAgent;
    const old = hub.store.createConversation({ kind: "group", title: "Quiet for weeks", agentId: agent, members: [agent, agent] });
    hub.db.prepare("update conversations set updated_at = '2020-01-01T00:00:00.000Z' where id = ?").run(old.id);
    for (let i = 0; i < 205; i++) hub.store.createConversation({ kind: "chat", title: `c${i}`, agentId: agent });

    const list = (await (await get("/api/conversations")).json()) as Conversation[];
    expect(list).toHaveLength(200);
    expect(list.some((c) => c.id === old.id)).toBe(false);

    const res = await get(`/api/conversations/${old.id}`);
    expect(res.status).toBe(200);
    const one = (await res.json()) as Conversation;
    expect(one).toEqual(hub.store.getConversation(old.id));
    expect(Object.keys(one).sort()).toEqual(expect.arrayContaining(Object.keys(list[0]).sort()));
    expect(one).toMatchObject({ id: old.id, kind: "group", title: "Quiet for weeks", members: [agent, agent] });
  });

  it("answers 404 for a conversation that is not there, 401 without a session", async () => {
    const missing = await get("/api/conversations/c_nowhere");
    expect(missing.status).toBe(404);
    expect(((await missing.json()) as { error: string }).error).toBeTruthy();
    expect((await get(`/api/conversations/${hub.store.agentConversation(hub.settings.get().defaultAgent).id}`, {})).status).toBe(401);
  });

  it("answers with an agent's dialog by the agent, making none", async () => {
    const agent = hub.settings.get().defaultAgent;
    const dialog = hub.store.agentConversation(agent);
    const res = await get(`/api/agents/${agent}/dialog`);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual(hub.store.getConversation(dialog.id));
    expect((await get("/api/agents/nobody/dialog")).status).toBe(404);
    expect((await get(`/api/agents/${agent}/dialog`, {})).status).toBe(401);
  });
});
