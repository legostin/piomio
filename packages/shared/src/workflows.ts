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
  /**
   * review/agent/code: the part of the change it looks at (globs relative to the project folder). A fix that touches
   * none of them keeps its earlier pass.
   */
  paths?: string[];
  /** agent: an act outside the repository (an announcement): once it passed it never runs again. */
  repeat?: "once";
}

/** A repository's state a result was made on: its HEAD, and the patch-id of the task's change (merge-base...HEAD). */
export interface RepoFact {
  sha: string;
  /** `git patch-id --stable` of the task's change; "" when the branch changes nothing. */
  patch: string;
}
/** By repository path ("." for a single repository). */
export type CommitFacts = Record<string, RepoFact>;
/** What a failure is, and so who handles it (docs/superpowers/specs/2026-12-15-targeted-rework-design.md §2). */
export type FailureClass = "conflict" | "environment" | "flake" | "defect" | "dispute";
/** When the person's OK at a gate holds across a later fix: a small fix of the same intent, no change at all, never. */
export type KeepApproval = "small" | "same" | "never";
/** Why a passed job was kept when the flow came back to it. */
export type KeptWhy = "same" | "paths" | "once" | "yesSame" | "yesSmall";
/** One note of a review or agent node's verdict. */
export interface VerdictNote {
  /** "n1", "n2"…, continuing over the job's attempts. */
  id: string;
  text: string;
  /** Sends the work back; a non-blocking note rides along. */
  blocking: boolean;
  file?: string;
  line?: number;
  state: "open" | "resolved";
}
/** What a task's failures were, and what the flow kept: stats read it. */
export interface FlowTally {
  conflict: number;
  environment: number;
  flake: number;
  defect: number;
  dispute: number;
  /** Passed jobs kept when the flow came back to them. */
  kept: number;
  /** The person's OK held across a fix / was asked again. */
  yesKept: number;
  yesAsked: number;
  /** Command or check names that failed and then passed on the same patch. */
  flaky?: string[];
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
  /** Started before its stage's turn came, while a gate before it waited for the person (run ahead): its result counts once the flow gets there. */
  ahead?: boolean;
  /** code: turns of an earlier attempt still to end (a rework came while one ran); their ends do not count. */
  staleTurns?: number;
  /** gate: the review the person checks there (reviews table). */
  reviewId?: string;
  /**
   * review/agent: what the node said the last time it ran, kept across a rework (its job starts again from pending).
   * Its next child hears it, so a re-review checks its own earlier notes instead of reviewing from scratch.
   */
  prev?: { round: number; verdict?: "pass" | "fail" | "changes"; summary?: string; log?: string };
  /** The commits this attempt ran on (absent: stale, it runs again). */
  facts?: CommitFacts;
  /** It passed earlier and the flow kept that pass when it came back (why, when). */
  kept?: { why: KeptWhy; at: ISODate };
  /** This attempt checks only what changed since its last pass (delta), or brings its part in line (catchUp). */
  mode?: "delta" | "catchUp";
  /** delta / catchUp: the commits of the pass it checks against. */
  since?: CommitFacts;
  /** review/agent: the verdict's notes over all attempts. */
  notes?: VerdictNote[];
  /** Fixes it sent the work back for (the person's own send-backs not counted). */
  fixes?: number;
  /** Attempts in a row that failed with no progress. */
  stuck?: number;
  /** What the failure was, to tell progress: open note ids, a command and its first line, the failing checks. */
  sig?: string;
  /** What the latest failure was (triage). */
  class?: FailureClass;
  /** Automatic tries spent on the computer and on flaky checks in this attempt; `check`: what flaked, while it runs again. */
  tries?: { environment?: number; flake?: number; check?: string };
  /** The computer failed it, not the code: it runs again by itself at this time (environment triage). */
  retryAt?: ISODate;
  /** ship, a project of many: the repositories its failure is in (a conflict merges the base there only). */
  failedIn?: string[];
  /** gate: the person's OK, and the commits it was given on. */
  approved?: { facts: CommitFacts; at: ISODate };
  /** Skipped as "accept as is" after a dispute: it stays skipped across later fixes (a plain skip lasts one pass). */
  asIs?: boolean;
  /** ship: the commit each repository's CI passed on; run: the commits its commands last passed on. */
  ciGreen?: Record<string, RepoFact>;
  /** Command or check names that failed and then passed on the same patch. */
  flaky?: string[];
}

