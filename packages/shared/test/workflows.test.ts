import { describe, expect, it } from "vitest";
import { allRemote, forgeOf, QUICK_WORKFLOW, reposOf, reworkStage, stageNeedsWorktree, validateWorkflow, workflowFor, type Workflow, type WorkflowNode, type WorkflowStage } from "../src/workflows.ts";
import { workflowTemplate } from "../src/workflow-templates.ts";

const wf = (stages: Workflow["stages"], more: Partial<Workflow> = {}): Workflow => ({ id: "w", name: "Flow", maxRounds: 3, stages, ...more });
const keys = (w: Workflow, remote = true) => validateWorkflow(w, { remote }).map((p) => p.key);

describe("validateWorkflow", () => {
  it("passes the person's pipeline: code, review, PR, CI, merge", () => {
    const w = wf([
      { id: "code", nodes: [{ id: "code", kind: "code", thinking: { brain: "claude-code", model: "opus", effort: "high" } }] },
      { id: "review", nodes: [{ id: "review", kind: "review", thinking: { brain: "codex" } }] },
      { id: "ship", nodes: [{ id: "ship", kind: "ship", ship: { pr: true, waitCi: true, merge: true } }] },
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

  it("keeps delivery alone in its stage, once, and PR/CI only with a remote", () => {
    const ship = (o?: object) => ({ id: "ship", kind: "ship" as const, ...(o ? { ship: { pr: true, waitCi: true, merge: true, ...o } } : {}) });
    expect(keys(wf([{ id: "a", nodes: [ship(), { id: "r", kind: "run", commands: ["npm test"] }] }]))).toContain("alone");
    expect(keys(wf([{ id: "a", nodes: [ship()] }, { id: "b", nodes: [{ ...ship(), id: "ship-2" }] }]))).toContain("twoShips");
    expect(keys(wf([{ id: "a", nodes: [ship({ pr: false })] }]))).toContain("needsPr");
    expect(keys(wf([{ id: "a", nodes: [ship({ pr: true })] }]), false)).toContain("noRemote");
    // Without a remote the default delivery is a local merge.
    expect(keys(wf([{ id: "a", nodes: [{ id: "c", kind: "code" }] }, { id: "b", nodes: [ship()] }]), false)).toEqual([]);
  });

  it("runs a node on another computer only with a remote", () => {
    const w: Workflow = { id: "w", name: "W", maxRounds: 3, stages: [{ id: "a", nodes: [{ id: "c", kind: "code" }] }, { id: "b", nodes: [{ id: "r", kind: "run", commands: ["x"], machine: "mach_pc" }] }] };
    expect(validateWorkflow(w, { remote: false, machine: "local" }).map((p) => p.key)).toEqual(["machineNeedsRemote"]);
    expect(validateWorkflow(w, { remote: true, machine: "local" })).toEqual([]);
    expect(validateWorkflow(w, { remote: false, machine: "mach_pc" })).toEqual([]);
  });

  it("names the forge of a remote", () => {
    expect(forgeOf("git@github.com:me/x.git")).toBe("github");
    expect(forgeOf("https://gitlab.example.com/team/x")).toBe("gitlab");
    expect(forgeOf("https://user@bitbucket.org/me/x.git")).toBe("bitbucket");
    expect(forgeOf("https://git.example.com/x")).toBeUndefined();
    expect(forgeOf(undefined)).toBeUndefined();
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
    { id: "ship", nodes: [{ id: "ship", kind: "ship", onFail: "stop" }] },
  ]);
  it("goes back to the nearest earlier stage with a code node by default", () => {
    expect(reworkStage(w.stages, 1, w.stages[1].nodes[0])).toBe(0);
  });
  it("stops where onFail says so or when there is no code stage before", () => {
    expect(reworkStage(w.stages, 2, w.stages[2].nodes[0])).toBeUndefined();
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
    expect(w.stages.map((s) => s.id)).toEqual(["code", "checks", "review", "ship"]);
    expect(w.stages[3].nodes[0].ship).toEqual({ pr: true, waitCi: true, merge: true, method: "squash" });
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

describe("projects of many repositories", () => {
  it("reposOf: a project without repos is its own one repository", () => {
    const p = { baseBranch: "main", remote: true, meta: { forge: "gitlab" as const } };
    expect(reposOf(p)).toEqual([{ path: ".", baseBranch: "main", remote: true, forge: "gitlab" }]);
  });
  it("allRemote is false when one repository has no remote", () => {
    const p = { baseBranch: "main", remote: true, repos: [{ path: "api", baseBranch: "main", remote: true }, { path: "web", baseBranch: "main", remote: false }] };
    expect(allRemote(p)).toBe(false);
    expect(allRemote({ ...p, repos: [p.repos[0]] })).toBe(true);
  });
  it("a node on another computer needs every repository's remote", () => {
    const w: Workflow = { ...QUICK_WORKFLOW, stages: [{ id: "code", nodes: [{ id: "code", kind: "code", machine: "box" }] }] };
    expect(validateWorkflow(w, { remote: true, allRemote: false, machine: "here" }).map((x) => x.key)).toContain("machineNeedsRemote");
    expect(validateWorkflow(w, { remote: true, machine: "here" }).map((x) => x.key)).not.toContain("machineNeedsRemote");
  });
});

describe("which stages need the task's worktree", () => {
  const stage = (...nodes: WorkflowNode[]): WorkflowStage => ({ id: "s", nodes });
  const no = () => false;
  it("code, run and ship write; an agent writes unless it only reads; review and gate do not", () => {
    expect(stageNeedsWorktree(stage({ id: "c", kind: "code" }), no)).toBe(true);
    expect(stageNeedsWorktree(stage({ id: "r", kind: "run", commands: ["t"] }), no)).toBe(true);
    expect(stageNeedsWorktree(stage({ id: "s", kind: "ship" }), no)).toBe(true);
    expect(stageNeedsWorktree(stage({ id: "a", kind: "agent" }), no)).toBe(true);
    expect(stageNeedsWorktree(stage({ id: "a", kind: "agent", workspace: "read" }), no)).toBe(false);
    expect(stageNeedsWorktree(stage({ id: "v", kind: "review" }, { id: "g", kind: "gate" }), no)).toBe(false);
  });
  it("a reading node on another computer needs it (its code travels there)", () => {
    expect(stageNeedsWorktree(stage({ id: "a", kind: "agent", workspace: "read", machine: "box" }), (n) => n.machine === "box")).toBe(true);
    expect(stageNeedsWorktree(stage({ id: "g", kind: "gate", machine: "box" }), () => true)).toBe(false);
  });
  it("the research template only reads", () => {
    const w = workflowTemplate("research", { brains: [], remote: true, run: {} });
    expect(w.stages[0].nodes[0].workspace).toBe("read");
  });
});
