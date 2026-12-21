// The demo's project (Projects mode): a shop's website with two workflows and tasks in every state a run can be in —
// one in review, one stopped on failed checks, one at the person's gate (with a choice its coder left to the person,
// what done means and the checks that ran ahead of the decision), one shipping with CI running, one done and one
// queued — plus the triggers that start tasks there. Kept apart from the chapters' tasks and conversations, so the
// chapters' lists stay as they are.

import type { Conversation, EvidenceContent, Message, Project, ProjectSession, Review, Task } from "@piomio/shared";
import type { JobRun, ProjectStats, Workflow, WorkflowRun } from "@piomio/shared/workflows";
import type { TriggerRun, TriggerView } from "../lib/triggers";
import type { Content, Line } from "./content/types";
import { HOUR, iso, message, MIN } from "./world";
import { stageLabel } from "../pages/projects/workflows/kinds";

export const PROJECT_ID = "prj_shop";
/** The task at the person's gate: the "project" chapter plays on it. */
export const GATE_TASK_ID = "task_catering";
/** The command that shows the first line of what done means for that task: the hub runs it itself. */
const CATERING_CHECK = "npm test -- catering";

export interface ProjectTrigger {
  id: string;
  name: string;
  kind: string;
  when: string;
  enabled: boolean;
  workflow?: string;
}

/** How a task's delivery goes when the demo plays it (hub/flows.ts): the pull requests it opens, a repository each. */
export interface ShipPlan {
  /** One repository: its pull request. */
  pr?: { number: number; url: string };
  /** A project of many: a pull request per repository, merged in this order. */
  prs?: Array<{ repo: string; number: number; url: string }>;
}

/** What the hub leaves on a task a chapter plays, where the words are the story's (the gate task has the project's own). */
export interface FlowWords {
  /** The delivery's result, and the task's. */
  shipped: string;
}

export interface DemoProjects {
  project: Project;
  tasks: Task[];
  conversations: Conversation[];
  messages: Record<string, Message[]>;
  triggers: ProjectTrigger[];
  /** The pages the person checks work on (a gate's review), and what each item's evidence shows (`<review>:<item>:<n>`). */
  reviews: Review[];
  evidence: Record<string, EvidenceContent>;
  /**
   * The tasks whose waits are on the "Waiting for you" list. The project's own tasks are not (they would stand in the
   * corner of every chapter); a chapter that plays a task puts it here.
   */
  watched: string[];
  ship: Record<string, ShipPlan>;
  words: Record<string, FlowWords>;
  /** Triggers a chapter makes (the Triggers section lists them with the project's own), and their runs, newest first. */
  made: TriggerView[];
  runs: Record<string, TriggerRun[]>;
}

const RUN = { dev: "npm run dev", lint: "npm run lint", typecheck: "npm run typecheck", test: "npm test", build: "npm run build" };

const FAILED_LOG = [
  "> npm test",
  "",
  " ✓ src/cart/total.test.ts (18 tests)",
  " ✓ src/menu/menu.test.tsx (41 tests)",
  " ✗ src/checkout/checkout.test.tsx (12 tests | 2 failed)",
  "   ✗ checkout › uses the dark palette when the phone is dark",
  "     AssertionError: expected 'rgb(255, 255, 255)' to be 'rgb(24, 24, 27)'",
  "       at checkout.test.tsx:88:41",
  "   ✗ checkout › keeps the pay button readable in dark mode",
  "     AssertionError: contrast 2.1 is below 4.5",
  "       at checkout.test.tsx:104:12",
  "",
  " Test Files  1 failed | 23 passed (24)",
  "      Tests  2 failed | 212 passed (214)",
].join("\n");

/** What the checks behind the gate printed. */
export const AHEAD_LOG = ["> npm run lint", "✔ no problems", "> npm test", " Test Files  25 passed (25)", "      Tests  221 passed (221)", "> npm run build", "✓ built in 4.31s"].join("\n");

