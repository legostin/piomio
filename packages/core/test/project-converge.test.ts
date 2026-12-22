// Targeted rework (docs/superpowers/specs/2026-12-15-targeted-rework-design.md): a fix returns to the node that failed
// and only what it made stale runs again. The fake brain's coder writes files (WRITE / LEAVE) so the facts move.
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { Project, Task, Workflow, WorkflowRun } from "@piomio/shared";
import { endOf, git, pushTo, sleep, startFlowHub, textOf, twoRepos, until, type FlowHub } from "./flow-harness.ts";

const wf = (name: string, stages: Workflow["stages"], maxRounds = 3): Workflow => ({ id: "", name, maxRounds, stages });
const notesOf = (h: FlowHub, id: string): string[] =>
  h.hub.store.listMessages(h.task(id).conversationId, { limit: 500 }).flatMap((m) => m.parts.flatMap((p) => (p.type === "note" ? [p.text] : [])));
const gateWaits = (h: FlowHub, id: string, gate: string, attempt = 1) => until(() => h.task(id).flow?.jobs[gate]?.status === "waiting" && h.task(id).flow!.jobs[gate].attempts >= attempt && h.task(id), `the gate ${gate} (attempt ${attempt})`);

describe("targeted rework: facts on results, a fix goes back to the node that failed", () => {
  let h: FlowHub;

  beforeAll(async () => {
    h = await startFlowHub({ gh: { checks: [[{ name: "test", bucket: "pass" }]] } });
    const save = (w: Workflow) => (h.project = h.hub.projects.saveWorkflow(h.project.id, w));
    save(
      wf("Paths", [
        { id: "code", nodes: [{ id: "code", kind: "code" }] },
        { id: "rv", nodes: [{ id: "review", kind: "review", paths: ["web/**"], prompt: "VERDICTS pass NOTE p1" }] },
        { id: "rv2", nodes: [{ id: "review2", kind: "review", prompt: "VERDICTS changes,pass NOTE p2" }] },
        { id: "ship", nodes: [{ id: "ship", kind: "ship", ship: { pr: true, waitCi: true, merge: true, method: "squash" } }] },
      ]),
    );
    save(
      wf("Delta", [
        { id: "code", nodes: [{ id: "code", kind: "code" }] },
        { id: "rv", nodes: [{ id: "review", kind: "review", prompt: "VERDICTS pass NOTE d1" }] },
        { id: "rv2", nodes: [{ id: "review2", kind: "review", prompt: "VERDICTS changes,pass NOTE d2" }] },
        { id: "ship", nodes: [{ id: "ship", kind: "ship", ship: { pr: true, waitCi: true, merge: true, method: "squash" } }] },
      ]),
    );
    save(
      wf("Old", [
        { id: "code", nodes: [{ id: "code", kind: "code" }] },
        { id: "rv", nodes: [{ id: "review", kind: "review", prompt: "VERDICTS pass NOTE o1" }] },
        { id: "ok", nodes: [{ id: "ok", kind: "gate" }] },
        { id: "rv2", nodes: [{ id: "review2", kind: "review", prompt: "VERDICTS changes,pass NOTE o2" }] },
        { id: "ship", nodes: [{ id: "ship", kind: "ship", ship: { pr: true, merge: true, method: "squash" } }] },
      ]),
    );
    save(
      wf("Gate", [
        { id: "code", nodes: [{ id: "code", kind: "code" }] },
        { id: "rv", nodes: [{ id: "review", kind: "review", paths: ["web/**"], prompt: "VERDICTS pass NOTE g1" }] },
        { id: "ok", nodes: [{ id: "ok", kind: "gate" }] },
        { id: "ship", nodes: [{ id: "ship", kind: "ship", ship: { pr: true, merge: true, method: "squash" } }] },
      ]),
    );
  }, 60_000);

  afterAll(async () => {
    await h?.stop();
  });

  it("a review's changes return to the coder, then to that review: the other passed review is kept when the fix is outside its paths", async () => {
    const t = await h.start("Paths kept", "Change the page. WRITE web/a.txt=x;api/b.txt=y", { workflow: "Paths" });
    const done = await endOf(h.hub, t.id);
    const f = done.flow!;
    expect(done.status, JSON.stringify(f, null, 1)).toBe("done");
    expect(f.round).toBe(1);
    expect(f.jobs.review.attempts).toBe(1);
    expect(f.jobs.review.kept?.why).toBe("paths");
    expect(f.jobs.review2.attempts).toBe(2);
    expect(f.jobs.code.attempts).toBe(2);
    expect(f.tally?.kept).toBe(1);
    expect(notesOf(h, t.id).filter((n) => n.startsWith("Kept:"))).toHaveLength(1);
  }, 90_000);

  it("without paths, the passed review gets a delta check", async () => {
    const t = await h.start("Delta check", "Change the page. WRITE web/a.txt=x;api/b.txt=y", { workflow: "Delta" });
    const done = await endOf(h.hub, t.id);
    const f = done.flow!;
    expect(done.status, JSON.stringify(f, null, 1)).toBe("done");
    expect(f.jobs.review.attempts).toBe(2);
    const child = h.task(f.jobs.review.taskId!);
    expect(child.goal).toContain("Does your pass still hold?");
    expect(child.goal).toMatch(/git diff [0-9a-f]{8}\.\.HEAD/);
  }, 90_000);

  it("a flow from before has no facts: every passed job after the fixer runs again", async () => {
    const t = await h.start("Old flow", "Change the page. WRITE web/a.txt=x;api/b.txt=y", { workflow: "Old" });
    await gateWaits(h, t.id, "ok");
    // As a flow the hub started before facts existed: none on it or its jobs.
    await h.hub.runner.flows.locked(t.id, () => {
      const now = h.task(t.id);
      const f = now.flow!;
      delete f.facts;
      for (const j of Object.values(f.jobs)) delete j.facts;
      h.hub.store.updateTask(t.id, { flow: f });
    });
    await h.hub.runner.flows.act(t.id, "approve");
    await gateWaits(h, t.id, "ok", 2);
    await h.hub.runner.flows.act(t.id, "approve");
    const done = await endOf(h.hub, t.id);
    expect(done.status, JSON.stringify(done.flow, null, 1)).toBe("done");
    expect(done.flow!.jobs.review.attempts).toBe(2);
    expect(done.flow!.jobs.review2.attempts).toBe(2);
  }, 90_000);

  it("leftovers are committed at the writer's end and covered by facts", async () => {
    const t = await h.start("Leftovers", "Change the page. LEAVE web/a.txt=x", { workflow: "Gate" });
    const at = await gateWaits(h, t.id, "ok");
    expect(git(at.worktree!, "status", "--porcelain")).toBe("");
    expect(at.flow!.facts?.["."]?.patch).toMatch(/^[0-9a-f]{40}$/);
    expect(at.flow!.jobs.code.facts).toEqual(at.flow!.facts);
    expect(at.flow!.jobs.review.facts).toEqual(at.flow!.facts);
    await h.hub.runner.flows.act(t.id, "finish");
  }, 90_000);

  it("a restart while weighing picks the stage up", async () => {
    const t = await h.start("Weighing", "Change the page. WRITE web/a.txt=x", { workflow: "Gate" });
    await gateWaits(h, t.id, "ok");
    const engine = h.hub.runner.flows;
    engine.stop();
    // As if the hub stopped while it weighed the review stage on the way back.
    await engine.locked(t.id, () => {
      const f = h.task(t.id).flow!;
      f.at = 1;
      f.weighing = "w-test";
      f.jobs.ok = { status: "pending", attempts: f.jobs.ok.attempts };
      h.hub.store.updateTask(t.id, { flow: f, status: "running", question: undefined });
    });
    engine.start();
    engine.resume();
    const again = await gateWaits(h, t.id, "ok", 2);
    expect(again.flow!.weighing).toBeUndefined();
    expect(again.flow!.jobs.review.attempts).toBe(1);
    await engine.act(t.id, "finish");
  }, 90_000);

  it("the person's send-back keeps what nothing changed; \"rework from scratch\" resets every stage after the fixer", async () => {
    const t = await h.start("Scratch", "Change the page.", { workflow: "Gate" });
    await gateWaits(h, t.id, "ok");
    await h.hub.runner.flows.act(t.id, "rework", { note: "more" });
    let at: Task = await gateWaits(h, t.id, "ok", 2);
    expect(at.flow!.jobs.review.attempts).toBe(1);
    await h.hub.runner.flows.act(t.id, "rework", { note: "all again", scratch: true });
    at = await gateWaits(h, t.id, "ok", 3);
    expect(at.flow!.jobs.review.attempts).toBe(2);
    expect(at.flow!.jobs.code.attempts).toBe(3);
    const said = h.hub.store.listMessages(at.conversationId, { limit: 500 }).map(textOf).join("\n");
    expect(said).toContain("all again");
    await h.hub.runner.flows.act(t.id, "finish");
  }, 90_000);
});

