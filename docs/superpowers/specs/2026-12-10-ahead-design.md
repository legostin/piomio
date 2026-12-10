# Ahead: work that does not wait for the person — design

Status: built in 0.4 (2026-12-10) as one switchable mechanism of the workflow engine, per project
(`meta.ahead`: off | checks | all, default checks). It is not a paradigm and not the core of the release: the person's
review of the first draft was that running ahead burns tokens, must be switchable, and is closer to an agent's skill
than to something new. What stayed is the part that costs nothing when the guess is right and little when it is wrong:
one predicted path (no fork per option), scripts ahead of a gate by default, reviews ahead only when the project asks.

It is one of five properties 0.4 aims at, "autonomy you can leave unattended", each enforced by the hub and not by a
prompt: a budget per task, done with evidence, parallel work that knows which files overlap, decisions that do not
block (this document), and stats per model and stage that make the next run cheaper.

## Where the time goes

An agent writes a change in minutes. The task still takes hours, because it stops for the person: a question in the
middle, a plan to agree, a gate before delivery, a card for a risky action, and then the person noticing that anything
waits at all. Every tool of 2026 makes the agent's minutes shorter. None of them touches the hours, and those are most
of the wall clock. The second limit is the person's attention: past a handful of agents, the queue of things to look at
grows faster than one person empties it.

So the unit of the person's work is not a prompt and not a diff. It is a **decision**. The system's job is to make
decisions few, instant to give, and never something the work waits for.

## The mechanism

Borrowed from processors: predict the branch, run ahead, keep side effects in a buffer, retire them when the branch
resolves, roll back on a wrong guess.

1. **Asking does not stop the work.** An agent that needs the person's choice names the options and its own pick
   (the assumption), marks a checkpoint, and goes on with the pick. The person sees a decision with the assumption
   already running.
2. **The answer confirms or corrects.** The same answer as the assumption costs nothing: the work is already done.
   Another answer sends the work back from the checkpoint with what to change. One path, not a fork per option: no
   tokens are spent on branches that will be thrown away.
3. **Nothing irreversible runs ahead.** Push, pull request, merge, the end of the task: the boundary. The pipeline
   runs up to it and holds there with everything else finished. Decisions still open are confirmed there in one tap,
   or changed one by one.
4. **Gates do not idle either.** While a stage waits for the person at a gate, the stages after it that only read
   (tests, reviews, read-only agents) run ahead. Their results are the evidence on the gate's card; approving jumps
   through them.
5. **One queue of decisions, answered anywhere.** "Waiting for you" lists every decision, card and question of every
   agent on every computer; each is answered in place: in the list, in the banner on the desktop, from the phone.
6. **The work is measured.** Each task keeps a ledger: how long it worked, how long it waited for the person, how
   long it worked ahead while a decision was open. The claim "it no longer waits for you" is a number on the task.

Not built now, on purpose: forks per option and races of several models (they multiply token spend; the single
predicted path gets most of the wall-clock win for none of it), speculation past approval cards (they are the
boundary), follow-up work started before it is asked for.

## Goals

- A project task's coder can ask without stopping (`task_ask` with `options` and `assume`), in every workflow.
- A changed answer reworks from the checkpoint; a confirmed one is free; open decisions hold the boundary.
- Stages that only read run ahead of a waiting gate, and the gate's card shows what they found.
- Everything above is visible and answerable in "Waiting for you", on the task's page and in its chat.
- The ledger is on every project task.

## Non-goals

- Tasks outside projects and dialogs: they keep today's blocking `task_ask` (no worktree, no checkpoint to return to).
- Ahead on other computers than the code node's: the checkpoint is local commits.
- iOS: the list is served by the hub to it as to any client; the app's own screens are a later change.

## Anti-goals

- An assumption that ships without the person ever seeing it.
- A rework that silently throws away work the changed answer did not touch (the coder is told what was asked and
  where the checkpoint is; it decides what to keep).
- A gate approved on stale evidence: ahead results belong to one attempt and go with a rework.

## Engine (packages/core/src/projects/workflow.ts)

`WorkflowRun.decisions: FlowDecision[]` (`shared/workflows.ts`): id `d<n>`, question, options, assume, why, stage,
askedAt, checkpoint (commit by repository path), answer, answeredAt, outcome `confirmed | changed`.

- `decide(taskId, {question, options, assume, why})`: the code node of the current stage is running and the task is
  its own (not a stage task). Records the decision with the worktree's commits. At most 8 open ones; more are refused
  with "decide yourself or wait".
- `answer(taskId, decisionId, answer, by)`: equal to the assumption (trimmed, case-insensitive): `confirmed`. Else
  `changed`: every later open decision stays; the flow goes back to the nearest code stage at or before the current
  one without counting a round, and the coder's turn gets the question, both answers and the checkpoint. When the
  coder's turn is still running, the words join it instead (the stage is not restarted).
- `answer(taskId, "all", undefined, by)` confirms every open one; so does the flow action `approve` on a held task.
- The boundary: a ship node does not start and the flow does not finish while a decision is open. The node (or the
  flow's end) is `held`; the task is `waiting_input` with the question "N decisions wait for your word". The last
  answer releases it.
- Gate-ahead: when the only unfinished nodes of the current stage are gates, the nodes of the next stages start as
  `ahead` jobs, stage by stage, up to the first stage with a writer, a ship or a gate. By the project's setting:
  scripts only (`checks`), or reviews and read-only agents too (`all`); `off` starts nothing. Entering a stage keeps its
  ahead jobs (running ones go on, finished ones count). A rework resets them as any job.
- Ledger: `WorkflowRun.ledger {workMs, personMs, aheadMs, since, state}` kept on every save.

## What the person sees

- **Waiting for you**: kind `decision` (question, options with the assumed one marked "going with this", free text)
  and gates with their evidence lines. Answered in place.
- **The task's page**: a "Decisions" block (open and answered), ahead marks on the pipeline, the ledger line
  ("worked 42 min · waited for you 3 min · 38 min ahead").
- **The chat**: the agent asks in words; `project_task_flow` and the new answers are tools too (chat first).

## Approaches considered

1. Fork per option (a worktree and a session each), the answer picks the finished branch. Rejected for now: N times
   the tokens for one kept result; the person's standing concern is subscriptions burning.
2. Predict one path, checkpoint, correct on a different answer. **Chosen**: free when the guess is right, one rework
   turn when it is wrong, no new isolation machinery.
3. Only faster notifications. Needed (built as "Waiting for you"), but it shortens the wait instead of removing it.
