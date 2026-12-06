// What a project's workflow does with git and GitHub on the computer the repository is on (the hub's own process, or a
// node's repo.* RPCs): push a task's branch, open or find its pull request, read its checks and the failing runs' logs,
// merge it (or, for a repository without a remote, merge locally into the base), the branch's diff and the facts the
// Info panel shows. Everything runs through execFile with a fixed argv, never a shell string; git never runs the
// repository's hooks; `gh` uses the person's own sign-in on that computer.

import { execFile } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

const NO_HOOKS = process.platform === "win32" ? "NUL" : "/dev/null";
const BUFFER = 32 * 1024 * 1024;
/** How much of a log the person (and the code node) read: its end. */
export const LOG_TAIL = 20_000;

export const tail = (s: string, n = LOG_TAIL): string => (s.length > n ? `…${s.slice(-n)}` : s);

interface Ran {
  code: number;
  out: string;
  err: string;
}

function exec(cmd: string, cwd: string, args: string[], env: Record<string, string>): Promise<Ran & { missing?: boolean }> {
  return new Promise((resolve) => {
    execFile(cmd, args, { cwd, encoding: "utf8", maxBuffer: BUFFER, env: { ...process.env, ...env } }, (error, stdout, stderr) => {
      const raw = (error as { code?: unknown } | null)?.code;
      resolve({ code: error ? (typeof raw === "number" ? raw : -1) : 0, out: stdout ?? "", err: stderr ?? "", ...(raw === "ENOENT" ? { missing: true } : {}) });
    });
  });
}

