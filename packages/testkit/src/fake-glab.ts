// A fake GitLab CLI for tests: a `glab` on PATH that keeps its merge requests in a state file, records every call, and
// answers the `glab api` calls the GitLab forge makes (merge requests, a pipeline's jobs, a job's trace) and
// `glab mr merge`. Jobs come from a plan: each read of the pipeline's jobs takes the next entry (the last repeats), so
// a test says "running, then failed, then passed"; an empty entry means no pipeline yet.

import { chmodSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";

export interface FakeGlabJob {
  id: number;
  name: string;
  stage?: string;
  /** GitLab's job status: success, failed, running, pending, canceled, skipped, manual… */
  status: string;
  allow_failure?: boolean;
}

export interface FakeGlabMr {
  iid: number;
  web_url: string;
  source_branch: string;
  target_branch: string;
  title: string;
  description: string;
  state: "opened" | "closed" | "merged";
  merged_at?: string;
  /** The `glab mr merge` flags it was merged with. */
  mergedWith?: string[];
}

export interface FakeGlabState {
  /** false: every call answers 401 as a signed-out glab does. */
  auth?: boolean;
  calls?: string[][];
  mrs?: FakeGlabMr[];
  jobs?: FakeGlabJob[][];
  jobsAt?: number;
  /** A job's log by its id. */
  traces?: Record<string, string>;
}

export interface FakeGlab {
  bin: string;
  file: string;
  env: Record<string, string>;
  /** PATH and FAKE_GLAB_STATE set on this process; the returned function puts them back. */
  install(): () => void;
  state(): FakeGlabState;
  set(patch: Partial<FakeGlabState>): void;
}

const SCRIPT = String.raw`
import { readFileSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
const file = process.env.FAKE_GLAB_STATE;
const s = JSON.parse(readFileSync(file, "utf8"));
const args = process.argv.slice(2);
s.calls = [...(s.calls ?? []), args];
s.mrs ??= [];
const save = () => writeFileSync(file, JSON.stringify(s, null, 2));
const out = (v) => { save(); process.stdout.write(typeof v === "string" ? v : JSON.stringify(v)); process.exit(0); };
const fail = (msg, code = 1) => { save(); process.stderr.write(msg + "\n"); process.exit(code); };
if (s.auth === false) fail("GET https://gitlab.example.com/api/v4/projects/team%2Fsite/merge_requests: 401 {message: 401 Unauthorized}");
const sha = (branch) => { try { return execFileSync("git", ["rev-parse", "refs/remotes/origin/" + branch], { encoding: "utf8" }).trim(); } catch { return undefined; } };
const plan = () => (s.jobs ?? [[]]);
const peek = () => plan()[Math.min(s.jobsAt ?? 0, plan().length - 1)];
const pipelineStatus = (jobs) => jobs.some((j) => j.status === "failed" && !j.allow_failure) ? "failed" : jobs.every((j) => ["success", "skipped", "manual"].includes(j.status) || j.allow_failure) ? "success" : "running";
const view = (mr, full) => {
  const head = sha(mr.source_branch);
  const jobs = peek();
  return {
    iid: mr.iid, web_url: mr.web_url, state: mr.state, source_branch: mr.source_branch, target_branch: mr.target_branch,
    ...(head ? { sha: head } : {}), ...(mr.merged_at ? { merged_at: mr.merged_at } : {}),
    ...(full ? { head_pipeline: jobs.length ? { id: 500, sha: head, status: pipelineStatus(jobs) } : null } : {}),
  };
};
if (args[0] === "api") {
  let method = "GET";
  const fields = {};
  let endpoint;
  for (let i = 1; i < args.length; i++) {
    const a = args[i];
    if (a === "-X" || a === "--method") method = args[++i];
    else if (a === "-f" || a === "--raw-field") { const kv = args[++i]; const at = kv.indexOf("="); fields[kv.slice(0, at)] = kv.slice(at + 1); }
    else if (a.startsWith("-")) fail("fake glab: unknown flag " + a);
    else endpoint = a;
  }
  const [path, query = ""] = endpoint.split("?");
  const q = new URLSearchParams(query);
  let m;
  if (path === "projects/:id/merge_requests" && method === "POST") {
    if (s.mrs.some((x) => x.source_branch === fields.source_branch && x.state === "opened")) fail("glab: 409 {message: [Another open merge request already exists for this source branch]}");
    const iid = 7 + s.mrs.length;
    const mr = { iid, web_url: "https://gitlab.example.com/team/site/-/merge_requests/" + iid, source_branch: fields.source_branch, target_branch: fields.target_branch, title: fields.title, description: fields.description, state: "opened" };
    s.mrs.push(mr);
    out(view(mr, true));
  }
  if (path === "projects/:id/merge_requests" && method === "GET") out(s.mrs.filter((x) => !q.get("source_branch") || x.source_branch === q.get("source_branch")).reverse().map((x) => view(x, false)));
  if ((m = /^projects\/:id\/merge_requests\/(\d+)$/.exec(path)) && method === "PUT") {
    const mr = s.mrs.find((x) => String(x.iid) === m[1]);
    if (!mr) fail("glab: 404 Not Found (HTTP 404)");
    if (fields.description !== undefined) mr.description = fields.description;
    out(view(mr, true));
  }
  if ((m = /^projects\/:id\/merge_requests\/(\d+)$/.exec(path)) && method === "GET") {
    const mr = s.mrs.find((x) => String(x.iid) === m[1]);
    if (!mr) { save(); process.stdout.write('{"message":"404 Not found"}'); process.stderr.write("glab: 404 Not Found (HTTP 404)\n"); process.exit(1); }
    out(view(mr, true));
  }
  if ((m = /^projects\/:id\/pipelines\/(\d+)\/jobs$/.exec(path))) {
    const jobs = peek();
    s.jobsAt = (s.jobsAt ?? 0) + 1;
    out(jobs.map((j) => ({ ...j, stage: j.stage ?? "test", web_url: "https://gitlab.example.com/team/site/-/jobs/" + j.id })));
  }
  if ((m = /^projects\/:id\/jobs\/(\d+)\/trace$/.exec(path))) out((s.traces ?? {})[m[1]] ?? "");
  fail("fake glab: unknown api " + method + " " + endpoint);
}
if (args[0] === "mr" && args[1] === "merge") {
  const mr = s.mrs.find((x) => String(x.iid) === args[2]);
  if (!mr) fail("glab: 404 Not Found");
  if (mr.state === "merged") fail("glab: 405 Method Not Allowed");
  const i = args.indexOf("--sha");
  if (i >= 0 && args[i + 1] !== sha(mr.source_branch)) fail("glab: 409 {message: SHA does not match HEAD of source branch}");
  mr.state = "merged";
  mr.merged_at = new Date().toISOString();
  mr.mergedWith = args.slice(3);
  out("✓ Merged!\n");
}
fail("fake glab: unknown command " + args.join(" "));
`;

export function fakeGlab(initial: FakeGlabState = {}): FakeGlab {
  const bin = mkdtempSync(join(tmpdir(), "fake-glab-"));
  const script = join(bin, "fake-glab.mjs");
  const file = join(bin, "state.json");
  writeFileSync(script, SCRIPT);
  writeFileSync(join(bin, "glab"), `#!/bin/sh\nexec "${process.execPath}" "${script}" "$@"\n`);
  chmodSync(join(bin, "glab"), 0o755);
  writeFileSync(file, JSON.stringify(initial));
  const env = { PATH: `${bin}${delimiter}${process.env.PATH ?? ""}`, FAKE_GLAB_STATE: file };
  return {
    bin,
    file,
    env,
    install() {
      const was = { PATH: process.env.PATH, FAKE_GLAB_STATE: process.env.FAKE_GLAB_STATE };
      Object.assign(process.env, env);
      return () => {
        for (const [k, v] of Object.entries(was)) {
          if (v === undefined) delete process.env[k];
          else process.env[k] = v;
        }
      };
    },
    state: () => JSON.parse(readFileSync(file, "utf8")) as FakeGlabState,
    set(patch) {
      const s = JSON.parse(readFileSync(file, "utf8")) as FakeGlabState;
      writeFileSync(file, JSON.stringify({ ...s, ...patch }));
    },
  };
}
