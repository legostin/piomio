// Projects (projects/): a repository on one computer, a branch and worktree per task, setup commands only after the
// person approved that exact list and only in the sandbox.
import { describe, expect, it } from "vitest";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { MachineInfo, Project, Task, Workflow } from "@piomio/shared";
import { RpcCodes } from "@piomio/shared";
import { defaultPolicy, NodeRepo, PathDenied } from "@piomio/node";
import { awayRemove, awayWorktree, remoteUrl, repoStatus } from "@piomio/shared/repo";
import type { SandboxRunResult, SandboxRunSpec } from "@piomio/shared/sandbox-run";
import { fakeGh } from "@piomio/testkit";
import { openDb } from "../src/db.ts";
import { EventBus } from "../src/bus.ts";
import { Projects, branchFor } from "../src/projects/index.ts";
import { ProjectStore } from "../src/projects/store.ts";
import { MAIN_TABLES } from "../src/cluster.ts";
import { Store } from "../src/store.ts";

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

function setup(
  o: {
    here?: string;
    run?: (spec: SandboxRunSpec) => Promise<SandboxRunResult>;
    sandboxSetup?: string;
    call?: (machine: string, method: string, params: any) => Promise<any>;
    info?: Partial<MachineInfo>;
    online?: boolean;
  } = {},
) {
  const r = repo();
  const dataDir = join(r.root, "data");
  mkdirSync(dataDir);
  const db = openDb(join(dataDir, "piomio.db"));
  const bus = new EventBus();
  const events: unknown[] = [];
  bus.on("project.updated", (p) => events.push(p));
  const runs: SandboxRunSpec[] = [];
  const calls: Array<{ machine: string; method: string; params: any }> = [];
  const stops: Array<{ projectId: string }> = [];
  const allows: Array<{ machine: string; path: string; on: boolean }> = [];
  const removed: string[] = [];
  bus.on("project.removed", (r) => removed.push(r.id));
  const here = o.here ?? "local";
  const projects = new Projects({
    db,
    bus,
    dataDir,
    here: () => here,
    resolve: (name) => (name === "local" || name === here ? here : name === "PC" || name === "mach_pc" ? "mach_pc" : undefined),
    info: (id) => (id === "mach_pc" ? ({ workspacesRoot: "/home/me/piomio", allowedDirs: ["/home/me/code"], ...o.info } as MachineInfo) : undefined),
    online: () => o.online ?? true,
    call: async (machine, method, params) => {
      calls.push({ machine, method, params });
      if (o.call) return o.call(machine, method, params);
      if (method === "repo.detect") return { root: "/home/me/code/app", baseBranch: "main", remote: true, dirty: false } as any;
      return {} as any;
    },
    stopTasks: async (projectId) => {
      stops.push({ projectId });
      return 0;
    },
    setProjectRepo: async (machine, path, on) => {
      allows.push({ machine, path, on });
    },
    name: (id) => (id === here ? "Hub box" : id),
    ...(o.sandboxSetup ? { sandboxSetup: o.sandboxSetup } : {}),
    sandboxRun: async (spec) => {
      runs.push(spec);
      return o.run ? o.run(spec) : { code: 0, output: "installed", timedOut: false, violations: [] };
    },
  });
  return { ...r, dataDir, db, projects, runs, calls, events, stops, allows, removed };
}

const task = (id: string, title: string, projectId: string): Task =>
  ({ id, title, goal: title, agentId: "dev", conversationId: "c", status: "running", createdBy: "agent", background: true, projectId }) as Task;

describe("projects of many repositories: storage", () => {
  it("a project's repositories and a task's repository list are kept", () => {
    const db = openDb(":memory:");
    const projectStore = new ProjectStore(db);
    const now = new Date().toISOString();
    const p: Project = { id: "prj_1", name: "Many", machine: "local", path: "/tmp/many", baseBranch: "main", remote: true, setup: [], run: {}, maxParallel: 3, createdAt: now, updatedAt: now, repos: [{ path: "api", baseBranch: "main", remote: true, forge: "github" }, { path: "web", baseBranch: "dev", remote: false }] };
    projectStore.put(p);
    expect(projectStore.get(p.id)!.repos).toEqual(p.repos);
    projectStore.put({ ...p, repos: undefined });
    expect(projectStore.get(p.id)!.repos).toBeUndefined();
    const store = new Store(db, new EventBus());
    const t = store.createTask({ agentId: "dev", title: "T", goal: "g", createdBy: "agent", background: true, projectId: p.id, repos: ["api"] } as never);
    expect(store.getTask(t.id)!.repos).toEqual(["api"]);
    store.updateTask(t.id, { repos: ["api", "web"] });
    expect(store.getTask(t.id)!.repos).toEqual(["api", "web"]);
  });
});

/** A repository with one commit at `dir`. */
function gitRepo(dir: string): string {
  mkdirSync(dir, { recursive: true });
  git(dir, "init", "-q", "-b", "main");
  git(dir, "config", "user.email", "test@example.com");
  git(dir, "config", "user.name", "Test");
  writeFileSync(join(dir, "README.md"), "hello\n");
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "-m", "first");
  return dir;
}

