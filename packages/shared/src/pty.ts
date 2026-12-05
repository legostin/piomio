// Client of piomio-pty (packages/pty), the helper that owns a computer's terminals so they outlive the hub and node.
// JSON lines over a Unix socket: requests {id, method, params} → {id, result} | {id, error}; events {event, sid, …}.
// Used by the hub for its own computer (core/src/terminals.ts) and by the node on paired ones (node/src/terminals.ts).

import { spawn } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createConnection, type Socket } from "node:net";
import { dirname, join } from "node:path";

export interface PtyOpen {
  sid: string;
  argv: string[];
  cwd: string;
  env: Record<string, string>;
  cols: number;
  rows: number;
}

export interface PtyInfo {
  sid: string;
  pid: number;
  running: boolean;
  exitCode?: number;
}

export interface PtyConnectOptions {
  bin: string;
  socket: string;
  tokenFile: string;
  startTimeoutMs?: number;
  /** How long a helper this call starts stays up with no session and no connection (default 10 min). */
  idleMs?: number;
}

/** Where the helper's socket goes for a state folder: inside it, or a short /tmp path when that would be too long. */
export function ptySocketPath(dir: string): string {
  const inside = join(dir, "pty.sock");
  if (inside.length <= 100) return inside;
  return join("/tmp", `piomio-pty-${createHash("sha256").update(dir).digest("hex").slice(0, 16)}.sock`);
}

export interface PtyAttached {
  scrollback: Uint8Array;
  end: number;
}

/** The part of a data event a viewer that joined with scrollback up to `end` has not seen; undefined: none of it. */
export function joinScrollback(data: Uint8Array, at: number, end: number): Uint8Array | undefined {
  if (at + data.length <= end) return undefined;
  return at >= end ? data : data.subarray(end - at);
}

/** What the hub and the node use of PtyClient (tests fake it). */
export type PtyLike = Pick<PtyClient, "open" | "write" | "resize" | "kill" | "list" | "attach" | "detach" | "onData" | "onExit" | "onClose" | "isClosed" | "close">;

type Pending = { resolve(v: unknown): void; reject(e: Error): void };

export class PtyClient {
  private sock: Socket;
  private nextId = 0;
  private pending = new Map<number, Pending>();
  private dataFns = new Set<(sid: string, data: Uint8Array, at: number) => void>();
  private exitFns = new Set<(sid: string, code: number) => void>();
  private closeFns = new Set<() => void>();
  private buf = "";
  private closed = false;

  private constructor(sock: Socket) {
    this.sock = sock;
    sock.setEncoding("utf8");
    sock.on("data", (chunk: string) => this.read(chunk));
    sock.on("close", () => this.gone(new Error("piomio-pty connection closed")));
    sock.on("error", (e) => this.gone(e));
  }

