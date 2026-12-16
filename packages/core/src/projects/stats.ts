// How a project's work went (GET /api/projects/:id/stats, project_stats, the block inside project_info): read from what
// its tasks already keep, with no table of its own. A task's flow has each node's latest attempt (status, attempts,
// cost, times), its rework rounds, the ledger of where its time went and the person's answers to the coder's choices;
// the spend rows say which brain and model a run's turns really used. Only what those support is counted:
// - a node's earlier attempts keep no times, so a duration is an attempt's (each run's latest);
// - a model is named only when every turn of a run's conversation had the same one (spend rows live 90 days: older
//   runs are a row by agent alone);
// - tasks that were cancelled or are still at work are counted and not measured.

import type { FailureClass, JobRun, ProjectStats, ProjectStatsRow, Task, WorkflowNode } from "@piomio/shared";
import { parseBrainRef, PROJECT_STATS_DAYS, PROJECT_STATS_MAX_DAYS, PROJECT_STATS_MIN_TASKS } from "@piomio/shared";
import type { Store } from "../store.ts";

const DAY_MS = 24 * 60 * 60_000;
/** The rows an agent reads in the advice (the tool lists more). */
const ADVICE_ROWS = 5;
const TEXT_ROWS = 20;
const KINDS: ProjectStatsRow["kind"][] = ["code", "review", "agent"];

export interface StatsDeps {
  store: Pick<Store, "projectTasks" | "getTask" | "db">;
  agents: { get(id: string): { name: string } | undefined };
}

/** The days to look back at: a whole number from 1 to PROJECT_STATS_MAX_DAYS, PROJECT_STATS_DAYS when none is given. */
export function statsDays(v: unknown): number {
  const n = Math.floor(Number(v));
  if (v === undefined || v === null || v === "" || !Number.isFinite(n) || n < 1) return PROJECT_STATS_DAYS;
  return Math.min(n, PROJECT_STATS_MAX_DAYS);
}

const time = (iso: string | undefined): number => (iso ? Date.parse(iso) : NaN);

/** When a task ended: a done one with its last node, the rest with their last change. */
function endOf(t: Task): number {
  const ends = t.status === "done" && t.flow ? Object.values(t.flow.jobs).map((j) => time(j.endedAt)).filter(Number.isFinite) : [];
  return ends.length ? Math.max(...ends) : time(t.updatedAt);
}

function median(list: number[]): number | undefined {
  if (!list.length) return undefined;
  const s = [...list].sort((a, b) => a - b);
  const mid = s.length >> 1;
  return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
}

const cents = (n: number) => Math.round(n * 1e4) / 1e4;

/** What a task's nodes spent, in dollars; undefined when none of them carries any. */
function taskUsd(t: Task): number | undefined {
  const costs = Object.values(t.flow?.jobs ?? {}).flatMap((j) => (typeof j.cost?.usd === "number" ? [j.cost.usd] : []));
  return costs.length ? costs.reduce((a, b) => a + b, 0) : undefined;
}

export function projectStats(d: StatsDeps, projectId: string, o: { days?: number; now?: Date } = {}): ProjectStats {
  const days = statsDays(o.days);
  const now = (o.now ?? new Date()).getTime();
  const since = now - days * DAY_MS;
  const all = d.store.projectTasks(projectId).filter((t) => t.kind !== "stage");
  const ended = (status: Task["status"]) => all.filter((t) => t.status === status && endOf(t) >= since);
  const done = ended("done");
  const failed = ended("failed");
  const finished = [...done, ...failed];

  const flows = done.flatMap((t) => (t.flow ? [t.flow] : []));
  const took = median(done.map((t) => endOf(t) - time(t.createdAt)).filter((ms) => Number.isFinite(ms) && ms >= 0));
  const costs = done.flatMap((t) => taskUsd(t) ?? []);
  const ledgers = finished.flatMap((t) => (t.flow?.ledger ? [t.flow.ledger] : []));
  const answers = finished.flatMap((t) => t.flow?.decisions ?? []);

  const rows = statsRows(d, finished);
  const stats: ProjectStats = {
    projectId,
    days,
    since: new Date(since).toISOString(),
    tasks: { done: done.length, failed: failed.length, cancelled: ended("cancelled").length, atWork: all.filter((t) => !["done", "failed", "cancelled"].includes(t.status)).length },
    finished: finished.length,
    enough: finished.length >= PROJECT_STATS_MIN_TASKS,
    ...(took !== undefined ? { medianMs: Math.round(took) } : {}),
    ...(flows.length
      ? { avgRounds: Math.round((flows.reduce((a, f) => a + (f.round || 0), 0) / flows.length) * 100) / 100, noRework: Math.round((flows.filter((f) => !f.round).length / flows.length) * 1e4) / 1e4 }
      : {}),
    ...(costs.length ? { cost: { totalUsd: cents(costs.reduce((a, b) => a + b, 0)), medianUsd: cents(median(costs)!), tasks: costs.length } } : {}),
    ...(ledgers.length
      ? { time: { workMs: ledgers.reduce((a, l) => a + (l.workMs || 0), 0), personMs: ledgers.reduce((a, l) => a + (l.personMs || 0), 0), aheadMs: ledgers.reduce((a, l) => a + (l.aheadMs || 0), 0), tasks: ledgers.length } }
      : {}),
    decisions: { confirmed: answers.filter((x) => x.outcome === "confirmed").length, changed: answers.filter((x) => x.outcome === "changed").length },
    rows,
    advice: "",
    ...(finished.some((t) => t.flow?.tally || taskUsd(t) !== undefined) ? { rework: reworkOf(finished) } : {}),
  };
  if (stats.enough) stats.advice = [...summaryLines(stats), ...rows.slice(0, ADVICE_ROWS).map(rowLine)].join("\n");
  return stats;
}

