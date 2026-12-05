// Terminals (terminals.ts): opened on the hub's own computer through piomio-pty or on a paired one through its
// node; each viewer gets the scrollback then live output; computers that go away and come back; a restart.
import { describe, expect, it } from "vitest";
import type { MachineInfo } from "@piomio/shared";
import type { PtyLike, PtyOpen } from "@piomio/shared/pty";
import { openDb } from "../src/db.ts";
import { EventBus } from "../src/bus.ts";
import { Terminals, type TerminalMachines } from "../src/terminals.ts";

const enc = (s: string) => new TextEncoder().encode(s);
const dec = (b: Uint8Array) => Buffer.from(b).toString("utf8");

function fakePty(scrollback = "") {
  const data = new Set<(sid: string, d: Uint8Array, at: number) => void>();
  const exit = new Set<(sid: string, code: number) => void>();
  const sessions = new Map<string, { running: boolean; exitCode?: number }>();
  const opened: PtyOpen[] = [];
  const written: string[] = [];
  const pty = {
    opened,
    written,
    sessions,
    isClosed: false,
    async open(o: PtyOpen) {
      opened.push(o);
      sessions.set(o.sid, { running: true });
      return { pid: 7 };
    },
    async write(_sid: string, d: Uint8Array) {
      written.push(dec(d));
    },
    async resize() {},
    async kill() {},
    async list() {
      return [...sessions].map(([sid, s]) => ({ sid, pid: 7, running: s.running, exitCode: s.exitCode }));
    },
    async attach() {
      return { scrollback: enc(scrollback), end: scrollback.length };
    },
    async detach() {},
    onData(fn: (sid: string, d: Uint8Array, at: number) => void) {
      data.add(fn);
      return () => data.delete(fn);
    },
    onExit(fn: (sid: string, code: number) => void) {
      exit.add(fn);
      return () => exit.delete(fn);
    },
    onClose() {
      return () => {};
    },
    close() {},
    emit(sid: string, text: string, at: number) {
      for (const fn of data) fn(sid, enc(text), at);
    },
    exit(sid: string, code: number) {
      sessions.set(sid, { running: false, exitCode: code });
      for (const fn of exit) fn(sid, code);
    },
  };
  return pty;
}

function fakeMachines(o: { commands?: boolean } = {}) {
  const calls: Array<{ machine: string; method: string; params: any }> = [];
  const online = new Set(["mach_pc"]);
  const nodeSessions = new Map<string, boolean>();
  const m: TerminalMachines & { calls: typeof calls; online: Set<string>; nodeSessions: typeof nodeSessions } = {
    calls,
    online: online,
    nodeSessions,
    here: () => "local",
    canonical: (id) => (id === "local" || id === "mach_self" ? "local" : id),
    info: (id): MachineInfo | undefined => (id === "mach_pc" ? ({ os: "darwin", hostname: "pc", arch: "arm64", clis: [], allowedDirs: [], nodeVersion: "v24", commands: o.commands ?? true, terminals: true } as MachineInfo) : undefined),
    isOnline: (id) => online.has(id),
    async call<T>(machine: string, method: string, params: any): Promise<T> {
      calls.push({ machine, method, params });
      if (!online.has(machine)) throw new Error("offline");
      if (method === "pty.open" || method === "pty.openAgent") nodeSessions.set(params.sid, true);
      if (method === "pty.attach") return { scrollback: Buffer.from("node history").toString("base64"), end: 12 } as T;
      if (method === "pty.list") return [...nodeSessions].map(([sid, running]) => ({ sid, pid: 1, running })) as T;
      return { pid: 3 } as T;
    },
  };
  return m;
}

function setup(o: { hubCommands?: boolean; commands?: boolean; scrollback?: string; db?: ReturnType<typeof openDb> } = {}) {
  const db = o.db ?? openDb(":memory:");
  const bus = new EventBus();
  const pty = fakePty(o.scrollback);
  const machines = fakeMachines({ commands: o.commands });
  const terms = new Terminals({ db, bus, machines, localPty: async () => pty, hubCommands: () => o.hubCommands ?? false });
  return { db, bus, pty, machines, terms };
}

function viewer() {
  const out: string[] = [];
  const states: string[] = [];
  let resets = 0;
  return {
    out,
    states,
    get resets() {
      return resets;
    },
    send: (d: Uint8Array) => out.push(dec(d)),
    state: (s: string) => states.push(s),
    reset: () => resets++,
  };
}

const agent = (machine: string) => ({ machine, kind: "agent" as const, argv: ["claude"], cwd: "/w/p/t", env: { A: "1" }, title: "Fix the bug", taskId: "task_1" });

