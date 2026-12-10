// git's unified diff as the review page shows it: files with their counts and each line numbered in the old and the
// new file. No syntax colour: added, removed and context lines only.

export interface DiffLine {
  kind: "add" | "del" | "ctx" | "hunk";
  text: string;
  old?: number;
  new?: number;
}

export interface DiffFile {
  path: string;
  oldPath?: string;
  added: number;
  removed: number;
  binary?: boolean;
  lines: DiffLine[];
}

/** A file longer than this starts collapsed. */
export const COLLAPSE_LINES = 400;
/** A change of more files than this shows the first one open, the rest collapsed. */
const MANY_FILES = 12;

const strip = (p: string) => p.replace(/^[ab]\//, "");

export function parseDiff(text: string): DiffFile[] {
  const files: DiffFile[] = [];
  let f: DiffFile | undefined;
  let inHunk = false;
  let oldN = 0;
  let newN = 0;
  for (const line of text.split("\n")) {
    const head = /^diff --git a\/(.+) b\/(.+)$/.exec(line);
    if (head) {
      f = { path: head[2], added: 0, removed: 0, lines: [] };
      if (head[1] !== head[2]) f.oldPath = head[1];
      files.push(f);
      inHunk = false;
      continue;
    }
    if (!f) continue;
    const hunk = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(line);
    if (hunk) {
      inHunk = true;
      oldN = Number(hunk[1]);
      newN = Number(hunk[2]);
      f.lines.push({ kind: "hunk", text: line });
      continue;
    }
    if (!inHunk) {
      if (line.startsWith("rename from ")) f.oldPath = line.slice(12);
      else if (line.startsWith("rename to ")) f.path = line.slice(10);
      else if (line.startsWith("+++ ") && line !== "+++ /dev/null") f.path = strip(line.slice(4));
      else if (line.startsWith("Binary files ")) f.binary = true;
      continue;
    }
    if (line.startsWith("+")) {
      f.lines.push({ kind: "add", text: line.slice(1), new: newN++ });
      f.added++;
    } else if (line.startsWith("-")) {
      f.lines.push({ kind: "del", text: line.slice(1), old: oldN++ });
      f.removed++;
    } else if (line.startsWith(" ")) f.lines.push({ kind: "ctx", text: line.slice(1), old: oldN++, new: newN++ });
    // "\ No newline at end of file", the cut mark and blank tails say nothing to show.
  }
  return files;
}

/** Whether file `index` of `total` starts collapsed: a long one, or any but the first of a change of many files. */
export function startsCollapsed(f: DiffFile, total: number, index: number): boolean {
  return f.lines.length > COLLAPSE_LINES || (total > MANY_FILES && index > 0);
}
