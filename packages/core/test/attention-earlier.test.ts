// "Earlier": what waited for the person and how it ended (attention-log.ts). The list of what waits is read from live
// state and keeps nothing; this is the short record of what left it, kept about a month and read-only for clients.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { freePort } from "@piomio/testkit";
import type { AttentionPast, Message } from "@piomio/shared";
import { Hub, loadConfig } from "../src/index.ts";
import { agentFromMarkdown } from "../src/agents.ts";
import { EARLIER_KEPT_MS, EARLIER_SHOWN } from "../src/attention-log.ts";
import { MAIN_TABLES } from "../src/cluster.ts";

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

describe("what waited earlier", () => {
  let hub: Hub;
  let conv = "";
  let get: (path: string) => Promise<Response>;

  const idle = () => until(() => !hub.runner.isRunning(conv), "the turn to end");
  const waits = (id: string) => until(() => hub.attention.get(id), `${id} to wait`);
  /** The record of an item that left the list. */
  const ended = (item: string) => until(() => hub.earlier.list().find((e) => e.item === item), `the record of ${item}`);
  const ask = (text: string, options: string[]): Message =>
    hub.store.addMessage({ conversationId: conv, role: "assistant", agentId: "desk", parts: [{ type: "text", text }, { type: "choices", options }], status: "complete" });
  const taint = () => {
    for (const s of hub.db.prepare("select id from sessions where conversation_id = ?").all(conv) as Array<{ id: string }>) hub.store.updateSession(s.id, { tainted: true });
  };
  const card = async () => {
    await idle();
    await hub.runner.userMessage(conv, 'CALL hub_settings_update {"patch":{"digestTimes":["11:00"]}}', { channel: "web" });
    const a = await until(() => hub.approvals.list(["pending"])[0], "the card");
    await waits(`approval:${a.id}`);
    return a;
  };

  beforeAll(async () => {
    const [port, consolePort, egressPort] = [await freePort(), await freePort(), await freePort()];
    const config = loadConfig(
      { PIOMIO_PORT: String(port), PIOMIO_DEVICES: "0", PIOMIO_CONSOLE_PORT: String(consolePort), PIOMIO_EGRESS_PORT: String(egressPort), TZ: "UTC" },
      { dataDir: mkdtempSync(join(tmpdir(), "piomio-attention-earlier-")), builtinPluginsDirs: [join(fixtures, "plugins")], builtinAgentsDir: join(fixtures, "agents") },
    );
    hub = new Hub(config);
    await hub.start();
    await until(() => hub.brains.has("fake@local"), "the fake brain");
    hub.saveAgent(agentFromMarkdown("desk", "---\nname: Desk\ndescription: Front desk\nbrains: [fake@local]\n---\nYou are Desk.", "user"), "user");
    hub.settings.update({ defaultAgent: "desk" });
    conv = hub.store.agentConversation("desk").id;
    const base = `http://127.0.0.1:${hub.config.port}`;
    const setup = await fetch(base + "/api/auth/setup", { method: "POST", headers: { "content-type": "application/json", origin: base }, body: JSON.stringify({ token: hub.auth.setupToken, password: "attention-test-pass" }) });
    const cookie = setup.headers.get("set-cookie")!.split(";")[0]!;
    get = (path) => fetch(base + path, { headers: { cookie } });
    await hub.runner.userMessage(conv, "hello", { channel: "web" });
    await idle();
    taint();
  });

  afterAll(async () => {
    await hub?.stop();
  });

  it("is empty while nothing has ended", async () => {
    expect(hub.earlier.list()).toEqual([]);
    expect(await (await get("/api/attention/earlier")).json()).toEqual({ entries: [] });
  });

  it("records an approval as allowed or denied, with where the answer came from, and as expired when nobody answered", async () => {
    const a = await card();
    hub.approvals.resolve(a.id, "approve", { via: "web" });
    expect(await ended(`approval:${a.id}`)).toMatchObject({ kind: "approval", agentId: "desk", title: a.summary, path: "/agent/desk", outcome: "allowed", via: "web", since: a.createdAt });

    const b = await card();
    hub.approvals.resolve(b.id, "deny", { via: "device" });
    expect(await ended(`approval:${b.id}`)).toMatchObject({ outcome: "denied", via: "phone" });

    const c = await card();
    hub.approvals.expire(c.id, "timeout");
    const gone = await ended(`approval:${c.id}`);
    expect(gone).toMatchObject({ outcome: "expired" });
    expect(gone.via).toBeUndefined();
    await idle();
  });

  it("records a question as answered, put away, or no longer asked", async () => {
    await idle();
    const tapped = ask("Tea or coffee?", ["Tea", "Coffee"]);
    await waits(`question:${tapped.id}`);
    await hub.runner.choose(tapped.id, 1, "telegram");
    expect(await ended(`question:${tapped.id}`)).toMatchObject({ kind: "question", title: "Tea or coffee?", outcome: "answered", via: "telegram" });
    await idle();

    const typed = ask("Window or aisle?", ["Window", "Aisle"]);
    await waits(`question:${typed.id}`);
    await hub.runner.userMessage(conv, "By the door", { channel: "app" });
    expect(await ended(`question:${typed.id}`)).toMatchObject({ outcome: "answered", via: "phone" });
    await idle();

    const away = ask("Book a taxi too?", ["Yes", "No"]);
    await waits(`question:${away.id}`);
    hub.runner.dismissChoices(away.id);
    const done = await ended(`question:${away.id}`);
    expect(done).toMatchObject({ outcome: "done" });
    expect(done.via).toBeUndefined();

    const passed = ask("Sugar?", ["Yes", "No"]);
    await waits(`question:${passed.id}`);
    hub.store.addMessage({ conversationId: conv, role: "assistant", agentId: "desk", parts: [{ type: "text", text: "I left it out." }], status: "complete" });
    expect(await ended(`question:${passed.id}`)).toMatchObject({ outcome: "withdrawn" });
  });

  it("records a question a turn stopped waiting on as timed out", async () => {
    await idle();
    const before = hub.store.listMessages(conv, { limit: 500 }).length;
    await hub.runner.userMessage(conv, "think SLOW", { channel: "web" });
    await until(() => hub.store.listMessages(conv, { limit: 500 }).slice(before).some((m) => m.role === "assistant"), "the turn to start");
    const session = hub.store.activeSession(conv, "desk")!.id;
    const answer = hub.runner.askPerson(conv, session, "Now or later?", ["Now", "Later"], 300);
    const held = await until(() => hub.attention.list().find((i) => i.kind === "question" && i.conversationId === conv), "the held question");
    await waits(held.id);
    expect(await answer).toBe("timeout");
    expect(await ended(held.id)).toMatchObject({ kind: "question", title: "Now or later?", outcome: "timed_out" });
    hub.runner.interrupt(conv);
    await idle();
    // It still stands under the finished reply: put away, that is how it ends there.
    await waits(held.id);
    hub.runner.dismissChoices(held.messageId!);
    await until(() => hub.earlier.list().find((e) => e.item === held.id && e.outcome === "done"), "the second record");
  });

  it("records a notification's question, a secret and a task's wait by how each ended", async () => {
    await idle();
    const n = await hub.notifier.notify({ level: "ask", title: "Order the antifreeze?", body: "The frost comes on Friday.", agentId: "desk" });
    await waits(`notice:${n.id}`);
    hub.notifier.markDone([n.id]);
    expect(await ended(`notice:${n.id}`)).toMatchObject({ kind: "notice", title: "Order the antifreeze?", outcome: "done" });

    const secret = hub.secrets.create({ vaultId: "test-key", title: "API key for tickets", conversationId: conv });
    await waits(`secret:${secret.id}`);
    hub.secrets.cancel(secret.id, "user");
    expect(await ended(`secret:${secret.id}`)).toMatchObject({ kind: "secret", outcome: "done" });

    const task = hub.store.createTask({ agentId: "desk", title: "Order the tickets", goal: "Order the tickets", background: true, createdBy: "user" });
    hub.store.updateTask(task.id, { status: "waiting_input", question: "Window or aisle?" });
    hub.bus.emit("task.updated", hub.store.getTask(task.id));
    await waits(`task:${task.id}`);
    hub.store.updateTask(task.id, { status: "running", question: undefined });
    hub.bus.emit("task.updated", hub.store.getTask(task.id));
    expect(await ended(`task:${task.id}`)).toMatchObject({ kind: "task", title: "Order the tickets", path: `/tasks/${task.id}`, outcome: "answered" });

    hub.store.updateTask(task.id, { status: "waiting_input", question: "Which date?" });
    hub.bus.emit("task.updated", hub.store.getTask(task.id));
    await until(() => hub.attention.list().find((i) => i.id === `task:${task.id}`), "the task to wait again");
    await new Promise((r) => setTimeout(r, 200));
    hub.runner.cancelTask(task.id);
    await until(() => hub.earlier.list().find((e) => e.item === `task:${task.id}` && e.outcome === "withdrawn"), "the cancelled task's record");
  });

  it("serves the newest first, a page of them, and forgets after a month", async () => {
    const { entries } = (await (await get("/api/attention/earlier")).json()) as { entries: AttentionPast[] };
    expect(entries.length).toBeGreaterThan(8);
    expect(entries.map((e) => e.endedAt)).toEqual(entries.map((e) => e.endedAt).sort().reverse());
    expect(entries[0]).toMatchObject({ kind: "task", outcome: "withdrawn" });
    expect(Object.keys(entries[0]!).sort()).toEqual(["agentId", "endedAt", "id", "item", "kind", "outcome", "path", "since", "title"]);

    const row = hub.db.prepare("insert into attention_log(id, item, kind, agent_id, conversation_id, title, path, outcome, via, since, ended_at) values (?,?,?,?,?,?,?,?,?,?,?)");
    const at = (ms: number) => new Date(Date.now() - ms).toISOString();
    row.run("al_old", "question:m_old", "question", "desk", conv, "An old one", "/agent/desk", "answered", null, at(EARLIER_KEPT_MS + 120_000), at(EARLIER_KEPT_MS + 60_000));
    for (let i = 0; i < EARLIER_SHOWN + 5; i++) row.run(`al_fill${i}`, `question:m_fill${i}`, "question", "desk", conv, `Filler ${i}`, "/agent/desk", "done", null, at(3_600_000 + i * 1000), at(3_000_000 + i * 1000));
    expect(hub.earlier.list()).toHaveLength(EARLIER_SHOWN);
    expect(hub.earlier.list(500).some((e) => e.id === "al_old")).toBe(true);
    // The next record sweeps what is past its month.
    const m = ask("One more?", ["Yes", "No"]);
    await waits(`question:${m.id}`);
    hub.runner.dismissChoices(m.id);
    await ended(`question:${m.id}`);
    expect(hub.earlier.list(500).some((e) => e.id === "al_old")).toBe(false);
  });

  it("goes with its agent, and every replica has it", () => {
    expect(MAIN_TABLES).toContainEqual({ name: "attention_log", pk: ["id"] });
    expect(hub.earlier.list(500).length).toBeGreaterThan(0);
    hub.bus.emit("agent.removed", { agentId: "desk" });
    expect(hub.earlier.list(500)).toEqual([]);
  });
});
