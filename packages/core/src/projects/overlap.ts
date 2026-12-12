// Which open tasks of a project change the same files, from their real diffs: each task works in its own worktree,
// and without this they find out at merge time. For every open task with a worktree on the hub's own computer the hub
// keeps the files its branch changed against its base, committed or not (per repository in a project of many, the
// repository's path first). It looks again when a turn or a commit of the task ends, when the task changes, and at
// most every 20 s while it runs; git only reads here, with no hooks. Two tasks that share a file get each other in
// `flow.overlap`, and each task's agent reads so once: in its running turn when its brain takes input, else with its
// next turn. `shipOrder` says who of them ships first.

import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import type { FlowOverlap, Project, Task, WorkflowRun } from "@piomio/shared";
import { repoStatus } from "@piomio/shared/repo";
import type { Store } from "../store.ts";
import type { Projects } from "./index.ts";

/** A task that runs is looked at no more often than this. */
export const OVERLAP_EVERY_MS = 20_000;
/** The shared files one pair of tasks keeps in the flow. */
export const OVERLAP_FILES = 200;
/** The files a line for an agent names; the rest is a count. */
const TOLD_FILES = 10;

const OPEN = ["queued", "running", "paused", "waiting_approval", "waiting_input", "interrupted"];
const NO_HOOKS = process.platform === "win32" ? "NUL" : "/dev/null";

export interface OverlapHost {
  store: Store;
  /** The workflow engine's own queue for the task: a change of its flow here never falls between two of the engine's. */
  lock<T>(taskId: string, fn: () => T): Promise<T>;
  /** The line joins the turn the task's agent is in, when its brain takes input mid-turn. False: it waits for its next turn. */
  steer(task: Task, text: string): Promise<boolean>;
}

/** The files a worktree's branch changed against `base`: what it committed since it left the base, and what is not committed. */
export async function changedFiles(worktree: string, base: string): Promise<string[]> {
  if (!/^[A-Za-z0-9._/-]{1,200}$/.test(base) || base.startsWith("-") || base.includes("..")) throw new Error(`bad branch name: ${base}`);
  const committed = await new Promise<string>((resolve, reject) => {
    execFile(
      "git",
      ["-c", `core.hooksPath=${NO_HOOKS}`, "-c", "core.fsmonitor=false", "diff", "--name-only", "-z", "--no-renames", "--no-ext-diff", "--no-textconv", `${base}...HEAD`, "--"],
      { cwd: worktree, encoding: "utf8", maxBuffer: 16 * 1024 * 1024, timeout: 30_000, env: { ...process.env, GIT_TERMINAL_PROMPT: "0", GIT_OPTIONAL_LOCKS: "0", LC_ALL: "C" } },
      (error, stdout, stderr) => (error ? reject(new Error(`git diff: ${(stderr || error.message).trim()}`)) : resolve(stdout)),
    );
  });
  const loose = (await repoStatus(worktree)).files.map((f) => f.path);
  return [...new Set([...committed.split("\0"), ...loose].filter(Boolean))].sort();
}

/** The line a task's agent reads about the tasks that change its files. */
export function overlapLine(others: Array<{ id: string; title: string; files: string[] }>): string {
  return others
    .map((o) => {
      const more = o.files.length - TOLD_FILES;
      return `[System] Task “${o.title}” (${o.id}) is changing the same files: ${o.files.slice(0, TOLD_FILES).join(", ")}${more > 0 ? ` and ${more} more` : ""}. Keep your change to these files minimal, or coordinate through your starter.`;
    })
    .join("\n");
}

const samePairs = (a: FlowOverlap[], b: FlowOverlap[]): boolean => a.length === b.length && a.every((x, i) => x.taskId === b[i].taskId && x.files.length === b[i].files.length && x.files.every((f, j) => f === b[i].files[j]));

export class Overlaps {
  private readonly projects: Projects;
  private h?: OverlapHost;
  /** By task: the files it changed when the hub last looked (none kept for a task with nothing to read here). */
  private readonly seen = new Map<string, { project: string; files: Set<string> }>();
  /** By task: when the hub last looked. */
  private readonly lookedAt = new Map<string, number>();
  /** Looks under way, by task: one at a time. */
  private readonly looking = new Map<string, Promise<void>>();
  /** A forced look asked for while one was running: the look after it, which callers wait for. */
  private readonly again = new Map<string, Promise<void>>();
  /** Each project's flows are brought up to date one after the other. */
  private readonly settling = new Map<string, Promise<void>>();

