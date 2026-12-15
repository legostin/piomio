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

import type { Approval, FlowCriterion, FlowDecision, FlowProof, JobRun, JobStatus, Project, ProjectRepo, Review, ReviewInput, ShipOptions, ShipStep, ShipStepId, Task, ThinkingChoice, Workflow, WorkflowNode, WorkflowRun, WorkflowStage } from "@piomio/shared";
import { aheadOf, allRemote, carryPrev, currentReviewOf, findNode, MAX_OPEN_DECISIONS, nowIso, ONCE_WORKFLOW_ID, openDecisions, QUICK_WORKFLOW, reviewIsCurrent, reworkStage, sameAnswer, sendBackText, shipDefaults, unproven, stageNeedsWorktree, startRun, validateWorkflow, workflowFor } from "@piomio/shared";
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
}

export interface FlowOptions {
  pollMs?: number;
  ciTimeoutMs?: number;
  noChecksMs?: number;
  machinePollMs?: number;
  machineWaitMs?: number;
  reviewWaitMs?: number;
}

interface Outcome {
  status: Extract<JobStatus, "passed" | "failed" | "waiting" | "skipped">;
  summary?: string;
  log?: string;
  links?: { label: string; url: string }[];
  steps?: ShipStep[];
  verdict?: JobRun["verdict"];
}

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
      if (f.moving || f.preparing) return { turn: false };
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
      f.jobs[code.id] = { ...job, status: failed ? "failed" : "passed", endedAt: nowIso(), summary, log, ...(cost ? { cost } : {}) };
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
  stageTaskEnded(childId: string, r: { text: string; answer?: string; error?: string }): Promise<void> {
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
      if (r.error) out = { status: "failed", summary: firstLine(r.error), log: head([r.error, said].filter(Boolean).join("\n\n"), FAILURE_LOG) };
      else if (job.verdict === "pass") out = { status: "passed", summary: job.summary || firstLine(said) || t("workflow.approved"), log: head([job.log, said].filter(Boolean).join("\n\n"), FAILURE_LOG) };
      else if (job.verdict) out = { status: "failed", summary: job.summary || firstLine(said), log: head([job.log, said].filter(Boolean).join("\n\n"), FAILURE_LOG), verdict: job.verdict };
      else if (node.kind === "review") out = { status: "failed", summary: t("workflow.noVerdict"), log: head(said, FAILURE_LOG) };
      else out = { status: "passed", summary: firstLine(said) || t("workflow.done"), log: head(said, FAILURE_LOG) };
      if (out.status === "passed") {
        const back = await this.handBack(task, node);
        if (back) out = { status: "failed", ...back };
      }
      const cost = addCost(job.cost, this.h.spent?.(child.conversationId));
      if (cost) f.jobs[id] = { ...f.jobs[id], cost };
      this.apply(task, f, id, out);
    });
  }

  /** A child task was cancelled (from its own page): its node is red. */
  stageTaskCancelled(childId: string): void {
    void this.stageTaskEnded(childId, { text: "", error: t("workflow.cancelledNode") });
  }

  /**
   * workflow_verdict from an agent node: pass, fail (red; onFail applies) or changes (back to the coder with the
   * notes). Kept on its job; its turn's end decides.
   */
  verdict(taskId: string, verdict: "pass" | "fail" | "changes", notes: string, gist = ""): Promise<{ ok: boolean; text: string }> {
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
      const said = notes.trim();
      const summary = verdictSummary(verdict, said, gist);
      f.jobs[id] = { ...f.jobs[id], verdict, summary, ...(said ? { log: head(said, FAILURE_LOG) } : {}) };
      this.save(parent, f);
      const next = verdict === "pass" ? "The stage passes with it." : verdict === "changes" ? "The work goes back to the coder with your notes." : "The stage is red with it.";
      return { ok: true, text: `Verdict noted (${verdict}). ${next} End your turn now with a short summary.` };
    });
  }

  // ----- stages -----

  /** The current stage's nodes start (each one not passed yet). `ownTurn`: the runner runs the code node's turn itself. */
  private startStage(task: Task, o: { ownTurn?: boolean; codeText?: string } = {}): Task {
    const f = task.flow!;
    // An earlier stage's move (or worktree) that never ended (the work went back meanwhile) is not this stage's.
    delete f.moving;
    delete f.preparing;
    const stage = f.stages[f.at];
    const start: WorkflowNode[] = [];
    let kept = false;
    for (const n of stage.nodes) {
      const was = f.jobs[n.id] ?? { status: "pending", attempts: 0 };
      // Run ahead of a gate: what it found counts now, and one still at work goes on.
      if (was.ahead) {
        delete f.jobs[n.id].ahead;
        kept = true;
        if (was.status !== "pending") continue;
      }
      if (was.status === "passed" || was.status === "skipped") continue;
      f.jobs[n.id] = { status: n.kind === "gate" ? "waiting" : "running", attempts: was.attempts + 1, startedAt: nowIso(), ...(was.cost ? { cost: was.cost } : {}), ...(was.staleTurns ? { staleTurns: was.staleTurns } : {}), ...(was.prev ? { prev: was.prev } : {}) };
      start.push(n);
    }
    // Everything here ran ahead already: the stage is through (or red, or still at work) without starting anything.
    if (!start.length && kept) {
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
    await this.locked(taskId, () => {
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
    await this.locked(taskId, () => {
      const still = live();
      if (!still.length) return;
      const now = this.get(taskId)!;
      const f = now.flow!;
      delete f.moving;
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
  private againLines(n: WorkflowNode, prev: JobRun["prev"]): string[] {
    if (!prev) return [];
    const said = [prev.summary, prev.log && prev.log.trim() !== prev.summary ? prev.log.trim() : undefined].filter(Boolean).join("\n");
    if (n.kind === "agent") return [`Your result on the previous pass (round ${prev.round}):\n${said || "—"}`, "Build on it: keep what still holds and change what this rework needs, rather than starting over."];
    if (n.kind !== "review") return [];
    return [
      `Your own verdict on the previous pass (round ${prev.round}): ${prev.verdict ?? "none"}${said ? `\n${said}` : ""}`,
      prev.verdict === "pass"
        ? "You passed it then and it changed since: look at what changed. Ask for changes only for a real problem the rework brought, not for taste you did not raise before."
        : "This is a re-review, not a fresh one. First check each of your earlier notes against the change as it is now and say which are fixed and which are not. Ask for more only for real problems: what the rework broke or brought, or what still keeps the change from its goal. Do not grade it again from scratch or add polish you did not ask for before. Pass when your earlier notes are fixed and nothing blocking is left.",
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
    const again = [...(f.lastRework && !back ? [`Why the work went back (rework round ${f.lastRework.round}):\n${f.lastRework.text}`] : []), ...this.againLines(n, back ? undefined : f.jobs[n.id]?.prev)];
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
  private progress(taskId: string, nodeId: string, attempt: number, patch: Partial<JobRun>, flowPatch: Partial<WorkflowRun> = {}): Promise<boolean> {
    return this.locked(taskId, () => {
      const task = this.get(taskId);
      const f = task?.flow;
      const j = f?.jobs[nodeId];
      if (!task || !f || !j || task.status === "cancelled" || j.attempts !== attempt || (j.status !== "running" && j.status !== "waiting")) return false;
      f.jobs[nodeId] = { ...j, ...patch };
      Object.assign(f, flowPatch);
      const waiting = Object.values(f.jobs).some((x) => x.status === "waiting" && x.approvalId);
      this.save(task, f, waiting ? { status: "waiting_approval" } : task.status === "waiting_approval" && !f.stopped ? { status: "running" } : {});
      return true;
    });
  }

  private apply(task: Task, f: WorkflowRun, nodeId: string, out: Outcome): void {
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
      if (red.length && target !== undefined && f.round < f.maxRounds && !f.merged?.length) {
        const text = [
          "Before delivery the hub ran the checks of what done means again, on the work as it stands. These failed:",
          ...red.flatMap((c) => [`- ${c.id} “${c.text}”: \`${c.proof!.command}\` exited ${c.proof!.code ?? "with an error"}`, ...(c.proof!.output ? [tailOf(c.proof!.output, 1500)] : [])]),
          "Fix it, commit with project_commit, show each again with project_task_proof, and end your turn.",
        ].join("\n");
        return this.rework(task, target, text, t("workflow.criteria.reworkNote", { n: red.length, round: f.round + 1, max: f.maxRounds }));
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
    this.startStage(this.save(task, f));
  }

  /** The stage's red nodes (one or more, in the stage's order): back to the earliest stage any of them goes back to, or stop. */
  private failed(task: Task, red: ReadonlyArray<readonly [WorkflowNode, JobRun]>): void {
    const f = task.flow!;
    const stage = f.stages[f.at];
    // "changes": back to the coder whatever onFail says about red; "fail" and the rest go by onFail.
    const targets = red.map(([node, job]) => (job.verdict === "changes" ? reworkStage(f.stages, f.at, { ...node, onFail: node.onFail === "stop" ? undefined : node.onFail }) : reworkStage(f.stages, f.at, node)));
    const label = (node: WorkflowNode) => `${stageLabel(stage)}${stage.nodes.length > 1 ? ` / ${nodeLabel(node)}` : ""}`;
    const what = stage.nodes.length > 1 ? `${stageLabel(stage)} / ${red.map(([n]) => nodeLabel(n)).join(", ")}` : stageLabel(stage);
    const summary = red.map(([, j]) => j.summary ?? "").filter(Boolean).join("; ");
    // Some of a project's repositories are merged already: no way back to the coder, the person says what next.
    const partly = red.some(([n]) => n.kind === "ship") && !!f.merged?.length;
    const nowhere = targets.some((x) => x === undefined);
    if (nowhere || f.round >= f.maxRounds || partly) {
      const question = f.round >= f.maxRounds && !nowhere && !partly ? t("workflow.roundsUsed", { stage: what, summary, n: f.maxRounds }) : t("workflow.stopped", { stage: what, summary });
      f.stopped = question;
      const now = this.save(task, f, { status: "waiting_input", question });
      this.h.audit.append("core", "workflow.stop", task.id, { stage: stage.id, node: red[0][0].id, nodes: red.map(([n]) => n.id) });
      void this.h.notifyStopped(now, question);
      return;
    }
    const text = [
      ...red.flatMap(([node, job]) => {
        const log = job.log?.trim() ?? "";
        return [
          `${label(node)} failed: ${job.summary ?? "no reason given"}`,
          // A review's notes are its summary already: the log only when it says more.
          ...(log && !(job.summary ?? "").includes(log) ? [tailOf(log, FAILURE_LOG)] : []),
        ];
      }),
      red.length > 1 ? `Fix all ${red.length} of these, commit with project_commit, and end your turn.` : "Fix it, commit with project_commit, and end your turn.",
    ].join("\n");
    this.rework(task, Math.min(...(targets as number[])), text, t("workflow.reworkNote", { stage: what, round: f.round + 1, max: f.maxRounds, summary }));
  }

  /** Back to `target`: a round more, that stage and those after it from scratch, the coder told why. */
  private rework(task: Task, target: number, text: string, note: string, o: { free?: boolean } = {}): void {
    const f = task.flow!;
    // The task's own review turn, if it still runs, is marked `writing`: its end is not the new attempt's.
    delete f.reviewAsk;
    delete f.endReview;
    for (let i = target; i < f.stages.length; i++) {
      for (const n of f.stages[i].nodes) {
        const j = f.jobs[n.id];
        if (j?.taskId && j.status === "running") this.cancelChild(j.taskId);
        // A coder's turn still running ends after this: its end is not the new attempt's.
        const stale = (j?.staleTurns ?? 0) + (n.kind === "code" && j?.status === "running" && i === f.at && !f.moving ? 1 : 0);
        // What a review or agent node said this pass stays with it: its next child checks against it (a node that did
        // not get to run keeps what it said before).
        const said = (n.kind === "review" || n.kind === "agent") && (j?.status === "passed" || j?.status === "failed") && (j.summary || j.log);
        const prev = said ? { round: f.round, ...(j!.verdict ? { verdict: j!.verdict } : {}), ...(j!.summary ? { summary: j!.summary } : {}), ...(j!.log ? { log: j!.log } : {}) } : j?.prev;
        // What the node spent stays with it across rounds.
        f.jobs[n.id] = { status: "pending", attempts: j?.attempts ?? 0, ...(j?.cost ? { cost: j.cost } : {}), ...(stale ? { staleTurns: stale } : {}), ...(prev ? { prev } : {}) };
      }
    }
    // The person's other answer to a decision is no failure: it takes no round.
    if (!o.free) f.round++;
    f.lastRework = { round: f.round, text: head(text, REWORK_TEXT) };
    f.at = target;
    delete f.stopped;
    delete f.held;
    // The work changes: the checks run again before delivery, and the coder may be reminded of them again.
    delete f.proved;
    delete f.proving;
    delete f.proofAsked;
    this.h.audit.append("core", "workflow.rework", task.id, { stage: f.stages[target].id, round: f.round });
    // The person sees the way back in the task's chat; the coder gets `text` as its next turn.
    this.h.store.addMessage({ conversationId: task.conversationId, role: "system", parts: [{ type: "note", text: note }], status: "complete", taskId: task.id });
    const hasCode = f.stages[target].nodes.some((n) => n.kind === "code");
    if (!hasCode) this.h.store.addMessage({ conversationId: task.conversationId, role: "system", parts: [{ type: "text", text }], status: "complete", taskId: task.id });
    const now = this.save(task, f, { question: undefined });
    const code = f.stages[target].nodes.find((n) => n.kind === "code");
    this.startStage(now, code ? { codeText: [text, ...(code.prompt?.trim() ? ["", `This stage's job: ${code.prompt.trim()}`] : [])].join("\n") } : {});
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
    const ship = f.stages.flatMap((s) => s.nodes).find((n) => n.kind === "ship");
    const shipped = ship && f.jobs[ship.id]?.status === "passed" ? f.jobs[ship.id].summary : undefined;
    const result = [task.result?.trim(), shipped].filter(Boolean).join("\n\n");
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
        ? { status: "failed", summary: bad.timedOut ? t("workflow.run.timedOut", { command: bad.command }) : t("workflow.run.failed", { command: bad.command, code: bad.code }), log: tailOf(log, 20_000) }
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
      await set("commit", { status: "passed", summary: "nothing" in c ? t("workflow.ship.nothing") : t("workflow.ship.committed", { sha: c.commit.slice(0, 8) }) });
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
        const ci = await this.waitCi(taskId, n.id, attempt, v.task, v.p, pr.number);
        if (!ci) return; // stopped meanwhile
        headSha = ci.head;
        if (ci.failed) {
          await set("ci", { status: "failed", summary: ci.summary });
          return this.done(taskId, n.id, attempt, { status: "failed", summary: ci.summary, log: ci.log, steps: [...steps], links: [{ label: reviewLabel(pr), url: pr.url }] });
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
      await set("commit", { status: "passed", summary: "nothing" in c ? t("workflow.ship.nothing") : (c.repos ?? []).map((x) => inRepo(x.path, t("workflow.ship.committed", { sha: x.commit.slice(0, 8) }))).join(" · ") });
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
        for (const x of withPr) {
          const pr = prs[x.r.path];
          const ci = await this.waitCi(taskId, n.id, attempt, x.task, x.p, pr.number);
          if (!ci) return; // stopped meanwhile
          if (ci.head) heads[x.r.path] = ci.head;
          if (ci.failed) {
            const summary = t("workflow.ship.repoCi", { repo: x.r.path, summary: ci.summary });
            await set("ci", { status: "failed", summary, url: checksUrl(pr) });
            return finish({ status: "failed", summary, log: ci.log });
          }
          passed.push(inRepo(x.r.path, ci.summary));
          await set("ci", { status: "running", summary: passed.join(" · ") });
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
        for (const x of targets) {
          const pr = viaPr(x.r) ? prs[x.r.path] : undefined;
          const here = local.get(x.r.path)!;
          try {
            await projects.merge(pr ? x.task : here.task, pr ? x.p : here.p, { method: o.method ?? "squash", ...(pr ? { pr: pr.number } : {}), ...(pr && heads[x.r.path] ? { head: heads[x.r.path] } : {}), message: task.title });
          } catch (e) {
            // Nothing merged yet: a failure like any other. Some merged: say what is where and stop.
            if (!merged.length) throw e;
            const left = targets.filter((y) => !merged.includes(y.r.path)).map((y) => y.r.path);
            const partial = t("workflow.ship.partial", { merged: merged.join(", "), left: left.join(", "), why: this.why(e, p, { machine: m, branch: task.branch }) });
            await set("merge", { status: "failed", summary: partial });
            return finish({ status: "failed", summary: partial, log: (e as Error).message });
          }
          merged.push(x.r.path);
          lines.push(inRepo(x.r.path, pr ? t("workflow.ship.merged", { pr: reviewLabel(pr) }) : t("workflow.ship.mergedLocal", { base: x.r.baseBranch })));
          await set("merge", { status: "running", summary: lines.join(" · ") }, { merged: [...merged] });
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

  /** Polls the PR's checks for the commit just pushed: undefined when the node stopped meanwhile. */
  private async waitCi(taskId: string, nodeId: string, attempt: number, task: Task, p: Project, pr: number): Promise<{ failed: boolean; summary: string; log?: string; head?: string } | undefined> {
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
          return { failed: true, summary: t("workflow.ship.ciFailed", { names: bad.map((x) => x.name).join(", ") }), log: [checksText(c.checks), log].filter(Boolean).join("\n\n"), head: view?.headRefOid };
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
        f.jobs[n.id] = { status: "running", attempts: was.attempts + 1, startedAt: nowIso(), ahead: true, ...(was.cost ? { cost: was.cost } : {}), ...(was.prev ? { prev: was.prev } : {}) };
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
        this.rework(task, target, text, t("workflow.decisions.reworkNote", { answer: firstLine(changed.answer ?? "", 200) }), { free: true });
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
    const items = hub ? await factsItems(hub, task).catch(() => []) : [];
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
    // Part of a project of many is merged: words cannot send the work back (act refuses a rework then).
    if (f.merged?.length) return false;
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
    await this.act(taskId, "rework", { note: words, quiet: true }).catch(fail);
    return "handled";
  }

  /** rework, retry, skip, approve (a gate, or a ship node's card), finish. Throws a LocalizedError when it cannot. */
  act(taskId: string, action: FlowAction, o: { node?: string; note?: string; quiet?: boolean; by?: string; cards?: false; fromPage?: boolean; review?: string } = {}): Promise<Task> {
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
        if (f.merged?.length && !finished) throw new LocalizedError("workflow.partlyMerged", { merged: f.merged.join(", ") }, 409);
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
        this.rework(task, target, text, note ? t("workflow.reworkByYouNote", { note: note.slice(0, 300) }) : t("workflow.reworkByYou"));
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
          this.accepted(task, f, at, o.by ?? "user");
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
        delete f.stopped;
        f.jobs[n.id] = { ...j, status: "skipped", endedAt: nowIso(), summary: t("workflow.skipped") };
        const now = this.save(task, f, { status: "running", question: undefined });
        this.advance(now);
        return this.get(taskId)!;
      }
      // retry
      const again = stage.nodes.filter((n) => (o.node ? n.id === o.node : true) && f.jobs[n.id]?.status === "failed");
      if (!again.length) throw new LocalizedError("workflow.nothingToRetry", undefined, 409);
      delete f.stopped;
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
          if (n.kind === "run" && j.status === "running") void this.runNode(task.id, n, j.attempts);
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
