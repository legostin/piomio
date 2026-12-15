// The hub on several machines (docs/superpowers/specs/2026-10-30-cluster-design.md, parts 2 and 3): every replica holds
// the whole hub (both databases, merged row by row, and the files), one leads at a time by priority, and main-only work
// (tasks, channels, digests, plugins) runs on the leader. A hub without a replica identity is a cluster of one and
// behaves as it always did. Replicas talk over the device app: TLS with the hub's one certificate (pinned), every
// request signed with the replica's own key.

import { randomBytes, timingSafeEqual } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Replica, ReplicaState } from "@piomio/shared";
import { newId, nowIso } from "@piomio/shared";
import {
  DbReplicator,
  FileSync,
  newReplicaKey,
  pinnedRequest,
  signRequest,
  verifyRequest,
  type FilePeer,
  type FileRoot,
  type ReplEntry,
  type ReplicaKey,
  type ReplTable,
} from "@piomio/replica";
import type WebSocket from "ws";
import type { RpcPeer } from "@piomio/shared";
import { isLocalHost } from "./config.ts";
import { json } from "./db.ts";
import { LocalizedError, t } from "./i18n.ts";
import type { Hub } from "./app.ts";
import { ruleMatches } from "./policy/engine.ts";
import { dialLink, linkCall, linkPeer, serveLink, type LinkAnswer, type LinkCall } from "./replica-link.ts";
import { UpdateError, type ReplicaPeer, type SelfUpdateState, type UpdateKind, type UpdateRefusal } from "./self-update.ts";

/** How long an invite for a new replica lasts: it is used at once, on a machine the person is setting up. */
export const REPLICA_INVITE_TTL = 10 * 60_000;

/** piomio.db tables every replica shares (the rest stays per replica: audit's hash chain, pairing codes). */
export const MAIN_TABLES: ReplTable[] = [
  { name: "conversations", pk: ["id"] },
  { name: "messages", pk: ["id"] },
  { name: "tasks", pk: ["id"] },
  // Tasks name their project: every replica has them.
  { name: "projects", pk: ["id"] },
  // What the person checks on a task (projects/reviews.ts): any replica may lead when they answer it.
  { name: "reviews", pk: ["id"] },
  { name: "sessions", pk: ["id"] },
  { name: "approvals", pk: ["id"] },
  { name: "rules", pk: ["id"] },
  { name: "approved_targets", pk: ["value"] },
  { name: "notifications", pk: ["id"] },
  // What waited for the person and how it ended (attention-log.ts): the leader writes it, any replica may show it.
  { name: "attention_log", pk: ["id"] },
  // What the person put off with "Later": the same on whichever replica leads.
  { name: "attention_later", pk: ["item"] },
  { name: "plugins", pk: ["id"] },
  { name: "plugin_kv", pk: ["plugin_id", "key"] },
  { name: "machines", pk: ["id"] },
  { name: "machine_settings", pk: ["machine_id"] },
  { name: "machine_spend", pk: ["day", "machine_id", "brain_id", "provider", "model"] },
  { name: "replicas", pk: ["id"] },
  { name: "auth", pk: ["key"] },
  { name: "auth_sessions", pk: ["id"] },
  { name: "passkeys", pk: ["id"] },
  { name: "devices", pk: ["id"] },
  { name: "settings", pk: ["key"] },
  { name: "usage", pk: ["day", "agent_id", "kind"] },
  { name: "spend", pk: ["id"] },
  { name: "brain_limits", pk: ["brain_ref"] },
  { name: "secret_requests", pk: ["id"] },
  { name: "agent_drafts", pk: ["id"] },
  { name: "invites", pk: ["code"] },
  { name: "feeds", pk: ["id"] },
  { name: "feed_posts", pk: ["id"] },
  { name: "trigger_runs", pk: ["id"] },
  { name: "signal_notes", pk: ["id"] },
  { name: "trigger_state", pk: ["trigger_id", "key"] },
  { name: "pages", pk: ["id"] },
  { name: "streams", pk: ["id"] },
  { name: "stream_chunks", pk: ["stream_id", "start"] },
  { name: "stream_items", pk: ["stream_id", "key"] },
  { name: "pictures", pk: ["url"] },
  { name: "skill_agents", pk: ["skill"] },
  { name: "skill_machines", pk: ["skill"] },
  { name: "habit_entries", pk: ["id"] },
  { name: "habit_groups", pk: ["id"] },
  { name: "habits", pk: ["id"] },
  { name: "skill_use", pk: ["skill"] },
  // Agents' goals, their log and each agent's autonomy (goals/): the leader works on them, any replica may lead next.
  { name: "goals", pk: ["id"] },
  { name: "goal_events", pk: ["id"] },
  { name: "agent_autonomy", pk: ["agent_id"] },
  { name: "meta", pk: ["key"] },
];

/** vault.db: the items and the wrapped data key travel sealed. */
export const VAULT_TABLES: ReplTable[] = [
  { name: "vault_items", pk: ["id"] },
  { name: "vault_meta", pk: ["key"] },
];

/**
 * Folders of the data dir every replica shares. plugins-data only for the memory plugin, and of it only the facts (its
 * own .gitignore keeps out what each hub builds itself): the others keep live caches.
 */
export const FILE_ROOTS = ["workspaces", "pages", "agents", "skills", "commands", "devices", "plugins-data/memory"];

const HEARTBEAT_MS = 2_000;
/** A replica that has not answered for this long is gone; the next one leads. */
const GONE_MS = 8_000;
/** Ran nothing this long (the computer slept, the process was stopped): another replica may have taken the lead. */
const AWAY_MS = GONE_MS - HEARTBEAT_MS;
/** A leader back from such a gap has this long to hear whether another replica led meanwhile. */
const STALE_MS = 60_000;
/** A replica back from a sleep asks for the lead only once it has stayed awake this long. */
const AWAKE_BEFORE_LEAD_MS = 5 * 60_000;
/**
 * How long a replica ahead of this one (the primary) has been away before this one takes the lead. A laptop that leads
 * sleeps for minutes all day: a standby that took over at each nap made the lead flip dozens of times a day, and work
 * started on one replica went on (or ran again) on the other. While the primary naps nothing main-only runs; it does
 * when it wakes.
 */
const TAKEOVER_AFTER_MS = 30 * 60_000;
/** A replica away that answers again counts as back only once it has stayed up this long: a dark wake is not. */
const BACK_AFTER_MS = 2 * 60_000;
/** A starting replica listens this long before it leads alone. */
const STARTUP_GRACE_MS = 6_000;
/**
 * Back from a sleep, a replica that hears no one waits this long before it leads: its links to the others come back
 * after the network does. 2026-12: a MacBook's dark wakes at night took the lead in their first seconds while the VPS
 * led, and both ran the 05:00 heartbeat.
 */
export const WAKE_GRACE_MS = 30_000;
/** How long a leader waits for its turns before it hands over. */
const DRAIN_MS = 120_000;
const FILES_EVERY_MS = 5_000;
/**
 * A page of database changes stops at about this many bytes of rows (one bigger row goes alone): an older replica takes
 * each page whole, and a long turn's messages run to megabytes each.
 */
const CHANGES_BYTES = 2 * 1024 * 1024;
/** A file over a link goes in pieces this big: small enough that hellos and phones' requests don't wait long behind one. */
const FILE_PIECE = 1024 * 1024;

type Role = "leader" | "standby";
type DbName = "main" | "vault";
type Vector = Record<string, number>;

interface Identity extends ReplicaKey {
  name: string;
}

