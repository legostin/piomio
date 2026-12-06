// Terminals on the person's computers: PTYs kept by piomio-pty (packages/pty), so they outlive this hub. On the hub's
// own computer the hub talks to its helper; on a paired computer it goes through that computer's node (pty.*).
// "agent" terminals run a project task's CLI session; "shell" ones are the person's shell tabs and need commands on
// that computer (policy.exec.enabled on a node, the hubCommands setting here). Each viewer (a socket of the UI) gets
// the scrollback and then live output, joined at the right byte by the helper's offsets.

import type { MachineInfo, TerminalInfo } from "@piomio/shared";
import { newId, nowIso } from "@piomio/shared";
import { joinScrollback, type PtyLike } from "@piomio/shared/pty";
import type { Db } from "./db.ts";
import type { EventBus } from "./bus.ts";
import { LocalizedError } from "./i18n.ts";

/** What Terminals needs of the machines (MachineHub in app.ts; fakes in tests). */
export interface TerminalMachines {
  /** The hub's own computer as agents name it ("local", or its replica id). */
  here(): string;
  canonical(id: string): string;
  info(id: string): MachineInfo | undefined;
  isOnline(id: string): boolean;
  call<T>(machine: string, method: string, params: unknown, timeoutMs?: number): Promise<T>;
  /** A computer's name for people. */
  name?(id: string): string | undefined;
}

export interface TerminalViewer {
  send(data: Uint8Array): void;
  state(s: TerminalInfo["status"]): void;
  /** The screen starts over: the scrollback follows again (its computer came back). */
  reset?(): void;
}

export interface TerminalOpen {
  machine: string;
  kind: "agent" | "shell";
  argv: string[];
  cwd: string;
  env: Record<string, string>;
  title: string;
  taskId?: string;
  projectId?: string;
  cols?: number;
  rows?: number;
  /** An agent on a paired computer: what its node builds the command line from (pty.openAgent); argv is unused there. */
  launch?: Record<string, unknown>;
}

interface Row {
  id: string;
  machine: string;
  kind: string;
  task_id: string | null;
  project_id: string | null;
  title: string;
  status: string;
  exit_code: number | null;
  cli_session: string | null;
  created_at: string;
  updated_at: string;
}

interface Watch {
  v: TerminalViewer;
  ready: boolean;
  end: number;
  queue: Array<{ data: Uint8Array; at: number }>;
}

const toInfo = (r: Row): TerminalInfo => ({
  id: r.id,
  machine: r.machine,
  kind: r.kind === "shell" ? "shell" : "agent",
  ...(r.task_id ? { taskId: r.task_id } : {}),
  ...(r.project_id ? { projectId: r.project_id } : {}),
  title: r.title,
  status: r.status === "exited" ? "exited" : r.status === "unreachable" ? "unreachable" : "running",
  ...(r.exit_code !== null ? { exitCode: r.exit_code } : {}),
  createdAt: r.created_at,
  updatedAt: r.updated_at,
});

const b64 = (d: Uint8Array) => Buffer.from(d).toString("base64");
const unb64 = (s: unknown) => new Uint8Array(Buffer.from(typeof s === "string" ? s : "", "base64"));

export class Terminals {
  private readonly d: { db: Db; bus: EventBus; machines: TerminalMachines; localPty: () => Promise<PtyLike>; hubCommands: () => boolean };
  private watchers = new Map<string, Set<Watch>>();
  private wired: PtyLike | undefined;

  constructor(d: { db: Db; bus: EventBus; machines: TerminalMachines; localPty: () => Promise<PtyLike>; hubCommands: () => boolean }) {
    this.d = d;
  }

  private row(id: string): Row | undefined {
    return this.d.db.prepare("select * from terminals where id = ?").get(id) as Row | undefined;
  }

  get(id: string): TerminalInfo | undefined {
    const r = this.row(id);
    return r ? toInfo(r) : undefined;
  }

