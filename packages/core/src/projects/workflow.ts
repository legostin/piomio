// The workflow engine: a project task goes through its workflow's stages (design:
// docs/superpowers/specs/2026-12-06-project-workflows-design.md). A stage runs its nodes at once and passes when each
// passed (or failed with allowFailure). The code node is the task's own turn in its own conversation; review and agent
// nodes are child tasks (kind "stage") of any agent of the team; run nodes are the project's commands in the
// worktree's sandbox; a gate waits for the person; ship delivers (commit, push, PR, CI, merge, as its options say).
// A failure goes back to rework by default (round + 1, a message into the task's conversation, the coder's session
// continues); with nowhere to go back to, or the rounds used up, the task stops and asks the person. Every change of
// the flow is saved on the task (tasks.flow) and so reaches the web with the task's update.
// A node that names another computer than the project's gets the code through the repository's remote: before its
// stage the branch is pushed from where the newest work is (`flow.head`) and fetched there (the hub's own clone of the
// project on that computer, a worktree of it per task: `flow.away`); after it, what it made goes back the same way.
// Ahead (docs/superpowers/specs/2026-12-10-ahead-design.md): the coder may leave a choice to the person and go on with
// its own pick (`flow.decisions`); the same answer costs nothing, another one sends the work back from the checkpoint,
// and open decisions hold the flow before a ship node and before its end (`flow.held`). While a stage waits at a gate,
// the stages after it that only read run ahead (`JobRun.ahead`). `flow.ledger` keeps where the time went.
// Done with proof: a task may carry what done means (`flow.criteria`). The coder shows each with a command the hub runs
// itself (project_task_proof) or with its word; the hub runs the commands again on the work as it stands before delivery,
// a red one goes back to the coder, and one with no proof holds the flow for the person.

import type { Approval, CommitFacts, FailureClass, VerdictNote, FlowCriterion, FlowDecision, FlowProof, FlowTally, JobRun, TaskDelta, JobStatus, Project, ProjectRepo, Review, ReviewInput, ShipOptions, ShipStep, ShipStepId, Task, ThinkingChoice, Workflow, WorkflowNode, WorkflowRun, WorkflowStage } from "@piomio/shared";
import { aheadOf, allRemote, approvalHolds, carryPrev, classify, currentReviewOf, failureSig, findNode, freshness, progressed, samePatch, sameSha, MAX_OPEN_DECISIONS, nowIso, ONCE_WORKFLOW_ID, openDecisions, QUICK_WORKFLOW, reviewIsCurrent, reworkStage, sameAnswer, sendBackText, shipDefaults, unproven, stageNeedsWorktree, startRun, validateWorkflow, workflowFor } from "@piomio/shared";
import { ghUnavailableReason, runIdsOf, type Check } from "@piomio/shared/repo-flow";
import { checksUrl, forgeUnavailableReason, reviewLabel } from "@piomio/shared/forges";
import { NOT_FAST_FORWARD } from "@piomio/shared/repo";
import type { Store } from "../store.ts";
import type { ApprovalService } from "../approvals.ts";
import type { AuditLog } from "../audit.ts";
import { LocalizedError, t } from "../i18n.ts";
import { cleanWorkflow, problemsText, type Projects } from "./index.ts";
import type { ReviewStore } from "./reviews.ts";
import { checkRefs, factsItems, type EvidenceHub } from "./evidence.ts";
import { readWords } from "./review-words.ts";
import type { QuickModel } from "../bare-ask.ts";

/** How often a ship node looks at the PR's checks. */
export const CI_POLL_MS = 30_000;
/** How long a ship node waits for checks to end. */
export const CI_TIMEOUT_MS = 90 * 60_000;
/** A PR with no checks reported this long after its push has none. */
export const NO_CHECKS_MS = 3 * 60_000;
/** What a failure message into the coder's conversation quotes of the log. */
const FAILURE_LOG = 4000;
/** The "So far" block an agent node reads: every earlier node's summary and result. */
const SO_FAR = 6000;
/** How much of why the work went back the review and agent nodes of the next pass hear. */
const REWORK_TEXT = 8000;
/** How often a node waiting for its computer looks whether it came online, and how long it waits. */
export const MACHINE_POLL_MS = 15_000;
export const MACHINE_WAIT_MS = 24 * 60 * 60_000;
/** How long a gate waits for the worker's review before it shows the hub's facts page. */
export const REVIEW_WAIT_MS = 10 * 60_000;
/** A node the computer failed (not the code) runs again once by itself after this pause. */
export const ENV_RETRY_MS = 30_000;
/** A check red on a patch it was green on runs again at most this many times before it counts as the code's. */
export const FLAKE_RERUNS = 2;
/** The card a ship node of a tainted task asks on (not a tool: the engine answers it, runner.onDeferredApproved). */
export const SHIP_CARD = "workflow_ship";

export type FlowAction = "rework" | "retry" | "skip" | "approve" | "finish";
export const FLOW_ACTIONS: FlowAction[] = ["rework", "retry", "skip", "approve", "finish"];

export interface FlowHost {
  store: Store;
  projects(): Projects | undefined;
  approvals: ApprovalService;
  audit: AuditLog;
  agentName(id: string): string;
  hasAgent(id: string): boolean;
  computerName(id: string): string;
  /** A turn of the task's own agent with `text` (written into its conversation first): the code node. */
  codeTurn(task: Task, text: string): void;
  /** A review/agent node's child task in the task's worktree (or, on another computer, that one and its worktree there), reporting to the engine. */
  stageTask(parent: Task, o: { agentId: string; title: string; goal: string; thinking?: ThinkingChoice; machineId?: string; worktree?: string }): Task;
  cancelTask(id: string): void;
  /**
   * The task's branch and worktree, made now (its first stage that writes): the task holding them. Its setup's note goes
   * into its conversation. Throws when they cannot be made, or the task ended meanwhile (then nothing is left behind).
   */
  prepareWorkspace(task: Task): Promise<{ task: Task; setupNote?: string }>;
  /** The task ended done: its starter hears, as of any task. */
  reportDone(task: Task): Promise<void>;
  /** The task stopped on a failure (or waits at a gate): the person hears. */
  notifyStopped(task: Task, question: string): Promise<void>;
  /** The task's work is done and the person checks it now (an end review): its starter hears the result at once. */
  reportReviewing(task: Task): Promise<void>;
  /** What a conversation spent since then (spend rows): a node's cost. Unset: nodes carry no cost. */
  spent?(conversationId: string, since?: string): { usd?: number; tokens?: number };
  /** The task's work read outside content: the task, its session or one of its stage tasks. */
  tainted?(task: Task): boolean;
  /** The reviews a person checks at gates (projects/reviews.ts). */
  reviews: ReviewStore;
  /** One more turn of `writer` (the task itself, or a stage child) with `text`: it prepares the review. */
  reviewTurn(writer: Task, text: string): void;
  /** What a review's evidence reads (projects/evidence.ts); unset without projects. */
  evidence(): EvidenceHub | undefined;
  /** The quick model that reads the person's words at an open review (unset: words send the work back). */
  quick?(): QuickModel | undefined;
  /** Commands and checks of the project that flaked in more than one task lately: a red one is run again first. */
  flaky?(projectId: string): string[];
}

export interface FlowOptions {
  pollMs?: number;
  ciTimeoutMs?: number;
  noChecksMs?: number;
  machinePollMs?: number;
  machineWaitMs?: number;
  reviewWaitMs?: number;
  envRetryMs?: number;
}

interface Outcome {
  status: Extract<JobStatus, "passed" | "failed" | "waiting" | "skipped">;
  summary?: string;
  log?: string;
  links?: { label: string; url: string }[];
  steps?: ShipStep[];
  verdict?: JobRun["verdict"];
  /** What the failure was, to tell progress from one attempt to the next (JobRun.sig). */
  sig?: string;
  /** Triage already done where the failure was seen (CI re-runs in the ship node). */
  class?: Exclude<FailureClass, "dispute">;
  /** run: sandbox violations in the failing command. */
  violations?: number;
  /** run: the failing command's own output (its tail): what triage reads, not the other commands' output. */
  failOut?: string;
  /** The node's brain turn broke. */
  brainError?: boolean;
  /** ship, a project of many: the repositories the failure is in. */
  repos?: string[];
}

/** A pull request's CI as it ended: red with what failed (and, after re-runs, what that is), or green. */
interface CiResult {
  failed: boolean;
  summary: string;
  log?: string;
  head?: string;
  sig?: string;
  /** Only the failing runs' log (triage reads it: none is the computer's). */
  failLog?: string;
  checks?: Check[];
  names?: string[];
  runs?: string[];
  class?: Exclude<FailureClass, "dispute">;
}

/** A note of workflow_verdict as the agent gives it. */
export interface NoteInput {
  id?: string;
  file?: string;
  line?: number;
  text: string;
  blocking?: boolean;
}
const noteNum = (id: string): number => Number(/^n(\d+)$/.exec(id)?.[1] ?? 0);
/** The open notes that send the work back, by id: "n2,n5". */
const openBlocking = (notes: VerdictNote[] | undefined): string[] =>
  (notes ?? []).filter((x) => x.state === "open" && x.blocking).map((x) => x.id).sort((a, b) => noteNum(a) - noteNum(b));
/** "- [n2] web/a.ts:12 — rename x" (`ids`: with the id). */
const noteLine = (x: VerdictNote, ids = true): string => `- ${ids ? `[${x.id}] ` : ""}${x.file ? `${x.file}${x.line ? `:${x.line}` : ""} — ` : ""}${x.text}`;

/** A line about one of a project's repositories: "web: PR #41 merged". */
const inRepo = (repo: string, what: string): string => t("workflow.ship.cardRepo", { repo, what });

/** A commit hash (7–40 hex digits, letters and digits both): the coder's words, not the person's. */
const COMMIT_HASH = /\b(?=[0-9a-f]*\d)(?=[0-9a-f]*[a-f])[0-9a-f]{7,40}\b/i;

const firstLine = (s: string, n = 200): string => {
  const l = s.trim().split("\n").find((x) => x.trim())?.trim() ?? "";
  return l.length > n ? `${l.slice(0, n - 1)}…` : l;
};

/**
 * A verdict's line for the person (the node's line, the question when the work waits for them): the reviewer's words
 * for them (`gist`), else the notes' first line unless it is the coder's (commit hashes mean nothing to a person).
 */
export function verdictSummary(verdict: "pass" | "fail" | "changes", notes: string, gist = ""): string {
  const first = firstLine(notes.trim(), 160);
  const plain = firstLine(gist.trim(), 160) || (COMMIT_HASH.test(first) ? "" : first);
  if (verdict === "pass") return plain || t("workflow.approved");
  if (verdict === "changes") return plain ? t("workflow.changes", { notes: plain }) : t("workflow.changesPlain");
  return plain ? t("workflow.failedVerdict", { notes: plain }) : t("workflow.failedPlain");
}

/** A node's cost so far plus what it spent now. */
function addCost(a: JobRun["cost"], b: { usd?: number; tokens?: number } | undefined): JobRun["cost"] {
  if (!b || (!b.usd && !b.tokens)) return a;
  const usd = (a?.usd ?? 0) + (b.usd ?? 0);
  const tokens = (a?.tokens ?? 0) + (b.tokens ?? 0);
  return { ...(usd ? { usd: Math.round(usd * 1e6) / 1e6 } : {}), ...(tokens ? { tokens } : {}) };
}
const head = (s: string, n: number): string => (s.length > n ? `${s.slice(0, n)}…` : s);
/** "1a2b3c4d" for one repository, "web 1a2b3c4d, api 5e6f7a8b" for several. */
const shortShas = (f: CommitFacts | undefined): string => Object.entries(f ?? {}).map(([r, x]) => (r === "." ? x.sha.slice(0, 8) : `${r} ${x.sha.slice(0, 8)}`)).join(", ");
/** The diff command(s) from a pass's commits to now. */
const diffSince = (f: CommitFacts): string => Object.entries(f).map(([r, x]) => `\`git diff ${x.sha.slice(0, 8)}..HEAD\`${r === "." ? "" : ` in ${r}`}`).join(", ");
export const emptyTally = (): FlowTally => ({ conflict: 0, environment: 0, flake: 0, defect: 0, dispute: 0, kept: 0, yesKept: 0, yesAsked: 0 });
/** What a job keeps from one attempt to the next: its cost and its earlier word, its notes and how its fixes went. */
function carried(j: JobRun | undefined): Partial<JobRun> {
  if (!j) return {};
  const out: Partial<JobRun> = {};
  for (const k of ["cost", "staleTurns", "prev", "notes", "fixes", "stuck", "sig", "class", "ciGreen", "approved", "flaky"] as const) if (j[k] !== undefined) (out as Record<string, unknown>)[k] = j[k];
  return out;
}
/**
 * How many times a red on a patch that was green is run again: twice on the very same commits; once when the base was
 * merged in since, for then the base may be what broke it (and a defect goes to the coder after one re-run).
 */
const flakeReruns = (green: CommitFacts | undefined, now: CommitFacts | undefined): number => (sameSha(green, now) ? FLAKE_RERUNS : 1);
const tailOf = (s: string, n: number): string => (s.length > n ? `…${s.slice(-n)}` : s);

/** What a node is, in words the person reads. */
export function nodeLabel(n: WorkflowNode): string {
  return n.title?.trim() || t(`workflow.kind.${n.kind}`);
}

export function stageLabel(s: WorkflowStage): string {
  return s.title?.trim() || s.nodes.map(nodeLabel).join(" + ");
}

function thinkingWords(th?: ThinkingChoice): string {
  if (!th) return "";
  return [th.brain, th.model, th.effort ?? th.preset].filter(Boolean).join(" · ");
}

function shipWords(o: ShipOptions): string {
  return [o.pr ? "PR" : "", o.waitCi ? "CI" : "", o.merge ? `merge${o.method && o.method !== "squash" ? ` (${o.method})` : ""}` : ""].filter(Boolean).join(", ") || "commit";
}

/** A workflow in one line: "code (claude-code · opus · high) → review (codex) → ship (PR, CI, merge)". */
export function pipelineLine(stages: WorkflowStage[], o: { remote: boolean; agentName?: (id: string) => string } = { remote: true }): string {
  return stages
    .map((s) =>
      s.nodes
        .map((n) => {
          const bits = [n.agent ? (o.agentName?.(n.agent) ?? n.agent) : "", thinkingWords(n.thinking)].filter(Boolean).join(", ");
          const what = n.kind === "ship" ? shipWords(n.ship ?? shipDefaults(o.remote)) : n.kind === "run" ? (n.commands ?? []).join(", ") : bits;
          const name = n.title?.trim() ? `${n.title.trim()} [${n.kind}]` : n.kind;
          return what ? `${name} (${what})` : name;
        })
        .join(" ∥ "),
    )
    .join(" → ");
}

export class WorkflowEngine {
  private readonly h: FlowHost;
  private pollMs: number;
  private ciTimeoutMs: number;
  private noChecksMs: number;
  private machinePollMs: number;
  private machineWaitMs: number;
  private reviewWaitMs = REVIEW_WAIT_MS;
  private envRetryMs = ENV_RETRY_MS;
  private chain = new Map<string, Promise<unknown>>();
  private timers = new Set<NodeJS.Timeout>();
  private stopped = false;
  /** Started on the hub that leads: only there does a read of reviews heal stale pages (a standby only shows them). */
  private started = false;

  constructor(h: FlowHost, o: FlowOptions = {}) {
    this.h = h;
    this.pollMs = o.pollMs ?? CI_POLL_MS;
    this.ciTimeoutMs = o.ciTimeoutMs ?? CI_TIMEOUT_MS;
    this.noChecksMs = o.noChecksMs ?? NO_CHECKS_MS;
    this.machinePollMs = o.machinePollMs ?? MACHINE_POLL_MS;
    this.machineWaitMs = o.machineWaitMs ?? MACHINE_WAIT_MS;
  }

  /** Timings (tests poll CI fast). */
  configure(o: FlowOptions): void {
    if (o.pollMs !== undefined) this.pollMs = o.pollMs;
    if (o.ciTimeoutMs !== undefined) this.ciTimeoutMs = o.ciTimeoutMs;
    if (o.noChecksMs !== undefined) this.noChecksMs = o.noChecksMs;
    if (o.machinePollMs !== undefined) this.machinePollMs = o.machinePollMs;
    if (o.machineWaitMs !== undefined) this.machineWaitMs = o.machineWaitMs;
    if (o.reviewWaitMs !== undefined) this.reviewWaitMs = o.reviewWaitMs;
    if (o.envRetryMs !== undefined) this.envRetryMs = o.envRetryMs;
  }

  /** Changes to one task's flow, one at a time. The runner's budget and overlap writes go through it too. */
  locked<T>(id: string, fn: () => Promise<T> | T): Promise<T> {
    const prev = this.chain.get(id) ?? Promise.resolve();
    const next = prev.then(fn, fn) as Promise<T>;
    this.chain.set(
      id,
      next.catch(() => {}),
    );
    return next;
  }

