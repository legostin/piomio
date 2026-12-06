// Projects: git repositories on the person's computers that agents work on in parallel, each task on its own branch
// in its own worktree. The git work runs where the repository is: in the hub's own process for the hub's computer,
// through the node's repo.* RPCs for a paired one. A project's setup commands run once in each new worktree, only
// after the person approved that exact list, and only in the sandbox (sandbox-run.ts / the node's sandbox.run).

import { existsSync, mkdirSync, rmSync } from "node:fs";
import { homedir } from "node:os";
import { basename, isAbsolute } from "node:path";
import type { FolderCheck, Locale, MachineInfo, Project, Task } from "@piomio/shared";
import { newId, nowIso, RpcCodes } from "@piomio/shared";
import { folderPreview, listFolders, type FolderList } from "@piomio/shared/folders";
import { branchesState, initRepo, repoCommit, repoDetect, worktreeAdd, worktreeRemove } from "@piomio/shared/repo";
import type { SandboxRunResult, SandboxRunSpec } from "@piomio/shared/sandbox-run";
import { sandboxUnavailableReason } from "@piomio/shared/sandbox-run";
import type { Db } from "../db.ts";
import type { EventBus } from "../bus.ts";
import { checkLocalFolder } from "../agent-folders.ts";
import { expandHome, privateDirs, within } from "../native-permissions.ts";
import { LocalizedError, t, tFor } from "../i18n.ts";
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
  /** A paired computer's connection is open now (unset: every computer counts as reachable). */
  online?(id: string): boolean;
  /**
   * Cancels the project's unfinished tasks and resolves once their CLIs are stopped and their turns ended (the
   * runner's stopProjectTasks): their worktrees stay; archive removes them itself when asked. How many it stopped.
   */
  stopTasks?(projectId: string): Promise<number>;
  /** A repository a paired computer lets the hub's projects use (its policy's projectRepos), after the person's yes. */
  setProjectRepo?(machine: string, path: string, on: boolean): Promise<void>;
}

/** Task statuses that are still at work (archiving a project stops them). */
const OPEN = new Set(["queued", "running", "paused", "waiting_approval", "waiting_input", "interrupted"]);

interface TaskRow {
  id: string;
  title: string;
  status: string;
  worktree: string | null;
  branch: string | null;
}

/** A refused check keeps its error, so create throws the same words check shows. */
type Checked = FolderCheck & { error?: LocalizedError };

