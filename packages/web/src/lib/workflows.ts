// Project workflows in the interface, the pure part: how a stage and a task's run stand (the dots), which node needs
// the person, the failing lines of a log, what a proposed workflow changes (the builder's diff), the builder's edits
// (immutable: each returns a new workflow) and its undo history. The checks themselves are shared with the hub
// (@piomio/shared/workflows). Design: docs/superpowers/specs/2026-12-06-project-workflows-design.md.

import { MAX_NODES, MAX_STAGES, nodeThinks, shipDefaults, type JobRun, type ShipStep, type JobStatus, type Workflow, type WorkflowNode, type WorkflowNodeKind, type WorkflowProblem, type WorkflowRun, type WorkflowStage } from "@piomio/shared/workflows";

// ---------- how things stand ----------

/** A node's status in a run; a node the run has no job for yet is pending. */
export const jobStatus = (jobs: Record<string, JobRun> | undefined, id: string): JobStatus => jobs?.[id]?.status ?? "pending";

/**
 * A stage as one dot: red when a node failed (one allowed to fail does not count), amber when one waits for the
 * person, pulsing while any works, green once all are through, dimmed when all were skipped.
 */
export function stageStatus(stage: WorkflowStage, jobs: Record<string, JobRun> | undefined): JobStatus {
  const list = stage.nodes.map((n) => ({ s: jobStatus(jobs, n.id), allow: !!n.allowFailure }));
  if (!list.length) return "pending";
  if (list.some((x) => x.s === "failed" && !x.allow)) return "failed";
  if (list.some((x) => x.s === "waiting")) return "waiting";
  if (list.some((x) => x.s === "running")) return "running";
  const over = (x: { s: JobStatus }) => x.s === "passed" || x.s === "skipped" || x.s === "failed";
  if (list.every(over)) return list.every((x) => x.s === "skipped") ? "skipped" : "passed";
  // Some through, others not started: the stage is under way.
  return list.some(over) ? "running" : "pending";
}

/** Where a run is: the current stage (undefined once it is through) and how it stands. */
export function runPosition(run: WorkflowRun): { index: number; stage?: WorkflowStage; status: JobStatus; finished: boolean } {
  const finished = run.at >= run.stages.length;
  const index = Math.min(run.at, run.stages.length - 1);
  const stage = finished ? undefined : run.stages[run.at];
  if (!stage) return { index, finished, status: run.stages.length ? stageStatus(run.stages[index], run.jobs) : "pending" };
  const status = stageStatus(stage, run.jobs);
  // A stopped run waits for the person even if its jobs read otherwise.
  return { index, stage, finished, status: run.stopped && status !== "failed" ? "waiting" : status };
}

/**
 * The node whose panel opens first on a task's page: one that failed or waits for the person, else one at work in
 * the current stage, else the current stage's first, else (finished) the code node or the last.
 */
export function focusNode(run: WorkflowRun): string | undefined {
  const all = run.stages.flatMap((s) => s.nodes);
  const hot = all.find((n) => {
    const s = jobStatus(run.jobs, n.id);
    return (s === "failed" && !n.allowFailure) || s === "waiting";
  });
  if (hot) return hot.id;
  const stage = run.stages[run.at];
  if (stage) return (stage.nodes.find((n) => jobStatus(run.jobs, n.id) === "running") ?? stage.nodes[0])?.id;
  return (all.find((n) => n.kind === "code") ?? all.at(-1))?.id;
}

/**
 * A ship node of a task that read outside content waits for the person's yes on its card: only while it waits. The
 * job keeps the card's id after the answer (the hub reads it when a ship starts over), so the id alone says nothing.
 */
export function shipWaitsForYes(node: Pick<WorkflowNode, "kind">, job: Pick<JobRun, "status" | "approvalId"> | undefined): boolean {
  return node.kind === "ship" && !!job?.approvalId && job.status === "waiting";
}

/** How long a job took (or has been going), in whole seconds; undefined before it started. */
export function jobSeconds(job: JobRun | undefined, now = Date.now()): number | undefined {
  if (!job?.startedAt) return undefined;
  const start = Date.parse(job.startedAt);
  const end = job.endedAt ? Date.parse(job.endedAt) : now;
  if (!Number.isFinite(start) || !Number.isFinite(end)) return undefined;
  return Math.max(0, Math.round((end - start) / 1000));
}

