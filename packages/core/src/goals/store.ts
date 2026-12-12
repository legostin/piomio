// Where agents' goals live (docs/superpowers/specs/2026-12-12-proactive-goals-design.md): the goals, their log, each
// agent's autonomy and what its own work spent today. Plain SQL over the replicated tables `goals`, `goal_events` and
// `agent_autonomy`; every change is said on the bus as goals.updated, which the "Now" pane follows.

import type { Autonomy, Goal, GoalEvent, GoalEventKind, GoalHorizon, GoalLogKey, GoalLogLine, GoalKind, GoalPriority, GoalStatus } from "@piomio/shared";
import { DEFAULT_AUTONOMY, GOAL_LOG_KEYS, GOAL_STATUSES, newId, normalizeAutonomy, nowIso } from "@piomio/shared";
import type { Db } from "../db.ts";
import type { EventBus } from "../bus.ts";

/** How long a goal's text fields may be. */
export const GOAL_LIMITS = { title: 120, outcome: 1500, why: 800, state: 2000, next: 600, waiting: 300, event: 2000 } as const;

const clip = (v: unknown, max: number): string | undefined => {
  const s = typeof v === "string" ? v.trim() : "";
  return s ? (s.length > max ? `${s.slice(0, max - 1)}…` : s) : undefined;
};

interface GoalRow {
  id: string;
  agent_id: string;
  title: string;
  outcome: string;
  why: string | null;
  kind: string;
  horizon: string;
  status: string;
  origin: string;
  priority: number;
  progress: number | null;
  state: string | null;
  next: string | null;
  next_at: string | null;
  waiting: string | null;
  task_id: string | null;
  held: string | null;
  spent_usd: number;
  sessions: number;
  misses: number;
  last_session_at: string | null;
  tainted: number;
  created_at: string;
  updated_at: string;
  approved_at: string | null;
  done_at: string | null;
}

const goalFrom = (r: GoalRow): Goal => ({
  id: r.id,
  agentId: r.agent_id,
  title: r.title,
  outcome: r.outcome,
  ...(r.why ? { why: r.why } : {}),
  kind: r.kind === "act" ? "act" : "explore",
  horizon: r.horizon === "ongoing" ? "ongoing" : "finite",
  status: (GOAL_STATUSES as readonly string[]).includes(r.status) ? (r.status as GoalStatus) : "active",
  origin: r.origin === "person" ? "person" : "agent",
  priority: (r.priority === 1 || r.priority === 3 ? r.priority : 2) as GoalPriority,
  ...(typeof r.progress === "number" ? { progress: r.progress } : {}),
  ...(r.state ? { state: r.state } : {}),
  ...(r.next ? { next: r.next } : {}),
  ...(r.next_at ? { nextAt: r.next_at } : {}),
  ...(r.waiting ? { waiting: r.waiting } : {}),
  ...(r.task_id ? { taskId: r.task_id } : {}),
  ...(r.held === "budget" ? { held: "budget" as const } : {}),
  spentUsd: Math.round((r.spent_usd ?? 0) * 1e4) / 1e4,
  sessions: r.sessions ?? 0,
  misses: r.misses ?? 0,
  ...(r.tainted ? { tainted: true } : {}),
  ...(r.last_session_at ? { lastSessionAt: r.last_session_at } : {}),
  createdAt: r.created_at,
  updatedAt: r.updated_at,
  ...(r.approved_at ? { approvedAt: r.approved_at } : {}),
  ...(r.done_at ? { doneAt: r.done_at } : {}),
});

/** What a goal's fields may be changed to; null clears one. */
export interface GoalPatch {
  title?: string;
  outcome?: string;
  why?: string | null;
  kind?: GoalKind;
  horizon?: GoalHorizon;
  status?: GoalStatus;
  priority?: GoalPriority;
  progress?: number | null;
  state?: string | null;
  next?: string | null;
  nextAt?: string | null;
  waiting?: string | null;
  taskId?: string | null;
  held?: "budget" | null;
  spentUsd?: number;
  sessions?: number;
  misses?: number;
  lastSessionAt?: string | null;
  tainted?: boolean;
  approvedAt?: string | null;
  doneAt?: string | null;
}

