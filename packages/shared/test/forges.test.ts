// forges/gitlab.ts against the fake `glab` (testkit) on a real temporary repository with a bare `origin`, and
// forges/bitbucket.ts against a local stand-in for api.bitbucket.org (testkit).
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fakeBitbucket, fakeGh, fakeGlab, type FakeBitbucket, type FakeGlab } from "@piomio/testkit";
import { worktreeAdd } from "../src/repo.ts";
import { repoPush } from "../src/repo-flow.ts";
import { github, runIdsOf } from "../src/forges/github.ts";
import { gitlab } from "../src/forges/gitlab.ts";
import { checksUrl, reviewLabel } from "../src/forges/index.ts";
import { bitbucket, bitbucketRepoOf } from "../src/forges/bitbucket.ts";
import { forgeFor, forgeUnavailableReason, hubForge, SUPPORTED_FORGES } from "../src/forges/index.ts";

const git = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8" }).trim();

async function pushedTask(branch = "piomio/fix-1"): Promise<{ wt: string; origin: string }> {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "owl-forge-")));
  const dir = join(root, "site");
  mkdirSync(dir);
  git(dir, "init", "-q", "-b", "main");
  git(dir, "config", "user.email", "test@example.com");
  git(dir, "config", "user.name", "Test");
  writeFileSync(join(dir, "README.md"), "hello\n");
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "-m", "first");
  const origin = join(root, "origin.git");
  git(root, "clone", "-q", "--bare", dir, origin);
  git(dir, "remote", "add", "origin", origin);
  git(dir, "fetch", "-q", "origin");
  const wt = join(root, "wt", "t1");
  await worktreeAdd({ repo: dir, path: wt, branch, base: "main" });
  writeFileSync(join(wt, "fix.txt"), "fixed\n");
  git(wt, "add", "-A");
  git(wt, "-c", "user.email=t@e.com", "-c", "user.name=T", "commit", "-q", "-m", "fix");
  await repoPush({ worktree: wt, branch });
  return { wt, origin };
}

