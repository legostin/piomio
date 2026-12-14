// Machine mesh, hub side: pairing codes, Ed25519 challenge auth over WebSocket, remote brains and machine_* tools.

import { hostIdentity, type HostIdentity } from "@piomio/shared/host-identity";
import type { WorkspaceFileOperation } from "@piomio/shared/agent-workspaces";
import { randomBytes } from "node:crypto";
import { ed25519 } from "@noble/curves/ed25519.js";
import type { Machine, MachineInfo, MachineUsage, ToolResult } from "@piomio/shared";
import { createRpcPeer, newId, nowIso, RpcCodes, wsTransport, type RpcPeer, type WsLike } from "@piomio/shared";
import { pieceServer, readInPieces, type PieceAnswer, type PieceRequest } from "@piomio/replica";
import { json, type Db } from "./db.ts";
import type { EventBus } from "./bus.ts";
import type { BrainRegistry } from "./brains.ts";
import type { AuditLog } from "./audit.ts";
import type { ToolRegistry } from "./tools/registry.ts";
import { hubLocale, LocalizedError } from "./i18n.ts";
import { InviteRegistry } from "./invites.ts";
import type { MachineSetups } from "./machine-setup.ts";
import type { Cluster } from "./cluster.ts";
import { compareVersions } from "./updates.ts";
import { replicaVersionNote } from "./self-update.ts";
import { posix } from "node:path";
import { commandParts, readOnlyCommand } from "./policy/commands.ts";
import { PRIVATE } from "./native-permissions.ts";
import { localComputerName } from "./pairing.ts";

/**
 * What names credentials or private stores: a command that names one is never "only reads", wherever it runs. The
 * closed paths of this computer (native-permissions.ts), and what holds the same on a Linux server.
 */
const CLOSED = [...PRIVATE, ".piomio-node", ".config/google-chrome", ".config/chromium", ".mozilla", ".bash_history", ".zsh_history", ".python_history", ".psql_history", "/etc/shadow", "/etc/sudoers"];
const CREDENTIAL = /\.env\b|\bid_(?:rsa|ed25519|ecdsa|dsa)\b|credential|secret|token|passw|keychain|private[_-]?key/i;

function namesClosed(command: string): boolean {
  const low = command.toLowerCase();
  return CREDENTIAL.test(command) || CLOSED.some((p) => low.includes(p.toLowerCase()));
}
/** An address in a command: what it reads could carry data out to that site. */
const ADDRESS = /[a-z][a-z0-9+.-]*:\/\/|\b[\w.-]+@[\w.-]+:/i;

/**
 * What another computer's unreviewed reads may run: commands that look at the computer and the repository, never at a
 * file's contents (there is no sandbox there, and a path can hide in quotes, a bare `cd` or a recursive read). Reading
 * files there goes to auto mode's reviewer, which knows the agent's access.
 */
const LOOKS = new Set(["pwd", "ls", "whoami", "id", "uname", "uptime", "nproc", "df", "du", "date", "echo", "true", "false", "which"]);
/**
 * git's subcommands that show the repository's state and history. Not `diff` (by default it runs the repository's
 * configured external diff program), nor `remote` (a remote's address may carry a token).
 */
const GIT_LOOKS = new Set(["status", "log", "rev-parse", "branch", "describe", "show-ref", "shortlog", "rev-list", "count-objects", "tag", "stash", "worktree", "version", "merge-base", "name-rev"]);
/** A flag (`-5`, `--oneline`, `--format=%h %s`). */
const FLAG = /^--?[A-Za-z0-9][A-Za-z0-9-]*(?:=[A-Za-z0-9%._:@^~{}(), -]*)?$/;
/** A revision or a range of them (origin/main, HEAD~1, @{u}, v1.2, main..HEAD): never an absolute path or a way up. */
const REVISION = /^[A-Za-z0-9._@^~{}+-][A-Za-z0-9._@^~{}/+-]*$/;
const revision = (a: string) => REVISION.test(a) && !a.split("/").includes("..");

/** A path an argument names stays in the folders that computer allows (relative: from the command's folder, never up). */
function pathAllowed(p: string, dirs: string[]): boolean {
  if (!p.startsWith("/")) return !p.split("/").includes("..");
  const n = posix.normalize(p);
  return dirs.some((d) => {
    const dn = posix.normalize(d).replace(/\/+$/, "");
    return n === dn || n.startsWith(`${dn}/`);
  });
}

