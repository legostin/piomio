// A project task's budget, kept by the hub and not by a prompt: what the task spent (the spend rows of its own
// conversation and of its workflow's stage tasks, in API-price dollars) against its cap (its own, else the project's
// meta.budget.taskUsd). At the cap the task stops at its next safe point: the turn that runs may end, but its end is
// kept from the workflow engine, and no turn starts, so no node and no stage task starts either. The task then waits
// for the person (`flow.budget.paused`, status waiting_input with the question): "continue" adds to the cap and
// everything kept goes on in order; "stop" leaves it there, to be finished or cancelled as any task.
// All of it lives in the task's flow, so a hub restart finds the pause as it was. The engine (workflow.ts) knows
// nothing of this: the runner asks here before a turn starts (holdTurn) and before a turn's end reaches the engine
// (holdEnd).

import type { BudgetKept, Project, Task, TaskBudget, WorkflowRun } from "@piomio/shared";
import type { Store } from "../store.ts";
import type { AuditLog } from "../audit.ts";
import { LocalizedError, t } from "../i18n.ts";

/** The share of the cap at which the task's chat gets a line. */
export const BUDGET_WARN = 0.8;
/** What a kept turn's prompt keeps in the flow (the whole of it stays in memory until the hub stops). */
const KEPT_PROMPT = 20_000;

const ENDED = new Set(["done", "failed", "cancelled"]);

export interface BudgetHost {
  store: Store;
  /** The hub's events (task.updated). */
  bus: Pick<Store["bus"], "on">;
  audit: AuditLog;
  project(id: string): Project | undefined;
  /** The workflow engine's own queue for the task: a change of its flow here never falls between two of the engine's. */
  lock<T>(taskId: string, fn: () => T): Promise<T>;
  /** The engine hears of a turn's end that was kept from it. */
  codeEnded(taskId: string, r: { text: string; answer?: string }): Promise<void>;
  stageEnded(childId: string, r: { text: string; answer?: string; error?: string }): Promise<void>;
  /** A turn that was kept from starting runs now, after whatever runs in its conversation (`opts`: as it was given). */
  startTurn(task: Task, prompt: string, opts?: unknown): void;
  /** The task goes on, and nothing kept was its own: a turn of its own that a hub restart cut off while it waited runs again. */
  requeue(taskId: string): void;
  /** The person hears that the task waits for them. */
  notify(task: Task, question: string): void;
}

export const usd = (n: number): string => `$${Number.isInteger(n) ? n : n.toFixed(2)}`;
const round = (n: number): number => Math.round(n * 1e6) / 1e6;

/** A cap as given (a tool's budgetUsd, meta.budget.taskUsd): a positive number of dollars, else none. */
export function cleanUsd(v: unknown): number | undefined {
  const n = typeof v === "string" && v.trim() ? Number(v) : v;
  return typeof n === "number" && Number.isFinite(n) && n > 0 ? Math.min(round(n), 1_000_000) : undefined;
}

const words = (s: string): string[] => s.normalize("NFKC").toLowerCase().replace(/ё/g, "е").replace(/[^\p{L}\p{N}]+/gu, " ").trim().split(" ").filter(Boolean);
const NO = new Set(["no", "nope", "stop", "enough", "dont", "нет", "не", "стоп", "хватит", "достаточно", "остановись", "останови"]);
const YES = new Set(["yes", "yep", "yeah", "ok", "okay", "sure", "continue", "go", "more", "да", "ага", "ок", "хорошо", "давай", "продолжай", "продолжить", "дальше", "еще"]);

