// What the hub may ask of this machine: brain.*, exec.run, fs.*. Every request is checked against the
// local policy and logged as one line (never with file contents).

import { ownsWorkspacePaths } from "@piomio/shared/agent-workspaces";
import type { ChildProcess } from "node:child_process";
import type { MachineUsage, NodeSetup, RpcPeer } from "@piomio/shared";
import { isComputerMethod } from "@piomio/shared";
import type { AppLink } from "./app-link.ts";
import { pieceServer, type FileSync, type PieceRequest } from "@piomio/replica";
import type { PolicyStore } from "./policy.ts";
import type { BrainHost } from "./brains.ts";
import { resolveAllowedPath } from "./guard.ts";
import type { GuardOptions } from "./guard.ts";
import type { Logger } from "./info.ts";
import { execRun, killTree } from "./exec.ts";
import { fsList, fsRead, fsWrite } from "./fsops.ts";
import { t as tLocal } from "./messages.ts";
import { applyUpdate, launchApp, type NodeUpdate } from "./self-update.ts";
import type { NodeRepo } from "./repo.ts";
import { KeepAwake } from "@piomio/shared/keep-awake";

const short = (s: unknown, max = 160): string => {
  const t = typeof s === "string" ? s : JSON.stringify(s ?? "");
  return t.length > max ? t.slice(0, max - 1) + "…" : t;
};

/** One-line description of a request for the log: never file contents or prompts. */
function describe(method: string, p: any): string {
  switch (method) {
    case "exec.run":
      return `${short(p?.command)}${p?.cwd ? ` (in ${short(p.cwd, 120)})` : ""}`;
    case "fs.read":
    case "fs.list":
      return short(p?.path ?? ".", 200);
    case "fs.write":
      return `${short(p?.path, 200)} (${typeof p?.content === "string" ? Buffer.byteLength(p.content) : 0} B)`;
    case "brain.probe":
    case "brain.connections":
      return String(p?.brainId ?? "");
    case "brain.create":
      return `${p?.brainId} session=${p?.opts?.sessionId} workspace=${short(p?.opts?.workspace, 80)}`;
    case "brain.send":
    case "brain.steer":
      return `session=${p?.sessionId} (${typeof p?.turn?.text === "string" ? p.turn.text.length : 0} chars)`;
    case "brain.warm":
    case "brain.interrupt":
    case "brain.close":
      return `session=${p?.sessionId}`;
    default:
      return "";
  }
}

function outcome(method: string, r: any): string {
  if (method === "exec.run") return `exit ${r?.code}`;
  if (method === "fs.read") return `${Buffer.byteLength(String(r?.content ?? ""))} B`;
  if (method === "fs.write") return `${r?.bytes} B`;
  if (method === "fs.list") return `${r?.entries?.length ?? 0} entries`;
  if (method === "brain.probe") return r?.available ? `available${r.authenticated ? "" : ", not signed in"}` : "unavailable";
  if (method === "brain.steer") return r?.accepted ? "joined the turn" : "no turn to join";
  if (method === "brain.connections") return r?.supported ? `${r.connections?.length ?? 0} connections` : "not offered here";
  return "ok";
}

export class NodeService {
  readonly policy: PolicyStore;
  readonly brains: BrainHost;
  readonly guard: GuardOptions;
  private log: Logger;
  private children = new Set<ChildProcess>();
  /** The cup in the hub's machines block: this computer kept from sleeping (node.awake). */
  readonly awake = new KeepAwake({ log: (line) => this.log(line) });
  /** The hub connection the setup came from (the cluster's leader): spend goes back there. */
  private setupFrom: RpcPeer | undefined;
  /** The daemon learns the hub's replicas and starts sharing the workspaces. */
  onSetup?: (setup: NodeSetup, peer: RpcPeer) => void;
  /** The workspaces folder shared with the leader (files.*). */
  files?: FileSync;

  /** The leader's connection, while it is open. */
  leaderPeer(): RpcPeer | undefined {
    return this.setupFrom && !this.setupFrom.closed ? this.setupFrom : undefined;
  }

  /** The desktop app that runs this daemon, when it lets agents work in this computer's apps (a Mac). */
  readonly computer: AppLink | undefined;
  /** Projects on this computer: their repositories, worktrees and setup commands (repo.*, sandbox.run). */
  repo?: NodeRepo;

