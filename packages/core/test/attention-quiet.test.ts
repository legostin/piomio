// Quiet rows, "Later" and bursts in the list of what waits for the person (attention.ts, attention-burst.ts):
// - an action auto mode stopped, after which the agent did nothing else, stands in the list with no banner and no
//   push until it is allowed, put away, or the chat goes on; a long wait for a brain is shown and not counted;
// - "Later" takes an item out of the list and its counts until its time, then it is back, told once without a sound;
//   what it waits for goes on meanwhile, and "Earlier" gets its row when it really ends;
// - several cards one task asks in a row are told of once: the first at once, the rest together;
// - a background run that fails leaves a quiet row in the Inbox, which goes once the run goes through.
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { freePort } from "@piomio/testkit";
import type { AttentionItem, AttentionView, OutboundMessage } from "@piomio/shared";
import { Hub, loadConfig } from "../src/index.ts";
import { agentFromMarkdown } from "../src/agents.ts";
import { nextLocalTime, STALL_AFTER_MS } from "../src/attention.ts";
import { Bursts, BurstNotes, burstNote } from "../src/attention-burst.ts";

const fixtures = join(import.meta.dirname, "fixtures");
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function until<T>(fn: () => T | undefined | false, what: string, timeoutMs = 15_000): Promise<T> {
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    const v = fn();
    if (v) return v as T;
    await sleep(25);
  }
  throw new Error(`timed out waiting for ${what}`);
}