  list(f: { taskId?: string; projectId?: string } = {}): TerminalInfo[] {
    const rows = this.d.db.prepare("select * from terminals order by created_at").all() as unknown as Row[];
    return rows.filter((r) => (!f.taskId || r.task_id === f.taskId) && (!f.projectId || r.project_id === f.projectId)).map(toInfo);
  }

  /** The CLI's own session id (Claude Code's), to resume it if its terminal is gone. */
  cliSession(id: string): string | undefined {
    return this.row(id)?.cli_session ?? undefined;
  }

  setCliSession(id: string, cliSession: string): void {
    this.d.db.prepare("update terminals set cli_session = ?, updated_at = ? where id = ?").run(cliSession, nowIso(), id);
  }

  private isLocal(machine: string): boolean {
    return this.d.machines.canonical(machine) === this.d.machines.here();
  }

  private computerName(machine: string): string {
    return this.d.machines.name?.(machine) ?? machine;
  }

  /** The hub's own helper, wired to this registry once per connection. */
  private async local(): Promise<PtyLike> {
    const p = await this.d.localPty();
    if (p !== this.wired) {
      this.wired = p;
      p.onData((sid, data, at) => this.deliver(sid, data, at));
      p.onExit((sid, code) => this.exited(sid, code));
      p.onClose(() => {
        if (this.wired === p) this.wired = undefined;
        // The helper went away: what it kept is gone, unless a new one has it (it never does).
        setTimeout(() => void this.reconcileLocal().catch(() => {}), 1000).unref?.();
      });
    }
    return p;
  }

  private setStatus(id: string, status: TerminalInfo["status"], exitCode?: number): void {
    const r = this.row(id);
    if (!r || (r.status === status && (exitCode === undefined || r.exit_code === exitCode))) return;
    if (r.status === "exited" && status !== "exited") return;
    this.d.db.prepare("update terminals set status = ?, exit_code = ?, updated_at = ? where id = ?").run(status, exitCode ?? r.exit_code, nowIso(), id);
    this.d.bus.emit("terminal.updated", this.get(id)!);
    for (const w of this.watchers.get(id) ?? []) w.v.state(status);
  }

  async open(o: TerminalOpen): Promise<TerminalInfo> {
    const machine = this.d.machines.canonical(o.machine);
    const local = machine === this.d.machines.here();
    const computer = this.computerName(machine);
    if (local) {
      if (o.kind === "shell" && !this.d.hubCommands()) throw new LocalizedError("terminals.commandsOff", { computer }, 403);
      if (process.platform === "win32") throw new LocalizedError("terminals.notSupported", { computer }, 400);
    } else {
      const info = this.d.machines.info(machine);
      if (!this.d.machines.isOnline(machine)) throw new LocalizedError("terminals.offline", { computer }, 409);
      if (!info?.terminals) throw new LocalizedError("terminals.notSupported", { computer }, 400);
      if (o.kind === "shell" && !info.commands) throw new LocalizedError("terminals.commandsOff", { computer }, 403);
    }
    const id = newId("term_");
    const spec = { sid: id, argv: o.argv, cwd: o.cwd, env: o.env, cols: o.cols ?? 120, rows: o.rows ?? 32 };
    if (local) await (await this.local()).open(spec);
    else if (o.kind === "agent") await this.d.machines.call(machine, "pty.openAgent", { sid: id, launch: o.launch ?? {}, cols: spec.cols, rows: spec.rows }, 30_000);
    else await this.d.machines.call(machine, "pty.open", { ...spec, kind: o.kind }, 30_000);
    const now = nowIso();
    this.d.db
      .prepare("insert into terminals(id, machine, kind, task_id, project_id, title, status, created_at, updated_at) values (?, ?, ?, ?, ?, ?, 'running', ?, ?)")
      .run(id, machine, o.kind, o.taskId ?? null, o.projectId ?? null, o.title.slice(0, 200), now, now);
    const t = this.get(id)!;
    this.d.bus.emit("terminal.updated", t);
    return t;
  }

