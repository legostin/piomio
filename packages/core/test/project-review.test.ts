// The review page in a project task's workflow (projects/workflow.ts + reviews.ts + evidence.ts): a gate asks the agent
// that did the work for a review, the hub falls back to facts, the person accepts or sends back, and the next round
// carries their comments. Spec: docs/superpowers/specs/2026-12-08-review-page-design.md (Part 3).
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Message, Project, Review, Task, Workflow, WorkflowRun } from "@piomio/shared";
import { freePort } from "@piomio/testkit";
import { Hub, loadConfig } from "../src/index.ts";

const fixtures = join(import.meta.dirname, "fixtures");
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const git = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
const textOf = (m: Message) => m.parts.flatMap((p) => (p.type === "text" ? [p.text] : [])).join("");

async function until<T>(fn: () => T | undefined | false | Promise<T | undefined | false>, what: string, timeoutMs = 30_000): Promise<T> {
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    const v = await fn();
    if (v) return v;
    await sleep(25);
  }
  throw new Error(`timed out waiting for ${what}`);
}

function repo(): string {
  const dir = join(realpathSync(mkdtempSync(join(tmpdir(), "owl-review-"))), "site");
  mkdirSync(dir);
  git(dir, "init", "-q", "-b", "main");
  git(dir, "config", "user.email", "test@example.com");
  git(dir, "config", "user.name", "Test");
  writeFileSync(join(dir, "README.md"), "hello\n");
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "-m", "first");
  return dir;
}

const CODE_GATE: Omit<Workflow, "id"> = { name: "Code then look", maxRounds: 3, stages: [{ id: "code", nodes: [{ id: "code", kind: "code" }] }, { id: "you", nodes: [{ id: "you", kind: "gate" }] }] };