/** "4s", "2m 05s", "1h 12m". */
export function shortDuration(sec: number): string {
  if (sec < 60) return `${sec}s`;
  if (sec < 3600) return `${Math.floor(sec / 60)}m ${String(sec % 60).padStart(2, "0")}s`;
  return `${Math.floor(sec / 3600)}h ${String(Math.floor((sec % 3600) / 60)).padStart(2, "0")}m`;
}

const FAILING = /(\berror\b|\berr!|\bfail(ed|ure|ing)?\b|✗|✖|×|\bpanic(ked)?\b|\bexception\b|\bassert(ion)?(error)?\b|\btraceback\b|exit code [1-9])/i;
const NOT_FAILING = /\b(0|no) (errors?|fail(ed|ures?)?)\b/i;

/** The lines of a log that say what went wrong (shown first, above the whole log), at most `max`, in order. */
export function failingLines(log: string | undefined, max = 30): string[] {
  if (!log) return [];
  const out: string[] = [];
  for (const line of log.split(/\r?\n/)) {
    const l = line.trimEnd();
    if (!l.trim() || !FAILING.test(l) || NOT_FAILING.test(l)) continue;
    if (out.at(-1) === l) continue;
    out.push(l);
    if (out.length >= max) break;
  }
  return out;
}

// ---------- what a proposal changes ----------

export type Mark = "added" | "removed" | "changed";
export interface DiffNode {
  node: WorkflowNode;
  mark?: Mark;
  /** What changed on a changed node ("thinking", "prompt", "stage"…). */
  fields?: string[];
}
export interface DiffStage {
  stage: WorkflowStage;
  mark?: Mark;
  nodes: DiffNode[];
}
export interface WorkflowDiff {
  /** The proposal's stages in order, with the removed ones (and removed nodes) where they were. */
  stages: DiffStage[];
  /** Name, description, rounds, default: what changed besides the stages. */
  meta: Array<"name" | "description" | "maxRounds" | "isDefault">;
  added: number;
  removed: number;
  changed: number;
}

const NODE_FIELDS: Array<keyof WorkflowNode> = ["kind", "title", "agent", "thinking", "prompt", "commands", "allowFailure", "onFail", "ship"];
const same = (a: unknown, b: unknown): boolean => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);

/** What `after` changes in `before`, node by node (by id). With no `before`, everything is added. */
export function diffWorkflows(before: Workflow | undefined, after: Workflow): WorkflowDiff {
  const oldStages = before?.stages ?? [];
  const oldNode = new Map<string, { node: WorkflowNode; stage: string }>();
  for (const s of oldStages) for (const n of s.nodes) oldNode.set(n.id, { node: n, stage: s.id });
  const newIds = new Set(after.stages.flatMap((s) => s.nodes.map((n) => n.id)));
  const newStageIds = new Set(after.stages.map((s) => s.id));
  let added = 0;
  let removed = 0;
  let changed = 0;

  const ghosts = (stageId: string): DiffNode[] =>
    (oldStages.find((s) => s.id === stageId)?.nodes ?? [])
      .filter((n) => !newIds.has(n.id))
      .map((n) => {
        removed++;
        return { node: n, mark: "removed" as const };
      });

  const kept: DiffStage[] = after.stages.map((s) => {
    const was = oldStages.find((o) => o.id === s.id);
    const nodes: DiffNode[] = s.nodes.map((n) => {
      const old = oldNode.get(n.id);
      if (!old) {
        added++;
        return { node: n, mark: "added" };
      }
      const fields: string[] = NODE_FIELDS.filter((f) => !same(old.node[f], n[f]));
      if (old.stage !== s.id) fields.push("stage");
      if (!fields.length) return { node: n };
      changed++;
      return { node: n, mark: "changed", fields };
    });
    const mark: Mark | undefined = !was ? "added" : (was.title ?? "") !== (s.title ?? "") ? "changed" : undefined;
    return { stage: s, mark, nodes: [...nodes, ...(was ? ghosts(s.id) : [])] };
  });

  // Removed stages go back where they were: after the stage that came before them and is still there.
  const out = [...kept];
  oldStages.forEach((s, i) => {
    if (newStageIds.has(s.id)) return;
    const prev = oldStages.slice(0, i).reverse().find((p) => newStageIds.has(p.id) || out.some((d) => d.stage.id === p.id));
    const at = prev ? out.findIndex((d) => d.stage.id === prev.id) + 1 : 0;
    // Nodes that moved to another stage are not removed: only those gone from the workflow show as ghosts.
    out.splice(at, 0, { stage: s, mark: "removed", nodes: ghosts(s.id) });
  });

  const meta: WorkflowDiff["meta"] = [];
  if (before) {
    if (before.name !== after.name) meta.push("name");
    if ((before.description ?? "") !== (after.description ?? "")) meta.push("description");
    if (before.maxRounds !== after.maxRounds) meta.push("maxRounds");
    if (!!before.isDefault !== !!after.isDefault) meta.push("isDefault");
  }
  return { stages: out, meta, added, removed, changed };
}