describe("review notes as items: blocking or not, a re-check says which still stand", () => {
  let h: FlowHub;
  const one = (name: string, prompt: string, maxRounds = 3) =>
    (h.project = h.hub.projects.saveWorkflow(h.project.id, wf(name, [{ id: "code", nodes: [{ id: "code", kind: "code" }] }, { id: "rv", nodes: [{ id: "review", kind: "review", prompt }] }], maxRounds)));

  beforeAll(async () => {
    h = await startFlowHub();
  }, 60_000);

  afterAll(async () => {
    await h?.stop();
  });

  it("notes as items: only blocking notes send work back", async () => {
    one("Soft", 'VERDICTS changes NOTE q1 NOTES [{"text":"rename x","blocking":false}]');
    const t = await h.start("Soft notes", "Change the page.", { workflow: "Soft" });
    const done = await endOf(h.hub, t.id);
    expect(done.status, JSON.stringify(done.flow, null, 1)).toBe("done");
    expect(done.flow!.round).toBe(0);
    expect(done.flow!.jobs.review.status).toBe("passed");
    expect(done.flow!.jobs.review.notes).toEqual([{ id: "n1", text: "rename x", blocking: false, state: "open" }]);
    expect(done.result).toContain("rename x");
  }, 90_000);

  it("a re-check resolves notes by still", async () => {
    one("Still", 'VERDICTS changes,changes NOTE q2 NOTES [{"text":"first","file":"a.ts","line":3},{"text":"second"}] STILL n2', 1);
    const t = await h.start("Still notes", "Change the page.", { workflow: "Still" });
    // n1 fixed on the second look, n2 named again on the third: the second time nothing moved is a dispute.
    const stopped = await until(() => h.task(t.id).flow?.stopped && h.task(t.id), "the flow to stop");
    const j = stopped.flow!.jobs.review;
    expect(j.notes?.map((n) => [n.id, n.state, n.blocking])).toEqual([
      ["n1", "resolved", true],
      ["n2", "open", true],
    ]);
    expect(j.stuck).toBe(1);
    expect(stopped.flow!.stopKind).toBe("dispute");
    expect(j.sig).toBe("n2");
    // The coder heard the open notes as items, with where.
    const said = h.hub.store.listMessages(stopped.conversationId, { limit: 200 }).map(textOf).join("\n");
    expect(said).toContain("- [n1] a.ts:3 — first");
    // The re-review heard its own open notes and how to say which still stand.
    const second = h.hub.store.projectTasks(h.project.id).filter((x) => x.kind === "stage" && x.parentTaskId === t.id).sort((a, b) => a.createdAt.localeCompare(b.createdAt))[1];
    expect(second.goal).toContain("[n2] second");
    expect(second.goal).toContain("Call workflow_verdict with `still`");
    await h.hub.runner.flows.act(t.id, "finish");
  }, 90_000);

  it("a plain string verdict still works", async () => {
    one("Plain", "VERDICTS changes,pass NOTE q3");
    const t = await h.start("Plain notes", "Change the page.", { workflow: "Plain" });
    const done = await endOf(h.hub, t.id);
    expect(done.status, JSON.stringify(done.flow, null, 1)).toBe("done");
    const notes = done.flow!.jobs.review.notes!;
    expect(notes.map((n) => [n.id, n.text, n.blocking])).toEqual([["n1", "Fix q3", true]]);
    expect(notes[0].state).toBe("resolved");
  }, 90_000);
});

