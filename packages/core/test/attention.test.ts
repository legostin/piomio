// What waits for the person is one list (attention.ts): approval cards, questions a turn is held on, tasks that wait
// for them and secrets to type. An item is there while it waits and gone once answered; a new one reaches the person
// at once unless they have its chat in front of them. Runs the scripted fake brain (test/fixtures/plugins/fakebrain).
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { freePort } from "@piomio/testkit";
import type { AttentionItem } from "@piomio/shared";
import { Hub, loadConfig } from "../src/index.ts";
import { agentFromMarkdown } from "../src/agents.ts";
import { askOf, attentionNote, Presence, PRESENCE_TTL_MS } from "../src/attention.ts";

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

describe("what waits for the person", () => {
  let hub: Hub;
  let conv = "";
  const added: AttentionItem[] = [];
  const removed: AttentionItem[] = [];
  const counts: number[] = [];

  const kinds = () => hub.attention.list().map((i) => i.kind);
  const idle = () => until(() => !hub.runner.isRunning(conv), "the turn to end");
  const taint = () => {
    for (const s of hub.db.prepare("select id from sessions where conversation_id = ?").all(conv) as Array<{ id: string }>) hub.store.updateSession(s.id, { tainted: true });
  };

  beforeAll(async () => {
    const [port, consolePort, egressPort] = [await freePort(), await freePort(), await freePort()];
    const config = loadConfig(
      { PIOMIO_PORT: String(port), PIOMIO_DEVICES: "0", PIOMIO_CONSOLE_PORT: String(consolePort), PIOMIO_EGRESS_PORT: String(egressPort), TZ: "UTC" },
      { dataDir: mkdtempSync(join(tmpdir(), "piomio-attention-")), builtinPluginsDirs: [join(fixtures, "plugins")], builtinAgentsDir: join(fixtures, "agents") },
    );
    hub = new Hub(config);
    await hub.start();
    await until(() => hub.brains.has("fake@local"), "the fake brain");
    hub.saveAgent(agentFromMarkdown("desk", "---\nname: Desk\ndescription: Front desk\nbrains: [fake@local]\n---\nYou are Desk.", "user"), "user");
    hub.settings.update({ defaultAgent: "desk" });
    conv = hub.store.agentConversation("desk").id;
    // The hub's own listeners stay: these only watch what they are told.
    const { onAdded, onRemoved } = hub.attention;
    hub.attention.onAdded = (i) => (added.push(i), onAdded?.(i));
    hub.attention.onRemoved = (items) => (removed.push(...items), onRemoved?.(items));
    hub.bus.on("attention.changed", (e) => counts.push(e.count));
  });

  afterAll(async () => {
    await hub?.stop();
  });

  it("is empty when nothing waits", () => {
    expect(hub.attention.list()).toEqual([]);
    expect(hub.attention.count()).toBe(0);
  });

  it("lists an approval card while it is pending, and drops it once answered", async () => {
    await hub.runner.userMessage(conv, "hello", { channel: "web" });
    await idle();
    taint();
    await hub.runner.userMessage(conv, 'CALL hub_settings_update {"patch":{"digestTimes":["11:00"]}}', { channel: "web" });
    const a = await until(() => hub.approvals.list(["pending"])[0], "the card");
    const item = await until(() => added.find((i) => i.id === `approval:${a.id}`), "the item");
    expect(item).toMatchObject({ kind: "approval", agentId: "desk", conversationId: conv, path: "/agent/desk", title: a.summary, approval: { id: a.id } });
    expect(hub.attention.count()).toBe(1);
    expect(counts.at(-1)).toBe(1);
    expect(askOf(item)).toEqual({ kind: "approval", approval: a.id });
    expect(attentionNote(item, () => "Desk")).toMatchObject({ id: item.id, kind: "approval", title: "Desk", body: a.summary, path: "/agent/desk", ask: { kind: "approval", approval: a.id } });

    hub.approvals.resolve(a.id, "deny", { via: "web" });
    await until(() => removed.find((i) => i.id === item.id), "the item to go");
    expect(hub.attention.list()).toEqual([]);
    expect(counts.at(-1)).toBe(0);
    await idle();
  });

  it("lists a question a turn is held on, with its quick replies, until it is answered", async () => {
    const before = hub.store.listMessages(conv, { limit: 500 }).length;
    await hub.runner.userMessage(conv, "think SLOW", { channel: "web" });
    await until(() => hub.store.listMessages(conv, { limit: 500 }).slice(before).some((m) => m.role === "assistant"), "the turn to start");
    const session = hub.store.activeSession(conv, "desk")!.id;
    const answer = hub.runner.askPerson(conv, session, "Tea or coffee?\n\nBoth are fresh.", ["Tea", "Coffee"], 10_000);
    const item = await until(() => added.find((i) => i.kind === "question"), "the question");
    expect(item).toMatchObject({ conversationId: conv, title: "Tea or coffee?", body: "Both are fresh.", options: ["Tea", "Coffee"], reply: true, path: "/agent/desk" });
    expect(item.messageId).toBeTruthy();
    expect(askOf(item)).toEqual({ kind: "choices", message: item.messageId, conversation: conv, options: ["Tea", "Coffee"] });
    expect(kinds()).toEqual(["question"]);

    // The banner's answer on the person's desktop is the same tap.
    await hub.desktopAnswer({ id: item.id, action: "choose", ask: askOf(item)!, index: 1 });
    expect(await answer).toMatchObject({ text: "Coffee", choice: 1 });
    await until(() => removed.find((i) => i.id === item.id), "the question to go");
    expect(hub.attention.list()).toEqual([]);
    hub.runner.interrupt(conv);
    await idle();
  });

  it("lists a task that waits for the person, and a secret to type, the oldest first", async () => {
    const task = hub.store.createTask({ agentId: "desk", title: "Order the tickets", goal: "Order the tickets", background: true, createdBy: "user" });
    hub.store.updateTask(task.id, { status: "waiting_input", question: "Window or aisle?" });
    hub.bus.emit("task.updated", hub.store.getTask(task.id));
    const waiting = await until(() => added.find((i) => i.id === `task:${task.id}`), "the task");
    expect(waiting).toMatchObject({ kind: "task", title: "Order the tickets", body: "Window or aisle?", path: `/tasks/${task.id}`, reply: true });
    expect(askOf(waiting)).toEqual({ kind: "reply", conversation: task.conversationId });

    const secret = hub.secrets.create({ vaultId: "test-key", title: "API key for tickets", conversationId: conv });
    const typed = await until(() => added.find((i) => i.id === `secret:${secret.id}`), "the secret");
    expect(typed).toMatchObject({ kind: "secret", title: "API key for tickets", conversationId: conv });
    expect(askOf(typed)).toBeUndefined();
    expect(kinds()).toEqual(["task", "secret"]);

    // A question for the agent that started the task is not the person's.
    hub.store.updateTask(task.id, { status: "done", question: undefined });
    hub.bus.emit("task.updated", hub.store.getTask(task.id));
    await until(() => removed.find((i) => i.id === waiting.id), "the task to go");
    expect(kinds()).toEqual(["secret"]);
  });

  it("serves the list and its count to the clients", async () => {
    const base = `http://127.0.0.1:${hub.config.port}`;
    const setup = await fetch(base + "/api/auth/setup", { method: "POST", headers: { "content-type": "application/json", origin: base }, body: JSON.stringify({ token: hub.auth.setupToken, password: "attention-test-pass" }) });
    const cookie = setup.headers.get("set-cookie")!.split(";")[0]!;
    const list = (await (await fetch(base + "/api/attention", { headers: { cookie } })).json()) as { items: AttentionItem[] };
    expect(list.items.map((i) => i.kind)).toEqual(["secret"]);
    const boot = (await (await fetch(base + "/api/bootstrap", { headers: { cookie } })).json()) as { attention: number };
    expect(boot.attention).toBe(1);
    // The plain banners said lately, for a desktop app's page that was away: to who is signed in only.
    const said = hub.store.addMessage({ conversationId: conv, role: "assistant", status: "complete", agentId: "desk", parts: [{ type: "text", text: "The tickets are ordered." }] });
    expect((await fetch(base + "/api/banners/recent")).status).toBe(401);
    const recent = (await (await fetch(base + "/api/banners/recent", { headers: { cookie } })).json()) as { banners: Array<{ id: string; body: string }> };
    expect(recent.banners.filter((b) => b.id === said.id)).toEqual([expect.objectContaining({ body: "The tickets are ordered.", path: "/agent/desk" })]);
  });

  it("keeps a notification's question while it is only seen, until it is answered or dismissed", async () => {
    const notice = (id: string) => hub.attention.list().find((i) => i.id === `notice:${id}`);
    const base = `http://127.0.0.1:${hub.config.port}`;
    const login = await fetch(base + "/api/auth/login", { method: "POST", headers: { "content-type": "application/json", origin: base }, body: JSON.stringify({ password: "attention-test-pass" }) });
    const cookie = login.headers.get("set-cookie")!.split(";")[0]!;
    const { csrf } = (await (await fetch(base + "/api/bootstrap", { headers: { cookie } })).json()) as { csrf: string };
    const post = (path: string, body: unknown) => fetch(base + path, { method: "POST", headers: { "content-type": "application/json", origin: base, cookie, "x-csrf": csrf }, body: JSON.stringify(body) });

    const q = await hub.notifier.notify({ level: "ask", title: "Order the antifreeze?", body: "The frost comes on Friday.", agentId: "desk" });
    const item = await until(() => added.find((i) => i.id === `notice:${q.id}`), "the notice");
    expect(item).toMatchObject({ kind: "notice", title: "Order the antifreeze?", conversationId: conv, reply: true });
    expect(hub.notifier.inbox().questions.map((e) => e.id)).toContain(q.id);
    const unread = hub.notifier.unreadCount();

    // Seen in the Inbox, and in its chat: read, so the unread count goes down, and still waiting.
    expect((await post("/api/inbox/read", { ids: [q.id] })).status).toBe(200);
    expect((await post(`/api/conversations/${conv}/read`, {})).status).toBe(200);
    expect(hub.notifier.unreadCount()).toBeLessThan(unread);
    hub.attention.refresh();
    expect(notice(q.id)).toBeTruthy();
    const seen = hub.notifier.inbox();
    expect(seen.questions.find((e) => e.id === q.id)).toMatchObject({ unread: false });
    expect(seen.entries.map((e) => e.id)).not.toContain(q.id);

    // Dismissed: it leaves the list on every device, and is listed by its time.
    const done = await post("/api/inbox/done", { ids: [q.id] });
    expect(done.status).toBe(200);
    await until(() => removed.find((i) => i.id === item.id), "the dismissed notice to go");
    expect(notice(q.id)).toBeUndefined();
    const after = hub.notifier.inbox();
    expect(after.questions.map((e) => e.id)).not.toContain(q.id);
    expect(after.entries.map((e) => e.id)).toContain(q.id);
    expect((await post("/api/inbox/done", { ids: "x" })).status).toBe(400);

    // Answered in its chat: the person's words after the question take it off the list.
    await new Promise((r) => setTimeout(r, 5));
    const second = await hub.notifier.notify({ level: "ask", title: "Book the tyre change?", body: "", agentId: "desk" });
    await until(() => added.find((i) => i.id === `notice:${second.id}`), "the second notice");
    await new Promise((r) => setTimeout(r, 5));
    await hub.runner.userMessage(conv, "Yes, book it", { channel: "web" });
    await until(() => removed.find((i) => i.id === `notice:${second.id}`), "the answered notice to go");
    expect(hub.notifier.inbox().questions.map((e) => e.id)).not.toContain(second.id);
    await idle();
  });

  it("takes a question that spoke for a task's wait off the list once the task goes on", async () => {
    const task = hub.store.createTask({ agentId: "desk", title: "Sign the form", goal: "Sign the form", background: true, createdBy: "user" });
    hub.store.updateTask(task.id, { status: "waiting_input", question: "Sign the form in Preview" });
    hub.bus.emit("task.updated", hub.store.getTask(task.id));
    await until(() => added.find((i) => i.id === `task:${task.id}`), "the task");
    const q = await hub.notifier.notify({ level: "ask", title: "Sign the form in Preview", body: "MacBook: Preview", agentId: "desk", taskId: task.id });
    hub.notifier.markInboxRead([q.id]);
    hub.attention.refresh();
    // The task speaks for both while it waits.
    expect(hub.attention.list().filter((i) => i.taskId === task.id).map((i) => i.kind)).toEqual(["task"]);
    hub.store.updateTask(task.id, { status: "running", question: undefined });
    hub.bus.emit("task.updated", hub.store.getTask(task.id));
    await until(() => removed.find((i) => i.id === `task:${task.id}`), "the task to go on");
    expect(hub.attention.list().filter((i) => i.taskId === task.id)).toEqual([]);
    expect(hub.notifier.inbox().questions.map((e) => e.id)).not.toContain(q.id);
    hub.store.updateTask(task.id, { status: "done" });
  });
});

