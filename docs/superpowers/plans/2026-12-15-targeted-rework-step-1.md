# Targeted rework, step 1 ("Converge") Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A project task that fails converges on done: the failure goes to the handler of its kind, a fix returns to the node
that failed, and only the facts the fix made stale run again. The task does not run the pipeline from the fixer onward.

**Architecture:** Every job result records the commit it was made on (`JobRun.facts`: sha and patch-id per repository).
The flow keeps the current facts (`WorkflowRun.facts`). These are refreshed whenever a writer ends, the base is merged,
or ship commits. `rework()` no longer resets every stage after its target. It resets only the failed nodes and the
fixer's writer. When the flow walks forward again, `startStage` weighs each passed job against the current facts
(keep, run again, delta check, catch-up, sticky yes) instead of skipping it. A failure is classified by pure rules in
`packages/shared/src/triage.ts` before it goes anywhere.

**Tech Stack:** TypeScript on Node ≥ 24 (type stripping), vitest, git CLI, `gh` (fake in tests), React web UI.

**Spec:** `docs/superpowers/specs/2026-12-15-targeted-rework-design.md` (read it with this plan; § numbers below are its sections).

## Global Constraints

- Node ≥ 24 runs TS directly: `.ts` import extensions, erasable syntax only (no enums, parameter properties, namespaces), `import type` for types.
- `packages/shared` must stay browser-safe: no `node:` imports in files the web imports (`workflows.ts`, `reviews.ts`, `facts.ts`, `triage.ts`). Git code goes in `repo-flow.ts`.
- Every user-facing string goes through a catalog: core `packages/core/src/locales/{en,ru}.ts`, web `packages/web/src/i18n/{en,ru}.ts`; parity tests must pass. Model-facing text (briefs, tool descriptions, tool results) is English and not translated.
- Flows are JSON on the task: no DB migration. A missing field means "as before". A job without `facts` counts as stale.
- Defaults from the spec: `SMALL_DELTA_LINES = 40`; `meta.keepApproval` default `"small"`; flake re-runs at most 2; environment auto-retry once after `ENV_RETRY_MS = 30_000`; per-node ceiling `3 × maxRounds` while progressing; dispute after 2 cycles in a row with no progress.
- Protected paths (built in): `.github/**`, `.gitlab-ci.yml`, `.circleci/**`, `bitbucket-pipelines.yml`, `package.json`, `package-lock.json`, `pnpm-lock.yaml`, `yarn.lock`, `bun.lockb`, `Cargo.toml`, `Cargo.lock`, `go.mod`, `go.sum`, `pyproject.toml`, `poetry.lock`, `uv.lock`, `requirements*.txt`, `Gemfile`, `Gemfile.lock`, `**/migrations/**`, `Dockerfile*`, `.env*`, `AGENTS.md`, `CLAUDE.md`. Every pattern also matches at any depth, the same as `**/<pattern>`.
- A tainted task's ship card always asks (untouched).
- Docs change in the same PR: `docs/guide/en/workflows.md` and `docs/guide/ru/workflows.md` (and `settings.md` only if an env var is added; none is planned).
- Commits on branch `claude/targeted-rework`; no push, no PR without the person's word.
- Run `npm ci` in the worktree before the first test (worktrees have no `node_modules`).

## Review Focus

1. **Flows already running when the hub updates** have jobs without `facts`. They must behave exactly as before: every passed job after the fixer runs again. Pinned in Task 5 ("a flow from before has no facts…").
2. **A coder that leaves changes uncommitted.** The facts must cover what reviewers read, so the writer's leftovers are committed at its end before facts are taken. Pinned in Task 5 ("leftovers are committed…").
3. **The newest work is on another computer, or that computer's node is too old for `repo.facts`.** Facts are taken where `flow.head` is. An old node (MethodNotFound) gives no facts, so everything counts stale and the flow works as before. Pinned in Task 4 (old-node fallback) and Task 5 (box test).
4. **A hub restart while the flow weighs, waits to retry the environment, or merges the base.** `resume()` must pick each one up. Pinned in Tasks 5, 7 and 8 (restart tests).
5. **The person acts (skip, retry, approve, send back) while a weigh, retry timer or rerun is in flight.** A late result must be dropped by the existing attempt guard (`done()` checks `attempts`). The weigh is dropped by `f.at` plus a `weighing` token. Pinned in Task 7 ("skip during the environment wait…").

---

### Task 1: Contracts and cleaning

**Files:**
- Modify: `packages/shared/src/workflows.ts`, `packages/shared/src/reviews.ts`, `packages/shared/src/forges/types.ts`, `packages/core/src/projects/index.ts` (`cleanWorkflow`, `cleanMeta`), `packages/core/src/projects/draft.ts` (`WORKFLOW_GUIDE`)
- Test: `packages/core/test/projects.test.ts` (add cases near the existing cleanWorkflow/cleanMeta tests; grep `cleanWorkflow(`)

**Interfaces:**
- Produces (in `packages/shared/src/workflows.ts`, exported from `@piomio/shared`):
  ```ts
  export interface RepoFact { sha: string; patch: string }               // patch: `git patch-id --stable` of merge-base...HEAD, "" for no change
  export type CommitFacts = Record<string, RepoFact>;                     // by repository path ("." for a single repository)
  export type FailureClass = "conflict" | "environment" | "flake" | "defect" | "dispute";
  export type KeepApproval = "small" | "same" | "never";
  export type KeptWhy = "same" | "paths" | "once" | "yesSame" | "yesSmall";
  export interface VerdictNote { id: string; text: string; blocking: boolean; file?: string; line?: number; state: "open" | "resolved" }
  export interface FlowTally { conflict: number; environment: number; flake: number; defect: number; dispute: number; kept: number; yesKept: number; yesAsked: number; flaky?: string[] }
  // WorkflowNode += paths?: string[]; repeat?: "once"
  // JobRun += facts?: CommitFacts; kept?: { why: KeptWhy; at: ISODate }; mode?: "delta" | "catchUp";
  //           notes?: VerdictNote[]; fixes?: number; stuck?: number; sig?: string; class?: FailureClass;
  //           tries?: { environment?: number; flake?: number }; approved?: { facts: CommitFacts; at: ISODate };
  //           ciGreen?: Record<string, RepoFact>; flaky?: string[]
  // WorkflowRun += facts?: CommitFacts; weighing?: string /* token */; tally?: FlowTally;
  //                stopKind?: "environment" | "dispute" | "merged"
  // ProjectMeta += keepApproval?: KeepApproval; protectedPaths?: string[]
  // ProjectStats += rework?: { byClass: Record<FailureClass, number>; kept: number; yesKept: number; yesAsked: number; flaky: Array<{ name: string; n: number }>; repeatShare?: number }
  ```