const CI_LOG = ["Run npm test", " Test Files  24 passed (24)", "      Tests  214 passed (214)", "Run npm run build", "vite v7.1.0 building for production...", "transforming (412) src/menu/MenuPage.tsx"].join("\n");

function workflows(c: Content["project"]): Workflow[] {
  return [
    {
      id: "review-ship",
      name: c.workflows.main,
      description: c.workflows.mainDescription,
      isDefault: true,
      template: "classic-ci",
      maxRounds: 3,
      stages: [
        { id: "code", nodes: [{ id: "code", kind: "code", agent: "leo", thinking: { brain: "claude-code", model: "opus", effort: "high" } }] },
        { id: "checks", nodes: [{ id: "checks", kind: "run", commands: ["lint", "test"] }] },
        {
          id: "review",
          nodes: [
            { id: "review", kind: "review", agent: "ada", thinking: { brain: "codex", effort: "high" } },
            { id: "docs", kind: "agent", agent: "pio", title: c.docsName, prompt: c.prompts.docs, thinking: { brain: "claude-code", model: "sonnet", effort: "medium" } },
          ],
        },
        { id: "ship", nodes: [{ id: "ship", kind: "ship", ship: { pr: true, waitCi: true, merge: true, method: "squash" } }] },
      ],
    },
    {
      id: "i-decide",
      name: c.workflows.decide,
      description: c.workflows.decideDescription,
      template: "i-decide",
      maxRounds: 3,
      stages: [
        { id: "code", nodes: [{ id: "code", kind: "code", agent: "leo", thinking: { brain: "claude-code", model: "opus", effort: "high" } }] },
        { id: "screens", nodes: [{ id: "screens", kind: "agent", agent: "bit", title: c.screensName, prompt: c.prompts.screens, machine: "macbook", thinking: { brain: "claude-code", model: "sonnet", effort: "low" } }] },
        { id: "you", nodes: [{ id: "you", kind: "gate" }] },
        // Behind the gate: these only read, so they run while it waits for the person.
        { id: "checks", nodes: [{ id: "checks", kind: "run", title: c.checksName, commands: ["lint", "test", "build"] }] },
        { id: "ship", nodes: [{ id: "ship", kind: "ship", ship: { pr: true, waitCi: false, merge: true, method: "squash" } }] },
      ],
    },
  ];
}

/** A job that ran from `from` to `to` minutes ago. */
const ran = (status: JobRun["status"], from: number, to: number | undefined, extra: Partial<JobRun> = {}): JobRun => ({
  status,
  attempts: 1,
  startedAt: iso(from * MIN),
  ...(to !== undefined ? { endedAt: iso(to * MIN) } : {}),
  ...extra,
});

function run(w: Workflow, at: number, jobs: Record<string, JobRun>, extra: Partial<WorkflowRun> = {}): WorkflowRun {
  return { workflowId: w.id, name: w.name, stages: w.stages, at, round: 0, maxRounds: w.maxRounds, jobs, ...extra };
}

