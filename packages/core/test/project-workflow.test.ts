// Project workflows end to end (projects/workflow.ts + runner.ts): a task goes code → run → review → ship on a real
// temporary repository with a bare `origin`, the fake brain as every agent and the fake `gh` on PATH. The review sends
// it back once, CI fails once, and in the end the PR is merged, the task is done and its worktree is gone.
// Then nodes on another computer ("box": a paired computer whose repo.* the node's own NodeRepo answers, its brain the
// fake plugin's): the code goes there through the remote and comes back, and a branch that went apart stops the flow.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { execFile, execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Message, Project, RpcPeer, Task, Workflow, WorkflowRun } from "@piomio/shared";
import type { SandboxRunSpec } from "@piomio/shared/sandbox-run";
import { defaultPolicy, NodeRepo } from "@piomio/node";
import { fakeGh, freePort, type FakeGh } from "@piomio/testkit";
import { Hub, loadConfig } from "../src/index.ts";

const fixtures = join(import.meta.dirname, "fixtures");
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const git = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
const textOf = (m: Message) => m.parts.flatMap((p) => (p.type === "text" ? [p.text] : [])).join("");

async function until<T>(fn: () => T | undefined | false | Promise<T | undefined | false>, what: string, timeoutMs = 30_000): Promise<T> {
  const t0 = Date.now();
  while (Date.now() - t0 < timeoutMs) {
    const v = await fn();
    if (v) return v as T;
    await sleep(100);
  }
  throw new Error(`timed out waiting for ${what}`);
}

function repo(): { dir: string; origin: string } {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "owl-flow-e2e-")));
  const dir = join(root, "site");
  mkdirSync(dir);
  git(dir, "init", "-q", "-b", "main");
  git(dir, "config", "user.email", "test@example.com");
  git(dir, "config", "user.name", "Test");
  writeFileSync(join(dir, "README.md"), "hello\n");
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "-m", "first");
  const origin = join(root, "origin.git");
  git(root, "clone", "-q", "--bare", dir, origin);
  git(dir, "remote", "add", "origin", origin);
  git(dir, "fetch", "-q", "origin");
  git(dir, "remote", "set-head", "origin", "main");
  return { dir, origin };
}

const PIPELINE: Workflow = {
  id: "",
  name: "Code, test, review, ship",
  maxRounds: 3,
  stages: [
    { id: "code", nodes: [{ id: "code", kind: "code" }] },
    { id: "checks", nodes: [{ id: "make", kind: "run", commands: ["build"] }] },
    { id: "review", nodes: [{ id: "review", kind: "review" }] },
    { id: "ship", nodes: [{ id: "ship", kind: "ship", ship: { pr: true, waitCi: true, merge: true, method: "squash" } }] },
  ],
};

/**
 * A task's end. Work that changed code and was not merged waits for the person's check at the end (an end review):
 * these tests are not about it, so it is accepted here.
 */
async function endOf(hub: Hub, id: string, timeoutMs = 60_000): Promise<Task> {
  const t = await until(() => ["done", "failed", "cancelled", "waiting_input"].includes(hub.store.getTask(id)!.status) && hub.store.getTask(id)!, "the task to end", timeoutMs);
  const rid = t.status === "waiting_input" ? t.flow?.endReview?.reviewId : undefined;
  if (!rid) return t;
  await hub.runner.flows.answerReview(rid, "accept", { by: "user" });
  return hub.store.getTask(id)!;
}

