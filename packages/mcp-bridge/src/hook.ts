// piomio-hook <event>: what an interactive Claude Code's or Codex's hooks run (brains-cli/src/claude-interactive.ts,
// codex-interactive.ts). It reads the hook's JSON from stdin, ships the transcript lines written since its last call,
// POSTs both to the hub's /api/cli-hook with the session's token, and prints the hub's answer (PreToolUse, Codex's
// PermissionRequest: allow or deny). Without the hub a tool is refused, never let through; other events print
// nothing. It always exits 0: a failing hook must not stop the CLI. Env: PIOMIO_URL (the session's /mcp address),
// PIOMIO_TOKEN_FILE, PIOMIO_HOOK_DIR (the session's folder, where the transcript offset is kept).

import http from "node:http";
import https from "node:https";
import { closeSync, openSync, readFileSync, readSync, renameSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";

/** Transcript lines and bytes one call ships; the rest goes with the next. */
export const HOOK_MAX_LINES = 2000;
const MAX_BYTES = 4 * 1024 * 1024;
/** Events other than PreToolUse never wait long: the hub answers them at once. */
const QUICK_MS = 30_000;

export interface HookIo {
  event: string;
  stdin: string;
  env: Record<string, string | undefined>;
  post?: (url: URL, token: string, body: string, timeoutMs?: number) => Promise<{ status: number; text: string }>;
}

function postHttp(url: URL, token: string, body: string, timeoutMs?: number): Promise<{ status: number; text: string }> {
  const client = url.protocol === "https:" ? https : http;
  return new Promise((resolve, reject) => {
    const req = client.request(
      url,
      { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${token}`, "content-length": Buffer.byteLength(body) } },
      (res) => {
        let text = "";
        res.setEncoding("utf8");
        res.on("data", (c) => (text += c));
        res.on("end", () => resolve({ status: res.statusCode ?? 0, text }));
        res.on("error", reject);
      },
    );
    if (timeoutMs) req.setTimeout(timeoutMs, () => req.destroy(new Error("timed out")));
    req.on("error", reject);
    req.end(body);
  });
}

/** The hub's hook address: the session's MCP address with /mcp swapped for /api/cli-hook. */
export function hookUrl(mcpUrl: string): URL {
  const u = new URL(mcpUrl);
  u.pathname = u.pathname.replace(/\/mcp\/?$/, "") + "/api/cli-hook";
  return u;
}

type Offsets = Record<string, number>;

function readOffsets(file: string): Offsets {
  try {
    const o = JSON.parse(readFileSync(file, "utf8"));
    return o && typeof o === "object" ? (o as Offsets) : {};
  } catch {
    return {};
  }
}

/** Whole lines of the transcript after `offset` (at most HOOK_MAX_LINES), and where the next call starts. */
export function transcriptSince(path: string, offset: number): { lines: string[]; next: number } {
  let size = 0;
  try {
    size = statSync(path).size;
  } catch {
    return { lines: [], next: offset };
  }
  // A transcript that shrank was rewritten: start over (the hub keeps each line once).
  const from = offset > size ? 0 : offset;
  const len = Math.min(size - from, MAX_BYTES);
  if (len <= 0) return { lines: [], next: from };
  const buf = Buffer.alloc(len);
  const fd = openSync(path, "r");
  try {
    readSync(fd, buf, 0, len, from);
  } finally {
    closeSync(fd);
  }
  const lines: string[] = [];
  let start = 0;
  let next = from;
  for (let i = 0; i < len && lines.length < HOOK_MAX_LINES; i++) {
    if (buf[i] !== 0x0a) continue;
    const line = buf.subarray(start, i).toString("utf8");
    if (line.trim()) lines.push(line);
    start = i + 1;
    next = from + start;
  }
  return { lines, next };
}

const deny = (event: string, reason: string) =>
  JSON.stringify({
    hookSpecificOutput:
      event === "PermissionRequest"
        ? { hookEventName: event, decision: { behavior: "deny", message: reason } }
        : { hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason: reason },
  });

/** What the hook prints (may be empty). */
export async function runHook(io: HookIo): Promise<string> {
  // A tool waits for the hub's answer: without one it does not run.
  const pre = io.event === "PreToolUse" || io.event === "PermissionRequest";
  try {
    let input: Record<string, unknown> = {};
    try {
      const o = JSON.parse(io.stdin || "{}");
      if (o && typeof o === "object") input = o as Record<string, unknown>;
    } catch {
      /* nothing usable */
    }
    // The hub does not read a tool's output from here (the transcript carries it): keep the call small.
    delete input.tool_response;
    const tokenFile = io.env.PIOMIO_TOKEN_FILE;
    const token = tokenFile ? readFileSync(tokenFile, "utf8").trim() : (io.env.PIOMIO_TOKEN ?? "");
    const url = hookUrl(io.env.PIOMIO_URL ?? "http://127.0.0.1:8080/mcp");
    const dir = io.env.PIOMIO_HOOK_DIR;
    const offsetFile = dir ? join(dir, "transcript.offset") : undefined;
    const transcriptPath = typeof input.transcript_path === "string" ? input.transcript_path : undefined;
    const offsets = offsetFile ? readOffsets(offsetFile) : {};
    const shipped = transcriptPath ? transcriptSince(transcriptPath, offsets[transcriptPath] ?? 0) : { lines: [], next: 0 };
    const body = JSON.stringify({ event: io.event, input, transcript: shipped.lines });
    const r = await (io.post ?? postHttp)(url, token, body, pre ? undefined : QUICK_MS);
    if (r.status < 200 || r.status >= 300) throw new Error(`the hub answered ${r.status}`);
    if (offsetFile && transcriptPath) {
      const tmp = `${offsetFile}.tmp`;
      writeFileSync(tmp, JSON.stringify({ ...offsets, [transcriptPath]: shipped.next }), { mode: 0o600 });
      renameSync(tmp, offsetFile);
    }
    const text = r.text.trim();
    if (!text || text === "{}") return "";
    return text;
  } catch (e) {
    return pre ? deny(io.event, `Piomio could not decide this tool (${e instanceof Error ? e.message : String(e)}), so it does not run. Try again in a moment.`) : "";
  }
}

/** The command itself: stdin in, the answer out, exit 0 whatever happened. */
export async function hookMain(event: string): Promise<never> {
  let stdin = "";
  process.stdin.setEncoding("utf8");
  for await (const chunk of process.stdin) stdin += chunk;
  const out = await runHook({ event, stdin, env: process.env });
  if (out) process.stdout.write(out + "\n");
  process.exit(0);
}
