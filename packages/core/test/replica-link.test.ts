// A link between replicas stays up while its peer is busy sending: on a slow uplink a file's piece holds the pong (and
// every answer) back for seconds, so bytes arriving count as alive too; a peer that sends nothing at all is dropped.
import { afterEach, describe, expect, it } from "vitest";
import { once } from "node:events";
import type { AddressInfo } from "node:net";
import WebSocket, { WebSocketServer } from "ws";
import { linkCall, linkPeer, serveLink, type LinkAnswer, type LinkServer } from "../src/replica-link.ts";

const open: { wss: WebSocketServer; client: WebSocket; timer?: NodeJS.Timeout }[] = [];

afterEach(async () => {
  for (const o of open.splice(0)) {
    clearInterval(o.timer);
    o.client.terminate();
    for (const c of o.wss.clients) c.terminate();
    await new Promise((r) => o.wss.close(r));
  }
});

/** A peer that never answers pings, as one whose pongs wait behind a big frame. */
async function deafPeer(): Promise<{ client: WebSocket; server: WebSocket; o: (typeof open)[number] }> {
  const wss = new WebSocketServer({ host: "127.0.0.1", port: 0, autoPong: false });
  await once(wss, "listening");
  const client = new WebSocket(`ws://127.0.0.1:${(wss.address() as AddressInfo).port}`);
  const [[server]] = await Promise.all([once(wss, "connection"), once(client, "open")]);
  const o = { wss, client };
  open.push(o);
  return { client, server: server as WebSocket, o };
}

describe("a replica link", () => {
  it("stays up while the peer's bytes keep coming, though no pong does", async () => {
    const { client, server, o } = await deafPeer();
    let heard = 0;
    linkPeer(client, { pingMs: 100, onBytes: () => heard++ });
    o.timer = setInterval(() => server.send(Buffer.alloc(64 * 1024)), 30);
    await new Promise((r) => setTimeout(r, 600));
    expect(client.readyState).toBe(WebSocket.OPEN);
    expect(heard).toBeGreaterThan(0);
  });

  it("drops a peer that sends nothing and answers no ping", async () => {
    const { client } = await deafPeer();
    linkPeer(client, { pingMs: 100 });
    await once(client, "close");
    expect(client.readyState).toBe(WebSocket.CLOSED);
  });
});

describe("a replica call over a link", () => {
  it("brings a big answer in pieces to a caller that asks for them, and whole to an older one", async () => {
    const { client, server } = await deafPeer();
    const big = { entries: Array.from({ length: 30 }, (_, i) => ({ i, row: "é".repeat(100_000) })), more: false };
    const seen: unknown[] = [];
    const answers: LinkServer = {
      call: async (_from, c) => {
        seen.push(c);
        return { status: 200, body: c.path === "/api/replica/hello" ? { role: "leader" } : big };
      },
      deviceUrl: () => "https://127.0.0.1:1",
      mainUrl: () => "http://127.0.0.1:1",
      consoleUrl: () => "http://127.0.0.1:1",
      mark: () => "m",
      fingerprint: () => "f",
    };
    serveLink(linkPeer(server), "rep_a", answers);
    const rpc = linkPeer(client);
    const messages: number[] = [];
    client.on("message", (d: Buffer) => messages.push(d.length));

    const a = await linkCall(rpc, { method: "POST", path: "/api/replica/changes", body: { db: "main" } }, 10_000);
    expect(a).toEqual({ status: 200, body: big });
    // Six megabytes of JSON came as pieces of about a megabyte each (base64).
    expect(messages.length).toBeGreaterThan(4);
    expect(Math.max(...messages)).toBeLessThan(1.5 * 1024 * 1024);
    // The handler saw the call as before, without the ask for pieces.
    expect(seen[0]).toEqual({ method: "POST", path: "/api/replica/changes", body: { db: "main" } });

    // A small answer comes whole; so does a big one to a caller that does not ask for pieces (an older replica).
    expect(await linkCall(rpc, { method: "GET", path: "/api/replica/hello" }, 10_000)).toEqual({ status: 200, body: { role: "leader" } });
    expect(await rpc.request<LinkAnswer>("replica.call", { method: "POST", path: "/api/replica/changes" }, { timeoutMs: 10_000 })).toEqual({ status: 200, body: big });
  });
});