interface Hello {
  id: string;
  name: string;
  role: Role;
  priority: number;
  sealed: boolean;
  wantLead: boolean;
  /** It led, slept past GONE_MS and has just woken: a replica that led meanwhile keeps the lead. */
  stale?: boolean;
  vectors: Record<DbName, Vector>;
  version: string;
  /** Its main app takes the web-UI calls a standby checked and sends over the link (replica-link.ts LINK_SESSION). */
  webUi?: boolean;
  /** Its security console takes the console calls a standby checked and sends over the link, the same way. */
  console?: boolean;
  /** How it updates itself when the leader asks (replica.update); unset: a Piomio from before it could be asked. */
  updates?: UpdateKind;
  /** Its own update: the version it installs now, or the last one that failed and why. */
  update?: SelfUpdateState;
}

interface Peer extends Replica {
  publicKey: string;
  nodeUrls: string[];
  online: boolean;
  lastSeen: number;
  url?: string;
  hello?: Hello;
  /** When the last hello that answered was asked for. */
  helloAt: number;
  pulling: Record<DbName, boolean>;
  /** The last pull from it found nothing more. */
  current: Record<DbName, number>;
  filesAt: number;
  filesBusy: boolean;
  /** Since when it has answered without a gap (0: it does not answer now). */
  upSince: number;
  /** Since when it counts as away (0: it is up); a short wake in between does not reset it (awayClock). */
  awaySince: number;
}

/**
 * A peer's away clock at a heartbeat: it goes away when it stops answering (at its last answer, or when this replica
 * started if it never did), and is back only once it has answered for `backAfter` without a gap.
 */
export function awayClock(p: { online: boolean; lastSeen: number; upSince: number; awaySince: number }, now: number, startedAt: number, backAfter = BACK_AFTER_MS): { upSince: number; awaySince: number } {
  if (!p.online) return { upSince: 0, awaySince: p.awaySince || p.lastSeen || startedAt };
  const upSince = p.upSince || now;
  return { upSince, awaySince: p.awaySince && now - upSince >= backAfter ? 0 : p.awaySince };
}

const localOnly = (url: string): boolean => {
  try {
    return isLocalHost(new URL(url).hostname.replace(/^\[|\]$/g, ""));
  } catch {
    return false;
  }
};

/**
 * What a replica publishes as its address for machines (replicas.node_urls): its own (`own`), unless that works only
 * on its computer while a reachable one is `published` already. A hub on localhost has its link a moment after it
 * starts; publishing "http://localhost:8080" meanwhile sent every machine of the cluster knocking at its own port.
 */
export function nodeUrlsToPublish(own: string[], published: string[]): string[] {
  if (!own.length || !own.every(localOnly)) return own;
  const reachable = published.filter((u) => !localOnly(u));
  return reachable.length ? reachable : own;
}

/** The replicas' addresses for machines, this replica's first, each with the replica it reaches. */
export function nodeUrlsFor(rows: Array<{ id: string; nodeUrls: string[] }>, selfId: string): Record<string, string> {
  const out: Record<string, string> = {};
  const mine = rows.find((r) => r.id === selfId);
  for (const r of mine ? [mine, ...rows.filter((x) => x !== mine)] : rows) for (const u of r.nodeUrls) out[u] ??= r.id;
  return out;
}

const rowToReplica = (r: any): Replica & { publicKey: string; nodeUrls: string[] } => ({
  id: r.id,
  name: r.name,
  urls: json<string[]>(r.urls, []),
  nodeUrls: json<string[]>(r.node_urls, []),
  priority: r.priority,
  createdAt: r.created_at,
  publicKey: r.public_key,
});

/**
 * Who leads first: the lower priority, then the lower id. The first replica in this order is the primary, the one the
 * person chose (replica_primary) or else the one the cluster started on.
 */
export function ahead(a: { id: string; priority: number }, b: { id: string; priority: number }): boolean {
  return a.priority < b.priority || (a.priority === b.priority && a.id < b.id);
}

/** A peer as the lead choice sees it: online, with its last hello. */
export interface LeadPeer {
  id: string;
  priority: number;
  role: Role;
  /** It led into a sleep and has yet to hear who led meanwhile. */
  stale?: boolean;
  wantLead: boolean;
  /** Our last pulls from it found nothing more (both databases). */
  caughtUp: boolean;
}

export interface LeadView {
  me: { id: string; priority: number };
  role: Role;
  /** This replica's lead went stale: it led into a sleep (see Cluster.noticeSleep). */
  stale: boolean;
  handingOver: boolean;
  /** Since this replica started. */
  upMs: number;
  /** Since it last came back from a sleep (since it started, if it has not slept). */
  awakeMs: number;
  awakeBeforeLead: number;
  /** The shortest time a replica ahead of this one that does not answer now has been away (undefined: none). */
  aheadAwayMs?: number;
  /** How long such a replica is away before this one leads in its place. */
  takeoverAfter: number;
  /** The peers that answer now. */
  peers: LeadPeer[];
}

export type LeadStep =
  | { do: "standby"; why: string; stale?: boolean }
  | { do: "handOver" }
  | { do: "lead"; why: string }
  /** No switch; `wantLead` (when set) is what this replica now tells the leader. */
  | { do: "stay"; wantLead?: boolean };

/**
 * The lead choice at each heartbeat. The replica first in the order (the primary) leads whenever it is up and caught
 * up; one behind it leads only while no replica ahead of it answers, and gives the lead back when one asks for it. So a
 * primary that stays up keeps the lead however often the others sleep, wake or drop off, and one that slept asks for
 * the lead back only after it has stayed awake a while (awakeBeforeLead).
 */
export function leadStep(v: LeadView): LeadStep {
  const better = v.peers.filter((p) => ahead(p, v.me));
  const leader = v.peers.find((p) => p.role === "leader");
  if (v.role === "leader") {
    // Back from a sleep another replica led through: that one keeps the lead. This one held on to what it had before
    // it slept (plugins' memory, timers, its copies of rows): it stands down, catches up and asks for the lead later.
    if (leader && v.stale) return { do: "standby", why: "another replica led while this one slept", stale: true };
    // After a split both led: the better one keeps it. A better one that is back and caught up gets it.
    if (better.some((p) => p.role === "leader" && !p.stale)) return { do: "standby", why: "a replica ahead of this one leads" };
    if (!v.handingOver && better.some((p) => p.wantLead)) return { do: "handOver" };
    return { do: "stay" };
  }
  if (better.length) return { do: "stay", wantLead: false };
  // A replica ahead of this one that naps keeps the lead: this one leads only once it has been away a long while.
  if (!leader && v.aheadAwayMs !== undefined && v.aheadAwayMs < v.takeoverAfter) return { do: "stay" };
  // Just started, or just woke: it listens a moment for the others before it takes no answer for no one there.
  if (!leader) return v.upMs >= STARTUP_GRACE_MS && v.awakeMs >= WAKE_GRACE_MS ? { do: "lead", why: v.peers.length ? "no replica leads" : "no other replica answers" } : { do: "stay" };
  // A replica behind this one leads (it took over while this one was away): catch up, then ask for the lead. Back from
  // a sleep, it asks only once it has stayed awake a while: a computer that naps all night leaves the lead with the
  // replica that stays up, instead of both switching at every wake.
  return { do: "stay", wantLead: leader.caughtUp && v.awakeMs >= v.awakeBeforeLead };
}

/** piomio://replica?c=<code>&u=<url>&u=…&fp=<fingerprint> */
export function replicaLink(code: string, urls: string[], fingerprint: string): string {
  const q = new URLSearchParams({ c: code });
  for (const u of urls) q.append("u", u);
  q.set("fp", fingerprint);
  return `piomio://replica?${q.toString()}`;
}

export function parseReplicaLink(link: string): { code: string; urls: string[]; fingerprint: string } {
  const u = new URL(link.trim());
  if (u.protocol !== "piomio:" || u.hostname !== "replica") throw new Error("not a replica link");
  const code = u.searchParams.get("c") ?? "";
  const urls = u.searchParams.getAll("u");
  const fingerprint = u.searchParams.get("fp") ?? "";
  if (!code || !urls.length || !fingerprint) throw new Error("incomplete replica link");
  return { code, urls, fingerprint };
}

