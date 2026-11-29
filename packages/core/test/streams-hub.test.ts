// Data streams in the hub (streams/store.ts, server/api.ts, cluster.ts): the API the apps read, the person's own
// changes, what a standby replica gets, and what a hub does with its unwritten tail when it stops leading.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { freePort } from "@piomio/testkit";
import { DbReplicator, type ReplEntry } from "@piomio/replica";
import type { Stream } from "@piomio/shared";
import { EventBus } from "../src/bus.ts";
import { MAIN_TABLES } from "../src/cluster.ts";
import { openDb } from "../src/db.ts";
import { Hub, loadConfig } from "../src/index.ts";
import { Streams } from "../src/streams/store.ts";

const fixtures = join(import.meta.dirname, "fixtures");
const me = { owner: "agent:assistant", external: false };

async function startHub(): Promise<{ hub: Hub; base: string }> {
  const [port, consolePort, egressPort] = [await freePort(), await freePort(), await freePort()];
  const config = loadConfig(
    { PIOMIO_PORT: String(port), PIOMIO_DEVICES: "0", PIOMIO_CONSOLE_PORT: String(consolePort), PIOMIO_EGRESS_PORT: String(egressPort), TZ: "UTC" },
    { dataDir: mkdtempSync(join(tmpdir(), "piomio-streams-")), builtinPluginsDirs: [join(fixtures, "plugins")], builtinAgentsDir: join(fixtures, "agents") },
  );
  const hub = new Hub(config);
  await hub.start();
  return { hub, base: config.publicUrl };
}

const chunks = (hub: Hub) => (hub.db.prepare("select count(*) as n from stream_chunks").get() as { n: number }).n;

