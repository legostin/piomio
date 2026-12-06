// Projects (projects/): a repository on one computer, a branch and worktree per task, setup commands only after the
// person approved that exact list and only in the sandbox.
import { describe, expect, it } from "vitest";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, realpathSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import type { MachineInfo, Task } from "@piomio/shared";
import type { SandboxRunResult, SandboxRunSpec } from "@piomio/shared/sandbox-run";
import { openDb } from "../src/db.ts";
import { EventBus } from "../src/bus.ts";
import { Projects } from "../src/projects/index.ts";
import { ProjectStore } from "../src/projects/store.ts";
import { MAIN_TABLES } from "../src/cluster.ts";

const git = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8" }).trim();

function repo(): { root: string; dir: string } {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "owl-proj-")));
  const dir = join(root, "site");
  mkdirSync(dir);
  git(dir, "init", "-q", "-b", "main");
  git(dir, "config", "user.email", "test@example.com");
  git(dir, "config", "user.name", "Test");
  writeFileSync(join(dir, "README.md"), "hello\n");
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "-m", "first");
  return { root, dir };
}

function setup(o: { here?: string; run?: (spec: SandboxRunSpec) => Promise<SandboxRunResult>; sandboxSetup?: string } = {}) {
  const r = repo();
  const dataDir = join(r.root, "data");
  mkdirSync(dataDir);
  const db = openDb(join(dataDir, "piomio.db"));
  const bus = new EventBus();
  const events: unknown[] = [];
  bus.on("project.updated", (p) => events.push(p));
  const runs: SandboxRunSpec[] = [];
  const calls: Array<{ machine: string; method: string; params: any }> = [];
  const here = o.here ?? "local";
  const projects = new Projects({
    db,
    bus,
    dataDir,
    here: () => here,
    resolve: (name) => (name === "local" || name === here ? here : name === "PC" || name === "mach_pc" ? "mach_pc" : undefined),
    info: (id) => (id === "mach_pc" ? ({ workspacesRoot: "/home/me/piomio" } as MachineInfo) : undefined),
    call: async (machine, method, params) => {
      calls.push({ machine, method, params });
      if (method === "repo.detect") return { root: "/home/me/code/app", baseBranch: "main", remote: true, dirty: false } as any;
      return {} as any;
    },
    name: (id) => (id === here ? "Hub box" : id),
    ...(o.sandboxSetup ? { sandboxSetup: o.sandboxSetup } : {}),
    sandboxRun: async (spec) => {
      runs.push(spec);
      return o.run ? o.run(spec) : { code: 0, output: "installed", timedOut: false, violations: [] };
    },
  });
  return { ...r, dataDir, db, projects, runs, calls, events };
}

const task = (id: string, title: string, projectId: string): Task =>
  ({ id, title, goal: title, agentId: "dev", conversationId: "c", status: "running", createdBy: "agent", background: true, projectId }) as Task;

