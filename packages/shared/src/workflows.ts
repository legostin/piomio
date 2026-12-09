// Project workflows: pipelines of stages a project task goes through (code → review → PR → CI → merge…), the nodes in a
// stage running in parallel. The hub's engine (core/src/projects/workflow.ts) runs them; the builder and the hub share
// the checks here. Design: docs/superpowers/specs/2026-12-06-project-workflows-design.md.

import type { ISODate, ThinkingChoice } from "./types.ts";

/**
 * What a node is, at the level the person thinks in — agents, scripts, the person, and delivery:
 * - "code": an agent writes the change (the task's own session: every rework round keeps its context);
 * - "review": an agent reads the change and approves it or sends it back (workflow_verdict);
 * - "agent": an agent does any other job described in its prompt (docs, a migration check, research);
 * - "run": a script — commands in the task's worktree (tests, build, lint);
 * - "gate": the person decides;
 * - "ship": delivery — commit what's left, push, open the PR, wait for CI, merge, as its options say.
 */
export type WorkflowNodeKind = "code" | "review" | "agent" | "run" | "gate" | "ship";
export const WORKFLOW_NODE_KINDS: WorkflowNodeKind[] = ["code", "review", "agent", "run", "gate", "ship"];

/** How a ship node delivers. Without a GitHub remote: a commit and, with `merge`, a local merge into the base. */
export interface ShipOptions {
  /** Push the branch and open (or reuse) a pull request. */
  pr: boolean;
  /** Wait for the PR's checks; red ones fail the node (and the task goes back to rework). */
  waitCi: boolean;
  /** Merge once everything before passed: the PR on GitHub, or locally into the base. */
  merge: boolean;
  method?: "merge" | "squash" | "rebase";
}

/** What a ship node does by default: the whole way with a remote, a local merge without one. */
export const shipDefaults = (remote: boolean): ShipOptions =>
  remote ? { pr: true, waitCi: true, merge: true, method: "squash" } : { pr: false, waitCi: false, merge: true };

export type ShipStepId = "commit" | "push" | "pr" | "ci" | "merge";
/** A ship node's progress inside it: "push ✓ · PR #41 ✓ · CI ● · merge ·". */
export interface ShipStep {
  id: ShipStepId;
  status: JobStatus;
  summary?: string;
  url?: string;
}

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
  /** ship: how it delivers (default shipDefaults). */
  ship?: ShipOptions;
  /** Where it runs: a computer id (default: the project's computer). Another computer needs the repository's remote. */
  machine?: string;
  /**
   * agent: whether it changes the code. "read": it reads the project's folder and the task gets no worktree for it
   * (research, a plan); absent or "write": it works in the task's worktree, as code does.
   */
  workspace?: "read" | "write";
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
  /** ship: its steps. */
  steps?: ShipStep[];
  /** An agent node's workflow_verdict in this attempt. */
  verdict?: "pass" | "fail" | "changes";
  /** The card a ship node of a tainted task waits on (the person's yes before it pushes or merges). */
  approvalId?: string;
  /** What the node spent (its brain's turns; a code node's across rounds). */
  cost?: { usd?: number; tokens?: number };
  /** code: turns of an earlier attempt still to end (a rework came while one ran); their ends do not count. */
  staleTurns?: number;
  /** gate: the review the person checks there (reviews table). */
  reviewId?: string;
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
  /**
   * The computer whose copy of the branch has the newest work (default: the project's). A node elsewhere gets it
   * through the remote: pushed from here, fetched there.
   */
  head?: string;
  /** The task's worktrees of the hub's own clones on other computers than the project's, by computer (they go when the task ends). */
  away?: Record<string, string>;
  /** The review the engine asked the worker for and has not got yet: who writes it, for which gate (none: the task's end). */
  reviewAsk?: { writer: string; node?: string; at: string };
  /**
   * The task's own turn asked for a review is still running (set when the task itself is the writer): its end belongs to
   * no code node, whatever happened meanwhile (an approve, a send-back, the wait running out).
   */
  writing?: { at: string };
  /** The end-of-task review: the one kept, the worker asked for it, and whether it must come (the task changed code). */
  endReview?: { reviewId?: string; asking?: string; at?: string; required: boolean };
  /** A send-back to a stage without a code node: its next child hears it, with what it answered the last time. */
  sentBack?: { stage: string; text: string; prevResult?: string };
  /** The current stage's code is on its way to the computers its nodes run on. */
  moving?: boolean;
  /** The current stage is the first that writes: the task's worktree is being made before its nodes start. */
  preparing?: boolean;
  /** A multi-repository task's pull requests, by repository path (a single-repository task keeps `pr`). */
  prs?: Record<string, { number: number; url: string }>;
  /** A multi-repository task's repositories ship has merged so far (a retry merges only the rest). */
  merged?: string[];
}

/** Where a repository's pull requests and CI live. */
export type ForgeKind = "github" | "gitlab" | "bitbucket";

