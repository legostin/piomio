// Project commands (a project's setup, later its checks) run under @anthropic-ai/sandbox-runtime: Seatbelt on macOS,
// bubblewrap on Linux. Writes only where the spec allows (the worktree) and a temp folder of the run's own; reads all but denyRead;
// network only through `proxy` (the hub's egress proxy, which decides hosts itself), none without it. There is no
// fallback: where the sandbox cannot run, nothing runs.
//
// Config keys used (sandbox-runtime 0.0.83): initialize({ network: { allowedDomains: [], deniedDomains: [],
// parentProxy: { http, https } }, filesystem: { denyRead, allowWrite, denyWrite } }, ask) — "*" is not a valid
// allowedDomains entry, so the ask callback allows every host when a parent proxy is set (that proxy decides) and
// denies all without one; wrapWithSandbox(command, undefined, { filesystem }, signal, { commandId }) per run.
// Checked on macOS 2026-12-05: a curl inside reaches a host only through the parent proxy; a write outside
// allowWrite fails with "Operation not permitted" (packages/shared/test/sandbox-run.test.ts). Checked on Ubuntu 26.04
// 2026-12-06 (kernel.apparmor_restrict_unprivileged_userns=1) through PIOMIO_BWRAP: writes only inside, no network
// without the proxy, the command has no capabilities and can't make a user namespace; the system's bwrap fails there.

