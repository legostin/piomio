// repo-flow.ts: a workflow's git and GitHub on real temporary repositories, a bare repository as `origin` and the
// fake `gh` (testkit) on PATH.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fakeGh, type FakeGh } from "@piomio/testkit";
import { worktreeAdd } from "../src/repo.ts";
import { ciLog, ghUnavailableReason, prChecks, prCreate, prView, repoDiff, repoInfo, repoMerge, repoPush, repoWebUrl, runIdsOf } from "../src/repo-flow.ts";

const git = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8" }).trim();

function repo(o: { remote?: boolean } = {}): { root: string; dir: string; origin?: string } {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "owl-flow-")));
  const dir = join(root, "site");
  mkdirSync(dir);
  git(dir, "init", "-q", "-b", "main");
  git(dir, "config", "user.email", "test@example.com");
  git(dir, "config", "user.name", "Test");
  writeFileSync(join(dir, "README.md"), "hello\n");
  writeFileSync(join(dir, "package.json"), JSON.stringify({ name: "site", version: "1.4.2" }));
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "-m", "first");
  if (!o.remote) return { root, dir };
  const origin = join(root, "origin.git");
  git(root, "clone", "-q", "--bare", dir, origin);
  git(dir, "remote", "add", "origin", origin);
  git(dir, "fetch", "-q", "origin");
  git(dir, "remote", "set-head", "origin", "main");
  return { root, dir, origin };
}

function task(r: { root: string; dir: string }, branch = "piomio/fix-1") {
  const wt = join(r.root, "wt", "t1");
  return worktreeAdd({ repo: r.dir, path: wt, branch, base: "main" }).then(() => {
    writeFileSync(join(wt, "fix.txt"), "fixed\n");
    git(wt, "add", "-A");
    git(wt, "-c", "user.email=t@e.com", "-c", "user.name=T", "commit", "-q", "-m", "fix");
    return wt;
  });
}

