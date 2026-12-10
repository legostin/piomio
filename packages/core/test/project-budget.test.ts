// A project task's budget (projects/budget.ts + runner.ts), end to end on a real temporary repository with the fake
// brain as every agent (each of its turns costs $0.01 with USAGE_EVERY_TURN): no budget changes nothing; a task under
// its budget runs through; at the cap the task stops before its next node, "continue" takes it to the next cap, its
// stage tasks' turns count, a hub restart keeps the stop, and the person's own words answer it.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Message, Project, Task, WorkflowRun } from "@piomio/shared";
import { freePort } from "@piomio/testkit";
import { Hub, loadConfig } from "../src/index.ts";
import { budgetAnswer } from "../src/projects/budget.ts";

const fixtures = join(import.meta.dirname, "fixtures");
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const git = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
const textOf = (m: Message) => m.parts.flatMap((p) => (p.type === "text" || p.type === "note" ? [p.text] : [])).join("");

async function until<T>(fn: () => T | undefined | false | Promise<T | undefined | false>, what: string, timeoutMs = 30_000): Promise<T> {
  const t0 = Date.now();
  while (Date.now() - t0 < timeoutMs) {
    const v = await fn();
    if (v) return v as T;
    await sleep(50);
  }
  throw new Error(`timed out waiting for ${what}`);
}

function repo(): string {
  const dir = join(realpathSync(mkdtempSync(join(tmpdir(), "owl-budget-repo-"))), "site");
  mkdirSync(dir);
  git(dir, "init", "-q", "-b", "main");
  git(dir, "config", "user.email", "test@example.com");
  git(dir, "config", "user.name", "Test");
  writeFileSync(join(dir, "README.md"), "hello\n");
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "-m", "first");
  return dir;
}

const GOAL = "Rename the button. VERDICTS pass USAGE_EVERY_TURN";

