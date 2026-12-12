// Deleting tasks that are over (Runner.deleteTask / deleteTasks, DELETE /api/tasks/:id, POST /api/tasks/delete, the
// agents' task_delete): the task goes with what belongs only to it (its thread, notifications, folder, the hidden work
// it started, a project task's worktree); one still going stays, and an agent deletes only after the person's yes.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, realpathSync, writeFileSync } from "node:fs";
import { freePort } from "@piomio/testkit";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Task } from "@piomio/shared";
import { Hub, loadConfig } from "../src/index.ts";

const fixtures = join(import.meta.dirname, "fixtures");
const git = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8" }).trim();

async function until<T>(fn: () => T | undefined | false, what: string, timeoutMs = 15_000): Promise<T> {
  const t0 = Date.now();
  while (Date.now() - t0 < timeoutMs) {
    const v = fn();
    if (v) return v as T;
    await new Promise((r) => setTimeout(r, 50));
  }
  throw new Error(`timed out waiting for ${what}`);
}

/** Minimal browser-like client: one cookie jar, Origin header, CSRF header when known. */
class Client {
  cookie = "";
  csrf = "";
  base: string;
  constructor(base: string) {
    this.base = base;
  }
  async raw(method: string, path: string, body?: unknown): Promise<{ status: number; json: any }> {
    const r = await fetch(this.base + path, {
      method,
      headers: {
        ...(body !== undefined ? { "content-type": "application/json" } : {}),
        origin: this.base,
        ...(this.cookie ? { cookie: this.cookie } : {}),
        ...(this.csrf ? { "x-csrf": this.csrf } : {}),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const sc = r.headers.get("set-cookie");
    if (sc) this.cookie = sc.split(";")[0];
    const text = await r.text();
    let json: any = text;
    try {
      json = JSON.parse(text);
    } catch {
      /* not json */
    }
    return { status: r.status, json };
  }
  async req(method: string, path: string, body?: unknown): Promise<any> {
    const r = await this.raw(method, path, body);
    if (r.status >= 400) throw new Error(`${method} ${path} → ${r.status} ${JSON.stringify(r.json)}`);
    return r.json;
  }
}

describe("deleting finished tasks", () => {
  let hub: Hub;
  let web: Client;

  const make = (o: Partial<Parameters<Hub["store"]["createTask"]>[0]> = {}): Task =>
    hub.store.createTask({ agentId: "assistant", goal: "Look", title: "Look", background: true, createdBy: "user", status: "done", ...o });
  const age = (id: string, days: number) => hub.store.db.prepare("update tasks set updated_at = ? where id = ?").run(new Date(Date.now() - days * 86_400_000).toISOString(), id);
  const call = async (name: string, input: unknown, ctx: { background?: boolean } = {}) => {
    const r = await hub.tools.get(name)!.invoke(input, {
      sessionId: "s",
      agentId: "assistant",
      callId: "c",
      tainted: false,
      background: ctx.background ?? false,
      workspace: "",
      machineId: "local",
      conversationId: hub.store.agentConversation("assistant").id,
    });
    return { text: r.content.map((c) => (c.type === "text" ? c.text : "")).join(""), isError: !!r.isError };
  };

  beforeAll(async () => {
    const [port, consolePort, egressPort] = [await freePort(), await freePort(), await freePort()];
    const config = loadConfig(
      { PIOMIO_PORT: String(port), PIOMIO_DEVICES: "0", PIOMIO_CONSOLE_PORT: String(consolePort), PIOMIO_EGRESS_PORT: String(egressPort), TZ: "UTC" },
      { dataDir: mkdtempSync(join(tmpdir(), "owl-task-delete-")), builtinPluginsDirs: [join(fixtures, "plugins")], builtinAgentsDir: join(fixtures, "agents") },
    );
    hub = new Hub(config);
    await hub.start();
    web = new Client(config.publicUrl);
    await web.req("POST", "/api/auth/setup", { token: hub.auth.setupToken, password: "integration-pass-1" });
    web.csrf = (await web.req("GET", "/api/bootstrap")).csrf;
  });

  afterAll(async () => {
    await hub?.stop();
  });

  it("deletes a finished task with its thread, its notifications, its folder and the hidden work it started", async () => {
    const t = make({ title: "Old report" });
    hub.store.addMessage({ conversationId: t.conversationId, role: "assistant", agentId: "assistant", parts: [{ type: "text", text: "Done" }], status: "complete", taskId: t.id });
    await hub.notifier.notify({ level: "silent", title: "From the task", body: "x", taskId: t.id });
    const step = make({ title: "Step", kind: "stage", parentTaskId: t.id, createdBy: "agent" });
    const errand = make({ title: "Errand", kind: "errand", parentConversationId: t.conversationId, createdBy: "agent" });
    // A task it started that people see in the list stays, no longer pointing at what is gone.
    const child = make({ title: "Child", parentTaskId: t.id, parentConversationId: t.conversationId, createdBy: "agent" });
    const before = hub.store.getTask(child.id)!.updatedAt;
    const folder = hub.runner.workspacePath({ agentId: "assistant", taskId: t.id, conversationId: t.conversationId });
    mkdirSync(folder, { recursive: true });
    writeFileSync(join(folder, "notes.txt"), "x");

    const gone: Array<{ id: string; conversationId: string }> = [];
    const updated: Task[] = [];
    const offs = [hub.bus.on("task.deleted", (e) => gone.push(e)), hub.bus.on("task.updated", (e: Task) => updated.push(e))];
    try {
      expect(await web.req("DELETE", `/api/tasks/${t.id}`)).toEqual({ ok: true });
    } finally {
      for (const off of offs) off();
    }
    expect(gone.map((e) => e.id).sort()).toEqual([t.id, step.id, errand.id].sort());
    expect(gone.find((e) => e.id === t.id)?.conversationId).toBe(t.conversationId);
    for (const x of [t, step, errand]) {
      expect(hub.store.getTask(x.id)).toBeUndefined();
      expect(hub.store.getConversation(x.conversationId)).toBeUndefined();
    }
    expect(hub.store.listMessages(t.conversationId, { limit: 10 })).toHaveLength(0);
    expect(hub.notifier.list(50).some((n) => n.title === "From the task")).toBe(false);
    expect(existsSync(folder)).toBe(false);
    const kept = hub.store.getTask(child.id)!;
    expect([kept.parentTaskId, kept.parentConversationId, kept.updatedAt]).toEqual([undefined, undefined, before]);
    // Nothing "changed" for the tasks left: a finished task announced again could fire its triggers twice.
    expect(updated.some((x) => x.id === child.id)).toBe(false);
    expect((await web.req("GET", "/api/tasks")).some((x: Task) => x.id === t.id)).toBe(false);
    expect((await web.raw("DELETE", `/api/tasks/${t.id}`)).status).toBe(404);
    expect(hub.audit.list({ limit: 20 }).some((a) => a.action === "task.delete" && a.target === t.id)).toBe(true);
  });

  it("keeps the folder while a chat shows a file from it", async () => {
    const t = make({ title: "With a picture" });
    const folder = hub.runner.workspacePath({ agentId: "assistant", taskId: t.id, conversationId: t.conversationId });
    mkdirSync(folder, { recursive: true });
    writeFileSync(join(folder, "chart.png"), "x");
    const dialog = hub.store.agentConversation("assistant");
    hub.store.addMessage({ conversationId: dialog.id, role: "assistant", agentId: "assistant", parts: [{ type: "image", source: `file:assistant/${t.id}/chart.png` } as never], status: "complete" });
    await web.req("DELETE", `/api/tasks/${t.id}`);
    expect(hub.store.getTask(t.id)).toBeUndefined();
    expect(existsSync(join(folder, "chart.png"))).toBe(true);
  });

  it("refuses a task that is still going, a workflow's step, and one whose own work is still going", async () => {
    // (A queued one too; the hub would start it here.)
    for (const status of ["running", "waiting_approval", "waiting_input", "interrupted", "paused"] as const) {
      const open = make({ status });
      const r = await web.raw("DELETE", `/api/tasks/${open.id}`);
      expect([status, r.status, r.json.error]).toEqual([status, 409, "A task that is still going cannot be deleted. Stop it first."]);
      expect(hub.store.getTask(open.id)).toBeDefined();
      hub.store.updateTask(open.id, { status: "cancelled" });
    }
    const parent = make({ title: "Parent" });
    const step = make({ kind: "stage", parentTaskId: parent.id, createdBy: "agent" });
    expect((await web.raw("DELETE", `/api/tasks/${step.id}`)).json.error).toBe("This is a step of another task: delete that task.");
    const busy = make({ parentConversationId: parent.conversationId, createdBy: "agent", status: "waiting_input" });
    const r = await web.raw("DELETE", `/api/tasks/${parent.id}`);
    expect([r.status, r.json.error]).toEqual([409, "Work started from this task is still going. Stop it first."]);
    expect(hub.store.getTask(parent.id)).toBeDefined();
    expect(hub.store.getTask(step.id)).toBeDefined();
    hub.store.updateTask(busy.id, { status: "cancelled" });
    expect(await web.req("DELETE", `/api/tasks/${parent.id}`)).toEqual({ ok: true });
  });

  it("deletes many at once and says which stayed", async () => {
    const [a, b] = [make({ title: "A" }), make({ title: "B", status: "failed" })];
    const open = make({ title: "Open", status: "paused" });
    const r = await web.req("POST", "/api/tasks/delete", { ids: [a.id, b.id, open.id, "task_nope", a.id] });
    expect(r.deleted.sort()).toEqual([a.id, b.id].sort());
    expect(r.kept).toEqual([{ id: open.id, error: "A task that is still going cannot be deleted. Stop it first." }, { id: "task_nope", error: "Task not found" }]);
    expect(hub.store.getTask(open.id)).toBeDefined();
    hub.store.updateTask(open.id, { status: "cancelled" });
    expect((await web.raw("POST", "/api/tasks/delete", { ids: "x" })).status).toBe(400);
    expect((await web.raw("POST", "/api/tasks/delete", { ids: Array.from({ length: 501 }, (_, i) => `t${i}`) })).status).toBe(400);
  });

  it("an agent deletes a task only after the person's yes on a card", async () => {
    const t = make({ title: "Scratch" });
    expect((await call("task_delete", { taskId: t.id }, { background: true })).text).toMatch(/not background work/);
    expect((await call("task_delete", { taskId: "task_nope" })).isError).toBe(true);
    const open = make({ status: "running" });
    expect((await call("task_delete", { taskId: open.id })).text).toMatch(/still going/);
    hub.store.updateTask(open.id, { status: "cancelled" });
    expect((await call("task_delete", {})).isError).toBe(true);

    const declined = call("task_delete", { taskId: t.id });
    const card = await until(() => hub.approvals.list(["pending"]).find((a) => a.tool === "task_delete"), "the delete card");
    expect(card.summary).toBe("Delete the task “Scratch” for good, with its thread");
    hub.approvals.resolve(card.id, "deny", { via: "web" });
    expect((await declined).text).toMatch(/declined: nothing was deleted/);
    expect(hub.store.getTask(t.id)).toBeDefined();

    const yes = call("task_delete", { taskId: t.id });
    const again = await until(() => hub.approvals.list(["pending"]).find((a) => a.tool === "task_delete"), "the second card");
    hub.approvals.resolve(again.id, "approve", { via: "web" });
    expect((await yes).text).toBe(`Task ${t.id} “Scratch” deleted.`);
    expect(hub.store.getTask(t.id)).toBeUndefined();
  });

  it("an agent deletes what finished long ago in one go: one card with the count; what is recent or going stays", async () => {
    for (const x of hub.store.listTasks({ limit: 500 })) if (["done", "failed", "cancelled"].includes(x.status)) await hub.runner.deleteTask(x.id, "user");
    const old = [make({ title: "Old 1" }), make({ title: "Old 2", status: "cancelled" })];
    for (const x of old) age(x.id, 45);
    const recent = make({ title: "Recent" });
    age(recent.id, 5);
    const going = make({ title: "Going", status: "paused" });
    age(going.id, 90);
    // What no list shows is nobody's to delete by hand.
    const errand = make({ title: "Old errand", kind: "errand", createdBy: "agent" });
    age(errand.id, 90);

    expect((await call("task_delete", { finishedDaysAgo: 400 })).text).toBe("No tasks finished over 400 days ago.");
    const run = call("task_delete", { finishedDaysAgo: 30 });
    const card = await until(() => hub.approvals.list(["pending"]).find((a) => a.tool === "task_delete"), "the card");
    expect(card.summary).toBe("Delete 2 tasks that finished over 30 days ago for good, with their threads");
    hub.approvals.resolve(card.id, "approve", { via: "web" });
    expect((await run).text).toBe("Deleted 2 tasks that finished over 30 days ago.");
    expect(old.map((x) => hub.store.getTask(x.id))).toEqual([undefined, undefined]);
    for (const x of [recent, going, errand]) expect(hub.store.getTask(x.id)).toBeDefined();
    hub.store.updateTask(going.id, { status: "cancelled" });
    expect(hub.tools.get("task_delete")!.descriptor.effect).toBe("local-write");
  });

  it("a project task goes with its worktree; its unmerged branch stays; many at once leave a task with a worktree alone", async () => {
    await until(() => hub.brains.has("fake@local"), "the fake brain");
    const root = realpathSync(mkdtempSync(join(tmpdir(), "owl-task-delete-repo-")));
    const site = join(root, "site");
    mkdirSync(site);
    git(site, "init", "-q", "-b", "main");
    git(site, "config", "user.email", "test@example.com");
    git(site, "config", "user.name", "Test");
    writeFileSync(join(site, "README.md"), "hello\n");
    git(site, "add", "-A");
    git(site, "commit", "-q", "-m", "first");
    const project = await hub.projects.create({ name: "Site", machine: "local", path: site });
    const started = hub.runner.createTask({ agentId: "assistant", title: "Where", goal: "WHERE?", background: false, createdBy: "user", projectId: project.id });
    const done = await until(() => {
      const x = hub.store.getTask(started.id)!;
      return ["done", "failed", "cancelled"].includes(x.status) && x;
    }, "the project task to end");
    expect(existsSync(done.worktree!)).toBe(true);
    writeFileSync(join(done.worktree!, "work.txt"), "work\n");
    git(done.worktree!, "add", "-A");
    git(done.worktree!, "-c", "user.email=t@example.com", "-c", "user.name=T", "commit", "-q", "-m", "work");

    const many = await web.req("POST", "/api/tasks/delete", { ids: [done.id] });
    expect(many).toEqual({ deleted: [], kept: [{ id: done.id, error: "It still has a worktree with its work. Delete this task by itself." }] });
    expect(existsSync(done.worktree!)).toBe(true);

    expect(await web.req("DELETE", `/api/tasks/${done.id}`)).toEqual({ ok: true });
    expect(hub.store.getTask(done.id)).toBeUndefined();
    expect(existsSync(done.worktree!)).toBe(false);
    // Work committed on its branch is still in the repository.
    expect(git(site, "branch", "--list", done.branch!)).toContain(done.branch!);
    expect(git(site, "worktree", "list")).not.toContain(done.worktree!);
  });
});