import { spawn, spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { accessSync, constants, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

export interface SandboxRunSpec {
  command: string;
  cwd: string;
  allowWrite: string[];
  denyRead: string[];
  proxy?: string;
  timeoutMs: number;
  env?: Record<string, string>;
}

export interface SandboxRunResult {
  code: number;
  output: string;
  timedOut: boolean;
  violations: string[];
}

const OUTPUT_CAP = 1 << 20;

/**
 * Why the sandbox cannot run on a computer. It travels inside the error's message ("sandbox unavailable (<why>): …"),
 * because a node's error reaches the hub as text: platform — not macOS or Linux; missing — bubblewrap, socat or
 * ripgrep is not installed; namespaces — the kernel refuses the user namespaces the sandbox makes (Ubuntu's AppArmor
 * restriction, some hosted machines); off — turned off (tests).
 */
export type SandboxUnavailable = "platform" | "missing" | "namespaces" | "off";

export function sandboxUnavailableReason(message: string): SandboxUnavailable | undefined {
  return /sandbox unavailable \((platform|missing|namespaces|off)\)/.exec(message)?.[1] as SandboxUnavailable | undefined;
}

const unavailable = (why: SandboxUnavailable, detail: string) => new Error(`sandbox unavailable (${why}): ${detail}`);

type Manager = (typeof import("@anthropic-ai/sandbox-runtime"))["SandboxManager"];

let ready: Promise<Manager> | undefined;
let readyFor: string | undefined;
let queue: Promise<unknown> = Promise.resolve();

function real(p: string): string {
  try {
    return realpathSync(p);
  } catch {
    return p;
  }
}

function shellQuote(s: string): string {
  return `'${s.replaceAll("'", `'\\''`)}'`;
}

/**
 * Runs `wrap` while `process.cwd()` says `cwd`. The sandbox anchors its built-in write denies (.git/config, .git/hooks,
 * shell rc files…) at the process's working folder, read while it builds the profile; on Linux it also searches that
 * folder for them. The hub's own folder is not the command's: the desktop app starts the hub in "/", where the denies
 * covered the whole disk (no `git init` even in the run's temp folder) and left the worktree's own .git unguarded by
 * name. Only what process.cwd() answers changes, not the real working folder, which children spawned meanwhile
 * elsewhere in the process would inherit. Runs are queued, so one anchor at a time.
 */
async function anchoredAt<T>(cwd: string, wrap: () => Promise<T>): Promise<T> {
  const own = process.cwd;
  process.cwd = () => cwd;
  try {
    return await wrap();
  } finally {
    process.cwd = own;
  }
}

/**
 * Ubuntu's AppArmor refuses unprivileged programs the user namespaces the sandbox makes. Instead of lifting that for
 * everyone, Piomio's installer (as root) puts a copy of bwrap here that only Piomio's user may run, under an AppArmor
 * profile that lets that copy make them (packaging/linux/install.sh). The sandbox uses it when it is there.
 */
export const PIOMIO_BWRAP = "/usr/local/lib/piomio/bwrap";

export function ownBwrap(path = PIOMIO_BWRAP): string | undefined {
  try {
    accessSync(path, constants.X_OK);
    return path;
  } catch {
    return undefined;
  }
}

async function manager(proxy: string | undefined): Promise<Manager> {
  const key = proxy ?? "";
  if (ready && readyFor === key) return ready;
  const previous = ready;
  readyFor = key;
  ready = (async () => {
    const { SandboxManager } = await import("@anthropic-ai/sandbox-runtime");
    if (previous) await (await previous.catch(() => SandboxManager)).reset().catch(() => {});
    if (!SandboxManager.isSupportedPlatform()) throw unavailable("platform", `${process.platform} is not supported`);
    const deps = SandboxManager.checkDependencies();
    if (deps.errors.length) throw unavailable("missing", deps.errors.join("; "));
    const bwrap = process.platform === "linux" ? ownBwrap() : undefined;
    const deny = (reason: string) => (SandboxManager.askCallbackDenyReason ? { allow: false as const, reason } : false);
    await SandboxManager.initialize(
      {
        network: { allowedDomains: [], deniedDomains: [], ...(proxy ? { parentProxy: { http: proxy, https: proxy } } : {}) },
        filesystem: { denyRead: [], allowWrite: [], denyWrite: [] },
        ...(bwrap ? { bwrapPath: bwrap } : {}),
      },
      async () => (proxy ? true : deny("project commands have no network here")),
    );
    if (process.platform === "linux") await probe(SandboxManager);
    return SandboxManager;
  })();
  ready.catch(() => {
    if (readyFor === key) ready = undefined;
  });
  return ready;
}

/**
 * On Linux the sandbox starts only where the kernel lets it make a user namespace inside bubblewrap's; where it does
 * not, every command would fail the same way, so one empty command first tells "cannot start here" apart from a
 * command that failed.
 */
async function probe(sbx: Manager): Promise<void> {
  const tmp = real(mkdtempSync(join(tmpdir(), "piomio-sbx-")));
  try {
    const wrapped = await anchoredAt(tmp, () => sbx.wrapWithSandbox("true", undefined, { filesystem: { denyRead: [], allowWrite: [tmp], denyWrite: [] } }));
    const r = spawnSync(wrapped, { shell: true, cwd: tmp, encoding: "utf8", timeout: 30_000 });
    if (r.status === 0) return;
    const said = `${r.stderr ?? ""}${r.stdout ?? ""}`.trim().split("\n")[0] || `exit ${r.status ?? r.signal}`;
    await sbx.reset().catch(() => {});
    throw unavailable("namespaces", said);
  } finally {
    try {
      sbx.cleanupAfterCommand();
    } catch {
      // nothing to clean
    }
    rmSync(tmp, { recursive: true, force: true });
  }
}

/**
 * Runs one command in the sandbox and returns its exit code and output (stdout and stderr together, the first MiB).
 * Throws "sandbox unavailable (<why>): …" when the sandbox cannot run here; the command then never runs.
 * `o.available` (tests) stands in for the platform check.
 */
export function sandboxRun(spec: SandboxRunSpec, o: { available?: () => boolean } = {}): Promise<SandboxRunResult> {
  // One at a time: the sandbox's config is per process.
  const run = queue.then(() => runOne(spec, o));
  queue = run.catch(() => {});
  return run;
}

async function runOne(spec: SandboxRunSpec, o: { available?: () => boolean }): Promise<SandboxRunResult> {
  if (o.available && !o.available()) throw unavailable("off", "turned off");
  const sbx = await manager(spec.proxy);
  const commandId = randomBytes(16).toString("hex");
  // A temp folder of its own (TMPDIR), not the whole system temp: other runs' files stay out of reach.
  const tmp = real(mkdtempSync(join(tmpdir(), "piomio-sbx-")));
  const allowWrite = [...new Set([...spec.allowWrite.map(real), tmp])];
  const abort = new AbortController();
  // The sandbox sets TMPDIR to its own shared /tmp/claude, which every run may write and nothing clears: the command
  // gets the run's own folder back first thing.
  const command = `export TMPDIR=${shellQuote(tmp)} TMP=${shellQuote(tmp)} TEMP=${shellQuote(tmp)}\n${spec.command}`;
  const wrapped = await anchoredAt(real(spec.cwd), () =>
    sbx.wrapWithSandbox(command, undefined, { filesystem: { denyRead: spec.denyRead.map(real), allowWrite, denyWrite: [] } }, abort.signal, { commandId }),
  );
  const before = sbx.getSandboxViolationStore().getTotalCount();
  return await new Promise<SandboxRunResult>((resolve) => {
    const child = spawn(wrapped, { shell: true, cwd: spec.cwd, env: { ...process.env, ...spec.env, TMPDIR: tmp, TMP: tmp, TEMP: tmp }, detached: process.platform !== "win32", stdio: ["ignore", "pipe", "pipe"] });
    let output = "";
    const take = (b: Buffer) => {
      if (output.length < OUTPUT_CAP) output += b.toString("utf8").slice(0, OUTPUT_CAP - output.length);
    };
    child.stdout?.on("data", take);
    child.stderr?.on("data", take);
    let timedOut = false;
    const killTree = () => {
      try {
        if (child.pid) process.kill(-child.pid, "SIGKILL");
      } catch {
        child.kill("SIGKILL");
      }
    };
    const timer = setTimeout(() => {
      timedOut = true;
      abort.abort();
      killTree();
    }, spec.timeoutMs);
    child.on("close", (code, signal) => {
      clearTimeout(timer);
      // Whatever the command left running in its group goes too.
      if (!timedOut) killTree();
      const store = sbx.getSandboxViolationStore();
      const fresh = store.getTotalCount() - before;
      const violations = fresh > 0 ? store.getViolations(fresh).map((v) => v.line) : [];
      try {
        sbx.cleanupAfterCommand();
      } catch {
        // nothing to clean
      }
      rmSync(tmp, { recursive: true, force: true });
      resolve({ code: code ?? (signal ? 128 + 9 : -1), output, timedOut, violations });
    });
    child.on("error", (e) => {
      clearTimeout(timer);
      rmSync(tmp, { recursive: true, force: true });
      resolve({ code: -1, output: output + String(e.message), timedOut, violations: [] });
    });
  });
}
