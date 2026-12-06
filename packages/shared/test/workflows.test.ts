import { describe, expect, it } from "vitest";
import { QUICK_WORKFLOW, reworkStage, validateWorkflow, workflowFor, type Workflow } from "../src/workflows.ts";

const wf = (stages: Workflow["stages"], more: Partial<Workflow> = {}): Workflow => ({ id: "w", name: "Flow", maxRounds: 3, stages, ...more });
const keys = (w: Workflow, remote = true) => validateWorkflow(w, { remote }).map((p) => p.key);

describe("validateWorkflow", () => {
  it("passes the person's pipeline: code, review, PR, CI, merge", () => {
    const w = wf([
      { id: "code", nodes: [{ id: "code", kind: "code", thinking: { brain: "claude-code", model: "opus", effort: "high" } }] },
      { id: "review", nodes: [{ id: "review", kind: "review", thinking: { brain: "codex" } }] },
      { id: "ship", nodes: [{ id: "pr", kind: "pr" }] },
      { id: "ci", nodes: [{ id: "ci", kind: "ci" }] },
      { id: "merge", nodes: [{ id: "merge", kind: "merge" }] },
    ]);
    expect(validateWorkflow(w, { remote: true })).toEqual([]);
  });

  it("finds duplicate ids, two writers in a stage and an empty stage", () => {
    const w = wf([
      { id: "a", nodes: [{ id: "x", kind: "code" }, { id: "x", kind: "agent" }] },
      { id: "a", nodes: [] },
    ]);
    expect(keys(w)).toEqual(expect.arrayContaining(["duplicateId", "twoWriters", "emptyStage"]));
  });

  it("keeps pr, ci and merge alone in their stages, after a PR", () => {
    expect(keys(wf([{ id: "a", nodes: [{ id: "c", kind: "code" }] }, { id: "b", nodes: [{ id: "ci", kind: "ci" }] }]))).toContain("needsPr");
    expect(keys(wf([{ id: "a", nodes: [{ id: "p", kind: "pr" }, { id: "r", kind: "run", commands: ["npm test"] }] }]))).toContain("alone");
    expect(keys(wf([{ id: "a", nodes: [{ id: "c", kind: "code" }] }, { id: "b", nodes: [{ id: "m", kind: "merge" }] }]))).toContain("needsPr");
    // Without a remote a merge is local and needs no PR, but a PR cannot be opened.
    expect(keys(wf([{ id: "a", nodes: [{ id: "c", kind: "code" }] }, { id: "b", nodes: [{ id: "m", kind: "merge" }] }]), false)).toEqual([]);
    expect(keys(wf([{ id: "a", nodes: [{ id: "c", kind: "code" }] }, { id: "b", nodes: [{ id: "p", kind: "pr" }] }]), false)).toContain("noRemote");
  });

  it("wants commands on a run node and a known earlier stage in onFail", () => {
    expect(keys(wf([{ id: "a", nodes: [{ id: "r", kind: "run", commands: [] }] }]))).toContain("noCommands");
    expect(keys(wf([{ id: "a", nodes: [{ id: "c", kind: "code", onFail: "b" }] }, { id: "b", nodes: [{ id: "r", kind: "run", commands: ["x"] }] }]))).toContain("badOnFail");
    expect(keys(wf([{ id: "a", nodes: [{ id: "c", kind: "code" }] }, { id: "b", nodes: [{ id: "r", kind: "run", commands: ["x"], onFail: "stop" }] }]))).toEqual([]);
  });

  it("bounds rounds, stages and nodes", () => {
    expect(keys(wf([{ id: "a", nodes: [{ id: "c", kind: "code" }] }], { maxRounds: 0 }))).toContain("rounds");
    expect(keys(wf([]))).toContain("noStages");
    expect(keys(wf([{ id: "a", nodes: Array.from({ length: 5 }, (_, i) => ({ id: `r${i}`, kind: "review" as const })) }]))).toContain("tooManyNodes");
    expect(keys(wf([{ id: "Bad id!", nodes: [{ id: "c", kind: "code" }] }]))).toContain("badId");
  });
});

describe("reworkStage", () => {
  const w = wf([
    { id: "code", nodes: [{ id: "code", kind: "code" }] },
    { id: "checks", nodes: [{ id: "test", kind: "run", commands: ["npm test"] }, { id: "rev", kind: "review" }] },
    { id: "ship", nodes: [{ id: "pr", kind: "pr" }] },
    { id: "ci", nodes: [{ id: "ci", kind: "ci", onFail: "stop" }] },
  ]);
  it("goes back to the nearest earlier stage with a code node by default", () => {
    expect(reworkStage(w.stages, 1, w.stages[1].nodes[0])).toBe(0);
    expect(reworkStage(w.stages, 2, w.stages[2].nodes[0])).toBe(0);
  });
  it("stops where onFail says so or when there is no code stage before", () => {
    expect(reworkStage(w.stages, 3, w.stages[3].nodes[0])).toBeUndefined();
    expect(reworkStage(w.stages, 0, w.stages[0].nodes[0])).toBeUndefined();
  });
});

describe("workflowFor", () => {
  const a = wf([{ id: "a", nodes: [{ id: "c", kind: "code" }] }], { id: "a", name: "Фича" });
  const b = wf([{ id: "a", nodes: [{ id: "c", kind: "code" }] }], { id: "b", name: "Багфикс", isDefault: true });
  it("picks by name or id, then the default, then Quick", () => {
    expect(workflowFor([a, b], "фича")?.id).toBe("a");
    expect(workflowFor([a, b], "b")?.id).toBe("b");
    expect(workflowFor([a, b])?.id).toBe("b");
    expect(workflowFor([a])?.id).toBe("a");
    expect(workflowFor([])).toBe(QUICK_WORKFLOW);
    expect(workflowFor([a, b], "nope")).toBeUndefined();
  });
});

import { workflowTemplates } from "../src/workflow-templates.ts";
describe("workflow templates", () => {
  const ctx = { brains: ["claude-code", "codex", "kimi"], remote: true, run: { test: "npm test", dev: "npm run dev" } };
  it("are all valid, with and without a remote", () => {
    for (const remote of [true, false]) for (const w of workflowTemplates({ ...ctx, remote })) expect(validateWorkflow(w, { remote }), w.id).toEqual([]);
  });
  it("code with Opus on high, review by Codex, then PR → CI → merge in Classic CI", () => {
    const w = workflowTemplates(ctx).find((x) => x.id === "classic-ci")!;
    expect(w.stages.map((s) => s.id)).toEqual(["code", "checks", "review", "pr", "ci", "merge"]);
    expect(w.stages[0].nodes[0].thinking).toEqual({ brain: "claude-code", model: "opus", effort: "high" });
    expect(w.stages[2].nodes[0].thinking?.brain).toBe("codex");
    expect(w.stages[1].nodes[0].commands).toEqual(["test"]);
  });
  it("two reviewers think with two different brains", () => {
    const w = workflowTemplates(ctx).find((x) => x.id === "two-reviewers")!;
    const rev = w.stages.find((s) => s.id === "review")!.nodes.map((n) => n.thinking?.brain);
    expect(new Set(rev).size).toBe(2);
  });
  it("work with a single brain too", () => {
    for (const w of workflowTemplates({ brains: ["codex"], remote: false, run: {} })) expect(validateWorkflow(w, { remote: false }), w.id).toEqual([]);
  });
});
