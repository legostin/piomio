// What a review page shows of a task's worktree (repo-flow.ts): one file's diff or the whole cut to a size, the
// branch's commits, and a file read inside the worktree only.
import { describe, expect, it } from "vitest";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { repoDiff, repoLog, repoReadFile } from "../src/repo-flow.ts";

const git = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
// A 1×1 PNG.
const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64");

function repo(): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "owl-repo-read-")));
  git(dir, "init", "-q", "-b", "main");
  git(dir, "config", "user.email", "t@t");
  git(dir, "config", "user.name", "t");
  writeFileSync(join(dir, "a.txt"), "one\n");
  writeFileSync(join(dir, "b.txt"), "bee\n");
  git(dir, "add", "-A");
  git(dir, "commit", "-qm", "base");
  git(dir, "checkout", "-qb", "work");
  writeFileSync(join(dir, "a.txt"), "one\ntwo\n");
  git(dir, "commit", "-qam", "a: two");
  writeFileSync(join(dir, "b.txt"), "bee\nbuzz\n");
  mkdirSync(join(dir, "img"));
  writeFileSync(join(dir, "img", "dot.png"), PNG);
  git(dir, "add", "-A");
  git(dir, "commit", "-qm", "b: buzz, a picture");
  return dir;
}

describe("repoDiff for a review", () => {
  it("one file's change, or the whole cut to a size", async () => {
    const dir = repo();
    const one = await repoDiff({ worktree: dir, base: "main", path: "a.txt" });
    expect(one.diff).toContain("+two");
    expect(one.diff).not.toContain("buzz");
    expect(one.truncated).toBe(false);
    const cut = await repoDiff({ worktree: dir, base: "main", max: 100 });
    expect(cut.truncated).toBe(true);
    expect(cut.diff.length).toBeLessThanOrEqual(102);
  });

  it("a huge file (a lockfile) takes only its share: the other files' changes still show", async () => {
    const dir = repo();
    writeFileSync(join(dir, "a.lock"), Array.from({ length: 20_000 }, (_, i) => `"dep-${i}": "1.0.${i}"`).join("\n"));
    git(dir, "add", "-A");
    git(dir, "commit", "-qm", "lock");
    const d = await repoDiff({ worktree: dir, base: "main", max: 50_000 });
    expect(d.truncated).toBe(true);
    expect(d.diff).toContain("+buzz");
    expect(d.diff).toContain("diff --git a/a.lock b/a.lock");
    expect(d.diff.length).toBeLessThanOrEqual(50_100);
  });

  it("a diff larger than git's output buffer is cut, not an error", async () => {
    const dir = repo();
    writeFileSync(join(dir, "huge.txt"), "x".repeat(99) + "\n".repeat(1) + ("y".repeat(99) + "\n").repeat(350_000));
    git(dir, "add", "-A");
    git(dir, "commit", "-qm", "huge");
    const one = await repoDiff({ worktree: dir, base: "main", path: "huge.txt", max: 10_000 });
    expect(one.truncated).toBe(true);
    expect(one.diff.length).toBeLessThanOrEqual(10_002);
    const all = await repoDiff({ worktree: dir, base: "main", max: 10_000 });
    expect(all.truncated).toBe(true);
    expect(all.diff).toContain("+buzz");
  }, 30_000);
});

describe("repoLog", () => {
  it("the branch's commits newest first", async () => {
    const dir = repo();
    const log = await repoLog({ worktree: dir, base: "main" });
    expect(log.map((c) => c.subject)).toEqual(["b: buzz, a picture", "a: two"]);
    expect(log[0].sha).toMatch(/^[0-9a-f]{40}$/);
    expect(Date.parse(log[0].at)).not.toBeNaN();
  });
});

describe("repoReadFile", () => {
  it("reads text, cuts it, gives a picture as data, says when a file is gone", async () => {
    const dir = repo();
    expect(await repoReadFile({ worktree: dir, path: "a.txt", max: 1000 })).toEqual({ text: "one\ntwo\n", size: 8 });
    expect(await repoReadFile({ worktree: dir, path: "a.txt", max: 3 })).toEqual({ text: "one", size: 8, truncated: true });
    const pic = await repoReadFile({ worktree: dir, path: "img/dot.png", max: 1000 });
    expect(pic).toMatchObject({ image: { mime: "image/png", base64: PNG.toString("base64") }, size: PNG.length });
    expect(await repoReadFile({ worktree: dir, path: "nope.txt", max: 1000 })).toEqual({ gone: true });
  });

  it("says a binary file is binary instead of showing its bytes as text", async () => {
    const dir = repo();
    writeFileSync(join(dir, "blob.bin"), Buffer.from([0x7f, 0x45, 0x4c, 0x46, 0, 0, 1, 2, 3]));
    expect(await repoReadFile({ worktree: dir, path: "blob.bin", max: 1000 })).toEqual({ binary: true, size: 9 });
  });

  it("never reads outside the worktree", async () => {
    const dir = repo();
    const outside = realpathSync(mkdtempSync(join(tmpdir(), "owl-outside-")));
    writeFileSync(join(outside, "secret.txt"), "s3cret");
    symlinkSync(join(outside, "secret.txt"), join(dir, "link.txt"));
    await expect(repoReadFile({ worktree: dir, path: "../outside/secret.txt", max: 1000 })).rejects.toThrow(/outside the worktree/);
    await expect(repoReadFile({ worktree: dir, path: join(outside, "secret.txt"), max: 1000 })).rejects.toThrow(/outside the worktree/);
    await expect(repoReadFile({ worktree: dir, path: "link.txt", max: 1000 })).rejects.toThrow(/outside the worktree/);
  });
});
