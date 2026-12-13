import { afterEach, describe, expect, it } from "vitest";
import { WebSocketServer } from "ws";
import type { AddressInfo } from "node:net";
import { NodeClient } from "../src/client.ts";
import { generateKey } from "../src/keys.ts";

// A hub that closes every node socket with the given code and reason, counting the tries.
async function closingHub(code: number, reason: string) {
  const wss = new WebSocketServer({ port: 0, host: "127.0.0.1" });
  await new Promise<void>((r) => wss.once("listening", () => r()));
  const hub = { tries: 0, url: `http://127.0.0.1:${(wss.address() as AddressInfo).port}`, close: () => new Promise<void>((r) => wss.close(() => r())) };
  wss.on("connection", (ws) => {
    hub.tries++;
    ws.close(code, reason);
  });
  return hub;
}

const service = { policy: { onChange() {}, watch: () => () => {} }, detach: async () => {}, abortAll: async () => {} } as any;
const stops: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const s of stops.splice(0)) await s();
});

function client(hubUrl: string, fatal: string[]) {
  const c = new NodeClient({ hubUrl, machineId: "mach_x", secretKey: "", service, log: () => {}, minBackoffMs: 20, maxBackoffMs: 40, onFatal: (m) => fatal.push(m) });
  stops.push(() => c.stop());
  return c;
}

async function until(fn: () => boolean, what: string, ms = 5000) {
  const end = Date.now() + ms;
  while (!fn()) {
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 10));
  }
}

describe("a hub closing the node's socket", () => {
  it("keeps trying when the hub only ran out of time waiting for the answer to its challenge", async () => {
    // 2026-11-10: a slow hub closed the vps node with 4401 "auth timeout"; the node took it for a revocation,
    // exited 1 and systemd never started it again. Older hubs still send that.
    const hub = await closingHub(4401, "auth timeout");
    stops.push(hub.close);
    const fatal: string[] = [];
    client(hub.url, fatal).start();
    await until(() => hub.tries >= 3, "three tries");
    expect(fatal).toEqual([]);
  });

  it("keeps trying on the newer timeout code", async () => {
    const hub = await closingHub(4408, "auth timeout");
    stops.push(hub.close);
    const fatal: string[] = [];
    client(hub.url, fatal).start();
    await until(() => hub.tries >= 3, "three tries");
    expect(fatal).toEqual([]);
  });

  it("stops for good when the hub refuses the machine", async () => {
    const hub = await closingHub(4401, "unauthorized");
    stops.push(hub.close);
    const fatal: string[] = [];
    const c = client(hub.url, fatal);
    c.start();
    await until(() => fatal.length > 0, "the refusal");
    expect(c.state).toBe("stopped");
    expect(hub.tries).toBe(1);
  });
});

describe("one hub under two addresses", () => {
  // 2026-12: the Mac's own node kept a second link to its own hub through the tailnet name: 4409 refusals, the two
  // links replacing each other (1005) and a retry every minute, tens of thousands of lines in the hub's log.
  async function namingHub(id: string) {
    const wss = new WebSocketServer({ port: 0, host: "127.0.0.1" });
    await new Promise<void>((r) => wss.once("listening", () => r()));
    const hub = { tries: 0, url: `http://127.0.0.1:${(wss.address() as AddressInfo).port}`, close: () => new Promise<void>((r) => wss.close(() => r())) };
    wss.on("connection", (ws) => {
      hub.tries++;
      ws.send(JSON.stringify({ type: "challenge", nonce: "n", hub: id }));
      ws.on("message", () => ws.close(4409, "already connected"));
    });
    return hub;
  }

  it("stops a second link once the hub names itself as the one it already has", async () => {
    const hub = await namingHub("rep_mac");
    stops.push(hub.close);
    const logs: string[] = [];
    const c = new NodeClient({ hubUrl: hub.url, machineId: "mach_x", secretKey: "", service, log: (m) => logs.push(m), minBackoffMs: 20, maxBackoffMs: 40, secondary: true, onHub: (id) => id !== "rep_mac" });
    stops.push(() => c.stop());
    c.start();
    await until(() => c.state === "stopped", "the link to stop");
    await new Promise((r) => setTimeout(r, 150));
    expect(hub.tries).toBe(1);
    expect(c.hubId).toBe("rep_mac");
    expect(logs.some((l) => l.includes("no second link"))).toBe(true);
  });

  it("keeps a link to another replica", async () => {
    const hub = await namingHub("rep_vps");
    stops.push(hub.close);
    const c = new NodeClient({ hubUrl: hub.url, machineId: "mach_x", secretKey: generateKey().secretKey, service, log: () => {}, minBackoffMs: 20, maxBackoffMs: 40, secondary: true, onHub: (id) => id !== "rep_mac" });
    stops.push(() => c.stop());
    c.start();
    await until(() => hub.tries >= 3, "three tries");
    expect(c.state).not.toBe("stopped");
  });
});
