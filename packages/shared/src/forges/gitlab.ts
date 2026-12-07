// GitLab through its CLI (`glab`) on the computer the repository is on, with the person's own sign-in there: gitlab.com
// or a self-hosted host, which glab picks from the repository's remote. Merge requests, the head pipeline's jobs and a
// job's log through `glab api` (GitLab's REST API v4 as JSON, the same across glab versions; `:id` is the
// repository's project), the merge through `glab mr merge` (it also does the rebase). Fixed argv through execFile,
// never a shell; text goes as raw fields (-f), never as typed ones (-F reads "@file").

import { execFile } from "node:child_process";
import type { Check, Forge, MergeMethod, PullRequest } from "./types.ts";

const BUFFER = 32 * 1024 * 1024;
const LOG_TAIL = 20_000;
const tail = (s: string, n = LOG_TAIL): string => (s.length > n ? `…${s.slice(-n)}` : s);

interface Ran {
  code: number;
  out: string;
  err: string;
  missing?: boolean;
}

function exec(cwd: string, args: string[]): Promise<Ran> {
  return new Promise((resolve) => {
    const env = { ...process.env, NO_PROMPT: "1", GLAB_NO_PROMPT: "1", GLAB_CHECK_UPDATE: "false", NO_COLOR: "1", CLICOLOR: "0", FORCE_HYPERLINKS: "0" };
    execFile("glab", args, { cwd, encoding: "utf8", maxBuffer: BUFFER, env }, (error, stdout, stderr) => {
      const raw = (error as { code?: unknown } | null)?.code;
      resolve({ code: error ? (typeof raw === "number" ? raw : -1) : 0, out: stdout ?? "", err: stderr ?? "", ...(raw === "ENOENT" ? { missing: true } : {}) });
    });
  });
}

/** "glab unavailable (missing|auth): …" — a reason the hub names in the person's words (forgeUnavailableReason). */
async function glab(cwd: string, args: string[], ok: number[] = [0]): Promise<Ran> {
  const r = await exec(cwd, args);
  if (r.missing) throw new Error("glab unavailable (missing): the GitLab CLI (glab) is not installed on this computer");
  const said = (r.err || r.out).trim();
  if (r.code !== 0 && /glab auth login|\b401\b|unauthorized|not (?:logged in|authenticated)|no token|known GitLab host|invalid_token/i.test(said)) {
    throw new Error(`glab unavailable (auth): ${said.split("\n")[0]}`);
  }
  if (!ok.includes(r.code)) throw new Error(`glab ${args[0] === "api" ? `api ${args.find((a) => a.startsWith("projects/")) ?? ""}` : args.slice(0, 2).join(" ")}: ${said.split("\n").slice(0, 5).join("\n")}`);
  return r;
}

const notFound = (r: Ran) => r.code !== 0 && /\b404\b|not found/i.test(`${r.err}\n${r.out}`);

/** GitLab's API through glab: the parsed JSON, or undefined for a 404. */
async function api(cwd: string, endpoint: string, o: { method?: "POST" | "PUT"; fields?: Record<string, string> } = {}): Promise<any> {
  const fields = Object.entries(o.fields ?? {}).flatMap(([k, v]) => ["-f", `${k}=${v}`]);
  const r = await glab(cwd, ["api", ...(o.method ? ["-X", o.method] : []), endpoint, ...fields], [0, 1]);
  if (r.code !== 0) {
    if (notFound(r)) return undefined;
    throw new Error(`glab api ${endpoint.split("?")[0]}: ${(r.err || r.out).trim().split("\n")[0]}`);
  }
  try {
    return JSON.parse(r.out);
  } catch {
    throw new Error(`glab api ${endpoint.split("?")[0]}: not JSON (${r.out.trim().slice(0, 200)})`);
  }
}

function safeRef(name: string): string {
  if (!/^[A-Za-z0-9._/-]{1,200}$/.test(name) || name.startsWith("-") || name.includes("..")) throw new Error(`bad branch name: ${name}`);
  return name;
}

function toMr(v: any): PullRequest {
  const state = String(v.state ?? "");
  return {
    number: Number(v.iid),
    url: String(v.web_url ?? ""),
    // "locked" is a merge in progress: still open until it says merged.
    state: state === "merged" ? "MERGED" : state === "closed" ? "CLOSED" : "OPEN",
    ...(v.sha ? { headRefOid: String(v.sha) } : {}),
    ...(v.merged_at ? { mergedAt: String(v.merged_at) } : {}),
  };
}

/** The merge request of a branch (the open one, else the latest) or by its number; undefined when there is none. */
export async function prView(o: { worktree: string; pr: string | number }): Promise<PullRequest | undefined> {
  if (typeof o.pr === "number") {
    const v = await api(o.worktree, `projects/:id/merge_requests/${o.pr}`);
    return v && v.iid !== undefined ? toMr(v) : undefined;
  }
  const list = await api(o.worktree, `projects/:id/merge_requests?source_branch=${encodeURIComponent(safeRef(o.pr))}&order_by=created_at&sort=desc&per_page=20`);
  if (!Array.isArray(list) || !list.length) return undefined;
  return toMr(list.find((m) => m.state === "opened") ?? list[0]);
}