/**
 * A command for another computer that needs no review: it passes this computer's shell reader (policy/commands.ts),
 * names no closed store or address, runs only LOOKS or git's GIT_LOOKS, and each of its words is a flag or a revision
 * (`ls`, `git status`, `git log origin/main..HEAD`, `df -h`). Anything else goes to auto mode's reviewer.
 */
export function readOnlyRemoteCommand(command: string): boolean {
  const env = { home: "~", tmp: "/tmp" };
  if (namesClosed(command) || ADDRESS.test(command) || !readOnlyCommand(command, env)) return false;
  const parts = commandParts(command, env);
  if (!parts?.length) return false;
  for (const [name, ...args] of parts) {
    if (name === "git") {
      const [sub, ...rest] = args;
      if (!sub || !GIT_LOOKS.has(sub) || !rest.every((a) => (a.startsWith("-") ? FLAG.test(a) : revision(a)))) return false;
      continue;
    }
    if (!LOOKS.has(name) || !args.every((a) => /^-[A-Za-z0-9]+$/.test(a) || (name === "echo" && /^[A-Za-z0-9 ._:,-]*$/.test(a)))) return false;
  }
  return true;
}

export const NODE_AUTH_PREFIX = "piomio-node-auth:";
/** Close code when a node did not answer the challenge in time; the node tries again (4401 is final for it). */
export const CLOSE_AUTH_TIMEOUT = 4408;

/** The version in a brain CLI's version text ("codex-cli 0.166.0", "2.1.341 (Claude Code)"). */
export function cliVersion(text: string | undefined): string | undefined {
  return /\d+\.\d+\.\d+(?:-[\w.]+)?/.exec(text ?? "")?.[0];
}

const fromRow = (r: any, online: boolean): Machine => ({
  id: r.id,
  name: r.name,
  publicKey: r.public_key,
  status: online ? "online" : "offline",
  info: json<MachineInfo | undefined>(r.info, undefined),
  lastSeenAt: r.last_seen_at ?? undefined,
  createdAt: r.created_at,
});

export class MachineHub {
  db: Db;
  bus: EventBus;
  brains: BrainRegistry;
  audit: AuditLog;
  invites: InviteRegistry;
  setups?: MachineSetups;
  /** Only the leading replica sets machines up and shares their workspaces (cluster.ts). */
  cluster?: Cluster;
  /** The computers an agent is bound to (AgentDef.machines), unset or empty: any (app.ts). */
  boundTo?: (agentId: string) => string[] | undefined;
  /** This hub's own computer: its id for agents ("local", or its replica id) and its name (app.ts). */
  here?: () => { id: string; name: string };
  /** This hub's version: machine_list says which computers run an older Piomio. */
  version?: string;
  private host?: HostIdentity;
  private sameHost = new Set<string>();
  /** Resolve a verified executor alias without changing any stored task or brain reference. */
  canonical(id: string): string {
    const here = this.here?.().id ?? "local";
    if (id === "local" || id === here || this.sameHost.has(id)) return here;
    // A machine that serves a hub replica's computer is that computer, named by the replica whoever leads (own-node.ts).
    return this.replicaOf(id) ?? id;
  }
  /** The hub replica whose computer this machine serves while that replica does not lead (replicas.machine_id). */
  replicaOf(machineId: string): string | undefined {
    if (!machineId.startsWith("mach_")) return undefined;
    this.replicaByMachine ??= this.db.prepare("select id from replicas where machine_id = ? and revoked = 0");
    return (this.replicaByMachine.get(machineId) as { id: string } | undefined)?.id;
  }
  private replicaByMachine?: ReturnType<Db["prepare"]>;
  aliases(): string[] { return [...this.sameHost]; }
  /** This hub's own computer for people: the name of a machine paired from it, else the hostname (pairing.ts). */
  localName(): string { return localComputerName(this.list()); }
  async ownsFiles(id: string, agentId: string, keys: string[], files: WorkspaceFileOperation): Promise<boolean> {
    try { return await this.call<boolean>(id, "workspace.owns", { agentId, keys, ...files }, 5_000); } catch { return false; }
  }
  private peers = new Map<string, RpcPeer>();
  private fileTimers = new Map<string, NodeJS.Timeout>();
  /** When each machine's connection was last heard from (pings, hellos). */
  private heard = new Map<string, number>();

