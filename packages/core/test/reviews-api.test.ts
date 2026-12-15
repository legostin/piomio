// The reviews API (server/api.ts): a task's reviews, one review, marks on its items from any device, accept, send
// back, and what each evidence reference shows.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Project, Review, Task, WorkflowRun } from "@piomio/shared";
import { freePort } from "@piomio/testkit";
import { Hub, loadConfig } from "../src/index.ts";

const fixtures = join(import.meta.dirname, "fixtures");
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const git = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8" }).trim();

async function until<T>(fn: () => T | undefined | false, what: string, timeoutMs = 30_000): Promise<T> {
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    const v = fn();
    if (v) return v;
    await sleep(25);
  }
  throw new Error(`timed out waiting for ${what}`);
}

function repo(): string {
  const dir = join(realpathSync(mkdtempSync(join(tmpdir(), "owl-rapi-"))), "site");
  mkdirSync(dir);
  git(dir, "init", "-q", "-b", "main");
  git(dir, "config", "user.email", "test@example.com");
  git(dir, "config", "user.name", "Test");
  writeFileSync(join(dir, "README.md"), "hello\n");
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "-m", "first");
  return dir;
}

describe("reviews API", () => {
  let hub: Hub;
  let project: Project;
  let base: string;
  let one: Record<string, string>;
  let two: Record<string, string>;
  const device = () => {
    const { token, session } = hub.auth.createSession("main");
    return { cookie: `piomio_session=${token}`, origin: base, "x-csrf": session.csrf, "content-type": "application/json" };
  };
  const get = (path: string, headers = one) => fetch(`${base}${path}`, { headers });
  const send = (method: string, path: string, body?: unknown, headers = one) => fetch(`${base}${path}`, { method, headers, body: JSON.stringify(body ?? {}) });
  const task = (id: string) => hub.store.getTask(id)!;

  /** A task at its gate with the hub's facts review: one item, the change of a.txt. */
  const atGate = async (title: string): Promise<{ t: Task; r: Review }> => {
    const t = hub.runner.createTask({ agentId: "assistant", title, goal: "Fix it. LINGER", background: true, createdBy: "user", projectId: project.id, flow: hub.runner.flows.runFor(project, "Code then look") as WorkflowRun });
    const wt = await until(() => task(t.id).flow?.jobs.code?.status === "running" && task(t.id).worktree, "the coder");
    writeFileSync(join(wt, `${title}.txt`), "a\n");
    git(wt, "add", "-A");
    git(wt, "-c", "user.email=t@t", "-c", "user.name=t", "commit", "-q", "-m", title);
    const rid = await until(() => task(t.id).flow?.jobs.you?.reviewId, "the review");
    return { t: task(t.id), r: hub.reviews.get(rid)! };
  };

  beforeAll(async () => {
    const [port, consolePort, egressPort] = [await freePort(), await freePort(), await freePort()];
    const config = loadConfig(
      { PIOMIO_PORT: String(port), PIOMIO_DEVICES: "0", PIOMIO_CONSOLE_PORT: String(consolePort), PIOMIO_EGRESS_PORT: String(egressPort), TZ: "UTC" },
      { dataDir: mkdtempSync(join(tmpdir(), "owl-rapi-hub-")), builtinPluginsDirs: [join(fixtures, "plugins")], builtinAgentsDir: join(fixtures, "agents") },
    );
    hub = new Hub(config);
    await hub.start();
    await until(() => hub.brains.has("fake@local"), "the fake brain");
    base = `http://127.0.0.1:${hub.config.port}`;
    one = device();
    two = device();
    project = await hub.projects.create({ name: "Site", machine: "local", path: repo(), agents: ["assistant"] });
    project = hub.projects.saveWorkflow(project.id, { name: "Code then look", maxRounds: 3, stages: [{ id: "code", nodes: [{ id: "code", kind: "code" }] }, { id: "you", nodes: [{ id: "you", kind: "gate" }] }] });
  }, 60_000);

  afterAll(async () => {
    await hub?.stop();
  });

  it("lists a task's reviews, reads one, and shows git's diff for its evidence", async () => {
    const { t, r } = await atGate("listed");
    const list = (await (await get(`/api/tasks/${t.id}/reviews`)).json()) as Review[];
    expect(list.map((x) => x.id)).toEqual([r.id]);
    expect(((await (await get(`/api/reviews/${r.id}`)).json()) as Review).summary).toBe(r.summary);
    expect((await get("/api/reviews/rv_nope")).status).toBe(404);
    const ev = (await (await get(`/api/reviews/${r.id}/evidence/i1/0`)).json()) as { kind: string; from: string; diff: string };
    expect(ev).toMatchObject({ kind: "diff", from: "git" });
    expect(ev.diff).toContain("+a");
    await hub.runner.flows.act(t.id, "finish");
  }, 60_000);

  it("marks from two devices both stay; accept keeps them; a mark after the answer is refused", async () => {
    const { t, r } = await atGate("two-devices");
    const told: Review[] = [];
    const off = hub.bus.on("review.updated", (x) => x.id === r.id && told.push(x));
    const a = await send("PATCH", `/api/reviews/${r.id}/items/i1`, { ok: true }, one);
    const b = await send("PATCH", `/api/reviews/${r.id}/items/i1`, { comment: "looks fine" }, two);
    expect([a.status, b.status]).toEqual([200, 200]);
    const accepted = await send("POST", `/api/reviews/${r.id}/accept`, {});
    expect(accepted.status).toBe(200);
    expect(((await accepted.json()) as Task).flow!.jobs.you.status).toBe("passed");
    off();
    const stored = hub.reviews.get(r.id)!;
    expect(stored.status).toBe("accepted");
    expect(stored.items[0]).toMatchObject({ ok: true, comment: "looks fine" });
    expect(told.filter((x) => x.status === "open").length).toBeGreaterThanOrEqual(2);
    const late = await send("PATCH", `/api/reviews/${r.id}/items/i1`, { ok: false });
    expect(late.status).toBe(409);
    await until(() => ["done", "waiting_input"].includes(task(t.id).status), "the end");
    if (task(t.id).status !== "done") await hub.runner.flows.act(t.id, "finish");
  }, 60_000);

  it("a page its gate went on without reads as superseded and refuses an answer in words, not 'nothing waits'", async () => {
    const { t, r } = await atGate("stale");
    const stray = hub.reviews.create({ taskId: t.id, nodeId: "you", round: r.round, summary: "the other replica's page", items: [{ id: "i1", title: "X", evidence: [] }] });
    const listed = (await (await get(`/api/tasks/${t.id}/reviews`)).json()) as Review[];
    expect(listed.find((x) => x.id === stray.id)).toMatchObject({ status: "superseded", supersededBy: r.id });
    expect(listed.find((x) => x.id === r.id)!.status).toBe("open");
    const again = hub.reviews.create({ taskId: t.id, nodeId: "you", round: r.round, summary: "another", items: [{ id: "i1", title: "X", evidence: [] }] });
    const accept = await send("POST", `/api/reviews/${again.id}/accept`, {});
    expect(accept.status).toBe(409);
    expect(((await accept.json()) as { error: string }).error).toContain("no longer current");
    expect(hub.reviews.get(again.id)!.status).toBe("superseded");
    expect(task(t.id).flow!.jobs.you).toMatchObject({ status: "waiting", reviewId: r.id });
    await hub.runner.flows.act(t.id, "finish");
  }, 60_000);

  it("send back needs an unticked item or a note; then the review is sent back", async () => {
    const { t, r } = await atGate("sent");
    for (const i of r.items) await send("PATCH", `/api/reviews/${r.id}/items/${i.id}`, { ok: true });
    const none = await send("POST", `/api/reviews/${r.id}/send-back`, {});
    expect(none.status).toBe(409);
    expect(((await none.json()) as { error: string }).error).toContain("Nothing to send back");
    const long = "x".repeat(5000);
    await send("PATCH", `/api/reviews/${r.id}/items/i1`, { ok: null, comment: long });
    expect(hub.reviews.get(r.id)!.items[0].comment!.length).toBe(4000);
    const back = await send("POST", `/api/reviews/${r.id}/send-back`, { note: "again" });
    expect(back.status).toBe(200);
    expect(hub.reviews.get(r.id)).toMatchObject({ status: "sent_back", note: "again" });
    await hub.runner.flows.act(t.id, "finish");
  }, 60_000);
});
