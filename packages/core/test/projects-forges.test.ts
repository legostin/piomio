// A project task's ship node on GitLab and on Bitbucket, end to end through the engine: a real temporary repository
// with a bare `origin`, the fake brain as the coder, the fake `glab` on PATH (GitLab, on the repository's computer) and
// a local stand-in for api.bitbucket.org called from the hub with the token from its vault (Bitbucket).
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Project, Workflow } from "@piomio/shared";
import { fakeBitbucket, fakeGlab, freePort, type FakeBitbucket, type FakeGlab } from "@piomio/testkit";
import { Hub, loadConfig } from "../src/index.ts";

const fixtures = join(import.meta.dirname, "fixtures");
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const git = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8" }).trim();

async function until<T>(fn: () => T | undefined | false | Promise<T | undefined | false>, what: string, timeoutMs = 30_000): Promise<T> {
  const t0 = Date.now();
  while (Date.now() - t0 < timeoutMs) {
    const v = await fn();
    if (v) return v as T;
    await sleep(100);
  }
  throw new Error(`timed out waiting for ${what}`);
}

function repo(name: string): { dir: string; origin: string } {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "owl-forge-e2e-")));
  const dir = join(root, name);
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
  git(dir, "remote", "set-head", "origin", "main");
  return { dir, origin };
}

const SHIP: Workflow = {
  id: "",
  name: "Code and ship",
  maxRounds: 3,
  stages: [
    { id: "code", nodes: [{ id: "code", kind: "code" }] },
    { id: "ship", nodes: [{ id: "ship", kind: "ship", ship: { pr: true, waitCi: true, merge: true, method: "squash" } }] },
  ],
};

