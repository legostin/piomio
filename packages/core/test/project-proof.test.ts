// Done with proof, end to end on a real temporary repository with the fake brain as the coder: a task carries what done
// means; the coder shows a criterion with a command the hub runs itself (and runs again before delivery) or with its
// word; a coder that shows nothing is reminded once, and then the flow holds for the person, who can deliver anyway;
// a check that fails on the finished work sends it back.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { execFile, execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Message, Project, Task, Workflow } from "@piomio/shared";
import { cleanCriteria, unproven } from "@piomio/shared";
import { freePort } from "@piomio/testkit";
import { Hub, loadConfig } from "../src/index.ts";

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


// Code, then delivery: the boundary the flow holds at is the one before the merge.
const CODE_ONLY: Workflow = { id: "", name: "Code", maxRounds: 3, stages: [{ id: "code", nodes: [{ id: "code", kind: "code" }] }, { id: "ship", nodes: [{ id: "ship", kind: "ship", ship: { pr: false, waitCi: false, merge: true } }] }] };
const JUST_CODE: Workflow = { id: "", name: "Just code", maxRounds: 3, stages: [{ id: "code", nodes: [{ id: "code", kind: "code" }] }] };
const ONE_ROUND: Workflow = { id: "", name: "One round", maxRounds: 1, stages: [{ id: "code", nodes: [{ id: "code", kind: "code" }] }, { id: "ship", nodes: [{ id: "ship", kind: "ship", ship: { pr: false, waitCi: false, merge: true } }] }] };
const proof = (input: unknown) => `CALL project_task_proof ${JSON.stringify(input)}`;

describe("criteria as given", () => {
  it("are trimmed, numbered, without doubles, at most eight", () => {
    expect(cleanCriteria(["  The footer   shows the year ", "", "the footer shows the year", 7, "npm test passes"])).toEqual([
      { id: "c1", text: "The footer shows the year" },
      { id: "c2", text: "npm test passes" },
    ]);
    expect(cleanCriteria(Array.from({ length: 20 }, (_, i) => `line ${i}`))).toHaveLength(8);
    expect(cleanCriteria("one")).toEqual([]);
    expect(unproven({ criteria: [{ id: "c1", text: "a" }, { id: "c2", text: "b", waived: true }, { id: "c3", text: "c", proof: { kind: "claimed", how: "saw it", at: "" } }, { id: "c4", text: "d", proof: { kind: "failed", how: "x", command: "false", at: "" } }] }).map((c) => c.id)).toEqual(["c1", "c4"]);
  });
});