describe("a project task through its workflow (integration)", () => {
  let hub: Hub;
  let site: { dir: string; origin: string };
  let project: Project;
  let gh: FakeGh;
  let restore: () => void;

  const task = (id: string) => hub.store.getTask(id)!;

  beforeAll(async () => {
    gh = fakeGh({ checks: [[{ name: "test", bucket: "fail", link: "https://github.com/me/site/actions/runs/777/job/1" }], [{ name: "test", bucket: "pass" }]], failLog: "FAIL header.test.ts" });
    restore = gh.install();
    const [port, consolePort, egressPort] = [await freePort(), await freePort(), await freePort()];
    const config = loadConfig(
      { PIOMIO_PORT: String(port), PIOMIO_DEVICES: "0", PIOMIO_CONSOLE_PORT: String(consolePort), PIOMIO_EGRESS_PORT: String(egressPort), TZ: "UTC" },
      { dataDir: mkdtempSync(join(tmpdir(), "owl-flow-hub-")), builtinPluginsDirs: [join(fixtures, "plugins")], builtinAgentsDir: join(fixtures, "agents") },
    );
    hub = new Hub(config);
    await hub.start();
    await until(() => hub.brains.has("fake@local"), "the fake brain");
    hub.runner.flows.configure({ pollMs: 50, noChecksMs: 200 });
    // The sandbox runs the command for real in the worktree (no isolation in the test).
    hub.projects.useSandbox(
      (spec) =>
        new Promise((resolve) =>
          execFile("sh", ["-c", spec.command], { cwd: spec.cwd, encoding: "utf8" }, (e, out, err) =>
            resolve({ code: e ? (typeof (e as { code?: unknown }).code === "number" ? ((e as { code: number }).code) : 1) : 0, output: `${out}${err}`, timedOut: false, violations: [] }),
          ),
        ),
    );
    site = repo();
    project = await hub.projects.create({ name: "Site", machine: "local", path: site.dir, agents: ["assistant"] });
    project = hub.projects.update(project.id, { run: { build: "echo built > out.txt" } });
    expect(project.remote).toBe(true);
    project = hub.projects.saveWorkflow(project.id, PIPELINE);
  }, 60_000);

  afterAll(async () => {
    await hub?.stop();
    restore?.();
  });

  it("code → run → review (changes, then pass) → ship (CI red once, then green) → merged, done, worktree gone", async () => {
    const main = hub.store.agentConversation("assistant");
    await hub.runner.userMessage(main.id, 'CALL project_task_create {"project":"Site","title":"Rename the button","goal":"Rename the header button. VERDICTS changes,pass USAGE_EVERY_TURN"}');
    const t = await until(() => hub.store.projectTasks(project.id).find((x) => x.title === "Rename the button" && x.kind !== "stage"), "the project task");
    expect(t.flow?.name).toBe("Code, test, review, ship");
    const worktree = await until(() => task(t.id).worktree, "its worktree");

    const done = await until(() => ["done", "failed", "cancelled"].includes(task(t.id).status) && task(t.id), "the task to end", 60_000);
    expect(done.status, JSON.stringify(done.flow, null, 1)).toBe("done");
    const f = done.flow!;
    // Back twice: once by the review's changes, once by red CI.
    expect(f.round).toBe(2);
    expect(f.at).toBe(f.stages.length);
    expect(f.jobs.review).toMatchObject({ status: "passed", verdict: "pass" });
    expect(f.jobs.make.status).toBe("passed");
    expect(f.jobs.ship.status).toBe("passed");
    expect(f.jobs.ship.steps?.map((s) => [s.id, s.status])).toEqual([
      ["commit", "passed"],
      ["push", "passed"],
      ["pr", "passed"],
      ["ci", "passed"],
      ["merge", "passed"],
    ]);
    expect(f.pr).toEqual({ number: 41, url: "https://github.com/me/site/pull/41" });
    // What each agent node spent, from the spend rows: the coder's first turn (the goal), the three reviews.
    expect(f.jobs.code.cost).toEqual({ usd: 0.01, tokens: 110 });
    expect(f.jobs.review.cost).toEqual({ usd: 0.03, tokens: 330 });
    expect(f.jobs.make.cost).toBeUndefined();

    // One PR, reused on the second pass, merged with squash at the head that passed.
    const s = gh.state();
    expect(s.prs).toHaveLength(1);
    expect(s.prs![0]).toMatchObject({ state: "MERGED", mergedWith: "--squash" });
    expect(s.calls!.filter((c) => c[0] === "pr" && c[1] === "create")).toHaveLength(1);

    // The coder heard why the work came back: the review's notes, then the CI failure with its log.
    const said = hub.store.listMessages(done.conversationId, { limit: 200 }).map(textOf).join("\n");
    expect(said).toContain("Rename the button to Save");
    expect(said).toContain("FAIL header.test.ts");
    // The person sees each way back in the chat as a note: which stage sent it back, the round, why.
    const notes = hub.store.listMessages(done.conversationId, { limit: 200 }).flatMap((m) => m.parts.flatMap((p) => (p.type === "note" ? [p.text] : [])));
    expect(notes).toHaveLength(2);
    expect(notes[0]).toMatch(/review.*1.*3.*Rename the button to Save/i);
    expect(notes[1]).toMatch(/ship.*2.*3.*test/i);
    // What the coder reads says the review's notes once, not twice.
    expect(said.split("Rename the button to Save").length - 1).toBeLessThanOrEqual(2);

    // The review ran as child tasks (stage), out of the project's list, each with its verdict.
    const stages = hub.store.projectTasks(project.id).filter((x) => x.kind === "stage" && x.parentTaskId === t.id);
    expect(stages.length).toBe(3);
    expect(stages.every((x) => x.status === "done")).toBe(true);

    // What Piomio made for the task is gone: its worktree and its branch, here and on origin.
    expect(done.worktree).toBeUndefined();
    expect(existsSync(worktree)).toBe(false);
    expect(git(site.dir, "branch", "--list", done.branch!)).toBe("");
    expect(git(site.origin, "branch", "--list", done.branch!)).toBe("");
  }, 90_000);

  it("an agent moves a task past the person's say (approve, skip, finish) only on the person's own words; tainted work asks before it ships", async () => {
    project = hub.projects.saveWorkflow(project.id, { name: "Gate then commit", maxRounds: 2, stages: [{ id: "code", nodes: [{ id: "code", kind: "code" }] }, { id: "you", nodes: [{ id: "you", kind: "gate" }] }, { id: "ship", nodes: [{ id: "ship", kind: "ship", ship: { pr: false, waitCi: false, merge: false } }] }] });
    const main = hub.store.agentConversation("assistant");
    await hub.runner.userMessage(main.id, 'CALL project_task_create {"project":"Site","title":"Gated","workflow":"Gate then commit","goal":"Touch the readme."}');
    const t = await until(() => hub.store.projectTasks(project.id).find((x) => x.title === "Gated"), "the gated task");
    await until(() => task(t.id).flow?.jobs.you?.status === "waiting" && task(t.id), "the gate");
    const session = hub.store.createSession({ conversationId: main.id, agentId: "assistant", brainRef: "fake@local", background: false }).row.id;
    const call = (input: unknown) => hub.gateway.call(session, "project_task_flow", input);
    for (const action of ["approve", "skip", "finish"]) {
      const r = await call({ task: t.id, action });
      expect(r.isError, action).toBe(true);
      expect(task(t.id).flow?.jobs.you?.status).toBe("waiting");
    }
    // The work read a web page meanwhile (its session, not the task, carries that).
    const own = hub.store.activeSession(t.conversationId, t.agentId)!;
    hub.store.updateSession(own.id, { tainted: true });
    hub.store.addMessage({ conversationId: main.id, role: "user", parts: [{ type: "text", text: "Looks good, approve the gated task" }], status: "complete" });
    const ok = await call({ task: t.id, action: "approve", asked: "approve the gated task" });
    expect(ok.isError, JSON.stringify(ok)).toBeFalsy();
    const waiting = await until(() => task(t.id).flow?.jobs.ship?.status === "waiting" && task(t.id), "the ship card");
    expect(waiting.flow!.jobs.ship.approvalId).toBeTruthy();
    // The card is the person's: the agent's approve does not answer it.
    expect((await call({ task: t.id, action: "approve", asked: "approve the gated task" })).isError).toBe(true);
    expect(hub.approvals.get(waiting.flow!.jobs.ship.approvalId!)?.status).toBe("pending");
    await hub.runner.flows.act(t.id, "finish");
  }, 60_000);

  it("a declined ship card stops the task (no rework); after a late yes the no-checks wait counts from the push, not the node", async () => {
    project = hub.projects.saveWorkflow(project.id, { name: "Ship with CI", maxRounds: 2, stages: [{ id: "code", nodes: [{ id: "code", kind: "code" }] }, { id: "ship", nodes: [{ id: "ship", kind: "ship", ship: { pr: true, waitCi: true, merge: true } }] }] });
    const t = hub.runner.createTask({ agentId: "assistant", title: "Late yes", goal: "Touch it.", background: true, createdBy: "user", tainted: true, projectId: project.id, flow: hub.runner.flows.runFor(project, "Ship with CI") as any });
    const card1 = await until(() => task(t.id).flow?.jobs.ship?.status === "waiting" && task(t.id).flow!.jobs.ship.approvalId, "the first card");
    hub.approvals.resolve(card1, "deny", { via: "web" });
    const stopped = await until(() => task(t.id).flow?.jobs.ship?.status === "failed" && task(t.id), "the decline");
    await sleep(300);
    expect(task(t.id).flow!.round).toBe(0);
    expect(task(t.id).flow!.stopped).toBeTruthy();
    expect(task(t.id).status).toBe("waiting_input");
    expect(stopped.flow!.jobs.code.attempts).toBe(1);

    await hub.runner.flows.act(t.id, "retry");
    const card2 = await until(() => task(t.id).flow?.jobs.ship?.status === "waiting" && task(t.id).flow!.jobs.ship.approvalId !== card1 && task(t.id).flow!.jobs.ship.approvalId, "the second card");
    // A no-checks wait long enough for a slow machine's polls, and a yes that comes later than it.
    hub.runner.flows.configure({ noChecksMs: 2000 });
    await sleep(2500);
    gh.set({ checks: [[], [], [{ name: "test", bucket: "fail" }]], checksAt: 0 });
    hub.approvals.resolve(card2, "approve", { via: "web" });
    // CI showed up late and failed: back to the coder (a round), the request never merged.
    await until(() => task(t.id).flow!.round === 1 && task(t.id), "the way back after red CI").catch((e) => { throw new Error(`${e.message} ${JSON.stringify({ f: task(t.id).flow!.jobs.ship, st: task(t.id).status, prs: gh.state().prs!.map((x) => [x.number, x.head, x.state]) })}`.slice(0, 3000)); });
    const mine = gh.state().prs!.find((x) => x.head === task(t.id).branch)!;
    expect(mine.state).toBe("OPEN");
    expect(gh.state().calls!.some((c) => c[0] === "pr" && c[1] === "merge" && c[2] === String(mine.number))).toBe(false);
    hub.runner.flows.configure({ noChecksMs: 200 });
    await hub.runner.flows.act(t.id, "finish");
  }, 60_000);

  it("rework while the coder's turn runs: the old turn's end does not pass the new attempt", async () => {
    project = hub.projects.saveWorkflow(project.id, { name: "Code then look", maxRounds: 3, stages: [{ id: "code", nodes: [{ id: "code", kind: "code" }] }, { id: "you", nodes: [{ id: "you", kind: "gate" }] }] });
    const t = hub.runner.createTask({ agentId: "assistant", title: "Slow coder", goal: "Take your time. LINGER", background: true, createdBy: "user", projectId: project.id, flow: hub.runner.flows.runFor(project, "Code then look") as any });
    await until(() => task(t.id).flow?.jobs.code?.status === "running" && task(t.id), "the first turn").catch((e) => { throw new Error(`${e.message}: ${JSON.stringify({ s: task(t.id).status, e: task(t.id).error, f: task(t.id).flow?.jobs })}`); });
    await expect(hub.runner.flows.act(t.id, "skip", { node: "code" })).rejects.toThrow(/still at work/);
    await hub.runner.flows.act(t.id, "rework", { note: "Use the other approach" });
    expect(task(t.id).flow!.jobs.code.attempts).toBe(2);
    // The first turn ends: the second (the rework) still has to run before the gate.
    const seen: string[] = [];
    const gate = await until(() => {
      const f = task(t.id).flow!;
      seen.push(`${f.jobs.code.status}/${f.jobs.you?.status}`);
      return f.jobs.you?.status === "waiting" && task(t.id);
    }, "the gate", 30_000);
    // The coder's answers before the gate asked it for the review (that turn comes after the gate opened).
    const all = hub.store.listMessages(gate.conversationId, { limit: 100 });
    const asked = all.findIndex((m) => m.role === "system" && m.parts.some((p) => p.type === "text" && p.text.startsWith("[Review]")));
    const said = (asked < 0 ? all : all.slice(0, asked)).filter((m) => m.role === "assistant");
    expect(said.length).toBeGreaterThanOrEqual(2);
    // The gate opened only after the rework's own turn: its answer is the last one.
    expect(Date.parse(said.at(-1)!.createdAt), JSON.stringify({ said: said.map((m) => [m.createdAt, m.parts]), code: gate.flow!.jobs.code, seen: [...new Set(seen)] })).toBeLessThanOrEqual(Date.parse(gate.flow!.jobs.code.endedAt!));
    await hub.runner.flows.act(t.id, "finish");
  }, 60_000);

  it("parallel reviews that each ask for changes: the coder hears all of them, and each re-review checks its own notes", async () => {
    project = hub.projects.saveWorkflow(project.id, {
      name: "Three looks",
      maxRounds: 3,
      stages: [
        { id: "code", nodes: [{ id: "code", kind: "code" }] },
        {
          id: "looks",
          nodes: [
            { id: "facts", kind: "review", prompt: "VERDICTS changes,pass NOTE alpha" },
            { id: "clarity", kind: "review", prompt: "VERDICTS changes,pass NOTE beta" },
            { id: "style", kind: "review", prompt: "VERDICTS pass NOTE gamma" },
          ],
        },
      ],
    });
    const main = hub.store.agentConversation("assistant");
    await hub.runner.userMessage(main.id, 'CALL project_task_create {"project":"Site","title":"Three looks","workflow":"Three looks","goal":"Write the intro."}');
    const t = await until(() => hub.store.projectTasks(project.id).find((x) => x.title === "Three looks" && x.kind !== "stage"), "the project task");
    const done = await endOf(hub, t.id);
    expect(done.status, JSON.stringify(done.flow, null, 1)).toBe("done");
    // One round back for both reviews' changes, not one per review.
    expect(done.flow!.round).toBe(1);

    // The coder heard both reviews' notes in one turn; the person saw one note naming both.
    const msgs = hub.store.listMessages(done.conversationId, { limit: 200 });
    const turn = msgs.map(textOf).find((x) => x.includes("Fix alpha"));
    expect(turn).toContain("Fix beta");
    expect(turn).toContain("Fix all 2 of these");
    const notes = msgs.flatMap((m) => m.parts.flatMap((p) => (p.type === "note" ? [p.text] : [])));
    expect(notes).toHaveLength(1);
    expect(notes[0]).toMatch(/round 1 of 3.*Fix alpha.*Fix beta/);

    // The second pass: each reviewer hears its own verdict and why the work went back (all of it).
    const children = hub.store.projectTasks(project.id).filter((x) => x.kind === "stage" && x.parentTaskId === t.id);
    const of = (note: string) => children.filter((c) => c.goal.includes(`What to look at: VERDICTS`) && c.goal.includes(`NOTE ${note}`)).sort((a, b) => a.createdAt.localeCompare(b.createdAt));
    for (const note of ["alpha", "beta", "gamma"]) expect(of(note)).toHaveLength(2);
    const [first, second] = of("alpha");
    expect(first.goal).not.toContain("previous pass");
    expect(second.goal).toContain("Your own verdict on the previous pass (round 0): changes");
    expect(second.goal).toContain("re-review");
    expect(second.goal).toMatch(/Why the work went back[\s\S]*Fix alpha[\s\S]*Fix beta/);
    expect(of("gamma")[1].goal).toContain("You passed it then");
    expect(done.flow!.lastRework?.round).toBe(1);
  });

  it("a workflow that only reads: no branch, no worktree; its node reads the project folder, read-only", async () => {
    project = hub.projects.saveWorkflow(project.id, { name: "Look", maxRounds: 3, stages: [{ id: "look", nodes: [{ id: "look", kind: "agent", workspace: "read", prompt: "READS?" }] }] });
    const before = git(site.dir, "worktree", "list").split("\n").length;
    const branches = git(site.dir, "branch", "--list", "piomio/*");
    const t = hub.runner.createTask({ agentId: "assistant", title: "Just look", goal: "Look around", background: true, createdBy: "user", projectId: project.id, flow: hub.runner.flows.runFor(project, "Look") as any });
    const done = await endOf(hub, t.id);
    expect(done.status, JSON.stringify({ e: done.error, f: done.flow?.jobs })).toBe("done");
    expect(done.worktree).toBeUndefined();
    expect(done.branch).toBeUndefined();
    expect(git(site.dir, "worktree", "list").split("\n").length).toBe(before);
    expect(git(site.dir, "branch", "--list", "piomio/*")).toBe(branches);
    const child = hub.store.getTask(done.flow!.jobs.look.taskId!)!;
    expect(child.worktree).toBeUndefined();
    const said = hub.store.listMessages(child.conversationId, { limit: 50 }).filter((m) => m.role === "assistant").map(textOf).join("\n");
    expect(said).toContain("told read-only: true");
    const reads = JSON.parse(/reads (\[.*?\]) \|/.exec(said)![1]) as string[];
    const writes = JSON.parse(/writes (\[.*?\]) \|/.exec(said)![1]) as string[];
    // The brain's sandbox (macOS): the project's folder is in what it reads, not in what it writes.
    if (hub.config.sandboxBrains) expect(reads).toContain(site.dir);
    expect(writes).not.toContain(site.dir);
  }, 60_000);

  it("a reading stage cannot commit: it has no worktree", async () => {
    project = hub.projects.saveWorkflow(project.id, { name: "Look and commit", maxRounds: 3, stages: [{ id: "look", nodes: [{ id: "look", kind: "agent", workspace: "read", prompt: 'CALL project_commit {"message":"x"}' }] }] });
    const t = hub.runner.createTask({ agentId: "assistant", title: "Look, commit", goal: "Look", background: true, createdBy: "user", projectId: project.id, flow: hub.runner.flows.runFor(project, "Look and commit") as any });
    const done = await endOf(hub, t.id);
    const child = hub.store.getTask(done.flow!.jobs.look.taskId!)!;
    const said = hub.store.listMessages(child.conversationId, { limit: 50 }).filter((m) => m.role === "assistant").map(textOf).join("\n");
    expect(said).toContain("This stage only reads");
  }, 60_000);

  it("Quick still makes the worktree before the first turn", async () => {
    const t = hub.runner.createTask({ agentId: "assistant", title: "Quick one", goal: "hello", background: true, createdBy: "user", projectId: project.id, flow: hub.runner.flows.runFor(project, "Quick") as any });
    const first = await until(() => task(t.id).worktree && task(t.id), "the worktree", 30_000);
    expect(first.branch).toBeTruthy();
    await until(() => ["done", "failed", "cancelled", "waiting_input"].includes(task(t.id).status), "the task to end", 60_000);
  }, 60_000);

  it("the worktree comes with the first stage that writes", async () => {
    project = hub.projects.saveWorkflow(project.id, { name: "Look then code", maxRounds: 3, stages: [{ id: "look", nodes: [{ id: "look", kind: "agent", workspace: "read", prompt: "LINGER" }] }, { id: "code", nodes: [{ id: "code", kind: "code" }] }] });
    const t = hub.runner.createTask({ agentId: "assistant", title: "Look then code", goal: "Fix it LINGER", background: true, createdBy: "user", projectId: project.id, flow: hub.runner.flows.runFor(project, "Look then code") as any });
    const looking = await until(() => task(t.id).flow?.jobs.look?.status === "running" && task(t.id), "the look stage");
    expect(looking.worktree).toBeUndefined();
    const coding = await until(() => ["running", "passed"].includes(task(t.id).flow?.jobs.code?.status ?? "") && task(t.id).worktree && task(t.id), "the code stage with a worktree");
    expect(existsSync(coding.worktree!)).toBe(true);
    expect(coding.branch).toBeTruthy();
    expect(coding.flow?.preparing).toBeFalsy();
    const done = await endOf(hub, t.id);
    expect(done.status, JSON.stringify({ e: done.error, q: done.question, f: done.flow?.jobs })).toBe("done");
  }, 60_000);

  it("a review after stages that only read: nothing changed, it passes without a worktree", async () => {
    project = hub.projects.saveWorkflow(project.id, { name: "Look then review", maxRounds: 3, stages: [{ id: "look", nodes: [{ id: "look", kind: "agent", workspace: "read" }] }, { id: "check", nodes: [{ id: "check", kind: "review" }] }] });
    const t = hub.runner.createTask({ agentId: "assistant", title: "Look, review", goal: "Look", background: true, createdBy: "user", projectId: project.id, flow: hub.runner.flows.runFor(project, "Look then review") as any });
    const done = await endOf(hub, t.id);
    expect(done.status, JSON.stringify({ e: done.error, q: done.question, f: done.flow?.jobs })).toBe("done");
    expect(done.flow?.jobs.check).toMatchObject({ status: "passed", summary: "Nothing changed to review" });
    expect(done.flow?.jobs.check?.taskId).toBeUndefined();
    expect(done.worktree).toBeUndefined();
  }, 60_000);

  it("a worktree that cannot be made turns the writing stage red and stops the task", async () => {
    const other = repo();
    let p2 = await hub.projects.create({ name: "Gone", machine: "local", path: other.dir, agents: ["assistant"] });
    p2 = hub.projects.saveWorkflow(p2.id, { name: "Look then code", maxRounds: 3, stages: [{ id: "look", nodes: [{ id: "look", kind: "agent", workspace: "read", prompt: "LINGER" }] }, { id: "code", nodes: [{ id: "code", kind: "code" }] }] });
    const t = hub.runner.createTask({ agentId: "assistant", title: "Doomed", goal: "Fix it", background: true, createdBy: "user", projectId: p2.id, flow: hub.runner.flows.runFor(p2, "Look then code") as any });
    await until(() => task(t.id).flow?.jobs.look?.status === "running", "the look stage");
    renameSync(other.dir, `${other.dir}-moved`);
    const stopped = await until(() => task(t.id).flow?.stopped && task(t.id), "the task to stop", 60_000);
    expect(stopped.flow?.jobs.code?.status).toBe("failed");
    expect(stopped.flow?.jobs.code?.summary).toBeTruthy();
    expect(stopped.flow?.preparing).toBeFalsy();
    expect(stopped.status).toBe("waiting_input");
    expect(stopped.worktree).toBeUndefined();
    await hub.runner.cancelTask(t.id);
  }, 60_000);

  it("a restart while the worktree was being made: the hub makes it and the stage goes on", async () => {
    project = hub.projects.saveWorkflow(project.id, { name: "Look then code", maxRounds: 3, stages: [{ id: "look", nodes: [{ id: "look", kind: "agent", workspace: "read" }] }, { id: "code", nodes: [{ id: "code", kind: "code" }] }] });
    const run = hub.runner.flows.runFor(project, "Look then code") as WorkflowRun;
    const at = new Date().toISOString();
    const flow: WorkflowRun = { ...run, at: 1, preparing: true, jobs: { look: { status: "passed", attempts: 1, startedAt: at, endedAt: at, summary: "looked" }, code: { status: "running", attempts: 1, startedAt: at, summary: "Preparing the task's worktree" } } };
    const t = hub.store.createTask({ agentId: "assistant", title: "Restarted", goal: "Fix it", background: true, createdBy: "user", projectId: project.id, flow, status: "running" });
    expect(hub.runner.flows.owns(task(t.id))).toBe(true);
    hub.runner.flows.resume();
    const going = await until(() => task(t.id).worktree && !task(t.id).flow?.preparing && task(t.id), "the worktree");
    expect(existsSync(going.worktree!)).toBe(true);
    const done = await endOf(hub, t.id);
    expect(done.status, JSON.stringify({ e: done.error, q: done.question, f: done.flow?.jobs })).toBe("done");
  }, 60_000);

  it("a reading task ends cleanly without a worktree: cancelled, or finished by the person", async () => {
    project = hub.projects.saveWorkflow(project.id, { name: "Long look", maxRounds: 3, stages: [{ id: "look", nodes: [{ id: "look", kind: "agent", workspace: "read", prompt: "LINGER" }] }] });
    const a = hub.runner.createTask({ agentId: "assistant", title: "Look A", goal: "Look", background: true, createdBy: "user", projectId: project.id, flow: hub.runner.flows.runFor(project, "Long look") as any });
    await until(() => task(a.id).flow?.jobs.look?.status === "running", "A's look stage");
    await hub.runner.cancelTask(a.id);
    expect(task(a.id)).toMatchObject({ status: "cancelled" });
    expect(task(a.id).error).toBeUndefined();
    const b = hub.runner.createTask({ agentId: "assistant", title: "Look B", goal: "Look", background: true, createdBy: "user", projectId: project.id, flow: hub.runner.flows.runFor(project, "Long look") as any });
    await until(() => task(b.id).flow?.jobs.look?.status === "running", "B's look stage");
    await hub.runner.flows.act(b.id, "finish");
    const done = await until(() => task(b.id).status === "done" && task(b.id), "B to be done");
    expect(done.worktree).toBeUndefined();
  }, 60_000);

  it("a word from the person while the worktree is made: it does not pass the code node, and the coder works in the worktree, told of the setup", async () => {
    const other = repo();
    let p = await hub.projects.create({ name: "Words", machine: "local", path: other.dir, agents: ["assistant"] });
    p = hub.projects.update(p.id, { setup: ["sleep 2 && echo setup-ran-here"] });
    p = hub.projects.approveSetup(p.id);
    p = hub.projects.saveWorkflow(p.id, { name: "Look then code", maxRounds: 3, stages: [{ id: "look", nodes: [{ id: "look", kind: "agent", workspace: "read" }] }, { id: "code", nodes: [{ id: "code", kind: "code" }] }] });
    const t = hub.runner.createTask({ agentId: "assistant", title: "Words meanwhile", goal: "Fix it READS?", background: true, createdBy: "user", projectId: p.id, flow: hub.runner.flows.runFor(p, "Look then code") as any });
    await until(() => task(t.id).flow?.preparing, "the worktree being made");
    await hub.runner.userMessage(t.conversationId, "How is it going? READS?");
    const done = await endOf(hub, t.id);
    expect(done.status, JSON.stringify({ e: done.error, q: done.question, f: done.flow?.jobs })).toBe("done");
    const said = hub.store.listMessages(t.conversationId, { limit: 200 });
    const answers = said.filter((m) => m.role === "assistant").map(textOf);
    expect(answers.some((a) => a.includes(`works in ${done.worktree} |`) && a.includes("told read-only: false")), JSON.stringify(answers)).toBe(true);
    expect(said.some((m) => m.role === "system" && textOf(m).includes("setup-ran-here") && textOf(m).includes("stage 2 of 2")), JSON.stringify(said.filter((m) => m.role === "system").map((m) => textOf(m).slice(0, 300)))).toBe(true);
  }, 60_000);

  it("a word still being answered when the worktree is ready: its end does not pass the code node", async () => {
    const other = repo();
    let p = await hub.projects.create({ name: "Long word", machine: "local", path: other.dir, agents: ["assistant"] });
    p = hub.projects.update(p.id, { setup: ["sleep 1"] });
    p = hub.projects.approveSetup(p.id);
    p = hub.projects.saveWorkflow(p.id, { name: "Look then code", maxRounds: 3, stages: [{ id: "look", nodes: [{ id: "look", kind: "agent", workspace: "read" }] }, { id: "code", nodes: [{ id: "code", kind: "code" }] }] });
    const t = hub.runner.createTask({ agentId: "assistant", title: "Long word meanwhile", goal: "Fix it READS?", background: true, createdBy: "user", projectId: p.id, flow: hub.runner.flows.runFor(p, "Look then code") as any });
    await until(() => task(t.id).flow?.preparing, "the worktree being made");
    await hub.runner.userMessage(t.conversationId, "Tell me something long SLOW");
    const done = await endOf(hub, t.id);
    expect(done.status, JSON.stringify({ e: done.error, q: done.question, f: done.flow?.jobs })).toBe("done");
    expect(done.flow?.jobs.code?.summary ?? "").toContain(`works in ${done.worktree} |`);
  }, 60_000);

  it("a restart after the worktree was kept but before the task's reading sessions ended: the coder does not resume one", async () => {
    project = hub.projects.saveWorkflow(project.id, { name: "Look then code", maxRounds: 3, stages: [{ id: "look", nodes: [{ id: "look", kind: "agent", workspace: "read" }] }, { id: "code", nodes: [{ id: "code", kind: "code" }] }] });
    const run = hub.runner.flows.runFor(project, "Look then code") as WorkflowRun;
    const at = new Date().toISOString();
    const flow: WorkflowRun = { ...run, at: 1, preparing: true, jobs: { look: { status: "passed", attempts: 1, startedAt: at, endedAt: at }, code: { status: "running", attempts: 1, startedAt: at } } };
    const t = hub.store.createTask({ agentId: "assistant", title: "Kept, not moved", goal: "Fix it READS?", background: true, createdBy: "user", projectId: project.id, flow, status: "running" });
    const made = await hub.projects.prepareWorktree(task(t.id), project);
    hub.store.updateTask(t.id, { worktree: made.worktree, branch: made.branch });
    const old = hub.store.createSession({ conversationId: t.conversationId, taskId: t.id, agentId: "assistant", brainRef: "fake@local", background: true }).row.id;
    hub.store.updateSession(old, { resumeToken: "old-reading-token" });
    hub.runner.flows.resume();
    const done = await endOf(hub, t.id);
    expect(done.status, JSON.stringify({ e: done.error, q: done.question, f: done.flow?.jobs })).toBe("done");
    const answers = hub.store.listMessages(t.conversationId, { limit: 50 }).filter((m) => m.role === "assistant").map(textOf).join("\n");
    expect(answers).toContain(`works in ${made.worktree} |`);
    expect(answers).not.toContain("resumed: old-reading-token");
  }, 60_000);

  it("a restart after the worktree was made but before the task kept it: the same worktree is taken, the stage goes on", async () => {
    project = hub.projects.saveWorkflow(project.id, { name: "Look then code", maxRounds: 3, stages: [{ id: "look", nodes: [{ id: "look", kind: "agent", workspace: "read" }] }, { id: "code", nodes: [{ id: "code", kind: "code" }] }] });
    const run = hub.runner.flows.runFor(project, "Look then code") as WorkflowRun;
    const at = new Date().toISOString();
    const flow: WorkflowRun = { ...run, at: 1, preparing: true, jobs: { look: { status: "passed", attempts: 1, startedAt: at, endedAt: at }, code: { status: "running", attempts: 1, startedAt: at } } };
    const t = hub.store.createTask({ agentId: "assistant", title: "Made twice", goal: "Fix it", background: true, createdBy: "user", projectId: project.id, flow, status: "running" });
    const made = await hub.projects.prepareWorktree(task(t.id), project);
    hub.runner.flows.resume();
    const done = await endOf(hub, t.id);
    expect(done.status, JSON.stringify({ e: done.error, q: done.question, f: done.flow?.jobs })).toBe("done");
    expect(done.worktree).toBe(made.worktree);
  }, 60_000);

  it("a task's worktree asked for twice at once is made once", async () => {
    const t = hub.store.createTask({ agentId: "assistant", title: "Made at once", goal: "Fix it", background: true, createdBy: "user", projectId: project.id, status: "paused" });
    const make = () => (hub.runner as any).makeWorkspace(task(t.id)) as Promise<{ made: { worktree: string; branch: string } }>;
    const [a, b] = await Promise.all([make(), make()]);
    expect(b.made).toEqual(a.made);
    expect(existsSync(a.made.worktree)).toBe(true);
    expect(task(t.id).worktree).toBe(a.made.worktree);
    hub.runner.cancelTask(t.id);
  }, 60_000);

  it("a node skipped while the worktree is made: the next stage that writes still gets it", async () => {
    const other = repo();
    let p = await hub.projects.create({ name: "Skips", machine: "local", path: other.dir, agents: ["assistant"] });
    p = hub.projects.update(p.id, { setup: ["sleep 2"] });
    p = hub.projects.approveSetup(p.id);
    p = hub.projects.saveWorkflow(p.id, { name: "Look, build, code", maxRounds: 3, stages: [{ id: "look", nodes: [{ id: "look", kind: "agent", workspace: "read" }] }, { id: "build", nodes: [{ id: "build", kind: "run", commands: ["echo hi"] }] }, { id: "code", nodes: [{ id: "code", kind: "code" }] }] });
    const t = hub.runner.createTask({ agentId: "assistant", title: "Skip it", goal: "Fix it", background: true, createdBy: "user", projectId: p.id, flow: hub.runner.flows.runFor(p, "Look, build, code") as any });
    await until(() => task(t.id).flow?.preparing && task(t.id).flow?.at === 1, "the build stage waiting for the worktree");
    await hub.runner.flows.act(t.id, "skip", { node: "build" });
    const done = await endOf(hub, t.id);
    expect(done.status, JSON.stringify({ e: done.error, q: done.question, f: done.flow?.jobs })).toBe("done");
    expect(done.flow?.jobs.code?.status).toBe("passed");
    expect(existsSync(done.worktree!)).toBe(true);
  }, 60_000);

  it("a task without a workflow takes no flow actions and no verdicts", async () => {
    const plain = hub.runner.createTask({ agentId: "assistant", title: "Plain", goal: "hello", background: false, createdBy: "user" });
    await expect(hub.runner.flows.act(plain.id, "finish")).rejects.toThrow();
    const r = await hub.runner.flows.verdict(plain.id, "pass", "");
    expect(r.ok).toBe(false);
  });

  it("a schedule trigger with a project and a workflow starts a task of the project through that workflow", async () => {
    project = hub.projects.saveWorkflow(project.id, { name: "Look first", maxRounds: 2, stages: [{ id: "code", nodes: [{ id: "code", kind: "code" }] }, { id: "you", nodes: [{ id: "you", kind: "gate" }] }] });
    const e = hub.triggers.engine!;
    await expect(e.create({ kind: "schedule", cron: "0 3 * * *", name: "Nightly", prompt: "Update the deps", agent: "assistant", project: "Site", workflow: "nope" }, { createdBy: "user" })).rejects.toThrow(/no workflow/);
    await expect(e.create({ kind: "schedule", cron: "0 3 * * *", name: "Nightly", prompt: "Update the deps", agent: "assistant", project: "Nowhere" }, { createdBy: "user" })).rejects.toThrow(/No project/);
    const trig = await e.create({ kind: "schedule", cron: "0 3 * * *", name: "Nightly", prompt: "Update the deps", agent: "assistant", project: "Site", workflow: "Look first" }, { createdBy: "user" });
    expect(trig.project).toEqual({ id: project.id, workflow: "look-first" });

    const run = await e.runNow(trig.id, { force: true });
    expect(run.status, run.detail).toBe("started");
    const t = task(run.taskId!);
    expect(t).toMatchObject({ projectId: project.id, triggerId: trig.id, createdBy: "trigger" });
    expect(t.flow?.workflowId).toBe("look-first");
    expect(t.goal).toContain("Update the deps");
    const waiting = await until(() => task(t.id).status === "waiting_input" && task(t.id), "the gate");
    expect(existsSync(waiting.worktree!)).toBe(true);
    expect(waiting.flow?.at).toBe(1);

    // Its page lists the trigger, when it runs in words.
    const base = `http://127.0.0.1:${hub.config.port}`;
    const { token, session } = hub.auth.createSession("main");
    const list = (await (await fetch(`${base}/api/projects/${project.id}/triggers`, { headers: { cookie: `piomio_session=${token}`, origin: base, "x-csrf": session.csrf } })).json()) as Array<{ id: string; when: string; enabled: boolean }>;
    expect(list).toEqual([expect.objectContaining({ id: trig.id, name: "Nightly", kind: "schedule", enabled: true, workflow: "look-first" })]);
    expect(list[0].when).toMatch(/3/);

    // Cleared: its runs are plain tasks again.
    expect((await e.update(trig.id, { project: null })).project).toBeUndefined();
    await hub.runner.flows.act(t.id, "finish");
  }, 60_000);
});

