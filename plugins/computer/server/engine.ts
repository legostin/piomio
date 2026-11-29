// Who works where: each agent session's app on a computer, the one-agent-per-app rule, and the waits (the person is
// in the app, paused it, took it over, or stopped the work). Every call to a Mac's desktop app goes through here.

import type { ComputerActivity, ComputerElement, ComputerMethod, ComputerUse } from "@piomio/shared";
import { computerErrorCode } from "@piomio/shared";

/** What a tool tells the model instead of doing the thing. */
export class ToolError extends Error {}

export interface Host {
  core: { call<T = unknown>(method: string, params?: unknown): Promise<T> };
  ui: { emit(channel: string, payload: unknown): void };
  log: { info(m: string): void; warn(m: string): void; error(m: string): void };
}

export interface ComputerRef {
  id: string;
  name: string;
  online: boolean;
  computerUse: ComputerUse;
}

export interface Session {
  /** The agent's session with the hub. */
  id: string;
  agentId: string;
  agentName: string;
  machine: string;
  machineName: string;
  /** Bundle id. */
  app: string;
  appName: string;
  readOnly: boolean;
  /** The person handed over the whole screen (the red frame is up). */
  screen: boolean;
  /** Why whole-screen control last ended, until the agent has been told. */
  screenEnded?: string;
  /** The tool running now. */
  busy?: string;
  paused: boolean;
  /** The person stopped the work: nothing runs until then (or Resume). */
  stoppedUntil: number;
  /** The person drives the app from the live view. */
  control: boolean;
  /** The person's last input in the app on the Mac itself. */
  personAt: number;
  lastUsed: number;
  /** The controls of the last snapshot, by ref. */
  elements: Map<string, ComputerElement>;
  /** The last picture's size: a click from the live view is a place in it. */
  frame?: { width: number; height: number };
}

/** A session's app belongs to its agent this long after its last call. */
export const IDLE_MS = 10 * 60_000;
/** After Stop nothing runs this long, unless the person presses Resume. */
export const STOP_MS = 10 * 60_000;
const PERSON_MS = 3_000;

const lockKey = (machine: string, app: string) => `${machine}|${app.toLowerCase()}`;

export class Engine {
  readonly host: Host;
  readonly sessions = new Map<string, Session>();
  settings = { takeoverWaitSec: 10 };
  /** For tests. */
  now: () => number = () => Date.now();
  sleep: (ms: number) => Promise<void> = (ms) => new Promise((r) => setTimeout(r, ms));
  /** The live view hears of every change. */
  onChange: () => void = () => {};
  private locks = new Map<string, string>();
  private pollers = new Set<string>();
  private names = new Map<string, string>();
  private disposed = false;

  constructor(host: Host) {
    this.host = host;
  }

  dispose(): void {
    this.disposed = true;
    this.sessions.clear();
    this.locks.clear();
  }

  /** The computers that can do this, the hub's own first. */
  computers(): Promise<ComputerRef[]> {
    return this.host.core.call<ComputerRef[]>("computer.list", {});
  }

  /** A computer by id or name (any case; a part of the name when it names one). */
  async computer(machine: string): Promise<ComputerRef> {
    const list = await this.computers();
    if (!list.length) throw new ToolError("No computer here can do this: it needs the Piomio desktop app on a Mac.");
    const key = String(machine ?? "").trim().toLowerCase();
    const found =
      list.find((c) => c.id.toLowerCase() === key || c.name.toLowerCase() === key) ??
      (key === "local" || key === "this" || key === "here" ? list.find((c) => c.id === "local") ?? list[0] : undefined) ??
      (key ? list.filter((c) => c.name.toLowerCase().includes(key)) : []).find((_, i, all) => all.length === 1);
    if (!found) throw new ToolError(`No computer "${machine}" that can do this. Computers: ${list.map((c) => `${c.name} (${c.id})`).join(", ")}.`);
    if (!found.online) throw new ToolError(`${found.name} is offline.`);
    return found;
  }

  /** One of the desktop app's methods on a computer. */
  call<T>(machine: string, method: ComputerMethod, params?: unknown, agentId?: string, timeoutMs?: number): Promise<T> {
    return this.host.core.call<T>("computer.call", { machine, method, params: params ?? {}, ...(agentId ? { agentId } : {}), ...(timeoutMs ? { timeoutMs } : {}) });
  }

  async agentName(agentId: string): Promise<string> {
    const known = this.names.get(agentId);
    if (known) return known;
    try {
      const list = await this.host.core.call<Array<{ id: string; name: string }>>("agents.list", {});
      for (const a of list) this.names.set(a.id, a.name);
    } catch {
      /* the id will do */
    }
    return this.names.get(agentId) ?? agentId;
  }

