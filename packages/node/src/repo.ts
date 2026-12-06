// Projects on this computer for the hub (repo.* and sandbox.run requests): git for a project's repository and its
// tasks' worktrees, the person's folder picker, and a project's setup commands in their sandbox. Repositories live in
// the allowed folders or the ones the person allowed for projects; worktrees only under <workspacesRoot>/projects.

import { mkdirSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { privateDirs } from "@piomio/shared/private-dirs";
import { branchesState, initRepo, repoCommit, repoDetect, repoRoot, repoStatus, worktreeAdd, worktreeRemove } from "@piomio/shared/repo";
import { folderPreview, listFolders } from "@piomio/shared/folders";
import type { RpcPeer } from "@piomio/shared";
import type { SandboxRunResult, SandboxRunSpec } from "@piomio/shared/sandbox-run";
import { resolveAllowedPath, type GuardOptions } from "./guard.ts";
import type { Policy } from "./policy.ts";
import type { Logger } from "./info.ts";

type Peer = Pick<RpcPeer, "handle">;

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

  /** A task's worktree: under <workspacesRoot>/projects, nowhere else. */
  private worktree(path: unknown): string {
    const root = join(this.o.policy().workspacesRoot, "projects");
    mkdirSync(root, { recursive: true });
    return resolveAllowedPath(path, [root], this.o.guard);
  }

  register(peer: Peer): void {
    // A project's command (its setup) after the person's yes on the hub: sandboxed, writes only in its worktree.
    peer.handle("sandbox.run", async (p: any) => {
      if (typeof p?.command !== "string" || !p.command.trim() || p.command.length > 20_000) throw new Error("sandbox.run: bad command");
      const cwd = this.cwd(p.cwd);
      const allowWrite = (Array.isArray(p.allowWrite) ? p.allowWrite : [cwd]).map((d: unknown) => this.cwd(d));
      // This computer's credentials stay closed and the command gets no network, whatever the hub sends.
      const denyRead = [...new Set([...(Array.isArray(p.denyRead) ? p.denyRead : []).filter((d: unknown): d is string => typeof d === "string"), ...privateDirs(), join(homedir(), ".piomio-node")])];
      const env: Record<string, string> = {};
      for (const [k, v] of Object.entries(p.env ?? {})) if (typeof v === "string") env[k] = v;
      const run = this.o.sandboxRun ?? (await import("@piomio/shared/sandbox-run")).sandboxRun;
      const timeoutMs = Math.min(Math.max(Number(p.timeoutMs) || 600_000, 1_000), 3_600_000);
      this.o.log(`sandbox.run (in ${cwd}) ${p.command.slice(0, 120)}`);
      return run({ command: p.command, cwd, allowWrite, denyRead, timeoutMs, env });
    });
    // Git for the hub's projects: a repository in the allowed folders, its worktrees only under <workspacesRoot>/projects.
    peer.handle("repo.detect", async (p: any) => repoDetect(this.repoPath(p?.path)));
    peer.handle("repo.worktreeAdd", async (p: any) => {
      await worktreeAdd({ repo: this.repoPath(p?.repo), path: this.worktree(p?.path), branch: ref(p?.branch, true), base: ref(p?.base) });
      return {};
    });
    peer.handle("repo.worktreeRemove", async (p: any) =>
      worktreeRemove({ repo: this.repoPath(p?.repo), path: this.worktree(p?.path), branch: ref(p?.branch, true), deleteBranch: p?.deleteBranch === true, force: p?.force === true }),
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
      return repoCommit({ worktree: this.worktree(p.worktree), message: p.message, ...(files?.length ? { files } : {}) });
    });
    peer.handle("repo.status", async (p: any) => repoStatus(this.worktree(p?.worktree), p?.base === undefined ? undefined : ref(p.base)));
  }
}