describe("projects of many repositories: adding, order, rescan", () => {
  it("a folder of repositories becomes one project, merge order as given", async () => {
    const s = setup();
    const outside = join(s.root, "outside");
    gitRepo(join(outside, "a"));
    gitRepo(join(outside, "b"));
    writeFileSync(join(outside, "notes.txt"), "x");
    // A repository with no commit yet is left out.
    mkdirSync(join(outside, "c"));
    git(join(outside, "c"), "init", "-q", "-b", "main");
    const c = await s.projects.check({ machine: "local", path: outside });
    expect(c).toMatchObject({ kind: "repos", name: "outside", repos: [{ path: "a", baseBranch: "main", remote: false }, { path: "b" }], loose: ["notes.txt"] });
    expect((c as { repos: unknown[] }).repos).toHaveLength(2);
    await expect(s.projects.create({ machine: "local", path: outside, repos: ["a"] })).rejects.toMatchObject({ key: "projects.reposOrder" });
    const p = await s.projects.create({ machine: "local", path: outside, repos: ["b", "a"] });
    expect(p.repos!.map((r) => r.path)).toEqual(["b", "a"]);
    expect(p).toMatchObject({ path: outside, baseBranch: "main", remote: false });
    expect(await s.projects.setRepos(p.id, ["a", "b"])).toMatchObject({ repos: [{ path: "a" }, { path: "b" }] });
    await expect(s.projects.setRepos(p.id, ["a"])).rejects.toMatchObject({ key: "projects.reposOrder" });
  });

  it("a repository holding gitignored repositories is a project of many with itself first", async () => {
    const s = setup();
    writeFileSync(join(s.dir, ".gitignore"), "api/\n");
    gitRepo(join(s.dir, "api"));
    expect(await s.projects.check({ machine: "local", path: s.dir })).toMatchObject({ kind: "repos", repos: [{ path: "." }, { path: "api" }] });
  });

  it("a single repository stays single until the person switches it; then reorders", async () => {
    const s = setup();
    const p = await s.projects.create({ machine: "local", path: s.dir });
    expect(p.repos).toBeUndefined();
    writeFileSync(join(s.dir, ".gitignore"), "nested/\n");
    gitRepo(join(s.dir, "nested"));
    const calls = s.calls.length;
    expect((await s.projects.refreshRepos(s.projects.get(p.id)!)).repos).toBeUndefined();
    expect(s.calls.length).toBe(calls);
    const m = await s.projects.setRepos(p.id, [".", "nested"], { switch: true });
    expect(m.repos!.map((r) => r.path)).toEqual([".", "nested"]);
    expect((await s.projects.setRepos(p.id, ["nested", "."])).repos!.map((r) => r.path)).toEqual(["nested", "."]);
    const solo = gitRepo(join(s.root, "solo"));
    const q = await s.projects.create({ machine: "local", path: solo });
    await expect(s.projects.setRepos(q.id, ["."], { switch: true })).rejects.toMatchObject({ key: "projects.repos.notMany" });
  });

  it("a task started while the project was single keeps working on the root after the switch to many", async () => {
    const s = setup();
    const p = await s.projects.create({ machine: "local", path: s.dir });
    const t = task("t_old1", "Before the switch", p.id);
    const w = await s.projects.prepareWorktree(t, p);
    expect(w.repos).toBeUndefined();
    writeFileSync(join(s.dir, ".gitignore"), "nested/\n");
    gitRepo(join(s.dir, "nested"));
    const m = await s.projects.setRepos(p.id, [".", "nested"], { switch: true });
    const tw = { ...t, worktree: w.worktree, branch: w.branch, repos: undefined };
    writeFileSync(join(w.worktree, "old.txt"), "old\n");
    const c = await s.projects.commit(tw, "Old task");
    expect("repos" in c && c.repos!.map((x) => x.path)).toEqual(["."]);
    expect((await s.projects.changed(tw, m)).map((r) => r.path)).toEqual(["."]);
    await s.projects.removeWorktree(tw, { deleteBranch: false, force: true });
    expect(existsSync(w.worktree)).toBe(false);
  });

  it("refreshRepos adds a new repository at the end and drops a vanished one", async () => {
    const s = setup();
    const outside = join(s.root, "outside");
    gitRepo(join(outside, "a"));
    gitRepo(join(outside, "b"));
    const p = await s.projects.create({ machine: "local", path: outside, repos: ["b", "a"] });
    gitRepo(join(outside, "c"));
    rmSync(join(outside, "b"), { recursive: true, force: true });
    const r = await s.projects.refreshRepos(p);
    expect(r.repos!.map((x) => x.path)).toEqual(["a", "c"]);
    expect(r.meta?.notes?.repos).toMatch(/c/);
    expect(s.projects.get(p.id)!.repos!.map((x) => x.path)).toEqual(["a", "c"]);
    // Nothing changed: the same project back, no note rewritten.
    expect(await s.projects.refreshRepos(r)).toEqual(r);
  });

  it("refreshRepos keeps a repository whose folder is still there but did not read as one this time", async () => {
    const s = setup();
    const outside = join(s.root, "outside2");
    gitRepo(join(outside, "a"));
    gitRepo(join(outside, "b"));
    const p = await s.projects.create({ machine: "local", path: outside });
    writeFileSync(join(outside, "b", ".git", "HEAD"), "garbage\n");
    const r = await s.projects.refreshRepos(p);
    expect(r.repos!.map((x) => x.path)).toEqual(["a", "b"]);
  });

  it("refreshRepos sees a remote added to (or taken from) a single repository after the project was made", async () => {
    const s = setup();
    const p = await s.projects.create({ machine: "local", path: s.dir });
    expect(p.remote).toBe(false);
    const origin = join(s.root, "origin-late.git");
    git(s.root, "init", "-q", "--bare", origin);
    git(s.dir, "remote", "add", "origin", origin);
    const r = await s.projects.refreshRepos(s.projects.get(p.id)!);
    expect(r.remote).toBe(true);
    expect(s.projects.get(p.id)!.remote).toBe(true);
    expect(r.repos).toBeUndefined();
    // Nothing changed: the same project back.
    expect(await s.projects.refreshRepos(r)).toEqual(r);
    git(s.dir, "remote", "remove", "origin");
    expect((await s.projects.refreshRepos(r)).remote).toBe(false);
  });

  it("refreshRepos sees a remote added to one repository of a project of many", async () => {
    const s = setup();
    const outside = join(s.root, "outside3");
    gitRepo(join(outside, "a"));
    gitRepo(join(outside, "b"));
    const p = await s.projects.create({ machine: "local", path: outside });
    expect(p.remote).toBe(false);
    const origin = join(s.root, "origin-b.git");
    git(s.root, "init", "-q", "--bare", origin);
    git(join(outside, "b"), "remote", "add", "origin", origin);
    const r = await s.projects.refreshRepos(p);
    expect(r.repos!.map((x) => [x.path, x.remote])).toEqual([["a", false], ["b", true]]);
    expect(r.remote).toBe(true);
    expect(r.meta?.notes?.repos).toBeUndefined();
  });

  it("a folder with too many repositories is refused", async () => {
    const s = setup();
    const many = join(s.root, "many");
    for (let i = 0; i < 51; i++) mkdirSync(join(many, `r${String(i).padStart(2, "0")}`, ".git"), { recursive: true });
    expect(await s.projects.check({ machine: "local", path: many })).toMatchObject({ kind: "refused", reason: expect.stringContaining("50") });
  });
});

/** A folder `many` with repositories api and web, each with a bare origin. */
function manyRepos(root: string): string {
  const many = join(root, "many");
  for (const n of ["api", "web"]) {
    const d = gitRepo(join(many, n));
    const origin = join(root, "origins", `${n}.git`);
    mkdirSync(dirname(origin), { recursive: true });
    git(root, "clone", "-q", "--bare", d, origin);
    git(d, "remote", "add", "origin", origin);
    git(d, "fetch", "-q", "origin");
    git(d, "remote", "set-head", "origin", "main");
  }
  return many;
}