export class Cluster {
  private hub: Hub;
  identity: Identity | undefined;
  role: Role = "leader";
  wantLead = false;
  /** Node workspaces and the replicas' files; on even for a hub of one (its machines share the workspaces). */
  files: FileSync;
  /** What this hub calls itself in file conflicts (a peer's syncFrom uses the same). */
  filesName: string;
  private main?: DbReplicator;
  private vaultRepl?: DbReplicator;
  private peers = new Map<string, Peer>();
  private timers: NodeJS.Timeout[] = [];
  private startedAt = 0;
  private running = false;
  private switching: Promise<void> = Promise.resolve();
  private handingOver = false;
  private asked = new Set<string>();
  private lastState = "";
  private synced = new Set<string>();
  private syncedTimer: NodeJS.Timeout | undefined;
  /** Lasting connections to peers (replica-link.ts), dialed by either side. */
  private links = new Map<string, RpcPeer>();
  private dialing = new Map<string, number>();
  private lastRead: { key: string; bytes: Uint8Array } | undefined;
  /** The wall clock at the last heartbeat or hello: a gap of AWAY_MS means this replica ran nothing meanwhile. */
  private aliveAt = 0;
  /** When this replica last came back from such a gap (0: not since it started). */
  private wokeAt = 0;
  /** Until when its lead counts as stale: it led into such a gap and has yet to hear who led meanwhile. */
  private staleUntil = 0;
  /** How long a replica back from a sleep stays awake before it asks for the lead (tests shorten it). */
  awakeBeforeLead = AWAKE_BEFORE_LEAD_MS;
  /** How long the replica ahead of this one is away before this one leads in its place (tests shorten it). */
  takeoverAfter = TAKEOVER_AFTER_MS;
  /** How often a link pings its peer (replica-link.ts linkPeer; tests lengthen it). */
  linkPingMs = 10_000;
  /** Tells this replica's main app that a call came over a link (replica-link.ts LINK_MARK); it never leaves this process. */
  private readonly mark = randomBytes(32).toString("base64url");

  constructor(hub: Hub) {
    this.hub = hub;
    const f = this.identityFile();
    if (existsSync(f)) this.identity = JSON.parse(readFileSync(f, "utf8")) as Identity;
    this.filesName = this.identity?.name ?? hub.config.replicaName;
    this.files = new FileSync({
      roots: this.fileRoots(),
      stateFile: join(hub.config.dataDir, "replica", "files.db"),
      self: this.filesName,
      log: (m) => console.log(`[files] ${m}`),
    });
    if (this.identity) this.install();
  }

  get enabled(): boolean {
    return !!this.identity;
  }

  /** A hub of one always leads. */
  leads(): boolean {
    return !this.identity || this.role === "leader";
  }

  private identityFile(): string {
    return join(this.hub.config.dataDir, "replica", "identity.json");
  }

  fileRoots(): FileRoot[] {
    return FILE_ROOTS.map((name) => ({ name, dir: join(this.hub.config.dataDir, ...name.split("/")) }));
  }

  private install(): void {
    const origin = this.identity!.id;
    this.main = new DbReplicator({ db: this.hub.db, origin, tables: MAIN_TABLES, onApplied: (e) => this.onApplied(e), log: (m) => console.log(`[replica] ${m}`) });
    this.main.install();
    this.vaultRepl = new DbReplicator({ db: this.hub.vault.db, origin, tables: VAULT_TABLES, onApplied: (e) => this.onApplied(e), log: (m) => console.log(`[replica] ${m}`) });
    this.vaultRepl.install();
  }

  private repl(db: DbName): DbReplicator | undefined {
    return db === "main" ? this.main : this.vaultRepl;
  }

  // ---------- lifecycle ----------

  /** Called by Hub.start once its servers listen: a replica of several starts as standby and listens first. */
  async start(): Promise<void> {
    this.running = true;
    this.files.start(4_000);
    if (!this.identity) return;
    this.main!.start(250);
    this.vaultRepl!.start(250);
    this.refreshSelf();
    this.loadPeers();
    this.role = this.peers.size ? "standby" : "leader";
    this.startedAt = Date.now();
    const t = setInterval(() => void this.tick().catch((e) => console.error("[cluster]", e)), HEARTBEAT_MS);
    t.unref();
    this.timers.push(t);
    console.log(`[cluster] ${this.identity.name} starts as ${this.role} (${this.peers.size} other replica${this.peers.size === 1 ? "" : "s"})`);
  }

  async stop(): Promise<void> {
    this.running = false;
    for (const t of this.timers) clearInterval(t);
    // A switch in progress (taking or handing over the lead) finishes before the hub closes.
    await this.switching;
    for (const l of this.links.values()) l.close();
    this.links.clear();
    this.files.stop();
    this.main?.stop();
    this.vaultRepl?.stop();
  }

  // ---------- who we are ----------

  /**
   * This replica's row, its addresses kept fresh (the link may come up later), and the machine that serves its
   * computer while another replica leads (own-node.ts).
   */
  private refreshSelf(): void {
    const id = this.identity!.id;
    const urls = this.ownUrls();
    const machineId = this.hub.ownNode.machineId() ?? null;
    const row = this.hub.db.prepare("select * from replicas where id = ?").get(id) as any;
    const nodeUrls = nodeUrlsToPublish(this.ownNodeUrls(), row ? json<string[]>(row.node_urls, []) : []);
    if (!row) {
      const max = (this.hub.db.prepare("select coalesce(max(priority), 0) as p from replicas").get() as { p: number }).p;
      this.hub.db
        .prepare("insert into replicas(id, name, public_key, urls, node_urls, priority, created_at, machine_id) values (?,?,?,?,?,?,?,?)")
        .run(id, this.identity!.name, this.identity!.publicKey, JSON.stringify(urls), JSON.stringify(nodeUrls), max + 1, nowIso(), machineId);
    } else if (row.urls !== JSON.stringify(urls) || row.node_urls !== JSON.stringify(nodeUrls) || (row.machine_id ?? null) !== machineId) {
      this.hub.db.prepare("update replicas set urls = ?, node_urls = ?, machine_id = ? where id = ?").run(JSON.stringify(urls), JSON.stringify(nodeUrls), machineId, id);
    }
  }

  /** Where replicas and phones reach this one: its device addresses (PIOMIO_DEVICE_URLS first), the link's :8443. */
  ownUrls(): string[] {
    return this.hub.phoneUrls();
  }

  /** Where machines reach this one for /node/ws and /mcp: PIOMIO_NODE_URLS, else its own machine address. */
  ownNodeUrls(): string[] {
    return this.hub.config.nodeUrls.length ? this.hub.config.nodeUrls : [this.hub.machineHubUrl()];
  }

  self(): (Replica & { priority: number }) | undefined {
    if (!this.identity) return undefined;
    const r = this.hub.db.prepare("select * from replicas where id = ?").get(this.identity.id) as any;
    return r ? rowToReplica(r) : undefined;
  }

  private loadPeers(): void {
    const rows = this.hub.db.prepare("select * from replicas where revoked = 0 and id != ?").all(this.identity!.id) as any[];
    const seen = new Set<string>();
    for (const r of rows) {
      seen.add(r.id);
      const base = rowToReplica(r);
      const p = this.peers.get(r.id);
      if (p) Object.assign(p, base);
      else this.peers.set(r.id, { ...base, online: false, lastSeen: 0, helloAt: 0, pulling: { main: false, vault: false }, current: { main: 0, vault: 0 }, filesAt: 0, filesBusy: false, upSince: 0, awaySince: 0 });
    }
    for (const id of [...this.peers.keys()]) if (!seen.has(id)) this.peers.delete(id);
  }

