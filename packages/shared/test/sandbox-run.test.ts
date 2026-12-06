// sandboxRun (sandbox-run.ts): project commands (a project's setup) under @anthropic-ai/sandbox-runtime — writes only
// in the worktree and temp, network only through the hub's proxy, a time limit, and never unsandboxed.
import { describe, expect, it } from "vitest";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { sandboxRun } from "../src/sandbox-run.ts";

const supported = process.platform === "darwin" || process.platform === "linux";

function place() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "owl-sbx-")));
  const cwd = join(root, "worktree");
  const outside = join(root, "outside");
  mkdirSync(cwd);
  mkdirSync(outside);
  return { root, cwd, outside };
}

describe.skipIf(!supported)("sandboxRun", () => {
  it("writes inside cwd", async () => {
    const p = place();
    const r = await sandboxRun({ command: "echo built > out.txt && echo done", cwd: p.cwd, allowWrite: [p.cwd], denyRead: [], timeoutMs: 30_000 });
    expect(r.code, r.output).toBe(0);
    expect(r.output).toContain("done");
    expect(readFileSync(join(p.cwd, "out.txt"), "utf8").trim()).toBe("built");
  });

  it("write outside is denied and reported", async () => {
    const p = place();
    const r = await sandboxRun({ command: `echo x > ${join(p.outside, "bad.txt")}`, cwd: p.cwd, allowWrite: [p.cwd], denyRead: [], timeoutMs: 30_000 });
    expect(r.code).not.toBe(0);
    expect(r.output).toMatch(/not permitted|denied|read-only/i);
    expect(existsSync(join(p.outside, "bad.txt"))).toBe(false);
  });

  it("times out and kills the tree", async () => {
    const p = place();
    const started = Date.now();
    const r = await sandboxRun({ command: "sleep 30 & sleep 30; echo never", cwd: p.cwd, allowWrite: [p.cwd], denyRead: [], timeoutMs: 1_500 });
    expect(r.timedOut, r.output).toBe(true);
    expect(r.output).not.toContain("never");
    expect(Date.now() - started).toBeLessThan(15_000);
  });

  it("network goes only through the given proxy", async () => {
    const p = place();
    const seen: string[] = [];
    // The hub's egress proxy stands in: it answers plain HTTP requests itself and records their hosts.
    const proxy: Server = createServer((req, res) => {
      seen.push(String(req.headers.host));
      res.end("via-proxy");
    });
    await new Promise<void>((r) => proxy.listen(0, "127.0.0.1", r));
    try {
      const url = `http://127.0.0.1:${(proxy.address() as AddressInfo).port}`;
      const r = await sandboxRun({ command: "curl -s --max-time 10 http://piomio-sandbox-check.example/", cwd: p.cwd, allowWrite: [p.cwd], denyRead: [], proxy: url, timeoutMs: 30_000 });
      expect(r.output).toContain("via-proxy");
      expect(seen).toContain("piomio-sandbox-check.example");
    } finally {
      proxy.close();
    }
  });

  it("without a proxy there is no network", async () => {
    const p = place();
    const server: Server = createServer((_req, res) => res.end("reached"));
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    try {
      const port = (server.address() as AddressInfo).port;
      const r = await sandboxRun({ command: `curl -s --max-time 5 http://localhost:${port}/ || echo blocked`, cwd: p.cwd, allowWrite: [p.cwd], denyRead: [], timeoutMs: 30_000 });
      expect(r.output).not.toContain("reached");
    } finally {
      server.close();
    }
  });

  it("no sandbox → throws, never runs", async () => {
    const p = place();
    const marker = join(p.cwd, "ran.txt");
    await expect(
      sandboxRun({ command: `echo ran > ${marker}`, cwd: p.cwd, allowWrite: [p.cwd], denyRead: [], timeoutMs: 10_000 }, { available: () => false }),
    ).rejects.toThrow(/sandbox unavailable/);
    expect(existsSync(marker)).toBe(false);
  });
});