/** Runs a sandboxed command for real in its folder (no isolation in the test). */
const shRun = (spec: SandboxRunSpec) =>
  new Promise<{ code: number; output: string; timedOut: boolean; violations: string[] }>((resolve) =>
    execFile("sh", ["-c", spec.command], { cwd: spec.cwd, encoding: "utf8" }, (e, out, err) =>
      resolve({ code: e ? (typeof (e as { code?: unknown }).code === "number" ? ((e as { code: number }).code) : 1) : 0, output: `${out}${err}`, timedOut: false, violations: [] }),
    ),
  );

const ACROSS: Workflow = {
  id: "",
  name: "Across computers",
  maxRounds: 2,
  stages: [
    { id: "code", nodes: [{ id: "code", kind: "code" }] },
    { id: "build", nodes: [{ id: "build", kind: "run", commands: ["build"], machine: "mach_box" }] },
    { id: "review", nodes: [{ id: "review", kind: "review", machine: "mach_box" }] },
    { id: "ship", nodes: [{ id: "ship", kind: "ship", ship: { pr: true, waitCi: false, merge: false } }] },
  ],
};

describe("workflow nodes on another computer (integration)", () => {
  let hub: Hub;
  let site: { dir: string; origin: string };
  let project: Project;
  let gh: FakeGh;
  let restore: () => void;
  let boxWs: string;
  /** What box's sandbox ran, and where. */
  const boxRuns: SandboxRunSpec[] = [];
  /** A command on box that does more than run there (a test's way to act at that moment). */
  const onBox = new Map<string, () => void>();

  const task = (id: string) => hub.store.getTask(id)!;

  /** box comes online: repo.* and sandbox.run answered by the node's own NodeRepo, brains by the fake plugin. */
  const connect = () => {
    const fake = (hub.brains as any).pluginBrains.get("fake").peer as RpcPeer;
    const handlers = new Map<string, (p: any) => unknown>();
    const boxRoot = join(boxWs, "..");
    const repo = new NodeRepo({
      policy: () => ({ ...defaultPolicy(boxRoot), allowedDirs: [join(boxRoot, "code")], workspacesRoot: boxWs, projectRepos: [site.origin] }),
      home: boxRoot,
      guard: {},
      log: () => {},
      sandboxRun: async (spec) => {
        boxRuns.push(spec);
        onBox.get(spec.command)?.();
        return shRun(spec);
      },
    });
    repo.register({ handle: (m: string, h: (p: any) => unknown) => void handlers.set(m, h) } as any);
    const peer = {
      get closed() {
        return false;
      },
      request: (method: string, params: unknown, o?: { timeoutMs?: number }) => {
        const h = handlers.get(method);
        return h ? Promise.resolve().then(() => h(params)) : fake.request(method, params, o);
      },
      notify: (method: string, params: unknown) => fake.notify(method, params),
      handle() {},
      handleAny() {},
      onNotification() {},
      onClose() {},
      close() {},
    } as unknown as RpcPeer;
    (hub.machines as any).peers.set("mach_box", peer);
    hub.brains.registerMachine("mach_box", "box", fake, [{ id: "fake", label: "Fake" }]);
  };
  const disconnect = () => {
    (hub.machines as any).peers.delete("mach_box");
    hub.brains.unregisterMachine("mach_box");
  };

  beforeAll(async () => {
    gh = fakeGh();
    restore = gh.install();
    const [port, consolePort, egressPort] = [await freePort(), await freePort(), await freePort()];
    const config = loadConfig(
      { PIOMIO_PORT: String(port), PIOMIO_DEVICES: "0", PIOMIO_CONSOLE_PORT: String(consolePort), PIOMIO_EGRESS_PORT: String(egressPort), TZ: "UTC" },
      { dataDir: mkdtempSync(join(tmpdir(), "owl-flow-away-")), builtinPluginsDirs: [join(fixtures, "plugins")], builtinAgentsDir: join(fixtures, "agents") },
    );
    hub = new Hub(config);
    await hub.start();
    await until(() => hub.brains.has("fake@local"), "the fake brain");
    hub.runner.flows.configure({ pollMs: 50, noChecksMs: 200, machinePollMs: 50 });
    hub.projects.useSandbox(shRun);
    site = repo();
    const box = realpathSync(mkdtempSync(join(tmpdir(), "owl-box-")));
    boxWs = join(box, "ws");
    mkdirSync(join(box, "code"), { recursive: true });
    mkdirSync(boxWs, { recursive: true });
    hub.db
      .prepare("insert into machines(id, name, public_key, info, created_at) values (?,?,?,?,?)")
      .run("mach_box", "box", "x", JSON.stringify({ hostname: "box", os: "darwin", clis: [], workspacesRoot: boxWs }), new Date().toISOString());
    connect();
    project = await hub.projects.create({ name: "Site", machine: "local", path: site.dir, agents: ["assistant"] });
    project = hub.projects.update(project.id, { run: { build: "pwd > where.txt && echo built > out.txt", check: "true" } });
  }, 60_000);

  afterAll(async () => {
    await hub?.stop();
    restore?.();
  });

  it("code here → run on box → review on box → ship here: box's commit reaches the branch, box's worktree goes", async () => {
    project = hub.projects.saveWorkflow(project.id, ACROSS);
    const t = hub.runner.createTask({ agentId: "assistant", title: "Build elsewhere", goal: "Make the build. VERDICTS pass", background: true, createdBy: "user", projectId: project.id, flow: hub.runner.flows.runFor(project, "Across computers") as any });
    const done = await endOf(hub, t.id);
    expect(done.status, JSON.stringify(done.flow, null, 1)).toBe("done");
    const f = done.flow!;
    expect([f.jobs.code.status, f.jobs.build.status, f.jobs.review.status, f.jobs.ship.status]).toEqual(["passed", "passed", "passed", "passed"]);

    // The run node ran in box's worktree: the hub's own clone of the project there, a worktree of it for this task.
    const away = join(realpathSync(boxWs), "projects", project.id, t.id);
    const build = boxRuns.find((r) => r.command.startsWith("pwd"))!;
    expect(build.cwd).toBe(away);
    expect(existsSync(join(boxWs, "projects", project.id, ".mirror", ".git"))).toBe(true);

    // The review ran on box, in that worktree.
    const review = hub.store.projectTasks(project.id).find((x) => x.kind === "stage" && x.parentTaskId === t.id)!;
    expect(review.machineId).toBe("mach_box");
    expect(review.worktree).toBe(away);
    const sessions = hub.db.prepare("select brain_ref from sessions where task_id = ?").all(review.id) as Array<{ brain_ref: string }>;
    expect(sessions.map((x) => x.brain_ref)).toEqual(["fake@mach_box"]);

    // What box made is on the task's branch here and on origin (the ship pushed it with the PR).
    expect(readFileSync(join(done.worktree!, "where.txt"), "utf8").trim()).toBe(away);
    expect(readFileSync(join(done.worktree!, "out.txt"), "utf8").trim()).toBe("built");
    expect(git(site.origin, "show", `${done.branch}:out.txt`)).toBe("built");
    expect(gh.state().prs).toHaveLength(1);

    // The task is over: its worktree on box is gone (the clone stays for the next task).
    await until(() => !existsSync(away) && !task(t.id).flow?.away && task(t.id), "box's worktree to go");
  }, 90_000);

  it("a code node on box: the task's own turns think there, in its worktree there", async () => {
    project = hub.projects.saveWorkflow(project.id, {
      name: "Code on box",
      maxRounds: 1,
      stages: [
        { id: "code", nodes: [{ id: "code", kind: "code", machine: "box" }] },
        { id: "ship", nodes: [{ id: "ship", kind: "ship", ship: { pr: true, waitCi: false, merge: false } }] },
      ],
    });
    const t = hub.runner.createTask({ agentId: "assistant", title: "Code there", goal: "Write it there.", background: true, createdBy: "user", projectId: project.id, flow: hub.runner.flows.runFor(project, "Code on box") as any });
    const done = await endOf(hub, t.id);
    expect(done.status, JSON.stringify(done.flow, null, 1)).toBe("done");
    expect(done.machineId).toBe("mach_box");
    const sessions = hub.db.prepare("select brain_ref from sessions where task_id = ?").all(t.id) as Array<{ brain_ref: string }>;
    expect(sessions.map((x) => x.brain_ref)).toEqual(["fake@mach_box"]);
    const away = join(realpathSync(boxWs), "projects", project.id, t.id);
    await until(() => !existsSync(away) && !task(t.id).flow?.away && task(t.id), "box's worktree to go");
  }, 90_000);

  it("a last code node on box that changed code: the end check sees box's work (and shows it here)", async () => {
    project = hub.projects.saveWorkflow(project.id, { name: "Only on box", maxRounds: 1, stages: [{ id: "code", nodes: [{ id: "code", kind: "code", machine: "box" }] }] });
    const t = hub.runner.createTask({ agentId: "assistant", title: "Change there", goal: "Change it there. LINGER", background: true, createdBy: "user", projectId: project.id, flow: hub.runner.flows.runFor(project, "Only on box") as any });
    const away = join(realpathSync(boxWs), "projects", project.id, t.id);
    await until(() => existsSync(away) && task(t.id).flow?.jobs.code?.status === "running" && task(t.id).flow?.head === "mach_box", "the coder on box");
    writeFileSync(join(away, "boxed.txt"), "made on box\n");
    git(away, "add", "-A");
    git(away, "-c", "user.email=t@t", "-c", "user.name=t", "commit", "-qm", "boxed");
    const waiting = await until(() => task(t.id).status === "waiting_input" && task(t.id).flow?.endReview?.reviewId && task(t.id), "the end check", 30_000);
    expect(hub.reviews.get(waiting.flow!.endReview!.reviewId!)!.status).toBe("open");
    // Box's work is on the task's branch here, so the page's diff shows it.
    expect(readFileSync(join(waiting.worktree!, "boxed.txt"), "utf8")).toBe("made on box\n");
    await hub.runner.flows.act(t.id, "finish");
    await until(() => !existsSync(away) && !task(t.id).flow?.away && task(t.id), "box's worktree to go");
  }, 90_000);

  it("work that read outside content does not move to box: the node stops with why, nothing is pushed", async () => {
    project = hub.projects.saveWorkflow(project.id, {
      name: "Tainted to box",
      maxRounds: 1,
      stages: [
        { id: "code", nodes: [{ id: "code", kind: "code" }] },
        { id: "check", nodes: [{ id: "check", kind: "run", commands: ["check"], machine: "mach_box" }] },
      ],
    });
    const t = hub.runner.createTask({ agentId: "assistant", title: "Read the web", goal: "Nothing to do.", background: true, createdBy: "user", tainted: true, projectId: project.id, flow: hub.runner.flows.runFor(project, "Tainted to box") as any });
    const stopped = await until(() => task(t.id).flow?.jobs.check?.status === "failed" && task(t.id), "the node to stop");
    expect(stopped.flow!.jobs.check.summary).toMatch(/outside content/);
    expect(git(site.origin, "branch", "--list", stopped.branch!)).toBe("");
    await hub.runner.flows.act(t.id, "finish");
  }, 60_000);

  it("a task that ends while box's work cannot reach the remote keeps box's worktree", async () => {
    project = hub.projects.saveWorkflow(project.id, {
      name: "Code on box, then look",
      maxRounds: 1,
      stages: [
        { id: "code", nodes: [{ id: "code", kind: "code", machine: "box" }] },
        { id: "you", nodes: [{ id: "you", kind: "gate" }] },
      ],
    });
    const t = hub.runner.createTask({ agentId: "assistant", title: "Keep box", goal: "Write it there.", background: true, createdBy: "user", projectId: project.id, flow: hub.runner.flows.runFor(project, "Code on box, then look") as any });
    await until(() => task(t.id).flow?.jobs.you?.status === "waiting" && task(t.id), "the gate", 60_000);
    const away = join(realpathSync(boxWs), "projects", project.id, t.id);
    expect(existsSync(away)).toBe(true);
    writeFileSync(join(away, "late.txt"), "written after the code node\n");
    const hook = join(site.origin, "hooks", "pre-receive");
    writeFileSync(hook, "#!/bin/sh\necho refused >&2\nexit 1\n", { mode: 0o755 });
    try {
      await hub.runner.flows.act(t.id, "finish");
      await sleep(1500);
      expect(existsSync(join(away, "late.txt"))).toBe(true);
      expect(task(t.id).flow?.away?.mach_box).toBe(away);
    } finally {
      rmSync(hook, { force: true });
    }
  }, 90_000);

  it("waits while box is offline and says so, then goes on", async () => {
    project = hub.projects.saveWorkflow(project.id, {
      name: "Check on box",
      maxRounds: 1,
      stages: [
        { id: "code", nodes: [{ id: "code", kind: "code" }] },
        { id: "check", nodes: [{ id: "check", kind: "run", commands: ["check"], machine: "mach_box" }] },
      ],
    });
    disconnect();
    const t = hub.runner.createTask({ agentId: "assistant", title: "Check later", goal: "Nothing to do.", background: true, createdBy: "user", projectId: project.id, flow: hub.runner.flows.runFor(project, "Check on box") as any });
    const waiting = await until(() => task(t.id).flow?.jobs.check?.status === "running" && /Waiting/.test(task(t.id).flow!.jobs.check.summary ?? "") && task(t.id), "the node to wait");
    expect(waiting.flow!.jobs.check.summary).toMatch(/Waiting for box/);
    connect();
    const done = await endOf(hub, t.id, 30_000);
    expect(done.status).toBe("done");
    expect(done.flow!.jobs.check.status).toBe("passed");
  }, 60_000);

  it("a branch that went apart from the remote's stops the next node with why", async () => {
    project = hub.projects.saveWorkflow(project.id, {
      name: "Apart",
      maxRounds: 2,
      stages: [
        { id: "code", nodes: [{ id: "code", kind: "code" }] },
        { id: "there", nodes: [{ id: "there", kind: "run", commands: ["echo there > there.txt"], machine: "mach_box" }] },
        { id: "here", nodes: [{ id: "here", kind: "run", commands: ["check"], onFail: "stop" }] },
      ],
    });
    let id = "";
    // While box works, someone commits on the branch here and never pushes it.
    onBox.set("echo there > there.txt", () => {
      const home = task(id).worktree!;
      writeFileSync(join(home, "here.txt"), "here\n");
      git(home, "add", "-A");
      git(home, "-c", "user.email=t@example.com", "-c", "user.name=T", "commit", "-q", "-m", "here, unpushed");
    });
    const t = hub.runner.createTask({ agentId: "assistant", title: "Apart", goal: "Nothing to do.", background: true, createdBy: "user", projectId: project.id, flow: hub.runner.flows.runFor(project, "Apart") as any });
    id = t.id;
    const stopped = await until(() => ["waiting_input", "done", "failed"].includes(task(t.id).status) && task(t.id).flow?.jobs.here?.status === "failed" && task(t.id), "the flow to stop", 60_000);
    expect(stopped.flow!.jobs.there.status).toBe("passed");
    expect(stopped.flow!.jobs.here.summary).toMatch(/cannot fast-forward/);
    expect(stopped.flow!.jobs.here.summary).toContain(stopped.branch!);
    // The work here was not touched.
    expect(existsSync(join(stopped.worktree!, "here.txt"))).toBe(true);
    expect(existsSync(join(stopped.worktree!, "there.txt"))).toBe(false);
    await hub.runner.flows.act(t.id, "finish");
  }, 90_000);
});