/**
 * A choice the coder left to the person without stopping: it named its own pick and went on with it. The same answer
 * confirms what is already done; another one sends the work back from the checkpoint. Open decisions hold the flow at
 * its boundary (before a ship node, and before the task ends).
 */
export interface FlowDecision {
  /** "d1", "d2"…, unique in the run. */
  id: string;
  question: string;
  /** Short answers to pick from (2–4); the person may also write their own. */
  options?: string[];
  /** What the work goes on with. */
  assume: string;
  /** Why this pick, in a line. */
  why?: string;
  /** The stage it was asked in. */
  stage: string;
  askedAt: ISODate;
  /** The worktree's commit(s) when it was asked: what another answer is reworked from. */
  checkpoint?: string;
  answer?: string;
  answeredAt?: ISODate;
  /** "confirmed": the answer is the assumption; "changed": another answer, the work went back. Unset: still open. */
  outcome?: "confirmed" | "changed";
}

/** How many decisions a task may have open: past it the coder decides itself or waits. */
export const MAX_OPEN_DECISIONS = 8;

/**
 * What done means for a task, one checkable line, and how it was shown to hold. The hub runs a proof's `command`
 * itself in the task's worktree ("checked" or "failed" by its exit code) and again at the commit that is about to be
 * delivered; a proof without a command is the coder's word ("claimed"), shown as such.
 */
export interface FlowCriterion {
  /** c1, c2, … in the order given. */
  id: string;
  text: string;
  proof?: FlowProof;
  /** The person let it go without proof. */
  waived?: boolean;
}

export interface FlowProof {
  kind: "checked" | "failed" | "claimed";
  /** What was done to show it, one line. */
  how: string;
  /** The command the hub ran (a project's named command, or a shell line). */
  command?: string;
  code?: number;
  /** The end of what the command printed. */
  output?: string;
  at: string;
}

export const MAX_CRITERIA = 8;

/** Criteria that still stand between the work and its delivery: no proof yet, or a check that failed. */
export function unproven(f: Pick<WorkflowRun, "criteria">): FlowCriterion[] {
  return (f.criteria ?? []).filter((c) => !c.waived && (!c.proof || c.proof.kind === "failed"));
}

/** The lines a task is given as its criteria: trimmed, without doubles, at most MAX_CRITERIA. */
export function cleanCriteria(v: unknown): FlowCriterion[] {
  if (!Array.isArray(v)) return [];
  const seen = new Set<string>();
  const out: FlowCriterion[] = [];
  for (const x of v) {
    const text = typeof x === "string" ? x.trim().replace(/\s+/g, " ").slice(0, 300) : "";
    if (!text || seen.has(text.toLowerCase())) continue;
    seen.add(text.toLowerCase());
    out.push({ id: `c${out.length + 1}`, text });
    if (out.length >= MAX_CRITERIA) break;
  }
  return out;
}

/** A run's decisions that still wait for the person's word. */
export const openDecisions = (f: Pick<WorkflowRun, "decisions"> | undefined): FlowDecision[] => (f?.decisions ?? []).filter((d) => !d.outcome);

/** Whether an answer is the assumption: the same words, whatever their case and spacing. */
export function sameAnswer(a: string, b: string): boolean {
  const norm = (x: string) => x.trim().replace(/\s+/g, " ").replace(/[.!…]+$/, "").toLocaleLowerCase();
  return norm(a) === norm(b);
}

/**
 * Where a task's time went (milliseconds): at work, waiting for the person, and at work while something waited for
 * them (an open decision, stages run ahead of a gate): the wait the person did not cause.
 */
export interface FlowLedger {
  workMs: number;
  personMs: number;
  aheadMs: number;
  /** What it is doing since `since`: counted at the next change. */
  state?: "work" | "person";
  since?: ISODate;
  /** Something waits for the person while it works. */
  open?: boolean;
}

