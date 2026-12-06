// The template gallery: the popular ways to run agent work, as workflows to start from. Names and descriptions are in
// the catalogs (`workflow.template.<id>.name|description`); brains are picked from the ones the hub has, a reviewer
// preferring a brain other than the coder's (fresh eyes).

import type { ThinkingChoice } from "./types.ts";
import type { Workflow, WorkflowStage } from "./workflows.ts";

export type WorkflowTemplateId = "quick" | "code-review" | "classic-ci" | "two-reviewers" | "test-first" | "i-decide" | "research";
export const WORKFLOW_TEMPLATE_IDS: WorkflowTemplateId[] = ["quick", "code-review", "classic-ci", "two-reviewers", "test-first", "i-decide", "research"];

export interface TemplateContext {
  /** Brain ids the hub has ("claude-code", "codex", "kimi", …), the preferred first. */
  brains: string[];
  /** Whether the project has a GitHub remote (PR/CI) — without one, merge is local. */
  remote: boolean;
  /** The project's named commands (`test`, `build`, `lint`…). */
  run: Record<string, string>;
}

const coderOf = (brains: string[]): ThinkingChoice | undefined =>
  brains.includes("claude-code") ? { brain: "claude-code", model: "opus", effort: "high" } : brains[0] ? { brain: brains[0], effort: "high" } : undefined;
const reviewerOf = (brains: string[], not?: string, skip = 0): ThinkingChoice | undefined => {
  const others = brains.filter((b) => b !== not);
  const pick = (brains.includes("codex") && not !== "codex" ? ["codex", ...others.filter((b) => b !== "codex")] : others)[skip] ?? not;
  return pick ? { brain: pick, effort: "high" } : undefined;
};
const checks = (run: Record<string, string>): string[] => ["lint", "typecheck", "test", "build"].filter((k) => run[k]);

export function workflowTemplate(id: WorkflowTemplateId, c: TemplateContext): Workflow {
  const coder = coderOf(c.brains);
  const reviewer = reviewerOf(c.brains, coder?.brain);
  const code: WorkflowStage = { id: "code", nodes: [{ id: "code", kind: "code", ...(coder ? { thinking: coder } : {}) }] };
  const review = (n = 0, thinking = reviewer): WorkflowStage["nodes"][number] => ({ id: n ? `review-${n + 1}` : "review", kind: "review", ...(thinking ? { thinking } : {}) });
  const run = checks(c.run);
  const tests: WorkflowStage[] = run.length ? [{ id: "checks", nodes: [{ id: "checks", kind: "run", commands: run }] }] : [];
  const ship: WorkflowStage[] = c.remote
    ? [
        { id: "pr", nodes: [{ id: "pr", kind: "pr" }] },
        { id: "ci", nodes: [{ id: "ci", kind: "ci" }] },
        { id: "merge", nodes: [{ id: "merge", kind: "merge", method: "squash" }] },
      ]
    : [{ id: "merge", nodes: [{ id: "merge", kind: "merge" }] }];
  const stages: Record<WorkflowTemplateId, WorkflowStage[]> = {
    quick: [code],
    "code-review": [code, { id: "review", nodes: [review()] }],
    "classic-ci": [code, ...tests, { id: "review", nodes: [review()] }, ...ship],
    "two-reviewers": [code, ...tests, { id: "review", nodes: [review(), review(1, reviewerOf(c.brains, coder?.brain, 1) ?? coder)] }, ...ship],
    "test-first": [
      {
        id: "tests",
        nodes: [
          {
            id: "tests",
            kind: "agent",
            ...(coder ? { thinking: coder } : {}),
            prompt: "Write the tests that pin down the task's goal first: they must fail now for the right reason. Commit them. Do not implement the change itself.",
          },
        ],
      },
      { ...code, nodes: [{ ...code.nodes[0], prompt: "Make the failing tests pass with the simplest correct change; do not weaken the tests." }] },
      ...tests,
      { id: "review", nodes: [review()] },
    ],
    "i-decide": [code, ...tests, { id: "you", nodes: [{ id: "you", kind: "gate" }] }, ...ship.filter((s) => s.id !== "ci")],
    research: [
      {
        id: "research",
        nodes: [
          {
            id: "research",
            kind: "agent",
            ...(coder ? { thinking: coder } : {}),
            prompt: "Investigate and report: read the code, run what helps, and end with findings and a recommendation. Change no files.",
          },
        ],
      },
    ],
  };
  return { id: id, name: id, template: id, maxRounds: 3, stages: stages[id] };
}

export const workflowTemplates = (c: TemplateContext): Workflow[] => WORKFLOW_TEMPLATE_IDS.map((id) => workflowTemplate(id, c));