describe("the chats in front of the person", () => {
  it("are the ones a focused client shows, until it looks away or goes", () => {
    const p = new Presence();
    const [a, b] = [{}, {}];
    p.set(a, ["c1", "c2"], true);
    p.set(b, ["c3"], false);
    expect(p.watching("c1")).toBe(true);
    expect(p.watching("c2")).toBe(true);
    expect(p.watching("c3")).toBe(false);
    expect(p.watching(undefined)).toBe(false);
    p.set(a, ["c1"], false);
    expect(p.watching("c1")).toBe(false);
    p.set(b, ["c3", 7, "x".repeat(300)], true);
    expect(p.watching("c3")).toBe(true);
    p.drop(b);
    expect(p.watching("c3")).toBe(false);
    p.set(a, "c1", true);
    expect(p.watching("c1")).toBe(false);
  });

  it("stop counting once a client has not said so for a few minutes, and count again when it does", () => {
    let now = Date.parse("2026-12-12T10:00:00Z");
    const p = new Presence(() => now);
    const [page, other] = [{}, {}];
    p.set(page, ["c1"], true);
    now += PRESENCE_TTL_MS - 1;
    expect(p.watching("c1")).toBe(true);
    // The page went silent (it froze, its computer sleeps with the socket still up): nobody is known to look.
    now += 2;
    expect(p.watching("c1")).toBe(false);
    // Another client that still reports keeps its own chats, and only those.
    p.set(other, ["c2"], true);
    expect(p.watching("c2")).toBe(true);
    expect(p.watching("c1")).toBe(false);
    // The page says so again (its heartbeat, the person's next input): it counts from that moment.
    p.set(page, ["c1"], true);
    expect(p.watching("c1")).toBe(true);
    now += PRESENCE_TTL_MS + 1;
    expect(p.watching("c1")).toBe(false);
    expect(p.watching("c2")).toBe(false);
  });
});