  private need(id: string): Row {
    const r = this.row(id);
    if (!r) throw new LocalizedError("terminals.notFound", undefined, 404);
    return r;
  }

  async write(id: string, data: Uint8Array): Promise<void> {
    const r = this.need(id);
    if (this.isLocal(r.machine)) await (await this.local()).write(id, data);
    else await this.d.machines.call(r.machine, "pty.write", { sid: id, data: b64(data) }, 15_000);
  }

  /** Text as the person would paste it, then Enter: how chat messages reach a CLI running in the terminal. */
  async type(id: string, text: string): Promise<void> {
    const enc = new TextEncoder();
    await this.write(id, enc.encode(`\x1b[200~${text}\x1b[201~`));
    // A moment between the paste and Enter, or a TUI may take the Enter as part of the paste.
    await new Promise((r) => setTimeout(r, 30));
    await this.write(id, enc.encode("\r"));
  }

  async resize(id: string, cols: number, rows: number): Promise<void> {
    const r = this.need(id);
    const c = Math.max(10, Math.min(500, Math.round(cols)));
    const h = Math.max(4, Math.min(300, Math.round(rows)));
    if (this.isLocal(r.machine)) await (await this.local()).resize(id, c, h);
    else await this.d.machines.call(r.machine, "pty.resize", { sid: id, cols: c, rows: h }, 15_000);
  }

  async kill(id: string): Promise<void> {
    const r = this.need(id);
    if (r.status === "exited") return;
    if (this.isLocal(r.machine)) await (await this.local()).kill(id, "TERM");
    else await this.d.machines.call(r.machine, "pty.kill", { sid: id, signal: "TERM" }, 15_000);
  }

  /** A viewer of one terminal: the scrollback, then live output; the returned function stops watching. */
  async attach(id: string, viewer: TerminalViewer): Promise<() => void> {
    const r = this.need(id);
    const w: Watch = { v: viewer, ready: false, end: 0, queue: [] };
    let set = this.watchers.get(id);
    if (!set) this.watchers.set(id, (set = new Set()));
    set.add(w);
    await this.join(r, w, false);
    return () => {
      const s = this.watchers.get(id);
      if (!s?.delete(w) || s.size) return;
      this.watchers.delete(id);
      void this.release(id).catch(() => {});
    };
  }

  private async release(id: string): Promise<void> {
    const r = this.row(id);
    if (!r || r.status === "exited") return;
    if (this.isLocal(r.machine)) await (await this.local()).detach(id);
    else if (this.d.machines.isOnline(r.machine)) await this.d.machines.call(r.machine, "pty.detach", { sid: id }, 15_000);
  }

  /** Gets the scrollback for one viewer and starts its live output from where the scrollback ends. */
  private async join(r: Row, w: Watch, again: boolean): Promise<void> {
    w.ready = false;
    w.queue = [];
    let got: { scrollback: Uint8Array; end: number };
    try {
      if (this.isLocal(r.machine)) got = await (await this.local()).attach(r.id);
      else {
        const a = await this.d.machines.call<{ scrollback: string; end?: number }>(r.machine, "pty.attach", { sid: r.id }, 30_000);
        const scrollback = unb64(a.scrollback);
        got = { scrollback, end: a.end ?? scrollback.length };
      }
    } catch {
      // Gone, or its computer is: the viewer is told, and it joins again when the computer is back.
      const status = this.row(r.id)?.status ?? "exited";
      if (!this.isLocal(r.machine) && !this.d.machines.isOnline(r.machine)) this.setStatus(r.id, "unreachable");
      w.v.state(this.get(r.id)?.status ?? (status as TerminalInfo["status"]));
      return;
    }
    if (again) w.v.reset?.();
    if (got.scrollback.length) w.v.send(got.scrollback);
    w.end = got.end;
    w.ready = true;
    for (const q of w.queue.splice(0)) this.feed(w, q.data, q.at);
    w.v.state(this.get(r.id)?.status ?? "running");
  }