describe("triage: conflicts, the computer and flaky checks do not reach the coder; limits measure progress", () => {
  const RUN = "https://github.com/me/site/actions/runs/777/job/1";
  let h: FlowHub;
  const save = (name: string, stages: Workflow["stages"], maxRounds = 3) => (h.project = h.hub.projects.saveWorkflow(h.project.id, wf(name, stages, maxRounds)));
  const code = { id: "code", nodes: [{ id: "code", kind: "code" as const }] };
  const ship = (o: { waitCi?: boolean } = {}) => ({ id: "ship", nodes: [{ id: "ship", kind: "ship" as const, ship: { pr: true, waitCi: !!o.waitCi, merge: true, method: "squash" as const } }] });
  const calls = (...want: string[]) => (h.gh.state().calls ?? []).filter((c) => want.every((w, i) => c[i] === w)).length;
  /** A commit on origin's main that the task's branch (made from the local main) does not have. */
  const pushBase = (file: string, text: string) => pushTo(h.site.origin, file, text);

  beforeAll(async () => {
    h = await startFlowHub({ flow: { envRetryMs: 50 } });
  }, 60_000);

  afterAll(async () => {
    await h?.stop();
  });

  it("a sandbox denial is the computer's: retried once, then a stop that names it, no round", async () => {
    save("Env", [code, { id: "checks", nodes: [{ id: "make", kind: "run", commands: [`echo "EPERM: operation not permitted, mkdir '/private/tmp/x'" >&2; exit 1`] }] }]);
    const t = await h.start("Env stop", "Change the page.", { workflow: "Env" });
    const stopped = await until(() => h.task(t.id).flow?.stopped && h.task(t.id), "the stop");
    const f = stopped.flow!;
    expect(f.jobs.make.attempts).toBe(2);
    expect(f.stopKind).toBe("environment");
    expect(f.round).toBe(0);
    expect(f.jobs.make.class).toBe("environment");
    const computer = (h.hub.runner.flows as unknown as { h: { computerName(id: string): string } }).h.computerName("local");
    expect(stopped.question).toContain(computer);
    await h.hub.runner.flows.act(t.id, "finish");
  }, 90_000);

  it("skip during the environment wait drops the late retry", async () => {
    h.hub.runner.flows.configure({ envRetryMs: 1500 });
    try {
      save("Env wait", [code, { id: "checks", nodes: [{ id: "make", kind: "run", commands: [`echo "EACCES: permission denied" >&2; exit 1`] }] }]);
      const t = await h.start("Env wait", "Change the page.", { workflow: "Env wait" });
      await until(() => h.task(t.id).flow?.jobs.make?.retryAt && h.task(t.id), "the retry wait");
      await h.hub.runner.flows.act(t.id, "skip", { node: "make" });
      const done = await endOf(h.hub, t.id);
      expect(done.status).toBe("done");
      await sleep(1800);
      expect(h.task(t.id).flow!.jobs.make.attempts).toBe(1);
      expect(h.task(t.id).flow!.jobs.make.status).toBe("skipped");
    } finally {
      h.hub.runner.flows.configure({ envRetryMs: 50 });
    }
  }, 90_000);

  it("a run that passed on this patch and fails now is re-run and passes as flaky", async () => {
    const counter = join(mkdtempSync(join(tmpdir(), "owl-count-")), "n");
    save("Flaky run", [code, { id: "checks", nodes: [{ id: "make", kind: "run", commands: [`n=$(cat ${counter} 2>/dev/null || echo 0); n=$((n+1)); echo $n > ${counter}; [ $n -ne 2 ]`] }] }, ship()]);
    h.gh.set({ calls: [], refuseMerge: ["?"] });
    pushBase("base/t2.txt", "base\n");
    const t = await h.start("Flaky run", "Change the page. WRITE web/a.txt=x", { workflow: "Flaky run" });
    const done = await endOf(h.hub, t.id);
    const f = done.flow!;
    expect(done.status, JSON.stringify(f, null, 1)).toBe("done");
    expect(f.round).toBe(0);
    expect(f.jobs.make.status).toBe("passed");
    expect(f.jobs.make.summary).toMatch(/flaky/i);
    expect(f.tally?.flake).toBe(1);
    expect(f.tally?.flaky?.length).toBe(1);
  }, 90_000);

  it("CI red for the first time on new work goes to the coder at once (no re-run)", async () => {
    save("CI new", [code, ship({ waitCi: true })]);
    h.gh.set({ calls: [], refuseMerge: [], checks: [[{ name: "test", bucket: "fail", link: RUN }], [{ name: "test", bucket: "pass" }]], checksAt: 0, failLog: "FAIL a.test.ts" });
    const t = await h.start("CI new", "Change the page. WRITE web/b.txt=x", { workflow: "CI new" });
    const done = await endOf(h.hub, t.id);
    expect(done.status, JSON.stringify(done.flow, null, 1)).toBe("done");
    expect(calls("run", "rerun")).toBe(0);
    expect(done.flow!.round).toBe(1);
    expect(done.flow!.jobs.ship.class).toBe("defect");
  }, 90_000);

  it("CI red on a patch it was green on is re-run, not sent back", async () => {
    save("CI again", [code, ship({ waitCi: true })]);
    h.gh.set({ calls: [], refuseMerge: ["?"], checks: [[{ name: "test", bucket: "pass" }], [{ name: "test", bucket: "fail", link: RUN }], [{ name: "test", bucket: "pass" }]], checksAt: 0, failLog: "FAIL a.test.ts" });
    pushBase("base/t4.txt", "base\n");
    const t = await h.start("CI again", "Change the page. WRITE web/c.txt=x", { workflow: "CI again" });
    const done = await endOf(h.hub, t.id);
    expect(done.status, JSON.stringify(done.flow, null, 1)).toBe("done");
    expect(calls("run", "rerun")).toBe(1);
    expect(done.flow!.round).toBe(0);
    expect(done.flow!.jobs.ship.flaky).toEqual(["test"]);
  }, 90_000);

  it("a PR not mergeable: the hub merges the base itself; the review stands", async () => {
    save("Merge", [code, { id: "rv", nodes: [{ id: "review", kind: "review", prompt: "VERDICTS pass NOTE q5" }] }, ship()]);
    h.gh.set({ calls: [], refuseMerge: ["?"], checks: [] });
    pushBase("base/t5.txt", "base\n");
    const t = await h.start("Not mergeable", "Change the page. WRITE web/d.txt=x", { workflow: "Merge" });
    const done = await endOf(h.hub, t.id);
    const f = done.flow!;
    expect(done.status, JSON.stringify(f, null, 1)).toBe("done");
    expect(f.jobs.review.attempts).toBe(1);
    expect(f.jobs.review.kept?.why).toBe("same");
    expect(calls("pr", "merge")).toBe(2);
    expect(f.round).toBe(0);
    expect(f.tally?.conflict).toBe(1);
  }, 90_000);

  it("a conflicting base goes to the coder with \"resolve the conflicts only\"", async () => {
    save("Conflict", [code, ship()]);
    h.gh.set({ calls: [], refuseMerge: ["?"], checks: [] });
    pushBase("web/e.txt", "theirs\n");
    const t = await h.start("Conflicting", "Change the page. WRITE web/e.txt=mine", { workflow: "Conflict" });
    const done = await endOf(h.hub, t.id);
    expect(done.status, JSON.stringify(done.flow, null, 1)).toBe("done");
    const said = h.hub.store.listMessages(done.conversationId, { limit: 200 }).map(textOf).join("\n");
    expect(said).toContain("Resolve the merge conflicts with main: web/e.txt");
    expect(done.flow!.round).toBe(0);
  }, 90_000);

  it("the same notes twice in a row is a dispute", async () => {
    save("Dispute", [code, { id: "rv", nodes: [{ id: "review", kind: "review", prompt: 'VERDICTS changes NOTE q7 NOTES [{"text":"no"}] STILL n1' }] }]);
    const t = await h.start("Dispute", "Change the page.", { workflow: "Dispute" });
    const stopped = await until(() => h.task(t.id).flow?.stopped && h.task(t.id), "the stop");
    expect(stopped.flow!.stopKind).toBe("dispute");
    expect(stopped.flow!.round).toBe(2);
    expect(stopped.flow!.tally?.dispute).toBe(1);
    // Accepted as is: the note goes with the result.
    await h.hub.runner.flows.act(t.id, "skip", { node: "review" });
    const done = await endOf(h.hub, t.id);
    expect(done.status).toBe("done");
    expect(done.result).toContain("no");
  }, 90_000);

  it("notes that shrink go on past maxRounds up to 3×", async () => {
    save("Shrink", [code, { id: "rv", nodes: [{ id: "review", kind: "review", prompt: 'VERDICTS changes NOTE q8 NOTES [{"text":"a"},{"text":"b"},{"text":"c"}] STILL n2,n3|n3|' }] }], 1);
    const t = await h.start("Shrink", "Change the page.", { workflow: "Shrink" });
    const done = await endOf(h.hub, t.id);
    expect(done.status, JSON.stringify(done.flow, null, 1)).toBe("done");
    expect(done.flow!.round).toBe(3);
    expect(done.flow!.jobs.review.fixes).toBe(3);
  }, 90_000);

  it("the person's send-back spends none of the limits", async () => {
    save("Ask", [code, { id: "ok", nodes: [{ id: "ok", kind: "gate" }] }], 1);
    const t = await h.start("Ask", "Change the page.", { workflow: "Ask" });
    for (let i = 1; i <= 4; i++) {
      await until(() => h.task(t.id).flow?.jobs.ok?.status === "waiting" && h.task(t.id).flow!.jobs.ok.attempts === i, `the gate (${i})`);
      await h.hub.runner.flows.act(t.id, "rework", { note: `one more thing ${i}` });
    }
    const again = await until(() => h.task(t.id).flow?.jobs.ok?.status === "waiting" && h.task(t.id).flow!.jobs.ok.attempts === 5 && h.task(t.id), "the gate again");
    // A new pass each time (its page says which), with nothing counted against the gate or the coder.
    expect(again.flow!.round).toBe(4);
    expect(again.flow!.jobs.ok.fixes).toBeUndefined();
    expect(again.flow!.stopped).toBeUndefined();
    await h.hub.runner.flows.act(t.id, "finish");
  }, 90_000);
});

