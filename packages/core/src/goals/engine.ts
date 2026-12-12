// The goals engine (docs/superpowers/specs/2026-12-12-proactive-goals-design.md): on the leading hub it starts an
// agent's work on its goals by itself. Not on a clock: a goal is due when the agent last said it wants to look again
// (goal_progress next_in), or at once when it is new; the engine starts a session (a background task with Task.goalId)
// for each due goal while the agent has a free slot (autonomy.parallel) and budget left today (autonomy.dailyUsd,
// API-price dollars of its goal sessions, its reflections and what they started). An agent with nothing due now and
// then looks over its goals for what to take up next (a reflection). The runner holds a session's turn at the budget
// (overBudget), and the gateway runs an explore goal's sessions read-only (sessionAgent).

import type { AgentDef, AttentionItem, Autonomy, Goal, GoalBrief, GoalEvent, GoalEventKind, GoalHorizon, GoalLogKey, GoalKind, GoalPriority, GoalSession, GoalsView, MachineActivity, MessagePart, Task, ThinkingChoice } from "@piomio/shared";
import { autonomyWidens, goalOpen, normalizeAutonomy, nowIso, parseDelay, truncate, UNRESTRICTED_PROFILE } from "@piomio/shared";
import type { Store } from "../store.ts";
import type { EventBus } from "../bus.ts";
import type { AuditLog } from "../audit.ts";
import { LocalizedError, t } from "../i18n.ts";
import { localDate, parseDateTime } from "../signals/schedule.ts";
import { GOAL_LIMITS, type AutonomyRow, type GoalStore } from "./store.ts";
import { goalSessionPrompt, reflectionPrompt } from "./prompt.ts";

/** Task.goalId of a session that looks over the agent's goals for what to take up next. */
export const REFLECT = "reflect";
/** How often an agent looks for new goals: in "goals" mode, in "full" mode. */
export const REFLECT_EVERY_MS = { goals: 24 * 3600_000, full: 4 * 3600_000 } as const;
/** A reflection is skipped while this many proposals wait for the person. */
export const MAX_WAITING_PROPOSALS = 3;
/** Open goals an agent may have at once (proposed, active, paused). */
export const MAX_OPEN_GOALS = 12;
/** After a session that ended without a report: look again in an hour, at most this many times in a row. */
export const MAX_MISSES = 2;
/** When the agent names no time: a finite goal goes on soon, an ongoing one tomorrow. */
const DEFAULT_NEXT_MS: Record<GoalHorizon, number> = { finite: 30 * 60_000, ongoing: 24 * 3600_000 };
/** After a session someone stopped by hand, the goal's next look. */
const STOPPED_WAIT_MS = 4 * 3600_000;
/** The safety net: the engine looks every minute whatever else woke it. */
const TICK_MS = 60_000;
const OPEN_TASK = ["queued", "running", "waiting_approval", "waiting_input", "interrupted", "paused"] as const;
const ENDED = new Set(["done", "failed", "cancelled"]);

export interface GoalEngineDeps {
  goals: GoalStore;
  store: Store;
  bus: EventBus;
  audit: AuditLog;
  /** The team (not archived) and one agent by id. */
  agents: { list(): AgentDef[]; get(id: string): AgentDef | undefined };
  timezone: () => string;
  /** Starts a session (SessionRunner.createTask). */
  createTask: (t: { agentId: string; goal: string; title: string; background: true; createdBy: "agent"; goalId: string; thinking?: ThinkingChoice; tainted?: boolean }) => Task;
  /** A goal's session ended with its report after one that failed: the Inbox's quiet row about the failure goes (Notifier.settleNews). */
  settled?: (goalId: string) => void;
  cancelTask: (id: string) => void;
  /** What runs on the computers now (activity.ts): a session's live step. */
  activity: () => MachineActivity[];
  /** The agent's name, as the person reads it. */
  agentName: (id: string) => string;
}

export interface ProgressInput {
  state?: unknown;
  progress?: unknown;
  next?: unknown;
  next_in?: unknown;
  next_at?: unknown;
  waiting?: unknown;
  done?: unknown;
  tell?: unknown;
}

export interface ProposeInput {
  title?: unknown;
  outcome?: unknown;
  why?: unknown;
  kind?: unknown;
  horizon?: unknown;
  priority?: unknown;
  /** The person's own words asking for this goal, as they wrote them in this chat. */
  asked_quote?: unknown;
}

/** Where a goal tool was called from. */
export interface GoalCaller {
  agentId: string;
  conversationId: string;
  taskId?: string;
  background: boolean;
  /** The session had read outside content. */
  tainted?: boolean;
}

const str = (v: unknown, max: number): string | undefined => {
  const s = typeof v === "string" ? v.replace(/\s+/g, " ").trim() : "";
  return s ? (s.length > max ? `${s.slice(0, max - 1)}…` : s) : undefined;
};

export function priorityOf(v: unknown): GoalPriority | undefined {
  if (v === 1 || v === "1" || v === "high") return 1;
  if (v === 2 || v === "2" || v === "normal") return 2;
  if (v === 3 || v === "3" || v === "low") return 3;
  return undefined;
}

