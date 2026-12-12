// An approval nobody answered for settings.approvalExpireHours ends like a denial: its task stops waiting, the agent's
// thread says the request expired, and the person hears once which request it was. In quiet hours an approval's
// message to the channels comes without a sound, and its one reminder waits for the morning.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { freePort } from "@piomio/testkit";
import type { OutboundMessage, RpcPeer } from "@piomio/shared";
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

let hub: Hub;
/** What the hub sent to its channels (a channel that only records). */
const sent: OutboundMessage[] = [];

/** Quiet hours that hold right now (the hub's time zone is UTC), or that do not. */
const quiet = (on: boolean) => {
  const hhmm = (ms: number) => new Date(Date.now() + ms).toISOString().slice(11, 16);
  hub.settings.update({ quietHours: on ? { enabled: true, start: hhmm(-2 * 3600_000), end: hhmm(2 * 3600_000) } : { enabled: false, start: "23:00", end: "08:00" } });
};

beforeAll(async () => {
  const [port, consolePort, egressPort] = [await freePort(), await freePort(), await freePort()];
  const config = loadConfig(
    { PIOMIO_PORT: String(port), PIOMIO_DEVICES: "0", PIOMIO_CONSOLE_PORT: String(consolePort), PIOMIO_EGRESS_PORT: String(egressPort), TZ: "UTC" },
    { dataDir: mkdtempSync(join(tmpdir(), "piomio-approval-expiry-")), builtinPluginsDirs: [join(fixtures, "plugins")], builtinAgentsDir: join(fixtures, "agents") },
  );
  hub = new Hub(config);
  await hub.start();
  // Cards asked in one chat in a row are told of together (attention-burst.ts): here each test's card is its own.
  hub.burstMs = 20;
  await until(() => hub.brains.has("fake@local"), "the fake brain");
  hub.saveAgent(agentFromMarkdown("desk", "---\nname: Desk\ndescription: Front desk\nbrains: [fake@local]\n---\nYou are Desk.", "user"), "user");
  hub.settings.update({ defaultAgent: "desk", timezone: "UTC", quietHours: { enabled: false, start: "23:00", end: "08:00" } });
  const peer = { closed: false, request: async (_method: string, p: { message: OutboundMessage }) => void sent.push(p.message) };
  hub.channels.register("recorder", "Recorder", "test", peer as unknown as RpcPeer);
});

afterAll(async () => {
  await hub?.stop();
});

describe("an approval nobody answered", () => {

  const notes = (conversationId: string) =>
    hub.store
      .listMessages(conversationId, { limit: 100 })
      .filter((m) => m.role === "system")
      .flatMap((m) => m.parts.map((p) => (p.type === "text" ? p.text : "")));
  const told = () => hub.notifier.list(200).filter((n) => n.title === "A request expired without your answer");
  const old = (id: string, hours: number) => hub.db.prepare("update approvals set created_at = ?, reminded = 1 where id = ?").run(new Date(Date.now() - hours * 3600_000).toISOString(), id);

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

describe("an approval in quiet hours", () => {
  const ask = (summary: string) =>
    hub.approvals.create({ sessionId: "s", conversationId: hub.store.agentConversation("desk").id, agentId: "desk", tool: "mail_send", input: { to: "anna@example.com" }, summary, effect: "external", tainted: false });
  const pushes = (summary: string) => hub.notifier.list(500).filter((n) => n.kind === "approval" && n.body === summary);

  it("reaches the channels without a sound at night, and with one by day", async () => {
    quiet(true);
    const night = ask("Send the night mail");
    const first = await until(() => sent.find((m) => m.approval?.id === night.id), "the night card");
    expect(first).toMatchObject({ kind: "approval", silent: true });

    quiet(false);
    const day = ask("Send the day mail");
    const second = await until(() => sent.find((m) => m.approval?.id === day.id), "the day card");
    expect(second.silent).toBeFalsy();
    for (const a of [night, day]) hub.approvals.resolve(a.id, "deny", { via: "web" });
  });

  it("keeps its one reminder for the end of quiet hours instead of losing it", async () => {
    const a = ask("Send the report to the board");
    hub.db.prepare("update approvals set created_at = ? where id = ?").run(new Date(Date.now() - 2 * 3600_000).toISOString(), a.id);

    // An hour passed, at night: nothing is pushed, and the reminder is not spent.
    quiet(true);
    hub.runner.sweepApprovals();
    hub.runner.sweepApprovals();
    await new Promise((r) => setTimeout(r, 100));
    expect(pushes(a.summary).filter((n) => n.deliveredAt)).toEqual([]);

    // Quiet hours are over and the card still waits: the reminder goes out, once.
    quiet(false);
    hub.runner.sweepApprovals();
    const reminder = await until(() => pushes(a.summary).find((n) => n.deliveredAt), "the reminder after quiet hours");
    expect(reminder).toMatchObject({ level: "notify", title: "Waiting for your approval" });
    expect(sent.filter((m) => m.kind === "notification" && m.text.includes(a.summary))).toHaveLength(1);
    hub.runner.sweepApprovals();
    await new Promise((r) => setTimeout(r, 100));
    expect(pushes(a.summary)).toHaveLength(1);

    // One that was answered in the night gets no reminder in the morning.
    const b = ask("Send the minutes");
    hub.db.prepare("update approvals set created_at = ? where id = ?").run(new Date(Date.now() - 2 * 3600_000).toISOString(), b.id);
    quiet(true);
    hub.runner.sweepApprovals();
    hub.approvals.resolve(b.id, "deny", { via: "web" });
    quiet(false);
    hub.runner.sweepApprovals();
    await new Promise((r) => setTimeout(r, 100));
    expect(pushes(b.summary)).toEqual([]);
    hub.approvals.resolve(a.id, "deny", { via: "web" });
  });
});
