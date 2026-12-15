import { afterEach, describe, expect, it } from "vitest";
import { WebSocketServer } from "ws";
import type { AddressInfo } from "node:net";
import { mkdtempSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createNodeDaemon, type NodeDaemon } from "../src/daemon.ts";
import { savePaired } from "../src/home.ts";
import { generateKey } from "../src/keys.ts";

// A hub that names itself (`id`, which may change, as a standby's /node/ws names the leader it hands the machine to)
// and refuses each machine as already connected, counting the tries.
async function namingHub(id: string) {
  const wss = new WebSocketServer({ port: 0, host: "127.0.0.1" });
  await new Promise<void>((r) => wss.once("listening", () => r()));
  const hub = { id, tries: 0, url: `http://127.0.0.1:${(wss.address() as AddressInfo).port}`, close: () => new Promise<void>((r) => wss.close(() => r())) };
  wss.on("connection", (ws) => {
    hub.tries++;
    ws.send(JSON.stringify({ type: "challenge", nonce: "n", hub: hub.id }));
    ws.on("message", () => ws.close(4409, "already connected"));
  });
  return hub;
}

async function until(fn: () => boolean, what: string, ms = 5000) {
  const end = Date.now() + ms;
  while (!fn()) {
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 10));
  }
}

const stops: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const s of stops.splice(0).reverse()) await s();
});

describe("a hub replica's own computer when the lead moves", () => {
  it("links to the leader again once its own hub stops handing it on", async () => {
    // 2026-12-14: the Mac's own node reached the VPS leader through its standby hub, so its own link to the VPS
    // stopped as a second one; the Mac hub, back from a sleep, then kept the node itself, and the VPS saw this
    // computer offline for 16 h, until the hub restarted.
    const own = await namingHub("rep_vps");
    const vps = await namingHub("rep_vps");
    stops.push(own.close, vps.close);
    const root = realpathSync.native(mkdtempSync(join(tmpdir(), "obn-links-")));
    const home = join(root, "node");
    savePaired(home, { hubUrl: own.url, machineId: "mach_x", name: "mac", hubUrls: [own.url, vps.url] }, generateKey());
    const logs: string[] = [];
    const daemon: NodeDaemon = createNodeDaemon({ home, userHome: join(root, "user"), log: (m) => logs.push(m), minBackoffMs: 20, maxBackoffMs: 40, files: false });
    stops.push(() => daemon.stop());
    daemon.client.start();

    await until(() => logs.some((l) => l.includes("no second link")), "the link to the VPS to stop as a second one");
    const before = vps.tries;
    await new Promise((r) => setTimeout(r, 200));
    expect(vps.tries).toBe(before);

    // The own hub now keeps the machine itself (it reaches no leader).
    own.id = "rep_mac";
    await until(() => vps.tries > before, "a new link to the VPS");
    await new Promise((r) => setTimeout(r, 200));
    expect(vps.tries).toBeGreaterThan(before + 1);
  });
});
