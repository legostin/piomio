// sandboxRun (sandbox-run.ts): project commands (a project's setup) under @anthropic-ai/sandbox-runtime — writes only
// in the worktree and temp, network only through the hub's proxy, a time limit, and never unsandboxed.
import { describe, expect, it } from "vitest";
import { spawnSync } from "node:child_process";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ownBwrap, PIOMIO_BWRAP, sandboxRun, sandboxUnavailableReason } from "../src/sandbox-run.ts";

const supported = process.platform === "darwin" || process.platform === "linux";
// The sandbox's seccomp layer makes a user namespace inside bubblewrap's. Some Linux hosts refuse that whatever their
// sysctls say (GitHub's hosted runners do): there a command cannot start sandboxed, so it does not run at all.
const nests =
  process.platform !== "linux" ||
  spawnSync("bwrap", ["--unshare-user", "--cap-drop", "ALL", "--ro-bind", "/", "/", "--proc", "/proc", "unshare", "-U", "-r", "true"], { stdio: "ignore" }).status === 0;

function place() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "owl-sbx-")));
  const cwd = join(root, "worktree");
  const outside = join(root, "outside");
  mkdirSync(cwd);
  mkdirSync(outside);
  return { root, cwd, outside };
}

describe.skipIf(!supported)("sandboxRun", () => {
  it.skipIf(!nests)("writes inside cwd", async () => {
    const p = place();
    const r = await sandboxRun({ command: "echo built > out.txt && echo done", cwd: p.cwd, allowWrite: [p.cwd], denyRead: [], timeoutMs: 30_000 });
    expect(r.code, r.output).toBe(0);
    expect(r.output).toContain("done");
    expect(readFileSync(join(p.cwd, "out.txt"), "utf8").trim()).toBe("built");
  });

  it.skipIf(!nests)("write outside is denied and reported", async () => {
    const p = place();
    const r = await sandboxRun({ command: `echo x > ${join(p.outside, "bad.txt")}`, cwd: p.cwd, allowWrite: [p.cwd], denyRead: [], timeoutMs: 30_000 });
    expect(r.code).not.toBe(0);
    expect(r.output).toMatch(/not permitted|denied|read-only/i);
    expect(existsSync(join(p.outside, "bad.txt"))).toBe(false);
  });

  it.skipIf(!nests)("times out and kills the tree", async () => {
    const p = place();
    const started = Date.now();
    const r = await sandboxRun({ command: "sleep 30 & sleep 30; echo never", cwd: p.cwd, allowWrite: [p.cwd], denyRead: [], timeoutMs: 1_500 });
    expect(r.timedOut, r.output).toBe(true);
    expect(r.output).not.toContain("never");
    expect(Date.now() - started).toBeLessThan(15_000);
  });

  it.skipIf(!nests)("network goes only through the given proxy", async () => {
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

  it.skipIf(!nests)("without a proxy there is no network", async () => {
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

  it.skipIf(nests)("a host that refuses the sandbox's namespaces never runs the command", async () => {
    const p = place();
    const marker = join(p.cwd, "ran.txt");
    await expect(sandboxRun({ command: `echo ran > ${marker}`, cwd: p.cwd, allowWrite: [p.cwd], denyRead: [], timeoutMs: 30_000 })).rejects.toThrow(
      /sandbox unavailable \((namespaces|missing)\)/,
    );
    expect(existsSync(marker)).toBe(false);
  });

  // The sandbox's built-in denies (.git/config, .git/hooks, shell rc files…) are anchored at the process's working
  // folder. The desktop app starts the hub in "/", which once made them cover the whole disk: a project's tests could
  // not `git init` a throwaway repository even in their own temp folder.
  it.skipIf(!nests)("a hub started in / still lets a command make a git repository in its temp folder", async () => {
    const p = place();
    const was = process.cwd();
    process.chdir("/");
    try {
      const r = await sandboxRun({
        command: 'd=$(mktemp -d "$TMPDIR/repo-XXXX") && git init -q "$d" && git -C "$d" config user.name t && echo made',
        cwd: p.cwd,
        allowWrite: [p.cwd],
        denyRead: [],
        timeoutMs: 30_000,
      });
      expect(r.output.trim(), r.output).toBe("made");
      expect(r.code).toBe(0);
    } finally {
      process.chdir(was);
    }
  });

  it.skipIf(!nests)("the worktree's own .git config and hooks stay closed", async () => {
    const p = place();
    mkdirSync(join(p.cwd, ".git", "hooks"), { recursive: true });
    writeFileSync(join(p.cwd, ".git", "config"), "[core]\n");
    const r = await sandboxRun({
      command: "echo x >> .git/config; echo x > .git/hooks/pre-commit; echo tried",
      cwd: p.cwd,
      allowWrite: [p.cwd],
      denyRead: [],
      timeoutMs: 30_000,
    });
    expect(r.output).toContain("tried");
    expect(readFileSync(join(p.cwd, ".git", "config"), "utf8")).toBe("[core]\n");
    expect(existsSync(join(p.cwd, ".git", "hooks", "pre-commit"))).toBe(false);
  });

  it.skipIf(!nests)("TMPDIR is the run's own folder, gone after the run", async () => {
    const p = place();
    const r = await sandboxRun({ command: 'echo "$TMPDIR|$TMP|$TEMP" && touch "$TMPDIR/left"', cwd: p.cwd, allowWrite: [p.cwd], denyRead: [], timeoutMs: 30_000 });
    expect(r.code, r.output).toBe(0);
    const [dir, tmp, temp] = r.output.trim().split("|");
    expect(dir).toContain("piomio-sbx-");
    expect(tmp).toBe(dir);
    expect(temp).toBe(dir);
    expect(existsSync(dir)).toBe(false);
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

describe("why the sandbox is unavailable", () => {
  it("is read from the message, which crosses from a computer to the hub as text", () => {
    expect(sandboxUnavailableReason("sandbox unavailable (missing): socat not installed")).toBe("missing");
    expect(sandboxUnavailableReason("Error: sandbox unavailable (namespaces): apply-seccomp: …")).toBe("namespaces");
    expect(sandboxUnavailableReason("sandbox unavailable (platform): win32 is not supported")).toBe("platform");
    expect(sandboxUnavailableReason("sandbox unavailable (off): turned off")).toBe("off");
    expect(sandboxUnavailableReason("the node went away")).toBeUndefined();
  });
});

describe("Piomio's own bubblewrap", () => {
  // On Ubuntu the installer puts a copy only Piomio's user may run, under an AppArmor profile that lets it make the
  // user namespaces the sandbox needs: the sandbox takes that copy when it is there, the system's bwrap otherwise.
  it("is used only when the installer put an executable there", () => {
    expect(PIOMIO_BWRAP).toBe("/usr/local/lib/piomio/bwrap");
    const dir = realpathSync(mkdtempSync(join(tmpdir(), "owl-bwrap-")));
    const bwrap = join(dir, "bwrap");
    expect(ownBwrap(bwrap)).toBeUndefined();
    writeFileSync(bwrap, "#!/bin/sh\n");
    chmodSync(bwrap, 0o644);
    expect(ownBwrap(bwrap)).toBeUndefined();
    chmodSync(bwrap, 0o750);
    expect(ownBwrap(bwrap)).toBe(bwrap);
  });
});
