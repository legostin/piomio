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

  it("says nothing for an answer that went through", async () => {
    lines.length = 0;
    const m = hub.store.addMessage({ conversationId: conv, role: "assistant", status: "complete", agentId: "desk", parts: [{ type: "text", text: "Now or later?" }, { type: "choices", options: ["Now", "Later"] }] });
    expect(await hub.desktopAnswer({ id: `question:${m.id}`, action: "choose", ask: { kind: "choices", message: m.id, conversation: conv, options: ["Now", "Later"] }, index: 1 })).toBeUndefined();
    expect(told("unanswered")).toEqual([]);
    hub.runner.interrupt(conv);
  });
});
