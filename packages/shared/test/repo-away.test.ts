// repo.ts, a task's branch on another computer than its project's: the hub's own clone there, a worktree of it at the
// branch's remote head, the project's own worktree catching up by fast-forward only. Real temporary repositories.
import { describe, expect, it } from "vitest";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { awayRemove, awayWorktree, fetchableUrl, NOT_FAST_FORWARD, remoteUrl, repoCommit, worktreeAdd, worktreeCatchUp } from "../src/repo.ts";

const git = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8" }).trim();

function setup() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "owl-away-")));
  const dir = join(root, "site");
  mkdirSync(dir);
  git(dir, "init", "-q", "-b", "main");
  git(dir, "config", "user.email", "test@example.com");
  git(dir, "config", "user.name", "Test");
  writeFileSync(join(dir, "README.md"), "hello\n");
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "-m", "first");
  const origin = join(root, "origin.git");
  git(root, "clone", "-q", "--bare", dir, origin);
  git(dir, "remote", "add", "origin", origin);
  git(dir, "fetch", "-q", "origin");
  const home = join(root, "wt", "t1");
  return { root, dir, origin, home };
}

describe("a task's branch on another computer", () => {
  it("knows which remote addresses git may fetch from", () => {
    expect(fetchableUrl("https://github.com/me/x.git")).toBe(true);
    expect(fetchableUrl("git@github.com:me/x.git")).toBe(true);
    expect(fetchableUrl("ssh://git@host/x")).toBe(true);
    expect(fetchableUrl("/srv/git/x.git")).toBe(true);
    expect(fetchableUrl("--upload-pack=touch /tmp/x")).toBe(false);
    expect(fetchableUrl("ext::sh -c touch% /tmp/pwned")).toBe(false);
    expect(fetchableUrl("")).toBe(false);
  });

  it("clones once, checks the branch out at its remote head, catches the project's worktree up, and goes", async () => {
    const s = setup();
    expect(await remoteUrl(s.dir)).toBe(s.origin);
    await worktreeAdd({ repo: s.dir, path: s.home, branch: "piomio/a-0001", base: "main" });
    writeFileSync(join(s.home, "a.txt"), "home\n");
    await repoCommit({ worktree: s.home, message: "home work" });
    git(s.home, "push", "-q", "origin", "HEAD:refs/heads/piomio/a-0001");

    const mirror = join(s.root, "b", "p1", ".mirror");
    const away = join(s.root, "b", "p1", "t1");
    const first = await awayWorktree({ mirror, url: s.origin, worktree: away, branch: "piomio/a-0001" });
    expect(first.created).toBe(true);
    expect(readFileSync(join(away, "a.txt"), "utf8")).toBe("home\n");
    expect(first.head).toBe(git(s.home, "rev-parse", "HEAD"));

    // Work there, pushed back; the project's worktree fast-forwards to it.
    writeFileSync(join(away, "b.txt"), "away\n");
    await repoCommit({ worktree: away, message: "away work" });
    git(away, "push", "-q", "origin", "HEAD:refs/heads/piomio/a-0001");
    const caught = await worktreeCatchUp({ worktree: s.home, branch: "piomio/a-0001" });
    expect(readFileSync(join(s.home, "b.txt"), "utf8")).toBe("away\n");
    expect(caught.head).toBe(git(away, "rev-parse", "HEAD"));

    // Again there: what was left uncommitted goes, the branch moves to the new remote head; nothing is cloned again.
    writeFileSync(join(s.home, "c.txt"), "home again\n");
    await repoCommit({ worktree: s.home, message: "more" });
    git(s.home, "push", "-q", "origin", "HEAD:refs/heads/piomio/a-0001");
    writeFileSync(join(away, "scratch.txt"), "x");
    const again = await awayWorktree({ mirror, url: s.origin, worktree: away, branch: "piomio/a-0001" });
    expect(again.created).toBe(false);
    expect(existsSync(join(away, "scratch.txt"))).toBe(false);
    expect(readFileSync(join(away, "c.txt"), "utf8")).toBe("home again\n");

    await awayRemove({ mirror, worktree: away, branch: "piomio/a-0001" });
    expect(existsSync(away)).toBe(false);
    expect(existsSync(mirror)).toBe(true);
    expect(git(mirror, "worktree", "list")).not.toContain(away);
  });

  it("refuses to fast-forward a branch that went apart from the remote's", async () => {
    const s = setup();
    await worktreeAdd({ repo: s.dir, path: s.home, branch: "piomio/b-0002", base: "main" });
    git(s.home, "push", "-q", "origin", "HEAD:refs/heads/piomio/b-0002");
    const away = join(s.root, "b", "p1", "t2");
    await awayWorktree({ mirror: join(s.root, "b", "p1", ".mirror"), url: s.origin, worktree: away, branch: "piomio/b-0002" });
    writeFileSync(join(away, "x.txt"), "there\n");
    await repoCommit({ worktree: away, message: "there" });
    git(away, "push", "-q", "origin", "HEAD:refs/heads/piomio/b-0002");
    // The project's worktree has a commit of its own the remote never got.
    writeFileSync(join(s.home, "y.txt"), "here\n");
    await repoCommit({ worktree: s.home, message: "here" });
    await expect(worktreeCatchUp({ worktree: s.home, branch: "piomio/b-0002" })).rejects.toThrow(NOT_FAST_FORWARD);
    expect(existsSync(join(s.home, "x.txt"))).toBe(false);
  });
});