describe("bursts (unit)", () => {
  it("tells of the first at once and hands the followers over together when the time is up", async () => {
    vi.useFakeTimers();
    try {
      const flushed: string[][] = [];
      const b = new Bursts<string>({ windowMs: () => 1000, flush: (held) => flushed.push(held) });
      expect(b.take("task1", "a")).toBe(true);
      expect(b.take("task1", "b")).toBe(false);
      expect(b.take("task2", "x")).toBe(true);
      expect(b.take("task1", "c")).toBe(false);
      vi.advanceTimersByTime(999);
      expect(flushed).toEqual([]);
      vi.advanceTimersByTime(2);
      // The burst with followers is flushed; the one with none says nothing more.
      expect(flushed).toEqual([["b", "c"]]);
      // The next card opens a new burst.
      expect(b.take("task1", "d")).toBe(true);
      expect(b.take("task1", "e")).toBe(false);
      b.stop();
      vi.advanceTimersByTime(5000);
      expect(flushed).toEqual([["b", "c"]]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("keeps a burst's note for the phones, and says which banner goes once its cards did", () => {
    const item = (id: string): AttentionItem => ({ id, kind: "approval", agentId: "desk", conversationId: "c1", taskId: "t1", title: id, createdAt: "2026-12-12T10:00:00.000Z", path: "/tasks/t1" });
    const note = burstNote([item("approval:a2"), item("approval:a3")], () => "Desk", "2 more requests wait for your answer");
    expect(note).toMatchObject({ id: "burst:approval:a2", kind: "question", title: "Desk", body: "2 more requests wait for your answer", path: "/tasks/t1", conversationId: "c1", taskId: "t1" });
    expect(note.ask).toBeUndefined();
    const notes = new BurstNotes();
    notes.add(note, [item("approval:a2"), item("approval:a3")]);
    expect(notes.get(note.id)).toEqual(note);
    expect(notes.left(["approval:a2"])).toEqual([]);
    expect(notes.left(["approval:a3", "approval:zz"])).toEqual([note.id]);
    expect(notes.left(["approval:a3"])).toEqual([]);
    expect(notes.get(note.id)).toEqual(note);
  });

  it("finds the next morning by the hub's clock", () => {
    const from = Date.parse("2026-12-12T21:30:00.000Z");
    expect(new Date(nextLocalTime("08:00", "UTC", from)).toISOString()).toBe("2026-12-13T08:00:00.000Z");
    // 08:00 in Almaty (UTC+5) is 03:00 UTC.
    expect(new Date(nextLocalTime("08:00", "Asia/Almaty", from)).toISOString()).toBe("2026-12-13T03:00:00.000Z");
    // Asked at that very minute: the next day's.
    expect(new Date(nextLocalTime("08:00", "UTC", Date.parse("2026-12-12T08:00:20.000Z"))).toISOString()).toBe("2026-12-13T08:00:00.000Z");
  });
});

describe("quiet rows, Later and bursts (integration)", () => {
  let hub: Hub;
  let conv = "";
  let base = "";
  let cookie = "";
  let csrf = "";
  const added: Array<{ item: AttentionItem; back: boolean }> = [];
  const removed: AttentionItem[] = [];
  const counts: number[] = [];
  /** What went to the phones and the channels. */
  const pushed: Array<{ id: string; silent: boolean }> = [];
  const sent: OutboundMessage[] = [];

  const ids = () => hub.attention.list().map((i) => i.id);
  const earlier = (item: string) => hub.earlier.list(500).filter((e) => e.item === item);
  const call = (method: string, path: string, body?: unknown) =>
    fetch(base + path, { method, headers: { ...(body === undefined ? {} : { "content-type": "application/json" }), origin: base, cookie, "x-csrf": csrf }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
  /** An approval card: asked in the agent's chat, or by a task in its own thread. */
  const card = (summary: string, task?: { id: string; conversationId: string }) =>
    hub.approvals.create({ sessionId: "s_test", conversationId: task?.conversationId ?? conv, ...(task ? { taskId: task.id } : {}), agentId: "desk", tool: "hub_settings_update", input: { summary }, summary, effect: "local-write", tainted: false });
  const stop = (summary: string, conversationId = conv) =>
    hub.approvals.block({ sessionId: "s_test", conversationId, agentId: "desk", tool: "shell_run", input: { summary }, summary, effect: "external", tainted: false, auto: { rule: "money", reason: "It would spend money" } });
  const clear = async () => {
    for (const a of hub.approvals.list(["pending"], 500)) hub.approvals.resolve(a.id, "deny", { via: "web" });
    hub.attention.bringBack();
    hub.attention.refresh();
    await sleep(200);
    hub.attention.refresh();
  };

  beforeAll(async () => {
    const [port, consolePort, egressPort] = [await freePort(), await freePort(), await freePort()];
    const config = loadConfig(
      { PIOMIO_PORT: String(port), PIOMIO_DEVICES: "0", PIOMIO_CONSOLE_PORT: String(consolePort), PIOMIO_EGRESS_PORT: String(egressPort), TZ: "UTC" },
      { dataDir: mkdtempSync(join(tmpdir(), "piomio-attention-quiet-")), builtinPluginsDirs: [join(fixtures, "plugins")], builtinAgentsDir: join(fixtures, "agents") },
    );
    hub = new Hub(config);
    await hub.start();
    await until(() => hub.brains.has("fake@local"), "the fake brain");
    hub.saveAgent(agentFromMarkdown("desk", "---\nname: Desk\ndescription: Front desk\nbrains: [fake@local]\n---\nYou are Desk.", "user"), "user");
    hub.settings.update({ defaultAgent: "desk", quietHours: { enabled: false, start: "23:00", end: "08:00" } });
    conv = hub.store.agentConversation("desk").id;
    const { onAdded, onRemoved } = hub.attention;
    hub.attention.onAdded = (item, o) => (added.push({ item, back: !!o?.back }), onAdded?.(item, o));
    hub.attention.onRemoved = (items) => (removed.push(...items), onRemoved?.(items));
    hub.bus.on("attention.changed", (e) => counts.push(e.count));
    hub.pushes.send = async (n, o) => void pushed.push({ id: n.id, silent: o.silent });
    hub.channels.broadcast = async (m) => void sent.push(m);
    base = `http://127.0.0.1:${hub.config.port}`;
    const setup = await fetch(base + "/api/auth/setup", { method: "POST", headers: { "content-type": "application/json", origin: base }, body: JSON.stringify({ token: hub.auth.setupToken, password: "attention-quiet-pass" }) });
    cookie = setup.headers.get("set-cookie")!.split(";")[0]!;
    csrf = ((await (await fetch(base + "/api/bootstrap", { headers: { cookie } })).json()) as { csrf: string }).csrf;
  });

  afterAll(async () => {
    await hub?.stop();
  });

  beforeEach(async () => {
    await clear();
    added.length = removed.length = counts.length = pushed.length = sent.length = 0;
  });

  describe("Later", () => {
    it("takes an item out of the list and its counts on every device, and brings it back when its time comes", async () => {
      const a = card("Change the digest time");
      const id = `approval:${a.id}`;
      await until(() => added.find((x) => x.item.id === id), "the card");
      expect(hub.attention.count()).toBe(1);

      const r = await call("POST", `/api/attention/${encodeURIComponent(id)}/later`, {});
      expect(r.status).toBe(200);
      const { until: at } = (await r.json()) as { until: string };
      // An hour by default.
      expect(Date.parse(at) - Date.now()).toBeGreaterThan(59 * 60_000);
      expect(Date.parse(at) - Date.now()).toBeLessThanOrEqual(60 * 60_000);
      expect(ids()).toEqual([]);
      expect(hub.attention.count()).toBe(0);
      expect(counts.at(-1)).toBe(0);
      // Its banners go with it; the card itself still waits, and nothing is recorded as ended.
      expect(removed.map((i) => i.id)).toEqual([id]);
      expect(hub.approvals.get(a.id)!.status).toBe("pending");
      expect(earlier(id)).toEqual([]);
      const view = (await (await call("GET", "/api/attention")).json()) as AttentionView;
      expect(view.items).toEqual([]);
      expect(view.later).toMatchObject([{ item: { id, kind: "approval" }, until: at }]);
      expect(((await (await call("GET", "/api/bootstrap")).json()) as { attention: number }).attention).toBe(0);
      // Put off already: there is nothing in the list to put off again.
      expect((await call("POST", `/api/attention/${encodeURIComponent(id)}/later`, {})).status).toBe(404);

      // Its time comes: back in the list, told once and without a sound.
      pushed.length = 0;
      hub.db.prepare("update attention_later set until = ? where item = ?").run(new Date(Date.now() - 1000).toISOString(), id);
      hub.attention.refresh();
      expect(ids()).toEqual([id]);
      expect(hub.attention.count()).toBe(1);
      expect(added.at(-1)).toMatchObject({ item: { id }, back: true });
      expect(pushed).toEqual([{ id, silent: true }]);
      expect(hub.db.prepare("select count(*) as n from attention_later").get()).toEqual({ n: 0 });
      hub.attention.refresh();
      expect(pushed.length).toBe(1);
    });

    it("offers the morning: when quiet hours end", async () => {
      const a = card("Until the morning");
      const id = `approval:${a.id}`;
      await until(() => ids().includes(id), "the card");
      const r = await call("POST", `/api/attention/${encodeURIComponent(id)}/later`, { until: "morning" });
      const { until: at } = (await r.json()) as { until: string };
      // The hub's clock is UTC here and quiet hours end at 08:00.
      expect(at.slice(11)).toBe("08:00:00.000Z");
      expect(Date.parse(at)).toBeGreaterThan(Date.now());
      expect(Date.parse(at) - Date.now()).toBeLessThanOrEqual(24 * 3600_000 + 60_000);
      expect((await call("POST", `/api/attention/${encodeURIComponent(id)}/later`, { until: "next year" })).status).toBe(400);

      // "Bring back": everything that was put off waits again, now.
      expect(((await (await call("DELETE", "/api/attention/later")).json()) as { back: boolean }).back).toBe(true);
      expect(ids()).toEqual([id]);
      expect(((await (await call("DELETE", "/api/attention/later")).json()) as { back: boolean }).back).toBe(false);
    });

    it("lets a card run out while it is put off, and records the end then", async () => {
      const a = card("Runs out meanwhile");
      const id = `approval:${a.id}`;
      await until(() => ids().includes(id), "the card");
      hub.attention.putOff(id);
      expect(earlier(id)).toEqual([]);
      hub.db.prepare("update approvals set created_at = ? where id = ?").run(new Date(Date.now() - 48 * 3600_000).toISOString(), a.id);
      hub.runner.sweepApprovals();
      expect(hub.approvals.get(a.id)!.status).toBe("expired");
      hub.attention.refresh();
      expect(earlier(id)).toMatchObject([{ kind: "approval", outcome: "expired" }]);
      expect(hub.attention.later()).toEqual([]);
      expect(hub.db.prepare("select count(*) as n from attention_later").get()).toEqual({ n: 0 });
      // It never came back, so nobody was told again.
      expect(added.filter((x) => x.back)).toEqual([]);
    });

    it("is there for agents: hub_waiting lists what waits and what was put off, hub_waiting_later puts off and brings back", async () => {
      const a = card("Seen by the agent");
      const id = `approval:${a.id}`;
      await until(() => ids().includes(id), "the card");
      const run = async (name: string, input: unknown) => {
        const r = await hub.tools.get(name)!.invoke(input, { sessionId: "s_test", conversationId: conv, agentId: "desk", tainted: false, approved: true } as never);
        return r.content.map((c) => (c.type === "text" ? c.text : "")).join("\n");
      };
      expect(await run("hub_waiting", {})).toContain(`- ${id} [approval] Desk: Seen by the agent`);
      expect(await run("hub_waiting_later", { id, until: "morning" })).toMatch(/^Put off until \d{4}-/);
      const listed = await run("hub_waiting", {});
      expect(listed).toContain("Nothing waits for the person.");
      expect(listed).toMatch(new RegExp(`Put off with “Later” \\(1\\)[\\s\\S]*${id}.*until `));
      expect(await run("hub_waiting_later", { until: "now" })).toBe("Back in the person's list.");
      expect(ids()).toEqual([id]);
    });
  });

  describe("an action auto mode stopped", () => {
    it("stands in the list without a banner, and leaves once it is allowed", async () => {
      const a = stop("Pay the invoice");
      const id = `stop:${a.id}`;
      const item = (await until(() => added.find((x) => x.item.id === id), "the row")).item;
      expect(item).toMatchObject({ kind: "stop", quiet: true, agentId: "desk", conversationId: conv, title: "Pay the invoice", body: "It would spend money", path: "/agent/desk", stop: { id: a.id, rule: "money", reason: "It would spend money" } });
      expect(item.approval).toBeUndefined();
      // The person can act on it, so it counts; nothing rang.
      expect(hub.attention.count()).toBe(1);
      await sleep(100);
      expect(pushed).toEqual([]);
      expect(sent).toEqual([]);

      expect((await call("POST", `/api/approvals/${a.id}`, { decision: "approve" })).status).toBe(200);
      await until(() => removed.find((i) => i.id === id), "the row to go");
      expect(ids()).toEqual([]);
      expect(earlier(id)).toMatchObject([{ kind: "stop", outcome: "allowed", via: "web" }]);
      await until(() => !hub.runner.isRunning(conv), "the agent's turn to end");
    });

    it("a task's stopped link offers letting the task read any site", async () => {
      const task = hub.store.createTask({ agentId: "desk", title: "Dossier", goal: "Dossier", createdBy: "user", background: true, parentConversationId: conv, status: "running" });
      const a = hub.approvals.block({ sessionId: "s_test", conversationId: task.conversationId, taskId: task.id, agentId: "desk", tool: "WebFetch", input: { url: "https://archive.example/x" }, summary: "Open https://archive.example/x", ask: { kind: "tool", detail: "https://archive.example/x", readWeb: true }, effect: "external", tainted: true, auto: { rule: "unrelated host", reason: "Not needed" } });
      const item = (await until(() => added.find((x) => x.item.id === `stop:${a.id}`), "the row")).item;
      expect(item.stop).toMatchObject({ id: a.id, readWeb: true });
      expect((await call("POST", `/api/approvals/${a.id}`, { decision: "approve", readWeb: true })).status).toBe(200);
      expect(hub.store.getTask(task.id)?.readWeb).toBe(true);
      hub.runner.cancelTask(task.id);
    });

    it("is put away with Done, and leaves when the person writes in that chat", async () => {
      const a = stop("Send the letter");
      const id = `stop:${a.id}`;
      await until(() => ids().includes(id), "the row");
      // Only a quiet row is put away here: a card leaves with its own answer.
      const c = card("A real card");
      await until(() => ids().includes(`approval:${c.id}`), "the card");
      expect((await call("POST", `/api/attention/${encodeURIComponent(`approval:${c.id}`)}/done`, {})).status).toBe(400);
      expect((await call("POST", `/api/attention/${encodeURIComponent(id)}/done`, {})).status).toBe(200);
      expect(ids()).toEqual([`approval:${c.id}`]);
      expect(earlier(id)).toMatchObject([{ outcome: "done" }]);
      // Still blocked, still put away: the list does not bring it back, and no second row is written when it is over.
      hub.attention.refresh();
      expect(ids()).toEqual([`approval:${c.id}`]);
      hub.approvals.resolve(a.id, "approve", { via: "web" });
      hub.attention.refresh();
      expect(earlier(id).length).toBe(1);
      expect(hub.db.prepare("select count(*) as n from attention_later").get()).toEqual({ n: 0 });
      await until(() => !hub.runner.isRunning(conv), "the agent's turn to end");

      const b = stop("Post the review");
      await until(() => added.find((x) => x.item.id === `stop:${b.id}`), "the second row");
      await hub.runner.userMessage(conv, "never mind that", { channel: "web" });
      await until(() => !ids().includes(`stop:${b.id}`), "the row to go with the person's words");
      await until(() => earlier(`stop:${b.id}`).length, "its row in Earlier");
      expect(earlier(`stop:${b.id}`)).toMatchObject([{ outcome: "withdrawn" }]);
      await until(() => !hub.runner.isRunning(conv), "the turn to end");
    });

    it("is not listed when the agent went on another way, and one row speaks for a chat", async () => {
      const chat = hub.store.createConversation({ agentId: "desk", kind: "chat", title: "Side chat" }).id;
      const a = stop("Delete the folder", chat);
      await until(() => ids().includes(`stop:${a.id}`), "the row");
      // The same turn used another tool after the stop: it found its way, the line in the chat is enough.
      const m = hub.store.approvalMessage(chat, a.id)!;
      hub.store.updateMessage(m.id, { parts: [...m.parts, { type: "tool_call", id: "t9", name: "Read", input: {} }, { type: "tool_result", id: "t9", output: "ok" }] });
      await until(() => !ids().includes(`stop:${a.id}`), "the row to go");

      const first = stop("Open the port", chat);
      await sleep(5);
      const second = stop("Open the other port", chat);
      await until(() => ids().includes(`stop:${second.id}`), "the newest row");
      expect(ids()).not.toContain(`stop:${first.id}`);
      hub.attention.putAway(`stop:${second.id}`);
    });
  });

  describe("a long wait for a brain or a computer", () => {
    it("is shown after ten minutes, counts nothing, rings nothing and leaves by itself", async () => {
      const task = hub.store.createTask({ agentId: "desk", title: "Render the video", goal: "Render the video", background: true, createdBy: "user" });
      const real = hub.runner.stalls;
      let since = Date.now() - STALL_AFTER_MS + 60_000;
      hub.runner.stalls = () => [{ conversationId: task.conversationId, agentId: "desk", taskId: task.id, since, machines: "studio" }];
      try {
        // Not long yet.
        hub.attention.refresh();
        expect(ids()).toEqual([]);
        since = Date.now() - STALL_AFTER_MS - 1000;
        hub.attention.refresh();
        const item = hub.attention.list()[0]!;
        expect(item).toMatchObject({ id: `stall:${task.id}`, kind: "stall", quiet: true, taskId: task.id, title: "Waiting for studio to come online", body: "Render the video", path: `/tasks/${task.id}` });
        expect(hub.attention.count()).toBe(0);
        expect(counts.at(-1)).toBe(0);
        expect(pushed).toEqual([]);
        // The computer came: the row goes, and nothing is recorded (it asked nothing).
        hub.runner.stalls = () => [];
        hub.attention.refresh();
        expect(ids()).toEqual([]);
        expect(earlier(item.id)).toEqual([]);
      } finally {
        hub.runner.stalls = real;
        hub.store.updateTask(task.id, { status: "done" });
      }
    });
  });

  describe("several cards from one task in a row", () => {
    it("tells of the first at once and of the rest in one note", async () => {
      hub.burstMs = 300;
      const task = hub.store.createTask({ agentId: "desk", title: "Tidy the server", goal: "Tidy the server", background: true, createdBy: "user" });
      try {
        const cards = [card("Stop nginx", task)];
        for (const summary of ["Remove the old logs", "Start nginx"]) (await sleep(3), cards.push(card(summary, task)));
        await until(() => added.length === 3, "the three cards");
        expect(ids().length).toBe(3);
        // The list shows each card; one banner and one channel message went out so far.
        expect(pushed.map((p) => p.id)).toEqual([`approval:${cards[0]!.id}`]);
        expect(sent.map((m) => m.kind)).toEqual(["approval"]);
        expect(sent[0]!.approval?.id).toBe(cards[0]!.id);

        await until(() => pushed.length === 2 && sent.length === 2, "the burst's note");
        expect(pushed[1]!.id).toBe(`burst:approval:${cards[1]!.id}`);
        expect(hub.burstNotes.get(pushed[1]!.id)).toMatchObject({ title: "Desk", body: "2 more requests wait for your answer", path: `/tasks/${task.id}` });
        expect(sent[1]).toMatchObject({ kind: "notification", text: "🔐 Desk: 2 more requests wait for your answer" });
        expect(sent[1]!.approval).toBeUndefined();
        await sleep(400);
        expect(pushed.length).toBe(2);
        expect(sent.length).toBe(2);
      } finally {
        hub.burstMs = 20_000;
        hub.store.updateTask(task.id, { status: "done" });
      }
    });

    it("sends a single follower as its own card, and nothing for one answered meanwhile", async () => {
      hub.burstMs = 300;
      const task = hub.store.createTask({ agentId: "desk", title: "Two steps", goal: "Two steps", background: true, createdBy: "user" });
      try {
        card("Step one", task);
        await sleep(3);
        const second = card("Step two", task);
        await sleep(3);
        const third = card("Step three", task);
        await until(() => added.length === 3, "the cards");
        hub.approvals.resolve(third!.id, "deny", { via: "web" });
        await until(() => pushed.length === 2 && sent.length === 2, "the follower");
        expect(pushed[1]!.id).toBe(`approval:${second!.id}`);
        expect(sent[1]).toMatchObject({ kind: "approval", approval: { id: second!.id } });
      } finally {
        hub.burstMs = 20_000;
        hub.store.updateTask(task.id, { status: "done" });
      }
    });

    it("reminds of them together after an hour, and holds a reminder the hour's alerts leave no room for", async () => {
      const notified: Array<{ title: string; body: string }> = [];
      const real = hub.notifier.notify.bind(hub.notifier);
      hub.notifier.notify = async (input) => (input.kind === "approval" && notified.push({ title: input.title, body: input.body }), real(input));
      const task = hub.store.createTask({ agentId: "desk", title: "Migrate", goal: "Migrate", background: true, createdBy: "user" });
      try {
        const cards = [card("Dump the database", task), card("Load the dump", task)];
        const single = card("Restart the app");
        const old = new Date(Date.now() - 2 * 3600_000).toISOString();
        for (const a of [...cards, single]) hub.db.prepare("update approvals set created_at = ? where id = ?").run(old, a.id);
        const reminded = () => (hub.db.prepare("select count(*) as n from approvals where reminded = 1 and status = 'pending'").get() as { n: number }).n;

        // The agent used up its alerts for this hour: the reminders are not spent, they wait.
        hub.db.prepare("delete from notifications").run();
        hub.settings.update({ notifyRatePerHour: 1 });
        await real({ level: "notify", title: "Something came up", body: "Look when you can", agentId: "desk" });
        hub.runner.sweepApprovals();
        expect(notified).toEqual([]);
        expect(reminded()).toBe(0);

        // Room again: one reminder for the task's two cards, one for the other.
        hub.db.prepare("delete from notifications where title = 'Something came up'").run();
        hub.runner.sweepApprovals();
        expect(reminded()).toBe(3);
        expect(notified).toEqual(expect.arrayContaining([{ title: "2 requests wait for your approval", body: "Dump the database\nLoad the dump" }, { title: "Waiting for your approval", body: "Restart the app" }]));
        expect(notified.length).toBe(2);
        hub.runner.sweepApprovals();
        expect(notified.length).toBe(2);
      } finally {
        hub.notifier.notify = real;
        hub.settings.update({ notifyRatePerHour: 4 });
        hub.store.updateTask(task.id, { status: "done" });
      }
    });
  });

  describe("a background run that failed", () => {
    it("leaves a quiet row in the Inbox and nothing else, and the row goes once the run goes through", async () => {
      // A run pinned to a brain this hub does not have: it waits for the brain first (here that wait is short), then fails.
      hub.runner.waits = { ...hub.runner.waits, brainMs: 100, everyMs: 50 };
      hub.db.prepare("delete from notifications").run();
      const cards = () => hub.store.listMessages(conv, { limit: 500 }).filter((m) => m.parts.some((p) => p.type === "notification")).length;
      const cardsBefore = cards();
      const unread = hub.notifier.unreadCount();
      const failed = hub.runner.createTask({ agentId: "desk", goal: "Check the prices", title: "Price check", background: true, createdBy: "trigger", triggerId: "tr_prices", thinking: { brain: "gone@local" } });
      await until(() => hub.store.getTask(failed.id)?.status === "failed", "the run to fail");
      const row = await until(() => hub.notifier.inbox().entries.find((e) => e.taskId === failed.id), "the row");
      expect(row).toMatchObject({ kind: "alert", quiet: true, unread: true, title: "Didn't work out: “Price check”", agentId: "desk", triggerId: "tr_prices", feedbackable: false });
      expect(row.body.length).toBeGreaterThan(0);
      expect(row.messageId).toBeUndefined();
      expect(hub.notifier.unreadCount()).toBe(unread + 1);
      // No banner, no push, no channel message, no card in the agent's chat.
      expect(pushed).toEqual([]);
      expect(sent).toEqual([]);
      expect(cards()).toBe(cardsBefore);
      // It spends none of the agent's alerts for the hour.
      hub.settings.update({ notifyRatePerHour: 1 });
      expect(hub.notifier.held({ agentId: "desk" })).toBeUndefined();
      hub.settings.update({ notifyRatePerHour: 4 });

      // It fails again: still one row.
      const again = hub.runner.createTask({ agentId: "desk", goal: "Check the prices", title: "Price check", background: true, createdBy: "trigger", triggerId: "tr_prices", thinking: { brain: "gone@local" } });
      await until(() => hub.store.getTask(again.id)?.status === "failed", "the second run to fail");
      await sleep(100);
      expect(hub.notifier.inbox().entries.filter((e) => e.quiet).length).toBe(1);

      // The trigger's next run goes through: the row leaves by itself.
      const ok = hub.runner.createTask({ agentId: "desk", goal: "Check the prices", title: "Price check", background: true, createdBy: "trigger", triggerId: "tr_prices" });
      await until(() => hub.store.getTask(ok.id)?.status === "done", "the run to go through");
      await until(() => !hub.notifier.inbox().entries.some((e) => e.quiet), "the row to go");
      expect(hub.notifier.unreadCount()).toBe(unread);
    });

    it("is quiet for an agent's own work on a goal too, until that work goes through", async () => {
      hub.db.prepare("delete from notifications").run();
      const session = hub.runner.createTask({ agentId: "desk", goal: "Look at the garden plan", title: "Garden plan", background: true, createdBy: "agent", goalId: "g_garden", thinking: { brain: "gone@local" } });
      await until(() => hub.store.getTask(session.id)?.status === "failed", "the session to fail");
      const row = await until(() => hub.notifier.inbox().entries.find((e) => e.taskId === session.id), "the row");
      expect(row).toMatchObject({ kind: "alert", quiet: true, title: "Didn't work out: “Garden plan”" });
      expect(row.triggerId).toBeUndefined();
      expect(pushed).toEqual([]);
      expect(sent).toEqual([]);
      // Another goal's good session changes nothing; this goal's takes the row away.
      expect(hub.notifier.settleNews({ goalId: "g_other" })).toBe(false);
      expect(hub.notifier.settleNews({ goalId: "g_garden" })).toBe(true);
      expect(hub.notifier.inbox().entries.filter((e) => e.quiet)).toEqual([]);
    });

    it("stays loud for a report that did not come and for a task the person started", async () => {
      const report = hub.runner.createTask({ agentId: "desk", goal: "Morning brief", title: "Morning brief", background: true, createdBy: "trigger", triggerId: "tr_brief", deliver: "report", thinking: { brain: "gone@local" } });
      await until(() => hub.store.getTask(report.id)?.status === "failed", "the report to fail");
      const told = await until(() => hub.notifier.inbox().entries.find((e) => e.taskId === report.id), "the alert");
      expect(told.quiet).toBeUndefined();
      expect(told.messageId).toBeTruthy();
      await until(() => sent.some((m) => m.kind === "notification"), "the channel message");

      const own = hub.runner.createTask({ agentId: "desk", goal: "Book the flight", title: "Book the flight", background: true, createdBy: "user", thinking: { brain: "gone@local" } });
      await until(() => hub.store.getTask(own.id)?.status === "failed", "the person's task to fail");
      const heard = await until(() => hub.notifier.list(100).find((n) => n.taskId === own.id), "its alert");
      expect(heard).toMatchObject({ level: "notify", kind: "alert" });
    });

    it("keeps the trigger engine's own failures quiet too, and settles them when it works again", () => {
      const first = hub.notifier.news({ title: "“Rates” did not go through", body: "The error: timeout.", agentId: "desk", triggerId: "tr_rates" });
      expect(first).toMatchObject({ kind: "alert", level: "silent", triggerId: "tr_rates" });
      // Once while it lasts.
      expect(hub.notifier.news({ title: "“Rates” did not go through", body: "The error: timeout again.", agentId: "desk", triggerId: "tr_rates" })).toBeUndefined();
      // A task's own failure is settled by a task that goes through, not by the engine starting one.
      hub.notifier.news({ title: "Didn't work out: “Rates”", body: "No brain", agentId: "desk", triggerId: "tr_other", taskId: "t_x" });
      expect(hub.notifier.settleNews({ triggerId: "tr_other", engineOnly: true })).toBe(false);
      expect(hub.notifier.settleNews({ triggerId: "tr_rates", engineOnly: true })).toBe(true);
      expect(hub.notifier.settleNews({ triggerId: "tr_rates", engineOnly: true })).toBe(false);
      expect(hub.notifier.settleNews({ triggerId: "tr_other" })).toBe(true);
      expect(hub.notifier.inbox().entries.filter((e) => e.quiet)).toEqual([]);
    });
  });

  describe("leftovers", () => {
    it("remembers across a restart that a task's question went to whoever started it", () => {
      const task = hub.store.createTask({ agentId: "desk", title: "Book the table", goal: "Book the table", background: true, createdBy: "agent" });
      hub.store.updateTask(task.id, { status: "waiting_input", question: "For how many?" });
      expect(hub.runner.asksPerson(hub.store.getTask(task.id)!)).toBe(true);
      // task_ask marks it: the answer is the starter's to give. The mark is in the database, not in the runner.
      hub.store.setTaskAsksStarter(task.id, true);
      expect((hub.db.prepare("select asks_starter as a from tasks where id = ?").get(task.id) as { a: number }).a).toBe(1);
      expect(hub.runner.asksPerson(hub.store.getTask(task.id)!)).toBe(false);
      hub.attention.refresh();
      expect(ids()).not.toContain(`task:${task.id}`);
      // A new question set by anything else is nobody's in particular again.
      hub.store.updateTask(task.id, { question: "Sign the form" });
      expect(hub.runner.asksPerson(hub.store.getTask(task.id)!)).toBe(true);
      hub.store.updateTask(task.id, { status: "done", question: undefined });
    });

    it("starts the oldest queued task first, however many newer ones there are", () => {
      const insert = hub.db.prepare("insert into tasks(id, conversation_id, agent_id, title, goal, status, background, created_by, created_at, updated_at) values (?,?,?,?,?,?,1,'user',?,?)");
      const at = (n: number) => new Date(Date.parse("2020-01-01T00:00:00.000Z") + n * 1000).toISOString();
      try {
        // Kept paused with no time, so the hub's own scheduler leaves them alone; then the oldest is queued.
        for (let i = 0; i < 150; i++) insert.run(`t_old_${i}`, conv, "desk", `Old ${i}`, "x", i === 0 ? "queued" : "paused", at(i), at(i));
        hub.db.prepare("update tasks set resume_at = ? where id like 't_old_%' and status = 'paused'").run("2999-01-01T00:00:00.000Z");
        const list = hub.store.startableTasks();
        expect(list[0]!.id).toBe("t_old_0");
        expect(list.filter((t) => t.id.startsWith("t_old_")).length).toBe(150);
        // The 100 newest of them, which is all the scheduler used to look at, do not include it.
        expect(hub.store.listTasks({ status: ["queued", "paused"], limit: 100 }).some((t) => t.id === "t_old_0")).toBe(false);
      } finally {
        hub.db.prepare("delete from tasks where id like 't_old_%'").run();
      }
    });

    it("says in the hub's language that a computer is not known", async () => {
      await expect(hub.machines.call("mach_nowhere", "ping", {})).rejects.toMatchObject({ key: "machine.unknown", status: 404, message: "No computer “mach_nowhere”" });
    });
  });
});
