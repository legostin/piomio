// An agent's message that ends with quick replies nobody tapped is a question that waits for the person
// (attention.ts): it is in the one list while it stands last in its chat, leaves when it is answered or put away, and
// is never there twice. Its banner on the person's desktop carries the answer. Runs the scripted fake brain.
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { freePort } from "@piomio/testkit";
import type { AttentionItem, Message, MessagePart } from "@piomio/shared";
import { Hub, loadConfig } from "../src/index.ts";
import { agentFromMarkdown } from "../src/agents.ts";
import { askOf } from "../src/attention.ts";
import { DESKTOP_CLEAR_PREFIX, DESKTOP_NOTIFY_PREFIX } from "../src/push.ts";

const fixtures = join(import.meta.dirname, "fixtures");
const DAY = 24 * 3600_000;

async function until<T>(fn: () => T | undefined | false, what: string, timeoutMs = 15_000): Promise<T> {
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    const v = fn();
    if (v) return v as T;
    await new Promise((r) => setTimeout(r, 25));
  }
  throw new Error(`timed out waiting for ${what}`);
}
const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe("quick replies nobody tapped", () => {
  let hub: Hub;
  let conv = "";
  let post: (path: string, body: unknown) => Promise<Response>;
  const added: AttentionItem[] = [];
  const removed: AttentionItem[] = [];

  /** An agent's finished message with buttons under it, as show_choices leaves it. */
  const ask = (conversationId: string, text: string, options: string[], more: { parts?: MessagePart[]; status?: Message["status"]; quiet?: boolean; taskId?: string } = {}): Message =>
    hub.store.addMessage({
      conversationId,
      role: "assistant",
      agentId: "desk",
      parts: [...(more.parts ?? []), ...(text ? [{ type: "text" as const, text }] : []), { type: "choices", options }],
      status: more.status ?? "complete",
      ...(more.quiet ? { quiet: true } : {}),
      ...(more.taskId ? { taskId: more.taskId } : {}),
    });
  const chat = (title: string) => hub.store.createConversation({ kind: "chat", title, agentId: "desk" }).id;
  const item = (m: Message) => hub.attention.list().find((i) => i.id === `question:${m.id}`);
  const idle = (c = conv) => until(() => !hub.runner.isRunning(c), "the turn to end");

  beforeAll(async () => {
    const [port, consolePort, egressPort] = [await freePort(), await freePort(), await freePort()];
    const config = loadConfig(
      { PIOMIO_PORT: String(port), PIOMIO_DEVICES: "0", PIOMIO_CONSOLE_PORT: String(consolePort), PIOMIO_EGRESS_PORT: String(egressPort), TZ: "UTC" },
      { dataDir: mkdtempSync(join(tmpdir(), "piomio-attention-choices-")), builtinPluginsDirs: [join(fixtures, "plugins")], builtinAgentsDir: join(fixtures, "agents") },
    );
    hub = new Hub(config);
    await hub.start();
    await until(() => hub.brains.has("fake@local"), "the fake brain");
    for (const id of ["desk", "clerk"]) hub.saveAgent(agentFromMarkdown(id, `---\nname: ${id}\ndescription: Works here\nbrains: [fake@local]\n---\nYou are ${id}.`, "user"), "user");
    hub.settings.update({ defaultAgent: "desk" });
    conv = hub.store.agentConversation("desk").id;
    const { onAdded, onRemoved } = hub.attention;
    hub.attention.onAdded = (i) => (added.push(i), onAdded?.(i));
    hub.attention.onRemoved = (items) => (removed.push(...items), onRemoved?.(items));

    const base = `http://127.0.0.1:${hub.config.port}`;
    const setup = await fetch(base + "/api/auth/setup", { method: "POST", headers: { "content-type": "application/json", origin: base }, body: JSON.stringify({ token: hub.auth.setupToken, password: "attention-test-pass" }) });
    const cookie = setup.headers.get("set-cookie")!.split(";")[0]!;
    const { csrf } = (await (await fetch(base + "/api/bootstrap", { headers: { cookie } })).json()) as { csrf: string };
    post = (path, body) => fetch(base + path, { method: "POST", headers: { "content-type": "application/json", origin: base, cookie, "x-csrf": csrf }, body: JSON.stringify(body) });
  });

  afterAll(async () => {
    vi.restoreAllMocks();
    await hub?.stop();
  });

  it("are a question in the list while the message stands last in its chat", async () => {
    const m = ask(conv, "The 9:40 train is sold out.\n\nTake the 11:15 instead?", ["Yes", "No, look further"]);
    const q = await until(() => added.find((i) => i.id === `question:${m.id}`), "the question");
    expect(q).toMatchObject({ kind: "question", agentId: "desk", conversationId: conv, messageId: m.id, title: "Take the 11:15 instead?", body: "The 9:40 train is sold out.", options: ["Yes", "No, look further"], reply: true, path: "/agent/desk", createdAt: m.createdAt });
    expect(askOf(q)).toEqual({ kind: "choices", message: m.id, conversation: conv, options: ["Yes", "No, look further"] });
    expect(hub.attention.count()).toBe(1);

    // A tap takes it off the list: the buttons rest on the option, which is the person's message.
    expect((await post(`/api/messages/${m.id}/choose`, { index: 0 })).status).toBe(200);
    await until(() => removed.find((i) => i.id === q.id), "the answered question to go");
    expect(item(m)).toBeUndefined();
    await idle();
    // The agent's answer has no buttons: nothing waits.
    expect(hub.attention.list()).toEqual([]);
  });

  it("with no line that asks, the message's first line names it", () => {
    const c = chat("Plans");
    const m = ask(c, "Pick a plan:\n- Basic, $5\n- Pro, $12", ["Basic", "Pro"]);
    expect(item(m)).toMatchObject({ title: "Pick a plan:", body: "- Basic, $5\n- Pro, $12", path: `/chat/${c}` });
    const bare = ask(chat("Bare"), "", ["Morning", "Evening"]);
    expect(item(bare)).toMatchObject({ title: "Morning · Evening" });
    const bold = ask(chat("Bold"), "## Done with the draft\n\n- **Send it now?**", ["Send", "Wait"]);
    expect(item(bold)).toMatchObject({ title: "Send it now?", body: "## Done with the draft" });
    hub.runner.dismissChoices(bold.id);
    hub.runner.dismissChoices(m.id);
    hub.runner.dismissChoices(bare.id);
  });

  it("leave when the person writes in the chat after them", async () => {
    const m = ask(conv, "Window or aisle?", ["Window", "Aisle"]);
    const q = await until(() => added.find((i) => i.id === `question:${m.id}`), "the question");
    await hub.runner.userMessage(conv, "Either, by the door", { channel: "web" });
    await until(() => removed.find((i) => i.id === q.id), "the answered question to go");
    expect(item(m)).toBeUndefined();
    await idle();
  });

  it("leave with Done, for good, and the buttons still work", async () => {
    const m = ask(conv, "Shall I also book a taxi?", ["Yes", "No"]);
    const q = await until(() => added.find((i) => i.id === `question:${m.id}`), "the question");
    expect((await post(`/api/messages/${m.id}/dismiss`, {})).status).toBe(200);
    await until(() => removed.find((i) => i.id === q.id), "the dismissed question to go");
    expect(item(m)).toBeUndefined();
    expect(hub.store.getMessage(m.id)!.parts.find((p) => p.type === "choices")).toMatchObject({ dismissed: true });
    // Nothing is left to put away, and a message with no buttons has nothing either.
    expect((await post(`/api/messages/${m.id}/dismiss`, {})).status).toBe(409);
    expect((await post(`/api/messages/m_nothing/dismiss`, {})).status).toBe(409);
    // A later tap is still the person's answer.
    expect((await post(`/api/messages/${m.id}/choose`, { index: 1 })).status).toBe(200);
    expect(hub.store.getMessage(m.id)!.parts.find((p) => p.type === "choices")).toMatchObject({ chosen: 1 });
    await idle();
  });

  it("do not count while the message is being written, and do once it is finished", async () => {
    const c = chat("Slow");
    const m = ask(c, "Red or white?", ["Red", "White"], { status: "streaming" });
    hub.attention.refresh();
    expect(item(m)).toBeUndefined();
    hub.store.updateMessage(m.id, { status: "complete" });
    await until(() => added.find((i) => i.id === `question:${m.id}`), "the finished question");
    // A reply that failed asks nothing.
    hub.store.updateMessage(m.id, { status: "error" });
    await until(() => removed.find((i) => i.id === `question:${m.id}`), "the failed reply's question to go");
    expect(item(m)).toBeUndefined();
  });

  it("do not count in a quiet look, a task's thread, a setup chat or a message left days ago", () => {
    const quiet = ask(chat("Quiet"), "Shall I tidy the desktop?", ["Yes", "No"], { quiet: true });
    expect(item(quiet)).toBeUndefined();

    const task = hub.store.createTask({ agentId: "desk", title: "Order the tickets", goal: "Order the tickets", background: true, createdBy: "user" });
    const inThread = ask(task.conversationId, "Window or aisle?", ["Window", "Aisle"], { taskId: task.id });
    expect(item(inThread)).toBeUndefined();
    hub.store.updateTask(task.id, { status: "done" });

    const setup = hub.store.createConversation({ kind: "setup", purpose: "feed", title: "New channel", agentId: "desk" });
    expect(item(ask(setup.id, "How often?", ["Mornings", "Twice a day"]))).toBeUndefined();

    const c = chat("Old");
    const old = ask(c, "Renew the domain?", ["Yes", "No"]);
    expect(item(old)).toBeTruthy();
    hub.db.prepare("update messages set created_at = ? where id = ?").run(new Date(Date.now() - 4 * DAY).toISOString(), old.id);
    expect(item(old)).toBeUndefined();
    hub.db.prepare("update messages set created_at = ? where id = ?").run(new Date(Date.now() - 2 * DAY).toISOString(), old.id);
    expect(item(old)).toBeTruthy();
    hub.runner.dismissChoices(old.id);
  });

  it("do not count once the agent wrote again, and a line of the hub's own changes nothing", () => {
    const c = chat("Moved on");
    const m = ask(c, "Tea or coffee?", ["Tea", "Coffee"]);
    hub.store.addMessage({ conversationId: c, role: "system", parts: [{ type: "note", text: "The agent thinks with another brain now." }], status: "complete" });
    hub.store.addMessage({ conversationId: c, role: "assistant", agentId: "desk", parts: [{ type: "text", text: "Looking at the shelf" }], status: "streaming", quiet: true });
    expect(item(m)).toBeTruthy();
    const next = hub.store.addMessage({ conversationId: c, role: "assistant", agentId: "desk", parts: [{ type: "text", text: "I made tea meanwhile." }], status: "complete" });
    expect(item(m)).toBeUndefined();
    // Only the last message's buttons wait: the same chat never has two questions.
    const again = ask(c, "Sugar?", ["Yes", "No"]);
    expect(hub.attention.list().filter((i) => i.conversationId === c).map((i) => i.id)).toEqual([`question:${again.id}`]);
    hub.runner.dismissChoices(again.id);
    expect(next.id).toBeTruthy();
  });

  it("do not count in a group or with an agent that is in the archive", async () => {
    const g = hub.store.createConversation({ kind: "group", title: "Trip", agentId: "desk", members: ["desk", "clerk"] });
    const inGroup = ask(g.id, "Fly or drive?", ["Fly", "Drive"]);
    const q = await until(() => added.find((i) => i.id === `question:${inGroup.id}`), "the group's question");
    expect(q).toMatchObject({ conversationId: g.id, path: `/chat/${g.id}` });
    hub.archiveGroup(g.id, true, "user");
    await until(() => removed.find((i) => i.id === q.id), "the archived group's question to go");
    expect(item(inGroup)).toBeUndefined();
    hub.archiveGroup(g.id, false, "user");
    expect(item(inGroup)).toBeTruthy();
    hub.runner.dismissChoices(inGroup.id);

    const dialog = hub.store.agentConversation("clerk").id;
    const m = hub.store.addMessage({ conversationId: dialog, role: "assistant", agentId: "clerk", parts: [{ type: "text", text: "File the report?" }, { type: "choices", options: ["Yes", "No"] }], status: "complete" });
    await until(() => added.find((i) => i.id === `question:${m.id}`), "the clerk's question");
    hub.archiveAgent("clerk", true, {}, "user");
    await until(() => removed.find((i) => i.id === `question:${m.id}`), "the archived agent's question to go");
    expect(item(m)).toBeUndefined();
    hub.archiveAgent("clerk", false, {}, "user");
    hub.runner.dismissChoices(m.id);
  });

  it("are not listed again beside the card that already speaks for the message", async () => {
    // Everything asked earlier was answered or put away: the whole list is what this test put there.
    const mine = () => hub.attention.list();

    // A notification's question is the notifier's: one item while it waits, none once it is put away.
    const n = await hub.notifier.notify({ level: "ask", title: "Order the antifreeze?", body: "The frost comes on Friday.", agentId: "desk" });
    const card = await until(() => hub.store.listMessages(conv, { limit: 50 }).find((x) => x.parts.some((p) => p.type === "notification" && p.notificationId === n.id)), "the notification's card");
    hub.store.updateMessage(card.id, { parts: [...card.parts, { type: "choices", options: ["Order", "Later"] }] });
    expect(mine().map((i) => i.id)).toEqual([`notice:${n.id}`]);
    hub.notifier.markDone([n.id]);
    expect(mine()).toEqual([]);

    // A task that waits for the person and shows in the dialog under its line: the task's item speaks.
    const task = hub.store.createTask({ agentId: "desk", title: "Sign the form", goal: "Sign the form", background: true, createdBy: "user" });
    hub.store.updateTask(task.id, { status: "waiting_input", question: "Sign the form in Preview" });
    const line = ask(conv, "Sign the form in Preview", ["Done", "Skip it"], { parts: [{ type: "task", taskId: task.id }] });
    expect(mine().map((i) => i.id)).toEqual([`task:${task.id}`]);
    hub.store.updateTask(task.id, { status: "done", question: undefined });
    expect(mine().map((i) => i.id)).toEqual([`question:${line.id}`]);
    hub.runner.dismissChoices(line.id);

    // A secret card in the same message: the secret's item speaks.
    const secret = hub.secrets.create({ vaultId: "test-key", title: "API key for tickets", conversationId: conv });
    const withCard = ask(conv, "Paste the key, or skip it?", ["Skip"], { parts: [{ type: "secret_request", requestId: secret.id, vaultId: "test-key", title: "API key for tickets", status: "pending" }] });
    expect(mine().map((i) => i.id)).toEqual([`secret:${secret.id}`]);
    hub.runner.dismissChoices(withCard.id);
    hub.secrets.cancel(secret.id, "user");
  });

  it("stay one item for a question a turn is held on, and keep waiting when the turn went on without an answer", async () => {
    await idle();
    const before = hub.store.listMessages(conv, { limit: 500 }).length;
    await hub.runner.userMessage(conv, "think SLOW", { channel: "web" });
    await until(() => hub.store.listMessages(conv, { limit: 500 }).slice(before).some((m) => m.role === "assistant"), "the turn to start");
    const session = hub.store.activeSession(conv, "desk")!.id;
    const answer = hub.runner.askPerson(conv, session, "Tea or coffee?", ["Tea", "Coffee"], 400);
    const held = await until(() => hub.attention.list().find((i) => i.kind === "question" && i.conversationId === conv), "the held question");
    expect(hub.attention.list().filter((i) => i.conversationId === conv)).toHaveLength(1);
    expect(await answer).toBe("timeout");
    hub.runner.interrupt(conv);
    await idle();
    // Nobody answered in time and the turn ended: the question still stands under the reply, with the same id.
    const still = await until(() => hub.attention.list().find((i) => i.conversationId === conv), "the question after the turn");
    expect(still).toMatchObject({ id: held.id, kind: "question", options: ["Tea", "Coffee"], messageId: held.messageId });
    expect(hub.attention.list().filter((i) => i.conversationId === conv)).toHaveLength(1);
    hub.runner.dismissChoices(held.messageId!);
    await until(() => !hub.attention.list().some((i) => i.conversationId === conv), "the question to go");
  });

  it("put a held question away with Done while its turn still waits", async () => {
    const before = hub.store.listMessages(conv, { limit: 500 }).length;
    await hub.runner.userMessage(conv, "think SLOW", { channel: "web" });
    await until(() => hub.store.listMessages(conv, { limit: 500 }).slice(before).some((m) => m.role === "assistant"), "the turn to start");
    const session = hub.store.activeSession(conv, "desk")!.id;
    const answer = hub.runner.askPerson(conv, session, "Now or later?", ["Now", "Later"], 10_000);
    const held = await until(() => hub.attention.list().find((i) => i.kind === "question" && i.conversationId === conv), "the held question");
    expect(hub.runner.dismissChoices(held.messageId!)).toBe(true);
    expect(hub.attention.list().filter((i) => i.conversationId === conv)).toEqual([]);
    // The turn itself still takes the answer.
    await hub.runner.choose(held.messageId!, 1, "web");
    expect(await answer).toMatchObject({ text: "Later", choice: 1 });
    hub.runner.interrupt(conv);
    await idle();
  });

  it("come from a turn that called show_choices, once it ended", async () => {
    await idle();
    await hub.runner.userMessage(conv, 'CALL show_choices {"options":["Mornings","Evenings"]}', { channel: "web" });
    const q = await until(() => hub.attention.list().find((i) => i.kind === "question" && i.conversationId === conv), "the question");
    expect(q).toMatchObject({ options: ["Mornings", "Evenings"], reply: true });
    expect(hub.store.getMessage(q.messageId!)).toMatchObject({ status: "complete", role: "assistant" });
    hub.runner.dismissChoices(q.messageId!);
  });

  describe("on the person's desktop", () => {
    const notes: Array<{ id: string; ask?: unknown }> = [];
    const lines: string[] = [];
    const cleared = () => lines.filter((l) => l.startsWith(DESKTOP_CLEAR_PREFIX)).flatMap((l) => (JSON.parse(l.slice(DESKTOP_CLEAR_PREFIX.length)) as { ids: string[] }).ids);
    const banners = () => lines.filter((l) => l.startsWith(DESKTOP_NOTIFY_PREFIX)).map((l) => JSON.parse(l.slice(DESKTOP_NOTIFY_PREFIX.length)) as { id: string; ask?: unknown });

    beforeAll(async () => {
      await idle();
      vi.spyOn(hub.pushes, "send").mockImplementation(async (n) => void notes.push(n as { id: string; ask?: unknown }));
      const write = process.stdout.write.bind(process.stdout);
      vi.spyOn(process.stdout, "write").mockImplementation(((chunk: unknown, ...rest: unknown[]) => {
        if (typeof chunk === "string" && chunk.startsWith("\u001epiomio-")) return lines.push(chunk), true;
        return (write as (...a: unknown[]) => boolean)(chunk, ...rest);
      }) as typeof process.stdout.write);
      hub.config.desktopNotify = true;
    });

    it("the message's banner takes the answer, once, and goes when the question is answered", async () => {
      const m = ask(conv, "Tea or coffee?", ["Tea", "Coffee"]);
      const want = { kind: "choices", message: m.id, conversation: conv, options: ["Tea", "Coffee"] };
      expect(banners().filter((b) => b.id === m.id)).toEqual([expect.objectContaining({ id: m.id, ask: want })]);
      await until(() => added.find((i) => i.id === `question:${m.id}`), "the question");
      await pause(300);
      // One banner and one push for the message: the list's item says nothing of its own.
      expect(banners().filter((b) => b.id === m.id || b.id === `question:${m.id}`)).toHaveLength(1);
      expect(notes.filter((n) => n.id === m.id || n.id === `question:${m.id}`)).toHaveLength(1);

      // Answered from the banner: the tap is the person's message, and the banner is taken down.
      await hub.desktopAnswer({ id: m.id, action: "choose", ask: want as never, index: 1 });
      expect(hub.store.getMessage(m.id)!.parts.find((p) => p.type === "choices")).toMatchObject({ chosen: 1 });
      await until(() => cleared().includes(m.id), "the banner to be cleared");
      await idle();
    });

    it("a typed reply from the banner answers it too", async () => {
      const m = ask(conv, "Window or aisle?", ["Window", "Aisle"]);
      const q = await until(() => added.find((i) => i.id === `question:${m.id}`), "the question");
      await hub.desktopAnswer({ id: m.id, action: "reply", ask: askOf(q)!, text: "The one by the door" });
      await until(() => removed.find((i) => i.id === q.id), "the answered question to go");
      expect(hub.store.listMessages(conv, { limit: 5 }).some((x) => x.role === "user" && x.parts.some((p) => p.type === "text" && p.text === "The one by the door"))).toBe(true);
      await idle();
    });

    it("nothing pops for the chat the person is looking at", async () => {
      const client = {};
      hub.presence.set(client, [conv], true);
      const m = ask(conv, "Sugar?", ["Yes", "No"]);
      await until(() => added.find((i) => i.id === `question:${m.id}`), "the question");
      await pause(200);
      expect(banners().filter((b) => b.id === m.id || b.id === `question:${m.id}`)).toEqual([]);
      expect(notes.filter((n) => n.id === m.id || n.id === `question:${m.id}`)).toEqual([]);
      hub.presence.drop(client);
      hub.runner.dismissChoices(m.id);
    });
  });
});
