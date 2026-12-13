// One-time sign-in tickets of the desktop app and the commands it sends over the hub's stdin.
import { describe, expect, it, vi } from "vitest";
import { PassThrough } from "node:stream";
import { DesktopTickets, desktopFeedLine, desktopUnansweredLine, parseDesktopAnswer, readDesktopCommands, type DesktopAnswer } from "../src/desktop-login.ts";

const ticket = "a".repeat(43);

describe("desktop sign-in tickets", () => {
  it("lets a ticket in once", () => {
    const tickets = new DesktopTickets();
    tickets.add(ticket);
    expect(tickets.consume(ticket)).toBe(true);
    expect(tickets.consume(ticket)).toBe(false);
  });

  it("forgets a ticket after a minute and ignores malformed ones", () => {
    let now = 1_000;
    const tickets = new DesktopTickets(() => now);
    tickets.add(ticket);
    now += 60_001;
    expect(tickets.consume(ticket)).toBe(false);
    tickets.add("short");
    expect(tickets.consume("short")).toBe(false);
  });

  it("reads the app's lines and stops when the pipe closes", async () => {
    const input = new PassThrough();
    const seen: string[] = [];
    readDesktopCommands(input, { stop: () => seen.push("stop"), ticket: (t) => seen.push(`ticket ${t}`), updateFailed: (why) => seen.push(`failed: ${why}`), installUpdate: (v) => seen.push(`install ${v ?? "-"}`) });
    input.write(`ticket ${ticket}\nnoise\nupdate-failed error sending request for url (https://github.com/…)\ninstall-update 0.4.22\ninstall-update\nstop\n`);
    input.end();
    await vi.waitFor(() => expect(seen).toEqual([`ticket ${ticket}`, "failed: error sending request for url (https://github.com/…)", "install 0.4.22", "install -", "stop", "stop"]));
  });

  it("reads what the person answered on a banner", async () => {
    const input = new PassThrough();
    const seen: DesktopAnswer[] = [];
    readDesktopCommands(input, { stop: () => undefined, ticket: () => undefined, answer: (a) => seen.push(a) });
    const approval = { kind: "approval", approval: "apr_1" };
    const choices = { kind: "choices", message: "m_1", conversation: "c_1", options: ["Yes", "No"] };
    input.write(`answer ${JSON.stringify({ id: "approval:apr_1", action: "approve", ask: approval })}\n`);
    input.write(`answer ${JSON.stringify({ id: "question:m_1", action: "choose", ask: choices, index: 1 })}\n`);
    input.write(`answer ${JSON.stringify({ id: "question:m_1", action: "reply", ask: choices, text: "Later, please\nnot now" })}\n`);
    input.write("answer {nope\nanswer\n");
    input.end();
    await vi.waitFor(() =>
      expect(seen).toEqual([
        { id: "approval:apr_1", action: "approve", ask: approval },
        { id: "question:m_1", action: "choose", ask: choices, index: 1 },
        { id: "question:m_1", action: "reply", ask: choices, text: "Later, please\nnot now" },
      ]),
    );
  });

  it("drops an answer that does not validate and cuts a long text", () => {
    const approval = { kind: "approval", approval: "apr_1" };
    const reply = { kind: "reply", conversation: "c_1" };
    const choices = { kind: "choices", message: "m_1", conversation: "c_1", options: ["Yes", "No"] };
    const read = (o: unknown) => parseDesktopAnswer(JSON.stringify(o));
    expect(read({ id: "n", action: "deny", ask: approval })).toEqual({ id: "n", action: "deny", ask: approval });
    // Extra fields do not travel on.
    expect(read({ id: "n", action: "deny", ask: { ...approval, extra: 1 }, text: "x", index: 0, more: true })).toEqual({ id: "n", action: "deny", ask: approval });
    expect(read({ id: "n", action: "reply", ask: reply, text: "x".repeat(9000) })?.text).toHaveLength(8000);
    for (const bad of [
      { action: "approve", ask: approval },
      { id: "", action: "approve", ask: approval },
      { id: 7, action: "approve", ask: approval },
      { id: "n", action: "run", ask: approval },
      { id: "n", action: "approve" },
      { id: "n", action: "approve", ask: "approval" },
      { id: "n", action: "approve", ask: { kind: "approval" } },
      { id: "n", action: "approve", ask: { kind: "other", approval: "apr_1" } },
      { id: "n", action: "approve", ask: reply },
      { id: "n", action: "reply", ask: approval, text: "x" },
      { id: "n", action: "reply", ask: reply },
      { id: "n", action: "reply", ask: reply, text: "  " },
      { id: "n", action: "reply", ask: reply, text: 5 },
      { id: "n", action: "reply", ask: { kind: "reply", conversation: 5 }, text: "x" },
      { id: "n", action: "choose", ask: reply, index: 0 },
      { id: "n", action: "choose", ask: choices },
      { id: "n", action: "choose", ask: choices, index: 2 },
      { id: "n", action: "choose", ask: choices, index: -1 },
      { id: "n", action: "choose", ask: choices, index: 0.5 },
      { id: "n", action: "choose", ask: choices, index: "0" },
      { id: "n", action: "choose", ask: { ...choices, options: [] }, index: 0 },
      { id: "n", action: "choose", ask: { ...choices, options: ["Yes", 2] }, index: 0 },
      { id: "n", action: "choose", ask: { ...choices, message: undefined }, index: 0 },
      [],
      "answer",
      null,
    ]) {
      expect(read(bad), JSON.stringify(bad)).toBeUndefined();
    }
    expect(parseDesktopAnswer("")).toBeUndefined();
  });

  it("reads an answer from a banner that outlived its app: the item's id and what was done, never an ask", () => {
    const read = (o: unknown) => parseDesktopAnswer(JSON.stringify(o));
    const approval = { kind: "approval", approval: "apr_other" };
    expect(read({ id: "approval:apr_1", action: "approve", late: true })).toEqual({ id: "approval:apr_1", action: "approve" });
    // What such a banner says it answers is not taken from it: the hub reads its own list.
    expect(read({ id: "approval:apr_1", action: "deny", late: true, ask: approval })).toEqual({ id: "approval:apr_1", action: "deny" });
    expect(read({ id: "m_1", action: "choose", late: true, index: 1 })).toEqual({ id: "m_1", action: "choose", index: 1 });
    expect(read({ id: "task:t_1", action: "reply", late: true, text: "x".repeat(9000) })?.text).toHaveLength(8000);
    for (const bad of [
      { action: "approve", late: true },
      { id: "n", action: "run", late: true },
      { id: "n", action: "reply", late: true },
      { id: "n", action: "reply", late: true, text: " " },
      { id: "n", action: "choose", late: true },
      { id: "n", action: "choose", late: true, index: -1 },
      { id: "n", action: "choose", late: true, index: 0.5 },
      // Only the app's own word makes an answer late.
      { id: "n", action: "approve", late: "true" },
      { id: "n", action: "approve", late: 1 },
    ]) {
      expect(read(bad), JSON.stringify(bad)).toBeUndefined();
    }
  });

  it("writes the app a line for an answer that was not taken and for who shows the banners", () => {
    // One line each, whatever the words: the app reads the hub's stdout line by line.
    const line = desktopUnansweredLine("approval:apr_1", "This approval has already been handled (denied)\nsee the chat\u2028now");
    expect(line.startsWith("\u001epiomio-unanswered ")).toBe(true);
    expect(line.endsWith("\n")).toBe(true);
    expect(line.slice(0, -1)).not.toMatch(/[\n\r\u2028\u2029]/);
    expect(JSON.parse(line.slice("\u001epiomio-unanswered ".length))).toEqual({ id: "approval:apr_1", message: "This approval has already been handled (denied)\nsee the chat\u2028now" });
    expect(JSON.parse(desktopUnansweredLine("n", "x".repeat(900)).slice("\u001epiomio-unanswered ".length)).message).toHaveLength(500);
    expect(desktopFeedLine(true)).toBe('\u001epiomio-feed {"on":true}\n');
    expect(desktopFeedLine(false)).toBe('\u001epiomio-feed {"on":false}\n');
  });
});