/** A merge request from the branch into the base; an open one for the branch is reused. */
export async function prCreate(o: { worktree: string; base: string; branch: string; title: string; body: string }): Promise<PullRequest & { created: boolean }> {
  safeRef(o.base);
  safeRef(o.branch);
  const open = await prView({ worktree: o.worktree, pr: o.branch });
  if (open && open.state === "OPEN") return { ...open, created: false };
  const made = await api(o.worktree, "projects/:id/merge_requests", {
    method: "POST",
    fields: { source_branch: o.branch, target_branch: o.base, title: o.title.slice(0, 250), description: o.body.slice(0, 60_000) },
  }).catch(async (e: Error) => {
    // Opened meanwhile (another attempt): that one.
    if (/already exists/i.test(e.message)) return undefined;
    throw e;
  });
  const mr = made?.iid !== undefined ? toMr(made) : await prView({ worktree: o.worktree, pr: o.branch });
  if (!mr) throw new Error("glab api merge_requests: no merge request came back");
  return { ...mr, created: !!made };
}

/** A job's status as a check's bucket. */
function bucketOf(status: string, allowFailure: boolean): string {
  switch (status) {
    case "success":
      return "pass";
    case "failed":
      return allowFailure ? "skipping" : "fail";
    case "canceled":
    case "canceling":
      return "cancel";
    case "skipped":
    case "manual":
      return "skipping";
    default:
      return "pending";
  }
}

/** The jobs of the merge request's head pipeline; `none` while there is no pipeline for its head yet. */
export async function prChecks(o: { worktree: string; pr: number }): Promise<{ checks: Check[]; none?: true }> {
  const mr = await api(o.worktree, `projects/:id/merge_requests/${o.pr}`);
  if (!mr) throw new Error(`glab: no merge request !${o.pr}`);
  const pipeline = mr.head_pipeline ?? mr.pipeline;
  if (!pipeline?.id || (pipeline.sha && mr.sha && pipeline.sha !== mr.sha)) return { checks: [], none: true };
  const jobs = await api(o.worktree, `projects/:id/pipelines/${Number(pipeline.id)}/jobs?per_page=100`);
  const list: any[] = Array.isArray(jobs) ? jobs : [];
  if (!list.length) {
    // A pipeline without jobs of its own (only child pipelines): its own status.
    return { checks: [{ name: "pipeline", bucket: bucketOf(String(pipeline.status ?? ""), false), state: String(pipeline.status ?? ""), ...(pipeline.web_url ? { link: String(pipeline.web_url) } : {}) }] };
  }
  const checks = list.map((j) => ({
    name: String(j.name ?? ""),
    bucket: bucketOf(String(j.status ?? ""), j.allow_failure === true),
    state: String(j.status ?? ""),
    ...(j.web_url ? { link: String(j.web_url) } : {}),
    ...(j.stage ? { workflow: String(j.stage) } : {}),
    run: String(j.id),
  }));
  return { checks };
}

/** Without colours and GitLab's collapsible section markers. */
const plain = (s: string): string =>
  s
    .replace(/section_(?:start|end):\d+:[^\r\n]*\r?(?:\u001b\[0K)?/g, "")
    .replace(/\u001b\[[0-9;]*[A-Za-z]/g, "")
    .replace(/\r(?!\n)/g, "");

/** The failing jobs' logs, the end of each. */
export async function ciLog(o: { worktree: string; runs: string[] }): Promise<string> {
  const parts: string[] = [];
  for (const id of o.runs.slice(0, 5)) {
    if (!/^\d{1,20}$/.test(id)) continue;
    const r = await glab(o.worktree, ["api", `projects/:id/jobs/${id}/trace`], [0, 1]);
    parts.push(`== job ${id} ==\n${tail(plain(r.out || r.err), Math.floor(LOG_TAIL / Math.max(1, Math.min(o.runs.length, 5)))).trim()}`);
  }
  return tail(parts.join("\n\n"));
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Merges the merge request (only the head that passed, when given); one merged already is done. */
export async function prMerge(o: { worktree: string; pr: number; method: MergeMethod; head?: string }): Promise<{ merged: true; already?: true }> {
  const now = await prView({ worktree: o.worktree, pr: o.pr });
  if (!now) throw new Error(`glab: no merge request !${o.pr}`);
  if (now.state === "MERGED") return { merged: true, already: true };
  if (now.state === "CLOSED") throw new Error(`merge request !${o.pr} is closed`);
  const how = o.method === "squash" ? ["--squash"] : o.method === "rebase" ? ["--rebase"] : [];
  const head = o.head && /^[0-9a-f]{7,64}$/.test(o.head) ? ["--sha", o.head] : [];
  await glab(o.worktree, ["mr", "merge", String(o.pr), "--yes", ...how, ...head]);
  // GitLab may take a moment (a rebase first, or a merge it queued): it counts once it says merged.
  for (let i = 0; i < 10; i++) {
    const v = await prView({ worktree: o.worktree, pr: o.pr });
    if (v?.state === "MERGED") return { merged: true };
    await sleep(3000);
  }
  throw new Error(`glab mr merge: merge request !${o.pr} is not merged yet; GitLab may merge it when its pipeline finishes`);
}

/** The merge request's description becomes `body` (a raw field: "@…" is never read as a file). */
export async function prEdit(o: { worktree: string; pr: number; body: string }): Promise<void> {
  await api(o.worktree, `projects/:id/merge_requests/${Number(o.pr)}`, { method: "PUT", fields: { description: o.body.slice(0, 60_000) } });
}

export const gitlab: Forge = { kind: "gitlab", prView, prCreate, prChecks, ciLog, merge: prMerge, prEdit };