export class GoalEngine {
  readonly d: GoalEngineDeps;
  private timer?: NodeJS.Timeout;
  private wake?: NodeJS.Timeout;
  private offs: Array<() => void> = [];
  private running = false;
  private again = false;
  /** Sessions that reported (goal_progress) before they ended. */
  private reported = new Set<string>();
  /** Sessions the runner stopped at today's budget. */
  private budgetStops = new Set<string>();
  /** Sessions the hub stopped because their agent's autonomy was turned off: the goal is due again once it is back on. */
  private offStops = new Set<string>();

  constructor(d: GoalEngineDeps) {
    this.d = d;
  }

  // ---------- life ----------

  start(): void {
    this.stop();
    this.running = true;
    this.offs = [
      this.d.bus.on("task.updated", (task: Task) => {
        if (task?.goalId) this.onTask(task);
        else if (task && ENDED.has(task.status)) this.awaited(task);
      }),
    ];
    this.timer = setInterval(() => this.tick(), TICK_MS);
    this.timer.unref?.();
    setImmediate(() => this.tick());
  }

  stop(): void {
    this.running = false;
    for (const off of this.offs) off();
    this.offs = [];
    clearInterval(this.timer);
    clearTimeout(this.wake);
  }

  /** Look again soon (a goal or the autonomy changed). */
  soon(): void {
    if (this.running) setImmediate(() => this.tick());
  }

  // ---------- the day and its budget ----------

  /** The person's local midnight that starts today, and the next one. */
  day(now = new Date()): { date: string; start: string; end: string } {
    const tz = this.d.timezone();
    const date = localDate(now, tz);
    const start = parseDateTime(`${date}T00:00`, tz) ?? new Date(now.getTime() - (now.getTime() % 86_400_000));
    // The next local midnight: a day on, then the date of that moment's own midnight (daylight saving moves it).
    const later = new Date(start.getTime() + 26 * 3600_000);
    const end = parseDateTime(`${localDate(later, tz)}T00:00`, tz) ?? new Date(start.getTime() + 86_400_000);
    return { date, start: start.toISOString(), end: end.toISOString() };
  }

  /** What the agent may spend today: its daily budget and the extra the person gave for today. */
  cap(a: AutonomyRow, date = this.day().date): number {
    return Math.round((a.dailyUsd + (a.extraDay === date ? a.extraUsd : 0)) * 100) / 100;
  }

  spentToday(agentId: string): number {
    return this.d.goals.spentSince(agentId, this.day().start);
  }

  /** The agent's own work is over today's budget: no new session or turn starts until midnight (or "+$N today"). */
  overBudget(agentId: string): boolean {
    const a = this.d.goals.autonomy(agentId);
    return this.spentToday(agentId) >= this.cap(a);
  }

  /**
   * The runner kept a session's turn from starting: today's budget is spent. The session ends there (done, with a line
   * on why) and its goal waits for midnight or the person's "+$N today".
   */
  stopForBudget(task: Task): void {
    this.budgetStops.add(task.id);
    this.d.store.addMessage({ conversationId: task.conversationId, role: "system", parts: [{ type: "note", text: t("goals.budgetStopped") }], status: "complete", taskId: task.id });
    this.d.store.updateTask(task.id, { status: "done", result: t("goals.budgetStopped"), error: undefined });
  }

  // ---------- the loop ----------

  /** Start what is due. Re-entrant calls fold into one more pass. */
  tick(): void {
    if (!this.running) return;
    if (this.busy) {
      this.again = true;
      return;
    }
    this.busy = true;
    try {
      do {
        this.again = false;
        this.pass();
      } while (this.again && this.running);
    } catch (e: any) {
      console.log(`[goals] ${e?.message ?? e}`);
    } finally {
      this.busy = false;
    }
  }
  private busy = false;

  private pass(): void {
    const now = Date.now();
    let earliest = Infinity;
    for (const agent of this.d.agents.list()) {
      const a = this.d.goals.autonomy(agent.id);
      const goals = this.d.goals.list(agent.id, { open: true });
      const sessions = this.openSessions(agent.id);
      // A session that ended while the hub did not lead: its goal is free again.
      for (const g of goals) if (g.taskId && !sessions.some((s) => s.id === g.taskId)) this.freed(g);
      if (a.mode === "off") continue;
      const over = this.spentToday(agent.id) >= this.cap(a);
      const due = this.due(this.d.goals.list(agent.id, { open: true }), now);
      if (over) {
        for (const g of due) if (g.held !== "budget") this.d.goals.update(g.id, { held: "budget" });
        continue;
      }
      for (const g of this.d.goals.list(agent.id, { open: true })) if (g.held === "budget") this.d.goals.update(g.id, { held: null });
      let free = a.parallel - sessions.length;
      for (const g of due) {
        if (free <= 0) break;
        this.startSession(agent, g);
        free--;
      }
      if (free > 0 && !due.length && !sessions.some((s) => s.goalId === REFLECT) && this.reflectionDue(agent.id, a, goals, now)) this.reflect(agent, a);
      for (const g of this.d.goals.list(agent.id, { open: true })) {
        if (g.status !== "active" || g.taskId || !g.nextAt) continue;
        const at = Date.parse(g.nextAt);
        if (at > now) earliest = Math.min(earliest, at);
      }
      const next = this.nextReflection(agent.id, a);
      if (next) earliest = Math.min(earliest, Date.parse(next));
    }
    clearTimeout(this.wake);
    if (earliest < Infinity) {
      this.wake = setTimeout(() => this.tick(), Math.min(Math.max(1000, earliest - Date.now() + 500), TICK_MS * 30));
      this.wake.unref?.();
    }
  }

