// Computer use, from a plugin's core call to a Mac's desktop app: the hub's own app, a paired computer's through its
// node, and what is refused. The apps are the testkit's stand-in.

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AgentDef, ComputerApp } from "@piomio/shared";
import { fakeApp, freePort, startFakeComputer, type FakeComputer } from "@piomio/testkit";
import { AppLink, PolicyStore, createNodeDaemon, pair, type NodeDaemon } from "@piomio/node";
import { Hub } from "../src/app.ts";
import { loadConfig } from "../src/config.ts";
import { createCoreCall } from "../src/core-call.ts";
import { suggestRule } from "../src/policy/engine.ts";

const root = realpathSync.native(mkdtempSync(join(tmpdir(), "obc-")));
let hub: Hub;
let own: FakeComputer;
let other: FakeComputer;
const daemons: NodeDaemon[] = [];
let core: ReturnType<typeof createCoreCall>;
let hostDir: string | undefined;

const agent = (id: string, machines?: string[]): AgentDef => ({
  id, name: id, description: "", brains: [], initiative: 0, tools: ["*"], skills: [], policyProfile: "default", budget: { backgroundRunsPerDay: 0 }, prompt: "", source: "user",
  ...(machines ? { machines } : {}),
});

async function node(name: string, computer?: AppLink): Promise<string> {
  const home = join(root, name);
  const userHome = join(root, `${name}-user`);
  new PolicyStore(home, { userHome });
  const { code } = hub.machines.createPairingCode();
  const paired = await pair({ home, hubUrl: hub.config.publicUrl + "/", code, name });
  const d = createNodeDaemon({ home, userHome, log: () => {}, minBackoffMs: 100, maxBackoffMs: 500, computer });
  daemons.push(d);
  d.client.start();
  await d.client.waitOnline(15_000);
  return paired.machineId;
}

beforeAll(async () => {
  own = await startFakeComputer({ apps: [fakeApp("com.apple.TextEdit", "TextEdit")] });
  other = await startFakeComputer({ apps: [fakeApp("com.apple.Notes", "Notes")] });
  const [port, consolePort, egressPort] = [await freePort(), await freePort(), await freePort()];
  hub = new Hub(
    loadConfig({
      PIOMIO_DATA_DIR: join(root, "hub"),
      PIOMIO_PORT: String(port),
      PIOMIO_DEVICES: "0",
      PIOMIO_CONSOLE_PORT: String(consolePort),
      PIOMIO_EGRESS_PORT: String(egressPort),
      PIOMIO_PLUGINS: "none",
      ...own.env,
    }),
  );
  await hub.start();
  core = createCoreCall(hub);
  // The nodes are other computers: a host identity of their own (the hub took its own when it was made).
  hostDir = process.env.PIOMIO_HOST_IDENTITY_DIR;
  process.env.PIOMIO_HOST_IDENTITY_DIR = join(root, "other-host");
  await node("studio", AppLink.fromEnv(other.env));
  await node("server");
}, 60_000);

afterAll(async () => {
  if (hostDir === undefined) delete process.env.PIOMIO_HOST_IDENTITY_DIR;
  else process.env.PIOMIO_HOST_IDENTITY_DIR = hostDir;
  for (const d of daemons) await d.stop();
  await hub?.stop();
  await own?.close();
  await other?.close();
  rmSync(root, { recursive: true, force: true });
}, 30_000);

describe("computer use from the hub", () => {
  it("lists the computers whose app can do it, the hub's own first", async () => {
    const list = (await core("computer", "computer.list", {})) as Array<{ id: string; name: string; online: boolean }>;
    expect(list.map((c) => c.name)).toEqual([hub.machines.localName(), "studio"]);
    expect(list[0]).toMatchObject({ id: "local", online: true, computerUse: { platform: "darwin", version: 1 } });
  });

  it("calls the hub's own app and a paired computer's by name", async () => {
    const mine = (await core("computer", "computer.call", { machine: "local", method: "apps.list" })) as { apps: ComputerApp[] };
    expect(mine.apps.map((a) => a.name)).toEqual(["TextEdit"]);
    const theirs = (await core("computer", "computer.call", { machine: "studio", method: "apps.list" })) as { apps: ComputerApp[] };
    expect(theirs.apps.map((a) => a.name)).toEqual(["Notes"]);
    await core("computer", "computer.call", { machine: "studio", method: "act", params: { app: "com.apple.Notes", kind: "type", text: "milk" } });
    expect(other.acts).toEqual([{ method: "act", app: "com.apple.Notes", kind: "type", text: "milk" }]);
    expect(own.acts).toEqual([]);
  });

  it("gives the app's refusal back as it is", async () => {
    other.personIn("com.apple.Notes");
    await expect(core("computer", "computer.call", { machine: "studio", method: "act", params: { app: "com.apple.Notes", kind: "press", ref: "e1" } })).rejects.toThrow(/^person: /);
  });

  it("refuses a computer that cannot, one that is not there and a method that is not the app's", async () => {
    await expect(core("computer", "computer.call", { machine: "server", method: "status" })).rejects.toThrow("server cannot do this: it needs the Piomio desktop app on a Mac.");
    await expect(core("computer", "computer.call", { machine: "atlantis", method: "status" })).rejects.toThrow(/No computer named "atlantis"/);
    await expect(core("computer", "computer.call", { machine: "local", method: "exec.run" })).rejects.toThrow(/no method exec\.run/);
  });

  it("keeps an agent bound to computers on them", async () => {
    const studio = hub.machines.find("studio")!.id;
    hub.saveAgent(agent("clerk", [studio]), "test");
    await expect(core("computer", "computer.call", { machine: "local", method: "status", agentId: "clerk" })).rejects.toThrow("clerk works only on studio.");
    expect(await core("computer", "computer.call", { machine: "studio", method: "status", agentId: "clerk" })).toMatchObject({ version: 1 });
  });

  it("makes an always-allow rule for an app on a computer, not for the tool", () => {
    const r = suggestRule("computer_app", { app: "com.apple.mail", machine: "local", description: "answer the letter" }, "clerk");
    expect(r.conditions).toEqual([
      { field: "machine", op: "eq", value: "local" },
      { field: "app", op: "eq", value: "com.apple.mail" },
    ]);
  });
});