describe("the person's yes holds across a small fix of the same intent", () => {
  let h: FlowHub;
  const RUN = "https://github.com/me/site/actions/runs/778/job/1";
  const gated = (name: string) =>
    (h.project = h.hub.projects.saveWorkflow(
      h.project.id,
      wf(name, [
        { id: "code", nodes: [{ id: "code", kind: "code" }] },
        { id: "you", nodes: [{ id: "you", kind: "gate" }] },
        { id: "ship", nodes: [{ id: "ship", kind: "ship", ship: { pr: true, waitCi: true, merge: true, method: "squash" } }] },
      ]),
    ));
  const ciRedOnce = () => h.gh.set({ calls: [], checks: [[{ name: "test", bucket: "fail", link: RUN }], [{ name: "test", bucket: "pass" }]], checksAt: 0, failLog: "FAIL a.test.ts" });
  const approveGate = async (id: string, attempt: number) => {
    await until(() => h.task(id).flow?.jobs.you?.status === "waiting" && h.task(id).flow!.jobs.you.attempts === attempt && h.task(id).flow!.jobs.you.reviewId, `the gate (${attempt})`);
    await h.hub.runner.flows.act(id, "approve");
  };
  const notesOf = (id: string) => h.hub.store.listMessages(h.task(id).conversationId, { limit: 300 }).flatMap((m) => m.parts.flatMap((p) => (p.type === "note" ? [p.text] : [])));

  beforeAll(async () => {
    h = await startFlowHub({ flow: { envRetryMs: 50, reviewWaitMs: 200 } });
  }, 60_000);

  afterAll(async () => {
    await h?.stop();
  });

  it("a CI fix after the person's OK: the OK holds and is said", async () => {
    gated("Yes small");
    ciRedOnce();
    const t = await h.start("Yes small", "Change the page. WRITE web/a.txt=x", { workflow: "Yes small" });
    await approveGate(t.id, 1);
    const done = await endOf(h.hub, t.id);
    const f = done.flow!;
    expect(done.status, JSON.stringify(f, null, 1)).toBe("done");
    expect(f.round).toBe(1);
    expect(f.jobs.you.attempts).toBe(1);
    expect(f.jobs.you.kept?.why).toBe("yesSmall");
    expect(f.tally?.yesKept).toBe(1);
    const held = notesOf(t.id).find((n) => n.startsWith("Your OK held"));
    expect(held).toContain("web/a.txt");
    expect(done.result).toContain("Your OK held");
  }, 90_000);

  it("a fix that touches a lockfile asks again, and the page shows only the change since the OK", async () => {
    gated("Yes lock");
    ciRedOnce();
    const t = await h.start("Yes lock", "Change the page. WRITE web/a.txt=x;package.json=y", { workflow: "Yes lock" });
    await approveGate(t.id, 1);
    const first = h.task(t.id).flow!.jobs.you.approved!;
    expect(first.facts["."].sha).toMatch(/^[0-9a-f]{40}$/);
    await until(() => h.task(t.id).flow?.jobs.you?.attempts === 2 && h.task(t.id).flow!.jobs.you.reviewId, "the gate asked again");
    const f = h.task(t.id).flow!;
    expect(f.tally?.yesAsked).toBe(1);
    expect(f.jobs.you.since).toEqual(first.facts);
    const page = h.hub.reviews.get(f.jobs.you.reviewId!)!;
    const diffs = page.items.flatMap((i) => i.evidence).filter((e) => e.kind === "diff");
    expect(diffs).toContainEqual({ kind: "diff", since: first.facts["."].sha });
    const said = h.hub.store.listMessages(h.task(t.id).conversationId, { limit: 300 }).map(textOf).join("\n");
    expect(said).toContain(`The person approved this at ${first.facts["."].sha.slice(0, 8)}`);
    await h.hub.runner.flows.act(t.id, "approve");
    const done = await endOf(h.hub, t.id);
    expect(done.status).toBe("done");
  }, 90_000);

  it("a send-back at a gate: the next page shows the change since the last one", async () => {
    h.project = h.hub.projects.saveWorkflow(h.project.id, wf("Look again", [{ id: "code", nodes: [{ id: "code", kind: "code" }] }, { id: "you", nodes: [{ id: "you", kind: "gate" }] }]));
    const t = await h.start("Look again", "Change the page. WRITE web/a.txt=x", { workflow: "Look again" });
    await until(() => h.task(t.id).flow?.jobs.you?.status === "waiting" && h.task(t.id).flow!.jobs.you.reviewId, "the gate");
    const seen = h.task(t.id).flow!.jobs.you.facts!;
    await h.hub.runner.flows.act(t.id, "rework", { note: "a bit more" });
    await until(() => h.task(t.id).flow?.jobs.you?.attempts === 2 && h.task(t.id).flow!.jobs.you.reviewId, "the gate again");
    const f = h.task(t.id).flow!;
    expect(f.jobs.you.since).toEqual(seen);
    const diffs = h.hub.reviews.get(f.jobs.you.reviewId!)!.items.flatMap((i) => i.evidence).filter((e) => e.kind === "diff");
    expect(diffs).toContainEqual({ kind: "diff", since: seen["."].sha });
    await h.hub.runner.flows.act(t.id, "finish");
  }, 90_000);

  it('keepApproval "never" asks again on any change', async () => {
    h.project = h.hub.projects.update(h.project.id, { meta: { ...h.project.meta, keepApproval: "never" } });
    try {
      gated("Yes never");
      ciRedOnce();
      const t = await h.start("Yes never", "Change the page. WRITE web/a.txt=x", { workflow: "Yes never" });
      await approveGate(t.id, 1);
      await approveGate(t.id, 2);
      const done = await endOf(h.hub, t.id);
      expect(done.status).toBe("done");
      expect(done.flow!.tally?.yesAsked).toBe(1);
    } finally {
      h.project = h.hub.projects.update(h.project.id, { meta: { ...h.project.meta, keepApproval: undefined } });
    }
  }, 90_000);
});

