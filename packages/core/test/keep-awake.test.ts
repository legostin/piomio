// The cup in the machines block: the helper each system runs, its timer, and the hub's record that outlives restarts
// and follows a machine coming back online.
import { EventEmitter } from "node:events";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ChildProcess } from "node:child_process";
import { describe, expect, it, vi } from "vitest";
import { awakeCommand, KeepAwake, type AwakeCommand } from "@piomio/shared/keep-awake";
import { EventBus } from "../src/bus.ts";
import { AwakeError, KeepAwakeHub } from "../src/keep-awake.ts";
import { MachineActivityFeed } from "../src/activity.ts";
import type { MachineHub } from "../src/machines.ts";

function fakeChild(): ChildProcess {
  const c = new EventEmitter() as ChildProcess & { exitCode: number | null; killed: boolean };
  (c as any).exitCode = null;
  (c as any).killed = false;
  c.kill = vi.fn(() => {
    (c as any).killed = true;
    c.emit("exit", null);
    return true;
  }) as any;
  return c;
}

function fakeAwake(now: () => number, platform: NodeJS.Platform = "darwin") {
  const runs: AwakeCommand[] = [];
  const children: ChildProcess[] = [];
  const changes: unknown[] = [];
  const awake = new KeepAwake({
    platform,
    now,
    run: (c) => {
      runs.push(c);
      const ch = fakeChild();
      children.push(ch);
      return ch;
    },
    onChange: (s) => changes.push(s),
  });
  return { awake, runs, children, changes };
}

describe("awakeCommand", () => {
  it("runs caffeinate on macOS, watching this process, with a time when there is one", () => {
    expect(awakeCommand("darwin", 42)).toEqual({ cmd: "/usr/bin/caffeinate", args: ["-dims", "-w", "42"] });
    expect(awakeCommand("darwin", 42, 90.2)).toEqual({ cmd: "/usr/bin/caffeinate", args: ["-dims", "-w", "42", "-t", "91"] });
  });

  it("holds a systemd inhibitor on Linux and a PowerShell execution state on Windows", () => {
    const linux = awakeCommand("linux", 7, 60)!;
    expect(linux.cmd).toBe("systemd-inhibit");
    expect(linux.args).toContain("--what=idle:sleep");
    expect(linux.args.at(-1)).toContain("kill -0 7");
    expect(linux.args.at(-1)).toContain("+ 60");
    const win = awakeCommand("win32", 7)!;
    expect(win.cmd).toBe("powershell.exe");
    const script = Buffer.from(win.args.at(-1)!, "base64").toString("utf16le");
    expect(script).toContain("SetThreadExecutionState");
    expect(script).toContain("Get-Process -Id 7");
    expect(awakeCommand("aix", 7)).toBeUndefined();
  });
});

describe("KeepAwake", () => {
  it("keeps awake until turned off, or for a while, and ends the helper when changed", () => {
    let now = 1_000_000;
    const { awake, runs, children } = fakeAwake(() => now);
    expect(awake.set(undefined)).toEqual({});
    expect(runs).toHaveLength(1);
    expect(awake.set(600)).toEqual({ until: 1_000_000 + 600_000 });
    expect(children[0]!.kill).toHaveBeenCalled();
    expect(awake.state()).toEqual({ until: 1_600_000 });
    now = 1_600_001;
    expect(awake.state()).toBeUndefined();
    expect(awake.set(false)).toBeUndefined();
    expect(() => awake.set(-1)).toThrow();
  });

  it("says so when the helper ends by itself", () => {
    const { awake, children, changes } = fakeAwake(() => 0);
    awake.set(undefined);
    children[0]!.emit("exit", 1);
    expect(awake.state()).toBeUndefined();
    expect(changes).toEqual([undefined]);
  });

  it("refuses on a system it does not know", () => {
    const { awake } = fakeAwake(() => 0, "aix");
    expect(awake.supported).toBe(false);
    expect(() => awake.set(undefined)).toThrow(/not supported/);
  });
});

function machinesStub(online = new Set<string>()) {
  const calls: Array<{ id: string; method: string; params: any }> = [];
  const list = [{ id: "m1", name: "PC", status: "online" }];
  const machines = {
    list: () => list,
    find: (id: string) => list.find((m) => m.id === id || m.name === id),
    canonical: (id: string) => id,
    localName: () => "Mac",
    isOnline: (id: string) => online.has(id),
    call: async (id: string, method: string, params: unknown) => {
      calls.push({ id, method, params });
      return {};
    },
  } as unknown as MachineHub;
  return { machines, calls };
}

describe("KeepAwakeHub", () => {
  it("keeps the hub's computer awake, remembers it across a restart and shows it on the row", async () => {
    const dataDir = mkdtempSync(join(tmpdir(), "awake-"));
    let now = 5_000_000;
    const bus = new EventBus();
    const { machines } = machinesStub();
    const first = fakeAwake(() => now);
    const hub = new KeepAwakeHub({ dataDir, bus, machines, local: first.awake, now: () => now });
    const changed: string[] = [];
    bus.on("keepAwake.changed", (e) => changed.push(e.id));
    expect(await hub.set("local", 30)).toEqual({ until: now + 30 * 60_000 });
    expect(first.runs[0]!.args).toContain(String(30 * 60));
    expect(changed).toEqual(["local"]);

    const feed = new MachineActivityFeed(bus, machines);
    feed.awake = hub;
    expect(feed.view().find((r) => r.id === "local")).toMatchObject({ awake: { until: now + 30 * 60_000 }, canAwake: true });
    feed.close();
    hub.close();

    // Ten minutes later the hub starts again: twenty are left.
    now += 10 * 60_000;
    const second = fakeAwake(() => now);
    const again = new KeepAwakeHub({ dataDir, bus, machines, local: second.awake, now: () => now });
    expect(second.runs[0]!.args).toContain(String(20 * 60));
    expect(again.stateOf("local")).toEqual({ until: now + 20 * 60_000 });
    await again.set("local", false);
    expect(again.stateOf("local")).toBeUndefined();
    again.close();
  });

  it("asks a paired machine's daemon, and again when it comes back online", async () => {
    const dataDir = mkdtempSync(join(tmpdir(), "awake-"));
    const online = new Set<string>();
    const bus = new EventBus();
    const { machines, calls } = machinesStub(online);
    const hub = new KeepAwakeHub({ dataDir, bus, machines, local: fakeAwake(() => 0).awake });
    await expect(hub.set("PC", undefined)).rejects.toBeInstanceOf(AwakeError);
    online.add("m1");
    expect(await hub.set("PC", undefined)).toEqual({});
    expect(calls).toEqual([{ id: "m1", method: "node.awake", params: { on: true, seconds: 0 } }]);
    bus.emit("machine.updated", { id: "m1", status: "online" });
    await Promise.resolve();
    expect(calls).toHaveLength(2);
    await hub.set("m1", false);
    expect(calls.at(-1)!.params).toEqual({ on: false, seconds: undefined });
    hub.close();
  });
});