  /** Connects to the computer's helper, starting it (with a fresh token) when none answers. */
  static async connect(o: PtyConnectOptions): Promise<PtyClient> {
    const existing = existsSync(o.tokenFile) ? readFileSync(o.tokenFile, "utf8").trim() : "";
    if (existing) {
      const c = await PtyClient.tryConnect(o.socket, existing);
      if (c) return c;
    }
    const token = randomBytes(32).toString("hex");
    mkdirSync(dirname(o.tokenFile), { recursive: true });
    writeFileSync(o.tokenFile, token + "\n", { mode: 0o600 });
    chmodSync(o.tokenFile, 0o600);
    const args = ["serve", "--socket", o.socket, "--token-file", o.tokenFile];
    if (o.idleMs) args.push("--idle", `${Math.max(1, Math.round(o.idleMs))}ms`);
    // The hub's own settings and secrets (PIOMIO_*: the computer-use token, the vault passphrase file…) stay out of the
    // helper, which lays each session's env over its own: a session gets only what is passed to it.
    const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith("PIOMIO_")));
    const child = spawn(o.bin, args, { detached: true, stdio: "ignore", env });
    child.on("error", () => {});
    child.unref();
    const deadline = Date.now() + (o.startTimeoutMs ?? 5000);
    for (;;) {
      const c = await PtyClient.tryConnect(o.socket, token);
      if (c) return c;
      if (Date.now() > deadline || child.exitCode !== null) throw new Error(`piomio-pty did not start (${o.bin})`);
      await new Promise((r) => setTimeout(r, 50));
    }
  }

  private static tryConnect(socket: string, token: string): Promise<PtyClient | undefined> {
    return new Promise((resolve) => {
      const sock = createConnection(socket);
      const fail = () => {
        sock.destroy();
        resolve(undefined);
      };
      sock.once("error", fail);
      sock.once("connect", () => {
        sock.off("error", fail);
        const c = new PtyClient(sock);
        c.call("hello", { token }).then(
          () => resolve(c),
          () => {
            c.close();
            resolve(undefined);
          },
        );
      });
    });
  }

  private read(chunk: string): void {
    this.buf += chunk;
    let nl: number;
    while ((nl = this.buf.indexOf("\n")) >= 0) {
      const line = this.buf.slice(0, nl);
      this.buf = this.buf.slice(nl + 1);
      if (!line.trim()) continue;
      let m: { id?: number; result?: unknown; error?: string; event?: string; sid?: string; data?: string; at?: number; code?: number };
      try {
        m = JSON.parse(line);
      } catch {
        continue;
      }
      if (typeof m.id === "number") {
        const p = this.pending.get(m.id);
        if (!p) continue;
        this.pending.delete(m.id);
        if (m.error) p.reject(new Error(m.error));
        else p.resolve(m.result);
      } else if (m.event === "data" && m.sid && m.data) {
        const bytes = new Uint8Array(Buffer.from(m.data, "base64"));
        for (const fn of this.dataFns) fn(m.sid, bytes, m.at ?? 0);
      } else if (m.event === "exit" && m.sid) {
        for (const fn of this.exitFns) fn(m.sid, m.code ?? -1);
      }
    }
  }

  private gone(e: Error): void {
    if (this.closed) return;
    this.closed = true;
    for (const p of this.pending.values()) p.reject(e);
    this.pending.clear();
    for (const fn of this.closeFns) fn();
  }

  private call<T>(method: string, params: Record<string, unknown> = {}): Promise<T> {
    if (this.closed) return Promise.reject(new Error("piomio-pty connection closed"));
    const id = ++this.nextId;
    return new Promise<T>((resolve, reject) => {
      this.pending.set(id, { resolve: resolve as (v: unknown) => void, reject });
      this.sock.write(JSON.stringify({ id, method, params }) + "\n");
    });
  }

  get isClosed(): boolean {
    return this.closed;
  }

  open(o: PtyOpen): Promise<{ pid: number }> {
    return this.call("open", { ...o });
  }

  async write(sid: string, data: Uint8Array): Promise<void> {
    await this.call("write", { sid, data: Buffer.from(data).toString("base64") });
  }

  async resize(sid: string, cols: number, rows: number): Promise<void> {
    await this.call("resize", { sid, cols, rows });
  }

  async kill(sid: string, signal: "INT" | "TERM" | "KILL" = "TERM"): Promise<void> {
    await this.call("kill", { sid, signal });
  }

  list(): Promise<PtyInfo[]> {
    return this.call("list");
  }

  /** The terminal's recent output, and from now on its data events here. `end`: the offset just past the scrollback;
   *  a data event whose bytes start before it repeats what the scrollback holds (see joinScrollback). */
  async attach(sid: string): Promise<PtyAttached> {
    const r = await this.call<{ scrollback: string; end?: number }>("attach", { sid });
    const scrollback = new Uint8Array(Buffer.from(r.scrollback ?? "", "base64"));
    return { scrollback, end: r.end ?? scrollback.length };
  }

  async detach(sid: string): Promise<void> {
    await this.call("detach", { sid });
  }

  /** `at`: the offset of the first byte in the terminal's whole output. */
  onData(fn: (sid: string, data: Uint8Array, at: number) => void): () => void {
    this.dataFns.add(fn);
    return () => this.dataFns.delete(fn);
  }

  onExit(fn: (sid: string, code: number) => void): () => void {
    this.exitFns.add(fn);
    return () => this.exitFns.delete(fn);
  }

  /** Called once when the connection to the helper is lost (not after close()). */
  onClose(fn: () => void): () => void {
    this.closeFns.add(fn);
    return () => this.closeFns.delete(fn);
  }

  /** Drops this connection; the helper and its sessions keep running. */
  close(): void {
    this.closed = true;
    for (const p of this.pending.values()) p.reject(new Error("piomio-pty connection closed"));
    this.pending.clear();
    this.sock.destroy();
  }
}