  /** Active goals with no session that the agent wants to look at now, the most important and longest unseen first. */
  due(goals: Goal[], now = Date.now()): Goal[] {
    return goals
      .filter((g) => g.status === "active" && !g.taskId)
      .filter((g) => {
        const at = g.nextAt ? Date.parse(g.nextAt) : 0;
        if (g.waiting) return !!g.nextAt && at <= now;
        return at <= now;
      })
      .sort((a, b) => a.priority - b.priority || (a.lastSessionAt ?? "").localeCompare(b.lastSessionAt ?? ""));
  }

  private reflectionDue(agentId: string, a: AutonomyRow, goals: Goal[], now: number): boolean {
    if (a.mode === "off") return false;
    if (goals.filter((g) => g.status === "proposed").length >= MAX_WAITING_PROPOSALS) return false;
    if (goals.length >= MAX_OPEN_GOALS) return false;
    return !a.lastReflectAt || Date.parse(a.lastReflectAt) + REFLECT_EVERY_MS[a.mode] <= now;
  }

  /** When the agent looks for new goals next; undefined with autonomy off. */
  nextReflection(agentId: string, a = this.d.goals.autonomy(agentId)): string | undefined {
    if (a.mode === "off") return undefined;
    if (!a.lastReflectAt) return nowIso();
    return new Date(Date.parse(a.lastReflectAt) + REFLECT_EVERY_MS[a.mode]).toISOString();
  }

  /** The agent's goal sessions and reflections that have not ended. */
  openSessions(agentId: string): Task[] {
    const rows = this.d.store.db
      .prepare(`select id from tasks where agent_id = ? and goal_id is not null and status in (${OPEN_TASK.map(() => "?").join(",")})`)
      .all(agentId, ...OPEN_TASK) as Array<{ id: string }>;
    return rows.map((r) => this.d.store.getTask(r.id)).filter((x): x is Task => !!x);
  }

  // ---------- sessions ----------

  /** Work on a goal now: by the engine when it is due, or the person's "Work on it now". */
  startSession(agent: AgentDef, g: Goal): Task {
    const events = this.d.goals.events(g.id, 8);
    const task = this.d.createTask({
      agentId: agent.id,
      goal: goalSessionPrompt(g, events, { timezone: this.d.timezone() }),
      title: t("goals.sessionTitle", { title: g.title }),
      background: true,
      createdBy: "agent",
      goalId: g.id,
      ...(g.tainted ? { tainted: true } : {}),
    });
    this.d.goals.update(g.id, { taskId: task.id, sessions: g.sessions + 1, lastSessionAt: task.createdAt, held: null });
    this.d.audit.append(`agent:${agent.id}`, "goal.session", g.id, { taskId: task.id });
    return task;
  }

  private reflect(agent: AgentDef, a: AutonomyRow): Task {
    this.d.goals.reflected(agent.id);
    const goals = this.d.goals.list(agent.id, { limit: 40 });
    // The goals' words (states written after outside content among them) are its input: it reads what they read.
    const tainted = goals.some((g) => g.tainted);
    const task = this.d.createTask({
      agentId: agent.id,
      goal: reflectionPrompt(goals, { mode: a.mode, timezone: this.d.timezone() }),
      ...(tainted ? { tainted: true } : {}),
      title: t("goals.reflectTitle"),
      background: true,
      createdBy: "agent",
      goalId: REFLECT,
      // Looking over the goals is light work: the agent's everyday depth, not its deepest.
      thinking: { preset: "balanced" },
    });
    this.d.audit.append(`agent:${agent.id}`, "goal.reflect", agent.id, { taskId: task.id, mode: a.mode });
    return task;
  }

  /** Look for new goals now (the person's "Suggest goals", or turning autonomy on). */
  reflectNow(agentId: string): Task {
    const agent = this.d.agents.get(agentId);
    if (!agent) throw new LocalizedError("goals.unknownAgent", { id: agentId }, 404);
    const open = this.openSessions(agentId).find((s) => s.goalId === REFLECT);
    if (open) return open;
    const a = this.d.goals.autonomy(agentId);
    return this.reflect(agent, a.mode === "off" ? { ...a, mode: "goals" } : a);
  }

  /**
   * Another task ended: a goal waiting for it looks again now instead of at its next look. The goal waits for it when
   * one of its sessions started it, or when its `waiting` names the task's id.
   */
  private awaited(task: Task): void {
    const from = task.parentTaskId ? this.d.goals.db.prepare("select goal_id from tasks where id = ?").get(task.parentTaskId) as { goal_id?: string | null } | undefined : undefined;
    const rows = this.d.goals.db
      .prepare("select id from goals where status = 'active' and task_id is null and next_at is not null and (id = ? or instr(coalesce(waiting, ''), ?) > 0)")
      .all(from?.goal_id ?? "", task.id) as { id: string }[];
    if (!rows.length) return;
    const now = new Date().toISOString();
    for (const r of rows) {
      const g = this.d.goals.get(r.id);
      if (g?.nextAt && g.nextAt > now) this.d.goals.update(r.id, { nextAt: now });
    }
    this.soon();
  }

