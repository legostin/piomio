// A phone is woken for what starts waiting for the person, and told to take that push down once it no longer waits
// (answered on another device here). The relay is a local server that records what the hub asks of it. Runs the
// scripted fake brain (test/fixtures/plugins/fakebrain).
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { freePort } from "@piomio/testkit";
import { Hub, loadConfig } from "../src/index.ts";
import { agentFromMarkdown } from "../src/agents.ts";

const fixtures = join(import.meta.dirname, "fixtures");

async function until<T>(fn: () => T | undefined | false, what: string, timeoutMs = 15_000): Promise<T> {
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    const v = fn();
    if (v) return v as T;
    await new Promise((r) => setTimeout(r, 25));
  }
  throw new Error(`timed out waiting for ${what}`);
}

describe("a phone's push for what no longer waits", () => {
  let hub: Hub;
  let relay: Server;
  let conv = "";
  const asked: Array<{ path: string; body: any }> = [];
  const to = (path: string) => asked.filter((a) => a.path === path).map((a) => a.body);
  const idle = () => until(() => !hub.runner.isRunning(conv), "the turn to end");

  beforeAll(async () => {
    relay = createServer((req, res) => {
      let body = "";
      req.on("data", (c) => (body += c));
      req.on("end", () => {
        asked.push({ path: req.url ?? "", body: JSON.parse(body || "{}") });
        res.writeHead(200, { "content-type": "application/json" });
        res.end('{"ok":true}');
      });
    });
    await new Promise<void>((r) => relay.listen(0, "127.0.0.1", r));
    const [port, consolePort, egressPort] = [await freePort(), await freePort(), await freePort()];
    const config = loadConfig(
      {
        PIOMIO_PORT: String(port),
        PIOMIO_DEVICES: "0",
        PIOMIO_CONSOLE_PORT: String(consolePort),
        PIOMIO_EGRESS_PORT: String(egressPort),
        PIOMIO_PUSH_RELAY: `http://127.0.0.1:${(relay.address() as AddressInfo).port}`,
        TZ: "UTC",
      },
      { dataDir: mkdtempSync(join(tmpdir(), "piomio-push-clear-")), builtinPluginsDirs: [join(fixtures, "plugins")], builtinAgentsDir: join(fixtures, "agents") },
    );
    hub = new Hub(config);
    await hub.start();
    await until(() => hub.brains.has("fake@local"), "the fake brain");
    hub.saveAgent(agentFromMarkdown("desk", "---\nname: Desk\ndescription: Front desk\nbrains: [fake@local]\n---\nYou are Desk.", "user"), "user");
    hub.settings.update({ defaultAgent: "desk" });
    conv = hub.store.agentConversation("desk").id;
    // A paired phone that turned pushes on.
    hub.db.prepare("insert into devices(id, name, platform, token_hash, public_key, created_at, push_handle) values ('dev_1', 'iPhone', 'ios', 'h', 'k', ?, 'handle-1')").run(new Date().toISOString());
  });

  afterAll(async () => {
    await hub?.stop();
    relay?.close();
  });

  it("is taken down when the approval is answered elsewhere, and only then", async () => {
    await hub.runner.userMessage(conv, "hello", { channel: "web" });
    await idle();
    for (const s of hub.db.prepare("select id from sessions where conversation_id = ?").all(conv) as Array<{ id: string }>) hub.store.updateSession(s.id, { tainted: true });
    await hub.runner.userMessage(conv, 'CALL hub_settings_update {"patch":{"digestTimes":["11:00"]}}', { channel: "web" });
    const a = await until(() => hub.approvals.list(["pending"])[0], "the card");
    // The phone is woken for the card, under an id the relay takes.
    const wire = `i-approval-${a.id}`;
    await until(() => to("/v1/push").find((p) => p.id === wire), "the approval's push");
    expect(to("/v1/push").find((p) => p.id === wire)).toMatchObject({ handle: "handle-1", kind: "approval" });
    expect(to("/v1/clear")).toEqual([]);

    // Answered in the hub's window on the computer.
    hub.approvals.resolve(a.id, "deny", { via: "web" });
    const clear = await until(() => to("/v1/clear")[0], "the clear");
    expect(clear).toEqual({ handle: "handle-1", ids: [wire], badge: hub.store.unreadChats() });
    await idle();
    // Nothing personal went to the relay at any point: handles, opaque ids, counts.
    for (const a of asked) expect(Object.keys(a.body).every((k) => ["handle", "id", "ids", "kind", "badge", "silent"].includes(k))).toBe(true);
  });

  it("is not asked for when the phone was never woken: the person had the chat in front of them", async () => {
    const client = {};
    hub.presence.set(client, [conv], true);
    const forCards = () => to("/v1/push").filter((p) => String(p.id).startsWith("i-approval-")).length;
    const pushes = forCards();
    const clears = to("/v1/clear").length;
    await hub.runner.userMessage(conv, 'CALL hub_settings_update {"patch":{"digestTimes":["12:00"]}}', { channel: "web" });
    const a = await until(() => hub.approvals.list(["pending"])[0], "the card");
    await until(() => hub.attention.get(`approval:${a.id}`), "the item");
    hub.approvals.resolve(a.id, "deny", { via: "web" });
    await until(() => !hub.attention.get(`approval:${a.id}`), "the item to go");
    await idle();
    await new Promise((r) => setTimeout(r, 200));
    expect(forCards()).toBe(pushes);
    expect(to("/v1/clear")).toHaveLength(clears);
    hub.presence.set(client, [], false);
  });
});