- `packages/shared/src/reviews.ts`: diff evidence gains `since?: string` (a commit, or per-repo `"<sha>,<sha>"` as `head()` gives). The review renderer and `checkRefs` keep it as is.
- `packages/shared/src/forges/types.ts`: `PullRequest += mergeable?: "MERGEABLE" | "CONFLICTING" | "UNKNOWN"`; `Forge += ciRerun?(o: { worktree: string; runs: string[] }): Promise<void>` (optional: forges without it never re-run CI).
- `cleanWorkflow` keeps `paths` (≤ 20 strings, each ≤ 200 chars, trimmed, no leading `/`, no `..` segment) and `repeat: "once"` (agent nodes only, otherwise dropped). `cleanMeta` keeps `keepApproval` (one of the three) and `protectedPaths` (≤ 30 strings ≤ 200 chars).
- `WORKFLOW_GUIDE` gains one sentence each. Put `workspace: "read"` on checks that only read. Put `repeat: "once"` on announcements and other acts outside the repository. Put `paths` (globs relative to the project folder) on nodes that look at part of the change. An agent node that acts on the code ("deploy to staging and check") keeps none of these, so it always runs again on new code.

- [ ] **Step 1: Write failing tests** in `projects.test.ts`:
  - `cleanWorkflow keeps paths and repeat`: input node `{id:"tr",kind:"agent",paths:[" content/ru/** ","../x","/abs"],repeat:"once"}` → `paths` is `["content/ru/**"]`, `repeat` is `"once"`; a review node with `repeat:"once"` → no `repeat`.
  - `cleanMeta keeps keepApproval and protectedPaths`: `{keepApproval:"same",protectedPaths:["infra/**"]}` round-trips; `{keepApproval:"sometimes"}` → no field.
- [ ] **Step 2: Run** `npx vitest run packages/core/test/projects.test.ts -t "keeps"` and expect FAIL.
- [ ] **Step 3: Add the types and the cleaning** listed above. Do not change `startRun` or `validateWorkflow`.
- [ ] **Step 4: Run** the same command and expect PASS. Then run `npm run typecheck` and expect no errors.
- [ ] **Step 5: Commit** `feat(workflows): facts, notes and approval fields on flows (contracts)`.

---

### Task 2: Facts rules (pure)

**Files:**
- Create: `packages/shared/src/facts.ts` (export from `packages/shared/src/index.ts`)
- Test: `packages/shared/src/facts.test.ts`

**Interfaces:**
- Consumes: Task 1 types.
- Produces:
  ```ts
  export interface DeltaFile { path: string /* project-relative */; added: number; deleted: number; status: "A" | "M" | "D" | "R"; inChange: boolean /* the task's change touched it at `from` */ }
  export interface TaskDelta { files: DeltaFile[] }        // only files whose part of the task's own change differs
  export const SMALL_DELTA_LINES = 40;
  export const PROTECTED_PATHS: string[];                  // the list in Global Constraints
  export function globMatch(glob: string, path: string): boolean;   // `**`, `*`, `?`; a pattern without "/" matches the basename at any depth
  export function touches(paths: string[] | undefined, files: string[]): boolean; // no paths: any file counts
  export function samePatch(a: CommitFacts | undefined, b: CommitFacts | undefined): boolean; // same keys, same patch each; undefined → false
  export function sameSha(a: CommitFacts | undefined, b: CommitFacts | undefined): boolean;
  export function patchKey(f: CommitFacts | undefined): string;   // stable "repo:patch|…" sorted by repo, "" for undefined
  export type Freshness = { do: "keep"; why: KeptWhy } | { do: "again" } | { do: "delta" } | { do: "catchUp" };
  export function freshness(n: WorkflowNode, j: JobRun, now: CommitFacts | undefined, delta?: TaskDelta): Freshness;
  export function approvalHolds(mode: KeepApproval, yes: CommitFacts, now: CommitFacts | undefined, delta: TaskDelta | undefined, extraProtected: string[]): { holds: boolean; why: "same" | "small" | "big" | "protected" | "never" | "unknown"; lines: number };
  export function progressed(before: { status: JobStatus; open?: string[]; sig?: string }, after: { status: JobStatus; open?: string[]; sig?: string }): boolean;
  ```
- `freshness` rules (spec §1 table, §3.2). Checked in this order:
  1. no `j.facts` or no `now` → `again`;
  2. `n.kind === "agent" && n.repeat === "once"` → keep `once`;
  3. `ship` → `again`;
  4. `run`, and an `agent` with no `workspace` → `sameSha` ? keep `same` : `again`;
  5. `review`, `agent` read → `samePatch` ? keep `same` : (`n.paths` and `delta` given and `!touches(n.paths, delta.files.map(f => f.path))`) ? keep `paths` : `delta`;
  6. `code`, `agent` write → same as 5, but with `catchUp` instead of `delta`;
  7. `gate` → `again` (gates go through `approvalHolds`, never `freshness`).
- `approvalHolds`:
  - `never` → never holds.
  - `samePatch` → holds (`same`).
  - `same` → otherwise asks (`big`).
  - `small` without a delta → asks (`unknown`).
  - Any delta file that matches a protected pattern → asks (`protected`).
  - Lines = Σ(added + deleted). It holds (`small`) when lines ≤ 40, every file has `inChange`, and no file has status `D`. Otherwise it asks (`big`).
- `progressed`:
  - `after.status === "passed"` → true.
  - With `open` lists on both sides: true when `after.open` is a strict subset of `before.open` by count (fewer open, none new).
  - With `sig` on both sides: true when the signatures differ.
  - Otherwise false.