  private publicKeyOf = (id: string): string | undefined => {
    const r = this.hub.db.prepare("select public_key from replicas where id = ? and revoked = 0").get(id) as { public_key: string } | undefined;
    return r?.public_key;
  };

  /** The replica that signed a request to the device app, or undefined. */
  verify(method: string, path: string, body: string | Uint8Array, header: string | undefined): string | undefined {
    if (!this.identity) return undefined;
    return verifyRequest(header, method, path, body, this.publicKeyOf);
  }

  // ---------- talking to peers ----------

  private async call(p: Peer, method: string, path: string, body?: unknown, timeoutMs = 5_000): Promise<{ status: number; body: Buffer }> {
    const link = this.links.get(p.id);
    if (link && !link.closed) {
      const a = await linkCall(link, { method, path, body }, timeoutMs);
      return { status: a.status, body: a.binary ? Buffer.from(String(a.body), "base64") : Buffer.from(JSON.stringify(a.body ?? null)) };
    }
    const text = body === undefined ? "" : JSON.stringify(body);
    const urls = p.url ? [p.url, ...p.urls.filter((u) => u !== p.url)] : p.urls;
    let last: unknown;
    for (const base of urls) {
      try {
        const r = await pinnedRequest(`${base.replace(/\/$/, "")}${path}`, {
          method,
          body: text,
          fingerprint: this.hub.deviceTls().fingerprint,
          timeoutMs,
          headers: { authorization: signRequest(this.identity!, method, path, text), ...(text ? { "content-type": "application/json" } : {}) },
        });
        p.url = base;
        return r;
      } catch (e) {
        last = e;
      }
    }
    throw last ?? new Error(`no address for ${p.name}`);
  }

  private async callJson<T>(p: Peer, method: string, path: string, body?: unknown, timeoutMs?: number): Promise<T> {
    const r = await this.call(p, method, path, body, timeoutMs);
    if (r.status !== 200) throw new Error(`${p.name} ${path}: ${r.status} ${r.body.toString().slice(0, 200)}`);
    return JSON.parse(r.body.toString()) as T;
  }

  private async tick(): Promise<void> {
    if (!this.running || !this.identity) return;
    this.noticeSleep();
    this.refreshSelf();
    this.loadPeers();
    // Among other replicas, this computer serves as a machine of whichever leads (own-node.ts).
    void this.hub.ownNode.sync(this.peers.size > 0).catch((e) => console.error("[own-node]", e));
    for (const p of this.peers.values()) this.dial(p);
    await Promise.all(
      [...this.peers.values()].map(async (p) => {
        const asked = Date.now();
        try {
          p.hello = await this.callJson<Hello>(p, "GET", "/api/replica/hello", undefined, 3_000);
          p.helloAt = asked;
          p.online = true;
          p.lastSeen = Date.now();
        } catch {
          // A peer whose link is up is there, though its answers wait (behind a big one on a slow path, 2026-12-14: the
          // standby led too while the leader's link still ponged). The link's watchdog closes a dead one within two
          // pings (replica-link.ts linkPeer); without a link, its last bytes count for GONE_MS.
          if (this.linkUp(p.id)) p.online = true;
          else if (Date.now() - p.lastSeen > GONE_MS) p.online = false;
        }
      }),
    );
    const beat = Date.now();
    for (const p of this.peers.values()) Object.assign(p, awayClock(p, beat, this.startedAt));
    for (const p of this.peers.values()) {
      if (!p.online) continue;
      for (const db of ["main", "vault"] as const) if (!p.pulling[db]) void this.pullLoop(p, db);
      if (!p.filesBusy && Date.now() - p.filesAt > FILES_EVERY_MS) void this.syncFiles(p);
    }
    await this.decide();
    if (this.leads()) {
      this.askToUnlock();
      // Replicas behind this one: their Update, how one asked for goes, the chat's offer (self-update.ts).
      this.hub.updates?.replicasChanged();
    }
    // Phones and windows in the wrong place reconnect: those a standby served while it had no leader now that it reaches
    // one, and those passed on to a replica that no longer leads, as when this one took the lead.
    this.hub.realtime.closeMoved();
    // So do the machines a standby took itself while it reached no leader (server/forward.ts pipeToLeader): here they
    // run nothing, and the leader would see them offline for as long as their sockets last.
    const leader = this.leaderTarget();
    if (leader?.link && this.hub.machines.connectedHere() > 0) {
      console.log(`[cluster] ${this.identity?.name}: machines connected here go to the leader ${leader.name}`);
      this.hub.machines.closeAll();
    }
    this.emitState();
  }

  /** Long-polls a peer for entries we have not seen, as long as it answers. */
  private async pullLoop(p: Peer, db: DbName): Promise<void> {
    const repl = this.repl(db)!;
    p.pulling[db] = true;
    try {
      while (this.running && p.online) {
        const r = await this.callJson<{ entries: ReplEntry[]; more: boolean }>(p, "POST", "/api/replica/changes", { db, vector: repl.vector(), wait: 20_000 }, 30_000);
        if (r.entries.length) repl.apply(r.entries);
        if (!r.more) p.current[db] = Date.now();
      }
    } catch {
      /* it went away: the heartbeat notices */
    } finally {
      p.pulling[db] = false;
    }
  }

  private filePeer(p: Peer): FilePeer {
    return {
      changesSince: (cursor, limit) => this.callJson(p, "POST", "/api/replica/files/changes", { cursor, limit }, 30_000),
      read: async (root, path, sha) => {
        const link = this.links.get(p.id);
        if (link && !link.closed) {
          const parts: Buffer[] = [];
          let offset = 0;
          for (;;) {
            const a = await link.request<LinkAnswer>("replica.call", { method: "POST", path: "/api/replica/files/read", body: { root, path, sha, offset, length: FILE_PIECE } }, { timeoutMs: 120_000 });
            if (a.status === 404) return undefined;
            if (a.status !== 200) throw new Error(`${p.name} files/read: ${a.status}`);
            const piece = Buffer.from(String(a.body), "base64");
            parts.push(piece);
            offset += piece.length;
            if (!piece.length || offset >= (a.total ?? offset)) break;
          }
          return new Uint8Array(Buffer.concat(parts));
        }
        const r = await this.call(p, "POST", "/api/replica/files/read", { root, path, sha }, 120_000);
        if (r.status === 404) return undefined;
        if (r.status !== 200) throw new Error(`${p.name} files/read: ${r.status}`);
        return new Uint8Array(r.body);
      },
    };
  }

  private async syncFiles(p: Peer): Promise<void> {
    p.filesBusy = true;
    try {
      // A peer is named as it names itself, so both sides call a conflict copy the same.
      const r = await this.files.syncFrom(p.name, this.filePeer(p));
      if (r.pulled || r.deleted) this.markSynced("files");
    } catch (e: any) {
      console.error(`[files] ${p.name}: ${e?.message ?? e}`);
    } finally {
      p.filesAt = Date.now();
      p.filesBusy = false;
    }
  }

  // ---------- links ----------

  /** Keeps a link to a peer: dials its addresses now and then while there is none (its own dial may come first). */
  private dial(p: Peer): void {
    const l = this.links.get(p.id);
    if ((l && !l.closed) || Date.now() - (this.dialing.get(p.id) ?? 0) < 5_000) return;
    this.dialing.set(p.id, Date.now());
    void (async () => {
      for (const url of p.url ? [p.url, ...p.urls.filter((u) => u !== p.url)] : p.urls) {
        try {
          const ws = await dialLink({ url, key: this.identity!, fingerprint: this.hub.deviceTls().fingerprint });
          if (!this.running) return ws.close();
          this.attachLink(ws, p.id);
          return;
        } catch {
          /* the next address, or the peer dials us */
        }
      }
    })();
  }

  /** A peer's link that it dialed (device app, signed at the upgrade). */
  accept(ws: WebSocket, from: string): void {
    this.attachLink(ws, from);
  }

