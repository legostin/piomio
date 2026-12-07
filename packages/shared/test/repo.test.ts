// repo.ts: the git a project needs (its base branch, a worktree per task, commits on the task's branch), through
// execFile on real temporary repositories.
import { describe, expect, it } from "vitest";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { branchesState, initRepo, repoCommit, repoDetect, repoScan, repoStatus, worktreeAdd, worktreeRemove } from "../src/repo.ts";

const git = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8" }).trim();

function repo(): { root: string; dir: string } {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "owl-repo-")));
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

describe("repo", () => {
  it("detects base branch and dirty", async () => {
    const r = repo();
    expect(await repoDetect(r.dir)).toEqual({ root: r.dir, baseBranch: "main", remote: false, dirty: false, empty: false });
    writeFileSync(join(r.dir, "new.txt"), "x");
    expect((await repoDetect(join(r.dir))).dirty).toBe(true);
    // A clone: the remote's default branch is the base, whatever is checked out.
    const clone = join(r.root, "clone");
    git(r.root, "clone", "-q", r.dir, clone);
    git(clone, "checkout", "-q", "-b", "feature");
    expect(await repoDetect(clone)).toMatchObject({ baseBranch: "main", remote: true });
    await expect(repoDetect(r.root)).rejects.toThrow(/not a git repository/i);
  });

  it("two worktrees from one repo, main checkout untouched", async () => {
    const r = repo();
    writeFileSync(join(r.dir, "README.md"), "edited by the person\n");
    writeFileSync(join(r.dir, "notes.txt"), "uncommitted\n");
    const before = git(r.dir, "status", "--porcelain");
    const head = git(r.dir, "rev-parse", "HEAD");
    const a = join(r.root, "wt", "a");
    const b = join(r.root, "wt", "b");
    await worktreeAdd({ repo: r.dir, path: a, branch: "piomio/a-0001", base: "main" });
    await worktreeAdd({ repo: r.dir, path: b, branch: "piomio/b-0002", base: "main" });
    expect(git(r.dir, "status", "--porcelain")).toBe(before);
    expect(git(r.dir, "rev-parse", "--abbrev-ref", "HEAD")).toBe("main");
    expect(git(r.dir, "rev-parse", "HEAD")).toBe(head);
    expect(git(a, "rev-parse", "--abbrev-ref", "HEAD")).toBe("piomio/a-0001");
    expect(git(b, "rev-parse", "--abbrev-ref", "HEAD")).toBe("piomio/b-0002");
    expect(existsSync(join(a, "notes.txt"))).toBe(false);
  });

  it("commit in a worktree lands on its branch only", async () => {
    const r = repo();
    const a = join(r.root, "wt", "a");
    await worktreeAdd({ repo: r.dir, path: a, branch: "piomio/a-0001", base: "main" });
    expect(await repoCommit({ worktree: a, message: "nothing yet" })).toEqual({ nothing: true });
    writeFileSync(join(a, "feature.ts"), "export const x = 1;\n");
    writeFileSync(join(a, "scratch.txt"), "not this one\n");
    const c = await repoCommit({ worktree: a, message: "add feature", files: ["feature.ts"] });
    expect("commit" in c && c.commit).toMatch(/^[0-9a-f]{40}$/);
    expect(git(a, "log", "-1", "--format=%s")).toBe("add feature");
    expect(git(r.dir, "log", "-1", "--format=%s")).toBe("first");
    expect(existsSync(join(r.dir, "feature.ts"))).toBe(false);
    const s = await repoStatus(a, "main");
    expect(s.ahead).toBe(1);
    expect(s.files).toEqual([{ path: "scratch.txt", status: "??" }]);
  });

  it("does not run the repository's hooks", async () => {
    const r = repo();
    const hook = join(r.dir, ".git", "hooks", "post-checkout");
    const mark = join(r.root, "hook-ran");
    writeFileSync(hook, `#!/bin/sh\ntouch '${mark}'\n`, { mode: 0o755 });
    writeFileSync(join(r.dir, ".git", "hooks", "pre-commit"), `#!/bin/sh\ntouch '${mark}'\nexit 1\n`, { mode: 0o755 });
    const a = join(r.root, "wt", "a");
    await worktreeAdd({ repo: r.dir, path: a, branch: "piomio/a-0001", base: "main" });
    writeFileSync(join(a, "f.txt"), "x");
    expect(await repoCommit({ worktree: a, message: "m" })).toHaveProperty("commit");
    expect(existsSync(mark)).toBe(false);
  });

  it("remove deletes folder and merged branch", async () => {
    const r = repo();
    const a = join(r.root, "wt", "a");
    const b = join(r.root, "wt", "b");
    await worktreeAdd({ repo: r.dir, path: a, branch: "piomio/a-0001", base: "main" });
    await worktreeAdd({ repo: r.dir, path: b, branch: "piomio/b-0002", base: "main" });
    writeFileSync(join(a, "node_modules.txt"), "untracked leftovers");
    // a has nothing of its own (merged); b has an unmerged commit.
    writeFileSync(join(b, "work.txt"), "work");
    await repoCommit({ worktree: b, message: "work" });
    expect(await worktreeRemove({ repo: r.dir, path: a, branch: "piomio/a-0001", deleteBranch: true })).toEqual({ branchDeleted: true });
    expect(existsSync(a)).toBe(false);
    expect(git(r.dir, "branch", "--list", "piomio/a-0001")).toBe("");
    // Unmerged work is never thrown away: the folder goes, the branch stays.
    expect(await worktreeRemove({ repo: r.dir, path: b, branch: "piomio/b-0002", deleteBranch: true })).toEqual({ branchDeleted: false });
    expect(existsSync(b)).toBe(false);
    expect(git(r.dir, "branch", "--list", "piomio/b-0002")).toContain("piomio/b-0002");
    expect(git(r.dir, "worktree", "list")).not.toContain("wt/");
  });

  it("initRepo makes a repository with a first commit and a default .gitignore", async () => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), "owl-init-")));
    writeFileSync(join(root, "a.txt"), "a");
    mkdirSync(join(root, "node_modules", "x"), { recursive: true });
    writeFileSync(join(root, "node_modules", "x", "i.js"), "x");
    writeFileSync(join(root, ".env"), "SECRET=1");
    expect(await initRepo(root)).toEqual({ root, baseBranch: "main" });
    expect(git(root, "ls-files").split("\n").sort()).toEqual([".gitignore", "a.txt"]);
    expect(git(root, "log", "--format=%s")).toBe("Start (Piomio)");
    expect(await repoDetect(root)).toMatchObject({ baseBranch: "main", dirty: false });
  });

  it("initRepo keeps a .gitignore that is there", async () => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), "owl-init-")));
    writeFileSync(join(root, ".gitignore"), "secret.txt\n");
    writeFileSync(join(root, "secret.txt"), "s");
    writeFileSync(join(root, "a.txt"), "a");
    await initRepo(root);
    expect(git(root, "show", "HEAD:.gitignore")).toBe("secret.txt");
    expect(git(root, "ls-files").split("\n").sort()).toEqual([".gitignore", "a.txt"]);
  });

  it("initRepo commits in a .git that has no commits yet, and on an empty folder", async () => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), "owl-init-")));
    git(root, "init", "-q", "-b", "trunk");
    writeFileSync(join(root, "a.txt"), "a");
    expect((await repoDetect(root)).empty).toBe(true);
    expect(await initRepo(root)).toEqual({ root, baseBranch: "trunk" });
    expect((await repoDetect(root)).empty).toBe(false);
    expect(git(root, "ls-files").split("\n")).toContain("a.txt");
    const empty = realpathSync(mkdtempSync(join(tmpdir(), "owl-init-")));
    expect(await initRepo(empty)).toEqual({ root: empty, baseBranch: "main" });
    expect(git(empty, "log", "--format=%s")).toBe("Start (Piomio)");
  });

  it("worktreeRemove deletes an unmerged branch only with force; branchesState tells them apart", async () => {
    const r = repo();
    const wt = (n: string) => join(r.root, "wt", n);
    for (const n of ["a", "b"]) {
      await worktreeAdd({ repo: r.dir, path: wt(n), branch: `piomio/${n}`, base: "main" });
      writeFileSync(join(wt(n), `${n}.txt`), n);
      await repoCommit({ worktree: wt(n), message: n });
    }
    expect(await branchesState(r.dir, "main", ["piomio/a", "piomio/b", "piomio/gone"])).toEqual([
      { branch: "piomio/a", exists: true, merged: false },
      { branch: "piomio/b", exists: true, merged: false },
      { branch: "piomio/gone", exists: false, merged: false },
    ]);
    expect(await worktreeRemove({ repo: r.dir, path: wt("a"), branch: "piomio/a", deleteBranch: true })).toEqual({ branchDeleted: false });
    expect(git(r.dir, "branch", "--list", "piomio/a")).not.toBe("");
    expect(await worktreeRemove({ repo: r.dir, path: wt("b"), branch: "piomio/b", deleteBranch: true, force: true })).toEqual({ branchDeleted: true });
    expect(git(r.dir, "branch", "--list", "piomio/b")).toBe("");
    git(r.dir, "merge", "-q", "--no-edit", "piomio/a");
    expect((await branchesState(r.dir, "main", ["piomio/a"]))[0]).toEqual({ branch: "piomio/a", exists: true, merged: true });
  });
});

