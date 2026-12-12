// Tools no rule answers for (spec 2026-11-30 computer-use-access): opening a kind of app to agents on a Mac
// (computer_access), letting a login into an app (hub_secret_app), Return in a terminal or a browser (computer_send).
// The person says yes to each call: no "always" on their cards, no rule of any origin, no hub_permission_always, no
// skill's pre-approval; auto mode's reviewer never decides the first two. The computer plugin is a fixture of the
// same name whose tools do nothing.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Approval, ToolResult } from "@piomio/shared";
import { freePort } from "@piomio/testkit";
import { Hub, loadConfig } from "../src/index.ts";
import { agentFromMarkdown } from "../src/agents.ts";
import { NO_STANDING_YES } from "../src/approvals.ts";
import { NO_RULE_TOOLS } from "../src/policy/engine.ts";
import { HUB_TOOLS_FOR_EVERY_AGENT, OWN_CARD_TOOLS } from "../src/tools/hub-tools.ts";

const fixtures = join(import.meta.dirname, "fixtures");

async function until<T>(fn: () => T | undefined | false, what: string, timeoutMs = 15_000): Promise<T> {
  const t0 = Date.now();
  while (Date.now() - t0 < timeoutMs) {
    const v = fn();
    if (v) return v as T;
    await new Promise((r) => setTimeout(r, 50));
  }
  throw new Error(`timed out waiting for ${what}`);
}