  private attachLink(ws: WebSocket, peerId: string): void {
    // Bytes on its link keep a peer seen while a hello waits behind a file's piece on a slow uplink.
    const rpc = linkPeer(ws, {
      pingMs: this.linkPingMs,
      onBytes: () => {
        const p = this.peers.get(peerId);
        if (p) p.lastSeen = Date.now();
      },
    });
    serveLink(rpc, peerId, {
      call: (from, c) => this.serveCall(from, c),
      deviceUrl: () => `https://127.0.0.1:${this.hub.config.devicePort}`,
      mainUrl: () => `http://127.0.0.1:${this.hub.config.port}`,
      consoleUrl: () => `http://127.0.0.1:${this.hub.config.consolePort}`,
      mark: () => this.mark,
      fingerprint: () => this.hub.deviceTls().fingerprint,
    });
    const old = this.links.get(peerId);
    if (!old || old.closed) this.links.set(peerId, rpc);
    rpc.onClose(() => {
      if (this.links.get(peerId) === rpc) this.links.delete(peerId);
    });
  }

  /** A link to the peer is open (its watchdog has heard it within the last two pings). */
  private linkUp(peerId: string): boolean {
    const l = this.links.get(peerId);
    return !!l && !l.closed;
  }

  /** Is this the mark this replica puts on the calls its peers send it over a link. */
  markOk(v: unknown): boolean {
    return typeof v === "string" && v.length === this.mark.length && timingSafeEqual(Buffer.from(v), Buffer.from(this.mark));
  }

  /**
   * Sends `body` to the replica that leads, at `path` (over its link when there is one). False when this one leads or
   * is no replica, no leader is online, or it answers anything but 200: the caller may try again.
   */
  async tellLeader(path: string, body: unknown): Promise<boolean> {
    if (!this.identity || this.leads()) return false;
    const p = [...this.peers.values()].find((x) => x.online && x.hello?.role === "leader");
    if (!p) return false;
    try {
      return (await this.call(p, "POST", path, body)).status === 200;
    } catch {
      return false;
    }
  }

  /** A replica's launch or wake (arrival.ts), told to the one that leads: 503 while this one cannot take it. */
  serveArrived(from: string, body: unknown): LinkAnswer {
    return this.hub.arrived(from, body) ? { status: 200, body: { ok: true } } : { status: 503, body: { error: "not taken" } };
  }

  /** The link to the leader, for forwarding the phones. */
  leaderLink(): RpcPeer | undefined {
    if (this.leads()) return undefined;
    const p = [...this.peers.values()].find((x) => x.online && x.hello?.role === "leader");
    const l = p && this.links.get(p.id);
    return l && !l.closed ? l : undefined;
  }

  /** What the device-app routes answer, for a call over a link. */
  private async serveCall(from: string, c: LinkCall): Promise<LinkAnswer> {
    const b = (c.body ?? {}) as any;
    switch (c.path) {
      case "/api/replica/hello":
        return { status: 200, body: this.hello() };
      case "/api/replica/changes":
        return { status: 200, body: await this.changes(b.db === "vault" ? "vault" : "main", b.vector ?? {}, Number(b.wait) || 0) };
      case "/api/replica/files/changes":
        return { status: 200, body: this.files.changesSince(Number(b.cursor) || 0, Math.min(Number(b.limit) || 500, 2_000)) };
      case "/api/replica/files/read": {
        // Over a link a file travels in pieces (offset, length); the last one read is kept for the next piece.
        const key = `${b.root}\n${b.path}\n${b.sha}`;
        let bytes = this.lastRead?.key === key ? this.lastRead.bytes : await this.files.read(String(b.root ?? ""), String(b.path ?? ""), String(b.sha ?? ""));
        if (!bytes) return { status: 404, body: { error: "gone" } };
        this.lastRead = { key, bytes };
        const total = bytes.length;
        if (b.length !== undefined) bytes = bytes.subarray(Number(b.offset) || 0, (Number(b.offset) || 0) + Number(b.length));
        return { status: 200, body: Buffer.from(bytes).toString("base64"), binary: true, total };
      }
      case "/api/replica/vault-key":
        this.receiveKey(from, String(b.key ?? ""));
        return { status: 200, body: { ok: true } };
      case "/api/replica/update":
        return this.serveUpdate(from, b);
      case "/api/replica/arrived":
        return this.serveArrived(from, b);
      default:
        return { status: 404, body: { error: `no ${c.path}` } };
    }
  }

  // ---------- who leads ----------

  /**
   * A sleeping computer runs nothing while its wall clock goes on (a Mac's DarkWake puts it to sleep every few minutes
   * at night): past GONE_MS another replica takes the lead. Checked at every heartbeat and hello, so the first peer to
   * ask after the wake already hears that this replica's lead went stale.
   */
  private noticeSleep(): void {
    const now = Date.now();
    const away = this.aliveAt ? now - this.aliveAt : 0;
    this.aliveAt = now;
    if (away < AWAY_MS) return;
    this.wokeAt = now;
    if (this.role === "leader" && this.peers.size) this.staleUntil = now + STALE_MS;
    console.log(`[cluster] ${this.identity?.name}: back after ${Math.round(away / 1000)} s asleep`);
  }

  private leadStale(): boolean {
    return Date.now() < this.staleUntil;
  }

  /**
   * This replica led into a sleep and has yet to hear whether another one led meanwhile: what it holds (a trigger's
   * last run) may be behind what that one wrote. Looks for the sleep now, so a caller that woke first hears of it.
   * A hub of one is never stale.
   */
  staleLead(): boolean {
    if (!this.identity) return false;
    this.noticeSleep();
    return this.leadStale();
  }

  private async decide(): Promise<void> {
    const me = this.self();
    if (!me) return;
    // A peer that is there but has not said who it is yet (its first hello waits behind a big answer): no switch until
    // it does, or this replica might lead next to a leader it cannot hear.
    if ([...this.peers.values()].some((p) => p.online && !p.hello)) return;
    const now = Date.now();
    // Pulls are long polls (20 s): one that came back with nothing more within that time means caught up.
    const fresh = (p: Peer, db: DbName) => now - p.current[db] < 25_000;
    const step = leadStep({
      me: { id: me.id, priority: me.priority },
      role: this.role,
      stale: this.leadStale(),
      handingOver: this.handingOver,
      upMs: now - this.startedAt,
      awakeMs: now - this.wokeAt,
      awakeBeforeLead: this.awakeBeforeLead,
      aheadAwayMs: this.aheadAway(me, now),
      takeoverAfter: this.takeoverAfter,
      peers: [...this.peers.values()]
        .filter((p) => p.online && p.hello)
        .map((p) => ({ id: p.id, priority: p.priority, role: p.hello!.role, stale: !!p.hello!.stale, wantLead: p.hello!.wantLead, caughtUp: fresh(p, "main") && fresh(p, "vault") })),
    });
    if (step.do === "standby") await this.switchTo("standby", step.why, step.stale ? { stale: true } : {});
    else if (step.do === "lead") await this.switchTo("leader", step.why);
    else if (step.do === "handOver") void this.handOver();
    else if (step.wantLead !== undefined) this.wantLead = step.wantLead;
  }

  /** How long the replicas ahead of this one that do not answer have been away: the shortest of them. */
  private aheadAway(me: { id: string; priority: number }, now: number): number | undefined {
    const away = [...this.peers.values()].filter((p) => !p.online && ahead(p, me)).map((p) => now - (p.awaySince || this.startedAt));
    return away.length ? Math.min(...away) : undefined;
  }

