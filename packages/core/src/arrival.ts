// When Piomio begins working on this computer: the hub process was launched, or the computer woke from a sleep. Every
// hub process watches for both, leading or not, and hands each arrival on (app.ts: to its own triggers when it leads,
// else to the hub that does); triggers hear of it as hub.started (signals/hub-sources.ts).
//
// A sleeping Mac wakes by itself every so often at night (Power Nap, DarkWake), and by the clock such a wake looks
// like the person opening the lid. So where the system can say when the keyboard or the pointer was last touched, a
// wake counts only once that happened after it; a computer that falls asleep again first goes on waiting.

import { execFile } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";

export interface Arrival {
  reason: "launch" | "wake";
  /** When it was noted (ms). */
  at: number;
  /** Seconds asleep (a wake), or since this hub last ran here (a launch); unset when not known. */
  awaySec?: number;
}

export interface ArrivalWatchDeps {
  /** Hands an arrival on; false (or a rejection): keep it and try again. */
  deliver: (a: Arrival) => boolean | Promise<boolean>;
  /** ms since the last keyboard or pointer input; undefined: this system cannot tell. Default: hidIdleMs. */
  idleMs?: () => Promise<number | undefined>;
  /** A local file holding when this hub last ran (ms); unset: a launch's time away is not known. */
  aliveFile?: string;
  now?: () => number;
}

export const TICK_MS = 10_000;
/** Two ticks this far apart: the computer slept (or the process was stopped) in between. */
export const ASLEEP_MS = 60_000;
/** An arrival nobody took is tried again for this long. */
export const KEEP_MS = 15 * 60_000;
const ALIVE_EVERY_MS = 60_000;

export class ArrivalWatch {
  private d: ArrivalWatchDeps;
  private now: () => number;
  private idleMs: () => Promise<number | undefined>;
  private timer?: NodeJS.Timeout;
  private running = false;
  private lastTick = 0;
  private aliveAt = 0;
  /** A wake nobody has been seen at yet: asleep since (the first sleep's start), and when it last woke. */
  private waking?: { since: number; wokeAt: number };
  /** Noted, not handed on yet. */
  private ready: Arrival[] = [];
  private ticking = false;
  private flushing: Promise<void> = Promise.resolve();

  constructor(d: ArrivalWatchDeps) {
    this.d = d;
    this.now = d.now ?? Date.now;
    this.idleMs = d.idleMs ?? hidIdleMs;
  }

  /** Notes the launch and starts watching for wakes. Nothing is handed on before the first tick or flush. */
  start(): void {
    if (this.running) return;
    this.running = true;
    const now = this.now();
    const last = this.readAlive();
    this.ready.push({ reason: "launch", at: now, ...(last !== undefined && last <= now ? { awaySec: Math.round((now - last) / 1000) } : {}) });
    this.lastTick = now;
    this.writeAlive(now);
    this.timer = setInterval(() => void this.tick().catch(() => {}), TICK_MS);
    this.timer.unref?.();
  }

  stop(): void {
    if (!this.running) return;
    this.running = false;
    clearInterval(this.timer);
    this.timer = undefined;
    this.ready = [];
    this.waking = undefined;
    this.writeAlive(this.now());
  }

  /** One look: did the computer sleep since the last one, is someone at it now, and what waits is handed on. */
  async tick(): Promise<void> {
    if (!this.running || this.ticking) return;
    this.ticking = true;
    try {
      const now = this.now();
      if (now - this.lastTick >= ASLEEP_MS) this.waking = { since: this.waking?.since ?? this.lastTick, wokeAt: now };
      this.lastTick = now;
      if (now - this.aliveAt >= ALIVE_EVERY_MS) this.writeAlive(now);
      if (this.waking) {
        const idle = await this.idleMs().catch(() => undefined);
        // Stopped, or asleep again, while the answer came: the next tick looks again.
        if (!this.running || !this.waking) return;
        // The press that woke the computer came before this watcher saw the wake: the next touch is the one that counts.
        if (idle === undefined || idle < now - this.waking.wokeAt) {
          this.ready.push({ reason: "wake", at: now, awaySec: Math.round((now - this.waking.since) / 1000) });
          this.waking = undefined;
        }
      }
    } finally {
      this.ticking = false;
    }
    await this.flush();
  }

  /** Hands on what waits, one at a time; what is not taken stays for the next try, up to KEEP_MS. */
  flush(): Promise<void> {
    const next = this.flushing.then(async () => {
      if (!this.running) return;
      const now = this.now();
      this.ready = this.ready.filter((a) => now - a.at < KEEP_MS);
      for (const a of [...this.ready]) {
        let taken = false;
        try {
          taken = await this.d.deliver(a);
        } catch {
          taken = false;
        }
        if (taken) this.ready = this.ready.filter((x) => x !== a);
      }
    });
    this.flushing = next.catch(() => {});
    return next;
  }

  private readAlive(): number | undefined {
    if (!this.d.aliveFile) return undefined;
    try {
      const n = Number(readFileSync(this.d.aliveFile, "utf8").trim());
      return Number.isFinite(n) && n > 0 ? n : undefined;
    } catch {
      return undefined;
    }
  }

  private writeAlive(now: number): void {
    this.aliveAt = now;
    if (!this.d.aliveFile) return;
    try {
      writeFileSync(this.d.aliveFile, String(now));
    } catch {
      // A data folder that cannot be written: the next launch does not know how long this hub was away.
    }
  }
}

/**
 * ms since the keyboard or the pointer was last touched, on macOS (IOHIDSystem's HIDIdleTime, in nanoseconds);
 * undefined on other systems and when it cannot be read.
 */
export function hidIdleMs(): Promise<number | undefined> {
  if (process.platform !== "darwin") return Promise.resolve(undefined);
  return new Promise((resolve) => {
    execFile("ioreg", ["-c", "IOHIDSystem", "-d", "4"], { timeout: 3_000, maxBuffer: 4 * 1024 * 1024 }, (err, stdout) => {
      const m = err ? null : /"HIDIdleTime"\s*=\s*(\d+)/.exec(String(stdout));
      resolve(m ? Number(m[1]) / 1e6 : undefined);
    });
  });
}