describe("reviews in a project task's workflow", () => {
  let hub: Hub;
  let project: Project;
  const task = (id: string) => hub.store.getTask(id)!;
  const reviewOf = (id: string) => {
    const rid = task(id).flow?.jobs.you?.reviewId;
    return rid ? hub.reviews.get(rid) : undefined;
  };
  /** The task's own session: tools called "as" its agent. */
  const submit = (t: Task, input: unknown) => {
    const s = hub.store.activeSession(t.conversationId, t.agentId) ?? hub.store.createSession({ conversationId: t.conversationId, taskId: t.id, agentId: t.agentId, brainRef: "fake@local", background: true }).row;
    return hub.gateway.call(s.id, "review_submit", input);
  };
  /** "LINGER" in the goal keeps the coder's first turn 0.8 s (the test commits meanwhile); in the title, each review turn. */
  const start = (title: string, flow: string, goal = "Fix it.") =>
    hub.runner.createTask({ agentId: "assistant", title, goal, background: true, createdBy: "user", projectId: project.id, flow: hub.runner.flows.runFor(project, flow) as WorkflowRun });
  /** The coder commits a file in its worktree (the fake brain writes nothing itself). */
  const commit = (t: Task, file: string, text: string) => {
    const wt = task(t.id).worktree!;
    writeFileSync(join(wt, file), text);
    git(wt, "add", "-A");
    git(wt, "-c", "user.email=t@t", "-c", "user.name=t", "commit", "-q", "-m", `touch ${file}`);
  };

  beforeAll(async () => {
    const [port, consolePort, egressPort] = [await freePort(), await freePort(), await freePort()];
    const config = loadConfig(
      { PIOMIO_PORT: String(port), PIOMIO_DEVICES: "0", PIOMIO_CONSOLE_PORT: String(consolePort), PIOMIO_EGRESS_PORT: String(egressPort), TZ: "UTC" },
      { dataDir: mkdtempSync(join(tmpdir(), "owl-review-hub-")), builtinPluginsDirs: [join(fixtures, "plugins")], builtinAgentsDir: join(fixtures, "agents") },
    );
    hub = new Hub(config);
    await hub.start();
    await until(() => hub.brains.has("fake@local"), "the fake brain");
    hub.runner.flows.configure({ pollMs: 50, noChecksMs: 200 });
    project = await hub.projects.create({ name: "Site", machine: "local", path: repo(), agents: ["assistant"] });
    project = hub.projects.saveWorkflow(project.id, CODE_GATE);
  }, 60_000);

  afterAll(async () => {
    await hub?.stop();
  });

  it("a gate asks the coder for a review; without one the hub's facts page opens", async () => {
    const t = start("Facts", "Code then look", "Fix it. LINGER");
    await until(() => task(t.id).flow?.jobs.code?.status === "running" && task(t.id).worktree, "the coder");
    commit(t, "a.txt", "a\n");
    const r = await until(() => reviewOf(t.id), "the facts review");
    expect(r.facts).toBe(true);
    expect(r.status).toBe("open");
    expect(r.items[0]).toMatchObject({ title: "Changes in Site", evidence: [{ kind: "diff" }, { kind: "commits" }] });
    const parts = hub.store.listMessages(t.conversationId, { limit: 100 }).flatMap((m) => m.parts);
    expect(parts).toContainEqual({ type: "review", reviewId: r.id });
    // The review request reached the coder, marked as such.
    expect(hub.store.listMessages(t.conversationId, { limit: 100 }).some((m) => m.role === "system" && textOf(m).startsWith("[Review]"))).toBe(true);
    await until(() => task(t.id).flow?.jobs.you?.summary === "Ready to check · 1 item" && !task(t.id).flow?.reviewAsk, "the gate's summary");
    expect(task(t.id).status).toBe("waiting_input");
    await hub.runner.flows.act(t.id, "finish");
  }, 60_000);

  it("a review_submit replaces the facts page while it has no marks; not after", async () => {
    const t = start("Agent's own", "Code then look", "Fix it. LINGER");
    await until(() => task(t.id).worktree && task(t.id).flow?.jobs.code?.status === "running", "the coder");
    commit(t, "b.txt", "b\n");
    const facts = await until(() => reviewOf(t.id), "the facts review");
    const ok = await submit(task(t.id), { summary: "Added b", doubts: "Not sure about b", items: [{ title: "File b", evidence: [{ kind: "diff", path: "b.txt" }] }, { title: "Nothing else", evidence: [{ kind: "note", text: "only b" }] }] });
    expect(ok.isError, JSON.stringify(ok)).toBeFalsy();
    expect(hub.reviews.get(facts.id)!.status).toBe("replaced");
    const mine = reviewOf(t.id)!;
    expect(mine.id).not.toBe(facts.id);
    expect(mine.items.map((i) => i.title)).toEqual(["File b", "Nothing else"]);
    expect(mine.doubts).toBe("Not sure about b");
    hub.reviews.mark(mine.id, "i1", { ok: true });
    const late = await submit(task(t.id), { summary: "Again", items: [{ title: "X" }] });
    expect(late.isError).toBe(true);
    expect(JSON.stringify(late)).toContain("No review is asked of you now.");
    await hub.runner.flows.act(t.id, "finish");
  }, 60_000);

  it("accept answers the review and passes the gate", async () => {
    project = hub.projects.saveWorkflow(project.id, { name: "Look then ship", maxRounds: 2, stages: [...CODE_GATE.stages, { id: "ship", nodes: [{ id: "ship", kind: "ship", ship: { pr: false, waitCi: false, merge: false } }] }] });
    const t = start("Accept", "Look then ship", "Fix it. LINGER");
    await until(() => task(t.id).worktree && task(t.id).flow?.jobs.code?.status === "running", "the coder");
    commit(t, "c.txt", "c\n");
    const r = await until(() => reviewOf(t.id), "the review");
    await hub.runner.flows.answerReview(r.id, "accept", { by: "user" });
    expect(hub.reviews.get(r.id)).toMatchObject({ status: "accepted", by: "user" });
    expect(task(t.id).flow!.jobs.you.status).toBe("passed");
    await until(() => task(t.id).status === "done", "the end");
  }, 60_000);

  it("send back reworks with the structured text; the next review carries the comment and the answer", async () => {
    const t = start("Send back", "Code then look", "Fix it. LINGER");
    await until(() => task(t.id).worktree && task(t.id).flow?.jobs.code?.status === "running", "the coder");
    commit(t, "d.txt", "d\n");
    await until(() => reviewOf(t.id), "the facts review");
    await submit(task(t.id), { summary: "Added d", items: [{ title: "Cache", evidence: [{ kind: "diff" }] }, { title: "Docs" }] });
    const first = reviewOf(t.id)!;
    hub.reviews.mark(first.id, "i1", { comment: "use the cache" });
    hub.reviews.mark(first.id, "i2", { ok: true });
    await hub.runner.flows.answerReview(first.id, "send_back", { by: "user" });
    expect(hub.reviews.get(first.id)!.status).toBe("sent_back");
    expect(task(t.id).flow!.round).toBe(1);
    const said = () => hub.store.listMessages(t.conversationId, { limit: 200 }).map(textOf).join("\n");
    await until(() => said().includes("- Cache (item i1): use the cache"), "the send-back text in the coder's turn");
    // The next gate: the review request quotes the comment to answer.
    await until(() => task(t.id).flow!.jobs.you?.status === "waiting" && task(t.id).flow!.round === 1 && reviewOf(t.id)?.round === 1, "the second review");
    expect(said()).toMatch(/i1 “Cache”: use the cache/);
    const ok = await submit(task(t.id), { summary: "Cached", items: [{ title: "Cache", evidence: [{ kind: "diff" }] }], answers: [{ itemId: "i1", text: "done, 5 min" }] });
    expect(ok.isError, JSON.stringify(ok)).toBeFalsy();
    expect(reviewOf(t.id)!.items[0].prev).toEqual({ comment: "use the cache", answer: "done, 5 min" });
    await hub.runner.flows.act(t.id, "finish");
  }, 60_000);

  it("a review says the work read outside content when the coder's session did (not only the task)", async () => {
    const t = start("Tainted session", "Code then look", "Fix it. LINGER");
    await until(() => task(t.id).worktree && task(t.id).flow?.jobs.code?.status === "running" && hub.store.activeSession(t.conversationId, t.agentId), "the coder");
    hub.store.db.prepare("update sessions set tainted = 1 where conversation_id = ?").run(t.conversationId);
    const r = await until(() => reviewOf(t.id), "the review");
    expect(task(t.id).tainted).toBeFalsy();
    expect(r.tainted).toBe(true);
    await hub.runner.flows.act(t.id, "finish");
  }, 60_000);

  it("a review is closed when its gate stops waiting without an answer: skip, finish, cancel", async () => {
    const atGate = async (title: string) => {
      const t = start(title, "Code then look", "Fix it.");
      return { t, r: await until(() => reviewOf(t.id), "the review") };
    };
    const skipped = await atGate("Skip the gate");
    await hub.runner.flows.act(skipped.t.id, "skip", { node: "you" });
    expect(hub.reviews.get(skipped.r.id)!.status).toBe("closed");
    const finished = await atGate("Finish at the gate");
    await hub.runner.flows.act(finished.t.id, "finish");
    expect(hub.reviews.get(finished.r.id)!.status).toBe("closed");
    const cancelled = await atGate("Cancel at the gate");
    hub.runner.cancelTask(cancelled.t.id);
    await until(() => hub.reviews.get(cancelled.r.id)!.status === "closed", "the cancelled task's review closed");
  }, 60_000);

  it("a page its gate does not point at is superseded: answering it is refused, a read heals it, the gate's answer closes it", async () => {
    const t = start("Two pages", "Code then look", "Fix it.");
    const r = await until(() => reviewOf(t.id), "the review");
    // A page another replica made for the same gate while it also led: open, but the gate waits on `r`.
    const stray = () => hub.reviews.create({ taskId: t.id, nodeId: "you", round: r.round, summary: "the other replica's page", items: [{ id: "i1", title: "X", evidence: [] }] });
    const first = stray();
    await expect(hub.runner.flows.answerReview(first.id, "accept", { by: "user" })).rejects.toMatchObject({ key: "review.superseded" });
    expect(hub.reviews.get(first.id)).toMatchObject({ status: "superseded", supersededBy: r.id, by: "hub" });
    // Nothing moved: the gate still waits on its own page.
    expect(task(t.id).flow!.jobs.you).toMatchObject({ status: "waiting", reviewId: r.id });
    expect(hub.reviews.get(r.id)!.status).toBe("open");
    expect(() => hub.reviews.mark(first.id, "i1", { ok: true })).toThrow(expect.objectContaining({ key: "review.superseded" }));
    // A read (the page, the task's list) puts a stray page right.
    const second = stray();
    hub.runner.flows.healReviews(t.id);
    expect(hub.reviews.get(second.id)!.status).toBe("superseded");
    // The gate's own answer leaves no other page of it open.
    const third = stray();
    await hub.runner.flows.answerReview(r.id, "accept", { by: "user" });
    expect(hub.reviews.get(r.id)!.status).toBe("accepted");
    expect(hub.reviews.get(third.id)).toMatchObject({ status: "superseded", supersededBy: r.id });
    expect(hub.reviews.open(t.id)).toBeUndefined();
    await until(() => task(t.id).status === "done" || task(t.id).status === "waiting_input", "the end");
    if (task(t.id).status !== "done") await hub.runner.flows.act(t.id, "finish");
  }, 60_000);

  it("the hub's start puts right pages left open that nothing points at; a task that is over closes them", async () => {
    const t = start("Stray at start", "Code then look", "Fix it.");
    const r = await until(() => reviewOf(t.id), "the review");
    await hub.runner.flows.act(t.id, "finish");
    // An older hub left one open after the task was over, and one at a gate that passed on another page.
    const leftOver = hub.reviews.create({ taskId: t.id, nodeId: "you", round: r.round, summary: "left over", items: [] });
    const t2 = start("Passed on another page", "Code then look", "Fix it.");
    const r2 = await until(() => reviewOf(t2.id), "the second review");
    const stale = hub.reviews.create({ taskId: t2.id, nodeId: "you", round: r2.round, summary: "stale", items: [] });
    // As an older hub left it: the gate passed and nothing closed the other page.
    hub.store.db.prepare("update reviews set status = 'accepted' where id = ?").run(r2.id);
    const f = task(t2.id).flow!;
    f.jobs.you = { ...f.jobs.you, status: "passed" };
    hub.store.updateTask(t2.id, { flow: f });
    hub.runner.flows.resume();
    expect(hub.reviews.get(leftOver.id)!.status).toBe("closed");
    expect(hub.reviews.get(stale.id)).toMatchObject({ status: "superseded", supersededBy: r2.id });
    await hub.runner.flows.act(t2.id, "finish").catch(() => {});
  }, 60_000);

  it("Back to rework from the panel (or a tool) carries the item comments too, with the note", async () => {
    const t = start("Panel send back", "Code then look", "Fix it. LINGER");
    await until(() => task(t.id).worktree && task(t.id).flow?.jobs.code?.status === "running", "the coder");
    commit(t, "p.txt", "p\n");
    const r = await until(() => reviewOf(t.id), "the facts review");
    hub.reviews.mark(r.id, "i1", { comment: "split the file" });
    await hub.runner.flows.act(t.id, "rework", { node: "you", note: "and rename it" });
    expect(hub.reviews.get(r.id)!.status).toBe("sent_back");
    // The coder's rework turn itself (not the next review request) carries both.
    const turns = () => hub.store.listMessages(t.conversationId, { limit: 200 }).map(textOf).filter((x) => !x.startsWith("[Review]"));
    await until(() => turns().some((x) => x.includes("and rename it")), "the rework turn");
    expect(turns().find((x) => x.includes("and rename it"))).toContain("split the file");
    await hub.runner.flows.act(t.id, "finish");
  }, 60_000);

  it("a rework while the review turn still runs: that turn's end neither opens a facts page nor passes the new attempt", async () => {
    const t = start("Rework at once LINGER", "Code then look", "Fix it. LINGER");
    await until(() => task(t.id).worktree && task(t.id).flow?.jobs.code?.status === "running", "the coder");
    commit(t, "e.txt", "e\n");
    await until(() => task(t.id).flow?.reviewAsk, "the review turn");
    await hub.runner.flows.act(t.id, "rework", { note: "again" });
    await until(() => task(t.id).flow!.round === 1 && task(t.id).flow!.jobs.you?.status === "waiting" && reviewOf(t.id), "the gate of round 1", 30_000);
    const all = hub.reviews.forTask(t.id);
    expect(all.filter((r) => r.round === 0)).toEqual([]);
    expect(reviewOf(t.id)!.round).toBe(1);
    expect(task(t.id).flow!.jobs.code.attempts).toBe(2);
    await hub.runner.flows.act(t.id, "finish");
  }, 60_000);

  it("a flow without a code node sends back to its last agent stage, which hears the comments and its last result", async () => {
    project = hub.projects.saveWorkflow(project.id, { name: "Write then look", maxRounds: 3, stages: [{ id: "write", nodes: [{ id: "write", kind: "agent", prompt: "Write the docs." }] }, { id: "you", nodes: [{ id: "you", kind: "gate" }] }] });
    const t = start("Docs", "Write then look");
    const first = await until(() => reviewOf(t.id), "the review");
    const child1 = task(t.id).flow!.jobs.write.taskId!;
    hub.reviews.mark(first.id, first.items[0].id, { comment: "shorter please" });
    await hub.runner.flows.answerReview(first.id, "send_back", { by: "user" });
    const child2 = await until(() => {
      const id = task(t.id).flow!.jobs.write.taskId;
      return id && id !== child1 && id;
    }, "a new child");
    const goal = task(child2).goal;
    expect(goal).toContain("Sent back by the person:");
    expect(goal).toContain("shorter please");
    expect(goal).toContain("Your previous result:");
    await hub.runner.flows.act(t.id, "finish");
  }, 60_000);

  it("after a restart a gate still waiting for its review gets the facts page", async () => {
    const flow = hub.runner.flows.runFor(project, "Code then look") as WorkflowRun;
    const at = new Date().toISOString();
    const f: WorkflowRun = { ...flow, at: 1, reviewAsk: { writer: "gone", node: "you", at }, jobs: { code: { status: "passed", attempts: 1, startedAt: at, endedAt: at }, you: { status: "waiting", attempts: 1, startedAt: at } } };
    const t = hub.store.createTask({ agentId: "assistant", title: "Restarted", goal: "g", background: true, createdBy: "user", projectId: project.id, flow: f, status: "waiting_input" });
    hub.runner.flows.resume();
    const r = await until(() => reviewOf(t.id), "the facts review");
    expect(r.facts).toBe(true);
    expect(task(t.id).flow!.reviewAsk).toBeUndefined();
    await hub.runner.flows.act(t.id, "finish");
  }, 60_000);

  // ----- the end-of-task review -----

  /** A project task the assistant's dialog starts (its tool, called in that dialog's session). */
  const fromDialog = async (title: string, goal: string, workflow = "Quick") => {
    const main = hub.store.agentConversation("assistant");
    const session = hub.store.createSession({ conversationId: main.id, agentId: "assistant", brainRef: "fake@local", background: false }).row.id;
    const r = await hub.gateway.call(session, "project_task_create", { project: "Site", title, workflow, goal });
    expect(r.isError, JSON.stringify(r)).toBeFalsy();
    return until(() => hub.store.projectTasks(project.id).find((x) => x.title === title && x.kind !== "stage"), "the project task");
  };
  /** What the dialog that started task `id` heard about it. */
  const heard = (id: string, what: string) =>
    hub.store
      .listMessages(hub.store.agentConversation("assistant").id, { limit: 500 })
      .map(textOf)
      .filter((x) => x.includes(id) && x.includes(what));
  const endReviewOf = (id: string) => {
    const rid = task(id).flow?.endReview?.reviewId;
    return rid ? hub.reviews.get(rid) : undefined;
  };

  it("Quick that changed code waits for the person's check; the starter hears at once", async () => {
    const t = await fromDialog("Quick change", "Change it. LINGER");
    await until(() => task(t.id).worktree && task(t.id).flow?.jobs.code?.status === "running", "the coder");
    commit(t, "q.txt", "q\n");
    const r = await until(() => endReviewOf(t.id), "the end review");
    expect(r.nodeId).toBeUndefined();
    expect(r.status).toBe("open");
    await until(() => task(t.id).status === "waiting_input", "waiting for the person");
    await until(() => heard(t.id, "is checking it now").length === 1, "the starter hears");
    await hub.runner.flows.answerReview(r.id, "accept", { by: "user" });
    expect(task(t.id).status).toBe("done");
    expect(hub.reviews.get(r.id)!.status).toBe("accepted");
    await sleep(500);
    expect(heard(t.id, "is finished")).toEqual([]);
  }, 60_000);

  it("Quick that changed nothing ends without a check; uncommitted changes count as changes", async () => {
    const none = await fromDialog("Quick look", "Just answer.");
    const done = await until(() => ["done", "failed", "waiting_input"].includes(task(none.id).status) && task(none.id), "the end");
    expect(done.status, JSON.stringify(done.flow?.endReview)).toBe("done");
    expect(hub.reviews.forTask(none.id)).toEqual([]);
    const dirty = await fromDialog("Quick edit", "Edit it. LINGER");
    await until(() => task(dirty.id).worktree && task(dirty.id).flow?.jobs.code?.status === "running", "the coder");
    writeFileSync(join(task(dirty.id).worktree!, "u.txt"), "u\n");
    const r = await until(() => endReviewOf(dirty.id), "the end review");
    // What was left uncommitted is committed before the check: the page's diff shows it, and Accept leaves no loose work.
    const wt = task(dirty.id).worktree!;
    expect(git(wt, "status", "--porcelain")).toBe("");
    expect(git(wt, "log", "--format=%s", "main..HEAD")).toContain("Quick edit");
    await hub.runner.flows.answerReview(r.id, "accept", { by: "user" });
    expect(task(dirty.id).status).toBe("done");
  }, 60_000);

  it("a workflow that merges gets no end review", async () => {
    project = hub.projects.saveWorkflow(project.id, { name: "Code and merge", maxRounds: 2, stages: [{ id: "code", nodes: [{ id: "code", kind: "code" }] }, { id: "ship", nodes: [{ id: "ship", kind: "ship", ship: { pr: false, waitCi: false, merge: true } }] }] });
    const t = start("Merge it", "Code and merge", "Fix it. LINGER");
    await until(() => task(t.id).worktree && task(t.id).flow?.jobs.code?.status === "running", "the coder");
    commit(t, "m.txt", "m\n");
    const done = await until(() => ["done", "failed", "waiting_input"].includes(task(t.id).status) && task(t.id), "the end");
    expect(done.status, JSON.stringify(done.flow?.jobs)).toBe("done");
    expect(hub.reviews.forTask(t.id)).toEqual([]);
  }, 60_000);

  it("a gate after the last writing stage is the review: no end review after it", async () => {
    const t = start("Gate is enough", "Code then look", "Fix it. LINGER");
    await until(() => task(t.id).worktree && task(t.id).flow?.jobs.code?.status === "running", "the coder");
    commit(t, "g.txt", "g\n");
    const r = await until(() => reviewOf(t.id), "the gate's review");
    await hub.runner.flows.answerReview(r.id, "accept", { by: "user" });
    await until(() => task(t.id).status === "done", "the end");
    expect(hub.reviews.forTask(t.id).map((x) => x.nodeId)).toEqual(["you"]);
  }, 60_000);

  it("a read-only task with no files finishes without a review and without an extra turn", async () => {
    project = hub.projects.saveWorkflow(project.id, { name: "Only look", maxRounds: 1, stages: [{ id: "look", nodes: [{ id: "look", kind: "agent", workspace: "read", prompt: "Look around." }] }] });
    const t = start("Look only", "Only look");
    await until(() => ["done", "failed", "waiting_input"].includes(task(t.id).status) && task(t.id), "the end");
    expect(task(t.id).status).toBe("done");
    await sleep(300);
    const child = task(t.id).flow!.jobs.look.taskId!;
    expect(hub.store.listMessages(task(child).conversationId, { limit: 50 }).filter((m) => m.role === "assistant")).toHaveLength(1);
    expect(hub.reviews.forTask(t.id)).toEqual([]);
  }, 60_000);

  it("send back at the end reworks and reports again", async () => {
    const t = await fromDialog("Quick again", "Change it. LINGER");
    await until(() => task(t.id).worktree && task(t.id).flow?.jobs.code?.status === "running", "the coder");
    commit(t, "s.txt", "s\n");
    const r1 = await until(() => endReviewOf(t.id), "the end review");
    hub.reviews.mark(r1.id, r1.items[0].id, { comment: "rename it" });
    await hub.runner.flows.answerReview(r1.id, "send_back", { by: "user" });
    expect(hub.reviews.get(r1.id)!.status).toBe("sent_back");
    const r2 = await until(() => {
      const r = endReviewOf(t.id);
      return r && r.id !== r1.id && r;
    }, "the second end review");
    expect(r2.round).toBe(1);
    expect(r2.items[0].prev).toEqual({ comment: "rename it" });
    await until(() => heard(t.id, "is checking it now").length === 2, "the starter hears again");
    await hub.runner.flows.act(t.id, "finish");
    expect(task(t.id).status).toBe("done");
  }, 60_000);

  // ----- the writer's review turn still running (C1 of the final review) -----

  const CODE_GATE_BUILD: Omit<Workflow, "id"> = { name: "Look then build", maxRounds: 3, stages: [...CODE_GATE.stages, { id: "build", nodes: [{ id: "build", kind: "code", prompt: "Build it." }] }] };
  const said = (id: string) => hub.store.listMessages(task(id).conversationId, { limit: 200 }).filter((m) => m.role === "assistant").length;

  it("approving while the review turn still runs: that turn's end does not pass the next code stage", async () => {
    project = hub.projects.saveWorkflow(project.id, CODE_GATE_BUILD);
    const t = start("Approve mid LINGER", "Look then build", "Fix it.");
    await until(() => task(t.id).flow?.reviewAsk, "the review turn");
    await hub.runner.flows.act(t.id, "approve", { node: "you" });
    await until(() => task(t.id).flow?.jobs.build?.status === "passed", "the build stage", 30_000);
    // The build stage passed on its own turn's answer, not on the review turn's ("fake is thinking": LINGER in the title).
    expect(task(t.id).flow!.jobs.build.summary).toMatch(/^fake heard: /);
    await until(() => ["done", "waiting_input"].includes(task(t.id).status), "the end");
    if (task(t.id).status !== "done") await hub.runner.flows.act(t.id, "finish");
  }, 60_000);

  it("a send-back after the wait ran out: the old review turn's end does not pass the rework", async () => {
    project = hub.projects.saveWorkflow(project.id, CODE_GATE);
    hub.runner.flows.configure({ reviewWaitMs: 100 });
    try {
      const t = start("Late review LINGER", "Code then look", "Fix it.");
      const facts = await until(() => reviewOf(t.id)?.facts && reviewOf(t.id), "the facts page after the wait");
      expect(task(t.id).flow!.writing).toBeTruthy();
      const before = said(t.id);
      await hub.runner.flows.answerReview(facts.id, "send_back", { note: "again", by: "user" });
      await until(() => task(t.id).flow?.jobs.code?.attempts === 2 && task(t.id).flow?.jobs.code?.status === "passed", "the rework", 30_000);
      expect(said(t.id)).toBeGreaterThanOrEqual(before + 2);
      await hub.runner.flows.act(t.id, "finish");
    } finally {
      hub.runner.flows.configure({ reviewWaitMs: 10 * 60_000 });
    }
  }, 60_000);

  it("a review turn that breaks opens the facts page at once and leaves the gate waiting, not failed", async () => {
    const t = start("Broken review LINGER", "Code then look", "Fix it.");
    await until(() => task(t.id).flow?.reviewAsk, "the review turn");
    hub.store.updateTask(t.id, { status: "failed", error: "brain broke" });
    await hub.runner.flows.codeTurnFailed(t.id, "brain broke");
    const r = await until(() => reviewOf(t.id), "the facts page");
    expect(r.facts).toBe(true);
    expect(task(t.id).status).toBe("waiting_input");
    expect(task(t.id).flow!.writing).toBeUndefined();
    await hub.runner.flows.act(t.id, "finish");
  }, 60_000);
});

export type { Review };