  constructor(d: { db: Db; bus: EventBus; brains: BrainRegistry; audit: AuditLog; invites?: InviteRegistry; setups?: MachineSetups }) {
    try { this.host = hostIdentity(); } catch { /* Identity unification is optional for old installations. */ }
    this.db = d.db;
    if (this.host) for (const row of this.db.prepare("select machine_id from machine_hosts where host_id = ?").all(this.host.id) as { machine_id: string }[]) this.sameHost.add(row.machine_id);
    this.bus = d.bus;
    this.brains = d.brains;
    this.audit = d.audit;
    this.invites = d.invites ?? new InviteRegistry(d);
    this.setups = d.setups;
    // A changed setup, an unlocked or sealed vault (keys come or go), a new day for a limit: the machines hear it.
    this.bus.on("machine.setup", (e: { machineId: string }) => void this.pushSetup(e.machineId));
    this.bus.on("vault.state", () => {
      for (const id of this.peers.keys()) void this.pushSetup(id);
    });
  }

  /** Sends a machine the hub's own daemon to replace itself with (node.update); it restarts and says hello again. */
  async sendUpdate(machineId: string, update: { version: string; sha256: string; bundle: string }): Promise<void> {
    const peer = this.peers.get(machineId);
    if (!peer || peer.closed) throw new LocalizedError("machine.offline", { name: this.name(machineId) ?? machineId }, 409);
    await peer.request("node.update", update, { timeoutMs: 120_000 });
    this.audit.append("core", "machine.update", machineId, { version: update.version });
  }

  /**
   * Commands on a machine on or off (its policy's exec.enabled), after the person's yes on a card (hub_machine_commands).
   * The machine refuses when its owner keeps its permissions there; a daemon from before this cannot do it at all.
   */
  async setCommands(machineId: string, on: boolean): Promise<{ commands: boolean } | { refused: "offline" | "tooOld" | "owner"; message?: string }> {
    const peer = this.peers.get(machineId);
    if (!peer || peer.closed) return { refused: "offline" };
    let r: { commands: boolean };
    try {
      r = await peer.request<{ commands: boolean }>("node.policy", { commands: on }, { timeoutMs: 30_000 });
    } catch (e: any) {
      if (e?.code === RpcCodes.MethodNotFound) return { refused: "tooOld" };
      return { refused: "owner", message: String(e?.message ?? e) };
    }
    const row = this.db.prepare("select info from machines where id = ?").get(machineId) as { info: string | null } | undefined;
    const info = row?.info ? JSON.parse(row.info) : undefined;
    if (info) this.db.prepare("update machines set info = ? where id = ?").run(JSON.stringify({ ...info, commands: r.commands }), machineId);
    this.audit.append("core", "machine.commands", machineId, { commands: r.commands });
    const m = this.get(machineId);
    if (m) this.bus.emit("machine.updated", m);
    return { commands: r.commands };
  }

  /**
   * A repository the machine lets the hub's projects use (its policy's projectRepos), or not any more: only after the
   * person's yes in the Projects sheet, a project_create card, or a project's deletion. The machine refuses a folder
   * too wide or when its owner keeps its permissions there; a daemon from before this cannot do it at all.
   */
  async setProjectRepo(machineId: string, path: string, on: boolean): Promise<void> {
    const peer = this.peers.get(machineId);
    const computer = this.name(machineId) ?? machineId;
    if (!peer || peer.closed) throw new LocalizedError("projects.offline", { computer }, 409);
    let r: { projectRepos?: string[] };
    try {
      r = await peer.request<{ projectRepos?: string[] }>("node.policy", { projectRepo: { path, on } }, { timeoutMs: 30_000 });
    } catch (e: any) {
      // A daemon from before projectRepos knows node.policy only as the commands switch.
      if (e?.code === RpcCodes.MethodNotFound || /takes \{ commands: true \| false \}$/.test(String(e?.message))) throw new LocalizedError("projects.olderComputer", { computer }, 409);
      throw new Error(String(e?.message ?? e));
    }
    // A daemon from before projectRepos took the request for a commands switch it did not get: nothing changed.
    if (!Array.isArray(r?.projectRepos)) throw new LocalizedError("projects.olderComputer", { computer }, 409);
    const row = this.db.prepare("select info from machines where id = ?").get(machineId) as { info: string | null } | undefined;
    const info = row?.info ? JSON.parse(row.info) : undefined;
    if (info) this.db.prepare("update machines set info = ? where id = ?").run(JSON.stringify({ ...info, projectRepos: r.projectRepos }), machineId);
    this.audit.append("core", "machine.projectRepo", machineId, { path, on });
    const m = this.get(machineId);
    if (m) this.bus.emit("machine.updated", m);
  }