  private sleep(ms: number): Promise<void> {
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        this.timers.delete(timer);
        resolve();
      }, ms);
      timer.unref();
      this.timers.add(timer);
    });
  }

  stop(): void {
    this.stopped = true;
    this.started = false;
    for (const timer of this.timers) clearTimeout(timer);
    this.timers.clear();
  }

  start(): void {
    this.stopped = false;
    this.started = true;
  }

  /** The workflow a new task of the project goes through: the one named, else the project's default, else Quick. */
  runFor(p: Pick<Project, "workflows">, named?: string): WorkflowRun | { error: string } {
    const list = p.workflows ?? [];
    const w: Workflow | undefined = named?.trim() ? (workflowFor(list, named) ?? (/^quick$/i.test(named.trim()) ? QUICK_WORKFLOW : undefined)) : workflowFor(list);
    if (!w) return { error: `No workflow “${named}” in this project. Its workflows: ${list.map((x) => `${x.name} (${x.id})`).join(", ") || "none (Quick)"}.` };
    return startRun(w);
  }

  /**
   * A workflow for one task alone (an agent's own stages, when no saved workflow fits): checked by the same rules as a
   * saved one, never saved. Problems come back in words for the agent to fix.
   */
  runInline(p: Project, w: { name?: unknown; maxRounds?: unknown; stages?: unknown }): WorkflowRun | { error: string } {
    let wf: Workflow;
    try {
      wf = cleanWorkflow({ name: typeof w.name === "string" && w.name.trim() ? w.name : "For this task", maxRounds: typeof w.maxRounds === "number" ? w.maxRounds : 3, stages: w.stages });
    } catch (e) {
      return { error: `Not started: ${(e as Error).message}` };
    }
    wf = { ...wf, id: ONCE_WORKFLOW_ID, name: wf.name || "For this task" };
    delete wf.isDefault;
    const problems = validateWorkflow(wf, { remote: p.remote, allRemote: allRemote(p), machine: p.machine });
    if (problems.length) return { error: `Not started — fix these and call again: ${problemsText(problems)}` };
    return startRun(wf);
  }

  private get(id: string): Task | undefined {
    return this.h.store.getTask(id);
  }

  private save(task: Task, flow: WorkflowRun, patch: Parameters<Store["updateTask"]>[1] = {}): Task {
    this.tick(flow, patch.status ?? task.status);
    const now = this.h.store.updateTask(task.id, { ...patch, flow }) ?? { ...task, flow };
    // A gate that got a new page, passed, was skipped or sent back, a task that ended: no other page of it waits now.
    this.tidyReviews(now);
    return now;
  }

  /**
   * The task's open reviews that no waiting gate and no end review points at (a page another replica made while it
   * also led, one its gate went on without): superseded, pointing at the page that counts now; closed when the task is
   * over. A page is made and pointed at in one synchronous step (keepReview), so this never sees one half made.
   */
  private tidyReviews(task: Task): void {
    if (task.kind === "stage") return;
    const open = this.h.reviews.openOf(task.id);
    if (!open.length) return;
    const over = task.status === "done" || task.status === "cancelled";
    for (const r of open) {
      if (!over && reviewIsCurrent(task.flow, r)) continue;
      const current = over ? undefined : currentReviewOf(task.flow, r);
      if (!this.h.reviews.supersede(r.id, { by: "hub", ...(over ? { closed: true } : current ? { current } : {}) })) continue;
      this.h.audit.append("core", "review.superseded", task.id, { review: r.id, ...(current ? { current } : {}) });
    }
  }

  /** Before a review is shown or answered: a stale page of the task is put right (on the leading hub only). */
  healReviews(taskId: string): void {
    if (!this.started) return;
    const task = this.get(taskId);
    if (task?.flow) this.tidyReviews(task);
  }

  /** The ledger: the time since the last change goes to what the task was doing, and what it does now is noted. */
  private tick(f: WorkflowRun, status: Task["status"]): void {
    const l = f.ledger ?? { workMs: 0, personMs: 0, aheadMs: 0 };
    const now = Date.now();
    const since = l.since ? Date.parse(l.since) : NaN;
    if (l.state && Number.isFinite(since) && now > since) {
      const ms = now - since;
      if (l.state === "person") l.personMs += ms;
      else {
        l.workMs += ms;
        if (l.open) l.aheadMs += ms;
      }
    }
    const state = status === "waiting_input" || status === "waiting_approval" ? "person" : status === "running" ? "work" : undefined;
    const open = openDecisions(f).length > 0;
    f.ledger = { workMs: l.workMs, personMs: l.personMs, aheadMs: l.aheadMs, ...(state ? { state, since: new Date(now).toISOString() } : {}), ...(state === "work" && open ? { open } : {}) };
  }

  private project(task: Task): Project | undefined {
    return task.projectId ? this.h.projects()?.get(task.projectId) : undefined;
  }

  /** The engine (not the runner) carries this task on now: a hub start leaves it to resume(). */
  owns(task: Task): boolean {
    const f = task.flow;
    if (!f || task.kind === "stage") return false;
    // Its work is done and the end review is being made: the engine carries it to the person's check.
    if (f.at >= f.stages.length) return !!f.endReview && !f.endReview.reviewId;
    if (f.moving || f.preparing) return true;
    const code = f.stages[f.at].nodes.find((n) => n.kind === "code");
    return !code || f.jobs[code.id]?.status !== "running";
  }

  // ----- the task's own turns (the code node) -----

  /**
   * runTask: the worktree is ready. A fresh flow starts its first stage; the runner runs the task's own turn now when
   * the current stage has a code node at work (`extra` goes into that turn's prompt).
   */
  enter(taskId: string): Promise<{ turn: boolean; extra?: string }> {
    return this.locked(taskId, () => {
      const task = this.get(taskId);
      const f = task?.flow;
      if (!task || !f || f.at >= f.stages.length) return { turn: true };
      const fresh = f.at === 0 && f.round === 0 && Object.values(f.jobs).every((j) => j.status === "pending" && !j.attempts);
      const stage = f.stages[f.at];
      const code = stage.nodes.find((n) => n.kind === "code");
      if (fresh) {
        const now = this.startStage(task, { ownTurn: true });
        // Its code goes to another computer first (or its worktree is made first): the engine runs the turn after.
        if (now.flow?.moving || now.flow?.preparing) return { turn: false };
        return code ? { turn: true, extra: this.codeBrief(now, code, { first: true }) } : { turn: false };
      }
      if (f.moving || f.preparing || f.weighing) return { turn: false };
      if (code && ["running", "failed"].includes(f.jobs[code.id]?.status ?? "")) {
        if (f.jobs[code.id].status === "failed") {
          f.jobs[code.id] = { ...f.jobs[code.id], status: "running", attempts: f.jobs[code.id].attempts + 1, startedAt: nowIso() };
          delete f.jobs[code.id].endedAt;
          this.save(task, f);
        }
        return { turn: true };
      }
      return { turn: false };
    });
  }

  /** The task's own turn ended without a question or a card: its code node passed (or it was a word in between). */
  codeTurnEnded(taskId: string, r: { text: string; answer?: string }): Promise<void> {
    return this.locked(taskId, async () => {
      const task = this.get(taskId);
      const f = task?.flow;
      if (!task || !f || task.status === "cancelled") return;
      const said = (r.answer || r.text || "").trim();
      // The turn a review was asked in: its end is that turn's, never a code node's.
      if (f.writing) return this.writerTurnOver(task);
      const stage = f.stages[f.at];
      const code = stage?.nodes.find((n) => n.kind === "code");
      const job = code ? f.jobs[code.id] : undefined;
      if (code && job?.staleTurns) {
        // The end of a turn from before a rework: the rework's own turn is still to come.
        f.jobs[code.id] = { ...job, staleTurns: job.staleTurns - 1 };
        if (!f.jobs[code.id].staleTurns) delete f.jobs[code.id].staleTurns;
        this.save(task, f);
        return;
      }
      if (!code || job?.status !== "running" || f.preparing || f.moving) {
        // The turn a gate asked for its review: without one kept, the hub's facts page opens.
        if (f.reviewAsk?.writer === task.id) return this.reviewTurnEnded(task);
        if (f.endReview?.asking === task.id) return this.endReviewTurnEnded(task);
        // A turn in between (the person or the starter wrote to it, maybe while the code node's worktree was made or its
        // code was on its way): the flow stands where it was.
        this.save(task, f, { ...this.settled(f), ...(f.at >= f.stages.length ? {} : { result: said || task.result }) });
        return;
      }
      const verdict = job.verdict;
      let failed = verdict === "fail" || verdict === "changes";
      // Done means something here and part of it was not shown: one more turn for it (once), before anyone reviews.
      if (!failed && !f.proofAsked && unproven(f).some((c) => !c.proof)) {
        f.proofAsked = true;
        this.save(task, f, { result: said || task.result, status: "running" });
        this.h.codeTurn(task, ["Before this stage ends: part of what done means for this task has no proof yet.", ...this.criteriaLines(f), "Show each one now, then end your turn."].join("\n"));
        return;
      }
      const cost = addCost(job.cost, this.h.spent?.(task.conversationId, job.startedAt));
      let summary = firstLine(said) || t("workflow.done");
      let log = head(said, FAILURE_LOG);
      // On another computer: its work goes back to the remote before the flow goes on.
      if (!failed) {
        const back = await this.handBack(task, code);
        if (back) [failed, summary, log] = [true, back.summary, back.log];
      }
      // What it left uncommitted is committed: the facts its result stands on cover what the next nodes read.
      if (!failed) f.facts = await this.takeFacts(task, { writer: code });
      f.jobs[code.id] = { ...job, status: failed ? "failed" : "passed", endedAt: nowIso(), summary, log, ...(cost ? { cost } : {}), ...(!failed ? { facts: f.facts } : {}) };
      const now = this.save(task, f, { result: said || task.result, status: "running" });
      this.advance(now);
    });
  }

  /** The task's own turn broke (its brain): the code node is red; the task is failed as any task (Retry runs it again). */
  codeTurnFailed(taskId: string, error: string): Promise<void> {
    return this.locked(taskId, () => {
      const task = this.get(taskId);
      const f = task?.flow;
      if (!task || !f) return;
      // The review turn broke: the facts page now, the gate (or the end) still waits for the person.
      if (f.writing) return this.writerTurnOver(task, { error: true });
      if (f.at >= f.stages.length) return;
      const code = f.stages[f.at].nodes.find((n) => n.kind === "code");
      if (!code || f.jobs[code.id]?.status !== "running" || f.preparing || f.moving) return;
      const cost = addCost(f.jobs[code.id].cost, this.h.spent?.(task.conversationId, f.jobs[code.id].startedAt));
      f.jobs[code.id] = { ...f.jobs[code.id], status: "failed", endedAt: nowIso(), summary: firstLine(error), ...(cost ? { cost } : {}) };
      this.save(task, f);
    });
  }

  /** The task's own review turn will not end in the engine's hearing (its brain hit a limit): as if it ended now. */
  reviewTurnStopped(taskId: string): Promise<void> {
    return this.locked(taskId, () => {
      const task = this.get(taskId);
      if (task?.flow?.writing) return this.writerTurnOver(task, { error: true });
    });
  }

  /** The end of the task's own review turn (or its break): the review it was for, if still wanted; else nothing moves. Inside the lock. */
  private writerTurnOver(task: Task, o: { error?: boolean } = {}): Promise<void> {
    const f = task.flow!;
    delete f.writing;
    // A broken or limited turn left the task failed or paused: it stands where the flow is.
    const now = this.save(task, f, { ...this.settled(f), ...(o.error ? { error: undefined, resumeAt: undefined } : {}) });
    if (f.reviewAsk?.writer === now.id) return this.reviewTurnEnded(now);
    if (f.endReview?.asking === now.id) return this.endReviewTurnEnded(now);
    return Promise.resolve();
  }

  // ----- child tasks (review and agent nodes) -----

  /** A child's turn ended (or broke): its node passes or fails by its verdict. */
  stageTaskEnded(childId: string, r: { text: string; answer?: string; error?: string; cancelled?: boolean }): Promise<void> {
    const child = this.get(childId);
    if (!child?.parentTaskId) return Promise.resolve();
    return this.locked(child.parentTaskId, async () => {
      const task = this.get(child.parentTaskId!);
      const f = task?.flow;
      if (!task || !f || task.status === "cancelled") return;
      const id = Object.keys(f.jobs).find((k) => f.jobs[k].taskId === childId && f.jobs[k].status === "running");
      if (!id) {
        // The child's turn a gate asked for its review.
        if (f.reviewAsk?.writer === childId) await this.reviewTurnEnded(task);
        else if (f.endReview?.asking === childId) await this.endReviewTurnEnded(task);
        return;
      }
      // Its stage is the current one, or one run ahead of a gate.
      const node = findNode(f.stages, id)?.node;
      if (!node) return;
      const job = f.jobs[id];
      const said = (r.answer || r.text || "").trim();
      let out: Outcome;
      if (r.error) out = { status: "failed", summary: firstLine(r.error), log: head([r.error, said].filter(Boolean).join("\n\n"), FAILURE_LOG), ...(r.cancelled ? {} : { brainError: true }) };
      else if (job.verdict === "pass") out = { status: "passed", summary: job.summary || firstLine(said) || t("workflow.approved"), log: head([job.log, said].filter(Boolean).join("\n\n"), FAILURE_LOG) };
      else if (job.verdict) out = { status: "failed", summary: job.summary || firstLine(said), log: head([job.log, said].filter(Boolean).join("\n\n"), FAILURE_LOG), verdict: job.verdict, ...(job.notes ? { sig: openBlocking(job.notes).join(",") } : {}) };
      else if (node.kind === "review") out = { status: "failed", summary: t("workflow.noVerdict"), log: head(said, FAILURE_LOG) };
      else out = { status: "passed", summary: firstLine(said) || t("workflow.done"), log: head(said, FAILURE_LOG) };
      if (out.status === "passed") {
        const back = await this.handBack(task, node);
        if (back) out = { status: "failed", ...back };
      }
      const cost = addCost(job.cost, this.h.spent?.(child.conversationId));
      if (cost) f.jobs[id] = { ...f.jobs[id], cost };
      // A writing agent's result: what it left is committed and the work stands on new facts.
      if (out.status === "passed" && this.writes(node) && !job.ahead) {
        f.facts = await this.takeFacts(task, { writer: node });
        f.jobs[id] = { ...f.jobs[id], facts: f.facts };
      }
      this.apply(task, f, id, out);
    });
  }

  /** A child task was cancelled (from its own page): its node is red. */
  stageTaskCancelled(childId: string): void {
    void this.stageTaskEnded(childId, { text: "", error: t("workflow.cancelledNode"), cancelled: true });
  }

  /**
   * workflow_verdict from an agent node: pass, fail (red; onFail applies) or changes (back to the coder with the
   * notes). Kept on its job; its turn's end decides.
   */
  verdict(taskId: string, verdict: "pass" | "fail" | "changes", notes: string | NoteInput[], still?: string[], gist = ""): Promise<{ ok: boolean; text: string }> {
    const task = this.get(taskId);
    if (!task) return Promise.resolve({ ok: false, text: "This task no longer exists." });
    const owner = task.kind === "stage" ? task.parentTaskId : task.flow ? task.id : undefined;
    if (!owner) return Promise.resolve({ ok: false, text: "workflow_verdict works only inside a node of a project task's workflow." });
    return this.locked(owner, () => {
      const parent = this.get(owner);
      const f = parent?.flow;
      if (!parent || !f || f.at >= f.stages.length) return { ok: false, text: "The workflow is not at a node of yours now." };
      const id = task.kind === "stage" ? Object.keys(f.jobs).find((k) => f.jobs[k].taskId === task.id && f.jobs[k].status === "running") : f.stages[f.at].nodes.find((n) => n.kind === "code" && f.jobs[n.id]?.status === "running")?.id;
      if (!id) return { ok: false, text: "The workflow is not at a node of yours now." };
      const plain = typeof notes === "string" ? notes.trim() : "";
      // A plain string is one note: it sends the work back (changes, fail); on a pass it is what was checked, no note.
      const given: NoteInput[] =
        typeof notes === "string"
          ? plain && verdict !== "pass"
            ? [{ text: plain, blocking: true }]
            : []
          : (Array.isArray(notes) ? notes : []).filter((x) => x && typeof x.text === "string" && x.text.trim()).slice(0, 40);
      // A re-check: the earlier open notes it does not name in `still` are fixed.
      const before = f.jobs[id].notes ?? [];
      const stand = new Set((still ?? []).filter((x) => typeof x === "string"));
      const wasOpen = new Set(before.filter((x) => x.state === "open").map((x) => x.id));
      const list: VerdictNote[] = before.map((x) => (x.state === "open" && !stand.has(x.id) ? { ...x, state: "resolved" } : { ...x }));
      let next = Math.max(0, ...list.map((x) => noteNum(x.id))) + 1;
      for (const x of given) {
        const text = x.text.trim().slice(0, 2000);
        const blocking = verdict === "pass" ? false : x.blocking !== false;
        const where = { ...(typeof x.file === "string" && x.file.trim() ? { file: x.file.trim().slice(0, 300) } : {}), ...(typeof x.line === "number" && Number.isInteger(x.line) && x.line > 0 ? { line: x.line } : {}) };
        // The same note again (by its id, or the same words, as a reviewer that does not use `still` says it): it stands.
        const same = list.find((y) => wasOpen.has(y.id) && ((x.id && y.id === x.id) || y.text === text));
        if (same) Object.assign(same, { state: "open", blocking, text, ...where });
        else list.push({ id: `n${next++}`, text, blocking, ...where, state: "open" });
      }
      // A pass: what still stands rides along, it sends nothing back.
      if (verdict === "pass") for (const x of list) if (x.state === "open") x.blocking = false;
      const blocking = list.filter((x) => x.state === "open" && x.blocking);
      // Changes with nothing blocking open: the node passes, its other notes ride along.
      const really = verdict === "changes" && !blocking.length ? "pass" : verdict;
      const items = typeof notes !== "string" || list.length > 0;
      const open = list.filter((x) => x.state === "open");
      const words = plain || blocking.map((x) => x.text).join("; ") || open.map((x) => x.text).join("; ");
      const summary = verdictSummary(really, really === "pass" ? plain : words, gist);
      const log = items && open.length ? open.map((x) => noteLine(x)).join("\n") : plain;
      f.jobs[id] = { ...f.jobs[id], verdict: really, summary, ...(log ? { log: head(log, FAILURE_LOG) } : {}), ...(list.length ? { notes: list } : {}) };
      this.save(parent, f);
      const then =
        really === "pass"
          ? verdict === "changes"
            ? "None of your notes blocks, so the stage passes; they ride along."
            : "The stage passes with it."
          : really === "changes"
            ? `The work goes back to the coder with your notes (${blocking.map((x) => x.id).join(", ")}), then comes back to you.`
            : "The stage is red with it.";
      return { ok: true, text: `Verdict noted (${really}). ${then} End your turn now with a short summary.` };
    });
  }

  // ----- stages -----

  /**
   * The flow comes to the current stage (forward, or back after a fix): a passed node there is weighed against the
   * facts the work stands on now. When one needs to know what changed since its pass (its `paths`, a gate's OK), that
   * is read first (`weighing`), then the stage starts.
   */
  private enterStage(task: Task, o: { ownTurn?: boolean; codeText?: string } = {}): Task {
    const f = task.flow!;
    delete f.weighing;
    // A fix changed a repository merged already: that needs a follow-up of its own, the person says.
    const moved = (f.merged ?? []).filter((r) => f.mergedAt?.[r] && f.facts?.[r] && f.facts[r].sha !== f.mergedAt[r]);
    if (moved.length) {
      f.stopped = t("workflow.merged.needsFollowUp", { repos: moved.join(", ") });
      f.stopKind = "merged";
      const now = this.save(task, f, { status: "waiting_input", question: f.stopped });
      this.h.audit.append("core", "workflow.stop", task.id, { stage: f.stages[f.at]?.id ?? null, kind: "merged", repos: moved });
      void this.h.notifyStopped(now, f.stopped);
      return now;
    }
    const stage = f.stages[f.at];
    const need = stage.nodes.some((n) => {
      const j = f.jobs[n.id];
      if (n.kind === "gate") return j?.status === "passed" && !!j.approved && !!f.facts && !samePatch(j.approved.facts, f.facts);
      return j?.status === "passed" && !j.ahead && !!j.facts && !!f.facts && !samePatch(j.facts, f.facts) && !!n.paths?.length;
    });
    if (!need || !this.project(task)) return this.startStage(task, { ...o, weigh: true });
    const token = `w${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;
    f.weighing = token;
    const now = this.save(task, f, { status: "running", question: undefined });
    void this.weigh(now.id, token, o);
    return now;
  }

  /** What changed in the task's change since each passed node's pass (one read per distinct pass), then the stage starts. */
  private async weigh(taskId: string, token: string, o: { codeText?: string }): Promise<void> {
    const first = this.get(taskId);
    const f0 = first?.flow;
    const p = first && this.project(first);
    if (!first || !f0 || f0.weighing !== token) return;
    const at = f0.at;
    const deltas = new Map<string, TaskDelta>();
    const projects = this.h.projects();
    if (p && projects && f0.facts && first.worktree) {
      let v: { task: Task; p: Project } | undefined;
      try {
        v = this.view(first, p, f0.head ?? p.machine);
      } catch {
        v = undefined;
      }
      const read = new Map<string, TaskDelta | undefined>();
      for (const n of f0.stages[at].nodes) {
        const j = f0.jobs[n.id];
        // A gate's change is counted from the person's OK.
        const from = n.kind === "gate" && j?.approved ? j.approved.facts : j?.facts;
        if (!v || j?.status !== "passed" || !from || samePatch(from, f0.facts)) continue;
        const key = Object.entries(from).map(([r, x]) => `${r}:${x.sha}`).sort().join("|");
        if (!read.has(key)) read.set(key, await projects.delta(v.task, v.p, from).catch(() => undefined));
        const d = read.get(key);
        if (d) deltas.set(n.id, d);
      }
    }
    await this.locked(taskId, () => {
      const now = this.get(taskId);
      const f = now?.flow;
      // The hub stops: the flag stays for resume(). The flow moved on meanwhile (an act, a rework): this weigh is stale.
      if (!now || !f || this.stopped || f.weighing !== token || f.at !== at || now.status === "cancelled") return;
      delete f.weighing;
      this.startStage(now, { ...o, weigh: true, deltas });
    });
  }

  /**
   * The current stage's nodes start (each one not passed yet). `ownTurn`: the runner runs the code node's turn itself.
   * `weigh`: the flow came here on its way (not a retry): a passed node is kept only while the facts it looked at hold.
   */
  private startStage(task: Task, o: { ownTurn?: boolean; codeText?: string; weigh?: boolean; deltas?: Map<string, TaskDelta> } = {}): Task {
    const f = task.flow!;
    // An earlier stage's move (or worktree) that never ended (the work went back meanwhile) is not this stage's.
    delete f.moving;
    delete f.preparing;
    delete f.weighing;
    const stage = f.stages[f.at];
    const start: WorkflowNode[] = [];
    let kept = false;
    const keptNow: WorkflowNode[] = [];
    const againNow: WorkflowNode[] = [];
    const heldNow: string[] = [];
    for (const n of stage.nodes) {
      const was = f.jobs[n.id] ?? { status: "pending", attempts: 0 };
      // Run ahead of a gate: what it found counts now, and one still at work goes on.
      if (was.ahead) {
        delete f.jobs[n.id].ahead;
        kept = true;
        if (was.status !== "pending") continue;
      }
      if (was.status === "skipped") continue;
      let mode: JobRun["mode"];
      // A gate asked again shows what changed since the person last saw the work (their OK, or the page they sent back).
      let gateSince: CommitFacts | undefined = n.kind === "gate" && was.status !== "passed" ? was.since : undefined;
      if (was.status === "passed") {
        if (!o.weigh) continue;
        // The person's OK holds across a change of the same intent (approvalHolds); otherwise the gate asks again and
        // its page shows what changed since the OK.
        if (n.kind === "gate" && was.approved) {
          const meta = this.project(task)?.meta;
          const delta = o.deltas?.get(n.id);
          const hold = approvalHolds(meta?.keepApproval ?? "small", was.approved.facts, f.facts, delta, meta?.protectedPaths ?? []);
          f.tally = { ...emptyTally(), ...f.tally };
          if (hold.holds) {
            f.tally.yesKept++;
            const small = hold.why !== "same";
            const files = (delta?.files ?? []).map((x) => x.path);
            const line = small ? t("workflow.yes.held", { lines: `+${(delta?.files ?? []).reduce((a, x) => a + x.added, 0)} −${(delta?.files ?? []).reduce((a, x) => a + x.deleted, 0)}`, files: (files.length > 5 ? [...files.slice(0, 5), "…"] : files).join(", ") }) : undefined;
            f.jobs[n.id] = { ...was, kept: { why: small ? "yesSmall" : "yesSame", at: nowIso() }, ...(line ? { summary: line } : {}) };
            if (line) heldNow.push(line);
            else keptNow.push(n);
            continue;
          }
          f.tally.yesAsked++;
          gateSince = was.approved.facts;
        }
        const fr = n.kind === "gate" ? ({ do: "again" } as const) : freshness(n, was, f.facts, o.deltas?.get(n.id));
        if (fr.do === "keep") {
          f.jobs[n.id] = { ...was, kept: { why: fr.why, at: nowIso() } };
          keptNow.push(n);
          continue;
        }
        if (fr.do === "delta" || fr.do === "catchUp") mode = fr.do;
        againNow.push(n);
      }
      // What a review or agent node said when it passed: its next child hears it.
      const said = was.status === "passed" && (n.kind === "review" || n.kind === "agent") && (was.summary || was.log);
      const prev = said ? { round: f.round, ...(was.verdict ? { verdict: was.verdict } : {}), ...(was.summary ? { summary: was.summary } : {}), ...(was.log ? { log: was.log } : {}) } : was.prev;
      f.jobs[n.id] = {
        ...carried(was),
        status: n.kind === "gate" ? "waiting" : "running",
        attempts: was.attempts + 1,
        startedAt: nowIso(),
        ...(prev ? { prev } : {}),
        ...(mode && was.facts ? { mode, since: was.facts } : {}),
        ...(gateSince ? { since: gateSince } : {}),
      };
      if (!prev) delete f.jobs[n.id].prev;
      // A gate that asks again asks anew: the OK it had is no longer one.
      if (n.kind === "gate") delete f.jobs[n.id].approved;
      start.push(n);
    }
    if (keptNow.length) {
      f.tally = { ...emptyTally(), ...f.tally };
      f.tally.kept += keptNow.length;
      const sha = shortShas(f.jobs[keptNow[0].id].facts);
      this.h.store.addMessage({ conversationId: task.conversationId, role: "system", parts: [{ type: "note", text: t("workflow.converge.kept", { nodes: keptNow.map(nodeLabel).join(", "), sha }) }], status: "complete", taskId: task.id });
    }
    if (againNow.length) this.h.store.addMessage({ conversationId: task.conversationId, role: "system", parts: [{ type: "note", text: t("workflow.converge.again", { nodes: againNow.map(nodeLabel).join(", ") }) }], status: "complete", taskId: task.id });
    for (const line of heldNow) this.h.store.addMessage({ conversationId: task.conversationId, role: "system", parts: [{ type: "note", text: line }], status: "complete", taskId: task.id });
    // A code node that catches up with work made after it: it hears what changed.
    const catching = stage.nodes.find((n) => n.kind === "code" && start.includes(n) && f.jobs[n.id].mode === "catchUp");
    if (catching && !o.codeText) o = { ...o, codeText: `The work you build on changed since your result (${diffSince(f.jobs[catching.id].since!)}): bring your part in line with it, or say nothing needs to change. Commit with project_commit and end your turn.` };
    // Everything here ran ahead already, or was kept: the stage is through (or red, or still at work) without starting anything.
    if (!start.length && (kept || keptNow.length || heldNow.length)) {
      this.advance(this.save(task, f, { status: "running", question: undefined }));
      return this.get(task.id) ?? task;
    }
    const code = stage.nodes.find((n) => n.kind === "code" && start.includes(n));
    const gate = stage.nodes.find((n) => n.kind === "gate" && start.includes(n));
    const patch: Parameters<Store["updateTask"]>[1] = gate ? { status: "waiting_input", question: t("workflow.gate", { stage: stageLabel(stage) }) } : { status: "running", question: undefined };
    if (code?.thinking) patch.thinking = code.thinking;
    let now = this.save(task, f, patch);
    // A gate: the worker prepares the page the person checks (the hub's facts without one); the person hears once it is there.
    if (gate) now = this.askReview(now, gate);
    const p = this.project(now);
    // The first stage that writes: the task's worktree is made first (stages before it only read the project's folder).
    if (p && !now.worktree && stageNeedsWorktree({ ...stage, nodes: start }, (n) => this.machineOf(p, n) !== p.machine)) {
      f.preparing = true;
      for (const n of start) if (n.kind !== "gate") f.jobs[n.id] = { ...f.jobs[n.id], summary: t("workflow.preparing") };
      now = this.save(now, f);
      void this.prepare(now.id, start, { ...(o.codeText ? { codeText: o.codeText } : {}) });
      return now;
    }
    return this.goOn(now, start, o);
  }

  /** The stage's nodes go on: its code to the computers they run on first (they start once it is there), else they start. */
  private goOn(task: Task, start: WorkflowNode[], o: { ownTurn?: boolean; codeText?: string }): Task {
    const f = task.flow!;
    const p = this.project(task);
    if (p && this.mustMove(f, p, start)) {
      f.moving = true;
      const words = this.movingWords(p, start);
      for (const n of start) if (n.kind !== "gate") f.jobs[n.id] = { ...f.jobs[n.id], summary: words };
      const now = this.save(task, f);
      void this.move(now.id, start, { ...(o.codeText ? { codeText: o.codeText } : {}) });
      return now;
    }
    return this.launch(task, start, o);
  }

  /**
   * The task's worktree is made (the host's prepareWorkspace), then the stage goes on as it would have. When it cannot
   * be made, the stage's nodes are red with why and the task stops for the person (retry makes it again).
   */
  private async prepare(taskId: string, nodes: WorkflowNode[], o: { codeText?: string }): Promise<void> {
    const first = this.get(taskId);
    if (!first?.flow) return;
    const at = first.flow.at;
    const attempts = new Map(nodes.map((n) => [n.id, first.flow!.jobs[n.id]?.attempts ?? 0]));
    let error: Error | undefined;
    let setupNote: string | undefined;
    try {
      // Kept already by an earlier try the hub's stop cut off: the host makes nothing, it only moves the sessions over.
      setupNote = (await this.h.prepareWorkspace(first)).setupNote;
    } catch (e) {
      error = e as Error;
    }
    await this.locked(taskId, async () => {
      const now = this.get(taskId);
      const f = now?.flow;
      // The hub stops: the flag stays for resume() to make it (again).
      if (!now || !f || this.stopped) return;
      const live = now.status === "cancelled" || f.at !== at ? [] : nodes.filter((n) => f.jobs[n.id]?.attempts === attempts.get(n.id) && ["running", "waiting"].includes(f.jobs[n.id]?.status));
      if (!live.length) {
        // Its stage is over (skipped, sent back): a flag a later stage set is that stage's.
        if (f.preparing && f.at === at) {
          delete f.preparing;
          this.save(now, f);
        }
        return;
      }
      delete f.preparing;
      if (error) {
        const summary = firstLine(error.message) || t("workflow.cancelledNode");
        for (const n of live) if (n.kind !== "gate") f.jobs[n.id] = { ...f.jobs[n.id], status: "failed", endedAt: nowIso(), summary, log: head(error.message, FAILURE_LOG) };
        const question = t("workflow.stopped", { stage: stageLabel(f.stages[at]), summary });
        f.stopped = question;
        const stopped = this.save(now, f, { status: "waiting_input", question });
        this.h.audit.append("core", "workflow.stop", now.id, { stage: f.stages[at].id, error: error.message });
        void this.h.notifyStopped(stopped, question);
        return;
      }
      for (const n of live) if (n.kind !== "gate" && f.jobs[n.id]) delete f.jobs[n.id].summary;
      // The facts of the new branch (the nodes start on them).
      f.facts = await this.takeFacts(this.save(now, f));
      const saved = this.save(now, f);
      // The setup's note goes to whoever works in the worktree first: the coder's turn, else the task's chat.
      const code = live.find((n) => n.kind === "code");
      const note = setupNote ? `[Setup in the new worktree] ${setupNote}` : undefined;
      if (note && !code) this.h.store.addMessage({ conversationId: saved.conversationId, role: "system", parts: [{ type: "text", text: note }], status: "complete", taskId: saved.id });
      const codeText = note && code ? `${note}\n\n${o.codeText ?? this.codeBrief(saved, code, { first: !this.codeRan(saved) })}` : o.codeText;
      this.goOn(saved, live, { ...(codeText ? { codeText } : {}) });
    });
  }

  /** The stage's nodes start where they run. */
  private launch(task: Task, start: WorkflowNode[], o: { ownTurn?: boolean; codeText?: string }): Task {
    let now = task;
    const f = now.flow!;
    const p = this.project(now);
    // The commits each attempt runs on (a writer's are taken again when it ends).
    for (const n of start) f.jobs[n.id] = { ...f.jobs[n.id], facts: f.facts };
    now = this.save(now, f);
    for (const n of start) {
      const attempt = f.jobs[n.id].attempts;
      if (n.kind === "code") {
        // The task's own turns run on the code node's computer (in its worktree there: runner placeOf).
        const m = p ? this.machineOf(p, n) : undefined;
        if (m && now.machineId !== m) now = this.h.store.updateTask(now.id, { machineId: m }) ?? now;
        if (!o.ownTurn) this.h.codeTurn(now, o.codeText ?? this.codeBrief(now, n, { first: !this.codeRan(now) }));
      } else if (n.kind === "review" && !now.worktree) {
        // Every stage so far only read: there is no change to review.
        void this.done(now.id, n.id, attempt, { status: "passed", summary: t("workflow.nothingToReview") });
      } else if (n.kind === "review" || n.kind === "agent") now = this.startChild(now, n);
      else if (n.kind === "run") void this.runNode(now.id, n, attempt);
      else if (n.kind === "ship") void this.shipNode(now.id, n, attempt);
    }
    // A stage that is only the person's: what comes after and only reads starts meanwhile.
    const stage = f.stages[f.at];
    if (stage?.nodes.every((n) => (n.kind === "gate" ? f.jobs[n.id]?.status === "waiting" : ["passed", "skipped"].includes(f.jobs[n.id]?.status ?? "")))) {
      this.runAhead(now);
      now = this.get(now.id) ?? now;
    }
    return now;
  }

  // ----- where nodes run -----

  /** The computer a node runs on: the one it names, else the project's. */
  private machineOf(p: Project, n: WorkflowNode): string {
    return this.h.projects()!.nodeMachine(p, n.machine);
  }

  /** The computers the stage's code is wanted on (a gate needs none). */
  private targets(p: Project, nodes: WorkflowNode[]): string[] {
    return [...new Set(nodes.filter((n) => n.kind !== "gate").map((n) => this.machineOf(p, n)))];
  }

  /** Whose copy of the branch keeps the stage's work: its writer's, else its only computer's, else the project's. */
  private keeper(p: Project, nodes: WorkflowNode[]): string {
    const writer = nodes.find((n) => n.kind === "code" || n.kind === "agent");
    if (writer) return this.machineOf(p, writer);
    const all = this.targets(p, nodes);
    return all.length === 1 ? all[0] : all.includes(p.machine) || !all.length ? p.machine : all[0];
  }

  /** Some node runs elsewhere than where the newest work is, or has no worktree there yet: the code travels first. */
  private mustMove(f: WorkflowRun, p: Project, nodes: WorkflowNode[]): boolean {
    const head = f.head ?? p.machine;
    return this.targets(p, nodes).some((m) => m !== head || (m !== p.machine && !f.away?.[m]));
  }

  private movingWords(p: Project, nodes: WorkflowNode[]): string {
    const projects = this.h.projects()!;
    return t("workflow.away.moving", { computer: this.targets(p, nodes).map((m) => projects.computerOf(m)).join(", ") });
  }

  /** The task and its project as a node on `m` sees them: its worktree there, the hub's clone there as the repository. */
  private view(task: Task, p: Project, m: string, away = task.flow?.away): { task: Task; p: Project } {
    if (m === p.machine) return { task, p };
    const worktree = away?.[m];
    if (!worktree) throw new Error(`the task has no worktree on ${this.h.projects()!.computerOf(m)} yet`);
    return { task: { ...task, worktree }, p: this.h.projects()!.awayView(p, m) };
  }

  /** The newest work, on another computer, comes to the project's own worktree: committed and pushed there, caught up here. */
  private async bringHome(task: Task, p: Project, head: string): Promise<void> {
    const projects = this.h.projects()!;
    const v = this.view(task, p, head);
    await projects.commit(v.task, this.leftovers(task), undefined, v.p);
    await projects.push(v.task, v.p);
    if (task.worktree) await projects.catchUp(task, p);
  }

  /** What a node left uncommitted is committed with this message where it ran. */
  private leftovers(task: Task, n?: WorkflowNode): string {
    return `${task.title}${n ? ` (${n.title?.trim() || n.kind})` : ""}`;
  }

  /**
   * The code goes to the computers of the stage's nodes: pushed from where the newest work is (what was left
   * uncommitted there committed first), fetched on each of them (the hub's own clone there and the task's worktree of
   * it, set up the first time; the project's own worktree fast-forwards). A computer that is offline is waited for. Then
   * the nodes start; anything that fails turns them red with why.
   */
  private async move(taskId: string, nodes: WorkflowNode[], o: { codeText?: string }): Promise<void> {
    const first = this.get(taskId);
    const p = first && this.project(first);
    if (!first?.flow || !p) return;
    const at = first.flow.at;
    const attempts = new Map(nodes.map((n) => [n.id, first.flow!.jobs[n.id]?.attempts ?? 0]));
    /** The nodes still waiting for this move (one the person skipped meanwhile is not; a new attempt has a move of its own). */
    const live = (): WorkflowNode[] => {
      const now = this.get(taskId);
      const f = now?.flow;
      if (this.stopped || !now || !f || now.status === "cancelled" || f.at !== at) return [];
      return nodes.filter((n) => f.jobs[n.id]?.attempts === attempts.get(n.id) && ["running", "waiting"].includes(f.jobs[n.id]?.status));
    };
    const current = (): boolean => live().length > 0;
    const projects = this.h.projects()!;
    const away = { ...(first.flow.away ?? {}) };
    const keep = (): Promise<void> =>
      this.locked(taskId, () => {
        const now = this.get(taskId);
        if (!now?.flow) return;
        now.flow.away = { ...(now.flow.away ?? {}), ...away };
        this.save(now, now.flow);
      });
    let where = p.machine;
    try {
      const targets = this.targets(p, nodes);
      const head = first.flow.head ?? p.machine;
      const pending = targets.filter((m) => m !== head || (m !== p.machine && !away[m]));
      if (!allRemote(p)) {
        where = targets.find((m) => m !== p.machine) ?? head;
        throw new LocalizedError("workflow.away.needsRemote", { computer: projects.computerOf(where) });
      }
      if (pending.some((m) => m !== head)) {
        where = head;
        // Moving pushes the branch (and with it whatever a push starts on the remote): not for work that read outside content.
        const out = this.get(taskId);
        if (out && (out.tainted || this.h.tainted?.(out))) {
          where = pending.find((m) => m !== head) ?? head;
          throw new LocalizedError("workflow.away.tainted", { computer: projects.computerOf(where) });
        }
        if (!(await this.reach(taskId, nodes, head, current))) return;
        const v = this.view(first, p, head, away);
        await projects.commit(v.task, this.leftovers(first), undefined, v.p);
        await projects.push(v.task, v.p);
      }
      for (const m of pending) {
        where = m;
        if (!(await this.reach(taskId, nodes, m, current))) return;
        if (m === p.machine) {
          await projects.catchUp(first, p);
          continue;
        }
        const w = await projects.awayPrepare(first, p, m);
        away[m] = w.worktree;
        await keep();
        if (w.setupOutput || w.setupProblem) {
          this.h.store.addMessage({
            conversationId: first.conversationId,
            role: "system",
            parts: [...(w.setupOutput ? [{ type: "text" as const, text: `[On ${projects.computerOf(m)}, worktree ${w.worktree}] ${w.setupOutput}` }] : []), ...(w.setupProblem ? [{ type: "error" as const, message: w.setupProblem }] : [])],
            status: "complete",
            taskId: first.id,
          });
        }
      }
    } catch (e) {
      await keep();
      const left = await this.locked(taskId, () => {
        const still = live();
        const now = this.get(taskId);
        if (!still.length || !now?.flow?.moving) return still;
        delete now.flow.moving;
        this.save(now, now.flow);
        return still;
      });
      const out: Outcome = { status: "failed", summary: this.why(e, p, { machine: where, branch: first.branch }), log: (e as Error).message };
      for (const n of left) if (n.kind !== "gate") await this.done(taskId, n.id, attempts.get(n.id)!, out);
      return;
    }
    // What was left uncommitted went with the code: the facts are taken again.
    const moved = this.get(taskId);
    const facts = moved ? await this.takeFacts(moved) : undefined;
    await this.locked(taskId, () => {
      const still = live();
      if (!still.length) return;
      const now = this.get(taskId)!;
      const f = now.flow!;
      delete f.moving;
      f.facts = facts;
      f.away = { ...(f.away ?? {}), ...away };
      if (!Object.keys(f.away).length) delete f.away;
      f.head = this.keeper(p, nodes);
      // A node started this round has no line of its own yet: the one it has is the move's.
      for (const n of still) if (n.kind !== "gate" && f.jobs[n.id]) delete f.jobs[n.id].summary;
      this.launch(this.save(now, f), still, o);
    });
  }

  /** Waits for a computer to come online, the nodes saying so meanwhile. False: the stage changed (or the hub stopped). */
  private async reach(taskId: string, nodes: WorkflowNode[], machine: string, current: () => boolean): Promise<boolean> {
    const projects = this.h.projects()!;
    if (!projects.known(machine)) throw new LocalizedError("workflow.away.unknown", { computer: machine });
    const since = Date.now();
    let said: string | undefined;
    while (!projects.online(machine)) {
      if (!current()) return false;
      if (Date.now() - since > this.machineWaitMs) throw new LocalizedError("workflow.away.offline", { computer: projects.computerOf(machine), hours: Math.round(this.machineWaitMs / 3_600_000) });
      if (!said) {
        said = t("workflow.away.waiting", { computer: projects.computerOf(machine) });
        await this.say(taskId, nodes, said);
      }
      await this.sleep(this.machinePollMs);
    }
    if (said) {
      const p = this.project(this.get(taskId)!);
      if (p) await this.say(taskId, nodes, this.movingWords(p, nodes));
    }
    return current();
  }

  /** A line on the nodes while they wait to start. */
  private say(taskId: string, nodes: WorkflowNode[], words: string): Promise<void> {
    return this.locked(taskId, () => {
      const now = this.get(taskId);
      const f = now?.flow;
      if (!now || !f) return;
      for (const n of nodes) if (n.kind !== "gate" && f.jobs[n.id]) f.jobs[n.id] = { ...f.jobs[n.id], summary: words };
      this.save(now, f);
    });
  }

  /**
   * After a node on another computer that keeps the stage's work: what it left uncommitted is committed there and the
   * branch goes back to the remote. Undefined when done (or nothing to do); else why it failed.
   */
  private async handBack(task: Task, n: WorkflowNode): Promise<{ summary: string; log: string } | undefined> {
    const p = this.project(task);
    const f = task.flow;
    if (!p || !f) return undefined;
    const m = this.machineOf(p, n);
    if (m === p.machine || (f.head ?? p.machine) !== m || !f.away?.[m]) return undefined;
    try {
      const v = this.view(task, p, m);
      const projects = this.h.projects()!;
      await projects.commit(v.task, this.leftovers(task, n), undefined, v.p);
      await projects.push(v.task, v.p);
      return undefined;
    } catch (e) {
      return { summary: this.why(e, p, { machine: m, branch: task.branch }), log: (e as Error).message };
    }
  }

  /**
   * The task is over (done, cancelled, its project archived): its worktrees on other computers go. Work still only on
   * one of them goes back to the remote first, and the project's own worktree catches up with it (both best effort).
   */
  async leave(taskId: string): Promise<void> {
    // Nothing answers a review of a task that is over.
    this.h.reviews.closeOpen(taskId, "user");
    const task = this.get(taskId);
    const f = task?.flow;
    const p = task && this.project(task);
    if (!task || !f?.away || !p) return;
    const projects = this.h.projects()!;
    const head = f.head ?? p.machine;
    // The computer with the newest work keeps its worktree until that work is safely on the remote.
    let unsafe = head !== p.machine && !!f.away[head] && !projects.online(head);
    if (head !== p.machine && f.away[head] && projects.online(head)) {
      try {
        await this.bringHome(task, p, head);
      } catch (e) {
        // The hub stopped while the work was on its way home: its database is closed, and the next start settles it.
        if (this.stopped) return;
        this.h.audit.append("core", "workflow.away.handBack", task.id, { machine: head, error: (e as Error).message });
        unsafe = true;
      }
    }
    if (this.stopped) return;
    const gone: string[] = [];
    for (const [m, worktree] of Object.entries(f.away)) {
      if (unsafe && m === head) {
        this.h.audit.append("core", "project.worktree.keep", task.id, { machine: m, worktree, error: "its work is not on the remote yet" });
        continue;
      }
      try {
        if (!projects.online(m)) throw new Error("offline");
        await projects.awayRemove(task, p, m, worktree);
        gone.push(m);
      } catch (e) {
        this.h.audit.append("core", "project.worktree.keep", task.id, { machine: m, worktree, error: (e as Error).message });
      }
    }
    await this.locked(taskId, () => {
      const now = this.get(taskId);
      const nf = now?.flow;
      if (!now || !nf?.away) return;
      for (const m of gone) delete nf.away[m];
      if (!Object.keys(nf.away).length) delete nf.away;
      if (head !== p.machine && !nf.away?.[head]) delete nf.head;
      this.save(now, nf);
    });
  }

  /** The task's own agent has spoken in its conversation already (it knows the task's goal). */
  private codeRan(task: Task): boolean {
    return this.h.store.listMessages(task.conversationId, { limit: 50 }).some((m) => m.role === "assistant");
  }

  /** What the coder hears when its node starts: the stage, its job, what happened so far (and the task on a first turn). */
  private codeBrief(task: Task, n: WorkflowNode, o: { first: boolean }): string {
    const f = task.flow!;
    const stage = f.stages[f.at];
    const lines = [
      `[Workflow “${f.name}” — stage ${f.at + 1} of ${f.stages.length}: “${stageLabel(stage)}”${f.round ? `, rework round ${f.round}` : ""}]`,
      ...(n.prompt?.trim() ? [`This stage's job: ${n.prompt.trim()}`] : []),
      ...this.soFarLines(f),
      "Commit as you go with project_commit; end your turn when the stage's job is done (the workflow then goes on by itself).",
      ...(aheadOf(this.project(task)) === "off"
        ? []
        : ["A choice that is the person's to make (behaviour they would notice, something costly to undo, taste): do not stop for it and do not guess in silence. Call task_ask with `options` and `assume` (your own pick) and go on with the pick; they answer when they can."]),
    ];
    lines.push(...this.criteriaLines(f));
    if (!o.first) return lines.join("\n");
    return [`Task: ${task.title}`, "", task.goal, "", ...lines].join("\n");
  }

  /** "So far": every earlier node's summary and result, the latest in most detail, at most SO_FAR chars. */
  soFarLines(f: WorkflowRun): string[] {
    const done: string[] = [];
    let left = SO_FAR;
    for (let i = Math.min(f.at, f.stages.length) - 1; i >= 0 && left > 0; i--) {
      for (const n of f.stages[i].nodes) {
        const j = f.jobs[n.id];
        if (!j || j.status === "pending") continue;
        const steps = j.steps?.length ? ` [${j.steps.map((s) => `${s.id}: ${s.status}${s.summary ? ` — ${s.summary}` : ""}${s.url ? ` ${s.url}` : ""}`).join("; ")}]` : "";
        const top = `- ${stageLabel(f.stages[i])} / ${n.kind}${n.agent ? ` (${this.h.agentName(n.agent)})` : ""}: ${j.status}${j.summary ? ` — ${j.summary}` : ""}${steps}`;
        const detail = j.log && j.log.trim() !== j.summary ? `\n  ${head(j.log.trim(), Math.max(0, Math.min(1500, left - top.length - 4))).replace(/\n/g, "\n  ")}` : "";
        const entry = top + (left - top.length > 200 ? detail : "");
        done.push(head(entry, left));
        left -= entry.length + 1;
      }
    }
    if (f.pr) done.push(`- Pull request: #${f.pr.number} ${f.pr.url}`);
    return done.length ? ["So far (latest first):", ...done] : [];
  }

  /**
   * What a review or agent node said on an earlier pass, for its next child. A re-review checks its own notes first and
   * asks for more only for real problems: a fresh reviewer each round would find new taste to grade and never pass.
   */
  private againLines(n: WorkflowNode, prev: JobRun["prev"], notes?: VerdictNote[]): string[] {
    if (!prev) return [];
    const open = (notes ?? []).filter((x) => x.state === "open");
    const items = n.kind === "review" && open.length ? [`Your notes still open:\n${open.map((x) => noteLine(x)).join("\n")}`, "Call workflow_verdict with `still`: the ids of your notes that still stand; add new notes only for real problems."] : [];
    const said = [prev.summary, prev.log && prev.log.trim() !== prev.summary ? prev.log.trim() : undefined].filter(Boolean).join("\n");
    if (n.kind === "agent") return [`Your result on the previous pass (round ${prev.round}):\n${said || "—"}`, "Build on it: keep what still holds and change what this rework needs, rather than starting over."];
    if (n.kind !== "review") return [];
    return [
      `Your own verdict on the previous pass (round ${prev.round}): ${prev.verdict ?? "none"}${said ? `\n${said}` : ""}`,
      prev.verdict === "pass"
        ? "You passed it then and it changed since: look at what changed. Ask for changes only for a real problem the rework brought, not for taste you did not raise before."
        : "This is a re-review, not a fresh one. First check each of your earlier notes against the change as it is now and say which are fixed and which are not. Ask for more only for real problems: what the rework broke or brought, or what still keeps the change from its goal. Do not grade it again from scratch or add polish you did not ask for before. Pass when your earlier notes are fixed and nothing blocking is left.",
      ...items,
    ];
  }

  private startChild(task: Task, n: WorkflowNode): Task {
    const f = task.flow!;
    const p = this.project(task);
    // Its own stage: the current one, or a later one when it runs ahead of a gate.
    const at = findNode(f.stages, n.id)?.stage ?? f.at;
    const agentId = n.agent && this.h.hasAgent(n.agent) ? n.agent : task.agentId;
    const job = n.prompt?.trim();
    // On another computer than the project's: that computer, the task's worktree there.
    const m = p ? this.machineOf(p, n) : undefined;
    const away = p && m && m !== p.machine ? { machineId: m, worktree: f.away?.[m] } : undefined;
    const worktree = away?.worktree ?? task.worktree;
    const where = worktree ? `the task's git worktree ${worktree}${away ? ` on ${this.h.computerName(m!)}` : ""} (branch ${task.branch}, from ${p?.baseBranch ?? "the base"})` : p ? `the project's folder ${p.path} (read only: this stage has no worktree)` : "the task's worktree";
    const head = `This is one node of the workflow “${f.name}” of the project task “${task.title}”${p ? ` (project ${p.name})` : ""}: stage ${at + 1} of ${f.stages.length}, “${stageLabel(f.stages[at])}”${f.round ? `, rework round ${f.round}` : ""}.`;
    // Sent back by the person to this stage: the child hears their words, with what this stage answered the last time.
    const back = f.sentBack?.stage === f.stages[f.at].id ? f.sentBack : undefined;
    // A later pass: why the work went back, and what this node itself said the last time.
    const mine = f.jobs[n.id];
    // It passed before and the work changed since: it checks what changed (delta) or brings its part in line (catchUp).
    const since =
      mine?.mode === "delta" && mine.since
        ? [`You passed this at commit ${shortShas(mine.since)}. The work changed since: look at ${diffSince(mine.since)}. Does your pass still hold? Pass if it does; ask for changes only for a problem the change brought.`]
        : mine?.mode === "catchUp" && mine.since
          ? [`The work you build on changed since your result (${diffSince(mine.since)}): bring your part in line with it, or say nothing needs to change.`]
          : undefined;
    const again = [...(f.lastRework && !back ? [`Why the work went back (rework round ${f.lastRework.round}):\n${f.lastRework.text}`] : []), ...(since ?? this.againLines(n, back ? undefined : mine?.prev, mine?.notes))];
    const goal =
      n.kind === "review"
        ? [
            head,
            `You review the change before it goes further. Read it in ${where} with \`git diff ${p?.baseBranch ?? "main"}...HEAD\`, run what helps (tests, the app), and change no files.`,
            ...(job ? [`What to look at: ${job}`] : []),
            `The task's goal, for context:\n${task.goal}`,
            ...this.soFarLines(f),
            ...again,
            'End with workflow_verdict: verdict "pass" when it is good to go, "changes" with notes (what to fix and where) when it needs work, "fail" when it cannot pass at all; its gist says it to the person in one plain sentence. Then end your turn with a short summary.',
          ]
        : [
            head,
            `Your job here: ${job || "do what this stage is for, given the task's goal."}`,
            `You may use any of your tools for it; files of the project are in ${where}.`,
            `The task's goal, for context:\n${task.goal}`,
            ...this.soFarLines(f),
            ...again,
            'When you are done, say what you did in a few lines. If the work must go back to the coder, call workflow_verdict with "changes" and notes; if this stage cannot pass, "fail" with why.',
          ];
    if (back) {
      goal.splice(1, 0, `Sent back by the person:\n${back.text}`, ...(back.prevResult ? [`Your previous result:\n${back.prevResult}`] : []));
      delete f.sentBack;
    }
    const child = this.h.stageTask(task, { agentId, title: `${task.title} · ${nodeLabel(n)}`.slice(0, 60), goal: goal.join("\n\n"), ...(n.thinking ? { thinking: n.thinking } : {}), ...(away?.worktree ? { machineId: away.machineId, worktree: away.worktree } : {}) });
    f.jobs[n.id] = { ...f.jobs[n.id], taskId: child.id };
    return this.save(task, f);
  }

  /** A node's result: kept, then the stage looks whether it is through. Stale results (a reset, a stop) are dropped. */
  private done(taskId: string, nodeId: string, attempt: number, out: Outcome): Promise<void> {
    return this.locked(taskId, () => {
      const task = this.get(taskId);
      const f = task?.flow;
      if (!task || !f || task.status === "cancelled" || task.status === "done") return;
      const j = f.jobs[nodeId];
      if (!j || j.attempts !== attempt || (j.status !== "running" && j.status !== "waiting")) return;
      if (!j.ahead && !f.stages[f.at]?.nodes.some((n) => n.id === nodeId)) return;
      this.apply(task, f, nodeId, out);
    });
  }

  /** Progress inside a node (a ship node's steps) without ending it. */
  private progress(taskId: string, nodeId: string, attempt: number, patch: Partial<JobRun> | ((j: JobRun, f: WorkflowRun) => [Partial<JobRun>, Partial<WorkflowRun>?]), flowPatch: Partial<WorkflowRun> = {}): Promise<boolean> {
    return this.locked(taskId, () => {
      const task = this.get(taskId);
      const f = task?.flow;
      const j = f?.jobs[nodeId];
      if (!task || !f || !j || task.status === "cancelled" || j.attempts !== attempt || (j.status !== "running" && j.status !== "waiting")) return false;
      // A function reads the job as it is now (CI of many repositories settles side by side).
      const [jp, fp] = typeof patch === "function" ? patch(j, f) : [patch, flowPatch];
      f.jobs[nodeId] = { ...j, ...jp };
      Object.assign(f, fp ?? {});
      const waiting = Object.values(f.jobs).some((x) => x.status === "waiting" && x.approvalId);
      this.save(task, f, waiting ? { status: "waiting_approval" } : task.status === "waiting_approval" && !f.stopped ? { status: "running" } : {});
      return true;
    });
  }

  private apply(task: Task, f: WorkflowRun, nodeId: string, out: Outcome): void {
    const j = f.jobs[nodeId];
    const node = findNode(f.stages, nodeId)?.node;
    // Progress from the attempt before: a failure like the last one counts towards stuck; a pass or progress clears it.
    if (out.status === "passed") {
      // Red, then green on the same patch: it flaked.
      if (j.class === "flake" && j.tries?.check) {
        const name = j.tries.check;
        j.flaky = [...new Set([...(j.flaky ?? []), name])];
        f.tally = { ...emptyTally(), ...f.tally };
        f.tally.flaky = [...new Set([...(f.tally.flaky ?? []), name])];
        out = { ...out, summary: t("workflow.triage.flaky", { summary: out.summary ?? "", check: name }) };
      }
      if (node?.kind === "run" && j.facts) j.ciGreen = j.facts;
      delete j.sig;
      delete j.stuck;
    } else if (out.status === "failed" && node) {
      // What the failure is decides where it goes (failed()); only the code's own failures count towards its limits.
      const cls = out.class ?? this.triage(task, f, node, j, out);
      j.class = cls;
      if (out.repos?.length) j.failedIn = out.repos;
      else delete j.failedIn;
      f.tally = { ...emptyTally(), ...f.tally };
      f.tally[cls]++;
      if (cls === "flake") j.tries = { ...j.tries, check: (out.sig ?? "").split("\n")[0] || nodeLabel(node) };
    }
    if (out.status === "failed" && j.class === "defect") {
      const sig = out.sig ?? firstLine(out.summary ?? "", 300);
      const items = !!j.notes && out.sig !== undefined && !!out.verdict;
      const ids = (s: string | undefined) => (s ? s.split(",") : []);
      const was = j.sig;
      j.stuck = was === undefined ? 0 : progressed({ status: "failed", sig: was, ...(items ? { open: ids(was) } : {}) }, { status: "failed", sig, ...(items ? { open: ids(sig) } : {}) }) ? 0 : (j.stuck ?? 0) + 1;
      j.sig = sig;
    }
    f.jobs[nodeId] = { ...f.jobs[nodeId], status: out.status, endedAt: out.status === "waiting" ? undefined : nowIso(), ...(out.summary !== undefined ? { summary: out.summary } : {}), ...(out.log !== undefined ? { log: out.log } : {}), ...(out.links ? { links: out.links } : {}), ...(out.steps ? { steps: out.steps } : {}), ...(out.verdict ? { verdict: out.verdict } : {}) };
    if (!f.jobs[nodeId].endedAt) delete f.jobs[nodeId].endedAt;
    this.advance(this.save(task, f));
  }

  /** The stage is through: the next one, the end, or the failure's way. */
  private advance(task: Task): void {
    const f = task.flow!;
    if (f.at >= f.stages.length) return;
    const stage = f.stages[f.at];
    const jobs = stage.nodes.map((n) => [n, f.jobs[n.id]] as const);
    if (jobs.some(([, j]) => j?.status === "running" || j?.status === "waiting")) {
      // Only the person is waited for: what comes after and only reads starts meanwhile.
      if (jobs.every(([n, j]) => (j?.status !== "running" && j?.status !== "waiting") || (n.kind === "gate" && j?.status === "waiting"))) this.runAhead(task);
      return;
    }
    // Every red node of the stage at once: parallel checks each said something, the coder hears all of it.
    const failed = jobs.filter((x): x is readonly [WorkflowNode, JobRun] => x[1]?.status === "failed" && !x[0].allowFailure);
    if (failed.length) return this.failed(task, failed);
    // The boundary: nothing is delivered, and the task does not end, on a choice the person has not had a word on.
    const next = f.stages[f.at + 1];
    if (!next || next.nodes.some((n) => n.kind === "ship")) {
      // What the coder showed with a command, the hub runs again on the work as it is about to be delivered.
      if (!f.proved && (f.criteria ?? []).some((c) => !c.waived && c.proof?.command)) {
        if (!f.proving) {
          f.proving = true;
          this.save(task, f, { status: "running", question: undefined });
          void this.recheck(task.id);
        }
        return;
      }
      if (f.held) return;
      const red = (f.criteria ?? []).filter((c) => !c.waived && c.proof?.kind === "failed");
      let target: number | undefined;
      for (let i = f.at; i >= 0; i--) if (f.stages[i].nodes.some((n) => n.kind === "code")) { target = i; break; }
      const coder = target === undefined ? undefined : f.stages[target].nodes.find((n) => n.kind === "code");
      if (red.length && target !== undefined && (coder ? (f.jobs[coder.id]?.fixes ?? 0) : f.round) < 3 * f.maxRounds && !f.merged?.length) {
        const text = [
          "Before delivery the hub ran the checks of what done means again, on the work as it stands. These failed:",
          ...red.flatMap((c) => [`- ${c.id} “${c.text}”: \`${c.proof!.command}\` exited ${c.proof!.code ?? "with an error"}`, ...(c.proof!.output ? [tailOf(c.proof!.output, 1500)] : [])]),
          "Fix it, commit with project_commit, show each again with project_task_proof, and end your turn.",
        ].join("\n");
        return this.rework(task, target, coder ? [coder.id] : [], text, t("workflow.criteria.reworkNote", { n: red.length, round: f.round + 1 }));
      }
      const open = openDecisions(f);
      const missing = unproven(f);
      // At the flow's end the person's check of the work (an end review) shows them: no second stop before it.
      const checkedAtEnd = !next && this.endReviewMayCome(task, f);
      if ((open.length || missing.length) && !checkedAtEnd) {
        f.held = true;
        const question = this.heldQuestion(f);
        const now = this.save(task, f, { status: "waiting_input", question });
        this.h.audit.append("core", "workflow.held", task.id, { decisions: open.map((d) => d.id), criteria: missing.map((c) => c.id) });
        void this.h.notifyStopped(now, question);
        return;
      }
    }
    delete f.held;
    f.at++;
    if (f.at >= f.stages.length) {
      void this.finish(task);
      return;
    }
    this.enterStage(this.save(task, f));
  }

  /** The stage's red nodes (one or more, in the stage's order): back to the earliest stage any of them goes back to, or stop. */
  private failed(task: Task, red: ReadonlyArray<readonly [WorkflowNode, JobRun]>): void {
    const f = task.flow!;
    const stage = f.stages[f.at];
    // The automatic ways first (triage): the computer again after a pause, a flaky run again, the base merged by the hub.
    const later: Array<() => void> = [];
    for (const [node, job] of red) {
      if (job.class === "environment" && (job.tries?.environment ?? 0) < 1) {
        const { endedAt: _, ...rest } = job;
        f.jobs[node.id] = { ...rest, status: "running", summary: t("workflow.triage.envRetry"), retryAt: new Date(Date.now() + this.envRetryMs).toISOString(), tries: { ...job.tries, environment: (job.tries?.environment ?? 0) + 1 } };
        later.push(() => this.envRetry(task.id, node.id, job.attempts, this.envRetryMs));
      } else if (job.class === "flake" && node.kind === "run") {
        const { endedAt: _, ...rest } = job;
        f.jobs[node.id] = { ...rest, status: "running", tries: { ...job.tries, flake: (job.tries?.flake ?? 0) + 1 } };
        later.push(() => void this.runNode(task.id, node, job.attempts));
      } else if (job.class === "conflict" && node.kind === "ship") {
        const { endedAt: _, ...rest } = job;
        f.jobs[node.id] = { ...rest, status: "running", summary: t("workflow.triage.merging") };
        later.push(() => void this.conflict(task.id, node, job.attempts, job.failedIn?.[0]));
      }
    }
    if (later.length) {
      this.save(task, f, { status: "running", question: undefined });
      for (const go of later) go();
      return;
    }
    // "changes": back to the coder whatever onFail says about red; "fail" and the rest go by onFail.
    const targets = red.map(([node, job]) => (job.verdict === "changes" ? reworkStage(f.stages, f.at, { ...node, onFail: node.onFail === "stop" ? undefined : node.onFail }) : reworkStage(f.stages, f.at, node)));
    const label = (node: WorkflowNode) => `${stageLabel(stage)}${stage.nodes.length > 1 ? ` / ${nodeLabel(node)}` : ""}`;
    const what = stage.nodes.length > 1 ? `${stageLabel(stage)} / ${red.map(([n]) => nodeLabel(n)).join(", ")}` : stageLabel(stage);
    const summary = red.map(([, j]) => j.summary ?? "").filter(Boolean).join("; ");
    const nowhere = targets.some((x) => x === undefined);
    const stop = (question: string, kind?: WorkflowRun["stopKind"]) => {
      f.stopped = question;
      if (kind) f.stopKind = kind;
      else delete f.stopKind;
      const now = this.save(task, f, { status: "waiting_input", question });
      this.h.audit.append("core", "workflow.stop", task.id, { stage: stage.id, node: red[0][0].id, nodes: red.map(([n]) => n.id), ...(kind ? { kind } : {}) });
      void this.h.notifyStopped(now, question);
    };
    // The computer failed it again: the person says (no round, the coder is not asked to fix a computer).
    const env = red.find(([, j]) => j.class === "environment");
    if (env) {
      const p = this.project(task);
      const computer = this.h.computerName(p ? (this.machineOf(p, env[0]) ?? p.machine) : "");
      return stop(t("workflow.triage.envStop", { stage: what, computer, summary: env[1].summary ?? "" }), "environment");
    }
    if (nowhere) return stop(t("workflow.stopped", { stage: what, summary }));
    // The limits are the node's own and measure progress: the same failure twice with nothing moving is a dispute the
    // person settles; a node that keeps moving goes on up to 3 × maxRounds fixes.
    const disputed = red.find(([, j]) => (j.stuck ?? 0) >= 2 || ((j.fixes ?? 0) >= f.maxRounds && (j.stuck ?? 0) >= 1));
    if (disputed) {
      f.tally = { ...emptyTally(), ...f.tally };
      f.tally.dispute++;
      const [node, job] = disputed;
      const writer = f.stages.slice(0, f.at + 1).flatMap((s) => s.nodes).filter((n) => this.writes(n)).map((n) => f.jobs[n.id]).reverse().find((j) => j?.summary);
      const answered = firstLine(task.result ?? writer?.summary ?? "", 300) || "—";
      return stop(t("workflow.triage.dispute", { node: label(node), says: job.summary ?? "—", answered }), "dispute");
    }
    const spent = red.find(([, j]) => (j.fixes ?? 0) >= 3 * f.maxRounds);
    if (spent) return stop(t("workflow.roundsUsed", { stage: what, summary, n: spent[1].fixes ?? 0 }));
    // The task's ceiling: 3 × maxRounds fixes in all, whichever nodes asked for them (the person's send-backs are free).
    const fixes = Object.values(f.jobs).reduce((n, x) => n + (x?.fixes ?? 0), 0);
    if (fixes >= 3 * f.maxRounds) return stop(t("workflow.roundsUsed", { stage: what, summary, n: fixes }));
    const text = [
      ...red.flatMap(([node, job]) => {
        const log = job.log?.trim() ?? "";
        // Notes as items: what blocks, by id and place; what does not, if it is cheap.
        const open = (job.notes ?? []).filter((x) => x.state === "open");
        if (job.verdict && open.length) {
          const soft = open.filter((x) => !x.blocking);
          return [
            `${label(node)} ${job.verdict === "changes" ? "asks for changes" : `failed: ${job.summary ?? "no reason given"}`}:`,
            ...open.filter((x) => x.blocking).map((x) => noteLine(x)),
            ...(soft.length ? ["Also, if cheap while you are there:", ...soft.map((x) => noteLine(x))] : []),
          ];
        }
        return [
          `${label(node)} failed: ${job.summary ?? "no reason given"}`,
          // A review's notes are its summary already: the log only when it says more.
          ...(log && !(job.summary ?? "").includes(log) ? [tailOf(log, FAILURE_LOG)] : []),
        ];
      }),
      red.length > 1 ? `Fix all ${red.length} of these, commit with project_commit, and end your turn.` : "Fix it, commit with project_commit, and end your turn.",
    ].join("\n");
    this.rework(task, Math.min(...(targets as number[])), red.map(([n]) => n.id), text, t("workflow.reworkNote", { stage: what, round: f.round + 1, summary }));
  }

  /**
   * Back to `target`, the coder told why. The red nodes and the target stage's writer start again; what passed stays
   * passed and is weighed against the new facts when the flow gets back to it (enterStage). `reset` (a decision
   * answered otherwise, the person's "from scratch", a flow from before facts, a stage with no writer): every stage
   * from the target on starts from scratch, as before. `free`: the red nodes' fixes are not counted (the person's
   * send-back, the hub's base merge): their limits measure the work's own failures. `sameRound`: no new pass.
   */
  private rework(task: Task, target: number, red: string[], text: string, note: string, o: { free?: boolean; sameRound?: boolean; reset?: boolean } = {}): void {
    const f = task.flow!;
    // The task's own review turn, if it still runs, is marked `writing`: its end is not the new attempt's.
    delete f.reviewAsk;
    delete f.endReview;
    delete f.weighing;
    const reset = o.reset ?? (!f.facts || !f.stages[target].nodes.some((n) => this.writes(n)));
    for (let i = target; i < f.stages.length; i++) {
      for (const n of f.stages[i].nodes) {
        const j = f.jobs[n.id];
        const isRed = red.includes(n.id);
        // A node the person skipped runs on the new work, unless they accepted what it says as is.
        const skipped = j?.status === "skipped" && !j.asIs;
        const busy = j?.status === "running" || j?.status === "waiting" || !!j?.ahead;
        // Kept as it is: the walk back weighs it.
        if (!reset && (!j || (!isRed && !busy && !skipped && !(i === target && this.writes(n))))) continue;
        if (j?.taskId && j.status === "running") this.cancelChild(j.taskId);
        // A coder's turn still running ends after this: its end is not the new attempt's.
        const stale = (j?.staleTurns ?? 0) + (n.kind === "code" && j?.status === "running" && i === f.at && !f.moving ? 1 : 0);
        // What a review or agent node said this pass stays with it: its next child checks against it (a node that did
        // not get to run keeps what it said before).
        const said = (n.kind === "review" || n.kind === "agent") && (j?.status === "passed" || j?.status === "failed") && (j.summary || j.log);
        const prev = said ? { round: f.round, ...(j!.verdict ? { verdict: j!.verdict } : {}), ...(j!.summary ? { summary: j!.summary } : {}), ...(j!.log ? { log: j!.log } : {}) } : j?.prev;
        // What the node spent stays with it across rounds, and so do its notes and how its fixes went.
        const kept = carried(j);
        delete kept.staleTurns;
        delete kept.prev;
        delete kept.approved;
        f.jobs[n.id] = {
          ...kept,
          status: "pending",
          attempts: j?.attempts ?? 0,
          ...(stale ? { staleTurns: stale } : {}),
          ...(prev ? { prev } : {}),
          ...(isRed && !o.free ? { fixes: (j?.fixes ?? 0) + 1 } : {}),
          // The gate the person sent back from: its next page shows what changed since the one they saw.
          ...(n.kind === "gate" && isRed && j?.facts ? { since: j.facts } : {}),
        };
      }
    }
    // The person's other answer to a decision is no failure: it takes no round.
    // A new pass (its pages and briefs say which); the person's other answer to a decision and a base merged by the hub
    // are no new pass.
    if (!o.sameRound) f.round++;
    // Part of a project of many is merged: the coder leaves it as it is.
    if (text && f.merged?.length) text = `${text}\n\nThese repositories are merged already: do not change them: ${f.merged.join(", ")}.`;
    if (text) f.lastRework = { round: f.round, text: head(text, REWORK_TEXT) };
    f.at = target;
    delete f.stopped;
    delete f.stopKind;
    delete f.held;
    // The work changes: the checks run again before delivery, and the coder may be reminded of them again.
    delete f.proved;
    delete f.proving;
    delete f.proofAsked;
    this.h.audit.append("core", "workflow.rework", task.id, { stage: f.stages[target].id, round: f.round });
    // The person sees the way back in the task's chat; the coder gets `text` as its next turn.
    this.h.store.addMessage({ conversationId: task.conversationId, role: "system", parts: [{ type: "note", text: note }], status: "complete", taskId: task.id });
    const hasCode = f.stages[target].nodes.some((n) => n.kind === "code");
    if (!hasCode && text) this.h.store.addMessage({ conversationId: task.conversationId, role: "system", parts: [{ type: "text", text }], status: "complete", taskId: task.id });
    const now = this.save(task, f, { question: undefined });
    const code = f.stages[target].nodes.find((n) => n.kind === "code");
    this.enterStage(now, code ? { codeText: [text, ...(code.prompt?.trim() ? ["", `This stage's job: ${code.prompt.trim()}`] : [])].join("\n") } : {});
  }

  /** What a node's failure is (spec §2): the rules in shared/triage, then what this node and its tries allow. */
  private triage(task: Task, f: WorkflowRun, node: WorkflowNode, j: JobRun, out: Outcome): Exclude<FailureClass, "dispute"> {
    const p = this.project(task);
    const name = node.kind === "run" ? (out.sig ?? "").split("\n")[0] : "";
    const cls = classify({
      kind: node.kind,
      summary: out.summary,
      log: out.failOut ?? out.log,
      violations: out.violations,
      brainError: out.brainError,
      verdict: out.verdict,
      step: out.steps?.find((s) => s.status === "failed")?.id,
      passedSamePatch: node.kind === "run" && !!j.ciGreen && !!j.facts && samePatch(j.ciGreen, j.facts),
      knownFlaky: !!name && !!p && (this.h.flaky?.(p.id) ?? []).includes(name),
    });
    // A coder is not run again for its computer (its turn's own failure is a stop, as before).
    if (cls === "environment" && node.kind === "code") return "defect";
    // A run red after its re-runs, or a flake where nothing re-runs: the code's.
    if (cls === "flake" && (node.kind !== "run" || (j.tries?.flake ?? 0) >= flakeReruns(j.ciGreen, j.facts))) return "defect";
    // A conflict is the base's on the way to merging only (in the rest of a project of many too).
    if (cls === "conflict" && node.kind !== "ship") return "defect";
    return cls;
  }

  /** The node the computer failed runs again after `ms` (a new attempt), unless the flow moved on meanwhile. */
  private envRetry(taskId: string, nodeId: string, attempt: number, ms: number): void {
    void this.sleep(ms).then(() =>
      this.locked(taskId, () => {
        if (this.stopped) return;
        const task = this.get(taskId);
        const f = task?.flow;
        const j = f?.jobs[nodeId];
        if (!task || !f || task.status === "cancelled" || task.status === "done" || !j || j.attempts !== attempt || j.status !== "running" || !j.retryAt) return;
        const found = findNode(f.stages, nodeId);
        if (!found || (found.stage !== f.at && !j.ahead)) return;
        const { retryAt: _, summary: __, ...rest } = j;
        f.jobs[nodeId] = { ...rest, attempts: attempt + 1, startedAt: nowIso() };
        this.launch(this.save(task, f), [found.node], {});
      }),
    );
  }

  /**
   * The pull request cannot merge: the hub merges the base into the task's branch itself. Clean: the work goes on from
   * the first stage after the last one that writes (what the merge changed is weighed there; the person's send-backs
   * and rounds are not spent). Conflicts: the nearest writer resolves them, and only them.
   */
  private async conflict(taskId: string, node: WorkflowNode, attempt: number, repo?: string): Promise<void> {
    const task = this.get(taskId);
    const p = task && this.project(task);
    const projects = this.h.projects();
    let r: { merged: string[]; conflicts: Record<string, string[]> } | undefined;
    let error = "";
    if (task && p && projects && task.worktree) {
      try {
        const v = this.view(task, p, task.flow?.head ?? p.machine);
        // A project of many: the base of the repository that cannot merge (the merged ones are left as they are).
        r = await projects.baseMerge(v.task, v.p, repo);
        if (!Object.keys(r.conflicts).length && (task.flow?.pr || (repo !== undefined && task.flow?.prs?.[repo]))) await projects.push(v.task, v.p);
      } catch (e) {
        error = (e as Error).message;
        r = undefined;
      }
    }
    const clean = !!r && !Object.keys(r.conflicts).length;
    const facts = clean ? await this.takeFacts(this.get(taskId) ?? task!) : undefined;
    await this.locked(taskId, () => {
      const now = this.get(taskId);
      const f = now?.flow;
      const j = f?.jobs[node.id];
      if (!now || !f || !j || this.stopped || now.status === "cancelled" || j.attempts !== attempt || j.status !== "running") return;
      const shipAt = findNode(f.stages, node.id)?.stage ?? f.at;
      let writer: number | undefined;
      for (let i = shipAt - 1; i >= 0; i--)
        if (f.stages[i].nodes.some((n) => this.writes(n))) {
          writer = i;
          break;
        }
      const base = p?.baseBranch ?? "main";
      // The computer cannot merge the base itself (an older node): the coder merges it, as before.
      if (!r && writer !== undefined) {
        const text = `Merge origin/${base} into the task's branch and resolve any conflicts. Change nothing else. Commit with project_commit and end your turn.`;
        this.rework(now, writer, [node.id], text, t("workflow.triage.mergeByCoder", { base }), { free: true, sameRound: true });
        return;
      }
      if (!r || (!clean && writer === undefined)) {
        const summary = error ? firstLine(error) : (j.summary ?? "");
        f.jobs[node.id] = { ...j, status: "failed", endedAt: nowIso(), summary };
        f.stopped = t("workflow.stopped", { stage: stageLabel(f.stages[shipAt]), summary });
        const saved = this.save(now, f, { status: "waiting_input", question: f.stopped });
        this.h.audit.append("core", "workflow.stop", now.id, { stage: f.stages[shipAt].id, node: node.id, kind: "conflict" });
        void this.h.notifyStopped(saved, f.stopped);
        return;
      }
      if (clean) {
        // What the merge brought in is not what was checked: facts that cannot be read keep nothing.
        f.facts = facts;
        this.rework(now, writer === undefined ? 0 : Math.min(writer + 1, shipAt), [node.id], "", t("workflow.triage.baseMerged", { base }), { free: true, sameRound: true, reset: false });
        return;
      }
      const where = Object.entries(r.conflicts).map(([repo, files]) => `${repo === "." ? "" : ` in ${repo}`}: ${files.join(", ")}`);
      const text = `Resolve the merge conflicts with ${base}${where.join(";")}. Change nothing else. Commit with project_commit and end your turn.`;
      const files = Object.entries(r.conflicts).flatMap(([repo, list]) => list.map((x) => (repo === "." ? x : `${repo}/${x}`)));
      this.rework(now, writer!, [node.id], text, t("workflow.triage.conflict", { base, files: files.join(", ") }), { free: true, sameRound: true });
    });
  }

  /**
   * The commits the work stands on now, where the newest work is (flow.head); undefined when that cannot be told. After
   * a writer (`writer`): what it left uncommitted is committed where it ran first.
   */
  private async takeFacts(task: Task, o: { writer?: WorkflowNode } = {}): Promise<CommitFacts | undefined> {
    const p = this.project(task);
    const f = task.flow;
    const projects = this.h.projects();
    if (!p || !f || !projects || !task.worktree) return undefined;
    try {
      if (o.writer) {
        const v = this.view(task, p, this.machineOf(p, o.writer));
        await projects.commit(v.task, this.leftovers(task, o.writer), undefined, v.p);
      }
      const v = this.view(task, p, f.head ?? p.machine);
      return await projects.facts(v.task, v.p);
    } catch {
      return undefined;
    }
  }

  private cancelChild(id: string): void {
    const c = this.get(id);
    if (c && !["done", "failed", "cancelled"].includes(c.status)) this.h.cancelTask(id);
  }

  /**
   * The last stage passed: done, with the coder's answer and what shipped. Work that changed code and was neither merged
   * nor checked at a gate after its last writing stage waits for the person's check first (an end review).
   */
  private async finish(task: Task): Promise<void> {
    const f = task.flow!;
    f.at = f.stages.length;
    delete f.stopped;
    delete f.stopKind;
    if (this.endReviewMayCome(task, f)) {
      f.endReview = { required: false };
      this.save(task, f, { status: "running", question: undefined });
      void this.locked(task.id, () => this.startEndReview(task.id));
      return;
    }
    await this.complete(task, { report: true });
  }

  /** The task is done: its result, what shipped, its worktrees on other computers gone; its starter hears (`report`). */
  private async complete(task: Task, o: { report: boolean }): Promise<void> {
    const f = task.flow!;
    f.at = f.stages.length;
    delete f.stopped;
    delete f.stopKind;
    const ship = f.stages.flatMap((s) => s.nodes).find((n) => n.kind === "ship");
    const shipped = ship && f.jobs[ship.id]?.status === "passed" ? f.jobs[ship.id].summary : undefined;
    // What the reviews noted without blocking, and no fix picked up: the person sees it with the result.
    const left = f.stages.flatMap((s) => s.nodes).flatMap((n) => (f.jobs[n.id]?.notes ?? []).filter((x) => x.state === "open" && !x.blocking));
    const notesLeft = left.length ? t("workflow.notesLeft", { notes: left.map((x) => noteLine(x, false)).join("\n") }) : "";
    // Where the person's OK held across a fix: they hear it with the result.
    const held = f.stages.flatMap((s) => s.nodes).flatMap((n) => (f.jobs[n.id]?.kept?.why === "yesSmall" && f.jobs[n.id].summary ? [f.jobs[n.id].summary!] : []));
    const result = [task.result?.trim(), shipped, ...held, notesLeft].filter(Boolean).join("\n\n");
    const now = this.save(task, f, { status: "done", result: result || t("workflow.done"), error: undefined, question: undefined });
    this.h.audit.append("core", "workflow.done", task.id, { workflow: f.workflowId, rounds: f.round });
    // Its worktrees on other computers go (after this change of the flow is through).
    void this.leave(task.id);
    if (o.report) await this.h.reportDone(now);
  }

  /** What the task's status is when nothing runs for the flow just now. */
  private settled(f: WorkflowRun): Parameters<Store["updateTask"]>[1] {
    if (f.at >= f.stages.length) {
      const open = this.openEndReview(f);
      if (open) return { status: "waiting_input", question: t("review.ready", { n: open.items.length }) };
      if (f.endReview && !f.endReview.reviewId) return { status: "running" };
      return { status: "done" };
    }
    if (f.stopped) return { status: "waiting_input", question: f.stopped };
    if (f.held) return { status: "waiting_input", question: this.heldQuestion(f) };
    const stage = f.stages[f.at];
    const gate = stage.nodes.find((n) => n.kind === "gate" && f.jobs[n.id]?.status === "waiting");
    if (gate) return { status: "waiting_input", question: t("workflow.gate", { stage: stageLabel(stage) }) };
    if (stage.nodes.some((n) => f.jobs[n.id]?.status === "waiting" && f.jobs[n.id]?.approvalId)) return { status: "waiting_approval" };
    return { status: "running" };
  }

  // ----- run nodes -----

  private async runNode(taskId: string, n: WorkflowNode, attempt: number): Promise<void> {
    const task = this.get(taskId);
    const p = task && this.project(task);
    let out: Outcome;
    const m = p ? this.machineOf(p, n) : undefined;
    try {
      if (!task || !p || !task.worktree) throw new Error(t("projects.notFound"));
      const v = this.view(task, p, m!);
      const results = await this.h.projects()!.run(v.task, v.p, n.commands ?? []);
      const log = results.map((r) => `$ ${r.command}\n${r.output.trim()}${r.violations.length ? `\n[sandbox blocked: ${r.violations.join("; ")}]` : ""}`).join("\n\n");
      const bad = results.find((r) => r.code !== 0);
      out = bad
        ? { status: "failed", summary: bad.timedOut ? t("workflow.run.timedOut", { command: bad.command }) : t("workflow.run.failed", { command: bad.command, code: bad.code }), log: tailOf(log, 20_000), sig: `${bad.command}\n${failureSig(bad.output)}`, violations: bad.violations.length, failOut: bad.output.trim().split("\n").slice(-50).join("\n") }
        : { status: "passed", summary: t("workflow.run.passed", { n: results.length }), log: tailOf(log, 20_000) };
      if (out.status === "passed") {
        const back = await this.handBack(this.get(taskId) ?? task, n);
        if (back) out = { status: "failed", summary: back.summary, log: [out.log, back.log].filter(Boolean).join("\n\n") };
      }
    } catch (e) {
      out = { status: "failed", summary: this.why(e, p, { machine: m, branch: task?.branch }), log: (e as Error).message };
    }
    await this.done(taskId, n.id, attempt, out);
  }

  /**
   * An error in words the person reads: gh missing or signed out says what to do on that computer, a branch that cannot
   * fast-forward says where. `machine`: where it happened (default the project's computer).
   */
  private why(e: unknown, p?: Project, o: { machine?: string; branch?: string } = {}): string {
    const message = (e as Error)?.message ?? String(e);
    const gh = ghUnavailableReason(message);
    const at = o.machine ?? p?.machine;
    const computer = at ? this.h.computerName(at) : "";
    if (gh) return t(`workflow.gh.${gh}`, { computer });
    if (message.includes(NOT_FAST_FORWARD)) return t("workflow.away.notFastForward", { branch: o.branch ?? "", computer });
    const forge = forgeUnavailableReason(message);
    if (forge) return t(`workflow.forge.${forge}`, { computer });
    return firstLine(message, 300);
  }

  // ----- ship nodes -----

  private async shipNode(taskId: string, n: WorkflowNode, attempt: number, approved = false): Promise<void> {
    const task = this.get(taskId);
    const stored = task && this.project(task);
    // Whether the repository has a remote is read again: an origin added since the task began opens a PR.
    const p = stored && ((await this.h.projects()?.refreshRepos(stored).catch(() => stored)) ?? stored);
    if (!task || !p) return this.done(taskId, n.id, attempt, { status: "failed", summary: t("projects.notFound") });
    const o = n.ship ?? shipDefaults(p.remote);
    const ids: ShipStepId[] = ["commit", ...(o.pr ? (["push", "pr"] as const) : []), ...(o.waitCi && o.pr ? (["ci"] as const) : []), ...(o.merge ? (["merge"] as const) : [])];
    const steps: ShipStep[] = ids.map((id) => ({ id, status: "pending" }));
    const set = async (id: ShipStepId, s: Partial<ShipStep>, flowPatch: Partial<WorkflowRun> = {}) => {
      const i = steps.findIndex((x) => x.id === id);
      steps[i] = { ...steps[i], ...s };
      return this.progress(taskId, n.id, attempt, { steps: [...steps] }, flowPatch);
    };
    if (!(await this.progress(taskId, n.id, attempt, { steps: [...steps] }))) return;
    // Work that read outside content ships only on the person's yes.
    if ((task.tainted || this.h.tainted?.(task)) && !approved) {
      const known = task.flow?.jobs[n.id]?.approvalId;
      const a = known ? this.h.approvals.get(known) : undefined;
      if (a && (a.status === "approved" || a.status === "executed")) approved = true;
      else if (a?.status === "pending") return void (await this.progress(taskId, n.id, attempt, { status: "waiting", summary: t("workflow.ship.waitsYes") }));
      else {
        const doing = (r: ProjectRepo) => {
          const pr = o.pr && r.remote;
          return [pr ? t("workflow.ship.step.pr") : "", o.waitCi && pr ? t("workflow.ship.step.ci") : "", o.merge ? (pr ? t("workflow.ship.step.merge") : t("workflow.ship.step.mergeLocal", { base: r.baseBranch })) : ""].filter(Boolean).join(", ") || t("workflow.ship.step.commit");
        };
        // A project of many repositories: what happens in each of the task's repositories.
        const what = task.repos?.length ? this.h.projects()!.perRepo(task, p).map((x) => inRepo(x.r.path, doing(x.r))).join("; ") : doing({ path: ".", baseBranch: p.baseBranch, remote: p.remote });
        const card = this.h.approvals.create({
          sessionId: `flow:${task.id}`,
          conversationId: task.conversationId,
          taskId: task.id,
          agentId: task.agentId,
          tool: SHIP_CARD,
          input: { task: task.id, node: n.id, attempt },
          summary: t("workflow.ship.card", { title: task.title, branch: task.branch ?? "", what }),
          effect: "external",
          tainted: true,
        });
        await this.progress(taskId, n.id, attempt, { status: "waiting", approvalId: card.id, summary: t("workflow.ship.waitsYes") });
        return;
      }
    }
    if (approved) await this.progress(taskId, n.id, attempt, { status: "running", summary: undefined });
    const projects = this.h.projects()!;
    let at: ShipStepId = "commit";
    // Its git and forge steps run on its computer (another one than the project's: in the task's worktree there).
    const m = this.machineOf(p, n);
    if (task.repos?.length) return this.shipRepos(taskId, n, attempt, o, steps, set, task, p, m);
    try {
      const v = this.view(task, p, m);
      await set("commit", { status: "running" });
      const c = await projects.commit(v.task, `${task.title}\n\n${firstLine(task.result ?? "", 400)}`.trim(), undefined, v.p);
      // What it committed is part of the work now: the facts move with it.
      const moved = "nothing" in c ? undefined : await this.takeFacts(this.get(taskId) ?? task);
      await set("commit", { status: "passed", summary: "nothing" in c ? t("workflow.ship.nothing") : t("workflow.ship.committed", { sha: c.commit.slice(0, 8) }) }, "nothing" in c ? {} : { facts: moved });
      let pr = task.flow?.pr;
      if (o.pr) {
        at = "push";
        await set("push", { status: "running" });
        await projects.push(v.task, v.p);
        await set("push", { status: "passed", summary: t("workflow.ship.pushed", { branch: task.branch ?? "" }) });
        at = "pr";
        await set("pr", { status: "running" });
        const body = [task.goal.trim(), task.result?.trim() ? `---\n${head(task.result.trim(), 4000)}` : "", "_Made with Piomio._"].filter(Boolean).join("\n\n");
        const made = await projects.prCreate(v.task, v.p, { title: task.title, body });
        pr = { number: made.number, url: made.url };
        await set("pr", { status: "passed", summary: t("workflow.ship.pr", { pr: reviewLabel(made) }), url: made.url }, { pr });
      }
      let headSha: string | undefined;
      if (o.pr && o.waitCi && pr) {
        at = "ci";
        await set("ci", { status: "running", summary: t("workflow.ship.ciPending"), url: checksUrl(pr) });
        const ci = await this.ciSettled(taskId, n.id, attempt, v.task, v.p, pr.number);
        if (!ci) return; // stopped meanwhile
        headSha = ci.head;
        if (ci.failed) {
          await set("ci", { status: "failed", summary: ci.summary });
          return this.done(taskId, n.id, attempt, { status: "failed", summary: ci.summary, log: ci.log, sig: ci.sig, ...(ci.class ? { class: ci.class } : {}), steps: [...steps], links: [{ label: reviewLabel(pr), url: pr.url }] });
        }
        await set("ci", { status: "passed", summary: ci.summary });
      }
      let summary = pr ? t("workflow.ship.pr", { pr: reviewLabel(pr) }) : steps[0].summary!;
      if (o.merge) {
        at = "merge";
        await set("merge", { status: "running" });
        // Without a pull request it merges into the base of the project's own checkout: that worktree catches up first.
        if (!pr && m !== p.machine) {
          await projects.push(v.task, v.p);
          await projects.catchUp(task, p);
        }
        const merged = await projects.merge(pr ? v.task : task, pr ? v.p : p, { method: o.method ?? "squash", ...(pr ? { pr: pr.number } : {}), ...(headSha ? { head: headSha } : {}), message: task.title });
        summary = pr ? t("workflow.ship.merged", { pr: reviewLabel(pr) }) : t("workflow.ship.mergedLocal", { base: p.baseBranch });
        await set("merge", { status: "passed", summary: merged.commit ? `${summary} (${merged.commit.slice(0, 8)})` : summary });
        // What Piomio made for the task goes once its work is in the base.
        if (pr) await projects.deleteRemote(v.task, v.p);
        await projects.removeWorktree(task, { deleteBranch: true, force: true }).then(
          () => this.h.store.updateTask(task.id, { worktree: undefined }),
          (e) => this.h.audit.append("core", "project.worktree.keep", task.id, { error: (e as Error).message }),
        );
      }
      await this.done(taskId, n.id, attempt, { status: "passed", summary, steps: [...steps], ...(pr ? { links: [{ label: reviewLabel(pr), url: pr.url }] } : {}) });
    } catch (e) {
      const why = this.why(e, p, { machine: m, branch: task.branch });
      await set(at, { status: "failed", summary: why });
      await this.done(taskId, n.id, attempt, { status: "failed", summary: why, log: (e as Error).message, steps: [...steps] });
    }
  }

  /**
   * Ship for a project of many repositories: what the task changed in each one is committed and pushed, a pull request
   * opened in each (they name each other), their CI waited for one after the other, then each merged in the project's
   * order (a repository without a remote merges locally). Once one merged, a failure stops and asks: what merged stays
   * merged (`flow.merged`), and a retry goes on with the rest.
   */
  private async shipRepos(
    taskId: string,
    n: WorkflowNode,
    attempt: number,
    o: ShipOptions,
    steps: ShipStep[],
    set: (id: ShipStepId, s: Partial<ShipStep>, flowPatch?: Partial<WorkflowRun>) => Promise<boolean>,
    task: Task,
    p: Project,
    m: string,
  ): Promise<void> {
    const projects = this.h.projects()!;
    const merged = [...(task.flow?.merged ?? [])];
    const prs = { ...(task.flow?.prs ?? {}) };
    const links = () => Object.entries(prs).map(([path, pr]) => ({ label: inRepo(path, reviewLabel(pr)), url: pr.url }));
    const finish = (out: Outcome) => this.done(taskId, n.id, attempt, { ...out, steps: [...steps], ...(Object.keys(prs).length ? { links: links() } : {}) });
    let at: ShipStepId = "commit";
    try {
      const v = this.view(task, p, m);
      await set("commit", { status: "running" });
      const c = await projects.commit(v.task, `${task.title}\n\n${firstLine(task.result ?? "", 400)}`.trim(), undefined, v.p);
      // What it committed is part of the work now: the facts move with it (CI and merges are told apart by them).
      const moved = "nothing" in c ? undefined : await this.takeFacts(this.get(taskId) ?? task);
      await set("commit", { status: "passed", summary: "nothing" in c ? t("workflow.ship.nothing") : (c.repos ?? []).map((x) => inRepo(x.path, t("workflow.ship.committed", { sha: x.commit.slice(0, 8) }))).join(" · ") }, "nothing" in c ? {} : { facts: moved });
      // The repositories the task changed and that are not merged yet (a retry after a partial merge: the rest).
      const changed = new Set((await projects.changed(v.task, v.p)).map((r) => r.path));
      const targets = projects.perRepo(v.task, v.p).filter((x) => changed.has(x.r.path) && !merged.includes(x.r.path));
      if (!targets.length) {
        for (const s of steps) if (s.status === "pending") await set(s.id, { status: "skipped" });
        return finish({ status: "passed", summary: merged.length ? inRepo(merged.join(", "), t("workflow.ship.ciMerged")) : t("workflow.ship.nothingChanged") });
      }
      const viaPr = (r: ProjectRepo) => !!o.pr && r.remote;
      const withPr = targets.filter((x) => viaPr(x.r));
      const prLine = () => withPr.flatMap((x) => (prs[x.r.path] ? [inRepo(x.r.path, reviewLabel(prs[x.r.path]))] : [])).join(" · ");
      // No changed repository has a remote: nothing to push or open, each merges locally.
      if (o.pr && !withPr.length) for (const id of ["push", "pr", "ci"] as const) if (steps.find((s) => s.id === id)?.status === "pending") await set(id, { status: "skipped" });
      if (o.pr && withPr.length) {
        at = "push";
        await set("push", { status: "running" });
        for (const x of withPr) await projects.push(x.task, x.p);
        await set("push", { status: "passed", summary: t("workflow.ship.pushed", { branch: task.branch ?? "" }) });
        at = "pr";
        await set("pr", { status: "running" });
        const body = [task.goal.trim(), task.result?.trim() ? `---\n${head(task.result.trim(), 4000)}` : "", "_Made with Piomio._"].filter(Boolean).join("\n\n");
        for (const x of withPr) {
          const made = await projects.prCreate(x.task, x.p, { title: task.title, body });
          prs[x.r.path] = { number: made.number, url: made.url };
          await set("pr", { status: "running", summary: prLine() }, { prs: { ...prs } });
        }
        // The pull requests of one task name each other (for the reviewers: English).
        if (withPr.length > 1)
          for (const x of withPr) {
            const others = withPr.filter((y) => y !== x).map((y) => `${y.r.path}: ${reviewLabel(prs[y.r.path])} ${prs[y.r.path].url}`);
            await projects.prEdit(x.task, x.p, prs[x.r.path].number, `${body}\n\nTogether with: ${others.join(", ")}`);
          }
        await set("pr", { status: "passed", summary: prLine(), url: prs[withPr[0].r.path].url });
      }
      // The head each pull request's CI passed at: it merges at that one.
      const heads: Record<string, string> = {};
      if (o.pr && o.waitCi && withPr.length) {
        at = "ci";
        await set("ci", { status: "running", summary: t("workflow.ship.ciPending"), url: checksUrl(prs[withPr[0].r.path]) });
        const passed: string[] = [];
        // Side by side: every pull request's CI settles; a repository whose head CI passed on already is not waited for.
        const now = this.get(taskId)?.flow;
        const green = now?.jobs[n.id]?.ciGreen ?? {};
        const ends = await Promise.all(
          withPr.map(async (x) => {
            const at = now?.facts?.[x.r.path]?.sha;
            if (at && green[x.r.path]?.sha === at) {
              heads[x.r.path] = at;
              passed.push(inRepo(x.r.path, t("workflow.ship.ciKept", { sha: at.slice(0, 8) })));
              await set("ci", { status: "running", summary: passed.join(" · ") });
              return { x, ci: { failed: false, summary: "" } as CiResult };
            }
            const ci = await this.ciSettled(taskId, n.id, attempt, x.task, x.p, prs[x.r.path].number, x.r.path);
            if (ci?.head) heads[x.r.path] = ci.head;
            if (ci && !ci.failed) {
              passed.push(inRepo(x.r.path, ci.summary));
              await set("ci", { status: "running", summary: passed.join(" · ") });
            }
            return { x, ci };
          }),
        );
        if (ends.some((e) => !e.ci)) return; // stopped meanwhile
        const red = ends.filter((e) => e.ci!.failed);
        if (red.length) {
          // The first red one (in the project's order) decides; the summary names each.
          const first = red[0];
          const summary = red.map((e) => t("workflow.ship.repoCi", { repo: e.x.r.path, summary: e.ci!.summary })).join(" · ");
          await set("ci", { status: "failed", summary, url: checksUrl(prs[first.x.r.path]) });
          const cls = red.some((e) => e.ci!.class === "defect" || !e.ci!.class) ? "defect" : first.ci!.class;
          return finish({
            status: "failed",
            summary,
            log: red.map((e) => `${e.x.r.path}:\n${e.ci!.log ?? ""}`).join("\n\n"),
            sig: red.map((e) => `${e.x.r.path}:${e.ci!.sig ?? e.ci!.summary}`).join("\n"),
            ...(cls ? { class: cls } : {}),
            repos: red.map((e) => e.x.r.path),
          });
        }
        await set("ci", { status: "passed", summary: passed.join(" · ") });
      }
      let summary = prLine() || steps[0].summary!;
      if (o.merge) {
        at = "merge";
        await set("merge", { status: "running" });
        const local = new Map(projects.perRepo(task, p).map((x) => [x.r.path, x]));
        // Without a pull request a repository merges into the base of the project's own checkout: it catches up first.
        const bare = targets.filter((x) => !viaPr(x.r));
        if (bare.length && m !== p.machine) {
          for (const x of bare) await projects.push(x.task, x.p);
          await projects.catchUp(task, p);
        }
        const lines: string[] = [];
        // Nothing merges until everything can: before the first merge each one is asked (a conflict goes to triage while
        // nothing is merged).
        if (!merged.length && targets.length > 1) {
          for (const x of targets) {
            const pr = viaPr(x.r) ? prs[x.r.path] : undefined;
            const ok = pr ? (await projects.prView(x.task, x.p, pr.number))?.mergeable !== "CONFLICTING" : (await projects.mergeable(task, p, x.r.path).catch(() => undefined)) !== false;
            if (ok) continue;
            const summary = inRepo(x.r.path, t("workflow.ship.conflicting", { base: x.r.baseBranch }));
            await set("merge", { status: "failed", summary });
            return finish({ status: "failed", summary, log: `${x.r.path}: merge conflict with ${x.r.baseBranch}: the branch cannot be merged`, repos: [x.r.path] });
          }
        }
        const mergedAt = { ...(this.get(taskId)?.flow?.mergedAt ?? {}) };
        for (const x of targets) {
          const pr = viaPr(x.r) ? prs[x.r.path] : undefined;
          const here = local.get(x.r.path)!;
          try {
            await projects.merge(pr ? x.task : here.task, pr ? x.p : here.p, { method: o.method ?? "squash", ...(pr ? { pr: pr.number } : {}), ...(pr && heads[x.r.path] ? { head: heads[x.r.path] } : {}), message: task.title });
          } catch (e) {
            // Nothing merged yet: a failure like any other. Some merged: say what is where; triage sends it on (a conflict
            // in the rest: the base merged there; anything else: the coder, who leaves the merged ones as they are).
            if (!merged.length) throw e;
            const left = targets.filter((y) => !merged.includes(y.r.path)).map((y) => y.r.path);
            const partial = t("workflow.ship.partial", { merged: merged.join(", "), left: left.join(", "), why: this.why(e, p, { machine: m, branch: task.branch }) });
            await set("merge", { status: "failed", summary: partial });
            return finish({ status: "failed", summary: partial, log: (e as Error).message, repos: [x.r.path] });
          }
          merged.push(x.r.path);
          const sha = heads[x.r.path] ?? this.get(taskId)?.flow?.facts?.[x.r.path]?.sha;
          if (sha) mergedAt[x.r.path] = sha;
          lines.push(inRepo(x.r.path, pr ? t("workflow.ship.merged", { pr: reviewLabel(pr) }) : t("workflow.ship.mergedLocal", { base: x.r.baseBranch })));
          await set("merge", { status: "running", summary: lines.join(" · ") }, { merged: [...merged], mergedAt: { ...mergedAt } });
        }
        summary = lines.join(" · ");
        await set("merge", { status: "passed", summary });
        // What Piomio made for the task goes once all of its work is in the bases.
        for (const x of projects.perRepo(v.task, v.p)) if (prs[x.r.path]) await projects.deleteRemote(x.task, x.p);
        await projects.removeWorktree(task, { deleteBranch: true, force: true }).then(
          () => this.h.store.updateTask(task.id, { worktree: undefined }),
          (e) => this.h.audit.append("core", "project.worktree.keep", task.id, { error: (e as Error).message }),
        );
      }
      await finish({ status: "passed", summary });
    } catch (e) {
      const why = this.why(e, p, { machine: m, branch: task.branch });
      await set(at, { status: "failed", summary: why });
      await finish({ status: "failed", summary: why, log: (e as Error).message });
    }
  }

  /**
   * CI on a pull request until it settles. A red the computer made (cancelled, no log) runs again once after a pause; a
   * red on a patch it was green on (or a check known to flake) runs again up to FLAKE_RERUNS times and, green then,
   * counts as flaky. What stays red carries its class for failed(). Undefined when the node stopped meanwhile.
   */
  private async ciSettled(taskId: string, nodeId: string, attempt: number, task: Task, p: Project, pr: number, repo?: string): Promise<CiResult | undefined> {
    const projects = this.h.projects()!;
    const known = this.h.flaky?.(p.id) ?? [];
    let flaked: string[] = [];
    // One repository's facts of a project of many (its own CI), or all of them.
    const mine = (x: CommitFacts | undefined): CommitFacts | undefined => (repo === undefined ? x : x?.[repo] ? { [repo]: x[repo] } : undefined);
    for (;;) {
      const ci = await this.waitCi(taskId, nodeId, attempt, task, p, pr);
      if (!ci) return undefined;
      const f = this.get(taskId)?.flow;
      const j = f?.jobs[nodeId];
      if (!f || !j) return undefined;
      if (!ci.failed) {
        const green = mine(f.facts);
        const got = flaked;
        await this.progress(taskId, nodeId, attempt, (jj, ff) => {
          const patch: Partial<JobRun> = green ? { ciGreen: { ...jj.ciGreen, ...green } } : {};
          if (!got.length) return [patch];
          const tally = { ...emptyTally(), ...ff.tally };
          tally.flaky = [...new Set([...(tally.flaky ?? []), ...got])];
          return [{ ...patch, flaky: [...new Set([...(jj.flaky ?? []), ...got])] }, { tally }];
        });
        return got.length ? { ...ci, summary: t("workflow.triage.flaky", { summary: ci.summary, check: got.join(", ") }) } : ci;
      }
      // No log counts as the computer's only where a run's log could be read; a check without a run has none to give.
      const cls = classify({ kind: "ship", step: "ci", summary: ci.summary, log: ci.runs?.length ? ci.failLog : ci.log, checks: ci.checks, passedSamePatch: !!mine(j.ciGreen) && !!mine(f.facts) && samePatch(mine(j.ciGreen)!, mine(f.facts)!), knownFlaky: (ci.names ?? []).some((x) => known.includes(x)) });
      const tries = j.tries ?? {};
      const again = cls === "flake" ? (tries.flake ?? 0) < flakeReruns(mine(j.ciGreen), mine(f.facts)) : cls === "environment" ? (tries.environment ?? 0) < 1 : false;
      const settled = (): CiResult => ({ ...ci, class: cls === "flake" ? "defect" : cls === "environment" ? "environment" : "defect" });
      if (!again || !ci.runs?.length) return settled();
      const kind = cls as "flake" | "environment";
      const moved = await this.progress(taskId, nodeId, attempt, (jj, ff) => {
        const tally = { ...emptyTally(), ...ff.tally };
        tally[kind]++;
        return [{ tries: { ...jj.tries, [kind]: (jj.tries?.[kind] ?? 0) + 1 } }, { tally }];
      });
      if (!moved) return undefined;
      if (kind === "environment") await this.sleep(this.envRetryMs);
      if (!(await projects.ciRerun(task, p, ci.runs))) return settled();
      if (kind === "flake") flaked = [...new Set([...flaked, ...(ci.names ?? [])])];
    }
  }

  /** Polls the PR's checks for the commit just pushed: undefined when the node stopped meanwhile. */
  private async waitCi(taskId: string, nodeId: string, attempt: number, task: Task, p: Project, pr: number): Promise<CiResult | undefined> {
    const projects = this.h.projects()!;
    // From the push (now), not the node's start: a late yes on the card must still give CI its time to show up.
    const since = Date.now();
    const mine = await projects.head(task, p).catch(() => undefined);
    for (;;) {
      if (this.stopped) return undefined;
      const now = this.get(taskId);
      const j = now?.flow?.jobs[nodeId];
      if (!now || now.status === "cancelled" || !j || j.attempts !== attempt || (j.status !== "running" && j.status !== "waiting")) return undefined;
      if (Date.now() - since > this.ciTimeoutMs) return { failed: true, summary: t("workflow.ship.ciTimeout", { min: Math.round(this.ciTimeoutMs / 60_000) }) };
      const view = await projects.prView(task, p, pr);
      if (view?.state === "MERGED") return { failed: false, summary: t("workflow.ship.ciMerged"), head: view.headRefOid };
      if (!mine || !view?.headRefOid || view.headRefOid === mine) {
        const c = await projects.prChecks(task, p, pr);
        const bad = c.checks.filter((x) => x.bucket === "fail" || x.bucket === "cancel");
        if (bad.length) {
          const log = await projects.ciLog(task, p, runIdsOf(bad)).catch((e: Error) => e.message);
          const names = bad.map((x) => x.name);
          return { failed: true, summary: t("workflow.ship.ciFailed", { names: names.join(", ") }), log: [checksText(c.checks), log].filter(Boolean).join("\n\n"), head: view?.headRefOid, sig: [...names].sort().join(","), failLog: log, checks: c.checks, names, runs: runIdsOf(bad) };
        }
        if (c.none && Date.now() - since > this.noChecksMs) return { failed: false, summary: t("workflow.ship.ciNone"), head: view?.headRefOid };
        if (!c.none && c.checks.every((x) => x.bucket === "pass" || x.bucket === "skipping")) return { failed: false, summary: t("workflow.ship.ciPassed", { n: c.checks.length }), head: view?.headRefOid };
      }
      await this.sleep(this.pollMs);
    }
  }

  /** The person's yes or no on a ship node's card. */
  cardAnswered(a: Approval, yes: boolean): Promise<void> {
    const i = a.input as { task?: string; node?: string; attempt?: number };
    if (!i?.task || !i.node) return Promise.resolve();
    return this.locked(i.task, () => {
      const task = this.get(i.task!);
      const f = task?.flow;
      const j = f?.jobs[i.node!];
      const node = f?.stages[f.at]?.nodes.find((n) => n.id === i.node);
      if (!task || !f || !j || !node || j.approvalId !== a.id || j.status !== "waiting") return;
      if (yes) {
        f.jobs[node.id] = { ...j, status: "running" };
        this.save(task, f, { status: "running" });
        void this.shipNode(task.id, node, j.attempts, true);
        return;
      }
      // No is the person's word: the task stops here (Retry asks again), no round of rework.
      const summary = t("workflow.ship.declined");
      f.jobs[node.id] = { ...j, status: "failed", endedAt: nowIso(), summary };
      const question = t("workflow.stopped", { stage: stageLabel(f.stages[f.at]), summary });
      f.stopped = question;
      this.save(task, f, { status: "waiting_input", question });
      this.h.audit.append("user", "workflow.ship.declined", task.id, { node: node.id });
    });
  }

  // ----- ahead: decisions the work does not wait for, stages run before their turn -----

  /**
   * The stages after a waiting gate that only read start now, one stage at a time, up to the first that writes, ships
   * or has a gate of its own. By the project's setting: scripts only ("checks"), or reviews and read-only agents too.
   */
  private runAhead(task: Task): void {
    const f = task.flow!;
    const p = this.project(task);
    const mode = aheadOf(p);
    if (!p || mode === "off" || f.stopped || f.moving || f.preparing || !task.worktree) return;
    const reads = (n: WorkflowNode) => (n.kind === "run" || (mode === "all" && (n.kind === "review" || (n.kind === "agent" && n.workspace === "read")))) && this.machineOf(p, n) === p.machine;
    for (let i = f.at + 1; i < f.stages.length; i++) {
      const stage = f.stages[i];
      if (!stage.nodes.every(reads)) return;
      const jobs = stage.nodes.map((n) => f.jobs[n.id]);
      if (jobs.every((j) => j?.status === "passed" || j?.status === "skipped")) continue;
      // Started already: the next stage waits for it (a red one stops the run ahead).
      if (jobs.some((j) => j?.ahead)) return;
      for (const n of stage.nodes) {
        const was = f.jobs[n.id] ?? { status: "pending", attempts: 0 };
        f.jobs[n.id] = { ...carried(was), status: "running", attempts: was.attempts + 1, startedAt: nowIso(), ahead: true, ...(f.facts ? { facts: f.facts } : {}) };
      }
      let now = this.save(task, f);
      this.h.audit.append("core", "workflow.ahead", task.id, { stage: stage.id });
      for (const n of stage.nodes) {
        if (n.kind === "run") void this.runNode(now.id, n, f.jobs[n.id].attempts);
        else now = this.startChild(now, n);
      }
      return;
    }
  }

  /** What the person decides on at a gate or a hold: where each part of "done" stands, then what ran ahead. */
  evidenceLines(task: Pick<Task, "flow">): Array<{ label: string; status: JobStatus; summary?: string }> {
    const criteria = (task.flow?.criteria ?? []).map((c) => {
      const p = c.proof;
      if (c.waived) return { label: c.text, status: "skipped" as const, summary: t("workflow.criteria.waived") };
      if (!p) return { label: c.text, status: "pending" as const, summary: t("workflow.criteria.none") };
      if (p.kind === "claimed") return { label: c.text, status: "waiting" as const, summary: t("workflow.criteria.claimed", { how: p.how }) };
      return { label: c.text, status: p.kind === "checked" ? ("passed" as const) : ("failed" as const), summary: t(p.kind === "checked" ? "workflow.criteria.checked" : "workflow.criteria.failed", { command: p.command ?? "" }) };
    });
    return [...criteria, ...this.aheadLines(task)];
  }

  /** What ran ahead of the gate the task waits at, a line each: the evidence on the gate's card. */
  aheadLines(task: Pick<Task, "flow">): Array<{ label: string; status: JobStatus; summary?: string }> {
    const f = task.flow;
    if (!f) return [];
    return f.stages.slice(f.at + 1).flatMap((s) => s.nodes.filter((n) => f.jobs[n.id]?.ahead).map((n) => ({ label: nodeLabel(n), status: f.jobs[n.id].status, ...(f.jobs[n.id].summary ? { summary: f.jobs[n.id].summary } : {}) })));
  }

  /**
   * task_ask with an assumption, from the task's own coder: the choice is the person's, and the work goes on with the
   * coder's pick from here. Refused (the coder then asks the old way, or decides) when the project wants every
   * question to stop the task, when this is not the task's own running code node, or when too many are open.
   */
  decide(taskId: string, d: { question: string; options?: string[]; assume: string; why?: string }): Promise<{ ok: boolean; text: string }> {
    return this.locked(taskId, async () => {
      const task = this.get(taskId);
      const f = task?.flow;
      if (!task || !f || task.kind === "stage" || f.at >= f.stages.length) return { ok: false, text: "" };
      const p = this.project(task);
      const stage = f.stages[f.at];
      const code = stage.nodes.find((n) => n.kind === "code");
      if (!p || aheadOf(p) === "off" || !code || f.jobs[code.id]?.status !== "running" || f.moving || f.preparing) return { ok: false, text: "" };
      const assume = d.assume.trim().slice(0, 300);
      const question = d.question.trim().slice(0, 2000);
      if (!assume || !question) return { ok: false, text: "" };
      if (openDecisions(f).length >= MAX_OPEN_DECISIONS)
        return { ok: true, text: `${MAX_OPEN_DECISIONS} of your choices already wait for the person: decide this one yourself (say so in your summary), or end your turn and wait.` };
      const options = [...new Set((d.options ?? []).map((o) => o.trim().slice(0, 120)).filter(Boolean))].slice(0, 4);
      if (options.length && !options.some((o) => sameAnswer(o, assume))) options.unshift(assume);
      let checkpoint: string | undefined;
      try {
        if (task.worktree && this.machineOf(p, code) === p.machine) checkpoint = (await this.h.projects()!.head(task, p)) || undefined;
      } catch {
        // No checkpoint: another answer is reworked from what the coder remembers.
      }
      const id = `d${(f.decisions?.length ?? 0) + 1}`;
      const decision: FlowDecision = { id, question, ...(options.length ? { options } : {}), assume, ...(d.why?.trim() ? { why: d.why.trim().slice(0, 300) } : {}), stage: stage.id, askedAt: nowIso(), ...(checkpoint ? { checkpoint } : {}) };
      f.decisions = [...(f.decisions ?? []), decision];
      this.h.store.addMessage({ conversationId: task.conversationId, role: "system", parts: [{ type: "note", text: t("workflow.decisions.asked", { question: firstLine(question, 300), assume }) }], status: "complete", taskId: task.id });
      this.save(task, f);
      this.h.audit.append("core", "workflow.decision", task.id, { id, stage: stage.id });
      return {
        ok: true,
        text: `Noted as decision ${id}: the person sees it and can answer any time. Do not wait: go on now with your assumption (“${assume}”). Keep what depends on it easy to change. If they choose otherwise you will be told what to rework; nothing is delivered before they have had their word.`,
      };
    });
  }

  /** The person's word on a decision: `answer` (their own words or an option), or none for "as assumed". */
  answer(taskId: string, decisionId: string, answer: string | undefined, by = "user"): Promise<Task> {
    return this.locked(taskId, () => {
      const task = this.get(taskId);
      if (!task) throw new LocalizedError("task.notFound", undefined, 404);
      const f = task.flow;
      if (!f || task.kind === "stage") throw new LocalizedError("workflow.notFlow", undefined, 400);
      if (task.status === "cancelled") throw new LocalizedError("workflow.cancelled", undefined, 409);
      const ids = decisionId === "all" ? openDecisions(f).map((d) => d.id) : [decisionId];
      if (!ids.length || !ids.every((id) => openDecisions(f).some((d) => d.id === id))) throw new LocalizedError("workflow.decisions.none", undefined, 409);
      this.settle(task, f, ids, decisionId === "all" ? undefined : answer, by);
      return this.get(taskId)!;
    });
  }

  /** Decisions get their answer: the assumption confirmed, or another one, which sends the work back from the checkpoint. */
  private settle(task: Task, f: WorkflowRun, ids: string[], answer: string | undefined, by: string): void {
    const said = answer?.trim().slice(0, 2000);
    let changed: FlowDecision | undefined;
    for (const d of f.decisions ?? []) {
      if (!ids.includes(d.id) || d.outcome) continue;
      d.answer = said || d.assume;
      d.answeredAt = nowIso();
      d.outcome = !said || sameAnswer(said, d.assume) ? "confirmed" : "changed";
      if (d.outcome === "changed") changed = d;
      this.h.audit.append(by, `workflow.decision.${d.outcome}`, task.id, { id: d.id });
      const note = d.outcome === "confirmed" ? t("workflow.decisions.confirmed", { question: firstLine(d.question, 200), answer: d.assume }) : t("workflow.decisions.changed", { question: firstLine(d.question, 200), assume: d.assume, answer: d.answer });
      this.h.store.addMessage({ conversationId: task.conversationId, role: "system", parts: [{ type: "note", text: note }], status: "complete", taskId: task.id });
    }
    if (changed) {
      // Back to the coder: the stage it was asked in, or the nearest one before with a code node.
      const from = Math.min(f.at, f.stages.length - 1);
      let target: number | undefined;
      for (let i = from; i >= 0; i--) if (f.stages[i].nodes.some((n) => n.kind === "code")) { target = i; break; }
      if (target !== undefined && !f.merged?.length) {
        const finished = f.at >= f.stages.length;
        const review = finished ? this.openEndReview(f) : this.openReviewAt(f, f.stages[f.at]);
        if (review) this.h.reviews.answer(review.id, "closed", { by });
        if (finished) {
          f.at = from;
          for (const n of f.stages[from].nodes) f.jobs[n.id] = { ...f.jobs[n.id], status: "pending" };
        }
        const text = [
          "The person answered a choice you had left to them, and not the way you assumed.",
          `The question: ${changed.question}`,
          `You assumed: ${changed.assume}`,
          `Their answer: ${changed.answer}`,
          changed.checkpoint ? `You asked at commit ${changed.checkpoint}: \`git diff ${changed.checkpoint.split(",")[0]}..HEAD\` shows what you built on the assumption since.` : "",
          "Change what depends on it and keep the rest. Commit with project_commit, and end your turn.",
        ].filter(Boolean).join("\n");
        this.rework(task, target, [], text, t("workflow.decisions.reworkNote", { answer: firstLine(changed.answer ?? "", 200) }), { free: true, sameRound: true, reset: true });
        return;
      }
    }
    const left = openDecisions(f).length;
    if (f.held && !left && !unproven(f).length) {
      // The boundary opens: the stage that passed goes on to delivery or the end.
      delete f.held;
      this.advance(this.save(task, f, { status: "running", question: undefined }));
      return;
    }
    this.save(task, f, f.held ? { question: this.heldQuestion(f) } : {});
  }

  /**
   * The person accepted the work as it stands (a gate after the last writing stage, the check at the end): the choices
   * still open stay as the coder assumed, and lines of "done" nobody showed are let go. Not at a gate with writing
   * still to come: nothing is shown yet there.
   */
  private accepted(task: Task, f: WorkflowRun, at: number, by: string): void {
    if (f.stages.slice(at + 1).some((s) => s.nodes.some((n) => this.writes(n)))) return;
    for (const c of unproven(f)) {
      c.waived = true;
      this.h.audit.append(by, "workflow.criterion.waived", task.id, { id: c.id });
    }
    for (const d of openDecisions(f)) {
      d.answer = d.assume;
      d.answeredAt = nowIso();
      d.outcome = "confirmed";
      this.h.audit.append(by, "workflow.decision.confirmed", task.id, { id: d.id });
      this.h.store.addMessage({ conversationId: task.conversationId, role: "system", parts: [{ type: "note", text: t("workflow.decisions.confirmed", { question: firstLine(d.question, 200), answer: d.assume }) }], status: "complete", taskId: task.id });
    }
  }

  /** Why the flow holds before delivery: choices without the person's word, and parts of "done" without proof. */
  private heldQuestion(f: WorkflowRun): string {
    const open = openDecisions(f).length;
    const missing = unproven(f);
    return [
      ...(open ? [t("workflow.decisions.held", { n: open })] : []),
      ...(missing.length ? [t(open ? "workflow.criteria.heldToo" : "workflow.criteria.held", { n: missing.length, list: missing.map((c) => `“${firstLine(c.text, 80)}”`).join(", ") })] : []),
    ].join(" ");
  }

  // ----- done with proof -----

  /** What done means, for the coder's brief: each line with where its proof stands, and how to show one. */
  private criteriaLines(f: WorkflowRun): string[] {
    const list = f.criteria ?? [];
    if (!list.length) return [];
    const state = (c: FlowCriterion) => (c.waived ? "let go by the person" : !c.proof ? "NO PROOF YET" : c.proof.kind === "checked" ? `checked: ${c.proof.command}` : c.proof.kind === "failed" ? `ITS CHECK FAILS: ${c.proof.command}` : `your word: ${c.proof.how}`);
    return [
      "Done means, for this task:",
      ...list.map((c) => `- ${c.id}: ${c.text} [${state(c)}]`),
      "Show each one before you end your turn: project_task_proof {criterion, command} runs the command in your worktree (a project's named command or a shell line: a test, a build, a grep) and its exit code is the proof; the hub runs it again before delivery. Only for what no command can show, pass `how` instead (what you did and saw): the person sees it as your word.",
    ];
  }

  /** One command of a proof, run by the hub where the code is written. */
  private async check(task: Task, p: Project, command: string, how: string): Promise<FlowProof> {
    try {
      const code = task.flow!.stages.flatMap((s) => s.nodes).find((n) => n.kind === "code");
      const v = this.view(task, p, code ? this.machineOf(p, code) : p.machine);
      const [r] = await this.h.projects()!.run(v.task, v.p, [command]);
      const output = tailOf(`${r.output.trim()}${r.violations.length ? `\n[sandbox blocked: ${r.violations.join("; ")}]` : ""}`, 2000);
      return { kind: r.code === 0 ? "checked" : "failed", how, command, code: r.code, ...(output ? { output } : {}), at: nowIso() };
    } catch (e) {
      return { kind: "failed", how, command, output: firstLine((e as Error).message, 300), at: nowIso() };
    }
  }

  /**
   * project_task_proof from the task's coder: with `command` the hub runs it and its exit code is the proof; with `how`
   * alone it is the coder's word.
   */
  async prove(taskId: string, d: { criterion: string; command?: string; how?: string }): Promise<{ ok: boolean; text: string }> {
    const task = this.get(taskId);
    const f = task?.flow;
    const p = task && this.project(task);
    if (!task || !f || !p || task.kind === "stage") return { ok: false, text: "project_task_proof works inside a project task, from its coder." };
    const find = (g: WorkflowRun) => (g.criteria ?? []).find((c) => c.id === d.criterion.trim().toLowerCase() || `c${Number(d.criterion)}` === c.id);
    const c = find(f);
    if (!c) return { ok: false, text: f.criteria?.length ? `No criterion “${d.criterion}”. This task has: ${f.criteria.map((x) => `${x.id} ${x.text}`).join("; ")}.` : "This task was given no criteria: nothing to prove. Say in your summary how you checked the work." };
    const command = d.command?.trim().slice(0, 500);
    const how = (d.how?.trim() || (command ? `ran ${command}` : "")).slice(0, 300);
    if (!how) return { ok: false, text: "Pass `command` (the hub runs it: the proof), or `how` (what you did and saw) when no command can show it." };
    if (command && !task.worktree) return { ok: false, text: "This task has no worktree to run a command in: pass `how` instead." };
    const proof: FlowProof = command ? await this.check(task, p, command, how) : { kind: "claimed", how, at: nowIso() };
    return this.locked(taskId, () => {
      const now = this.get(taskId);
      const g = now?.flow;
      const target = g && find(g);
      if (!now || !g || !target) return { ok: false, text: "The task changed meanwhile: call again." };
      target.proof = proof;
      delete target.waived;
      delete g.proved;
      this.save(now, g);
      this.h.audit.append(`task:${taskId}`, "workflow.criterion.proof", taskId, { id: target.id, kind: proof.kind });
      const left = unproven(g).filter((x) => x.id !== target.id);
      const rest = left.length ? ` Still to show: ${left.map((x) => x.id).join(", ")}.` : " Every criterion has its proof now.";
      if (proof.kind === "checked") return { ok: true, text: `${target.id} is checked: \`${command}\` exited 0.${rest}` };
      if (proof.kind === "failed") return { ok: true, text: `${target.id} is NOT shown: \`${command}\` exited ${proof.code ?? "with an error"}.\n${proof.output ?? ""}\nFix the work (or the command) and call again.${rest}` };
      return { ok: true, text: `${target.id} is noted as your word (no command ran): the person sees it as a claim.${rest}` };
    });
  }

  /** Before delivery: every proof's command runs again on the work as it stands, then the flow goes on (or back). */
  private async recheck(taskId: string): Promise<void> {
    const task = this.get(taskId);
    const p = task && this.project(task);
    const results = new Map<string, FlowProof>();
    if (task?.flow && p) {
      for (const c of task.flow.criteria ?? []) {
        if (c.waived || !c.proof?.command) continue;
        results.set(c.id, task.worktree ? await this.check(task, p, c.proof.command, c.proof.how) : c.proof);
      }
    }
    await this.locked(taskId, () => {
      const now = this.get(taskId);
      const g = now?.flow;
      if (!now || !g || !g.proving || now.status === "cancelled") return;
      for (const c of g.criteria ?? []) {
        const r = results.get(c.id);
        if (r && c.proof?.command === r.command) c.proof = r;
      }
      delete g.proving;
      g.proved = true;
      this.advance(this.save(now, g));
    });
  }

  // ----- the review at a gate -----

  /** Who did the work a gate checks: the task itself when a code node before it passed, else the last agent node's child. */
  private writerOf(task: Task, f: WorkflowRun, upTo: number): Task | undefined {
    for (let i = 0; i < upTo; i++) if (f.stages[i].nodes.some((n) => n.kind === "code" && f.jobs[n.id]?.status === "passed")) return task;
    for (let i = upTo - 1; i >= 0; i--) {
      const n = [...f.stages[i].nodes].reverse().find((x) => x.kind === "agent" && f.jobs[x.id]?.taskId && f.jobs[x.id].status === "passed");
      const child = n ? this.get(f.jobs[n.id].taskId!) : undefined;
      if (child) return child;
    }
    return undefined;
  }

  /** The review a gate of the stage shows now, while the person has not answered it. */
  private openReviewAt(f: WorkflowRun, stage: WorkflowStage, gateId?: string): Review | undefined {
    const gate = stage.nodes.find((n) => n.kind === "gate" && (!gateId || n.id === gateId) && f.jobs[n.id]?.status === "waiting" && f.jobs[n.id].reviewId);
    const r = gate ? this.h.reviews.get(f.jobs[gate.id].reviewId!) : undefined;
    return r?.status === "open" ? r : undefined;
  }

  /** The gate's previous round's review the person sent back: its comments are what the worker answers now. */
  private sentBackBefore(task: Task, f: WorkflowRun, gateId: string | undefined): Review | undefined {
    return this.h.reviews
      .forTask(task.id)
      .filter((r) => r.nodeId === gateId && r.round < f.round && r.status === "sent_back")
      .at(-1);
  }

  /** What the worker hears at a gate (or at the end: no gate): how to make the page the person checks (English: model text). */
  private reviewRequest(task: Task, f: WorkflowRun, gateId: string | undefined, o: { offered?: boolean } = {}): string {
    const prev = this.sentBackBefore(task, f, gateId);
    const how = "Call review_submit once with a short summary, your doubts, and the items the person should check, each pointing at its evidence (diff, file, run, ci, pr, attachment, link, note). Files you made go into the chat with send_files first, then as attachments. Then end your turn.";
    const lines = gateId
      ? [`[Review] The workflow of the task “${task.title}” reached “${stageLabel(f.stages[f.at])}”: the person checks the work now. Prepare the page they read.`, how]
      : o.offered
        ? [`[Review] The task “${task.title}” is done. If there is something for the person to check (files you made, a page), call review_submit with a short summary and items pointing at it (send files into the chat with send_files first, then attach them); otherwise just end your turn.`]
        : [`[Review] The task “${task.title}” is done and changed code: the person checks the work before it counts as finished. Prepare the page they read.`, how];
    // What the hub itself shows beside the page: the writer need not repeat it, only not contradict it.
    const open = openDecisions(f);
    if (open.length) lines.push("", `Beside your page the person sees the ${open.length === 1 ? "choice" : "choices"} you left to them and went on (${open.map((d) => `${d.id}: ${firstLine(d.question, 120)} → ${d.assume}`).join("; ")}): accepting the page confirms them as you assumed.`);
    const lines2 = this.criteriaLines(f);
    if (lines2.length) lines.push("", "Beside your page the person sees what done means and where each line's proof stands:", ...lines2.slice(1, 1 + (f.criteria?.length ?? 0)));
    const since = gateId ? f.jobs[gateId]?.since : undefined;
    if (since) {
      const sha = shortShas(since);
      lines.push(
        "",
        `${f.jobs[gateId!]?.attempts && this.sentBackBefore(task, f, gateId) ? `The person saw this at ${sha} and sent it back` : `The person approved this at ${sha}`}; show what changed since then (${diffSince(since)}): point diff evidence at it with since (the commit), not at the whole change.`,
      );
    }
    const commented = prev?.items.filter((i) => i.comment?.trim() || !i.ok) ?? [];
    if (prev && (commented.length || prev.note?.trim())) {
      lines.push("", "The person's comments on the last review, to answer in review_submit answers (itemId + what you did):");
      for (const i of commented) lines.push(`- ${i.id} “${i.title}”: ${i.comment?.trim() || "not accepted, no comment"}`);
      if (prev.note?.trim()) lines.push(`On the whole: ${prev.note.trim()}`);
    }
    return lines.join("\n");
  }

  /** A gate starts: its worker is asked for the review (the facts page after REVIEW_WAIT_MS), or the facts page opens now. */
  private askReview(task: Task, gate: WorkflowNode): Task {
    const f = task.flow!;
    f.jobs[gate.id] = { ...f.jobs[gate.id], summary: t("review.preparing") };
    delete f.jobs[gate.id].reviewId;
    delete f.reviewAsk;
    const writer = this.writerOf(task, f, f.at);
    if (!writer) {
      const now = this.save(task, f);
      void this.locked(task.id, () => this.keepFacts(task.id, gate.id, f.jobs[gate.id].attempts));
      return now;
    }
    const at = nowIso();
    f.reviewAsk = { writer: writer.id, node: gate.id, at };
    if (writer.id === task.id) f.writing = { at };
    const now = this.save(task, f);
    this.h.reviewTurn(writer.id === task.id ? now : writer, this.reviewRequest(now, f, gate.id));
    void this.sleep(this.reviewWaitMs).then(() =>
      this.locked(task.id, () => {
        const cur = this.get(task.id);
        if (cur?.flow?.reviewAsk?.at === at) return this.reviewTurnEnded(cur);
      }),
    );
    return now;
  }

  /** The worker's review turn ended (or never will: a stop, the wait ran out): the hub's facts page when it sent none. */
  private async reviewTurnEnded(task: Task): Promise<void> {
    const f = task.flow;
    if (!f?.reviewAsk) return;
    const gateId = f.reviewAsk.node;
    delete f.reviewAsk;
    const now = this.save(task, f, task.status === "running" ? this.settled(f) : {});
    const j = gateId ? f.jobs[gateId] : undefined;
    if (gateId && j?.status === "waiting" && !j.reviewId) await this.keepFacts(now.id, gateId, j.attempts);
  }

  /** The hub's own page at a gate (or at the end): the facts (changes, runs, PR) when the worker sent no review. Inside the task's lock. */
  private async keepFacts(taskId: string, gateId: string | undefined, attempt: number): Promise<void> {
    const task = this.get(taskId);
    if (!task?.flow) return;
    const hub = this.h.evidence();
    const since = gateId ? task.flow.jobs[gateId]?.since : undefined;
    const items = hub ? await factsItems(hub, task, since ? { since } : {}).catch(() => []) : [];
    const now = this.get(taskId);
    const f = now?.flow;
    if (!now || !f || now.status === "cancelled" || now.status === "done") return;
    if (gateId) {
      const j = f.jobs[gateId];
      if (j?.status !== "waiting" || j.attempts !== attempt || j.reviewId) return;
    } else if (f.at < f.stages.length || !f.endReview || f.endReview.reviewId) return;
    this.keepReview(now, f, gateId, { summary: t("review.facts"), items }, { facts: true });
  }

  /** The end review open now, if any. */
  private openEndReview(f: WorkflowRun): Review | undefined {
    const r = f.endReview?.reviewId ? this.h.reviews.get(f.endReview.reviewId) : undefined;
    return r?.status === "open" ? r : undefined;
  }

  /** A node that changes the worktree. */
  private writes(n: WorkflowNode): boolean {
    return n.kind === "code" || (n.kind === "agent" && n.workspace !== "read");
  }

  /** Whether the end of the flow may want the person's check: not after a merge, nor after a gate past the last writing stage. */
  private endReviewMayCome(task: Task, f: WorkflowRun): boolean {
    if (task.kind === "stage") return false;
    let lastWrite = -1;
    f.stages.forEach((s, i) => {
      if (s.nodes.some((n) => this.writes(n))) lastWrite = i;
    });
    for (let i = lastWrite + 1; i < f.stages.length; i++) if (f.stages[i].nodes.some((n) => n.kind === "gate" && f.jobs[n.id]?.status === "passed")) return false;
    const p = this.project(task);
    const merged = f.stages.flatMap((s) => s.nodes).some((n) => n.kind === "ship" && f.jobs[n.id]?.status === "passed" && (n.ship ?? shipDefaults(p?.remote ?? false)).merge);
    return !merged;
  }

  /** Whether the agents of a task that wrote nothing in a worktree sent files into its chats (worth showing the person). */
  private sentFiles(task: Task, f: WorkflowRun): boolean {
    const hub = this.h.evidence();
    if (!hub) return false;
    const convs = new Set([task.conversationId, ...Object.values(f.jobs).flatMap((j) => (j.taskId ? [this.get(j.taskId)?.conversationId ?? ""] : []))]);
    return hub.library({ limit: 500 }).items.some((i) => i.from === "agent" && !!i.conversationId && convs.has(i.conversationId));
  }

  /** The end review: required when the task changed code, offered when its agents sent files; else the task is done. */
  private async startEndReview(taskId: string): Promise<void> {
    const task = this.get(taskId);
    const f = task?.flow;
    if (!task || !f || f.at < f.stages.length || !f.endReview || f.endReview.reviewId || f.endReview.asking || task.status === "cancelled" || task.status === "done") return;
    const p = this.project(task);
    // The last work was done on another computer: it comes here first, so the check sees it and the page shows it.
    if (p && task.worktree && f.head && f.head !== p.machine && f.away?.[f.head]) {
      await this.bringHome(task, p, f.head).catch((e) => this.h.audit.append("core", "workflow.away.handBack", task.id, { machine: f.head, error: (e as Error).message }));
    }
    const changed = !!(p && task.worktree && (await this.h.projects()?.touched(task, p).catch(() => []))?.length);
    // A choice the coder left open, or a line of "done" nobody showed: the person's check is wanted whatever changed.
    const required = changed || openDecisions(f).length > 0 || unproven(f).length > 0;
    // What the coder left uncommitted is committed first: the page's diff shows it, and Accept leaves no loose work.
    if (changed && p) {
      await this.h
        .projects()!
        .commit(task, `${task.title}\n\n${firstLine(task.result ?? "", 400)}`.trim(), undefined, p)
        .catch((e) => this.h.audit.append("core", "workflow.endReview.commit", task.id, { error: (e as Error).message }));
    }
    const offered = !required && !task.worktree && this.sentFiles(task, f);
    const now = this.get(taskId)!;
    const g = now.flow!;
    if (!required && !offered) {
      delete g.endReview;
      return this.complete(this.save(now, g), { report: true });
    }
    const writer = this.writerOf(now, g, g.stages.length);
    if (!writer) {
      if (!required) {
        delete g.endReview;
        return this.complete(this.save(now, g), { report: true });
      }
      g.endReview = { required: true };
      const saved = this.save(now, g);
      await this.h.reportReviewing(saved);
      return this.keepFacts(taskId, undefined, 0);
    }
    const at = nowIso();
    g.endReview = { required, asking: writer.id, at };
    if (writer.id === now.id) g.writing = { at };
    const saved = this.save(now, g, { status: "running", question: undefined });
    if (required) await this.h.reportReviewing(saved);
    this.h.reviewTurn(writer.id === saved.id ? saved : writer, this.reviewRequest(saved, g, undefined, { offered }));
    void this.sleep(this.reviewWaitMs).then(() =>
      this.locked(taskId, () => {
        const cur = this.get(taskId);
        if (cur?.flow?.endReview?.at === at && cur.flow.endReview.asking) return this.endReviewTurnEnded(cur);
      }),
    );
  }

  /** The worker's end-review turn ended (or the wait ran out): its page, the facts when it was required, else done. */
  private async endReviewTurnEnded(task: Task): Promise<void> {
    const f = task.flow;
    const e = f?.endReview;
    if (!f || !e?.asking) return;
    f.endReview = { required: e.required, ...(e.reviewId ? { reviewId: e.reviewId } : {}) };
    if (task.status === "done" || task.status === "cancelled") {
      this.save(task, f);
      return;
    }
    if (e.reviewId) {
      this.save(task, f, this.settled(f));
      return;
    }
    if (e.required) {
      this.save(task, f);
      return this.keepFacts(task.id, undefined, 0);
    }
    delete f.endReview;
    return this.complete(this.save(task, f), { report: true });
  }

  /** A review kept at a gate: the page, the gate pointing at it, a card in the task's chat, the person told. */
  private keepReview(task: Task, f: WorkflowRun, gateId: string | undefined, input: ReviewInput, o: { facts?: boolean; replaces?: string } = {}): Review {
    const prev = this.sentBackBefore(task, f, gateId);
    const next = {
      taskId: task.id,
      ...(gateId ? { nodeId: gateId } : {}),
      round: f.round,
      summary: input.summary,
      ...(input.doubts ? { doubts: input.doubts } : {}),
      items: carryPrev(input.items, prev, input.answers),
      ...(input.answers?.length ? { answers: input.answers } : {}),
      ...(o.facts ? { facts: true as const } : {}),
      // The hub's own rule (the task, its sessions, its stages' children): the page warns the person.
      ...(task.tainted || this.h.tainted?.(task) ? { tainted: true as const } : {}),
    };
    const review = o.replaces ? this.h.reviews.replace(o.replaces, next) : this.h.reviews.create(next);
    const n = review.items.length;
    if (gateId) {
      f.jobs[gateId] = { ...f.jobs[gateId], reviewId: review.id, summary: t("review.ready", { n }) };
      const now = this.save(task, f);
      this.h.store.addMessage({ conversationId: now.conversationId, role: "system", parts: [{ type: "review", reviewId: review.id }], status: "complete", taskId: now.id });
      void this.h.notifyStopped(now, t("review.ready", { n }));
      return review;
    }
    // The end review: the task waits for the person (once its worker's turn is over); an offered one is news now.
    const was = f.endReview!;
    f.endReview = { ...was, reviewId: review.id };
    const now = this.save(task, f, was.asking && task.status === "running" ? {} : { status: "waiting_input", question: t("review.ready", { n }) });
    this.h.store.addMessage({ conversationId: now.conversationId, role: "system", parts: [{ type: "review", reviewId: review.id }], status: "complete", taskId: now.id });
    if (!was.required && !o.replaces) void this.h.reportReviewing(now);
    return review;
  }

  /** review_submit from the writer: checked, kept, the gate's page. */
  submitReview(taskId: string, input: ReviewInput): Promise<{ ok: boolean; text: string }> {
    const caller = this.get(taskId);
    if (!caller) return Promise.resolve({ ok: false, text: "This task no longer exists." });
    const owner = caller.kind === "stage" ? caller.parentTaskId : caller.flow ? caller.id : undefined;
    const no = { ok: false, text: "No review is asked of you now." };
    if (!owner) return Promise.resolve(no);
    return this.locked(owner, () => {
      const task = this.get(owner);
      const f = task?.flow;
      if (!task || !f || task.status === "cancelled" || task.status === "done") return no;
      const end = f.at >= f.stages.length;
      const gate = end ? undefined : f.stages[f.at].nodes.find((n) => n.kind === "gate" && f.jobs[n.id]?.status === "waiting");
      if (!end && !gate) return no;
      if (end && !f.endReview) return no;
      const reviewId = gate ? f.jobs[gate.id].reviewId : f.endReview!.reviewId;
      const asking = gate ? f.reviewAsk?.writer : f.endReview!.asking;
      let replaces: string | undefined;
      if (!reviewId) {
        if (asking !== caller.id) return no;
      } else {
        // The hub's facts page goes when the worker's own review comes, while the person has not marked anything on it.
        const open = this.h.reviews.get(reviewId);
        const marked = open?.items.some((i) => i.ok !== undefined || i.comment);
        if (!open || open.status !== "open" || !open.facts || marked || this.writerOf(task, f, Math.min(f.at, f.stages.length))?.id !== caller.id) return no;
        replaces = open.id;
      }
      const hub = this.h.evidence();
      const checked = hub ? checkRefs(hub, task, caller.agentId, input.items) : { items: input.items, dropped: [] };
      const review = this.keepReview(task, f, gate?.id, { ...input, items: checked.items }, replaces ? { replaces } : {});
      const n = review.items.length;
      const dropped = checked.dropped.length ? ` Dropped: ${checked.dropped.join("; ")}.` : "";
      return { ok: true, text: `Review kept: ${n} ${n === 1 ? "item" : "items"}.${dropped} End your turn now.` };
    });
  }

  /** The person's answer on the page: accept (= approve / done) or send back (= rework with sendBackText). */
  async answerReview(reviewId: string, action: "accept" | "send_back", o: { note?: string; by: string }): Promise<Task> {
    const r = this.h.reviews.get(reviewId);
    if (!r) throw new LocalizedError("review.notFound", undefined, 404);
    if (r.status === "superseded") throw new LocalizedError("review.superseded", undefined, 409);
    if (r.status !== "open") throw new LocalizedError("review.closed", undefined, 409);
    return this.act(r.taskId, action === "accept" ? "approve" : "rework", { ...(r.nodeId ? { node: r.nodeId } : {}), ...(o.note?.trim() ? { note: o.note } : {}), by: o.by, fromPage: true, review: r.id });
  }

  // ----- the person's actions -----

  /** Words the person wrote into the task's chat: on a red stage or at a gate they send the work back to rework. */
  takesWords(task: Task): boolean {
    const f = task.flow;
    if (!f || task.kind === "stage" || task.status === "cancelled") return false;
    // The person's check at the end: their words send the work back.
    if (f.at >= f.stages.length) return task.status !== "done" && !!this.openEndReview(f);
    return !!f.stopped || !!f.held || f.stages[f.at].nodes.some((n) => n.kind === "gate" && f.jobs[n.id]?.status === "waiting");
  }

  /**
   * The person wrote into the task's chat where their say is wanted. At an open review the quick model reads whether
   * they accept, send back or only ask ("message": an ordinary message to the task's agent, the review stays open);
   * elsewhere (a red stage, a gate with no page yet) the words send the work back.
   */
  async personWrote(taskId: string, words: string): Promise<"handled" | "message"> {
    const task = this.get(taskId);
    const f = task?.flow;
    const open = f ? (f.at >= f.stages.length ? this.openEndReview(f) : this.openReviewAt(f, f.stages[f.at])) : undefined;
    const fail = (e: unknown) => void this.h.audit.append("core", "workflow.words", taskId, { error: (e as Error).message });
    if (open) {
      const meaning = await readWords(this.h.quick?.(), words, open);
      this.h.audit.append("user", "review.words", taskId, { review: open.id, meaning });
      if (meaning === "question") return "message";
      await this.answerReview(open.id, meaning === "accept" ? "accept" : "send_back", { note: words, by: "user" }).catch(fail);
      return "handled";
    }
    // A fix that needs a change in a merged repository: the person's words are for the task's agent (a follow-up task),
    // not a way back to the coder.
    if (f?.stopped && f.stopKind === "merged") return "message";
    await this.act(taskId, "rework", { note: words, quiet: true }).catch(fail);
    return "handled";
  }

  /** rework, retry, skip, approve (a gate, or a ship node's card), finish. Throws a LocalizedError when it cannot. */
  act(taskId: string, action: FlowAction, o: { node?: string; note?: string; quiet?: boolean; by?: string; cards?: false; fromPage?: boolean; review?: string; scratch?: boolean } = {}): Promise<Task> {
    return this.locked(taskId, async () => {
      const { LocalizedError } = await import("../i18n.ts");
      const task = this.get(taskId);
      if (!task) throw new LocalizedError("task.notFound", undefined, 404);
      const f = task.flow;
      if (!f || task.kind === "stage") throw new LocalizedError("workflow.notFlow", undefined, 400);
      if (task.status === "cancelled") throw new LocalizedError("workflow.cancelled", undefined, 409);
      // An answer on a page answers that page only: one its gate no longer waits on takes none (and is put right now).
      if (o.review) {
        const page = this.h.reviews.get(o.review);
        if (page?.status === "open" && !reviewIsCurrent(f, page)) this.tidyReviews(task);
        const now = this.h.reviews.get(o.review);
        if (now?.status === "superseded") throw new LocalizedError("review.superseded", undefined, 409);
        if (now?.status !== "open") throw new LocalizedError("review.closed", undefined, 409);
      }
      const finished = f.at >= f.stages.length;
      const note = o.note?.trim();
      this.h.audit.append(o.by ?? "user", `workflow.${action}`, task.id, { node: o.node ?? null });
      // The person's check at the end: accept (or finish) closes it, the task is done without a second report.
      const endOpen = finished ? this.openEndReview(f) : undefined;
      if (finished && f.endReview && task.status !== "done" && (action === "approve" || action === "finish")) {
        if (endOpen) this.h.reviews.answer(endOpen.id, "accepted", { by: o.by ?? "user", ...(note ? { note } : {}) });
        else if (action === "approve") throw new LocalizedError("workflow.noGate", undefined, 409);
        this.accepted(task, f, f.stages.length, o.by ?? "user");
        const reported = f.endReview.required || !!endOpen;
        await this.complete(task, { report: !reported });
        return this.get(taskId)!;
      }
      if (action === "finish") {
        if (finished) return task;
        for (const s of f.stages)
          for (const n of s.nodes) {
            const j = f.jobs[n.id];
            if (j?.taskId && j.status === "running") this.cancelChild(j.taskId);
            if (j && (j.status === "running" || j.status === "waiting" || j.status === "pending")) f.jobs[n.id] = { ...j, status: "skipped", ...(j.status === "pending" ? {} : { endedAt: nowIso() }) };
          }
        f.at = f.stages.length;
        delete f.stopped;
        delete f.stopKind;
        delete f.held;
        delete f.moving;
        this.accepted(task, f, f.stages.length, o.by ?? "user");
        const now = this.save(task, f, { status: "done", question: undefined, error: undefined, result: [task.result?.trim(), t("workflow.finished")].filter(Boolean).join("\n\n") });
        void this.leave(task.id);
        await this.h.reportDone(now);
        return this.get(taskId)!;
      }
      if (finished && action !== "rework") throw new LocalizedError("workflow.over", undefined, 409);
      const at = Math.min(f.at, f.stages.length - 1);
      const stage = f.stages[at];
      const pick = (want: (n: WorkflowNode, j: JobRun) => boolean) =>
        o.node ? stage.nodes.find((n) => n.id === o.node && want(n, f.jobs[n.id])) : stage.nodes.find((n) => want(n, f.jobs[n.id]));
      if (action === "rework") {
        // A ship that merged some repositories of a project of many: a new round would lose their branches' work.
        let target: number | undefined;
        for (let i = at; i >= 0; i--) if (f.stages[i].nodes.some((n) => n.kind === "code")) { target = i; break; }
        // No code stage: the last stage an agent worked in takes the work back.
        let agentStage: number | undefined;
        if (target === undefined) for (let i = at; i >= 0; i--) if (f.stages[i].nodes.some((n) => n.kind === "agent")) { agentStage = i; break; }
        if (target === undefined && agentStage === undefined) throw new LocalizedError("workflow.noCodeStage", undefined, 409);
        const red = stage.nodes.find((n) => f.jobs[n.id]?.status === "failed");
        const why = red ? `${stageLabel(stage)} failed: ${f.jobs[red.id].summary ?? ""}\n${tailOf(f.jobs[red.id].log?.trim() ?? "", FAILURE_LOG)}`.trim() : "";
        // The review the person had open at the gate is answered: sent back.
        const review = finished ? endOpen : this.openReviewAt(f, stage);
        const answered = review ? this.h.reviews.answer(review.id, "sent_back", { by: o.by ?? "user", ...(note ? { note } : {}) }) : undefined;
        // From the page, or with marks on it (a send-back from the panel, a tool, the API): the items and comments go too.
        const marked = !!answered?.items.some((i) => i.ok || i.comment?.trim());
        const text =
          answered && (o.fromPage || marked)
            ? sendBackText(answered)
            : [why, note ? `The person ${o.quiet ? "wrote" : "says"}: ${note}` : "The person sent the work back to rework.", target === undefined ? "Do it again with that, and end your turn." : "Fix it, commit with project_commit, and end your turn."].filter(Boolean).join("\n");
        if (target === undefined) {
          const s = f.stages[agentStage!];
          const last = s.nodes.filter((n) => n.kind === "agent").map((n) => f.jobs[n.id]).find((j) => j?.log || j?.summary);
          const prevResult = (last?.log || last?.summary)?.trim();
          f.sentBack = { stage: s.id, text, ...(prevResult ? { prevResult } : {}) };
          target = agentStage!;
        }
        if (finished) {
          f.at = at;
          f.stages[at].nodes.forEach((n) => (f.jobs[n.id] = { ...f.jobs[n.id], status: "pending" }));
        }
        // What sends it back: the red node of the stage, or the gate the person answered.
        const back = stage.nodes.filter((n) => f.jobs[n.id]?.status === "failed" || (n.kind === "gate" && f.jobs[n.id]?.status === "waiting")).map((n) => n.id);
        this.rework(task, target, back, text, note ? t("workflow.reworkByYouNote", { note: note.slice(0, 300) }) : t("workflow.reworkByYou"), { free: true, ...(o.scratch ? { reset: true } : {}) });
        return this.get(taskId)!;
      }
      if (action === "approve" && f.held && !pick((n, j) => n.kind === "gate" && j?.status === "waiting")) {
        for (const c of unproven(f)) {
          c.waived = true;
          this.h.audit.append(o.by ?? "user", "workflow.criterion.waived", task.id, { id: c.id });
        }
        this.settle(task, f, openDecisions(f).map((d) => d.id), undefined, o.by ?? "user");
        return this.get(taskId)!;
      }
      if (action === "approve") {
        const gate = pick((n, j) => n.kind === "gate" && j?.status === "waiting");
        if (gate) {
          const review = this.openReviewAt(f, stage, gate.id);
          if (review) this.h.reviews.answer(review.id, "accepted", { by: o.by ?? "user", ...(note ? { note } : {}) });
          delete f.stopped;
          delete f.stopKind;
          this.accepted(task, f, at, o.by ?? "user");
          // The person's OK and the work it was given on: it may hold across a small fix later (startStage).
          if (f.facts) f.jobs[gate.id] = { ...f.jobs[gate.id], approved: { facts: f.facts, at: nowIso() } };
          this.apply(task, f, gate.id, { status: "passed", summary: t("workflow.approvedByYou") });
          return this.get(taskId)!;
        }
        const ship = pick((n, j) => n.kind === "ship" && j?.status === "waiting" && !!j.approvalId);
        if (!ship) throw new LocalizedError("workflow.noGate", undefined, 409);
        // A ship card is answered by the person on the card itself, never by an agent.
        if (o.cards === false) throw new LocalizedError("workflow.cardIsYours", undefined, 409);
        const a = this.h.approvals.get(f.jobs[ship.id].approvalId!);
        if (a?.status === "pending") this.h.approvals.resolve(a.id, "approve", { via: "web" });
        f.jobs[ship.id] = { ...f.jobs[ship.id], status: "running" };
        this.save(task, f, { status: "running" });
        void this.shipNode(task.id, ship, f.jobs[ship.id].attempts, true);
        return this.get(taskId)!;
      }
      if (action === "skip") {
        const n = pick((_, j) => j?.status === "failed" || j?.status === "running" || j?.status === "waiting");
        if (!n) throw new LocalizedError("workflow.nothingToSkip", undefined, 409);
        // The coder's turn would go on writing while the next stage starts: wait for it, or send it back.
        if (n.kind === "code" && f.jobs[n.id].status === "running" && !f.moving) throw new LocalizedError("workflow.codeRunning", undefined, 409);
        const j = f.jobs[n.id];
        if (j.taskId && j.status === "running") this.cancelChild(j.taskId);
        // A gate skipped: its page waits for no answer now.
        const open = n.kind === "gate" ? this.openReviewAt(f, stage, n.id) : undefined;
        if (open) this.h.reviews.answer(open.id, "closed", { by: o.by ?? "user" });
        // A dispute settled "as is": what the node still says goes with the result, nothing sends the work back for it.
        const asIs = f.stopKind === "dispute" && j.status === "failed";
        delete f.stopped;
        delete f.stopKind;
        f.jobs[n.id] = { ...j, status: "skipped", endedAt: nowIso(), summary: asIs ? t("workflow.triage.acceptedAsIs") : t("workflow.skipped"), ...(asIs ? { asIs: true } : {}), ...(asIs && j.notes ? { notes: j.notes.map((x) => (x.state === "open" ? { ...x, blocking: false } : x)) } : {}) };
        const now = this.save(task, f, { status: "running", question: undefined });
        this.advance(now);
        return this.get(taskId)!;
      }
      // retry
      const again = stage.nodes.filter((n) => (o.node ? n.id === o.node : true) && f.jobs[n.id]?.status === "failed");
      if (!again.length) throw new LocalizedError("workflow.nothingToRetry", undefined, 409);
      delete f.stopped;
      delete f.stopKind;
      for (const n of again) f.jobs[n.id] = { ...f.jobs[n.id], status: "pending" };
      const now = this.save(task, f, { question: undefined, error: undefined });
      const code = again.find((n) => n.kind === "code");
      this.startStage(now, code ? { codeText: [note ? `The person says: ${note}` : "", "Continue the work from where you stopped; end your turn when this stage's job is done."].filter(Boolean).join("\n") } : {});
      return this.get(taskId)!;
    });
  }

  // ----- after a restart -----

  /** Flows that were at work when the hub stopped go on: run nodes run again, ship nodes pick up (push, PR, CI, merge). */
  resume(): void {
    // Pages left open that nothing waits on (an older hub never closed them): put right before anyone opens them.
    for (const id of this.h.reviews.tasksWithOpen()) {
      const task = this.get(id);
      if (task) this.tidyReviews(task);
    }
    const rows = this.h.store.db.prepare("select id from tasks where flow is not null and status in ('running', 'waiting_approval', 'waiting_input', 'queued') and (kind is null or kind != 'stage')").all() as Array<{ id: string }>;
    for (const r of rows) {
      void this.locked(r.id, () => {
        const task = this.get(r.id);
        const f = task?.flow;
        if (!task || !f || f.stopped) return;
        // The stop cut the task's own review turn off: no end of it will come.
        if (f.writing) {
          delete f.writing;
          this.save(task, f);
        }
        if (f.at >= f.stages.length) {
          // The end review was being made when the hub stopped: the facts page (or done, when none was due).
          if (f.endReview && !f.endReview.reviewId && task.status !== "done") void Promise.resolve().then(() => this.locked(task.id, () => (f.endReview?.asking ? this.endReviewTurnEnded(this.get(task.id)!) : this.startEndReview(task.id))));
          return;
        }
        // It was weighing the stage's passed nodes: it weighs again, then the stage starts.
        if (f.weighing) {
          const code = f.stages[f.at].nodes.find((n) => n.kind === "code" && f.jobs[n.id]?.status === "pending" && f.jobs[n.id].attempts > 0);
          void this.weigh(task.id, f.weighing, code && f.lastRework ? { codeText: f.lastRework.text } : {});
          return;
        }
        // Its worktree was being made: it is made (again), then the stage's nodes start.
        if (f.preparing) {
          void this.prepare(task.id, f.stages[f.at].nodes.filter((n) => ["running", "waiting"].includes(f.jobs[n.id]?.status ?? "")), {});
          return;
        }
        // Its code was on its way to another computer: it goes again, then the stage's nodes start.
        if (f.moving) {
          void this.move(task.id, f.stages[f.at].nodes.filter((n) => n.kind !== "gate" && f.jobs[n.id]?.status === "running"), {});
          return;
        }
        // The checks before delivery were running when the hub stopped: they run again.
        if (f.proving) void this.recheck(task.id);
        // What ran ahead of a gate when the hub stopped: scripts run again, children get their end below.
        for (const s of f.stages.slice(f.at + 1))
          for (const n of s.nodes) {
            const j = f.jobs[n.id];
            if (!j?.ahead || j.status !== "running") continue;
            if (n.kind === "run") void this.runNode(task.id, n, j.attempts);
            else if (j.taskId) {
              const child = this.get(j.taskId);
              if (!child || child.status === "cancelled") void Promise.resolve().then(() => this.stageTaskCancelled(j.taskId!));
              else if (child.status === "done" || child.status === "failed") void Promise.resolve().then(() => this.stageTaskEnded(child.id, { text: child.result ?? "", ...(child.status === "failed" ? { error: child.error ?? "failed" } : {}) }));
            }
          }
        // A gate whose worker's review turn the stop cut off: the hub's facts page.
        if (f.reviewAsk) void Promise.resolve().then(() => this.locked(task.id, () => this.reviewTurnEnded(this.get(task.id)!)));
        for (const n of f.stages[f.at].nodes) {
          const j = f.jobs[n.id];
          if (!j) continue;
          // It waited to run again after its computer failed it: it does, when its time comes.
          if (j.status === "running" && j.retryAt) this.envRetry(task.id, n.id, j.attempts, Math.max(0, Date.parse(j.retryAt) - Date.now()));
          else if (n.kind === "run" && j.status === "running") void this.runNode(task.id, n, j.attempts);
          else if (n.kind === "ship" && (j.status === "running" || (j.status === "waiting" && j.approvalId))) void this.shipNode(task.id, n, j.attempts);
          else if ((n.kind === "review" || n.kind === "agent") && j.status === "running" && j.taskId) {
            const child = this.get(j.taskId);
            // A child that ended while the hub was going down: its node gets its end now.
            if (!child || child.status === "cancelled") void Promise.resolve().then(() => this.stageTaskCancelled(j.taskId!));
            else if (child.status === "done" || child.status === "failed") void Promise.resolve().then(() => this.stageTaskEnded(child.id, { text: child.result ?? "", ...(child.status === "failed" ? { error: child.error ?? "failed" } : {}) }));
          }
        }
      });
    }
  }
}

function checksText(checks: Check[]): string {
  return checks.map((c) => `${c.bucket === "pass" ? "✓" : c.bucket === "fail" ? "✗" : "•"} ${c.name}${c.link ? ` ${c.link}` : ""}`).join("\n");
}
