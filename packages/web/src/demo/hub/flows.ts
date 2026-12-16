// The person's say on a project task's run, and what the hub does next, as core's projects/workflow.ts does it: a
// choice the coder left is confirmed, a gate is approved (which keeps the choices still open as the coder assumed: no
// stage after the demo's gate writes code), the stages that ran ahead count at once, the checks of what done means
// run again before delivery, and delivery goes commit, push, pull request, CI where the workflow waits for it, merge
// (a project of many repositories: a pull request each, merged in the project's order). A gate's review page is kept
// here too (its items, the person's ticks, Accept all), and so are a task stopped at its budget (continue) and a task
// the person sends back to rework with a note. What the coder and the reviewers do in between is the chapters' to
// play (scenarios/flow-kit.ts); another answer to a choice, Send back on a review page, retry and skip are not in the demo.

import type { AttentionItem, EvidenceContent, Review, ReviewItem, Task } from "@piomio/shared";
import { openDecisions, type JobRun, type ShipStep, type WorkflowNode, type WorkflowRun } from "@piomio/shared/workflows";
import { iso, message, newId } from "../world";
import type { ShipPlan } from "../projects";
import type { DemoHub } from "./hub";
import { hubWords, type HubWord } from "../content/hub-words";

/** How long the hub's own steps take here (ms): the checks before delivery, then each step of the delivery. */
const PROVE_MS = 1600;
const STEP_MS = 1100;
/** The pull request the demo's delivery opens when its task has no plan of its own. */
const PR = { number: 42, url: "https://github.com/corner-bakery/shop/pull/42" };

const usd = (n: number) => "$" + (Number.isInteger(n) ? String(n) : n.toFixed(2));

export class DemoFlows {
  private hub: DemoHub;

  constructor(hub: DemoHub) {
    this.hub = hub;
  }

  task(id: string): Task | undefined {
    return this.hub.world.projects.tasks.find((t) => t.id === id);
  }

  /** The hub's own words, in the demo world's language. */
  say(key: HubWord, params: Record<string, string | number> = {}): string {
    return hubWords(this.hub.world.locale, key, params);
  }

  /** The hub's note in a task's chat. */
  note(t: Task, text: string): void {
    this.hub.addMessage(message(t.conversationId, "system", [{ type: "note", text }], { taskId: t.id, brainRef: undefined }));
  }

  /** A task a chapter starts in the project: on the project's page at once, its chat empty. */
  create(task: Task): Task {
    const p = this.hub.world.projects;
    p.tasks.push(task);
    p.conversations.push({ id: task.conversationId, kind: "task", title: task.title, agentId: task.agentId, taskId: task.id, createdAt: task.createdAt, updatedAt: task.updatedAt });
    this.hub.world.messages[task.conversationId] ??= [];
    if (task.flow) tick(task.flow, task.status);
    this.hub.emit({ type: "task.updated", data: task });
    return task;
  }

  /** A change of a project task: where its time went is counted, and the pages hear of it. */
  change(id: string, fn: (task: Task, flow: WorkflowRun) => void): Task | undefined {
    const task = this.task(id);
    if (!task?.flow) return undefined;
    fn(task, task.flow);
    tick(task.flow, task.status);
    task.updatedAt = iso();
    this.hub.emit({ type: "task.updated", data: task });
    if (this.hub.world.projects.watched.includes(id)) this.hub.attentionChanged();
    return task;
  }

  /**
   * POST /api/tasks/:id/decisions/:decision. No answer, or the coder's own pick: the choice stays as assumed (`all`:
   * every open one). Undefined when the demo does not act it out (another answer sends the work back to the coder).
   */
  answer(id: string, decision: string, answer?: string): Task | undefined {
    const task = this.task(id);
    const open = openDecisions(task?.flow);
    const ids = decision === "all" ? open.map((d) => d.id) : [decision];
    if (!task || !ids.length || !ids.every((x) => open.some((d) => d.id === x))) return undefined;
    const said = decision === "all" ? "" : (answer ?? "").trim();
    if (said && open.some((d) => ids.includes(d.id) && said.toLowerCase() !== d.assume.toLowerCase())) return undefined;
    this.change(id, (t, f) => {
      this.confirm(t, f, ids);
      // Held before delivery on these choices alone: with the person's word it goes on.
      if (f.held && !openDecisions(f).length) {
        delete f.held;
        t.status = "running";
        delete t.question;
      }
    });
    if (task.status === "running" && !task.flow?.held) this.advance(id);
    return task;
  }