  /** A session's task changed: when it ended, its goal is free again and what it cost is counted. */
  private onTask(task: Task): void {
    if (!ENDED.has(task.status)) return;
    if (task.goalId === REFLECT) {
      this.budgetStops.delete(task.id);
      this.offStops.delete(task.id);
      this.soon();
      return;
    }
    const g = this.d.goals.get(task.goalId!);
    if (!g || g.taskId !== task.id) return;
    this.freed(g, task);
    this.soon();
  }

  /** A goal's session is over: its cost goes on the goal, and a session that said nothing is looked at again soon. */
  private freed(g: Goal, task = g.taskId ? this.d.store.getTask(g.taskId) : undefined): void {
    const taskId = g.taskId;
    if (!taskId) return;
    const usd = this.d.goals.sessionSpend(taskId);
    const reported = this.reported.has(taskId) || !!this.d.goals.db.prepare("select 1 from goal_events where task_id = ? and kind = 'report' limit 1").get(taskId);
    this.reported.delete(taskId);
    if (reported) this.d.goals.db.prepare("update goal_events set usd = ? where task_id = ? and kind = 'report'").run(usd, taskId);
    const base = { taskId: null, spentUsd: Math.round((g.spentUsd + usd) * 1e4) / 1e4 };
    const cur = this.d.goals.get(g.id) ?? g;
    if (reported || !goalOpen(cur) || cur.status !== "active") {
      this.d.goals.update(g.id, { ...base, misses: reported ? 0 : cur.misses });
      // The goal's work went through again: quiet news of a session that failed before has nothing to say any more.
      if (reported && task?.status === "done") this.d.settled?.(g.id);
      return;
    }
    // Over the budget the session was stopped: no miss, it goes on after midnight.
    if (this.budgetStops.delete(taskId)) {
      this.d.goals.update(g.id, { ...base, held: "budget" });
      this.d.goals.event(g.id, "budget", t("goals.event.budgetStopped"), "hub", { taskId, usd, say: { key: "budgetStopped" } });
      return;
    }
    // Stopped because autonomy went off: no miss and no wait, it goes on as soon as autonomy is back.
    if (this.offStops.delete(taskId)) {
      this.d.goals.update(g.id, { ...base, misses: 0, nextAt: null });
      this.d.goals.event(g.id, "note", t("goals.event.stoppedOff"), "hub", { taskId, usd, say: { key: "stoppedOff" } });
      return;
    }
    const misses = cur.misses + 1;
    const failed = task?.status === "failed";
    const whyKey: GoalLogKey = task?.status === "cancelled" ? "cancelled" : "noReport";
    const why = failed ? truncate(task?.error ?? "", 300) : t(`goals.event.${whyKey}`);
    // A failure's own words stay as they are; the hub's are named for the person's screen.
    const said = failed ? undefined : { key: whyKey };
    if (task?.status === "cancelled") {
      // Someone stopped this very session: the goal waits a few hours (Work now starts it sooner) instead of starting
      // again at once.
      this.d.goals.update(g.id, { ...base, misses: 0, nextAt: new Date(Date.now() + STOPPED_WAIT_MS).toISOString() });
      this.d.goals.event(g.id, "note", why, "hub", { taskId, usd, ...(said ? { say: said } : {}) });
      return;
    }
    if (misses > MAX_MISSES) {
      this.d.goals.update(g.id, { ...base, misses, status: "paused" });
      this.d.goals.event(g.id, "paused", t("goals.event.pausedMisses", { why }), "hub", { taskId, usd, say: { key: "pausedMisses", params: failed ? { why } : { whyKey } } });
      return;
    }
    this.d.goals.update(g.id, { ...base, misses, nextAt: new Date(Date.now() + 3600_000).toISOString() });
    this.d.goals.event(g.id, "missed", why, "hub", { taskId, usd, ...(said ? { say: said } : {}) });
  }

  /** goal_progress: where the goal stands after this session, and when the agent wants to look again. */
  report(taskId: string, i: ProgressInput, tainted = false): { ok: boolean; text: string } {
    const task = this.d.store.getTask(taskId);
    if (!task?.goalId || task.goalId === REFLECT) return { ok: false, text: "goal_progress works only in a session on one of your goals. To change a goal from here, use goal_update." };
    const g = this.d.goals.get(task.goalId);
    if (!g) return { ok: false, text: "This session's goal is gone." };
    const done = i.done === true || i.done === "true";
    const delay = parseDelay(i.next_in);
    const at = typeof i.next_at === "string" && Date.parse(i.next_at) ? new Date(Date.parse(i.next_at)).toISOString() : undefined;
    const nextAt = done ? null : at ?? new Date(Date.now() + (delay ?? DEFAULT_NEXT_MS[g.horizon])).toISOString();
    const state = str(i.state, GOAL_LIMITS.state);
    const progress = typeof i.progress === "number" || (typeof i.progress === "string" && i.progress.trim()) ? Number(i.progress) : undefined;
    const waiting = str(i.waiting, GOAL_LIMITS.waiting);
    const patch = {
      ...(state ? { state } : {}),
      ...(progress !== undefined && Number.isFinite(progress) ? { progress } : {}),
      next: done ? null : str(i.next, GOAL_LIMITS.next) ?? null,
      nextAt,
      waiting: done ? null : waiting ?? null,
      misses: 0,
      ...(tainted ? { tainted: true } : {}),
      ...(done ? { status: "done" as const, doneAt: nowIso(), progress: 100 } : {}),
    };
    this.d.goals.update(g.id, patch);
    this.reported.add(taskId);
    const said = state ?? str(i.next, 300);
    this.d.goals.event(g.id, done ? "done" : waiting ? "waiting" : "report", said ?? t("goals.event.reported"), "agent", { taskId, ...(said ? {} : { say: { key: "reported" as const } }) });
    const tell = str(i.tell, 2000);
    if (tell) this.tell(g.agentId, g.id, tell, tainted || g.tainted ? taskId : undefined);
    this.d.audit.append(`agent:${g.agentId}`, "goal.progress", g.id, { taskId, done, nextAt });
    if (done) return { ok: true, text: `Goal "${g.title}" is closed as done.${tell ? " The person got your note." : " Say what was achieved with goal_progress tell next time; the person sees the goal as done."} End your turn.` };
    const when = nextAt ? new Date(nextAt).toISOString() : "soon";
    return { ok: true, text: `Saved. You look at "${g.title}" again at ${when}${waiting ? `, or earlier when what you wait for comes` : ""}.${tell ? " The person got your note in your chat." : ""} End your turn now with one line on what you did.` };
  }

