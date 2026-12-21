// The tasks an agent's pane lists beside its chat: what it handed out and what it does itself, grouped by what they
// need — the person first, then what works, what waits in line, what is over. Only the computing; the pane draws it
// (components/NowPane.tsx). The Tasks page lists every task in the same groups (pages/Tasks.tsx).

import { listed } from "./task-path";

export interface AgentTask {
  id: string;
  agentId: string;
  status: string;
  updatedAt: string;
  kind?: string;
  parentConversationId?: string;
  parentTaskId?: string;
  feedId?: string;
  goalId?: string;
}

export type AgentTaskGroup = "needsYou" | "working" | "queued" | "over";
export const AGENT_TASK_GROUPS: readonly AgentTaskGroup[] = ["needsYou", "working", "queued", "over"];

/** How many finished tasks the pane shows before "show more". */
export const OVER_SHOWN = 5;

export function agentTaskGroup(status: string): AgentTaskGroup {
  if (status === "running") return "working";
  if (status === "queued") return "queued";
  if (status === "done" || status === "failed" || status === "cancelled") return "over";
  // A question, a card to approve, a pause, a break: the person's move.
  return "needsYou";
}

/**
 * The agent's tasks: those started from its dialog (`dialogId`) or from a task of its own, whoever works on them, and
 * those it works on itself, whoever started them. Not rows here: a short errand (its chat shows it thinking), a thread
 * with a teammate, a workflow step's own task, a channel's gathering run, and a session on one of its goals (the pane
 * shows those under "Now").
 */
export function agentTasks<T extends AgentTask>(tasks: readonly T[], agentId: string, dialogId?: string): T[] {
  const own = new Set(tasks.filter((x) => x.agentId === agentId).map((x) => x.id));
  return tasks.filter((x) => {
    if (!listed(x) || x.kind === "errand" || x.kind === "message" || x.feedId || x.goalId) return false;
    return x.agentId === agentId || (!!dialogId && x.parentConversationId === dialogId) || (!!x.parentTaskId && own.has(x.parentTaskId));
  });
}

/** The tasks by group, the latest change first in each. */
export function groupAgentTasks<T extends AgentTask>(tasks: readonly T[]): Record<AgentTaskGroup, T[]> {
  const out: Record<AgentTaskGroup, T[]> = { needsYou: [], working: [], queued: [], over: [] };
  for (const x of [...tasks].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))) out[agentTaskGroup(x.status)].push(x);
  return out;
}

/** What the agent's header button says about its tasks: how many are open, and whether one runs or waits for the person. */
export function agentTaskMark(tasks: readonly AgentTask[]): { open: number; working: boolean; needsYou: boolean } {
  let open = 0;
  let working = false;
  let needsYou = false;
  for (const x of tasks) {
    const g = agentTaskGroup(x.status);
    if (g === "over") continue;
    open++;
    if (g === "working") working = true;
    if (g === "needsYou") needsYou = true;
  }
  return { open, working, needsYou };
}