const CLASSES: FailureClass[] = ["conflict", "environment", "flake", "defect", "dispute"];

/** How finished tasks' failures went (their flows' tallies) and the node spend that went to attempts after the first. */
function reworkOf(finished: Task[]): NonNullable<ProjectStats["rework"]> {
  const byClass = Object.fromEntries(CLASSES.map((c) => [c, 0])) as Record<FailureClass, number>;
  let kept = 0;
  let yesKept = 0;
  let yesAsked = 0;
  const flaky = new Map<string, number>();
  let spent = 0;
  let again = 0;
  for (const t of finished) {
    const tally = t.flow?.tally;
    if (tally) {
      for (const c of CLASSES) byClass[c] += tally[c] ?? 0;
      kept += tally.kept ?? 0;
      yesKept += tally.yesKept ?? 0;
      yesAsked += tally.yesAsked ?? 0;
      for (const name of new Set(tally.flaky ?? [])) flaky.set(name, (flaky.get(name) ?? 0) + 1);
    }
    // A job's attempts keep one cost between them: split evenly, all but the first share are repeats.
    for (const j of Object.values(t.flow?.jobs ?? {})) {
      const usd = j.cost?.usd;
      if (typeof usd !== "number" || !(j.attempts > 0)) continue;
      spent += usd;
      again += (usd * (j.attempts - 1)) / j.attempts;
    }
  }
  return {
    byClass,
    kept,
    yesKept,
    yesAsked,
    flaky: [...flaky].map(([name, n]) => ({ name, n })).sort((a, b) => b.n - a.n || a.name.localeCompare(b.name)),
    ...(spent > 0 ? { repeatShare: Math.round((again / spent) * 1e6) / 1e6 } : {}),
  };
}

/** Checks that flaked in at least two of a project's tasks over the last PROJECT_STATS_DAYS: a red there runs again first. */
export function projectFlaky(d: Pick<StatsDeps, "store">, projectId: string, o: { now?: Date } = {}): string[] {
  const since = (o.now ?? new Date()).getTime() - PROJECT_STATS_DAYS * DAY_MS;
  const finished = d.store.projectTasks(projectId).filter((t) => t.kind !== "stage" && (t.status === "done" || t.status === "failed") && endOf(t) >= since);
  return reworkOf(finished).flaky.filter((x) => x.n >= 2).map((x) => x.name);
}

interface Acc {
  row: Pick<ProjectStatsRow, "kind" | "agentId" | "agentName" | "brain" | "model">;
  runs: number;
  firstPass: number;
  usd: number[];
  ms: number[];
}

