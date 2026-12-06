// repo.ts: the git a project needs (its base branch, a worktree per task, commits on the task's branch), through
// execFile on real temporary repositories.
import { describe, expect, it } from "vitest";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { repoCommit, repoDetect, repoStatus, worktreeAdd, worktreeRemove } from "../src/repo.ts";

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
    expect(await repoDetect(r.dir)).toEqual({ root: r.dir, baseBranch: "main", remote: false, dirty: false });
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
});