export function makeProjects(content: Content): DemoProjects {
  const c = content.project;
  const [main, decide] = workflows(c);
  const s = c.summaries;
  const project: Project = {
    id: PROJECT_ID,
    name: c.name,
    machine: "local",
    path: "~/code/bakery-shop",
    baseBranch: "main",
    remote: true,
    setup: ["npm ci"],
    run: RUN,
    instructions: c.instructions,
    description: c.description,
    meta: {
      forge: "github",
      version: "2.3.0",
      repoUrl: "https://github.com/corner-bakery/shop",
      stack: ["React", "TypeScript", "Vite", "Node"],
      links: [{ label: c.name, url: "https://shop.corner-bakery.example" }],
      notes: c.notes,
    },
    workflows: [main, decide],
    lead: "leo",
    agents: ["pio", "leo", "ada", "bit"],
    maxParallel: 3,
    createdAt: iso(20 * 24 * HOUR),
    updatedAt: iso(2 * HOUR),
  };

  const conversations: Conversation[] = [];
  const messages: Record<string, Message[]> = {};
  const tasks: Task[] = [];
  const task = (id: string, spec: Omit<Task, "id" | "conversationId" | "background" | "createdBy" | "createdAt" | "updatedAt" | "projectId">, minutesAgo: number, lines: Line[] = []): Task => {
    const conversationId = `conv_${id}`;
    const t: Task = { id, conversationId, background: false, createdBy: "user", projectId: PROJECT_ID, createdAt: iso(minutesAgo * MIN + 30 * MIN), updatedAt: iso(minutesAgo * MIN), ...spec };
    tasks.push(t);
    conversations.push({ id: conversationId, kind: "task", title: t.title, agentId: t.agentId, taskId: t.id, createdAt: t.createdAt, updatedAt: t.updatedAt });
    messages[conversationId] = lines.map((l, i) => message(conversationId, l.role, [{ type: "text", text: l.text }], { agentId: t.agentId, createdAt: iso(l.hoursAgo * HOUR - i * 1000) }));
    return t;
  };

  // In review: the code and the checks passed, the reviewer reads (its own chat), the docs step is done.
  const review = task("task_review", { agentId: "ada", title: c.tasks.signin.title, goal: c.tasks.signin.goal, status: "running", kind: "stage", parentTaskId: "task_signin" }, 2, c.reviewChat);
  const docs = task("task_docs", { agentId: "pio", title: c.tasks.signin.title, goal: c.prompts.docs, status: "done", kind: "stage", parentTaskId: "task_signin" }, 12, [{ role: "assistant", text: c.docsDone, hoursAgo: 0.2 }]);
  task(
    "task_signin",
    {
      agentId: "leo",
      title: c.tasks.signin.title,
      goal: c.tasks.signin.goal,
      status: "running",
      branch: "piomio/sign-in-google",
      flow: run(main, 2, {
        code: ran("passed", 96, 66, { summary: s.code, cost: { usd: 1.84 } }),
        checks: ran("passed", 66, 61, { summary: s.checks, log: "> npm run lint\n✔ no problems\n> npm test\n Tests  214 passed (214)" }),
        review: ran("running", 20, undefined, { summary: s.reviewRunning, taskId: review.id, cost: { tokens: 38_000 } }),
        docs: ran("passed", 20, 12, { summary: s.docs, taskId: docs.id, cost: { usd: 0.21 } }),
      }),
    },
    1,
    c.chat,
  );

  // Stopped: the checks failed after two rounds of rework; it waits for the person.
  task(
    "task_dark",
    {
      agentId: "leo",
      title: c.tasks.darkMode.title,
      goal: c.tasks.darkMode.goal,
      status: "waiting_input",
      branch: "piomio/checkout-dark-mode",
      flow: run(
        main,
        1,
        {
          code: ran("passed", 140, 118, { summary: s.codeOther, attempts: 2, cost: { usd: 2.37 } }),
          checks: ran("failed", 118, 115, { summary: s.checksFailed, attempts: 2, log: FAILED_LOG }),
        },
        { round: 2, stopped: c.stopped },
      ),
    },
    115,
  );

  // At the person's gate: screens from the laptop are attached, the coder left a choice with its own pick and went
  // on, both lines of what done means have their proof, and the checks behind the gate already ran.
  const k = c.catering;
  const gate = task(
    GATE_TASK_ID,
    {
      agentId: "leo",
      title: c.tasks.pricing.title,
      goal: c.tasks.pricing.goal,
      status: "waiting_input",
      question: c.question,
      branch: "piomio/catering-page",
      flow: run(
        decide,
        2,
        {
          code: ran("passed", 54, 18, { summary: s.codeOther, cost: { usd: 1.12 } }),
          screens: ran("passed", 18, 9, { summary: s.screens, cost: { tokens: 21_500 } }),
          you: ran("waiting", 9, undefined),
          checks: ran("passed", 9, 5, { summary: k.ahead, log: AHEAD_LOG, ahead: true }),
        },
        {
          decisions: [{ id: "d1", question: k.decision.question, options: [...k.decision.options], assume: k.decision.options[0], why: k.decision.why, stage: "code", askedAt: iso(40 * MIN), checkpoint: "8c1e4a7" }],
          criteria: [
            { id: "c1", text: k.criteria[0].text, proof: { kind: "checked", how: k.criteria[0].how, command: CATERING_CHECK, code: 0, at: iso(20 * MIN) } },
            { id: "c2", text: k.criteria[1].text, proof: { kind: "claimed", how: k.criteria[1].how, at: iso(19 * MIN) } },
          ],
          // 36 minutes of code and 9 of screens; 31 of them after the choice was left to the person.
          ledger: { workMs: 45 * MIN, personMs: 4 * MIN, aheadMs: 31 * MIN, state: "person", since: iso(5 * MIN) },
        },
      ),
    },
    9,
    k.chat,
  );
  // The hub's note in the task's chat when the choice was left, between the coder's start and its report.
  messages[gate.conversationId].splice(2, 0, message(gate.conversationId, "system", [{ type: "note", text: k.decision.asked }], { taskId: gate.id, brainRef: undefined, createdAt: iso(40 * MIN) }));

  // Shipping: pushed, the PR is open, CI is running.
  const pr = { number: 41, url: "https://github.com/corner-bakery/shop/pull/41" };
  task(
    "task_rounding",
    {
      agentId: "leo",
      title: c.tasks.rounding.title,
      goal: c.tasks.rounding.goal,
      status: "running",
      branch: "piomio/cart-rounding",
      flow: run(
        main,
        3,
        {
          code: ran("passed", 75, 58, { summary: s.codeOther, cost: { usd: 0.64 } }),
          checks: ran("passed", 58, 55, { summary: s.checks }),
          review: ran("passed", 55, 40, { summary: s.review, verdict: "pass", cost: { usd: 0.42 } }),
          docs: ran("passed", 55, 47, { summary: s.docs, cost: { usd: 0.09 } }),
          ship: ran("running", 40, undefined, {
            summary: `PR #${pr.number}`,
            log: CI_LOG,
            links: [{ label: `PR #${pr.number}`, url: pr.url }],
            steps: [
              { id: "commit", status: "passed" },
              { id: "push", status: "passed" },
              { id: "pr", status: "passed", summary: `#${pr.number}`, url: pr.url },
              { id: "ci", status: "running", url: `${pr.url}/checks` },
              { id: "merge", status: "pending" },
            ],
          }),
        },
        { pr },
      ),
    },
    3,
  );

  // Done and merged.
  task(
    "task_footer",
    {
      agentId: "leo",
      title: c.tasks.footer.title,
      goal: c.tasks.footer.goal,
      status: "done",
      branch: "piomio/footer-hours",
      flow: run(main, main.stages.length, {
        code: ran("passed", 26 * 60, 25 * 60 + 40, { summary: s.codeOther, cost: { usd: 0.38 } }),
        checks: ran("passed", 25 * 60 + 40, 25 * 60 + 36, { summary: s.checks }),
        review: ran("passed", 25 * 60 + 36, 25 * 60 + 20, { summary: s.review, verdict: "pass", cost: { usd: 0.27 } }),
        docs: ran("passed", 25 * 60 + 36, 25 * 60 + 30, { summary: s.docs, cost: { usd: 0.05 } }),
        ship: ran("passed", 25 * 60 + 20, 25 * 60, {
          summary: s.shipped,
          steps: [
            { id: "commit", status: "passed" },
            { id: "push", status: "passed" },
            { id: "pr", status: "passed", summary: "#38" },
            { id: "ci", status: "passed" },
            { id: "merge", status: "passed" },
          ],
        }),
      }),
    },
    25 * 60,
  );

  // Queued behind the others (the project runs three at once).
  task("task_search", { agentId: "leo", title: c.tasks.search.title, goal: c.tasks.search.goal, status: "queued", flow: run(main, 0, {}) }, 0.5);

  return {
    project,
    tasks,
    conversations,
    messages,
    triggers: c.triggers.map((x, i) => ({ id: `trg_shop_${i}`, name: x.name, kind: i === 0 ? "signal" : "schedule", when: x.when, enabled: i === 0, ...(i === 1 ? { workflow: "i-decide" } : {}) })),
    reviews: [],
    evidence: {},
    watched: [],
    ship: {},
    words: {},
    made: [],
    runs: {},
  };
}

