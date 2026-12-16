// GitHub through its CLI (`gh`) on the computer the repository is on, with the person's own sign-in there: a task's
// pull request, its checks, the failing runs' logs, its merge. Fixed argv through execFile, never a shell.

import { execFile } from "node:child_process";
import type { Check, Forge, MergeMethod, PullRequest } from "./types.ts";

const BUFFER = 32 * 1024 * 1024;
const LOG_TAIL = 20_000;
const tail = (s: string, n = LOG_TAIL): string => (s.length > n ? `…${s.slice(-n)}` : s);

interface Ran {
  code: number;
  out: string;
  err: string;
  missing?: boolean;
}

function exec(cwd: string, args: string[]): Promise<Ran> {
  return new Promise((resolve) => {
    execFile("gh", args, { cwd, encoding: "utf8", maxBuffer: BUFFER, env: { ...process.env, GH_PROMPT_DISABLED: "1", GH_NO_UPDATE_NOTIFIER: "1", NO_COLOR: "1", CLICOLOR: "0" } }, (error, stdout, stderr) => {
      const raw = (error as { code?: unknown } | null)?.code;
      resolve({ code: error ? (typeof raw === "number" ? raw : -1) : 0, out: stdout ?? "", err: stderr ?? "", ...(raw === "ENOENT" ? { missing: true } : {}) });
    });
  });
}

/**
 * Why `gh` cannot work on a computer, carried in the error's message ("gh unavailable (<why>): …") because a node's
 * error reaches the hub as text: missing — not installed; auth — not signed in.
 */
export type GhUnavailable = "missing" | "auth";

export function ghUnavailableReason(message: string): GhUnavailable | undefined {
  return /gh unavailable \((missing|auth)\)/.exec(message)?.[1] as GhUnavailable | undefined;
}

async function gh(cwd: string, args: string[], ok: number[] = [0]): Promise<Ran> {
  const r = await exec(cwd, args);
  if (r.missing) throw new Error("gh unavailable (missing): the GitHub CLI (gh) is not installed on this computer");
  const said = (r.err || r.out).trim();
  if (r.code !== 0 && /gh auth login|not logged in|authentication required|HTTP 401|bad credentials/i.test(said)) throw new Error(`gh unavailable (auth): ${said.split("\n")[0]}`);
  if (!ok.includes(r.code)) throw new Error(`gh ${args.slice(0, 2).join(" ")}: ${said}`);
  return r;
}

function safeRef(name: string): string {
  if (!/^[A-Za-z0-9._/-]{1,200}$/.test(name) || name.startsWith("-") || name.includes("..")) throw new Error(`bad branch name: ${name}`);
  return name;
}

const line = (s: string) => s.trim();


const prFields = "number,url,state,headRefOid,mergedAt,mergeable";
function toPr(v: any): PullRequest {
  return {
    number: Number(v.number),
    url: String(v.url ?? ""),
    state: v.state === "MERGED" || v.state === "CLOSED" ? v.state : "OPEN",
    ...(v.headRefOid ? { headRefOid: String(v.headRefOid) } : {}),
    ...(v.mergedAt ? { mergedAt: String(v.mergedAt) } : {}),
    ...(v.mergeable === "MERGEABLE" || v.mergeable === "CONFLICTING" || v.mergeable === "UNKNOWN" ? { mergeable: v.mergeable } : {}),
  };
}

/** The pull request of a branch (or by its number); undefined when there is none. */
export async function prView(o: { worktree: string; pr: string | number }): Promise<PullRequest | undefined> {
  const key = typeof o.pr === "number" ? String(o.pr) : safeRef(o.pr);
  const r = await gh(o.worktree, ["pr", "view", key, "--json", prFields], [0, 1]);
  if (r.code !== 0) {
    if (/no (?:open )?pull requests? found|could not find|not found/i.test(r.err)) return undefined;
    throw new Error(`gh pr view: ${r.err.trim()}`);
  }
  return toPr(JSON.parse(r.out));
}