  /** Has a machine inside the desktop app install the app's update (node.appUpdate); it restarts and says hello again. */
  async appUpdate(machineId: string): Promise<void> {
    const peer = this.peers.get(machineId);
    if (!peer || peer.closed) throw new LocalizedError("machine.offline", { name: this.name(machineId) ?? machineId }, 409);
    await peer.request("node.appUpdate", {}, { timeoutMs: 30_000 });
    this.audit.append("core", "machine.update", machineId, { app: true });
  }

  /** Sends a machine its setup (node.setup); a daemon from before setups ignores it. */
  async pushSetup(machineId: string): Promise<void> {
    const peer = this.peers.get(machineId);
    if (!peer || peer.closed || !this.setups || (this.cluster && !this.cluster.leads())) return;
    const owners = this.cluster?.nodeUrlOwners() ?? {};
    const hubs = Object.keys(owners);
    const setup = { ...this.setups.nodeSetup(machineId), ...(hubs.length ? { hubs, hubIds: owners } : {}), ...(this.cluster ? { files: true, filesName: this.cluster.filesName } : {}) };
    try {
      await peer.request("node.setup", setup, { timeoutMs: 20_000 });
      this.brains.invalidateMachine(machineId);
      this.bus.emit("brains.updated", {});
    } catch {
      /* an older daemon, or it went away */
    }
  }

  /** An invite (invites.ts): it pairs a computer, or a phone just as well. */
  createPairingCode(): { code: string; expiresAt: string } {
    return this.invites.create();
  }

  /** Called by a node daemon with a one-time code. Registers its public key. */
  pair(p: { code: string; publicKey: string; name?: string; info?: MachineInfo }): Machine {
    const pub = Buffer.from(String(p.publicKey ?? ""), "base64url");
    if (pub.length !== 32) throw new LocalizedError("machine.badPublicKey");
    const id = newId("mach_");
    if (!this.invites.consume(p.code, `machine:${id}`)) throw new LocalizedError("machine.badPairingCode");
    const name = (p.name || p.info?.hostname || "machine").slice(0, 60);
    this.db
      .prepare("insert into machines(id, name, public_key, info, last_seen_at, created_at) values (?,?,?,?,?,?)")
      .run(id, name, p.publicKey, p.info ? JSON.stringify(p.info) : null, nowIso(), nowIso());
    this.audit.append("user", "machine.pair", id, { name });
    const m = this.get(id)!;
    this.bus.emit("machine.updated", m);
    this.invites.joined(p.code, "machine", m.name);
    for (const r of this.replaced()) if (r.to === id) this.bus.emit("machine.replaced", r);
    return m;
  }

  /**
   * The computer a removed record was: one paired again gets a new id (a new key), so the live machine with its
   * hostname paired after it, the newest if there are several. Undefined for a record still paired.
   */
  successor(id: string): string | undefined {
    const host = (r: any) => json<MachineInfo | undefined>(r.info, undefined)?.hostname?.toLowerCase();
    const old = this.db.prepare("select * from machines where id = ? and revoked = 1").get(id) as any;
    if (!old || !host(old)) return undefined;
    const rows = this.db.prepare("select * from machines where revoked = 0 and created_at > ? order by created_at desc").all(old.created_at) as any[];
    return rows.find((r) => host(r) === host(old))?.id;
  }

  /** Every removed record with the machine that took its place. */
  replaced(): Array<{ from: string; to: string }> {
    const rows = this.db.prepare("select id from machines where revoked = 1 order by created_at").all() as Array<{ id: string }>;
    return rows.flatMap((r) => {
      const to = this.successor(r.id);
      return to ? [{ from: r.id, to }] : [];
    });
  }

  list(): Machine[] {
    return (this.db.prepare("select * from machines where revoked = 0 order by created_at").all() as any[]).map((r) => ({ ...fromRow(r, this.peers.has(r.id)), ...(this.sameHost.has(r.id) ? { sameHost: true } : {}) }));
  }

  get(id: string): Machine | undefined {
    const r = this.db.prepare("select * from machines where id = ? and revoked = 0").get(id);
    return r ? { ...fromRow(r, this.peers.has(id)), ...(this.sameHost.has(id) ? { sameHost: true } : {}) } : undefined;
  }

  /** Accepts a machine id or a (case-insensitive) name. */
  find(idOrName: string): Machine | undefined {
    // A hub replica's id names the machine that serves its computer (replicas.machine_id): one computer, one answer.
    return this.get(idOrName) ?? this.list().find((m) => m.name.toLowerCase() === idOrName.toLowerCase() || (idOrName.startsWith("rep_") && !this.sameHost.has(m.id) && this.replicaOf(m.id) === idOrName));
  }