async function git(cwd: string, args: string[], ok: number[] = [0]): Promise<Ran> {
  const r = await exec("git", cwd, ["-c", `core.hooksPath=${NO_HOOKS}`, ...args], { GIT_TERMINAL_PROMPT: "0", GIT_OPTIONAL_LOCKS: "0", LC_ALL: "C" });
  if (!ok.includes(r.code)) throw new Error(`git ${args[0]}: ${(r.err || r.out).trim()}`);
  return r;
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
  const r = await exec("gh", cwd, args, { GH_PROMPT_DISABLED: "1", GH_NO_UPDATE_NOTIFIER: "1", NO_COLOR: "1", CLICOLOR: "0" });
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

/** The branch goes to `origin` (and tracks it there). */
export async function repoPush(o: { worktree: string; branch: string }): Promise<{ pushed: true }> {
  safeRef(o.branch);
  await git(o.worktree, ["push", "--quiet", "-u", "origin", `HEAD:refs/heads/${o.branch}`]);
  return { pushed: true };
}

export interface PullRequest {
  number: number;
  url: string;
  state: "OPEN" | "CLOSED" | "MERGED";
  headRefOid?: string;
  mergedAt?: string;
}

const prFields = "number,url,state,headRefOid,mergedAt";
function toPr(v: any): PullRequest {
  return {
    number: Number(v.number),
    url: String(v.url ?? ""),
    state: v.state === "MERGED" || v.state === "CLOSED" ? v.state : "OPEN",
    ...(v.headRefOid ? { headRefOid: String(v.headRefOid) } : {}),
    ...(v.mergedAt ? { mergedAt: String(v.mergedAt) } : {}),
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

export interface Check {
  name: string;
  /** pass, fail, pending, skipping or cancel. */
  bucket: string;
  state?: string;
  link?: string;
  workflow?: string;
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

/** The Actions run ids in check links (…/actions/runs/<id>/job/…). */
export const runIdsOf = (checks: Check[]): string[] => [...new Set(checks.flatMap((c) => (c.link ? [/\/actions\/runs\/(\d+)/.exec(c.link)?.[1] ?? ""] : []).filter(Boolean)))];

export type MergeMethod = "merge" | "squash" | "rebase";

/**
 * Merges the task's work. With a pull request: `gh pr merge` (only the head that passed, when given). Without a remote:
 * into the base in the repository's main checkout, which must have the base checked out and nothing uncommitted.
 */
export async function repoMerge(o: {
  repo: string;
  worktree: string;
  branch: string;
  base: string;
  method?: MergeMethod;
  pr?: number;
  head?: string;
  message?: string;
}): Promise<{ merged: true; commit?: string; already?: true }> {
  safeRef(o.branch);
  safeRef(o.base);
  const method = o.method ?? "squash";
  if (o.pr) {
    const now = await prView({ worktree: o.worktree, pr: o.pr });
    if (now?.state === "MERGED") return { merged: true, already: true };
    if (now?.state === "CLOSED") throw new Error(`pull request #${o.pr} is closed`);
    const head = o.head && /^[0-9a-f]{7,64}$/.test(o.head) ? ["--match-head-commit", o.head] : [];
    await gh(o.worktree, ["pr", "merge", String(o.pr), `--${method}`, ...head]);
    return { merged: true };
  }
  const checkedOut = line((await git(o.repo, ["symbolic-ref", "--quiet", "--short", "HEAD"], [0, 1, 128])).out);
  if (checkedOut !== o.base) throw new Error(`the main checkout has ${checkedOut || "a detached HEAD"} checked out, not ${o.base}: check out ${o.base} there first`);
  if (line((await git(o.repo, ["status", "--porcelain", "--untracked-files=no"])).out)) throw new Error("the main checkout has uncommitted changes: commit or stash them there first");
  const ahead = Number(line((await git(o.repo, ["rev-list", "--count", `${o.base}..${o.branch}`])).out)) || 0;
  if (!ahead) return { merged: true, already: true };
  const id = await identity(o.repo);
  const message = (o.message ?? `Merge ${o.branch}`).slice(0, 5000);
  try {
    if (method === "squash") {
      await git(o.repo, ["merge", "--squash", "--quiet", o.branch]);
      await git(o.repo, [...id, "commit", "--quiet", "--no-verify", "-m", message]);
    } else if (method === "rebase") {
      await git(o.worktree, [...id, "rebase", "--quiet", o.base]);
      await git(o.repo, ["merge", "--ff-only", "--quiet", o.branch]);
    } else {
      await git(o.repo, [...id, "merge", "--no-ff", "--quiet", "--no-verify", "-m", message, o.branch]);
    }
  } catch (e) {
    await git(o.repo, ["merge", "--abort"], [0, 1, 128]).catch(() => undefined);
    await git(o.worktree, ["rebase", "--abort"], [0, 1, 128]).catch(() => undefined);
    await git(o.repo, ["reset", "--quiet", "--merge"], [0, 1, 128]).catch(() => undefined);
    throw e;
  }
  return { merged: true, commit: line((await git(o.repo, ["rev-parse", "HEAD"])).out) };
}

async function identity(cwd: string): Promise<string[]> {
  const email = line((await git(cwd, ["config", "user.email"], [0, 1])).out);
  return email ? [] : ["-c", "user.name=Piomio", "-c", "user.email=piomio@localhost"];
}

/** The branch's change against the base: the files and lines, and the diff's start (a reviewer reads the rest itself). */
export async function repoDiff(o: { worktree: string; base: string }): Promise<{ stat: string; diff: string; head: string }> {
  safeRef(o.base);
  const range = `${o.base}...HEAD`;
  const stat = (await git(o.worktree, ["diff", "--stat", range])).out.trim();
  const diff = (await git(o.worktree, ["diff", range])).out;
  const head = line((await git(o.worktree, ["rev-parse", "HEAD"])).out);
  return { stat, diff: diff.length > LOG_TAIL ? `${diff.slice(0, LOG_TAIL)}\n…` : diff, head };
}

/** The commit the worktree is at. */
export async function repoHead(worktree: string): Promise<string> {
  return line((await git(worktree, ["rev-parse", "HEAD"])).out);
}

/** A remote's address as a web link: git@github.com:me/x.git → https://github.com/me/x. */
export function repoWebUrl(remote: string): string | undefined {
  const r = remote.trim();
  const ssh = /^(?:ssh:\/\/)?[\w.-]+@([\w.-]+)[:/](.+?)(?:\.git)?\/?$/.exec(r);
  if (ssh) return `https://${ssh[1]}/${ssh[2]}`;
  const http = /^https?:\/\/(?:[^@/]+@)?([\w.-]+(?::\d+)?)\/(.+?)(?:\.git)?\/?$/.exec(r);
  if (http) return `https://${http[1]}/${http[2]}`;
  return undefined;
}

export interface RepoInfo {
  version?: string;
  repoUrl?: string;
  stack: string[];
  baseBranch?: string;
  lastCommit?: { sha: string; subject: string; at: string };
}

const MANIFESTS: Array<[string, string]> = [
  ["package.json", "Node.js"],
  ["tsconfig.json", "TypeScript"],
  ["Cargo.toml", "Rust"],
  ["pyproject.toml", "Python"],
  ["requirements.txt", "Python"],
  ["go.mod", "Go"],
  ["Gemfile", "Ruby"],
  ["pom.xml", "Java"],
  ["build.gradle", "Java"],
  ["build.gradle.kts", "Kotlin"],
  ["Package.swift", "Swift"],
  ["composer.json", "PHP"],
  ["mix.exs", "Elixir"],
  ["deno.json", "Deno"],
  ["Dockerfile", "Docker"],
];

function read(path: string): string | undefined {
  try {
    return existsSync(path) ? readFileSync(path, "utf8").slice(0, 200_000) : undefined;
  } catch {
    return undefined;
  }
}

/** The version a manifest names: package.json, Cargo.toml's [package], pyproject.toml's [project]/[tool.poetry]. */
function manifestVersion(repo: string): string | undefined {
  const pkg = read(join(repo, "package.json"));
  if (pkg) {
    try {
      const v = (JSON.parse(pkg) as { version?: unknown }).version;
      if (typeof v === "string" && v.trim()) return v.trim();
    } catch {
      // not JSON
    }
  }
  for (const [file, section] of [["Cargo.toml", /\[(?:workspace\.)?package\][^[]*?\nversion\s*=\s*"([^"]+)"/], ["pyproject.toml", /\[(?:project|tool\.poetry)\][^[]*?\nversion\s*=\s*"([^"]+)"/]] as const) {
    const m = section.exec(read(join(repo, file)) ?? "");
    if (m) return m[1];
  }
  return undefined;
}

/** What the Info panel shows of a repository, detected: version, its web address, its stack, the last commit. */
export async function repoInfo(o: { repo: string; base?: string }): Promise<RepoInfo> {
  const stack = [...new Set(MANIFESTS.filter(([f]) => existsSync(join(o.repo, f))).map(([, s]) => s))];
  let version = manifestVersion(o.repo);
  if (!version) {
    const tag = line((await git(o.repo, ["tag", "--list", "v*", "--sort=-v:refname"], [0, 1, 128])).out).split("\n")[0];
    if (tag) version = tag.replace(/^v/, "");
  }
  const remote = line((await git(o.repo, ["remote", "get-url", "origin"], [0, 1, 2, 128])).out);
  const repoUrl = remote ? repoWebUrl(remote) : undefined;
  const ref = o.base ? safeRef(o.base) : "HEAD";
  const log = line((await git(o.repo, ["log", "-1", "--format=%H%x1f%s%x1f%cI", ref], [0, 128])).out);
  const [sha, subject, at] = log.split("\x1f");
  return {
    ...(version ? { version } : {}),
    ...(repoUrl ? { repoUrl } : {}),
    stack,
    ...(o.base ? { baseBranch: o.base } : {}),
    ...(sha ? { lastCommit: { sha, subject: subject ?? "", at: at ?? "" } } : {}),
  };
}

/** The remote branch goes (after a merge); best effort. */
export async function deleteRemoteBranch(o: { worktree: string; branch: string }): Promise<void> {
  safeRef(o.branch);
  await git(o.worktree, ["push", "--quiet", "origin", "--delete", o.branch], [0, 1, 128]).catch(() => undefined);
}