  /** The session's app, or the reason it has none. */
  current(sessionId: string): Session {
    const s = this.sessions.get(sessionId);
    if (!s) throw new ToolError("Start with computer_app {app, machine, description}: it opens an app for you to work in (the person allows each app).");
    return s;
  }

  /** Another agent's session in this app on this computer, if one works there now. */
  holder(machine: string, app: string, sessionId: string): Session | undefined {
    const id = this.locks.get(lockKey(machine, app));
    const s = id && id !== sessionId ? this.sessions.get(id) : undefined;
    return s && this.now() - s.lastUsed < IDLE_MS && s.app.toLowerCase() === app.toLowerCase() ? s : undefined;
  }

  /** The session starts working in an app (leaving the one it had). */
  begin(o: { sessionId: string; agentId: string; agentName: string; machine: ComputerRef; app: string; appName: string; readOnly: boolean }): Session {
    const other = this.holder(o.machine.id, o.app, o.sessionId);
    if (other) throw new ToolError(`${other.agentName} is working in ${o.appName} on ${o.machine.name} now. One agent at a time works in an app: wait, or ask the person.`);
    const old = this.sessions.get(o.sessionId);
    // Stop holds whatever app the agent names next: opening the app again (or another one) is no way around it.
    if (old && this.now() < old.stoppedUntil) throw new ToolError(`The person stopped your work in ${old.appName}. Do not retry: tell them what you were doing and wait for them.`);
    // So do Pause and the person's hand on the app, while it stays the same app.
    const same = !!old && old.machine === o.machine.id && old.app.toLowerCase() === o.app.toLowerCase();
    if (old) this.release(old);
    const s: Session = {
      id: o.sessionId,
      agentId: o.agentId,
      agentName: o.agentName,
      machine: o.machine.id,
      machineName: o.machine.name,
      app: o.app,
      appName: o.appName,
      readOnly: o.readOnly,
      // Whole-screen control is the computer's, not the app's: it stays while the agent changes apps there.
      screen: !!old?.screen && old.machine === o.machine.id,
      paused: same && old!.paused,
      stoppedUntil: 0,
      control: same && old!.control,
      personAt: same ? old!.personAt : 0,
      lastUsed: this.now(),
      elements: new Map(),
    };
    this.sessions.set(s.id, s);
    this.locks.set(lockKey(s.machine, s.app), s.id);
    this.poll(s.machine);
    this.onChange();
    return s;
  }

  private release(s: Session): void {
    const k = lockKey(s.machine, s.app);
    if (this.locks.get(k) === s.id) this.locks.delete(k);
  }

  /** Sessions nobody used for a while give their apps back. */
  sweep(): void {
    for (const s of [...this.sessions.values()]) {
      if (this.now() - s.lastUsed >= IDLE_MS && !s.busy) {
        this.release(s);
        this.sessions.delete(s.id);
        if (s.screen) void this.call(s.machine, "control.end").catch(() => {});
        this.onChange();
      }
    }
  }

  // ---------- the person's switches (the live view) ----------

  pause(sessionId: string, on: boolean): void {
    const s = this.sessions.get(sessionId);
    if (!s) return;
    s.paused = on;
    if (!on) s.stoppedUntil = 0;
    this.onChange();
  }

  stop(sessionId: string): void {
    const s = this.sessions.get(sessionId);
    if (!s) return;
    s.stoppedUntil = this.now() + STOP_MS;
    s.paused = false;
    s.control = false;
    if (s.screen) {
      s.screen = false;
      void this.call(s.machine, "control.end").catch(() => {});
    }
    this.onChange();
  }

  control(sessionId: string, on: boolean): void {
    const s = this.sessions.get(sessionId);
    if (!s) return;
    s.control = on;
    this.onChange();
  }

  // ---------- running a tool ----------

  /**
   * Runs a tool's work in the session's app: refused while the person has stopped the work, held while they paused
   * it, drive it from the live view or use the app on the Mac themselves (up to the setting's wait), and with the
   * app's refusals turned into words for the model.
   */
  async run<T>(s: Session, tool: string, fn: () => Promise<T>): Promise<T> {
    if (this.now() < s.stoppedUntil) throw new ToolError(`The person stopped your work in ${s.appName}. Do not retry: tell them what you were doing and wait for them.`);
    const deadline = this.now() + Math.max(0, this.settings.takeoverWaitSec) * 1000;
    const held = () => (s.paused ? "paused" : s.control ? "control" : this.now() - s.personAt < PERSON_MS ? "person" : undefined);
    s.busy = tool;
    s.lastUsed = this.now();
    this.onChange();
    try {
      for (;;) {
        let why = held();
        if (!why) {
          try {
            return await fn();
          } catch (e) {
            if (this.code(e) !== "person") throw this.words(e, s);
            s.personAt = this.now();
            why = "person";
            this.onChange();
          }
        }
        if (this.now() >= deadline) throw new ToolError(HELD[why](s));
        await this.sleep(250);
        if (this.now() < s.stoppedUntil) throw new ToolError(`The person stopped your work in ${s.appName}. Do not retry: tell them what you were doing and wait for them.`);
      }
    } finally {
      s.busy = undefined;
      s.lastUsed = this.now();
      this.onChange();
    }
  }

