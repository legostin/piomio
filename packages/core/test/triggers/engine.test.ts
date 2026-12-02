// In-process engine tests with a fake plugin context (persistence across "restarts", catch-up, limits, feedback).

import { afterEach, describe, expect, it, vi } from "vitest";
import type { TriggerHost } from "../../src/signals/host.ts";
import { TriggerEngine } from "../../src/signals/engine.ts";
import { memoryStore, type TriggerStore } from "../../src/signals/store.ts";
import type { Trigger } from "../../src/signals/types.ts";

// The journal lives beside the storage: a context made on the same storage map (a restart, a second replica on the
// shared database) sees the same runs.
const stores = new WeakMap<Map<string, unknown>, TriggerStore>();

function fakeCtx(kv = new Map<string, unknown>(), tz = "Europe/Moscow") {
  const store = stores.get(kv) ?? memoryStore();
  stores.set(kv, store);
  const calls: Array<{ method: string; params: any }> = [];
  let n = 0;
  const ctx = {
    pluginId: "triggers",
    hubUrl: "http://127.0.0.1:8080",
    settings: {},
    i18n: { locale: () => "en", t: (key: string) => (key === "heartbeat.defaultName" ? "Daily review" : key), onChange() {} },
    log: { debug() {}, info() {}, warn() {}, error() {} },
    ui: { emit() {}, onMessage() {} },
    storage: {
      get: async (k: string) => structuredClone(kv.get(k)),
      set: async (k: string, v: unknown) => void kv.set(k, structuredClone(v)),
      delete: async (k: string) => void kv.delete(k),
      list: async (prefix = "") => [...kv.entries()].filter(([k]) => k.startsWith(prefix)).map(([key, value]) => ({ key, value: structuredClone(value) })),
    },
    store,
    core: {
      call: async (method: string, params: any) => {
        calls.push({ method, params });
        if (method === "settings.get") return { timezone: tz, publicUrl: "https://bot.example.com", defaultAgent: "assistant" };
        if (method === "tasks.create") return { id: `task_${++n}` };
        if (method === "tasks.list") return [];
        if (method === "agents.list") return [{ id: "assistant", name: "A" }];
        if (method === "machines.list")
          return [
            { id: "local", name: "MacBook-Pro-legostin", status: "online" },
            { id: "m_studio", name: "Studio", status: "offline" },
          ];
        return {};
      },
    },
  } as unknown as TriggerHost;
  return { ctx, kv, calls, created: () => calls.filter((c) => c.method === "tasks.create"), notified: () => calls.filter((c) => c.method === "notify") };
}

const base = (over: Partial<Trigger>): Trigger => ({
  id: "t_x",
  kind: "schedule",
  name: "Daily",
  prompt: "Do the daily thing",
  agentId: "assistant",
  enabled: true,
  maxRunsPerDay: 24,
  createdAt: "2026-10-01T00:00:00Z",
  updatedAt: "2026-10-01T00:00:00Z",
  createdBy: "user",
  state: {},
  ...over,
});

