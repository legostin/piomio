# Targeted rework: a task converges on done instead of running the pipeline again — design

Status: design, 2026-12-15. The person chose approach B, built in steps (see Approaches). Engine:
`packages/core/src/projects/workflow.ts`; contracts: `packages/shared/src/workflows.ts`, `packages/shared/src/reviews.ts`.

## Why

The person's words: tasks drag on because they keep coming back for a manual approval; it is not clear which stage a
task should return to after each check; one thing breaks and the task goes through a pile of stages and tasks again.
"If we send it back for rework, send it to a specific thread: it fixes it there and returns the result right here."
The goal: deliver project tasks to production faster without losing quality.

What the hub's own data says (a sample of real project tasks over a few days, read from a live hub):

- **Every failure is the same failure.** `rework()` sends the task to the nearest writing stage and resets that stage
  and *every stage after it* to pending. A merge conflict, a flaky CI job, a sandbox EPERM, a reviewer's note and the
  person's own send-back all cost the same: the writer, then every check, review and gate again.
- **The person is a relay.** Most stops were followed by the person's plain "rework" or "retry" (just "go on"), the rest
  mostly by "skip". Rounds went far past the limit of 3: the person's send-backs never stop at it.
- **Mechanical failures reach the coder and the person.** One task: `PR #N is not mergeable` twice;
  each time code → checks → review → the person's gate again (approved 3 times).
- **Environment failures burn rounds.** `pnpm install` failing, the sandbox denying writes under `/private/tmp`: sent
  to the coder, who cannot fix the computer.
