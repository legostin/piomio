// Facts on commits: every result of a task's flow is tied to the commits it was made on, so a fix runs again only
// what it made stale (docs/superpowers/specs/2026-12-15-targeted-rework-design.md §1, §3). Pure: the web reads it too.

import type { CommitFacts, JobRun, JobStatus, KeepApproval, KeptWhy, WorkflowNode } from "./workflows.ts";

/** One file of what changed in the task's own change since a result. */
export interface DeltaFile {
  /** Relative to the project folder. */
  path: string;
  added: number;
  deleted: number;
  status: "A" | "M" | "D" | "R";
  /** The task's change touched it already when the result was made. */
  inChange: boolean;
}

/** The files whose part of the task's change differs since a result. */
export interface TaskDelta {
  files: DeltaFile[];
}

/** A fix up to this many lines (added + deleted) keeps the person's OK (keepApproval "small"). */
export const SMALL_DELTA_LINES = 40;

/** Paths whose change always asks for the person's OK again; each matches at any depth. */
export const PROTECTED_PATHS: string[] = [
  ".github/**",
  ".gitlab-ci.yml",
  ".circleci/**",
  "bitbucket-pipelines.yml",
  "package.json",
  "package-lock.json",
  "pnpm-lock.yaml",
  "yarn.lock",
  "bun.lockb",
  "Cargo.toml",
  "Cargo.lock",
  "go.mod",
  "go.sum",
  "pyproject.toml",
  "poetry.lock",
  "uv.lock",
  "requirements*.txt",
  "Gemfile",
  "Gemfile.lock",
  "**/migrations/**",
  "Dockerfile*",
  ".env*",
  "AGENTS.md",
  "CLAUDE.md",
];

const globs = new Map<string, RegExp>();

function compile(glob: string): RegExp {
  let re = "";
  for (let i = 0; i < glob.length; i++) {
    const c = glob[i];
    if (c === "*" && glob[i + 1] === "*") {
      if (glob[i + 2] === "/") {
        re += "(?:.*/)?";
        i += 2;
      } else {
        re += ".*";
        i += 1;
      }
    } else if (c === "*") re += "[^/]*";
    else if (c === "?") re += "[^/]";
    else re += c.replace(/[.+^${}()|[\]\\]/g, "\\$&");
  }
  return new RegExp(`^${re}$`);
}

/** `**`, `*` and `?`; a pattern without "/" matches the file's name at any depth. */
export function globMatch(glob: string, path: string): boolean {
  let re = globs.get(glob);
  if (!re) globs.set(glob, (re = compile(glob)));
  if (re.test(path)) return true;
  return !glob.includes("/") && re.test(path.slice(path.lastIndexOf("/") + 1));
}

/** Whether a node looking at `paths` sees any of these files (no paths: it looks at everything). */
export function touches(paths: string[] | undefined, files: string[]): boolean {
  if (!paths?.length) return true;
  return files.some((f) => paths.some((g) => globMatch(g, f)));
}

const sameKeys = (a: CommitFacts, b: CommitFacts): boolean => {
  const ka = Object.keys(a);
  return ka.length === Object.keys(b).length && ka.every((k) => k in b);
};

/** The same change in every repository (the base may have moved). */
export function samePatch(a: CommitFacts | undefined, b: CommitFacts | undefined): boolean {
  if (!a || !b || !sameKeys(a, b)) return false;
  return Object.keys(a).every((k) => a[k].patch === b[k].patch);
}

/** The very same commits. */
export function sameSha(a: CommitFacts | undefined, b: CommitFacts | undefined): boolean {
  if (!a || !b || !sameKeys(a, b)) return false;
  return Object.keys(a).every((k) => a[k].sha === b[k].sha);
}

/** "repo:patch|…" sorted by repository; "" for none. */
export function patchKey(f: CommitFacts | undefined): string {
  if (!f) return "";
  return Object.keys(f)
    .sort()
    .map((k) => `${k}:${f[k].patch}`)
    .join("|");
}

export type Freshness = { do: "keep"; why: KeptWhy } | { do: "again" } | { do: "delta" } | { do: "catchUp" };

/** What the flow does with a passed job when it comes back to it (spec §1 table). Gates go through approvalHolds. */
export function freshness(n: WorkflowNode, j: JobRun, now: CommitFacts | undefined, delta?: TaskDelta): Freshness {
  if (!j.facts || !now) return { do: "again" };
  if (n.kind === "agent" && n.repeat === "once") return { do: "keep", why: "once" };
  if (n.kind === "ship" || n.kind === "gate") return { do: "again" };
  if (n.kind === "run" || (n.kind === "agent" && !n.workspace)) return sameSha(j.facts, now) ? { do: "keep", why: "same" } : { do: "again" };
  if (samePatch(j.facts, now)) return { do: "keep", why: "same" };
  if (n.paths?.length && delta && !touches(n.paths, delta.files.map((f) => f.path))) return { do: "keep", why: "paths" };
  return n.kind === "review" || n.workspace === "read" ? { do: "delta" } : { do: "catchUp" };
}

/** Whether the person's OK, given on `yes`, still holds on `now`. */
export function approvalHolds(
  mode: KeepApproval,
  yes: CommitFacts,
  now: CommitFacts | undefined,
  delta: TaskDelta | undefined,
  extraProtected: string[],
): { holds: boolean; why: "same" | "small" | "big" | "protected" | "never" | "unknown"; lines: number } {
  if (mode === "never") return { holds: false, why: "never", lines: 0 };
  if (samePatch(yes, now)) return { holds: true, why: "same", lines: 0 };
  if (mode === "same") return { holds: false, why: "big", lines: 0 };
  if (!delta) return { holds: false, why: "unknown", lines: 0 };
  const lines = delta.files.reduce((n, f) => n + f.added + f.deleted, 0);
  const guarded = [...PROTECTED_PATHS, ...extraProtected];
  if (delta.files.some((f) => guarded.some((g) => globMatch(g, f.path) || globMatch(`**/${g}`, f.path)))) return { holds: false, why: "protected", lines };
  const small = lines <= SMALL_DELTA_LINES && delta.files.every((f) => f.inChange && f.status !== "D");
  return { holds: small, why: small ? "small" : "big", lines };
}

/** Whether a node's failure moved: it passed, it has fewer open notes and none new, or it fails another way. */
export function progressed(before: { status: JobStatus; open?: string[]; sig?: string }, after: { status: JobStatus; open?: string[]; sig?: string }): boolean {
  if (after.status === "passed") return true;
  if (before.open && after.open) {
    const was = new Set(before.open);
    return after.open.length < before.open.length && after.open.every((id) => was.has(id));
  }
  if (before.sig !== undefined && after.sig !== undefined) return before.sig !== after.sig;
  return false;
}
