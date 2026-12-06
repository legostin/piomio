// The forge a project's pull requests go through, by ProjectMeta.forge (default GitHub). GitHub and GitLab run on the
// repository's computer with the person's own CLI sign-in there (forgeFor); Bitbucket runs only in the hub with a token
// from the vault (hubForge), so a paired computer is never asked for it.

import type { ForgeKind } from "../workflows.ts";
import { bitbucket, type BitbucketOptions } from "./bitbucket.ts";
import { github } from "./github.ts";
import { gitlab } from "./gitlab.ts";
import type { Forge } from "./types.ts";

export type { Check, Forge, MergeMethod, PullRequest } from "./types.ts";
export { bitbucketRepoOf, type BitbucketOptions } from "./bitbucket.ts";

const FORGES: Partial<Record<ForgeKind, Forge>> = { github, gitlab };

/** Forges that run in the hub's own process, with a secret the hub resolves from the vault. */
export const HUB_FORGES: ForgeKind[] = ["bitbucket"];

/** Forges that work now. */
export const SUPPORTED_FORGES = [...(Object.keys(FORGES) as ForgeKind[]), ...HUB_FORGES];

/** Unsupported ones throw "forge unsupported (<kind>)", a reason the hub names in the person's words. */
export function forgeFor(kind: ForgeKind = "github"): Forge {
  if (HUB_FORGES.includes(kind)) throw new Error(`forge ${kind} runs in the hub: its pull requests are not handled on a computer`);
  const f = FORGES[kind];
  if (!f) throw new Error(`forge unsupported (${kind}): pull requests on ${kind} are not supported yet`);
  return f;
}

/** A forge that runs in the hub, for one repository with the person's credential. */
export function hubForge(kind: ForgeKind, o: BitbucketOptions): Forge {
  if (kind === "bitbucket") return bitbucket(o);
  throw new Error(`forge ${kind} does not run in the hub`);
}

export function forgeUnsupportedReason(message: string): ForgeKind | undefined {
  return /forge unsupported \((github|gitlab|bitbucket)\)/.exec(message)?.[1] as ForgeKind | undefined;
}

/**
 * Why a forge cannot work, from an error's text (a node's error reaches the hub as text): "glab.missing",
 * "glab.auth", "bitbucket.token", "bitbucket.auth", "bitbucket.repo" — the hub's catalog has `workflow.forge.<that>`.
 * GitHub's own (`gh unavailable`) is ghUnavailableReason.
 */
export function forgeUnavailableReason(message: string): string | undefined {
  const m = /\b(glab|bitbucket) unavailable \((missing|auth|token|repo)\)/.exec(message);
  return m ? `${m[1]}.${m[2]}` : undefined;
}

const isMergeRequest = (url: string) => /\/-\/merge_requests\/\d+/.test(url);

/** How the person reads a pull request's name: GitLab's "MR !12", everyone else's "PR #41". */
export function reviewLabel(pr: { number: number; url: string }): string {
  return isMergeRequest(pr.url) ? `MR !${pr.number}` : `PR #${pr.number}`;
}

/** Where a pull request's checks are seen: GitHub's checks tab, GitLab's pipelines tab, else the request itself. */
export function checksUrl(pr: { url: string }): string {
  if (isMergeRequest(pr.url)) return `${pr.url}/pipelines`;
  if (/\/pull\/\d+\/?$/.test(pr.url)) return `${pr.url}/checks`;
  return pr.url;
}
