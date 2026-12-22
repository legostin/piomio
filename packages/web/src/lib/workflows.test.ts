import { describe, expect, it } from "vitest";
import { validateWorkflow, type Workflow, type WorkflowRun } from "@piomio/shared/workflows";
import {
  blankWorkflow,
  cleanWorkflow,
  commit,
  diffIsEmpty,
  diffWorkflows,
  failingLines,
  formatCost,
  totalCost,
  focusNode,
  historyOf,
  insertNode,
  insertStage,
  jobSeconds,
  moveNode,
  moveStage,
  newNode,
  patchNode,
  patchStage,
  problemsOf,
  redo,
  removeNode,
  removeStage,
  runPosition,
  shipSteps,
  shipWaitsForYes,
  shortDuration,
  splitNode,
  stageStatus,
  undo,
  uniqueId,
} from "./workflows";

const classic: Workflow = {
  id: "classic",
  name: "Classic",
  maxRounds: 3,
  stages: [
    { id: "code", nodes: [{ id: "code", kind: "code", thinking: { brain: "claude-code", model: "opus", effort: "high" } }] },
    { id: "review", nodes: [{ id: "review", kind: "review", thinking: { brain: "codex" } }] },
    { id: "checks", nodes: [{ id: "checks", kind: "run", commands: ["test"] }] },
    { id: "you", nodes: [{ id: "you", kind: "gate" }] },
    { id: "ship", nodes: [{ id: "ship", kind: "ship", ship: { pr: true, waitCi: true, merge: true, method: "squash" } }] },
  ],
};

const run = (over: Partial<WorkflowRun> = {}): WorkflowRun => ({
  workflowId: "classic",
  name: "Classic",
  stages: classic.stages,
  at: 0,
  round: 0,
  maxRounds: 3,
  jobs: {},
  ...over,
});

describe("stage status", () => {
  const two = { id: "review", nodes: [{ id: "a", kind: "review" as const }, { id: "b", kind: "review" as const, allowFailure: true }] };
  it("is pending with nothing started and running once one node is through", () => {
    expect(stageStatus(two, {})).toBe("pending");
    expect(stageStatus(two, { a: { status: "passed", attempts: 1 } })).toBe("running");
  });
  it("is red only for a failure that counts", () => {
    expect(stageStatus(two, { a: { status: "passed", attempts: 1 }, b: { status: "failed", attempts: 1 } })).toBe("passed");
    expect(stageStatus(two, { a: { status: "failed", attempts: 1 }, b: { status: "running", attempts: 1 } })).toBe("failed");
  });
  it("puts waiting before running, and all skipped dims it", () => {
    expect(stageStatus(two, { a: { status: "waiting", attempts: 1 }, b: { status: "running", attempts: 1 } })).toBe("waiting");
    expect(stageStatus(two, { a: { status: "skipped", attempts: 0 }, b: { status: "skipped", attempts: 0 } })).toBe("skipped");
  });
});

describe("run position and focus", () => {
  it("names the current stage and how it stands", () => {
    const r = run({ at: 1, jobs: { code: { status: "passed", attempts: 1 }, review: { status: "running", attempts: 1 } } });
    expect(runPosition(r)).toMatchObject({ index: 1, finished: false, status: "running" });
    expect(runPosition(r).stage?.id).toBe("review");
    expect(focusNode(r)).toBe("review");
  });
  it("a stopped run waits for the person", () => {
    expect(runPosition(run({ at: 4, stopped: "CI timed out", jobs: { ship: { status: "pending", attempts: 1 } } })).status).toBe("waiting");
  });
  it("focuses the failed node over the current one", () => {
    const r = run({ at: 4, jobs: { checks: { status: "failed", attempts: 1 }, ship: { status: "pending", attempts: 0 } } });
    expect(focusNode(r)).toBe("checks");
  });
  it("a finished run opens the code node", () => {
    const r = run({ at: 5 });
    expect(runPosition(r)).toMatchObject({ finished: true, index: 4 });
    expect(focusNode(r)).toBe("code");
  });
});

describe("timings and logs", () => {
  it("counts a job's seconds, still going or ended", () => {
    const now = Date.parse("2026-12-06T10:00:30Z");
    expect(jobSeconds({ status: "running", attempts: 1, startedAt: "2026-12-06T10:00:00Z" }, now)).toBe(30);
    expect(jobSeconds({ status: "passed", attempts: 1, startedAt: "2026-12-06T09:58:00Z", endedAt: "2026-12-06T10:00:05Z" }, now)).toBe(125);
    expect(jobSeconds({ status: "pending", attempts: 0 })).toBeUndefined();
    expect([shortDuration(4), shortDuration(125), shortDuration(4320)]).toEqual(["4s", "2m 05s", "1h 12m"]);
  });
  it("takes the failing lines, not the all-clear ones", () => {
    const log = ["> vitest run", " ✓ src/a.test.ts (3)", " ✗ src/b.test.ts > adds", "AssertionError: expected 2 to be 3", "Tests  1 failed | 3 passed", "0 errors", "npm ERR! code 1"].join("\n");
    expect(failingLines(log)).toEqual([" ✗ src/b.test.ts > adds", "AssertionError: expected 2 to be 3", "Tests  1 failed | 3 passed", "npm ERR! code 1"]);
    expect(failingLines(undefined)).toEqual([]);
  });
});

