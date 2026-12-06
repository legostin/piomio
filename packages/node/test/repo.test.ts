// Projects on a paired computer (repo.ts): git for a project's repository and its worktrees, the person's folder
// picker, and setup commands in their sandbox, each only where projects may work.
import { describe, expect, it } from "vitest";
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
