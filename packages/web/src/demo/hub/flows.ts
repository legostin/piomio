// The person's say on a project task's run, and what the hub does next, as core's projects/workflow.ts does it: a
// choice the coder left is confirmed, a gate is approved (which keeps the choices still open as the coder assumed: no
// stage after the demo's gate writes code), the stages that ran ahead count at once, the checks of what done means
// run again before delivery, and delivery goes commit, push, pull request, merge. Only the road the demo's gate task
// takes is here; anything else (another answer that would send the work back, rework, retry, skip) is not in the demo.

import type { Task } from "@piomio/shared";
import { openDecisions, type JobRun, type ShipStep, type WorkflowRun } from "@piomio/shared/workflows";
import { iso, message } from "../world";
import type { DemoHub } from "./hub";

/** How long the hub's own steps take here (ms): the checks before delivery, then each step of the delivery. */
const PROVE_MS = 1600;
const STEP_MS = 1100;
/** The pull request the demo's delivery opens. */
const PR = { number: 42, url: "https://github.com/corner-bakery/shop/pull/42" };

export class DemoFlows {
  private hub: DemoHub;

  constructor(hub: DemoHub) {
    this.hub = hub;
  }

  task(id: string): Task | undefined {
    return this.hub.world.projects.tasks.find((t) => t.id === id);
  }

  /** A change of a project task: where its time went is counted, and the pages hear of it. */
  change(id: string, fn: (task: Task, flow: WorkflowRun) => void): Task | undefined {
    const task = this.task(id);
    if (!task?.flow) return undefined;
    fn(task, task.flow);
    tick(task.flow, task.status);
    task.updatedAt = iso();
    this.hub.emit({ type: "task.updated", data: task });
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
    return this.change(id, (t, f) => this.confirm(t, f, ids));
  }

  /** The choices stay as the coder assumed: each gets the hub's note in the task's chat. */
  private confirm(t: Task, f: WorkflowRun, ids?: string[]): void {
    for (const d of openDecisions(f)) {
      if (ids && !ids.includes(d.id)) continue;
      d.answer = d.assume;
      d.answeredAt = iso();
      d.outcome = "confirmed";
      this.hub.addMessage(message(t.conversationId, "system", [{ type: "note", text: this.hub.world.content.project.catering.decision.confirmed }], { taskId: t.id, brainRef: undefined }));
    }
  }

  /** POST /api/tasks/:id/flow {action: "approve"}: the gate the task waits at passes. Undefined when it waits at none. */
  approve(id: string): Task | undefined {
    const task = this.task(id);
    const f = task?.flow;
    const gate = f?.stages[f.at]?.nodes.find((n) => n.kind === "gate" && f.jobs[n.id]?.status === "waiting");
    if (!task || !f || !gate) return undefined;
    this.change(id, (t) => {
      // The work is accepted as it stands: what is still open stays as the coder assumed.
      this.confirm(t, f);
      f.jobs[gate.id] = { ...f.jobs[gate.id], status: "passed", endedAt: iso(), summary: this.hub.world.content.project.catering.approved };
      t.status = "running";
      delete t.question;
    });
    this.advance(id);
    return task;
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

  /** Delivery, a step at a time: commit, push, the pull request, the merge. */
  private ship(id: string, node: string): void {
    const order: ShipStep["id"][] = ["commit", "push", "pr", "merge"];
    const steps = (at: number): ShipStep[] =>
      order.map((step, i) => ({
        id: step,
        status: i < at ? "passed" : i === at ? "running" : "pending",
        ...(step === "pr" && i < at ? { summary: `#${PR.number}`, url: PR.url } : {}),
      }));
    const go = (at: number) => {
      if (at >= order.length) {
        this.change(id, (_t, f) => {
          f.jobs[node] = { ...f.jobs[node], status: "passed", endedAt: iso(), steps: steps(at), summary: this.hub.world.content.project.catering.shipped };
        });
        return this.done(id);
      }
      this.change(id, (_t, f) => {
        const opened = order.indexOf("pr") < at;
        if (opened) f.pr = PR;
        f.jobs[node] = { ...f.jobs[node], steps: steps(at), ...(opened ? { summary: `PR #${PR.number}`, links: [{ label: `PR #${PR.number}`, url: PR.url }] } : {}) };
      });
      this.later(STEP_MS, () => go(at + 1));
    };
    go(0);
  }

  private done(id: string): void {
    this.change(id, (t, f) => {
      f.at = f.stages.length;
      t.status = "done";
      t.result = this.hub.world.content.project.catering.shipped;
      delete t.question;
    });
    this.hub.signal(`flow:done:${id}`);
  }

  /** The hub's own work takes its time whatever the chapter's clock does: a visitor's press starts it as the script's does. */
  private later(ms: number, fn: () => void): void {
    setTimeout(fn, ms);
  }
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