  name(id: string): string | undefined {
    return this.get(id)?.name;
  }

  rename(id: string, name: string): Machine | undefined {
    this.db.prepare("update machines set name = ? where id = ?").run(name.slice(0, 60), id);
    const m = this.get(id);
    if (m) this.bus.emit("machine.updated", m);
    return m;
  }

  revoke(id: string): void {
    this.sameHost.delete(id);
    this.db.prepare("delete from machine_hosts where machine_id = ?").run(id);
    this.db.prepare("update machines set revoked = 1 where id = ?").run(id);
    this.peers.get(id)?.close();
    this.audit.append("user", "machine.revoke", id);
    this.bus.emit("machine.updated", { id, status: "offline", revoked: true });
    const to = this.successor(id);
    if (to) this.bus.emit("machine.replaced", { from: id, to });
  }

  /** Handle a node's WebSocket: challenge → signature → RPC. */
  attach(ws: WsLike & { once?: (ev: string, cb: (d: unknown) => void) => void }, remoteIp: string): void {
    const nonce = randomBytes(32).toString("base64url");
    let authed = false;
    const timer = setTimeout(() => {
      // Not 4401: a node takes that as "revoked" and stops for good, and a slow hub or link is no reason to.
      if (!authed) ws.close(CLOSE_AUTH_TIMEOUT, "auth timeout");
    }, 15_000);
    // Which hub this is (a replica's id): a machine that reaches it under two addresses keeps one link (client.ts onHub).
    const hubId = this.cluster?.identity?.id;
    ws.send(JSON.stringify({ type: "challenge", nonce, ...(hubId ? { hub: hubId } : {}) }));
    const onFirst = (data: unknown) => {
      if (authed) return;
      let msg: any;
      try {
        msg = JSON.parse(String(data));
      } catch {
        ws.close(4400, "bad message");
        return;
      }
      const row = this.db.prepare("select * from machines where id = ? and revoked = 0").get(String(msg.machineId ?? "")) as any;
      let ok = false;
      try {
        ok = !!row && ed25519.verify(Buffer.from(String(msg.signature), "base64url"), new TextEncoder().encode(NODE_AUTH_PREFIX + nonce), Buffer.from(row.public_key, "base64url"));
      } catch {
        ok = false;
      }
      if (!ok) {
        this.audit.append("core", "machine.auth-failure", msg.machineId, { ip: remoteIp });
        ws.close(4401, "unauthorized");
        return;
      }
      authed = true;
      clearTimeout(timer);
      this.online(row.id, ws, this.host?.verifies(nonce, msg.hostProof) ?? false);
    };
    ws.on("message", onFirst);
  }