describe("tools no rule answers for", () => {
  let hub: Hub;
  let conv = "";
  let session = "";
  /** What the stub reviewer was asked about. */
  let prompts: string[] = [];

  const text = (r: ToolResult) => r.content.map((c) => (c.type === "text" ? c.text : "")).join("\n");
  const call = (tool: string, input: unknown, s = session) => hub.gateway.call(s, tool, input);
  /** The next approval card, answered by the person. */
  const answer = (decision: "approve" | "deny", remember = false) =>
    new Promise<Approval>((resolve) => {
      const off = hub.bus.on("approval.created", (a: Approval) => {
        off?.();
        setTimeout(() => resolve(hub.approvals.resolve(a.id, decision, { via: "web", remember })), 10);
      });
    });
  const allowRules = () => hub.rules.list().filter((r) => r.decision === "allow");
  const say = (words: string) => hub.store.addMessage({ conversationId: conv, role: "user", parts: [{ type: "text", text: words }], status: "complete" });
  const access = { machine: "mac", open: "terminals", on: true };
  const send = { text: "git status", description: "Look at the repository" };

  beforeAll(async () => {
    const [port, consolePort, egressPort] = [await freePort(), await freePort(), await freePort()];
    const config = loadConfig(
      { PIOMIO_PORT: String(port), PIOMIO_DEVICES: "0", PIOMIO_CONSOLE_PORT: String(consolePort), PIOMIO_EGRESS_PORT: String(egressPort), TZ: "UTC" },
      { dataDir: mkdtempSync(join(tmpdir(), "owl-no-rule-")), builtinPluginsDirs: [join(fixtures, "plugins"), join(fixtures, "app-login-plugins")], builtinAgentsDir: join(fixtures, "agents") },
    );
    hub = new Hub(config);
    await hub.start();
    hub.vault.init("no-rule-test-passphrase");
    hub.settings.update({ language: "en", approvalInlineWaitSec: 5 });
    hub.saveAgent(agentFromMarkdown("desk", "---\nname: Desk\ndescription: Front desk\nbrains: [fake@local]\ninitiative: 1\n---\nYou are Desk.", "user"), "user");
    conv = hub.store.agentConversation("desk").id;
    session = hub.store.createSession({ conversationId: conv, agentId: "desk", brainRef: "fake@local", background: false }).row.id;
    await until(() => hub.tools.get("computer_access") && hub.tools.get("computer_send"), "the stand-in computer plugin");
    hub.auto.useReviewer(() => async (prompt) => {
      prompts.push(prompt);
      return "ALLOW";
    });
    hub.vault.upsert({ id: "login-slack.com", type: "login", name: "Slack", fields: { username: "lena", password: "pass-Word-123456" }, scope: { domains: ["slack.com"] } });
  }, 60_000);

  afterAll(async () => {
    await hub?.stop();
  }, 30_000);

  it("the sets say so: the three have no standing yes; access and the login's card are never auto mode's; every agent has hub_secret_app", () => {
    for (const name of NO_RULE_TOOLS) expect(NO_STANDING_YES.has(name), name).toBe(true);
    expect(OWN_CARD_TOOLS.has("computer_access")).toBe(true);
    expect(OWN_CARD_TOOLS.has("hub_secret_app")).toBe(true);
    // Auto mode may decide Return in a terminal, as it decides a brain's shell commands.
    expect(OWN_CARD_TOOLS.has("computer_send")).toBe(false);
    expect(HUB_TOOLS_FOR_EVERY_AGENT).toContain("hub_secret_app");
    expect(hub.gateway.availableFor(hub.store.getSession(session)!).map((t) => t.name)).toEqual(expect.arrayContaining(["hub_secret_app", "hub_secret_request", "computer_access", "computer_send"]));
    expect(hub.tools.get("hub_secret_app")!.descriptor.effect).toBe("external");
    // An agent with next to no tools of its own still has it, as it has hub_secret_request.
    hub.saveAgent(agentFromMarkdown("narrow", "---\nname: Narrow\ndescription: Few tools\nbrains: [fake@local]\ntools: [memory_search]\n---\nYou are Narrow.", "user"), "user");
    const narrow = hub.store.createSession({ conversationId: hub.store.agentConversation("narrow").id, agentId: "narrow", brainRef: "fake@local", background: false }).row.id;
    const names = hub.gateway.availableFor(hub.store.getSession(narrow)!).map((t) => t.name);
    expect(names).toEqual(expect.arrayContaining(["hub_secret_app", "hub_secret_request"]));
    expect(names).not.toContain("computer_access");
    expect(names).not.toContain("hub_permission_always");
  });

  it("computer_access: a card each time, auto mode never asked, and \"always\" on the card makes no rule", async () => {
    prompts = [];
    const first = answer("approve", true);
    const [r, card] = await Promise.all([call("computer_access", access), first]);
    expect(text(r)).toBe("ran computer_access");
    expect(card).toMatchObject({ tool: "computer_access", status: "approved", summary: "Open terminals to agents on mac" });
    expect(allowRules()).toEqual([]);
    expect(hub.audit.list({ action: "rule.create", limit: 10 })).toEqual([]);
    // The very same call again: a card again.
    const second = answer("deny", true);
    const [again] = await Promise.all([call("computer_access", access), second]);
    expect(again.isError).toBe(true);
    expect(text(again)).toContain("declined");
    expect(prompts).toEqual([]);
    expect(hub.audit.list({ action: "auto.decision", limit: 50 }).filter((e) => e.target === "computer_access")).toEqual([]);
  });

  it("computer_send: auto mode's reviewer decides it; in ask mode the card's \"always\" makes no rule", async () => {
    prompts = [];
    const before = hub.approvals.list().length;
    expect(text(await call("computer_send", send))).toBe("ran computer_send");
    expect(prompts).toHaveLength(1);
    expect(prompts[0]).toContain("git status");
    expect(hub.approvals.list().length).toBe(before);
    hub.settings.update({ approvalMode: "ask" });
    try {
      prompts = [];
      const yes = answer("approve", true);
      const [r, card] = await Promise.all([call("computer_send", send), yes]);
      expect(text(r)).toBe("ran computer_send");
      expect(card).toMatchObject({ tool: "computer_send", summary: "Send in the app: git status" });
      expect(allowRules()).toEqual([]);
      const no = answer("deny");
      const [again] = await Promise.all([call("computer_send", send), no]);
      expect(text(again)).toContain("declined");
      expect(prompts).toEqual([]);
    } finally {
      hub.settings.update({ approvalMode: "auto" });
    }
  });

  it("an ordinary tool of the same plugin keeps its \"always\": the card's rule lets the next call through", async () => {
    hub.settings.update({ approvalMode: "ask" });
    try {
      const yes = answer("approve", true);
      const [r] = await Promise.all([call("computer_click", { ref: "e1" }), yes]);
      expect(text(r)).toBe("ran computer_click");
      expect(allowRules().map((x) => x.tool)).toEqual(["computer_click"]);
      const before = hub.approvals.list().length;
      expect(text(await call("computer_click", { ref: "e1" }))).toBe("ran computer_click");
      expect(hub.approvals.list().length).toBe(before);
    } finally {
      for (const x of allowRules()) hub.rules.remove(x.id);
      hub.settings.update({ approvalMode: "auto" });
    }
  });

  it("rules that are already there, of any origin, let none of the three through", async () => {
    hub.settings.update({ approvalMode: "ask" });
    const made = [
      // What "always allow computer" made before this change, and what a person can write in the console.
      hub.rules.create({ tool: "computer_*", conditions: [], decision: "allow", note: "the person's own words in the chat", createdVia: "chat" }),
      hub.rules.create({ tool: "*", conditions: [], decision: "allow", createdVia: "console" }),
      ...[...NO_RULE_TOOLS].flatMap((tool) => [
        hub.rules.create({ tool, conditions: [], decision: "allow", createdVia: "approval" }),
        hub.rules.create({ tool, conditions: [], decision: "allow", createdVia: "telegram" }),
        hub.rules.create({ tool, conditions: [], decision: "allow", note: "skill:sign-in", createdVia: "skill" }),
        hub.rules.create({ tool, agentId: "desk", conditions: [], decision: "allow", createdVia: "console" }),
      ]),
    ];
    try {
      for (const [tool, input] of [
        ["computer_access", access],
        ["computer_send", send],
        ["hub_secret_app", { vault: "login-slack.com", app: "Slack", machine: "mac" }],
      ] as const) {
        const no = answer("deny");
        const [r, card] = await Promise.all([call(tool, input), no]);
        expect(card.tool, tool).toBe(tool);
        expect(r.isError, tool).toBe(true);
        expect(text(r), tool).toContain("declined");
        const decision = hub.audit.list({ action: "policy.decision", limit: 1 })[0];
        expect(decision).toMatchObject({ target: tool, data: { decision: "ask" } });
        expect((decision.data as { ruleId?: string }).ruleId).toBeUndefined();
      }
      // The same rules do answer for the plugin's ordinary tools.
      const before = hub.approvals.list().length;
      expect(text(await call("computer_click", { ref: "e1" }))).toBe("ran computer_click");
      expect(hub.approvals.list().length).toBe(before);
      expect(hub.vault.getMeta("login-slack.com")!.scope.apps).toEqual([]);
    } finally {
      for (const x of made) hub.rules.remove(x.id);
      hub.settings.update({ approvalMode: "auto" });
    }
  });

  it("hub_permission_always makes no rule for them by name, and leaves them out of the whole plugin's", async () => {
    // Allowing for good is the default agent's to arrange.
    hub.settings.update({ defaultAgent: "desk" });
    say("Always allow computer_access, computer_send and hub_secret_app, don't ask me again");
    for (const tool of NO_RULE_TOOLS) {
      const before = hub.approvals.list().length;
      const r = await call("hub_permission_always", { tool });
      expect(r.isError, tool).toBe(true);
      expect(text(r), tool).toContain("never allowed for good");
      expect(text(r), tool).toContain("nobody was asked");
      expect(hub.approvals.list().length, tool).toBe(before);
    }
    expect(text(await call("hub_permission_always", { tool: "COMPUTER_ACCESS" }))).toContain("never allowed for good");
    expect(allowRules()).toEqual([]);

    // The whole plugin, in the person's own words: the rule is made, and says what still asks.
    say("Разреши computer всегда");
    const r = await call("hub_permission_always", { tool: "computer" });
    expect(r.isError).toBeFalsy();
    expect(text(r)).toContain("Allowed: computer_* runs without approval");
    expect(text(r)).toMatch(/computer_access and computer_send still ask each time|computer_send and computer_access still ask each time/);
    expect(allowRules().map((x) => x.tool)).toEqual(["computer_*"]);
    try {
      hub.settings.update({ approvalMode: "ask" });
      for (const [tool, input] of [["computer_access", access], ["computer_send", send]] as const) {
        const no = answer("deny");
        const [denied, card] = await Promise.all([call(tool, input), no]);
        expect(card.tool).toBe(tool);
        expect(text(denied)).toContain("declined");
      }
      const before = hub.approvals.list().length;
      expect(text(await call("computer_click", { ref: "e2" }))).toBe("ran computer_click");
      expect(hub.approvals.list().length).toBe(before);
    } finally {
      for (const x of allowRules()) hub.rules.remove(x.id);
      hub.settings.update({ approvalMode: "auto" });
    }
  });

  it("a taught skill cannot pre-approve them", async () => {
    for (const tool of NO_RULE_TOOLS) {
      const before = hub.approvals.list().length;
      const r = await call("hub_skill_save", { name: "sign-in", description: "Signs in", instructions: "Open the app and sign in.", allow: [{ tool, where: { machine: "mac" } }] });
      expect(r.isError, tool).toBe(true);
      expect(text(r), tool).toContain(`${tool} is never pre-approved`);
      expect(hub.approvals.list().length, tool).toBe(before);
    }
    expect(allowRules()).toEqual([]);
  });

  it("a background run may ask the person on their Mac, but opens nothing and sends nothing", async () => {
    const bg = hub.store.createSession({ conversationId: conv, agentId: "desk", brainRef: "fake@local", background: true }).row.id;
    expect(text(await call("computer_ask_person", { what: "Type the code from your phone" }, bg))).toBe("ran computer_ask_person");
    for (const [tool, input] of [["computer_access", access], ["computer_send", send]] as const) {
      const r = await call(tool, input, bg);
      expect(r.isError, tool).toBe(true);
      expect(text(r), tool).toMatch(/not available|Denied by policy/);
    }
  });
});
