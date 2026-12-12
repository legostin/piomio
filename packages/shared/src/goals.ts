// Goals of proactive agents (docs/superpowers/specs/2026-12-12-proactive-goals-design.md): what an agent works
// towards on its own, how freely it chooses that work (autonomy) and what it may spend on it in a day. The hub keeps
// them (core/src/goals/), the agent changes them with its goal_* tools, the person in the "Now" pane or the chat.

import type { ISODate } from "./types.ts";

/** "explore": reads and researches, changes nothing (the hub denies changes in its sessions). "act": may change things. */
export type GoalKind = "explore" | "act";
/** "finite": ends when its outcome is reached. "ongoing": keeps something true (inbox at zero, the site fast). */
export type GoalHorizon = "finite" | "ongoing";
export type GoalStatus = "proposed" | "active" | "paused" | "done" | "dropped";
export const GOAL_STATUSES: readonly GoalStatus[] = ["proposed", "active", "paused", "done", "dropped"];
/** 1 high, 2 normal, 3 low. */
export type GoalPriority = 1 | 2 | 3;

export interface Goal {
  id: string;
  agentId: string;
  /** Short, in the person's language. */
  title: string;
  /** What success looks like. */
  outcome: string;
  why?: string;
  kind: GoalKind;
  horizon: GoalHorizon;
  status: GoalStatus;
  /** Who set it: the person, or the agent (proposed, or taken up by itself). */
  origin: "person" | "agent";
  priority: GoalPriority;
  /** 0–100, the agent's estimate (finite goals). */
  progress?: number;
  /** Where it stands now. */
  state?: string;
  /** The next step. */
  next?: string;
  /** When the agent wants to look again; unset: as soon as it has a free slot. */
  nextAt?: ISODate;
  /** What it waits for (the person, a task): not due while set, unless nextAt passes. */
  waiting?: string;
  /** The session working on it now. */
  taskId?: string;
  /** Why the hub holds it back now ("budget": today's budget is spent, until the next local midnight). */
  held?: "budget";
  /** API-price dollars all its sessions spent. */
  spentUsd: number;
  sessions: number;
  /**
   * Written from a session that had read outside content (its state, its words): its next sessions start marked the
   * same way, so what that content said cannot act unchecked through them.
   */
  tainted?: boolean;
  /** Sessions in a row that ended without a report. */
  misses: number;
  lastSessionAt?: ISODate;
  createdAt: ISODate;
  updatedAt: ISODate;
  approvedAt?: ISODate;
  doneAt?: ISODate;
}

export type GoalEventKind =
  | "proposed"
  | "approved"
  | "declined"
  | "started"
  | "report"
  | "waiting"
  | "paused"
  | "resumed"
  | "done"
  | "dropped"
  | "changed"
  | "budget"
  | "missed"
  | "note";

/** One line of a goal's log. */
export interface GoalEvent {
  id: string;
  goalId: string;
  at: ISODate;
  kind: GoalEventKind;
  text: string;
  /** The session it came from. */
  taskId?: string;
  /** What that session cost (API-price dollars), on "report". */
  usd?: number;
  /** Who: "agent", "person", "hub". */
  by: "agent" | "person" | "hub";
  /**
   * The hub's own words (not the agent's), named: the interface shows `goals.logLine.<key>` of its own catalog in the
   * person's language; `text` holds them in the hub's.
   */
  say?: GoalLogLine;
}

/** The hub's own log lines, as the interfaces' catalogs name them (`goals.logLine.<key>`). */
export const GOAL_LOG_KEYS = [
  "budgetStopped", "cancelled", "noReport", "pausedMisses", "reported", "changed", "changedByPerson", "approved", "resumed",
  "declined", "paused", "done", "dropped", "asked", "taken", "proposed", "stoppedOff",
] as const;
export type GoalLogKey = (typeof GOAL_LOG_KEYS)[number];
export interface GoalLogLine {
  key: GoalLogKey;
  params?: Record<string, string>;
}

/** How freely an agent picks its own work. */
export type AutonomyMode = "off" | "goals" | "full";
export const AUTONOMY_MODES: readonly AutonomyMode[] = ["off", "goals", "full"];

export interface Autonomy {
  mode: AutonomyMode;
  /** What its goal sessions and reflections may spend a day, API-price dollars. */
  dailyUsd: number;
  /** Goals in flight at once. */
  parallel: number;
}