describe("done with proof (integration)", () => {
  let hub: Hub;
  let project: Project;
  let main = "";

  const task = (id: string) => hub.store.getTask(id)!;
  const notes = (t: Task) => hub.store.listMessages(t.conversationId, { limit: 200 }).map(textOf).join("\n");
  const start = async (title: string, goal: string, workflow: string, criteria: string[]): Promise<Task> => {
    await until(() => !hub.runner.isRunning(main), "the dialog to be idle");
    await hub.runner.userMessage(main, `CALL project_task_create ${JSON.stringify({ project: "Shop", title, goal, workflow, criteria })}`);
    return until(() => hub.store.projectTasks(project.id).find((x) => x.title === title && x.kind !== "stage"), `the task ${title}`);
  };

  beforeAll(async () => {
    const [port, consolePort, egressPort] = [await freePort(), await freePort(), await freePort()];
    const config = loadConfig(
      { PIOMIO_PORT: String(port), PIOMIO_DEVICES: "0", PIOMIO_CONSOLE_PORT: String(consolePort), PIOMIO_EGRESS_PORT: String(egressPort), TZ: "UTC" },
      { dataDir: mkdtempSync(join(tmpdir(), "piomio-proof-hub-")), builtinPluginsDirs: [join(fixtures, "plugins")], builtinAgentsDir: join(fixtures, "agents") },
    );
    hub = new Hub(config);
    await hub.start();
    await until(() => hub.brains.has("fake@local"), "the fake brain");
    hub.projects.useSandbox(
      (spec) =>
        new Promise((resolve) =>
          execFile("sh", ["-c", spec.command], { cwd: spec.cwd, encoding: "utf8" }, (e, out, err) =>
            resolve({ code: e ? (typeof (e as { code?: unknown }).code === "number" ? (e as { code: number }).code : 1) : 0, output: `${out}${err}`, timedOut: false, violations: [] }),
          ),
        ),
    );
    const dir = join(realpathSync(mkdtempSync(join(tmpdir(), "piomio-proof-repo-"))), "shop");
    mkdirSync(dir);
    git(dir, "init", "-q", "-b", "main");
    git(dir, "config", "user.email", "test@example.com");
    git(dir, "config", "user.name", "Test");
    writeFileSync(join(dir, "README.md"), "hello\n");
    git(dir, "add", "-A");
    git(dir, "commit", "-q", "-m", "first");
    project = await hub.projects.create({ name: "Shop", machine: "local", path: dir, agents: ["assistant"] });
    project = hub.projects.update(project.id, { run: { build: "sleep 0.3; echo built" } });
    project = hub.projects.saveWorkflow(project.id, CODE_ONLY);
    project = hub.projects.saveWorkflow(project.id, ONE_ROUND);
    project = hub.projects.saveWorkflow(project.id, JUST_CODE);
    main = hub.store.agentConversation("assistant").id;
  }, 60_000);

  afterAll(async () => {
    await hub?.stop();
  });

  it("a command the hub runs is the proof, and it runs again before the task ends", async () => {
    const t = await start("Greet", `Greet. ${proof({ criterion: "c1", command: "grep -q hello README.md", how: "The readme greets" })}`, "Code", ["The readme says hello"]);
    const done = await until(() => (task(t.id).status === "done" ? task(t.id) : undefined), "the task to end");
    const [c] = done.flow!.criteria!;
    expect(c).toMatchObject({ id: "c1", text: "The readme says hello", proof: { kind: "checked", command: "grep -q hello README.md", code: 0, how: "The readme greets" } });
    expect(done.flow!.proved).toBe(true);
    expect(done.flow!.held).toBeUndefined();
    // The coder heard how its proof went.
    expect(notes(done)).toContain("c1 is checked: `grep -q hello README.md` exited 0. Every criterion has its proof now.");
    expect(done.flow!.round).toBe(0);
  });

  it("a coder that shows nothing is reminded once; then the flow holds, and the person can deliver anyway", async () => {
    const t = await start("Silent", "Change something.", "Code", ["The page loads", "The tests pass"]);
    const held = await until(() => (task(t.id).flow?.held ? task(t.id) : undefined), "the flow to hold");
    expect(held.flow!.proofAsked).toBe(true);
    expect(notes(held)).toContain("part of what done means for this task has no proof yet");
    expect(held.status).toBe("waiting_input");
    expect(held.question).toMatch(/2 parts of “done” have no proof: “The page loads”, “The tests pass”/);
    expect(held.flow!.jobs.code.attempts).toBe(1);
    const card = hub.attention.list().find((i) => i.taskId === t.id && i.kind === "task");
    expect(card).toMatchObject({ held: true, evidence: [{ label: "The page loads", status: "pending" }, { label: "The tests pass", status: "pending" }] });

    await hub.runner.flows.act(t.id, "approve");
    const done = await until(() => (task(t.id).status === "done" ? task(t.id) : undefined), "the task to end");
    expect(done.flow!.criteria!.map((c) => c.waived)).toEqual([true, true]);
  });

  it("with no delivery stage, lines nobody showed come to the person's check at the end; accepting lets them go", async () => {
    const t = await start("Silent, no delivery", "Change something.", "Just code", ["The page loads"]);
    const r = await until(() => {
      const rid = task(t.id).flow?.endReview?.reviewId;
      return rid ? hub.reviews.get(rid) : undefined;
    }, "the end review");
    const waits = await until(() => (task(t.id).status === "waiting_input" ? task(t.id) : undefined), "waiting for the person");
    expect(waits.flow!.held).toBeUndefined();
    expect(waits.flow!.proofAsked).toBe(true);
    expect(waits.flow!.criteria![0]).not.toHaveProperty("waived");
    await hub.runner.flows.answerReview(r.id, "accept", { by: "user" });
    const done = await until(() => (task(t.id).status === "done" ? task(t.id) : undefined), "the task to end");
    expect(done.flow!.criteria![0].waived).toBe(true);
  });

  it("the coder's word is a proof too, kept apart from what the hub checked", async () => {
    const t = await start("By eye", `Look at it. ${proof({ criterion: "c1", how: "Opened the page and saw the year" })}`, "Code", ["The footer shows the year"]);
    const done = await until(() => (task(t.id).status === "done" ? task(t.id) : undefined), "the task to end");
    expect(done.flow!.criteria![0].proof).toMatchObject({ kind: "claimed", how: "Opened the page and saw the year" });
    expect(hub.runner.flows.evidenceLines(done)).toEqual([{ label: "The footer shows the year", status: "waiting", summary: "the coder’s word: Opened the page and saw the year" }]);
  });

  it("a check that fails on the finished work sends it back; past the coder's limit (3 × maxRounds), the person decides", async () => {
    // Passes the first time only: by the time the hub runs it again, it fails.
    const once = "test ! -f .shown && touch .shown";
    const t = await start("Flaky", `Do it. ${proof({ criterion: "c1", command: once })}`, "One round", ["It works"]);
    const held = await until(() => (task(t.id).flow?.held ? task(t.id) : undefined), "the flow to hold");
    expect(held.flow!.round).toBe(3);
    expect(held.flow!.jobs.code.fixes).toBe(3);
    expect(held.flow!.criteria![0].proof).toMatchObject({ kind: "failed", command: once, code: 1 });
    expect(notes(held)).toContain("the hub ran the checks of what done means again");
    expect(notes(held)).toContain("1 check of “done” fails on the finished work: back to rework (round 1).");
    expect(held.question).toMatch(/1 part of “done” has no proof: “It works”/);
    expect(hub.runner.flows.evidenceLines(held)).toEqual([{ label: "It works", status: "failed", summary: `its check fails: ${once}` }]);
    await hub.runner.flows.act(t.id, "finish");
    await until(() => task(t.id).status === "done", "the task to end");
  });

  it("a criterion the task does not have, and a task without criteria, say so", async () => {
    const t = await start("Wrong id", `Do it. ${proof({ criterion: "c9", how: "x" })}`, "Code", ["It works"]);
    await until(() => task(t.id).flow?.held, "the flow to hold");
    expect(notes(task(t.id))).toContain("No criterion “c9”. This task has: c1 It works.");
    await hub.runner.flows.act(t.id, "finish");
    const plain = await start("No criteria", `Do it. ${proof({ criterion: "c1", how: "x" })}`, "Code", []);
    const done = await until(() => (task(plain.id).status === "done" ? task(plain.id) : undefined), "the plain task to end");
    expect(done.flow!.criteria).toBeUndefined();
    expect(notes(done)).toContain("This task was given no criteria");
  });
});
