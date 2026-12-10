// Ahead (docs/superpowers/specs/2026-12-10-ahead-design.md), end to end on a real temporary repository with the fake
// brain as the coder: a choice left to the person does not stop the task (the coder goes on with its own pick), the
// flow holds at its boundary until the person has had a word, the same answer finishes it and another one sends the
// work back without taking a round; behind a waiting gate the scripts run ahead and are the evidence on its card;
// a project that turns this off keeps every question blocking. The ledger says where the time went.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { execFile, execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Message, Project, Task, Workflow } from "@piomio/shared";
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

const ASK = 'CALL task_ask {"question":"Blue or green for the button?","options":["Blue","Green"],"assume":"Blue","why":"The header is blue"}';

// Code, then delivery: the boundary the flow holds at is the one before the merge.
const CODE_ONLY: Workflow = { id: "", name: "Code", maxRounds: 3, stages: [{ id: "code", nodes: [{ id: "code", kind: "code" }] }, { id: "ship", nodes: [{ id: "ship", kind: "ship", ship: { pr: false, waitCi: false, merge: true } }] }] };
const JUST_CODE: Workflow = { id: "", name: "Just code", maxRounds: 3, stages: [{ id: "code", nodes: [{ id: "code", kind: "code" }] }] };
const GATED: Workflow = {
  id: "",
  name: "Gate, then checks",
  maxRounds: 3,
  stages: [
    { id: "code", nodes: [{ id: "code", kind: "code" }] },
    { id: "look", nodes: [{ id: "look", kind: "gate" }] },
    { id: "checks", nodes: [{ id: "make", kind: "run", commands: ["build"] }] },
    { id: "ship", nodes: [{ id: "ship", kind: "ship", ship: { pr: false, waitCi: false, merge: true } }] },
  ],
};