describe("projects of many repositories: a task's workspace", () => {
  it("a task gets one workspace with a worktree per repository; changed and commit go per repository; removal takes all", async () => {
    const s = setup();
    const p = await s.projects.create({ machine: "local", path: manyRepos(s.root) });
    expect(p.repos!.map((r) => r.path)).toEqual(["api", "web"]);
    const t = task("t_many1", "Change both", p.id);
    const w = await s.projects.prepareWorktree(t, p);
    expect(w.repos).toEqual(["api", "web"]);
    for (const n of ["api", "web"]) expect(git(join(w.worktree, n), "rev-parse", "--abbrev-ref", "HEAD")).toBe(w.branch);
    const tw = { ...t, worktree: w.worktree, branch: w.branch, repos: w.repos };
    expect(await s.projects.changed(tw, p)).toEqual([]);
    writeFileSync(join(w.worktree, "web", "page.html"), "<p>hi</p>");
    const c = await s.projects.commit(tw, "Web page");
    expect("repos" in c && c.repos!.map((x) => x.path)).toEqual(["web"]);
    expect((await s.projects.changed(tw, p)).map((r) => r.path)).toEqual(["web"]);
    expect(await s.projects.commit(tw, "again")).toEqual({ nothing: true });
    await s.projects.push(tw, p);
    expect(git(join(s.root, "origins", "web.git"), "rev-parse", "--verify", `refs/heads/${w.branch}`)).toMatch(/^[0-9a-f]{40}$/);
    await s.projects.removeWorktree(tw, { deleteBranch: true, force: true });
    expect(existsSync(w.worktree)).toBe(false);
    expect(git(join(s.root, "many", "web"), "branch", "--list", w.branch)).toBe("");
  });

  it("a workspace that fails halfway leaves nothing behind, and the next try makes it whole", async () => {
    const s = setup();
    const p = await s.projects.create({ machine: "local", path: manyRepos(s.root) });
    const t = task("t_many5", "Halfway", p.id);
    // web's place in the workspace is taken by a folder that is not a worktree: adding it fails after api's was made.
    const taken = join(s.root, "data", "worktrees", p.id, t.id, "web");
    mkdirSync(taken, { recursive: true });
    writeFileSync(join(taken, "stray.txt"), "in the way\n");
    await expect(s.projects.prepareWorktree(t, p)).rejects.toThrow();
    const api = join(s.root, "many", "api");
    expect(git(api, "branch", "--list", branchFor(t))).toBe("");
    expect(git(api, "worktree", "list", "--porcelain")).not.toContain("t_many5");
    rmSync(taken, { recursive: true, force: true });
    const w = await s.projects.prepareWorktree(t, p);
    for (const n of ["api", "web"]) expect(git(join(w.worktree, n), "rev-parse", "--abbrev-ref", "HEAD")).toBe(w.branch);
  });

  it("with the root a repository: files go to the longest matching repository, and the root never takes a nested one", async () => {
    const s = setup();
    writeFileSync(join(s.dir, "README.md"), "root\n"); // not ignored on purpose: the root's .gitignore does not list api
    gitRepo(join(s.dir, "api"));
    const p = await s.projects.create({ machine: "local", path: s.dir });
    expect(p.repos!.map((r) => r.path)).toEqual([".", "api"]);
    const t = task("t_many2", "Nested", p.id);
    const w = await s.projects.prepareWorktree(t, p);
    const tw = { ...t, worktree: w.worktree, branch: w.branch, repos: w.repos };
    mkdirSync(join(w.worktree, "api", "src"));
    writeFileSync(join(w.worktree, "api", "src", "x.ts"), "export {};\n");
    writeFileSync(join(w.worktree, "top.txt"), "top\n");
    const c = await s.projects.commit(tw, "Only api", ["api/src/x.ts"]);
    expect("repos" in c && c.repos!.map((x) => x.path)).toEqual(["api"]);
    expect(git(join(w.worktree, "api"), "show", "--name-only", "--format=", "HEAD")).toBe("src/x.ts");
    const all = await s.projects.commit(tw, "The rest");
    expect("repos" in all && all.repos!.map((x) => x.path)).toEqual(["."]);
    // The root's commit holds top.txt and README, never the nested worktree as a gitlink.
    expect(git(w.worktree, "ls-tree", "--name-only", "HEAD")).not.toMatch(/^api$/m);
    expect(git(w.worktree, "ls-tree", "--name-only", "HEAD")).toMatch(/^top\.txt$/m);
    await s.projects.removeWorktree(tw, { deleteBranch: false, force: true });
    expect(existsSync(w.worktree)).toBe(false);
  });

  it("named files: '.' never commits a nested repository as a link, and a repository's own path commits in it", async () => {
    const s = setup();
    gitRepo(join(s.dir, "api"));
    const p = await s.projects.create({ machine: "local", path: s.dir });
    const t = task("t_many4", "Named", p.id);
    const w = await s.projects.prepareWorktree(t, p);
    const tw = { ...t, worktree: w.worktree, branch: w.branch, repos: w.repos };
    writeFileSync(join(w.worktree, "api", "y.ts"), "export {};\n");
    writeFileSync(join(w.worktree, "top.txt"), "top\n");
    const root = await s.projects.commit(tw, "Root", ["."]);
    expect("repos" in root && root.repos!.map((x) => x.path)).toEqual(["."]);
    expect(git(w.worktree, "ls-tree", "--name-only", "HEAD")).not.toMatch(/^api$/m);
    const api = await s.projects.commit(tw, "Api", ["api"]);
    expect("repos" in api && api.repos!.map((x) => x.path)).toEqual(["api"]);
    expect(git(join(w.worktree, "api"), "show", "--name-only", "--format=", "HEAD")).toBe("y.ts");
  });

  it("a repository inside another: the outer one's worktree comes first whatever the merge order, and never commits the inner one", async () => {
    const s = setup();
    const outer = join(s.root, "nest");
    gitRepo(join(outer, "api"));
    gitRepo(join(outer, "api", "lib"));
    const c = await s.projects.check({ machine: "local", path: outer });
    expect((c as { repos: Array<{ path: string }> }).repos.map((r) => r.path)).toEqual(["api", "api/lib"]);
    const p = await s.projects.create({ machine: "local", path: outer, repos: ["api/lib", "api"] });
    const t = task("t_nest", "Nested", p.id);
    const w = await s.projects.prepareWorktree(t, p);
    const tw = { ...t, worktree: w.worktree, branch: w.branch, repos: w.repos };
    writeFileSync(join(w.worktree, "api", "a.ts"), "export {};\n");
    writeFileSync(join(w.worktree, "api", "lib", "l.ts"), "export {};\n");
    const all = await s.projects.commit(tw, "Work");
    expect("repos" in all && all.repos!.map((x) => x.path).sort()).toEqual(["api", "api/lib"]);
    expect(git(join(w.worktree, "api"), "show", "--name-only", "--format=", "HEAD")).toBe("a.ts");
    expect(git(join(w.worktree, "api", "lib"), "show", "--name-only", "--format=", "HEAD")).toBe("l.ts");
    await s.projects.removeWorktree(tw, { deleteBranch: true, force: true });
    expect(existsSync(join(w.worktree, "api"))).toBe(false);
  });

  it("on another computer each repository is cloned beside the others and checked out in one workspace there", async () => {
    const away = realpathSync(mkdtempSync(join(tmpdir(), "owl-away-")));
    const s = setup({
      info: { workspacesRoot: away },
      call: async (_m, method, params) => {
        if (method === "repo.remoteUrl") return { url: await remoteUrl(params.repo) };
        if (method === "repo.away") return awayWorktree(params);
        if (method === "repo.awayRemove") return awayRemove(params);
        throw new Error(`unexpected ${method}`);
      },
    });
    const p = await s.projects.create({ machine: "local", path: manyRepos(s.root) });
    const t = task("t_many3", "Away", p.id);
    const w = await s.projects.prepareWorktree(t, p);
    const tw = { ...t, worktree: w.worktree, branch: w.branch, repos: w.repos };
    await s.projects.push(tw, p);
    const a = await s.projects.awayPrepare(tw, p, "mach_pc");
    for (const n of ["api", "web"]) expect(git(join(a.worktree, n), "rev-parse", "--abbrev-ref", "HEAD")).toBe(w.branch);
    const view = s.projects.awayView(p, "mach_pc");
    expect(existsSync(join(s.projects.repoView(view, p.repos![0]).path, ".git"))).toBe(true);
    await s.projects.awayRemove(tw, p, "mach_pc", a.worktree);
    expect(existsSync(join(a.worktree, "api"))).toBe(false);
  });
});

describe("projects of many repositories: what changed, on another computer", () => {
  it("a base that moved on since the clone there is not the task's change", async () => {
    const away = realpathSync(mkdtempSync(join(tmpdir(), "owl-away-")));
    const s = setup({
      info: { workspacesRoot: away },
      call: async (_m, method, params) => {
        if (method === "repo.remoteUrl") return { url: await remoteUrl(params.repo) };
        if (method === "repo.away") return awayWorktree(params);
        if (method === "repo.awayRemove") return awayRemove(params);
        if (method === "repo.status") return repoStatus(params.worktree, params.base, params.upstream ? { upstream: true } : undefined);
        throw new Error(`unexpected ${method}`);
      },
    });
    const p = await s.projects.create({ machine: "local", path: manyRepos(s.root) });
    // A first task clones the repositories there.
    const t1 = task("t_away1", "First", p.id);
    const w1 = await s.projects.prepareWorktree(t1, p);
    const tw1 = { ...t1, worktree: w1.worktree, branch: w1.branch, repos: w1.repos };
    await s.projects.push(tw1, p);
    const a1 = await s.projects.awayPrepare(tw1, p, "mach_pc");
    await s.projects.awayRemove(tw1, p, "mach_pc", a1.worktree);
    // api's base moves on (pushed), then a second task changes only web there.
    const api = join(s.root, "many", "api");
    writeFileSync(join(api, "later.txt"), "later\n");
    git(api, "add", "-A");
    git(api, "commit", "-q", "-m", "later");
    git(api, "push", "-q", "origin", "main");
    const t2 = task("t_away2", "Second", p.id);
    const w2 = await s.projects.prepareWorktree(t2, p);
    const tw2 = { ...t2, worktree: w2.worktree, branch: w2.branch, repos: w2.repos };
    await s.projects.push(tw2, p);
    const a2 = await s.projects.awayPrepare(tw2, p, "mach_pc");
    writeFileSync(join(a2.worktree, "web", "w.txt"), "w\n");
    git(join(a2.worktree, "web"), "add", "-A");
    git(join(a2.worktree, "web"), "-c", "user.email=t@e.st", "-c", "user.name=T", "commit", "-q", "-m", "web there");
    const view = s.projects.awayView(p, "mach_pc");
    expect((await s.projects.changed({ ...tw2, worktree: a2.worktree }, view)).map((r) => r.path)).toEqual(["web"]);
  });
});

