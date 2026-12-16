// How a project's work went (projects/stats.ts): counted from what its tasks keep — each node's latest attempt, the
// rework rounds, the ledger, the person's answers — and from the spend rows for the brain and model a run really used.
// Hand-made finished tasks on a real hub: the numbers, the days looked back at, the route, project_stats and the
// block inside project_info; a project with no tasks, and one with too few to say anything.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { FlowDecision, FlowLedger, FlowTally, JobRun, Project, ProjectStats, Task, ToolResult, WorkflowRun } from "@piomio/shared";
import { freePort } from "@piomio/testkit";
import { Hub, loadConfig } from "../src/index.ts";
import { agentFromMarkdown } from "../src/agents.ts";
import { projectFlaky, projectStats, statsDays, statsText } from "../src/projects/stats.ts";
import { recordSpend } from "../src/spend.ts";

const fixtures = join(import.meta.dirname, "fixtures");
const git = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
const textOf = (r: ToolResult) => r.content.map((c) => (c.type === "text" ? c.text : "")).join("");
const MIN = 60_000;
const DAY = 24 * 60 * MIN;

async function until<T>(fn: () => T | undefined | false, what: string, timeoutMs = 15_000): Promise<T> {
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    const v = fn();
    if (v) return v as T;
    await new Promise((r) => setTimeout(r, 25));
  }
  throw new Error(`timed out waiting for ${what}`);
}

function repo(name: string): string {
  const dir = join(realpathSync(mkdtempSync(join(tmpdir(), "piomio-stats-repo-"))), name);
  mkdirSync(dir);
  git(dir, "init", "-q", "-b", "main");
  git(dir, "config", "user.email", "test@example.com");
  git(dir, "config", "user.name", "Test");
  writeFileSync(join(dir, "README.md"), "hello\n");
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "-m", "first");
  return dir;
}