/** The person's few words to a task waiting on its budget: a plain no, a plain yes, or something else to do. */
export function budgetAnswer(said: string): "stop" | "continue" | "more" {
  const w = words(said.replace(/'/g, ""));
  if (!w.length || w.length > 4) return "more";
  return NO.has(w[0]) ? "stop" : YES.has(w[0]) ? "continue" : "more";
}

export class TaskBudgets {
  private readonly h: BudgetHost;
  /** Turns kept from starting, as they were given (the flow keeps their prompts across a restart, not their options). */
  private readonly given = new Map<string, { prompt: string; opts: unknown }>();

  constructor(h: BudgetHost) {
    this.h = h;
    // A task that ended while it waited (finished by the person, cancelled) waits on nothing.
    h.bus.on("task.updated", (task: Task) => {
      if (task.flow?.budget?.paused && ENDED.has(task.status)) void this.forget(task.id);
    });
  }

  /** The task whose budget a task's turns count against: itself, or the project task a stage task works for. */
  private owner(task: Pick<Task, "id" | "kind" | "parentTaskId">): Task | undefined {
    const own = this.h.store.getTask(task.kind === "stage" && task.parentTaskId ? task.parentTaskId : task.id);
    return own?.flow && own.projectId && own.kind !== "stage" ? own : undefined;
  }

  /** The cap the task started with: its own, else its project's. */
  private base(task: Task): number | undefined {
    return cleanUsd(task.flow?.budget?.usd) ?? cleanUsd(task.projectId ? this.h.project(task.projectId)?.meta?.budget?.taskUsd : undefined);
  }

  /** What the task may spend now: its cap and what the person added. Undefined: no budget. */
  cap(task: Task): number | undefined {
    const base = this.base(task);
    return base === undefined ? undefined : round(base + (task.flow?.budget?.extended ?? 0));
  }

  /** What the task spent so far: its own conversation and its stage tasks' (spend.ts). */
  spent(task: Pick<Task, "id">): number {
    const r = this.h.store.db
      .prepare("select coalesce(sum(usd), 0) as usd from spend where conversation_id in (select conversation_id from tasks where id = ? or (parent_task_id = ? and kind = 'stage'))")
      .get(task.id, task.id) as { usd: number };
    return round(r.usd);
  }

  /** The task's budget in numbers, for a tool or a page. Undefined: it has none. */
  state(task: Task): { cap: number; spent: number; paused: boolean; declined: boolean } | undefined {
    const own = this.owner(task);
    const cap = own && this.cap(own);
    if (!own || cap === undefined) return undefined;
    return { cap, spent: this.spent(own), paused: !!own.flow?.budget?.paused, declined: !!own.flow?.budget?.declined };
  }

  /** What "continue" adds to the task's budget when no other amount is named. */
  step(task: Task): number | undefined {
    const own = this.owner(task);
    return own ? (own.flow?.budget?.step ?? this.base(own)) : undefined;
  }

  /** Waiting on its budget now. */
  paused(task: Pick<Task, "id" | "kind" | "parentTaskId">): boolean {
    return !!this.owner(task)?.flow?.budget?.paused;
  }

  private change(taskId: string, fn: (task: Task, flow: WorkflowRun, b: TaskBudget) => Parameters<Store["updateTask"]>[1] | undefined): Promise<Task | undefined> {
    return this.h.lock(taskId, () => {
      const task = this.h.store.getTask(taskId);
      if (!task?.flow) return undefined;
      const b: TaskBudget = { ...(task.flow.budget ?? {}) };
      const patch = fn(task, task.flow, b);
      if (!patch) return undefined;
      const flow: WorkflowRun = { ...task.flow, budget: b };
      if (!Object.keys(b).length) delete flow.budget;
      return this.h.store.updateTask(taskId, { ...patch, flow });
    });
  }

  /** A turn's spend was just recorded: at 80% of the cap the task's chat gets a line, once for each cap. */
  recorded(task: Pick<Task, "id" | "kind" | "parentTaskId" | "projectId">): void {
    if (!task.projectId) return;
    const own = this.owner(task);
    const cap = own && this.cap(own);
    if (!own || cap === undefined || own.flow?.budget?.paused || own.flow?.budget?.warned === cap) return;
    const spent = this.spent(own);
    if (spent < round(cap * BUDGET_WARN)) return;
    void this.change(own.id, (now, _flow, b) => {
      if (b.warned === cap || ENDED.has(now.status)) return undefined;
      b.warned = cap;
      // At the cap already: the question that follows says it.
      if (spent < cap) this.h.store.addMessage({ conversationId: now.conversationId, role: "system", parts: [{ type: "note", text: t("budget.near", { spent: usd(spent), cap: usd(cap), percent: Math.round(BUDGET_WARN * 100) }) }], status: "complete", taskId: now.id });
      return {};
    });
  }

  /**
   * The task stops and waits for the person, with `kept` to go on with. Again while it waits: `kept` joins the rest
   * and the wait stands (the engine, or an answer to a question of the task's own, may have changed its status).
   */
  private async pause(ownId: string, kept: BudgetKept): Promise<boolean> {
    let first = false;
    const now = await this.change(ownId, (task, _flow, b) => {
      // Cancelled while its turn ended: nothing waits.
      if (task.status === "cancelled") return undefined;
      if (!b.paused) {
        const cap = this.cap(task);
        if (cap === undefined) return undefined;
        first = true;
        b.paused = true;
        b.spent = this.spent(task);
        b.cap = cap;
        b.step = this.base(task)!;
        delete b.declined;
      }
      const same = (k: BudgetKept) => ("turn" in k && "turn" in kept ? k.turn === kept.turn && k.prompt === kept.prompt : "end" in k && "end" in kept && k.task === kept.task && k.text === kept.text);
      if (!b.kept?.some(same)) b.kept = [...(b.kept ?? []), kept];
      // A question the task itself asked (task_ask) stays its question; the budget's takes its place once it is answered.
      const own = !!task.question && task.question !== b.asked;
      if (!own) b.asked = b.declined ? this.stoppedWords(b) : t("budget.reached", { spent: usd(b.spent ?? 0), cap: usd(b.cap ?? 0), more: usd(b.step ?? 0) });
      return { status: "waiting_input", ...(own ? {} : { question: b.asked }) };
    });
    if (first && now) {
      this.h.audit.append("core", "budget.pause", now.id, { spent: now.flow?.budget?.spent, cap: now.flow?.budget?.cap });
      this.h.notify(now, now.flow?.budget?.asked ?? "");
    }
    return !!now;
  }

  private stoppedWords(b: TaskBudget): string {
    return t("budget.stopped", { spent: usd(b.spent ?? 0), cap: usd(b.cap ?? 0), more: usd(b.step ?? 0) });
  }

  /**
   * Before a turn of a project task (or of one of its stage tasks) starts: true when it must not, because the task is
   * over its budget or waits on it already; the turn is kept and runs with "continue".
   */
  async holdTurn(task: Task, prompt: string, o: { opts?: unknown } = {}): Promise<boolean> {
    if (!task.projectId) return false;
    const own = this.owner(task);
    if (!own) return false;
    const cap = this.cap(own);
    if (!own.flow?.budget?.paused && (cap === undefined || this.spent(own) < cap)) return false;
    const kept: BudgetKept = { turn: task.id, prompt: prompt.length > KEPT_PROMPT ? `${prompt.slice(0, KEPT_PROMPT)}…` : prompt };
    if (!(await this.pause(own.id, kept))) return false;
    this.given.set(`${task.id}\n${kept.prompt}`, { prompt, opts: o.opts });
    // A stage task that waits is not in line: a hub start puts back in line only what ran.
    if (task.kind === "stage") this.h.store.updateTask(task.id, { status: "waiting_input" });
    return true;
  }

  /**
   * A turn of a project task (or of one of its stage tasks) ended and its end is about to reach the workflow engine:
   * true when the task is over its budget, and the end is kept instead (the engine starts nothing from it). An end
   * that finishes the task is never kept: nothing would start from it.
   */
  async holdEnd(task: Task, r: { text: string; answer?: string; error?: string }): Promise<boolean> {
    if (!task.projectId) return false;
    const own = this.owner(task);
    if (!own) return false;
    const b = own.flow?.budget;
    // The task asked its starter something (task_ask): its turn is no end, and the runner leaves it waiting.
    if (task.kind !== "stage" && task.question && task.question !== b?.asked) return false;
    if (!b?.paused) {
      const cap = this.cap(own);
      if (cap === undefined || this.spent(own) < cap || this.lastEnd(own, task, r)) return false;
    }
    const stage = task.kind === "stage";
    const kept: BudgetKept = { end: stage ? "stage" : "code", task: task.id, text: r.text, ...(r.answer ? { answer: r.answer } : {}), ...(r.error ? { error: r.error } : {}) };
    if (!(await this.pause(own.id, kept))) return false;
    // A stage task whose end waits is not ended yet: a hub start gives the engine the ends of those that are.
    if (stage) this.h.store.updateTask(task.id, { status: "waiting_input", result: r.answer || r.text || task.result });
    else if (r.text) this.h.store.updateTask(task.id, { result: r.answer || r.text });
    return true;
  }

  /** The end of `task`'s turn leaves the workflow nothing to start: it is past its last stage, or this ends that stage green. */
  private lastEnd(own: Task, task: Task, r: { error?: string }): boolean {
    const f = own.flow!;
    if (f.at >= f.stages.length) return true;
    const stage = f.stages[f.at];
    const mine = stage.nodes.find((n) => (task.kind === "stage" ? f.jobs[n.id]?.taskId === task.id : n.kind === "code"));
    // A word in between (the task's own turn while its code node does not run): the flow stands where it was.
    if (task.kind !== "stage" && (!mine || f.jobs[mine.id]?.status !== "running" || f.moving || f.preparing)) return true;
    if (!mine || f.at !== f.stages.length - 1 || r.error) return false;
    const j = f.jobs[mine.id];
    if (j.staleTurns || j.verdict === "fail" || j.verdict === "changes" || (mine.kind === "review" && j.verdict !== "pass")) return false;
    return stage.nodes.every((n) => n === mine || ["passed", "skipped"].includes(f.jobs[n.id]?.status ?? "") || (f.jobs[n.id]?.status === "failed" && !!n.allowFailure));
  }

  /**
   * "Continue": the cap grows by `more` dollars (default: the cap the task started with) counted from what is spent,
   * and what was kept goes on in order: the ends first (the engine goes on from them), then the turns.
   */
  async extend(taskId: string, more?: number, by = "user"): Promise<Task> {
    let kept: BudgetKept[] = [];
    let was = false;
    let added = 0;
    const now = await this.change(taskId, (task, _flow, b) => {
      const cap = this.cap(task);
      // Its budget was taken away while it waited: it goes on with none.
      if (task.kind === "stage" || (cap === undefined && !b.paused)) return undefined;
      if (cap !== undefined) {
        // "N more" from what is spent: a turn that ran far past the cap does not stop the task again at once.
        added = round((cleanUsd(more) ?? b.step ?? this.base(task)!) + Math.max(0, this.spent(task) - cap));
        b.extended = round((b.extended ?? 0) + added);
      }
      was = !!b.paused;
      kept = b.kept ?? [];
      // A question of the task's own (a gate, task_ask) stays, and so does its wait.
      const mine = !task.question || task.question === b.asked;
      for (const k of ["paused", "spent", "cap", "step", "asked", "declined", "kept"] as const) delete b[k];
      return was && mine ? { status: "running", question: undefined } : {};
    });
    if (!now) throw this.h.store.getTask(taskId) ? new LocalizedError("budget.none", undefined, 409) : new LocalizedError("task.notFound", undefined, 404);
    this.h.audit.append(by, "budget.extend", taskId, { added, cap: this.cap(now) });
    if (added) this.h.store.addMessage({ conversationId: now.conversationId, role: "system", parts: [{ type: "note", text: t("budget.extended", { more: usd(added), cap: usd(this.cap(now) ?? 0) }) }], status: "complete", taskId });
    if (!was) return now;
    for (const k of kept) {
      if (!("end" in k)) continue;
      if (k.end === "code") await this.h.codeEnded(k.task, { text: k.text, ...(k.answer ? { answer: k.answer } : {}) });
      else {
        const child = this.h.store.getTask(k.task);
        if (child?.status === "waiting_input") this.h.store.updateTask(child.id, { status: k.error ? "failed" : "done" });
        await this.h.stageEnded(k.task, { text: k.text, ...(k.answer ? { answer: k.answer } : {}), ...(k.error ? { error: k.error } : {}) });
      }
    }
    for (const k of kept) {
      if (!("turn" in k)) continue;
      const task = this.h.store.getTask(k.turn);
      const key = `${k.turn}\n${k.prompt}`;
      const given = this.given.get(key);
      this.given.delete(key);
      if (task && task.status !== "cancelled") this.h.startTurn(task, given?.prompt ?? k.prompt, given?.opts);
    }
    if (!kept.some((k) => ("turn" in k ? k.turn === taskId : k.end === "code"))) this.h.requeue(taskId);
    return this.h.store.getTask(taskId) ?? now;
  }

  /**
   * "Stop": the task stays where it is, with what it kept, until the person continues, finishes or cancels it. A task
   * that was done already (a word to it came over its budget) is done again, and that word is dropped.
   */
  async stop(taskId: string, by = "user"): Promise<Task> {
    let drop: BudgetKept[] = [];
    const now = await this.change(taskId, (task, flow, b) => {
      if (!b.paused) return undefined;
      if (flow.at >= flow.stages.length) {
        drop = b.kept ?? [];
        for (const k of ["paused", "spent", "cap", "step", "asked", "declined", "kept"] as const) delete b[k];
        return { status: "done", question: undefined };
      }
      const mine = !task.question || task.question === b.asked;
      b.declined = true;
      b.asked = this.stoppedWords(b);
      return { status: "waiting_input", ...(mine ? { question: b.asked } : {}) };
    });
    if (!now) throw this.h.store.getTask(taskId) ? new LocalizedError("budget.notPaused", undefined, 409) : new LocalizedError("task.notFound", undefined, 404);
    for (const k of drop) if ("turn" in k) this.given.delete(`${k.turn}\n${k.prompt}`);
    this.h.audit.append(by, "budget.stop", taskId, {});
    return now;
  }

  /**
   * The person wrote into the thread of a task: when it waits on its budget, their words are the answer. "stop": a plain
   * no, it stays stopped; "continue": a plain yes, it goes on; "more": it goes on (or did not wait at all) and their
   * words are still to be read by its agent.
   */
  async answer(task: Pick<Task, "id" | "kind" | "parentTaskId">, said: string): Promise<"stop" | "continue" | "more"> {
    const own = task.kind === "stage" ? undefined : this.owner(task);
    if (!own?.flow?.budget?.paused) return "more";
    const a = budgetAnswer(said);
    if (a === "stop") await this.stop(own.id);
    else await this.extend(own.id);
    return a;
  }

  /** The task ended while it waited: the wait and what it kept go. */
  private async forget(taskId: string): Promise<void> {
    await this.change(taskId, (task, _flow, b) => {
      if (!b.paused || !ENDED.has(task.status)) return undefined;
      for (const k of b.kept ?? []) {
        if ("turn" in k) this.given.delete(`${k.turn}\n${k.prompt}`);
        // A stage task that waited with it waits for nothing now.
        const id = "turn" in k ? k.turn : k.task;
        if (id !== taskId && this.h.store.getTask(id)?.status === "waiting_input") this.h.store.updateTask(id, { status: "cancelled" });
      }
      for (const k of ["paused", "spent", "cap", "step", "asked", "declined", "kept"] as const) delete b[k];
      return {};
    });
  }
}