  /** A call for a tool outside any session's app (listing, setup): the app's refusals as words. */
  async plain<T>(machineName: string, fn: () => Promise<T>): Promise<T> {
    try {
      return await fn();
    } catch (e) {
      throw this.words(e, { machineName, appName: "the app" });
    }
  }

  code(e: unknown): string | undefined {
    return computerErrorCode(String((e as Error)?.message ?? e));
  }

  /** The app's refusal as what the model should hear. */
  words(e: unknown, s: { machineName: string; appName: string }): ToolError {
    if (e instanceof ToolError) return e;
    const message = String((e as Error)?.message ?? e);
    const code = computerErrorCode(message);
    const rest = code ? message.slice(code.length).replace(/^:\s*/, "") : message;
    switch (code) {
      case "locked":
        return new ToolError(`${s.machineName} is locked. Nothing unlocks it: tell the person.`);
      case "closed":
        return new ToolError(`${rest}. No agent works there; if the person needs something done in it, they do it.`);
      case "read-only":
        return new ToolError(`${rest} (computer_snapshot, computer_text, computer_look): nothing is pressed or typed there. For websites use your own browser (browser_open).`);
      case "permission:screen":
        return new ToolError(`${s.machineName} has not let Piomio see its screen (Screen Recording). Ask the person to allow it: computer_setup {machine, pane: "screen"} opens the place.`);
      case "permission:accessibility":
        return new ToolError(`${s.machineName} has not let Piomio use its apps (Accessibility). Ask the person to allow it: computer_setup {machine, pane: "accessibility"} opens the place.`);
      case "stale":
        return new ToolError("The window changed since your last look: take a new computer_snapshot and use its refs.");
      case "gone":
        return new ToolError(`${cap(rest)}. Take a new computer_snapshot.`);
      case "not-running":
        return new ToolError(`${cap(rest)}. Start it with computer_app.`);
      case "no-window":
        return new ToolError(`${cap(rest)}.`);
      case "control-off":
        return new ToolError("Whole-screen control is off. Ask for it with computer_screen {reason} when an app does not yield in the background.");
      case "person":
        return new ToolError(HELD.person(s));
      case "refused":
        return new ToolError(`${cap(rest)}.`.replace(/\.\.$/, "."));
      default:
        return new ToolError(`It did not work: ${message}`);
    }
  }

  // ---------- what happens on a Mac by itself ----------

  /** Follows a computer's activity while sessions work there: the person in an app, whole-screen control ending. */
  private poll(machine: string): void {
    if (this.pollers.has(machine)) return;
    this.pollers.add(machine);
    void (async () => {
      let since = 0;
      let first = true;
      try {
        while (!this.disposed) {
          this.sweep();
          if (![...this.sessions.values()].some((s) => s.machine === machine)) return;
          try {
            const r = await this.call<{ seq: number; events: ComputerActivity[] }>(machine, "activity", { since }, undefined, 10_000);
            // The first answer holds what the Mac remembers from before: the person's old input there is not news. An
            // ending of whole-screen control always counts (it only ends what is on), or one that comes while the
            // first answer is on its way would be lost.
            for (const ev of r.events) if (!first || ev.type !== "person") this.happened(machine, ev);
            first = false;
            since = r.seq;
          } catch {
            await this.sleep(2_000);
          }
        }
      } finally {
        this.pollers.delete(machine);
      }
    })();
  }

  private happened(machine: string, ev: ComputerActivity): void {
    for (const s of this.sessions.values()) {
      if (s.machine !== machine) continue;
      if (ev.type === "person" && s.app.toLowerCase() === ev.app.toLowerCase()) s.personAt = this.now();
      if (ev.type === "control-ended" && s.screen) {
        s.screen = false;
        s.screenEnded = ev.why;
      }
    }
    this.onChange();
  }
}

const HELD: Record<string, (s: { machineName: string; appName: string }) => string> = {
  person: (s) => `The person is using ${s.appName} on ${s.machineName} themselves right now, so you stood back. Do not retry at once: tell them you are waiting, or come back later.`,
  paused: (s) => `The person paused your work in ${s.appName}. Wait for them to resume it; do not retry at once.`,
  control: (s) => `The person is driving ${s.appName} from the live view now. Wait until they hand it back; do not retry at once.`,
};

function cap(s: string): string {
  const t = s.trim().replace(/\.$/, "");
  return t ? t[0].toUpperCase() + t.slice(1) : t;
}