  private online(id: string, ws: WsLike, sameHost = false): void {
    // A machine may reach this hub twice (directly and through another replica): a live connection stays, the new
    // one is refused and retries later; a quiet one (half-open after a network change) is replaced.
    const prev = this.peers.get(id);
    if (prev && !prev.closed && Date.now() - (this.heard.get(id) ?? 0) < 45_000) {
      ws.close(4409, "already connected");
      return;
    }
    prev?.close();
    this.heard.set(id, Date.now());
    // The auth message handler stays attached but ignores frames after auth; RPC gets its own listener.
    const peer = createRpcPeer(wsTransport(ws));
    this.peers.set(id, peer);
    if (sameHost && this.host) {
      this.sameHost.add(id);
      this.db.prepare("insert or replace into machine_hosts(machine_id,host_id) values (?,?)").run(id, this.host.id);
      this.audit.append(`machine:${id}`, "machine.identity", id, { computer: this.canonical(id) });
    } else {
      this.sameHost.delete(id);
      this.db.prepare("delete from machine_hosts where machine_id = ?").run(id);
    }
    ws.send(JSON.stringify({ type: "ok", machineId: id }));
    this.db.prepare("update machines set last_seen_at = ? where id = ?").run(nowIso(), id);
    this.audit.append(`machine:${id}`, "machine.online", id);

    peer.handle("node.hello", (p: { info: MachineInfo; brains: Array<{ id: string; label: string }> }) => {
      this.db.prepare("update machines set info = ?, last_seen_at = ? where id = ?").run(JSON.stringify(p.info ?? null), nowIso(), id);
      const m = this.get(id)!;
      this.brains.registerMachine(id, m.name, peer, p.brains ?? []);
      this.bus.emit("machine.updated", m);
      this.bus.emit("brains.updated", {});
      // After the hello's answer: the daemon then takes requests.
      setTimeout(() => void this.pushSetup(id), 0);
      return { machineId: id, name: m.name, language: hubLocale() };
    });
    // The machine's workspaces folder and the hub's are one: each side pulls what the other changed.
    const files = () => this.cluster?.files;
    peer.handle("files.changes", (p: { cursor?: number; limit?: number }) => {
      const r = files()!.changesSince(Number(p?.cursor) || 0, Math.min(Number(p?.limit) || 500, 2_000));
      return { ...r, changes: r.changes.filter((c) => c.root === "workspaces") };
    });
    const serve = pieceServer((_root, path, sha) => files()!.read("workspaces", path, sha));
    peer.handle("files.read", (p: PieceRequest) => (p?.root === "workspaces" ? serve(p) : null));
    clearInterval(this.fileTimers.get(id));
    let busy = false;
    const timer = setInterval(() => {
      if (busy || peer.closed || !files() || (this.cluster && !this.cluster.leads())) return;
      busy = true;
      void files()!
        .syncFrom(`${this.name(id) ?? id}-node`, {
          changesSince: (cursor, limit) => peer.request("files.changes", { cursor, limit }, { timeoutMs: 60_000 }),
          read: (root, path, sha) => readInPieces((q) => peer.request<PieceAnswer>("files.read", q, { timeoutMs: 120_000 }), root, path, sha),
        })
        .catch(() => {})
        .finally(() => (busy = false));
    }, 5_000);
    timer.unref();
    this.fileTimers.set(id, timer);
    peer.onNotification("node.usage", (u: MachineUsage) => {
      if (!this.setups || !u || typeof u !== "object") return;
      const before = this.setups.checkLimit(id);
      const over = this.setups.record(id, u);
      this.bus.emit("machine.spend", { machineId: id });
      if (over && !before) void this.pushSetup(id);
    });
    peer.handle("node.ping", () => {
      this.heard.set(id, Date.now());
      this.db.prepare("update machines set last_seen_at = ? where id = ?").run(nowIso(), id);
      return { ts: nowIso() };
    });
    peer.onClose(() => {
      if (this.fileTimers.get(id) === timer) {
        clearInterval(timer);
        this.fileTimers.delete(id);
      }
      if (this.peers.get(id) === peer) {
        this.peers.delete(id);
        this.brains.unregisterMachine(id);
        this.db.prepare("update machines set last_seen_at = ? where id = ?").run(nowIso(), id);
        const m = this.get(id);
        if (m) this.bus.emit("machine.updated", m);
        this.bus.emit("brains.updated", {});
        this.audit.append(`machine:${id}`, "machine.offline", id);
      }
    });
    this.bus.emit("machine.updated", this.get(id)!);
  }

  /**
   * machine_exec of a command that only reads is a read there, as it is here: no review. Only on a POSIX computer (a
   * Windows one runs it in cmd.exe, which reads quotes otherwise) whose commands are on, that the agent may use, in a
   * session that has not read outside content; and only within that computer's allowed folders.
   */
  private remoteReadEffect(i: any, ctx: { agentId: string; tainted: boolean }): "read" | undefined {
    if (ctx.tainted || typeof i?.command !== "string" || typeof i?.machine !== "string") return undefined;
    const m = this.find(i.machine);
    const info = m?.info;
    if (!m || !info?.commands || /win(?:dows|32|_nt)/i.test(info.os)) return undefined;
    const bound = this.boundTo?.(ctx.agentId);
    if (bound?.length && !bound.some((id) => this.canonical(id) === this.canonical(m.id))) return undefined;
    if (typeof i.cwd === "string" && i.cwd && !pathAllowed(i.cwd, info.allowedDirs)) return undefined;
    return readOnlyRemoteCommand(i.command) ? "read" : undefined;
  }

  /** The words for the hub's own computer named as a machine (English: it is for the model). */
  private hereText(): string {
    const h = this.here?.();
    return (
      `${h?.name ?? "This computer"} is the hub's own computer, not a paired machine: an agent that runs there uses its own shell ` +
      `for commands (its network goes through the hub's proxy, and a change is checked by auto mode as everywhere). ` +
      `From another computer, give the work a task there (task_delegate with machine "${h?.id ?? "local"}").`
    );
  }

  /** The hub's own computer under one of its names: "local", "this", its id or its name. */
  private isHere(name: string): boolean {
    const h = this.here?.();
    const n = name.trim().toLowerCase();
    return ["local", "this", "here", "localhost"].includes(n) || (!!h && (n === h.id.toLowerCase() || n === h.name.toLowerCase()));
  }

