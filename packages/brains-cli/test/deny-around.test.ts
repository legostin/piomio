import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { denyAround } from "../src/deny-around.ts";

/** A hub data folder: its database and vault, two projects' worktrees, two agents' folders. */
function dataDir(): string {
  const d = mkdtempSync(join(tmpdir(), "owl-deny-"));
  for (const f of ["piomio.db", "vault.db"]) writeFileSync(join(d, f), "x");
  for (const p of ["devices", "node", "worktrees/p1/t1", "worktrees/p1/t2", "worktrees/p2/t3", "workspaces/a/c1", "workspaces/a/c2", "workspaces/b/c3"]) mkdirSync(join(d, p), { recursive: true });
  return d;
}

describe("denyAround", () => {
  it("closes everything in a denied folder but the way to the folders the session works in", () => {
    const d = dataDir();
    const out = denyAround([d, "/Users/x/.ssh"], [join(d, "worktrees/p1/t1"), join(d, "workspaces/a")]);
    expect(out.sort()).toEqual(
      [
        "/Users/x/.ssh",
        join(d, "devices"),
        join(d, "node"),
        join(d, "piomio.db"),
        join(d, "vault.db"),
        join(d, "worktrees/p1/t2"),
        join(d, "worktrees/p2"),
        join(d, "workspaces/b"),
      ].sort(),
    );
  });

  it("keeps a denied folder whole when nothing the session uses is in it, or when it is not there", () => {
    const d = dataDir();
    expect(denyAround([d], ["/elsewhere/ws"])).toEqual([d]);
    expect(denyAround([join(d, "missing")], [join(d, "missing", "ws")])).toEqual([join(d, "missing")]);
  });

  it("drops a deny that is the session's own folder or inside it", () => {
    const d = dataDir();
    const ws = join(d, "workspaces/a");
    expect(denyAround([ws, join(ws, "c1")], [ws])).toEqual([]);
  });

  it("does not mistake a sibling with the same prefix for the way in", () => {
    const d = dataDir();
    mkdirSync(join(d, "worktrees-old"));
    expect(denyAround([d], [join(d, "worktrees/p1/t1")])).toContain(join(d, "worktrees-old"));
  });
});
