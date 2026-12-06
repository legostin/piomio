// Project workflows end to end (projects/workflow.ts + runner.ts): a task goes code → run → review → ship on a real
// temporary repository with a bare `origin`, the fake brain as every agent and the fake `gh` on PATH. The review sends
// it back once, CI fails once, and in the end the PR is merged, the task is done and its worktree is gone.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { execFile, execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Message, Project, Workflow } from "@piomio/shared";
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