/**
 * How far a project's tasks go without waiting for the person:
 * - "off": every question stops the task, and nothing runs before its stage's turn;
 * - "checks" (default): the coder may ask with an assumption and go on; behind a waiting gate, scripts (run nodes) run ahead;
 * - "all": reviews and read-only agents run ahead of a gate too (they spend tokens that a "send back" wastes).
 */
export type AheadMode = "off" | "checks" | "all";
export const AHEAD_MODES: AheadMode[] = ["off", "checks", "all"];
export const aheadOf = (p: { meta?: Pick<ProjectMeta, "ahead"> } | undefined): AheadMode => p?.meta?.ahead ?? "checks";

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
  /** Why the work last went back (what the coder was told): the review and agent nodes of the new pass hear it too. */
  lastRework?: { round: number; text: string };
  /** The current stage's code is on its way to the computers its nodes run on. */
  moving?: boolean;
  /** The current stage is the first that writes: the task's worktree is being made before its nodes start. */
  preparing?: boolean;
  /** A multi-repository task's pull requests, by repository path (a single-repository task keeps `pr`). */
  prs?: Record<string, { number: number; url: string }>;
  /** A multi-repository task's repositories ship has merged so far (a retry merges only the rest). */
  merged?: string[];
  /** The commit each of those was merged at: a later change there needs a follow-up (stopKind "merged"). */
  mergedAt?: Record<string, string>;
  /** Choices the coder left to the person and went on (FlowDecision), oldest first. */
  decisions?: FlowDecision[];
  /** The current stage passed, and the flow holds at its boundary until the open decisions have the person's word. */
  held?: boolean;
  /** What done means for this task, with the proof of each (see FlowCriterion). */
  criteria?: FlowCriterion[];
  /** The coder was reminded once to show the proofs it had not. */
  proofAsked?: boolean;
  /** The hub is running the criteria's checks again before delivery; `proved`: it did, at the work as it stands. */
  proving?: boolean;
  proved?: boolean;
  ledger?: FlowLedger;
  /** What the task may spend, and its stop at that cap (core/src/projects/budget.ts). */
  budget?: TaskBudget;
  /** The project's other open tasks that change the same files now (core/src/projects/overlap.ts). */
  overlap?: FlowOverlap[];
  /** The commits the work stands on now (refreshed when a writer ends, the base is merged, ship commits). */
  facts?: CommitFacts;
  /** The flow is weighing the current stage's passed jobs (a token: a late weigh is dropped). */
  weighing?: string;
  tally?: FlowTally;
  /** What kind of stop `stopped` is, when it is not a plain one. */
  stopKind?: "environment" | "dispute" | "merged";
}

/**
 * A project task's budget: API-price dollars over its own conversation and its stage tasks. At the cap the task stops
 * at its next safe point (the turn that runs may end; nothing new starts) and waits for the person: continue, or stop.
 */
export interface TaskBudget {
  /** The task's own cap (project_task_create's budgetUsd). Unset: the project's meta.budget.taskUsd. */
  usd?: number;
  /** What the person added on top, in all. */
  extended?: number;
  /** The task stopped at its cap and waits for the person's word. Tells this wait from any other. */
  paused?: true;
  /** While paused: what it had spent, the cap it reached, and what "continue" adds. */
  spent?: number;
  cap?: number;
  step?: number;
  /** While paused: the question it put on the task. */
  asked?: string;
  /** While paused: the person said stop. It stays so until they continue, finish or cancel it. */
  declined?: true;
  /** The cap whose 80% line is in the task's chat already. */
  warned?: number;
  /** While paused: what waits for "continue", in order. */
  kept?: BudgetKept[];
}

/**
 * What a task waiting on its budget keeps back: a turn that ended (the engine has not heard: nothing new started from
 * it), or a turn that did not start. `task`: the task itself, or one of its stage tasks.
 */
export type BudgetKept = { end: "code" | "stage"; task: string; text: string; answer?: string; error?: string } | { turn: string; prompt: string };