  /**
   * Makes a replica the primary one: it goes to the front of the order (its priority below every other's), so it leads
   * whenever it is up. If another replica leads now, it hands over once the primary has caught up and its turns are done.
   */
  setPrimary(idOrName: string): { id: string; name: string; changed: boolean } {
    if (!this.identity) throw new LocalizedError("cluster.none", undefined, 409);
    const rows = this.hub.db.prepare("select id, name, priority from replicas where revoked = 0").all() as { id: string; name: string; priority: number }[];
    const want = idOrName.trim();
    const r = rows.find((x) => x.id === want) ?? rows.find((x) => x.name.toLowerCase() === want.toLowerCase());
    if (!r) throw new LocalizedError("cluster.noReplica", { replica: want }, 404);
    const first = rows.reduce((a, b) => (ahead(b, a) ? b : a));
    if (first.id === r.id) return { id: r.id, name: r.name, changed: false };
    // One row changes: the others keep their order behind it.
    this.hub.db.prepare("update replicas set priority = ? where id = ?").run(Math.min(...rows.map((x) => x.priority)) - 1, r.id);
    this.hub.audit.append("user", "replica.primary", r.id, { name: r.name, before: first.id });
    this.loadPeers();
    this.emitState(true);
    return { id: r.id, name: r.name, changed: true };
  }

  /** The leader steps down for a better replica once its turns are done (at most DRAIN_MS). */
  private async handOver(): Promise<void> {
    this.handingOver = true;
    try {
      const until = Date.now() + DRAIN_MS;
      while (this.hub.runner.busyTurns() > 0 && Date.now() < until && this.role === "leader") await new Promise((r) => setTimeout(r, 1_000));
      if (this.role === "leader") await this.switchTo("standby", "handing the lead to a replica ahead of this one");
    } finally {
      this.handingOver = false;
    }
  }

  private switchTo(role: Role, why: string, o: { stale?: boolean } = {}): Promise<void> {
    const next = this.switching.then(async () => {
      if (this.role === role || !this.running) return;
      console.log(`[cluster] ${this.identity?.name}: ${role} (${why})`);
      this.role = role;
      this.wantLead = false;
      this.staleUntil = 0;
      if (role === "leader") {
        await this.hub.lead();
        this.asked.clear();
      } else await this.hub.standby(o);
      this.hub.audit.append("core", `cluster.${role}`, this.identity?.id ?? "", { why });
      this.emitState(true);
    });
    this.switching = next.catch((e) => console.error("[cluster] switch failed", e));
    return this.switching;
  }

  /**
   * When this replica leads but is not the primary: the machine that serves the primary's computer (replicas.machine_id),
   * which "this computer" in agents' brains means (homeRefs). Undefined on the primary, in a hub of one, or when the
   * primary has no machine of its own.
   */
  homeMachine(): string | undefined {
    if (!this.identity) return undefined;
    const p = this.hub.db.prepare("select id, machine_id from replicas where revoked = 0 order by priority, id limit 1").get() as { id: string; machine_id: string | null } | undefined;
    return p && p.id !== this.identity.id && p.machine_id ? p.machine_id : undefined;
  }

  /** The leader to forward clients to, when this replica is standby (`webUi`, `console`: it takes this replica's web UI, its console too). */
  leaderTarget(): { url?: string; name: string; link?: RpcPeer; webUi?: boolean; console?: boolean } | undefined {
    if (this.leads()) return undefined;
    const p = [...this.peers.values()].find((x) => x.online && x.hello?.role === "leader");
    if (!p) return undefined;
    const link = this.links.get(p.id);
    return {
      name: p.name,
      ...(p.url ? { url: p.url } : {}),
      ...(link && !link.closed ? { link } : {}),
      ...(p.hello?.webUi ? { webUi: true } : {}),
      ...(p.hello?.console ? { console: true } : {}),
    };
  }

  // ---------- the vault on other replicas ----------

  /** A sealed replica gets one card in the assistant's dialog; the tap hands it the data key. */
  private askToUnlock(): void {
    if (this.hub.vault.state() !== "unlocked") return;
    const pending = this.hub.approvals.list(["pending"], 200).filter((a) => a.tool === "replica_unlock");
    // Cards from before a restart of this replica: it waits for them again.
    for (const a of pending) this.waitUnlock(a.id, String((a.input as any)?.replica ?? ""));
    for (const p of this.peers.values()) {
      if (!p.online || !p.hello?.sealed || this.asked.has(p.id)) continue;
      this.asked.add(p.id);
      if (pending.some((a) => (a.input as any)?.replica === p.id)) continue;
      const agentId = this.hub.settings.get().defaultAgent;
      // The person's "always allow" on an earlier card for this replica: no card, the key goes at once.
      const rule = this.hub.rules.list().find((r) => r.decision === "allow" && ruleMatches(r, "replica_unlock", agentId, { replica: p.id }));
      if (rule) {
        this.hub.audit.append("core", "replica.unlock", p.id, { ruleId: rule.id });
        void this.unlockPeer(p.id).catch((e: any) => {
          this.asked.delete(p.id);
          console.log(`[cluster] could not unlock ${p.name}: ${e?.message ?? e}`);
        });
        continue;
      }
      const conv = this.hub.store.agentConversation(agentId);
      const a = this.hub.approvals.create({
        sessionId: "cluster",
        conversationId: conv.id,
        agentId,
        tool: "replica_unlock",
        input: { replica: p.id },
        summary: t("cluster.unlockAsk", { name: p.name }),
        effect: "external",
        tainted: false,
      });
      this.waitUnlock(a.id, p.id);
    }
  }

  private waiting = new Set<string>();

  /** The card's tap: the key goes to that replica, and the card says it was done (no agent turn for it). */
  private waitUnlock(approvalId: string, replicaId: string): void {
    if (this.waiting.has(approvalId)) return;
    this.waiting.add(approvalId);
    void this.hub.approvals.wait(approvalId, 7 * 24 * 3600_000).then(async (d) => {
      this.waiting.delete(approvalId);
      if (d !== "approved") return;
      try {
        const name = await this.unlockPeer(replicaId);
        this.hub.approvals.markExecuted(approvalId, { content: [{ type: "text", text: `The vault on ${name} is unlocked.` }] });
      } catch (e: any) {
        this.hub.approvals.markExecuted(approvalId, { content: [{ type: "text", text: e?.message ?? String(e) }], isError: true });
      }
    });
  }

  /** Hands a sealed replica the data key (after the person's tap). */
  async unlockPeer(idOrName: string): Promise<string> {
    const p = [...this.peers.values()].find((x) => x.id === idOrName || x.name === idOrName);
    if (!p) throw new Error(`No replica ${idOrName}`);
    if (this.hub.vault.state() !== "unlocked") throw new Error("This replica's vault is locked too: unlock it first");
    await this.callJson(p, "POST", "/api/replica/vault-key", { key: this.hub.vault.exportKey() });
    this.asked.delete(p.id);
    return p.name;
  }

  // ---------- updates of the replicas ----------

  /**
   * Another replica (the leader) asks this one to update itself to its version (replica.update). This hub fetches and
   * checks that release itself (self-update.ts updateTo), never an older one: the leader sends no code. Answers once
   * the update is under way; the hellos then say how it goes.
   */
  async serveUpdate(from: string, body: { version?: unknown }): Promise<LinkAnswer> {
    const version = String(body?.version ?? "");
    try {
      const r = await this.hub.updates.updateTo(version);
      this.hub.audit.append(`replica:${from}`, "replica.update", this.identity?.id ?? "", { from: this.hub.config.version, to: r.version });
      return { status: 200, body: r };
    } catch (e: any) {
      if (e instanceof UpdateError) return { status: 409, body: { reason: e.reason, ...(e.version ? { version: e.version } : {}) } };
      return { status: 500, body: { error: String(e?.message ?? e) } };
    }
  }

