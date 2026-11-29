import { afterEach, describe, expect, it } from "vitest";
import { WebSocketServer } from "ws";
import type { AddressInfo } from "node:net";
import { NodeClient } from "../src/client.ts";
import { generateKey } from "../src/keys.ts";

// A hub that lets the node in and answers node.hello, but never node.ping. With `chatty` it keeps sending other
// frames, as a hub does while a big message (an update's bundle) is on its way.
async function silentHub(chatty: boolean) {
  const wss = new WebSocketServer({ port: 0, host: "127.0.0.1" });
  await new Promise<void>((r) => wss.once("listening", () => r()));
  const hub = { connections: 0, url: `http://127.0.0.1:${(wss.address() as AddressInfo).port}`, close: () => new Promise<void>((r) => wss.close(() => r())) };
  const timers: NodeJS.Timeout[] = [];
  wss.on("connection", (ws) => {
    hub.connections++;
    ws.send(JSON.stringify({ type: "challenge", nonce: "n" }));
    ws.on("message", (data) => {
      const msg = JSON.parse(String(data));
      if (msg.type === "auth") return ws.send(JSON.stringify({ type: "ok" }));
      if (msg.method === "node.hello") ws.send(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: { machineId: "mach_x", name: "x" } }));
    });
    if (chatty) timers.push(setInterval(() => ws.readyState === ws.OPEN && ws.send(JSON.stringify({ jsonrpc: "2.0", method: "hub.noise", params: {} })), 40));
  });
  const close = hub.close;
  hub.close = async () => {
    for (const t of timers) clearInterval(t);
    for (const c of wss.clients) c.terminate();
    await close();
  };
  return hub;
}

const service = {
  policy: { onChange() {}, watch: () => () => {}, get: () => ({ allowedDirs: [], workspacesRoot: "/tmp", exec: { enabled: false } }) },
  brains: { probeAll: async () => [], available: () => [] },
  attach() {},
  detach: async () => {},
  abortAll: async () => {},
} as any;

const stops: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const s of stops.splice(0)) await s();
});

async function run(chatty: boolean) {
  const hub = await silentHub(chatty);
  stops.push(hub.close);
  const c = new NodeClient({ hubUrl: hub.url, machineId: "mach_x", secretKey: generateKey().secretKey, service, log: () => {}, pingIntervalMs: 100, pingTimeoutMs: 200, minBackoffMs: 20, maxBackoffMs: 40 });
  stops.push(() => c.stop());
  c.start();
  await c.waitOnline(5000);
  await new Promise((r) => setTimeout(r, 1200));
  return hub.connections;
}

describe("a hub that is slow to answer the node's pings", () => {
  it("is not left while its bytes keep coming", async () => {
    // 2026-11-29: an update's 2 MB bundle crawled to vps over the replica link; the pings behind it timed out, the node
    // reconnected, and the update broke off ("RPC peer closed").
    expect(await run(true)).toBe(1);
  });

  it("is left when nothing comes from it at all", async () => {
    expect(await run(false)).toBeGreaterThan(1);
  });
});
