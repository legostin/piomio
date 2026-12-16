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
export async function repoDiff(o: { worktree: string; base: string; path?: string; max?: number; since?: string }): Promise<{ stat: string; diff: string; head: string; truncated: boolean }> {
  safeRef(o.base);
  if (o.since !== undefined && !/^[0-9a-f]{7,40}$/.test(o.since)) throw new Error(`bad commit: ${o.since}`);
  // Since a commit the person saw: what changed after it; else the task's whole change.
  const range = o.since ? `${o.since}..HEAD` : `${o.base}...HEAD`;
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

// ----- facts on commits (docs/superpowers/specs/2026-12-15-targeted-rework-design.md §1) -----

/** `git patch-id --stable` of a diff: its first field, "" for an empty diff. */
function patchId(cwd: string, diff: string): Promise<string> {
  if (!diff.trim()) return Promise.resolve("");
  return new Promise((done, fail) => {
    const p = spawn("git", ["patch-id", "--stable"], { cwd, env: { ...process.env, LC_ALL: "C" } });
    let out = "";
    p.stdout.setEncoding("utf8").on("data", (d: string) => (out += d));
    p.on("error", fail);
    p.on("close", () => done(out.trim().split(/\s+/)[0] ?? ""));
    p.stdin.end(diff);
  });
}

const baseRefOf = (base: string, upstream?: boolean): string => (upstream ? `origin/${safeRef(base)}` : safeRef(base));

async function mergeBase(cwd: string, a: string, b: string): Promise<string> {
  return line((await git(cwd, ["merge-base", a, b])).out);
}

/**
 * Where the task's change starts at `at`: its merge-base with the base, or with origin's base when the branch caught
 * up with that one (the hub merges origin's base when a PR cannot merge): a merged base moves no patch.
 */
async function changeBase(cwd: string, base: string, upstream: boolean | undefined, at: string): Promise<string> {
  const mb = await mergeBase(cwd, baseRefOf(base, upstream), at);
  if (upstream) return mb;
  const ref = `refs/remotes/origin/${safeRef(base)}`;
  if ((await git(cwd, ["rev-parse", "--verify", "--quiet", ref], [0, 1])).code !== 0) return mb;
  const other = line((await git(cwd, ["merge-base", ref, at], [0, 1])).out);
  if (!other || other === mb) return mb;
  // The later of the two: the one the other is an ancestor of.
  return (await git(cwd, ["merge-base", "--is-ancestor", mb, other], [0, 1])).code === 0 ? other : mb;
}

/** The repository's HEAD and the patch-id of the task's change (merge-base...HEAD). */
export async function repoFacts(o: { worktree: string; base: string; upstream?: boolean }): Promise<{ sha: string; patch: string }> {
  const sha = line((await git(o.worktree, ["rev-parse", "HEAD"])).out);
  const mb = await changeBase(o.worktree, o.base, o.upstream, "HEAD");
  const diff = (await git(o.worktree, ["diff", "--no-color", "--no-ext-diff", mb, "HEAD"])).out;
  return { sha, patch: await patchId(o.worktree, diff) };
}

/** A diff split by file, each file's lines that say what changed (line numbers and blob ids left out). */
function byFile(diff: string): Map<string, string> {
  const out = new Map<string, string>();
  let name: string | undefined;
  let body: string[] = [];
  const flush = () => {
    if (name !== undefined) out.set(name, body.join("\n"));
  };
  for (const l of diff.split("\n")) {
    const head = /^diff --git a\/(.*) b\/(.*)$/.exec(l);
    if (head) {
      flush();
      name = head[2];
      body = [];
      continue;
    }
    if (l.startsWith("+++") || l.startsWith("---") || l.startsWith("index ") || l.startsWith("@@")) continue;
    if (/^[+\- ]|^(new|deleted) file mode|^rename |^Binary files /.test(l)) body.push(l.startsWith(" ") ? "" : l);
  }
  flush();
  return out;
}

/**
 * The files whose part of the task's change differs between `from` and HEAD (the base may have moved under both):
 * lines added and deleted between the two, the status, and whether the change touched the file already at `from`.
 */
export async function repoDelta(o: { worktree: string; base: string; from: string; upstream?: boolean }): Promise<Array<{ path: string; added: number; deleted: number; status: "A" | "M" | "D" | "R"; inChange: boolean }>> {
  if (!/^[0-9a-f]{7,64}$/.test(o.from)) throw new Error(`bad commit: ${o.from}`);
  const diff = async (a: string, b: string) => byFile((await git(o.worktree, ["diff", "--no-color", "--no-ext-diff", "--no-renames", "-U0", a, b])).out);
  const before = await diff(await changeBase(o.worktree, o.base, o.upstream, o.from), o.from);
  const now = await diff(await changeBase(o.worktree, o.base, o.upstream, "HEAD"), "HEAD");
  const kept = [...new Set([...before.keys(), ...now.keys()])].filter((n) => before.get(n) !== now.get(n));
  if (!kept.length) return [];
  const only = ["--", ...kept.map((n) => `:(literal)${n}`)];
  const nums = new Map<string, [number, number]>();
  for (const l of (await git(o.worktree, ["diff", "--numstat", "--no-renames", o.from, "HEAD", ...only])).out.split("\n")) {
    const m = /^(\d+|-)\t(\d+|-)\t(.*)$/.exec(l);
    if (m) nums.set(m[3], [Number(m[1]) || 0, Number(m[2]) || 0]);
  }
  const status = new Map<string, "A" | "M" | "D" | "R">();
  for (const l of (await git(o.worktree, ["diff", "--name-status", "--no-renames", o.from, "HEAD", ...only])).out.split("\n")) {
    const m = /^([AMDRTC])\d*\t(.*)$/.exec(l);
    if (m) status.set(m[2], m[1] === "A" || m[1] === "D" || m[1] === "R" ? m[1] : "M");
  }
  // A file whose part of the change differs but whose content is the same at both ends (the base caught up) changed nothing here.
  return kept.filter((n) => status.has(n)).map((path) => ({ path, added: nums.get(path)?.[0] ?? 0, deleted: nums.get(path)?.[1] ?? 0, status: status.get(path)!, inChange: before.has(path) }));
}

/**
 * The base merged into the task's branch: fetched first when there is a remote. Clean: the new HEAD (`already` when it
 * was up to date). Conflicts: the merge is left for the writer to resolve, and the conflicted files come back.
 */
export async function repoBaseMerge(o: { worktree: string; base: string }): Promise<{ merged: true; sha: string; already?: true } | { conflicts: string[] }> {
  safeRef(o.base);
  const remote = line((await git(o.worktree, ["remote"])).out).split("\n").includes("origin");
  if (remote) await git(o.worktree, ["fetch", "--quiet", "origin", o.base]);
  const from = remote ? `origin/${o.base}` : o.base;
  const before = line((await git(o.worktree, ["rev-parse", "HEAD"])).out);
  const id = await identity(o.worktree);
  const r = await git(o.worktree, [...id, "merge", "--no-edit", "--quiet", "--no-verify", from], [0, 1]);
  if (r.code !== 0) {
    const conflicts = line((await git(o.worktree, ["diff", "--name-only", "--diff-filter=U"])).out).split("\n").filter(Boolean);
    if (!conflicts.length) throw new Error(`git merge: ${(r.err || r.out).trim()}`);
    return { conflicts };
  }
  const sha = line((await git(o.worktree, ["rev-parse", "HEAD"])).out);
  return sha === before ? { merged: true, sha, already: true } : { merged: true, sha };
}

/** Whether the branch merges into the base cleanly (`git merge-tree --write-tree`); undefined when git cannot tell. */
export async function repoMergeable(o: { repo: string; base: string; branch: string }): Promise<boolean | undefined> {
  const r = await git(o.repo, ["merge-tree", "--write-tree", "--quiet", safeRef(o.base), safeRef(o.branch)], [0, 1, 128, 129]);
  return r.code === 0 ? true : r.code === 1 ? false : undefined;
}