const COLUMNS: Record<keyof GoalPatch, string> = {
  title: "title",
  outcome: "outcome",
  why: "why",
  kind: "kind",
  horizon: "horizon",
  status: "status",
  priority: "priority",
  progress: "progress",
  state: "state",
  next: "next",
  nextAt: "next_at",
  waiting: "waiting",
  taskId: "task_id",
  held: "held",
  spentUsd: "spent_usd",
  sessions: "sessions",
  misses: "misses",
  lastSessionAt: "last_session_at",
  tainted: "tainted",
  approvedAt: "approved_at",
  doneAt: "done_at",
};

export interface NewGoal {
  agentId: string;
  title: string;
  outcome: string;
  why?: string;
  kind: GoalKind;
  horizon: GoalHorizon;
  status: GoalStatus;
  origin: "person" | "agent";
  priority?: GoalPriority;
  tainted?: boolean;
}

/** An agent's autonomy as kept, with the extra the person gave for one day ("+$N today"). */
export interface AutonomyRow extends Autonomy {
  /** Extra dollars for `extraDay` only (a local date). */
  extraUsd: number;
  extraDay?: string;
  lastReflectAt?: string;
}

export class GoalStore {
  readonly db: Db;
  readonly bus: EventBus;

  constructor(db: Db, bus: EventBus) {
    this.db = db;
    this.bus = bus;
  }

  changed(agentId: string, goalId?: string): void {
    this.bus.emit("goals.updated", { agentId, ...(goalId ? { goalId } : {}) });
  }

  // ---------- goals ----------

  get(id: string): Goal | undefined {
    const r = this.db.prepare("select * from goals where id = ?").get(id) as GoalRow | undefined;
    return r ? goalFrom(r) : undefined;
  }

  /** An agent's goals, the open ones first by priority, then the newest closed ones. */
  list(agentId: string, o: { open?: boolean; limit?: number } = {}): Goal[] {
    const rows = this.db
      .prepare(
        `select * from goals where agent_id = ?${o.open ? " and status in ('proposed','active','paused')" : ""}
         order by case status when 'active' then 0 when 'proposed' then 1 when 'paused' then 2 else 3 end, priority, coalesce(done_at, updated_at) desc limit ?`,
      )
      .all(agentId, o.limit ?? 200) as unknown as GoalRow[];
    return rows.map(goalFrom);
  }

  /** Every open goal of every agent (the engine's look at what is due). */
  open(): Goal[] {
    return (this.db.prepare("select * from goals where status in ('proposed','active','paused')").all() as unknown as GoalRow[]).map(goalFrom);
  }

  /** The goal a session works on. */
  byTask(taskId: string): Goal | undefined {
    const r = this.db.prepare("select * from goals where task_id = ?").get(taskId) as GoalRow | undefined;
    return r ? goalFrom(r) : undefined;
  }

  /** A goal by id, or by its title among the agent's when exactly one has it. */
  find(agentId: string, key: string): Goal | undefined {
    const k = key.trim();
    const byId = this.get(k);
    if (byId && byId.agentId === agentId) return byId;
    const named = this.list(agentId).filter((g) => g.title.toLowerCase() === k.toLowerCase());
    return named.length === 1 ? named[0] : undefined;
  }

