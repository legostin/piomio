// An answer from a banner of the desktop app that the hub does not take (the item is gone, it was answered elsewhere,
// the chat is not there) is told to the app, which brings its window forward and says why: never a silent log line.
// The hub also tells the app whether it is the one that shows the banners (the leader does; a standby replica not).
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { freePort } from "@piomio/testkit";
import { Hub, loadConfig } from "../src/index.ts";
import { agentFromMarkdown } from "../src/agents.ts";

const fixtures = join(import.meta.dirname, "fixtures");

describe("a banner's answer the hub does not take", () => {
  let hub: Hub;
  let conv = "";
  const lines: string[] = [];
  const write = process.stdout.write.bind(process.stdout);
  const told = (word: string) => lines.filter((l) => l.startsWith(`\u001epiomio-${word} `)).map((l) => JSON.parse(l.slice(l.indexOf(" ") + 1)));

  beforeAll(async () => {
    // The app reads the hub's stdout: what is written for it is caught here, the rest goes through.
    process.stdout.write = ((chunk: unknown, ...rest: unknown[]) => {
      if (typeof chunk === "string" && chunk.startsWith("\u001epiomio-")) {
        lines.push(chunk);
        return true;
      }
      return (write as (...a: unknown[]) => boolean)(chunk, ...rest);
    }) as typeof process.stdout.write;
    const [port, consolePort, egressPort] = [await freePort(), await freePort(), await freePort()];
    const config = loadConfig(
      { PIOMIO_PORT: String(port), PIOMIO_DEVICES: "0", PIOMIO_CONSOLE_PORT: String(consolePort), PIOMIO_EGRESS_PORT: String(egressPort), PIOMIO_DESKTOP: "1", TZ: "UTC" },
      { dataDir: mkdtempSync(join(tmpdir(), "piomio-desktop-answer-")), builtinPluginsDirs: [join(fixtures, "plugins")], builtinAgentsDir: join(fixtures, "agents") },
    );
    hub = new Hub(config);
    await hub.start();
    hub.saveAgent(agentFromMarkdown("desk", "---\nname: Desk\ndescription: Front desk\nbrains: [fake@local]\n---\nYou are Desk.", "user"), "user");
    conv = hub.store.agentConversation("desk").id;
    // What is told "now" must not depend on the hour the tests run at: by default the night is quiet.
    hub.settings.update({ timezone: "UTC", quietHours: { enabled: false, start: "23:00", end: "08:00" } });
  });

  afterAll(async () => {
    await hub?.stop();
    process.stdout.write = write;
  });

  it("says it shows the banners once it leads, and stops saying so as a standby", async () => {
    expect(told("feed")).toEqual([{ on: true }]);
    await hub.standby();
    expect(told("feed")).toEqual([{ on: true }, { on: false }]);
    await hub.lead();
    expect(told("feed")).toEqual([{ on: true }, { on: false }, { on: true }]);
  });

  it("tells the app why an approval's answer was not taken", async () => {
    lines.length = 0;
    expect(await hub.desktopAnswer({ id: "approval:apr_gone", action: "approve", ask: { kind: "approval", approval: "apr_gone" } })).toBe("Approval not found");
    expect(told("unanswered")).toEqual([{ id: "approval:apr_gone", message: "Approval not found" }]);
  });

  it("tells the app when quick replies no longer wait or the chat is gone", async () => {
    lines.length = 0;
    const m = hub.store.addMessage({ conversationId: conv, role: "assistant", status: "complete", agentId: "desk", parts: [{ type: "text", text: "Tea or coffee?" }, { type: "choices", options: ["Tea", "Coffee"], chosen: 0 }] });
    const ask = { kind: "choices" as const, message: m.id, conversation: conv, options: ["Tea", "Coffee"] };
    expect(await hub.desktopAnswer({ id: `question:${m.id}`, action: "choose", ask, index: 1 })).toBe("This no longer waits for an answer.");
    expect(await hub.desktopAnswer({ id: "question:m_none", action: "choose", ask: { ...ask, message: "m_none" }, index: 0 })).toBe("This no longer waits for an answer.");
    const failed = await hub.desktopAnswer({ id: "n_1", action: "reply", ask: { kind: "reply", conversation: "c_none" }, text: "On it" });
    expect(failed).toBeTruthy();
    expect(told("unanswered").map((u) => u.id)).toEqual([`question:${m.id}`, "question:m_none", "n_1"]);
    expect(told("unanswered")[2].message).toBe(failed);
  });

  it("answers a banner that outlived its app only for what still waits under that id", async () => {
    lines.length = 0;
    hub.runner.interrupt(conv);
    const m = hub.store.addMessage({ conversationId: conv, role: "assistant", status: "complete", agentId: "desk", parts: [{ type: "text", text: "Window or aisle?" }, { type: "choices", options: ["Window", "Aisle"] }] });
    // Nothing waits under an id the hub does not list, whatever the answer says.
    expect(await hub.desktopAnswer({ id: "approval:apr_gone", action: "approve" })).toBe("This no longer waits for an answer.");
    expect(await hub.desktopAnswer({ id: "m_none", action: "reply", text: "On it" })).toBe("This no longer waits for an answer.");
    // The item answers as it offers now: no yes to a question, no option it does not have.
    expect(await hub.desktopAnswer({ id: m.id, action: "approve" })).toBe("This no longer waits for an answer.");
    expect(await hub.desktopAnswer({ id: m.id, action: "choose", index: 2 })).toBe("This no longer waits for an answer.");
    expect(hub.store.getMessage(m.id)!.parts.find((p) => p.type === "choices")).not.toHaveProperty("chosen");
    // The message's banner shows under the message's id; the list knows the question by its own.
    expect(await hub.desktopAnswer({ id: m.id, action: "choose", index: 1 })).toBeUndefined();
    expect(hub.store.getMessage(m.id)!.parts.find((p) => p.type === "choices")).toMatchObject({ chosen: 1 });
    // Answered: the same banner clicked again finds nothing waiting.
    expect(await hub.desktopAnswer({ id: `question:${m.id}`, action: "choose", index: 0 })).toBe("This no longer waits for an answer.");
    expect(told("unanswered").map((u) => u.id)).toEqual(["approval:apr_gone", "m_none", m.id, m.id, `question:${m.id}`]);
    hub.runner.interrupt(conv);
  });

  it("says nothing for an answer that went through", async () => {
    lines.length = 0;
    const m = hub.store.addMessage({ conversationId: conv, role: "assistant", status: "complete", agentId: "desk", parts: [{ type: "text", text: "Now or later?" }, { type: "choices", options: ["Now", "Later"] }] });
    expect(await hub.desktopAnswer({ id: `question:${m.id}`, action: "choose", ask: { kind: "choices", message: m.id, conversation: conv, options: ["Now", "Later"] }, index: 1 })).toBeUndefined();
    expect(told("unanswered")).toEqual([]);
    hub.runner.interrupt(conv);
  });

  describe("a desktop app that looks at this hub from another computer", () => {
    const shown: Array<{ id: string; silent: boolean }> = [];
    const cleared: string[] = [];
    let offs: Array<() => void> = [];
    const say = (conversationId: string, parts: Parameters<Hub["store"]["addMessage"]>[0]["parts"]) => hub.store.addMessage({ conversationId, role: "assistant", status: "complete", agentId: "desk", parts });

    beforeAll(() => {
      hub.runner.interrupt(conv);
      offs = [hub.bus.on("banner.show", (b) => void shown.push(b)), hub.bus.on("banner.clear", (e) => void cleared.push(...e.ids))];
    });
    afterAll(() => offs.forEach((off) => off()));

    it("hears the same plain banners the hub's own app reads on its line", () => {
      lines.length = 0;
      const m = say(conv, [{ type: "text", text: "The build is green." }]);
      const [line] = told("notify").filter((n) => n.id === m.id);
      expect(line).toMatchObject({ id: m.id, title: "Desk", body: "The build is green.", path: "/agent/desk" });
      expect(shown.filter((b) => b.id === m.id)).toEqual([{ id: m.id, title: "Desk", body: "The build is green.", path: "/agent/desk", silent: line.silent }]);
    });

    it("hears nothing for the chat the person is reading", () => {
      const client = {};
      hub.presence.set(client, [conv], true);
      const m = say(conv, [{ type: "text", text: "Still green." }]);
      hub.presence.drop(client);
      expect(shown.filter((b) => b.id === m.id)).toEqual([]);
    });

    it("hears nothing for what waits for an answer: that comes with the list of what waits", async () => {
      lines.length = 0;
      const m = say(conv, [{ type: "text", text: "Tea or coffee?" }, { type: "choices", options: ["Tea", "Coffee"] }]);
      // The hub's own app shows the message's banner with its buttons.
      expect(told("notify").filter((n) => n.id === m.id)).toEqual([expect.objectContaining({ ask: expect.objectContaining({ kind: "choices" }) })]);
      expect(shown.filter((b) => b.id === m.id)).toEqual([]);
      hub.runner.dismissChoices(m.id);
      // A question a notification asks, and the word that a task waits, stand in the list too.
      const asked = await hub.notifier.notify({ level: "ask", title: "Renew the domain?", body: "It runs out on Friday.", agentId: "desk" });
      const stopped = await hub.notifier.notify({ level: "notify", wait: true, title: "Stopped: the report", body: "Which quarter?", agentId: "desk" });
      expect(told("notify").map((n) => n.id)).toEqual(expect.arrayContaining([asked.id, stopped.id]));
      expect(shown.filter((b) => b.id === asked.id || b.id === stopped.id)).toEqual([]);
      hub.notifier.markDone([asked.id]);
    });

    it("hears a notification the hub delivers now, and none an agent kept quiet leaves for the digest", async () => {
      lines.length = 0;
      const n = await hub.notifier.notify({ level: "notify", title: "Disk is 91% full", body: "On the build machine.", agentId: "desk" });
      expect(n.effectiveLevel).toBe("notify");
      const [line] = told("notify").filter((x) => x.id === n.id);
      expect(shown.filter((b) => b.id === n.id)).toEqual([{ id: n.id, title: "Disk is 91% full", body: "On the build machine.", agent: "Desk", path: "/agent/desk", silent: line.silent }]);
      hub.settings.update({ quietAgents: ["desk"] });
      const quiet = await hub.notifier.notify({ level: "notify", title: "Disk is 92% full", body: "On the build machine.", agentId: "desk" });
      hub.settings.update({ quietAgents: [] });
      expect(quiet.effectiveLevel).toBe("digest");
      expect(shown.filter((b) => b.id === quiet.id)).toEqual([]);
      expect(told("notify").filter((x) => x.id === quiet.id)).toEqual([]);
    });

    it("takes its banners down once the person has read the chat, on any device", () => {
      const other = hub.store.createConversation({ kind: "chat", title: "Travel", agentId: "desk" }).id;
      const [a, b] = [say(other, [{ type: "text", text: "Flights are booked." }]), say(other, [{ type: "text", text: "The hotel too." }])];
      const asking = say(other, [{ type: "text", text: "Window or aisle?" }, { type: "choices", options: ["Window", "Aisle"] }]);
      lines.length = 0;
      cleared.length = 0;
      // Read up to a moment before them: the chat still has news, its banners stay.
      hub.team.markRead(other, new Date(Date.parse(a.createdAt) - 1000).toISOString());
      hub.chatRead(other);
      expect(cleared).toEqual([]);
      hub.team.markRead(other);
      hub.chatRead(other);
      // Seeing a question is no answer: its banner stays until it is answered.
      expect(cleared).toEqual([a.id, b.id]);
      expect(told("clear")).toEqual([{ ids: [a.id, b.id] }]);
      // Once: nothing is left to take down.
      hub.chatRead(other);
      expect(cleared).toEqual([a.id, b.id]);
      hub.runner.dismissChoices(asking.id);
    });

    it("can ask what it missed while it was away: the plain banners still up, none that was read or waits for an answer", () => {
      const trip = hub.store.createConversation({ kind: "chat", title: "Trip", agentId: "desk" }).id;
      const news = hub.store.createConversation({ kind: "chat", title: "News", agentId: "desk" }).id;
      const [a, b] = [say(trip, [{ type: "text", text: "The train leaves at nine." }]), say(news, [{ type: "text", text: "The report is out." }])];
      const asking = say(news, [{ type: "text", text: "Read it now?" }, { type: "choices", options: ["Yes", "Later"] }]);
      const missed = () => hub.bannersMissed().filter((x) => [a.id, b.id, asking.id].includes(x.id));
      // As they were said, the oldest first; the question stands in the list of what waits, not here.
      expect(missed()).toEqual([expect.objectContaining({ id: a.id, title: "Desk", body: "The train leaves at nine.", path: `/chat/${trip}` }), expect.objectContaining({ id: b.id, path: `/chat/${news}` })]);
      hub.team.markRead(trip);
      hub.chatRead(trip);
      expect(missed().map((x) => x.id)).toEqual([b.id]);
      hub.runner.dismissChoices(asking.id);
    });
  });
});
