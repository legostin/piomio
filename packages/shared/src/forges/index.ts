// The forge a project's pull requests go through, by ProjectMeta.forge (default GitHub).

import type { ForgeKind } from "../workflows.ts";
import { github } from "./github.ts";
import type { Forge } from "./types.ts";

export type { Check, Forge, MergeMethod, PullRequest } from "./types.ts";

const FORGES: Partial<Record<ForgeKind, Forge>> = { github };

/** Forges that work now. */
export const SUPPORTED_FORGES = Object.keys(FORGES) as ForgeKind[];

/** Unsupported ones throw "forge unsupported (<kind>)", a reason the hub names in the person's words. */
export function forgeFor(kind: ForgeKind = "github"): Forge {
  const f = FORGES[kind];
  if (!f) throw new Error(`forge unsupported (${kind}): pull requests on ${kind} are not supported yet`);
  return f;
}

export function forgeUnsupportedReason(message: string): ForgeKind | undefined {
  return /forge unsupported \((github|gitlab|bitbucket)\)/.exec(message)?.[1] as ForgeKind | undefined;
}