  constructor(projects: Projects) {
    this.projects = projects;
  }

  /** The runner gives what only it has (the tasks, the engine's queue, a way into a running turn); nothing is looked at before. */
  attach(h: OverlapHost): void {
    this.h = h;
    h.store.bus.on("task.updated", (task: Task) => {
      if (!task?.projectId || task.kind === "stage") return;
      // A node ended, a status changed: a look, unless one was taken a moment ago.
      if (OPEN.includes(task.status) && task.worktree) return void this.touch(task.id).catch(() => {});
      // Ended, or its worktree went (merged): the others share nothing with it any more.
      this.lookedAt.delete(task.id);
      if (this.seen.delete(task.id) || task.flow?.overlap?.length) void this.settle(task.projectId).catch(() => {});
    });
  }

  /** The project task a look is about: the task itself, or the one a stage task works for (in its worktree). */
  private owner(taskId: string): Task | undefined {
    const task = this.h?.store.getTask(taskId);
    const own = task?.kind === "stage" && task.parentTaskId ? this.h?.store.getTask(task.parentTaskId) : task;
    return own?.projectId && own.kind !== "stage" ? own : undefined;
  }

  /**
   * Looks at the task's files again. `force`: now, whenever the last look was (a turn or a commit of it just ended);
   * otherwise only when the last look is older than OVERLAP_EVERY_MS. Never throws: a worktree that went away is
   * a task with no files.
   */
  touch(taskId: string, o: { force?: boolean } = {}): Promise<void> {
    const own = this.owner(taskId);
    if (!own) return Promise.resolve();
    const going = this.looking.get(own.id);
    if (going) {
      if (!o.force) return going;
      // The look that runs may have read the files before what just changed: the caller's is the one after it.
      let next = this.again.get(own.id);
      if (!next) {
        next = going.then(() => {
          this.again.delete(own.id);
          return this.touch(own.id, { force: true });
        });
        this.again.set(own.id, next);
      }
      return next;
    }
    if (!o.force && Date.now() - (this.lookedAt.get(own.id) ?? 0) < OVERLAP_EVERY_MS) return Promise.resolve();
    const look = this.look(own.id)
      .catch(() => {})
      .finally(() => {
        this.looking.delete(own.id);
      });
    this.looking.set(own.id, look);
    return look;
  }

  /** The tasks that run now get a look each (the runner's timer): each at most every OVERLAP_EVERY_MS. */
  sweep(): void {
    if (!this.h) return;
    const rows = this.h.store.db
      .prepare("select id from tasks where project_id is not null and status = 'running' and worktree is not null and (kind is null or kind != 'stage')")
      .all() as Array<{ id: string }>;
    for (const r of rows) void this.touch(r.id);
  }

  /** Every open task of the project is looked at (those not looked at a moment ago): for a page that shows the overlaps. */
  async refresh(projectId: string): Promise<void> {
    await Promise.all(this.open(projectId).map((t) => this.touch(t.id)));
  }

  private open(projectId: string): Task[] {
    if (!this.h) return [];
    const rows = this.h.store.db
      .prepare(`select id from tasks where project_id = ? and worktree is not null and (kind is null or kind != 'stage') and status in (${OPEN.map(() => "?").join(",")}) order by created_at, rowid`)
      .all(projectId, ...OPEN) as Array<{ id: string }>;
    return rows.flatMap((r) => this.h!.store.getTask(r.id) ?? []);
  }

  private async look(taskId: string): Promise<void> {
    const task = this.owner(taskId);
    if (!task?.projectId) return;
    const p = this.projects.get(task.projectId);
    const files = p && OPEN.includes(task.status) ? await this.files(task, p) : undefined;
    this.lookedAt.set(task.id, Date.now());
    if (files) this.seen.set(task.id, { project: task.projectId, files });
    else this.seen.delete(task.id);
    await this.settle(task.projectId);
  }

