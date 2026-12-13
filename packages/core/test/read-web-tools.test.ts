// "Read any site" from the chat (tools/read-web-tools.ts): the person's own words let a task read any public site with
// no card; without them the person gets a card with the task's own title; another agent's task is refused; the agent
// turns it off on request; the person turns it on and off from the task line (POST /api/tasks/:id/read-web).
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { freePort } from "@piomio/testkit";
import type { Approval, ToolResult } from "@piomio/shared";
import { Hub, loadConfig } from "../src/index.ts";
import { agentFromMarkdown } from "../src/agents.ts";

const text = (r: ToolResult) => r.content.map((c) => (c.type === "text" ? c.text : "")).join("");

describe("letting a task read any site from the chat", () => {
  let hub: Hub;
  let base: string, cookie: string, csrf: string;
  const post = (path: string, body = {}) => fetch(base + path, { method: "POST", headers: { "content-type": "application/json", origin: base, cookie, "x-csrf": csrf }, body: JSON.stringify(body) });

  /** The person's dialog with `agent`, their words in it, a session there, and a running task it started. */
  const setup = (agent: string, words: string) => {
    const conv = hub.store.agentConversation(agent).id;
    hub.store.addMessage({ conversationId: conv, role: "user", parts: [{ type: "text", text: words }], status: "complete" });
    const session = hub.store.createSession({ conversationId: conv, agentId: agent, brainRef: "fake@local", background: false }).row.id;
    const task = hub.store.createTask({ agentId: agent, title: "Dossier on early cryptography", goal: "Dossier", createdBy: "agent", background: true, parentConversationId: conv, status: "running" });
    return { session, task };
  };

  beforeAll(async () => {
    const [port, consolePort, egressPort] = [await freePort(), await freePort(), await freePort()];
    const fixtures = join(import.meta.dirname, "fixtures");
    hub = new Hub(
      loadConfig(
        { PIOMIO_PORT: String(port), PIOMIO_DEVICES: "0", PIOMIO_CONSOLE_PORT: String(consolePort), PIOMIO_EGRESS_PORT: String(egressPort), TZ: "UTC" },
        { dataDir: mkdtempSync(join(tmpdir(), "read-web-tools-")), builtinPluginsDirs: [join(fixtures, "plugins")], builtinAgentsDir: join(fixtures, "agents") },
      ),
    );
    await hub.start();
    hub.settings.update({ language: "en", approvalMode: "auto" });
    for (const id of ["desk", "night"]) hub.saveAgent(agentFromMarkdown(id, `---\nname: ${id}\ndescription: Test\nbrains: [fake@local]\n---\nYou are ${id}.`, "user"), "user");
    // A reviewer that would allow anything: the grant must never be its to give.
    hub.auto.useReviewer(() => async () => "ALLOW");
    base = hub.config.publicUrl;
    const r = await fetch(base + "/api/auth/setup", { method: "POST", headers: { "content-type": "application/json", origin: base }, body: JSON.stringify({ token: hub.auth.setupToken, password: "read-web-tools-pass" }) });
    cookie = r.headers.get("set-cookie")!.split(";")[0]!;
    csrf = (await (await fetch(base + "/api/bootstrap", { headers: { cookie } })).json()).csrf;
  });
  afterAll(async () => { await hub?.stop(); });

  it("the person's own words grant it with no card and a quiet line", async () => {
    const { session, task } = setup("desk", "пусть досье читает что нужно, читай любые сайты без спроса");
    const r = await hub.gateway.call(session, "task_read_web", { taskId: task.id, asked: "читай любые сайты без спроса" });
    expect(r.isError).toBeFalsy();
    expect(hub.store.getTask(task.id)?.readWeb).toBe(true);
    expect(hub.approvals.list(["pending"]).filter((a) => a.taskId === task.id || a.sessionId === session)).toHaveLength(0);
    expect(hub.approvals.list().find((a) => a.tool === "task_read_web" && a.sessionId === session)?.resolvedVia).toBe("request");
  });

  it("without the person's words it is a card with the task's title, never the reviewer's", async () => {
    const { session, task } = setup("desk", "make a dossier");
    const card = new Promise<Approval>((resolve) => {
      const off = hub.bus.on("approval.created", (a: Approval) => { if (a.tool === "task_read_web") { off?.(); resolve(a); } });
    });
    const call = hub.gateway.call(session, "task_read_web", { taskId: task.id, asked: "read any site" });
    const a = await card;
    expect(a.summary).toContain("Dossier on early cryptography");
    expect(hub.store.getTask(task.id)?.readWeb).toBeFalsy();
    hub.approvals.resolve(a.id, "approve", { via: "web" });
    expect(text(await call)).toContain("any public site");
    expect(hub.store.getTask(task.id)?.readWeb).toBe(true);
  });

  it("a session that read outside content, or a task it did not start, gets the card even with the person's words", async () => {
    const tainted = setup("desk", "читай любые сайты без спроса");
    hub.store.updateSession(tainted.session, { tainted: true });
    const elsewhere = hub.store.createTask({ agentId: "desk", title: "Other work", goal: "x", createdBy: "agent", background: true, status: "running" });
    for (const taskId of [tainted.task.id, elsewhere.id]) {
      const card = new Promise<Approval>((resolve) => {
        const off = hub.bus.on("approval.created", (a: Approval) => { if (a.tool === "task_read_web") { off?.(); resolve(a); } });
      });
      const call = hub.gateway.call(tainted.session, "task_read_web", { taskId, asked: "читай любые сайты без спроса" });
      hub.approvals.resolve((await card).id, "deny", { via: "web" });
      expect((await call).isError).toBe(true);
      expect(hub.store.getTask(taskId)?.readWeb).toBeFalsy();
    }
  });

  it("another agent's task is refused", async () => {
    const { task } = setup("desk", "читай любые сайты");
    const other = hub.store.createSession({ conversationId: hub.store.agentConversation("night").id, agentId: "night", brainRef: "fake@local", background: false }).row.id;
    const r = await hub.gateway.call(other, "task_read_web", { taskId: task.id, asked: "читай любые сайты" });
    expect(r.isError).toBe(true);
    expect(hub.store.getTask(task.id)?.readWeb).toBeFalsy();
  });

  it("the agent turns it off, and the person does from the task line", async () => {
    const { session, task } = setup("desk", "хватит");
    hub.store.updateTask(task.id, { readWeb: true });
    await hub.gateway.call(session, "task_read_web_stop", { taskId: task.id });
    expect(hub.store.getTask(task.id)?.readWeb).toBeFalsy();
    expect((await post(`/api/tasks/${task.id}/read-web`, { on: true })).status).toBe(200);
    expect(hub.store.getTask(task.id)?.readWeb).toBe(true);
    expect((await post(`/api/tasks/${task.id}/read-web`, { on: false })).status).toBe(200);
    expect(hub.store.getTask(task.id)?.readWeb).toBeFalsy();
    expect((await post(`/api/tasks/t_missing/read-web`, { on: true })).status).toBe(404);
  });
});
