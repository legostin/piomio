// The real computer plugin in a real hub, with the testkit's stand-in as the hub's desktop app: it ships off; turned
// on, an agent's calls go through the gateway — the app card with its always-rule, the label guard, the submit card —
// and reach the app; and what the person shows there comes to the agent's chat with the skill that says what to do.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { existsSync, mkdtempSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ToolResult } from "@piomio/shared";
import { fakeApp, startFakeComputer, type FakeComputer } from "@piomio/testkit";
import { Hub, loadConfig } from "../../../packages/core/src/index.ts";
import { agentFromMarkdown } from "../../../packages/core/src/agents.ts";

const repo = join(import.meta.dirname, "..", "..", "..");
const text = (r: ToolResult) => r.content.map((c) => (c.type === "text" ? c.text : `[${c.type}]`)).join("\n");

async function until<T>(fn: () => T | undefined | false, what: string, timeoutMs = 15_000): Promise<T> {
  const t0 = Date.now();
  while (Date.now() - t0 < timeoutMs) {
    const v = fn();
    if (v) return v as T;
    await new Promise((r) => setTimeout(r, 50));
  }
  throw new Error(`timed out waiting for ${what}`);
}

describe("the computer plugin in a hub", () => {
  let hub: Hub;
  let fake: FakeComputer;
  let session = "";
  const call = (name: string, input: Record<string, unknown> = {}) => hub.gateway.call(session, name, input);
  /** The card a call left, approved (with "always" when asked); then the call runs. */
  const approve = async (tool: string, remember = false) => {
    const a = await until(() => hub.approvals.list(["pending"]).find((x) => x.tool === tool), `the ${tool} card`);
    hub.approvals.resolve(a.id, "approve", { via: "web", remember });
    await until(() => hub.approvals.get(a.id)?.status === "executed", `${tool} to run`);
    return hub.approvals.get(a.id)!;
  };

  beforeAll(async () => {
    fake = await startFakeComputer({
      version: 2,
      apps: [fakeApp("com.apple.mail", "Mail", [{ role: "button", name: "Send" }, { role: "text area", name: "Message" }]), fakeApp("com.apple.Terminal", "Terminal", [], { closed: "terminal" })],
    });
    // The plugin where it lives (its imports resolve from there), next to the scripted fake brain.
    const plugins = mkdtempSync(join(tmpdir(), "owl-computer-plugins-"));
    symlinkSync(join(repo, "plugins", "computer"), join(plugins, "computer"));
    hub = new Hub(
      loadConfig(
        { PIOMIO_PORT: "0", PIOMIO_DEVICES: "0", PIOMIO_CONSOLE_PORT: "0", PIOMIO_EGRESS_PORT: "0", TZ: "UTC", ...fake.env },
        { dataDir: mkdtempSync(join(tmpdir(), "owl-computer-")), builtinPluginsDirs: [join(repo, "packages", "core", "test", "fixtures", "plugins"), plugins], builtinAgentsDir: join(repo, "packages", "core", "test", "fixtures", "agents") },
      ),
    );
    await hub.start();
    hub.settings.update({ language: "en", approvalInlineWaitSec: 0.2 });
    hub.saveAgent(agentFromMarkdown("clerk", "---\nname: Clerk\ndescription: Paperwork\nbrains: [fake@local]\ninitiative: 1\n---\nYou are Clerk.", "user"), "user");
    const conv = hub.store.agentConversation("clerk").id;
    session = hub.store.createSession({ conversationId: conv, agentId: "clerk", brainRef: "fake@local", background: false }).row.id;
  }, 60_000);

  afterAll(async () => {
    await hub?.stop();
    await fake?.close();
  });

  it("ships turned off, with an offer for the default agent", () => {
    const rec = hub.plugins.get("computer");
    expect(rec?.enabled).toBe(false);
    expect(rec?.layout?.manifest.offer).toMatch(/apps of the person's Mac/);
    expect(hub.tools.get("computer_app")).toBeUndefined();
  });

  it("turned on, gives agents its tools", async () => {
    await hub.plugins.setEnabled("computer", true);
    await until(() => hub.tools.get("computer_app"), "the tools");
    expect(hub.tools.get("computer_submit")?.descriptor).toMatchObject({ effect: "external", source: true });
    expect(text(await call("computer_apps"))).toContain("Screen Recording on, Accessibility on");
    expect(text(await call("computer_apps", { machine: "local" }))).toContain("Mail (com.apple.mail)");
  });

  it("asks the person for each app, and Always makes a rule for that app on that computer", async () => {
    const r = await call("computer_app", { app: "Mail", machine: "local", description: "answer Anna's letter" });
    expect(r._meta?.status).toBe("awaiting_approval");
    const a = await approve("computer_app", true);
    expect(a.summary).toBe("Mail on local: answer Anna's letter");
    const rule = hub.rules.list().find((x) => x.tool === "computer_app")!;
    expect(rule.conditions).toEqual([
      { field: "machine", op: "eq", value: "local" },
      { field: "app", op: "eq", value: "Mail" },
    ]);
    // The same app again needs no card; another one does.
    expect(text(await call("computer_app", { app: "Mail", machine: "local", description: "once more" }))).toContain('You work in Mail (app "com.apple.mail") on');
    expect((await call("computer_app", { app: "Terminal", machine: "local", description: "run a command" }))._meta?.status).toBe("awaiting_approval");
    for (const p of hub.approvals.list(["pending"])) hub.approvals.resolve(p.id, "deny", { via: "web" });
  });

  it("reads the window, taints the session, and keeps Send for the card", async () => {
    expect(text(await call("computer_snapshot"))).toContain('[e1] button "Send"');
    expect(hub.store.getSession(session)?.tainted).toBe(true);
    expect(text(await call("computer_type", { ref: "e2", text: "Hello" }))).toContain('Typed 5 characters into text area "Message"');
    expect(text(await call("computer_click", { ref: "e1" }))).toContain("computer_submit");
    expect(fake.acts.filter((x) => x.method === "act").map((x) => x.kind)).toEqual(["type"]);
    const r = await call("computer_submit", { ref: "e1", label: "Send", app: "Mail", description: "send the reply to Anna" });
    expect(r._meta?.status).toBe("awaiting_approval");
    const a = await approve("computer_submit");
    expect(a.summary).toBe("Mail, “Send”: send the reply to Anna");
    expect(fake.acts.filter((x) => x.method === "act").pop()).toMatchObject({ kind: "press", ref: "e1", by: "Clerk" });
  });
  it("brings what the person shows on the Mac to the agent's chat, its workspace and the journal, with the skill for it", async () => {
    expect(hub.skills.get("teach-on-computer")?.description).toMatch(/Learn a task in an app on the person's Mac/);
    expect(hub.tools.get("computer_teach")?.descriptor).toMatchObject({ effect: "local-write", source: true });
    const said = text(await call("computer_teach", { app: "Mail", machine: "local", goal: "send the report" }));
    expect(said).toContain("Nothing is recorded until they press Start there.");
    expect(fake.teach.begun).toMatchObject({ app: "com.apple.mail", goal: "send the report", who: "Clerk" });
    fake.show([{ kind: "type", at: Date.now(), target: { role: "text area", name: "Message" }, value: "The report is attached" }, { kind: "click", at: Date.now() + 5, target: { role: "button", name: "Send" }, count: 1 }]);
    fake.pressDone();
    const conv = hub.store.getSession(session)!.conversationId;
    const note = await until(() => hub.store.listMessages(conv).map((m) => m.parts.map((p) => (p.type === "text" ? p.text : "")).join("")).find((t) => t.startsWith("[Computer] The person finished showing you")), "the recording in the chat");
    expect(note).toContain("how to: send the report in Mail on");
    expect(note).toContain("4. Clicked button «Send» — an action with consequences (computer_submit)");
    expect(note).toContain("Follow the teach-on-computer skill");
    const id = /downloads\/(rec-[a-z0-9]+)\.md/.exec(note)![1];
    expect(existsSync(join(hub.runner.workspacePath(hub.store.getSession(session)!), "downloads", `${id}.json`))).toBe(true);
    expect(text(await call("computer_journal", { action: "list" }))).toContain(`${id} · `);
    expect(text(await call("computer_journal", { action: "forget", id }))).toBe("Forgotten: 1 recording(s).");
    expect(text(await call("computer_snapshot"))).toContain('[e1] button "Send"');
  });
});