  /** What the task changed, in each of its repositories. Undefined: nothing to read here (no worktree on this computer). */
  private async files(task: Task, p: Project): Promise<Set<string> | undefined> {
    if (!task.worktree || !this.projects.isLocal(p) || !existsSync(task.worktree)) return undefined;
    const views = this.projects.perRepo(task, p);
    const out = new Set<string>();
    let read = false;
    for (const v of views) {
      if (!existsSync(v.task.worktree!)) continue;
      let names: string[];
      try {
        names = await changedFiles(v.task.worktree!, v.r.baseBranch);
      } catch {
        // Its worktree went while git read it, or its base is gone: nothing known of this repository.
        continue;
      }
      read = true;
      // Another repository's folder inside this one is that repository's to report.
      const nested = views.flatMap((x) => (x === v ? [] : v.r.path === "." ? [x.r.path] : x.r.path.startsWith(`${v.r.path}/`) ? [x.r.path.slice(v.r.path.length + 1)] : []));
      for (const raw of names) {
        const name = raw.replace(/\/+$/, "");
        if (nested.some((n) => name === n || name.startsWith(`${n}/`))) continue;
        out.add(v.r.path === "." ? name : `${v.r.path}/${name}`);
      }
    }
    return read ? out : undefined;
  }

  /** The project's open tasks get the others they share files with in their flows; a pair that is new is told. */
  private settle(projectId: string): Promise<void> {
    const prev = this.settling.get(projectId) ?? Promise.resolve();
    const next = prev.then(() => this.settleNow(projectId)).catch(() => {});
    this.settling.set(projectId, next);
    return next;
  }

  private async settleNow(projectId: string): Promise<void> {
    if (!this.h) return;
    const open = this.open(projectId);
    for (const [id, s] of this.seen) if (s.project === projectId && !open.some((t) => t.id === id)) this.seen.delete(id);
    for (const t of open) {
      // Not looked at yet (the hub just started): its flow keeps what it had until it is.
      if (!this.lookedAt.has(t.id)) {
        void this.touch(t.id);
        continue;
      }
      const mine = this.seen.get(t.id)?.files;
      const next: FlowOverlap[] = [];
      for (const o of mine ? open : []) {
        if (o.id === t.id) continue;
        const had = t.flow?.overlap?.find((x) => x.taskId === o.id);
        const theirs = this.seen.get(o.id)?.files;
        const files = theirs ? [...mine!].filter((f) => theirs.has(f)).sort() : [];
        if (files.length) next.push({ taskId: o.id, files: files.slice(0, OVERLAP_FILES) });
        else if (had && !this.lookedAt.has(o.id)) next.push({ taskId: had.taskId, files: had.files });
      }
      await this.keep(t.id, next);
    }
    // A task that ended keeps no overlap either.
    const ended = this.h.store.db.prepare("select id from tasks where project_id = ? and flow like '%\"overlap\":[%' and (kind is null or kind != 'stage')").all(projectId) as Array<{ id: string }>;
    for (const r of ended) if (!open.some((t) => t.id === r.id)) await this.keep(r.id, []);
  }

  /** The task's flow gets its overlaps as they are now (a pair it had keeps its `told`); what is new is told. */
  private async keep(taskId: string, next: FlowOverlap[]): Promise<void> {
    const h = this.h!;
    const before = h.store.getTask(taskId);
    if (!before?.flow || samePairs(before.flow.overlap ?? [], next)) return;
    const fresh = await h.lock(taskId, () => {
      const task = h.store.getTask(taskId);
      if (!task?.flow) return false;
      const had = task.flow.overlap ?? [];
      const overlap = next.map((n) => ({ ...n, ...(had.find((x) => x.taskId === n.taskId)?.told ? { told: true as const } : {}) }));
      const flow: WorkflowRun = { ...task.flow, overlap };
      if (!overlap.length) delete flow.overlap;
      h.store.updateTask(taskId, { flow });
      return overlap.some((x) => !x.told) && OPEN.includes(task.status);
    });
    if (fresh) await this.tellNow(taskId);
  }

  /** The pairs the task's agent has not read of yet, taken as told; `undo` gives them back when the line did not reach it. */
  private async claim(taskId: string): Promise<{ task: Task; text: string; undo(): Promise<void> } | undefined> {
    const h = this.h;
    if (!h) return undefined;
    const got = await h.lock(taskId, () => {
      const task = h.store.getTask(taskId);
      const untold = (task?.flow?.overlap ?? []).filter((x) => !x.told);
      if (!task?.flow || !untold.length) return undefined;
      h.store.updateTask(taskId, { flow: { ...task.flow, overlap: task.flow.overlap!.map((x) => ({ ...x, told: true as const })) } });
      return { task, ids: untold.map((x) => x.taskId), text: overlapLine(untold.map((x) => ({ id: x.taskId, title: h.store.getTask(x.taskId)?.title ?? x.taskId, files: x.files }))) };
    });
    if (!got) return undefined;
    const undo = () =>
      h.lock(taskId, () => {
        const task = h.store.getTask(taskId);
        if (!task?.flow?.overlap) return;
        h.store.updateTask(taskId, { flow: { ...task.flow, overlap: task.flow.overlap.map((x) => (got.ids.includes(x.taskId) ? { taskId: x.taskId, files: x.files } : x)) } });
      });
    return { task: got.task, text: got.text, undo };
  }

