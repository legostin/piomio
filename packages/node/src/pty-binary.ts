// piomio-pty (packages/pty) on a paired computer: the desktop app ships it next to this daemon; a Linux server that
// runs only the single-file download fetches the release's binary for its version and checks its signature (the
// update key, like the hub's archives) before it is ever run.

import { existsSync } from "node:fs";
import { chmod, mkdir, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { UPDATE_PUBKEY, verifyFile } from "@piomio/shared/minisign";

export interface EnsurePtyOptions {
  version: string;
  /** Where downloaded binaries are kept (the daemon's state folder's bin/). */
  dir: string;
  fetch?: typeof fetch;
  /** Tests: another signing key. */
  publicKey?: string;
  /** Tests: where the app's own copy would be. */
  bundled?: string;
  repo?: string;
}

const inFlight = new Map<string, Promise<string>>();

function bundledPath(): string {
  return join(import.meta.dirname, "..", "..", "pty", "bin", `${process.platform}-${process.arch}`, process.platform === "win32" ? "piomio-pty.exe" : "piomio-pty");
}

/** The path of a piomio-pty this computer can run: PIOMIO_PTY_BIN, the app's own copy, or a checked download. */
export function ensurePtyBinary(o: EnsurePtyOptions): Promise<string> {
  if (process.env.PIOMIO_PTY_BIN) return Promise.resolve(process.env.PIOMIO_PTY_BIN);
  const bundled = o.bundled ?? bundledPath();
  if (existsSync(bundled)) return Promise.resolve(bundled);
  const target = join(o.dir, `piomio-pty-${o.version}`);
  if (existsSync(target)) return Promise.resolve(target);
  let p = inFlight.get(target);
  if (!p) {
    p = download(o, target).finally(() => inFlight.delete(target));
    inFlight.set(target, p);
  }
  return p;
}

async function download(o: EnsurePtyOptions, target: string): Promise<string> {
  const f = o.fetch ?? fetch;
  const repo = o.repo ?? process.env.PIOMIO_RELEASES_REPO ?? "legostin/piomio";
  const arch = process.arch === "arm64" ? "arm64" : "x64";
  const url = `https://github.com/${repo}/releases/download/v${o.version}/piomio-pty-${o.version}-${process.platform}-${arch}`;
  await mkdir(o.dir, { recursive: true });
  const part = `${target}.part`;
  try {
    const [bin, sig] = await Promise.all([f(url), f(`${url}.sig`)]);
    if (!bin.ok || !sig.ok) throw new Error(`piomio-pty ${o.version} is not in the release (${bin.status}/${sig.status})`);
    await writeFile(part, new Uint8Array(await bin.arrayBuffer()), { mode: 0o600 });
    if (!(await verifyFile(part, await sig.text(), o.publicKey ?? UPDATE_PUBKEY))) throw new Error("piomio-pty signature check failed");
    await chmod(part, 0o755);
    await rename(part, target);
    return target;
  } finally {
    await rm(part, { force: true });
  }
}
