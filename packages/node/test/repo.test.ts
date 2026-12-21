// Projects on a paired computer (repo.ts): git for a project's repository and its worktrees, the person's folder
// picker, and setup commands in their sandbox, each only where projects may work.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { fakeGh, type FakeGh } from "@piomio/testkit";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, realpathSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { NodeRepo } from "../src/repo.ts";
import { defaultPolicy, type Policy } from "../src/policy.ts";

function fakePeer() {
  const handlers = new Map<string, (p: any) => unknown>();
  return {
    handle(m: string, h: (p: any) => unknown) {
      handlers.set(m, h);
    },
    call(m: string, p: unknown) {
      const h = handlers.get(m);
      if (!h) throw new Error(`no handler ${m}`);
      return Promise.resolve(h(p));
    },
  };
}

function setup(commands: boolean, o: { projectRepos?: string[] } = {}) {
  const root = mkdtempSync(join(tmpdir(), "owl-node-repo-"));
  const ws = join(root, "ws");
  mkdirSync(join(ws, "projects", "p1", "t1"), { recursive: true });
  const policy: Policy = { ...defaultPolicy(root), allowedDirs: [join(root, "code")], workspacesRoot: ws, exec: { enabled: commands, allowCommands: [] }, projectRepos: o.projectRepos ?? [] };
  mkdirSync(join(root, "code"), { recursive: true });
  const runs: any[] = [];
  const repo = new NodeRepo({
    policy: () => policy,
    home: root,
    guard: {},
    log: () => {},
    sandboxRun: async (spec) => {
      runs.push(spec);
      return { code: 0, output: "ok", timedOut: false, violations: [] };
    },
  });
  const peer = fakePeer();
  repo.register(peer as any);
  return { root, ws, peer, runs };
}

describe("node projects", () => {
  it("a standalone node never infers a hub's worktrees from the workspaces path or project permissions", async () => {
    const s = setup(false);
    const worktree = join(s.root, "worktrees", "prj_site", "t_one");
    mkdirSync(worktree, { recursive: true });
    const peer = fakePeer();
    new NodeRepo({
      policy: () => ({ ...defaultPolicy(s.root), workspacesRoot: s.ws, projectRepos: [worktree], allowedDirs: [s.ws] }),
      guard: {},
      log: () => {},
    }).register(peer);
    await expect(peer.call("repo.run", { worktree, commands: ["verify"] })).rejects.toThrow(/outside the allowed folders/);
    await expect(peer.call("repo.commit", { worktree, message: "edit" })).rejects.toThrow(/outside the allowed folders/);
  });

  it("sandbox.run checks its folders and runs in the worktree", async () => {
    const s = setup(false);
    const wt = join(s.ws, "projects", "p1", "t1");
    await expect(s.peer.call("sandbox.run", { command: "npm ci", cwd: "/etc", allowWrite: ["/etc"], timeoutMs: 5000 })).rejects.toThrow();
    await expect(s.peer.call("sandbox.run", { command: "npm ci", cwd: wt, allowWrite: ["/etc"], timeoutMs: 5000 })).rejects.toThrow();
    expect(s.runs).toHaveLength(0);
    await expect(s.peer.call("sandbox.run", { command: "npm ci", cwd: wt, allowWrite: [wt], timeoutMs: 5000 })).resolves.toMatchObject({ code: 0 });
    expect(s.runs[0]).toMatchObject({ command: "npm ci", allowWrite: [expect.stringContaining("t1")] });
  });

  it("sandbox.run keeps this computer's credentials closed and its network shut, whatever the hub sends", async () => {
    const s = setup(false);
    const wt = join(s.ws, "projects", "p1", "t1");
    await s.peer.call("sandbox.run", { command: "npm ci", cwd: wt, allowWrite: [wt], denyRead: [], proxy: "http://203.0.113.5:8080", timeoutMs: 5000 });
    expect(s.runs[0].denyRead).toContain(join(homedir(), ".ssh"));
    expect(s.runs[0].proxy).toBeUndefined();
  });

  it("repo.* work on a repo in the allowed folders, worktrees only under projects", async () => {
    const s = setup(false);
    const code = realpathSync(join(s.root, "code"));
    const git = (cwd: string, ...a: string[]) => execFileSync("git", a, { cwd, encoding: "utf8" }).trim();
    git(code, "init", "-q", "-b", "main");
    git(code, "config", "user.email", "t@example.com");
    git(code, "config", "user.name", "T");
    writeFileSync(join(code, "a.txt"), "a");
    git(code, "add", "-A");
    git(code, "commit", "-q", "-m", "first");
    await expect(s.peer.call("repo.detect", { path: code })).resolves.toMatchObject({ root: code, baseBranch: "main" });
    await expect(s.peer.call("repo.detect", { path: s.root })).rejects.toThrow();
    const wt = join(s.ws, "projects", "p1", "t2");
    // Never outside the projects folder, never a branch that reads as an option.
    await expect(s.peer.call("repo.worktreeAdd", { repo: code, path: join(code, "inside"), branch: "piomio/x-0001", base: "main" })).rejects.toThrow();
    await expect(s.peer.call("repo.worktreeAdd", { repo: code, path: wt, branch: "--orphan", base: "main" })).rejects.toThrow();
    await s.peer.call("repo.worktreeAdd", { repo: code, path: wt, branch: "piomio/x-0001", base: "main" });
    expect(git(wt, "rev-parse", "--abbrev-ref", "HEAD")).toBe("piomio/x-0001");
    writeFileSync(join(wt, "b.txt"), "b");
    await expect(s.peer.call("repo.status", { worktree: wt, base: "main" })).resolves.toEqual({ files: [{ path: "b.txt", status: "??" }], ahead: 0 });
    await expect(s.peer.call("repo.commit", { worktree: wt, message: "b" })).resolves.toHaveProperty("commit");
    await expect(s.peer.call("repo.commit", { worktree: code, message: "main" })).rejects.toThrow();
    await expect(s.peer.call("repo.worktreeRemove", { repo: code, path: wt, branch: "piomio/x-0001", deleteBranch: true })).resolves.toEqual({ branchDeleted: false });
    expect(existsSync(wt)).toBe(false);
  });

});