  /** The choices stay as the coder assumed: each gets the hub's note in the task's chat. */
  private confirm(t: Task, f: WorkflowRun, ids?: string[]): void {
    for (const d of openDecisions(f)) {
      if (ids && !ids.includes(d.id)) continue;
      d.answer = d.assume;
      d.answeredAt = iso();
      d.outcome = "confirmed";
      this.note(t, this.say("workflow.decisions.confirmed", { question: d.question, answer: d.assume }));
    }
  }

  /** POST /api/tasks/:id/flow {action: "approve"}: the gate the task waits at passes. Undefined when it waits at none. */
  approve(id: string): Task | undefined {
    const task = this.task(id);
    const f = task?.flow;
    const gate = f?.stages[f.at]?.nodes.find((n) => n.kind === "gate" && f.jobs[n.id]?.status === "waiting");
    if (!task || !f || (!gate && !f.held)) return undefined;
    this.change(id, (t) => {
      // The work is accepted as it stands: what is still open stays as the coder assumed.
      this.confirm(t, f);
      if (gate) f.jobs[gate.id] = { ...f.jobs[gate.id], status: "passed", endedAt: iso(), summary: this.words(id).approved };
      delete f.held;
      t.status = "running";
      delete t.question;
    });
    this.advance(id);
    return task;
  }

  /** What the hub leaves on the gate and on the delivery: a chapter's task has its own, the gate task the project's. */
  private words(id: string): { approved: string; shipped: string } {
    const own = this.hub.world.projects.words[id];
    const k = this.hub.world.content.project.catering;
    return own ? { approved: this.say("workflow.approvedByYou"), shipped: own.shipped } : { approved: k.approved, shipped: k.shipped };
  }

  /**
   * A task whose work read outside content reaches its delivery: the ship node waits for the person's yes on a card
   * (core workflow.ts shipNode). Resolves with the card's id; `deliver` goes on once it is allowed.
   */
  askShip(id: string, at: number): string | undefined {
    const task = this.task(id);
    const f = task?.flow;
    const ship = f?.stages[at]?.nodes.find((n) => n.kind === "ship");
    if (!task || !f || !ship) return undefined;
    const o = ship.ship ?? { pr: true, waitCi: false, merge: true };
    const what = [o.pr ? this.say("workflow.ship.step.pr") : "", o.pr && o.waitCi ? this.say("workflow.ship.step.ci") : "", o.merge ? this.say("workflow.ship.step.merge") : ""].filter(Boolean).join(", ");
    const approvalId = newId("apr");
    this.hub.raiseApproval({
      id: approvalId,
      sessionId: "demo",
      conversationId: task.conversationId,
      agentId: task.agentId,
      tool: "project_ship",
      input: { task: task.id },
      summary: this.say("workflow.ship.card", { title: task.title, branch: task.branch ?? "", what }),
      effect: "external",
      tainted: true,
      status: "pending",
      createdAt: iso(),
    });
    this.change(id, (t) => {
      f.at = at;
      f.jobs[ship.id] = { status: "waiting", attempts: 1, startedAt: iso(), approvalId, summary: this.say("workflow.ship.waitsYes") };
      t.status = "waiting_approval";
    });
    return approvalId;
  }

  /** The person allowed the delivery on its card: it goes. */
  deliver(id: string): void {
    const task = this.task(id);
    const f = task?.flow;
    const ship = f?.stages[f.at]?.nodes.find((n) => n.kind === "ship");
    if (!task || !f || !ship) return;
    this.change(id, (t) => {
      // The card is answered: the step is the hub's again.
      f.jobs[ship.id] = { status: "running", attempts: f.jobs[ship.id]?.attempts ?? 1, startedAt: f.jobs[ship.id]?.startedAt ?? iso() };
      t.status = "running";
    });
    this.ship(id, ship.id);
  }

  // ----- a gate's review page -----

  /**
   * The page the person checks the work on at the gate a task waits at: its items with what each one's evidence shows
   * (`shows[i][n]`: item i, reference n). The gate's card leads to it, and accepting it passes the gate.
   */
  openReview(id: string, node: string, r: Pick<Review, "summary" | "doubts" | "tainted"> & { items: Array<Omit<ReviewItem, "id">> }, shows: EvidenceContent[][]): Review | undefined {
    const task = this.task(id);
    if (!task?.flow) return undefined;
    const p = this.hub.world.projects;
    const review: Review = { id: newId("rev"), taskId: id, nodeId: node, round: task.flow.round, summary: r.summary, ...(r.doubts ? { doubts: r.doubts } : {}), ...(r.tainted ? { tainted: true } : {}), items: r.items.map((it, i) => ({ ...it, id: `i${i + 1}` })), status: "open", createdAt: iso() };
    p.reviews.push(review);
    shows.forEach((list, i) => list.forEach((c, n) => (p.evidence[`${review.id}:i${i + 1}:${n}`] = c)));
    this.hub.emit({ type: "review.updated", data: review });
    this.change(id, (_t, f) => {
      delete f.reviewAsk;
      f.jobs[node] = { ...f.jobs[node], reviewId: review.id };
    });
    return review;
  }

