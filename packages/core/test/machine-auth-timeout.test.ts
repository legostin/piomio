import { afterEach, describe, expect, it, vi } from "vitest";
import { EventEmitter } from "node:events";
import { openDb } from "../src/db.ts";
import { EventBus } from "../src/bus.ts";
import { AuditLog } from "../src/audit.ts";
import { BrainRegistry } from "../src/brains.ts";
import { MachineHub } from "../src/machines.ts";

class Socket extends EventEmitter {
  closed?: { code: number; reason: string };
  send() {}
  close(code: number, reason: string) {
    this.closed = { code, reason };
    this.emit("close");
  }
}

afterEach(() => vi.useRealTimers());

describe("a node that does not answer the challenge in time", () => {
  it("is closed with a timeout code, not the refusal a node treats as final", () => {
    vi.useFakeTimers();
    const db = openDb(":memory:");
    const machines = new MachineHub({ db, bus: new EventBus(), audit: new AuditLog(db), brains: new BrainRegistry() });
    const socket = new Socket();
    machines.attach(socket as any, "127.0.0.1");
    vi.advanceTimersByTime(15_000);
    expect(socket.closed).toEqual({ code: 4408, reason: "auth timeout" });
  });
});