- **Cascades.** A long content pipeline (12 stages): a visual note went back to the text stage, which re-ran
  every reviewer, the translation and the checks of the other language each time; some checks ran 8 times, one review
  stage cost hundreds of dollars and was then skipped by the person. Across the sample most of the spend (API prices)
  went to repeated attempts
  (estimate: cost split evenly over a node's attempts).

What the field does (research 2026-12-15, sources in the conversation): conflicts are resolved by an agent and only
checks re-run (Copilot coding agent, Claude PR Steward, Augment); flaky or infrastructure failures are retried, never
sent to a coder (GitLab `retry:when`, Buildkite, Mergify `max_checks_retries`, Trunk quarantine); only failed jobs
re-run (GitHub "Re-run failed jobs", Nx/Turborepo affected); a human approval survives a diff that did not change in
substance (Bitbucket "keep approvals if no change to the diff", GitLab per-owner reset, Claude Approvals `reuse` with a
same-intent judgment); re-reviews verify their own earlier findings rather than grading from scratch (the Copilot
re-review loop is the known failure); fixers are bounded (Factory `max_runs_per_pr`). Nobody else runs a multi-stage
pipeline of agents and gates per task, so the middle of the pipeline (the cascade above) has no prior art to copy.

## The idea

Every result in a flow — a script's exit, a reviewer's verdict, the person's yes — is **a fact about a commit**. When
the work changes, the engine does not restart a stretch of the pipeline; it works out which facts the change made
stale and re-establishes only those, cheapest first, then returns to the node that failed. Stage order still decides
the first pass and the way forward; it no longer decides what runs again.

Four rules follow:

1. **Know what failed before sending it anywhere** (triage): a conflict, the environment, a flake, a defect, or a
   disagreement — each has its own handler, and only a defect goes to a writer.
2. **Fix in the writer's thread, return to the asker** (fix-and-return): the fixer works in its own session and the
   flow goes back to the node that failed, re-confirming on the way only what the fix touched.
3. **The person's yes is sticky**: it holds for the commit they saw plus a small delta of the same intent, and is shown
   as such; a bigger delta asks again about the delta only.
4. **Limits measure progress, not passes**: the flow goes on by itself while each pass closes something; the same
   failure twice in a row is no progress and becomes the person's decision, with both sides of it.

## Goals

- A failure goes to the handler of its kind; the person is asked only for what only they can decide.
- After a fix, only the failed node and the facts the fix made stale run again; passed stages before the fixer and
  writers' finished work are never redone.
- The person approves a given piece of work once, unless it changed in substance after their yes.
- The person never has to say "go on": a stop always comes with a real choice (a dispute, an environment problem, a
  budget, a decision), never "rounds used up, what now?" when the work was moving.
- Same or better quality: no check is skipped on code it has not seen; the hub, not a prompt, decides what is stale.
- Visible: the task's chat and page say why a node runs again or not ("kept: nothing it looks at changed since a1b2"),
  and the stats say what rework cost.

## Non-goals

- Merging without the person's gate by risk tier: a later, separate decision (see Step 3), off by default when built.
- A merge queue across a project's tasks (overlap is still told, not enforced).
- Changing how a flow's first pass runs (stages, run ahead, decisions, criteria, budgets stay as they are).
- Tasks outside projects, dialogs, iOS UI (the phone shows what the hub's texts say; no new screens there).

## Anti-goals (a failure even if it works)

- A check is kept on code it never saw, or a yes is kept on a change the person would have wanted to see.
- A fix loop that runs unattended without progress, or spends tokens on speculation by default.
- The person cannot tell why something ran again or did not.
- A "mechanism" sold as a paradigm: the texts say plainly what it does.

## Approaches

- **A. Patch the current engine**: triage, return to the failed node, sticky approval, progress limits, on top of
  "reset everything from the target". Fastest, but the reset stays the model, and every new rule is an exception to it;
  cascades in long pipelines are only partly cured.
- **B. Facts on commits (chosen)**: results carry the commit they were made on and what they looked at; the engine
  re-establishes stale facts. Built in steps, the first step giving A's behaviour on the new model so nothing is
  rewritten later. Larger change to `workflow.ts` (2,300 lines), and the basis for parts (parallel chains) and a
  merge queue.
- **C. A steward after the gate**: a separate agent that handles CI, conflicts and PR comments in the writer's
  session. Simplest, but cures only the tail (ship), not the middle of the pipeline.

The person picked B, in steps.

## Design

### 1. Facts carry their commit

`JobRun` gains:

- `sha`: the task branch's HEAD the result was made on (for a multi-repository task, `shas: Record<repoPath, sha>`;
  for work on another computer, the head the node saw there, i.e. after the move).
- `patch`: the task's own change at that moment, as a stable id of `git diff <merge-base>...HEAD`
  (`git patch-id --stable`, per repository). Two commits with the same `patch` differ only in the base they sit on.
- `paths` (optional, on `WorkflowNode`, step 1): globs the node is about ("content/ru/**"). Absent: the whole change.
- `repeat` (optional, on `WorkflowNode`, step 1, agent nodes): `"once"` for a node whose job is a one-time act outside
  the repository (tell the team, post a note): once passed it is never run again in this task.

Results made before this design have no `sha`: they count as stale, so tasks already running behave as today.

What kind of fact a node is decides how the walk (§3) treats it:

| Node | On a new commit |
|---|---|
| `run` | runs again (cheap, honest) |
| `review`; `agent` with `workspace: "read"` | kept, or a delta check (§3) |
| `code`; `agent` with `workspace: "write"` after the fixer | a catch-up turn (§3) |
| any other `agent` (no `workspace`: e.g. "deploy to staging and check the form") | runs again in full, as today: an act on the code is never kept on code it did not see |
| `agent` with `repeat: "once"` that passed | kept |
| `gate` | §4 |

The workflow builder's prompt (`projects/draft.ts` and the planner) is taught to set `workspace: "read"` on checks that
only read, `repeat: "once"` on announcements, and `paths` where a node is about part of the change. (My call: the
builder raised that a deploy-and-check node would otherwise be "kept" on code it never deployed.)

### 2. Triage

When a node turns red, the engine classifies the failure before choosing where it goes. Deterministic signals first;
a model is not asked in step 1.

| Class | Signals (step 1) | Handler |
|---|---|---|
| **conflict** | ship: PR "not mergeable", push rejected as not fast-forward, local merge conflict; the base moved under a run node's failure is *not* assumed | The engine merges the base into the branch itself. Clean: the result is a new commit with the same `patch`, so only facts that depend on the base re-run (run nodes, CI); reviews and the person's yes stand. Conflicts: the task's writer gets a turn in its own session, "resolve the conflicts with <base> only, change nothing else", then the usual re-confirmation of what that resolution touched. No round. |
| **environment** | run output with sandbox violations; known infrastructure errors (gh/forge unavailable, network, disk, command not found, a lockfile install failing on a commit where it passed before); CI conclusions `cancelled`, `startup_failure`, `timed_out` with no test output; a brain's turn breaking | Retried once automatically, after a short wait. Red again: the task stops with an *environment* question naming the computer and the error ("the sandbox denied writing /private/tmp/… on Mac — this is the computer, not the code"), choices: try again / skip this node / send it to the coder anyway. Never a round, never the coder by default. |
| **flake** | a run node or CI check red on a `patch` it already passed on (a base-only change, or a re-run of the same work), or a check the project's stats already count as flaky | Re-run that check only (CI: rerun failed jobs, a new `Forge` method) up to twice. Passes: green, with "flaky: <check>" in its summary and in the stats. Still red: a defect. A check red for the first time on new work is a defect at once, with no re-run (my call: a real failure must not cost extra suite runs before the writer hears of it). |
| **defect** | a check red on re-run, a reviewer's `changes`/`fail`, a criterion's proof failing, the person's send-back | Fix-and-return (§3). |
| **dispute** | the same reviewer's same notes open after a fix (no progress), or the writer declined a note and the reviewer keeps it | The person's decision (§5). |

The class and why are in the node's summary and the task's chat note, so the person sees "conflict with main —
merging it myself", "the computer, not the code — trying once more", "flaky e2e — re-ran, green".

### 3. Fix-and-return

When a node X in stage s is red with a defect:

1. **Fixer.** `onFail` if set, else the nearest writing stage at or before s (as `reworkStage` today). The fixer works
   in its own thread: a code node in the task's own session (as today); a writing agent node in its own child task's
   conversation (step 2; step 1 starts a child with its previous result, as `againLines` does now). It is told X's
   notes, the round, and the job of returning to X. Notes from every red node of the stage go in one turn (as #164).
2. **Return.** When the fixer's turn ends, the engine computes `delta = sha(fixer before) .. HEAD` and walks the stages
   from the fixer's to X's, in order, re-establishing stale facts:
   - **writing stages after the fixer** (a translation after the text it translates): a catch-up turn in their own
     thread with the delta — "bring your part in line with this, or say nothing needs to change". Skipped when the
     delta touches none of its `paths`.
   - **run nodes**: run again when HEAD changed (they are the cheap, honest check). Kept when the change is base-only
     and the node is marked base-independent — step 1 keeps it simple: re-run.
   - **passed review and read-only agent nodes**: kept when `patch` is unchanged, or when the delta touches none of
     their `paths`; otherwise a *delta check*: "you passed this at a1b2; since then this changed (diff); does your pass
     still hold?" (step 1: a child with `prev` and the delta; step 2: in its own session).
   - **gates**: §4.
   - **X itself**: runs again as a re-check of its own notes against the delta (as `againLines` asks now, plus the
     delta and the fixer's answers).
   Then the flow goes on forward from s as usual. Nothing before the fixer runs again.
3. **The person's send-back** at a gate is the same: the gate is X; the work returns to the gate, and its review page
   shows the delta and the writer's answer to each of their items (the page has `prev` and `answers` already).
4. **"Rework from scratch"** stays available as an explicit choice (the person's or an agent quoting them) for when the
   direction changed, not just details: today's reset.
5. **Where today's reset stays** (my calls): an `onFail` that names a stage with no writing node keeps today's
   behaviour (that stage again from its start, `sentBack`); a decision the person answers differently is a change of
   direction and keeps today's way back from its checkpoint, without a round.

### 4. The person's yes is sticky

A gate's approval records `sha` and `patch`. When the flow comes back to an approved gate (or reaches ship after it):

- same `patch` (a rebase or a clean base merge): the yes stands, silently noted.
- the delta since the yes came from a conflict resolution, a CI fix or a fix-and-return the person did not start, and
  is small (default: at most 40 changed lines, no file outside the files the change already touched, no deleted files,
  no protected path): the yes stands, and it is said in the task's chat and the end report:
  "your OK held: since it, +12 −3 in `src/x.ts` (conflict with main)".
- otherwise: the gate asks again, and its page shows only what changed since their yes (delta items + the reason).

Per project, `meta.keepApproval`: `small` (default) | `same` (only an unchanged `patch` keeps it) | `never` (every
change asks again). Tainted work's ship card is untouched: it always asks.

Protected paths (my call): a built-in list — CI and workflow configs (`.github/**`, `.gitlab-ci.yml`, `.circleci/**`,
`bitbucket-pipelines.yml`), lockfiles and package manifests, migrations (`**/migrations/**`), `Dockerfile*`,
`.env*`, the repository's agent instructions (`AGENTS.md`, `CLAUDE.md`) — plus the project's own additions
(`meta.protectedPaths`, set in the chat). A delta that touches one always asks again.

### 5. Limits that measure progress

- A node's fix cycles are counted per node, not per task. **Progress** means, for a review or agent node, its open
  blocking notes shrink (notes are items from step 1, §6: the reviewer says on a re-check which of its earlier notes
  still stand); for a run node or CI, the set of failing commands, tests or checks changes; or a red check turns green.
  A summary that merely reads differently is not progress. (My call: notes as items move into step 1, because without
  them a stuck reviewer shows no measurable "no progress" and the relay stops would stay.)
- No progress twice in a row on the same node → a **dispute** stop: what the node says, what the writer answered or
  did, choices: accept as is (the node is skipped, said so in the report) / do what the node says (one more cycle) /
  write your own instruction. In chat as a message with buttons, on the page as the stop.
- A hard ceiling per node (`maxRounds` keeps its name and becomes "fix cycles per node", default 3; while progress is
  shown the flow may go to `3 × maxRounds` before it stops) and the task's budget stay as backstops.
- The person's own send-backs and changed answers to decisions do not count (they are the person's choice): the
  "6/3" counter goes.

### 6. Review threads (notes in step 1, the thread in step 2)

- Step 1: `workflow_verdict` takes notes as items: `{ id?, file?, line?, text, blocking: boolean }`, and on a re-check
  `still: [ids]`, the earlier notes that still stand (the hub keeps the ids: n1, n2…). Only blocking notes send work
  back; non-blocking ones ride along with a fix turn that happens anyway, else go to the end report. A plain-text
  verdict still works (one blocking note), so agents and old flows do not break.
- The writer answers each note when it ends its fix turn (a `workflow_answer` tool or a field of its end): `fixed`
  (with a commit) or `declined` (why). The engine keeps the thread on the node: notes with `open | fixed | declined |
  resolved`.
- The reviewer's next look runs **in its own session** (a new turn in its child task's conversation, not a new child):
  it sees its notes, the answers and the delta, and resolves each note or keeps it open. Declined and kept → dispute.
- The task page shows each node's thread; the chat gets one line per exchange ("Codex: 3 notes → Opus fixed 2,
  declined 1 → Codex resolved all").

### 7. A task in several repositories

A multi-repository task has one worktree, branch and PR per repository, CI waited for each, then merges in the
project's order; once one merged, a failure stops the task and a rework is refused (`workflow.partlyMerged`). The
model above applies per repository:

- **Facts per repository.** `sha` and `patch` are maps by repository path. A fact is stale only if a repository it looks
  at changed: `paths` are relative to the project folder, so `web/**` names one repository and a reviewer of `web`
  stays kept while the fix was in `api`. Without `paths` a node looks at all of the task's repositories.
- **Deltas per repository.** A repository whose `patch` did not change adds nothing to the delta; the re-confirmation
  walk, the delta checks and the sticky yes (lines summed over repositories, protected paths in any) see only what
  changed.
- **Triage per repository.** A conflict is resolved in the repository that has it (base merge there, the writer told
  which repository and to touch nothing else); a flaky check is re-run in that repository's PR only.
- **CI per repository, kept on its head.** After a fix only the repositories whose head moved wait for CI again; a
  green run on an unchanged head stands. The PRs' checks are waited for side by side, not one after another.
- **Nothing merges until everything can.** Before the first merge, ship checks that every PR of the task is mergeable
  and green at the head it will merge (a preflight); a repository that is not gets its handler (conflict, flake,
  defect) while nothing is merged yet, so a failure in one repository no longer leaves another half-delivered.
- **After a partial merge** (a merge that still fails mid-way, e.g. the base moved between preflight and merge): the
  merged repositories are done facts and read-only for the writer. A conflict or flake in the rest is handled as above
  without the person. A defect goes to the writer for the unmerged repositories only; if fixing it needs a change in a
  merged one, the task stops with that choice for the person (a follow-up task on the merged repository, or accept as
  is), instead of today's refusal.

### 8. What the person sees

- The task's chat: one note per event, in the hub's words (en + ru catalogs): the class and handler, what was kept and
  why, what ran again, a sticky yes. No new notes for things that did not happen.
- The task page: each node shows the commit its result is for and "kept" vs "checked again"; a dispute or environment
  stop is in "Waiting for you" with its choices.
- Stats (`projects/stats.ts`): fix cycles by class, re-runs avoided (kept facts), approvals kept vs asked again,
  flakes per check, and the share of repeat-attempt cost — the before/after number for this work.

### 9. Agents and templates

- Tool texts (`workflow_verdict`, the coder's brief, the reviewer's brief) explain the return path: the writer knows the
  work comes back to the node that sent it, the reviewer knows it re-checks its own notes.
- Templates keep their shapes; long pipelines (like the article pipeline) gain `paths` on nodes where the agent who
  builds the workflow can tell them (the builder's prompt says when to set them).
- The person can still say in words: "send it back to the start", "skip the visual check", "re-review everything".

## Steps

1. **Converge (step 1)**: `sha`/`patch` on results; `paths` and `repeat` on nodes and in the builder's prompt; triage
   (conflict, environment, flake, defect, dispute by repeat); the engine's own base merge; multi-repository rules (§7, with the preflight before the first merge); fix-and-return with the
   re-confirmation walk (children with `prev` + delta); verdict notes as items with `still`; sticky yes with
   `meta.keepApproval` and protected paths; per-node limits with progress; the person's send-backs free; chat notes
   and page marks; stats rows; docs (`docs/guide/{en,ru}/workflows.md`). One PR (my call: every merge to main
   releases, and the person's tasks run on what is released; a half-built engine must not reach them, and a temporary
   switch would be code to remove later). Flows started before it have no `sha` and behave as today. This step alone
   removes the relay stops, the repeated approvals after conflicts and CI fixes, and most of the cascade.
2. **Threads (step 2)**: the writer's answers to notes (fixed / declined), reviewers and writing agents resumed in their
   own sessions, disputes from declined notes, the thread view on the task page.
3. **Later, each its own decision**: merging without the gate by risk tier (off by default, protected paths always ask,
   observed first); a merge queue across a project's tasks.

## Constraints

- Node ≥ 24 type stripping, erasable syntax only; contracts change deliberately in `packages/shared`.
- Every user-facing string in both catalogs; texts for models in English.
- Flows are JSON on the task: no DB migration; missing fields mean "as before" (stale).
- Multi-repository tasks and nodes on other computers (`head`, `away`, `move`) keep working: the commit of a fact is
  the one the node saw where it ran.
- Docs change in the same PR, both languages.

## Left to the builder

- Where `patch` is computed (the project's computer, through the existing `projects.there()` path) and how it is cached.
- The exact signal lists for environment failures and how they are tested (fixtures of real messages from the DB:
  `pnpm install`, sandbox EPERM, `not mergeable`).
- How the re-confirmation walk reuses `startStage`/`runAhead` (parallel where stages allow) without starting what is
  fresh.
- Whether a child task can take a second turn in its conversation for step 2, per brain (Claude Code, Codex, Kimi).