/** Another open task of the project that changes the same files. `told`: the task's agent has read so. */
export interface FlowOverlap {
  taskId: string;
  /** Relative to the project's folder (a repository's path first in a project of many), sorted. */
  files: string[];
  told?: true;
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
  /** How far tasks go without waiting for the person (default "checks"): see AheadMode. */
  ahead?: AheadMode;
  links?: { label: string; url: string }[];
  notes?: Record<string, string>;
  /** What one task of the project may spend, in API-price dollars (TaskBudget); a task's own cap goes before it. */
  budget?: { taskUsd?: number };
  /** When the person's OK at a gate holds across a later fix (default "small"). */
  keepApproval?: KeepApproval;
  /** Paths whose change always asks for the person's OK again, on top of the built-in list (facts.ts PROTECTED_PATHS). */
  protectedPaths?: string[];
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

// ---------- how a project's work went (core/src/projects/stats.ts) ----------

/** Finished tasks a project needs before its numbers say anything: below it there is no advice. */
export const PROJECT_STATS_MIN_TASKS = 3;
/** The days looked back at by default, and at most. */
export const PROJECT_STATS_DAYS = 30;
export const PROJECT_STATS_MAX_DAYS = 365;

/** Who ran one kind of node in a project's finished tasks, and how it went. */
export interface ProjectStatsRow {
  kind: "code" | "review" | "agent";
  /** The agent that ran it: the task's own for code, the node task's for review and agent nodes. */
  agentId: string;
  agentName: string;
  /**
   * The brain and model its turns really ran on (the spend rows of the run's conversation), when all of them had the
   * same; unset when they differ or no row is left (spend rows are kept 90 days): such runs are a row by agent alone.
   */
  brain?: string;
  model?: string;
  /** A run: the node in one finished task, all its attempts. */
  runs: number;
  /** Runs that passed at their first attempt: code never sent back or retried, a review that approved at its first look. */
  firstPass: number;
  /** firstPass / runs, 0–1. */
  share: number;
  /** Dollars a run (all its attempts) at API prices, over the runs whose cost is known. */
  avgUsd?: number;
  /** How long an attempt took, over each run's latest attempt (earlier attempts' times are not kept). */
  avgAttemptMs?: number;
}

/** How a project's work went over the last `days` (GET /api/projects/:id/stats, project_stats). */
export interface ProjectStats {
  projectId: string;
  days: number;
  since: ISODate;
  /** Done, failed and cancelled: those that ended since `since`; at work: every task not ended yet. */
  tasks: { done: number; failed: number; cancelled: number; atWork: number };
  /** done + failed: the tasks the time, the decisions and the rows are measured on. */
  finished: number;
  /** At least PROJECT_STATS_MIN_TASKS finished: the numbers are worth showing. */
  enough: boolean;
  /** Done tasks: the median time from the task's start (when it was made) to done. */
  medianMs?: number;
  /** Done tasks: rework rounds a task, on average, and the share (0–1) of them with none. */
  avgRounds?: number;
  noRework?: number;
  /** Done tasks whose nodes carry a cost (`tasks` of them): dollars at API prices, in all and the median a task. */
  cost?: { totalUsd: number; medianUsd: number; tasks: number };
  /** Finished tasks that kept a ledger (`tasks` of them): time at work, waiting for the person, at work while something waited for them. */
  time?: { workMs: number; personMs: number; aheadMs: number; tasks: number };
  /** The person's answers to choices the coders left them: the same as the coder's pick, or another one. */
  decisions: { confirmed: number; changed: number };
  /** By node kind and who ran it, most runs first. */
  rows: ProjectStatsRow[];
  /** Plain facts for an agent planning work here, a line each (English); empty without enough history. */
  advice: string;
  /** How the finished tasks' failures went, and what the flows kept. */
  rework?: {
    byClass: Record<FailureClass, number>;
    kept: number;
    yesKept: number;
    yesAsked: number;
    flaky: Array<{ name: string; n: number }>;
    /** The share (0–1) of the node spend that went to attempts after the first (an even split of each job's cost). */
    repeatShare?: number;
  };
}