describe("ship nodes on GitLab and Bitbucket (integration)", () => {
  let hub: Hub;
  let glab: FakeGlab;
  let api: FakeBitbucket;
  let restore: () => void;
  const task = (id: string) => hub.store.getTask(id)!;

  beforeAll(async () => {
    glab = fakeGlab();
    restore = glab.install();
    api = await fakeBitbucket({ token: "bb-hub-token" });
    const [port, consolePort, egressPort] = [await freePort(), await freePort(), await freePort()];
    const config = loadConfig(
      { PIOMIO_PORT: String(port), PIOMIO_DEVICES: "0", PIOMIO_CONSOLE_PORT: String(consolePort), PIOMIO_EGRESS_PORT: String(egressPort), TZ: "UTC" },
      { dataDir: mkdtempSync(join(tmpdir(), "owl-forge-hub-")), builtinPluginsDirs: [join(fixtures, "plugins")], builtinAgentsDir: join(fixtures, "agents") },
    );
    hub = new Hub(config);
    await hub.start();
    await until(() => hub.brains.has("fake@local"), "the fake brain");
    hub.runner.flows.configure({ pollMs: 50, noChecksMs: 200 });
    hub.projects.forges.apiBase.bitbucket = api.url;
    hub.vault.init("forges-test-passphrase");
    hub.vault.upsert({ id: "bitbucket_token", type: "secret", name: "Bitbucket token", fields: { value: "bb-hub-token" } });
  }, 60_000);

  afterAll(async () => {
    await hub?.stop();
    await api?.close();
    restore?.();
  });

  async function ship(project: Project, title: string) {
    const main = hub.store.agentConversation("assistant");
    await hub.runner.userMessage(main.id, `CALL project_task_create ${JSON.stringify({ project: project.name, title, goal: `${title}.` })}`);
    const t = await until(() => hub.store.projectTasks(project.id).find((x) => x.title === title && x.kind !== "stage"), "the project task");
    return until(() => (["done", "failed", "cancelled"].includes(task(t.id).status) || task(t.id).flow?.stopped) && task(t.id), "the task to end or stop", 60_000);
  }

  it("GitLab: a merge request through glab, a failing job's log back to the coder, then merged", async () => {
    const r = repo("lab");
    let p = await hub.projects.create({ name: "Lab", machine: "local", path: r.dir, agents: ["assistant"] });
    p = hub.projects.update(p.id, { meta: { forge: "gitlab" } });
    p = hub.projects.saveWorkflow(p.id, SHIP);
    glab.set({ jobs: [[{ id: 31, name: "test", status: "failed" }], [{ id: 35, name: "test", status: "success" }]], jobsAt: 0, traces: { "31": "FAIL lab.test.ts\n" } });
    const done = await ship(p, "Fix the lab");
    expect(done.status, JSON.stringify(done.flow, null, 1)).toBe("done");
    // Red CI sent the work back to the coder once.
    expect(done.flow!.jobs.code.attempts).toBe(2);
    expect(done.flow!.pr).toEqual({ number: 7, url: "https://gitlab.example.com/team/site/-/merge_requests/7" });
    expect(done.flow!.jobs.ship.steps?.map((s) => s.status)).toEqual(["passed", "passed", "passed", "passed", "passed"]);
    // GitLab's words and places: "MR !7", its pipelines tab.
    expect(done.flow!.jobs.ship.summary).toBe("MR !7 merged");
    expect(done.flow!.jobs.ship.links).toEqual([{ label: "MR !7", url: "https://gitlab.example.com/team/site/-/merge_requests/7" }]);
    expect(done.flow!.jobs.ship.steps?.find((x) => x.id === "ci")?.url).toBe("https://gitlab.example.com/team/site/-/merge_requests/7/pipelines");
    const s = glab.state();
    expect(s.mrs).toHaveLength(1);
    expect(s.mrs![0]).toMatchObject({ state: "merged", mergedWith: expect.arrayContaining(["--squash"]) });
    expect(s.calls!.some((c) => c.join(" ") === "api projects/:id/jobs/31/trace")).toBe(true);
    const said = hub.store.listMessages(done.conversationId, { limit: 200 }).flatMap((m) => m.parts.flatMap((x) => (x.type === "text" ? [x.text] : []))).join("\n");
    expect(said).toContain("FAIL lab.test.ts");
  }, 90_000);

  it("Bitbucket: the hub calls the API with the vault's token; no token says what to do; a plain token is refused", async () => {
    const r = repo("bucket");
    api.state.origin = r.origin;
    let p = await hub.projects.create({ name: "Bucket", machine: "local", path: r.dir, agents: ["assistant"] });
    // A secret itself is never kept on a project.
    expect(() => hub.projects.update(p.id, { meta: { forge: "bitbucket", forgeToken: "bb-hub-token" } })).toThrow(/vault/);

    p = hub.projects.update(p.id, { meta: { forge: "bitbucket", repoUrl: "https://bitbucket.org/team/site" } });
    // Here a failed ship stops for the person instead of going back to the coder.
    p = hub.projects.saveWorkflow(p.id, { ...SHIP, stages: [SHIP.stages[0], { id: "ship", nodes: [{ ...SHIP.stages[1].nodes[0], onFail: "stop" }] }] });
    const noToken = await ship(p, "Fix the bucket without a token");
    expect(noToken.flow!.jobs.ship.status).toBe("failed");
    expect(noToken.flow!.jobs.ship.summary).toBe("No Bitbucket token on this project: add a Bitbucket access token to the vault and set it on the project (Info → Repository), then retry");

    p = hub.projects.update(p.id, { meta: { forge: "bitbucket", repoUrl: "https://bitbucket.org/team/site", forgeToken: "vault://bitbucket_token" } });
    api.state.statuses = [[{ key: "pipe", name: "Pipeline #1", state: "INPROGRESS" }], [{ key: "pipe", name: "Pipeline #1", state: "SUCCESSFUL" }]];
    api.state.statusesAt = 0;
    const done = await ship(p, "Fix the bucket");
    expect(done.status, JSON.stringify(done.flow, null, 1)).toBe("done");
    expect(done.flow!.pr?.url).toMatch(/^https:\/\/bitbucket\.org\/team\/site\/pull-requests\/\d+$/);
    expect(api.state.prs.at(-1)).toMatchObject({ title: "Fix the bucket", state: "MERGED", mergeStrategy: "squash" });
    expect(api.state.requests.filter((x) => !x.path.startsWith("/storage/")).every((x) => x.authorized)).toBe(true);
    // Nothing about the token in what the task kept.
    expect(JSON.stringify(hub.store.getTask(done.id))).not.toContain("bb-hub-token");
  }, 120_000);
});