describe("trigger engine", () => {
  it("creates the default heartbeat once, on first activation", async () => {
    const f = fakeCtx();
    const e = new TriggerEngine(f.ctx);
    await e.start();
    const hb = e.list().filter((t) => t.kind === "heartbeat");
    expect(hb).toHaveLength(1);
    expect(hb[0]).toMatchObject({ agentId: "assistant", enabled: true, times: ["10:00", "18:00"], weekdays: [1, 2, 3, 4, 5] });
    expect(hb[0].prompt).toMatch(/silent/);
    expect(hb[0].state.nextRunAt).toBeTruthy();
    e.stop();

    // Restarting does not add a second one, and deleting it is respected on the next start.
    const e2 = new TriggerEngine(f.ctx);
    await e2.start();
    expect(e2.list().filter((t) => t.kind === "heartbeat")).toHaveLength(1);
    await e2.remove(hb[0].id);
    e2.stop();
    const e3 = new TriggerEngine(f.ctx);
    await e3.start();
    expect(e3.list()).toHaveLength(0);
    e3.stop();
  });

  it("gives triggers saved before reports existed their default once, and keeps it", async () => {
    const kv = new Map<string, unknown>([["initialized", true]]);
    kv.set("trigger:t_daily", base({ id: "t_daily", cron: "0 8 * * *" }));
    kv.set("trigger:t_hourly", base({ id: "t_hourly", cron: "0 * * * *" }));
    kv.set("trigger:t_choice", base({ id: "t_choice", cron: "0 * * * *", report: true }));
    const f = fakeCtx(kv);
    const e = new TriggerEngine(f.ctx);
    await e.start();
    expect([e.get("t_daily")!.report, e.get("t_hourly")!.report, e.get("t_choice")!.report]).toEqual([true, false, true]);
    expect([(kv.get("trigger:t_daily") as Trigger).report, (kv.get("trigger:t_hourly") as Trigger).report]).toEqual([true, false]);
    e.stop();
  });

  it("tells the person once which schedules now send their report as a message, and how to undo it in the chat", async () => {
    const kv = new Map<string, unknown>([["initialized", true]]);
    kv.set("trigger:t_daily", base({ id: "t_daily", name: "Morning brief", cron: "0 8 * * *" }));
    kv.set("trigger:t_evening", base({ id: "t_evening", name: "Evening summary", cron: "0 19 * * *" }));
    // Stays a quiet check; already saved as a report; paused; a reminder that already fired: none of them is news.
    kv.set("trigger:t_hourly", base({ id: "t_hourly", name: "Hourly check", cron: "0 * * * *" }));
    kv.set("trigger:t_saved", base({ id: "t_saved", name: "Saved report", cron: "0 9 * * *", report: true }));
    kv.set("trigger:t_paused", base({ id: "t_paused", name: "Paused brief", cron: "0 7 * * *", enabled: false }));
    kv.set("trigger:t_fired", base({ id: "t_fired", kind: "once", name: "Fired reminder", cron: undefined, at: "2026-10-02T09:00:00Z", enabled: false, state: { done: true } }));
    const f = fakeCtx(kv);
    (f.ctx.i18n as any).t = (key: string, p?: Record<string, unknown>) => (p ? `${key} ${JSON.stringify(p)}` : key);
    const e = new TriggerEngine(f.ctx);
    await e.start();
    expect([e.get("t_daily")!.report, e.get("t_evening")!.report, e.get("t_paused")!.report, e.get("t_fired")!.report]).toEqual([true, true, true, true]);
    const told = f.notified();
    expect(told).toHaveLength(1);
    expect(told[0].params).toMatchObject({ level: "notify", title: 'notify.nowReports.title {"n":2}' });
    expect(told[0].params.agentId).toBeUndefined();
    const body: string = told[0].params.body;
    expect(body).toMatch(/^notify\.nowReports\.body /);
    for (const name of ["Morning brief", "Evening summary"]) expect(body).toContain(name);
    for (const name of ["Hourly check", "Saved report", "Paused brief", "Fired reminder"]) expect(body).not.toContain(name);
    e.stop();

    // They are saved with their report now: the next start announces nothing.
    const again = new TriggerEngine(f.ctx);
    await again.start();
    expect(f.notified()).toHaveLength(1);
    again.stop();
  });

  it("says nothing when no schedule became a report", async () => {
    const kv = new Map<string, unknown>([["initialized", true]]);
    kv.set("trigger:t_hourly", base({ id: "t_hourly", cron: "0 * * * *" }));
    kv.set("trigger:t_saved", base({ id: "t_saved", cron: "0 9 * * *", report: false }));
    const f = fakeCtx(kv);
    const e = new TriggerEngine(f.ctx);
    await e.start();
    expect(f.notified()).toEqual([]);
    e.stop();
  });

  it("runs at most one catch-up for missed runs after a restart", async () => {
    const now = Date.now();
    const kv = new Map<string, unknown>([["initialized", true]]);
    kv.set("trigger:t_missed", base({ id: "t_missed", cron: "0 9 * * *", state: { nextRunAt: new Date(now - 3 * 86400_000).toISOString() } }));
    kv.set("trigger:t_future", base({ id: "t_future", cron: "0 9 * * *", state: { nextRunAt: new Date(now + 3600_000).toISOString() } }));
    kv.set("trigger:t_once", base({ id: "t_once", kind: "once", cron: undefined, at: new Date(now - 5 * 60_000).toISOString() }));
    kv.set("trigger:t_off", base({ id: "t_off", enabled: false, cron: "0 9 * * *", state: { nextRunAt: new Date(now - 86400_000).toISOString() } }));
    const f = fakeCtx(kv);
    const e = new TriggerEngine(f.ctx);
    await e.start();
    await e.boot();
    const created = f.created();
    expect(created.map((c) => c.params.triggerId).sort()).toEqual(["t_missed", "t_once"]);
    expect(created[0].params).toMatchObject({ agentId: "assistant", background: true, title: "Daily" });
    expect(created.find((c) => c.params.triggerId === "t_missed")!.params.goal).toMatch(/catch-up/);
    expect(Date.parse(e.get("t_missed")!.state.nextRunAt!)).toBeGreaterThan(now);
    expect(e.get("t_once")).toMatchObject({ enabled: false, state: { done: true } });
    expect((await e.runs("t_missed"))[0]).toMatchObject({ reason: "catch-up", status: "started", taskId: expect.any(String) });
    e.stop();

    // Restart again: nothing is missed any more.
    const e2 = new TriggerEngine(f.ctx);
    await e2.start();
    await e2.boot();
    expect(f.created()).toHaveLength(2);
    e2.stop();
  });

  it("a boot after stop() runs nothing and writes nothing (its turn came after the hub stood down)", async () => {
    const now = Date.now();
    const kv = new Map<string, unknown>([["initialized", true]]);
    kv.set("trigger:t_missed", base({ id: "t_missed", cron: "0 9 * * *", state: { nextRunAt: new Date(now - 3 * 86400_000).toISOString() } }));
    kv.set("trigger:t_new", base({ id: "t_new", cron: "0 9 * * *", report: true }));
    const f = fakeCtx(kv);
    const e = new TriggerEngine(f.ctx);
    await e.start();
    e.stop();
    const before = structuredClone([...kv.entries()]);
    await e.boot();
    expect(f.created()).toEqual([]);
    expect([...kv.entries()]).toEqual(before);
  });

  it("enforces the daily run limit", async () => {
    const kv = new Map<string, unknown>([["initialized", true]]);
    kv.set("trigger:t_lim", base({ id: "t_lim", maxRunsPerDay: 2, cron: "0 9 * * *" }));
    const f = fakeCtx(kv);
    const e = new TriggerEngine(f.ctx);
    await e.start();
    expect((await e.runNow("t_lim")).status).toBe("started");
    expect((await e.runNow("t_lim")).status).toBe("started");
    const third = await e.runNow("t_lim");
    expect(third).toMatchObject({ status: "skipped", detail: expect.stringContaining("limit"), code: "dailyLimit", params: { max: 2 } });
    expect(e.get("t_lim")!.state).toMatchObject({ lastStatus: "skipped", lastErrorCode: "dailyLimit" });
    expect((await e.runNow("t_lim", { force: true })).status).toBe("started"); // the user from the UI
    expect(f.created()).toHaveLength(3);
    const runs = await e.runs("t_lim");
    expect(runs).toHaveLength(4);
    expect(runs[1].status).toBe("skipped");
    e.stop();
  });

  it("skips a run while the agent sleeps in the archive, without counting it", async () => {
    const kv = new Map<string, unknown>([["initialized", true]]);
    kv.set("trigger:t_sleep", base({ id: "t_sleep", maxRunsPerDay: 1, agentId: "scout" }));
    const f = fakeCtx(kv);
    const call = f.ctx.core.call;
    let asleep = true;
    (f.ctx.core as any).call = async (method: string, params: any) => (method === "tasks.create" && asleep ? { skipped: "agentArchived" } : call(method, params));
    const e = new TriggerEngine(f.ctx);
    await e.start();
    expect(await e.runNow("t_sleep")).toMatchObject({ status: "skipped", code: "agentArchived" });
    expect(e.get("t_sleep")!.state).toMatchObject({ lastStatus: "skipped", lastErrorCode: "agentArchived" });
    asleep = false;
    expect((await e.runNow("t_sleep")).status).toBe("started");
    e.stop();
  });

  it("drops a deleted agent's triggers and keeps the others", async () => {
    const kv = new Map<string, unknown>([["initialized", true]]);
    kv.set("trigger:t_a", base({ id: "t_a", agentId: "scout" }));
    kv.set("trigger:t_b", base({ id: "t_b", agentId: "scout", kind: "once", at: "2030-01-01T09:00:00Z" } as Partial<Trigger>));
    kv.set("trigger:t_c", base({ id: "t_c" }));
    const f = fakeCtx(kv);
    const e = new TriggerEngine(f.ctx);
    await e.start();
    expect(await e.removeAgent("scout")).toBe(2);
    expect(e.get("t_a")).toBeUndefined();
    expect(e.get("t_b")).toBeUndefined();
    expect(e.get("t_c")).toBeDefined();
    expect(kv.has("trigger:t_a")).toBe(false);
    e.stop();
  });

  it("keeps only the last 20 runs", async () => {
    const kv = new Map<string, unknown>([["initialized", true]]);
    kv.set("trigger:t_many", base({ id: "t_many", maxRunsPerDay: 100 }));
    const f = fakeCtx(kv);
    const e = new TriggerEngine(f.ctx);
    await e.start();
    for (let i = 0; i < 25; i++) await e.runNow("t_many");
    expect(await e.runs("t_many")).toHaveLength(20);
    e.stop();
  });

  it("applies feedback: off disables, less slows watches and drops heartbeat slots", async () => {
    const kv = new Map<string, unknown>([["initialized", true]]);
    kv.set("trigger:t_w", base({ id: "t_w", kind: "watch", cron: undefined, url: "https://e.com", intervalMinutes: 30 }));
    kv.set("trigger:t_h", base({ id: "t_h", kind: "heartbeat", cron: undefined, times: ["10:00", "18:00"], weekdays: [1, 2, 3, 4, 5] }));
    kv.set("trigger:t_s", base({ id: "t_s" }));
    const f = fakeCtx(kv);
    const e = new TriggerEngine(f.ctx);
    await e.start();
    await e.onFeedback({ id: "n1", triggerId: "t_w", feedback: "less" });
    expect(e.get("t_w")!.intervalMinutes).toBe(60);
    await e.onFeedback({ id: "n2", triggerId: "t_h", feedback: "less", createdAt: "2026-10-26T15:02:00Z" });
    expect(e.get("t_h")!.times).toEqual(["10:00"]);
    await e.onFeedback({ id: "n3", triggerId: "t_h", feedback: "less" });
    expect(e.get("t_h")!.times).toEqual(["10:00"]); // keeps at least one slot
    await e.onFeedback({ id: "n4", triggerId: "t_s", feedback: "off" });
    expect(e.get("t_s")).toMatchObject({ enabled: false, state: { nextRunAt: undefined, lastFeedback: { value: "off" } } });
    expect((kv.get("trigger:t_s") as Trigger).enabled).toBe(false);
    await e.onFeedback({ id: "n5", triggerId: "t_unknown", feedback: "off" });
    e.stop();
  });

  it("asks a trigger's quick check to be stricter, once, when the person wants fewer", async () => {
    const kv = new Map<string, unknown>([["initialized", true]]);
    const hook = (id: string, brief: string) => base({ id, kind: "event", cron: undefined, secret: "s", triage: { brief }, triagePerDay: 10 });
    kv.set("trigger:t_q", hook("t_q", "failed deploys on main"));
    kv.set("trigger:t_full", hook("t_full", "a".repeat(2000)));
    kv.set("trigger:t_plain", base({ id: "t_plain", kind: "event", cron: undefined, secret: "s" }));
    const f = fakeCtx(kv);
    const e = new TriggerEngine(f.ctx);
    await e.start();
    const line = "The person asked for fewer: be stricter.";
    await e.onFeedback({ id: "n1", triggerId: "t_q", feedback: "less" });
    expect(e.get("t_q")!.triage!.brief).toBe(`failed deploys on main\n${line}`);
    expect((kv.get("trigger:t_q") as Trigger).triage!.brief).toBe(`failed deploys on main\n${line}`);
    await e.onFeedback({ id: "n2", triggerId: "t_q", feedback: "less" });
    expect(e.get("t_q")!.triage!.brief).toBe(`failed deploys on main\n${line}`);
    // A brief at its limit makes room for the line.
    await e.onFeedback({ id: "n3", triggerId: "t_full", feedback: "less" });
    const full = e.get("t_full")!.triage!.brief;
    expect(full.length).toBeLessThanOrEqual(2000);
    expect(full.endsWith(`\n${line}`)).toBe(true);
    // No quick check: nothing to make stricter.
    await e.onFeedback({ id: "n4", triggerId: "t_plain", feedback: "less" });
    expect(e.get("t_plain")!.triage).toBeUndefined();
    e.stop();
  });

  it("skips a scheduled run while the previous task is still running", async () => {
    const kv = new Map<string, unknown>([["initialized", true]]);
    kv.set("trigger:t_busy", base({ id: "t_busy", cron: "* * * * *", state: { lastTaskId: "task_busy", nextRunAt: new Date(Date.now() - 10).toISOString() } }));
    const f = fakeCtx(kv);
    const call = f.ctx.core.call;
    (f.ctx.core as any).call = async (m: string, p: any) => (m === "tasks.list" ? [{ id: "task_busy", status: "running" }] : call(m, p));
    const e = new TriggerEngine(f.ctx);
    await e.start();
    await e.boot(); // the planned run is within the catch-up grace period: it is just due, not missed
    await new Promise((r) => setTimeout(r, 200));
    const runs = await e.runs("t_busy");
    expect(runs[0]).toMatchObject({ status: "skipped", detail: expect.stringContaining("not finished"), code: "previousRunning" });
    expect(f.created()).toHaveLength(0);
    e.stop();
  });
  it("runs a skill the person taught: its tasks carry the skill, and it can be changed or cleared", async () => {
    const f = fakeCtx(new Map<string, unknown>([["initialized", true]]));
    const e = new TriggerEngine(f.ctx);
    await e.start();
    const t = await e.create({ kind: "schedule", name: "Water", prompt: "Order water as usual", cron: "0 9 * * 5", skill: " order-water " }, { createdBy: "agent:assistant" });
    expect(t.skill).toBe("order-water");
    await e.runNow(t.id);
    expect(f.created()[0].params).toMatchObject({ skill: "order-water", triggerId: t.id, background: true });
    await expect(e.create({ kind: "schedule", name: "X", prompt: "x", cron: "0 9 * * *", skill: 5 as unknown as string }, { createdBy: "user" })).rejects.toMatchObject({ code: "notString" });
    expect((await e.update(t.id, { skill: "order-water-v2" })).skill).toBe("order-water-v2");
    const cleared = await e.update(t.id, { skill: "" });
    expect(cleared.skill).toBeUndefined();
    await e.runNow(t.id);
    expect(f.created()[1].params.skill).toBeUndefined();
    e.stop();
  });

  it("runs a skill's script with no model: the task carries the script's input and what came in", async () => {
    const f = fakeCtx(new Map<string, unknown>([["initialized", true]]));
    (f.ctx as any).skillScript = (name: string) => (name === "no-script" ? "it has no script yet" : undefined);
    const e = new TriggerEngine(f.ctx);
    await e.start();
    const schedule = { kind: "schedule", name: "Water", prompt: "Order water as usual", cron: "0 9 * * 5" };
    await expect(e.create({ ...schedule, scriptRun: true }, { createdBy: "user" })).rejects.toMatchObject({ code: "scriptRunNeedsSkill" });
    await expect(e.create({ ...schedule, skill: "order-water", scriptRun: [] as any }, { createdBy: "user" })).rejects.toMatchObject({ code: "scriptRunShape" });
    await expect(e.create({ ...schedule, skill: "order-water", scriptRun: { input: { trigger: 1 } } }, { createdBy: "user" })).rejects.toMatchObject({ code: "scriptRunReserved" });
    await expect(e.create({ ...schedule, skill: "order-water", scriptRun: { input: { big: "x".repeat(20_000) } } }, { createdBy: "user" })).rejects.toMatchObject({ code: "scriptRunTooBig" });
    await expect(e.create({ ...schedule, skill: "no-script", scriptRun: true }, { createdBy: "user" })).rejects.toMatchObject({ code: "scriptRunSkill", message: expect.stringContaining("it has no script yet") });

    const t = await e.create({ ...schedule, skill: "order-water", scriptRun: { input: { quantity: 2 } } }, { createdBy: "agent:assistant" });
    expect(t.scriptRun).toEqual({ input: { quantity: 2 } });
    await e.runNow(t.id);
    const first = f.created()[0].params;
    expect(first).toMatchObject({ skill: "order-water", triggerId: t.id, script: { input: { quantity: 2, trigger: { id: t.id, name: "Water", reason: "manual" } } } });
    expect(first.tainted).toBeUndefined();
    // Pointing it at a skill with no script is refused; the trigger stays as it was.
    await expect(e.update(t.id, { skill: "no-script" })).rejects.toMatchObject({ code: "scriptRunSkill" });
    expect(e.get(t.id)!.skill).toBe("order-water");
    // What came in is the script's too, and it is outside content: the run starts marked.
    await e.fire(e.get(t.id)!, "webhook", { payload: '{"order":7}', query: { a: "1" }, contentType: "application/json" }, { force: true });
    expect(f.created()[1].params).toMatchObject({ tainted: true, script: { input: { quantity: 2, trigger: { reason: "webhook", payload: { order: 7 }, query: { a: "1" } } } } });
    await e.fire(e.get(t.id)!, "change", { change: { previous: "1", current: "2" } }, { force: true });
    expect(f.created()[2].params).toMatchObject({ tainted: true, script: { input: { trigger: { change: { previous: "1", current: "2" } } } } });
    // null gives the runs back to the agent; so does taking the skill away.
    expect((await e.update(t.id, { scriptRun: null })).scriptRun).toBeUndefined();
    await e.runNow(t.id, { force: true });
    expect(f.created()[3].params.script).toBeUndefined();
    await e.update(t.id, { scriptRun: true });
    expect(e.get(t.id)!.scriptRun).toEqual({ input: {} });
    const bare = await e.update(t.id, { skill: "" });
    expect(bare.skill).toBeUndefined();
    expect(bare.scriptRun).toBeUndefined();
    e.stop();
  });

  it("a skill that belongs to computers runs on one of them: its first by default, and no other", async () => {
    const f = fakeCtx(new Map<string, unknown>([["initialized", true]]));
    // mail-report was taught on the Studio and transferred to the MacBook too; one of old-mac's computers is gone.
    (f.ctx as any).skillMachines = (name: string) => (name === "mail-report" ? ["m_studio", "local"] : name === "notes" ? ["local"] : name === "old-mac" ? ["m_sold", "local"] : []);
    const e = new TriggerEngine(f.ctx);
    await e.start();
    const schedule = { kind: "schedule", name: "Report", prompt: "Send the report", cron: "0 9 * * 5" };

    // No machine: the skill's first computer, though it is off now (its runs wait, as a trigger's with a machine do).
    const t = await e.create({ ...schedule, skill: "mail-report" }, { createdBy: "agent:assistant" });
    expect(t).toMatchObject({ skill: "mail-report", machine: "m_studio", machineName: "Studio" });
    expect(await e.runNow(t.id)).toMatchObject({ status: "error", code: "machineOffline", params: { machine: "Studio" } });
    expect(f.created()).toHaveLength(0);
    // One of its computers, by name: kept.
    const onMac = await e.create({ ...schedule, skill: "mail-report", machine: "macbook" }, { createdBy: "user" });
    expect(onMac).toMatchObject({ machine: "local", machineName: "MacBook-Pro-legostin" });
    await e.runNow(onMac.id);
    expect(f.created()[0].params).toMatchObject({ skill: "mail-report", machine: "local" });
    // Another computer: refused with the skill's computers by name.
    await expect(e.create({ ...schedule, skill: "notes", machine: "studio" }, { createdBy: "user" })).rejects.toMatchObject({
      code: "skillMachine",
      message: 'The skill "notes" works only on MacBook-Pro-legostin: leave machine out, or set it to one of them',
      params: { skill: "notes", machines: "MacBook-Pro-legostin" },
    });
    // A computer of the skill that is gone is passed over for one the hub has.
    expect(await e.create({ ...schedule, skill: "old-mac" }, { createdBy: "user" })).toMatchObject({ machine: "local" });

    // An update that points a trigger on another computer at the skill is refused, and the trigger stays as it was.
    const plain = await e.create({ ...schedule, machine: "studio" }, { createdBy: "user" });
    await expect(e.update(plain.id, { skill: "notes" })).rejects.toMatchObject({ code: "skillMachine" });
    expect(e.get(plain.id)).toMatchObject({ machine: "m_studio" });
    expect(e.get(plain.id)!.skill).toBeUndefined();
    // With the computer in the same update, or with none on the trigger, it takes the skill.
    expect(await e.update(plain.id, { skill: "notes", machine: "local" })).toMatchObject({ skill: "notes", machine: "local" });
    const free = await e.create(schedule, { createdBy: "user" });
    expect(await e.update(free.id, { skill: "mail-report" })).toMatchObject({ machine: "m_studio", machineName: "Studio" });
    // Moving it off the skill's computers is refused; between them is fine; clearing the machine goes back to the first.
    await expect(e.update(plain.id, { machine: "studio" })).rejects.toMatchObject({ code: "skillMachine" });
    expect(await e.update(t.id, { machine: "local" })).toMatchObject({ machine: "local" });
    expect(await e.update(t.id, { machine: "" })).toMatchObject({ machine: "m_studio", machineName: "Studio" });
    // A change of something else leaves the computer alone.
    expect(await e.update(onMac.id, { name: "Weekly report" })).toMatchObject({ name: "Weekly report", machine: "local" });

    // A skill that belongs to no computer changes nothing.
    const water = await e.create({ ...schedule, skill: "order-water" }, { createdBy: "user" });
    expect(water.machine).toBeUndefined();
    expect(await e.update(water.id, { machine: "studio" })).toMatchObject({ skill: "order-water", machine: "m_studio" });
    e.stop();
  });

  it("runs on the computer the trigger names, and says so when that computer cannot take a run", async () => {
    const now = Date.now();
    const f = fakeCtx(new Map<string, unknown>([["initialized", true]]));
    const e = new TriggerEngine(f.ctx);
    await e.start();

    // By name, any case and part of it; stored as the computer's id.
    const t = await e.create({ kind: "schedule", name: "Measure", prompt: "Measure the battery", cron: "0 9 * * *", machine: "macbook" }, { createdBy: "agent:assistant" });
    expect(t).toMatchObject({ machine: "local", machineName: "MacBook-Pro-legostin" });
    await e.runNow(t.id);
    expect(f.created()[0].params).toMatchObject({ machine: "local", triggerId: t.id });
    expect(f.created()[0].params.goal).toContain("- Computer: MacBook-Pro-legostin");

    await expect(e.create({ kind: "schedule", name: "X", prompt: "x", cron: "0 9 * * *", machine: "atlantis" }, { createdBy: "user" })).rejects.toMatchObject({
      code: "unknownMachine",
      message: expect.stringContaining("MacBook-Pro-legostin (local), Studio (m_studio, offline)"),
    });

    // An offline computer can be chosen; its runs do not start, and a scheduled one tells the user.
    await e.update(t.id, { machine: "m_studio" });
    expect(await e.runNow(t.id)).toMatchObject({ status: "error", code: "machineOffline", params: { machine: "Studio" } });
    expect(f.notified()).toHaveLength(0); // asked for now: whoever asked hears it in the answer
    e.stop();

    const kv = new Map(f.kv);
    const missed = { ...(kv.get(`trigger:${t.id}`) as Trigger) };
    kv.set(`trigger:${t.id}`, { ...missed, state: { ...missed.state, nextRunAt: new Date(now - 3600_000).toISOString() } });
    const f2 = fakeCtx(kv);
    const e2 = new TriggerEngine(f2.ctx);
    await e2.start();
    await e2.boot();
    expect(f2.created()).toHaveLength(0);
    expect(f2.notified()[0].params).toMatchObject({ level: "notify", title: "notify.notRun", body: "error.machineOffline" });
    expect(e2.get(t.id)!.state).toMatchObject({ lastStatus: "error", lastErrorCode: "machineOffline" });

    // Cleared: the agent's usual brain again.
    const cleared = await e2.update(t.id, { machine: "" });
    expect(cleared.machine).toBeUndefined();
    expect(cleared.machineName).toBeUndefined();
    await e2.runNow(t.id);
    expect(f2.created()[0].params.machine).toBeUndefined();
    e2.stop();
  });
});