/** The rows: each thinking node of each finished task that ran and came to an end, by its kind and who ran it. */
function statsRows(d: StatsDeps, tasks: Task[]): ProjectStatsRow[] {
  const spend = d.store.db.prepare("select brain_ref, model from spend where conversation_id = ? group by brain_ref, model");
  const ranOn = new Map<string, { brain?: string; model?: string }>();
  /** The brain and model every turn of a conversation ran on, as far as they agree. */
  const ranOnOf = (conversationId: string | undefined): { brain?: string; model?: string } => {
    if (!conversationId) return {};
    let v = ranOn.get(conversationId);
    if (!v) {
      const groups = spend.all(conversationId) as Array<{ brain_ref: string; model: string | null }>;
      const brains = new Set(groups.map((g) => parseBrainRef(g.brain_ref).brainId));
      const models = new Set(groups.map((g) => g.model));
      const brain = brains.size === 1 ? [...brains][0] : undefined;
      const model = brain && models.size === 1 ? ([...models][0] ?? undefined) : undefined;
      v = { ...(brain ? { brain } : {}), ...(model ? { model } : {}) };
      ranOn.set(conversationId, v);
    }
    return v;
  };
  /** Who ran a node: the task's own agent and conversation for code; the node's task for a review or an agent node. */
  const whoOf = (task: Task, node: WorkflowNode, job: JobRun): { agentId: string; conversationId?: string } => {
    if (node.kind === "code") return { agentId: task.agentId, conversationId: task.conversationId };
    const child = job.taskId ? d.store.getTask(job.taskId) : undefined;
    if (child) return { agentId: child.agentId, conversationId: child.conversationId };
    return { agentId: node.agent && d.agents.get(node.agent) ? node.agent : task.agentId };
  };

  const acc = new Map<string, Acc>();
  for (const task of tasks) {
    const f = task.flow;
    if (!f) continue;
    for (const node of f.stages.flatMap((s) => s.nodes)) {
      const kind = KINDS.find((k) => k === node.kind);
      const job = f.jobs[node.id];
      if (!kind || !job || job.attempts < 1 || (job.status !== "passed" && job.status !== "failed")) continue;
      const who = whoOf(task, node, job);
      const on = ranOnOf(who.conversationId);
      const key = [kind, who.agentId, on.brain ?? "", on.model ?? ""].join("\n");
      let a = acc.get(key);
      if (!a) {
        a = { row: { kind, agentId: who.agentId, agentName: d.agents.get(who.agentId)?.name ?? who.agentId, ...on }, runs: 0, firstPass: 0, usd: [], ms: [] };
        acc.set(key, a);
      }
      a.runs++;
      if (job.status === "passed" && job.attempts === 1) a.firstPass++;
      if (typeof job.cost?.usd === "number") a.usd.push(job.cost.usd);
      const ms = time(job.endedAt) - time(job.startedAt);
      if (Number.isFinite(ms) && ms >= 0) a.ms.push(ms);
    }
  }
  const avg = (list: number[]) => list.reduce((x, y) => x + y, 0) / list.length;
  return [...acc.values()]
    .map(
      (a): ProjectStatsRow => ({
        ...a.row,
        runs: a.runs,
        firstPass: a.firstPass,
        share: Math.round((a.firstPass / a.runs) * 1e4) / 1e4,
        ...(a.usd.length ? { avgUsd: cents(avg(a.usd)) } : {}),
        ...(a.ms.length ? { avgAttemptMs: Math.round(avg(a.ms)) } : {}),
      }),
    )
    .sort((a, b) => b.runs - a.runs || KINDS.indexOf(a.kind) - KINDS.indexOf(b.kind) || a.agentName.localeCompare(b.agentName));
}

// ---------- for the model ----------

const usd = (n: number) => (n >= 0.005 ? `$${n.toFixed(2)}` : n > 0 ? "<$0.01" : "$0");
const pct = (x: number) => `${Math.round(x * 100)}%`;
const count = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** "45s", "14m", "3h 20m". */
function span(ms: number): string {
  const s = Math.round(ms / 1000);
  if (s < 60) return `${s}s`;
  const m = Math.round(s / 60);
  if (m < 60) return `${m}m`;
  return m % 60 ? `${Math.floor(m / 60)}h ${m % 60}m` : `${m / 60}h`;
}

const FIRST_PASS: Record<ProjectStatsRow["kind"], string> = { code: "never sent back or retried", review: "approved at the first look", agent: "passed at the first attempt" };
const KIND_NAME: Record<ProjectStatsRow["kind"], string> = { code: "Code", review: "Review", agent: "Agent node" };

