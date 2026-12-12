import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AttentionItem, EvidenceContent, Review, Task, UiEvent } from "@piomio/shared";
import { openDecisions, type Workflow } from "@piomio/shared/workflows";
import { contentFor } from "../content";
import { Agents } from "../director/agents";
import { Clock } from "../director/clock";
import { GATE_TASK_ID, gateJustReached } from "../projects";
import { atGate, classicCi, codeNode, pass, startTask, type TaskSpec } from "../scenarios/flow-kit";
import { makeWorld } from "../world";
import { DemoHub } from "./hub";
import { registerRoutes } from "./routes";

function demo() {
  const hub = new DemoHub(makeWorld(contentFor("en")));
  registerRoutes(hub, "not in the demo");
  const call = async (method: string, path: string, body?: unknown) => hub.handle(method, new URL(path, "http://demo"), body);
  const task = () => hub.flows.task(GATE_TASK_ID)!;
  return { hub, call, task };
}

describe("the demo hub's project task at its gate", () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());

  it("stands at the gate with the coder's choice, what done means and the checks that ran ahead", () => {
    const { task } = demo();
    const f = task().flow!;
    expect(task().status).toBe("waiting_input");
    expect(f.stages[f.at].nodes[0].kind).toBe("gate");
    expect(f.jobs.you.status).toBe("waiting");
    expect(f.jobs.checks).toMatchObject({ status: "passed", ahead: true });
    expect(openDecisions(f)).toHaveLength(1);
    expect(openDecisions(f)[0].assume).toBe(openDecisions(f)[0].options?.[0]);
    expect(f.criteria?.map((c) => c.proof?.kind)).toEqual(["checked", "claimed"]);
    expect(f.criteria?.[0].proof?.command).toBeTruthy();
  });

  it("keeps the coder's pick, passes the gate and delivers up to the merge", async () => {
    const { hub, call, task } = demo();
    const seen: Task["status"][] = [];
    const heard = hub.emit.bind(hub);
    hub.emit = (e: UiEvent) => {
      if (e.type === "task.updated" && e.data.id === GATE_TASK_ID) seen.push(e.data.status);
      heard(e);
    };
    const notes = () => hub.world.messages[task().conversationId].filter((m) => m.role === "system").length;
    const before = notes();

    const kept = await call("POST", `/api/tasks/${GATE_TASK_ID}/decisions/d1`, {});
    expect(kept.status).toBe(200);
    expect(task().flow!.decisions![0]).toMatchObject({ outcome: "confirmed", answer: "With VAT" });
    expect(notes()).toBe(before + 1);
    // Still at the gate: a choice kept is not the gate passed.
    expect(task().status).toBe("waiting_input");

    const approved = await call("POST", `/api/tasks/${GATE_TASK_ID}/flow`, { action: "approve", node: "you" });
    expect(approved.status).toBe(200);
    const f = task().flow!;
    expect(f.jobs.you.status).toBe("passed");
    // What ran ahead counts at once; before delivery the hub runs the checks of what done means again.
    expect(f.proving).toBe(true);
    expect(task().status).toBe("running");

    await vi.runAllTimersAsync();
    expect(task()).toMatchObject({ status: "done", result: "Merged as #42" });
    expect(f.at).toBe(f.stages.length);
    expect(f.proved).toBe(true);
    expect(f.pr?.number).toBe(42);
    expect(f.jobs.ship.steps?.map((s) => `${s.id}:${s.status}`)).toEqual(["commit:passed", "push:passed", "pr:passed", "merge:passed"]);
    expect(seen.at(-1)).toBe("done");
  });

  it("keeps the open choice as assumed when the gate is approved first", async () => {
    const { hub, call, task } = demo();
    const notes = () => hub.world.messages[task().conversationId].filter((m) => m.role === "system").length;
    const before = notes();
    await call("POST", `/api/tasks/${GATE_TASK_ID}/flow`, { action: "approve" });
    expect(task().flow!.decisions![0]).toMatchObject({ outcome: "confirmed", answer: "With VAT" });
    expect(notes()).toBe(before + 1);
    expect((await call("POST", `/api/tasks/${GATE_TASK_ID}/decisions/all`, {})).status).toBe(409);
    await vi.runAllTimersAsync();
    expect(task().status).toBe("done");
  });

  it("waits for the checks behind the gate when they are still running", async () => {
    const { hub, call, task } = demo();
    gateJustReached(hub.world.projects);
    expect(task().flow!.jobs.checks.status).toBe("running");
    await call("POST", `/api/tasks/${GATE_TASK_ID}/decisions/d1`, { answer: "with vat" });
    await call("POST", `/api/tasks/${GATE_TASK_ID}/flow`, { action: "approve" });
    await vi.runAllTimersAsync();
    expect(task().status).toBe("running");
    expect(task().flow!.jobs.ship).toBeUndefined();

    hub.flows.finish(GATE_TASK_ID, "checks", { summary: "ok" });
    await vi.runAllTimersAsync();
    expect(task().status).toBe("done");
  });

  it("refuses what the demo does not act out", async () => {
    const { call, task } = demo();
    expect((await call("POST", `/api/tasks/${GATE_TASK_ID}/decisions/d1`, { answer: "Without VAT" })).status).toBe(409);
    expect((await call("POST", `/api/tasks/${GATE_TASK_ID}/flow`, { action: "rework", note: "again" })).status).toBe(409);
    expect((await call("POST", "/api/tasks/task_signin/flow", { action: "approve" })).status).toBe(409);
    expect(openDecisions(task().flow)).toHaveLength(1);
    expect(task().flow!.jobs.you.status).toBe("waiting");
    expect(await call("GET", `/api/tasks/${GATE_TASK_ID}/reviews`)).toMatchObject({ status: 200, body: [] });
  });
});

