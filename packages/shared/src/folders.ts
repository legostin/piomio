// The folder picker of "Add a project", on the computer the folder is on (the hub's own process or a node's
// repo.folders / repo.preview): one folder's subfolders at a time, and how big a first commit of a plain folder would be.
// Names only, never file contents; no recursion beyond the preview's bounded walk.

import { lstatSync, readdirSync, realpathSync } from "node:fs";
import { lstat, readdir, realpath } from "node:fs/promises";
import { dirname, join } from "node:path";

/** What a folder made a repository ignores when it has no .gitignore of its own (heavy or secret). */
export const DEFAULT_IGNORE = ["node_modules/", ".env", ".env.*", "dist/", "build/", ".DS_Store", "__pycache__/", ".venv/"];
export const DEFAULT_GITIGNORE = DEFAULT_IGNORE.join("\n") + "\n";

const SKIP_DIRS = new Set([".git", "node_modules", "dist", "build", "__pycache__", ".venv"]);
const skipFile = (name: string) => name === ".DS_Store" || name === ".env" || name.startsWith(".env.");

export interface FolderList {
  path: string;
  parent?: string;
  entries: Array<{ name: string; path: string; repo: boolean }>;
}

export function listFolders(path: string): FolderList {
  const real = realpathSync(path);
  const entries: FolderList["entries"] = [];
  for (const d of readdirSync(real, { withFileTypes: true })) {
    if (d.name.startsWith(".")) continue;
    let dir = d.isDirectory();
    if (d.isSymbolicLink()) {
      try {
        dir = lstatSync(realpathSync(join(real, d.name))).isDirectory();
      } catch {
        dir = false;
      }
    }
    if (!dir) continue;
    let repo = false;
    try {
      lstatSync(join(real, d.name, ".git"));
      repo = true;
    } catch {}
    entries.push({ name: d.name, path: join(real, d.name), repo });
  }
  entries.sort((a, b) => (a.repo === b.repo ? a.name.localeCompare(b.name, undefined, { sensitivity: "base" }) : a.repo ? -1 : 1));
  const parent = dirname(real);
  return { path: real, ...(parent !== real ? { parent } : {}), entries };
}

/**
 * How many files (and bytes) a first commit would take, roughly: the default ignores apply. Asynchronous, so the
 * process it runs in (the hub, a node) keeps answering; capped for huge trees and slow disks (`capped`: at least
 * that many files and bytes).
 */
export async function folderPreview(path: string, o: { maxEntries?: number; deadlineMs?: number } = {}): Promise<{ files: number; bytes: number; capped: boolean }> {
  const max = o.maxEntries ?? 100_000;
  const until = Date.now() + (o.deadlineMs ?? 2_000);
  let files = 0;
  let bytes = 0;
  let seen = 0;
  const stack = [await realpath(path)];
  while (stack.length) {
    if (Date.now() >= until) return { files, bytes, capped: true };
    const dir = stack.pop()!;
    let list;
    try {
      list = await readdir(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const d of list) {
      if (++seen > max) return { files, bytes, capped: true };
      if (d.isDirectory()) {
        if (!SKIP_DIRS.has(d.name)) stack.push(join(dir, d.name));
      } else if (d.isFile() && !skipFile(d.name)) {
        files++;
        try {
          bytes += (await lstat(join(dir, d.name))).size;
        } catch {}
      }
    }
  }
  return { files, bytes, capped: false };
}