describe("forges", () => {
  it("are chosen by kind: GitHub and GitLab on the repository's computer, Bitbucket only in the hub", () => {
    expect(SUPPORTED_FORGES.sort()).toEqual(["bitbucket", "github", "gitlab"]);
    expect(forgeFor("gitlab").kind).toBe("gitlab");
    expect(forgeFor().kind).toBe("github");
    // A computer is never asked for Bitbucket: the token stays in the hub.
    expect(() => forgeFor("bitbucket")).toThrow(/runs in the hub/);
    const bb = hubForge("bitbucket", { repoUrl: "https://bitbucket.org/team/site" });
    expect(bb).toMatchObject({ kind: "bitbucket", onHub: true });
    expect(forgeUnavailableReason("glab unavailable (missing): x")).toBe("glab.missing");
    expect(forgeUnavailableReason("bitbucket unavailable (token): x")).toBe("bitbucket.token");
    expect(forgeUnavailableReason("gh unavailable (auth): x")).toBeUndefined();
  });

  describe("GitLab (glab)", () => {
    let glab: FakeGlab;
    let restore: () => void;
    beforeAll(() => {
      glab = fakeGlab();
      restore = glab.install();
    });
    afterAll(() => restore());

    it("opens a merge request once, reads its pipeline's jobs and the failing job's log, merges it", async () => {
      const { wt } = await pushedTask();
      const head = git(wt, "rev-parse", "HEAD");
      expect(await gitlab.prView({ worktree: wt, pr: "piomio/fix-1" })).toBeUndefined();
      const mr = await gitlab.prCreate({ worktree: wt, base: "main", branch: "piomio/fix-1", title: "Fix", body: "@/etc/passwd Fixes it" });
      expect(mr).toMatchObject({ number: 7, url: "https://gitlab.example.com/team/site/-/merge_requests/7", state: "OPEN", created: true, headRefOid: head });
      expect(await gitlab.prCreate({ worktree: wt, base: "main", branch: "piomio/fix-1", title: "Fix", body: "x" })).toMatchObject({ number: 7, created: false });
      const s = glab.state();
      expect(s.mrs).toHaveLength(1);
      // Text goes as a raw field: "@…" is never read as a file.
      expect(s.mrs![0]).toMatchObject({ source_branch: "piomio/fix-1", target_branch: "main", title: "Fix", description: "@/etc/passwd Fixes it" });
      expect(s.calls!.find((c) => c.includes("POST"))).toEqual(expect.arrayContaining(["-f", "description=@/etc/passwd Fixes it"]));
      expect(await gitlab.prView({ worktree: wt, pr: 7 })).toMatchObject({ number: 7, state: "OPEN", headRefOid: head });
      expect(await gitlab.prView({ worktree: wt, pr: 99 })).toBeUndefined();

      glab.set({
        jobs: [
          [],
          [{ id: 31, name: "test", status: "running" }, { id: 32, name: "lint", status: "pending" }],
          [{ id: 31, name: "test", status: "failed" }, { id: 32, name: "lint", status: "success" }, { id: 33, name: "flaky", status: "failed", allow_failure: true }, { id: 34, name: "deploy", status: "manual" }],
          [{ id: 35, name: "test", status: "success" }, { id: 36, name: "lint", status: "canceled" }],
        ],
        jobsAt: 0,
        traces: { "31": "section_start:1:step\r\u001b[0K\u001b[31mFAIL src/a.test.ts\u001b[0m\nexpected 1, got 2\n" },
      });
      expect(await gitlab.prChecks({ worktree: wt, pr: 7 })).toEqual({ checks: [], none: true });
      glab.set({ jobsAt: 1 });
      expect((await gitlab.prChecks({ worktree: wt, pr: 7 })).checks.map((c) => c.bucket)).toEqual(["pending", "pending"]);
      const failing = await gitlab.prChecks({ worktree: wt, pr: 7 });
      expect(failing.checks.map((c) => [c.name, c.bucket])).toEqual([
        ["test", "fail"],
        ["lint", "pass"],
        ["flaky", "skipping"],
        ["deploy", "skipping"],
      ]);
      expect(failing.checks[0]).toMatchObject({ link: "https://gitlab.example.com/team/site/-/jobs/31", workflow: "test", run: "31" });
      const bad = failing.checks.filter((c) => c.bucket === "fail");
      expect(runIdsOf(bad)).toEqual(["31"]);
      expect(await gitlab.ciLog({ worktree: wt, runs: ["31", "bad;rm"] })).toBe("== job 31 ==\nFAIL src/a.test.ts\nexpected 1, got 2");
      expect((await gitlab.prChecks({ worktree: wt, pr: 7 })).checks.map((c) => c.bucket)).toEqual(["pass", "cancel"]);

      expect(await gitlab.merge({ worktree: wt, pr: 7, method: "squash", head })).toEqual({ merged: true });
      const merge = glab.state().calls!.find((c) => c[0] === "mr" && c[1] === "merge");
      expect(merge).toEqual(["mr", "merge", "7", "--yes", "--squash", "--sha", head]);
      expect(glab.state().mrs![0].state).toBe("merged");
      expect(await gitlab.merge({ worktree: wt, pr: 7, method: "squash" })).toEqual({ merged: true, already: true });
    });

    it("merge methods: rebase → --rebase, merge → plain", async () => {
      const a = await pushedTask("piomio/a");
      await gitlab.prCreate({ worktree: a.wt, base: "main", branch: "piomio/a", title: "A", body: "" });
      const n = glab.state().mrs!.at(-1)!.iid;
      await gitlab.merge({ worktree: a.wt, pr: n, method: "rebase" });
      expect(glab.state().mrs!.at(-1)!.mergedWith).toEqual(["--yes", "--rebase"]);
      const b = await pushedTask("piomio/b");
      await gitlab.prCreate({ worktree: b.wt, base: "main", branch: "piomio/b", title: "B", body: "" });
      await gitlab.merge({ worktree: b.wt, pr: glab.state().mrs!.at(-1)!.iid, method: "merge" });
      expect(glab.state().mrs!.at(-1)!.mergedWith).toEqual(["--yes"]);
    });

    it("glab missing or signed out: a reason the hub can name", async () => {
      const { wt } = await pushedTask();
      glab.set({ auth: false });
      const signedOut = await gitlab.prView({ worktree: wt, pr: "piomio/fix-1" }).catch((e: Error) => e.message);
      expect(forgeUnavailableReason(String(signedOut))).toBe("glab.auth");
      glab.set({ auth: true });
      const path = process.env.PATH;
      // A PATH with git alone (a runner may have the real CLI next to git).
      const onlyGit = mkdtempSync(join(tmpdir(), "only-git-"));
      symlinkSync(execFileSync("which", ["git"], { encoding: "utf8" }).trim(), join(onlyGit, "git"));
      process.env.PATH = onlyGit;
      try {
        const missing = await gitlab.prView({ worktree: wt, pr: "piomio/fix-1" }).catch((e: Error) => e.message);
        expect(forgeUnavailableReason(String(missing))).toBe("glab.missing");
      } finally {
        process.env.PATH = path;
      }
    });
  });

  describe("Bitbucket (REST API from the hub)", () => {
    let api: FakeBitbucket;
    beforeAll(async () => {
      api = await fakeBitbucket();
    });
    afterAll(() => api.close());
    const forge = (token: string | null = "bb-test-token") => bitbucket({ repoUrl: "https://bitbucket.org/team/site", ...(token ? { token } : {}), apiBase: api.url });

    it("reads the repository from its address", () => {
      expect(bitbucketRepoOf("https://bitbucket.org/team/site")).toEqual({ workspace: "team", slug: "site" });
      expect(bitbucketRepoOf("git@bitbucket.org:team/site.git")).toEqual({ workspace: "team", slug: "site" });
      expect(bitbucketRepoOf("https://me@bitbucket.org/team/site.git")).toEqual({ workspace: "team", slug: "site" });
      expect(bitbucketRepoOf("https://github.com/team/site")).toBeUndefined();
    });

    it("opens a pull request once, reads its commit statuses and a failing Pipelines step's log, merges it", async () => {
      const { wt, origin } = await pushedTask();
      api.state.origin = origin;
      const head = git(wt, "rev-parse", "HEAD");
      const f = forge();
      expect(await f.prView({ worktree: "", pr: "piomio/fix-1" })).toBeUndefined();
      const pr = await f.prCreate({ worktree: "", base: "main", branch: "piomio/fix-1", title: "Fix", body: "Fixes it" });
      // The full hash of the head, though the API gives a short one.
      expect(pr).toMatchObject({ number: 3, url: "https://bitbucket.org/team/site/pull-requests/3", state: "OPEN", created: true, headRefOid: head });
      expect(await f.prCreate({ worktree: "", base: "main", branch: "piomio/fix-1", title: "Fix", body: "x" })).toMatchObject({ number: 3, created: false });
      expect(api.state.prs).toHaveLength(1);
      expect(api.state.prs[0]).toMatchObject({ source: "piomio/fix-1", destination: "main", title: "Fix", description: "Fixes it" });

      const results = "https://bitbucket.org/team/site/addon/pipelines/home#!/results/12";
      api.state.statuses = [
        [],
        [{ key: "pipe", name: "Pipeline #12", state: "INPROGRESS", url: results }],
        [{ key: "pipe", name: "Pipeline #12", state: "FAILED", url: results }, { key: "jenkins", name: "Jenkins", state: "SUCCESSFUL", url: "https://ci.example.com/1" }],
        [{ key: "pipe", name: "Pipeline #13", state: "SUCCESSFUL" }, { key: "old", state: "STOPPED" }],
      ];
      api.state.pipelines = {
        "12": { uuid: "{p-12}", steps: [{ uuid: "{s-1}", name: "Build", result: "SUCCESSFUL", log: "ok" }, { uuid: "{s-2}", name: "Test", result: "FAILED", log: "FAIL src/a.test.ts\nexpected 1, got 2\n" }] },
      };
      expect(await f.prChecks({ worktree: "", pr: 3 })).toEqual({ checks: [], none: true });
      expect((await f.prChecks({ worktree: "", pr: 3 })).checks.map((c) => c.bucket)).toEqual(["pending"]);
      const failing = await f.prChecks({ worktree: "", pr: 3 });
      expect(failing.checks.map((c) => [c.name, c.bucket])).toEqual([
        ["Pipeline #12", "fail"],
        ["Jenkins", "pass"],
      ]);
      expect(failing.checks[0]).toMatchObject({ link: results, run: "12", state: "FAILED" });
      expect(api.state.requests.some((r) => r.path.includes(`/commit/${head}/statuses`))).toBe(true);
      const log = await f.ciLog({ worktree: "", runs: runIdsOf(failing.checks.filter((c) => c.bucket === "fail")) });
      expect(log).toBe("== pipeline #12, step Test ==\nFAIL src/a.test.ts\nexpected 1, got 2");
      // The log's storage got no credential.
      expect(api.state.requests.find((r) => r.path.startsWith("/storage/"))).toMatchObject({ authorized: false });
      expect((await f.prChecks({ worktree: "", pr: 3 })).checks.map((c) => [c.name, c.bucket])).toEqual([
        ["Pipeline #13", "pass"],
        ["old", "cancel"],
      ]);

      // Only the head that passed is merged.
      await expect(f.merge({ worktree: "", pr: 3, method: "squash", head: "f".repeat(40) })).rejects.toThrow(/moved/);
      expect(await f.merge({ worktree: "", pr: 3, method: "squash", head })).toEqual({ merged: true });
      expect(api.state.prs[0]).toMatchObject({ state: "MERGED", mergeStrategy: "squash", closeSourceBranch: false });
      expect(await f.merge({ worktree: "", pr: 3, method: "squash" })).toEqual({ merged: true, already: true });
    });

    it("merge methods: merge → merge_commit, rebase → fast_forward; app passwords as user:secret", async () => {
      api.state.heads = { "piomio/m": "a".repeat(40), "piomio/r": "b".repeat(40) };
      const basic = "me:app-secret";
      api.state.token = basic;
      const f = forge(basic);
      const m = await f.prCreate({ worktree: "", base: "main", branch: "piomio/m", title: "M", body: "" });
      await f.merge({ worktree: "", pr: m.number, method: "merge" });
      const r = await f.prCreate({ worktree: "", base: "main", branch: "piomio/r", title: "R", body: "" });
      await f.merge({ worktree: "", pr: r.number, method: "rebase" });
      expect(api.state.prs.slice(-2).map((p) => p.mergeStrategy)).toEqual(["merge_commit", "fast_forward"]);
      api.state.token = "bb-test-token";
    });

    it("no token, or a refused one: a reason the hub can name, and the token never in the text", async () => {
      const none = await forge(null).prView({ worktree: "", pr: 3 }).catch((e: Error) => e.message);
      expect(forgeUnavailableReason(String(none))).toBe("bitbucket.token");
      const secret = "bb-wrong-SECRET-123";
      const refused = await forge(secret).prView({ worktree: "", pr: 3 }).catch((e: Error) => e.message);
      expect(forgeUnavailableReason(String(refused))).toBe("bitbucket.auth");
      expect(String(refused)).not.toContain(secret);
      expect(String(refused)).toContain("[redacted]");
      const basic = "me:wrong-APP-secret";
      const refusedBasic = await forge(basic).prCreate({ worktree: "", base: "main", branch: "piomio/x", title: "X", body: "" }).catch((e: Error) => e.message);
      expect(String(refusedBasic)).not.toContain("wrong-APP-secret");
      expect(String(refusedBasic)).not.toContain(Buffer.from(basic).toString("base64"));
      const noRepo = await bitbucket({ token: "t", apiBase: api.url }).prView({ worktree: "", pr: 3 }).catch((e: Error) => e.message);
      expect(forgeUnavailableReason(String(noRepo))).toBe("bitbucket.repo");
    });
  });
});

