// A fake GitHub CLI for tests: a `gh` on PATH that keeps its pull requests in a state file, records every call, and
// answers `pr create/view/checks/merge` and `run view --log-failed` from that file. Checks come from a plan: each
// `pr checks` call takes the next entry (the last repeats), so a test says "pending, then failing, then passing".

import { chmodSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";

export interface FakeGhCheck {
  name: string;
  bucket: "pass" | "fail" | "pending" | "skipping" | "cancel";
  state?: string;
  link?: string;
}

export interface FakeGhPr {
  number: number;
  url: string;
  head: string;
  base: string;
  title: string;
  body: string;
  state: "OPEN" | "CLOSED" | "MERGED";
  mergedWith?: string;
  mergedAt?: string;
  /** The repository it was opened in: its origin's folder name without `.git` (absent when that is "origin"). */
  repo?: string;
}

export interface FakeGhState {
  /** false: every call says to run `gh auth login`. */
  auth?: boolean;
  calls?: string[][];
  prs?: FakeGhPr[];
  /** One entry per `pr checks` call; [] means nothing reported yet. */
  checks?: FakeGhCheck[][];
  checksAt?: number;
  /** What `run view --log-failed` prints. */
  failLog?: string;
  /** A check plan for the pull requests of one repository (by `FakeGhPr.repo`), used instead of `checks`. */
  checksBy?: Record<string, FakeGhCheck[][]>;
  checksAtBy?: Record<string, number>;
  /** Merged pull requests' repositories (or "?"), in the order they merged. */
  merges?: string[];
  /** Repositories whose next merge is refused once ("?" for a pull request without `repo`). */
  refuseMerge?: string[];
  /** What a refused merge says (default: GitHub's "not mergeable"). */
  refuseMergeWith?: string;
  /**
   * What `pr view` says about merging, by repository (or "?"); default MERGEABLE. CONFLICTING holds while the pull
   * request's head lacks its base's head on the origin (until the base is merged into the branch), and such a pull
   * request does not merge.
   */
  mergeable?: Record<string, "MERGEABLE" | "CONFLICTING">;
}

export interface FakeGh {
  /** The folder with `gh`: put it first on PATH. */
  bin: string;
  file: string;
  /** Environment for the process that runs gh. */
  env: Record<string, string>;
  /** PATH and FAKE_GH_STATE set on this process; the returned function puts them back. */
  install(): () => void;
  state(): FakeGhState;
  set(patch: Partial<FakeGhState>): void;
}

const SCRIPT = String.raw`
import { closeSync, openSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
const file = process.env.FAKE_GH_STATE;
// Calls may come side by side (CI of several pull requests): one at a time, and the state written whole.
const lock = file + ".lock";
for (let i = 0; ; i++) {
  try { closeSync(openSync(lock, "wx")); break; } catch { if (i > 4000) break; Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 5); }
}
process.on("exit", () => { try { unlinkSync(lock); } catch {} });
const s = JSON.parse(readFileSync(file, "utf8"));
const args = process.argv.slice(2);
s.calls = [...(s.calls ?? []), args];
s.prs ??= [];
const save = () => { writeFileSync(file + ".tmp" + process.pid, JSON.stringify(s, null, 2)); renameSync(file + ".tmp" + process.pid, file); };
const out = (v) => { save(); process.stdout.write(typeof v === "string" ? v : JSON.stringify(v)); process.exit(0); };
const fail = (msg, code = 1) => { save(); process.stderr.write(msg + "\n"); process.exit(code); };
if (s.auth === false) fail("To get started with GitHub CLI, please run:  gh auth login", 4);
const flag = (n) => { const i = args.indexOf(n); return i >= 0 ? args[i + 1] : undefined; };
// The repository gh runs in, by its origin's folder name ("origin.git" and none: unnamed).
let repo;
try { repo = execFileSync("git", ["remote", "get-url", "origin"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim().split(/[\\/:]/).pop().replace(/\.git$/, ""); } catch {}
if (repo === "origin") repo = undefined;
const mine = (p) => !repo || !p.repo || p.repo === repo;
const view = (pr) => {
  let headRefOid;
  try { headRefOid = execFileSync("git", ["rev-parse", "refs/remotes/origin/" + pr.head], { encoding: "utf8" }).trim(); } catch {}
  return { number: pr.number, url: pr.url, state: pr.state, mergeable: mergeable(pr, headRefOid), ...(headRefOid ? { headRefOid } : {}), ...(pr.mergedAt ? { mergedAt: pr.mergedAt } : {}) };
};
function mergeable(pr, headRefOid) {
  if (s.mergeable?.[pr.repo ?? "?"] !== "CONFLICTING" || pr.state === "MERGED") return "MERGEABLE";
  try {
    const base = execFileSync("git", ["ls-remote", "origin", "refs/heads/" + (pr.base ?? "main")], { encoding: "utf8" }).trim().split(/\s+/)[0];
    execFileSync("git", ["merge-base", "--is-ancestor", base, headRefOid ?? "HEAD"], { stdio: "ignore" });
    return "MERGEABLE";
  } catch {
    return "CONFLICTING";
  }
}
const [a, b, c] = args;
if (a === "pr" && b === "create") {
  const n = 41 + s.prs.length;
  const pr = { number: n, url: "https://github.com/me/" + (repo ?? "site") + "/pull/" + n, head: flag("--head"), base: flag("--base"), title: flag("--title"), body: flag("--body"), state: "OPEN", ...(repo ? { repo } : {}) };
  s.prs.push(pr);
  out(pr.url + "\n");
}
if (a === "pr" && b === "view") {
  const pr = s.prs.find((p) => String(p.number) === c || (p.head === c && mine(p)));
  if (!pr) fail('no pull requests found for branch "' + c + '"');
  out(view(pr));
}
if (a === "pr" && b === "checks") {
  const owner = s.prs.find((p) => String(p.number) === c)?.repo;
  const by = owner && s.checksBy?.[owner];
  const plan = by || (s.checks ?? [[]]);
  const i = by ? (s.checksAtBy?.[owner] ?? 0) : (s.checksAt ?? 0);
  if (by) s.checksAtBy = { ...(s.checksAtBy ?? {}), [owner]: i + 1 };
  else s.checksAt = i + 1;
  const now = plan[Math.min(i, plan.length - 1)];
  if (!now.length) fail("no checks reported on the 'x' branch");
  const failing = now.some((x) => x.bucket === "fail");
  const pending = now.some((x) => x.bucket === "pending");
  save();
  process.stdout.write(JSON.stringify(now));
  process.exit(failing ? 1 : pending ? 8 : 0);
}
if (a === "pr" && b === "edit") {
  const pr = s.prs.find((p) => String(p.number) === c);
  if (!pr) fail("no pull request " + c);
  if (flag("--body") !== undefined) pr.body = flag("--body");
  out(pr.url + "\n");
}
if (a === "pr" && b === "merge") {
  const pr = s.prs.find((p) => String(p.number) === c);
  if (!pr) fail("no pull request " + c);
  if (pr.state === "MERGED") fail("Pull request #" + c + " was already merged");
  if (s.refuseMerge?.includes(pr.repo ?? "?")) {
    s.refuseMerge = s.refuseMerge.filter((x) => x !== (pr.repo ?? "?"));
    fail(s.refuseMergeWith ?? "Pull request #" + c + " is not mergeable: the merge commit cannot be cleanly created");
  }
  if (view(pr).mergeable === "CONFLICTING") fail("Pull request #" + c + " is not mergeable: the merge commit cannot be cleanly created");
  s.merges = [...(s.merges ?? []), pr.repo ?? "?"];
  pr.state = "MERGED";
  pr.mergedAt = new Date().toISOString();
  pr.mergedWith = args.find((x) => x === "--squash" || x === "--merge" || x === "--rebase");
  out("");
}
if (a === "run" && b === "view") out(s.failLog ?? "");
// A re-run of failed jobs: the next "pr checks" call takes the plan's next entry (it already does: nothing to move).
if (a === "run" && b === "rerun") out("");
fail("fake gh: unknown command " + args.join(" "));
`;

export function fakeGh(initial: FakeGhState = {}): FakeGh {
  const bin = mkdtempSync(join(tmpdir(), "fake-gh-"));
  const script = join(bin, "fake-gh.mjs");
  const file = join(bin, "state.json");
  writeFileSync(script, SCRIPT);
  writeFileSync(join(bin, "gh"), `#!/bin/sh\nexec "${process.execPath}" "${script}" "$@"\n`);
  chmodSync(join(bin, "gh"), 0o755);
  writeFileSync(file, JSON.stringify(initial));
  const env = { PATH: `${bin}${delimiter}${process.env.PATH ?? ""}`, FAKE_GH_STATE: file };
  return {
    bin,
    file,
    env,
    install() {
      const was = { PATH: process.env.PATH, FAKE_GH_STATE: process.env.FAKE_GH_STATE };
      Object.assign(process.env, env);
      return () => {
        for (const [k, v] of Object.entries(was)) {
          if (v === undefined) delete process.env[k];
          else process.env[k] = v;
        }
      };
    },
    state: () => JSON.parse(readFileSync(file, "utf8")) as FakeGhState,
    set(patch) {
      const s = JSON.parse(readFileSync(file, "utf8")) as FakeGhState;
      writeFileSync(file, JSON.stringify({ ...s, ...patch }));
    },
  };
}