describe("data streams over the hub's API", () => {
  let hub: Hub;
  let base = "";
  let cookie = "";
  let csrf = "";

  const raw = async (method: string, path: string, body?: unknown): Promise<{ status: number; json: any }> => {
    const r = await fetch(base + path, {
      method,
      headers: { ...(body !== undefined ? { "content-type": "application/json" } : {}), origin: base, ...(cookie ? { cookie } : {}), ...(csrf ? { "x-csrf": csrf } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const sc = r.headers.get("set-cookie");
    if (sc) cookie = sc.split(";")[0];
    const text = await r.text();
    return { status: r.status, json: text ? JSON.parse(text) : undefined };
  };
  const req = async (method: string, path: string, body?: unknown) => {
    const r = await raw(method, path, body);
    expect(r.status, `${method} ${path}: ${JSON.stringify(r.json)}`).toBe(200);
    return r.json;
  };

  beforeAll(async () => {
    ({ hub, base } = await startHub());
    await raw("POST", "/api/auth/setup", { token: hub.auth.setupToken, password: "integration-pass-1" });
    csrf = (await req("GET", "/api/bootstrap")).csrf;
  });

  afterAll(async () => {
    await hub?.stop();
  });

  it("serves streams, their points and items", async () => {
    hub.streams.write("site/ms", { value: 412, unit: "ms" }, me);
    hub.streams.write("cal", { item: { key: "e1", data: { title: "Standup" } } }, me);
    const list: Stream[] = await req("GET", "/api/streams");
    expect(list.map((s) => s.name)).toEqual(["cal", "site/ms"]);
    const ms = list.find((s) => s.name === "site/ms")!;
    expect(ms).toMatchObject({ kind: "series", unit: "ms", last: { value: 412 } });
    expect(await req("GET", `/api/streams/${ms.id}`)).toMatchObject({ id: ms.id, name: "site/ms" });
    expect(await req("GET", `/api/streams/${ms.id}/points?buckets=10`)).toMatchObject({ kind: "points", points: [[expect.any(Number), 412]] });
    expect(await req("GET", `/api/streams/${ms.id}/points?from=abc&to=&buckets=x`)).toMatchObject({ kind: "points", points: [[expect.any(Number), 412]] });
    expect(await req("GET", `/api/streams/${ms.id}/points?from=0&to=1000`)).toEqual({ kind: "points", points: [] });
    expect(await req("GET", `/api/streams/${list[0].id}/items`)).toMatchObject([{ key: "e1", data: { title: "Standup" } }]);
    expect((await raw("GET", "/api/streams/str_nope")).status).toBe(404);
    expect((await raw("GET", `/api/streams/${ms.id}/items`)).status).toBe(400);
  });

  it("refuses a stream under a plugin's name to anyone but the plugin", () => {
    const plugin = hub.plugins.list()[0].id;
    expect(() => hub.streams.write(`${plugin}/x`, { value: 1 }, me)).toThrowError(expect.objectContaining({ code: "reserved" }));
  });

  it("the person renames a stream, which clears an outside mark; a bad value is a 400", async () => {
    const st = hub.streams.write("out", { value: 1, title: "From outside" }, { owner: "agent:scout", external: true });
    expect(st.external).toBe(true);
    expect(await req("PATCH", `/api/streams/${st.id}`, { title: "Mine", retentionDays: 7 })).toMatchObject({ title: "Mine", external: false, retentionDays: 7 });
    expect((await raw("PATCH", `/api/streams/${st.id}`, { retentionDays: 999 })).status).toBe(400);
    expect(await req("DELETE", `/api/streams/${st.id}`)).toEqual({ ok: true });
    expect(hub.streams.get(st.id)).toBeUndefined();
    expect((await raw("DELETE", `/api/streams/${st.id}`)).status).toBe(404);
  });
});

describe("data streams across hub replicas", () => {
  it("a standby reads what the leader wrote out", () => {
    const tables = MAIN_TABLES.filter((t) => ["streams", "stream_chunks", "stream_items"].includes(t.name));
    const replica = (origin: string) => {
      const db = openDb(":memory:");
      const r = new DbReplicator({ db, origin, tables });
      r.install();
      return { db, r };
    };
    const a = replica("a");
    const b = replica("b");
    const leader = new Streams({ db: a.db, bus: new EventBus() });
    const t0 = Date.now() - 10_000;
    leader.write("m", { points: [0, 1, 2].map((i) => ({ at: new Date(t0 + i * 1000).toISOString(), value: i * 10 })) }, me);
    leader.write("set", { item: { key: "k", data: { title: "T" } } }, me);
    leader.flush();
    a.r.drain();
    b.r.apply(JSON.parse(JSON.stringify(a.r.changesSince(b.r.vector(), 100).entries)) as ReplEntry[]);
    const standby = new Streams({ db: b.db, bus: new EventBus() });
    expect(standby.points("m")).toEqual({ kind: "points", points: [[t0, 0], [t0 + 1000, 10], [t0 + 2000, 20]] });
    expect(standby.get("m")!.last!.value).toBe(20);
    expect(standby.items("set")).toMatchObject([{ key: "k", data: { title: "T" } }]);
  });
});

describe("a hub that stops leading", () => {
  it("writes its tail out when it hands the lead over", async () => {
    const { hub } = await startHub();
    try {
      hub.streams.write("m", { value: 1 }, me);
      expect(chunks(hub)).toBe(0);
      await hub.standby();
      expect(chunks(hub)).toBe(1);
    } finally {
      await hub.stop();
    }
  });

  it("drops its tail when another took the lead while it slept", async () => {
    const { hub } = await startHub();
    try {
      hub.streams.write("m", { value: 1 }, me);
      await hub.standby({ stale: true });
      hub.streams.flush();
      expect(chunks(hub)).toBe(0);
    } finally {
      await hub.stop();
    }
  });

  it("writes its tail out when it stops", async () => {
    const { hub } = await startHub();
    hub.streams.write("m", { value: 1 }, me);
    await hub.stop();
    const db = openDb(join(hub.config.dataDir, "piomio.db"));
    expect((db.prepare("select count(*) as n from stream_chunks").get() as { n: number }).n).toBe(1);
    db.close();
  });
});