describe("projects of many repositories: a pull request's description", () => {
  it("prEdit goes to the repository's computer with its forge", async () => {
    const s = setup();
    const p = await s.projects.create({ name: "App", machine: "PC", path: "/home/me/code/app" });
    const t = { ...task("t_e1", "Edit", p.id), worktree: "/home/me/piomio/projects/x/t_e1", branch: "piomio/edit-e1" };
    await s.projects.prEdit(t, s.projects.update(p.id, { meta: { forge: "gitlab" } }), 7, "Together with: web: PR #2");
    expect(s.calls.filter((c) => c.method === "repo.prEdit").map((c) => c.params)).toEqual([{ worktree: t.worktree, pr: 7, body: "Together with: web: PR #2", forge: "gitlab" }]);
  });
});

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

/** A project task row with its worktree, as the runner leaves it. */
async function workedTask(s: ReturnType<typeof setup>, p: Project, id: string, title: string, status: Task["status"], commit = false) {
  const t = task(id, title, p.id);
  const w = await s.projects.prepareWorktree(t, p);
  if (commit) {
    writeFileSync(join(w.worktree, `${id}.txt`), "work");
    git(w.worktree, "add", "-A");
    git(w.worktree, "-c", "user.email=t@e.st", "-c", "user.name=T", "commit", "-q", "-m", "work");
  }
  s.db
    .prepare("insert into tasks(id, agent_id, conversation_id, title, goal, created_by, status, project_id, branch, worktree, repos, created_at, updated_at) values (?, 'dev', 'c', ?, 'g', 'user', ?, ?, ?, ?, ?, '2026-12-06', '2026-12-06')")
    .run(id, title, status, p.id, w.branch, w.worktree, w.repos ? JSON.stringify(w.repos) : null);
  return w;
}

describe("a task started on a replica before another hub took over", () => {
  async function replica() {
    const mac = setup({ here: "rep_mac" });
    const p = await mac.projects.create({ name: "Site", path: mac.dir });
    const t = { projectId: p.id, ...(await workedTask(mac, p, "t_one", "Edit", "running")) };
    const ws = join(mac.dataDir, "workspaces");
    const handlers = new Map<string, (params: unknown) => unknown>();
    const node = new NodeRepo({
      policy: () => ({ ...defaultPolicy(), allowedDirs: [ws], workspacesRoot: ws }),
      guard: { deny: [join(mac.dataDir, "node")] },
      replicaWorktree: (path) => mac.projects.replicaWorktree(path),
      log: () => {},
      sandboxRun: async (spec) => {
        mac.runs.push(spec);
        return { code: 0, output: "ok", timedOut: false, violations: [] };
      },
    });
    node.register({ handle: (method, handler) => handlers.set(method, handler) });
    const call = async (method: string, params: unknown) => handlers.get(method)!(params);
    const leader = setup({
      here: "rep_vps",
      call: (machine, method, params) => {
        expect(machine).toBe("rep_mac");
        return call(method, params);
      },
    });
    return { mac, p, t, call, leader: leader.projects, cache: join(dirname(t.worktree), ".cache") };
  }

  it("runs verify and ships from the saved hub worktree through the replica's node", async () => {
    const { mac, p, t, leader, cache } = await replica();
    expect(await leader.run(t, p, ["verify"])).toMatchObject([{ code: 0 }]);
    expect(mac.runs[0]).toMatchObject({ cwd: t.worktree, allowWrite: [t.worktree, cache], env: { npm_config_cache: join(cache, "npm") } });
    writeFileSync(join(t.worktree, "change"), "ready");
    await expect(leader.commit(t, "edit", undefined, p)).resolves.toHaveProperty("commit");
    expect(await leader.head(t, p)).toBe(git(t.worktree, "rev-parse", "HEAD"));
    const origin = join(mac.root, "origin.git");
    git(mac.root, "clone", "-q", "--bare", mac.dir, origin);
    git(mac.dir, "remote", "add", "origin", origin);
    await leader.push(t, p);
    expect(git(origin, "rev-parse", t.branch)).toBe(git(t.worktree, "rev-parse", "HEAD"));
    const gh = fakeGh({ checks: [[{ name: "ci", bucket: "pass" }]] });
    const restore = gh.install();
    try {
      const pr = await leader.prCreate(t, p, { title: "Edit", body: "ready" });
      expect((await leader.prChecks(t, p, pr.number)).checks[0].bucket).toBe("pass");
      await expect(leader.merge(t, p, { pr: pr.number })).resolves.toMatchObject({ merged: true });
      expect(gh.state().prs![0].state).toBe("MERGED");
    } finally {
      restore();
    }
  });

  it("keeps the task, project cache and other folders separate", async () => {
    const { mac, p, t, call, cache } = await replica();
    const { worktree } = t;
    const sibling = await workedTask(mac, p, "t_two", "Other", "running");
    const run = (where: string, write = where) => call("repo.run", { worktree: where, commands: ["verify"], allowWrite: [write] });
    for (const path of [mac.dir, mac.dataDir, dirname(worktree), join(worktree, "nested"), join(dirname(worktree), "t_unknown"), join(mac.dataDir, "worktrees", "prj_other", "t_one")]) {
      await expect(run(path)).rejects.toBeInstanceOf(PathDenied);
      await expect(run(worktree, path)).rejects.toBeInstanceOf(PathDenied);
    }
    await expect(run(cache)).rejects.toBeInstanceOf(PathDenied);
    await expect(run(worktree, join(mac.dataDir, "workspaces"))).rejects.toBeInstanceOf(PathDenied);
    await expect(run(worktree, sibling.worktree)).rejects.toBeInstanceOf(PathDenied);
    await expect(run(worktree, worktree + "/../t_two")).rejects.toBeInstanceOf(PathDenied);
    await expect(call("sandbox.run", { cwd: worktree, command: "verify" })).rejects.toBeInstanceOf(PathDenied);
    await expect(call("repo.detect", { path: worktree })).rejects.toBeInstanceOf(PathDenied);
    await expect(call("repo.merge", { repo: mac.root, worktree, branch: t.branch, base: "main", pr: 1 })).rejects.toBeInstanceOf(PathDenied);
    symlinkSync(sibling.worktree, cache, "dir");
    await expect(run(worktree, cache)).rejects.toBeInstanceOf(PathDenied);
    renameSync(worktree, worktree + "-moved");
    symlinkSync(sibling.worktree, worktree, "dir");
    await expect(run(worktree)).rejects.toBeInstanceOf(PathDenied);
    await expect(call("repo.head", { worktree })).rejects.toBeInstanceOf(PathDenied);
    expect(mac.runs).toHaveLength(0);
  });

  it("allows Git in a checked-out member of a multi-repository task only while the worktree is registered here", async () => {
    const { mac, call } = await replica();
    const folder = join(mac.root, "many");
    gitRepo(join(folder, "api"));
    gitRepo(join(folder, "web"));
    const p = await mac.projects.create({ path: folder });
    const t = await workedTask(mac, p, "t_many", "Many", "running");
    const worktree = join(t.worktree, "api");
    const head = () => call("repo.head", { worktree });
    expect(await head()).toEqual({ head: git(worktree, "rev-parse", "HEAD") });
    mac.db.prepare("update tasks set repos = ? where id = ?").run('["web"]', "t_many");
    await expect(head()).rejects.toBeInstanceOf(PathDenied);
    mac.db.prepare("update tasks set repos = ?, worktree = null where id = ?").run('["api","web"]', "t_many");
    await expect(head()).rejects.toBeInstanceOf(PathDenied);
  });
});