  /**
   * A note to the person in the agent's dialog, with the goal's chip. One from a session that read outside content
   * (`fromTask`) carries that session's task, and the dialog's session counts as having read it too.
   */
  tell(agentId: string, goalId: string, text: string, fromTask?: string): void {
    const dialog = this.d.store.agentConversation(agentId);
    this.d.store.addMessage({
      conversationId: dialog.id,
      role: "assistant",
      agentId,
      ...(fromTask ? { taskId: fromTask } : {}),
      parts: [{ type: "text", text }, { type: "goal", goalId }],
      status: "complete",
    });
    if (fromTask) {
      const row = this.d.store.activeSession(dialog.id, agentId);
      if (row && !row.tainted) this.d.store.updateSession(row.id, { tainted: true });
    }
  }

  // ---------- what the agent and the person change ----------

  /**
   * goal_propose: a new goal. It starts at once when the agent may take it up itself (an explore goal with autonomy
   * on; anything in full autonomy) or the person asked for it in their own words in this chat; otherwise it waits for
   * their Start on its card.
   */
  propose(c: GoalCaller, i: ProposeInput): { ok: boolean; text: string; goal?: Goal } {
    const title = str(i.title, GOAL_LIMITS.title);
    const outcome = str(i.outcome, GOAL_LIMITS.outcome);
    if (!title || !outcome) return { ok: false, text: "Give title (a few words, the person's language) and outcome (what success looks like, checkable)." };
    const kind: GoalKind = i.kind === "act" ? "act" : i.kind === "explore" ? "explore" : "act";
    const horizon: GoalHorizon = i.horizon === "ongoing" ? "ongoing" : "finite";
    const open = this.d.goals.list(c.agentId, { open: true });
    if (open.length >= MAX_OPEN_GOALS) return { ok: false, text: `You have ${open.length} open goals: close or drop one (goal_update) before you add another.` };
    const same = open.find((g) => g.title.toLowerCase() === title.toLowerCase());
    if (same) return { ok: false, text: `You already have the goal "${same.title}" (${same.id}, ${same.status}). Change it with goal_update instead.` };
    const a = this.d.goals.autonomy(c.agentId);
    const asked = !c.tainted && this.personAsked(c, i.asked_quote);
    // After outside content a goal that would change things is the person's to start, whatever the autonomy: what a
    // page said must not become work no one looked at.
    const mayTake = asked || (a.mode === "full" && !(c.tainted && kind === "act")) || (a.mode === "goals" && kind === "explore");
    const first: GoalLogKey = asked ? "asked" : mayTake ? "taken" : "proposed";
    const goal = this.d.goals.create(
      { agentId: c.agentId, title, outcome, why: str(i.why, GOAL_LIMITS.why), kind, horizon, status: mayTake ? "active" : "proposed", origin: asked ? "person" : "agent", priority: priorityOf(i.priority) ?? 2, ...(c.tainted ? { tainted: true } : {}) },
      asked ? "person" : "agent",
      t(`goals.event.${first}`),
      { key: first },
    );
    // The person asked for it in their own words: theirs, as if they had tapped Start.
    if (asked) this.d.goals.update(goal.id, { approvedAt: goal.createdAt });
    this.d.audit.append(`agent:${c.agentId}`, "goal.propose", goal.id, { status: goal.status, kind, asked });
    // From a session in the background the card goes to the agent's dialog; in a chat, the tool adds it to the reply.
    if (c.background) this.tell(c.agentId, goal.id, mayTake ? t("goals.tell.taken", { title }) : t("goals.tell.proposed", { title }));
    this.soon();
    const note = goal.status === "active"
      ? a.mode === "off" && asked
        ? " It is active; your autonomy is off, so you work on it when the person asks or turns autonomy on (hub_agent_autonomy)."
        : " It is active: the hub starts a session on it when you have a free slot."
      : " It waits for the person's Start on its card; do not work on it before that.";
    return { ok: true, goal, text: `Goal ${goal.id} "${goal.title}" saved (${goal.kind}, ${goal.horizon}).${note}` };
  }