export const diffIsEmpty = (d: WorkflowDiff): boolean => !d.added && !d.removed && !d.changed && !d.meta.length && !d.stages.some((s) => s.mark);

// ---------- the builder's edits ----------

/** An id in the shape the hub accepts ([a-z0-9-], at most 32), not yet in `taken`. */
export function uniqueId(taken: Iterable<string>, base: string): string {
  const set = new Set(taken);
  const root =
    base
      .toLowerCase()
      .replace(/[^a-z0-9-]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 28) || "step";
  if (!set.has(root)) return root;
  for (let i = 2; ; i++) {
    const id = `${root}-${i}`;
    if (!set.has(id)) return id;
  }
}

const nodeIds = (w: Workflow) => w.stages.flatMap((s) => s.nodes.map((n) => n.id));
const stageIds = (w: Workflow) => w.stages.map((s) => s.id);
const RUN_FIRST = ["test", "typecheck", "lint", "build"];

export interface ProjectLike {
  run?: Record<string, string>;
  remote?: boolean;
}

/** A new node of a kind, with what it needs to be valid where that is known (a script's project commands, how to ship). */
export function newNode(w: Workflow, kind: WorkflowNodeKind, project?: ProjectLike, seed: Partial<Omit<WorkflowNode, "id" | "kind">> = {}): WorkflowNode {
  const node: WorkflowNode = { id: uniqueId(nodeIds(w), kind), kind };
  if (kind === "run") {
    const run = project?.run ?? {};
    const pick = RUN_FIRST.find((k) => run[k]) ?? Object.keys(run)[0];
    node.commands = pick ? [pick] : [];
  }
  if (kind === "ship") node.ship = shipDefaults(!!project?.remote);
  // What the person's words already settled (lib/step-words.ts): their instruction or name, commands, brain, delivery.
  return { ...node, ...seed };
}

/** A new stage holding one new node, put at `at` (0 = first). */
export function insertStage(w: Workflow, at: number, kind: WorkflowNodeKind, project?: ProjectLike, seed?: Partial<Omit<WorkflowNode, "id" | "kind">>): { workflow: Workflow; node: string } {
  const node = newNode(w, kind, project, seed);
  const stage: WorkflowStage = { id: uniqueId(stageIds(w), kind), nodes: [node] };
  const stages = [...w.stages];
  stages.splice(Math.max(0, Math.min(at, stages.length)), 0, stage);
  return { workflow: { ...w, stages }, node: node.id };
}

/** A new node in a stage, beside the ones there (they run in parallel). */
export function insertNode(w: Workflow, stage: number, kind: WorkflowNodeKind, project?: ProjectLike, seed?: Partial<Omit<WorkflowNode, "id" | "kind">>): { workflow: Workflow; node: string } {
  const node = newNode(w, kind, project, seed);
  return { workflow: { ...w, stages: w.stages.map((s, i) => (i === stage ? { ...s, nodes: [...s.nodes, node] } : s)) }, node: node.id };
}

/** Drops onFail marks that point at a stage no longer in the workflow. */
function dropDangling(w: Workflow): Workflow {
  const ids = new Set(stageIds(w));
  return {
    ...w,
    stages: w.stages.map((s) => ({
      ...s,
      nodes: s.nodes.map((n) => {
        if (!n.onFail || n.onFail === "stop" || ids.has(n.onFail)) return n;
        const { onFail: _gone, ...rest } = n;
        return rest;
      }),
    })),
  };
}

/** Removes a node; a stage left empty goes with it. */
export function removeNode(w: Workflow, id: string): Workflow {
  const stages = w.stages.map((s) => ({ ...s, nodes: s.nodes.filter((n) => n.id !== id) })).filter((s) => s.nodes.length);
  return dropDangling({ ...w, stages });
}