describe("how a project's work went", () => {
  let hub: Hub;
  let shop: Project;
  let young: Project;
  let empty: Project;
  let session = "";
  let now = 0;
  const call = (name: string, input: unknown) => hub.gateway.call(session, name, input);
  const iso = (ms: number) => new Date(ms).toISOString();

  /** A flow that went code → review, with these jobs as its nodes' latest attempts. */
  const flow = (o: { round?: number; code: JobRun; review?: JobRun; ledger?: FlowLedger; decisions?: FlowDecision[] }): WorkflowRun => ({
    workflowId: "wf",
    name: "Review",
    stages: [
      { id: "code", nodes: [{ id: "code", kind: "code" }] },
      { id: "review", nodes: [{ id: "review", kind: "review", agent: "critic" }, { id: "tests", kind: "run", commands: ["test"] }] },
    ],
    at: 2,
    round: o.round ?? 0,
    maxRounds: 3,
    jobs: { code: o.code, review: o.review ?? { status: "pending", attempts: 0 }, tests: { status: "passed", attempts: 1 } },
    ...(o.ledger ? { ledger: o.ledger } : {}),
    ...(o.decisions ? { decisions: o.decisions } : {}),
  });
  /** A job whose latest attempt ended at `end` after `minutes`. */
  const job = (status: JobRun["status"], attempts: number, end: number, minutes: number, usd?: number, taskId?: string): JobRun => ({
    status,
    attempts,
    startedAt: iso(end - minutes * MIN),
    endedAt: iso(end),
    ...(usd !== undefined ? { cost: { usd } } : {}),
    ...(taskId ? { taskId } : {}),
  });
  /** A task of the project as the store keeps it, made `minutes` before it ended at `end`. */
  const make = (p: Project, title: string, status: Task["status"], end: number, minutes: number, f?: WorkflowRun): Task => {
    const t = hub.store.createTask({ agentId: "coder", title, goal: title, background: true, createdBy: "agent", projectId: p.id, status, ...(f ? { flow: f } : {}) });
    hub.db.prepare("update tasks set created_at = ?, updated_at = ? where id = ?").run(iso(end - minutes * MIN), iso(end), t.id);
    return hub.store.getTask(t.id)!;
  };
  /** A review node's own task, with the turns it spent. */
  const reviewTask = (p: Project, parent: Task, model: string): string => {
    const t = hub.store.createTask({ agentId: "critic", title: `${parent.title} · Review`, goal: "review", background: false, createdBy: "agent", kind: "stage", projectId: p.id, parentTaskId: parent.id, status: "done" });
    spent(t, "critic", model);
    return t.id;
  };
  const spent = (t: Task, agentId: string, model: string) =>
    recordSpend(hub.db, { agentId, brainRef: "fake@local", conversationId: t.conversationId, taskId: t.id, model, inputTokens: 100, outputTokens: 20, cacheReadTokens: 0, cacheWriteTokens: 0, costUsd: 0.1 });
  const setFlow = (t: Task, f: WorkflowRun, end: number) => {
    hub.store.updateTask(t.id, { flow: f });
    hub.db.prepare("update tasks set updated_at = ? where id = ?").run(iso(end), t.id);
  };

  beforeAll(async () => {
    const [port, consolePort, egressPort] = [await freePort(), await freePort(), await freePort()];
    const config = loadConfig(
      { PIOMIO_PORT: String(port), PIOMIO_DEVICES: "0", PIOMIO_CONSOLE_PORT: String(consolePort), PIOMIO_EGRESS_PORT: String(egressPort), TZ: "UTC" },
      { dataDir: mkdtempSync(join(tmpdir(), "piomio-stats-hub-")), builtinPluginsDirs: [join(fixtures, "plugins")], builtinAgentsDir: join(fixtures, "agents") },
    );
    hub = new Hub(config);
    await hub.start();
    await until(() => hub.brains.has("fake@local"), "the fake brain");
    hub.saveAgent(agentFromMarkdown("coder", "---\nname: Leo\ndescription: Writes code\nbrains: [fake@local]\n---\nYou are Leo.", "user"), "user");
    hub.saveAgent(agentFromMarkdown("critic", "---\nname: Ada\ndescription: Reviews code\nbrains: [fake@local]\n---\nYou are Ada.", "user"), "user");
    shop = await hub.projects.create({ name: "Shop", machine: "local", path: repo("shop"), agents: ["assistant", "coder", "critic"] });
    young = await hub.projects.create({ name: "Young", machine: "local", path: repo("young"), agents: ["assistant"] });
    empty = await hub.projects.create({ name: "Empty", machine: "local", path: repo("empty"), agents: ["assistant"] });
    session = hub.store.createSession({ conversationId: hub.store.agentConversation("assistant").id, agentId: "assistant", brainRef: "fake@local", background: false }).row.id;
    now = Date.now();
    const end = now - DAY;

    // Done at the first try: 30 minutes from start to done, $1.20, the person confirmed the coder's pick.
    const one = make(shop, "Dark mode", "done", end, 30);
    spent(one, "coder", "big-1");
    setFlow(
      one,
      flow({
        code: job("passed", 1, end - 10 * MIN, 10, 1),
        review: job("passed", 1, end, 5, 0.2, reviewTask(shop, one, "small-1")),
        ledger: { workMs: 20 * MIN, personMs: 5 * MIN, aheadMs: 2 * MIN },
        decisions: [{ id: "d1", question: "Blue or green?", assume: "Blue", stage: "code", askedAt: iso(end - 20 * MIN), answer: "Blue", answeredAt: iso(end - 5 * MIN), outcome: "confirmed" }],
      }),
      end,
    );
    // Done after one rework round: 90 minutes, $3.40, the person changed the coder's pick.
    const two = make(shop, "Checkout", "done", end, 90);
    spent(two, "coder", "big-1");
    setFlow(
      two,
      flow({
        round: 1,
        code: job("passed", 2, end - 10 * MIN, 20, 3),
        review: job("passed", 2, end, 5, 0.4, reviewTask(shop, two, "small-1")),
        ledger: { workMs: 40 * MIN, personMs: 60 * MIN, aheadMs: 0 },
        decisions: [{ id: "d1", question: "Tabs or a list?", assume: "Tabs", stage: "code", askedAt: iso(end - 60 * MIN), answer: "A list", answeredAt: iso(end - 30 * MIN), outcome: "changed" }],
      }),
      end,
    );
    // Done at the first try on two models (the coder's turns disagree), its review's task gone: 60 minutes, $2, no ledger.
    const three = make(shop, "Footer", "done", end, 60);
    spent(three, "coder", "big-1");
    spent(three, "coder", "big-2");
    setFlow(three, flow({ code: job("passed", 1, end - 10 * MIN, 30, 2), review: job("passed", 1, end, 5) }), end);
    // Failed in its code, with no spend rows at all.
    make(shop, "Search", "failed", end, 15, flow({ code: job("failed", 1, end, 15) }));
    make(shop, "Dropped", "cancelled", end, 5, flow({ code: { status: "running", attempts: 1, startedAt: iso(end - 5 * MIN) } }));
    make(shop, "Menu", "waiting_input", end, 5, flow({ code: job("passed", 1, end, 5, 9) }));
    // Done 40 days ago: outside the default 30 days.
    const old = now - 40 * DAY;
    make(shop, "Old banner", "done", old, 10, flow({ round: 2, code: job("passed", 3, old, 10, 5) }));

    make(young, "First", "done", end, 10, flow({ code: job("passed", 1, end, 10, 1) }));
    make(young, "Second", "done", end, 10, flow({ code: job("passed", 1, end, 10, 1) }));
  }, 60_000);

  afterAll(async () => {
    await hub?.stop();
  });

  it("counts how failures went: by class, kept nodes, the person's OK, flaky checks and the spend on repeats", async () => {
    const p = await hub.projects.create({ name: "Flaky", machine: "local", path: repo("flaky"), agents: ["assistant"] });
    const end = now - DAY;
    const tally = (o: Partial<FlowTally>): FlowTally => ({ conflict: 0, environment: 0, flake: 0, defect: 0, dispute: 0, kept: 0, yesKept: 0, yesAsked: 0, ...o });
    const a = flow({ round: 1, code: job("passed", 2, end, 10, 4), review: job("passed", 1, end, 5, 1) });
    a.tally = tally({ flake: 1, defect: 1, kept: 2, yesKept: 1, flaky: ["e2e", "lint"] });
    const b = flow({ code: job("passed", 1, end, 10, 2), review: job("passed", 3, end, 5, 3) });
    b.tally = tally({ flake: 1, conflict: 1, yesAsked: 1, flaky: ["e2e"] });
    make(p, "One", "done", end, 30, a);
    make(p, "Two", "failed", end, 30, b);
    // A task still at work is not counted.
    const c = flow({ code: job("running", 1, end, 10, 9) });
    c.tally = tally({ flake: 5, flaky: ["e2e"] });
    make(p, "Three", "running", end, 30, c);
    const s = projectStats(hub, p.id, { now: new Date(now) });
    expect(s.rework?.byClass).toEqual({ conflict: 1, environment: 0, flake: 2, defect: 1, dispute: 0 });
    expect(s.rework).toMatchObject({ kept: 2, yesKept: 1, yesAsked: 1 });
    expect(s.rework?.flaky[0]).toEqual({ name: "e2e", n: 2 });
    expect(s.rework?.flaky).toEqual([{ name: "e2e", n: 2 }, { name: "lint", n: 1 }]);
    // Each job's cost split evenly over its attempts: 4·½ + 1·0 + 2·0 + 3·⅔ over 10.
    expect(s.rework?.repeatShare).toBeCloseTo((4 / 2 + (3 * 2) / 3) / 10, 6);
    expect(projectFlaky(hub, p.id, { now: new Date(now) })).toEqual(["e2e"]);
  });

  it("reads the days to look back at: 30 by default, a whole number from 1 to 365", () => {
    expect([statsDays(undefined), statsDays(""), statsDays("abc"), statsDays(0), statsDays(-3), statsDays("7"), statsDays(7.9), statsDays(100_000)]).toEqual([30, 30, 30, 30, 30, 7, 7, 365]);
  });

  it("an empty project has zeros, no rows and no advice", () => {
    const s = projectStats(hub, empty.id, { now: new Date(now) });
    expect(s).toMatchObject({ projectId: empty.id, days: 30, tasks: { done: 0, failed: 0, cancelled: 0, atWork: 0 }, finished: 0, enough: false, decisions: { confirmed: 0, changed: 0 }, rows: [], advice: "" });
    expect(s.since).toBe(iso(now - 30 * DAY));
    for (const k of ["medianMs", "avgRounds", "noRework", "cost", "time"] as const) expect(s[k]).toBeUndefined();
    expect(statsText(s, "Empty")).toContain("Not enough history yet: 0 finished tasks, and the numbers start at 3.");
  });

  it("two finished tasks are not enough history: the numbers are there, the advice is not", () => {
    const s = projectStats(hub, young.id, { now: new Date(now) });
    expect(s).toMatchObject({ tasks: { done: 2 }, finished: 2, enough: false, advice: "", noRework: 1, cost: { totalUsd: 2, medianUsd: 1, tasks: 2 } });
    expect(s.rows).toEqual([{ kind: "code", agentId: "coder", agentName: "Leo", runs: 2, firstPass: 2, share: 1, avgUsd: 1, avgAttemptMs: 10 * MIN }]);
    expect(statsText(s, "Young")).toContain("Not enough history yet: 2 finished tasks");
  });

  it("counts the tasks, the rework, the cost, the time and the person's answers of the last 30 days", () => {
    const s = projectStats(hub, shop.id, { now: new Date(now) });
    expect(s.tasks).toEqual({ done: 3, failed: 1, cancelled: 1, atWork: 1 });
    expect(s).toMatchObject({ finished: 4, enough: true, medianMs: 60 * MIN, avgRounds: 0.33, noRework: 0.6667 });
    // The task still at work and the cancelled one are not measured: $9 of the first is nowhere.
    expect(s.cost).toEqual({ totalUsd: 6.6, medianUsd: 2, tasks: 3 });
    expect(s.time).toEqual({ workMs: 60 * MIN, personMs: 65 * MIN, aheadMs: 2 * MIN, tasks: 2 });
    expect(s.decisions).toEqual({ confirmed: 1, changed: 1 });
  });

  it("gives a row per node kind and who ran it, with the brain and model only where the turns agree", () => {
    const s = projectStats(hub, shop.id, { now: new Date(now) });
    const row = (kind: string, brain?: string, model?: string) => s.rows.find((r) => r.kind === kind && r.brain === brain && r.model === model);
    // Most runs first; the script node (tests) is nobody's row.
    expect(s.rows.map((r) => r.runs)).toEqual([2, 2, 1, 1, 1]);
    expect(s.rows[0]).toEqual({ kind: "code", agentId: "coder", agentName: "Leo", brain: "fake", model: "big-1", runs: 2, firstPass: 1, share: 0.5, avgUsd: 2, avgAttemptMs: 15 * MIN });
    expect(s.rows[1]).toEqual({ kind: "review", agentId: "critic", agentName: "Ada", brain: "fake", model: "small-1", runs: 2, firstPass: 1, share: 0.5, avgUsd: 0.3, avgAttemptMs: 5 * MIN });
    // Two models in one run: the brain alone. No spend rows: the agent alone (the failed code, the review whose task is gone).
    expect(row("code", "fake")).toMatchObject({ agentId: "coder", runs: 1, firstPass: 1, avgUsd: 2 });
    expect(row("code")).toEqual({ kind: "code", agentId: "coder", agentName: "Leo", runs: 1, firstPass: 0, share: 0, avgAttemptMs: 15 * MIN });
    expect(row("review")).toEqual({ kind: "review", agentId: "critic", agentName: "Ada", runs: 1, firstPass: 1, share: 1, avgAttemptMs: 5 * MIN });
    expect(s.rows.some((r) => (r.kind as string) === "run")).toBe(false);
  });

  it("writes the advice an agent reads: plain facts, a line each, at most eight", () => {
    const s = projectStats(hub, shop.id, { now: new Date(now) });
    const lines = s.advice.split("\n");
    expect(lines.length).toBeLessThanOrEqual(8);
    expect(lines[0]).toBe("4 tasks finished in the last 30 days: 3 done, 1 failed.");
    expect(lines[1]).toBe("Of the done ones: 67% needed no rework (0.3 rework rounds a task on average); the median one took 1h from start to done; the median one cost $2.00 ($6.60 in all).");
    expect(lines[2]).toBe("Time: 1h at work, 1h 5m waiting for the person. Choices the coders left to the person: 1 confirmed as assumed, 1 changed. About 26% of the node spend went to repeated attempts.");
    expect(lines[3]).toBe("Code by Leo (fake, big-1): 2 runs, 1 never sent back or retried (50%), $2.00 a run on average, 15m an attempt.");
    expect(lines[4]).toBe("Review by Ada (fake, small-1): 2 runs, 1 approved at the first look (50%), $0.30 a run on average, 5m an attempt.");
    expect(s.advice).toContain("Review by Ada: 1 run, 1 approved at the first look (100%), 5m an attempt.");
  });

  it("looks as far back as asked: 60 days take the old task in, 1 day none", () => {
    const wide = projectStats(hub, shop.id, { days: 60, now: new Date(now) });
    expect(wide).toMatchObject({ days: 60, tasks: { done: 4, failed: 1, cancelled: 1, atWork: 1 }, finished: 5, avgRounds: 0.75, noRework: 0.5 });
    expect(wide.cost).toEqual({ totalUsd: 11.6, medianUsd: 2.7, tasks: 4 });
    expect(wide.rows.find((r) => r.kind === "code" && !r.brain)).toMatchObject({ runs: 2, firstPass: 0 });
    // What ended a day ago is outside the last 12 hours; the task at work is still at work.
    const narrow = projectStats(hub, shop.id, { days: 1, now: new Date(now + 12 * 60 * MIN) });
    expect(narrow).toMatchObject({ tasks: { done: 0, failed: 0, cancelled: 0, atWork: 1 }, finished: 0, enough: false, rows: [], advice: "" });
  });

  it("serves it to the clients: GET /api/projects/:id/stats?days=", async () => {
    const base = `http://127.0.0.1:${hub.config.port}`;
    expect((await fetch(`${base}/api/projects/${shop.id}/stats`)).status).toBe(401);
    const setup = await fetch(base + "/api/auth/setup", { method: "POST", headers: { "content-type": "application/json", origin: base }, body: JSON.stringify({ token: hub.auth.setupToken, password: "stats-test-pass" }) });
    const cookie = setup.headers.get("set-cookie")!.split(";")[0]!;
    const get = async (path: string) => {
      const r = await fetch(base + path, { headers: { cookie } });
      return { status: r.status, body: (await r.json()) as ProjectStats };
    };
    const month = await get(`/api/projects/${shop.id}/stats`);
    expect(month.status).toBe(200);
    expect(month.body).toMatchObject({ projectId: shop.id, days: 30, tasks: { done: 3, failed: 1, cancelled: 1, atWork: 1 }, finished: 4, enough: true, cost: { totalUsd: 6.6 } });
    expect(month.body.rows).toHaveLength(5);
    expect(month.body.advice).toContain("Code by Leo (fake, big-1)");
    expect((await get(`/api/projects/${shop.id}/stats?days=60`)).body).toMatchObject({ days: 60, tasks: { done: 4 } });
    expect((await get(`/api/projects/${shop.id}/stats?days=100000`)).body.days).toBe(365);
    expect((await get(`/api/projects/${empty.id}/stats`)).body).toMatchObject({ enough: false, rows: [], advice: "" });
    expect((await get("/api/projects/prj_nope/stats")).status).toBe(404);
  });

  it("project_stats tells an agent the totals and the rows, or that there is not enough history", async () => {
    const out = textOf(await call("project_stats", { project: "Shop" }));
    expect(out).toContain("How the work on “Shop” went in the last 30 days");
    expect(out).toContain("Tasks: 3 done, 1 failed, 1 cancelled in that time; 1 not finished yet.");
    expect(out).toContain("Of the done ones: 67% needed no rework");
    expect(out).toContain("- Code by Leo (fake, big-1): 2 runs, 1 never sent back or retried (50%)");
    expect(out).toContain("- Review by Ada: 1 run, 1 approved at the first look (100%)");
    expect(out).toContain("API-price equivalent");
    expect(textOf(await call("project_stats", { project: shop.id, days: 60 }))).toContain("Tasks: 4 done, 1 failed, 1 cancelled in that time");
    expect(textOf(await call("project_stats", { project: "Empty" }))).toContain("Not enough history yet: 0 finished tasks");
    const none = await call("project_stats", { project: "Nope" });
    expect(none.isError).toBe(true);
    expect(textOf(none)).toContain("No project “Nope”");
  });

  it("project_info carries the block once there is enough history, and not before", async () => {
    const info = textOf(await call("project_info", { project: "Shop" }));
    expect(info).toContain("What worked here (last 30 days; dollars at API prices; project_stats has more):\n4 tasks finished in the last 30 days: 3 done, 1 failed.");
    expect(info).toContain("Code by Leo (fake, big-1): 2 runs");
    expect(textOf(await call("project_info", { project: "Young" }))).not.toContain("What worked here");
    expect(textOf(await call("project_info", { project: "Empty" }))).not.toContain("What worked here");
  });
});