  /** Asks a replica to update itself to `version` (self-update.ts askReplica); its refusal comes back as an UpdateError. */
  async askUpdate(id: string, version: string): Promise<{ version: string }> {
    const p = this.peers.get(id);
    if (!p) throw new UpdateError("unknown");
    if (!p.online) throw new UpdateError("offline");
    const r = await this.call(p, "POST", "/api/replica/update", { version }, 120_000);
    let body: any;
    try {
      body = JSON.parse(r.body.toString() || "null");
    } catch {
      body = undefined;
    }
    if (r.status === 409 && body?.reason) throw new UpdateError(body.reason as UpdateRefusal, body.version);
    // A replica from before this call answers 404.
    if (r.status === 404) throw new UpdateError("replicaOld", p.hello?.version);
    if (r.status !== 200) throw new Error(`${p.name}: ${body?.error ?? r.status}`);
    this.hub.audit.append("user", "replica.update.ask", id, { name: p.name, to: version });
    return { version: String(body?.version ?? version) };
  }

  /**
   * The other replicas as their last hellos say: versions, how each updates, its own update (self-update.ts). Only the
   * leader updates replicas: a standby (its own copy shown while the leader is away) sees none.
   */
  replicaPeers(): ReplicaPeer[] {
    if (!this.identity || !this.leads()) return [];
    return [...this.peers.values()].map((p) => ({
      id: p.id,
      name: p.name,
      online: p.online,
      heardAt: p.helloAt,
      ...(p.hello?.version ? { version: p.hello.version } : {}),
      ...(p.hello?.updates ? { updates: p.hello.updates } : {}),
      ...(p.hello?.update ? { update: p.hello.update } : {}),
    }));
  }

  // ---------- what peers ask of us (device app routes) ----------

  hello(): Hello {
    this.noticeSleep();
    const me = this.self();
    return {
      id: this.identity!.id,
      name: this.identity!.name,
      role: this.role,
      priority: me?.priority ?? 99,
      sealed: this.hub.vault.state() !== "unlocked",
      wantLead: this.wantLead,
      stale: this.leadStale(),
      vectors: { main: this.main!.vector(), vault: this.vaultRepl!.vector() },
      version: this.hub.config.version,
      webUi: true,
      console: true,
      updates: this.hub.updates?.kind ?? "none",
      ...(this.hub.updates ? { update: this.hub.updates.selfState() } : {}),
    };
  }

  async changes(db: DbName, vector: Vector, waitMs: number): Promise<{ entries: ReplEntry[]; more: boolean }> {
    const repl = this.repl(db);
    if (!repl) throw new Error(`unknown database ${db}`);
    repl.drain();
    let r = repl.changesSince(vector ?? {}, 500, CHANGES_BYTES);
    if (!r.entries.length && waitMs > 0 && (await repl.waitForChanges(vector ?? {}, Math.min(waitMs, 25_000)))) r = repl.changesSince(vector ?? {}, 500, CHANGES_BYTES);
    return r;
  }

  receiveKey(from: string, key: string): void {
    if (this.hub.vault.state() === "unlocked") return;
    this.hub.vault.unlockWithKey(key);
    this.hub.audit.append(`replica:${from}`, "vault.unlock.replica", this.identity?.id ?? "");
  }

  // ---------- joining ----------

  /** An invite for a new replica; this hub becomes a cluster (of one, so far) if it was not. */
  invite(): { link: string; code: string } {
    if (!this.identity) {
      const id = newId("rep_");
      this.identity = { ...newReplicaKey(id), name: this.hub.config.replicaName };
      mkdirSync(join(this.hub.config.dataDir, "replica"), { recursive: true, mode: 0o700 });
      writeFileSync(this.identityFile(), JSON.stringify(this.identity), { mode: 0o600 });
      this.install();
      this.main!.start(250);
      this.vaultRepl!.start(250);
      this.refreshSelf();
      this.role = "leader";
      this.startedAt = Date.now();
      const t = setInterval(() => void this.tick().catch((e) => console.error("[cluster]", e)), HEARTBEAT_MS);
      t.unref();
      this.timers.push(t);
    }
    const { code } = this.hub.invites.create("replica", REPLICA_INVITE_TTL);
    return { code, link: replicaLink(code, this.ownUrls(), this.hub.deviceTls().fingerprint) };
  }

