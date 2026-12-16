import { describe, expect, it } from "vitest";
import { execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { repoBaseMerge, repoDelta, repoFacts, repoMergeable } from "./repo-flow.ts";

const git = (cwd: string, ...args: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], { cwd, encoding: "utf8" }).trim();

/** A repository with main (a.txt, c.txt) and a branch t holding one commit that changes a.txt. */
function repo(): string {
  const d = mkdtempSync(join(tmpdir(), "facts-"));
  git(d, "init", "-q", "-b", "main");
  writeFileSync(join(d, "a.txt"), "one\ntwo\nthree\n");
  writeFileSync(join(d, "c.txt"), "c\n");
  git(d, "add", ".");
  git(d, "commit", "-qm", "base");
  git(d, "checkout", "-qb", "t");
  writeFileSync(join(d, "a.txt"), "one\nTWO\nthree\n");
  git(d, "commit", "-qam", "change");
  return d;
}

function onMain(d: string, file: string, text: string): void {
  git(d, "checkout", "-q", "main");
  writeFileSync(join(d, file), text);
  git(d, "add", ".");
  git(d, "commit", "-qm", `main ${file}`);
  git(d, "checkout", "-q", "t");
}

describe("commit facts", () => {
  it("repoFacts gives the head and the change's patch-id", async () => {
    const d = repo();
    const f = await repoFacts({ worktree: d, base: "main" });
    expect(f.sha).toMatch(/^[0-9a-f]{40}$/);
    expect(f.patch).toMatch(/^[0-9a-f]{40}$/);
  });

  it("a branch that changes nothing has an empty patch", async () => {
    const d = repo();
    git(d, "checkout", "-q", "main");
    expect((await repoFacts({ worktree: d, base: "main" })).patch).toBe("");
  });

  it("merging an unrelated base change moves the sha, not the patch, and leaves no delta", async () => {
    const d = repo();
    const before = await repoFacts({ worktree: d, base: "main" });
    onMain(d, "c.txt", "c2\n");
    const m = await repoBaseMerge({ worktree: d, base: "main" });
    expect(m).toMatchObject({ merged: true });
    const after = await repoFacts({ worktree: d, base: "main" });
    expect(after.sha).not.toBe(before.sha);
    expect(after.patch).toBe(before.patch);
    expect(await repoDelta({ worktree: d, base: "main", from: before.sha })).toEqual([]);
    expect(await repoBaseMerge({ worktree: d, base: "main" })).toMatchObject({ merged: true, already: true });
  });

  it("a base merged from origin, ahead of the local base, moves no patch either", async () => {
    const d = repo();
    const origin = mkdtempSync(join(tmpdir(), "facts-origin-"));
    git(origin, "clone", "-q", "--bare", d, "o.git");
    git(d, "remote", "add", "origin", join(origin, "o.git"));
    git(d, "fetch", "-q", "origin");
    const before = await repoFacts({ worktree: d, base: "main" });
    // Someone else pushes to origin's main; the local main stays where it was.
    const other = mkdtempSync(join(tmpdir(), "facts-other-"));
    git(other, "clone", "-q", "-b", "main", join(origin, "o.git"), "w");
    writeFileSync(join(other, "w", "c.txt"), "theirs\n");
    git(join(other, "w"), "commit", "-qam", "theirs");
    git(join(other, "w"), "push", "-q", "origin", "main");
    expect(await repoBaseMerge({ worktree: d, base: "main" })).toMatchObject({ merged: true });
    const after = await repoFacts({ worktree: d, base: "main" });
    expect(after.sha).not.toBe(before.sha);
    expect(after.patch).toBe(before.patch);
    expect(await repoDelta({ worktree: d, base: "main", from: before.sha })).toEqual([]);
  });

  it("the delta names the files whose part of the change differs, and whether they were in it", async () => {
    const d = repo();
    const before = await repoFacts({ worktree: d, base: "main" });
    writeFileSync(join(d, "a.txt"), "one\nTWO!\nthree\n");
    writeFileSync(join(d, "b.txt"), "new\n");
    git(d, "add", ".");
    git(d, "commit", "-qm", "fix");
    const delta = await repoDelta({ worktree: d, base: "main", from: before.sha });
    expect(delta.sort((x, y) => x.path.localeCompare(y.path))).toEqual([
      { path: "a.txt", added: 1, deleted: 1, status: "M", inChange: true },
      { path: "b.txt", added: 1, deleted: 0, status: "A", inChange: false },
    ]);
  });

  it("a base that changed the same line conflicts, and git says so before merging", async () => {
    const d = repo();
    onMain(d, "a.txt", "one\nzwei\nthree\n");
    expect(await repoMergeable({ repo: d, base: "main", branch: "t" })).toBe(false);
    expect(await repoBaseMerge({ worktree: d, base: "main" })).toEqual({ conflicts: ["a.txt"] });
  });

  it("repoMergeable is true for a clean merge", async () => {
    const d = repo();
    onMain(d, "c.txt", "c2\n");
    expect(await repoMergeable({ repo: d, base: "main", branch: "t" })).toBe(true);
  });
});
