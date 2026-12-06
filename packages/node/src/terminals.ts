// Terminals on this computer for the hub (pty.* requests): the PTYs live in piomio-pty, so they outlive this daemon;
// the hub sees a terminal's output only while it has attached to it. Shell terminals need commands on (the same
// switch as exec.run); every terminal starts inside the allowed folders or this computer's project worktrees.

import { existsSync, mkdirSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { privateDirs } from "@piomio/shared/private-dirs";
import { branchesState, initRepo, repoCommit, repoDetect, repoRoot, repoStatus, worktreeAdd, worktreeRemove } from "@piomio/shared/repo";
import { folderPreview, listFolders } from "@piomio/shared/folders";
import type { RpcPeer } from "@piomio/shared";
import type { PtyLike } from "@piomio/shared/pty";
import type { SandboxRunResult, SandboxRunSpec } from "@piomio/shared/sandbox-run";
import { resolveAllowedPath, type GuardOptions } from "./guard.ts";
import type { Policy } from "./policy.ts";
import type { Logger } from "./info.ts";

export type { PtyLike };

type Peer = Pick<RpcPeer, "handle" | "notify" | "closed">;

const b64 = (d: Uint8Array) => Buffer.from(d).toString("base64");

/** A branch or base name git cannot read as an option; a task's own branch is always piomio/…. */
function ref(v: unknown, own = false): string {
  if (typeof v !== "string" || !/^[A-Za-z0-9._/-]{1,200}$/.test(v) || v.startsWith("-") || v.includes("..")) throw new Error("repo: bad branch name");
  if (own && !v.startsWith("piomio/")) throw new Error("repo: a task's branch is piomio/…");
  return v;
}

export interface TerminalsOptions {
  policy: () => Policy;
  guard: GuardOptions;
  pty: () => Promise<PtyLike>;
  log: Logger;
  sandboxRun?: (spec: SandboxRunSpec) => Promise<SandboxRunResult>;
  /** A project task's Claude Code (brains.ts interactiveLaunch): the command line its terminal starts. */
  agentLaunch?: (launch: Record<string, unknown>, hubUrl?: string) => { argv: string[]; env: Record<string, string>; cwd: string };
  /** The computer's user home: the person's folder picker lists folders under it (tests pass their own). */
  home?: string;
}

export class NodeTerminals {
  private readonly o: TerminalsOptions;
  /** Which hub connections watch which terminal. */
  private watchers = new Map<string, Set<Peer>>();
  private peers = new Set<Peer>();
  private wired: PtyLike | undefined;

  constructor(o: TerminalsOptions) {
    this.o = o;
  }

  /** The helper's connection, wired to fan its events out to the hub connections. */
  private async pty(): Promise<PtyLike> {
    const p = await this.o.pty();
    if (p !== this.wired) {
      this.wired = p;
      p.onData((sid, data, at) => {
        for (const peer of this.watchers.get(sid) ?? []) if (!peer.closed) peer.notify("pty.data", { sid, at, data: b64(data) });
      });
      p.onExit((sid, code) => {
        for (const peer of this.peers) if (!peer.closed) peer.notify("pty.exit", { sid, code });
      });
    }
    return p;
  }

  /** The folder a terminal may start in: an allowed folder, or a project worktree under the workspaces root. */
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

  register(peer: Peer, hubUrl?: string): void {
    this.peers.add(peer);
    const sidOf = (p: any): string => {
      if (typeof p?.sid !== "string" || !/^[\w.-]{1,80}$/.test(p.sid)) throw new Error("pty: bad sid");
      return p.sid;
    };
    // A shell: whatever the hub asks to run, so only with commands on. An agent opens with pty.openAgent.
    peer.handle("pty.open", async (p: any) => {
      const sid = sidOf(p);
      if (p?.kind === "agent") throw new Error("pty.open: an agent's terminal opens with pty.openAgent");
      if (!this.o.policy().exec.enabled) throw new Error("Commands are off on this computer: a shell needs them on.");
      if (!Array.isArray(p.argv) || !p.argv.length || !p.argv.every((a: unknown) => typeof a === "string")) throw new Error("pty.open: bad argv");
      const env: Record<string, string> = {};
      for (const [k, v] of Object.entries(p.env ?? {})) if (typeof v === "string") env[k] = v;
      const cwd = this.cwd(p.cwd);
      const r = await (await this.pty()).open({ sid, argv: p.argv, cwd, env, cols: Number(p.cols) || 80, rows: Number(p.rows) || 24 });
      this.o.log(`pty.open shell ${sid} (in ${cwd})`);
      return r;
    });
    // A project task's Claude Code: this computer builds its command line (its own claude, sandbox and hooks), in a
    // worktree under <workspacesRoot>/projects. The same brain it runs headless, so no commands switch.
    peer.handle("pty.openAgent", async (p: any) => {
      const sid = sidOf(p);
      if (!this.o.agentLaunch) throw new Error("pty.openAgent: no agent terminals on this computer");
      const launch = p?.launch && typeof p.launch === "object" ? (p.launch as Record<string, unknown>) : {};
      const l = this.o.agentLaunch(launch, hubUrl);
      const cwd = this.worktree(l.cwd);
      const r = await (await this.pty()).open({ sid, argv: l.argv, cwd, env: l.env, cols: Number(p.cols) || 80, rows: Number(p.rows) || 24 });
      this.o.log(`pty.open agent ${sid} (in ${cwd})`);
      return r;
    });
    peer.handle("pty.write", async (p: any) => {
      await (await this.pty()).write(sidOf(p), new Uint8Array(Buffer.from(String(p?.data ?? ""), "base64")));
      return {};
    });
    peer.handle("pty.resize", async (p: any) => {
      await (await this.pty()).resize(sidOf(p), Number(p?.cols) || 80, Number(p?.rows) || 24);
      return {};
    });
    peer.handle("pty.kill", async (p: any) => {
      await (await this.pty()).kill(sidOf(p), p?.signal === "INT" || p?.signal === "KILL" ? p.signal : "TERM");
      return {};
    });
    peer.handle("pty.list", async () => (await this.pty()).list());
    peer.handle("pty.attach", async (p: any) => {
      const sid = sidOf(p);
      const pty = await this.pty();
      // Watching before the answer: the hub drops what the scrollback already holds by the events' offsets.
      let set = this.watchers.get(sid);
      if (!set) this.watchers.set(sid, (set = new Set()));
      set.add(peer);
      try {
        const r = await pty.attach(sid);
        return { scrollback: b64(r.scrollback), end: r.end };
      } catch (e) {
        await this.unwatch(sid, peer);
        throw e;
      }
    });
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
    peer.handle("pty.detach", async (p: any) => {
      await this.unwatch(sidOf(p), peer);
      return {};
    });
  }

  private async unwatch(sid: string, peer: Peer): Promise<void> {
    const set = this.watchers.get(sid);
    if (!set) return;
    set.delete(peer);
    if (set.size) return;
    this.watchers.delete(sid);
    try {
      await (await this.pty()).detach(sid);
    } catch {
      // the helper went away; nothing to detach from
    }
  }

  /** A hub connection closed: it watches nothing any more; the terminals keep running. */
  drop(peer: Peer): void {
    this.peers.delete(peer);
    for (const sid of [...this.watchers.keys()]) void this.unwatch(sid, peer);
  }
}