/** The chapters that play a worked example start their own tasks (scenarios/flow-kit.ts); the hub's side is checked here. */
describe("the demo hub's tasks the flows' chapters start", () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());

  function started(spec: Partial<TaskSpec> = {}, workflow = classicCi("Classic CI")) {
    const d = demo();
    const h = new Agents(d.hub, new Clock(new AbortController().signal));
    const task = startTask(h, { title: "A change", goal: "Make the change", branch: "piomio/a-change", workflow, ...spec });
    const now = () => d.hub.flows.task(task.id)!;
    const waits = async () => ((await d.call("GET", "/api/attention")).body as { items: AttentionItem[] }).items.filter((i) => i.taskId === task.id);
    return { ...d, h, task, now, waits };
  }
  const throughReview = (h: Agents, id: string) => {
    pass(h, id, "code", { summary: "written" });
    pass(h, id, "checks", { summary: "exit code 0" });
    pass(h, id, "review", { verdict: "pass" });
  };

  it("waits at the gate with a page to check; accepted, it opens a pull request in each repository and merges them in order", async () => {
    const workflow: Workflow = {
      id: "look",
      name: "My look",
      maxRounds: 3,
      stages: [
        { id: "code", nodes: [codeNode()] },
        { id: "you", nodes: [{ id: "you", kind: "gate" }] },
        { id: "ship", nodes: [{ id: "ship", kind: "ship", ship: { pr: true, waitCi: true, merge: true } }] },
      ],
    };
    const { hub, h, call, task, now, waits } = started({}, workflow);
    hub.world.projects.ship[task.id] = {
      prs: [
        { repo: "api", number: 88, url: "https://example.test/api/88" },
        { repo: "web", number: 131, url: "https://example.test/web/131" },
      ],
    };
    hub.world.projects.words[task.id] = { shipped: "Merged: api, then web" };
    pass(h, task.id, "code", { summary: "written" });
    atGate(h, task.id, 1, "You decide");
    const review = hub.flows.openReview(task.id, "you", { summary: "The change", items: [{ title: "It works", evidence: [{ kind: "diff" }] }] }, [[{ kind: "diff", diff: "+1" } as EvidenceContent]])!;
    const [item] = await waits();
    expect(item).toMatchObject({ kind: "task", gate: true });
    expect(item.path.endsWith(`/review/${review.id}`)).toBe(true);
    expect(((await call("GET", `/api/tasks/${task.id}/reviews`)).body as Review[]).map((r) => r.id)).toEqual([review.id]);
    expect((await call("GET", `/api/reviews/${review.id}/evidence/i1/0`)).body).toMatchObject({ kind: "diff" });

    expect((await call("PATCH", `/api/reviews/${review.id}/items/i1`, { ok: true })).status).toBe(200);
    expect((await call("POST", `/api/reviews/${review.id}/accept`, {})).status).toBe(200);
    expect(now().flow!.jobs.you.status).toBe("passed");
    await vi.runAllTimersAsync();
    const f = now().flow!;
    expect(now().status).toBe("done");
    expect(Object.entries(f.prs ?? {}).map(([repo, p]) => `${repo} #${p.number}`)).toEqual(["api #88", "web #131"]);
    expect(f.merged).toEqual(["api", "web"]);
    expect(await waits()).toEqual([]);
  });

  it("holds a finished task before delivery while a choice is open, and ships once the pick is confirmed", async () => {
    const { hub, h, call, task, now, waits } = started();
    throughReview(h, task.id);
    hub.flows.change(task.id, (t, f) => {
      f.decisions = [{ id: "d1", question: "Which time zone?", options: ["The shop's", "The customer's"], assume: "The shop's", stage: "code", askedAt: new Date().toISOString() }];
      f.held = true;
      t.status = "waiting_input";
      t.question = hub.flows.say("workflow.decisions.held", { n: 1 });
    });
    // The real hub lists both: the task that holds, and the choice itself.
    expect((await waits()).map((i) => i.kind).sort()).toEqual(["decision", "task"]);
    expect((await call("POST", `/api/tasks/${task.id}/decisions/d1`, {})).status).toBe(200);
    expect(now().flow!.held).toBeFalsy();
    await vi.runAllTimersAsync();
    expect(now().status).toBe("done");
    expect(now().flow!.pr?.number).toBeGreaterThan(0);
  });

  it("stops at its budget and goes on for the same amount more", async () => {
    const { hub, call, task, now, waits } = started({ budgetUsd: 4 });
    hub.flows.pause(task.id, 4.02);
    expect(now().question).toBe("Spent $4.02 of the $4 budget. Continue for $4 more, or stop here?");
    expect((await waits())[0].budget).toEqual({ spent: 4.02, cap: 4, step: 4 });
    expect((await call("POST", `/api/tasks/${task.id}/budget`, { action: "stop" })).status).not.toBe(200);
    expect((await call("POST", `/api/tasks/${task.id}/budget`, { action: "extend" })).status).toBe(200);
    expect(now()).toMatchObject({ status: "running", flow: { budget: { usd: 4, extended: 4 } } });
    expect(await waits()).toEqual([]);
  });

  it("sends a stopped task back to its coder with the person's words", async () => {
    const { hub, h, call, task, now } = started();
    throughReview(h, task.id);
    hub.flows.change(task.id, (t, f) => {
      f.round = 3;
      f.at = 2;
      f.jobs.review = { status: "failed", attempts: 4, verdict: "changes" };
      f.stopped = hub.flows.say("workflow.roundsUsed", { stage: "Review", summary: "still wrong", n: 3 });
      t.status = "waiting_input";
      t.question = f.stopped;
    });
    const notes = () => hub.world.messages[task.conversationId].filter((m) => m.role === "system");
    const before = notes().length;
    expect((await call("POST", `/api/tasks/${task.id}/flow`, { action: "rework", note: "Take the count from the store" })).status).toBe(200);
    const f = now().flow!;
    expect(now().status).toBe("running");
    expect(f.stopped).toBeUndefined();
    expect(f.at).toBe(0);
    expect(f.jobs.code.status).toBe("running");
    expect(f.jobs.review.status).toBe("pending");
    expect(notes()).toHaveLength(before + 1);
    expect(JSON.stringify(notes().at(-1)!.parts)).toContain("Take the count from the store");
  });

  it("asks before it ships work whose goal came from outside, and delivers after the yes", async () => {
    const { hub, h, call, task, now } = started({ tainted: true });
    throughReview(h, task.id);
    const card = hub.flows.askShip(task.id, 3)!;
    expect(now().status).toBe("waiting_approval");
    expect(now().flow!.jobs.ship).toMatchObject({ status: "waiting", approvalId: card });
    const cards = ((await call("GET", "/api/attention")).body as { items: AttentionItem[] }).items.filter((i) => i.kind === "approval" && i.conversationId === task.conversationId);
    expect(cards.map((i) => i.path)).toEqual([`/projects/${task.projectId}/${task.id}`]);
    expect(now().flow!.pr).toBeUndefined();
    hub.world.approvals.find((a) => a.id === card)!.status = "approved";
    hub.flows.deliver(task.id);
    await vi.runAllTimersAsync();
    expect(now().status).toBe("done");
    expect(now().flow!.pr?.number).toBeGreaterThan(0);
  });
});