  constructor(o: { policy: PolicyStore; brains: BrainHost; log: Logger; guard?: GuardOptions; computer?: AppLink }) {
    this.computer = o.computer;
    this.policy = o.policy;
    this.brains = o.brains;
    this.log = o.log;
    this.guard = o.guard ?? {};
  }

  private wrap<P, R>(method: string, fn: (p: P) => Promise<R> | R): (p: P) => Promise<R> {
    return async (p: P) => {
      const started = Date.now();
      const what = describe(method, p);
      try {
        const r = await fn(p);
        this.log(`${method} ${what} → ${outcome(method, r)} (${Date.now() - started} ms)`);
        return r;
      } catch (e: any) {
        this.log(`${method} ${what} → denied: ${e?.message ?? e}`);
        throw e;
      }
    };
  }

  /** A call the gateway made: the hub that set this machine up counts it. */
  usage(u: MachineUsage): void {
    if (this.setupFrom && !this.setupFrom.closed) this.setupFrom.notify("node.usage", u);
  }

  /** Register all request handlers on a freshly authenticated hub connection. */
  attach(peer: RpcPeer, hubUrl?: string): void {
    const policy = () => this.policy.get();
    peer.handle("node.setup", (p: NodeSetup) => {
      if (!p || typeof p !== "object" || typeof p.brains !== "object") throw new Error("bad setup");
      this.brains.applySetup(p);
      this.setupFrom = peer;
      this.onSetup?.(p, peer);
      const brains = Object.entries(p.brains)
        .map(([id, b]) => `${id} ${b!.auth}${b!.models.length ? ` (${b!.models.map((m) => m.id).join(", ")})` : ""}`)
        .join("; ");
      this.log(tLocal("gateway.setup", { brains: brains || "—" }));
      return {};
    });
    // The hub's own version of this daemon (the machines block's "Update"): checked, swapped in, then a restart.
    peer.handle("node.update", async (p: NodeUpdate) => {
      const r = await applyUpdate(p);
      this.log(tLocal("update.applied", { version: p.version }));
      return r;
    });
    peer.handle("files.changes", (p: { cursor?: number; limit?: number }) => {
      if (!this.files) return { changes: [], cursor: Number(p?.cursor) || 0, more: false };
      return this.files.changesSince(Number(p?.cursor) || 0, Math.min(Number(p?.limit) || 500, 2_000));
    });
    const serve = pieceServer(async (_root, path, sha) => this.files?.read("workspaces", path, sha));
    peer.handle("files.read", (p: PieceRequest) => (this.files && p?.root === "workspaces" ? serve(p) : null));
    // The hub's Update for a machine inside the desktop app: the app downloads its update, stops this daemon and restarts.
    peer.handle(
      "node.appUpdate",
      this.wrap("node.appUpdate", () => {
        const app = process.env.PIOMIO_DESKTOP_APP;
        if (!app) throw new Error("this machine does not run inside the Piomio desktop app");
        launchApp(app, ["--install-update"]);
        return { installing: true };
      }),
    );
    // The cup in the hub's machines block: keep this computer awake for `seconds` (0: until turned off), or not.
    peer.handle(
      "node.awake",
      this.wrap("node.awake", (p: { on?: boolean; seconds?: number }) => {
        if (p?.on === false) return { awake: this.awake.set(false) ?? null };
        const seconds = Number(p?.seconds) || 0;
        return { awake: this.awake.set(seconds > 0 ? seconds : undefined) ?? null };
      }),
    );
    // The person turned commands on this computer on or off from the hub's chat, with their yes on a card there.
    peer.handle(
      "node.policy",
      this.wrap("node.policy", (p: any) => {
        // A repository the person allowed for the hub's projects (their tap on the hub), or took back.
        if (p?.projectRepo && typeof p.projectRepo.path === "string" && typeof p.projectRepo.on === "boolean")
          return { projectRepos: this.policy.setProjectRepo(p.projectRepo.path, p.projectRepo.on).projectRepos };
        if (typeof p?.commands !== "boolean") throw new Error("node.policy takes { commands: true | false } or { projectRepo: { path, on } }");
        return { commands: this.policy.setCommands(p.commands).exec.enabled };
      }),
    );
    // Computer use: the hub's call goes to the desktop app, which holds the system's permissions and its own guards.
    peer.handle("computer.call", async (p: any) => {
      if (!this.computer) throw new Error("This computer's Piomio app does not let agents work in its apps.");
      if (!isComputerMethod(p?.method)) throw new Error(`computer.call has no method ${String(p?.method)}`);
      const ms = typeof p.timeoutMs === "number" && p.timeoutMs > 0 ? Math.min(p.timeoutMs, 120_000) : 30_000;
      if (p.method === "act" || p.method === "screen.act" || p.method === "panel.file" || p.method === "control.begin") this.log(`computer.${p.method} ${String(p.params?.app ?? "")} ${String(p.params?.kind ?? p.params?.action ?? "")}`.trimEnd());
      return this.computer.call(p.method, p.params, ms);
    });
    this.repo?.register(peer);
    peer.handle("exec.run", this.wrap("exec.run", (p: any) => execRun(p ?? {}, policy(), this.guard, this.children)));
    peer.handle("workspace.owns", (p: { agentId: string; keys: string[]; paths: string[]; write: boolean; copies?: [string, string][] }) => {
      const pol = policy();
      if (!pol.fs.read || (p.write && !pol.fs.write) || !Array.isArray(p.keys) || !Array.isArray(p.paths) || p.keys.length > 100000 || p.paths.length > 1000 || !p.paths.every((v) => typeof v === "string") || !p.keys.every((v) => typeof v === "string")) return false;
      if (p.copies && (!Array.isArray(p.copies) || p.copies.length > 1000 || !p.copies.every((pair) => Array.isArray(pair) && pair.length === 2 && pair.every((v) => typeof v === "string" && p.paths.includes(v))))) return false;
      try { for (const path of p.paths) resolveAllowedPath(path, pol.allowedDirs, this.guard); } catch { return false; }
      return ownsWorkspacePaths([pol.workspacesRoot], p.agentId, p.keys, p.paths, p.copies);
    });
    peer.handle("fs.read", this.wrap("fs.read", (p: any) => fsRead(p ?? {}, policy(), this.guard)));
    peer.handle("fs.write", this.wrap("fs.write", (p: any) => fsWrite(p ?? {}, policy(), this.guard)));
    peer.handle("fs.list", this.wrap("fs.list", (p: any) => fsList(p ?? {}, policy(), this.guard)));
    peer.handle("brain.probe", this.wrap("brain.probe", (p: any) => this.brains.probe(p ?? {})));
    peer.handle("brain.connections", this.wrap("brain.connections", (p: any) => this.brains.connections(p ?? {})));
    peer.handle(
      "brain.create",
      this.wrap("brain.create", async (p: any) => {
        await this.brains.create(p ?? {}, peer, hubUrl);
        return {};
      }),
    );
    peer.handle(
      "brain.send",
      this.wrap("brain.send", async (p: any) => {
        await this.brains.send(p ?? {}, (event) => peer.notify("brain.event", { sessionId: p.sessionId, event }));
        return {};
      }),
    );
    peer.handle(
      "brain.steer",
      this.wrap("brain.steer", async (p: any) => ({ accepted: await this.brains.steer(p ?? {}) })),
    );
    peer.handle(
      "brain.warm",
      this.wrap("brain.warm", async (p: any) => {
        await this.brains.warm(p ?? {});
        return {};
      }),
    );
    peer.handle(
      "brain.interrupt",
      this.wrap("brain.interrupt", async (p: any) => {
        await this.brains.interrupt(p ?? {});
        return {};
      }),
    );
    peer.handle(
      "brain.close",
      this.wrap("brain.close", async (p: any) => {
        await this.brains.close(p ?? {});
        return {};
      }),
    );
  }

  /** Connection lost or shutting down: nobody will read the results, so stop everything. */
  async abortAll(): Promise<void> {
    for (const c of this.children) killTree(c);
    this.children.clear();
    await this.brains.closeAll();
  }

  /** One of several hub connections went away: only the sessions it opened stop. */
  async detach(peer: RpcPeer): Promise<void> {
    if (this.setupFrom === peer) this.setupFrom = undefined;
    await this.brains.closeAll(peer);
  }
}