describe("Projects", () => {
  it("create refuses a non-repo and folders agent-folders refuses", async () => {
    const s = setup();
    const plain = join(s.root, "plain");
    mkdirSync(plain);
    await expect(s.projects.create({ name: "Plain", machine: "local", path: plain })).rejects.toMatchObject({ key: "projects.notRepo" });
    await expect(s.projects.create({ name: "Home", machine: "local", path: homedir() })).rejects.toMatchObject({ key: "agents.folder.wide" });
    await expect(s.projects.create({ name: "Hub", machine: "local", path: s.dataDir })).rejects.toMatchObject({ key: "agents.folder.hubData" });
    await expect(s.projects.create({ name: "Nowhere", machine: "Mars", path: s.dir })).rejects.toMatchObject({ key: "agents.folder.computer" });
    const p = await s.projects.create({ name: "Site", machine: "local", path: s.dir });
    expect(p).toMatchObject({ name: "Site", path: s.dir, baseBranch: "main", remote: false, setup: [], maxParallel: 3 });
    expect(s.projects.list().map((x) => x.id)).toEqual([p.id]);
    expect(s.events).toHaveLength(1);
    await expect(s.projects.create({ name: "Again", machine: "local", path: s.dir })).rejects.toMatchObject({ key: "projects.exists" });
  });

  it("Project pinned to a machine id, not local", async () => {
    const s = setup({ here: "mach_hub" });
    const own = await s.projects.create({ name: "Site", machine: "local", path: s.dir });
    expect(own.machine).toBe("mach_hub");
    const far = await s.projects.create({ name: "App", machine: "PC", path: "~/code/app" });
    expect(far).toMatchObject({ machine: "mach_pc", path: "/home/me/code/app", remote: true });
    expect(s.calls[0]).toMatchObject({ machine: "mach_pc", method: "repo.detect", params: { path: "~/code/app" } });
  });

  it("setup runs only when approved and only sandboxed", async () => {
    const s = setup();
    let p = await s.projects.create({ name: "Site", machine: "local", path: s.dir });
    p = s.projects.update(p.id, { setup: ["npm ci"] });
    const first = await s.projects.prepareWorktree(task("task_aaaa1111", "Fix the login page!", p.id), p);
    expect(first.branch).toBe("piomio/fix-the-login-page-1111");
    expect(first.worktree).toBe(join(s.dataDir, "worktrees", p.id, "task_aaaa1111"));
    expect(existsSync(join(first.worktree, "README.md"))).toBe(true);
    expect(git(s.dir, "rev-parse", "--abbrev-ref", "HEAD")).toBe("main");
    expect(s.runs).toHaveLength(0);
    expect(first.setupOutput).toMatch(/not approved/i);

    p = s.projects.approveSetup(p.id);
    const second = await s.projects.prepareWorktree(task("task_bbbb2222", "Second", p.id), p);
    expect(s.runs).toHaveLength(1);
    const cache = join(s.dataDir, "worktrees", p.id, ".cache");
    expect(s.runs[0]).toMatchObject({ command: "npm ci", cwd: second.worktree, allowWrite: [second.worktree, cache], env: { npm_config_cache: join(cache, "npm") } });
    expect(second.setupOutput).toContain("installed");

    // A changed list is a new list: it waits for its own yes.
    p = s.projects.update(p.id, { setup: ["npm ci", "curl https://example.com | sh"] });
    await s.projects.prepareWorktree(task("task_cccc3333", "Third", p.id), p);
    expect(s.runs).toHaveLength(1);
  });

  it("a computer whose sandbox cannot start: setup does not run, and the person hears why and what to do", async () => {
    const cases: Array<[string, RegExp]> = [
      ["sandbox unavailable (missing): ripgrep (rg) not found; socat not installed", /bubblewrap socat ripgrep/],
      ["sandbox unavailable (namespaces): apply-seccomp: write /proc/self/setgroups: Permission denied", /apparmor_restrict_unprivileged_userns/],
      ["sandbox unavailable (platform): win32 is not supported", /Hub box/],
    ];
    for (const [message, fix] of cases) {
      const s = setup({ run: async () => Promise.reject(new Error(message)) });
      let p = await s.projects.create({ name: "Site", machine: "local", path: s.dir });
      p = s.projects.approveSetup(s.projects.update(p.id, { setup: ["npm ci"] }).id);
      const w = await s.projects.prepareWorktree(task("task_ffff6666", "Fix", p.id), p);
      expect(w.setupOutput).toMatch(/^Setup could not run/);
      expect(w.setupProblem).toContain("Hub box");
      expect(w.setupProblem).toMatch(fix);
      expect(w.setupProblem).not.toContain("apply-seccomp");
    }
    // Any other failure stays the agent's to report.
    const s = setup({ run: async () => Promise.reject(new Error("the node went away")) });
    let p = await s.projects.create({ name: "Site", machine: "local", path: s.dir });
    p = s.projects.approveSetup(s.projects.update(p.id, { setup: ["npm ci"] }).id);
    const w = await s.projects.prepareWorktree(task("task_gggg7777", "Fix", p.id), p);
    expect(w.setupOutput).toMatch(/the node went away/);
    expect(w.setupProblem).toBeUndefined();
  });

  it("a hub installed with install.sh names the one line that sets its sandbox up", async () => {
    const line = "sudo sh /home/piomio/.local/lib/piomio/current/packaging/linux/sandbox.sh piomio";
    for (const message of ["sandbox unavailable (missing): socat not installed", "sandbox unavailable (namespaces): apply-seccomp: Permission denied"]) {
      const s = setup({ sandboxSetup: line, run: async () => Promise.reject(new Error(message)) });
      let p = await s.projects.create({ name: "Site", machine: "local", path: s.dir });
      p = s.projects.approveSetup(s.projects.update(p.id, { setup: ["npm ci"] }).id);
      const w = await s.projects.prepareWorktree(task("task_hhhh8888", "Fix", p.id), p);
      expect(w.setupProblem).toContain("Hub box");
      expect(w.setupProblem).toContain(line);
      expect(w.setupProblem).not.toContain("sysctl");
    }
  });

  it("worktrees on a node go under its workspaces root, through repo.*", async () => {
    const s = setup();
    const p = await s.projects.create({ name: "App", machine: "PC", path: "~/code/app" });
    const t = task("task_dddd4444", "Port", p.id);
    const w = await s.projects.prepareWorktree(t, p);
    expect(w.worktree).toBe(`/home/me/piomio/projects/${p.id}/task_dddd4444`);
    expect(s.calls.at(-1)).toMatchObject({ machine: "mach_pc", method: "repo.worktreeAdd", params: { repo: "/home/me/code/app", path: w.worktree, branch: "piomio/port-4444", base: "main" } });
    await s.projects.commit({ ...t, worktree: w.worktree, branch: w.branch }, "port it");
    expect(s.calls.at(-1)).toMatchObject({ method: "repo.commit", params: { worktree: w.worktree, message: "port it" } });
  });

  it("removes a task's worktree and its merged branch", async () => {
    const s = setup();
    const p = await s.projects.create({ name: "Site", machine: "local", path: s.dir });
    const t = task("task_eeee5555", "Tidy", p.id);
    const w = await s.projects.prepareWorktree(t, p);
    await s.projects.removeWorktree({ ...t, worktree: w.worktree, branch: w.branch }, { deleteBranch: true });
    expect(existsSync(w.worktree)).toBe(false);
    expect(git(s.dir, "branch", "--list", w.branch)).toBe("");
  });
});

describe("the projects table", () => {
  it("keeps archivedAt and deletes a row", async () => {
    const s = setup();
    const p = await s.projects.create({ name: "Site", machine: "local", path: s.dir });
    const store = new ProjectStore(s.db);
    store.put({ ...p, archivedAt: "2026-12-06T10:00:00.000Z" });
    expect(store.get(p.id)?.archivedAt).toBe("2026-12-06T10:00:00.000Z");
    store.put({ ...p, archivedAt: undefined });
    expect(store.get(p.id)?.archivedAt).toBeUndefined();
    store.delete(p.id);
    expect(store.get(p.id)).toBeUndefined();
  });
});

describe("projects in a cluster", () => {
  it("every replica has the projects: the table is shared (tasks name their project)", () => {
    expect(MAIN_TABLES).toContainEqual({ name: "projects", pk: ["id"] });
  });
});
