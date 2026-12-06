// What a workflow's parts are called and look like: each node kind's icon, name and one-line explanation, a node's
// and a stage's label, a status in words.

import { Bot, CircleCheckBig, CodeXml, GitMerge, GitPullRequestArrow, Hand, ScanEye, SquareTerminal, type LucideIcon } from "lucide-react";
import type { JobStatus, WorkflowNode, WorkflowNodeKind, WorkflowStage } from "@piomio/shared/workflows";
import { t } from "../../../i18n";

export const KIND_ICON: Record<WorkflowNodeKind, LucideIcon> = {
  code: CodeXml,
  review: ScanEye,
  agent: Bot,
  run: SquareTerminal,
  gate: Hand,
  pr: GitPullRequestArrow,
  ci: CircleCheckBig,
  merge: GitMerge,
};

/** The order the add menu offers them in: the thinking kinds, then checks, then shipping. */
export const KIND_ORDER: WorkflowNodeKind[] = ["code", "review", "agent", "run", "gate", "pr", "ci", "merge"];

export const kindName = (k: WorkflowNodeKind): string => t(`workflow.kind.${k}`);
export const kindHint = (k: WorkflowNodeKind): string => t(`workflow.kindHint.${k}`);
export const statusName = (s: JobStatus): string => t(`workflow.status.${s}`);

/** A node by the person's name for it, else its kind's. */
export const nodeLabel = (n: WorkflowNode): string => n.title?.trim() || kindName(n.kind);

/** A stage by its name, else its one node's, else its nodes' joined. */
export function stageLabel(s: WorkflowStage): string {
  if (s.title?.trim()) return s.title.trim();
  if (s.nodes.length === 1) return nodeLabel(s.nodes[0]);
  const kinds = [...new Set(s.nodes.map((n) => n.kind))];
  return kinds.length === 1 ? `${kindName(kinds[0])} ×${s.nodes.length}` : s.nodes.map(nodeLabel).join(" + ");
}

/** A brain id as the marks know it ("claude-code" from "claude-code@macbook"). */
export const brainId = (ref: string | undefined): string | undefined => ref?.split("@")[0] || undefined;