  /** The person's words that ask for this goal are really in this chat, theirs, and recent (the last 3 hours). */
  private personAsked(c: GoalCaller, quote: unknown): boolean {
    const q = typeof quote === "string" ? quote.replace(/\s+/g, " ").trim().toLowerCase() : "";
    // A phrase of theirs (three words or more), not a word that any message has.
    if (q.length < 12 || q.split(" ").length < 3 || c.background) return false;
    const since = new Date(Date.now() - 3 * 3600_000).toISOString();
    return this.d.store
      .listMessages(c.conversationId, { limit: 30 })
      .filter((m) => m.role === "user" && !m.agentId && m.createdAt >= since)
      .some((m) => m.parts.some((p) => p.type === "text" && p.text.replace(/\s+/g, " ").toLowerCase().includes(q)));
  }

  /** goal_update by the agent: its words, priority, pause/resume, done, drop. Starting a proposed goal is the person's. */
  agentUpdate(c: GoalCaller, key: string, i: Record<string, unknown>): { ok: boolean; text: string } {
    if (c.tainted && (i.kind === "act" || i.status === "active")) return { ok: false, text: "After outside content, starting a goal or making it one that changes things is the person's: tell them in your note." };
    const g = this.d.goals.find(c.agentId, key);
    if (!g) return { ok: false, text: `No goal "${key}" of yours. See goal_list.` };
    const action = typeof i.status === "string" ? i.status : undefined;
    const reason = str(i.reason, 600);
    const kind: GoalKind | undefined = i.kind === "explore" || i.kind === "act" ? i.kind : undefined;
    const a = this.d.goals.autonomy(c.agentId);
    // Full autonomy, and nothing from outside content behind it: only then may the agent itself put work that changes
    // things in motion. Otherwise turning a goal into one that changes things is a new proposal for the person.
    const mayAct = a.mode === "full" && !c.tainted && !g.tainted;
    if (kind === "act" && g.kind !== "act" && !mayAct) return { ok: false, text: "Turning a goal into one that changes things needs the person's Start: propose a new act goal (goal_propose) instead." };
    const after: GoalKind = kind ?? g.kind;
    if ((action === "active" || action === "resume") && g.status !== "active") {
      // A goal the person started (or asked for) may go on; the rest only as the autonomy allows.
      const theirs = !!g.approvedAt && after === g.kind;
      if (!(theirs || (after === "act" ? mayAct : a.mode !== "off"))) return { ok: false, text: "Starting or resuming this goal is the person's: it waits for their Start." };
    }
    const patch = {
      ...(str(i.title, GOAL_LIMITS.title) ? { title: str(i.title, GOAL_LIMITS.title) } : {}),
      ...(str(i.outcome, GOAL_LIMITS.outcome) ? { outcome: str(i.outcome, GOAL_LIMITS.outcome) } : {}),
      ...(str(i.why, GOAL_LIMITS.why) ? { why: str(i.why, GOAL_LIMITS.why) } : {}),
      ...(priorityOf(i.priority) ? { priority: priorityOf(i.priority) } : {}),
      ...(kind ? { kind } : {}),
    };
    if (Object.keys(patch).length && c.tainted) Object.assign(patch, { tainted: true });
    if (Object.keys(patch).length) {
      this.d.goals.update(g.id, patch);
      this.d.goals.event(g.id, "changed", reason ?? t("goals.event.changed"), "agent", { ...(c.taskId ? { taskId: c.taskId } : {}), ...(reason ? {} : { say: { key: "changed" as const } }) });
    }
    if (action) {
      const r = this.setStatus(g.id, action, "agent", reason, c.taskId);
      if (!r.ok) return r;
    }
    return { ok: true, text: `Goal "${g.title}" updated.` };
  }

  /**
   * A goal's status, by the person (the pane, its card, the chat) or its agent: start (approve), not now (decline),
   * pause, resume, done, drop. A session running on it stops when the goal leaves "active", unless it is the caller's own.
   */
  setStatus(goalId: string, action: string, by: GoalEvent["by"], reason?: string, fromTask?: string): { ok: boolean; text: string } {
    const g = this.d.goals.get(goalId);
    if (!g) return { ok: false, text: "No such goal." };
    const now = nowIso();
    const stopSession = () => {
      if (g.taskId && g.taskId !== fromTask) this.d.cancelTask(g.taskId);
    };
    // The caller's reason as it wrote it, or the hub's own words, named for the person's screen.
    const log = (kind: GoalEventKind, key: GoalLogKey) =>
      this.d.goals.event(goalId, kind, reason ?? t(`goals.event.${key}`), by, reason ? {} : { say: { key } });
    switch (action) {
      case "active":
      case "approve":
      case "resume": {
        if (g.status === "active") return { ok: true, text: "Already active." };
        if (g.status === "done" || g.status === "dropped") {
          if (by !== "person") return { ok: false, text: "A closed goal comes back only by the person." };
        }
        const was = g.status;
        this.d.goals.update(goalId, { status: "active", held: null, misses: 0, nextAt: null, waiting: null, ...(was === "proposed" && by === "person" ? { approvedAt: now } : {}), doneAt: null });
        log(was === "proposed" ? "approved" : "resumed", was === "proposed" ? "approved" : "resumed");
        break;
      }
      case "decline":
        if (g.status !== "proposed") return { ok: false, text: "Only a proposed goal is declined." };
        this.d.goals.update(goalId, { status: "dropped", doneAt: now });
        log("declined", "declined");
        break;
      case "paused":
      case "pause":
        if (g.status === "paused") return { ok: true, text: "Already paused." };
        if (g.status !== "active") return { ok: false, text: `The goal is ${g.status}: only an active goal is paused.` };
        stopSession();
        this.d.goals.update(goalId, { status: "paused" });
        log("paused", "paused");
        break;
      case "done":
        stopSession();
        this.d.goals.update(goalId, { status: "done", doneAt: now, progress: 100, nextAt: null, waiting: null });
        log("done", "done");
        break;
      case "dropped":
      case "drop":
        stopSession();
        this.d.goals.update(goalId, { status: "dropped", doneAt: now, nextAt: null, waiting: null });
        log("dropped", "dropped");
        break;
      default:
        return { ok: false, text: `Unknown status "${action}": active, paused, done or dropped.` };
    }
    this.d.audit.append(by === "person" ? "user" : `agent:${g.agentId}`, "goal.status", goalId, { action, by });
    this.soon();
    return { ok: true, text: `Goal "${g.title}": ${action}.` };
  }

