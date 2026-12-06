import { describe, expect, it } from "vitest";
import { validateWorkflow, type Workflow, type WorkflowRun } from "@piomio/shared/workflows";
import {
  blankWorkflow,
  cleanWorkflow,
  commit,
  diffIsEmpty,
  diffWorkflows,
  failingLines,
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
    { id: "pr", nodes: [{ id: "pr", kind: "pr" }] },
    { id: "ci", nodes: [{ id: "ci", kind: "ci" }] },
    { id: "merge", nodes: [{ id: "merge", kind: "merge", method: "squash" }] },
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
    expect(runPosition(run({ at: 3, stopped: "CI timed out", jobs: { ci: { status: "pending", attempts: 1 } } })).status).toBe("waiting");
  });
  it("focuses the failed node over the current one", () => {
    const r = run({ at: 3, jobs: { ci: { status: "failed", attempts: 1 }, merge: { status: "pending", attempts: 0 } } });
    expect(focusNode(r)).toBe("ci");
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
        { id: "checks", nodes: [{ id: "checks", kind: "run", commands: ["test"] }] },
        { id: "review", nodes: [{ id: "review", kind: "review", thinking: { brain: "codex" } }, { id: "review-2", kind: "review" }] },
        { id: "pr", nodes: [{ id: "pr", kind: "pr" }] },
        { id: "merge", nodes: [{ id: "merge", kind: "merge", method: "squash" }] },
      ],
    };
    const d = diffWorkflows(classic, after);
    expect(d.stages.map((s) => `${s.stage.id}:${s.mark ?? "-"}`)).toEqual(["code:-", "checks:added", "review:-", "pr:-", "ci:removed", "merge:-"]);
    expect(d.stages[0].nodes[0]).toMatchObject({ mark: "changed", fields: ["thinking"] });
    expect(d.stages[2].nodes.map((n) => n.mark)).toEqual([undefined, "added"]);
    expect(d.stages[4].nodes).toEqual([{ node: { id: "ci", kind: "ci" }, mark: "removed" }]);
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

describe("builder edits", () => {
  it("makes ids the hub accepts and keeps them unique", () => {
    expect(uniqueId(["review"], "review")).toBe("review-2");
    expect(uniqueId(["review", "review-2"], "Review")).toBe("review-3");
    expect(uniqueId([], "Ревью!")).toBe("step");
    expect(uniqueId([], "x".repeat(40))).toHaveLength(28);
  });
  it("fills what a new node needs", () => {
    expect(newNode(classic, "run", { run: { dev: "npm run dev", test: "npm test" } })).toEqual({ id: "run", kind: "run", commands: ["test"] });
    expect(newNode(classic, "merge")).toEqual({ id: "merge-2", kind: "merge", method: "squash" });
  });
  it("adds a stage between two and a parallel node in one", () => {
    const a = insertStage(classic, 1, "run", { run: { test: "npm test" } });
    expect(a.workflow.stages.map((s) => s.id)).toEqual(["code", "run", "review", "pr", "ci", "merge"]);
    expect(a.node).toBe("run");
    const b = insertNode(a.workflow, 2, "review");
    expect(b.workflow.stages[2].nodes.map((n) => n.id)).toEqual(["review", "review-2"]);
    expect(validateWorkflow(b.workflow, { remote: true })).toEqual([]);
  });
  it("removes a node with its emptied stage and the onFail marks pointing there", () => {
    const w = patchNode(classic, "ci", { onFail: "review" });
    const out = removeNode(w, "review");
    expect(out.stages.map((s) => s.id)).toEqual(["code", "pr", "ci", "merge"]);
    expect(out.stages[2].nodes[0]).toEqual({ id: "ci", kind: "ci" });
    expect(removeStage(classic, 0).stages).toHaveLength(4);
  });
  it("moves stages and nodes", () => {
    expect(moveStage(classic, 1, 0).stages.map((s) => s.id)).toEqual(["review", "code", "pr", "ci", "merge"]);
    const joined = moveNode(classic, "review", 0, 1);
    expect(joined.stages[0].nodes.map((n) => n.id)).toEqual(["code", "review"]);
    expect(joined.stages).toHaveLength(4);
    const split = splitNode(joined, "review", 1);
    expect(split.stages.map((s) => s.nodes.map((n) => n.id).join("+"))).toEqual(["code", "review", "pr", "ci", "merge"]);
    // A node alone in its stage moves with its stage.
    expect(splitNode(classic, "merge", 0).stages[0].id).toBe("merge");
  });
  it("patches nodes and stages; a kind change drops the old kind's fields", () => {
    const w = patchNode(classic, "review", { title: "Codex review", prompt: "" });
    expect(w.stages[1].nodes[0]).toEqual({ id: "review", kind: "review", title: "Codex review", thinking: { brain: "codex" } });
    expect(patchNode(classic, "review", { kind: "gate" }).stages[1].nodes[0]).toEqual({ id: "review", kind: "gate" });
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
