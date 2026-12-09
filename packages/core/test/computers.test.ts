// Computer use, from a plugin's core call to a Mac's desktop app: the hub's own app, a paired computer's through its
// node, and what is refused. The apps are the testkit's stand-in.

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AgentDef, ComputerApp, ToolResult } from "@piomio/shared";
import { fakeApp, freePort, startFakeComputer, type FakeComputer } from "@piomio/testkit";
import { AppLink, PolicyStore, createNodeDaemon, pair, type NodeDaemon } from "@piomio/node";
import { Hub } from "../src/app.ts";
import { loadConfig } from "../src/config.ts";
import { createCoreCall } from "../src/core-call.ts";
import { skillRunAllows, suggestRule } from "../src/policy/engine.ts";
import { allowRule, appRule } from "../src/taught-skills.ts";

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

  it("keeps the person's switches, secrets, requests and sent lines to the hub's own computer plugin", async () => {
    // Another plugin, whatever permission its install card gave it.
    for (const [method, params] of [
      ["limits.set", { open: ["terminals"] }],
      ["secret.type", { app: "com.apple.TextEdit", text: "x", field: "password" }],
      ["ask.begin", { what: "type your password", who: "Helper" }],
      ["ask.poll", {}],
      ["ask.end", { how: "done" }],
      ["ask.take", {}],
      ["send", { app: "com.apple.TextEdit", text: "ls" }],
    ] as const) {
      await expect(core("helper", "computer.call", { machine: "local", method, params }), method).rejects.toThrow(`computer.call: ${method} is the hub's own computer plugin's alone.`);
    }
    // Nor does it pass a key off as the person's own.
    await expect(core("helper", "computer.call", { machine: "local", method: "act", params: { app: "com.apple.TextEdit", kind: "key", keys: "enter", person: true } })).rejects.toThrow(
      "computer.call: person is the hub's own computer plugin's to say.",
    );
    expect(own.calls.filter((m) => ["limits.set", "secret.type", "ask.begin", "ask.end", "send", "act"].includes(m))).toEqual([]);
    // What any plugin with the permission may do is as before.
    await expect(core("helper", "computer.call", { machine: "local", method: "apps.list" })).resolves.toMatchObject({ apps: expect.any(Array) });
  });

  it("keeps an agent bound to computers on them", async () => {
    const studio = hub.machines.find("studio")!.id;
    hub.saveAgent(agent("clerk", [studio]), "test");
    await expect(core("computer", "computer.call", { machine: "local", method: "status", agentId: "clerk" })).rejects.toThrow("clerk works only on studio.");
    expect(await core("computer", "computer.call", { machine: "studio", method: "status", agentId: "clerk" })).toMatchObject({ version: 1 });
  });

  describe("a skill that belongs to computers", () => {
    let studio = "";
    let chat = "";
    /** A background task's session, as a trigger's run: following `skill` when it names one. */
    const run = (skill?: string): string => {
      const task = hub.store.createTask({ agentId: "runner", title: "Digest", goal: "Send the digest", background: true, createdBy: "trigger", status: "running", ...(skill ? { skill } : {}) });
      return hub.store.createSession({ conversationId: task.conversationId, taskId: task.id, agentId: "runner", brainRef: "fake@local", background: true }).row.id;
    };
    const status = (machine: string, sessionId: string) => core("computer", "computer.call", { machine, method: "status", sessionId });

    beforeAll(() => {
      studio = hub.machines.find("studio")!.id;
      hub.saveAgent(agent("runner"), "test");
      chat = hub.store.createSession({ conversationId: hub.store.agentConversation("runner").id, agentId: "runner", brainRef: "fake@local", background: false }).row.id;
      const dir = join(hub.config.dataDir, "skills", "notes-digest");
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, "SKILL.md"), "---\nname: notes-digest\ndescription: Sends the digest from Notes\ntaught: true\napps:\n  - id: com.apple.Notes\n    name: Notes\n---\nOpen Notes and send the digest.");
      hub.reindex();
      hub.skills.machines!.set("notes-digest", [studio]);
    });

    it("a task that follows it reaches only its computers", async () => {
      const bound = run("notes-digest");
      await expect(status("local", bound)).rejects.toThrow('The skill "notes-digest" works only on studio.');
      await expect(status("server", bound)).rejects.toThrow('The skill "notes-digest" works only on studio.');
      expect(await status("studio", bound)).toMatchObject({ version: expect.any(Number) });
      // By the id of the machine too, as its rules name it.
      expect(await status(studio, bound)).toMatchObject({ version: expect.any(Number) });
    });

    it("a chat, a task with no skill or with one that is not bound, and an unknown session go where they went", async () => {
      for (const sessionId of [chat, run(), run("free-skill"), "s_nobody"]) expect(await status("local", sessionId)).toMatchObject({ version: expect.any(Number) });
    });

    it("skill_load says where it works, which of its computers is gone, and the exact calls its card covers", async () => {
      const textOf = (r: ToolResult) => r.content.map((c) => (c.type === "text" ? c.text : "")).join("\n");
      hub.skills.machines!.set("notes-digest", [studio, "mach_sold"]);
      hub.rules.create(allowRule("notes-digest", { app: "com.apple.Notes", label: "Send" }, studio));
      hub.rules.create(appRule("notes-digest", { id: "com.apple.Notes" }, studio));
      // Another skill's rule is not this one's.
      hub.rules.create(appRule("other", { id: "com.apple.mail" }, studio));
      try {
        const loaded = textOf(await hub.gateway.call(chat, "skill_load", { name: "notes-digest" }));
        expect(loaded).toContain("Open Notes and send the digest.");
        expect(loaded).toContain(`This skill works only on studio (machine "${studio}"), machine "mach_sold" (no longer paired with the hub).`);
        expect(loaded).toContain("Pass app and machine exactly so, or the person is asked:");
        expect(loaded).toContain(`- computer_app {app: "com.apple.Notes", machine: "${studio}"}\n- computer_submit {app: "com.apple.Notes", machine: "${studio}", label: "Send"}`);
        expect(loaded).not.toContain("com.apple.mail");
        // A skill that belongs to no computer says nothing of it.
        hub.skills.machines!.set("notes-digest", []);
        expect(textOf(await hub.gateway.call(chat, "skill_load", { name: "notes-digest" }))).not.toContain("works only on");
      } finally {
        hub.skills.machines!.set("notes-digest", [studio]);
      }
    });

    it("its background run may work in the apps: the computer tools are a taught skill's own", () => {
      expect(skillRunAllows([], "notes-digest", "computer_click", "runner")).toBe(true);
      expect(skillRunAllows([], undefined, "computer_type", "runner")).toBe(true);
      expect(skillRunAllows([], "notes-digest", "gmail_send_message", "runner")).toBe(false);
    });
  });

  it("makes an always-allow rule for an app on a computer, not for the tool", () => {
    const r = suggestRule("computer_app", { app: "com.apple.mail", machine: "local", description: "answer the letter" }, "clerk");
    expect(r.conditions).toEqual([
      { field: "machine", op: "eq", value: "local" },
      { field: "app", op: "eq", value: "com.apple.mail" },
    ]);
  });
});