  review(id: string): Review | undefined {
    return this.hub.world.projects.reviews.find((r) => r.id === id);
  }

  /** PATCH /api/reviews/:id/items/:item: the person's tick or comment on one item. */
  mark(id: string, item: string, m: { ok?: boolean | null; comment?: string | null }): Review | undefined {
    const r = this.review(id);
    const it = r?.items.find((x) => x.id === item);
    if (!r || !it || r.status !== "open") return undefined;
    if (m.ok !== undefined) {
      if (m.ok) it.ok = true;
      else delete it.ok;
    }
    if (m.comment !== undefined) {
      if (m.comment?.trim()) it.comment = m.comment.trim();
      else delete it.comment;
    }
    this.hub.emit({ type: "review.updated", data: r });
    return r;
  }

  /** POST /api/reviews/:id/accept: the page is accepted, and its gate passes. */
  accept(id: string, note?: string): Task | undefined {
    const r = this.review(id);
    if (!r || r.status !== "open") return undefined;
    Object.assign(r, { status: "accepted", by: "user", answeredAt: iso(), ...(note?.trim() ? { note: note.trim() } : {}) });
    this.hub.emit({ type: "review.updated", data: r });
    return this.approve(r.taskId) ?? this.task(r.taskId);
  }

  // ----- the budget, and the person's own "back to rework" -----

  /** A task reached its cap: it stops at its next safe point and waits for the person's word, with what it spent. */
  pause(id: string, spent: number): void {
    this.change(id, (t, f) => {
      const cap = (f.budget?.usd ?? 0) + (f.budget?.extended ?? 0);
      const step = f.budget?.usd ?? cap;
      const asked = this.say("budget.reached", { spent: usd(spent), cap: usd(cap), more: usd(step) });
      f.budget = { ...f.budget, paused: true, spent, cap, step, asked };
      t.status = "waiting_input";
      t.question = asked;
    });
  }

  /** POST /api/tasks/:id/budget {action: "extend"}: the task goes on with the budget's step more. "Stop here" is not in the demo. */
  extend(id: string): Task | undefined {
    const task = this.task(id);
    const b = task?.flow?.budget;
    if (!task || !b?.paused) return undefined;
    const more = b.step ?? b.cap ?? 0;
    this.change(id, (t, f) => {
      f.budget = { ...(b.usd !== undefined ? { usd: b.usd } : {}), extended: (b.extended ?? 0) + more };
      t.status = "running";
      delete t.question;
    });
    this.note(task, this.say("budget.extended", { more: usd(more), cap: usd((b.usd ?? 0) + (b.extended ?? 0) + more) }));
    this.hub.signal(`flow:extended:${id}`);
    return task;
  }

  /**
   * POST /api/tasks/:id/flow {action: "rework", note}: a stopped task goes back to its coder with the person's words.
   * What passed after the code stays passed, kept (the hub weighs it against the fix); the rest starts again. Undefined
   * for a task that is not stopped.
   */
  rework(id: string, note?: string): Task | undefined {
    const task = this.task(id);
    const f = task?.flow;
    if (!task || !f?.stopped) return undefined;
    const target = f.stages.findIndex((st) => st.nodes.some((n) => n.kind === "code"));
    if (target < 0) return undefined;
    this.change(id, (t) => {
      for (let i = target; i < f.stages.length; i++)
        for (const n of f.stages[i].nodes) {
          const j = f.jobs[n.id];
          if (!j) continue;
          if (i > target && j.status === "passed" && n.kind !== "gate" && n.kind !== "ship") f.jobs[n.id] = { ...j, kept: { why: "paths", at: iso() } };
          else f.jobs[n.id] = { status: "pending", attempts: j.attempts, ...(j.cost ? { cost: j.cost } : {}) };
        }
      for (const n of f.stages[target].nodes) f.jobs[n.id] = { ...f.jobs[n.id], status: "running", attempts: (f.jobs[n.id]?.attempts ?? 0) + 1, startedAt: iso() };
      f.at = target;
      delete f.stopped;
      t.status = "running";
      delete t.question;
    });
    if (note?.trim()) this.note(task, this.say("workflow.reworkByYouNote", { note: note.trim() }));
    this.hub.signal(`flow:rework:${id}`, note?.trim() ?? "");
    return task;
  }