  /** The person's edit of a goal in the pane (its words, priority, kind). */
  personEdit(goalId: string, i: { title?: unknown; outcome?: unknown; why?: unknown; priority?: unknown; kind?: unknown; horizon?: unknown }): Goal {
    const g = this.d.goals.get(goalId);
    if (!g) throw new LocalizedError("goals.notFound", undefined, 404);
    const patch = {
      ...(str(i.title, GOAL_LIMITS.title) ? { title: str(i.title, GOAL_LIMITS.title) } : {}),
      ...(str(i.outcome, GOAL_LIMITS.outcome) ? { outcome: str(i.outcome, GOAL_LIMITS.outcome) } : {}),
      ...(typeof i.why === "string" ? { why: str(i.why, GOAL_LIMITS.why) ?? null } : {}),
      ...(priorityOf(i.priority) ? { priority: priorityOf(i.priority) } : {}),
      ...(i.kind === "explore" || i.kind === "act" ? { kind: i.kind as GoalKind } : {}),
      ...(i.horizon === "finite" || i.horizon === "ongoing" ? { horizon: i.horizon as GoalHorizon } : {}),
    };
    const out = this.d.goals.update(goalId, patch)!;
    this.d.goals.event(goalId, "changed", t("goals.event.changedByPerson"), "person", { say: { key: "changedByPerson" } });
    this.soon();
    return out;
  }

  /** "Work on it now": a session at once, whatever its next time, within the budget and the agent's slots. */
  runNow(goalId: string): Task {
    const g = this.d.goals.get(goalId);
    if (!g) throw new LocalizedError("goals.notFound", undefined, 404);
    const agent = this.d.agents.get(g.agentId);
    if (!agent) throw new LocalizedError("goals.unknownAgent", { id: g.agentId }, 404);
    if (g.taskId) {
      const running = this.d.store.getTask(g.taskId);
      if (running && !ENDED.has(running.status)) return running;
    }
    if (g.status !== "proposed" && g.status !== "paused" && g.status !== "active") throw new LocalizedError("goals.closed", undefined, 409);
    if (this.overBudget(g.agentId)) throw new LocalizedError("goals.overBudget", undefined, 409);
    if (g.status !== "active") this.setStatus(goalId, g.status === "proposed" ? "approve" : "resume", "person");
    const fresh = this.d.goals.get(goalId)!;
    return this.startSession(agent, fresh);
  }

  /**
   * The person's (or, with their yes, the agent's) change of an agent's autonomy. Turning autonomy on looks for goals
   * at once, so the pane is not empty for a day.
   */
  setAutonomy(agentId: string, patch: Partial<Autonomy>, by: string): AutonomyRow {
    if (!this.d.agents.get(agentId)) throw new LocalizedError("goals.unknownAgent", { id: agentId }, 404);
    const was = this.d.goals.autonomy(agentId);
    const next = normalizeAutonomy(patch, was);
    const row = this.d.goals.setAutonomy(agentId, next);
    this.d.audit.append(by, "goal.autonomy", agentId, { from: { mode: was.mode, dailyUsd: was.dailyUsd, parallel: was.parallel }, to: next });
    // Off: what runs stops now; the goals stay.
    if (next.mode === "off" && was.mode !== "off") {
      for (const s of this.openSessions(agentId)) {
        this.offStops.add(s.id);
        this.d.cancelTask(s.id);
      }
    }
    this.soon();
    return row;
  }

  widens(agentId: string, patch: Partial<Autonomy>): boolean {
    const was = this.d.goals.autonomy(agentId);
    return autonomyWidens(was, normalizeAutonomy(patch, was));
  }

  /** "+$N today" from the budget item. */
  addToday(agentId: string, usd: number): AutonomyRow {
    if (!(usd > 0)) throw new LocalizedError("goals.badAmount", undefined, 400);
    const row = this.d.goals.addExtra(agentId, Math.min(usd, 500), this.day().date);
    this.d.audit.append("user", "goal.budget.extra", agentId, { usd });
    this.soon();
    return row;
  }

  // ---------- policy ----------