/** "Code by Leo (claude-code, opus): 12 runs, 9 never sent back or retried (75%), $0.84 a run on average, 14m an attempt." */
function rowLine(r: ProjectStatsRow): string {
  const on = [r.brain, r.model].filter(Boolean).join(", ");
  return (
    `${KIND_NAME[r.kind]} by ${r.agentName}${on ? ` (${on})` : ""}: ${count(r.runs, "run")}, ${r.firstPass} ${FIRST_PASS[r.kind]} (${pct(r.share)})` +
    `${r.avgUsd !== undefined ? `, ${usd(r.avgUsd)} a run on average` : ""}${r.avgAttemptMs !== undefined ? `, ${span(r.avgAttemptMs)} an attempt` : ""}.`
  );
}

/** The totals in up to three lines: the tasks, how the done ones went, where the time went. */
function summaryLines(s: ProjectStats): string[] {
  const out = [`${count(s.finished, "task")} finished in the last ${count(s.days, "day")}: ${s.tasks.done} done, ${s.tasks.failed} failed.`];
  if (s.tasks.done) {
    const bits = [
      ...(s.noRework !== undefined && s.avgRounds !== undefined ? [`${pct(s.noRework)} needed no rework (${s.avgRounds.toFixed(1)} rework rounds a task on average)`] : []),
      ...(s.medianMs !== undefined ? [`the median one took ${span(s.medianMs)} from start to done`] : []),
      ...(s.cost ? [`the median one cost ${usd(s.cost.medianUsd)} (${usd(s.cost.totalUsd)} in all${s.cost.tasks < s.tasks.done ? `, known for ${s.cost.tasks} of them` : ""})`] : []),
    ];
    if (bits.length) out.push(`Of the done ones: ${bits.join("; ")}.`);
  }
  const asked = s.decisions.confirmed + s.decisions.changed;
  const last = [
    ...(s.time ? [`Time: ${span(s.time.workMs)} at work, ${span(s.time.personMs)} waiting for the person.`] : []),
    ...(asked ? [`Choices the coders left to the person: ${s.decisions.confirmed} confirmed as assumed, ${s.decisions.changed} changed.`] : []),
  ];
  // How failures went joins the last line: the advice stays at three lines of totals.
  const r = s.rework;
  if (r) {
    const failures = [
      ...(r.byClass.defect ? [`${r.byClass.defect} the code's own`] : []),
      ...(r.byClass.conflict ? [`${r.byClass.conflict} merge conflicts with the base`] : []),
      ...(r.byClass.environment ? [`${r.byClass.environment} the computer's`] : []),
      ...(r.byClass.flake ? [`${r.byClass.flake} flaky checks`] : []),
      ...(r.byClass.dispute ? [`${r.byClass.dispute} disputes the person settled`] : []),
    ];
    const bits = [
      ...(failures.length ? [`Failures: ${failures.join(", ")}.`] : []),
      ...(r.kept ? [`${count(r.kept, "passed check")} kept on the way back (nothing it looks at changed).`] : []),
      ...(r.yesKept || r.yesAsked ? [`The person's OK held across a fix ${r.yesKept} times and was asked again ${r.yesAsked} times.`] : []),
      ...(r.flaky.length ? [`Flaky here: ${r.flaky.slice(0, 5).map((x) => `${x.name} (${count(x.n, "task")})`).join(", ")}.`] : []),
      ...(r.repeatShare !== undefined && r.repeatShare > 0 ? [`About ${pct(r.repeatShare)} of the node spend went to repeated attempts.`] : []),
    ];
    last.push(...bits);
  }
  if (last.length) out.push(last.join(" "));
  return out;
}

/** project_stats' answer: the totals, then the advice with every row, or that there is not enough history yet. */
export function statsText(s: ProjectStats, projectName: string): string {
  const head = [
    `How the work on “${projectName}” went in the last ${count(s.days, "day")} (since ${s.since.slice(0, 10)}).`,
    `Tasks: ${s.tasks.done} done, ${s.tasks.failed} failed, ${s.tasks.cancelled} cancelled in that time; ${s.tasks.atWork} not finished yet.`,
  ];
  if (!s.enough) return [...head, `Not enough history yet: ${count(s.finished, "finished task")}, and the numbers start at ${PROJECT_STATS_MIN_TASKS}.`].join("\n");
  return [
    ...head,
    ...summaryLines(s).slice(1),
    ...(s.rows.length ? ["By who ran what (a run is a node in one finished task, with all its attempts):", ...s.rows.slice(0, TEXT_ROWS).map((r) => `- ${rowLine(r)}`)] : []),
    "Dollars are an API-price equivalent, not what a subscription bills. A brain and model are named only when every turn of a run used the same ones; cancelled tasks are counted and not measured.",
  ].join("\n");
}