const isOld = (e: unknown) => (e as { code?: unknown })?.code === RpcCodes.MethodNotFound;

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
  async inspect(o: { name?: string; machine?: string; path: string }): Promise<{ name: string; machine: string; root: string; baseBranch: string; remote: boolean }> {
    const machine = this.machineFor(o.machine);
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
    const name = String(o.name ?? "").trim() || basename(found.root);
    return { name: name.slice(0, 80), machine, root: found.root, baseBranch: found.baseBranch, remote: found.remote };
  }

  /** The computer a person or agent named, refused when unknown or (for projects) Windows. */
  private machineFor(asked?: string): string {
    const name = String(asked ?? "").trim() || "local";
    const machine = this.h.resolve(name);
    if (!machine) throw new LocalizedError("agents.folder.computer", { computer: name }, 400);
    // Terminals and worktrees need a PTY and POSIX paths: not on Windows yet.
    const windows = this.isLocal({ machine }) ? process.platform === "win32" : /windows/i.test(this.h.info(machine)?.os ?? "");
    if (windows) throw new LocalizedError("projects.windows", { computer: this.computerName(machine) }, 400);
    return machine;
  }

  private older(machine: string): LocalizedError {
    return new LocalizedError("projects.olderComputer", { computer: this.computerName(machine) }, 409);
  }

  /**
   * The subfolders of one folder on a computer, for the person's picker (names and a "git repository" mark only; no
   * agent tool reaches this). The hub's own computer starts at the home; a paired one lists only under its home.
   */
  async folders(o: { machine?: string; path?: string }): Promise<{ machine: string; path: string; parent?: string; entries: Array<{ name: string; path: string; repo: boolean; projectId?: string }> }> {
    const machine = this.machineFor(o.machine);
    const asked = String(o.path ?? "").trim();
    let list: FolderList;
    if (this.isLocal({ machine })) {
      const home = this.h.home ?? homedir();
      const path = expandHome(asked || home, home);
      if (!isAbsolute(path)) throw new LocalizedError("agents.folder.relative", { path: asked }, 400);
      try {
        list = listFolders(path);
      } catch {
        throw new LocalizedError("agents.folder.missing", { path: asked || path }, 404);
      }
    } else {
      try {
        list = await this.h.call<FolderList>(machine, "repo.folders", asked ? { path: asked } : {}, 30_000);
      } catch (e) {
        if (isOld(e)) throw this.older(machine);
        throw e;
      }
    }
    const here = this.list().filter((p) => p.machine === machine);
    const entries = list.entries.map((e) => {
      const p = here.find((x) => x.path === e.path);
      return { ...e, ...(p ? { projectId: p.id } : {}) };
    });
    return { machine, path: list.path, ...(list.parent ? { parent: list.parent } : {}), entries };
  }

  /** What adding this folder would do, checked on its computer; nothing changes there. */
  async check(o: { machine?: string; path: string }, locale?: Locale): Promise<FolderCheck> {
    const { error, ...c } = await this.examine(o);
    // Why not, in the hub's language for the person (an agent's tool asks for English; create throws the error itself).
    return (c.kind === "refused" && error ? { ...c, reason: locale ? tFor(locale)(error.key, error.params) : t(error.key, error.params) } : c) as FolderCheck;
  }

  private async examine(o: { machine?: string; path: string }): Promise<Checked> {
    const asked = String(o.path ?? "").trim();
    const refused = (machine: string, error: LocalizedError, path = asked): Checked => ({ machine, path, name: basename(path), kind: "refused", reason: error.message, error });
    let machine: string;
    try {
      machine = this.machineFor(o.machine);
    } catch (e) {
      if (e instanceof LocalizedError && e.key === "projects.windows") return refused(String(o.machine ?? ""), e);
      throw e;
    }
    const c = this.isLocal({ machine }) ? await this.examineHere(machine, asked, refused) : await this.examineThere(machine, asked, refused);
    if (c.kind === "refused") return c;
    const root = c.kind === "repo" ? c.root : c.path;
    const p = this.list().find((x) => x.machine === machine && (within(root, x.path) || within(x.path, root)));
    return p ? { ...c, project: { id: p.id, name: p.name } } : c;
  }

  private async examineHere(machine: string, asked: string, refused: (m: string, e: LocalizedError, path?: string) => Checked): Promise<Checked> {
    const folder = checkLocalFolder(asked, { dataDir: this.h.dataDir, home: this.h.home });
    if ("error" in folder) return refused(machine, new LocalizedError(`agents.folder.${folder.code}`, folder.params, 400));
    const found = await repoDetect(folder.path).catch(() => undefined);
    const target = found?.root ?? folder.path;
    // The repository may start above the folder given: it has to pass the same checks.
    if (found) {
      const root = checkLocalFolder(found.root, { dataDir: this.h.dataDir, home: this.h.home });
      if ("error" in root) return refused(machine, new LocalizedError(`agents.folder.${root.code}`, root.params, 400), found.root);
    }
    if (found && !found.empty) return { machine, path: folder.path, name: basename(target), kind: "repo", root: found.root, baseBranch: found.baseBranch };
    return { machine, path: target, name: basename(target), kind: "init", preview: await folderPreview(target) };
  }

  private async examineThere(machine: string, asked: string, refused: (m: string, e: LocalizedError, path?: string) => Checked): Promise<Checked> {
    let found: { root: string; baseBranch: string; empty?: boolean } | undefined;
    let outside = false;
    try {
      found = await this.h.call(machine, "repo.detect", { path: asked }, 30_000);
    } catch (e) {
      const message = (e as Error).message;
      if (/outside the allowed folders/i.test(message)) outside = true;
      else if (/does not exist/i.test(message)) return refused(machine, new LocalizedError("agents.folder.missing", { path: asked }, 400));
      else if (!/not a git repository/i.test(message)) throw e;
    }
    if (found && !found.empty) return { machine, path: asked, name: basename(found.root), kind: "repo", root: found.root, baseBranch: found.baseBranch };
    let pv: { files: number; bytes: number; capped: boolean; path: string; repo: boolean };
    try {
      pv = await this.h.call(machine, "repo.preview", { path: found?.root ?? asked }, 60_000);
    } catch (e) {
      if (isOld(e)) return refused(machine, this.older(machine));
      if (/outside/i.test((e as Error).message)) return refused(machine, new LocalizedError("agents.folder.wide", { path: asked }, 400));
      throw e;
    }
    const preview = { files: pv.files, bytes: pv.bytes, capped: pv.capped };
    const base = { machine, path: pv.path, name: basename(pv.path) };
    if (!outside) return { ...base, kind: "init", preview };
    // A daemon from before projectRepos cannot be asked: only its allowed folders.
    const info = this.h.info(machine);
    if (!info?.projectRepos || !this.h.setProjectRepo) return refused(machine, this.older(machine), pv.path);
    const needsAllow = { computer: machine, allowed: info.allowedDirs ?? [] };
    // Its base branch is read once the computer lets the hub in (create).
    if (pv.repo) return { ...base, kind: "repo", root: pv.path, baseBranch: "", needsAllow };
    return { ...base, kind: "init", preview, needsAllow };
  }

  /**
   * A folder made a project. A folder outside what its paired computer allows is added there first, only with
   * `allow` (the person's yes); a plain folder (or a repository without a commit) is made one, only with `init`.
   */
  async create(o: { name?: string; machine?: string; path: string; init?: boolean; allow?: boolean }): Promise<Project> {
    const c = await this.examine(o);
    if (c.kind === "refused") throw c.error!;
    if (c.project) throw new LocalizedError("projects.exists", { name: c.project.name }, 409);
    if (c.kind === "init" && !o.init) throw new LocalizedError("projects.notRepo", { path: o.path }, 400);
    if (c.needsAllow) {
      if (!o.allow) throw new LocalizedError("projects.needsAllow", { computer: this.computerName(c.machine), path: c.path }, 400);
      await this.h.setProjectRepo!(c.machine, c.path, true);
    }
    if (c.kind === "init") {
      if (this.isLocal({ machine: c.machine })) await initRepo(c.path);
      else await this.h.call(c.machine, "repo.init", { path: c.path }, 120_000);
    }
    const found = await this.inspect({ ...(o.name ? { name: o.name } : {}), machine: c.machine, path: c.kind === "repo" ? c.root : c.path });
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

  /** A task cannot start in a project in the archive. */
  assertActive(p: Project): void {
    if (p.archivedAt) throw new LocalizedError("projects.archived", { name: p.name }, 409);
  }

  private taskRows(projectId: string): TaskRow[] {
    return this.h.db.prepare("select id, title, status, worktree, branch from tasks where project_id = ?").all(projectId) as unknown as TaskRow[];
  }

  private reachable(p: Project): boolean {
    return this.isLocal(p) || (this.h.online?.(p.machine) ?? true);
  }

  /**
   * What archiving with "also delete" would take: tasks still at work, the task worktrees, the task branches that
   * still exist and how many of them hold work not merged into the base. `reachable`: the computer can be asked now.
   */
  async archiveSummary(id: string): Promise<{ atWork: number; worktrees: number; branches: number; unmerged: number; reachable: boolean }> {
    const p = this.must(id);
    const rows = this.taskRows(id);
    const named = [...new Set(rows.flatMap((r) => (r.branch ? [r.branch] : [])))];
    let reachable = this.reachable(p);
    let branches = named.length;
    let unmerged = 0;
    if (reachable && named.length) {
      try {
        const st: Array<{ exists: boolean; merged: boolean }> = this.isLocal(p)
          ? await branchesState(p.path, p.baseBranch, named)
          : await this.h.call(p.machine, "repo.branches", { repo: p.path, base: p.baseBranch, branches: named }, 30_000);
        branches = st.filter((b) => b.exists).length;
        unmerged = st.filter((b) => b.exists && !b.merged).length;
      } catch {
        // The repository went away here (nothing left to count), or the computer cannot say (older or gone).
        if (this.isLocal(p)) branches = 0;
        else reachable = false;
      }
    }
    return { atWork: rows.filter((r) => OPEN.has(r.status)).length, worktrees: rows.filter((r) => r.worktree).length, branches, unmerged, reachable };
  }

  /**
   * The project leaves the list. Its unfinished tasks stop (their CLIs first). With `removeFiles`, what Piomio made
   * for it goes too: each task's worktree and its piomio/… branch, merged or not; the repository itself never.
   */
  async archive(id: string, o: { removeFiles: boolean }): Promise<Project> {
    const p = this.must(id);
    if (o.removeFiles && !(await this.archiveSummary(id)).reachable) throw new LocalizedError("projects.offline", { computer: this.computerName(p.machine) }, 409);
    // Archived first: no task starts in it while its work stops and its files go.
    const now = nowIso();
    const a = { ...p, archivedAt: p.archivedAt ?? now, updatedAt: now };
    this.store.put(a);
    this.emit(a);
    await this.h.stopTasks?.(id);
    if (o.removeFiles) {
      const left = await this.removeFiles(a);
      if (left.length) throw new LocalizedError("projects.filesLeft", { n: left.length }, 500);
    }
    return a;
  }

  restore(id: string): Project {
    const p = this.must(id);
    if (!p.archivedAt) return p;
    const { archivedAt: _archivedAt, ...rest } = p;
    const r = { ...rest, updatedAt: nowIso() };
    this.store.put(r);
    return this.emit(r);
  }

  /**
   * An archived project goes for good: what Piomio made for it first (refused while its computer that still holds
   * task worktrees is away), then the row; its tasks stay in the task history without a project. `forgetFolder`: a
   * paired computer stops letting projects use the repository.
   */
  async delete(id: string, o: { forgetFolder: boolean }): Promise<void> {
    const p = this.must(id);
    if (!p.archivedAt) throw new LocalizedError("projects.notArchived", undefined, 409);
    const reachable = this.reachable(p);
    const offline = () => new LocalizedError("projects.offline", { computer: this.computerName(p.machine) }, 409);
    const forget = o.forgetFolder && !this.isLocal(p) && (this.h.info(p.machine)?.projectRepos ?? []).includes(p.path);
    if (!reachable && (forget || this.taskRows(id).some((r) => r.worktree))) throw offline();
    // Best effort: a repository the person deleted or took back leaves nothing to keep the project for.
    if (reachable) await this.removeFiles(p);
    if (forget) await this.h.setProjectRepo!(p.machine, p.path, false);
    this.h.db.prepare("update tasks set project_id = null, worktree = null where project_id = ?").run(id);
    this.store.delete(id);
    this.h.bus.emit("project.removed", { id });
  }

  /**
   * Each task's worktree and branch, unmerged work included (the person ticked it, or deletes the project). A task copy
   * on the hub's own computer that git cannot remove (its repository gone) is deleted as a folder. What could not go.
   */
  private async removeFiles(p: Project): Promise<string[]> {
    const failed: string[] = [];
    for (const r of this.taskRows(p.id)) {
      if (!r.worktree && !r.branch) continue;
      try {
        const rm = { repo: p.path, path: r.worktree ?? this.where(r, p), branch: r.branch ?? branchFor(r), deleteBranch: !!r.branch, force: true };
        if (this.isLocal(p)) await worktreeRemove(rm);
        else await this.h.call(p.machine, "repo.worktreeRemove", rm, 120_000);
        this.h.db.prepare("update tasks set worktree = null where id = ?").run(r.id);
      } catch (e) {
        const own = this.isLocal(p) ? this.where(r, p) : undefined;
        if (own && (r.worktree ?? own) === own && !existsSync(p.path)) {
          rmSync(own, { recursive: true, force: true });
          this.h.db.prepare("update tasks set worktree = null where id = ?").run(r.id);
          continue;
        }
        failed.push(`${r.id}: ${(e as Error).message}`);
      }
    }
    return failed;
  }
}