/** A repository with one commit at `dir` (made if missing). */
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

describe("repoScan", () => {
  it("finds nested repositories, the root first, and the loose files", async () => {
    const top = realpathSync(mkdtempSync(join(tmpdir(), "owl-scan-")));
    const dir = join(top, "dir");
    mkdirSync(dir);
    writeFileSync(join(dir, ".gitignore"), "api/\nweb/\nnode_modules/\ntools/\n");
    gitRepo(dir);
    gitRepo(join(dir, "api"));
    gitRepo(join(dir, "web"));
    gitRepo(join(dir, "node_modules", "x"));
    gitRepo(join(dir, "web", "vendor", "lib"));
    // A submodule or another worktree: its .git is a file.
    mkdirSync(join(dir, "tools", "sub"), { recursive: true });
    writeFileSync(join(dir, "tools", "sub", ".git"), "gitdir: /elsewhere\n");
    const r = await repoScan(dir);
    expect(r.repos.map((x) => x.path)).toEqual([".", "api", "web"]);
    expect(r.repos[1]).toMatchObject({ root: join(dir, "api"), baseBranch: "main", remote: false, empty: false });
    expect(r.loose).toEqual([]);

    const outside = join(top, "outside");
    gitRepo(join(outside, "b"));
    gitRepo(join(outside, "a"));
    writeFileSync(join(outside, "notes.txt"), "x");
    mkdirSync(join(outside, ".hidden"));
    const o = await repoScan(outside);
    expect(o.repos.map((x) => x.path)).toEqual(["a", "b"]);
    expect(o.loose).toEqual(["notes.txt"]);
  });

  it("stops at depth 3 and at max", async () => {
    const top = realpathSync(mkdtempSync(join(tmpdir(), "owl-scan-")));
    const deep = join(top, "deep");
    gitRepo(join(deep, "1", "2", "3", "r"));
    expect((await repoScan(deep)).repos).toEqual([]);
    gitRepo(join(deep, "1", "2", "ok"));
    expect((await repoScan(deep)).repos.map((x) => x.path)).toEqual(["1/2/ok"]);
    const three = join(top, "three");
    for (const n of ["a", "b", "c"]) gitRepo(join(three, n));
    const w = await repoScan(three, { max: 2 });
    expect(w.wide).toBe(true);
    expect(w.repos).toHaveLength(2);
  });
});
