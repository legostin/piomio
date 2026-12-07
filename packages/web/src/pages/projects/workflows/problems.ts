// A workflow's problems (validateWorkflow, shared with the hub) in plain words, with the stage or step they are on.

import type { Workflow, WorkflowProblem } from "@piomio/shared/workflows";
import { findNode } from "@piomio/shared/workflows";
import { t } from "../../../i18n";
import { nodeLabel, stageLabel } from "./kinds";

export function problemText(p: WorkflowProblem): string {
  return t(`workflow.problem.${p.key}`, { max: 0, ...p.params });
}

/** "Review: …" — a problem with where it is, for the list under the canvas. */
export function problemWhere(p: WorkflowProblem, w: Workflow): string | undefined {
  if (p.node) {
    const found = findNode(w.stages, p.node);
    if (found) return nodeLabel(found.node);
  }
  if (p.stage) {
    const s = w.stages.find((x) => x.id === p.stage);
    if (s) return stageLabel(s);
  }
  return undefined;
}