describe("project repositories on a node", () => {
  it("repo.scan lists the repositories in a folder it may read, and nothing outside", async () => {
    const s = setup(false);
    const code = realpathSync(join(s.root, "code"));
    const git = (cwd: string, ...a: string[]) => execFileSync("git", a, { cwd, encoding: "utf8" }).trim();
    for (const n of ["api", "web"]) {
      const d = join(code, n);
      mkdirSync(d);
      git(d, "init", "-q", "-b", "main");
      git(d, "-c", "user.email=t@example.com", "-c", "user.name=T", "commit", "-q", "--allow-empty", "-m", "first");
    }
    writeFileSync(join(code, "notes.txt"), "x");
    await expect(s.peer.call("repo.scan", { path: code })).resolves.toMatchObject({ repos: [{ path: "api", baseBranch: "main" }, { path: "web" }], loose: ["notes.txt"] });
    await expect(s.peer.call("repo.scan", { path: s.root })).rejects.toThrow(/outside the allowed folders/);
  });

  const git = (cwd: string, ...a: string[]) => execFileSync("git", a, { cwd, encoding: "utf8" }).trim();
  it("a repository the person allowed for projects is usable; one outside both lists is not", async () => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), "owl-node-repos-")));
    const site = join(root, "site");
    mkdirSync(site);
    git(site, "init", "-q", "-b", "main");
    writeFileSync(join(site, "a.txt"), "a");
    git(site, "add", "-A");
    git(site, "-c", "user.email=t@example.com", "-c", "user.name=T", "commit", "-q", "-m", "first");
    await expect(setup(false).peer.call("repo.detect", { path: site })).rejects.toThrow(/outside the allowed folders/);
    await expect(setup(false, { projectRepos: [site] }).peer.call("repo.detect", { path: site })).resolves.toMatchObject({ root: site, baseBranch: "main" });
  });

  it("repo.folders lists names under the home only; repo.preview too", async () => {
    const s = setup(false);
    mkdirSync(join(s.root, "code", "site", ".git"), { recursive: true });
    writeFileSync(join(s.root, "code", "a.txt"), "12");
    const r = await s.peer.call("repo.folders", {});
    expect(r.path).toBe(realpathSync(s.root));
    expect(r.entries.map((e: any) => e.name)).toEqual(expect.arrayContaining(["code", "ws"]));
    expect((await s.peer.call("repo.folders", { path: join(s.root, "code") })).entries).toEqual([{ name: "site", path: join(realpathSync(s.root), "code", "site"), repo: true }]);
    await expect(s.peer.call("repo.folders", { path: tmpdir() })).rejects.toThrow(/outside/);
    await expect(s.peer.call("repo.preview", { path: join(s.root, "code") })).resolves.toEqual({ files: 1, bytes: 2, capped: false, path: join(realpathSync(s.root), "code"), repo: false });
    await expect(s.peer.call("repo.preview", { path: "/" })).rejects.toThrow(/outside/);
  });

  it("repo.preview of a folder inside a repository reports that repository, not a folder to make one", async () => {
    const s = setup(false);
    const site = join(realpathSync(s.root), "code", "big");
    mkdirSync(join(site, "sub"), { recursive: true });
    git(site, "init", "-q", "-b", "main");
    writeFileSync(join(site, "sub", "a.txt"), "a");
    expect(await s.peer.call("repo.preview", { path: join(site, "sub") })).toMatchObject({ path: site, repo: true });
  });

  it("repo.init makes a repository only in the allowed folders or the allowed project repositories", async () => {
    const s = setup(false);
    const plain = join(s.root, "code", "plain");
    mkdirSync(plain);
    writeFileSync(join(plain, "a.txt"), "a");
    await expect(s.peer.call("repo.init", { path: plain })).resolves.toEqual({ root: realpathSync(plain), baseBranch: "main" });
    const outside = join(s.root, "outside");
    mkdirSync(outside);
    await expect(s.peer.call("repo.init", { path: outside })).rejects.toThrow(/outside the allowed folders/);
    expect(existsSync(join(outside, ".git"))).toBe(false);
  });
});