/** The forge a remote's address names: github.com → github, a host with "gitlab" → gitlab, bitbucket.org → bitbucket. */
export function forgeOf(url: string | undefined): ForgeKind | undefined {
  const host = /^(?:[a-z+]+:\/\/)?(?:[^@/]+@)?([^/:]+)/i.exec(url?.trim() ?? "")?.[1]?.toLowerCase();
  if (!host) return undefined;
  if (host === "github.com" || host.endsWith(".github.com")) return "github";
  if (host.includes("gitlab")) return "gitlab";
  if (host === "bitbucket.org" || host.endsWith(".bitbucket.org")) return "bitbucket";
  return undefined;
}

/** One git repository inside a project's folder (Project.repos). */
export interface ProjectRepo {
  /** Relative to the project's folder, POSIX; "." for the folder itself. */
  path: string;
  baseBranch: string;
  remote: boolean;
  /** Where its pull requests live (detected from its remote, or set by the person). */
  forge?: ForgeKind;
  repoUrl?: string;
}

/** A project's repositories in merge order: its `repos`, or the folder itself as its only one. */
export function reposOf(p: { repos?: ProjectRepo[]; baseBranch: string; remote: boolean; meta?: Pick<ProjectMeta, "forge" | "repoUrl"> }): ProjectRepo[] {
  if (p.repos?.length) return p.repos;
  return [{ path: ".", baseBranch: p.baseBranch, remote: p.remote, ...(p.meta?.forge ? { forge: p.meta.forge } : {}), ...(p.meta?.repoUrl ? { repoUrl: p.meta.repoUrl } : {}) }];
}

/** Every repository of the project has a remote (a node on another computer gets the code through them). */
export function allRemote(p: Parameters<typeof reposOf>[0]): boolean {
  return reposOf(p).every((r) => r.remote);
}

export interface ProjectMeta {
  version?: string;
  repoUrl?: string;
  /** Where its pull requests and CI live: detected from the remote, or set by the person (default github). */
  forge?: ForgeKind;
  /**
   * The forge's credential when it runs in the hub (Bitbucket: an access token, or "user:app password"): only ever a
   * vault reference, `vault://<id>` or `vault://<id>#<field>`, never the secret itself.
   */
  forgeToken?: string;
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
    | "twoShips"
    | "machineNeedsRemote"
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
/** Whether a node needs the task's worktree: code, run and ship do, an agent unless it only reads; review and gate do not. */
export function nodeNeedsWorktree(n: WorkflowNode): boolean {
  if (n.kind === "agent") return n.workspace !== "read";
  return n.kind === "code" || n.kind === "run" || n.kind === "ship";
}

/**
 * Whether the task needs its worktree for this stage: a node there writes, or one runs on another computer
 * (`elsewhere`), where the code travels from the worktree through the remote.
 */
export function stageNeedsWorktree(stage: WorkflowStage, elsewhere: (n: WorkflowNode) => boolean): boolean {
  return stage.nodes.some((n) => nodeNeedsWorktree(n) || (n.kind !== "gate" && elsewhere(n)));
}

/** The id of a workflow made for one task (project_task_create's stages), never saved in the project. */
export const ONCE_WORKFLOW_ID = "once";

/** Nodes that run a brain (have an agent, thinking and a prompt). */
export const nodeThinks = (kind: WorkflowNodeKind): boolean => kind === "code" || kind === "review" || kind === "agent";

/** What is wrong with a workflow, for the builder's marks and the hub's refusals. Empty: it can be saved. */
export function validateWorkflow(w: Workflow, project: { remote: boolean; allRemote?: boolean; machine?: string }): WorkflowProblem[] {
  const out: WorkflowProblem[] = [];
  if (!w.name?.trim()) out.push({ key: "noName" });
  if (!Number.isInteger(w.maxRounds) || w.maxRounds < 1 || w.maxRounds > MAX_ROUNDS) out.push({ key: "rounds", params: { max: MAX_ROUNDS } });
  if (!w.stages.length) out.push({ key: "noStages" });
  if (w.stages.length > MAX_STAGES) out.push({ key: "tooManyStages", params: { max: MAX_STAGES } });
  const stageIds = new Set<string>();
  const nodeIds = new Set<string>();
  let ships = 0;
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
      if (n.kind === "ship") {
        if (s.nodes.length > 1) out.push({ stage: s.id, node: n.id, key: "alone" });
        if (++ships === 2) out.push({ stage: s.id, node: n.id, key: "twoShips" });
        const o = n.ship ?? shipDefaults(project.remote);
        if ((o.pr || o.waitCi) && !project.remote) out.push({ stage: s.id, node: n.id, key: "noRemote" });
        else if (o.waitCi && !o.pr) out.push({ stage: s.id, node: n.id, key: "needsPr" });
      }
      if (n.kind === "run" && !n.commands?.some((c) => c.trim())) out.push({ stage: s.id, node: n.id, key: "noCommands" });
      // Another computer gets the work through the remote.
      if (n.machine && n.machine !== project.machine && !(project.allRemote ?? project.remote)) out.push({ stage: s.id, node: n.id, key: "machineNeedsRemote" });
      if (n.onFail !== undefined && n.onFail !== "stop" && !w.stages.slice(0, i + 1).some((e) => e.id === n.onFail))
        out.push({ stage: s.id, node: n.id, key: "badOnFail" });
    }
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