describe("diff of a proposal", () => {
  it("marks added, removed and changed nodes, removed ones where they were", () => {
    const after: Workflow = {
      ...classic,
      stages: [
        { id: "code", nodes: [{ id: "code", kind: "code", thinking: { brain: "claude-code", model: "opus", effort: "xhigh" } }] },
        { id: "lint", nodes: [{ id: "lint", kind: "run", commands: ["lint"] }] },
        { id: "review", nodes: [{ id: "review", kind: "review", thinking: { brain: "codex" } }, { id: "review-2", kind: "review" }] },
        { id: "checks", nodes: [{ id: "checks", kind: "run", commands: ["test"] }] },
        { id: "ship", nodes: [{ id: "ship", kind: "ship", ship: { pr: true, waitCi: true, merge: true, method: "squash" } }] },
      ],
    };
    const d = diffWorkflows(classic, after);
    expect(d.stages.map((s) => `${s.stage.id}:${s.mark ?? "-"}`)).toEqual(["code:-", "lint:added", "review:-", "checks:-", "you:removed", "ship:-"]);
    expect(d.stages[0].nodes[0]).toMatchObject({ mark: "changed", fields: ["thinking"] });
    expect(d.stages[2].nodes.map((n) => n.mark)).toEqual([undefined, "added"]);
    expect(d.stages[4].nodes).toEqual([{ node: { id: "you", kind: "gate" }, mark: "removed" }]);
    expect([d.added, d.removed, d.changed]).toEqual([2, 1, 1]);
    expect(diffIsEmpty(d)).toBe(false);
  });
  it("a node moved to another stage is changed, not removed", () => {
    const after: Workflow = { ...classic, stages: [{ id: "code", nodes: [classic.stages[0].nodes[0], classic.stages[1].nodes[0]] }, ...classic.stages.slice(2)] };
    const d = diffWorkflows(classic, after);
    expect(d.stages.find((s) => s.stage.id === "review")).toMatchObject({ mark: "removed", nodes: [] });
    expect(d.stages[0].nodes[1]).toMatchObject({ mark: "changed", fields: ["stage"] });
    expect(d.removed).toBe(0);
  });
  it("sees the same workflow as no change, and meta changes", () => {
    expect(diffIsEmpty(diffWorkflows(classic, structuredClone(classic)))).toBe(true);
    expect(diffWorkflows(classic, { ...classic, maxRounds: 5, name: "CI" }).meta).toEqual(["name", "maxRounds"]);
    expect(diffWorkflows(undefined, classic).added).toBe(5);
  });
});

describe("ship steps", () => {
  const ship = classic.stages[4].nodes[0];
  it("are what its options mean until the run reports its own", () => {
    expect(shipSteps(ship, undefined, true).map((s) => s.id)).toEqual(["commit", "push", "pr", "ci", "merge"]);
    expect(shipSteps({ id: "s", kind: "ship" }, undefined, false).map((s) => s.id)).toEqual(["commit", "merge"]);
    expect(shipSteps({ id: "s", kind: "ship", ship: { pr: true, waitCi: false, merge: false } }, undefined, true).map((s) => s.id)).toEqual(["commit", "push", "pr"]);
    const steps = [{ id: "push" as const, status: "passed" as const }];
    expect(shipSteps(ship, { status: "running", attempts: 1, steps }, true)).toBe(steps);
  });

  it("ask for the person's yes only while the node waits: the card's id stays on the job after the answer", () => {
    expect(shipWaitsForYes(ship, { status: "waiting", approvalId: "ap_1" })).toBe(true);
    expect(shipWaitsForYes(ship, { status: "running", approvalId: "ap_1" })).toBe(false);
    expect(shipWaitsForYes(ship, { status: "passed", approvalId: "ap_1" })).toBe(false);
    expect(shipWaitsForYes(ship, { status: "waiting" })).toBe(false);
    expect(shipWaitsForYes({ kind: "gate" }, { status: "waiting", approvalId: "ap_1" })).toBe(false);
  });
});