  /** A new replica with an invite: its row, and a snapshot of everything to start from. */
  join(p: { code: string; publicKey: string; name: string; urls: string[]; nodeUrls: string[] }): JoinSnapshot {
    if (!this.identity) throw new Error("This hub has no cluster yet");
    const pub = Buffer.from(String(p.publicKey ?? ""), "base64url");
    if (pub.length !== 32) throw new Error("bad public key");
    let id = newId("rep_");
    // Only an invite made for a replica (invites.ts): one for a computer or a phone is not a way to the hub's data.
    if (this.hub.invites.consume(p.code, `replica:${id}`, "replica")) {
      const max = (this.hub.db.prepare("select coalesce(max(priority), 0) as p from replicas").get() as { p: number }).p;
      this.hub.db
        .prepare("insert into replicas(id, name, public_key, urls, node_urls, priority, created_at) values (?,?,?,?,?,?,?)")
        .run(id, String(p.name || "replica").slice(0, 40), p.publicKey, JSON.stringify(p.urls ?? []), JSON.stringify(p.nodeUrls ?? []), max + 1, nowIso());
      this.hub.audit.append("user", "replica.join", id, { name: p.name });
    } else {
      // The same machine again (its answer was lost on the way): the snapshot once more, for the key that joined with
      // this very invite. The key alone is not enough: it is public.
      const again = this.hub.db
        .prepare("select id from replicas where public_key = ? and revoked = 0 and created_at > ?")
        .get(p.publicKey, new Date(Date.now() - 15 * 60_000).toISOString()) as { id: string } | undefined;
      if (!again || this.hub.invites.usedBy(p.code) !== `replica:${again.id}`) throw new Error("The invite has expired or was already used");
      id = again.id;
    }
    this.main!.drain();
    this.vaultRepl!.drain();
    const dir = join(tmpdir(), `piomio-join-${id}`);
    mkdirSync(dir, { recursive: true });
    try {
      this.main!.snapshot(join(dir, "piomio.db"));
      this.vaultRepl!.snapshot(join(dir, "vault.db"));
      const tls = this.hub.deviceTls();
      return {
        id,
        db: readFileSync(join(dir, "piomio.db")).toString("base64"),
        vault: readFileSync(join(dir, "vault.db")).toString("base64"),
        tls: { key: tls.key, cert: tls.cert },
      };
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }

  /** A replica leaves the cluster for good (its key no longer signs anything here). */
  remove(idOrName: string): string {
    const r = this.hub.db.prepare("select id, name from replicas where (id = ? or name = ?) and revoked = 0").get(idOrName, idOrName) as { id: string; name: string } | undefined;
    if (!r) throw new Error(`No replica ${idOrName}`);
    if (r.id === this.identity?.id) throw new Error("This replica cannot remove itself");
    this.hub.db.prepare("update replicas set revoked = 1 where id = ?").run(r.id);
    this.links.get(r.id)?.close();
    this.links.delete(r.id);
    this.peers.delete(r.id);
    this.hub.audit.append("user", "replica.remove", r.id, { name: r.name });
    this.emitState(true);
    return r.name;
  }

  // ---------- what the apps see ----------

  states(): ReplicaState[] {
    if (!this.identity) return [];
    const me = this.self();
    const out: ReplicaState[] = [];
    if (me) out.push({ ...me, self: true, online: true, role: this.role, sealed: this.hub.vault.state() !== "unlocked", version: this.hub.config.version });
    for (const p of this.peers.values()) {
      out.push({
        id: p.id,
        name: p.name,
        urls: p.urls,
        priority: p.priority,
        createdAt: p.createdAt,
        self: false,
        online: p.online,
        role: p.online ? (p.hello?.role ?? "unknown") : "unknown",
        sealed: !!p.hello?.sealed,
        ...(p.lastSeen ? { lastSeenAt: new Date(p.lastSeen).toISOString() } : {}),
        ...(p.hello?.version ? { version: p.hello.version } : {}),
        // Behind this hub, from the leader: Update (or "Updating…") on its row in Machines.
        ...(this.leads() ? (this.hub.updates?.offerFor(p.id) ?? {}) : {}),
      });
    }
    out.sort((a, b) => (ahead(a, b) ? -1 : 1));
    if (out[0]) out[0].primary = true;
    return out;
  }

  /**
   * Every replica's device addresses: the leader's first, then the primary's, then the others in order (phones keep the
   * list and take the first that answers).
   */
  phoneUrls(own: string[]): string[] {
    if (!this.identity) return own;
    const me = this.self();
    const all = [
      { id: this.identity.id, priority: me?.priority ?? Number.MAX_SAFE_INTEGER, leads: this.leads(), urls: own },
      ...[...this.peers.values()].map((p) => ({ id: p.id, priority: p.priority, leads: p.online && p.hello?.role === "leader", urls: p.urls })),
    ];
    all.sort((a, b) => Number(b.leads) - Number(a.leads) || (ahead(a, b) ? -1 : 1));
    return [...new Set(all.flatMap((x) => x.urls))];
  }

  /** Every replica's address for machines (node.setup), this one's first. */
  /**
   * Every replica's address for machines, this replica's first, and whose each one is: a machine skips the addresses
   * of the hub it already reaches at another one (node daemon.ts), which would only fight its first link (4409, then
   * each replacing the other) or fail for ever on a name its computer cannot resolve.
   */
  nodeUrls(): string[] {
    return Object.keys(this.nodeUrlOwners());
  }

  nodeUrlOwners(): Record<string, string> {
    if (!this.identity) return {};
    const rows = this.hub.db.prepare("select id, node_urls from replicas where revoked = 0 order by priority").all() as any[];
    return nodeUrlsFor(rows.map((r) => ({ id: r.id, nodeUrls: json<string[]>(r.node_urls, []) })), this.identity.id);
  }

  private emitState(force = false): void {
    const s = this.states();
    const key = JSON.stringify(s.map((x) => [x.id, x.online, x.role, x.sealed, x.priority, x.version, x.update, x.updating]));
    if (!force && key === this.lastState) return;
    this.lastState = key;
    this.hub.bus.emit("cluster.updated", s);
  }

  private onApplied(entries: ReplEntry[]): void {
    for (const e of entries) this.synced.add(e.tbl);
    if (entries.some((e) => e.tbl === "vault_items" || e.tbl === "vault_meta")) this.hub.vault.refreshRedactor();
    if (entries.some((e) => e.tbl === "machine_settings") && this.leads()) {
      for (const e of entries) if (e.tbl === "machine_settings") this.hub.bus.emit("machine.setup", { machineId: String(e.pk[0]) });
    }
    this.flushSynced();
  }

  private markSynced(what: string): void {
    this.synced.add(what);
    this.flushSynced();
  }

  /** Open apps re-read what they show, at most once a second. */
  private flushSynced(): void {
    if (this.syncedTimer) return;
    this.syncedTimer = setTimeout(() => {
      this.syncedTimer = undefined;
      const tables = [...this.synced];
      this.synced.clear();
      if (tables.length) this.hub.bus.emit("replica.synced", { tables });
    }, 1_000);
    this.syncedTimer.unref();
  }
}

export interface JoinSnapshot {
  id: string;
  /** base64 of the databases (VACUUM INTO copies). */
  db: string;
  vault: string;
  tls: { key: string; cert: string };
}

/**
 * `piomio replica join <link>` on the new machine, before its hub runs: makes its key, joins through the inviter and
 * writes the data dir to start from. The hub then starts as a standby and catches up.
 */
export async function joinCluster(o: { dataDir: string; link: string; name: string; urls: string[]; nodeUrls: string[]; force?: boolean }): Promise<{ id: string }> {
  const { code, urls, fingerprint } = parseReplicaLink(o.link);
  if (existsSync(join(o.dataDir, "piomio.db")) && !o.force) throw new Error(`${o.dataDir} already holds a hub; use --force to replace it`);
  const tmpKey = newReplicaKey("pending");
  const body = JSON.stringify({ code, publicKey: tmpKey.publicKey, name: o.name, urls: o.urls, nodeUrls: o.nodeUrls });
  let snap: JoinSnapshot | undefined;
  let last: unknown;
  for (const base of urls) {
    try {
      const r = await pinnedRequest(`${base.replace(/\/$/, "")}/api/replica/join`, { method: "POST", body, fingerprint, timeoutMs: 300_000, headers: { "content-type": "application/json" } });
      if (r.status !== 200) throw new Error(`${base}: ${r.status} ${r.body.toString().slice(0, 300)}`);
      snap = JSON.parse(r.body.toString()) as JoinSnapshot;
      break;
    } catch (e) {
      last = e;
    }
  }
  if (!snap) throw last ?? new Error("no address answered");
  mkdirSync(join(o.dataDir, "replica"), { recursive: true, mode: 0o700 });
  mkdirSync(join(o.dataDir, "devices"), { recursive: true, mode: 0o700 });
  for (const f of ["piomio.db", "piomio.db-wal", "piomio.db-shm", "vault.db", "vault.db-wal", "vault.db-shm"]) rmSync(join(o.dataDir, f), { force: true });
  writeFileSync(join(o.dataDir, "piomio.db"), Buffer.from(snap.db, "base64"), { mode: 0o600 });
  writeFileSync(join(o.dataDir, "vault.db"), Buffer.from(snap.vault, "base64"), { mode: 0o600 });
  writeFileSync(join(o.dataDir, "devices", "tls-key.pem"), snap.tls.key, { mode: 0o600 });
  writeFileSync(join(o.dataDir, "devices", "tls-cert.pem"), snap.tls.cert, { mode: 0o644 });
  const identity: Identity = { ...tmpKey, id: snap.id, name: o.name };
  writeFileSync(join(o.dataDir, "replica", "identity.json"), JSON.stringify(identity), { mode: 0o600 });
  return { id: snap.id };
}

/**
 * `piomio replica invite` from the hub's own machine, the hub running or not: this hub gets its replica identity (if it
 * has none) and a one-time invite. A running hub that had no identity starts acting as a replica after a restart.
 */
export function localInvite(o: { dataDir: string; db: import("./db.ts").Db; invites: { create(kind: "replica", ttlMs: number): { code: string } }; name: string; urls: string[]; nodeUrls: string[]; fingerprint: string }): { link: string; created: boolean } {
  const file = join(o.dataDir, "replica", "identity.json");
  let created = false;
  let identity: Identity;
  if (existsSync(file)) identity = JSON.parse(readFileSync(file, "utf8")) as Identity;
  else {
    identity = { ...newReplicaKey(newId("rep_")), name: o.name.slice(0, 40) };
    mkdirSync(join(o.dataDir, "replica"), { recursive: true, mode: 0o700 });
    writeFileSync(file, JSON.stringify(identity), { mode: 0o600 });
    created = true;
  }
  const row = o.db.prepare("select id from replicas where id = ?").get(identity.id);
  if (!row) {
    const max = (o.db.prepare("select coalesce(max(priority), 0) as p from replicas").get() as { p: number }).p;
    o.db
      .prepare("insert into replicas(id, name, public_key, urls, node_urls, priority, created_at) values (?,?,?,?,?,?,?)")
      .run(identity.id, identity.name, identity.publicKey, JSON.stringify(o.urls), JSON.stringify(o.nodeUrls), max + 1, nowIso());
  } else if (o.urls.length) {
    o.db.prepare("update replicas set urls = ?, node_urls = ? where id = ?").run(JSON.stringify(o.urls), JSON.stringify(o.nodeUrls), identity.id);
  }
  const { code } = o.invites.create("replica", REPLICA_INVITE_TTL);
  return { link: replicaLink(code, o.urls, o.fingerprint), created };
}
