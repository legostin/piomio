// The folder picker of "Add a project" (folders.ts): one folder's subfolders at a time, repositories marked, and how
// much a first commit would take before a plain folder is made a repository.
import { describe, expect, it } from "vitest";
import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { folderPreview, listFolders } from "../src/folders.ts";

const place = () => realpathSync(mkdtempSync(join(tmpdir(), "owl-folders-")));

describe("listFolders", () => {
  it("lists subfolders, repositories first, hidden ones and files skipped", () => {
    const root = place();
    for (const d of ["zeta", "Alpha", ".hidden", "repo-b", "repo-a"]) mkdirSync(join(root, d));
    mkdirSync(join(root, "repo-b", ".git"));
    writeFileSync(join(root, "repo-a", ".git"), "gitdir: elsewhere\n");
    writeFileSync(join(root, "file.txt"), "x");
    const r = listFolders(root);
    expect(r.path).toBe(root);
    expect(r.parent).toBe(realpathSync(join(root, "..")));
    expect(r.entries.map((e) => [e.name, e.repo])).toEqual([
      ["repo-a", true],
      ["repo-b", true],
      ["Alpha", false],
      ["zeta", false],
    ]);
    expect(r.entries[0].path).toBe(join(root, "repo-a"));
  });
});

describe("folderPreview", () => {
  it("counts files and bytes, skipping node_modules and .git", () => {
    const root = place();
    writeFileSync(join(root, "a.txt"), "12345");
    mkdirSync(join(root, "src"));
    writeFileSync(join(root, "src", "b.ts"), "123");
    mkdirSync(join(root, "node_modules", "x"), { recursive: true });
    writeFileSync(join(root, "node_modules", "x", "i.js"), "1234567890");
    mkdirSync(join(root, ".git"));
    writeFileSync(join(root, ".git", "HEAD"), "ref");
    writeFileSync(join(root, ".env"), "SECRET=1");
    expect(folderPreview(root)).toEqual({ files: 2, bytes: 8, capped: false });
  });

  it("stops at maxEntries and says so", () => {
    const root = place();
    for (let i = 0; i < 50; i++) writeFileSync(join(root, `f${i}.txt`), "x");
    const r = folderPreview(root, { maxEntries: 10 });
    expect(r.capped).toBe(true);
    expect(r.files).toBeLessThanOrEqual(10);
  });
});
