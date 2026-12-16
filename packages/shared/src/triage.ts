// Triage: what a failure of a task's flow is, so it goes to the one who can fix it — the base (a conflict), the
// computer (environment), a re-run (flake), the coder (defect). Pure rules over what the node saw; the engine acts.
// docs/superpowers/specs/2026-12-15-targeted-rework-design.md §2.

import type { Check } from "./forges/types.ts";
import type { FailureClass, ShipStepId, WorkflowNodeKind } from "./workflows.ts";

export interface FailureFacts {
  kind: WorkflowNodeKind;
  summary?: string;
  /** What the failing command or check printed (its tail), not the other commands of the node. */
  log?: string;
  /** run: sandbox violations in the failing command. */
  violations?: number;
  /** ship CI: the checks as last read. */
  checks?: Check[];
  /** The node's brain turn broke. */
  brainError?: boolean;
  verdict?: "pass" | "fail" | "changes";
  /** ship: the step that failed. */
  step?: ShipStepId;
  /** This node (run) or this CI (ship) passed before on the same patch. */
  passedSamePatch: boolean;
  /** The failing command or check is in the project's flaky list. */
  knownFlaky: boolean;
}

export const CONFLICT_PATTERNS: RegExp[] = [/not mergeable/i, /merge conflict/i, /^CONFLICT \(/m, /cannot be merged/i, /has conflicts/i];

export const ENVIRONMENT_PATTERNS: RegExp[] = [
  /operation not permitted|EPERM|EACCES/i,
  /ENOSPC|no space left on device/i,
  /command not found|spawn \S+ ENOENT/i,
  /ECONNRESET|ETIMEDOUT|EAI_AGAIN|getaddrinfo|Could not resolve host|network is unreachable/i,
  /gh auth login|glab auth login|rate limit exceeded/i,
];

/**
 * What a failing command's output says failed, to tell one failure from the next: the lines that name failures (tests,
 * errors), durations and timestamps taken out; the last lines when none do. The command's own banner (`> pkg test`)
 * is the same every time, so it says nothing.
 */
export function failureSig(output: string, max = 300): string {
  const clean = (l: string) =>
    l
      .replace(/\d{4}-\d\d-\d\dT[\d:.]+Z?/g, "")
      .replace(/\d+(\.\d+)?\s?(ms|s|sec|m)\b/g, "")
      .replace(/\s+/g, " ")
      .trim();
  const lines = output.split("\n").map(clean).filter(Boolean);
  const named = lines.filter((l) => /\b(FAIL|FAILED|failed|failing|Error|error|panic|✗|×|✕|not ok)\b|^---/.test(l));
  const picked = named.length ? [...new Set(named)].sort() : lines.slice(-3);
  return picked.join("\n").slice(0, max);
}

const says = (x: FailureFacts, patterns: RegExp[]): boolean => {
  const text = `${x.summary ?? ""}\n${x.log ?? ""}`;
  return patterns.some((p) => p.test(text));
};

/** A failure's class; a dispute is the engine's call (no progress), never the words'. */
export function classify(x: FailureFacts): Exclude<FailureClass, "dispute"> {
  if (x.verdict === "changes" || x.verdict === "fail") return "defect";
  if (x.brainError) return "environment";
  if (x.kind === "ship" && (x.step === "merge" || x.step === "pr") && says(x, CONFLICT_PATTERNS)) return "conflict";
  if (x.kind === "run" && (x.violations ?? 0) > 0) return "environment";
  if (says(x, ENVIRONMENT_PATTERNS)) return "environment";
  const ci = x.kind === "ship" && x.step === "ci";
  if (ci) {
    const red = (x.checks ?? []).filter((c) => c.bucket === "fail" || c.bucket === "cancel");
    if ((red.length && red.every((c) => c.bucket === "cancel")) || !x.log?.trim()) return "environment";
  }
  if ((x.kind === "run" || ci) && (x.passedSamePatch || x.knownFlaky)) return "flake";
  return "defect";
}