  create(g: NewGoal, by: GoalEvent["by"], note?: string, say?: GoalLogLine): Goal {
    const id = newId("g_");
    const now = nowIso();
    const title = clip(g.title, GOAL_LIMITS.title) ?? "Goal";
    const outcome = clip(g.outcome, GOAL_LIMITS.outcome) ?? title;
    this.db
      .prepare(
        `insert into goals(id, agent_id, title, outcome, why, kind, horizon, status, origin, priority, tainted, created_at, updated_at, approved_at)
         values (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      )
      .run(id, g.agentId, title, outcome, clip(g.why, GOAL_LIMITS.why) ?? null, g.kind, g.horizon, g.status, g.origin, g.priority ?? 2, g.tainted ? 1 : 0, now, now, g.status === "active" ? now : null);
    this.event(id, g.status === "proposed" ? "proposed" : "started", note ?? outcome, by, say ? { say } : undefined, false);
    this.changed(g.agentId, id);
    return this.get(id)!;
  }

  update(id: string, patch: GoalPatch): Goal | undefined {
    const sets: string[] = [];
    const vals: Array<string | number | null> = [];
    for (const [k, v] of Object.entries(patch) as Array<[keyof GoalPatch, unknown]>) {
      if (v === undefined) continue;
      const col = COLUMNS[k];
      if (!col) continue;
      let value: string | number | null = v as string | number | null;
      if (k === "title") value = clip(v, GOAL_LIMITS.title) ?? null;
      else if (k === "outcome") value = clip(v, GOAL_LIMITS.outcome) ?? null;
      else if (k === "why") value = v === null ? null : clip(v, GOAL_LIMITS.why) ?? null;
      else if (k === "state") value = v === null ? null : clip(v, GOAL_LIMITS.state) ?? null;
      else if (k === "next") value = v === null ? null : clip(v, GOAL_LIMITS.next) ?? null;
      else if (k === "waiting") value = v === null ? null : clip(v, GOAL_LIMITS.waiting) ?? null;
      else if (k === "progress") value = v === null ? null : Math.max(0, Math.min(100, Math.round(Number(v))));
      else if (k === "tainted") value = v ? 1 : 0;
      if ((k === "title" || k === "outcome") && value === null) continue;
      sets.push(`${col} = ?`);
      vals.push(value);
    }
    if (!sets.length) return this.get(id);
    const now = nowIso();
    this.db.prepare(`update goals set ${sets.join(", ")}, updated_at = ? where id = ?`).run(...vals, now, id);
    const g = this.get(id);
    if (g) this.changed(g.agentId, id);
    return g;
  }

  /** Gone with its agent. */
  deleteAgent(agentId: string): void {
    this.db.prepare("delete from goal_events where goal_id in (select id from goals where agent_id = ?)").run(agentId);
    this.db.prepare("delete from goals where agent_id = ?").run(agentId);
    this.db.prepare("delete from agent_autonomy where agent_id = ?").run(agentId);
    this.changed(agentId);
  }

  // ---------- the log ----------

  event(goalId: string, kind: GoalEventKind, text: string, by: GoalEvent["by"], o: { taskId?: string; usd?: number; say?: GoalLogLine } = {}, emit = true): GoalEvent {
    const e: GoalEvent = {
      id: newId("ge_"),
      goalId,
      at: nowIso(),
      kind,
      text: clip(text, GOAL_LIMITS.event) ?? "",
      by,
      ...(o.taskId ? { taskId: o.taskId } : {}),
      ...(typeof o.usd === "number" ? { usd: Math.round(o.usd * 1e4) / 1e4 } : {}),
      ...(o.say ? { say: o.say } : {}),
    };
    this.db
      .prepare("insert into goal_events(id, goal_id, at, kind, text, task_id, usd, by, say) values (?,?,?,?,?,?,?,?,?)")
      .run(e.id, goalId, e.at, kind, e.text, e.taskId ?? null, e.usd ?? null, by, e.say ? JSON.stringify(e.say) : null);
    if (emit) {
      const g = this.get(goalId);
      if (g) this.changed(g.agentId, goalId);
    }
    return e;
  }

  /** A goal's log, the newest first. */
  events(goalId: string, limit = 50): GoalEvent[] {
    const rows = this.db.prepare("select * from goal_events where goal_id = ? order by at desc, rowid desc limit ?").all(goalId, limit) as Array<Record<string, any>>;
    return rows.map((r) => ({
      id: r.id,
      goalId: r.goal_id,
      at: r.at,
      kind: r.kind as GoalEventKind,
      text: r.text,
      by: r.by === "person" || r.by === "hub" ? r.by : "agent",
      ...(r.task_id ? { taskId: r.task_id } : {}),
      ...(logLine(r.say) ? { say: logLine(r.say) } : {}),
      ...(typeof r.usd === "number" ? { usd: r.usd } : {}),
    }));
  }

  // ---------- autonomy ----------

  autonomy(agentId: string): AutonomyRow {
    const r = this.db.prepare("select * from agent_autonomy where agent_id = ?").get(agentId) as Record<string, any> | undefined;
    if (!r) return { ...DEFAULT_AUTONOMY, extraUsd: 0 };
    const a = normalizeAutonomy({ mode: r.mode, dailyUsd: r.daily_usd, parallel: r.parallel });
    const extra = r.extra ? safeJson(r.extra) : undefined;
    return {
      ...a,
      extraUsd: typeof extra?.usd === "number" ? extra.usd : 0,
      ...(typeof extra?.day === "string" ? { extraDay: extra.day } : {}),
      ...(r.last_reflect_at ? { lastReflectAt: r.last_reflect_at } : {}),
    };
  }

  /** Every agent whose autonomy is on. */
  autonomous(): string[] {
    return (this.db.prepare("select agent_id from agent_autonomy where mode <> 'off'").all() as Array<{ agent_id: string }>).map((r) => r.agent_id);
  }

  setAutonomy(agentId: string, a: Autonomy): AutonomyRow {
    const n = normalizeAutonomy(a);
    const now = nowIso();
    this.db
      .prepare(
        `insert into agent_autonomy(agent_id, mode, daily_usd, parallel, updated_at) values (?,?,?,?,?)
         on conflict(agent_id) do update set mode = excluded.mode, daily_usd = excluded.daily_usd, parallel = excluded.parallel, updated_at = excluded.updated_at`,
      )
      .run(agentId, n.mode, n.dailyUsd, n.parallel, now);
    this.changed(agentId);
    return this.autonomy(agentId);
  }

  /** "+$N today": `day` is the person's local date it counts for. */
  addExtra(agentId: string, usd: number, day: string): AutonomyRow {
    const cur = this.autonomy(agentId);
    const extra = { usd: Math.round(((cur.extraDay === day ? cur.extraUsd : 0) + usd) * 100) / 100, day };
    this.ensureRow(agentId, cur);
    this.db.prepare("update agent_autonomy set extra = ?, updated_at = ? where agent_id = ?").run(JSON.stringify(extra), nowIso(), agentId);
    this.changed(agentId);
    return this.autonomy(agentId);
  }

  reflected(agentId: string, at = nowIso()): void {
    this.ensureRow(agentId, this.autonomy(agentId));
    this.db.prepare("update agent_autonomy set last_reflect_at = ? where agent_id = ?").run(at, agentId);
  }

  private ensureRow(agentId: string, a: Autonomy): void {
    this.db
      .prepare("insert into agent_autonomy(agent_id, mode, daily_usd, parallel, updated_at) values (?,?,?,?,?) on conflict(agent_id) do nothing")
      .run(agentId, a.mode, a.dailyUsd, a.parallel, nowIso());
  }

  // ---------- spend ----------

  /**
   * What an agent's own work spent since `since` (ISO), API-price dollars: its goal sessions, its reflections and the
   * tasks they started (any agent's: delegated work is the goal's cost too).
   */
  spentSince(agentId: string, since: string): number {
    const r = this.db
      .prepare(
        `with recursive own(id) as (
           select id from tasks where agent_id = ? and goal_id is not null and created_at >= ?
           union select t.id from tasks t join own on t.parent_task_id = own.id
         )
         select coalesce(sum(usd), 0) as usd from spend where at >= ? and task_id in (select id from own)`,
      )
      // Sessions that spend today began at most two days before it: older ones are not read again.
      .get(agentId, new Date(Date.parse(since) - 2 * 86_400_000).toISOString(), since) as { usd: number };
    return Math.round((r.usd ?? 0) * 1e4) / 1e4;
  }

  /** What one session (and the tasks it started) spent. */
  sessionSpend(taskId: string): number {
    const r = this.db
      .prepare(
        `with recursive own(id) as (select ? union select t.id from tasks t join own on t.parent_task_id = own.id)
         select coalesce(sum(usd), 0) as usd from spend where task_id in (select id from own)`,
      )
      .get(taskId) as { usd: number };
    return Math.round((r.usd ?? 0) * 1e4) / 1e4;
  }
}

function logLine(v: unknown): GoalLogLine | undefined {
  if (typeof v !== "string") return undefined;
  const o = safeJson(v);
  if (!o || !(GOAL_LOG_KEYS as readonly string[]).includes(o.key as string)) return undefined;
  const params = o.params && typeof o.params === "object" ? Object.fromEntries(Object.entries(o.params).filter(([, x]) => typeof x === "string")) : undefined;
  return { key: o.key as GoalLogKey, ...(params && Object.keys(params).length ? { params: params as Record<string, string> } : {}) };
}

function safeJson(s: string): Record<string, unknown> | undefined {
  try {
    const v = JSON.parse(s);
    return v && typeof v === "object" ? v : undefined;
  } catch {
    return undefined;
  }
}