- [ ] **Step 1: Write failing tests** `facts.test.ts`:
  - `globMatch("content/ru/**","content/ru/a/b.md")` → true. `globMatch("*.md","docs/x.md")` → true (basename rule). `globMatch("web/**","api/x.ts")` → false. `globMatch(".github/**",".github/workflows/ci.yml")` → true.
  - `freshness` table: one assertion per rule above. Use `n = {id:"r",kind:"review",paths:["web/**"]}` with a delta that only touches `api/x.ts` → `{do:"keep",why:"paths"}`. The same delta without `paths` → `{do:"delta"}`. A `run` with equal patch but a different sha → `{do:"again"}`. A job without facts → `{do:"again"}`.
  - `approvalHolds("small", A, B, {files:[{path:"src/x.ts",added:10,deleted:2,status:"M",inChange:true}]}, [])` → `{holds:true, why:"small", lines:12}`. The same with path `pnpm-lock.yaml` → `protected`. With 41 lines → `big`. With `inChange:false` → `big`. `"never"` with the same patch → `holds:false`.
  - `progressed`: `{failed, open:["n1","n2"]}` → `{failed, open:["n2"]}` is true. `["n1"]` → `["n1"]` is false. `["n1"]` → `["n1","n3"]` is false. `sig:"a"` → `sig:"a"` is false. `sig:"a"` → `sig:"b"` is true.
- [ ] **Step 2: Run** `npx vitest run packages/shared/src/facts.test.ts` and expect FAIL.
- [ ] **Step 3: Implement** `facts.ts`. `globMatch` compiles to a RegExp: `**/` → `(?:.*/)?`, `**` → `.*`, `*` → `[^/]*`, `?` → `[^/]`, and every other character is escaped.
- [ ] **Step 4: Run** the test and expect PASS. Run `npm run typecheck`.
- [ ] **Step 5: Commit** `feat(workflows): rules for which facts a change keeps`.

---

### Task 3: Triage rules (pure)

**Files:**
- Create: `packages/shared/src/triage.ts` (export from `index.ts`)
- Test: `packages/shared/src/triage.test.ts`

**Interfaces:**
- Produces:
  ```ts
  export interface FailureFacts {
    kind: WorkflowNodeKind;
    summary?: string; log?: string;
    violations?: number;            // run: sandbox violations in the failing command
    checks?: Check[];               // ship CI: the checks as last read
    brainError?: boolean;           // the node's brain turn broke (codeTurnFailed / child error)
    verdict?: "pass" | "fail" | "changes";
    step?: ShipStepId;              // ship: the step that failed
    passedSamePatch: boolean;       // this node (run) or this CI (ship) passed before on the same patch
    knownFlaky: boolean;            // the failing command/check is in the project's flaky list
  }
  export const ENVIRONMENT_PATTERNS: RegExp[];
  export const CONFLICT_PATTERNS: RegExp[];
  export function classify(x: FailureFacts): Exclude<FailureClass, "dispute">;
  ```
