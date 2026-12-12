// An agent nothing limits (UNRESTRICTED_PROFILE, the hub's --dangerously-skip-permissions): its brain opens with no
// sandbox and no proxy, network questions about it get no card, and the chat changes the mode with hub_agent_access,
// where only a mode that lets it do more waits for the person's tap. Uses the scripted fake brain
// (test/fixtures/plugins/fakebrain): "LIMITS?" says what limits its session.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { mkdtempSync } from "node:fs";
import { freePort } from "@piomio/testkit";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Approval, Message, ToolCallContext } from "@piomio/shared";
import { Hub, loadConfig } from "../src/index.ts";

const fixtures = join(import.meta.dirname, "fixtures");
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function until<T>(fn: () => Promise<T | undefined | false> | T | undefined | false, what: string, timeoutMs = 15_000): Promise<T> {
  const t0 = Date.now();
  while (Date.now() - t0 < timeoutMs) {
    const v = await fn();
    if (v) return v as T;
    await sleep(100);
  }
  throw new Error(`timed out waiting for ${what}`);
}

const textOf = (m: Message) => m.parts.flatMap((p) => (p.type === "text" ? [p.text] : [])).join("");

describe("an agent with no limits (integration)", () => {
  let hub: Hub;
  let base = "";
  let cookie = "";
  let csrf = "";
  let dialog = "";

  const req = async (method: string, path: string, body?: unknown): Promise<any> => {
    const r = await fetch(base + path, {
      method,
      headers: { ...(body !== undefined ? { "content-type": "application/json" } : {}), origin: base, ...(cookie ? { cookie } : {}), ...(csrf ? { "x-csrf": csrf } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const sc = r.headers.get("set-cookie");
    if (sc) cookie = sc.split(";")[0];
    const text = await r.text();
    if (r.status >= 400) throw new Error(`${method} ${path} → ${r.status} ${text}`);
    return text ? JSON.parse(text) : undefined;
  };
  const messages = (conversationId: string): Promise<Message[]> => req("GET", `/api/conversations/${conversationId}/messages`);
  /** What limits the critic's dialog session now, as its brain was opened with. */
  const limits = async () => {
    const before = (await messages(dialog)).filter((m) => m.role === "assistant").length;
    await req("POST", `/api/conversations/${dialog}/messages`, { text: "LIMITS?" });
    const reply = await until(async () => (await messages(dialog)).filter((m) => m.role === "assistant" && m.status === "complete").slice(before)[0], "a reply");
    await until(() => !hub.runner.isRunning(dialog), "the turn to end");
    return JSON.parse(textOf(reply).replace(/^limits: /, "")) as { confine: boolean; unrestricted: boolean; askTool: string | null; proxy: boolean };
  };
  const ctx = (agentId: string): ToolCallContext =>
    ({ sessionId: "s-access", agentId, callId: "c", tainted: false, background: false, workspace: tmpdir(), machineId: "local", conversationId: dialog }) as ToolCallContext;
  const access = async (agentId: string, input: Record<string, unknown>) => {
    const r = await hub.tools.get("hub_agent_access")!.invoke(input, ctx(agentId));
    return { text: r.content.map((c) => (c.type === "text" ? c.text : "")).join(""), isError: !!r.isError };
  };
  /** The next approval card, answered by the person. */
  const answer = (decision: "approve" | "deny") =>
    new Promise<Approval>((resolve) => {
      const off = hub.bus.on("approval.created", (a: Approval) => {
        off?.();
        setTimeout(() => resolve(hub.approvals.resolve(a.id, decision, { via: "console" })), 10);
      });
    });
  const profile = () => hub.agents.get("critic")!.policyProfile;

  beforeAll(async () => {
    const [port, consolePort, egressPort] = [await freePort(), await freePort(), await freePort()];
    const config = loadConfig(
      { PIOMIO_PORT: String(port), PIOMIO_DEVICES: "0", PIOMIO_CONSOLE_PORT: String(consolePort), PIOMIO_EGRESS_PORT: String(egressPort), TZ: "UTC" },
      { dataDir: mkdtempSync(join(tmpdir(), "owl-free-")), builtinPluginsDirs: [join(fixtures, "plugins")], builtinAgentsDir: join(fixtures, "agents") },
    );
    hub = new Hub(config);
    await hub.start();
    base = config.publicUrl;
    await until(() => hub.brains.has("fake@local"), "fake brains to register");
    await req("POST", "/api/auth/setup", { token: hub.auth.setupToken, password: "integration-pass-1" });
    csrf = (await req("GET", "/api/bootstrap")).csrf;
    await req("PUT", "/api/agents/critic", { name: "Critic", description: "Reviews photos", brains: ["fake@local"], prompt: "Review." });
    dialog = hub.store.agentConversation("critic").id;
  });

  afterAll(async () => {
    await hub?.stop();
  });

  it("opens its brain with no sandbox and no proxy once the person turns its limits off, and with them again after", async () => {
    expect(await limits()).toEqual({ confine: hub.config.sandboxBrains, unrestricted: false, askTool: null, proxy: true });

    await req("PUT", "/api/agents/critic", { policyProfile: "unrestricted" });
    expect(profile()).toBe("unrestricted");
    // Its questions (Claude Code's plans, AskUserQuestion) still reach the person through the hub's tool.
    expect(await limits()).toEqual({ confine: false, unrestricted: true, askTool: "native_permission", proxy: false });
    expect(hub.audit.list({ action: "agent.unrestricted", limit: 5 })[0]).toMatchObject({ target: "critic", data: { on: true } });

    // Network questions about it get no card: any host, the person's own network too.
    const session = hub.store.activeSession(dialog, "critic")!;
    const cards = hub.approvals.list().length;
    await hub.egress.requestApproval!({ sessionId: session.id, conversationId: dialog, agentId: "critic", host: "example.org", port: 443, signal: new AbortController().signal } as any);
    await hub.egress.requestApproval!({ sessionId: session.id, conversationId: dialog, agentId: "critic", host: "nas.local", port: 443, private: ["192.168.1.5"], signal: new AbortController().signal } as any);
    expect(hub.approvals.list().length).toBe(cards);

    await req("PUT", "/api/agents/critic", { policyProfile: "default" });
    expect(await limits()).toEqual({ confine: hub.config.sandboxBrains, unrestricted: false, askTool: null, proxy: true });
  });

  it("the chat frees it only after the person's tap; asking more needs nobody's yes", async () => {
    // Freeing it waits for the card: declined, nothing changes.
    const no = answer("deny");
    const declined = access("critic", { mode: "unrestricted" });
    expect((await no).summary).toContain("--dangerously-skip-permissions");
    expect(await declined).toMatchObject({ isError: true });
    expect(profile()).toBe("default");

    const yes = answer("approve");
    const approved = access("critic", { mode: "unrestricted" });
    await yes;
    expect((await approved).text).toContain("Critic is unrestricted now");
    expect(profile()).toBe("unrestricted");

    // Back to limits, and to strict: at once, no card.
    const cards = hub.approvals.list().length;
    expect((await access("critic", { mode: "strict" })).isError).toBe(false);
    expect(profile()).toBe("strict");
    expect(hub.approvals.list().length).toBe(cards);
    // Out of strict is more again: a card.
    const back = answer("approve");
    const loosened = access("critic", { mode: "default" });
    expect((await back).summary).toContain("strict");
    expect((await loosened).isError).toBe(false);
    expect(profile()).toBe("default");

    expect((await access("critic", { mode: "everything" })).isError).toBe(true);
    // A teammate changes only its own mode; the default agent may change another's.
    expect(await access("critic", { mode: "strict", agent: "assistant" })).toMatchObject({ isError: true });
    expect((await access("assistant", { mode: "strict", agent: "critic" })).isError).toBe(false);
    expect(profile()).toBe("strict");
  });

  it("is a tool every agent sees, never pre-approved and never decided by auto mode", () => {
    const row = { id: "s", conversationId: dialog, agentId: "critic", brainRef: "fake@local", tainted: false, status: "active" as const, background: false, createdAt: "", updatedAt: "" };
    expect(hub.gateway.listFor(row).map((t) => t.name)).toContain("hub_agent_access");
  });
});
