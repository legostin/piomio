// hub.started end to end, in one hub process: its own launch reaches its triggers once the engine's boot is over (so a
// trigger that just caught up is not run again), a standby's arrival is named by that replica, and a hub that does not
// lead takes none.

import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { freePort } from "@piomio/testkit";
import type { HubStarted } from "../src/bus.ts";
import { hubDbFile, openDb } from "../src/db.ts";
import { Hub, loadConfig } from "../src/index.ts";

const fixtures = join(import.meta.dirname, "fixtures");

const until = async <T>(fn: () => T | Promise<T>, what: string, timeoutMs = 8000): Promise<NonNullable<T>> => {
  const end = Date.now() + timeoutMs;
  for (;;) {
    const v = await fn();
    if (v) return v as NonNullable<T>;
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 25));
  }
};

const trigger = (over: Record<string, unknown>) => ({
  kind: "signal", name: "At a start", prompt: "Say hello.", agentId: "assistant", enabled: true, maxRunsPerDay: 24,
  createdAt: "2026-10-01T00:00:00Z", updatedAt: "2026-10-01T00:00:00Z", createdBy: "user", report: false, state: {},
  ...over,
});

const hubs: Hub[] = [];
afterEach(async () => {
  for (const h of hubs.splice(0)) await h.stop().catch(() => {});
});

/** A hub on a fresh data folder with these triggers kept; `seen`: every hub.started on its bus, from before it starts. */
async function startHub(triggers: Array<Record<string, unknown>>, o: { replica?: { id: string; name: string } } = {}) {
  const [port, consolePort, egressPort] = [await freePort(), await freePort(), await freePort()];
  const dataDir = mkdtempSync(join(tmpdir(), "piomio-hub-started-"));
  const db = openDb(hubDbFile(dataDir));
  const kv = db.prepare("insert into plugin_kv(plugin_id, key, value) values ('triggers', ?, ?)");
  kv.run("initialized", "true");
  for (const t of triggers) kv.run(`trigger:${t.id}`, JSON.stringify(t));
  if (o.replica)
    db.prepare("insert into replicas(id, name, public_key, urls, node_urls, priority, created_at) values (?,?,?,?,?,?,?)").run(o.replica.id, o.replica.name, "k", "[]", "[]", 2, "2026-10-01T00:00:00Z");
  db.close();
  const config = loadConfig(
    { PIOMIO_PORT: String(port), PIOMIO_DEVICES: "0", PIOMIO_CONSOLE_PORT: String(consolePort), PIOMIO_EGRESS_PORT: String(egressPort), TZ: "UTC" },
    { dataDir, builtinPluginsDirs: [], builtinAgentsDir: join(fixtures, "agents") },
  );
  const hub = new Hub(config);
  hubs.push(hub);
  const seen: HubStarted[] = [];
  hub.bus.on("hub.started", (h) => seen.push(h));
  await hub.start();
  return { hub, seen };
}