describe("adding a project from a folder", () => {
  it("folders lists the hub's own computer and marks a project's folder", async () => {
    const s = setup();
    mkdirSync(join(s.root, "plain"));
    const p = await s.projects.create({ name: "Site", machine: "local", path: s.dir });
    const r = await s.projects.folders({ machine: "local", path: s.root });
    expect(r.machine).toBe("local");
    expect(r.path).toBe(s.root);
    expect(r.parent).toBe(dirname(s.root));
    expect(r.entries.map((e) => e.name)).toEqual(["site", "data", "plain"]);
    expect(r.entries.find((e) => e.name === "site")).toMatchObject({ repo: true, projectId: p.id });
    expect(r.entries.find((e) => e.name === "plain")?.projectId).toBeUndefined();
  });

  it("check: a repository, a plain folder with its preview, a refused folder, and a subfolder of a project", async () => {
    const s = setup();
    expect(await s.projects.check({ machine: "local", path: s.dir })).toMatchObject({ kind: "repo", root: s.dir, baseBranch: "main", name: "site", machine: "local" });
    const plain = join(s.root, "notes");
    mkdirSync(plain);
    writeFileSync(join(plain, "a.md"), "hello");
    expect(await s.projects.check({ machine: "local", path: plain })).toMatchObject({ kind: "init", name: "notes", preview: { files: 1, bytes: 5, capped: false } });
    expect(await s.projects.check({ machine: "local", path: homedir() })).toMatchObject({ kind: "refused", reason: expect.stringContaining("too wide") });
    const p = await s.projects.create({ machine: "local", path: s.dir });
    expect(p.name).toBe("site");
    mkdirSync(join(s.dir, "src"));
    expect(await s.projects.check({ machine: "local", path: join(s.dir, "src") })).toMatchObject({ kind: "repo", project: { id: p.id, name: "site" } });
  });

  it("a repository with no commit yet is made ready like a plain folder", async () => {
    const s = setup();
    const empty = join(s.root, "fresh");
    mkdirSync(empty);
    git(empty, "init", "-q", "-b", "main");
    writeFileSync(join(empty, "x.txt"), "x");
    expect(await s.projects.check({ machine: "local", path: empty })).toMatchObject({ kind: "init", preview: { files: 1 } });
    const p = await s.projects.create({ machine: "local", path: empty, init: true });
    expect(p).toMatchObject({ name: "fresh", baseBranch: "main" });
    expect(git(empty, "log", "--format=%s")).toBe("Start (Piomio)");
  });

  it("create with init makes a plain folder a project; without init it is refused", async () => {
    const s = setup();
    const plain = join(s.root, "notes");
    mkdirSync(plain);
    writeFileSync(join(plain, "a.md"), "hello");
    await expect(s.projects.create({ machine: "local", path: plain })).rejects.toMatchObject({ key: "projects.notRepo" });
    expect(existsSync(join(plain, ".git"))).toBe(false);
    const p = await s.projects.create({ machine: "local", path: plain, init: true });
    expect(p).toMatchObject({ name: "notes", path: plain, baseBranch: "main", remote: false });
    expect(git(plain, "ls-files")).toBe(".gitignore\na.md");
  });

  it("a node folder outside its lists: check says needsAllow; create without allow refuses; with allow allows it first", async () => {
    const order: string[] = [];
    let allowed = false;
    const s = setup({
      info: { projectRepos: [] },
      call: async (_m, method, params) => {
        order.push(method);
        if (method === "repo.detect") {
          if (!allowed) throw new Error("/home/me/other/app is outside the allowed folders");
          return { root: "/home/me/other/app", baseBranch: "dev", remote: false, dirty: false };
        }
        if (method === "repo.preview") return { files: 3, bytes: 30, capped: false, path: params.path, repo: true };
        return {};
      },
    });
    const c = await s.projects.check({ machine: "PC", path: "/home/me/other/app" });
    expect(c).toMatchObject({ kind: "repo", machine: "mach_pc", name: "app", needsAllow: { computer: "mach_pc", allowed: ["/home/me/code"] } });
    await expect(s.projects.create({ machine: "PC", path: "/home/me/other/app" })).rejects.toMatchObject({ key: "projects.needsAllow" });
    expect(s.allows).toEqual([]);
    const projects = s.projects as any;
    projects.h.setProjectRepo = async (machine: string, path: string, on: boolean) => {
      s.allows.push({ machine, path, on });
      allowed = true;
    };
    order.length = 0;
    const p = await s.projects.create({ machine: "PC", path: "/home/me/other/app", allow: true });
    expect(s.allows).toEqual([{ machine: "mach_pc", path: "/home/me/other/app", on: true }]);
    expect(p).toMatchObject({ machine: "mach_pc", path: "/home/me/other/app", baseBranch: "dev" });
    expect(order.at(-1)).toBe("repo.detect");
  });

  it("a node folder of repositories outside its lists: after the yes it is a project of many, never git init", async () => {
    let allowed = false;
    const s = setup({
      info: { projectRepos: [] },
      call: async (_m, method, params) => {
        if (method === "repo.detect") throw new Error(allowed ? "/home/me/other/many is not a git repository" : "/home/me/other/many is outside the allowed folders");
        if (method === "repo.scan") {
          if (!allowed) throw new Error("/home/me/other/many is outside the allowed folders");
          return { repos: ["api", "web"].map((n) => ({ path: n, root: `/home/me/other/many/${n}`, baseBranch: "main", remote: false, empty: false })), loose: [] };
        }
        if (method === "repo.preview") return { files: 9, bytes: 90, capped: false, path: params.path, repo: false };
        if (method === "repo.init") throw new Error("git init over a folder of repositories");
        return {};
      },
    });
    (s.projects as any).h.setProjectRepo = async (machine: string, path: string, on: boolean) => {
      s.allows.push({ machine, path, on });
      allowed = true;
    };
    expect(await s.projects.check({ machine: "PC", path: "/home/me/other/many" })).toMatchObject({ needsAllow: { computer: "mach_pc" } });
    const p = await s.projects.create({ machine: "PC", path: "/home/me/other/many", allow: true, init: true });
    expect(p.repos!.map((r) => r.path)).toEqual(["api", "web"]);
    expect(s.calls.map((c) => c.method)).not.toContain("repo.init");
  });

  it("a node folder that is no repository goes through repo.init after the yes", async () => {
    let made = false;
    const s = setup({
      call: async (_m, method, params) => {
        if (method === "repo.detect") {
          if (!made) throw new Error("/home/me/code/notes is not a git repository");
          return { root: "/home/me/code/notes", baseBranch: "main", remote: false, dirty: false };
        }
        if (method === "repo.preview") return { files: 2, bytes: 9, capped: false, path: params.path, repo: false };
        if (method === "repo.init") {
          made = true;
          return { root: "/home/me/code/notes", baseBranch: "main" };
        }
        return {};
      },
    });
    expect(await s.projects.check({ machine: "PC", path: "/home/me/code/notes" })).toMatchObject({ kind: "init", preview: { files: 2, bytes: 9 } });
    expect((await s.projects.check({ machine: "PC", path: "/home/me/code/notes" })).needsAllow).toBeUndefined();
    await expect(s.projects.create({ machine: "PC", path: "/home/me/code/notes" })).rejects.toMatchObject({ key: "projects.notRepo" });
    const p = await s.projects.create({ machine: "PC", path: "/home/me/code/notes", init: true });
    expect(p.path).toBe("/home/me/code/notes");
    expect(s.calls.map((c) => c.method)).toContain("repo.init");
  });

  it("a computer from before projectRepos: a folder outside its allowed ones is refused with an update hint", async () => {
    const s = setup({
      call: async (_m, method, params) => {
        if (method === "repo.detect") throw new Error("/home/me/other is outside the allowed folders");
        if (method === "repo.preview") return { files: 1, bytes: 1, capped: false, path: params.path, repo: true };
        return {};
      },
    });
    expect(await s.projects.check({ machine: "PC", path: "/home/me/other" })).toMatchObject({ kind: "refused", reason: expect.stringContaining("too old") });
  });

  it("a computer too old for the picker says to update it", async () => {
    const s = setup({
      call: async (_m, method) => {
        if (method === "repo.folders") throw Object.assign(new Error("Method not found"), { code: RpcCodes.MethodNotFound });
        return {};
      },
    });
    await expect(s.projects.folders({ machine: "PC" })).rejects.toMatchObject({ key: "projects.olderComputer" });
  });
});

