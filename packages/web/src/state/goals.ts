// Agents' goals and their own work (/api/agents/:id/goals, /api/goals/:id), kept current by "goals.updated", and the
// "Now" pane beside an agent's chat: which agent it shows, open or closed (remembered across reloads).
import type { Autonomy, Goal, GoalEvent, GoalsView, UiEvent } from "@piomio/shared";
import { api } from "../lib/api";
import { createStore } from "../lib/store";
import { hubEvents, reconnected } from "./app";

/** Each agent's view as the pane shows it, by agent id (loaded when wanted). */
export const goalViews = createStore<Record<string, GoalsView>>({});
/** Goals opened on their own (a chat card, the pane's detail), with their log. */
export const goalDetails = createStore<Record<string, { goal: Goal; events: GoalEvent[] } | null>>({});

const PANE_KEY = "piomio.nowPane";
/** Open again after a reload only where it docks beside the chat: on a phone it would cover the chat. */
const remembered = (): boolean => {
  try {
    return localStorage.getItem(PANE_KEY) === "1" && window.matchMedia("(min-width: 1024px)").matches;
  } catch {
    return false;
  }
};

/** The agent whose chat is open (the pane shows its work); unset elsewhere, and the pane hides. */
export const nowAgent = createStore<string | undefined>(undefined);

/** The pane: open or not (it shows the agent whose chat is open), and the goal open in it. */
export const nowPane = createStore<{ open: boolean; goalId?: string }>({ open: remembered() });

function remember(open: boolean): void {
  try {
    localStorage.setItem(PANE_KEY, open ? "1" : "0");
  } catch {
    /* private mode: it is just not remembered */
  }
}

export function openNow(goalId?: string): void {
  nowPane.set({ open: true, goalId });
  remember(true);
}

export function closeNow(): void {
  nowPane.set({ open: false });
  remember(false);
}

export function toggleNow(): void {
  if (nowPane.get().open) closeNow();
  else openNow();
}

export function showGoal(goalId: string | undefined): void {
  nowPane.set((p) => ({ ...p, open: true, goalId }));
}

const loading = new Map<string, Promise<void>>();
/** Reads asked for while one was on its way: that one may answer from before the change, so another follows it. */
const again = new Set<string>();

function after(key: string): Promise<void> | undefined {
  const p = loading.get(key);
  if (!p) return undefined;
  again.add(key);
  return p;
}

function settle(key: string, read: () => Promise<void>): void {
  loading.delete(key);
  if (again.delete(key)) void read();
}
let wired = false;

function wire(): void {
  if (wired) return;
  wired = true;
  hubEvents.on(onGoalsEvent);
  reconnected.on(() => {
    for (const id of Object.keys(goalViews.get())) void refreshGoals(id);
    for (const id of Object.keys(goalDetails.get())) void refreshGoal(id);
  });
}

export function refreshGoals(agentId: string): Promise<void> {
  const key = `a:${agentId}`;
  const read = () => refreshGoals(agentId);
  const busy = after(key);
  if (busy) return busy;
  const p = (async () => {
    try {
      const v = await api.get<GoalsView>(`/api/agents/${encodeURIComponent(agentId)}/goals`);
      goalViews.set((all) => ({ ...all, [agentId]: v }));
    } catch {
      /* a hub from before goals, or the agent is gone: the pane shows its empty state */
    } finally {
      settle(key, read);
    }
  })();
  loading.set(key, p);
  return p;
}

export function ensureGoals(agentId: string | undefined): void {
  wire();
  if (agentId && !goalViews.get()[agentId] && !loading.has(`a:${agentId}`)) void refreshGoals(agentId);
}

export function refreshGoal(goalId: string): Promise<void> {
  const key = `g:${goalId}`;
  const read = () => refreshGoal(goalId);
  const busy = after(key);
  if (busy) return busy;
  const p = (async () => {
    try {
      const d = await api.get<{ goal: Goal; events: GoalEvent[] }>(`/api/goals/${encodeURIComponent(goalId)}`);
      goalDetails.set((all) => ({ ...all, [goalId]: d }));
    } catch {
      goalDetails.set((all) => ({ ...all, [goalId]: null }));
    } finally {
      settle(key, read);
    }
  })();
  loading.set(key, p);
  return p;
}

export function ensureGoal(goalId: string): void {
  wire();
  if (!(goalId in goalDetails.get()) && !loading.has(`g:${goalId}`)) void refreshGoal(goalId);
}

/** Changes come in bursts (a session's report, then its end): one read per agent and goal for each burst. */
const pending = new Set<string>();
let flush: ReturnType<typeof setTimeout> | undefined;

export function onGoalsEvent(e: UiEvent): void {
  if (e.type !== "goals.updated" && e.type !== "task.updated") return;
  if (e.type === "task.updated") {
    // A goal session's status shows in the pane's "Now": read the view of an agent whose sessions include it.
    const id = e.data.id;
    for (const [agentId, v] of Object.entries(goalViews.get())) if (id && v.now.some((s) => s.taskId === id)) pending.add(`a:${agentId}`);
  } else {
    if (e.data.agentId in goalViews.get()) pending.add(`a:${e.data.agentId}`);
    if (e.data.goalId && e.data.goalId in goalDetails.get()) pending.add(`g:${e.data.goalId}`);
    else if (!e.data.goalId) for (const [id, d] of Object.entries(goalDetails.get())) if (d?.goal.agentId === e.data.agentId) pending.add(`g:${id}`);
  }
  if (!pending.size || flush) return;
  flush = setTimeout(() => {
    flush = undefined;
    const keys = [...pending];
    pending.clear();
    for (const k of keys) void (k.startsWith("a:") ? refreshGoals(k.slice(2)) : refreshGoal(k.slice(2)));
  }, 250);
}

const enc = encodeURIComponent;

export async function setAutonomy(agentId: string, patch: Partial<Autonomy>): Promise<void> {
  const v = await api.put<GoalsView>(`/api/agents/${enc(agentId)}/autonomy`, patch);
  goalViews.set((all) => ({ ...all, [agentId]: v }));
}

export async function addToday(agentId: string, usd: number): Promise<void> {
  const v = await api.post<GoalsView>(`/api/agents/${enc(agentId)}/autonomy/today`, { usd });
  goalViews.set((all) => ({ ...all, [agentId]: v }));
}

export type GoalAction = "approve" | "decline" | "pause" | "resume" | "done" | "drop";

export async function goalAction(goalId: string, action: GoalAction, reason?: string): Promise<void> {
  await api.post(`/api/goals/${enc(goalId)}/status`, { action, ...(reason ? { reason } : {}) });
}

export async function runGoal(goalId: string): Promise<void> {
  await api.post(`/api/goals/${enc(goalId)}/run`, {});
}

export async function reflectNow(agentId: string): Promise<void> {
  await api.post(`/api/agents/${enc(agentId)}/goals/reflect`, {});
}

/** The goal as any loaded view or detail knows it. */
export function knownGoal(goalId: string): Goal | undefined {
  const d = goalDetails.get()[goalId];
  if (d) return d.goal;
  for (const v of Object.values(goalViews.get())) {
    const g = v.goals.find((x) => x.id === goalId);
    if (g) return g;
  }
  return undefined;
}
