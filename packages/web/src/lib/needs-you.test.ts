import { describe, expect, it } from "vitest";
import type { FlowCriterion, FlowDecision, WorkflowRun } from "@piomio/shared/workflows";
import { budgetState, needs } from "./needs-you";

const run = (over: Partial<WorkflowRun> = {}): WorkflowRun => ({ workflowId: "w", name: "Quick", stages: [], at: 0, round: 0, maxRounds: 3, jobs: {}, ...over });
const task = (over: Partial<WorkflowRun> = {}, status = "running") => ({ status, flow: run(over) });
const decision = (id: string, over: Partial<FlowDecision> = {}): FlowDecision => ({ id, question: "Blue or green?", assume: "Blue", stage: "code", askedAt: "2026-12-20T10:00:00.000Z", ...over });
const shown: FlowCriterion = { id: "c1", text: "the tests pass", proof: { kind: "checked", how: "npm test", at: "2026-12-20T10:05:00.000Z" } };
const unshown: FlowCriterion = { id: "c2", text: "the footer shows the year" };
const kinds = (list: ReturnType<typeof needs>) => list.map((n) => `${n.kind}${n.asks ? "!" : ""}`);

describe("needs", () => {
  it("is empty for a task with nothing for the person, and for one with no workflow", () => {
    expect(needs(task())).toEqual([]);
    expect(needs({ status: "running" })).toEqual([]);
    expect(needs(task({ decisions: [decision("d1", { outcome: "confirmed" })], criteria: [], overlap: [] }))).toEqual([]);
  });

  it("lists what only tells in a fixed order, none of it asking", () => {
    const t = task({ decisions: [decision("d1")], criteria: [shown], budget: { usd: 4 }, overlap: [{ taskId: "t2", files: ["a.ts"] }] });
    expect(kinds(needs(t))).toEqual(["decisions", "criteria", "budget", "overlap"]);
  });

  it("puts what the task waits on first", () => {
    const t = task({ criteria: [shown], budget: { usd: 4, paused: true, cap: 4, spent: 4.02 }, overlap: [{ taskId: "t2", files: ["a.ts"] }] }, "waiting_input");
    expect(kinds(needs(t))).toEqual(["budget!", "criteria", "overlap"]);
  });

  it("asks for the open choices and the lines without proof only once the task holds for them", () => {
    const open = { decisions: [decision("d1")], criteria: [shown, unshown] };
    expect(kinds(needs(task(open)))).toEqual(["decisions", "criteria"]);
    expect(kinds(needs(task({ ...open, held: true })))).toEqual(["decisions!", "criteria!"]);
    // Held for a choice alone: every line of "done" has its proof.
    expect(kinds(needs(task({ decisions: [decision("d1")], criteria: [shown], held: true })))).toEqual(["decisions!", "criteria"]);
    // A line the person let go asks nothing.
    expect(kinds(needs(task({ criteria: [{ ...unshown, waived: true }], held: true })))).toEqual(["criteria"]);
  });

  it("takes the project's budget when the task has none of its own", () => {
    expect(kinds(needs(task(), 5))).toEqual(["budget"]);
    expect(needs(task())).toEqual([]);
  });

  it("drops an overlap once the task is over, and keeps what done meant", () => {
    const t = { criteria: [shown], overlap: [{ taskId: "t2", files: ["a.ts"] }] };
    expect(kinds(needs(task(t, "done")))).toEqual(["criteria"]);
    expect(kinds(needs(task(t, "cancelled")))).toEqual(["criteria"]);
    expect(kinds(needs(task(t, "failed")))).toEqual(["criteria", "overlap"]);
  });

  it("lists only the kinds a place asks for", () => {
    const t = task({ decisions: [decision("d1")], criteria: [shown], budget: { usd: 4, paused: true, cap: 4, spent: 4 }, overlap: [{ taskId: "t2", files: ["a.ts"] }] });
    expect(kinds(needs(t, undefined, ["decisions", "criteria"]))).toEqual(["decisions", "criteria"]);
    expect(needs(task({ budget: { usd: 4 } }), undefined, ["decisions", "criteria"])).toEqual([]);
  });
});

describe("budgetState", () => {
  it("is nothing without a budget", () => {
    expect(budgetState(task())).toBeUndefined();
    expect(budgetState({ status: "running" }, 5)).toBeUndefined();
  });

  it("counts what the jobs spent against the cap and what the person added", () => {
    const t = task({ budget: { usd: 4, extended: 4 }, jobs: { code: { status: "running", attempts: 1, cost: { usd: 2.5 } }, review: { status: "passed", attempts: 1, cost: { usd: 1 } } } });
    expect(budgetState(t)).toEqual({ cap: 8, spent: 3.5, paused: false });
    expect(budgetState(task(), 5)).toEqual({ cap: 5, spent: 0, paused: false });
  });

  it("shows the stop's own numbers while the task waits at its cap", () => {
    const t = task({ budget: { usd: 4, paused: true, cap: 4, spent: 4.02 }, jobs: { code: { status: "running", attempts: 1, cost: { usd: 9 } } } });
    expect(budgetState(t)).toEqual({ cap: 4, spent: 4.02, paused: true });
  });

  it("no longer asks once the task is over", () => {
    const b = { budget: { usd: 4, paused: true as const, cap: 4, spent: 4.02 } };
    expect(budgetState(task(b, "done"))?.paused).toBe(false);
    expect(budgetState(task(b, "cancelled"))?.paused).toBe(false);
  });
});