describe("archiving a project", () => {
  it("archive without files keeps worktrees and stops tasks", async () => {
    const s = setup();
    const p = await s.projects.create({ machine: "local", path: s.dir });
    const w = await workedTask(s, p, "task_aaaa1111", "Header", "running", true);
    expect(await s.projects.archiveSummary(p.id)).toEqual({ atWork: 1, worktrees: 1, branches: 1, unmerged: 1, reachable: true });
    const a = await s.projects.archive(p.id, { removeFiles: false });
    expect(a.archivedAt).toBeTruthy();
    expect(s.stops).toEqual([{ projectId: p.id }]);
    expect(existsSync(w.worktree)).toBe(true);
    expect(git(s.dir, "branch", "--list", w.branch)).toContain(w.branch);
    expect(s.events.at(-1)).toMatchObject({ id: p.id, archivedAt: a.archivedAt });
  });

  it("archive with files is archived first: files that cannot go are said, and the project stays archived", async () => {
    const s = setup({
      call: async (_m, method) => {
        if (method === "repo.detect") return { root: "/home/me/code/app", baseBranch: "main", remote: false, dirty: false };
        if (method === "repo.branches") return [{ branch: "piomio/stuck-1", exists: true, merged: false }];
        if (method === "repo.worktreeRemove") throw new Error("/home/me/code/app is outside the allowed folders");
        return {};
      },
    });
    const p = await s.projects.create({ machine: "mach_pc", path: "/home/me/code/app" });
    s.db
      .prepare("insert into tasks(id, agent_id, conversation_id, title, goal, created_by, status, project_id, branch, worktree, created_at, updated_at) values ('task_dddd4444', 'dev', 'c', 'Stuck', 'g', 'user', 'done', ?, 'piomio/stuck-1', '/home/me/piomio/projects/x/task_dddd4444', '2026-12-06', '2026-12-06')")
      .run(p.id);
    await expect(s.projects.archive(p.id, { removeFiles: true })).rejects.toMatchObject({ key: "projects.filesLeft" });
    expect(s.projects.get(p.id)?.archivedAt).toBeTruthy();
  });

  it("delete goes through when the repository is gone, and the task copies Piomio made go with it", async () => {
    const s = setup();
    const p = await s.projects.create({ machine: "local", path: s.dir });
    const w = await workedTask(s, p, "task_eeee5555", "Orphan", "done", true);
    await s.projects.archive(p.id, { removeFiles: false });
    rmSync(s.dir, { recursive: true, force: true });
    await s.projects.delete(p.id, { forgetFolder: false });
    expect(s.projects.get(p.id)).toBeUndefined();
    expect(existsSync(w.worktree)).toBe(false);
  });

  it("archive with files of a project of many removes each repository's worktree and branch", async () => {
    const s = setup();
    const p = await s.projects.create({ machine: "local", path: manyRepos(s.root) });
    const w = await workedTask(s, p, "task_dddd4444", "Many", "done");
    await s.projects.archive(p.id, { removeFiles: true });
    expect(existsSync(w.worktree)).toBe(false);
    for (const n of ["api", "web"]) expect(git(join(s.root, "many", n), "branch", "--list", "piomio/*")).toBe("");
  });

  it("archive with files removes worktrees and unmerged branches, and only Piomio's", async () => {
    const s = setup();
    const p = await s.projects.create({ machine: "local", path: s.dir });
    const w1 = await workedTask(s, p, "task_bbbb2222", "One", "done", true);
    const w2 = await workedTask(s, p, "task_cccc3333", "Two", "cancelled");
    git(s.dir, "branch", "mine");
    await s.projects.archive(p.id, { removeFiles: true });
    expect(existsSync(w1.worktree)).toBe(false);
    expect(existsSync(w2.worktree)).toBe(false);
    expect(git(s.dir, "branch", "--list", "piomio/*")).toBe("");
    expect(git(s.dir, "branch", "--list", "mine")).toContain("mine");
    expect(git(s.dir, "rev-parse", "--abbrev-ref", "HEAD")).toBe("main");
    expect(existsSync(join(s.dir, "README.md"))).toBe(true);
    expect((s.db.prepare("select worktree from tasks where id = 'task_bbbb2222'").get() as any).worktree).toBeNull();
  });

  it("archive with files on an unreachable computer is refused; without files it works", async () => {
    const s = setup({ online: false });
    const p = await s.projects.create({ machine: "PC", path: "~/code/app" });
    expect((await s.projects.archiveSummary(p.id)).reachable).toBe(false);
    await expect(s.projects.archive(p.id, { removeFiles: true })).rejects.toMatchObject({ key: "projects.offline" });
    expect((await s.projects.archive(p.id, { removeFiles: false })).archivedAt).toBeTruthy();
  });

  it("restore brings it back; delete only when archived, emits project.removed", async () => {
    const s = setup();
    const p = await s.projects.create({ machine: "local", path: s.dir });
    const w = await workedTask(s, p, "task_dddd4444", "Left", "done", true);
    await expect(s.projects.delete(p.id, { forgetFolder: false })).rejects.toMatchObject({ key: "projects.notArchived" });
    await s.projects.archive(p.id, { removeFiles: false });
    expect(() => s.projects.assertActive(s.projects.get(p.id)!)).toThrow(expect.objectContaining({ key: "projects.archived" }));
    const back = s.projects.restore(p.id);
    expect(back.archivedAt).toBeUndefined();
    s.projects.assertActive(back);
    await s.projects.archive(p.id, { removeFiles: false });
    await s.projects.delete(p.id, { forgetFolder: false });
    expect(s.projects.get(p.id)).toBeUndefined();
    expect(s.removed).toEqual([p.id]);
    expect(existsSync(w.worktree)).toBe(false);
    expect(existsSync(join(s.dir, "README.md"))).toBe(true);
    expect(s.db.prepare("select project_id, worktree from tasks where id = 'task_dddd4444'").get()).toEqual({ project_id: null, worktree: null });
  });

  it("delete with worktrees left on an offline computer is refused; forgetFolder takes the folder back", async () => {
    const s = setup({ info: { projectRepos: ["/home/me/code/app"] } });
    const p = await s.projects.create({ machine: "PC", path: "~/code/app" });
    s.db
      .prepare("insert into tasks(id, agent_id, conversation_id, title, goal, created_by, status, project_id, branch, worktree, created_at, updated_at) values ('task_e', 'dev', 'c', 'E', 'g', 'user', 'done', ?, 'piomio/e-0000', '/home/me/piomio/projects/x/task_e', '2026-12-06', '2026-12-06')")
      .run(p.id);
    await s.projects.archive(p.id, { removeFiles: false });
    (s.projects as any).h.online = () => false;
    await expect(s.projects.delete(p.id, { forgetFolder: true })).rejects.toMatchObject({ key: "projects.offline" });
    (s.projects as any).h.online = () => true;
    await s.projects.delete(p.id, { forgetFolder: true });
    expect(s.calls.filter((c) => c.method === "repo.worktreeRemove").map((c) => c.params)).toEqual([
      { repo: "/home/me/code/app", path: "/home/me/piomio/projects/x/task_e", branch: "piomio/e-0000", deleteBranch: true, force: true },
    ]);
    expect(s.allows).toEqual([{ machine: "mach_pc", path: "/home/me/code/app", on: false }]);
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

describe("a project's workflows, description, facts and agents", () => {
  const ship = (o: Partial<Workflow> = {}): Workflow => ({
    id: "",
    name: "Classic CI",
    maxRounds: 3,
    stages: [
      { id: "code", nodes: [{ id: "code", kind: "code", thinking: { brain: "claude-code", model: "opus", effort: "high" } }] },
      { id: "checks", nodes: [{ id: "checks", kind: "run", commands: ["test"] }] },
      { id: "ship", nodes: [{ id: "ship", kind: "ship", ship: { pr: false, waitCi: false, merge: true } }] },
    ],
    ...o,
  });

  it("saves a whole workflow with an id from its name, one default, and refuses one with problems", async () => {
    const s = setup();
    const p = await s.projects.create({ name: "Site", machine: "local", path: s.dir });
    const a = s.projects.saveWorkflow(p.id, { ...ship(), junk: 1, stages: ship().stages.map((st) => ({ ...st, extra: true })) });
    expect(a.workflows).toHaveLength(1);
    expect(a.workflows![0]).toMatchObject({ id: "classic-ci", name: "Classic CI", isDefault: true });
    expect(a.workflows![0]).not.toHaveProperty("junk");
    expect(a.workflows![0].stages[0]).not.toHaveProperty("extra");
    const b = s.projects.saveWorkflow(p.id, ship({ name: "Classic CI", isDefault: true }));
    expect(b.workflows!.map((w) => [w.id, !!w.isDefault])).toEqual([["classic-ci", false], ["classic-ci-2", true]]);
    // Saved again by its id: replaced in place.
    const c = s.projects.saveWorkflow(p.id, { ...b.workflows![0], name: "Renamed" }, { id: "classic-ci" });
    expect(c.workflows!.map((w) => w.name)).toEqual(["Renamed", "Classic CI"]);
    expect(() => s.projects.saveWorkflow(p.id, ship(), { id: "nope" })).toThrow(expect.objectContaining({ key: "workflow.notFound" }));
    // A repository without a remote has no pull requests.
    const bad = { ...ship(), stages: [...ship().stages.slice(0, 2), { id: "ship", nodes: [{ id: "ship", kind: "ship", ship: { pr: true, waitCi: true, merge: true, method: "squash", junk: 1 } }] }] };
    expect(() => s.projects.saveWorkflow(p.id, bad)).toThrow(expect.objectContaining({ key: "workflow.invalid", params: { problems: expect.stringContaining("no remote") } }));
    expect(() => s.projects.saveWorkflow(p.id, { name: "x" })).toThrow(expect.objectContaining({ key: "projects.bad" }));
    // Deleting the default makes the next one the default; deleting the last leaves none (Quick).
    const d = s.projects.deleteWorkflow(p.id, "classic-ci-2");
    expect(d.workflows!.map((w) => [w.id, !!w.isDefault])).toEqual([["classic-ci", true]]);
    expect(s.projects.deleteWorkflow(p.id, "classic-ci").workflows).toBeUndefined();
    expect(() => s.projects.deleteWorkflow(p.id, "classic-ci")).toThrow(expect.objectContaining({ key: "workflow.notFound" }));
    // Kept in the table.
    s.projects.saveWorkflow(p.id, ship());
    expect(new ProjectStore(s.db).get(p.id)?.workflows?.[0].stages[1].nodes[0]).toEqual({ id: "checks", kind: "run", commands: ["test"] });
  });

  it("a node's computer is kept by its id; the project's own is no computer of its own; an unknown one is refused", async () => {
    const s = setup();
    const p = await s.projects.create({ name: "Site", machine: "local", path: s.dir });
    const on = (machine: string) => ({ ...ship(), stages: [ship().stages[0], { id: "checks", nodes: [{ id: "checks", kind: "run", commands: ["test"], machine }] }] });
    // No remote: a node elsewhere has no way to get the code.
    expect(() => s.projects.saveWorkflow(p.id, on("PC"))).toThrow(expect.objectContaining({ key: "workflow.invalid", params: { problems: expect.stringContaining("remote") } }));
    s.db.prepare("update projects set remote = 1 where id = ?").run(p.id);
    expect(s.projects.saveWorkflow(p.id, on("PC")).workflows![0].stages[1].nodes[0].machine).toBe("mach_pc");
    expect(s.projects.saveWorkflow(p.id, on("local"), { id: "classic-ci" }).workflows![0].stages[1].nodes[0]).not.toHaveProperty("machine");
    expect(() => s.projects.saveWorkflow(p.id, on("Nowhere"))).toThrow(expect.objectContaining({ key: "agents.folder.computer" }));
  });

  it("description and facts change with update; facts keep only known fields", async () => {
    const s = setup();
    const p = await s.projects.create({ name: "Site", machine: "local", path: s.dir });
    const u = s.projects.update(p.id, { description: " A shop. ", meta: { version: "2.0", repoUrl: "https://github.com/me/site", stack: ["TS", ""], links: [{ label: "Prod", url: "https://site.example" }, { label: "x", url: "ftp://x" }], notes: { owner: "me" }, junk: 1 } as any });
    expect(u).toMatchObject({ description: "A shop.", meta: { version: "2.0", repoUrl: "https://github.com/me/site", stack: ["TS"], links: [{ label: "Prod", url: "https://site.example" }], notes: { owner: "me" } } });
    expect(u.meta).not.toHaveProperty("junk");
    expect(new ProjectStore(s.db).get(p.id)).toMatchObject({ description: "A shop.", meta: { version: "2.0" } });
    expect(() => s.projects.update(p.id, { meta: { repoUrl: "javascript:alert(1)" } })).toThrow(expect.objectContaining({ key: "projects.bad" }));
    const cleared = s.projects.update(p.id, { description: "", meta: {} });
    expect(cleared.description).toBeUndefined();
    expect(cleared.meta).toBeUndefined();
  });

  it("agents with access: the ones it was made with; a project made before access is open to all", async () => {
    const s = setup();
    const p = await s.projects.create({ name: "Site", machine: "local", path: s.dir, agents: ["assistant", "dev", "assistant"] });
    expect(p.agents).toEqual(["assistant", "dev"]);
    expect(s.projects.canUse(p, "dev")).toBe(true);
    expect(s.projects.canUse(p, "writer")).toBe(false);
    expect(s.projects.canUse({ agents: undefined }, "writer")).toBe(true);
  });

  it("a run node's commands: names from run become their commands, in the sandbox, stopping at the first failure", async () => {
    const s = setup({ run: async (spec) => (spec.command === "npm test" ? { code: 1, output: "x".repeat(30_000), timedOut: false, violations: [] } : { code: 0, output: "ok", timedOut: false, violations: [] }) });
    const p = s.projects.update((await s.projects.create({ name: "Site", machine: "local", path: s.dir })).id, { run: { test: "npm test" } });
    const wt = join(s.dataDir, "worktrees", p.id, "t1");
    mkdirSync(wt, { recursive: true });
    const r = await s.projects.run({ worktree: wt }, p, ["npm run lint", "test", "npm run build"]);
    expect(r.map((x) => [x.command, x.code])).toEqual([["npm run lint", 0], ["npm test", 1]]);
    expect(r[1].output.length).toBeLessThanOrEqual(20_001);
    expect(s.runs.map((x) => x.command)).toEqual(["npm run lint", "npm test"]);
    expect(s.runs[0]).toMatchObject({ cwd: wt, allowWrite: [wt, join(dirname(wt), ".cache")] });
    expect(s.runs[0].denyRead.length).toBeGreaterThan(0);
  });

  it("on a paired computer the steps go through repo.*", async () => {
    const s = setup({
      call: async (_m, method) => {
        if (method === "repo.detect") return { root: "/home/me/code/app", baseBranch: "main", remote: true, dirty: false };
        if (method === "repo.run") return { results: [{ command: "npm test", code: 0, output: "ok", timedOut: false, violations: [] }] };
        if (method === "repo.prView") return { pr: null };
        if (method === "repo.info") return { stack: ["Go"] };
        return {};
      },
    });
    const p = s.projects.update((await s.projects.create({ name: "App", machine: "PC", path: "/home/me/code/app" })).id, { run: { test: "npm test" } });
    const t = { worktree: "/home/me/piomio/projects/x/t1", branch: "piomio/a-0001" };
    expect(await s.projects.run(t, p, ["test"])).toEqual([{ command: "npm test", code: 0, output: "ok", timedOut: false, violations: [] }]);
    expect(await s.projects.prView(t, p, "piomio/a-0001")).toBeUndefined();
    await s.projects.push(t, p);
    expect(await s.projects.detect(p)).toEqual({ stack: ["Go"] });
    // GitLab runs there too (glab); Bitbucket never goes to the computer: the hub calls its API with the vault's token.
    const gitlab = s.projects.update(p.id, { meta: { forge: "gitlab" } });
    expect(await s.projects.prView(t, gitlab, 41)).toBeUndefined();
    const bitbucket = s.projects.update(p.id, { meta: { forge: "bitbucket", repoUrl: "https://bitbucket.org/team/app" } });
    await expect(s.projects.prView(t, bitbucket, 41)).rejects.toThrow(/bitbucket unavailable \(token\)/);
    expect(s.calls.filter((c) => c.method !== "repo.detect" && c.method !== "repo.scan").map((c) => [c.method, c.params])).toEqual([
      ["repo.run", { worktree: t.worktree, commands: ["npm test"], allowWrite: [t.worktree, "/home/me/piomio/projects/x/.cache"], env: expect.any(Object), timeoutMs: 30 * 60_000 }],
      // No forge set: the remote's host decides (none known here: GitHub).
      ["repo.info", { repo: "/home/me/code/app", base: "main" }],
      ["repo.prView", { worktree: t.worktree, pr: "piomio/a-0001", forge: "github" }],
      ["repo.push", { worktree: t.worktree, branch: "piomio/a-0001" }],
      ["repo.info", { repo: "/home/me/code/app", base: "main" }],
      ["repo.prView", { worktree: t.worktree, pr: 41, forge: "gitlab" }],
    ]);
    // The forge's token is kept only as a vault reference.
    expect(s.projects.update(p.id, { meta: { forge: "bitbucket", forgeToken: " vault://bb_token#token " } }).meta).toEqual({ forge: "bitbucket", forgeToken: "vault://bb_token#token" });
    expect(() => s.projects.update(p.id, { meta: { forge: "bitbucket", forgeToken: "ATBBsecret123" } })).toThrow(expect.objectContaining({ key: "projects.forgeTokenRef" }));
  });
});

describe("a workflow from outside keeps what a node says about its worktree", () => {
  it("workspace read or write stays; anything else goes", async () => {
    const { cleanWorkflow } = await import("../src/projects/index.ts");
    const w = (workspace: unknown) => cleanWorkflow({ name: "W", maxRounds: 3, stages: [{ id: "a", nodes: [{ id: "a", kind: "agent", workspace }] }] }).stages[0].nodes[0].workspace;
    expect(w("read")).toBe("read");
    expect(w("write")).toBe("write");
    expect(w("bogus")).toBeUndefined();
  });
});

describe("a workflow and project facts keep what targeted rework reads", () => {
  it("cleanWorkflow keeps paths and repeat", async () => {
    const { cleanWorkflow } = await import("../src/projects/index.ts");
    const w = cleanWorkflow({
      name: "W",
      maxRounds: 3,
      stages: [{ id: "a", nodes: [{ id: "tr", kind: "agent", paths: [" content/ru/** ", "../x", "/abs", "a/../b"], repeat: "once" }, { id: "rv", kind: "review", repeat: "once" }] }],
    });
    expect(w.stages[0].nodes[0].paths).toEqual(["content/ru/**"]);
    expect(w.stages[0].nodes[0].repeat).toBe("once");
    expect(w.stages[0].nodes[1].repeat).toBeUndefined();
    expect(w.stages[0].nodes[1].paths).toBeUndefined();
  });

  it("cleanMeta keeps keepApproval and protectedPaths", async () => {
    const { cleanMeta } = await import("../src/projects/index.ts");
    expect(cleanMeta({ keepApproval: "same", protectedPaths: ["infra/**"] })).toEqual({ keepApproval: "same", protectedPaths: ["infra/**"] });
    expect(cleanMeta({ keepApproval: "sometimes" })).toEqual({});
  });
});

describe("commit facts, deltas and CI re-runs through the project", () => {
  it("a single repository: facts under '.', a delta with project-relative paths", async () => {
    const s = setup();
    const p = await s.projects.create({ machine: "local", path: s.dir });
    const t = task("t_facts1", "Facts", p.id);
    const w = await s.projects.prepareWorktree(t, p);
    const tw = { ...t, worktree: w.worktree, branch: w.branch };
    writeFileSync(join(w.worktree, "a.txt"), "a\n");
    git(w.worktree, "add", "-A");
    git(w.worktree, "-c", "user.email=t@e.st", "-c", "user.name=T", "commit", "-q", "-m", "a");
    const f = await s.projects.facts(tw, p);
    expect(Object.keys(f!)).toEqual(["."]);
    expect(f!["."].patch).toMatch(/^[0-9a-f]{40}$/);
    writeFileSync(join(w.worktree, "b.txt"), "b\n");
    git(w.worktree, "add", "-A");
    git(w.worktree, "-c", "user.email=t@e.st", "-c", "user.name=T", "commit", "-q", "-m", "b");
    expect(await s.projects.delta(tw, p, f!)).toEqual({ files: [{ path: "b.txt", added: 1, deleted: 0, status: "A", inChange: false }] });
  });

  it("many repositories: facts per repository; a delta joins the repository's path and skips unchanged ones", async () => {
    const s = setup();
    const p = await s.projects.create({ machine: "local", path: manyRepos(s.root) });
    const t = task("t_facts2", "Facts", p.id);
    const w = await s.projects.prepareWorktree(t, p);
    const tw = { ...t, worktree: w.worktree, branch: w.branch, repos: w.repos };
    const f = await s.projects.facts(tw, p);
    expect(Object.keys(f!).sort()).toEqual(["api", "web"]);
    expect(f!.api.patch).toBe("");
    writeFileSync(join(w.worktree, "web", "w.txt"), "w\n");
    git(join(w.worktree, "web"), "add", "-A");
    git(join(w.worktree, "web"), "-c", "user.email=t@e.st", "-c", "user.name=T", "commit", "-q", "-m", "w");
    expect(await s.projects.delta(tw, p, f!)).toEqual({ files: [{ path: "web/w.txt", added: 1, deleted: 0, status: "A", inChange: false }] });
  });

  it("a computer too old for repo.facts gives no facts, with no throw", async () => {
    const s = setup({
      call: async (_m, method) => {
        if (method === "repo.detect") return { root: "/home/me/code/app", baseBranch: "main", remote: true, dirty: false };
        if (method === "repo.facts") throw Object.assign(new Error("Method not found"), { code: RpcCodes.MethodNotFound });
        return {};
      },
    });
    const p = await s.projects.create({ machine: "PC", path: "/home/me/code/app" });
    expect(await s.projects.facts({ worktree: "/home/me/piomio/projects/x/t" }, p)).toBeUndefined();
  });

  it("ciRerun re-runs the failing GitHub runs; a forge without it says no", async () => {
    const gh = fakeGh({});
    const restore = gh.install();
    try {
      const s = setup();
      const p = await s.projects.create({ machine: "local", path: s.dir });
      const gp = s.projects.update(p.id, { meta: { forge: "github" } });
      expect(await s.projects.ciRerun({ worktree: s.dir }, gp, ["777", "x; rm"])).toBe(true);
      expect(gh.state().calls).toContainEqual(["run", "rerun", "777", "--failed"]);
      expect(gh.state().calls!.length).toBe(1);
      const gl = s.projects.update(p.id, { meta: { forge: "gitlab" } });
      expect(await s.projects.ciRerun({ worktree: s.dir }, gl, ["777"])).toBe(false);
    } finally {
      restore();
    }
  });
});
