// The git a project needs, on the computer its repository is on (the hub's own process or a node's repo.* RPCs):
// its base branch, a worktree and branch per task, commits on that branch, what changed. Git runs through execFile,
// never a shell, and never with the repository's hooks: a hook is the repository's code, and the hub runs it nowhere
// outside the sandbox.

import { execFile } from "node:child_process";
import { existsSync, lstatSync, mkdirSync, readdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { DEFAULT_GITIGNORE } from "./folders.ts";

const NO_HOOKS = process.platform === "win32" ? "NUL" : "/dev/null";

function git(cwd: string, args: string[], o: { ok?: number[] } = {}): Promise<{ code: number; out: string; err: string }> {
  return new Promise((resolve, reject) => {
    execFile(
      "git",
      ["-c", `core.hooksPath=${NO_HOOKS}`, ...args],
      { cwd, encoding: "utf8", maxBuffer: 16 * 1024 * 1024, env: { ...process.env, GIT_TERMINAL_PROMPT: "0", GIT_OPTIONAL_LOCKS: "0", LC_ALL: "C" } },
      (error, stdout, stderr) => {
        const code = error ? (typeof (error as { code?: unknown }).code === "number" ? ((error as { code: number }).code) : -1) : 0;
        if (code === 0 || o.ok?.includes(code)) resolve({ code, out: stdout, err: stderr });
        else reject(new Error(`git ${args[0]}: ${(stderr || error?.message || "").trim()}`));
      },
    );
  });
}

const line = (s: string) => s.trim();

/** A branch name git cannot take for an option. */
function safeRef(name: string): void {
  if (!/^[A-Za-z0-9._/-]{1,200}$/.test(name) || name.startsWith("-") || name.includes("..")) throw new Error(`bad branch name: ${name}`);
}

/** `empty`: a repository with no commit yet (git init only): it gets its first commit before it can be a project. */
/** The root of the repository `path` is in (it or a folder above it), or undefined outside one. */
export async function repoRoot(path: string): Promise<string | undefined> {
  const top = await git(path, ["rev-parse", "--show-toplevel"], { ok: [128] });
  return top.code === 0 && line(top.out) ? realpathSync(line(top.out)) : undefined;
}

export async function repoDetect(path: string): Promise<{ root: string; baseBranch: string; remote: boolean; dirty: boolean; empty: boolean }> {
  if (!existsSync(path)) throw new Error(`${path} does not exist`);
  const top = await git(path, ["rev-parse", "--show-toplevel"], { ok: [128] });
  if (top.code !== 0 || !line(top.out)) throw new Error(`${path} is not a git repository`);
  const root = realpathSync(line(top.out));
  const remote = !!line((await git(root, ["remote"])).out);
  let baseBranch = "";
  if (remote) {
    const head = await git(root, ["symbolic-ref", "--quiet", "--short", "refs/remotes/origin/HEAD"], { ok: [1, 128] });
    baseBranch = line(head.out).replace(/^origin\//, "");
  }
  if (!baseBranch) baseBranch = line((await git(root, ["symbolic-ref", "--quiet", "--short", "HEAD"], { ok: [1, 128] })).out);
  if (!baseBranch) throw new Error(`${root} has no branch checked out: check one out first`);
  const dirty = !!line((await git(root, ["status", "--porcelain"])).out);
  const empty = (await git(root, ["rev-parse", "--verify", "--quiet", "HEAD"], { ok: [1, 128] })).code !== 0;
  return { root, baseBranch, remote, dirty, empty };
}

/** Folders a project scan never looks into: dependencies and build output (hidden folders are skipped too). */
const SCAN_SKIP = new Set(["node_modules", "vendor", "target", "dist", "build"]);
export const SCAN_DEPTH = 3;
export const SCAN_MAX = 50;

/**
 * The git repositories in a folder (a project of many): the folder itself as "." when it is one, and repositories
 * below it down to `depth` folders (nested ones inside a repository too: gitignored clones). A folder whose `.git` is
 * a file (a submodule, another worktree) belongs to the repository around it. `loose`: the folder's top-level entries
 * inside no repository. `wide`: more than `max` were found (the list stops at `max`).
 */
export async function repoScan(path: string, o: { depth?: number; max?: number } = {}): Promise<{
  repos: Array<{ path: string; root: string; baseBranch: string; remote: boolean; empty: boolean }>;
  loose: string[];
  /** Folders with a .git that did not read as a repository this time (broken HEAD, a lock): not gone. */
  unreadable?: string[];
  wide?: true;
}> {
  if (!existsSync(path)) throw new Error(`${path} does not exist`);
  const top = realpathSync(path);
  const depth = o.depth ?? SCAN_DEPTH;
  const max = o.max ?? SCAN_MAX;
  const found: string[] = [];
  let wide = false;
  const isRepo = (dir: string): boolean => {
    try {
      return lstatSync(join(dir, ".git")).isDirectory();
    } catch {
      return false;
    }
  };
  let level: string[] = [""];
  for (let d = 0; d <= depth && level.length && !wide; d++) {
    const next: string[] = [];
    for (const rel of level) {
      const dir = rel ? join(top, rel) : top;
      if (isRepo(dir)) {
        if (found.length === max) {
          wide = true;
          break;
        }
        found.push(rel || ".");
      } else if (rel && existsSync(join(dir, ".git"))) continue; // a submodule or another worktree
      if (d === depth) continue;
      let entries;
      try {
        entries = readdirSync(dir, { withFileTypes: true });
      } catch {
        continue;
      }
      for (const e of entries) if (e.isDirectory() && !e.name.startsWith(".") && !SCAN_SKIP.has(e.name)) next.push(rel ? `${rel}/${e.name}` : e.name);
    }
    level = next;
  }
  found.sort((a, b) => (a === "." ? -1 : b === "." ? 1 : a < b ? -1 : a > b ? 1 : 0));
  const repos = [];
  const unreadable: string[] = [];
  for (const rel of found) {
    // A broken .git (no branch, not a repository after all) is no repository of the project.
    const d = await repoDetect(rel === "." ? top : join(top, rel)).catch(() => undefined);
    if (d) repos.push({ path: rel, root: d.root, baseBranch: d.baseBranch, remote: d.remote, empty: d.empty });
    else unreadable.push(rel);
  }
  const loose = found.includes(".")
    ? []
    : readdirSync(top)
        .filter((n) => !n.startsWith(".") && !found.some((r) => r === n || r.startsWith(`${n}/`)))
        .sort();
  return { repos, loose, ...(unreadable.length ? { unreadable } : {}), ...(wide ? { wide: true as const } : {}) };
}

/** A new branch from `base`, checked out at `path`. The main checkout (its files, index, HEAD) is not touched. */
export async function worktreeAdd(o: { repo: string; path: string; branch: string; base: string }): Promise<void> {
  safeRef(o.branch);
  safeRef(o.base);
  // Made already by a try the hub's stop cut off (the task never kept it): this task's own worktree and branch, taken.
  if (existsSync(join(o.path, ".git"))) return;
  mkdirSync(dirname(o.path), { recursive: true });
  const has = (await git(o.repo, ["rev-parse", "--verify", "--quiet", `refs/heads/${o.branch}`], { ok: [1] })).code === 0;
  await git(o.repo, has ? ["worktree", "add", "--quiet", o.path, o.branch] : ["worktree", "add", "--quiet", "-b", o.branch, o.path, o.base]);
}

/**
 * The worktree's folder goes (with what was never committed there: dependencies, build output). Its branch goes only
 * when asked and only when merged: unmerged work is never deleted here.
 */
export async function worktreeRemove(o: { repo: string; path: string; branch: string; deleteBranch: boolean; force?: boolean }): Promise<{ branchDeleted: boolean }> {
  await git(o.repo, ["worktree", "remove", "--force", "--force", o.path]).catch(() => undefined);
  rmSync(o.path, { recursive: true, force: true });
  await git(o.repo, ["worktree", "prune"]).catch(() => undefined);
  if (!o.deleteBranch) return { branchDeleted: false };
  safeRef(o.branch);
  // force: the person chose to delete the project's files, unmerged work included.
  const r = await git(o.repo, ["branch", o.force ? "-D" : "-d", o.branch], { ok: [1] });
  return { branchDeleted: r.code === 0 };
}

/** The computer's own git identity; a fallback (for this one command) only where it has none. */
async function identity(cwd: string): Promise<string[]> {
  const email = line((await git(cwd, ["config", "user.email"], { ok: [1] })).out);
  return email ? [] : ["-c", "user.name=Piomio", "-c", "user.email=piomio@localhost"];
}

/**
 * A plain folder made a repository, after the person's yes: `git init` (branch main) unless it has a .git already,
 * a default .gitignore only where there is none, and a first commit of what is there. Nothing is pushed.
 */
export async function initRepo(path: string): Promise<{ root: string; baseBranch: string }> {
  if (!existsSync(path)) throw new Error(`${path} does not exist`);
  const root = realpathSync(path);
  if (!existsSync(join(root, ".git"))) await git(root, ["init", "--quiet", "-b", "main"]);
  const head = await git(root, ["rev-parse", "--verify", "--quiet", "HEAD"], { ok: [1, 128] });
  if (head.code !== 0) {
    if (!existsSync(join(root, ".gitignore"))) writeFileSync(join(root, ".gitignore"), DEFAULT_GITIGNORE);
    await git(root, ["add", "-A"]);
    await git(root, [...(await identity(root)), "commit", "--quiet", "--no-verify", "--allow-empty", "-m", "Start (Piomio)"]);
  }
  const baseBranch = line((await git(root, ["symbolic-ref", "--quiet", "--short", "HEAD"])).out);
  return { root, baseBranch };
}

/** Which of a project's task branches still exist, and whether each is merged into `base`. */
export async function branchesState(repo: string, base: string, branches: string[]): Promise<Array<{ branch: string; exists: boolean; merged: boolean }>> {
  safeRef(base);
  const merged = new Set(
    line((await git(repo, ["branch", "--format=%(refname:short)", "--merged", base])).out)
      .split("\n")
      .map(line)
      .filter(Boolean),
  );
  const out = [];
  for (const branch of branches) {
    safeRef(branch);
    const exists = (await git(repo, ["rev-parse", "--verify", "--quiet", `refs/heads/${branch}`], { ok: [1, 128] })).code === 0;
    out.push({ branch, exists, merged: exists && merged.has(branch) });
  }
  return out;
}

/**
 * Commits what changed in the worktree (or only `files`) on its branch. `exclude`: folders inside it that are other
 * repositories' worktrees (a project of many with the folder itself a repository): never added, not even as a link.
 */
export async function repoCommit(o: { worktree: string; message: string; files?: string[]; exclude?: string[] }): Promise<{ commit: string } | { nothing: true }> {
  const skip = (o.exclude ?? []).map((x) => `:(exclude,top)${x}`);
  await git(o.worktree, o.files?.length ? ["add", "--", ...o.files, ...skip] : ["add", "-A", "--", ".", ...skip]);
  const staged = await git(o.worktree, ["diff", "--cached", "--quiet"], { ok: [1] });
  if (staged.code === 0) return { nothing: true };
  await git(o.worktree, [...(await identity(o.worktree)), "commit", "--quiet", "--no-verify", "-m", o.message]);
  return { commit: line((await git(o.worktree, ["rev-parse", "HEAD"])).out) };
}

/**
 * What is not committed in the worktree, and how many commits its branch has over `base`. `upstream`: over the remote's
 * `base` as fetched now (the hub's clone on another computer, whose own `base` is as old as the clone).
 */
export async function repoStatus(worktree: string, base?: string, o?: { upstream?: boolean }): Promise<{ files: Array<{ path: string; status: string }>; ahead: number }> {
  const out = (await git(worktree, ["status", "--porcelain=v1", "-z", "--untracked-files=all"])).out;
  const parts = out.split("\0");
  const files: Array<{ path: string; status: string }> = [];
  for (let i = 0; i < parts.length; i++) {
    const p = parts[i];
    if (!p) continue;
    const status = p.slice(0, 2).trim();
    files.push({ path: p.slice(3), status });
    if (p[0] === "R" || p[0] === "C") i++; // the original name follows a rename
  }
  let from = base;
  if (base && o?.upstream) {
    safeRef(base);
    await git(worktree, [...NO_EXT, "fetch", "--quiet", "origin", "--", base]);
    from = "FETCH_HEAD";
  }
  const ahead = from ? Number(line((await git(worktree, ["rev-list", "--count", `${from}..HEAD`])).out)) || 0 : 0;
  return { files, ahead };
}

// ----- a task's branch on another computer than its project's (a workflow node that names one) -----
// The code travels through the repository's remote: the hub keeps its own clone of the project on that computer and a
// worktree of it per task. Clone and fetch use that computer's own git sign-in; `ext::` transports are never allowed.

const NO_EXT = ["-c", "protocol.ext.allow=never"];

/** A remote's address git may fetch from: a network URL, scp-like user@host:path, or a path on this computer. */
export function fetchableUrl(url: string): boolean {
  const u = url.trim();
  if (!u || u.length > 2000 || u.startsWith("-") || /[\s\0]/.test(u)) return false;
  if (/^(https?|ssh|git|file):\/\//i.test(u)) return true;
  if (/^[\w.-]+@[\w.-]+:[^:]/.test(u)) return true;
  return u.startsWith("/");
}

/** The address of the repository's `origin`. */
export async function remoteUrl(repo: string): Promise<string> {
  const r = await git(repo, ["remote", "get-url", "origin"], { ok: [2, 128] });
  const url = line(r.out);
  if (r.code !== 0 || !url) throw new Error(`${repo} has no remote "origin"`);
  return url;
}

/** What a refused fast-forward's error starts with (the hub words it for the person). */
export const NOT_FAST_FORWARD = "cannot fast-forward";

async function fetchBranch(cwd: string, branch: string): Promise<string> {
  const ref = `refs/remotes/origin/${branch}`;
  await git(cwd, [...NO_EXT, "fetch", "--quiet", "origin", `+refs/heads/${branch}:${ref}`]);
  return ref;
}

/** The worktree's branch moves to `ref` only when that is a fast-forward. */
async function fastForward(worktree: string, ref: string, branch: string): Promise<string> {
  const ahead = await git(worktree, ["merge-base", "--is-ancestor", "HEAD", ref], { ok: [1] });
  if (ahead.code !== 0) throw new Error(`${NOT_FAST_FORWARD}: ${branch} here has commits that origin/${branch} does not, the two went apart`);
  await git(worktree, ["merge", "--ff-only", "--quiet", ref]);
  return line((await git(worktree, ["rev-parse", "HEAD"])).out);
}

/**
 * The task's branch on this computer: the hub's own clone of the project at `mirror` (cloned once from `url`, fetched
 * after) and a worktree of it at the branch's remote head. A worktree already there is the hub's copy: what was left
 * uncommitted in it goes, then it fast-forwards (refused when its branch went apart from the remote's).
 */
export async function awayWorktree(o: { mirror: string; url: string; worktree: string; branch: string }): Promise<{ created: boolean; head: string }> {
  safeRef(o.branch);
  if (!fetchableUrl(o.url)) throw new Error(`not a remote address git may fetch from: ${o.url}`);
  if (!existsSync(join(o.mirror, ".git"))) {
    rmSync(o.mirror, { recursive: true, force: true });
    mkdirSync(dirname(o.mirror), { recursive: true });
    await git(dirname(o.mirror), [...NO_EXT, "clone", "--quiet", "--no-checkout", "--", o.url, o.mirror]);
  } else if (line((await git(o.mirror, ["remote", "get-url", "origin"], { ok: [2, 128] })).out) !== o.url) {
    await git(o.mirror, ["remote", "set-url", "origin", "--", o.url]);
  }
  const ref = await fetchBranch(o.mirror, o.branch);
  if (!existsSync(o.worktree)) {
    await git(o.mirror, ["worktree", "prune"]);
    mkdirSync(dirname(o.worktree), { recursive: true });
    await git(o.mirror, ["worktree", "add", "--quiet", "-B", o.branch, o.worktree, ref]);
    return { created: true, head: line((await git(o.worktree, ["rev-parse", "HEAD"])).out) };
  }
  await git(o.worktree, ["reset", "--hard", "--quiet"]);
  await git(o.worktree, ["clean", "-fdq"]);
  return { created: false, head: await fastForward(o.worktree, ref, o.branch) };
}

/** The project's own worktree takes what was pushed to its branch from another computer: fetch, fast-forward only. */
export async function worktreeCatchUp(o: { worktree: string; branch: string }): Promise<{ head: string }> {
  safeRef(o.branch);
  const ref = await fetchBranch(o.worktree, o.branch);
  return { head: await fastForward(o.worktree, ref, o.branch) };
}

/** The task's worktree of the hub's clone goes, its branch there too; the clone stays for the project's next tasks. */
export async function awayRemove(o: { mirror: string; worktree: string; branch: string }): Promise<void> {
  if (!existsSync(join(o.mirror, ".git"))) {
    rmSync(o.worktree, { recursive: true, force: true });
    return;
  }
  await worktreeRemove({ repo: o.mirror, path: o.worktree, branch: o.branch, deleteBranch: true, force: true });
}
