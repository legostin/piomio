// Projects: git repositories on the person's computers that agents work on in parallel, each task on its own branch
// in its own worktree. The git work runs where the repository is: in the hub's own process for the hub's computer,
// through the node's repo.* RPCs for a paired one. A project's setup commands run once in each new worktree, only
// after the person approved that exact list, and only in the sandbox (sandbox-run.ts / the node's sandbox.run).

import { mkdirSync } from "node:fs";
import { homedir } from "node:os";
import type { MachineInfo, Project, Task } from "@piomio/shared";
import { newId, nowIso } from "@piomio/shared";
import { repoCommit, repoDetect, worktreeAdd, worktreeRemove } from "@piomio/shared/repo";
import type { SandboxRunResult, SandboxRunSpec } from "@piomio/shared/sandbox-run";
import { sandboxUnavailableReason } from "@piomio/shared/sandbox-run";
import type { Db } from "../db.ts";
import type { EventBus } from "../bus.ts";
import { checkLocalFolder } from "../agent-folders.ts";
import { privateDirs } from "../native-permissions.ts";
import { LocalizedError, t } from "../i18n.ts";
import { ProjectStore } from "./store.ts";
import { branchFor, cacheDir, cacheEnv, setupHash, worktreePath } from "./worktrees.ts";

export { branchFor, setupHash, worktreePath } from "./worktrees.ts";

/** How long a project's setup may run in a new worktree. */
export const SETUP_TIMEOUT_MS = 15 * 60_000;
export const MAX_PARALLEL = 10;

/** Where a setup's package managers download from (the egress proxy lets a setup reach only these). */
export const SETUP_EGRESS = [
  "registry.npmjs.org",
  "*.npmjs.org",
  "registry.yarnpkg.com",
  "repo.yarnpkg.com",
  "pypi.org",
  "files.pythonhosted.org",
  "proxy.golang.org",
  "sum.golang.org",
  "crates.io",
  "index.crates.io",
  "static.crates.io",
  "rubygems.org",
  "index.rubygems.org",
  "github.com",
  "codeload.github.com",
  "objects.githubusercontent.com",
];
const DEFAULT_PARALLEL = 3;

export interface ProjectHost {
  db: Db;
  bus: EventBus;
  dataDir: string;
  /** The hub's own computer's id. */
  here(): string;
  /** A computer by the name or id an agent or the person gave ("local" is the hub's own). */
  resolve(idOrName: string): string | undefined;
  info(id: string): MachineInfo | undefined;
  call<T>(machine: string, method: string, params: unknown, timeoutMs?: number): Promise<T>;
  /** The hub's own sandbox (tests pass a fake). */
  sandboxRun?: (spec: SandboxRunSpec) => Promise<SandboxRunResult>;
  /** The egress proxy a setup on the hub's own computer reaches package registries through. */
  proxy?: () => string | undefined;
  name?(id: string): string | undefined;
  home?: string;
  /** On a hub install.sh put on a Linux server: the root line that sets up the sandbox of its own computer. */
  sandboxSetup?: string;
}

type Patch = Partial<Pick<Project, "name" | "setup" | "run" | "instructions" | "lead" | "agents" | "maxParallel">>;

const bad = (field: string) => new LocalizedError("projects.bad", { field }, 400);

function cleanPatch(patch: Patch): Patch {
  const out: Patch = {};
  if (patch.name !== undefined) {
    if (typeof patch.name !== "string" || !patch.name.trim()) throw bad("name");
    out.name = patch.name.trim().slice(0, 80);
  }
  if (patch.setup !== undefined) {
    if (!Array.isArray(patch.setup) || patch.setup.length > 20 || patch.setup.some((c) => typeof c !== "string" || !c.trim() || c.length > 1000)) throw bad("setup");
    out.setup = patch.setup.map((c) => c.trim());
  }
  if (patch.run !== undefined) {
    const entries = typeof patch.run === "object" && patch.run ? Object.entries(patch.run) : null;
    if (!entries || entries.length > 20 || entries.some(([k, v]) => !/^[\w.-]{1,40}$/.test(k) || typeof v !== "string" || !v.trim() || v.length > 1000)) throw bad("run");
    out.run = Object.fromEntries(entries.map(([k, v]) => [k, (v as string).trim()]));
  }
  if (patch.instructions !== undefined) {
    if (typeof patch.instructions !== "string" || patch.instructions.length > 8000) throw bad("instructions");
    out.instructions = patch.instructions.trim();
  }
  if (patch.lead !== undefined) {
    if (typeof patch.lead !== "string") throw bad("lead");
    out.lead = patch.lead.trim();
  }
  if (patch.agents !== undefined) {
    if (!Array.isArray(patch.agents) || patch.agents.length > 50 || patch.agents.some((a) => typeof a !== "string" || !a.trim())) throw bad("agents");
    out.agents = patch.agents.map((a) => a.trim());
  }
  if (patch.maxParallel !== undefined) {
    if (!Number.isInteger(patch.maxParallel) || patch.maxParallel < 1 || patch.maxParallel > MAX_PARALLEL) throw bad("maxParallel");
    out.maxParallel = patch.maxParallel;
  }
  return out;
}