  private feed(w: Watch, data: Uint8Array, at: number): void {
    const part = joinScrollback(data, at, w.end);
    if (!part) return;
    w.v.send(part);
    w.end = at + data.length;
  }

  private deliver(sid: string, data: Uint8Array, at: number): void {
    for (const w of this.watchers.get(sid) ?? []) {
      if (w.ready) this.feed(w, data, at);
      else w.queue.push({ data, at });
    }
  }

  private exited(sid: string, code: number): void {
    this.setStatus(sid, "exited", code);
  }

  /** pty.data from a node: only for that node's own terminals. */
  nodeData(machine: string, p: { sid?: unknown; at?: unknown; data?: unknown }): void {
    if (typeof p?.sid !== "string") return;
    const r = this.row(p.sid);
    if (!r || this.d.machines.canonical(r.machine) !== this.d.machines.canonical(machine)) return;
    this.deliver(p.sid, unb64(p.data), typeof p.at === "number" ? p.at : 0);
  }

  nodeExit(machine: string, p: { sid?: unknown; code?: unknown }): void {
    if (typeof p?.sid !== "string") return;
    const r = this.row(p.sid);
    if (!r || this.d.machines.canonical(r.machine) !== this.d.machines.canonical(machine)) return;
    this.exited(p.sid, typeof p.code === "number" ? p.code : -1);
  }

  private rowsOn(machine: string): Row[] {
    const m = this.d.machines.canonical(machine);
    return (this.d.db.prepare("select * from terminals where status != 'exited'").all() as unknown as Row[]).filter((r) => this.d.machines.canonical(r.machine) === m);
  }

  /** The computer went offline: its terminals may still run there, but nobody here can see them. */
  machineOffline(machine: string): void {
    for (const r of this.rowsOn(machine)) this.setStatus(r.id, "unreachable");
  }

  /** The computer is back: what it still runs is running again and its viewers see it from the scrollback. */
  async machineOnline(machine: string): Promise<void> {
    const rows = this.rowsOn(machine);
    if (!rows.length) return;
    let alive: Array<{ sid: string; running: boolean; exitCode?: number }>;
    try {
      alive = await this.d.machines.call(machine, "pty.list", {}, 15_000);
    } catch {
      return;
    }
    await this.settle(rows, alive);
  }

  private async settle(rows: Row[], alive: Array<{ sid: string; running: boolean; exitCode?: number }>): Promise<void> {
    const by = new Map(alive.map((a) => [a.sid, a]));
    for (const r of rows) {
      const a = by.get(r.id);
      if (!a || !a.running) {
        this.setStatus(r.id, "exited", a?.exitCode ?? -1);
        continue;
      }
      const was = r.status;
      this.setStatus(r.id, "running");
      if (was !== "running") for (const w of this.watchers.get(r.id) ?? []) await this.join({ ...r, status: "running" }, w, true);
    }
  }

  private async reconcileLocal(): Promise<void> {
    const here = this.d.machines.here();
    const rows = this.rowsOn(here);
    if (!rows.length) return;
    await this.settle(rows, await (await this.local()).list());
  }

  /** The hub stops: its connection to the helper goes; the terminals stay with the helper. */
  close(): void {
    const p = this.wired;
    this.wired = undefined;
    p?.close();
  }

  /** After a start: terminals the helpers still keep run on; the rest exited; offline computers' are unreachable. */
  async reconcile(): Promise<void> {
    await this.reconcileLocal();
    const here = this.d.machines.here();
    const machines = new Set((this.d.db.prepare("select machine from terminals where status != 'exited'").all() as Array<{ machine: string }>).map((r) => this.d.machines.canonical(r.machine)));
    for (const m of machines) {
      if (m === here) continue;
      if (this.d.machines.isOnline(m)) await this.machineOnline(m);
      else this.machineOffline(m);
    }
  }
}