  /**
   * The agent as a goal session runs it. An explore goal's session (and a reflection in "goals" mode) only reads:
   * initiative 0, and an agent with no limits gets the ordinary ones there (its brain keeps the sandbox, so a read-only
   * session stays one). A session of an act goal, or a reflection in full autonomy, is work the person approved or let it
   * choose: initiative 2, its own profile.
   */
  sessionAgent(agent: AgentDef, task: Pick<Task, "goalId"> | undefined): AgentDef {
    if (!task?.goalId) return agent;
    if (this.readOnly(agent.id, task.goalId)) {
      return {
        ...agent,
        initiative: 0,
        policyProfile: agent.policyProfile === UNRESTRICTED_PROFILE ? "default" : agent.policyProfile,
        // Its project folders are only read there: the brain's sandbox and its own file tools write nowhere but its scratch folder.
        ...(agent.folders ? { folders: agent.folders.map((f) => ({ ...f, access: "read" as const })) } : {}),
      };
    }
    return { ...agent, initiative: 2 };
  }

  readOnly(agentId: string, goalId: string): boolean {
    if (goalId === REFLECT) return this.d.goals.autonomy(agentId).mode !== "full";
    return this.d.goals.get(goalId)?.kind !== "act";
  }

  // ---------- what the person sees ----------

  view(agentId: string): GoalsView {
    const a = this.d.goals.autonomy(agentId);
    const { end } = this.day();
    const work = this.d.activity().flatMap((m) => m.work);
    const now: GoalSession[] = this.openSessions(agentId).map((task) => {
      const w = work.find((x) => x.taskId === task.id);
      return {
        taskId: task.id,
        ...(task.goalId && task.goalId !== REFLECT ? { goalId: task.goalId } : {}),
        title: task.title,
        startedAt: task.createdAt,
        ...(w ? { step: w.detail ? `${w.step}:${w.detail}` : w.step } : {}),
        usd: this.d.goals.sessionSpend(task.id),
        status: task.status as GoalSession["status"],
      };
    });
    const next = this.nextReflection(agentId, a);
    const cap = this.cap(a);
    return {
      agentId,
      autonomy: { mode: a.mode, dailyUsd: a.dailyUsd, parallel: a.parallel },
      today: { usd: this.spentToday(agentId), cap, ...(cap > a.dailyUsd ? { extra: Math.round((cap - a.dailyUsd) * 100) / 100 } : {}), resetsAt: end },
      goals: this.d.goals.list(agentId, { limit: 100 }),
      now,
      ...(next ? { nextReflection: next } : {}),
    };
  }

  /** Every agent with an open goal, a session or autonomy on, each in a line (GoalBrief). */
  brief(): GoalBrief[] {
    const work = this.d.activity().flatMap((m) => m.work);
    const out: GoalBrief[] = [];
    for (const agent of this.d.agents.list()) {
      const a = this.d.goals.autonomy(agent.id);
      const goals = this.d.goals.list(agent.id, { open: true });
      const sessions = this.openSessions(agent.id);
      if (a.mode === "off" && !goals.length && !sessions.length) continue;
      const running = sessions.find((s) => s.goalId && s.goalId !== REFLECT);
      const g = running ? goals.find((x) => x.id === running.goalId) : undefined;
      const w = running ? work.find((x) => x.taskId === running.id) : undefined;
      out.push({
        agentId: agent.id,
        mode: a.mode,
        ...(g ? { working: { goalId: g.id, title: g.title, ...(w ? { step: w.detail ? `${w.step}:${w.detail}` : w.step } : {}) } } : {}),
        sessions: sessions.length,
        proposed: goals.filter((x) => x.status === "proposed").length,
        ...(goals.some((x) => x.held === "budget") ? { budgetSpent: true } : {}),
        open: goals.length,
      });
    }
    return out;
  }

  /** What waits for the person: goals to start, and agents stopped at today's budget. */
  attention(): AttentionItem[] {
    const out: AttentionItem[] = [];
    const agents = new Map(this.d.agents.list().map((a) => [a.id, a]));
    for (const g of this.d.goals.open()) {
      if (!agents.has(g.agentId)) continue;
      if (g.status !== "proposed") continue;
      const dialog = this.d.store.agentConversation(g.agentId);
      out.push({
        id: `goal:${g.id}`,
        kind: "goal",
        agentId: g.agentId,
        conversationId: dialog.id,
        title: g.title,
        body: truncate(g.outcome, 400),
        createdAt: g.createdAt,
        path: `/agent/${encodeURIComponent(g.agentId)}`,
        goal: { id: g.id, kind: g.kind },
      });
    }
    const { date } = this.day();
    for (const id of this.d.goals.autonomous()) {
      if (!agents.has(id)) continue;
      const a = this.d.goals.autonomy(id);
      const cap = this.cap(a, date);
      const spent = this.spentToday(id);
      if (spent < cap) continue;
      if (!this.d.goals.list(id, { open: true }).some((g) => g.held === "budget")) continue;
      const dialog = this.d.store.agentConversation(id);
      out.push({
        id: `goal-budget:${id}:${date}`,
        kind: "goal",
        agentId: id,
        conversationId: dialog.id,
        title: t("goals.attention.budgetTitle", { name: this.d.agentName(id) }),
        createdAt: this.day().start,
        path: `/agent/${encodeURIComponent(id)}`,
        budget: { spent, cap, step: Math.max(1, Math.round(a.dailyUsd / 2)) },
      });
    }
    return out;
  }
}

/** A part for a goal's card. */
export const goalPart = (goalId: string): MessagePart => ({ type: "goal", goalId });
