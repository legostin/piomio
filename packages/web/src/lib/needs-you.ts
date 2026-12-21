// What a project task's page lists under "Needs you", the part that only computes: the task's open choices, what
// "done" means for it, its budget and the other tasks that change the same files, as rows. A row asks when the task
// waits for the person's word on it; the others only tell. The page draws them (pages/projects/workflows/Decisions.tsx).

import { openDecisions, unproven, type WorkflowRun } from "@piomio/shared/workflows";
import { totalCost } from "./workflows";

export type NeedKind = "decisions" | "criteria" | "budget" | "overlap";

/** The rows' order while none of them asks. */
export const NEED_KINDS: readonly NeedKind[] = ["decisions", "criteria", "budget", "overlap"];

export interface Need {
  kind: NeedKind;
  /** The task waits for the person's answer here. */
  asks: boolean;
}

export interface NeedTask {
  status: string;
  flow?: WorkflowRun;
}

const over = (status: string) => status === "done" || status === "cancelled";

/**
 * A task's budget as its row shows it: what it may spend, what is gone, and whether it stopped at the cap and waits.
 * Nothing when neither the task nor its project (`projectUsd`: the project's cap for each task) has a budget.
 */
export function budgetState(task: NeedTask, projectUsd?: number): { cap: number; spent: number; paused: boolean } | undefined {
  const run = task.flow;
  if (!run) return undefined;
  const b = run.budget;
  const base = b?.usd ?? projectUsd;
  if (!base && !b?.paused) return undefined;
  const cap = b?.paused && b.cap ? b.cap : (base ?? 0) + (b?.extended ?? 0);
  if (!cap) return undefined;
  const spent = b?.paused && b.spent !== undefined ? b.spent : (totalCost(run.jobs)?.usd ?? 0);
  return { cap, spent, paused: !!b?.paused && !over(task.status) };
}

/**
 * The rows of "Needs you" for a task, the asking ones first; empty when there is nothing to list (the block is not
 * shown then). `only`: the kinds a place lists (a review's page: the choices and what done means).
 */
export function needs(task: NeedTask, projectUsd?: number, only: readonly NeedKind[] = NEED_KINDS): Need[] {
  const run = task.flow;
  if (!run) return [];
  const held = !!run.held;
  const has: Record<NeedKind, Need | undefined> = {
    decisions: openDecisions(run).length ? { kind: "decisions", asks: held } : undefined,
    criteria: run.criteria?.length ? { kind: "criteria", asks: held && unproven(run).length > 0 } : undefined,
    budget: ((b) => (b ? { kind: "budget" as const, asks: b.paused } : undefined))(budgetState(task, projectUsd)),
    // An overlap only tells: the hub holds nothing back for it.
    overlap: run.overlap?.length && !over(task.status) ? { kind: "overlap", asks: false } : undefined,
  };
  const rows = NEED_KINDS.filter((k) => only.includes(k)).flatMap((k) => (has[k] ? [has[k]] : []));
  return [...rows.filter((r) => r.asks), ...rows.filter((r) => !r.asks)];
}
