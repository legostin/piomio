// Questions to the person about a thread (signals/asks.ts): a trigger that asks holds each one for a grace period,
// folds what else the conversation brings into it, sends the due ones of a trigger in one message, holds them through
// quiet hours and past an hourly cap, and settles them when the person writes in the thread or its chat closes.

import { describe, expect, it } from "vitest";
import { TriggerEngine } from "../../src/signals/engine.ts";
import type { AskDelivery, TriggerHost } from "../../src/signals/host.ts";
import { memoryStore } from "../../src/signals/store.ts";
import { threadKey, type ThreadState } from "../../src/signals/threads.ts";
import type { Trigger } from "../../src/signals/types.ts";

const START = Date.parse("2026-11-29T10:00:00Z");
const TYPE = "telegram-account.message";

const trigger = (over: Partial<Trigger> = {}): Trigger => ({
  id: "t_tg",
  kind: "signal",
  name: "Telegram",
  prompt: "Tell me what is wanted.",
  agentId: "assistant",
  enabled: true,
  maxRunsPerDay: 24,
  createdAt: "2026-11-01T00:00:00Z",
  updatedAt: "2026-11-01T00:00:00Z",
  createdBy: "user",
  state: {},
  on: [{ type: TYPE }],
  triage: { brief: "Personal requests" },
  ask: { graceSec: 300, perHour: 6 },
  ...over,
});

function setup(o: { kv?: Map<string, unknown>; clock?: { now: number }; quietUntil?: number; failPosts?: number } = {}) {
  const kv = o.kv ?? new Map<string, unknown>([["initialized", true], ["trigger:t_tg", trigger()]]);
  const clock = o.clock ?? { now: START };
  const store = (kv as any).__store ?? ((kv as any).__store = memoryStore(() => clock.now));
  const posted: Array<{ agentId: string; triggerId: string; items: Array<{ id: string; title: string; body: string }> }> = [];
  const updated: Array<{ messageId: string; askId: string; patch: Record<string, unknown> }> = [];
  let n = 0;
  const created: any[] = [];
  const asks: AskDelivery = {
    post: (p) => {
      if (o.failPosts && o.failPosts-- > 0) throw new Error("the hub's store is busy");
      posted.push(p);
      return { messageId: `m_${++n}`, notificationId: `n_${n}` };
    },
    update: (messageId, askId, patch) => void updated.push({ messageId, askId, patch }),
    quietEndsAt: (now) => (o.quietUntil !== undefined && now.getTime() < o.quietUntil ? new Date(o.quietUntil) : undefined),
    sign: (payload) => `sig(${payload})`,
  };
  const ctx = {
    pluginId: "triggers",
    hubUrl: "http://127.0.0.1:8080",
    settings: {},
    onSettingsChange() {},
    i18n: { locale: () => "en", t: (key: string, p?: Record<string, unknown>) => (p ? `${key} ${JSON.stringify(p)}` : key) },
    log: { debug() {}, info() {}, warn() {}, error() {} },
    tools: { register() {} },
    events: { on() {} },
    http: { handle() {} },
    ui: { emit() {} },
    storage: {
      get: async (k: string) => structuredClone(kv.get(k)),
      set: async (k: string, v: unknown) => void kv.set(k, structuredClone(v)),
      delete: async (k: string) => void kv.delete(k),
      list: async (prefix = "") => [...kv.entries()].filter(([k]) => k.startsWith(prefix)).map(([key, value]) => ({ key, value: structuredClone(value) })),
    },
    store,
    asks,
    core: {
      call: async (method: string, params?: any) => {
        if (method === "settings.get") return { timezone: "UTC", publicUrl: "https://bot.example.com", defaultAgent: "assistant" };
        if (method === "tasks.list") return [];
        if (method === "tasks.create") return (created.push(params), { id: `task_${created.length}` });
        if (method === "agents.list") return [{ id: "assistant", name: "A" }];
        return {};
      },
    },
  } as unknown as TriggerHost;
  const start = async () => {
    const e = new TriggerEngine(ctx, { now: () => clock.now });
    e.pipeline.settleMs = 0;
    await e.start();
    return e;
  };
  const thread = (id: string) => store.stateGet("t_tg", threadKey(id)) as ThreadState | undefined;
  const at = async (e: TriggerEngine, sec: number) => {
    clock.now = START + sec * 1000;
    await e.asks.flushDue();
  };
  return { kv, clock, store, posted, updated, created, start, thread, at };
}