describe("a project task's budget (integration)", () => {
  let hub: Hub;
  let config: ReturnType<typeof loadConfig>;
  let project: Project;

  const task = (id: string) => hub.store.getTask(id)!;
  const children = (id: string) => hub.store.listTasks({ limit: 500 }).filter((t) => t.parentTaskId === id && t.kind === "stage");
  const notes = (t: Task) => hub.store.listMessages(t.conversationId, { limit: 200 }).filter((m) => m.role === "system").map(textOf);
  const start = (title: string, workflow: string, budget?: number) => {
    const flow = hub.runner.flows.runFor(project, workflow) as WorkflowRun;
    return hub.runner.createTask({ agentId: "assistant", title, goal: GOAL, background: true, createdBy: "user", projectId: project.id, flow: { ...flow, ...(budget ? { budget: { usd: budget } } : {}) } });
  };
  const ended = (id: string) => until(() => ["done", "failed", "cancelled"].includes(task(id).status) && task(id), `task ${id} to end`, 60_000);
  const paused = (id: string, extended?: number) => until(() => task(id).flow?.budget?.paused && (task(id).flow!.budget!.extended ?? 0) === (extended ?? 0) && task(id).status === "waiting_input" && task(id), `task ${id} to stop at its budget`);
  const api = async (path: string, body?: unknown) => {
    const base = `http://127.0.0.1:${hub.config.port}`;
    const { token, session } = hub.auth.createSession("main");
    const headers = { cookie: `piomio_session=${token}`, origin: base, "x-csrf": session.csrf, ...(body ? { "content-type": "application/json" } : {}) };
    const r = await fetch(`${base}${path}`, { method: body ? "POST" : "GET", headers, ...(body ? { body: JSON.stringify(body) } : {}) });
    return { status: r.status, body: (await r.json()) as any };
  };

  const boot = async () => {
    hub = new Hub(config);
    await hub.start();
    await until(() => hub.brains.has("fake@local"), "the fake brain");
    hub.runner.flows.configure({ pollMs: 50, noChecksMs: 200 });
  };

  beforeAll(async () => {
    const [port, consolePort, egressPort] = [await freePort(), await freePort(), await freePort()];
    config = loadConfig(
      { PIOMIO_PORT: String(port), PIOMIO_DEVICES: "0", PIOMIO_CONSOLE_PORT: String(consolePort), PIOMIO_EGRESS_PORT: String(egressPort), PIOMIO_LANG: "en", TZ: "UTC" },
      { dataDir: mkdtempSync(join(tmpdir(), "owl-budget-hub-")), builtinPluginsDirs: [join(fixtures, "plugins")], builtinAgentsDir: join(fixtures, "agents") },
    );
    await boot();
    project = await hub.projects.create({ name: "Site", machine: "local", path: repo(), agents: ["assistant"] });
    project = hub.projects.saveWorkflow(project.id, { name: "Three", maxRounds: 2, stages: [{ id: "code", nodes: [{ id: "code", kind: "code" }] }, { id: "r1", nodes: [{ id: "r1", kind: "review" }] }, { id: "r2", nodes: [{ id: "r2", kind: "review" }] }] });
    project = hub.projects.saveWorkflow(project.id, { name: "Two", maxRounds: 2, stages: [{ id: "code", nodes: [{ id: "code", kind: "code" }] }, { id: "r1", nodes: [{ id: "r1", kind: "review" }] }] });
  }, 60_000);

  afterAll(async () => {
    await hub?.stop();
  });

  it("reads a plain yes or no, and takes anything else as more to do", () => {
    expect(budgetAnswer("No")).toBe("stop");
    expect(budgetAnswer("нет, хватит")).toBe("stop");
    expect(budgetAnswer("Stop here.")).toBe("stop");
    expect(budgetAnswer("yes")).toBe("continue");
    expect(budgetAnswer("Продолжай")).toBe("continue");
    expect(budgetAnswer("ok, go on")).toBe("continue");
    expect(budgetAnswer("no, rename the footer too and then stop")).toBe("more");
    expect(budgetAnswer("also rename the footer")).toBe("more");
  });

  it("no budget: the task runs through as ever, and its flow knows of none", async () => {
    const t = start("No budget", "Three");
    const done = await ended(t.id);
    expect(done.status, JSON.stringify({ e: done.error, q: done.question })).toBe("done");
    expect(done.flow?.budget).toBeUndefined();
    expect(hub.runner.budget.state(done)).toBeUndefined();
    // Its own turn and its two reviewers': counted, if anyone asks.
    expect(hub.runner.budget.spent(done)).toBeCloseTo(0.03, 6);
    expect(notes(done).some((n) => /budget/i.test(n))).toBe(false);
    expect(hub.audit.list({ limit: 500 }).some((a) => a.action.startsWith("budget."))).toBe(false);
  }, 60_000);

  it("under the project's budget: it runs through; the budget is the project's, set as a fact", async () => {
    project = hub.projects.update(project.id, { meta: { budget: { taskUsd: 1 } } });
    expect(project.meta?.budget).toEqual({ taskUsd: 1 });
    const t = start("Under budget", "Three");
    const done = await ended(t.id);
    expect(done.status).toBe("done");
    expect(done.flow?.budget?.paused).toBeUndefined();
    expect(hub.runner.budget.state(done)).toMatchObject({ cap: 1, paused: false });
    expect(hub.runner.budget.state(done)!.spent).toBeCloseTo(0.03, 6);
    expect(notes(done).some((n) => /budget/i.test(n))).toBe(false);
  }, 60_000);

  it("at the cap it stops before the next node; continue takes it to the next cap; stage tasks count; a restart keeps the stop", async () => {
    // Its own cap goes before the project's ($1), through the tool an agent starts tasks with.
    const session = hub.store.createSession({ conversationId: hub.store.agentConversation("assistant").id, agentId: "assistant", brainRef: "fake@local", background: false }).row.id;
    const made = await hub.gateway.call(session, "project_task_create", { project: "Site", title: "Capped", goal: GOAL, workflow: "Three", budgetUsd: 0.01 });
    expect(made.isError, JSON.stringify(made.content)).toBeFalsy();
    const t = await until(() => hub.store.projectTasks(project.id).find((x) => x.title === "Capped" && x.kind !== "stage"), "the task");
    expect(t.flow?.budget).toEqual({ usd: 0.01 });

    // The coder's turn took it to the cap: its end is kept, and the review does not start.
    let now = await paused(t.id);
    expect(now.question).toBe("Spent $0.01 of the $0.01 budget. Continue for $0.01 more, or stop here?");
    expect(now.flow!.budget).toMatchObject({ paused: true, spent: 0.01, cap: 0.01, step: 0.01, kept: [{ end: "code", task: t.id }] });
    expect(now.flow!.at).toBe(0);
    await sleep(600);
    expect(children(t.id)).toHaveLength(0);
    expect(task(t.id).status).toBe("waiting_input");
    const shown = await hub.gateway.call(session, "project_task_budget", { task: t.id });
    expect(JSON.stringify(shown.content)).toContain("spent $0.01 of its $0.01 budget; STOPPED");
    expect((await api(`/api/tasks/${t.id}/budget`)).body).toMatchObject({ cap: 0.01, spent: 0.01, paused: true, declined: false });
    // In "Waiting for you": the task, with what "continue" adds.
    expect(hub.attention.list().find((i) => i.taskId === t.id && i.kind === "task")).toMatchObject({ budget: { spent: 0.01, cap: 0.01, step: 0.01 } });
    expect((await api(`/api/tasks/${t.id}/budget`, { action: "more" })).status).toBe(400);

    // Continue: the review runs, its turn is the task's spend too, and its end is kept at the new cap.
    const went = await api(`/api/tasks/${t.id}/budget`, { action: "extend" });
    expect(went.status).toBe(200);
    expect(went.body.flow.budget.extended).toBe(0.01);
    now = await paused(t.id, 0.01);
    expect(now.flow!.budget).toMatchObject({ usd: 0.01, extended: 0.01, paused: true, spent: 0.02, cap: 0.02 });
    const [review] = children(t.id);
    expect(children(t.id)).toHaveLength(1);
    expect(now.flow!.budget!.kept).toMatchObject([{ end: "stage", task: review.id }]);
    expect(task(review.id).status).toBe("waiting_input");
    expect(now.flow!.at).toBe(1);
    expect(now.flow!.jobs.r1.status).toBe("running");
    expect(notes(now).some((n) => n.includes("The budget grew by $0.01: $0.02 now."))).toBe(true);

    // The hub restarts: the task still waits, with what it kept, and nothing starts.
    await hub.stop();
    await boot();
    await sleep(1500);
    now = task(t.id);
    expect(now.status).toBe("waiting_input");
    expect(now.flow!.budget).toMatchObject({ paused: true, cap: 0.02, kept: [{ end: "stage", task: review.id }] });
    expect(now.flow!.at).toBe(1);
    expect(children(t.id)).toHaveLength(1);
    expect(task(review.id).status).toBe("waiting_input");

    // Continue again: the kept review passes its node, the last review runs, and the task ends (an end is never kept).
    await hub.runner.budget.extend(t.id);
    const done = await ended(t.id);
    expect(done.status, JSON.stringify({ e: done.error, q: done.question, f: done.flow?.jobs })).toBe("done");
    expect(done.flow!.budget).toMatchObject({ usd: 0.01, extended: 0.02 });
    expect(done.flow!.budget!.paused).toBeUndefined();
    expect(done.flow!.budget!.kept).toBeUndefined();
    expect(children(t.id)).toHaveLength(2);
    expect(hub.runner.budget.spent(done)).toBeCloseTo(0.03, 6);
    const log = hub.audit.list({ limit: 500 }).filter((a) => a.target === t.id && a.action.startsWith("budget.")).map((a) => a.action);
    expect(log.filter((a) => a === "budget.pause")).toHaveLength(2);
    expect(log.filter((a) => a === "budget.extend")).toHaveLength(2);
  }, 120_000);

  it("at 80% the task's chat gets a line, once, and nothing stops", async () => {
    const t = start("Near", "Two", 0.0125);
    const done = await ended(t.id);
    expect(done.status).toBe("done");
    expect(notes(done).filter((n) => n.includes("80% of the budget is spent: $0.01 of $0.01")), JSON.stringify({ n: notes(done).map((x) => x.slice(0, 80)), b: done.flow?.budget, s: hub.runner.budget.spent(done) })).toHaveLength(1);
    expect(hub.audit.list({ limit: 500 }).some((a) => a.target === t.id && a.action === "budget.pause")).toBe(false);
  }, 60_000);

  it("the person's words answer it: no keeps it stopped, yes takes it on; a cancelled task waits on nothing", async () => {
    project = hub.projects.update(project.id, { meta: { budget: { taskUsd: 0.01 } } });
    const t = start("Asked", "Three");
    let now = await paused(t.id);
    await hub.runner.userMessage(t.conversationId, "no");
    now = await until(() => task(t.id).flow?.budget?.declined && task(t.id), "the stop to be kept");
    expect(now.status).toBe("waiting_input");
    expect(now.question).toContain("Stopped at $0.01 of the $0.01 budget");
    expect(now.flow!.budget!.paused).toBe(true);
    await sleep(400);
    expect(children(t.id)).toHaveLength(0);

    await hub.runner.userMessage(t.conversationId, "ok, continue");
    now = await paused(t.id, 0.01);
    expect(now.flow!.budget!.declined).toBeUndefined();
    const [review] = children(t.id);
    expect(task(review.id).status).toBe("waiting_input");
    // Stop, through the route the buttons use.
    const stopped = await api(`/api/tasks/${t.id}/budget`, { action: "stop" });
    expect(stopped.status).toBe(200);
    expect(stopped.body.flow.budget.declined).toBe(true);

    await hub.runner.cancelTask(t.id);
    now = await until(() => task(t.id).status === "cancelled" && !task(t.id).flow?.budget?.paused && task(t.id), "the wait to go");
    expect(now.flow!.budget!.kept).toBeUndefined();
    expect(await until(() => task(review.id).status === "cancelled", "the kept review to go")).toBe(true);
    // A task that does not wait on its budget takes no stop.
    expect((await api(`/api/tasks/${t.id}/budget`, { action: "stop" })).status).toBe(409);
  }, 60_000);

  it("project_update: a budget set or lowered goes in at once and stays when the facts come without it; a higher one asks", async () => {
    const session = hub.store.createSession({ conversationId: hub.store.agentConversation("assistant").id, agentId: "assistant", brainRef: "fake@local", background: false }).row.id;
    hub.settings.update({ approvalMode: "ask" });
    project = hub.projects.update(project.id, { meta: {} });
    expect(project.meta?.budget).toBeUndefined();
    await hub.gateway.call(session, "project_update", { project: "Site", meta: { budget: { taskUsd: 4 } } });
    expect(hub.projects.get(project.id)!.meta?.budget).toEqual({ taskUsd: 4 });
    await hub.gateway.call(session, "project_update", { project: "Site", meta: { version: "1.2" } });
    expect(hub.projects.get(project.id)!.meta).toMatchObject({ version: "1.2", budget: { taskUsd: 4 } });
    const info = await hub.gateway.call(session, "project_info", { project: "Site" });
    expect(JSON.stringify(info.content)).toContain("Budget: each task may spend $4");
    // An agent raising the person's limit: a card, and nothing changes before their yes.
    const raise = hub.gateway.call(session, "project_update", { project: "Site", meta: { version: "1.2", budget: { taskUsd: 40 } } });
    const card = await until(() => hub.approvals.list(["pending"]).find((a) => a.tool === "project_update"), "the card");
    expect(card.summary).toContain("spend up to $40 (now $4)");
    expect(hub.projects.get(project.id)!.meta?.budget).toEqual({ taskUsd: 4 });
    hub.approvals.resolve(card.id, "approve", { via: "web" });
    await raise;
    expect(hub.projects.get(project.id)!.meta?.budget).toEqual({ taskUsd: 40 });
  }, 60_000);
});