  /**
   * What of the watched tasks waits for the person, as core's attention.ts lists it: a task that waits (its gate with
   * the review page, its hold before delivery, its budget, its stop), and each choice a coder left and went on.
   */
  attention(): AttentionItem[] {
    const p = this.hub.world.projects;
    const out: AttentionItem[] = [];
    for (const id of p.watched) {
      const task = this.task(id);
      const f = task?.flow;
      if (!task || !f || task.kind === "stage") continue;
      const at = `/projects/${encodeURIComponent(p.project.id)}/${encodeURIComponent(task.id)}`;
      if (task.status === "waiting_input" && task.question) {
        const stage = f.at < f.stages.length ? f.stages[f.at] : undefined;
        const gate = stage?.nodes.find((n) => n.kind === "gate" && f.jobs[n.id]?.status === "waiting");
        const reviewId = gate ? f.jobs[gate.id]?.reviewId : undefined;
        const evidence = gate || f.held ? (f.criteria ?? []).flatMap((c) => (c.proof?.kind === "checked" ? [{ label: c.text, status: "passed" as const, summary: this.say("workflow.criteria.checked", { command: c.proof.command ?? "" }) }] : [])) : [];
        out.push({
          id: `task:${task.id}`,
          kind: "task",
          agentId: task.agentId,
          conversationId: task.conversationId,
          taskId: task.id,
          title: task.title,
          body: task.question,
          createdAt: task.updatedAt,
          path: reviewId ? `${at}/review/${encodeURIComponent(reviewId)}` : at,
          ...(gate ? { gate: true } : {}),
          ...(f.held ? { held: true } : {}),
          ...(f.budget?.paused ? { budget: { spent: f.budget.spent ?? 0, cap: f.budget.cap ?? 0, step: f.budget.step ?? f.budget.cap ?? 0 } } : {}),
          ...(evidence.length ? { evidence } : {}),
          reply: true,
        });
      }
      if (["running", "waiting_input", "waiting_approval", "queued"].includes(task.status))
        for (const d of openDecisions(f))
          out.push({
            id: `decision:${task.id}:${d.id}`,
            kind: "decision",
            agentId: task.agentId,
            conversationId: task.conversationId,
            taskId: task.id,
            title: d.question.split("\n")[0],
            body: task.title,
            createdAt: d.askedAt,
            path: at,
            options: d.options?.length ? d.options : [d.assume],
            decision: { id: d.id, assumed: d.assume, ...(d.why ? { why: d.why } : {}) },
            reply: true,
          });
    }
    return out;
  }

  /** A node of a project task gets its result (a script that ran ahead finishes): the run goes on from there. */
  finish(id: string, node: string, patch: Partial<JobRun>): void {
    this.change(id, (_t, f) => {
      f.jobs[node] = { ...f.jobs[node], status: "passed", endedAt: iso(), ...patch };
    });
    if (this.task(id)?.status === "running") this.advance(id);
  }

  /**
   * The current stage is through: on to the next one. What ran ahead of the gate counts as it stands. Before a ship
   * stage the hub runs the checks of what done means once more.
   */
  private advance(id: string): void {
    const task = this.task(id);
    const f = task?.flow;
    if (!task || !f || f.at >= f.stages.length) return;
    const stage = f.stages[f.at];
    if (stage.nodes.some((n) => f.jobs[n.id]?.status !== "passed" && f.jobs[n.id]?.status !== "skipped")) return;
    const next = f.stages[f.at + 1];
    if (next?.nodes.some((n) => n.kind === "ship") && !f.proved && (f.criteria ?? []).some((c) => c.proof?.command)) {
      if (f.proving) return;
      this.change(id, () => (f.proving = true));
      this.later(PROVE_MS, () => {
        this.change(id, () => {
          delete f.proving;
          f.proved = true;
          for (const c of f.criteria ?? []) if (c.proof?.command) c.proof = { ...c.proof, at: iso() };
        });
        this.advance(id);
      });
      return;
    }
    if (!next) return this.done(id);
    const ship = next.nodes.find((n) => n.kind === "ship");
    this.change(id, () => {
      f.at++;
      for (const n of next.nodes) if (!f.jobs[n.id]) f.jobs[n.id] = { status: "running", attempts: 1, startedAt: iso() };
    });
    if (ship) this.ship(id, ship.id);
    else this.advance(id);
  }

