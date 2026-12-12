// People read names, not ids: a brain is "Claude Code" or "Codex @ vps", not "claude-code@mach_8Zk2"; where it runs is
// the plugin's title or the computer's name.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createRpcPeer, memoryTransportPair, type Message } from "@piomio/shared";
import { freePort } from "@piomio/testkit";
import { BrainRegistry } from "../src/brains.ts";
import { Hub, loadConfig } from "../src/index.ts";

const fixtures = join(import.meta.dirname, "fixtures");
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe("a brain's name for people", () => {
  it("is its label, with the variant or the computer it runs on, also while it is not connected", () => {
    const brains = new BrainRegistry();
    const plugin = createRpcPeer(memoryTransportPair()[0]);
    const machine = createRpcPeer(memoryTransportPair()[0]);
    brains.registerPluginBrain("claude-code", "Claude Code", "brains", plugin, ["opus"]);
    brains.registerMachine("mach_8Zk2", "vps", machine, [{ id: "codex", label: "Codex" }]);
    expect(brains.labelOf("claude-code@local")).toBe("Claude Code");
    expect(brains.labelOf("claude-code:opus@local")).toBe("Claude Code (opus)");
    expect(brains.labelOf("codex@mach_8Zk2")).toBe("Codex @ vps");
    plugin.close();
    expect(brains.has("claude-code@local")).toBe(false);
    expect(brains.labelOf("claude-code@local")).toBe("Claude Code");
    expect(brains.labelOf("gone@local")).toBeUndefined();
    expect(brains.labelOf("codex@mach_other")).toBeUndefined();
  });
});

describe("names on the hub (integration)", () => {
  let hub: Hub;
  let port: number;
  let cookie: string;
  beforeAll(async () => {
    const [p, consolePort, egressPort] = [await freePort(), await freePort(), await freePort()];
    port = p;
    const config = loadConfig(
      { PIOMIO_PORT: String(port), PIOMIO_DEVICES: "0", PIOMIO_CONSOLE_PORT: String(consolePort), PIOMIO_EGRESS_PORT: String(egressPort), TZ: "UTC" },
      { dataDir: mkdtempSync(join(tmpdir(), "piomio-brain-names-")), builtinPluginsDirs: [join(fixtures, "plugins")], builtinAgentsDir: join(fixtures, "agents") },
    );
    hub = new Hub(config);
    await hub.start();
    for (let i = 0; i < 150 && !(hub.brains.has("fake@local") && hub.brains.has("fake2@local")); i++) await sleep(100);
    cookie = `piomio_session=${hub.auth.createSession("main").token}`;
  }, 60_000);
  afterAll(async () => {
    await hub?.stop();
  });

  it("the brains list names the plugin a brain comes from", async () => {
    const rows = (await (await fetch(`http://127.0.0.1:${port}/api/brains`, { headers: { cookie } })).json()) as Array<{ ref: string; host?: string; hostName?: string }>;
    expect(rows.find((b) => b.ref === "fake@local")).toMatchObject({ host: "plugin:fakebrain", hostName: "Fake brain" });
  });

  it("the line about trying another brain names the brain, not its ref", { timeout: 40_000 }, async () => {
    const conv = hub.store.agentConversation(hub.settings.get().defaultAgent);
    await hub.runner.userMessage(conv.id, "LIMIT please");
    const errors = (): string[] => hub.store.listMessages(conv.id, { limit: 50 }).flatMap((m: Message) => m.parts.flatMap((p) => (p.type === "error" ? [p.message] : [])));
    for (let i = 0; i < 200 && !errors().length; i++) await sleep(100);
    expect(errors()).toEqual(["fake: limit: fake limit — trying another brain…"]);
  });
});
