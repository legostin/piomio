// Two leaders after a stall (2026-12-14): the Mac stood by while the VPS led, its replica calls over their link timed
// out for an hour (big answers on a slow tailnet path), yet the link stayed up and pinged. A peer counted as there only
// while its hello answered or bytes came within GONE_MS (8 s), but the link pings every 10 s: in a quiet gap the Mac
// found no one there and led too, and both ran the same task's review.
import { afterAll, describe, expect, it } from "vitest";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { freePort } from "@piomio/testkit";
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
  hub?: Hub;
}

async function machine(name: string): Promise<Machine> {
  const [port, consolePort, egressPort, devicePort] = [await freePort(), await freePort(), await freePort(), await freePort()];
  const deviceUrl = `https://127.0.0.1:${devicePort}`;
  return {
    dir: mkdtempSync(join(tmpdir(), `owl-cluster-split-${name}-`)),
    deviceUrl,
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

function hubOf(m: Machine): Hub {
  const config = loadConfig(m.env, { dataDir: m.dir, builtinPluginsDir: join(fixtures, "plugins"), builtinAgentsDir: join(fixtures, "agents"), ownNode: false });
  m.hub = new Hub(config);
  return m.hub;
}

describe("a leader whose replica calls stall while its link stays up", () => {
  const all: Machine[] = [];
  afterAll(async () => {
    for (const m of all) await m.hub?.stop().catch(() => {});
  }, 60_000);

  it("is not taken as gone by the standby", { timeout: 120_000 }, async () => {
    const vps = await machine("vps");
    const mac = await machine("mac");
    all.push(vps, mac);
    const a = hubOf(vps);
    // The VPS's own pings are far apart, so what the Mac hears from it is only its pongs, every link ping (10 s).
    a.cluster.linkPingMs = 3_600_000;
    await a.start();
    const { link } = a.cluster.invite();
    await joinCluster({ dataDir: mac.dir, link, name: "mac", urls: [mac.deviceUrl], nodeUrls: [] });
    const b = hubOf(mac);
    // The Mac leads as soon as no one ahead of it is there (as the primary it would at once).
    b.cluster.takeoverAfter = 0;
    await b.start();
    await until(() => b.cluster.leaderTarget()?.link, "the mac's link to the vps leader");
    expect(a.cluster.role).toBe("leader");
    expect(b.cluster.role).toBe("standby");

    // The VPS stalls: its answers to replica calls never come, and it sends nothing of its own. Its link still pongs.
    const ca = a.cluster as any;
    ca.running = false;
    for (const t of ca.timers) clearInterval(t);
    ca.serveCall = () => new Promise(() => {});

    const t0 = Date.now();
    while (Date.now() - t0 < 30_000) {
      expect(b.cluster.role, `the mac took the lead after ${Math.round((Date.now() - t0) / 1000)} s`).toBe("standby");
      await new Promise((r) => setTimeout(r, 200));
    }
    expect(a.cluster.role).toBe("leader");
  });
});