export function removeStage(w: Workflow, index: number): Workflow {
  return dropDangling({ ...w, stages: w.stages.filter((_, i) => i !== index) });
}

function move<T>(list: T[], from: number, to: number): T[] {
  const out = [...list];
  const [x] = out.splice(from, 1);
  out.splice(Math.max(0, Math.min(to, out.length)), 0, x);
  return out;
}

/** A stage to another place (`to` is its index after the move). */
export function moveStage(w: Workflow, from: number, to: number): Workflow {
  if (from === to || from < 0 || from >= w.stages.length) return w;
  return { ...w, stages: move(w.stages, from, to) };
}

/**
 * A node to another stage (or another place in its own): `index` is its place among the target stage's nodes after
 * the move. A stage it leaves empty goes.
 */
export function moveNode(w: Workflow, id: string, stage: number, index: number): Workflow {
  const from = w.stages.findIndex((s) => s.nodes.some((n) => n.id === id));
  if (from < 0 || stage < 0 || stage >= w.stages.length) return w;
  const node = w.stages[from].nodes.find((n) => n.id === id)!;
  const stages = w.stages.map((s) => ({ ...s, nodes: s.nodes.filter((n) => n.id !== id) }));
  const target = stages[stage];
  const nodes = [...target.nodes];
  nodes.splice(Math.max(0, Math.min(index, nodes.length)), 0, node);
  stages[stage] = { ...target, nodes };
  return dropDangling({ ...w, stages: stages.filter((s) => s.nodes.length) });
}

/** A node out into a stage of its own, put before the stage now at `at` (stages.length: at the end). */
export function splitNode(w: Workflow, id: string, at: number): Workflow {
  const from = w.stages.findIndex((s) => s.nodes.some((n) => n.id === id));
  if (from < 0) return w;
  const node = w.stages[from].nodes.find((n) => n.id === id)!;
  if (w.stages[from].nodes.length === 1) return moveStage(w, from, at > from ? at - 1 : at);
  const stage: WorkflowStage = { id: uniqueId(stageIds(w), node.kind), nodes: [node] };
  const stages = w.stages.map((s) => ({ ...s, nodes: s.nodes.filter((n) => n.id !== id) }));
  stages.splice(Math.max(0, Math.min(at, stages.length)), 0, stage);
  return { ...w, stages };
}

/** Changes a node; a field set to undefined (or "") goes. */
export function patchNode(w: Workflow, id: string, patch: Partial<WorkflowNode>): Workflow {
  return {
    ...w,
    stages: w.stages.map((s) => ({
      ...s,
      nodes: s.nodes.map((n) => {
        if (n.id !== id) return n;
        const next: Record<string, unknown> = { ...n, ...patch };
        for (const [k, v] of Object.entries(patch)) if (v === undefined || v === "") delete next[k];
        // A kind that thinks no more drops what only thinking kinds have; a kind change drops what was the old kind's.
        if (patch.kind && patch.kind !== n.kind) {
          if (!nodeThinks(patch.kind)) for (const k of ["agent", "thinking", "prompt"]) delete next[k];
          if (patch.kind !== "run") delete next.commands;
          if (patch.kind !== "ship") delete next.ship;
        }
        return next as unknown as WorkflowNode;
      }),
    })),
  };
}

export function patchStage(w: Workflow, index: number, patch: Partial<Pick<WorkflowStage, "title">>): Workflow {
  return {
    ...w,
    stages: w.stages.map((s, i) => {
      if (i !== index) return s;
      const next = { ...s, ...patch };
      if (!patch.title?.trim()) delete next.title;
      return next;
    }),
  };
}

/** A workflow to start from with nothing: the agent codes. */
export function blankWorkflow(name: string): Workflow {
  return { id: "", name, maxRounds: 3, stages: [{ id: "code", nodes: [{ id: "code", kind: "code" }] }] };
}