describe("several repositories: CI per head, side by side, nothing merges until everything can", () => {
  let h: FlowHub;
  let n = 0;
  const RUN = "https://github.com/me/api/actions/runs/779/job/1";
  const SHIP = { pr: true, waitCi: true, merge: true, method: "squash" as const };
  /** A project of api and web: the coder's turn, a run node `edit` that writes into both, then ship. */
  const many = async (edit: string) => {
    const r = twoRepos();
    let p = await h.hub.projects.create({ name: `Many ${++n}`, machine: "local", path: r.dir, agents: ["assistant"] });
    p = h.hub.projects.update(p.id, { run: { edit } });
    p = h.hub.projects.saveWorkflow(
      p.id,
      wf("Edit and ship", [
        { id: "code", nodes: [{ id: "code", kind: "code" }] },
        { id: "edit", nodes: [{ id: "edit", kind: "run", commands: ["edit"] }] },
        { id: "ship", nodes: [{ id: "ship", kind: "ship", ship: SHIP }] },
      ]),
    );
    return { ...r, p };
  };
  const start = (p: Project, title: string, goal = "Do it.") =>
    h.hub.runner.createTask({ agentId: "assistant", title, goal, background: true, createdBy: "user", projectId: p.id, flow: h.hub.runner.flows.runFor(p, "Edit and ship") as WorkflowRun });
  /** `pr checks` calls, in order, as the repository each was for. */
  const checksCalls = () => {
    const prs = h.gh.state().prs ?? [];
    return (h.gh.state().calls ?? []).filter((c) => c[0] === "pr" && c[1] === "checks").map((c) => prs.find((x) => String(x.number) === c[2])?.repo ?? "?");
  };
  const mergeCalls = () => (h.gh.state().calls ?? []).filter((c) => c[0] === "pr" && c[1] === "merge").length;
  const said = (id: string) => h.hub.store.listMessages(h.task(id).conversationId, { limit: 300 }).map((m) => [textOf(m), ...m.parts.flatMap((p) => (p.type === "note" ? [p.text] : []))].join("\n")).join("\n");

  beforeAll(async () => {
    h = await startFlowHub({ flow: { envRetryMs: 50 } });
  }, 60_000);

  afterAll(async () => {
    await h?.stop();
  });

  it("a fix in api re-waits only api's CI", async () => {
    const m = await many("echo a > api/a.txt && echo w > web/w.txt");
    h.gh.set({ calls: [], merges: [], checksBy: { api: [[{ name: "test", bucket: "fail", link: RUN }], [{ name: "test", bucket: "pass" }]], web: [[{ name: "test", bucket: "pass" }]] }, checksAtBy: {}, failLog: "FAIL api.test.ts" });
    const t = start(m.p, "Fix api", "Do it. LEAVE api/fix.txt=fix");
    const done = await endOf(h.hub, t.id);
    expect(done.status, JSON.stringify(done.flow?.jobs.ship)).toBe("done");
    expect(done.flow!.round).toBe(1);
    expect(h.gh.state().merges).toEqual(["api", "web"]);
    // web's CI passed on a head the fix did not move: it was not waited for again.
    expect(checksCalls().filter((x) => x === "web")).toHaveLength(1);
    expect(checksCalls().filter((x) => x === "api")).toHaveLength(2);
  }, 90_000);

  it("checks of both PRs are waited for side by side", async () => {
    const m = await many("echo a > api/a.txt && echo w > web/w.txt");
    const slow = [[{ name: "test", bucket: "pending" as const }], [{ name: "test", bucket: "pending" as const }], [{ name: "test", bucket: "pass" as const }]];
    h.gh.set({ calls: [], merges: [], checksBy: { api: slow, web: slow }, checksAtBy: {} });
    const t = start(m.p, "Side by side");
    const done = await endOf(h.hub, t.id);
    expect(done.status, JSON.stringify(done.flow?.jobs.ship)).toBe("done");
    const order = checksCalls();
    const nth = (repo: string, k: number) => order.map((x, i) => [x, i] as const).filter(([x]) => x === repo)[k - 1]?.[1] ?? Infinity;
    expect(Math.max(nth("api", 1), nth("web", 1))).toBeLessThan(Math.min(nth("api", 3), nth("web", 3)));
  }, 90_000);

  it("preflight: a conflicting PR is fixed while nothing is merged", async () => {
    const m = await many("echo a > api/a.txt && echo w > web/w.txt");
    h.gh.set({ calls: [], merges: [], checksBy: {}, checks: [[{ name: "test", bucket: "pass" }]], checksAt: 0, mergeable: { web: "CONFLICTING" } });
    pushTo(m.origins.web, "base.txt", "base\n");
    try {
      const t = start(m.p, "Preflight");
      const done = await endOf(h.hub, t.id);
      expect(done.status, JSON.stringify(done.flow?.jobs.ship)).toBe("done");
      expect(done.flow!.tally?.conflict).toBe(1);
      // Nothing was merged before web could be: no refused merge, api not merged alone.
      expect(mergeCalls()).toBe(2);
      expect(h.gh.state().merges).toEqual(["api", "web"]);
      expect(said(t.id)).toMatch(/Merged main into the task's branch/);
    } finally {
      h.gh.set({ mergeable: {} });
    }
  }, 90_000);

  it("after a partial merge a defect goes to the coder for the rest", async () => {
    const m = await many("echo a > api/a.txt && echo w > web/w.txt");
    h.gh.set({ calls: [], merges: [], checksBy: {}, checks: [[{ name: "test", bucket: "pass" }]], checksAt: 0, refuseMerge: ["web"], refuseMergeWith: 'Required status check "lint" is failing' });
    try {
      const t = start(m.p, "Partial defect");
      const done = await endOf(h.hub, t.id);
      expect(done.status, `${done.question} ${JSON.stringify(done.flow?.mergedAt)} ${JSON.stringify(done.flow?.facts)}`).toBe("done");
      expect(done.flow!.round).toBe(1);
      expect(done.flow!.merged).toEqual(["api", "web"]);
      expect(said(t.id)).toContain("These repositories are merged already: do not change them: api");
    } finally {
      h.gh.set({ refuseMergeWith: undefined });
    }
  }, 90_000);

  it("a fix that changes a merged repository stops with the follow-up choice", async () => {
    const m = await many("echo a > api/a.txt && echo w > web/w.txt");
    h.gh.set({ calls: [], merges: [], checksBy: {}, checks: [[{ name: "test", bucket: "pass" }]], checksAt: 0, refuseMerge: ["web"], refuseMergeWith: 'Required status check "lint" is failing' });
    try {
      const t = start(m.p, "Late api", "Do it. LEAVE web/w2.txt=w;api/late.txt=l");
      const stopped = await until(() => h.task(t.id).status === "waiting_input" && h.task(t.id), "the stop", 60_000);
      expect(stopped.flow!.stopKind).toBe("merged");
      expect(stopped.flow!.stopped).toContain("api");
      expect(stopped.flow!.merged).toEqual(["api"]);
      expect(h.hub.runner.flows.takesWords(stopped)).toBe(true);
    } finally {
      h.gh.set({ refuseMergeWith: undefined });
    }
  }, 90_000);
});

describe("what the whole-branch review found", () => {
  let h: FlowHub;
  let n = 0;
  const save = (name: string, stages: Workflow["stages"], maxRounds = 3) => (h.project = h.hub.projects.saveWorkflow(h.project.id, wf(name, stages, maxRounds)));
  const code = { id: "code", nodes: [{ id: "code", kind: "code" as const }] };
  const ship = { id: "ship", nodes: [{ id: "ship", kind: "ship" as const, ship: { pr: true, waitCi: false, merge: true, method: "squash" as const } }] };
  /** A command that fails its first `fails` runs, each with another failing test under the same header, then passes. */
  const failing = (fails: number) => {
    const counter = join(mkdtempSync(join(tmpdir(), "owl-count-")), "n");
    return `printf '> pkg@1.0.0 test\\n> vitest run\\n\\n'; c=$(cat ${counter} 2>/dev/null || echo 0); c=$((c+1)); echo $c > ${counter}; if [ $c -le ${fails} ]; then echo "FAIL t$c.test.ts > adds"; echo "Tests 1 failed | 41 passed ($((c*7))ms)"; exit 1; fi; echo ok`;
  };
  const start = (wfName: string, goal = "Change the page.") => h.start(`Review fix ${++n}`, goal, { workflow: wfName });

  beforeAll(async () => {
    h = await startFlowHub({ flow: { envRetryMs: 50 } });
  }, 60_000);

  afterAll(async () => {
    await h?.stop();
  });

  it("a test command that fails on another test each time is progress, not a dispute", async () => {
    save("Moving", [code, { id: "test", nodes: [{ id: "test", kind: "run", commands: [failing(3)] }] }]);
    const t = await start("Moving");
    const done = await endOf(h.hub, t.id, 90_000);
    expect(done.status, `${done.question}`).toBe("done");
    expect(done.flow!.jobs.test.fixes).toBe(3);
    expect(done.flow!.tally?.dispute ?? 0).toBe(0);
  }, 120_000);

  it("EACCES in an earlier command's output is not the computer's: the failing test goes to the coder", async () => {
    save("Warned", [code, { id: "test", nodes: [{ id: "test", kind: "run", commands: ["echo 'npm WARN checkPermissions EACCES: permission denied, access /usr/lib'", failing(1)] }] }]);
    const t = await start("Warned");
    const done = await endOf(h.hub, t.id, 90_000);
    expect(done.status, `${done.question}`).toBe("done");
    expect(done.flow!.tally?.environment ?? 0).toBe(0);
    expect(done.flow!.jobs.test.fixes).toBe(1);
  }, 120_000);

  it("a run red after the hub merged the base is run again once, not twice, before the coder gets it", async () => {
    // The test fails once the base brings in a file: main broke it.
    const command = "test ! -f base/broke.txt || (echo 'FAIL broke.test.ts'; exit 1)";
    save("Base broke", [code, { id: "test", nodes: [{ id: "test", kind: "run", commands: [command] }] }, ship]);
    h.gh.set({ calls: [], refuseMerge: ["?"], checks: [] });
    pushTo(h.site.origin, "base/broke.txt", "x\n");
    const resume = Promise.withResolvers<void>();
    const run = h.hub.projects.run.bind(h.hub.projects);
    let runs = 0;
    const runner = vi.spyOn(h.hub.projects, "run").mockImplementation(async (...args) => {
      // Passed once, red after the merge, one re-run. Hold the next check until we inspect the handoff.
      if (args[2].includes(command) && ++runs > 3) await resume.promise;
      return run(...args);
    });
    try {
      const t = await start("Base broke", "Change the page. WRITE web/broke.txt=x");
      try {
        const f = await until(() => {
          const task = h.task(t.id);
          return (runs === 4 || task.status === "waiting_input") && task.flow;
        }, "the check after the first handoff", 60_000);
        expect(f.tally?.conflict).toBe(1);
        expect(f.tally?.flake).toBe(1);
        expect(f.jobs.test.fixes).toBe(1);
        expect(runs).toBe(4);
      } finally {
        await h.hub.runner.flows.act(t.id, "finish").catch(() => undefined);
      }
    } finally {
      runner.mockRestore();
      resume.resolve();
    }
  }, 120_000);

  it("a computer whose node cannot merge the base: the coder merges it, as before", async () => {
    save("Old node", [code, ship]);
    h.gh.set({ calls: [], refuseMerge: ["?"], checks: [] });
    const was = h.hub.projects.baseMerge;
    h.hub.projects.baseMerge = async () => {
      throw new Error("Method not found: repo.baseMerge");
    };
    try {
      const t = await start("Old node");
      const done = await endOf(h.hub, t.id, 90_000);
      expect(done.status, `${done.question}`).toBe("done");
      expect(notesOf(h, t.id).join("\n")).toContain("cannot merge main itself");
    } finally {
      h.hub.projects.baseMerge = was;
    }
  }, 120_000);

  it("facts that cannot be read after the hub merged the base keep nothing: the run runs again", async () => {
    save("Unread", [code, { id: "test", nodes: [{ id: "test", kind: "run", commands: ["echo ok"] }] }, ship]);
    h.gh.set({ calls: [], refuseMerge: ["?"], checks: [] });
    pushTo(h.site.origin, "base/unread.txt", "x\n");
    const merge = h.hub.projects.baseMerge.bind(h.hub.projects);
    const facts = h.hub.projects.facts.bind(h.hub.projects);
    let broken = false;
    h.hub.projects.baseMerge = async (...a: Parameters<typeof merge>) => {
      const r = await merge(...a);
      broken = true;
      return r;
    };
    h.hub.projects.facts = async (...a: Parameters<typeof facts>) => {
      if (broken) {
        broken = false;
        throw new Error("the computer did not answer");
      }
      return facts(...a);
    };
    try {
      const t = await start("Unread");
      const done = await endOf(h.hub, t.id, 90_000);
      expect(done.status, `${done.question}`).toBe("done");
      expect(done.flow!.jobs.test.attempts).toBe(2);
    } finally {
      h.hub.projects.baseMerge = merge;
      h.hub.projects.facts = facts;
    }
  }, 120_000);

  it("a node the person skipped runs again after a later fix", async () => {
    save("Skip once", [code, { id: "e2e", nodes: [{ id: "e2e", kind: "run", commands: [failing(1)], onFail: "stop" }] }, { id: "lint", nodes: [{ id: "lint", kind: "run", commands: [failing(1)] }] }]);
    const t = await start("Skip once");
    await until(() => h.task(t.id).status === "waiting_input" && h.task(t.id).flow?.jobs.e2e?.status === "failed", "the e2e stop", 60_000);
    await h.hub.runner.flows.act(t.id, "skip", { node: "e2e" });
    const done = await endOf(h.hub, t.id, 90_000);
    expect(done.status, `${done.question}`).toBe("done");
    expect(done.flow!.jobs.lint.fixes).toBe(1);
    expect(done.flow!.jobs.e2e).toMatchObject({ status: "passed", attempts: 2 });
  }, 120_000);

  it("the task has a ceiling too: 3 × rounds of fixes in all, whichever nodes asked for them", async () => {
    save("Ceiling", [code, { id: "a", nodes: [{ id: "a", kind: "run", commands: [failing(2)] }] }, { id: "b", nodes: [{ id: "b", kind: "run", commands: [failing(2)] }] }], 1);
    const t = await start("Ceiling");
    const stopped = await until(() => h.task(t.id).status === "waiting_input" && h.task(t.id), "the stop", 90_000);
    expect(Object.values(stopped.flow!.jobs).reduce((n, j) => n + (j.fixes ?? 0), 0)).toBe(3);
    expect(stopped.flow!.jobs.b.fixes).toBe(1);
    expect(stopped.question).toContain("3 times");
  }, 120_000);
});