/**
 * The gate task a minute after it stopped at its gate: the checks behind the gate are still running. The "project"
 * chapter starts here; they finish while the person looks (hub/flows.ts).
 */
export function gateJustReached(p: DemoProjects): void {
  const task = p.tasks.find((t) => t.id === GATE_TASK_ID);
  const f = task?.flow;
  if (!task || !f) return;
  Object.assign(f.jobs.code, { startedAt: iso(46 * MIN), endedAt: iso(10 * MIN) });
  Object.assign(f.jobs.screens, { startedAt: iso(10 * MIN), endedAt: iso(MIN) });
  f.jobs.you = ran("waiting", 1, undefined);
  f.jobs.checks = ran("running", 1, undefined, { ahead: true });
  f.ledger = { workMs: 45 * MIN, personMs: 0, aheadMs: 31 * MIN, state: "person", since: iso(MIN) };
  task.updatedAt = iso(MIN);
}

/** The side column's line per open task, as GET /api/projects/sessions answers it. */
export function sessionsOf(p: DemoProjects): ProjectSession[] {
  return p.tasks
    .filter((t) => t.kind !== "stage" && t.status !== "done" && t.status !== "cancelled")
    .map((t) => {
      const node = t.flow?.stages[t.flow.at]?.nodes;
      const jobs = node?.map((n) => t.flow!.jobs[n.id]?.status ?? "pending") ?? [];
      const status = jobs.find((x) => x === "failed") ?? jobs.find((x) => x === "waiting") ?? jobs.find((x) => x === "running") ?? jobs[0];
      const stage = t.flow?.stages[t.flow.at];
      const title = stage && stageLabel(stage);
      return { id: t.id, projectId: t.projectId!, title: t.title, status: t.status, brain: "claude-code", ...(title && status ? { stage: { title, status } } : {}) };
    });
}

