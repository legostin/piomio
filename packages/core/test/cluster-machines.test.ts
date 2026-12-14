// Machines follow the lead too: a standby that reached no leader when a machine connected kept it itself (it runs
// nothing there, and the leader saw that computer offline). Once it reaches the leader again it lets the machine go,
// and the machine reconnects through it to the leader (server/forward.ts pipeToLeader).
import { afterAll, describe, expect, it } from "vitest";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { freePort } from "@piomio/testkit";
import { createNodeDaemon, generateKey, savePaired, type NodeDaemon } from "@piomio/node";
import { nowIso } from "@piomio/shared";
import { Hub, loadConfig } from "../src/index.ts";
import { joinCluster } from "../src/cluster.ts";

const fixtures = join(import.meta.dirname, "fixtures");

async function until<T>(fn: () => Promise<T | undefined | false> | T | undefined | false, what: string, timeoutMs = 30_000): Promise<T> {
  const t0 = Date.now();
  while (Date.now() - t0 < timeoutMs) {
    const v = await fn();
    if (v) return v as T;
    await new Promise((r) => setTimeout(r, 200));
  }
  throw new Error(`timed out waiting for ${what}`);
}

interface Machine {
  dir: string;
  env: NodeJS.ProcessEnv;
  deviceUrl: string;
  main: string;
  hub?: Hub;
}

async function machine(name: string): Promise<Machine> {
  const [port, consolePort, egressPort, devicePort] = [await freePort(), await freePort(), await freePort(), await freePort()];
  const deviceUrl = `https://127.0.0.1:${devicePort}`;
  return {
    dir: mkdtempSync(join(tmpdir(), `owl-cluster-mach-${name}-`)),
    deviceUrl,
    main: `http://127.0.0.1:${port}`,
    env: {
      PIOMIO_PORT: String(port),
      PIOMIO_CONSOLE_PORT: String(consolePort),
      PIOMIO_EGRESS_PORT: String(egressPort),
      PIOMIO_DEVICE_PORT: String(devicePort),
      PIOMIO_DEVICE_HOST: "127.0.0.1",
      PIOMIO_DEVICE_URLS: deviceUrl,
      PIOMIO_REPLICA_NAME: name,
      TZ: "UTC",
    },
  };
}

async function boot(m: Machine): Promise<Hub> {
  const config = loadConfig(m.env, { dataDir: m.dir, builtinPluginsDir: join(fixtures, "plugins"), builtinAgentsDir: join(fixtures, "agents"), ownNode: false });
  m.hub = new Hub(config);
  await m.hub.start();
  return m.hub;
}

describe("machines when a standby reaches the leader again", () => {
  const all: Machine[] = [];
  let daemon: NodeDaemon | undefined;
  afterAll(async () => {
    await daemon?.stop().catch(() => {});
    for (const m of all) await m.hub?.stop().catch(() => {});
  }, 60_000);

  it("lets a machine it kept itself go to the leader", { timeout: 120_000 }, async () => {
    // 2026-12-14: the Mac hub, back from a sleep as standby, took its own computer's node while it reached no leader,
    // and kept it: the VPS leader saw the Mac offline for 16 h.
    const mac = await machine("mac");
    const vps = await machine("vps");
    all.push(mac, vps);
    const a = await boot(mac);
    const { link } = a.cluster.invite();
    await joinCluster({ dataDir: vps.dir, link, name: "vps", urls: [vps.deviceUrl], nodeUrls: [] });
    const b = await boot(vps);
    await until(() => b.cluster.leaderTarget()?.link, "the vps's link to the mac");

    // A machine paired with the cluster, whose address is the standby's.
    const key = generateKey();
    const id = "mach_test";
    a.db.prepare("insert into machines(id, name, public_key, info, last_seen_at, created_at) values (?,?,?,?,?,?)").run(id, "pc", key.publicKey, null, null, nowIso());
    await until(() => b.db.prepare("select 1 from machines where id = ?").get(id), "the machine's row on the vps");

    // The standby reaches no leader for a while: it keeps the machine itself.
    const leaderTarget = b.cluster.leaderTarget.bind(b.cluster);
    b.cluster.leaderTarget = () => undefined;
    const home = join(vps.dir, "pc-node");
    savePaired(home, { hubUrl: vps.main, machineId: id, name: "pc" }, key);
    daemon = createNodeDaemon({ home, userHome: join(vps.dir, "pc-user"), log: () => {}, minBackoffMs: 100, maxBackoffMs: 500, files: false });
    daemon.client.start();
    await until(() => b.machines.connectedHere() === 1, "the machine at the standby itself");
    expect(a.machines.get(id)?.status).toBe("offline");

    // It reaches the leader again: the machine goes there.
    b.cluster.leaderTarget = leaderTarget;
    await until(() => a.machines.get(id)?.status === "online", "the machine at the leader");
    expect(b.machines.connectedHere()).toBe(0);
  });
});
