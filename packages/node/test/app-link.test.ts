// The line to the desktop app's computer-use socket, against the testkit's stand-in for it.

import { afterEach, describe, expect, it } from "vitest";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ComputerApp, ComputerStatus } from "@piomio/shared";
import { createRpcPeer, memoryTransportPair } from "@piomio/shared";
import { fakeApp, startFakeComputer, type FakeComputer } from "@piomio/testkit";
import { AppLink } from "../src/app-link.ts";
import { machineInfo } from "../src/info.ts";
import { PolicyStore } from "../src/policy.ts";
import { NodeService } from "../src/service.ts";

let fake: FakeComputer | undefined;
const links: AppLink[] = [];

afterEach(async () => {
  for (const l of links.splice(0)) l.close();
  await fake?.close();
  fake = undefined;
});

function link(env: Record<string, string>): AppLink {
  const l = AppLink.fromEnv(env)!;
  links.push(l);
  return l;
}

describe("AppLink", () => {
  it("is there only when the app gave this process its socket", () => {
    expect(AppLink.fromEnv({})).toBeUndefined();
    expect(AppLink.fromEnv({ PIOMIO_COMPUTER_SOCK: "/tmp/x" })).toBeUndefined();
  });

  it("says hello with the token and calls the app", async () => {
    fake = await startFakeComputer({ apps: [fakeApp("com.apple.TextEdit", "TextEdit")] });
    const l = link(fake.env);
    expect(await l.ready()).toEqual({ platform: "darwin", version: 1 });
    expect((await l.call<ComputerStatus>("status")).permissions).toEqual({ screen: true, accessibility: true });
    const { apps } = await l.call<{ apps: ComputerApp[] }>("apps.list");
    expect(apps.map((a) => a.id)).toEqual(["com.apple.TextEdit"]);
    expect(fake.hellos).toBe(1);
  });

  it("is refused with a wrong token", async () => {
    fake = await startFakeComputer();
    const l = link({ ...fake.env, PIOMIO_COMPUTER_TOKEN: "wrong" });
    expect(await l.ready()).toBeUndefined();
    await expect(l.call("status")).rejects.toThrow("The Piomio app is not answering.");
    expect(fake.hellos).toBe(0);
  });

  it("finds the app again after it restarted", async () => {
    fake = await startFakeComputer();
    const l = link(fake.env);
    await l.call("status");
    await fake.restart();
    // The dropped line is noticed, and the next call (a second later at most) connects anew.
    await expect.poll(() => l.call<ComputerStatus>("status").then((s) => s.version, () => 0), { timeout: 5_000, interval: 200 }).toBe(1);
    expect(fake.hellos).toBe(2);
  });

  it("calls nothing outside the app's methods", async () => {
    fake = await startFakeComputer();
    await expect(link(fake.env).call("exec.run" as never)).rejects.toThrow(/no method exec\.run/);
  });
});

describe("a node with the app's link", () => {
  it("says it can do computer use and passes the hub's calls to the app", async () => {
    fake = await startFakeComputer({ apps: [fakeApp("com.apple.Notes", "Notes")] });
    const l = link(fake.env);
    const home = mkdtempSync(join(tmpdir(), "obn-link-"));
    const policy = new PolicyStore(home, { userHome: home });
    expect(machineInfo(policy.get(), [], [], await l.ready()).computerUse).toEqual({ platform: "darwin", version: 1 });
    expect(machineInfo(policy.get(), [], []).computerUse).toBeUndefined();

    const logs: string[] = [];
    const service = new NodeService({ policy, brains: {} as never, log: (m) => logs.push(m), computer: l });
    const [a, b] = memoryTransportPair();
    service.attach(createRpcPeer(a));
    const hub = createRpcPeer(b);
    const r = await hub.request<{ apps: ComputerApp[] }>("computer.call", { method: "apps.list" });
    expect(r.apps[0].name).toBe("Notes");
    await hub.request("computer.call", { method: "act", params: { app: "com.apple.Notes", kind: "type", text: "hi" } });
    expect(fake.acts).toEqual([{ method: "act", app: "com.apple.Notes", kind: "type", text: "hi" }]);
    expect(logs.some((m) => m.includes("computer.act com.apple.Notes type"))).toBe(true);
    await expect(hub.request("computer.call", { method: "exec.run" })).rejects.toThrow(/no method exec\.run/);

    const bare = new NodeService({ policy, brains: {} as never, log: () => {} });
    const [c, d] = memoryTransportPair();
    bare.attach(createRpcPeer(c));
    await expect(createRpcPeer(d).request("computer.call", { method: "status" })).rejects.toThrow(/does not let agents work/);
  });
});