  /** Into the turn the task's agent is in, when there is one that takes it; otherwise the line waits for its next turn (said). */
  private async tellNow(taskId: string): Promise<void> {
    const c = await this.claim(taskId);
    if (!c) return;
    const took = await this.h!.steer(c.task, c.text).catch(() => false);
    if (!took) await c.undo();
  }

  /** A turn of the task's own agent starts: the line about the tasks that change its files, if it has not read it yet. */
  async said(task: Pick<Task, "id" | "kind" | "flow">): Promise<string | undefined> {
    if (task.kind === "stage" || !this.h?.store.getTask(task.id)?.flow?.overlap?.some((x) => !x.told)) return undefined;
    return (await this.claim(task.id))?.text;
  }

  /** The files more than one open task of the project changes, with the tasks that do. */
  overlaps(projectId: string): Array<{ file: string; tasks: string[] }> {
    const by = new Map<string, string[]>();
    for (const t of this.open(projectId)) for (const f of this.seen.get(t.id)?.files ?? []) by.set(f, [...(by.get(f) ?? []), t.id]);
    return [...by]
      .filter(([, tasks]) => tasks.length > 1)
      .map(([file, tasks]) => ({ file, tasks }))
      .sort((a, b) => a.file.localeCompare(b.file));
  }

  /** The other open tasks that change files this task changes. Before the hub looked (a start): what the task's flow kept. */
  overlapFor(taskId: string): Array<{ taskId: string; title: string; files: string[] }> {
    const task = this.owner(taskId);
    if (!task?.projectId) return [];
    const mine = this.seen.get(task.id)?.files;
    const title = (id: string) => this.h?.store.getTask(id)?.title ?? id;
    if (!mine) return (task.flow?.overlap ?? []).map((x) => ({ taskId: x.taskId, title: title(x.taskId), files: x.files }));
    return this.open(task.projectId).flatMap((o) => {
      const theirs = o.id === task.id ? undefined : this.seen.get(o.id)?.files;
      const files = theirs ? [...mine].filter((f) => theirs.has(f)).sort() : [];
      return files.length ? [{ taskId: o.id, title: o.title, files }] : [];
    });
  }

  /** When the task's workflow got to its ship node (this attempt), if it did. */
  private shipAt(task: Task): string | undefined {
    const ship = task.flow?.stages.flatMap((s) => s.nodes).find((n) => n.kind === "ship");
    const j = ship ? task.flow?.jobs[ship.id] : undefined;
    return j && j.status !== "pending" && j.status !== "skipped" ? j.startedAt : undefined;
  }

  /**
   * The project's open tasks that share files with another, in the order they ship: who got to its ship node first,
   * then who was created first. The second of two takes the first's result into its branch before it ships.
   */
  shipOrder(projectId: string): string[] {
    const rank = (t: Task) => `${this.shipAt(t) ? `0${this.shipAt(t)}` : "1"} ${t.createdAt}`;
    return this.open(projectId)
      .filter((t) => this.overlapFor(t.id).length > 0)
      .sort((a, b) => rank(a).localeCompare(rank(b)))
      .map((t) => t.id);
  }

  /** The tasks sharing files with this one that are ahead of it in shipOrder and are shipping now: it waits for them. */
  shipsBefore(taskId: string): string[] {
    const task = this.owner(taskId);
    if (!task?.projectId) return [];
    const order = this.shipOrder(task.projectId);
    const at = order.indexOf(task.id);
    const shares = new Set(this.overlapFor(task.id).map((x) => x.taskId));
    return order.slice(0, Math.max(at, 0)).filter((id) => {
      const o = this.h?.store.getTask(id);
      const ship = o?.flow?.stages.flatMap((s) => s.nodes).find((n) => n.kind === "ship");
      const status = ship ? o?.flow?.jobs[ship.id]?.status : undefined;
      return shares.has(id) && (status === "running" || status === "waiting");
    });
  }
}
