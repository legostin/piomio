import { describe, expect, it } from "vitest";
import { COLLAPSE_LINES, parseDiff, startsCollapsed, type DiffFile } from "./diff";

const DIFF = [
  "diff --git a/src/a.ts b/src/a.ts",
  "index 1111111..2222222 100644",
  "--- a/src/a.ts",
  "+++ b/src/a.ts",
  "@@ -1,3 +1,4 @@",
  " one",
  "-two",
  "+TWO",
  "+two and a half",
  " three",
  "@@ -10,2 +11,2 @@ function later() {",
  " ten",
  "-eleven",
  "+ELEVEN",
  "diff --git a/notes.md b/notes.md",
  "new file mode 100644",
  "index 0000000..3333333",
  "--- /dev/null",
  "+++ b/notes.md",
  "@@ -0,0 +1,2 @@",
  "+# Notes",
  "+more",
  "\\ No newline at end of file",
  "diff --git a/logo.png b/logo.png",
  "new file mode 100644",
  "index 0000000..4444444",
  "Binary files /dev/null and b/logo.png differ",
  "diff --git a/old/name.ts b/new/name.ts",
  "similarity index 90%",
  "rename from old/name.ts",
  "rename to new/name.ts",
  "",
].join("\n");

describe("parseDiff", () => {
  const files = parseDiff(DIFF);

  it("splits git's diff into files with their counts", () => {
    expect(files.map((f) => [f.path, f.added, f.removed, !!f.binary])).toEqual([
      ["src/a.ts", 3, 2, false],
      ["notes.md", 2, 0, false],
      ["logo.png", 0, 0, true],
      ["new/name.ts", 0, 0, false],
    ]);
    expect(files[3].oldPath).toBe("old/name.ts");
  });

  it("numbers each line in the old and the new file", () => {
    const a = files[0].lines;
    expect(a[0]).toMatchObject({ kind: "hunk" });
    expect(a.slice(1, 6)).toEqual([
      { kind: "ctx", text: "one", old: 1, new: 1 },
      { kind: "del", text: "two", old: 2 },
      { kind: "add", text: "TWO", new: 2 },
      { kind: "add", text: "two and a half", new: 3 },
      { kind: "ctx", text: "three", old: 3, new: 4 },
    ]);
    expect(a[6]).toMatchObject({ kind: "hunk", text: "@@ -10,2 +11,2 @@ function later() {" });
    expect(a[7]).toEqual({ kind: "ctx", text: "ten", old: 10, new: 11 });
    expect(files[1].lines.filter((l) => l.kind === "add").map((l) => l.new)).toEqual([1, 2]);
  });
});

describe("startsCollapsed", () => {
  const file = (n: number): DiffFile => ({ path: "x", added: n, removed: 0, lines: Array.from({ length: n }, (_, i) => ({ kind: "add" as const, text: "x", new: i + 1 })) });
  it("a long file starts collapsed", () => {
    expect(startsCollapsed(file(COLLAPSE_LINES + 100), 1, 0)).toBe(true);
    expect(startsCollapsed(file(10), 1, 0)).toBe(false);
  });
  it("in a change of more than 12 files every file but the first starts collapsed", () => {
    expect(startsCollapsed(file(10), 13, 0)).toBe(false);
    expect(startsCollapsed(file(10), 13, 1)).toBe(true);
    expect(startsCollapsed(file(10), 12, 5)).toBe(false);
  });
});