export const DEFAULT_AUTONOMY: Autonomy = { mode: "off", dailyUsd: 10, parallel: 2 };
export const MAX_PARALLEL_GOALS = 3;
export const MAX_DAILY_USD = 500;

/** An agent's goals as the "Now" pane shows them. */
export interface GoalsView {
  agentId: string;
  autonomy: Autonomy;
  /**
   * Today's spend of its goal sessions and reflections (the person's local day), what it may spend today (`cap`: the
   * daily budget and `extra`, what the person added for today) and when the day ends.
   */
  today: { usd: number; cap: number; extra?: number; resetsAt: ISODate };
  goals: Goal[];
  /** The sessions running now: goal sessions and a reflection (goalId unset). */
  now: GoalSession[];
  /** When it looks for new goals next (autonomy on), unset when it does not. */
  nextReflection?: ISODate;
}

/**
 * One agent's own work in a line, for lists of agents (the phone's team list, a chat's header):
 * GET /api/goals/brief, kept current by `goals.updated`.
 */
export interface GoalBrief {
  agentId: string;
  mode: AutonomyMode;
  /** The goal a session works on now (the first one, when several run). */
  working?: { goalId: string; title: string; step?: string };
  /** Sessions running now, a reflection included. */
  sessions: number;
  /** Goals it proposed that wait for the person's Start. */
  proposed: number;
  /** Today's budget is spent and goals wait for tomorrow or "+$N today". */
  budgetSpent?: boolean;
  /** Open goals: active, paused or proposed. */
  open: number;
}

export interface GoalSession {
  taskId: string;
  goalId?: string;
  title: string;
  startedAt: ISODate;
  /** The step it is on, from the task's live line. */
  step?: string;
  usd: number;
  status: "queued" | "running" | "waiting_approval" | "waiting_input" | "paused" | "interrupted";
}

/** Clamp an autonomy patch to what the hub allows. */
export function normalizeAutonomy(a: Partial<Autonomy> | undefined, base: Autonomy = DEFAULT_AUTONOMY): Autonomy {
  const mode = a?.mode && (AUTONOMY_MODES as readonly string[]).includes(a.mode) ? a.mode : base.mode;
  const usd = Number(a?.dailyUsd);
  const dailyUsd = Number.isFinite(usd) && usd >= 0 ? Math.min(MAX_DAILY_USD, Math.round(usd * 100) / 100) : base.dailyUsd;
  const par = Math.round(Number(a?.parallel));
  const parallel = Number.isFinite(par) && par >= 1 ? Math.min(MAX_PARALLEL_GOALS, par) : base.parallel;
  return { mode, dailyUsd, parallel };
}

/** Whether `to` gives the agent more room than `from` (a higher mode, a bigger budget, more goals at once): the person's yes. */
export function autonomyWidens(from: Autonomy, to: Autonomy): boolean {
  return AUTONOMY_MODES.indexOf(to.mode) > AUTONOMY_MODES.indexOf(from.mode) || to.dailyUsd > from.dailyUsd || to.parallel > from.parallel;
}

/** Goals that are still the agent's to work on. */
export const goalOpen = (g: Pick<Goal, "status">): boolean => g.status === "active" || g.status === "paused" || g.status === "proposed";

/**
 * "30m", "2h", "1d", "90" (minutes) or "1h30m" as milliseconds; undefined when it is not one. At most 30 days.
 */
export function parseDelay(s: unknown): number | undefined {
  if (typeof s === "number") return Number.isFinite(s) && s >= 0 ? Math.min(s, 43_200) * 60_000 : undefined;
  if (typeof s !== "string") return undefined;
  const v = s.trim().toLowerCase();
  if (/^\d+(?:\.\d+)?$/.test(v)) return Math.min(Number(v), 43_200) * 60_000;
  const re = /(\d+(?:\.\d+)?)\s*(minutes?|mins?|hours?|hrs?|days?|weeks?|d|h|m|w)/g;
  let ms = 0;
  let found = false;
  let rest = v;
  for (const m of v.matchAll(re)) {
    found = true;
    rest = rest.replace(m[0], "");
    const n = Number(m[1]);
    const u = m[2]!;
    ms += n * (u.startsWith("w") ? 7 * 86_400_000 : u.startsWith("d") ? 86_400_000 : u.startsWith("h") ? 3_600_000 : 60_000);
  }
  if (!found || rest.replace(/[\s,]+/g, "")) return undefined;
  return Math.min(ms, 30 * 86_400_000);
}
