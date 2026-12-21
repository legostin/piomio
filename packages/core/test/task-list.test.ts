// GET /api/tasks is what the Tasks page and the side column's "active" dot are made of. A task still open (running, waiting,
// paused) is in it whatever its age: hundreds of newer channel runs, schedule runs and errands do not push it out.
import { afterAll, describe, expect, it } from "vitest";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { freePort } from "@piomio/testkit";
import type { Task } from "@piomio/shared";
import { openDb } from "../src/db.ts";
import { EventBus } from "../src/bus.ts";
import { Store } from "../src/store.ts";
import { Hub, loadConfig } from "../src/index.ts";

const fixtures = join(import.meta.dirname, "fixtures");

type Made = Parameters<Store["createTask"]>[0];
const base = (title: string, over: Partial<Made> = {}): Made => ({ agentId: "a", title, goal: title, background: false, createdBy: "user", status: "done", ...over });

/** An old open task, an old paused one, then `newer` ended tasks made after them (channel and schedule runs among them). */
function fill(store: Store, newer: number) {
  const day = (n: number) => new Date(Date.UTC(2026, 0, 1) + n * 60_000).toISOString();
  const at = (t: Task, n: number) => (store.db.prepare("update tasks set created_at = ?, updated_at = ? where id = ?").run(day(n), day(n), t.id), t);
  const waiting = at(store.createTask(base("Old, still waiting", { status: "waiting_input" })), 0);
  const paused = at(store.createTask(base("Old, paused", { status: "paused" })), 1);
  const oldDone = at(store.createTask(base("Old, done")), 2);
  const ended: Task[] = [];
  for (let i = 0; i < newer; i++) ended.push(at(store.createTask(base(`run ${i}`, i % 3 === 0 ? { createdBy: "trigger", feedId: "f1" } : i % 3 === 1 ? { createdBy: "trigger", triggerId: "tr1" } : {})), 10 + i));
  return { waiting, paused, oldDone, ended };
}

describe("the task list", () => {
  it("holds every open task whatever its age, then the latest ended ones up to the limit", () => {
    const store = new Store(openDb(":memory:"), new EventBus());
    const { waiting, paused, oldDone, ended } = fill(store, 320);
    // What it was: the 300 newest by creation, the open ones long gone from it.
    expect(store.listTasks({ limit: 300 }).some((t) => t.id === waiting.id)).toBe(false);

    const list = store.taskList(300);
    expect(list).toHaveLength(300);
    expect(list.map((t) => t.id)).toContain(waiting.id);
    expect(list.map((t) => t.id)).toContain(paused.id);
    expect(list.map((t) => t.id)).not.toContain(oldDone.id);
    // The other 298 are the latest ended ones, and the whole list is newest first.
    expect(list.filter((t) => t.status === "done").map((t) => t.id)).toEqual(ended.slice(-298).reverse().map((t) => t.id));
    expect(list.slice(-2).map((t) => t.id)).toEqual([paused.id, waiting.id]);
  });

  it("counts what it never shows before the limit, not after: stage runs and ended errands", () => {
    const store = new Store(openDb(":memory:"), new EventBus());
    const first = store.createTask(base("First"));
    store.db.prepare("update tasks set created_at = '2026-01-01T00:00:00.000Z', updated_at = '2026-01-01T00:00:00.000Z' where id = ?").run(first.id);
    for (let i = 0; i < 5; i++) store.createTask(base(`stage ${i}`, { kind: "stage" }));
    for (let i = 0; i < 5; i++) store.createTask(base(`errand ${i}`, { kind: "errand" }));
    const going = store.createTask(base("errand going", { kind: "errand", status: "running" }));
    store.createTask(base("stage going", { kind: "stage", status: "running" }));
    const thread = store.createTask(base("a thread", { kind: "message" }));

    // The chat shows an errand while it goes (the "thinking over…" line): an open one is listed, an ended one is not.
    expect(store.taskList(3).map((t) => t.title).sort()).toEqual([first.title, going.title, thread.title].sort());
  });

  it("keeps an open task even when the open ones alone fill the limit", () => {
    const store = new Store(openDb(":memory:"), new EventBus());
    for (let i = 0; i < 4; i++) store.createTask(base(`waiting ${i}`, { status: "waiting_approval" }));
    store.createTask(base("done"));
    expect(store.taskList(2).map((t) => t.status)).toEqual(["waiting_approval", "waiting_approval", "waiting_approval", "waiting_approval"]);
  });
});

describe("GET /api/tasks", () => {
  let hub: Hub | undefined;
  afterAll(async () => {
    await hub?.stop().catch(() => {});
  });

  it("lists an old task that still waits among more than 300 newer ones", { timeout: 60_000 }, async () => {
    const [port, consolePort, egressPort] = [await freePort(), await freePort(), await freePort()];
    const env = { PIOMIO_PORT: String(port), PIOMIO_CONSOLE_PORT: String(consolePort), PIOMIO_EGRESS_PORT: String(egressPort), TZ: "UTC" };
    hub = new Hub(loadConfig(env, { dataDir: mkdtempSync(join(tmpdir(), "piomio-tasks-")), builtinPluginsDir: join(fixtures, "plugins"), builtinAgentsDir: join(fixtures, "agents") }));
    await hub.start();
    const { waiting, paused } = fill(hub.store, 320);
    hub.store.createTask(base("stage", { kind: "stage", agentId: hub.settings.get().defaultAgent }));
    const cookie = `piomio_session=${hub.auth.createSession("main").token}`;
    const get = async (q: string) => (await (await fetch(`http://127.0.0.1:${port}/api/tasks${q}`, { headers: { cookie } })).json()) as Task[];

    const list = await get("?limit=300");
    expect(Array.isArray(list)).toBe(true);
    expect(list).toHaveLength(300);
    expect(list.find((t) => t.id === waiting.id)).toMatchObject({ status: "waiting_input", title: "Old, still waiting", conversationId: waiting.conversationId });
    expect(list.some((t) => t.id === paused.id)).toBe(true);
    expect(list.some((t) => t.kind === "stage")).toBe(false);
    // Asked by status, it answers as before.
    expect((await get("?status=waiting_input,paused&limit=300")).map((t) => t.id).sort()).toEqual([waiting.id, paused.id].sort());
  });
});