describe("hub.started in a hub", () => {
  it("tells its triggers of its own launch, once, after the engine's boot", async () => {
    const { hub, seen } = await startHub([trigger({ id: "t_start", on: [{ type: "hub.started" }] })]);
    const run = await until(async () => (await hub.triggers.engine?.runs("t_start"))?.[0], "the trigger's run at the start");
    expect(run).toMatchObject({ reason: "signal", status: "started" });
    expect(hub.store.listTasks({ limit: 10 }).filter((t) => t.triggerId === "t_start")).toHaveLength(1);
    expect(seen).toHaveLength(1);
    expect(seen[0]).toMatchObject({ machineId: "local", reason: "launch" });
    expect(seen[0].name).toBe(hub.machines.localName());
    expect(Number.isNaN(Date.parse(seen[0].at))).toBe(false);
    // A first launch on a fresh data folder: nothing says how long it was away.
    expect(seen[0]).not.toHaveProperty("awaySec");
    // Flushed again (the watcher's next tick): the launch was taken, nothing more comes.
    await hub.arrivals.flush();
    expect(seen).toHaveLength(1);
  });

  it("runs a daily trigger that asks for a day's idle at a start once: its catch-up, not the start too", async () => {
    const { hub, seen } = await startHub([
      trigger({
        id: "t_daily", kind: "schedule", cron: "0 9 * * *", report: true,
        on: [{ type: "hub.started", idleMinutes: 1440 }],
        // Its slot passed while the hub was off.
        state: { nextRunAt: "2026-10-02T09:00:00.000Z" },
      }),
    ]);
    await until(() => seen.length === 1, "the launch on the bus");
    const engine = hub.triggers.engine!;
    await until(() => engine.ctx.store.stateGet("t_daily", "__filtered") === 1, "the start signal left out");
    const runs = await engine.runs("t_daily");
    expect(runs.map((r) => r.reason)).toEqual(["catch-up"]);
    expect(hub.store.listTasks({ limit: 10 }).filter((t) => t.triggerId === "t_daily")).toHaveLength(1);
  });

  it("runs the same trigger at a start when a day went by without a run and no slot was missed", async () => {
    const next = new Date(Date.now() + 3600_000).toISOString();
    const { hub } = await startHub([
      trigger({
        id: "t_daily", kind: "schedule", cron: "0 9 * * *", report: true,
        on: [{ type: "hub.started", idleMinutes: 1440 }],
        state: { nextRunAt: next, lastRunAt: new Date(Date.now() - 25 * 3600_000).toISOString() },
      }),
    ]);
    const run = await until(async () => (await hub.triggers.engine?.runs("t_daily"))?.[0], "the run at the start");
    expect(run.reason).toBe("signal");
  });

  it("names a standby's arrival by that replica, whatever the body says", async () => {
    const { hub, seen } = await startHub([], { replica: { id: "r_vps", name: "vps" } });
    await until(() => seen.length === 1, "its own launch");
    const at = new Date().toISOString();
    expect(hub.arrived("r_vps", { reason: "wake", at, awaySec: 7200.4, machineId: "local", name: "Somebody else" })).toBe(true);
    expect(seen[1]).toEqual({ machineId: "r_vps", name: "vps", reason: "wake", at, awaySec: 7200 });
  });

  it("refuses an arrival that is not a launch or a wake at a time", async () => {
    const { hub, seen } = await startHub([]);
    await until(() => seen.length === 1, "its own launch");
    const at = new Date().toISOString();
    for (const bad of [undefined, null, "wake", { reason: "lead", at }, { reason: "wake" }, { reason: "wake", at: "soon" }, { reason: "launch", at, awaySec: -1 }, { reason: "launch", at, awaySec: "long" }])
      expect(hub.arrived("r_vps", bad), JSON.stringify(bad)).toBe(false);
    expect(seen).toHaveLength(1);
  });

  it("keeps an arrival while its lead may be stale after a sleep: another replica may have run things meanwhile", async () => {
    const { hub, seen } = await startHub([]);
    await until(() => seen.length === 1, "its own launch");
    let stale = true;
    hub.cluster.staleLead = () => stale;
    const wake = { reason: "wake", at: new Date().toISOString(), awaySec: 30_000 };
    expect(hub.arrived(undefined, wake)).toBe(false);
    expect(hub.arrived("r_vps", wake)).toBe(false);
    expect(seen).toHaveLength(1);
    // It heard nobody led meanwhile (or stood down, and then it does not lead): the next try is taken.
    stale = false;
    expect(hub.arrived(undefined, wake)).toBe(true);
    expect(seen).toHaveLength(2);
  });

  it("a hub of one is never stale", async () => {
    const { hub, seen } = await startHub([]);
    await until(() => seen.length === 1, "its own launch");
    expect(hub.cluster.staleLead()).toBe(false);
  });

  it("takes no arrival while it does not lead", async () => {
    const { hub, seen } = await startHub([]);
    await until(() => seen.length === 1, "its own launch");
    await hub.standby();
    expect(hub.arrived("r_vps", { reason: "wake", at: new Date().toISOString() })).toBe(false);
    expect(seen).toHaveLength(1);
  });
});
