// Project workflows: pipelines of stages a project task goes through (code → review → PR → CI → merge…), the nodes in a
// stage running in parallel. The hub's engine (core/src/projects/workflow.ts) runs them; the builder and the hub share
// the checks here. Design: docs/superpowers/specs/2026-12-06-project-workflows-design.md.

import type { ISODate, ThinkingChoice } from "./types.ts";

export type WorkflowNodeKind = "code" | "review" | "agent" | "run" | "gate" | "pr" | "ci" | "merge";
export const WORKFLOW_NODE_KINDS: WorkflowNodeKind[] = ["code", "review", "agent", "run", "gate", "pr", "ci", "merge"];

export interface WorkflowNode {
  /** [a-z0-9-]{1,32}, unique in the workflow. */
  id: string;
  kind: WorkflowNodeKind;
  /** The person's name for it ("Ревью Кодексом"). */
  title?: string;
  /** code/review/agent: the agent (default: the task's agent). */
  agent?: string;
  /** code/review/agent: brain, model and effort. */
  thinking?: ThinkingChoice;
  /** code/review/agent: what this node is told on top of the task's goal. */
  prompt?: string;
  /** run: names from Project.run or literal commands, in order. */
  commands?: string[];
  /** Red, but the stage still passes. */
  allowFailure?: boolean;
  /** A stage id to go back to, or "stop" (default: the nearest earlier stage with a code node). */
  onFail?: string;
  /** merge: how (default squash). */
  method?: "merge" | "squash" | "rebase";
}

export interface WorkflowStage {
  id: string;
  title?: string;
  /** Run in parallel. */
  nodes: WorkflowNode[];
}

export interface Workflow {
  id: string;
  name: string;
  description?: string;
  stages: WorkflowStage[];
  /** Going back to rework counts a round; past it the task stops and asks the person. */
  maxRounds: number;
  /** The project's workflow for tasks that name none. */
  isDefault?: boolean;
  /** The template it started from. */
  template?: string;
}

export type JobStatus = "pending" | "running" | "passed" | "failed" | "skipped" | "waiting";

export interface JobRun {
  status: JobStatus;
  attempts: number;
  startedAt?: ISODate;
  endedAt?: ISODate;
  /** One line: "3 tests failed", "Codex: changes — 2 notes", "PR #41". */
  summary?: string;
  /** The tail the person reads: command output, the CI failure log, review notes. */
  log?: string;
  /** review/agent nodes run as child tasks: their chat is the node's view. */
  taskId?: string;
  links?: { label: string; url: string }[];
}

/** A task's way through its workflow. */
export interface WorkflowRun {
  workflowId: string;
  name: string;
  /** Taken when the task started: editing the workflow never breaks running tasks. */
  stages: WorkflowStage[];
  /** The current stage (== stages.length once finished). */
  at: number;
  round: number;
  maxRounds: number;
  /** By node id: the latest attempt. */
  jobs: Record<string, JobRun>;
  pr?: { number: number; url: string };
  /** Why it stopped and waits for the person. */
  stopped?: string;
}

export interface ProjectMeta {
  version?: string;
  repoUrl?: string;
  stack?: string[];
  links?: { label: string; url: string }[];
  notes?: Record<string, string>;
}

export interface WorkflowProblem {
  stage?: string;
  node?: string;
  /** In the web catalog as `workflow.problem.<key>`. */
  key:
    | "noStages"
    | "tooManyStages"
    | "emptyStage"
    | "tooManyNodes"
    | "badId"
    | "duplicateId"
    | "twoWriters"
    | "alone"
    | "needsPr"
    | "noRemote"
    | "noCommands"
    | "badOnFail"
    | "rounds"
    | "noName";
  params?: Record<string, string | number>;
}

export const MAX_STAGES = 12;
export const MAX_NODES = 4;
export const MAX_ROUNDS = 10;
const ID = /^[a-z0-9][a-z0-9-]{0,31}$/;

/** The workflow of a project with none: the agent codes, and the task ends with its turn. */
export const QUICK_WORKFLOW: Workflow = {
  id: "quick",
  name: "Quick",
  maxRounds: 3,
  stages: [{ id: "code", nodes: [{ id: "code", kind: "code" }] }],
};

/** Whether a node changes the worktree (one such per stage). */
export const nodeWrites = (kind: WorkflowNodeKind): boolean => kind === "code" || kind === "agent";
/** Nodes that run a brain (have an agent, thinking and a prompt). */
export const nodeThinks = (kind: WorkflowNodeKind): boolean => kind === "code" || kind === "review" || kind === "agent";
const ALONE: WorkflowNodeKind[] = ["pr", "ci", "merge"];