/** What goes to the hub: trimmed words, no empty fields, no blank commands. */
export function cleanWorkflow(w: Workflow): Workflow {
  const text = (s: string | undefined) => s?.trim() || undefined;
  const out: Workflow = {
    ...w,
    name: w.name.trim(),
    stages: w.stages.map((s) => {
      const stage: WorkflowStage = { id: s.id, nodes: [] };
      if (text(s.title)) stage.title = text(s.title);
      stage.nodes = s.nodes.map((n) => {
        const node: Record<string, unknown> = { ...n, title: text(n.title), prompt: text(n.prompt), agent: text(n.agent) };
        if (n.commands) node.commands = n.commands.map((c) => c.trim()).filter(Boolean);
        if (n.thinking) {
          const th = Object.fromEntries(Object.entries(n.thinking).filter(([, v]) => v !== undefined && v !== ""));
          node.thinking = Object.keys(th).length ? th : undefined;
        }
        if (!n.allowFailure) node.allowFailure = undefined;
        for (const k of Object.keys(node)) if (node[k] === undefined) delete node[k];
        return node as unknown as WorkflowNode;
      });
      return stage;
    }),
  };
  if (!text(w.description)) delete out.description;
  else out.description = text(w.description);
  return out;
}

export const canAddStage = (w: Workflow): boolean => w.stages.length < MAX_STAGES;
export const canAddNode = (s: WorkflowStage): boolean => s.nodes.length < MAX_NODES;
/** Ship stands alone in its stage: no parallel node beside it, and it joins no stage with others. */
export const aloneKind = (k: WorkflowNodeKind): boolean => k === "ship";

/**
 * A ship node's steps as its progress line shows them: the run's own once it reports them, else the ones its options
 * mean (commit, then push and PR, CI, merge), each pending.
 */
export function shipSteps(node: WorkflowNode, job: JobRun | undefined, remote: boolean): ShipStep[] {
  if (job?.steps?.length) return job.steps;
  const o = node.ship ?? shipDefaults(remote);
  const ids: ShipStep["id"][] = ["commit"];
  if (o.pr) ids.push("push", "pr");
  if (o.pr && o.waitCi) ids.push("ci");
  if (o.merge) ids.push("merge");
  return ids.map((id) => ({ id, status: "pending" }));
}

/** The problems that belong to a stage (its own, not its nodes'), or to one node. */
export function problemsOf(list: readonly WorkflowProblem[], stage: string, node?: string): WorkflowProblem[] {
  return list.filter((p) => p.stage === stage && (node === undefined ? p.node === undefined : p.node === node));
}

// ---------- cost ----------

/** "$0.42", "<$0.01", or "38k tok" when only tokens are known; undefined when nothing is. */
export function formatCost(cost: JobRun["cost"] | undefined): string | undefined {
  if (!cost) return undefined;
  if (cost.usd !== undefined) return cost.usd > 0 && cost.usd < 0.01 ? "<$0.01" : "$" + cost.usd.toFixed(2);
  if (cost.tokens !== undefined) return cost.tokens >= 1000 ? Math.round(cost.tokens / 1000) + "k tok" : cost.tokens + " tok";
  return undefined;
}

/** A run's cost so far: dollars where known, tokens beside them. */
export function totalCost(jobs: Record<string, JobRun> | undefined): JobRun["cost"] | undefined {
  let usd: number | undefined;
  let tokens: number | undefined;
  for (const j of Object.values(jobs ?? {})) {
    if (j.cost?.usd !== undefined) usd = (usd ?? 0) + j.cost.usd;
    if (j.cost?.tokens !== undefined) tokens = (tokens ?? 0) + j.cost.tokens;
  }
  if (usd === undefined && tokens === undefined) return undefined;
  return { ...(usd !== undefined ? { usd } : {}), ...(tokens !== undefined ? { tokens } : {}) };
}

// ---------- undo ----------

export interface History<T> {
  past: T[];
  present: T;
  future: T[];
  /** The kind of the last edit: typing in the same field joins one step. */
  last?: string;
}

export const historyOf = <T>(present: T): History<T> => ({ past: [], present, future: [] });

/** A new state; `coalesce` joins it to the previous step when that was the same kind of edit (typing in one field). */
export function commit<T>(h: History<T>, next: T, coalesce?: string, limit = 100): History<T> {
  if (Object.is(next, h.present)) return h;
  if (coalesce && h.last === coalesce) return { ...h, present: next, future: [] };
  return { past: [...h.past, h.present].slice(-limit), present: next, future: [], last: coalesce };
}

export function undo<T>(h: History<T>): History<T> {
  if (!h.past.length) return h;
  return { past: h.past.slice(0, -1), present: h.past.at(-1)!, future: [h.present, ...h.future] };
}

export function redo<T>(h: History<T>): History<T> {
  if (!h.future.length) return h;
  return { past: [...h.past, h.present], present: h.future[0], future: h.future.slice(1) };
}