/** A plain folder with two repositories, api and web, each with a bare origin (the `local` ones without). */
function twoRepos(o: { local?: string[] } = {}): { dir: string; origins: Record<string, string> } {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "owl-flow-many-")));
  const dir = join(root, "many");
  const origins: Record<string, string> = {};
  for (const n of ["api", "web"]) {
    const d = join(dir, n);
    mkdirSync(d, { recursive: true });
    git(d, "init", "-q", "-b", "main");
    git(d, "config", "user.email", "test@example.com");
    git(d, "config", "user.name", "Test");
    writeFileSync(join(d, "README.md"), `${n}\n`);
    git(d, "add", "-A");
    git(d, "commit", "-q", "-m", "first");
    if (o.local?.includes(n)) continue;
    const origin = join(root, "origins", `${n}.git`);
    mkdirSync(join(root, "origins"), { recursive: true });
    git(root, "clone", "-q", "--bare", d, origin);
    git(d, "remote", "add", "origin", origin);
    git(d, "fetch", "-q", "origin");
    git(d, "remote", "set-head", "origin", "main");
    origins[n] = origin;
  }
  return { dir, origins };
}

describe("a project of many repositories through its workflow (integration)", () => {
  let hub: Hub;
  let gh: FakeGh;
  let restore: () => void;
  let n = 0;

  const task = (id: string) => hub.store.getTask(id)!;
  const SHIP = { pr: true, waitCi: true, merge: true, method: "squash" as const };

  /** A project of two repositories whose run node `edit` runs `edit` in the task's workspace, then ships. */
  async function many(edit: string, o: { local?: string[]; ship?: Workflow["stages"][number]["nodes"][number]["ship"] } = {}) {
    const r = twoRepos(o);
    const name = `Many ${++n}`;
    let p = await hub.projects.create({ name, machine: "local", path: r.dir, agents: ["assistant"] });
    expect(p.repos?.map((x) => x.path)).toEqual(["api", "web"]);
    p = hub.projects.update(p.id, { run: { edit } });
    p = hub.projects.saveWorkflow(p.id, {
      id: "",
      name: "Edit and ship",
      maxRounds: 2,
      stages: [
        { id: "code", nodes: [{ id: "code", kind: "code" }] },
        { id: "edit", nodes: [{ id: "edit", kind: "run", commands: ["edit"] }] },
        { id: "ship", nodes: [{ id: "ship", kind: "ship", ship: o.ship ?? SHIP }] },
      ],
    });
    return { ...r, p };
  }
  const start = (p: Project, title: string, o: { tainted?: boolean } = {}) =>
    hub.runner.createTask({ agentId: "assistant", title, goal: "Do it.", background: true, createdBy: "user", projectId: p.id, ...(o.tainted ? { tainted: true } : {}), flow: hub.runner.flows.runFor(p, "Edit and ship") as any });
  const ended = (id: string) => until(() => ["done", "failed", "cancelled", "waiting_input"].includes(task(id).status) && task(id), "the task to end or stop", 60_000);
  const created = () => (gh.state().calls ?? []).filter((c) => c[0] === "pr" && c[1] === "create").length;

  beforeAll(async () => {
    gh = fakeGh({ checks: [[{ name: "test", bucket: "pass" }]] });
    restore = gh.install();
    const [port, consolePort, egressPort] = [await freePort(), await freePort(), await freePort()];
    const config = loadConfig(
      { PIOMIO_PORT: String(port), PIOMIO_DEVICES: "0", PIOMIO_CONSOLE_PORT: String(consolePort), PIOMIO_EGRESS_PORT: String(egressPort), TZ: "UTC" },
      { dataDir: mkdtempSync(join(tmpdir(), "owl-flow-many-hub-")), builtinPluginsDirs: [join(fixtures, "plugins")], builtinAgentsDir: join(fixtures, "agents") },
    );
    hub = new Hub(config);
    await hub.start();
    await until(() => hub.brains.has("fake@local"), "the fake brain");
    hub.runner.flows.configure({ pollMs: 50, noChecksMs: 200 });
    hub.projects.useSandbox(
      (spec) =>
        new Promise((resolve) =>
          execFile("sh", ["-c", spec.command], { cwd: spec.cwd, encoding: "utf8" }, (e, out, err) =>
            resolve({ code: e ? (typeof (e as { code?: unknown }).code === "number" ? ((e as { code: number }).code) : 1) : 0, output: `${out}${err}`, timedOut: false, violations: [] }),
          ),
        ),
    );
  }, 60_000);

  afterAll(async () => {
    await hub?.stop();
    restore?.();
  });

  it("ships only the changed repository: one PR, CI, merge", async () => {
    const m = await many("echo hi > web/page.html");
    const before = created();
    const t = start(m.p, "Only web");
    const done = await ended(t.id);
    expect(done.status, JSON.stringify(done.flow?.jobs.ship)).toBe("done");
    expect(done.repos).toEqual(["api", "web"]);
    expect(Object.keys(done.flow!.prs ?? {})).toEqual(["web"]);
    expect(done.flow!.merged).toEqual(["web"]);
    expect(created() - before).toBe(1);
    expect(done.flow!.jobs.ship.links?.map((l) => l.label)).toEqual([expect.stringMatching(/^web: PR #\d+$/)]);
    // api: nothing pushed for the task.
    expect(git(m.origins.api, "branch", "--list", done.branch!)).toBe("");
  }, 90_000);

  it("two repositories: two PRs that name each other, merged api before web", async () => {
    gh.set({ merges: [] });
    const m = await many("echo a > api/a.txt && echo w > web/w.txt");
    const t = start(m.p, "Both");
    const done = await ended(t.id);
    expect(done.status, JSON.stringify(done.flow?.jobs.ship)).toBe("done");
    expect(gh.state().merges).toEqual(["api", "web"]);
    const prs = done.flow!.prs!;
    const body = (num: number) => gh.state().prs!.find((x) => x.number === num)!.body;
    expect(body(prs.api.number)).toContain(`web: PR #${prs.web.number}`);
    expect(body(prs.web.number)).toContain(`api: PR #${prs.api.number}`);
    expect(done.flow!.jobs.ship.summary).toMatch(/api: .*·.*web: /);
  }, 90_000);

  it("a changed repository without a remote merges locally next to a PR in the other", async () => {
    gh.set({ merges: [] });
    const m = await many("echo a > api/a.txt && echo w > web/w.txt", { local: ["web"] });
    const t = start(m.p, "Mixed");
    const done = await ended(t.id);
    expect(done.status, JSON.stringify(done.flow?.jobs.ship)).toBe("done");
    expect(Object.keys(done.flow!.prs ?? {})).toEqual(["api"]);
    expect(gh.state().merges).toEqual(["api"]);
    expect(done.flow!.merged).toEqual(["api", "web"]);
    expect(git(join(m.dir, "web"), "show", "main:w.txt")).toBe("w");
  }, 90_000);

  it("only a repository without a remote changed, PRs on: it merges locally, no PR asked", async () => {
    gh.set({ merges: [] });
    const m = await many("echo w > web/w.txt", { local: ["web"] });
    const t = start(m.p, "Local only");
    const done = await ended(t.id);
    expect(done.status, JSON.stringify(done.flow?.jobs.ship)).toBe("done");
    expect(done.flow!.prs ?? {}).toEqual({});
    expect(done.flow!.merged).toEqual(["web"]);
    expect(git(join(m.dir, "web"), "show", "main:w.txt")).toBe("w");
    expect(done.flow!.jobs.ship.steps!.find((x) => x.id === "pr")!.status).toBe("skipped");
  }, 90_000);

  it("a remote added to a repository after the task began: the ship step sees it and opens a PR there", async () => {
    gh.set({ merges: [] });
    // The run node gives web its origin mid-task (after the task's start read the project).
    const late = join(realpathSync(mkdtempSync(join(tmpdir(), "owl-flow-late-"))), "late-origin.sh");
    const m = await many(`echo w > web/w.txt && sh ${late}`, { local: ["web"] });
    expect(m.p.repos!.find((r) => r.path === "web")!.remote).toBe(false);
    const web = join(m.dir, "web");
    const origin = join(late, "..", "web.git");
    writeFileSync(late, [`git clone -q --bare ${web} ${origin}`, `git -C ${web} remote add origin ${origin}`, `git -C ${web} fetch -q origin`, `git -C ${web} remote set-head origin main`].join("\n"));
    const t = start(m.p, "Late origin");
    const done = await ended(t.id);
    expect(done.status, JSON.stringify(done.flow?.jobs.ship)).toBe("done");
    expect(Object.keys(done.flow!.prs ?? {})).toEqual(["web"]);
    expect(gh.state().merges).toEqual(["web"]);
    expect(hub.projects.get(m.p.id)!.repos!.find((r) => r.path === "web")!.remote).toBe(true);
  }, 90_000);

  it("a merge that fails after api merged stops and says what is where; retry merges only web", async () => {
    gh.set({ merges: [], refuseMerge: ["web"] });
    const m = await many("echo a > api/a.txt && echo w > web/w.txt");
    const t = start(m.p, "Partial");
    const stopped = await ended(t.id);
    expect(stopped.status, JSON.stringify(stopped.flow?.jobs.ship)).toBe("waiting_input");
    expect(stopped.flow!.round).toBe(0);
    expect(stopped.flow!.merged).toEqual(["api"]);
    expect(stopped.flow!.jobs.ship.summary).toMatch(/api/);
    expect(stopped.flow!.jobs.ship.summary).toMatch(/web/);
    // A rework would start the code again on a branch whose part is merged: refused, retry or finish instead.
    await expect(hub.runner.flows.act(t.id, "rework", { note: "again" })).rejects.toMatchObject({ key: "workflow.partlyMerged" });
    expect(hub.runner.flows.takesWords(task(t.id))).toBe(false);
    const made = created();
    await hub.runner.flows.act(t.id, "retry");
    const done = await until(() => task(t.id).status === "done" && task(t.id), "the retry to ship", 60_000);
    expect(gh.state().merges).toEqual(["api", "web"]);
    expect(done.flow!.merged).toEqual(["api", "web"]);
    // api is not asked again: no new pull request for it.
    expect(gh.state().calls!.filter((c) => c[0] === "pr" && c[1] === "create").length - made).toBeLessThanOrEqual(1);
  }, 90_000);

  it("red CI in web goes back to the coder with the repository named", async () => {
    gh.set({ merges: [], checksBy: { web: [[{ name: "test", bucket: "fail" }], [{ name: "test", bucket: "pass" }]] }, checksAtBy: {} });
    const m = await many("echo a > api/a.txt && echo w > web/w.txt");
    const t = start(m.p, "Red web");
    const done = await ended(t.id);
    gh.set({ checksBy: {} });
    expect(done.status, JSON.stringify(done.flow?.jobs.ship)).toBe("done");
    expect(done.flow!.round).toBe(1);
    const notes = hub.store.listMessages(done.conversationId).flatMap((x) => x.parts.flatMap((p) => (p.type === "note" ? [p.text] : [])));
    expect(notes.some((x) => x.includes("web: ") && /fail/i.test(x))).toBe(true);
    expect(gh.state().merges).toEqual(["api", "web"]);
  }, 90_000);

  it("the tainted card names each repository", async () => {
    const m = await many("echo a > api/a.txt");
    const t = start(m.p, "Tainted many", { tainted: true });
    const id = await until(() => task(t.id).flow?.jobs.ship?.status === "waiting" && task(t.id).flow!.jobs.ship.approvalId, "the ship card", 60_000);
    const summary = hub.approvals.get(id)!.summary;
    expect(summary).toContain("api: ");
    expect(summary).toContain("web: ");
    await hub.runner.flows.act(t.id, "finish");
  }, 90_000);
});