describe("a workflow's steps on a node", () => {
  const git = (cwd: string, ...a: string[]) => execFileSync("git", a, { cwd, encoding: "utf8" }).trim();
  let gh: FakeGh;
  let restore: () => void;
  beforeAll(() => {
    gh = fakeGh();
    restore = gh.install();
  });
  afterAll(() => restore());

  /** A repository in the allowed folders with a bare origin, and a task's worktree under the projects folder. */
  async function project(s: ReturnType<typeof setup>) {
    const code = realpathSync(join(s.root, "code"));
    git(code, "init", "-q", "-b", "main");
    git(code, "config", "user.email", "t@example.com");
    git(code, "config", "user.name", "T");
    writeFileSync(join(code, "a.txt"), "a");
    git(code, "add", "-A");
    git(code, "commit", "-q", "-m", "first");
    const origin = join(s.root, "origin.git");
    git(s.root, "clone", "-q", "--bare", code, origin);
    git(code, "remote", "add", "origin", origin);
    const wt = join(s.ws, "projects", "p1", "t3");
    await s.peer.call("repo.worktreeAdd", { repo: code, path: wt, branch: "piomio/x-0003", base: "main" });
    writeFileSync(join(wt, "b.txt"), "b");
    await s.peer.call("repo.commit", { worktree: wt, message: "b" });
    return { code, wt, origin };
  }

  it("repo.prEdit edits the pull request's description in a task's worktree only", async () => {
    const s = setup(false);
    const { wt } = await project(s);
    await s.peer.call("repo.push", { worktree: wt, branch: "piomio/x-0003" });
    const pr: any = await s.peer.call("repo.prCreate", { worktree: wt, base: "main", branch: "piomio/x-0003", title: "X", body: "first" });
    await s.peer.call("repo.prEdit", { worktree: wt, pr: pr.number, body: "second" });
    expect(gh.state().prs!.find((x) => x.number === pr.number)!.body).toBe("second");
    await expect(s.peer.call("repo.prEdit", { worktree: "/etc", pr: pr.number, body: "x" })).rejects.toThrow();
  // The fake's pull requests are shared by this file's tests: this one leaves none.
    gh.set({ prs: [] });
  });

  it("repo.run runs each command in the worktree's sandbox and stops at the first that fails", async () => {
    const s = setup(false);
    const wt = join(s.ws, "projects", "p1", "t1");
    const outs: Record<string, { code: number; output: string }> = { lint: { code: 0, output: "clean" }, test: { code: 1, output: "1 failed" } };
    (s as any).runs.length = 0;
    const repo = new NodeRepo({ policy: () => ({ ...defaultPolicy(s.root), allowedDirs: [], workspacesRoot: s.ws }), guard: {}, log: () => {}, sandboxRun: async (spec) => {
      s.runs.push(spec);
      return { ...outs[spec.command], timedOut: false, violations: [] };
    } });
    const peer = fakePeer();
    repo.register(peer as any);
    const r = await peer.call("repo.run", { worktree: wt, commands: ["lint", "test", "build"] });
    expect(r).toEqual({ results: [{ command: "lint", code: 0, output: "clean", timedOut: false, violations: [] }, { command: "test", code: 1, output: "1 failed", timedOut: false, violations: [] }] });
    expect(s.runs.map((x) => [x.command, x.cwd])).toEqual([["lint", realpathSync(wt)], ["test", realpathSync(wt)]]);
    expect(s.runs[0].denyRead).toContain(join(homedir(), ".ssh"));
    await expect(peer.call("repo.run", { worktree: "/etc", commands: ["ls"] })).rejects.toThrow();
    await expect(peer.call("repo.run", { worktree: wt, commands: [] })).rejects.toThrow(/bad commands/);
  });

  it("push, pull request, checks, merge: the task's branch only, in its worktree", async () => {
    const s = setup(false);
    const { code, wt, origin } = await project(s);
    await expect(s.peer.call("repo.push", { worktree: wt, branch: "main" })).rejects.toThrow(/piomio/);
    await expect(s.peer.call("repo.push", { worktree: code, branch: "piomio/x-0003" })).rejects.toThrow();
    await s.peer.call("repo.push", { worktree: wt, branch: "piomio/x-0003" });
    expect(git(origin, "rev-parse", "piomio/x-0003")).toBe(git(wt, "rev-parse", "HEAD"));
    expect(await s.peer.call("repo.prView", { worktree: wt, pr: "piomio/x-0003" })).toEqual({ pr: null });
    const pr = await s.peer.call("repo.prCreate", { worktree: wt, base: "main", branch: "piomio/x-0003", title: "B", body: "adds b" });
    expect(pr).toMatchObject({ number: 41, created: true });
    gh.set({ checks: [[{ name: "ci", bucket: "fail", link: "https://github.com/me/site/actions/runs/9/job/1" }]], checksAt: 0, failLog: "boom" });
    expect((await s.peer.call("repo.prChecks", { worktree: wt, pr: 41 })).checks[0].bucket).toBe("fail");
    expect(await s.peer.call("repo.ciLog", { worktree: wt, runs: ["9"] })).toEqual({ log: "== run 9 ==\nboom" });
    await expect(s.peer.call("repo.merge", { repo: code, worktree: wt, branch: "piomio/x-0003", base: "main", pr: 41, method: "rebase" })).resolves.toEqual({ merged: true });
    expect(gh.state().prs![0].mergedWith).toBe("--rebase");
    expect((await s.peer.call("repo.diff", { worktree: wt, base: "main" })).stat).toContain("b.txt");
    expect(await s.peer.call("repo.info", { repo: code, base: "main" })).toMatchObject({ baseBranch: "main", lastCommit: { subject: "first" } });
    await expect(s.peer.call("repo.info", { repo: s.root })).rejects.toThrow(/outside/);
  });

  it("a node of another computer's project: the hub's own clone under projects, its worktree, catching up, going", async () => {
    const s = setup(false);
    const { code, wt, origin } = await project(s);
    await s.peer.call("repo.push", { worktree: wt, branch: "piomio/x-0003" });
    await expect(s.peer.call("repo.remoteUrl", { repo: code })).resolves.toEqual({ url: origin });
    await expect(s.peer.call("repo.remoteUrl", { repo: s.root })).rejects.toThrow(/outside/);
    const mirror = join(s.ws, "projects", "p2", ".mirror");
    const away = join(s.ws, "projects", "p2", "t9");
    // Only under the projects folder, only a task's branch, never a transport that runs commands, never a path git
    // would read outside where projects may work.
    await expect(s.peer.call("repo.away", { url: origin, mirror: join(s.root, "code", "m"), worktree: away, branch: "piomio/x-0003" })).rejects.toThrow(/outside/);
    await expect(s.peer.call("repo.away", { url: "https://example.invalid/x.git", mirror, worktree: away, branch: "main" })).rejects.toThrow(/piomio/);
    await expect(s.peer.call("repo.away", { url: "ext::sh -c touch% /tmp/x", mirror, worktree: away, branch: "piomio/x-0003" })).rejects.toThrow(/address/);
    await expect(s.peer.call("repo.away", { url: "/etc", mirror, worktree: away, branch: "piomio/x-0003" })).rejects.toThrow(/outside/);
    const allowed = setup(false, { projectRepos: [origin] });
    await expect(allowed.peer.call("repo.away", { url: origin, mirror: join(allowed.ws, "projects", "p2", ".mirror"), worktree: join(allowed.ws, "projects", "p2", "t9"), branch: "piomio/x-0003" })).resolves.toMatchObject({ created: true });
    expect(git(join(allowed.ws, "projects", "p2", "t9"), "rev-parse", "HEAD")).toBe(git(wt, "rev-parse", "HEAD"));
    // A network address is fetched with this computer's own sign-in; here the origin is a path the person allowed.
    await expect(s.peer.call("repo.catchUp", { worktree: wt, branch: "piomio/x-0003" })).resolves.toEqual({ head: git(wt, "rev-parse", "HEAD") });
    await expect(s.peer.call("repo.catchUp", { worktree: code, branch: "piomio/x-0003" })).rejects.toThrow();
    const amirror = join(allowed.ws, "projects", "p2", ".mirror");
    const aaway = join(allowed.ws, "projects", "p2", "t9");
    await expect(allowed.peer.call("repo.awayRemove", { mirror: amirror, worktree: aaway, branch: "piomio/x-0003" })).resolves.toEqual({});
    expect(existsSync(aaway)).toBe(false);
    expect(existsSync(amirror)).toBe(true);
  });
});