export class Projects {
  private readonly h: ProjectHost;
  private readonly store: ProjectStore;

  constructor(h: ProjectHost) {
    this.h = h;
    this.store = new ProjectStore(h.db);
  }

  get(id: string): Project | undefined {
    return this.store.get(id);
  }

  list(): Project[] {
    return this.store.list();
  }

  /** A project by its id or its name (any case). */
  find(idOrName: string): Project | undefined {
    const key = idOrName.trim().toLowerCase();
    if (!key) return undefined;
    return this.store.get(idOrName.trim()) ?? this.list().find((p) => p.name.toLowerCase() === key);
  }

  /** On the hub's own computer (a project made before the hub joined a cluster says "local"). */
  isLocal(p: Pick<Project, "machine">): boolean {
    return p.machine === "local" || p.machine === this.h.here();
  }

  private computerName(id: string): string {
    return this.h.name?.(id) ?? id;
  }

  private emit(p: Project): Project {
    this.h.bus.emit("project.updated", p);
    return p;
  }

  /**
   * What making this folder a project would make, checked (the card shows it before anything is kept): its computer,
   * the repository's root there, the base branch and whether it has a remote.
   */
  async inspect(o: { name: string; machine?: string; path: string }): Promise<{ name: string; machine: string; root: string; baseBranch: string; remote: boolean }> {
    const name = String(o.name ?? "").trim();
    if (!name) throw new LocalizedError("agents.folder.name", undefined, 400);
    const asked = String(o.machine ?? "").trim() || "local";
    const machine = this.h.resolve(asked);
    if (!machine) throw new LocalizedError("agents.folder.computer", { computer: asked }, 400);
    // Terminals and worktrees need a PTY and POSIX paths: not on Windows yet.
    const windows = this.isLocal({ machine }) ? process.platform === "win32" : /windows/i.test(this.h.info(machine)?.os ?? "");
    if (windows) throw new LocalizedError("projects.windows", { computer: this.computerName(machine) }, 400);
    let found: { root: string; baseBranch: string; remote: boolean };
    if (this.isLocal({ machine })) {
      const folder = this.checkLocal(o.path);
      try {
        found = await repoDetect(folder);
      } catch {
        throw new LocalizedError("projects.notRepo", { path: o.path }, 400);
      }
      // The repository may start above the folder given: it has to pass the same checks.
      this.checkLocal(found.root);
    } else {
      try {
        found = await this.h.call(machine, "repo.detect", { path: o.path }, 30_000);
      } catch (e) {
        if (/not a git repository/i.test((e as Error).message)) throw new LocalizedError("projects.notRepo", { path: o.path }, 400);
        throw e;
      }
    }
    const twin = this.list().find((p) => p.machine === machine && p.path === found.root);
    if (twin) throw new LocalizedError("projects.exists", { name: twin.name }, 409);
    return { name: name.slice(0, 80), machine, root: found.root, baseBranch: found.baseBranch, remote: found.remote };
  }

  async create(o: { name: string; machine?: string; path: string }): Promise<Project> {
    const found = await this.inspect(o);
    const machine = found.machine;
    const name = found.name;
    const now = nowIso();
    const p: Project = {
      id: newId("prj_"),
      name: name.slice(0, 80),
      machine,
      path: found.root,
      baseBranch: found.baseBranch,
      remote: found.remote,
      setup: [],
      run: {},
      maxParallel: DEFAULT_PARALLEL,
      createdAt: now,
      updatedAt: now,
    };
    this.store.put(p);
    return this.emit(p);
  }

  private checkLocal(path: string): string {
    const r = checkLocalFolder(path, { dataDir: this.h.dataDir, home: this.h.home });
    if ("error" in r) throw new LocalizedError(`agents.folder.${r.code}`, r.params, 400);
    return r.path;
  }

  private must(id: string): Project {
    const p = this.store.get(id);
    if (!p) throw new LocalizedError("projects.notFound", undefined, 404);
    return p;
  }

  update(id: string, patch: Patch): Project {
    const p = { ...this.must(id), ...cleanPatch(patch), updatedAt: nowIso() };
    if (p.lead === "") delete p.lead;
    if (p.instructions === "") delete p.instructions;
    this.store.put(p);
    return this.emit(p);
  }

  /** The person said yes to this setup list: it runs in new worktrees until the list changes. */
  approveSetup(id: string): Project {
    const p = { ...this.must(id), updatedAt: nowIso() };
    p.setupApproved = setupHash(p.setup);
    this.store.put(p);
    return this.emit(p);
  }

  setupApproved(p: Project): boolean {
    return !p.setup.length || p.setupApproved === setupHash(p.setup);
  }