describe("builder edits", () => {
  it("makes ids the hub accepts and keeps them unique", () => {
    expect(uniqueId(["review"], "review")).toBe("review-2");
    expect(uniqueId(["review", "review-2"], "Review")).toBe("review-3");
    expect(uniqueId([], "\u0420\u0435\u0432\u044c\u044e!")).toBe("step");
    expect(uniqueId([], "x".repeat(40))).toHaveLength(28);
  });
  it("fills what a new node needs", () => {
    expect(newNode(classic, "run", { run: { dev: "npm run dev", test: "npm test" } })).toEqual({ id: "run", kind: "run", commands: ["test"] });
    expect(newNode(classic, "ship", { remote: false })).toEqual({ id: "ship-2", kind: "ship", ship: { pr: false, waitCi: false, merge: true } });
    expect(newNode(classic, "review")).toEqual({ id: "review-2", kind: "review" });
  });
  it("adds a stage between two and a parallel node in one", () => {
    const a = insertStage(classic, 1, "run", { run: { test: "npm test" } });
    expect(a.workflow.stages.map((s) => s.id)).toEqual(["code", "run", "review", "checks", "you", "ship"]);
    expect(a.node).toBe("run");
    const b = insertNode(a.workflow, 2, "review");
    expect(b.workflow.stages[2].nodes.map((n) => n.id)).toEqual(["review", "review-2"]);
    expect(validateWorkflow(b.workflow, { remote: true })).toEqual([]);
  });
  it("removes a node with its emptied stage and the onFail marks pointing there", () => {
    const w = patchNode(classic, "checks", { onFail: "review" });
    const out = removeNode(w, "review");
    expect(out.stages.map((s) => s.id)).toEqual(["code", "checks", "you", "ship"]);
    expect(out.stages[1].nodes[0]).toEqual({ id: "checks", kind: "run", commands: ["test"] });
    expect(removeStage(classic, 0).stages).toHaveLength(4);
  });
  it("moves stages and nodes", () => {
    expect(moveStage(classic, 1, 0).stages.map((s) => s.id)).toEqual(["review", "code", "checks", "you", "ship"]);
    const joined = moveNode(classic, "review", 0, 1);
    expect(joined.stages[0].nodes.map((n) => n.id)).toEqual(["code", "review"]);
    expect(joined.stages).toHaveLength(4);
    const split = splitNode(joined, "review", 1);
    expect(split.stages.map((s) => s.nodes.map((n) => n.id).join("+"))).toEqual(["code", "review", "checks", "you", "ship"]);
    // A node alone in its stage moves with its stage.
    expect(splitNode(classic, "ship", 0).stages[0].id).toBe("ship");
  });
  it("patches nodes and stages; a kind change drops the old kind's fields", () => {
    const w = patchNode(classic, "review", { title: "Codex review", prompt: "" });
    expect(w.stages[1].nodes[0]).toEqual({ id: "review", kind: "review", title: "Codex review", thinking: { brain: "codex" } });
    expect(patchNode(classic, "review", { kind: "gate" }).stages[1].nodes[0]).toEqual({ id: "review", kind: "gate" });
    expect(patchNode(classic, "ship", { kind: "run" }).stages[4].nodes[0]).toEqual({ id: "ship", kind: "run" });
    expect(patchStage(classic, 1, { title: "Eyes" }).stages[1].title).toBe("Eyes");
    expect(patchStage(patchStage(classic, 1, { title: "Eyes" }), 1, { title: " " }).stages[1]).not.toHaveProperty("title");
  });
  it("cleans what goes to the hub", () => {
    const w: Workflow = {
      ...blankWorkflow(" Mine "),
      description: "  ",
      stages: [{ id: "a", title: " ", nodes: [{ id: "a", kind: "run", title: " ", commands: ["test", " "], allowFailure: false, thinking: { effort: "" } }] }],
    };
    expect(cleanWorkflow(w)).toEqual({ id: "", name: "Mine", maxRounds: 3, stages: [{ id: "a", nodes: [{ id: "a", kind: "run", commands: ["test"] }] }] });
  });
  it("finds a stage's own problems apart from its nodes'", () => {
    const list = [{ stage: "a", key: "emptyStage" as const }, { stage: "a", node: "x", key: "alone" as const }];
    expect(problemsOf(list, "a")).toEqual([list[0]]);
    expect(problemsOf(list, "a", "x")).toEqual([list[1]]);
  });
});

describe("undo", () => {
  it("steps back and forth, joining keystrokes in one field", () => {
    let h = historyOf(1);
    h = commit(h, 2);
    h = commit(h, 3, "title:a");
    h = commit(h, 4, "title:a");
    expect(h.past).toEqual([1, 2]);
    h = undo(h);
    expect(h.present).toBe(2);
    h = redo(h);
    expect(h.present).toBe(4);
    h = undo(undo(h));
    expect(h.present).toBe(1);
    h = commit(h, 9);
    expect(h.future).toEqual([]);
    expect(undo(historyOf(0))).toEqual(historyOf(0));
  });
});

describe("cost", () => {
  it("reads dollars first, tokens otherwise, and adds a run up", () => {
    expect(formatCost({ usd: 0.4166 })).toBe("$0.42");
    expect(formatCost({ usd: 0.004, tokens: 900 })).toBe("<$0.01");
    expect(formatCost({ tokens: 38_400 })).toBe("38k tok");
    expect(formatCost(undefined)).toBeUndefined();
    const jobs = {
      a: { status: "passed" as const, attempts: 1, cost: { usd: 0.2, tokens: 1000 } },
      b: { status: "passed" as const, attempts: 1, cost: { tokens: 500 } },
      c: { status: "pending" as const, attempts: 0 },
    };
    expect(totalCost(jobs)).toEqual({ usd: 0.2, tokens: 1500 });
    expect(totalCost({})).toBeUndefined();
  });
});