- Rules, checked in this order:
  1. A `verdict` of `changes` or `fail` → `defect`.
  2. `brainError` → `environment`.
  3. `kind === "ship"` and `step` is `merge` or `pr`, and summary or log matches `CONFLICT_PATTERNS` (`/not mergeable/i`, `/merge conflict/i`, `/^CONFLICT \(/m`, `/cannot be merged/i`, `/has conflicts/i`) → `conflict`.
  4. `run` with `violations > 0` → `environment`.
  5. Summary or log matches `ENVIRONMENT_PATTERNS` → `environment`. The patterns:
     - `/operation not permitted|EPERM|EACCES/i`
     - `/ENOSPC|no space left on device/i`
     - `/command not found|spawn \S+ ENOENT/i`
     - `/ECONNRESET|ETIMEDOUT|EAI_AGAIN|getaddrinfo|Could not resolve host|network is unreachable/i`
     - `/gh auth login|glab auth login|rate limit exceeded/i`
  6. `ship` at step `ci` where every failing check has bucket `cancel`, or the log is empty → `environment`.
  7. `run`, or `ship` at `ci`, with `passedSamePatch || knownFlaky` → `flake`.
  8. Otherwise → `defect`.

  A failure that is new on new work is a defect at once (the spec's call).
- Fixtures: write realistic but synthetic messages in the test (no data from the person's hub: the repo is public). Cover the three real classes the spec names: a `pnpm install` failure with `EPERM … /private/tmp/…` plus a sandbox violation, `PR #9 is not mergeable`, and a test failure `FAIL src/a.test.ts`.

- [ ] **Step 1: Write failing tests**, one per rule. Also add:
  - `pnpm install` with `ERR_PNPM_FETCH_404` and no patterns → `defect`.
  - `EPERM` in a run whose code is red → `environment`.
  - `not mergeable` at step `ci` → not `conflict`.
  - A run red with `passedSamePatch:false` and `knownFlaky:false` → `defect`.
- [ ] **Step 2: Run** `npx vitest run packages/shared/src/triage.test.ts` and expect FAIL.
- [ ] **Step 3: Implement** `classify`.
- [ ] **Step 4: Run** and expect PASS.
- [ ] **Step 5: Commit** `feat(workflows): classify a failure before it goes anywhere`.

---

### Task 4: Git facts, deltas, base merge and CI re-run, here and on paired computers

**Files:**
- Modify: `packages/shared/src/repo-flow.ts`, `packages/shared/src/forges/github.ts`, `packages/node/src/repo.ts`, `packages/core/src/projects/index.ts`, `packages/testkit/src/fake-gh.ts`
- Test: `packages/shared/src/repo-facts.test.ts` (real temp repos under `tmpdir()`), `packages/core/test/projects-forges.test.ts` (ciRerun through fake gh)

**Interfaces:**
- Produces in `repo-flow.ts`:
  ```ts
  export async function repoFacts(o: { worktree: string; base: string; upstream?: boolean }): Promise<RepoFact>;
  export async function repoDelta(o: { worktree: string; base: string; from: string /* sha */; upstream?: boolean }): Promise<Array<Omit<DeltaFile, "path"> & { path: string /* repo-relative */ }>>;
  export async function repoBaseMerge(o: { worktree: string; base: string }): Promise<{ merged: true; sha: string; already?: true } | { conflicts: string[] }>;
  export async function repoMergeable(o: { repo: string; base: string; branch: string }): Promise<boolean | undefined>; // `git merge-tree --write-tree`; undefined when git cannot tell
  ```
  - `repoFacts`: `mb = merge-base(baseRef, HEAD)`. `patch = git diff mb HEAD | git patch-id --stable` (first field, `""` when empty). `baseRef` is `origin/<base>` when `upstream`, else `<base>`.
  - `repoDelta`:
    1. `mbOld = merge-base(baseRef, from)`, `mbNew = merge-base(baseRef, HEAD)`.
    2. Take the names in `diff mbOld from` ∪ `diff mbNew HEAD`.
    3. For each name, compare per-file patch-ids of the two diffs. Keep the names that differ.
    4. `added` and `deleted` come from `git diff --numstat from HEAD -- <kept>`; `status` from `git diff --name-status from HEAD -- <kept>`.
    5. `inChange` = the name is in `diff mbOld from`.
  - `repoBaseMerge`: `git fetch origin <base>` (when there is a remote), then `git merge --no-edit origin/<base>` (or `<base>`).
    - On conflict: `--no-commit` state is left for the writer to resolve, and the conflicted names come back from `git diff --name-only --diff-filter=U`.
    - Clean: `sha` is the new HEAD. `already` when it was up to date.
- In `forges/github.ts`, `ciRerun` runs `gh run rerun <id> --failed` for each id (`/^\d{1,20}$/`). `prView` adds `mergeable` from `gh pr view --json mergeable`. `github` forge gains `ciRerun`.
- In `packages/node/src/repo.ts`, add handlers `repo.facts`, `repo.delta`, `repo.baseMerge`, `repo.mergeable`, `repo.ciRerun`. Use the same argument cleaning as the neighbours (`this.worktree()`, `ref()`).
- In `Projects` (`index.ts`):
  ```ts
  async facts(task: Pick<Task, "worktree" | "repos">, p: Project): Promise<CommitFacts | undefined>;            // per repo; undefined when any repo's computer is too old (isOld) or unreachable
  async delta(task: Pick<Task, "worktree" | "repos">, p: Project, from: CommitFacts): Promise<TaskDelta | undefined>; // paths project-relative (repo path joined); repos whose patch is unchanged are skipped
  async baseMerge(task: Pick<Task, "worktree" | "branch" | "repos">, p: Project, repo?: string): Promise<{ merged: string[]; conflicts: Record<string, string[]> }>;
  async mergeable(task: Pick<Task, "worktree" | "branch" | "repos">, p: Project, repo: string): Promise<boolean | undefined>;
  async ciRerun(task: Pick<Task, "worktree">, p: Project, runs: string[]): Promise<boolean>; // false when the forge has no ciRerun
  ```
  Each one goes through `perRepo` and `there()` like `head()` and `changed()`. `upstream` is set the same way `changed()` sets it (an away view).
- Fake gh: `run rerun <id> --failed` is recorded in `calls` and advances the checks plan for the PR (the next `pr checks` call takes the next entry). `pr view --json` includes `mergeable` from a new `FakeGhState.mergeable?: Record<string /* repo or "?" */, "MERGEABLE" | "CONFLICTING">` (default `"MERGEABLE"`).

- [ ] **Step 1: Write failing tests** `repo-facts.test.ts`, on a temp repo with `main` and a branch `t` holding one commit that changes `a.txt`:
  - `repoFacts` gives a 40-char `sha` and a non-empty `patch`.
  - After `main` gets an unrelated commit and `t` merges `main` (via `repoBaseMerge`), `sha` changes but `patch` is equal.
  - `repoDelta({from: oldSha})` after that merge is `[]`.
  - After `t` edits `a.txt` again and adds `b.txt`: the delta has `a.txt` (`inChange:true`, status M) and `b.txt` (`inChange:false`, status A).
  - `repoBaseMerge` when `main` changed the same line → `{conflicts:["a.txt"]}`.
  - `repoMergeable` → false in the conflicting case and true otherwise.
- [ ] **Step 2: Write failing test** in `projects-forges.test.ts`: `ciRerun` on a GitHub project calls `gh run rerun 777 --failed`. A Bitbucket project returns `false`.
- [ ] **Step 3: Run** both test files and expect FAIL.
- [ ] **Step 4: Implement** the git functions, the forge method, the node handlers, the `Projects` methods, and the fake gh changes.
- [ ] **Step 5: Write a failing test** for the old-node fallback in `projects-forges.test.ts` (or `projects.test.ts`): a project on a fake computer whose peer answers MethodNotFound for `repo.facts` (see `isOld` and `fake-computer.ts`) → `facts()` resolves `undefined`, with no throw.
- [ ] **Step 6: Run** all three and expect PASS. Run `npm run typecheck`.
- [ ] **Step 7: Commit** `feat(projects): commit facts, task deltas, base merge and CI re-run`.

---

### Task 5: Facts on jobs, weighing on arrival, fix-and-return

**Files:**
- Modify: `packages/core/src/projects/workflow.ts`, `packages/core/test/fixtures/plugins/fakebrain/server/index.ts`, `packages/core/src/locales/{en,ru}.ts`
- Create: `packages/core/test/flow-harness.ts` (the hub setup from `project-workflow.test.ts` lines 22–110 as `startFlowHub(o): Promise<{ hub, gh, site, project, until, task, endOf, stop }>`), `packages/core/test/project-converge.test.ts`

**Interfaces:**
- Consumes: Task 2 `freshness`, `samePatch`; Task 4 `Projects.facts/delta`.
- Produces (engine, private unless stated):
  ```ts
  private async refreshFacts(task: Task, o?: { writer?: WorkflowNode }): Promise<void>; // commits the writer's leftovers where it ran (view on its machine), then flow.facts = projects.facts(view of flow.head ?? p.machine); undefined on error
  private enterStage(task: Task, o: { ownTurn?: boolean; codeText?: string }): Task;    // replaces direct startStage calls from advance(), rework(), act(retry): weighs first when needed
  private async weigh(taskId: string, token: string, o: { codeText?: string }): Promise<void>; // computes deltas for the stage's passed jobs (one delta per distinct `from`), then startStage(..., { deltas })
  private rework(task: Task, target: number, red: string[], text: string, note: string, o?: { free?: boolean; reset?: boolean }): void; // every caller (failed, advance's criteria branch, settle, act) passes `red`; settle and scratch pass reset: true
  // FlowOptions gains envRetryMs?: number (Task 7 uses it)
  ```
- The fake brain gains:
  - `WRITE <path>=<text>`: in a coder's turn (not a review turn), writes `<text> <turn n>` into `<cwd>/<path>` and commits it with git in the session cwd, then answers as usual.
  - `LEAVE <path>=<text>`: the same, without committing.
  Update its header comment.
- Behaviour:
  - **Taking facts.** `refreshFacts` runs:
    - in `prepare()` after the worktree is made, before `goOn`;
    - in `codeTurnEnded` when the code node passes, before `handBack` (with `writer: code`);
    - in `stageTaskEnded` when a writing agent node passes (`writer: node`);
    - in `move()` once the code reached its computers.
  - **Stamping.** `startStage` and `runAhead` stamp `facts: f.facts` on every job they start. A gate stamps `approved: { facts: f.facts, at }` when `act("approve")` passes it (Task 8 reads it).
  - **Weighing.** `enterStage` looks at the stage's nodes whose job is `passed`.
    - If none needs a delta, it calls `startStage` directly. A delta is needed when the patches differ and either the node has `paths`, or the node is a gate with `approved` (Task 8).
    - Otherwise it sets `f.weighing = token`, saves, and runs `void this.weigh(...)`.
    - When `weigh` comes back inside the lock, it goes on only if `f.weighing === token` and `f.at` is unchanged.
  - **What `startStage` does with a passed job.** It applies `freshness(n, j, f.facts, deltas.get(n.id))`:
    - `keep` → leaves the job passed, sets `kept: { why, at }`, and adds `tally.kept++`;
    - `again` → starts it as today;
    - `delta` / `catchUp` → starts it with `mode` set, and the child brief says so (below).

    `skipped` stays skipped. Gates go through Task 8 (until then, a passed gate is `again`).
  - **`rework` with `reset: false`** (the default from `failed()`):
    - the nodes in `red` → `pending`, keeping `prev`, `notes`, `cost`, `ciGreen` and `fixes`, with `fixes: (fixes ?? 0) + (o.free ? 0 : 1)`;
    - the writer node of `target` → `pending`;
    - every running child or ahead job in stages ≥ `target` → cancelled and `pending` (as today);
    - every other job keeps its status.

    `f.round` increments unless `free`. `lastRework`, the chat note, and clearing `stopped`/`held`/`proved` all stay as today.
  - **`rework` with `reset: true`** is today's behaviour, unchanged. It is used for:
    - an `onFail` that names a stage with no writer (the `sentBack` path);
    - a decision answered differently (`settle`);
    - the person's explicit "from scratch" (`act` gains option `scratch?: boolean`, passed by the `project_task_act` tool's new boolean `scratch` input).
  - **Child briefs** (`startChild`):
    - `mode: "delta"` adds "You passed this at commit <short sha per repo>. The work changed since: look at `git diff <sha>..HEAD`. Does your pass still hold? Pass if it does; ask for changes only for a problem the change brought."
    - `mode: "catchUp"` (agent write) adds "The work you build on changed since your result (`git diff <sha>..HEAD`): bring your part in line with it, or say nothing needs to change."
    - A code-node catch-up (a code stage after the fixer, rare) gets the same words as its `codeText`.
  - **Chat notes.** The walk writes one note per stage that kept anything: `workflow.converge.kept` ("Kept: {nodes} — nothing they look at changed since {sha}"). When something runs again: `workflow.converge.again` ("Checking again: {nodes}").

- [ ] **Step 1: Create `flow-harness.ts`** by moving the setup, the `repo()` helper and `until`/`endOf` out of `project-workflow.test.ts`. Make that file import them. Run `npx vitest run packages/core/test/project-workflow.test.ts` and expect PASS (a pure refactor).
- [ ] **Step 2: Write failing tests** in `project-converge.test.ts` (workflow `code → review(paths web/**) → review2 → gate → ship(pr, waitCi, merge)`, fake gh green):
  - `a review's changes return to the coder, then to that review: the other passed review is kept when the fix is outside its paths`.
    - Coder goal: `WRITE web/a.txt=x`. Reviewer `review2` is `VERDICTS changes,pass`; reviewer `review` passes once. The coder's second turn writes `api/b.txt`.
    - Expect `jobs.review.attempts === 1` with `kept.why === "paths"`, and `jobs.review2.attempts === 2`.
    - Expect exactly one `workflow.converge.kept` note.
  - `without paths, the passed review gets a delta check`. The same flow without `paths` → the review child of attempt 2 has a goal containing `"Does your pass still hold?"`.
  - `a flow from before has no facts: every passed job after the fixer runs again`. Start the task, then delete `facts` from every job and from the flow in the DB (`hub.store.updateTask`) before the red review fires. Expect both reviews to have attempt 2.
  - `leftovers are committed at the writer's end and covered by facts`. Coder `LEAVE web/a.txt=x` → after the code node passes, `git status --porcelain` in the worktree is empty and `flow.facts["."].patch` is non-empty.
  - `a restart while weighing picks the stage up`. Stop the engine (`hub.runner.flows.stop()`) right after `weighing` is set, then call `start()` + `resume()` → the stage starts. `resume()` handles `f.weighing` like `f.proving`.
  - `"rework from scratch" resets every stage after the fixer` (`act(id, "rework", { scratch: true })`) → every later job has an attempt beyond its previous one.
- [ ] **Step 3: Run** `npx vitest run packages/core/test/project-converge.test.ts` and expect FAIL.
- [ ] **Step 4: Implement** the fake brain directives, `refreshFacts`, stamping, `enterStage`/`weigh`, the `startStage` freshness, the two `rework` modes, the `scratch` option and tool input, the child briefs, and the locale keys (en + ru).
- [ ] **Step 5: Run** `project-converge.test.ts`, `project-workflow.test.ts`, `project-ahead.test.ts`, `project-proof.test.ts` and `project-review.test.ts`, and expect PASS. Some existing assertions encode the old reset (e.g. counts of review runs). Change only those that assert the reset itself, and say which in the commit body.
- [ ] **Step 6: Commit** `feat(workflows): facts on results; a fix returns to the node that failed and re-checks only what went stale`.

---

### Task 6: Verdict notes as items, progress

**Files:**
- Modify: `packages/core/src/projects/tools.ts` (`workflow_verdict`), `packages/core/src/projects/workflow.ts` (`verdict`, `stageTaskEnded`, `againLines`, `failed` text), the fake brain (`NOTES <json>` and `STILL <ids>` directives in a review turn), `packages/core/src/locales/{en,ru}.ts`
- Test: `packages/core/test/project-converge.test.ts`

**Interfaces:**
- Consumes: Task 2 `progressed`.
- Produces:
  ```ts
  // tool input: notes: string | Array<{ id?: string; file?: string; line?: number; text: string; blocking?: boolean /* default true */ }>; still?: string[]
  verdict(taskId: string, verdict: "pass" | "fail" | "changes", notes: string | NoteInput[], still?: string[]): Promise<{ ok: boolean; text: string }>;
  export interface NoteInput { id?: string; file?: string; line?: number; text: string; blocking?: boolean }
  ```
- Rules:
  - A plain-string note is one note: blocking for `changes`/`fail`, non-blocking for `pass`.
  - The hub assigns ids `n1, n2…` that continue over the job's attempts.
  - On a re-check (the job has `notes`), the earlier open notes not in `still` become `resolved`. New notes are appended.
  - `changes` with no open blocking note → the node passes. Its non-blocking notes ride along.
  - `JobRun.sig` for a review/agent is the sorted open blocking ids, joined. For a run it is the failing command plus the first line of its output. For CI it is the sorted failing check names.
  - `stuck` is +1 when the attempt failed and `!progressed(previous, now)`. It is 0 otherwise. Task 7 reads it.
  - `failed()` text to the writer lists the open blocking notes as `- [n2] file:line — text`. Non-blocking ones go under "Also, if cheap while you are there:".
  - `againLines` for a review lists its open notes with ids and says: "Call workflow_verdict with `still`: the ids of your notes that still stand; add new notes only for real problems."
  - The task's end result (`complete()`) appends the non-blocking notes no fix picked up, as "Notes left: …".
- [ ] **Step 1: Write failing tests**:
  - `notes as items: only blocking notes send work back`. A reviewer with `NOTES [{"text":"rename x","blocking":false}]` and verdict `changes` → the node passes, and the final `task.result` contains "rename x".
  - `a re-check resolves notes by still`. Reviewer `VERDICTS changes,changes,pass`. Turn 1 sends notes n1 and n2. Turn 2 sends `STILL n2` → `jobs.review.notes` has n1 `resolved` and n2 `open`, and `stuck === 0`.
  - `a plain string verdict still works` (the existing fake brain path) → one blocking note n1.
- [ ] **Step 2: Run** and expect FAIL.
- [ ] **Step 3: Implement**. The tool schema accepts both shapes (`oneOf` string | array); `still` is an array of strings. Update its description: the work comes back to you, and you re-check your own notes.
- [ ] **Step 4: Run** the converge tests and `project-workflow.test.ts`, and expect PASS.
- [ ] **Step 5: Commit** `feat(workflows): review notes as items; a re-check says which still stand`.

---

### Task 7: Triage in the engine, per-node limits, disputes

**Files:**
- Modify: `packages/core/src/projects/workflow.ts` (`failed`, `advance` criteria branch, `codeTurnFailed`, `stageTaskEnded` error path, `runNode`, `shipNode`/`waitCi`, `resume`, `act`), `packages/core/src/locales/{en,ru}.ts`, `packages/core/src/runner.ts` (FlowHost wiring for `flaky`)
- Test: `packages/core/test/project-converge.test.ts`

**Interfaces:**
- Consumes: Task 3 `classify`; Task 4 `Projects.baseMerge`, `ciRerun`, `facts`; Task 6 `stuck`/`sig`.
- Produces:
  ```ts
  // FlowHost += flaky?(projectId: string): string[];  // command/check names that flaked in ≥ 2 of the project's tasks in the last 30 days (from tally.flaky; Task 10 computes it)
  // FlowOptions += envRetryMs?: number             // default ENV_RETRY_MS = 30_000
  export const ENV_RETRY_MS = 30_000; export const FLAKE_RERUNS = 2;
  private triage(task: Task, f: WorkflowRun, node: WorkflowNode, job: JobRun): Exclude<FailureClass, "dispute">;
  private async conflict(taskId: string, node: WorkflowNode, attempt: number, repo?: string): Promise<void>;
  ```
- `failed(task, red)` takes each red node in turn:
  1. Set `class = triage(...)` on the job and do `tally[class]++`.
  2. **environment**:
     - When `tries.environment < 1`: `tries.environment++`, the job goes back to `running` with summary `workflow.triage.envRetry`, and the node is re-launched after `envRetryMs` (a timer through `this.sleep`, checked against `attempts`).
     - Otherwise: stop with `stopKind: "environment"` and question `workflow.triage.envStop` ({stage, computer, summary}: "the computer, not the code: retry, skip this node, or send it to the coder anyway"). No round.
  3. **flake** (run, or ship at `ci`):
     - When `tries.flake < FLAKE_RERUNS`: run again. A run node is re-launched in place. A ship node calls `projects.ciRerun` for the failing runs (`runIdsOf`), then waits for CI again in the same attempt.
     - If that passes: `passed`, summary + `workflow.triage.flaky` ({check}), the name is added to `job.flaky` and `tally.flaky`.
     - Red again after the re-runs: treat it as a defect.
  4. **conflict** (ship):
     - `conflict()` merges the base (`projects.baseMerge`, on the head machine's view, then a push when the PR exists).
     - Clean: `refreshFacts`, then go back to the first stage after the last writing stage before the ship (`rework` with `red=[ship]`, `free: true`, no writer reset; the target is that stage).
     - Conflicts: `rework` to the nearest writing stage, `free: true`, with text `"Resolve the merge conflicts with <base> in <repo>: <files>. Change nothing else. Commit with project_commit and end your turn."`. The chat note is `workflow.triage.conflict`.
  5. **defect** goes through the per-node limit. The node is the red one (`fixes`, `stuck`):
     - `stuck >= 2`, or `fixes >= maxRounds && stuck >= 1` → **dispute**: stop with `stopKind: "dispute"` and question `workflow.triage.dispute` ({node, says, answered}: what the node says, the writer's last answer line, and the choices: accept as is = skip, do what it says = rework, or write your own).
     - `fixes >= 3 * maxRounds` → stop `workflow.roundsUsed` (per node).
     - Otherwise → `rework` (no reset) with the fix text.
  6. `nowhere` (no target) and `onFail: "stop"` stop as today.
- The criteria branch in `advance()` uses the code node's `fixes < 3 * maxRounds` in place of `f.round < f.maxRounds`.
- A code turn breaking (`codeTurnFailed`) stays as today (the task is failed, and Retry runs it again). A child's brain error marks `brainError` so the node triages as environment.
- The person's send-back (`act("rework")` without `scratch`) is `free: true`. `f.round` no longer counts it. The "6/3" text goes: `workflow.reworkNote` loses `{max}`. Update en + ru.
- `act("skip")` on a dispute stop records the summary `workflow.triage.acceptedAsIs` and keeps the node's open notes for the end report.
- `resume()`: a job `running` with `tries.environment` and no live timer → re-launch it. A ship in its CI re-run → `shipNode` picks it up as today (it re-polls CI).
- [ ] **Step 1: Write failing tests**:
  - `a sandbox denial is the computer's: retried once, then a stop that names it, no round`. A run node whose command is `echo "EPERM: operation not permitted, mkdir '/private/tmp/x'" >&2; exit 1`, with `envRetryMs: 50` → `jobs.make.attempts === 2`, `flow.stopKind === "environment"`, `flow.round === 0`, and the question contains the computer's name.
  - `a run that passed on this patch and fails now is re-run and passes as flaky`. A command that fails on its 2nd invocation only (a counter file outside the worktree under `tmpdir()`), run again after a base-only change. Expect `passed`, a summary that contains the flaky words, and `tally.flake === 1`.
  - `CI red for the first time on new work goes to the coder at once (no re-run)`. Fake gh checks `[fail],[pass]` → no `run rerun` call, `round === 1`.
  - `CI red on a patch it was green on is re-run, not sent back`. After a clean base merge (same patch), checks `[fail],[pass]` → one `run rerun` call, `round` unchanged.
  - `a PR not mergeable: the hub merges the base itself; the review and the person's OK stand`.
    - Fake gh refuses the first merge with "not mergeable". The base got a non-conflicting commit.
    - Expect `jobs.review.attempts === 1` (kept `same`), the gate not asked again, a `gh pr merge` call count of 2, and `round === 0`.
  - `a conflicting base goes to the coder with "resolve the conflicts only"`. The base changes the same line → the coder's next turn text contains "Resolve the merge conflicts".
  - `the same notes twice in a row is a dispute`. Reviewer `VERDICTS changes` with `STILL n1` every time → `stopKind === "dispute"` after 2 cycles with no progress, `round === 2`.
  - `notes that shrink go on past maxRounds up to 3×`. `maxRounds: 1`, and the reviewer resolves one note per round of 3 → done without a stop.
  - `the person's send-back costs no round`. At a gate, `act("rework", { note })` → `round` unchanged.
  - `skip during the environment wait drops the late retry`. Skip the node while its retry timer waits → no second launch (`attempts` stays the same and the stage goes on).
- [ ] **Step 2: Run** and expect FAIL.
- [ ] **Step 3: Implement** in the order: environment, flake (run), defect limits + dispute, flake (CI) + conflict (ship).
- [ ] **Step 4: Run** every `packages/core/test/project-*.test.ts` and expect PASS.
- [ ] **Step 5: Commit** `feat(workflows): triage — conflicts, the computer and flaky checks no longer reach the coder; limits measure progress`.

---

### Task 8: The person's yes is sticky

**Files:**
- Modify: `packages/core/src/projects/workflow.ts` (`act("approve")`, `enterStage`/`startStage` for gates, `askReview`, `reviewRequest`, `keepFacts`), `packages/core/src/projects/evidence.ts` (`factsItems` with `since`), `packages/core/src/projects/index.ts` (`reviewDiff` honours `since`), `packages/shared/src/reviews.ts` (renderer keeps `since`), `packages/core/src/locales/{en,ru}.ts`
- Test: `packages/core/test/project-converge.test.ts`, `packages/core/test/review-evidence.test.ts`

**Interfaces:**
- Consumes: Task 2 `approvalHolds`; Task 4 `Projects.delta`; Task 5 `weigh` (gates with `approved` and a differing patch need a delta).
- Produces:
  ```ts
  export async function factsItems(hub: EvidenceHub, task: Task, o?: { since?: CommitFacts }): Promise<ReviewInput["items"]>; // diff items carry since=<sha> of that repo
  ```
- Rules:
  - `act("approve")` on a gate stores `approved: { facts: f.facts, at }`.
  - When the walk reaches a passed gate with `approved`, it calls `approvalHolds(meta.keepApproval ?? "small", approved.facts, f.facts, delta, meta.protectedPaths ?? [])`.
    - Holds: the gate stays passed with `kept.why` `yesSame` or `yesSmall`, and `tally.yesKept++`. For `yesSmall`, a chat note `workflow.yes.held` ({lines, files, why}): "your OK held: since it, +12 −3 in src/x.ts (conflict with main)". The same line goes to the end result.
    - Does not hold: the gate waits again (`again`), and `tally.yesAsked++`. Its review request adds a line for the worker: "The person approved this at <sha>; show what changed since then (diff since <sha>)". `keepFacts` passes `since`.
  - A tainted ship card is unchanged.
  - The person's own send-back from gate G makes G the failed node. G asks again by the normal path, and its page shows only what changed since its previous attempt: `since` = the facts stamped on that attempt. The existing `prev` and `answers` on the page carry the writer's answer to each item. Test: `a send-back at a gate: the next page shows the change since the last one`.
- [ ] **Step 1: Write failing tests**:
  - `a CI fix after the person's OK: the OK holds and is said`. The flow `code → gate → ship(waitCi)` with checks `[fail],[pass]`. The coder's fix writes 3 lines in the same file → the gate keeps `yesSmall`, a chat note says so, and the gate is not waiting.
  - `a fix that touches a lockfile asks again, and the page shows only the change since the OK`. The fix writes `package.json` → the gate waits. The facts page diff evidence has `since`.
  - `keepApproval "never" asks again on any change`.
  - In `review-evidence.test.ts`: `factsItems` with `since` gives diff evidence `{kind:"diff", since:"<sha>"}`. `reviewDiff` with `since` diffs `since..HEAD`.
- [ ] **Step 2: Run** and expect FAIL.
- [ ] **Step 3: Implement**.
- [ ] **Step 4: Run** the converge, review-evidence, project-review and reviews-api tests and expect PASS.
- [ ] **Step 5: Commit** `feat(workflows): the person's OK holds across a small fix of the same intent`.

---

### Task 9: Several repositories (§7)

**Files:**
- Modify: `packages/core/src/projects/workflow.ts` (`shipRepos`, `waitCi` callers, `failed`, `act("rework")`, `takesWords`), `packages/core/src/locales/{en,ru}.ts`
- Test: `packages/core/test/project-converge.test.ts` (a second describe with a two-repository project: the multi-repo setup in `project-workflow.test.ts` or `projects.test.ts`; grep `repos:` and `checksBy`)

**Interfaces:**
- Consumes: Task 4 `Projects.mergeable`, `baseMerge(…, repo)`, `ciRerun`; Task 7 triage; per-repo `CommitFacts`.
- Behaviour:
  - **CI kept on its head.** The ship job keeps `ciGreen[repo] = { sha, patch }` when a repository's CI passes. On a later attempt, a repository whose current sha equals `ciGreen[repo].sha` is not waited for again.
  - **Side by side.** The PRs' checks are waited for with `Promise.all`. The first red one decides the outcome after all have settled, and the summary names each red repository.
  - **Preflight.** Before the first merge (`merged` empty), for every target: PR repositories → `prView().mergeable !== "CONFLICTING"`; local ones → `projects.mergeable() !== false`. A failing one becomes the ship node's failure with step `merge` and `CONFLICT`-matching words, so it is triaged as a conflict for that repository (`conflict(…, repo)`) while nothing is merged.
  - **Flake per repository.** CI is red where `ciGreen[repo].patch` equals the current patch → `ciRerun` in that repository's PR only.
  - **After a partial merge.** `failed()` no longer stops on `partly`.
    - Conflict or flake in the rest → handled as above.
    - A defect → `rework` with the text plus "These repositories are merged already: do not change them: <list>".
    - When the walk's `refreshFacts` shows a merged repository's patch changed after its merge → stop with `stopKind: "merged"` and question `workflow.merged.needsFollowUp` ({repos}: "the fix needs a change in <repos>, merged already: say "a follow-up task for it", or finish as is").
    - `act("rework")` no longer throws `workflow.partlyMerged` (keep the key in the catalogs for older answers; remove it if nothing references it). `takesWords` no longer returns false for a partial merge.
- [ ] **Step 1: Write failing tests** (two repositories `web`, `api`, both with remotes, fake gh `checksBy`):
  - `a fix in api re-waits only api's CI` → after a defect fix in `api`, the `pr checks` calls for `web` do not grow.
  - `checks of both PRs are waited for side by side`. Each repo's plan is `[pending,pending,pass]` → both PRs' first `pr checks` calls come before either one's third.
  - `preflight: a conflicting PR is fixed while nothing is merged`. `FakeGhState.mergeable.api = "CONFLICTING"` the first time → no merge call happens before the base merge in `api`, and then both merge.
  - `after a partial merge a defect goes to the coder for the rest`. `refuseMerge: ["api"]` with a defect log → `round === 1`, and the coder's text names `web` as merged.
  - `a fix that changes a merged repository stops with the follow-up choice`.
- [ ] **Step 2: Run** and expect FAIL.
- [ ] **Step 3: Implement**.
- [ ] **Step 4: Run** every `project-*.test.ts` and `projects.test.ts`, and expect PASS.
- [ ] **Step 5: Commit** `feat(workflows): several repositories — CI per head, side by side, nothing merges until everything can`.

---

### Task 10: What the person sees: stats, the task page, the docs

**Files:**
- Modify: `packages/core/src/projects/stats.ts` (+ `advice` line), `packages/core/src/runner.ts` (`flaky` host fn from stats), `packages/web/src/pages/projects/workflows/FlowPanel.tsx`, `packages/web/src/i18n/{en,ru}.ts`, `packages/web/src/demo/hub/flows.ts` (demo flows show a kept node), `docs/guide/en/workflows.md`, `docs/guide/ru/workflows.md`
- Test: `packages/core/test/project-stats.test.ts`, `packages/web/src/i18n/i18n.test.ts` and `packages/core/test/i18n.test.ts` (parity, already there)

**Interfaces:**
- Consumes: `FlowTally`, `JobRun.kept`, `JobRun.class`, `JobRun.facts`.
- Produces: `ProjectStats.rework`, computed over finished tasks:
  - `byClass` sums `tally`;
  - `kept` = Σ `tally.kept`;
  - `yesKept` and `yesAsked`;
  - `flaky` = names with their count of tasks, most first;
  - `repeatShare` = Σ over jobs of `cost.usd × (attempts − 1) / attempts` ÷ Σ `cost.usd` (the spec's even-split estimate).

  `projectFlaky(d: StatsDeps, projectId: string): string[]` gives the names in ≥ 2 tasks over `PROJECT_STATS_DAYS`. The runner passes it as `FlowHost.flaky`.
- FlowPanel:
  - next to a job's summary, a quiet line: `flow.kept.<why>` ("kept: nothing it looks at changed", "kept: your OK held") with the commit `facts` short sha;
  - `flow.mode.delta` / `flow.mode.catchUp` while such an attempt runs;
  - the class of a stop (`flow.stop.environment|dispute|merged`) as the reason line.

  Nothing new appears when none of these fields is set (full minimalism).
- Docs (both languages): a section "When something fails". It covers:
  - the five classes and their handlers, in the person's words;
  - kept vs checked again;
  - the sticky OK and `keepApproval`/`protectedPaths` (set in the chat: "keep my OK only when nothing changed");
  - limits that measure progress;
  - several repositories (preflight, partial merge);
  - "rework from scratch" on request.

  Update the `paths`/`repeat` node fields in the node reference.
- [ ] **Step 1: Write failing tests** in `project-stats.test.ts`: two finished tasks with given `tally`, `flaky` and job costs → `rework.byClass.flake === 2`, `flaky[0] === {name:"e2e", n:2}`, and `repeatShare` within 1e-6 of the computed value. `projectFlaky` → `["e2e"]`.
- [ ] **Step 2: Run** and expect FAIL.
- [ ] **Step 3: Implement** stats, wire `flaky`, add the FlowPanel lines and the web strings (en + ru), the demo flow, and the docs.
- [ ] **Step 4: Run** `npx vitest run packages/core/test/project-stats.test.ts packages/core/test/i18n.test.ts packages/web/src/i18n/i18n.test.ts` and `npm run typecheck`, and expect PASS.
- [ ] **Step 5: Commit** `feat(workflows): show what was kept and why; rework stats; docs`.

---

### Task 11: Whole-branch check

- [ ] **Step 1:** Run `npm run typecheck` and expect 0 errors.
- [ ] **Step 2:** Run `npm test` and expect all green. Re-run a flaky file once on its own before calling it flaky, and say so.
- [ ] **Step 3:** Run `npm run build` and expect success (the web bundle has no `node:` import pulled in through `@piomio/shared`).
- [ ] **Step 4:** Live check on a throwaway hub (memory: "live-check-throwaway-hub-browser"), with the fake brain and a two-stage flow with a gate: a conflict with main merges itself and the gate is not asked again. Then stop the hub and delete its data dir.
- [ ] **Step 5:** Clean up: no temp dirs left outside `tmpdir()`. Commit any test or doc fix-ups. Report to the person; no push without their word.