/**
 * How the shop's work went this month, as GET /api/projects/:id/stats answers it: the month behind the tasks on the
 * page (most of its finished tasks are not in the demo's list). `agentName`: the team's names in the visitor's language.
 */
export function statsOf(p: DemoProjects, agentName: (id: string) => string): ProjectStats {
  const open = p.tasks.filter((t) => t.kind !== "stage" && !["done", "failed", "cancelled"].includes(t.status)).length;
  return {
    projectId: p.project.id,
    days: 30,
    since: iso(30 * 24 * HOUR),
    tasks: { done: 17, failed: 1, cancelled: 1, atWork: open },
    finished: 18,
    enough: true,
    medianMs: 38 * MIN,
    avgRounds: 0.35,
    noRework: 0.7059,
    cost: { totalUsd: 19.4, medianUsd: 1.1, tasks: 17 },
    time: { workMs: 11 * HOUR + 40 * MIN, personMs: 3 * HOUR + 20 * MIN, aheadMs: 50 * MIN, tasks: 18 },
    decisions: { confirmed: 6, changed: 1 },
    rows: [
      { kind: "code", agentId: "leo", agentName: agentName("leo"), brain: "claude-code", model: "opus", runs: 18, firstPass: 13, share: 0.7222, avgUsd: 0.84, avgAttemptMs: 14 * MIN },
      { kind: "review", agentId: "ada", agentName: agentName("ada"), brain: "codex", runs: 17, firstPass: 12, share: 0.7059, avgUsd: 0.27, avgAttemptMs: 4 * MIN },
      { kind: "agent", agentId: "pio", agentName: agentName("pio"), brain: "claude-code", model: "sonnet", runs: 16, firstPass: 16, share: 1, avgUsd: 0.05, avgAttemptMs: 3 * MIN },
    ],
    // For agents (project_info, project_stats): nobody reads it in the demo.
    advice: "",
  };
}
