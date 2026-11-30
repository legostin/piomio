// Joining as a replica hands over everything the hub holds (its database, the sealed vault, the phones' TLS key), so it
// takes an invite made for a replica: one for a computer or a phone does not do, a lost answer is repeated only to the
// holder of the same invite, wrong codes run out, and the tools that make one or hand the vault key over are the
// person's own yes every time.
import { afterAll, describe, expect, it } from "vitest";
import { mkdtempSync } from "node:fs";
import { freePort } from "@piomio/testkit";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pinnedRequest } from "@piomio/replica";
import { Hub, loadConfig } from "../src/index.ts";
import { parseReplicaLink } from "../src/cluster.ts";
import { OWN_CARD_TOOLS } from "../src/tools/hub-tools.ts";

const fixtures = join(import.meta.dirname, "fixtures");
const key = (n: number) => Buffer.alloc(32, n).toString("base64url");

describe("joining as a replica", () => {
  let hub: Hub;
  let deviceUrl: string;
  afterAll(async () => {
    await hub?.stop().catch(() => {});
  }, 60_000);

  const boot = async () => {
    if (hub) return hub;
    const [port, consolePort, egressPort, devicePort] = [await freePort(), await freePort(), await freePort(), await freePort()];
    deviceUrl = `https://127.0.0.1:${devicePort}`;
    const env = { PIOMIO_PORT: String(port), PIOMIO_CONSOLE_PORT: String(consolePort), PIOMIO_EGRESS_PORT: String(egressPort), PIOMIO_DEVICE_PORT: String(devicePort), PIOMIO_DEVICE_HOST: "127.0.0.1", PIOMIO_DEVICE_URLS: deviceUrl, PIOMIO_REPLICA_NAME: "mac", TZ: "UTC" };
    const config = loadConfig(env, { dataDir: mkdtempSync(join(tmpdir(), "piomio-replica-invite-")), builtinPluginsDir: join(fixtures, "plugins"), builtinAgentsDir: join(fixtures, "agents"), ownNode: false });
    hub = new Hub(config);
    await hub.start();
    return hub;
  };
  const joining = (code: string, publicKey: string) => ({ code, publicKey, name: "vps", urls: [], nodeUrls: [] });

  it("takes only an invite made for a replica, and leaves a device's invite to its device", { timeout: 60_000 }, async () => {
    const a = await boot();
    const { code } = parseReplicaLink(a.cluster.invite().link);
    const forDevice = a.createInvite().code;
    expect(() => a.cluster.join(joining(forDevice, key(1)))).toThrow(/expired or was already used/);
    expect(a.invites.valid(forDevice)).toBe(true);
    expect(a.db.prepare("select count(*) as n from replicas where public_key = ?").get(key(1))).toEqual({ n: 0 });

    const snap = a.cluster.join(joining(code, key(2)));
    expect(snap.id).toMatch(/^rep_/);
    expect(snap.db.length).toBeGreaterThan(0);
  });

  it("repeats a lost answer only to the one holding the same invite", { timeout: 60_000 }, async () => {
    const a = await boot();
    const { code } = parseReplicaLink(a.cluster.invite().link);
    const first = a.cluster.join(joining(code, key(3)));
    // The same machine again, its answer lost on the way: the same code and key.
    expect(a.cluster.join(joining(code, key(3))).id).toBe(first.id);
    // The key alone (it is public), or with another code, gets nothing.
    expect(() => a.cluster.join(joining("", key(3)))).toThrow(/expired or was already used/);
    expect(() => a.cluster.join(joining(a.createInvite().code, key(3)))).toThrow(/expired or was already used/);
    const other = parseReplicaLink(a.cluster.invite().link).code;
    a.cluster.join(joining(other, key(4)));
    expect(() => a.cluster.join(joining(other, key(3)))).toThrow(/expired or was already used/);
  });

  it("lasts ten minutes, as its tool says", { timeout: 60_000 }, async () => {
    const a = await boot();
    const { code } = parseReplicaLink(a.cluster.invite().link);
    const row = a.db.prepare("select expires_at as at, kind from invites where code = ?").get(code) as { at: string; kind: string };
    expect(row.kind).toBe("replica");
    expect(Date.parse(row.at) - Date.now()).toBeLessThanOrEqual(10 * 60_000);
    expect(Date.parse(row.at) - Date.now()).toBeGreaterThan(9 * 60_000);
  });

  it("stops answering an address after ten wrong codes, and writes each one down", { timeout: 60_000 }, async () => {
    const a = await boot();
    a.cluster.invite();
    const fingerprint = a.deviceTls().fingerprint;
    const ask = (code: string) => pinnedRequest(`${deviceUrl}/api/replica/join`, { method: "POST", body: JSON.stringify(joining(code, key(9))), fingerprint, timeoutMs: 20_000, headers: { "content-type": "application/json" } });
    for (let i = 0; i < 10; i++) expect((await ask(`WRONG${String(i).padStart(3, "0")}`)).status).toBe(403);
    expect((await ask("WRONG999")).status).toBe(429);
    // A right code does not get through either, until the pause is over.
    expect((await ask(parseReplicaLink(a.cluster.invite().link).code)).status).toBe(429);
    expect(a.audit.list({ limit: 50 }).filter((e) => e.action === "replica.join-refused").length).toBe(10);
  });

  it("is the person's own yes every time: no reviewer, no standing rule", { timeout: 60_000 }, async () => {
    const a = await boot();
    for (const tool of ["hub_cluster_invite", "hub_replica_unlock"]) {
      expect(OWN_CARD_TOOLS.has(tool), tool).toBe(true);
      const card = a.approvals.create({ sessionId: "s1", conversationId: "c1", agentId: "assistant", tool, input: {}, summary: tool, effect: "external", tainted: false });
      a.approvals.resolve(card.id, "approve", { via: "web", remember: true });
      expect(a.rules.list().filter((r) => r.tool === tool), tool).toEqual([]);
    }
  });
});