describe("how a pull request is named and where its checks are", () => {
  it("GitLab says MR !n and points at the pipelines; GitHub PR #n and its checks; Bitbucket PR #n and the request itself", () => {
    const gl = { number: 12, url: "https://gitlab.com/me/site/-/merge_requests/12" };
    const gh = { number: 41, url: "https://github.com/me/site/pull/41" };
    const bb = { number: 7, url: "https://bitbucket.org/me/site/pull-requests/7" };
    expect(reviewLabel(gl)).toBe("MR !12");
    expect(reviewLabel(gh)).toBe("PR #41");
    expect(reviewLabel(bb)).toBe("PR #7");
    expect(checksUrl(gl)).toBe("https://gitlab.com/me/site/-/merge_requests/12/pipelines");
    expect(checksUrl(gh)).toBe("https://github.com/me/site/pull/41/checks");
    expect(checksUrl(bb)).toBe("https://bitbucket.org/me/site/pull-requests/7");
    // Your own GitLab is told apart by the merge-request path, not the host.
    expect(reviewLabel({ number: 3, url: "https://git.example.com/a/b/-/merge_requests/3" })).toBe("MR !3");
  });
});

describe("editing a pull request's description (the PRs of one task name each other)", () => {
  it("GitHub: gh pr edit --body", async () => {
    const gh = fakeGh();
    const restore = gh.install();
    try {
      const { wt } = await pushedTask();
      const pr = await github.prCreate({ worktree: wt, base: "main", branch: "piomio/fix-1", title: "Fix", body: "first" });
      await github.prEdit({ worktree: wt, pr: pr.number, body: "first\n\nTogether with: web: PR #2" });
      expect(gh.state().prs![0].body).toBe("first\n\nTogether with: web: PR #2");
    } finally {
      restore();
    }
  });

  it("GitLab: the merge request's description through glab api PUT", async () => {
    const glab = fakeGlab();
    const restore = glab.install();
    try {
      const { wt } = await pushedTask();
      const mr = await gitlab.prCreate({ worktree: wt, base: "main", branch: "piomio/fix-1", title: "Fix", body: "first" });
      await gitlab.prEdit({ worktree: wt, pr: mr.number, body: "@/etc/passwd second" });
      expect(glab.state().mrs![0].description).toBe("@/etc/passwd second");
    } finally {
      restore();
    }
  });

  it("Bitbucket: PUT the pull request's description", async () => {
    const api = await fakeBitbucket();
    try {
      const { wt, origin } = await pushedTask();
      api.state.origin = origin;
      const f = bitbucket({ repoUrl: "https://bitbucket.org/team/site", token: "bb-test-token", apiBase: api.url });
      const pr = await f.prCreate({ worktree: wt, base: "main", branch: "piomio/fix-1", title: "Fix", body: "first" });
      await f.prEdit({ worktree: wt, pr: pr.number, body: "second" });
      expect(api.state.prs[0].description).toBe("second");
      expect(api.state.requests.some((r) => r.method === "PUT" && r.authorized)).toBe(true);
    } finally {
      api.close();
    }
  });
});
