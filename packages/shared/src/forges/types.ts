// What a workflow's ship node needs from the place a repository's pull requests and CI live (a "forge"): GitHub now
// (github.ts, through gh); GitLab (glab) and Bitbucket (its REST API) plug in here without the engine changing.

import type { ForgeKind } from "../workflows.ts";

export type MergeMethod = "merge" | "squash" | "rebase";

export interface PullRequest {
  number: number;
  url: string;
  state: "OPEN" | "CLOSED" | "MERGED";
  /** The commit the pull request's branch is at. */
  headRefOid?: string;
  mergedAt?: string;
  /** Whether it can merge into its base now (GitHub's own word; absent when the forge does not say). */
  mergeable?: "MERGEABLE" | "CONFLICTING" | "UNKNOWN";
}

export interface Check {
  name: string;
  /** pass, fail, pending, skipping or cancel. */
  bucket: string;
  state?: string;
  link?: string;
  workflow?: string;
  /** What ciLog takes to read this check's log (a GitLab job id, a Bitbucket pipeline's number); GitHub's come from links. */
  run?: string;
}

/**
 * Every call runs in the task's worktree on the repository's computer, except for a forge with `onHub`: it talks to
 * the forge's web API from the hub's own process with a secret from the vault (Bitbucket), never on a paired computer.
 */
export interface Forge {
  kind: ForgeKind;
  onHub?: true;
  /** By number or branch; undefined when there is none. */
  prView(o: { worktree: string; pr: string | number }): Promise<PullRequest | undefined>;
  /** From the branch into the base; an open one for the branch is reused (`created: false`). */
  prCreate(o: { worktree: string; base: string; branch: string; title: string; body: string }): Promise<PullRequest & { created: boolean }>;
  /** `none`: nothing reported yet. */
  prChecks(o: { worktree: string; pr: number }): Promise<{ checks: Check[]; none?: true }>;
  /** The failing runs' logs, their end. */
  ciLog(o: { worktree: string; runs: string[] }): Promise<string>;
  merge(o: { worktree: string; pr: number; method: MergeMethod; head?: string }): Promise<{ merged: true; already?: true }>;
  /** Its description becomes `body` (the pull requests of one task name each other). */
  prEdit(o: { worktree: string; pr: number; body: string }): Promise<void>;
  /** Runs the failing jobs of these CI runs again (a flaky check); a forge without it never re-runs CI. */
  ciRerun?(o: { worktree: string; runs: string[] }): Promise<void>;
}
