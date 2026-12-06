// PtyClient against the real piomio-pty helper (npm run build:pty builds it; CI does before the tests).
import { afterEach, describe, expect, it } from "vitest";
import { existsSync, mkdtempSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PtyClient, joinScrollback, ptySocketPath } from "../src/pty.ts";

const BIN = join(import.meta.dirname, "..", "..", "pty", "bin", `${process.platform}-${process.arch}`, process.platform === "win32" ? "piomio-pty.exe" : "piomio-pty");
const have = existsSync(BIN) && process.platform !== "win32";

const clients: PtyClient[] = [];
afterEach(async () => {
  for (const c of clients.splice(0)) {
    try {
      for (const s of await c.list()) if (s.running) await c.kill(s.sid, "KILL");
    } catch {
      // already closed
    }
    c.close();
  }
});

function place() {
  const dir = mkdtempSync(join(tmpdir(), "pty"));
  return { bin: BIN, socket: ptySocketPath(dir), tokenFile: join(dir, "pty.token"), idleMs: 1500 };
}

async function connect(o: ReturnType<typeof place>) {
  const c = await PtyClient.connect(o);
  clients.push(c);
  return c;
}

function output(c: PtyClient, sid: string, want: string): Promise<string> {
  return new Promise((resolve, reject) => {
    let text = "";
    const t = setTimeout(() => reject(new Error(`no ${want} in ${JSON.stringify(text)}`)), 5000);
    c.onData((s, d) => {
      if (s !== sid) return;
      text += Buffer.from(d).toString("utf8");
      if (text.includes(want)) {
        clearTimeout(t);
        resolve(text);
      }
    });
  });
}

describe.skipIf(!have)("PtyClient", () => {
  it("starts the helper and echoes", async () => {
    const o = place();
    const c = await connect(o);
    expect(statSync(o.tokenFile).mode & 0o777).toBe(0o600);
    await c.open({ sid: "a", argv: ["/bin/sh", "-c", "read x; echo got:$x"], cwd: tmpdir(), env: {}, cols: 80, rows: 24 });
    expect((await c.attach("a")).scrollback).toBeInstanceOf(Uint8Array);
    const seen = output(c, "a", "got:hi");
    const exited = new Promise<number>((r) => c.onExit((sid, code) => sid === "a" && r(code)));
    await c.write("a", new TextEncoder().encode("hi\n"));
    await seen;
    expect(await exited).toBe(0);
  });

  it("a session gets the hub's PIOMIO_* secrets only when they are passed to it", async () => {
    process.env.PIOMIO_TEST_SECRET = "leaked";
    try {
      const c = await connect(place());
      const seen = output(c, "env", "end]");
      await c.open({ sid: "env", argv: ["/bin/sh", "-c", 'sleep 0.3; echo "[$PIOMIO_TEST_SECRET|$PIOMIO_URL|end]"; sleep 1'], cwd: tmpdir(), env: { PIOMIO_URL: "given" }, cols: 80, rows: 24 });
      await c.attach("env");
      expect(await seen).toContain("[|given|end]");
    } finally {
      delete process.env.PIOMIO_TEST_SECRET;
    }
  });

  it("a second client sees the first client's session", async () => {
    const o = place();
    const a = await connect(o);
    await a.open({ sid: "shared", argv: ["/bin/sh", "-c", "echo hello-from-a; sleep 5"], cwd: tmpdir(), env: {}, cols: 80, rows: 24 });
    const b = await connect(o);
    expect((await b.list()).map((s) => s.sid)).toContain("shared");
    await new Promise((r) => setTimeout(r, 300));
    const r = await b.attach("shared");
    expect(Buffer.from(r.scrollback).toString()).toContain("hello-from-a");
    expect(r.end).toBe(r.scrollback.length);
  });

  it("close() leaves sessions running", async () => {
    const o = place();
    const a = await connect(o);
    await a.open({ sid: "stay", argv: ["/bin/sh", "-c", "sleep 5"], cwd: tmpdir(), env: {}, cols: 80, rows: 24 });
    a.close();
    const b = await connect(o);
    expect((await b.list()).find((s) => s.sid === "stay")?.running).toBe(true);
  });

  it("joins live data to the scrollback without a gap or a repeat", () => {
    const d = new TextEncoder().encode("abcdef");
    expect(joinScrollback(d, 0, 6)).toBeUndefined();
    expect(Buffer.from(joinScrollback(d, 0, 4)!).toString()).toBe("ef");
    expect(Buffer.from(joinScrollback(d, 10, 4)!).toString()).toBe("abcdef");
  });

  it("a short socket path for a long folder", () => {
    expect(ptySocketPath("/x".repeat(80)).length).toBeLessThan(100);
  });
});