describe("repo-flow", () => {
  let gh: FakeGh;
  let restore: () => void;
  beforeAll(() => {
    gh = fakeGh();
    restore = gh.install();
  });
  afterAll(() => restore());

  it("pushes the branch, opens a pull request once, reads its checks and the failing runs' log, merges it", async () => {
    const r = repo({ remote: true });
    const wt = await task(r);
    await repoPush({ worktree: wt, branch: "piomio/fix-1" });
    expect(git(r.origin!, "rev-parse", "piomio/fix-1")).toBe(git(wt, "rev-parse", "HEAD"));
    expect(await prView({ worktree: wt, pr: "piomio/fix-1" })).toBeUndefined();
    const pr = await prCreate({ worktree: wt, base: "main", branch: "piomio/fix-1", title: "Fix", body: "Fixes it" });
    expect(pr).toMatchObject({ number: 41, url: "https://github.com/me/site/pull/41", state: "OPEN", created: true, headRefOid: git(wt, "rev-parse", "HEAD") });
    // A second time it is the same pull request.
    expect(await prCreate({ worktree: wt, base: "main", branch: "piomio/fix-1", title: "Fix", body: "x" })).toMatchObject({ number: 41, created: false });
    expect(gh.state().prs).toHaveLength(1);
    expect(gh.state().prs![0]).toMatchObject({ head: "piomio/fix-1", base: "main", title: "Fix", body: "Fixes it" });

    const link = "https://github.com/me/site/actions/runs/777/job/1";
    gh.set({ checks: [[], [{ name: "test", bucket: "pending" }], [{ name: "test", bucket: "fail", link }, { name: "lint", bucket: "pass" }]], checksAt: 0, failLog: "FAIL src/a.test.ts\nexpected 1, got 2" });
    expect(await prChecks({ worktree: wt, pr: 41 })).toEqual({ checks: [], none: true });
    expect((await prChecks({ worktree: wt, pr: 41 })).checks[0].bucket).toBe("pending");
    const failing = await prChecks({ worktree: wt, pr: 41 });
    expect(failing.checks.map((c) => c.bucket)).toEqual(["fail", "pass"]);
    expect(runIdsOf(failing.checks)).toEqual(["777"]);
    expect(await ciLog({ worktree: wt, runs: ["777", "bad;rm"] })).toBe("== run 777 ==\nFAIL src/a.test.ts\nexpected 1, got 2");

    expect(await repoMerge({ repo: r.dir, worktree: wt, branch: "piomio/fix-1", base: "main", pr: 41, method: "squash", head: pr.headRefOid })).toEqual({ merged: true });
    expect(gh.state().prs![0]).toMatchObject({ state: "MERGED", mergedWith: "--squash" });
    expect(gh.state().calls!.find((c) => c[1] === "merge")).toEqual(["pr", "merge", "41", "--squash", "--match-head-commit", pr.headRefOid]);
    // Already merged (a restart in the middle): nothing more to do.
    expect(await repoMerge({ repo: r.dir, worktree: wt, branch: "piomio/fix-1", base: "main", pr: 41 })).toEqual({ merged: true, already: true });
  });

  it("without a remote merges into the base locally, refusing a main checkout with uncommitted work", async () => {
    const r = repo();
    const wt = await task(r, "piomio/local-1");
    writeFileSync(join(r.dir, "README.md"), "edited\n");
    await expect(repoMerge({ repo: r.dir, worktree: wt, branch: "piomio/local-1", base: "main" })).rejects.toThrow(/uncommitted/);
    git(r.dir, "checkout", "-q", "README.md");
    const m = await repoMerge({ repo: r.dir, worktree: wt, branch: "piomio/local-1", base: "main", method: "squash", message: "Fix (Piomio)" });
    expect(m.merged).toBe(true);
    expect(git(r.dir, "log", "-1", "--format=%s")).toBe("Fix (Piomio)");
    expect(git(r.dir, "show", "HEAD:fix.txt")).toBe("fixed");
    expect(await repoMerge({ repo: r.dir, worktree: wt, branch: "piomio/local-1", base: "main", method: "merge" })).toMatchObject({ merged: true });
  });

  it("the diff against the base, and what the Info panel shows", async () => {
    const r = repo({ remote: true });
    git(r.dir, "remote", "set-url", "origin", "git@github.com:me/site.git");
    const wt = await task(r);
    const d = await repoDiff({ worktree: wt, base: "main" });
    expect(d.stat).toContain("fix.txt");
    expect(d.diff).toContain("+fixed");
    const info = await repoInfo({ repo: r.dir, base: "main" });
    expect(info).toMatchObject({ version: "1.4.2", repoUrl: "https://github.com/me/site", stack: ["Node.js"], baseBranch: "main", lastCommit: { subject: "first" } });
    expect(repoWebUrl("https://token@github.com/me/x.git")).toBe("https://github.com/me/x");
    expect(repoWebUrl("ssh://git@gitlab.example.com/team/x")).toBe("https://gitlab.example.com/team/x");
    // No manifest version: the latest v* tag.
    const plain = repo();
    writeFileSync(join(plain.dir, "package.json"), "{}");
    git(plain.dir, "commit", "-qam", "no version");
    git(plain.dir, "tag", "v0.9.0");
    git(plain.dir, "tag", "v0.10.1");
    expect((await repoInfo({ repo: plain.dir })).version).toBe("0.10.1");
  });

  it("gh missing or signed out: a reason the hub can name", async () => {
    const r = repo({ remote: true });
    const wt = await task(r);
    gh.set({ auth: false });
    const signedOut = await prView({ worktree: wt, pr: "piomio/fix-1" }).catch((e: Error) => e.message);
    expect(ghUnavailableReason(String(signedOut))).toBe("auth");
    gh.set({ auth: true });
    const path = process.env.PATH;
    // A PATH with git alone (on Linux runners gh sits next to git in /usr/bin).
    const onlyGit = mkdtempSync(join(tmpdir(), "only-git-"));
    symlinkSync(execFileSync("which", ["git"], { encoding: "utf8" }).trim(), join(onlyGit, "git"));
    process.env.PATH = onlyGit;
    try {
      const missing = await prView({ worktree: wt, pr: "piomio/fix-1" }).catch((e: Error) => e.message);
      expect(ghUnavailableReason(String(missing))).toBe("missing");
    } finally {
      process.env.PATH = path;
    }
  });
});