  /**
   * Delivery, a step at a time, as the ship node's options say: commit, push, the pull request (one per repository in a
   * project of many), CI where the workflow waits for it, the merge (a repository at a time, in the project's order).
   */
  private ship(id: string, node: string): void {
    const task = this.task(id);
    const spec = task?.flow?.stages.flatMap((st) => st.nodes).find((n) => n.id === node);
    const plan: ShipPlan = this.hub.world.projects.ship[id] ?? { pr: PR };
    const order = shipOrder(spec);
    const prs = plan.prs ?? [];
    const one = plan.pr ?? PR;
    const numbers = prs.length ? prs.map((x) => `#${x.number}`).join(", ") : `#${one.number}`;
    const label = prs.length ? prs.map((x) => `${x.repo} #${x.number}`).join(" · ") : `PR #${one.number}`;
    const steps = (at: number): ShipStep[] =>
      order.map((step, i) => ({
        id: step,
        status: i < at ? "passed" : i === at ? "running" : "pending",
        ...(step === "pr" && i < at ? { summary: numbers, ...(prs.length ? {} : { url: one.url }) } : {}),
        ...(step === "ci" && i === at ? { summary: this.say("workflow.ship.ciPending") } : {}),
        ...(step === "ci" && i < at ? { summary: this.say("workflow.ship.ciPassed", { n: Math.max(1, prs.length) * 2 }) } : {}),
      }));
    const go = (at: number) => {
      if (at >= order.length) {
        this.change(id, (_t, f) => {
          f.jobs[node] = { ...f.jobs[node], status: "passed", endedAt: iso(), steps: steps(at), summary: this.words(id).shipped };
        });
        return this.done(id);
      }
      this.change(id, (_t, f) => {
        const opened = order.includes("pr") && order.indexOf("pr") < at;
        if (opened && prs.length) f.prs = Object.fromEntries(prs.map((x) => [x.repo, { number: x.number, url: x.url }]));
        else if (opened) f.pr = one;
        const links = prs.length ? prs.map((x) => ({ label: `${x.repo} #${x.number}`, url: x.url })) : [{ label: `PR #${one.number}`, url: one.url }];
        f.jobs[node] = { ...f.jobs[node], status: "running", steps: steps(at), ...(opened ? { summary: label, links } : {}) };
      });
      // The merge of many repositories goes one at a time, in the project's order.
      if (order[at] === "merge" && prs.length > 1) {
        prs.forEach((x, i) => this.later(STEP_MS * (i + 1), () => this.change(id, (_t, f) => (f.merged = [...(f.merged ?? []), x.repo]))));
        return this.later(STEP_MS * (prs.length + 0.5), () => go(at + 1));
      }
      this.later(STEP_MS, () => go(at + 1));
    };
    go(0);
  }

  private done(id: string): void {
    this.change(id, (t, f) => {
      f.at = f.stages.length;
      t.status = "done";
      t.result = this.words(id).shipped;
      delete t.question;
    });
    this.hub.signal(`flow:done:${id}`);
  }

  /** The hub's own work takes its time whatever the chapter's clock does: a visitor's press starts it as the script's does. */
  private later(ms: number, fn: () => void): void {
    setTimeout(fn, ms);
  }
}

/** The steps of a delivery the ship node's options ask for (lib/workflows.ts shipSteps, with the push before the request). */
function shipOrder(node: WorkflowNode | undefined): ShipStep["id"][] {
  const o = node?.ship ?? { pr: true, waitCi: false, merge: true };
  return ["commit", ...(o.pr ? (["push", "pr"] as const) : []), ...(o.pr && o.waitCi ? (["ci"] as const) : []), ...(o.merge ? (["merge"] as const) : [])];
}

/** The ledger, as the hub keeps it: the time since the last change goes to what the task was doing, and what it does now is noted. */
function tick(f: WorkflowRun, status: Task["status"]): void {
  const l = f.ledger ?? { workMs: 0, personMs: 0, aheadMs: 0 };
  const now = Date.now();
  const since = l.since ? Date.parse(l.since) : NaN;
  if (l.state && Number.isFinite(since) && now > since) {
    const ms = now - since;
    if (l.state === "person") l.personMs += ms;
    else {
      l.workMs += ms;
      if (l.open) l.aheadMs += ms;
    }
  }
  const state = status === "waiting_input" || status === "waiting_approval" ? "person" : status === "running" ? "work" : undefined;
  const open = openDecisions(f).length > 0;
  f.ledger = { workMs: l.workMs, personMs: l.personMs, aheadMs: l.aheadMs, ...(state ? { state, since: new Date(now).toISOString() } : {}), ...(state === "work" && open ? { open } : {}) };
}