describe("terminals", () => {
  it("opens on the hub's own computer through the helper", async () => {
    const s = setup();
    const t = await s.terms.open(agent("local"));
    expect(t).toMatchObject({ machine: "local", kind: "agent", status: "running", taskId: "task_1", title: "Fix the bug" });
    expect(s.pty.opened[0]).toMatchObject({ sid: t.id, argv: ["claude"], cwd: "/w/p/t", env: { A: "1" } });
    expect(s.terms.list({ taskId: "task_1" }).map((x) => x.id)).toEqual([t.id]);
  });

  it("opens on a node through pty.open, an agent through pty.openAgent", async () => {
    const s = setup();
    const sh = await s.terms.open({ ...agent("mach_pc"), kind: "shell", argv: ["/bin/zsh"] });
    expect(s.machines.calls[0]).toMatchObject({ machine: "mach_pc", method: "pty.open", params: { sid: sh.id, kind: "shell", argv: ["/bin/zsh"], cwd: "/w/p/t" } });
    // The node builds an agent's command line itself, from what the hub says of the session.
    const t = await s.terms.open({ ...agent("mach_pc"), argv: [], launch: { sessionId: "s1", workspace: "projects/p/t" } });
    expect(s.machines.calls[1]).toMatchObject({ machine: "mach_pc", method: "pty.openAgent", params: { sid: t.id, launch: { sessionId: "s1", workspace: "projects/p/t" } } });
    expect(s.machines.calls[1].params.argv).toBeUndefined();
    expect(s.pty.opened).toHaveLength(0);
  });

  it("shell refused while commands are off", async () => {
    const off = setup({ hubCommands: false, commands: false });
    await expect(off.terms.open({ ...agent("local"), kind: "shell" })).rejects.toThrow();
    await expect(off.terms.open({ ...agent("mach_pc"), kind: "shell" })).rejects.toThrow();
    expect(off.pty.opened).toHaveLength(0);
    expect(off.machines.calls).toHaveLength(0);
    const on = setup({ hubCommands: true, commands: true });
    await on.terms.open({ ...agent("local"), kind: "shell" });
    await on.terms.open({ ...agent("mach_pc"), kind: "shell" });
    expect(on.pty.opened).toHaveLength(1);
  });

  it("viewer gets scrollback then live data", async () => {
    const s = setup({ scrollback: "old" });
    const t = await s.terms.open(agent("local"));
    const v = viewer();
    const off = await s.terms.attach(t.id, v);
    s.pty.emit(t.id, "old", 0); // already in the scrollback
    s.pty.emit(t.id, "ld new", 1); // half seen
    s.pty.emit(t.id, "!", 7);
    expect(v.out.join("")).toBe("old new!");
    off();
    s.pty.emit(t.id, "gone", 8);
    expect(v.out.join("")).toBe("old new!");
  });

  it("typing into a terminal pastes the text and presses Enter", async () => {
    const s = setup();
    const t = await s.terms.open(agent("local"));
    await s.terms.type(t.id, "fix it\nplease");
    expect(s.pty.written.join("")).toBe("\x1b[200~fix it\nplease\x1b[201~\r");
  });

  it("an exit reaches the row and the viewers", async () => {
    const s = setup();
    const t = await s.terms.open(agent("local"));
    const v = viewer();
    await s.terms.attach(t.id, v);
    s.pty.exit(t.id, 3);
    expect(s.terms.list()[0]).toMatchObject({ status: "exited", exitCode: 3 });
    expect(v.states).toContain("exited");
  });

  it("node disconnect marks unreachable and the viewer is told; reattach replays", async () => {
    const s = setup();
    const t = await s.terms.open(agent("mach_pc"));
    const v = viewer();
    await s.terms.attach(t.id, v);
    expect(v.out.join("")).toBe("node history");
    s.terms.nodeData("mach_pc", { sid: t.id, at: 12, data: Buffer.from("+1").toString("base64") });
    expect(v.out.join("")).toBe("node history+1");
    s.machines.online.delete("mach_pc");
    s.terms.machineOffline("mach_pc");
    expect(v.states.at(-1)).toBe("unreachable");
    expect(s.terms.list()[0].status).toBe("unreachable");
    s.machines.online.add("mach_pc");
    await s.terms.machineOnline("mach_pc");
    expect(s.terms.list()[0].status).toBe("running");
    expect(v.states.at(-1)).toBe("running");
    expect(v.resets).toBe(1);
    expect(v.out.at(-1)).toBe("node history");
    expect(s.machines.calls.filter((c) => c.method === "pty.attach")).toHaveLength(2);
  });

  it("the last viewer leaving detaches from the node", async () => {
    const s = setup();
    const t = await s.terms.open(agent("mach_pc"));
    const a = await s.terms.attach(t.id, viewer());
    const b = await s.terms.attach(t.id, viewer());
    a();
    expect(s.machines.calls.filter((c) => c.method === "pty.detach")).toHaveLength(0);
    b();
    await new Promise((r) => setTimeout(r, 0));
    expect(s.machines.calls.filter((c) => c.method === "pty.detach")).toHaveLength(1);
  });

  it("reconcile marks a vanished PTY exited", async () => {
    const db = openDb(":memory:");
    const first = setup({ db });
    const gone = await first.terms.open(agent("local"));
    const kept = await first.terms.open({ ...agent("local"), taskId: "task_2" });
    // A new hub process with a helper that still has one of them.
    const second = setup({ db });
    second.pty.sessions.set(kept.id, { running: true });
    await second.terms.reconcile();
    const byId = Object.fromEntries(second.terms.list().map((t) => [t.id, t.status]));
    expect(byId).toEqual({ [gone.id]: "exited", [kept.id]: "running" });
  });

  it("reconcile leaves an offline computer's terminals unreachable, not exited", async () => {
    const db = openDb(":memory:");
    const first = setup({ db });
    await first.terms.open(agent("mach_pc"));
    const second = setup({ db });
    second.machines.online.delete("mach_pc");
    await second.terms.reconcile();
    expect(second.terms.list()[0].status).toBe("unreachable");
  });
});