const ask = (e: TriggerEngine, thread: string, summary: string, sig = summary) => e.asks.ask(e.get("t_tg")!, thread, { type: TYPE, summary, title: `Chat ${thread}`, signals: [{ id: `sig_${sig}`, type: TYPE }] });

describe("questions about a thread", () => {
  it("sends an ask after its grace period, once", async () => {
    const f = setup();
    const e = await f.start();
    await ask(e, "A", "Anna wants the contract");
    await f.at(e, 299);
    expect(f.posted).toEqual([]);
    await f.at(e, 300);
    expect(f.posted).toEqual([{ agentId: "assistant", triggerId: "t_tg", triggerName: "Telegram", items: [{ id: expect.stringMatching(/^q_/), title: "Chat A", body: "Anna wants the contract" }] }]);
    await f.at(e, 900);
    expect(f.posted).toHaveLength(1);
    expect(f.thread("A")!.ask).toMatchObject({ status: "sent", messageId: "m_1" });
    expect(f.thread("A")!.history.map((h) => h.what)).toEqual(["asked"]);
    e.stop();
  });

  it("folds a second run of the same thread into the pending ask", async () => {
    const f = setup();
    const e = await f.start();
    await ask(e, "A", "Anna says hi", "1");
    f.clock.now = START + 30_000;
    await ask(e, "A", "Anna wants the contract by Friday", "2");
    await f.at(e, 300);
    expect(f.posted).toHaveLength(1);
    expect(f.posted[0].items).toEqual([{ id: expect.any(String), title: "Chat A", body: "Anna wants the contract by Friday" }]);
    expect(f.thread("A")!.ask!.signals.map((s) => s.id)).toEqual(["sig_1", "sig_2"]);
    e.stop();
  });

  it("sends the due asks of several threads in one message", async () => {
    const f = setup();
    const e = await f.start();
    await ask(e, "A", "Anna");
    await ask(e, "B", "Boris");
    await f.at(e, 300);
    expect(f.posted).toHaveLength(1);
    expect(f.posted[0].items.map((i) => i.body)).toEqual(["Anna", "Boris"]);
    e.stop();
  });

  it("sends nothing for a trigger turned off, or no longer asking, while its questions waited", async () => {
    for (const patch of [{ enabled: false }, { ask: false }]) {
      const f = setup();
      const e = await f.start();
      await ask(e, "A", "Anna");
      await e.update("t_tg", patch as any);
      await f.at(e, 300);
      expect(f.posted).toEqual([]);
      expect(f.thread("A")?.ask).toBeUndefined();
      e.stop();
    }
  });

  it("drops an ask the person answered during its grace", async () => {
    const f = setup();
    const e = await f.start();
    await ask(e, "A", "Anna");
    f.clock.now = START + 100_000;
    await e.asks.activity(TYPE, "A", new Date(f.clock.now).toISOString());
    await f.at(e, 600);
    expect(f.posted).toEqual([]);
    expect(f.thread("A")!.ask).toBeUndefined();
    expect(f.thread("A")!.history.map((h) => h.what)).toEqual(["asked", "answered"]);
    e.stop();
  });

  it("does not ask about what the person answered before the run looked at it", async () => {
    const f = setup();
    const e = await f.start();
    // Anna wrote at 10 s, the person answered at 50 s (the thread is new: nothing was known of it), the run came at 60 s.
    await e.asks.activity(TYPE, "A", new Date(START + 50_000).toISOString());
    f.clock.now = START + 60_000;
    await e.asks.ask(e.get("t_tg")!, "A", { type: TYPE, summary: "Anna", title: "Chat A", signals: [{ id: "sig_1", type: TYPE }], newestAt: new Date(START + 10_000).toISOString() });
    await f.at(e, 600);
    expect(f.posted).toEqual([]);
    expect(f.thread("A")!.ask).toBeUndefined();
    // Something she writes after that answer is asked about.
    f.clock.now = START + 700_000;
    await e.asks.ask(e.get("t_tg")!, "A", { type: TYPE, summary: "Anna again", title: "Chat A", signals: [{ id: "sig_2", type: TYPE }], newestAt: new Date(START + 690_000).toISOString() });
    await f.at(e, 1100);
    expect(f.posted).toHaveLength(1);
    e.stop();
  });

  it("marks a sent ask answered", async () => {
    const f = setup();
    const e = await f.start();
    await ask(e, "A", "Anna");
    await f.at(e, 300);
    await e.asks.activity(TYPE, "A");
    expect(f.updated).toEqual([{ messageId: "m_1", askId: f.posted[0].items[0].id, patch: { status: "answered" } }]);
    expect(f.posted).toHaveLength(1);
    expect(f.thread("A")!.ask).toBeUndefined();
    e.stop();
  });

  it("updates a sent ask silently", async () => {
    const f = setup();
    const e = await f.start();
    await ask(e, "A", "Anna");
    await f.at(e, 300);
    await ask(e, "A", "Anna, now urgent", "2");
    await f.at(e, 1000);
    expect(f.posted).toHaveLength(1);
    expect(f.updated).toEqual([{ messageId: "m_1", askId: f.posted[0].items[0].id, patch: { body: "Anna, now urgent" } }]);
    e.stop();
  });

  it("holds asks in quiet hours and sends them together when they end", async () => {
    const f = setup({ quietUntil: START + 3600_000 });
    const e = await f.start();
    await ask(e, "A", "Anna");
    f.clock.now = START + 600_000;
    await ask(e, "B", "Boris");
    await f.at(e, 1800);
    expect(f.posted).toEqual([]);
    await f.at(e, 3600);
    expect(f.posted).toHaveLength(1);
    expect(f.posted[0].items.map((i) => i.body)).toEqual(["Anna", "Boris"]);
    e.stop();
  });

  it("sends at most 6 ask messages an hour; the rest go together when the hour frees", async () => {
    const f = setup();
    const e = await f.start();
    for (let i = 0; i < 6; i++) {
      await ask(e, `T${i}`, `q${i}`);
      await f.at(e, 300 + i * 400);
    }
    expect(f.posted).toHaveLength(6);
    await ask(e, "X", "x");
    await ask(e, "Y", "y");
    await f.at(e, 3000);
    expect(f.posted).toHaveLength(6);
    // The first went at 300 s: a slot frees at 3900 s.
    await f.at(e, 3900);
    expect(f.posted).toHaveLength(7);
    expect(f.posted[6].items.map((i) => i.body)).toEqual(["x", "y"]);
    e.stop();
  });

  it("sends a waiting ask once after a restart", async () => {
    const f = setup();
    const e = await f.start();
    await ask(e, "A", "Anna");
    e.stop();
    const g = setup({ kv: f.kv, clock: f.clock });
    const e2 = await g.start();
    await g.at(e2, 300);
    await g.at(e2, 600);
    expect(g.posted).toHaveLength(1);
    e2.stop();
  });

  it("closes the thread's ask when its chat closes", async () => {
    const f = setup();
    const e = await f.start();
    await ask(e, "A", "Anna");
    await f.at(e, 300);
    await e.asks.closed(TYPE, "A");
    expect(f.updated).toEqual([{ messageId: "m_1", askId: f.posted[0].items[0].id, patch: { status: "closed" } }]);
    expect(f.thread("A")).toBeUndefined();
    // One still waiting goes without a word.
    await ask(e, "B", "Boris");
    await e.asks.closed(TYPE, "B");
    await f.at(e, 2000);
    expect(f.posted).toHaveLength(1);
    e.stop();
  });

  it("starts the trigger agent's research on Research, tainted, with the thread", async () => {
    const f = setup();
    const e = await f.start();
    await ask(e, "501", "Anna wants the contract by Friday");
    await f.at(e, 300);
    const id = f.posted[0].items[0].id;
    expect(await e.asks.answer(id, "research", `sig(ask:${id}:research)`)).toEqual({ status: "researching", taskId: "task_1" });
    expect(f.created).toHaveLength(1);
    expect(f.created[0]).toMatchObject({ agentId: "assistant", tainted: true, triggerId: "t_tg" });
    expect(f.created[0].goal).toContain("Anna wants the contract by Friday");
    expect(f.created[0].goal).toContain("501");
    expect(f.updated.at(-1)).toEqual({ messageId: "m_1", askId: id, patch: { status: "researching", taskId: "task_1" } });
    expect(f.thread("501")).toMatchObject({ taskId: "task_1" });
    expect(f.thread("501")!.ask).toBeUndefined();
    expect(f.thread("501")!.history.map((h) => h.what)).toEqual(["asked", "researched"]);
    e.stop();
  });

  it("starts one task for two taps", async () => {
    const f = setup();
    const e = await f.start();
    await ask(e, "501", "Anna");
    await f.at(e, 300);
    const id = f.posted[0].items[0].id;
    const both = await Promise.all([e.asks.answer(id, "research"), e.asks.answer(id, "research")]);
    expect(both).toEqual([
      { status: "researching", taskId: "task_1" },
      { status: "researching", taskId: "task_1" },
    ]);
    expect(f.created).toHaveLength(1);
    // A tap on Not needed after that changes nothing.
    expect(await e.asks.answer(id, "dismiss")).toEqual({ status: "researching", taskId: "task_1" });
    e.stop();
  });

  it("closes the ask on Not needed and remembers it for the thread", async () => {
    const f = setup();
    const e = await f.start();
    await ask(e, "501", "Anna says thanks");
    await f.at(e, 300);
    const id = f.posted[0].items[0].id;
    expect(await e.asks.answer(id, "dismiss")).toEqual({ status: "dismissed" });
    expect(f.created).toEqual([]);
    expect(f.updated.at(-1)).toEqual({ messageId: "m_1", askId: id, patch: { status: "dismissed" } });
    expect(f.thread("501")!.history.map((h) => h.what)).toEqual(["asked", "dismissed"]);
    e.stop();
  });

  it("refuses a wrong token, and an ask it does not know", async () => {
    const f = setup();
    const e = await f.start();
    await ask(e, "501", "Anna");
    await f.at(e, 300);
    const id = f.posted[0].items[0].id;
    await expect(e.asks.answer(id, "research", "forged")).rejects.toMatchObject({ key: "approval.badSignature" });
    await expect(e.asks.answer("q_nope", "research")).rejects.toMatchObject({ key: "asks.notFound", status: 404 });
    expect(f.created).toEqual([]);
    e.stop();
  });

  it("forgets a thread once nothing about it is left to remember", async () => {
    const f = setup();
    const e = await f.start();
    // The person wrote somewhere nothing was asked about; another thread's history is old.
    await e.asks.activity(TYPE, "A", new Date(START).toISOString());
    f.store.stateSet("t_tg", threadKey("B"), { thread: "B", type: TYPE, history: [{ at: new Date(START - 8 * 24 * 3600_000).toISOString(), what: "dropped" }] });
    await ask(e, "C", "Carol");
    expect(f.store.stateKeys("t_tg", "__thread:").sort()).toEqual([threadKey("A"), threadKey("B"), threadKey("C")]);
    f.clock.now = START + 2 * 24 * 3600_000;
    await e.asks.sweep();
    // C still has its question; A's reply and B's history are past keeping.
    expect(f.store.stateKeys("t_tg", "__thread:")).toEqual([threadKey("C")]);
    e.stop();
  });

  it("tries a question that failed to go out again a minute later, not at once", async () => {
    const f = setup({ failPosts: 1 });
    const e = await f.start();
    await ask(e, "A", "Anna");
    await f.at(e, 300);
    expect(f.posted).toEqual([]);
    expect(Date.parse(f.thread("A")!.ask!.sendAt)).toBe(START + 360_000);
    await f.at(e, 360);
    expect(f.posted).toHaveLength(1);
    e.stop();
  });

  it("leaves threads of triggers that do not listen to the type alone", async () => {
    const f = setup();
    const e = await f.start();
    await ask(e, "A", "Anna");
    await e.asks.activity("mail.message", "A");
    await f.at(e, 300);
    expect(f.posted).toHaveLength(1);
    e.stop();
  });
});
