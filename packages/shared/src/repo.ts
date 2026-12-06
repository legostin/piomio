// The git a project needs, on the computer its repository is on (the hub's own process or a node's repo.* RPCs):
// its base branch, a worktree and branch per task, commits on that branch, what changed. Git runs through execFile,
// never a shell, and never with the repository's hooks: a hook is the repository's code, and the hub runs it nowhere
// outside the sandbox.

import { execFile } from "node:child_process";
import { existsSync, mkdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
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

/** A new branch from `base`, checked out at `path`. The main checkout (its files, index, HEAD) is not touched. */
export async function worktreeAdd(o: { repo: string; path: string; branch: string; base: string }): Promise<void> {
  safeRef(o.branch);
  safeRef(o.base);
  mkdirSync(dirname(o.path), { recursive: true });
  await git(o.repo, ["worktree", "add", "--quiet", "-b", o.branch, o.path, o.base]);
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

/** Commits what changed in the worktree (or only `files`) on its branch. */
export async function repoCommit(o: { worktree: string; message: string; files?: string[] }): Promise<{ commit: string } | { nothing: true }> {
  await git(o.worktree, o.files?.length ? ["add", "--", ...o.files] : ["add", "-A"]);
  const staged = await git(o.worktree, ["diff", "--cached", "--quiet"], { ok: [1] });
  if (staged.code === 0) return { nothing: true };
  await git(o.worktree, [...(await identity(o.worktree)), "commit", "--quiet", "--no-verify", "-m", o.message]);
  return { commit: line((await git(o.worktree, ["rev-parse", "HEAD"])).out) };
}

/** What is not committed in the worktree, and how many commits its branch has over `base`. */
export async function repoStatus(worktree: string, base?: string): Promise<{ files: Array<{ path: string; status: string }>; ahead: number }> {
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
  const ahead = base ? Number(line((await git(worktree, ["rev-list", "--count", `${base}..HEAD`])).out)) || 0 : 0;
  return { files, ahead };
}
