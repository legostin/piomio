// An approval nobody answered for settings.approvalExpireHours ends like a denial: its task stops waiting, the agent's
// thread says the request expired, and the person hears once which request it was.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { freePort } from "@piomio/testkit";
import { Hub, loadConfig } from "../src/index.ts";
import { agentFromMarkdown } from "../src/agents.ts";

const fixtures = join(import.meta.dirname, "fixtures");

async function until<T>(fn: () => T | undefined | false, what: string, timeoutMs = 15_000): Promise<T> {
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    const v = fn();
    if (v) return v as T;
    await new Promise((r) => setTimeout(r, 25));
  }
  throw new Error(`timed out waiting for ${what}`);
}

describe("an approval nobody answered", () => {
  let hub: Hub;

  const notes = (conversationId: string) =>
    hub.store
      .listMessages(conversationId, { limit: 100 })
      .filter((m) => m.role === "system")
      .flatMap((m) => m.parts.map((p) => (p.type === "text" ? p.text : "")));
  const told = () => hub.notifier.list(200).filter((n) => n.title === "A request expired without your answer");
  const old = (id: string, hours: number) => hub.db.prepare("update approvals set created_at = ?, reminded = 1 where id = ?").run(new Date(Date.now() - hours * 3600_000).toISOString(), id);

  beforeAll(async () => {
    const [port, consolePort, egressPort] = [await freePort(), await freePort(), await freePort()];
    const config = loadConfig(
      { PIOMIO_PORT: String(port), PIOMIO_DEVICES: "0", PIOMIO_CONSOLE_PORT: String(consolePort), PIOMIO_EGRESS_PORT: String(egressPort), TZ: "UTC" },
      { dataDir: mkdtempSync(join(tmpdir(), "piomio-approval-expiry-")), builtinPluginsDirs: [join(fixtures, "plugins")], builtinAgentsDir: join(fixtures, "agents") },
    );
    hub = new Hub(config);
    await hub.start();
    await until(() => hub.brains.has("fake@local"), "the fake brain");
    hub.saveAgent(agentFromMarkdown("desk", "---\nname: Desk\ndescription: Front desk\nbrains: [fake@local]\n---\nYou are Desk.", "user"), "user");
    hub.settings.update({ defaultAgent: "desk", quietHours: { enabled: false, start: "23:00", end: "08:00" } });
  });

  afterAll(async () => {
    await hub?.stop();
  });

  it("ends the task that waited for it, like a denial, and tells the person once", async () => {
    const task = hub.store.createTask({ agentId: "desk", title: "Mail the clients", goal: "Mail the clients", background: true, createdBy: "user" });
    hub.store.updateTask(task.id, { status: "waiting_approval", result: "The mail is drafted." });
    const a = hub.approvals.create({ sessionId: "s", conversationId: task.conversationId, taskId: task.id, agentId: "desk", tool: "mail_send", input: { to: "anna@example.com" }, summary: "Send mail to anna@example.com", effect: "external", tainted: false });

    // A card that is not a day old yet stays.
    old(a.id, 23);
    hub.runner.sweepApprovals();
    expect(hub.approvals.get(a.id)?.status).toBe("pending");
    expect(hub.store.getTask(task.id)?.status).toBe("waiting_approval");

    old(a.id, 25);
    hub.runner.sweepApprovals();
    expect(hub.approvals.get(a.id)).toMatchObject({ status: "expired", resolvedVia: "timeout" });
    const ended = await until(() => {
      const t = hub.store.getTask(task.id);
      return t && t.status !== "waiting_approval" ? t : undefined;
    }, "the task to stop waiting for the expired approval");
    expect(ended.status).toBe("done");
    expect(ended.result).toBe("The mail is drafted.\n\n(the request expired without an answer)");
    expect(notes(task.conversationId)).toContain("[System] The request to approve the action “Send mail to anna@example.com” expired: the user did not answer it in 24 hours. It was not carried out.");

    const said = await until(() => (told()[0]?.deliveredAt ? told() : undefined), "the person to hear of it");
    expect(said).toHaveLength(1);
    expect(said[0]).toMatchObject({ kind: "alert", body: "Send mail to anna@example.com", agentId: "desk", taskId: task.id });

    // Nothing is said twice.
    hub.runner.sweepApprovals();
    await new Promise((r) => setTimeout(r, 100));
    expect(told()).toHaveLength(1);
  });

  it("tells the agent in a chat too, where no task waits", async () => {
    const conv = hub.store.agentConversation("desk").id;
    const before = told().length;
    const a = hub.approvals.create({ sessionId: "s", conversationId: conv, agentId: "desk", tool: "calendar_add", input: { title: "Dentist" }, summary: "Add “Dentist” to the calendar", effect: "external", tainted: false });
    old(a.id, 25);
    hub.runner.sweepApprovals();
    await until(() => notes(conv).some((n) => n.startsWith("[System] The request to approve the action “Add “Dentist” to the calendar” expired")), "the note in the chat");
    await until(() => told().length === before + 1, "the person to hear of it");
    expect(told()[0]).toMatchObject({ body: "Add “Dentist” to the calendar" });
  });

  it("says nothing of a network request that ran out: its card has its own end", async () => {
    const conv = hub.store.agentConversation("desk").id;
    const before = told().length;
    const a = hub.approvals.create({ sessionId: "s", conversationId: conv, agentId: "desk", tool: "hub_network_request", input: { host: "example.org", port: 443 }, summary: "Network", ask: { kind: "network", detail: "example.org:443", host: "example.org", port: 443 }, effect: "read", tainted: false });
    old(a.id, 25);
    hub.runner.sweepApprovals();
    expect(hub.approvals.get(a.id)?.status).toBe("expired");
    await new Promise((r) => setTimeout(r, 150));
    expect(told()).toHaveLength(before);
    expect(notes(conv).some((n) => n.includes("“Network”"))).toBe(false);
  });
});
