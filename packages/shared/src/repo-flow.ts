// What a project's workflow does with git and GitHub on the computer the repository is on (the hub's own process, or a
// node's repo.* RPCs): push a task's branch, open or find its pull request, read its checks and the failing runs' logs,
// merge it (or, for a repository without a remote, merge locally into the base), the branch's diff and the facts the
// Info panel shows. Everything runs through execFile with a fixed argv, never a shell string; git never runs the
// repository's hooks; `gh` uses the person's own sign-in on that computer.

import { execFile, spawn } from "node:child_process";
import { closeSync, existsSync, openSync, readFileSync, readSync, realpathSync, statSync } from "node:fs";
import { extname, isAbsolute, join, resolve, sep } from "node:path";
import { forgeFor } from "./forges/index.ts";
import type { MergeMethod } from "./forges/types.ts";
import { forgeOf, type ForgeKind } from "./workflows.ts";

export { ciLog, ghUnavailableReason, prChecks, prCreate, prView, runIdsOf, type GhUnavailable } from "./forges/github.ts";
export type { Check, Forge, MergeMethod, PullRequest } from "./forges/types.ts";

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
  /** Where the pull request is (default github). */
  forge?: ForgeKind;
}): Promise<{ merged: true; commit?: string; already?: true }> {
  safeRef(o.branch);
  safeRef(o.base);
  const method = o.method ?? "squash";
  if (o.pr) return forgeFor(o.forge).merge({ worktree: o.worktree, pr: o.pr, method, ...(o.head ? { head: o.head } : {}) });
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

/**
 * The branch's change against the base: the files and lines, and the diff's start (a reviewer reads the rest itself).
 * `path`: one file only; `max`: where the diff is cut (default LOG_TAIL), `truncated` says it was.
 */
export async function repoDiff(o: { worktree: string; base: string; path?: string; max?: number }): Promise<{ stat: string; diff: string; head: string; truncated: boolean }> {
  safeRef(o.base);
  const range = `${o.base}...HEAD`;
  const max = o.max ?? LOG_TAIL;
  const head = line((await git(o.worktree, ["rev-parse", "HEAD"])).out);
  if (o.path) {
    const only = ["--", safePath(o.path)];
    const stat = (await gitCapped(o.worktree, ["diff", "--stat", range, ...only], LOG_TAIL)).out.trim();
    const d = await gitCapped(o.worktree, ["diff", range, ...only], max);
    return { stat, diff: d.cut ? `${d.out}\n…` : d.out, head, truncated: d.cut };
  }
  const stat = (await gitCapped(o.worktree, ["diff", "--stat", range], LOG_TAIL)).out.trim();
  // A file of many changed lines (a lockfile, generated code) gets its own share at the end: it never takes the whole.
  const big = (await changedLines(o.worktree, range)).filter((f) => f.lines > BIG_FILE_LINES).map((f) => f.path);
  const rest = await gitCapped(o.worktree, ["diff", range, "--", ".", ...big.map((p) => `:(exclude,literal)${p}`)], max);
  if (rest.cut) return { stat, diff: `${rest.out}\n…`, head, truncated: true };
  let diff = rest.out;
  let truncated = false;
  for (const p of big) {
    const room = max - diff.length;
    if (room <= 0) {
      truncated = true;
      break;
    }
    const d = await gitCapped(o.worktree, ["diff", range, "--", `:(literal)${p}`], Math.min(BIG_FILE_SHARE, room));
    diff += d.cut ? `${d.out}\n…\n` : d.out;
    truncated ||= d.cut;
  }
  return { stat, diff, head, truncated };
}

/** A file with more changed lines than this shows only its start in a whole-branch diff. */
const BIG_FILE_LINES = 2_000;
const BIG_FILE_SHARE = 20_000;

/** Each changed file of the range and how many lines changed in it (binary files count as none). */
async function changedLines(cwd: string, range: string): Promise<Array<{ path: string; lines: number }>> {
  const parts = (await gitCapped(cwd, ["diff", "--numstat", "-z", range], BUFFER)).out.split("\0");
  const out: Array<{ path: string; lines: number }> = [];
  for (let i = 0; i < parts.length; i++) {
    const m = /^(-|\d+)\t(-|\d+)\t(.*)$/s.exec(parts[i]);
    if (!m) continue;
    // A rename: "a\td\t" then the old and the new path.
    let path = m[3];
    if (!path) {
      path = parts[i + 2] ?? "";
      i += 2;
    }
    if (path) out.push({ path, lines: (Number(m[1]) || 0) + (Number(m[2]) || 0) });
  }
  return out;
}

/** git's output up to `max` characters: past that the process is stopped and `cut` says so (never an error). */
function gitCapped(cwd: string, args: string[], max: number): Promise<{ out: string; cut: boolean }> {
  return new Promise((done, fail) => {
    const child = spawn("git", ["-c", `core.hooksPath=${NO_HOOKS}`, ...args], { cwd, env: { ...process.env, GIT_TERMINAL_PROMPT: "0", GIT_OPTIONAL_LOCKS: "0", LC_ALL: "C" } });
    const chunks: Buffer[] = [];
    let size = 0;
    let cut = false;
    let err = "";
    child.stdout.on("data", (b: Buffer) => {
      if (cut) return;
      chunks.push(b);
      size += b.length;
      if (size > max) {
        cut = true;
        child.kill();
      }
    });
    child.stderr.on("data", (b: Buffer) => {
      if (err.length < 2_000) err += b.toString("utf8");
    });
    child.on("error", fail);
    child.on("close", (code) => {
      const text = Buffer.concat(chunks).toString("utf8");
      if (cut) return done({ out: text.slice(0, max), cut: true });
      if (code !== 0) return fail(new Error(`git ${args[0]}: ${err.trim().slice(0, 300)}`));
      done({ out: text, cut: false });
    });
  });
}

/** A path inside a repository as git takes it: relative, no "..", no option. */
function safePath(p: string): string {
  if (!p || isAbsolute(p) || p.startsWith("-") || p.split(/[\\/]/).includes("..")) throw new Error(`outside the worktree: ${p}`);
  return p;
}

/** The branch's commits the base has not, newest first. */
export async function repoLog(o: { worktree: string; base: string; max?: number }): Promise<Array<{ sha: string; subject: string; at: string }>> {
  safeRef(o.base);
  const out = (await git(o.worktree, ["log", `--max-count=${o.max ?? 100}`, "--format=%H%x1f%cI%x1f%s", `${o.base}..HEAD`])).out;
  return out
    .split("\n")
    .filter(Boolean)
    .map((l) => {
      const [sha, at, subject] = l.split("\x1f");
      return { sha, at, subject };
    });
}

const PICTURES: Record<string, string> = { ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".gif": "image/gif", ".webp": "image/webp", ".svg": "image/svg+xml" };
/** The largest picture a review shows. */
export const REVIEW_PICTURE_MAX = 5 * 1024 * 1024;

/**
 * A file of the worktree as a review shows it: text (cut at `max`), or a picture as data. Refuses any path that leaves
 * the worktree, links included; `{ gone: true }` when the file is not there.
 */
export async function repoReadFile(o: { worktree: string; path: string; max: number }): Promise<{ text?: string; image?: { mime: string; base64: string }; binary?: true; size: number; truncated?: boolean } | { gone: true }> {
  const root = realpathSync(o.worktree);
  const want = resolve(root, o.path);
  if (isAbsolute(o.path) || (want !== root && !want.startsWith(root + sep))) throw new Error(`outside the worktree: ${o.path}`);
  if (!existsSync(want)) return { gone: true };
  const real = realpathSync(want);
  if (real !== root && !real.startsWith(root + sep)) throw new Error(`outside the worktree: ${o.path}`);
  const st = statSync(real);
  if (!st.isFile()) return { gone: true };
  const mime = PICTURES[extname(real).toLowerCase()];
  if (mime) {
    if (st.size > REVIEW_PICTURE_MAX) return { size: st.size, truncated: true };
    return { image: { mime, base64: readFileSync(real).toString("base64") }, size: st.size };
  }
  // Only the start is read (a file can be huge); a NUL byte there means it is not text.
  const buf = Buffer.alloc(Math.min(st.size, o.max * 4));
  const fd = openSync(real, "r");
  let n: number;
  try {
    n = readSync(fd, buf, 0, buf.length, 0);
  } finally {
    closeSync(fd);
  }
  const start = buf.subarray(0, n);
  if (start.subarray(0, 8_000).includes(0)) return { binary: true, size: st.size };
  const text = start.toString("utf8");
  return text.length > o.max || n < st.size ? { text: text.slice(0, o.max), size: st.size, truncated: true } : { text, size: st.size };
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
  /** Where its pull requests live, by the remote's host. */
  forge?: ForgeKind;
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
    ...(forgeOf(remote) ? { forge: forgeOf(remote) } : {}),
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
