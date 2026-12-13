import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { MessagePart } from "@piomio/shared";
import { NetworkApprovalCard } from "./NetworkApprovalCard";
import { ReadWebLine } from "./ReadWebLine";

const part: Extract<MessagePart, { type: "approval" }> = {
  type: "approval", approvalId: "a-test", status: "pending", summary: "Allow network",
  ask: { kind: "network", detail: "new.example:443", host: "new.example", port: 443, agent: "Developer", task: "Check a new host" },
};
const render = (p = part) => renderToStaticMarkup(createElement(NetworkApprovalCard, { part: p }));

describe("network permission card", () => {
  it("renders agent, task, exact destination, scope, timeout and three actions", () => {
    const html = render();
    for (const word of ["new.example", "443", "Developer", "Check a new host", "10 minutes", "current session", "External actions", "Allow once", "Always allow", "Deny"]) expect(html).toContain(word);
    expect(html.match(/<button/g)).toHaveLength(3);
  });
  it("a listed host after outside content says why it asks and offers no always", () => {
    const html = render({ ...part, ask: { ...part.ask!, host: "github.com", listed: true } });
    expect(html).toContain("outside content");
    expect(html).not.toContain("Always allow");
    expect(html.match(/<button/g)).toHaveLength(2);
  });
  it("a host inside the person's network says so, shows where it resolves and what always does", () => {
    const html = render({ ...part, ask: { ...part.ask!, host: "jira.corp.example", private: true, addresses: ["10.20.30.40"] } });
    for (const word of ["Address in your network", "jira.corp.example", "10.20.30.40", "private hosts", "Allow once", "Always allow", "Deny"]) expect(html).toContain(word);
    expect(html).not.toContain("allowlist for all agents and ports");
    expect(html.match(/<button/g)).toHaveLength(3);
  });
  it("warns for a raw IP and removes buttons after the request expires", () => {
    const ip = { ...part, ask: { ...part.ask!, host: "1.1.1.1", ipLiteral: true } };
    expect(render(ip)).toContain("Its owner may change");
    const expired = render({ ...ip, status: "expired" });
    expect(expired).toContain("expired"); expect(expired).not.toMatch(/<button[^>]*>Allow once<\/button>/); expect(expired).toContain("Request again");
  });
  it("shows the actual deadline and hides permission buttons when it passes even without a live update", () => {
    const html = render({ ...part, ask: { ...part.ask!, networkExpiresAt: new Date(Date.now() + 600_000).toISOString() } });
    expect(html).toContain('role="timer"'); expect(html).toContain("10 min 0 sec");
    const overdue = render({ ...part, ask: { ...part.ask!, networkExpiresAt: new Date(Date.now() - 1).toISOString() } });
    expect(overdue).not.toMatch(/<button[^>]*>Allow once<\/button>/); expect(overdue).toContain("Request again");
  });
  it("explains a disconnected client and never offers late permission", () => {
    const html = render({ ...part, status: "expired", ask: { ...part.ask!, networkClosedReason: "connection_closed" } });
    expect(html).toContain("connection closed"); expect(html).not.toMatch(/<button[^>]*>Allow once<\/button>/);
    expect(html).toContain("does not approve access");
    expect(render({ ...part, status: "expired", ask: { ...part.ask!, networkRetryRequestedAt: new Date().toISOString() } })).not.toContain("<button");
  });
});

describe("reading any site in a task", () => {
  it("a task's card offers it, alive or stopped by auto mode; a card outside a task does not", () => {
    const html = render({ ...part, ask: { ...part.ask!, readWeb: true } });
    expect(html).toContain("Read any site in this task");
    expect(html.match(/<button/g)).toHaveLength(4);
    const stopped = render({ ...part, status: "blocked", auto: { rule: "unrelated host", reason: "Not needed." }, ask: { ...part.ask!, readWeb: true } });
    expect(stopped).toContain("Read any site in this task");
    expect(render()).not.toContain("Read any site in this task");
  });
  it("the task's line says it reads any site and turns it off", () => {
    const html = renderToStaticMarkup(createElement(ReadWebLine, { taskId: "t1", readWeb: true, status: "running" }));
    expect(html).toContain("Reads any site"); expect(html).toContain("Turn off");
    expect(renderToStaticMarkup(createElement(ReadWebLine, { taskId: "t1", readWeb: true, status: "done" }))).toBe("");
    expect(renderToStaticMarkup(createElement(ReadWebLine, { taskId: "t1", status: "running" }))).toBe("");
  });
});
