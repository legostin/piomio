// A plugin whose process cannot be started (a hub out of file descriptors gets spawn EBADF) is not left for dead in
// silence: the failure is logged and shown, and the hub tries again as it does after a crash.
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { cpSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { freePort } from "@piomio/testkit";

const spawnFailures = vi.hoisted(() => ({ left: 0 }));

vi.mock("node:child_process", async (importOriginal) => {
  const real = await importOriginal<typeof import("node:child_process")>();
  const spawn = ((...args: Parameters<typeof real.spawn>) => {
    const argv = (args[1] ?? []) as readonly string[];
    if (spawnFailures.left > 0 && argv.some((a) => a.endsWith("runner.ts"))) {
      spawnFailures.left--;
      throw Object.assign(new Error("spawn EBADF"), { errno: -9, code: "EBADF", syscall: "spawn" });
    }
    return real.spawn(...args);
  }) as typeof real.spawn;
  return { ...real, spawn, default: { ...real, spawn } };
});

const { Hub, loadConfig } = await import("../src/index.ts");

const fixtures = join(import.meta.dirname, "fixtures");

async function until(check: () => boolean, timeoutMs: number): Promise<void> {
  const end = Date.now() + timeoutMs;
  while (!check()) {
    if (Date.now() > end) throw new Error("timed out");
    await new Promise((r) => setTimeout(r, 50));
  }
}

describe("a plugin whose process cannot be started", () => {
  let hub: InstanceType<typeof Hub>;

  beforeAll(async () => {
    const plugins = mkdtempSync(join(tmpdir(), "owl-spawn-failure-plugins-"));
    cpSync(join(fixtures, "own-secret-plugins", "keeper"), join(plugins, "keeper"), { recursive: true });
    const [port, consolePort, egressPort] = [await freePort(), await freePort(), await freePort()];
    const config = loadConfig(
      { PIOMIO_PORT: String(port), PIOMIO_DEVICES: "0", PIOMIO_CONSOLE_PORT: String(consolePort), PIOMIO_EGRESS_PORT: String(egressPort), TZ: "UTC" },
      { dataDir: mkdtempSync(join(tmpdir(), "owl-spawn-failure-")), builtinPluginsDirs: [plugins], builtinAgentsDir: join(fixtures, "agents") },
    );
    hub = new Hub(config);
    await hub.start();
    await hub.plugins.setEnabled("keeper", true);
    expect(hub.plugins.get("keeper")!.status).toBe("running");
  });

  afterAll(async () => {
    await hub?.stop();
  });

  it("says why when a restart cannot start it again, and starts it once it can", async () => {
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      spawnFailures.left = 1;
      await expect(hub.plugins.restart("keeper")).rejects.toThrow(/EBADF/);
      const rec = hub.plugins.get("keeper")!;
      expect(rec.status).toBe("error");
      expect(rec.lastError).toMatch(/EBADF/);
      expect(rec.logs.some((l) => l.level === "error" && /EBADF/.test(l.msg))).toBe(true);
      expect(errors.mock.calls.some((c) => c.join(" ").includes("[plugin:keeper]") && c.join(" ").includes("EBADF"))).toBe(true);
      // It is still enabled, so the hub tries again by itself.
      await until(() => rec.status === "running", 10_000);
      expect(hub.tools.get("keeper_put")).toBeDefined();
    } finally {
      errors.mockRestore();
    }
  });
});