/** A pull request from the branch into the base; an open one for the branch is reused. */
export async function prCreate(o: { worktree: string; base: string; branch: string; title: string; body: string }): Promise<PullRequest & { created: boolean }> {
  safeRef(o.base);
  safeRef(o.branch);
  const open = await prView({ worktree: o.worktree, pr: o.branch });
  if (open && open.state === "OPEN") return { ...open, created: false };
  const r = await gh(o.worktree, ["pr", "create", "--base", o.base, "--head", o.branch, "--title", o.title.slice(0, 250), "--body", o.body.slice(0, 60_000)]);
  const url = /https?:\/\/\S+\/pull\/\d+/.exec(r.out)?.[0];
  const made = url ? await prView({ worktree: o.worktree, pr: Number(/\/pull\/(\d+)/.exec(url)![1]) }) : await prView({ worktree: o.worktree, pr: o.branch });
  if (!made) throw new Error(`gh pr create: no pull request came back (${r.out.trim() || r.err.trim()})`);
  return { ...made, created: true };
}


/** The pull request's checks; `none` when nothing reported yet. */
export async function prChecks(o: { worktree: string; pr: number }): Promise<{ checks: Check[]; none?: true }> {
  const r = await gh(o.worktree, ["pr", "checks", String(o.pr), "--json", "name,state,bucket,link,workflow"], [0, 1, 8]);
  const out = r.out.trim();
  if (!out.startsWith("[")) {
    if (/no checks reported/i.test(r.err + r.out)) return { checks: [], none: true };
    throw new Error(`gh pr checks: ${(r.err || r.out).trim()}`);
  }
  const checks = (JSON.parse(out) as any[]).map((c) => ({
    name: String(c.name ?? ""),
    bucket: String(c.bucket ?? "pending"),
    ...(c.state ? { state: String(c.state) } : {}),
    ...(c.link ? { link: String(c.link) } : {}),
    ...(c.workflow ? { workflow: String(c.workflow) } : {}),
  }));
  return checks.length ? { checks } : { checks, none: true };
}

/** The failed steps' logs of these Actions runs, the end of each. */
export async function ciLog(o: { worktree: string; runs: string[] }): Promise<string> {
  const parts: string[] = [];
  for (const id of o.runs.slice(0, 5)) {
    if (!/^\d{1,20}$/.test(id)) continue;
    const r = await gh(o.worktree, ["run", "view", id, "--log-failed"], [0, 1]);
    parts.push(`== run ${id} ==\n${(r.out || r.err).trim()}`);
  }
  return tail(parts.join("\n\n"));
}

/** What ciLog takes for these checks: a check's own `run` (other forges), else the Actions run id in its link (…/actions/runs/<id>/job/…). */
export const runIdsOf = (checks: Check[]): string[] => [...new Set(checks.flatMap((c) => (c.run ? [c.run] : c.link ? [/\/actions\/runs\/(\d+)/.exec(c.link)?.[1] ?? ""] : []).filter(Boolean)))];


/** Merges the pull request (only the head that passed, when given); one merged already is done. */
export async function prMerge(o: { worktree: string; pr: number; method: MergeMethod; head?: string }): Promise<{ merged: true; already?: true }> {
  const now = await prView({ worktree: o.worktree, pr: o.pr });
  if (now?.state === "MERGED") return { merged: true, already: true };
  if (now?.state === "CLOSED") throw new Error(`pull request #${o.pr} is closed`);
  const head = o.head && /^[0-9a-f]{7,64}$/.test(o.head) ? ["--match-head-commit", o.head] : [];
  await gh(o.worktree, ["pr", "merge", String(o.pr), `--${o.method}`, ...head]);
  return { merged: true };
}

/** The pull request's description becomes `body`. */
export async function prEdit(o: { worktree: string; pr: number; body: string }): Promise<void> {
  await gh(o.worktree, ["pr", "edit", String(o.pr), "--body", o.body.slice(0, 60_000)]);
}

/** The failed jobs of these Actions runs, run again (a flaky check). */
export async function ciRerun(o: { worktree: string; runs: string[] }): Promise<void> {
  for (const id of o.runs.slice(0, 5)) {
    if (!/^\d{1,20}$/.test(id)) continue;
    await gh(o.worktree, ["run", "rerun", id, "--failed"]);
  }
}

export const github: Forge = { kind: "github", prView, prCreate, prChecks, ciLog, merge: prMerge, prEdit, ciRerun };
