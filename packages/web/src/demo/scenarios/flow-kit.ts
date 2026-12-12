// What the chapters that play a project task share: a task started in the shop's project by a workflow, its stages
// going on and passing as the chapter says (the coder's and the reviewer's turns are the chapter's own lines), a
// reviewer's own task, the gate with its question. The hub's side of a run — the person's say, the review page, the
// checks before delivery, the delivery itself — is hub/flows.ts.

import type { Task } from "@piomio/shared";
import type { FlowCriterion, JobRun, Workflow, WorkflowNode } from "@piomio/shared/workflows";
import type { Agents } from "../director/agents";
import type { Person } from "../director/person";
import { PROJECT_ID } from "../projects";
import { iso, newId, type AgentId } from "../world";

export const projectPath = `/projects/${PROJECT_ID}`;
export const taskPath = (id: string): string => `${projectPath}/${id}`;

const LEO = { brain: "claude-code", model: "opus", effort: "high" } as const;
const CODEX = { brain: "codex", effort: "high" } as const;

export const codeNode = (): WorkflowNode => ({ id: "code", kind: "code", agent: "leo", thinking: LEO });
/** The review is Bit's, on Codex: not the brain that wrote the code. */
export const reviewNode = (): WorkflowNode => ({ id: "review", kind: "review", agent: "bit", thinking: CODEX });

/** "Classic CI" as the hub makes it for the shop (shared/workflow-templates.ts): code, the project's checks, a review, ship. */
export function classicCi(name: string): Workflow {
  return {
    id: "classic-ci",
    name,
    template: "classic-ci",
    maxRounds: 3,
    stages: [
      { id: "code", nodes: [codeNode()] },
      { id: "checks", nodes: [{ id: "checks", kind: "run", commands: ["lint", "test"] }] },
      { id: "review", nodes: [reviewNode()] },
      { id: "ship", nodes: [{ id: "ship", kind: "ship", ship: { pr: true, waitCi: true, merge: true, method: "squash" } }] },
    ],
  };
}

/** The project gets a workflow (or its new version) before the app starts. */
export function addWorkflow(h: Agents, w: Workflow): void {
  const p = h.hub.world.projects.project;
  p.workflows = [...(p.workflows ?? []).filter((x) => x.id !== w.id), w];
}

export interface TaskSpec {
  title: string;
  goal: string;
  branch: string;
  workflow: Workflow;
  /** Waits in line behind the tasks at work. */
  queued?: boolean;
  /** Its own cap, in dollars. */
  budgetUsd?: number;
  /** What done means, a line each. */
  criteria?: string[];
  /** Its goal came from outside (a webhook): delivery asks first. */
  tainted?: boolean;
}

/**
 * A task started in the shop's project, as project_task_create does it: a branch and a worktree of its own, the first
 * stage at work (or the task in line), its waits on the "Waiting for you" list.
 */
export function startTask(h: Agents, spec: TaskSpec): Task {
  const w = spec.workflow;
  const first = w.stages[0];
  const jobs: Record<string, JobRun> = spec.queued ? {} : Object.fromEntries(first.nodes.map((n) => [n.id, { status: "running", attempts: 1, startedAt: iso() }]));
  const criteria: FlowCriterion[] = (spec.criteria ?? []).map((text, i) => ({ id: `c${i + 1}`, text }));
  const id = newId("task");
  const task: Task = {
    id,
    conversationId: `conv_${id}`,
    background: false,
    createdBy: "agent",
    projectId: PROJECT_ID,
    agentId: "leo",
    title: spec.title,
    goal: spec.goal,
    status: spec.queued ? "queued" : "running",
    branch: spec.branch,
    ...(spec.tainted ? { tainted: true } : {}),
    flow: {
      workflowId: w.id,
      name: w.name,
      stages: w.stages,
      at: 0,
      round: 0,
      maxRounds: w.maxRounds,
      jobs,
      ...(criteria.length ? { criteria } : {}),
      ...(spec.budgetUsd ? { budget: { usd: spec.budgetUsd } } : {}),
    },
    createdAt: iso(),
    updatedAt: iso(),
  };
  h.hub.world.projects.watched.push(id);
  h.hub.flows.create(task);
  // The goal is the first thing in the task's chat, as the coder got it.
  h.seed("leo", [{ type: "text", text: spec.goal }], { conversationId: task.conversationId, role: "user" });
  return task;
}

/** A node's job changes (its summary, its log, its cost). */
export function job(h: Agents, id: string, node: string, patch: Partial<JobRun>): void {
  h.hub.flows.change(id, (_t, f) => {
    f.jobs[node] = { ...(f.jobs[node] ?? { status: "pending", attempts: 0 }), ...patch };
  });
}

/** A stage starts: its nodes are at work (`at`: its place in the workflow). */
export function begin(h: Agents, id: string, at: number): void {
  h.hub.flows.change(id, (t, f) => {
    f.at = at;
    t.status = "running";
    delete t.question;
    for (const n of f.stages[at].nodes) f.jobs[n.id] = { ...f.jobs[n.id], status: "running", attempts: (f.jobs[n.id]?.attempts ?? 0) + 1, startedAt: iso(), endedAt: undefined };
  });
}

/** A node is through, with what it left. */
export function pass(h: Agents, id: string, node: string, patch: Partial<JobRun> = {}): void {
  job(h, id, node, { status: "passed", endedAt: iso(), ...patch });
}

/** The hub ran a command of "done" itself and it returned 0: that line is checked. */
export function checked(h: Agents, id: string, criterion: string, command: string, how: string): void {
  h.hub.flows.change(id, (_t, f) => {
    const c = f.criteria?.find((x) => x.id === criterion);
    if (c) c.proof = { kind: "checked", how, command, code: 0, at: iso() };
  });
}

/** A review's (or an agent step's) own task, with its own chat: the node's panel shows it. */
export function stageTask(h: Agents, parent: Task, node: string, agent: AgentId, goal: string): Task {
  const id = newId("task");
  const child: Task = { id, conversationId: `conv_${id}`, background: false, createdBy: "agent", projectId: PROJECT_ID, agentId: agent, title: parent.title, goal, status: "running", kind: "stage", parentTaskId: parent.id, createdAt: iso(), updatedAt: iso() };
  h.hub.flows.create(child);
  job(h, parent.id, node, { taskId: child.id });
  return child;
}

/** The stage task is over (its node has its verdict by now). */
export function endStageTask(h: Agents, child: Task): void {
  child.status = "done";
  child.updatedAt = iso();
  h.hub.emit({ type: "task.updated", data: child });
}

/** The run stops at a "You decide" stage: the task waits for the person with the hub's question, the page being prepared. */
export function atGate(h: Agents, id: string, at: number, stage: string): void {
  h.hub.flows.change(id, (t, f) => {
    f.at = at;
    const gate = f.stages[at].nodes.find((n) => n.kind === "gate");
    if (!gate) return;
    f.jobs[gate.id] = { status: "waiting", attempts: 1, startedAt: iso() };
    f.reviewAsk = { writer: t.agentId, node: gate.id, at: iso() };
    t.status = "waiting_input";
    t.question = h.hub.flows.say("workflow.gate", { stage });
  });
}

/**
 * The person opens a node of the strip (by its name): the page keeps it open from then on, where it would follow the
 * run by itself otherwise (a finished run goes back to its code node).
 */
export function openNode(d: Person, label: string): Promise<boolean> {
  return d.pressIfThere(() => [...document.querySelectorAll("button[aria-pressed]")].find((b) => b.textContent?.includes(label)), `the “${label}” node of the strip`);
}