// The hub on several machines (cluster.ts): the Mac leads and sleeps, the VPS leads meanwhile and runs the planned slot,
// and the Mac wakes still leading. A sleeping computer's wall clock runs on while its timers stand still: here
// `vi.setSystemTime` moves the wall clock alone, and advancing the timers moves both.
describe("a replica that slept through a planned run", () => {
  const clocks = { toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "Date", "performance"] as Array<"setTimeout"> };
  const brief = () => base({ id: "t_brief", name: "Morning brief", cron: "0 8 * * *", state: { nextRunAt: "2026-10-31T03:00:00.000Z" } });
  afterEach(() => vi.useRealTimers());

  /** The Mac leads from 07:58 Almaty; the VPS (its own storage, or the same one when given) runs 08:00 while the Mac sleeps. */
  async function vpsRunsWhileMacSleeps(macKv: Map<string, unknown>, vpsKv = macKv) {
    vi.useFakeTimers(clocks);
    vi.setSystemTime(new Date("2026-10-31T02:58:00Z"));
    const mac = fakeCtx(macKv, "Asia/Almaty");
    const macEngine = new TriggerEngine(mac.ctx);
    await macEngine.start();
    await macEngine.boot();
    vi.setSystemTime(new Date("2026-10-31T03:00:00Z")); // asleep
    const vps = fakeCtx(vpsKv, "Asia/Almaty");
    const vpsEngine = new TriggerEngine(vps.ctx);
    await vpsEngine.start();
    await vpsEngine.boot();
    await vi.advanceTimersByTimeAsync(0);
    expect(vps.created()).toHaveLength(1);
    vpsEngine.stop(); // the Mac is back: the VPS stands by
    return { mac, macEngine };
  }

  it("does not run it again when what the other replica wrote is already here", async () => {
    const kv = new Map<string, unknown>([["initialized", true], ["trigger:t_brief", brief()]]);
    const { mac, macEngine } = await vpsRunsWhileMacSleeps(kv);
    vi.setSystemTime(new Date("2026-10-31T03:02:53Z")); // wakes: its timer fires at once
    await vi.advanceTimersByTimeAsync(5 * 60_000);
    expect(mac.created()).toHaveLength(0);
    expect(await macEngine.runs("t_brief")).toHaveLength(1);
    expect(macEngine.get("t_brief")!.state).toMatchObject({ nextRunAt: "2026-11-01T03:00:00.000Z", runsToday: { count: 1 } });
    macEngine.stop();
  });

  it("waits for what the other replica wrote before running a slot it slept through", async () => {
    const macKv = new Map<string, unknown>([["initialized", true], ["trigger:t_brief", brief()]]);
    const vpsKv = new Map(macKv);
    const { mac, macEngine } = await vpsRunsWhileMacSleeps(macKv, vpsKv);
    vi.setSystemTime(new Date("2026-10-31T03:02:53Z"));
    await vi.advanceTimersByTimeAsync(60_000);
    expect(mac.created()).toHaveLength(0);
    for (const [k, v] of vpsKv) macKv.set(k, structuredClone(v)); // replicated, seconds after the wake
    await vi.advanceTimersByTimeAsync(5 * 60_000);
    expect(mac.created()).toHaveLength(0);
    expect(macEngine.get("t_brief")!.state.nextRunAt).toBe("2026-11-01T03:00:00.000Z");
    macEngine.stop();
  });

  it("waits as well for a slot that comes right after it woke, while the other replica may still lead", async () => {
    vi.useFakeTimers(clocks);
    vi.setSystemTime(new Date("2026-10-31T02:56:00Z"));
    const macKv = new Map<string, unknown>([["initialized", true], ["trigger:t_brief", brief()]]);
    const vpsKv = new Map(macKv);
    const mac = fakeCtx(macKv, "Asia/Almaty");
    const macEngine = new TriggerEngine(mac.ctx);
    await macEngine.start();
    await macEngine.boot();
    vi.setSystemTime(new Date("2026-10-31T02:58:50Z")); // asleep
    await vi.advanceTimersByTimeAsync(60_000); // wakes at 07:59:50; its timer notices
    const vps = fakeCtx(vpsKv, "Asia/Almaty"); // still leads for a few seconds
    const vpsEngine = new TriggerEngine(vps.ctx);
    await vpsEngine.start();
    await vpsEngine.boot();
    await vi.advanceTimersByTimeAsync(10_000); // 08:00 on both
    expect(vps.created()).toHaveLength(1);
    expect(mac.created()).toHaveLength(0);
    vpsEngine.stop();
    for (const [k, v] of vpsKv) macKv.set(k, structuredClone(v));
    await vi.advanceTimersByTimeAsync(5 * 60_000);
    expect(mac.created()).toHaveLength(0);
    macEngine.stop();
  });

  it("runs a slot it slept through once, after the wait, when no other replica ran it", async () => {
    vi.useFakeTimers(clocks);
    vi.setSystemTime(new Date("2026-10-31T02:58:00Z"));
    const f = fakeCtx(new Map<string, unknown>([["initialized", true], ["trigger:t_brief", brief()]]), "Asia/Almaty");
    const e = new TriggerEngine(f.ctx);
    await e.start();
    await e.boot();
    vi.setSystemTime(new Date("2026-10-31T03:02:53Z"));
    await vi.advanceTimersByTimeAsync(60_000);
    expect(f.created()).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    expect(f.created()).toHaveLength(1);
    expect((await e.runs("t_brief"))[0]).toMatchObject({ reason: "schedule", status: "started" });
    expect(e.get("t_brief")!.state).toMatchObject({ lastSlot: "2026-10-31T03:00:00.000Z", nextRunAt: "2026-11-01T03:00:00.000Z" });
    e.stop();
  });

  it("does not take a start signal for a trigger whose slot came while it slept: the slot is its run", async () => {
    vi.useFakeTimers(clocks);
    vi.setSystemTime(new Date("2026-10-31T02:58:00Z"));
    // Daily at 08:00, or at a start after a day without a run; it last ran yesterday at 08:00.
    const daily = { ...brief(), on: [{ type: "hub.started", idleMinutes: 1440 }] };
    daily.state = { ...daily.state, lastRunAt: "2026-10-30T03:00:00.000Z" } as never;
    const f = fakeCtx(new Map<string, unknown>([["initialized", true], ["trigger:t_brief", daily]]), "Asia/Almaty");
    const e = new TriggerEngine(f.ctx);
    await e.start();
    await e.boot();
    const started = () => ({ id: "sig_1", type: "hub.started", source: "hub", at: new Date().toISOString(), data: { machineId: "local", name: "Mac", reason: "wake" }, external: false });
    vi.setSystemTime(new Date("2026-10-31T03:02:53Z")); // wakes after the slot: it waits for what another replica wrote
    await vi.advanceTimersByTimeAsync(20_000);
    expect(f.created()).toHaveLength(0);
    // The person touches the keyboard: the wake is told while the slot still waits.
    expect(await e.pipeline.deliver(e.get("t_brief")!, [started()], "signal", { via: {} })).toBeUndefined();
    expect(f.created()).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    expect(f.created()).toHaveLength(1);
    expect((await e.runs("t_brief")).map((r) => r.reason)).toEqual(["schedule"]);
    e.stop();
  });

  it("does not take a start signal for a trigger whose slot is due this moment", async () => {
    vi.useFakeTimers(clocks);
    vi.setSystemTime(new Date("2026-10-31T02:58:00Z"));
    const daily = { ...brief(), on: [{ type: "hub.started", idleMinutes: 1440 }] };
    daily.state = { ...daily.state, lastRunAt: "2026-10-30T03:00:00.000Z" } as never;
    const f = fakeCtx(new Map<string, unknown>([["initialized", true], ["trigger:t_brief", daily]]), "Asia/Almaty");
    const e = new TriggerEngine(f.ctx);
    await e.start();
    await e.boot();
    // The slot's moment, before its timer had its turn (a launch within the catch-up's grace leaves it to the timer).
    vi.setSystemTime(new Date("2026-10-31T03:00:00Z"));
    const sig = { id: "sig_1", type: "hub.started", source: "hub", at: new Date().toISOString(), data: { machineId: "local", name: "Mac", reason: "launch" }, external: false };
    expect(await e.pipeline.deliver(e.get("t_brief")!, [sig], "signal", { via: {} })).toBeUndefined();
    // (The fake clock's jump reads as a sleep, so the slot also waits for another replica before it runs.)
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    expect(f.created()).toHaveLength(1);
    expect((await e.runs("t_brief")).map((r) => r.reason)).toEqual(["schedule"]);
    e.stop();
  });

  it("never runs a slot twice, even when it is planned again (the clock set back, then an edit)", async () => {
    vi.useFakeTimers(clocks);
    vi.setSystemTime(new Date("2026-10-31T02:59:30Z"));
    const f = fakeCtx(new Map<string, unknown>([["initialized", true], ["trigger:t_brief", brief()]]), "Asia/Almaty");
    const e = new TriggerEngine(f.ctx);
    await e.start();
    await e.boot();
    await vi.advanceTimersByTimeAsync(31_000);
    expect(f.created()).toHaveLength(1);
    vi.setSystemTime(new Date("2026-10-31T02:58:30Z"));
    expect((await e.update("t_brief", { name: "Brief" })).state.nextRunAt).toBe("2026-10-31T03:00:00.000Z");
    await vi.advanceTimersByTimeAsync(5 * 60_000);
    expect(f.created()).toHaveLength(1);
    expect(e.get("t_brief")!.state.nextRunAt).toBe("2026-11-01T03:00:00.000Z");
    e.stop();
  });
});
