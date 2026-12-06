// What a workflow's parts are called and look like. The person thinks in four families: an Agent (who writes code,
// reviews, or does any job described in words), a Script (commands), You (the person decides) and Ship (delivery).
// Each kind's icon, name and one-line explanation, a node's and a stage's label, a status in words.

import { Bot, CodeXml, Hand, Rocket, ScanEye, SquareTerminal, type LucideIcon } from "lucide-react";
import type { ForgeKind, JobStatus, ShipStepId, WorkflowNode, WorkflowNodeKind, WorkflowStage } from "@piomio/shared/workflows";
import { t } from "../../../i18n";

export const KIND_ICON: Record<WorkflowNodeKind, LucideIcon> = {
  code: CodeXml,
  review: ScanEye,
  agent: Bot,
  run: SquareTerminal,
  gate: Hand,
  ship: Rocket,
};

export type Family = "agent" | "script" | "you" | "ship";
export const FAMILIES: Family[] = ["agent", "script", "you", "ship"];
export const FAMILY_ICON: Record<Family, LucideIcon> = { agent: Bot, script: SquareTerminal, you: Hand, ship: Rocket };
/** The kind a family adds. */
export const FAMILY_KIND: Record<Family, WorkflowNodeKind> = { agent: "agent", script: "run", you: "gate", ship: "ship" };
export const familyOf = (k: WorkflowNodeKind): Family => (k === "run" ? "script" : k === "gate" ? "you" : k === "ship" ? "ship" : "agent");

/** An agent's roles: presets of one primitive. */
export type Role = "code" | "review" | "agent";
export const ROLES: Role[] = ["agent", "code", "review"];

export const familyName = (f: Family): string => t(`workflow.family.${f}`);
export const familyHint = (f: Family): string => t(`workflow.familyHint.${f}`);
export const roleName = (r: Role): string => t(`workflow.role.${r}`);
export const kindName = (k: WorkflowNodeKind): string => t(`workflow.kind.${k}`);
export const kindHint = (k: WorkflowNodeKind): string => t(`workflow.kindHint.${k}`);
export const statusName = (s: JobStatus): string => t(`workflow.status.${s}`);
/** Where the project's code lives (GitHub, GitLab, Bitbucket): its words for a pull request and for CI. */
export const forgeOf = (p: { remote: boolean; meta?: { forge?: ForgeKind } }): ForgeKind | undefined => (p.remote ? (p.meta?.forge ?? "github") : undefined);
export const forgeName = (f: ForgeKind): string => t(`workflow.forge.name.${f}`);
/** "PR" or "MR". */
export const requestShort = (f: ForgeKind | undefined): string => t(`workflow.forge.short.${f ?? "github"}`);
/** "pull request" or "merge request". */
export const requestLong = (f: ForgeKind | undefined): string => t(`workflow.forge.request.${f ?? "github"}`);
/** "CI" or "Pipelines". */
export const ciName = (f: ForgeKind | undefined): string => t(`workflow.forge.ci.${f ?? "github"}`);
export const shipStepName = (s: ShipStepId, forge?: ForgeKind): string => (s === "pr" ? requestShort(forge) : s === "ci" ? ciName(forge) : t(`workflow.ship.step.${s}`));

/** A node by the person's name for it, else its kind's. */
export const nodeLabel = (n: WorkflowNode): string => n.title?.trim() || kindName(n.kind);

/** A stage by its name, else its one node's, else its nodes' joined. */
export function stageLabel(s: WorkflowStage): string {
  if (s.title?.trim()) return s.title.trim();
  if (s.nodes.length === 1) return nodeLabel(s.nodes[0]);
  const kinds = [...new Set(s.nodes.map((n) => n.kind))];
  return kinds.length === 1 && !s.nodes.some((n) => n.title) ? `${kindName(kinds[0])} ×${s.nodes.length}` : s.nodes.map(nodeLabel).join(" + ");
}

/** A brain id as the marks know it ("claude-code" from "claude-code@macbook"). */
export const brainId = (ref: string | undefined): string | undefined => ref?.split("@")[0] || undefined;

/** Example jobs an Agent step can be given, offered when its instruction is empty. */
export const AGENT_EXAMPLES = ["deploy", "notify", "tracker", "a11y", "changelog"] as const;
export const exampleJob = (id: (typeof AGENT_EXAMPLES)[number]): string => t(`workflow.example.${id}`);