describe("ahead: work that does not wait for the person (integration)", () => {
  let hub: Hub;
  let project: Project;
  let main = "";

  const task = (id: string) => hub.store.getTask(id)!;
  const notes = (t: Task) => hub.store.listMessages(t.conversationId, { limit: 200 }).map(textOf).join("\n");
  const start = async (title: string, goal: string, workflow: string): Promise<Task> => {
    await until(() => !hub.runner.isRunning(main), "the dialog to be idle");
    await hub.runner.userMessage(main, `CALL project_task_create ${JSON.stringify({ project: "Shop", title, goal, workflow })}`);
    return until(() => hub.store.projectTasks(project.id).find((x) => x.title === title && x.kind !== "stage"), `the task ${title}`);
  };

  beforeAll(async () => {
    const [port, consolePort, egressPort] = [await freePort(), await freePort(), await freePort()];
    const config = loadConfig(
      { PIOMIO_PORT: String(port), PIOMIO_DEVICES: "0", PIOMIO_CONSOLE_PORT: String(consolePort), PIOMIO_EGRESS_PORT: String(egressPort), TZ: "UTC" },
      { dataDir: mkdtempSync(join(tmpdir(), "piomio-ahead-hub-")), builtinPluginsDirs: [join(fixtures, "plugins")], builtinAgentsDir: join(fixtures, "agents") },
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
    const dir = join(realpathSync(mkdtempSync(join(tmpdir(), "piomio-ahead-repo-"))), "shop");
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
    project = hub.projects.saveWorkflow(project.id, GATED);
    project = hub.projects.saveWorkflow(project.id, JUST_CODE);
    main = hub.store.agentConversation("assistant").id;
  }, 60_000);

  afterAll(async () => {
    await hub?.stop();
  });

  it("a choice with an assumption does not stop the coder; the task holds before it ends, and “as assumed” finishes it", async () => {
    const t = await start("Paint the button", `Paint the button. ${ASK}`, "Code");
    const held = await until(() => (task(t.id).flow?.held ? task(t.id) : undefined), "the flow to hold at its end");
    const [d] = held.flow!.decisions!;
    expect(d).toMatchObject({ id: "d1", question: "Blue or green for the button?", options: ["Blue", "Green"], assume: "Blue", why: "The header is blue", stage: "code" });
    expect(d.checkpoint).toMatch(/^[0-9a-f]{7,40}/);
    expect(d.outcome).toBeUndefined();
    // The coder was told to go on, and its node passed: nothing waited for the person meanwhile.
    expect(held.flow!.jobs.code.status).toBe("passed");
    expect(notes(held)).toContain("go on now with your assumption");
    expect(held).toMatchObject({ status: "waiting_input" });
    expect(held.question).toMatch(/1 choice I made for you waits/);
    expect(notes(held)).toContain("A choice for you: Blue or green for the button? — going on with “Blue” meanwhile.");

    // In "Waiting for you": the decision itself (with the assumption) and the task that holds for it.
    const items = hub.attention.list().filter((i) => i.taskId === t.id);
    expect(items.find((i) => i.kind === "decision")).toMatchObject({ title: "Blue or green for the button?", options: ["Blue", "Green"], decision: { id: "d1", assumed: "Blue" }, path: `/projects/${project.id}/${t.id}` });
    expect(items.find((i) => i.kind === "task")).toMatchObject({ held: true });

    await hub.runner.flows.answer(t.id, "d1", "blue");
    const done = await until(() => (task(t.id).status === "done" ? task(t.id) : undefined), "the task to end");
    expect(done.flow!.decisions![0]).toMatchObject({ outcome: "confirmed", answer: "blue" });
    expect(done.flow!.round).toBe(0);
    expect(notes(done)).toContain("“Blue”, as assumed.");
    expect(hub.attention.list().filter((i) => i.taskId === t.id)).toEqual([]);
    // Where the time went: it worked, it waited for the person at the end, and the work with the choice open is told apart.
    expect(done.flow!.ledger!.workMs).toBeGreaterThan(0);
    expect(done.flow!.ledger!.personMs).toBeGreaterThan(0);
    expect(done.flow!.ledger!.aheadMs).toBeGreaterThan(0);
    expect(done.flow!.ledger!.aheadMs).toBeLessThanOrEqual(done.flow!.ledger!.workMs);
  });

  it("another answer sends the work back from the checkpoint without taking a round; the next pass ends the task", async () => {
    const t = await start("Paint the footer", `Paint the footer. ${ASK}`, "Code");
    await until(() => task(t.id).flow?.held, "the flow to hold");
    const before = hub.store.listMessages(t.conversationId, { limit: 200 }).length;
    await hub.runner.flows.answer(t.id, "d1", "Green");
    const done = await until(() => (task(t.id).status === "done" ? task(t.id) : undefined), "the task to end after the rework");
    expect(done.flow!.decisions![0]).toMatchObject({ outcome: "changed", answer: "Green" });
    expect(done.flow!.round).toBe(0);
    expect(done.flow!.jobs.code.attempts).toBe(2);
    const after = hub.store.listMessages(t.conversationId, { limit: 200 }).slice(before);
    const told = after.map(textOf).join("\n");
    expect(told).toContain("you chose “Green” instead of “Blue”");
    expect(told).toContain("Their answer: Green");
    expect(told).toMatch(/You asked at commit [0-9a-f]{7,40}/);
    expect(done.flow!.held).toBeUndefined();
  });

  it("“approve” on a task that holds confirms every open choice", async () => {
    const t = await start("Paint the menu", `Paint the menu. ${ASK}`, "Code");
    await until(() => task(t.id).flow?.held, "the flow to hold");
    await hub.runner.flows.act(t.id, "approve");
    const done = await until(() => (task(t.id).status === "done" ? task(t.id) : undefined), "the task to end");
    expect(done.flow!.decisions![0]).toMatchObject({ outcome: "confirmed", answer: "Blue" });
  });

  const endReviewOf = (id: string) => {
    const rid = task(id).flow?.endReview?.reviewId;
    return rid ? hub.reviews.get(rid) : undefined;
  };

  it("with no delivery stage the person's check at the end is the boundary: accepting the page confirms the open choice", async () => {
    const t = await start("Paint the cart", `Paint the cart. ${ASK}`, "Just code");
    // No second stop before the page: the choice is open, so the check is wanted though no file changed.
    const r = await until(() => endReviewOf(t.id), "the end review");
    const waits = await until(() => (task(t.id).status === "waiting_input" ? task(t.id) : undefined), "waiting for the person");
    expect(waits.flow!.held).toBeUndefined();
    expect(waits.flow!.endReview).toMatchObject({ required: true });
    expect(waits.flow!.decisions![0].outcome).toBeUndefined();
    expect(hub.attention.list().find((i) => i.taskId === t.id && i.kind === "decision")).toMatchObject({ decision: { id: "d1", assumed: "Blue" } });
    await hub.runner.flows.answerReview(r.id, "accept", { by: "user" });
    const done = await until(() => (task(t.id).status === "done" ? task(t.id) : undefined), "the task to end");
    expect(done.flow!.decisions![0]).toMatchObject({ outcome: "confirmed", answer: "Blue" });
    expect(notes(done)).toContain("“Blue”, as assumed.");
    expect(hub.attention.list().filter((i) => i.taskId === t.id)).toEqual([]);
  });

  it("another answer while the page at the end is open closes the page and sends the work back", async () => {
    const t = await start("Paint the list", `Paint the list. ${ASK}`, "Just code");
    const r = await until(() => endReviewOf(t.id), "the end review");
    await until(() => task(t.id).status === "waiting_input", "waiting for the person");
    await hub.runner.flows.answer(t.id, "d1", "Green");
    const done = await until(() => (task(t.id).status === "done" ? task(t.id) : undefined), "the task to end after the rework");
    expect(hub.reviews.get(r.id)!.status).toBe("closed");
    expect(done.flow!.decisions![0]).toMatchObject({ outcome: "changed", answer: "Green" });
    expect(done.flow!.jobs.code.attempts).toBe(2);
    expect(done.flow!.round).toBe(0);
  });

  it("in the chat: an agent sees the open decision and answers it only with the person's own words", async () => {
    const t = await start("Paint the tabs", `Paint the tabs. ${ASK}`, "Code");
    await until(() => task(t.id).flow?.held, "the flow to hold");
    await until(() => !hub.runner.isRunning(main), "the dialog to be idle");
    const session = hub.store.createSession({ conversationId: main, agentId: "assistant", brainRef: "fake@local", background: false }).row.id;
    const list = JSON.stringify(await hub.gateway.call(session, "project_tasks", { project: "Shop" }));
    expect(list).toContain("HOLDS before delivery for 1 open decision");
    expect(list).toContain("d1 “Blue or green for the button?” assumed “Blue”");
    // Words the person never wrote are no answer.
    const refused = await hub.gateway.call(session, "project_task_decide", { task: t.id, decision: "d1", answer: "Green", asked: "make it green" });
    expect(refused.isError).toBe(true);
    expect(task(t.id).flow!.decisions![0].outcome).toBeUndefined();
    hub.store.addMessage({ conversationId: main, role: "user", parts: [{ type: "text", text: "For the tabs task: blue is fine" }], status: "complete" });
    const ok = await hub.gateway.call(session, "project_task_decide", { task: t.id, decision: "d1", asked: "blue is fine" });
    expect(ok.isError).toBeFalsy();
    const done = await until(() => (task(t.id).status === "done" ? task(t.id) : undefined), "the task to end");
    expect(done.flow!.decisions![0]).toMatchObject({ outcome: "confirmed" });
  });

  it("behind a waiting gate the scripts run ahead: their result is on the gate's card, and approving goes straight through", async () => {
    const t = await start("Rename the logo", "Rename the logo.", "Gate, then checks");
    await until(() => task(t.id).flow?.jobs.look?.status === "waiting", "the gate");
    const ran = await until(() => (task(t.id).flow?.jobs.make?.status === "passed" ? task(t.id) : undefined), "the script to pass ahead of the gate");
    expect(ran.flow!.jobs.make.ahead).toBe(true);
    expect(ran.flow!.at).toBe(1);
    expect(ran.status).toBe("waiting_input");
    // Ship is the boundary: it does not start before the gate.
    expect(ran.flow!.jobs.ship.status).toBe("pending");
    const card = hub.attention.list().find((i) => i.taskId === t.id && i.kind === "task");
    expect(card).toMatchObject({ gate: true, evidence: [{ label: expect.any(String), status: "passed" }] });

    await hub.runner.flows.act(t.id, "approve");
    const done = await until(() => (task(t.id).status === "done" ? task(t.id) : undefined), "the task to end");
    // The script was not run a second time.
    expect(done.flow!.jobs.make).toMatchObject({ status: "passed", attempts: 1 });
    expect(done.flow!.jobs.make.ahead).toBeUndefined();
    expect(done.flow!.jobs.ship.status).toBe("passed");
  });

  it("approving at a decision stage after the last change confirms the open choice: delivery does not stop for it again", async () => {
    const t = await start("Rename the cart", `Rename the cart. ${ASK}`, "Gate, then checks");
    await until(() => task(t.id).flow?.jobs.look?.status === "waiting", "the gate");
    expect(task(t.id).flow!.decisions![0].outcome).toBeUndefined();
    await hub.runner.flows.act(t.id, "approve");
    const done = await until(() => (task(t.id).status === "done" ? task(t.id) : undefined), "the task to end");
    expect(done.flow!.decisions![0]).toMatchObject({ outcome: "confirmed", answer: "Blue" });
    expect(done.flow!.jobs.ship.status).toBe("passed");
    expect(notes(done)).not.toContain("waits for your word");
  });

  it("words at the gate send the work back: what ran ahead is dropped and runs again after the next pass", async () => {
    const t = await start("Rename the footer", "Rename the footer.", "Gate, then checks");
    await until(() => task(t.id).flow?.jobs.make?.status === "passed", "the script to pass ahead");
    await hub.runner.flows.act(t.id, "rework", { note: "Smaller, please" });
    await until(() => task(t.id).flow?.round === 1 && task(t.id).flow?.jobs.look?.status === "waiting", "the gate again");
    const again = await until(() => (task(t.id).flow?.jobs.make?.status === "passed" && task(t.id).flow!.jobs.make.attempts === 2 ? task(t.id) : undefined), "the script to run ahead again");
    expect(again.flow!.jobs.make.ahead).toBe(true);
    await hub.runner.flows.act(t.id, "finish");
  });

  it("a project that turns it off: the question waits for an answer as before, and nothing runs ahead of a gate", async () => {
    project = hub.projects.update(project.id, { meta: { ...project.meta, ahead: "off" } });
    const t = await start("Paint the sidebar", `Paint the sidebar. ${ASK}`, "Code");
    const asked = await until(() => (task(t.id).question ? task(t.id) : undefined), "the question");
    expect(asked.flow!.decisions).toBeUndefined();
    expect(asked.question).toBe("Blue or green for the button?");
    await hub.runner.cancelTask(t.id);

    const g = await start("Rename the header", "Rename the header.", "Gate, then checks");
    await until(() => task(g.id).flow?.jobs.look?.status === "waiting", "the gate");
    await sleep(700);
    expect(task(g.id).flow!.jobs.make.status).toBe("pending");
    await hub.runner.flows.act(g.id, "finish");
    project = hub.projects.update(project.id, { meta: { ...project.meta, ahead: "checks" } });
  });
});