  /** The machine's connection is open now. */
  isOnline(id: string): boolean {
    const peer = this.peers.get(id);
    return !!peer && !peer.closed;
  }

  async call<T>(machine: string, method: string, params: unknown, timeoutMs = 120_000): Promise<T> {
    const m = this.find(machine);
    if (!m && this.isHere(machine)) throw new Error(this.hereText());
    if (!m) throw new LocalizedError("machine.unknown", { name: machine }, 404);
    const peer = this.peers.get(m.id);
    if (!peer) throw new LocalizedError("machine.offline", { name: m.name }, 409);
    return peer.request<T>(method, params, { timeoutMs });
  }

  /** Connected machines use the hub language for texts the hub shows (brain status details). */
  broadcastLocale(language: string): void {
    for (const p of this.peers.values()) if (!p.closed) p.notify("node.locale", { language });
  }

  /** How many machines are connected to this hub itself (not handed on to another replica). */
  connectedHere(): number {
    return this.peers.size;
  }

  closeAll(): void {
    for (const p of this.peers.values()) p.close();
    this.peers.clear();
  }

  registerTools(registry: ToolRegistry): void {
    const text = (t: string, isError = false): ToolResult => ({ content: [{ type: "text", text: t }], ...(isError ? { isError: true } : {}) });
    const wrap = (fn: (i: any) => Promise<ToolResult>) => async (i: any) => {
      try {
        return await fn(i ?? {});
      } catch (e: any) {
        return text(e?.message ?? String(e), true);
      }
    };
    const machineProp = { type: "string", description: "Machine id or name (see machine_list)" };
    // Commands there: off is what agents ran into again and again (machine_exec refused, the brains' shell refused).
    const commandsOn = (i: MachineInfo) => (i.commands === false ? "commands: off (machine_exec and its brains' shell refuse; the person turns them on with hub_machine_commands)" : "commands: on");
    // A daemon from before 0.2.5 does not say its version.
    const app = (i: MachineInfo) => {
      const older = !!this.version && (!i.version || compareVersions(this.version, i.version) > 0);
      return `, Piomio ${i.version ?? "from before 0.2.5"}${older ? ` (older than this hub's ${this.version}: ask the user to install the current Piomio on that computer)` : ""}`;
    };
    // Each brain's newest version among the computers and where it runs: one behind it there (Codex from npm on a server,
    // the app's newer copy on a Mac) gets older models and other tools, which agents otherwise find out by failing.
    const newest = (): Map<string, { version: string; machine: string }> => {
      const top = new Map<string, { version: string; machine: string }>();
      for (const m of this.list())
        for (const c of m.info?.clis ?? []) {
          const v = cliVersion(c.version);
          const best = top.get(c.brainId);
          if (c.available && v && (!best || compareVersions(v, best.version) > 0)) top.set(c.brainId, { version: v, machine: m.sameHost ? (this.here?.().name ?? m.name) : m.name });
        }
      return top;
    };
    const brainsOf = (i: MachineInfo, top: Map<string, { version: string; machine: string }>) =>
      i.clis
        .filter((c) => c.available)
        .map((c) => {
          const v = cliVersion(c.version);
          const best = top.get(c.brainId);
          const behind = v && best && compareVersions(best.version, v) > 0 ? ` (older than ${best.version} on ${best.machine}: its models and tools may differ here; ask the person to update ${c.brainId} on this computer)` : "";
          return `${c.brainId}${v ? ` ${v}` : ""}${behind}`;
        })
        .join(", ") || "none";
    // The hub's own computer as a machine (its own node, or a piomio-node next to the hub) refuses what an agent does
    // there through a task: commands off, folders outside its few. Say so, not only the bare refusal.
    const onMachine = async <T>(machine: string, method: string, params: unknown, timeoutMs?: number): Promise<T> => {
      const m = this.find(machine);
      if (!m?.sameHost) return this.call<T>(machine, method, params, timeoutMs);
      if (method === "exec.run" && m.info?.commands === false) throw new Error(this.hereText());
      try {
        return await this.call<T>(machine, method, params, timeoutMs);
      } catch (e: any) {
        throw new Error(`${e?.message ?? e}\n${this.hereText()}`);
      }
    };

    registry.register(
      { name: "machine_list", owner: "core", effect: "read", description: "List the user's connected computers: status, OS, brains (subscriptions) and allowed directories.", inputSchema: { type: "object", properties: {} } },
      wrap(async () => {
        const all = this.list();
        const ms = all.filter((m) => !m.sameHost);
        const top = newest();
        const h = this.here?.();
        const hereInfo = all.find((m) => m.sameHost && m.info)?.info;
        const hereLine = h ? `- ${h.name} (${h.id}) — this hub's own computer: agents running there use their own shell; work goes there with machine "${h.id}"${hereInfo ? `, brains: ${brainsOf(hereInfo, top)}` : ""}` : "";
        // Hub replicas behind this hub: nothing runs on a standby, but its Piomio needs updating too.
        const behind = (this.cluster?.states() ?? [])
          .filter((r) => !r.self && this.version && replicaVersionNote(r, this.version))
          .map((r) => `- ${r.name} (${r.id}) — a standby replica of this hub, Piomio ${r.version}${replicaVersionNote(r, this.version!)}`);
        if (!ms.length) return text([hereLine, "No other computers are paired. The user can connect one on the Computers page.", ...behind].filter(Boolean).join("\n"));
        return text(
          [hereLine, ...ms
            .map((m) => `- ${m.name} (${m.id}) — ${m.status}${m.info ? `, ${m.info.os}/${m.info.arch}${m.info.gpus?.length ? `, GPU: ${m.info.gpus.join(", ")}` : ""}, brains: ${brainsOf(m.info, top)}, ${commandsOn(m.info)}, folders: ${m.info.allowedDirs.join(", ") || "—"}${m.info.computerUse ? ", apps: agents may work in its apps (computer use)" : ""}${app(m.info)}` : ""}`),
          "Before you start work on a computer, check that it can do it: commands, folders and brains above. What is not there will not work by trying again: ask the person (hub_machine_commands, hub_access).",
          ...behind,
          ].filter(Boolean).join("\n"),
        );
      }),
    );
    registry.register(
      {
        name: "machine_exec",
        owner: "core",
        effect: "external",
        approvalSummary: "%machines.execApproval%",
        description: "Run a shell command on one of the user's computers (inside its allowed directories). Returns exit code, stdout and stderr.",
        inputSchema: {
          type: "object",
          properties: { machine: machineProp, command: { type: "string" }, cwd: { type: "string", description: "Working directory (must be inside an allowed dir)" }, timeoutSec: { type: "number" } },
          required: ["machine", "command"],
        },
      },
      wrap(async (i) => {
        const r = await onMachine<{ code: number; stdout: string; stderr: string }>(i.machine, "exec.run", { command: i.command, cwd: i.cwd, timeoutMs: Math.min(Number(i.timeoutSec ?? 120), 1800) * 1000 }, 1900_000);
        return text(`exit ${r.code}\n--- stdout ---\n${r.stdout}\n--- stderr ---\n${r.stderr}`, r.code !== 0);
      }),
      undefined,
      (i, ctx) => this.remoteReadEffect(i, ctx),
    );
    registry.register(
      {
        name: "machine_read_file",
        owner: "core",
        effect: "read",
        description: "Read a text file on one of the user's computers (inside allowed directories).",
        inputSchema: { type: "object", properties: { machine: machineProp, path: { type: "string" } }, required: ["machine", "path"] },
      },
      wrap(async (i) => text((await onMachine<{ content: string }>(i.machine, "fs.read", { path: i.path })).content)),
    );
    registry.register(
      {
        name: "machine_list_dir",
        owner: "core",
        effect: "read",
        description: "List a directory on one of the user's computers (inside allowed directories).",
        inputSchema: { type: "object", properties: { machine: machineProp, path: { type: "string" } }, required: ["machine", "path"] },
      },
      wrap(async (i) => {
        const r = await onMachine<{ entries: Array<{ name: string; type: string; size?: number }> }>(i.machine, "fs.list", { path: i.path });
        return text(r.entries.map((e) => `${e.type === "dir" ? "📁" : "📄"} ${e.name}${e.size !== undefined ? ` (${e.size} B)` : ""}`).join("\n") || "(empty)");
      }),
    );
    registry.register(
      {
        name: "machine_write_file",
        owner: "core",
        effect: "external",
        approvalSummary: "%machines.writeApproval%",
        description: "Write a text file on one of the user's computers (inside allowed directories).",
        inputSchema: { type: "object", properties: { machine: machineProp, path: { type: "string" }, content: { type: "string" } }, required: ["machine", "path", "content"] },
      },
      wrap(async (i) => {
        const r = await onMachine<{ bytes: number }>(i.machine, "fs.write", { path: i.path, content: i.content });
        return text(`Wrote ${r.bytes} bytes to ${i.path}`);
      }),
    );
  }
}