/** What is wrong with a workflow, for the builder's marks and the hub's refusals. Empty: it can be saved. */
export function validateWorkflow(w: Workflow, project: { remote: boolean }): WorkflowProblem[] {
  const out: WorkflowProblem[] = [];
  if (!w.name?.trim()) out.push({ key: "noName" });
  if (!Number.isInteger(w.maxRounds) || w.maxRounds < 1 || w.maxRounds > MAX_ROUNDS) out.push({ key: "rounds", params: { max: MAX_ROUNDS } });
  if (!w.stages.length) out.push({ key: "noStages" });
  if (w.stages.length > MAX_STAGES) out.push({ key: "tooManyStages", params: { max: MAX_STAGES } });
  const stageIds = new Set<string>();
  const nodeIds = new Set<string>();
  let pr = false;
  w.stages.forEach((s, i) => {
    if (!ID.test(s.id)) out.push({ stage: s.id, key: "badId" });
    else if (stageIds.has(s.id)) out.push({ stage: s.id, key: "duplicateId" });
    if (!s.nodes.length) out.push({ stage: s.id, key: "emptyStage" });
    if (s.nodes.length > MAX_NODES) out.push({ stage: s.id, key: "tooManyNodes", params: { max: MAX_NODES } });
    if (s.nodes.filter((n) => nodeWrites(n.kind)).length > 1) out.push({ stage: s.id, key: "twoWriters" });
    for (const n of s.nodes) {
      if (!ID.test(n.id)) out.push({ stage: s.id, node: n.id, key: "badId" });
      else if (nodeIds.has(n.id)) out.push({ stage: s.id, node: n.id, key: "duplicateId" });
      nodeIds.add(n.id);
      if (ALONE.includes(n.kind) && s.nodes.length > 1) out.push({ stage: s.id, node: n.id, key: "alone" });
      if (n.kind === "pr" && !project.remote) out.push({ stage: s.id, node: n.id, key: "noRemote" });
      if (n.kind === "ci" && (!pr || !project.remote)) out.push({ stage: s.id, node: n.id, key: project.remote ? "needsPr" : "noRemote" });
      if (n.kind === "merge" && project.remote && !pr) out.push({ stage: s.id, node: n.id, key: "needsPr" });
      if (n.kind === "run" && !n.commands?.some((c) => c.trim())) out.push({ stage: s.id, node: n.id, key: "noCommands" });
      if (n.onFail !== undefined && n.onFail !== "stop" && !w.stages.slice(0, i + 1).some((e) => e.id === n.onFail))
        out.push({ stage: s.id, node: n.id, key: "badOnFail" });
    }
    if (s.nodes.some((n) => n.kind === "pr")) pr = true;
    stageIds.add(s.id);
  });
  return out;
}

/**
 * Where a failed node sends the task: its onFail stage, else the nearest stage before (or at) it with a code node.
 * undefined: it stops and asks the person.
 */
export function reworkStage(stages: WorkflowStage[], at: number, node: WorkflowNode): number | undefined {
  if (node.onFail === "stop") return undefined;
  if (node.onFail) {
    const i = stages.findIndex((s) => s.id === node.onFail);
    return i >= 0 && i <= at ? i : undefined;
  }
  if (node.kind === "code") return undefined;
  for (let i = at; i >= 0; i--) if (stages[i].nodes.some((n) => n.kind === "code")) return i;
  return undefined;
}

/** The workflow a task goes through: the one named (name or id, any case), else the default, else the first, else Quick. */
export function workflowFor(list: Workflow[], named?: string): Workflow | undefined {
  const want = named?.trim().toLowerCase();
  if (want) return list.find((w) => w.id === want || w.name.trim().toLowerCase() === want);
  return list.find((w) => w.isDefault) ?? list[0] ?? QUICK_WORKFLOW;
}

/** A fresh run of a workflow. */
export function startRun(w: Workflow): WorkflowRun {
  const jobs: Record<string, JobRun> = {};
  for (const s of w.stages) for (const n of s.nodes) jobs[n.id] = { status: "pending", attempts: 0 };
  return { workflowId: w.id, name: w.name, stages: structuredClone(w.stages), at: 0, round: 0, maxRounds: w.maxRounds, jobs };
}

/** The node and stage a node id is in. */
export function findNode(stages: WorkflowStage[], id: string): { stage: number; node: WorkflowNode } | undefined {
  for (let i = 0; i < stages.length; i++) {
    const node = stages[i].nodes.find((n) => n.id === id);
    if (node) return { stage: i, node };
  }
  return undefined;
}
