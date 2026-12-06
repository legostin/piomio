// The cup in the machines block (and hub_keep_awake): keeps a computer from sleeping until a time or until it is
// turned off. The hub's own computer runs the helper here (@piomio/shared/keep-awake); a paired one runs it in its
// daemon (node.awake). What was asked is kept in keep-awake.json, so a restarted hub, or a machine back online, picks
// it up again with the time left.

import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { KeepAwake, type KeepAwakeState } from "@piomio/shared/keep-awake";
import type { EventBus } from "./bus.ts";
import type { MachineHub } from "./machines.ts";

/** Keeping awake: none, or the end (ms since the epoch; 0: until turned off). */
type Asked = Record<string, number>;

export type AwakeRefusal = "offline" | "tooOld" | "unsupported" | "notFound";

export class AwakeError extends Error {
  reason: AwakeRefusal;
  constructor(reason: AwakeRefusal, message: string) {
    super(message);
    this.reason = reason;
  }
}

export class KeepAwakeHub {
  private file: string;
  private asked: Asked = {};
  private local: KeepAwake;
  private machines: MachineHub;
  private bus: EventBus;
  private now: () => number;
  private timers = new Map<string, NodeJS.Timeout>();
  private off: Array<() => void> = [];

  constructor(d: { dataDir: string; bus: EventBus; machines: MachineHub; local?: KeepAwake; now?: () => number }) {
    this.file = join(d.dataDir, "keep-awake.json");
    this.bus = d.bus;
    this.machines = d.machines;
    this.now = d.now ?? Date.now;
    this.local = d.local ?? new KeepAwake({ onChange: () => this.lapsed("local") });
    try {
      if (existsSync(this.file)) this.asked = JSON.parse(readFileSync(this.file, "utf8")) as Asked;
    } catch {
      this.asked = {};
    }
    this.prune();
    // The hub's own computer again after a restart; a paired one when it says hello.
    if (this.asked.local !== undefined) {
      try {
        this.local.set(this.secondsLeft("local"));
        this.schedule("local");
      } catch {
        delete this.asked.local;
        this.save();
      }
    }
    this.off.push(
      this.bus.on("machine.updated", (m: { id: string; status?: string }) => {
        if (m?.status === "online" && this.asked[m.id] !== undefined) void this.send(m.id).catch(() => {});
      }),
    );
  }

  /** Whether `id` ("local" or a machine) is kept awake now, and until when. */
  stateOf(id: string): KeepAwakeState | undefined {
    const end = this.asked[id];
    if (end === undefined || (end && end <= this.now())) return undefined;
    return end ? { until: end } : {};
  }

  /** The hub's computer can be kept awake here (a known system). */
  get localSupported(): boolean {
    return this.local.supported;
  }

  /** Keep `id` awake for `minutes` (none: until turned off), or `false`: let it sleep again. */
  async set(id: string, minutes: number | undefined | false): Promise<KeepAwakeState | undefined> {
    if (minutes !== false && minutes !== undefined && !(minutes > 0)) throw new Error("minutes must be positive");
    const seconds = minutes === false ? false : minutes === undefined ? undefined : Math.round(minutes * 60);
    if (id === "local") {
      if (seconds !== false && !this.local.supported) throw new AwakeError("unsupported", "This computer's system cannot be kept awake by Piomio.");
      this.local.set(seconds);
    } else {
      const m = this.machines.find(id);
      if (!m) throw new AwakeError("notFound", `No machine ${id}.`);
      id = m.id;
      if (!this.machines.isOnline(id)) throw new AwakeError("offline", `${m.name} is offline.`);
      try {
        await this.machines.call(
          id,
          "node.awake",
          {
            seconds: seconds === false ? undefined : (seconds ?? 0),
            on: seconds !== false,
          },
          30_000,
        );
      } catch (e: any) {
        if (e?.code === -32601) throw new AwakeError("tooOld", `${m.name} runs an older Piomio that cannot do this; update it first.`);
        throw new AwakeError("unsupported", String(e?.message ?? e));
      }
    }
    if (seconds === false) delete this.asked[id];
    else this.asked[id] = seconds === undefined ? 0 : this.now() + seconds * 1000;
    this.save();
    this.schedule(id);
    this.bus.emit("keepAwake.changed", { id });
    return this.stateOf(id);
  }

  close(): void {
    for (const t of this.timers.values()) clearTimeout(t);
    this.timers.clear();
    for (const off of this.off) off();
    this.off = [];
    // Stopping the hub ends the helper too (it watches this process); what was asked stays for the next start.
    this.local.set(false);
  }

  private async send(id: string): Promise<void> {
    const left = this.secondsLeft(id);
    await this.machines.call(id, "node.awake", { on: true, seconds: left ?? 0 }, 30_000);
  }

  /** Seconds left of what was asked; none: until turned off. */
  private secondsLeft(id: string): number | undefined {
    const end = this.asked[id];
    return end ? Math.max(1, Math.ceil((end - this.now()) / 1000)) : undefined;
  }

  /** When its time is out, the row shows it off without waiting for anything else to change. */
  private schedule(id: string): void {
    clearTimeout(this.timers.get(id));
    this.timers.delete(id);
    const end = this.asked[id];
    if (!end) return;
    const t = setTimeout(() => this.lapsed(id), Math.max(0, end - this.now()) + 50);
    t.unref?.();
    this.timers.set(id, t);
  }

  /** The time ran out (or the local helper ended): forget it and say so. */
  private lapsed(id: string): void {
    if (this.asked[id] === undefined) return;
    const end = this.asked[id];
    if (id === "local" && this.local.state()) return;
    if (id !== "local" && end && end > this.now()) return;
    delete this.asked[id];
    this.save();
    this.bus.emit("keepAwake.changed", { id });
  }

  private prune(): void {
    for (const [id, end] of Object.entries(this.asked)) if (typeof end !== "number" || (end && end <= this.now())) delete this.asked[id];
  }

  private save(): void {
    this.prune();
    try {
      writeFileSync(this.file, JSON.stringify(this.asked));
    } catch {
      /* the data dir is gone: nothing to keep */
    }
  }
}