  private where(task: Pick<Task, "id">, p: Project): string {
    const local = this.isLocal(p);
    const workspacesRoot = local ? undefined : this.h.info(p.machine)?.workspacesRoot;
    if (!local && !workspacesRoot) throw new LocalizedError("projects.noWorktreeRoot", { computer: this.computerName(p.machine) });
    return worktreePath({ local, dataDir: this.h.dataDir, workspacesRoot, projectId: p.id, taskId: task.id });
  }

  /** The task's branch from the base and its worktree, then the setup (when approved). */
  /**
   * `setupOutput` is for the agent; `setupProblem` (localized) is for the person when the project's computer cannot
   * run its setup's sandbox at all: why, and what to change there.
   */
  async prepareWorktree(task: Pick<Task, "id" | "title">, p: Project): Promise<{ worktree: string; branch: string; setupOutput?: string; setupProblem?: string }> {
    const worktree = this.where(task, p);
    const branch = branchFor(task);
    const add = { repo: p.path, path: worktree, branch, base: p.baseBranch };
    if (this.isLocal(p)) await worktreeAdd(add);
    else await this.h.call(p.machine, "repo.worktreeAdd", add, 120_000);
    const s = await this.setup(p, worktree);
    return { worktree, branch, ...(s?.output ? { setupOutput: s.output } : {}), ...(s?.problem ? { setupProblem: s.problem } : {}) };
  }

  private async setup(p: Project, worktree: string): Promise<{ output: string; problem?: string } | undefined> {
    if (!p.setup.length) return undefined;
    if (!this.setupApproved(p)) return { output: "Setup not run: the person has not approved its commands yet (project_update puts them on a card)." };
    const local = this.isLocal(p);
    const cache = cacheDir(worktree);
    if (local) mkdirSync(cache, { recursive: true });
    const spec: SandboxRunSpec = {
      command: p.setup.join(" && "),
      cwd: worktree,
      allowWrite: [worktree, cache],
      denyRead: local ? privateDirs(this.h.home ?? homedir()) : [],
      ...(local && this.h.proxy?.() ? { proxy: this.h.proxy!() } : {}),
      timeoutMs: SETUP_TIMEOUT_MS,
      env: cacheEnv(cache),
    };
    let r: SandboxRunResult;
    try {
      if (local) r = await (this.h.sandboxRun ?? (await import("@piomio/shared/sandbox-run")).sandboxRun)(spec);
      else r = await this.h.call<SandboxRunResult>(p.machine, "sandbox.run", spec, SETUP_TIMEOUT_MS + 60_000);
    } catch (e) {
      const message = (e as Error).message;
      const why = sandboxUnavailableReason(message);
      if (!why) return { output: `Setup could not run: ${message}` };
      return {
        output: `Setup could not run: ${message}. The person has been told in this task's chat why and what to change on that computer; go on without the setup.`,
        problem:
          (why === "missing" || why === "namespaces") && local && this.h.sandboxSetup
            ? t("projects.sandbox.server", { name: p.name, computer: this.computerName(p.machine), command: this.h.sandboxSetup })
            : t(`projects.sandbox.${why}`, { name: p.name, computer: this.computerName(p.machine) }),
      };
    }
    const tail = r.output.length > 4000 ? `…${r.output.slice(-4000)}` : r.output;
    if (r.code === 0) return { output: `Setup done (${p.setup.join(" && ")}):\n${tail}` };
    if (r.timedOut) return { output: `Setup timed out after ${SETUP_TIMEOUT_MS / 60_000} min:\n${tail}` };
    const blocked = r.violations.length ? `\nThe sandbox blocked: ${r.violations.slice(0, 5).join("; ")}` : "";
    return { output: `Setup failed (exit ${r.code}):\n${tail}${blocked}` };
  }

  /** The task's worktree goes; its branch too when asked and merged. */
  async removeWorktree(task: Pick<Task, "projectId" | "worktree" | "branch">, o: { deleteBranch: boolean }): Promise<void> {
    if (!task.projectId || !task.worktree || !task.branch) return;
    const p = this.must(task.projectId);
    const rm = { repo: p.path, path: task.worktree, branch: task.branch, deleteBranch: o.deleteBranch };
    if (this.isLocal(p)) await worktreeRemove(rm);
    else await this.h.call(p.machine, "repo.worktreeRemove", rm, 120_000);
  }

  /** Commits the task's work on its branch (only `files`, when given). */
  async commit(task: Pick<Task, "projectId" | "worktree">, message: string, files?: string[]): Promise<{ commit: string } | { nothing: true }> {
    if (!task.projectId || !task.worktree) throw new LocalizedError("projects.notProjectTask", undefined, 400);
    const p = this.must(task.projectId);
    const c = { worktree: task.worktree, message, ...(files?.length ? { files } : {}) };
    if (this.isLocal(p)) return repoCommit(c);
    return this.h.call(p.machine, "repo.commit", c, 120_000);
  }
}
