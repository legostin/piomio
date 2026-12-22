// Projects on this computer for the hub (repo.* and sandbox.run requests): git for a project's repository and its
// tasks' worktrees, the person's folder picker, and a project's setup commands in their sandbox. Repositories live in
// the allowed folders or the ones the person allowed for projects. A replica can also resume its hub's saved worktrees.

import { mkdirSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { privateDirs } from "@piomio/shared/private-dirs";
import { awayRemove, awayWorktree, branchesState, fetchableUrl, initRepo, remoteUrl, repoCommit, repoDetect, repoRoot, repoScan, repoStatus, worktreeAdd, worktreeCatchUp, worktreeRemove } from "@piomio/shared/repo";
import { folderPreview, listFolders } from "@piomio/shared/folders";
import { deleteRemoteBranch, LOG_TAIL, repoBaseMerge, repoDelta, repoDiff, repoFacts, repoHead, repoInfo, repoLog, repoMerge, repoMergeable, repoPush, repoReadFile, tail } from "@piomio/shared/repo-flow";
import { forgeFor } from "@piomio/shared/forges";
import type { ForgeKind } from "@piomio/shared";

/** The forge the hub names for a project (default GitHub); one that is not supported yet is refused. */
const forge = (v: unknown) => forgeFor(v === "gitlab" || v === "bitbucket" || v === "github" ? (v as ForgeKind) : undefined);
import type { RpcPeer } from "@piomio/shared";
import type { SandboxRunResult, SandboxRunSpec } from "@piomio/shared/sandbox-run";
import { PathDenied, resolveAllowedPath, type GuardOptions } from "./guard.ts";
import type { Policy } from "./policy.ts";
import type { Logger } from "./info.ts";

type Peer = Pick<RpcPeer, "handle">;

interface ReplicaWorktree {
  worktree: string;
  cache: string;
  repo: string;
}

/** A branch or base name git cannot read as an option; a task's own branch is always piomio/…. */
function ref(v: unknown, own = false): string {
  if (typeof v !== "string" || !/^[A-Za-z0-9._/-]{1,200}$/.test(v) || v.startsWith("-") || v.includes("..")) throw new Error("repo: bad branch name");
  if (own && !v.startsWith("piomio/")) throw new Error("repo: a task's branch is piomio/…");
  return v;
}

export interface RepoOptions {
  policy: () => Policy;
  guard: GuardOptions;
  log: Logger;
  sandboxRun?: (spec: SandboxRunSpec) => Promise<SandboxRunResult>;
  /** The local replica's saved task, with the exact paths expected after resolving symlinks. */
  replicaWorktree?: (path: string) => ReplicaWorktree | undefined;
  /** The computer's user home: the person's folder picker lists folders under it (tests pass their own). */
  home?: string;
}

export class NodeRepo {
  private readonly o: RepoOptions;

  constructor(o: RepoOptions) {
    this.o = o;
  }

  /** The folder a command may run in: an allowed folder, or a project worktree under the workspaces root. */
  private cwd(cwd: unknown): string {
    const pol = this.o.policy();
    return resolveAllowedPath(cwd, [...pol.allowedDirs, join(pol.workspacesRoot, "projects")], this.o.guard);
  }

  /** A project's repository: inside the allowed folders, or one the person allowed for projects (projectRepos). */
  private repoPath(path: unknown): string {
    const pol = this.o.policy();
    return resolveAllowedPath(path, [...pol.allowedDirs, ...(pol.projectRepos ?? [])], this.o.guard);
  }

  /** A folder the person's picker may list (names only): anywhere under this computer's home. */
  private pickerPath(path: unknown): string {
    const home = this.o.home ?? homedir();
    return resolveAllowedPath(path === undefined || path === null || path === "" ? home : path, [home], this.o.guard);
  }

  /** Worktrees and mirrors made by this node stay under <workspacesRoot>/projects. */
  private nodeWorktree(path: unknown): string {
    const root = join(this.o.policy().workspacesRoot, "projects");
    mkdirSync(root, { recursive: true });
    return resolveAllowedPath(path, [root], this.o.guard);
  }

  /** A symlink must not substitute a different task, project or cache, even under the same parent. */
  private replicaPath(path: unknown, task: ReplicaWorktree, write = false): string {
    const real = resolveAllowedPath(path, [dirname(task.cache)], this.o.guard);
    if (real !== task.worktree && !(write && real === task.cache)) throw new PathDenied(`Not a folder of this task: ${String(path)}`);
    return real;
  }

  private checkedWorktree(path: unknown): { worktree: string; replica?: ReplicaWorktree } {
    const replica = typeof path === "string" ? this.o.replicaWorktree?.(path) : undefined;
    return replica ? { worktree: this.replicaPath(path, replica), replica } : { worktree: this.nodeWorktree(path) };
  }

  private worktree(path: unknown): string {
    return this.checkedWorktree(path).worktree;
  }

  /** A project's command in its sandbox: writes only in its worktree, this computer's credentials closed, no network. */
  private async sandbox(p: any, workflow = false): Promise<SandboxRunResult> {
    if (typeof p?.command !== "string" || !p.command.trim() || p.command.length > 20_000) throw new Error("sandbox.run: bad command");
    const task = workflow ? this.checkedWorktree(p.cwd) : undefined;
    const cwd = task?.worktree ?? this.cwd(p.cwd);
    const allowWrite = (Array.isArray(p.allowWrite) ? p.allowWrite : [cwd]).map((d: unknown) =>
      task?.replica ? this.replicaPath(d, task.replica, true) : this.cwd(d),
    );
    // This computer's credentials stay closed and the command gets no network, whatever the hub sends.
    const denyRead = [...new Set([...(Array.isArray(p.denyRead) ? p.denyRead : []).filter((d: unknown): d is string => typeof d === "string"), ...privateDirs(), join(homedir(), ".piomio-node")])];
    const env: Record<string, string> = {};
    for (const [k, v] of Object.entries(p.env ?? {})) if (typeof v === "string") env[k] = v;
    const run = this.o.sandboxRun ?? (await import("@piomio/shared/sandbox-run")).sandboxRun;
    const timeoutMs = Math.min(Math.max(Number(p.timeoutMs) || 600_000, 1_000), 3_600_000);
    this.o.log(`sandbox.run (in ${cwd}) ${p.command.slice(0, 120)}`);
    return run({ command: p.command, cwd, allowWrite, denyRead, timeoutMs, env });
  }

  register(peer: Peer): void {
    // A project's command (its setup) after the person's yes on the hub: sandboxed, writes only in its worktree.
    peer.handle("sandbox.run", async (p: any) => this.sandbox(p));
    // New worktrees go only under <workspacesRoot>/projects, even on a replica.
    peer.handle("repo.detect", async (p: any) => repoDetect(this.repoPath(p?.path)));
    peer.handle("repo.scan", async (p: any) => repoScan(this.repoPath(p?.path)));
    peer.handle("repo.worktreeAdd", async (p: any) => {
      await worktreeAdd({ repo: this.repoPath(p?.repo), path: this.nodeWorktree(p?.path), branch: ref(p?.branch, true), base: ref(p?.base) });
      return {};
    });
    peer.handle("repo.worktreeRemove", async (p: any) =>
      worktreeRemove({ repo: this.repoPath(p?.repo), path: this.nodeWorktree(p?.path), branch: ref(p?.branch, true), deleteBranch: p?.deleteBranch === true, force: p?.force === true }),
    );
    // The person's folder picker (names only, under the home) and what adding a plain folder would commit.
    peer.handle("repo.folders", async (p: any) => listFolders(this.pickerPath(p?.path)));
    peer.handle("repo.preview", async (p: any) => {
      const path = this.pickerPath(p?.path);
      // A folder inside a repository is that repository (its root has to be one the picker reaches too).
      const root = await repoRoot(path);
      if (root) return { files: 0, bytes: 0, capped: false, path: this.pickerPath(root), repo: true };
      return { ...(await folderPreview(path)), path, repo: false };
    });
    // A plain folder made a repository, after the person's yes on the hub: only where projects may work.
    peer.handle("repo.init", async (p: any) => initRepo(this.repoPath(p?.path)));
    peer.handle("repo.branches", async (p: any) =>
      branchesState(this.repoPath(p?.repo), ref(p?.base), (Array.isArray(p?.branches) ? p.branches : []).map((b: unknown) => ref(b, true))),
    );
    peer.handle("repo.commit", async (p: any) => {
      if (typeof p?.message !== "string" || !p.message.trim() || p.message.length > 5000) throw new Error("repo.commit: bad message");
      const files = Array.isArray(p.files) ? p.files.filter((f: unknown): f is string => typeof f === "string" && !!f) : undefined;
      const exclude = Array.isArray(p.exclude) ? p.exclude.filter((f: unknown): f is string => typeof f === "string" && !!f && !f.startsWith("-")) : undefined;
      return repoCommit({ worktree: this.worktree(p.worktree), message: p.message, ...(files?.length ? { files } : {}), ...(exclude?.length ? { exclude } : {}) });
    });
    peer.handle("repo.status", async (p: any) => repoStatus(this.worktree(p?.worktree), p?.base === undefined ? undefined : ref(p.base), p?.upstream === true ? { upstream: true } : undefined));
    // A workflow's steps (the hub's projects/workflow.ts): its commands in the sandbox, one after another, stopping at
    // the first that fails; then git and GitHub for the task's branch, `gh` with this computer's own sign-in.
    peer.handle("repo.run", async (p: any) => {
      const commands = Array.isArray(p?.commands) ? p.commands : [];
      if (!commands.length || commands.length > 20 || commands.some((c: unknown) => typeof c !== "string" || !c.trim() || c.length > 2000)) throw new Error("repo.run: bad commands");
      const out: Array<{ command: string; code: number; output: string; timedOut: boolean; violations: string[] }> = [];
      for (const command of commands as string[]) {
        const r = await this.sandbox({ command, cwd: p.worktree, allowWrite: p.allowWrite, env: p.env, timeoutMs: p.timeoutMs }, true);
        out.push({ command, code: r.code, output: tail(r.output, LOG_TAIL), timedOut: r.timedOut, violations: r.violations.slice(0, 10) });
        if (r.code !== 0) break;
      }
      return { results: out };
    });
    const text = (v: unknown, max: number, what: string): string => {
      if (typeof v !== "string" || v.length > max) throw new Error(`repo: bad ${what}`);
      return v;
    };
    const prNumber = (v: unknown): number => {
      const n = Number(v);
      if (!Number.isInteger(n) || n < 1) throw new Error("repo: bad pull request number");
      return n;
    };
    peer.handle("repo.push", async (p: any) => repoPush({ worktree: this.worktree(p?.worktree), branch: ref(p?.branch, true) }));
    peer.handle("repo.prView", async (p: any) => {
      const pr = typeof p?.pr === "number" ? prNumber(p.pr) : ref(p?.pr, true);
      return { pr: (await forge(p?.forge).prView({ worktree: this.worktree(p?.worktree), pr })) ?? null };
    });
    peer.handle("repo.prCreate", async (p: any) =>
      forge(p?.forge).prCreate({ worktree: this.worktree(p?.worktree), base: ref(p?.base), branch: ref(p?.branch, true), title: text(p?.title, 300, "title"), body: text(p?.body ?? "", 60_000, "body") }),
    );
    peer.handle("repo.prEdit", async (p: any) => {
      await forge(p?.forge).prEdit({ worktree: this.worktree(p?.worktree), pr: prNumber(p?.pr), body: text(p?.body ?? "", 60_000, "body") });
      return { edited: true };
    });
    peer.handle("repo.prChecks", async (p: any) => forge(p?.forge).prChecks({ worktree: this.worktree(p?.worktree), pr: prNumber(p?.pr) }));
    peer.handle("repo.ciLog", async (p: any) => ({
      log: await forge(p?.forge).ciLog({ worktree: this.worktree(p?.worktree), runs: (Array.isArray(p?.runs) ? p.runs : []).filter((r: unknown): r is string => typeof r === "string") }),
    }));
    peer.handle("repo.merge", async (p: any) => {
      const method = p?.method === "merge" || p?.method === "rebase" ? p.method : "squash";
      const pr = p?.pr !== undefined && p?.pr !== null;
      const { worktree, replica } = this.checkedWorktree(p?.worktree);
      if (replica && p.repo !== replica.repo) throw new PathDenied("Not the repository of this task");
      return repoMerge({
        // A forge merge uses only the worktree. Never open the replica's main checkout for it.
        repo: pr ? (replica ? worktree : this.cwd(p?.repo)) : this.repoPath(p?.repo),
        worktree,
        branch: ref(p?.branch, true),
        base: ref(p?.base),
        method,
        forge: forge(p?.forge).kind,
        ...(p?.pr !== undefined && p?.pr !== null ? { pr: prNumber(p.pr) } : {}),
        ...(typeof p?.head === "string" ? { head: p.head } : {}),
        ...(typeof p?.message === "string" ? { message: text(p.message, 5000, "message") } : {}),
      });
    });
    peer.handle("repo.deleteRemote", async (p: any) => {
      await deleteRemoteBranch({ worktree: this.worktree(p?.worktree), branch: ref(p?.branch, true) });
      return {};
    });
    peer.handle("repo.diff", async (p: any) =>
      repoDiff({ worktree: this.worktree(p?.worktree), base: ref(p?.base), ...(typeof p?.path === "string" ? { path: p.path } : {}), ...(typeof p?.since === "string" ? { since: p.since } : {}), ...(typeof p?.max === "number" ? { max: Math.min(p.max, 2_000_000) } : {}) }),
    );
    // A review page's facts: the branch's commits, and a file of the worktree (never outside it).
    peer.handle("repo.log", async (p: any) => ({ commits: await repoLog({ worktree: this.worktree(p?.worktree), base: ref(p?.base) }) }));
    peer.handle("repo.read", async (p: any) => repoReadFile({ worktree: this.worktree(p?.worktree), path: String(p?.path ?? ""), max: Math.min(Number(p?.max) || 200_000, 2_000_000) }));
    peer.handle("repo.head", async (p: any) => ({ head: await repoHead(this.worktree(p?.worktree)) }));
    // Facts on commits for the hub's flows: the change's patch-id, what changed since a result, the base merged in.
    peer.handle("repo.facts", async (p: any) => repoFacts({ worktree: this.worktree(p?.worktree), base: ref(p?.base), ...(p?.upstream === true ? { upstream: true } : {}) }));
    peer.handle("repo.delta", async (p: any) => {
      if (typeof p?.from !== "string" || !/^[0-9a-f]{7,64}$/.test(p.from)) throw new Error("repo.delta: bad commit");
      return { files: await repoDelta({ worktree: this.worktree(p?.worktree), base: ref(p?.base), from: p.from, ...(p?.upstream === true ? { upstream: true } : {}) }) };
    });
    peer.handle("repo.baseMerge", async (p: any) => repoBaseMerge({ worktree: this.worktree(p?.worktree), base: ref(p?.base) }));
    peer.handle("repo.mergeable", async (p: any) => ({ mergeable: (await repoMergeable({ repo: this.repoPath(p?.repo), base: ref(p?.base), branch: ref(p?.branch, true) })) ?? null }));
    peer.handle("repo.ciRerun", async (p: any) => {
      const f = forge(p?.forge);
      if (!f.ciRerun) return { rerun: false };
      await f.ciRerun({ worktree: this.worktree(p?.worktree), runs: (Array.isArray(p?.runs) ? p.runs : []).filter((r: unknown): r is string => typeof r === "string") });
      return { rerun: true };
    });
    // A workflow node of another computer's project runs here: the hub's own clone of the project under the projects
    // folder (cloned from the remote's address with this computer's own git sign-in, fetched after) and the task's
    // worktree of it; the project's own worktree catches up with what such a node pushed.
    peer.handle("repo.remoteUrl", async (p: any) => ({ url: await remoteUrl(this.repoPath(p?.repo)) }));
    peer.handle("repo.away", async (p: any) => {
      const url = typeof p?.url === "string" ? p.url.trim() : "";
      if (!fetchableUrl(url)) throw new Error("repo.away: not a remote address git may fetch from");
      // A path on this computer is a repository projects may use, nothing else git would read.
      const local = url.startsWith("/") || /^file:\/\//i.test(url);
      return awayWorktree({ mirror: this.nodeWorktree(p?.mirror), url: local ? this.repoPath(url.replace(/^file:\/\//i, "")) : url, worktree: this.nodeWorktree(p?.worktree), branch: ref(p?.branch, true) });
    });
    peer.handle("repo.catchUp", async (p: any) => worktreeCatchUp({ worktree: this.worktree(p?.worktree), branch: ref(p?.branch, true) }));
    peer.handle("repo.awayRemove", async (p: any) => {
      await awayRemove({ mirror: this.nodeWorktree(p?.mirror), worktree: this.nodeWorktree(p?.worktree), branch: ref(p?.branch, true) });
      return {};
    });
    peer.handle("repo.info", async (p: any) => repoInfo({ repo: this.repoPath(p?.repo), ...(p?.base !== undefined ? { base: ref(p.base) } : {}) }));
  }
}
