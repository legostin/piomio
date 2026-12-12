# Proactive agents: goals, autonomy and the "Now" pane

The person, 2026-12-12 (their words, translated): agents' areas of work, schedules and activity must not hang on cron
or triggers alone. An agent should be really proactive and work towards goals. It may propose goals itself, but they
need a yes; it may work on several goals in parallel. Goals that change no data it may take up by itself: study,
explore, research. A fully autonomous mode can be switched on, where it decides itself what to do, limited only by a
daily budget. Projects, tasks, the browser, computer use: everything is open to it. The person must see clearly what
the agent works on right now in an extra pane on the right; the dialog updates itself too. UX/UI at world level.

They then gave a `/goal` ("implement all of it in the best way and take it to a production build"), so the open
questions below are my calls, marked as such.

## What the code does today

- `AgentDef.initiative` (0 | 1 | 2, "Проактивность"): background runs of an agent below 2 may only read
  (`policy/engine.ts`, `policy.backgroundReadOnly`), and the prompt says "propose instead of acting".
- `budget.backgroundRunsPerDay` (default 30) counts background runs; `budget.tokensPerDay` exists and nothing
  enforces it.
- `spend.ts` keeps one row per turn with dollars at API prices; project tasks already stop at a dollar cap
  (`projects/budget.ts`).
- `/goal` (commands.ts) loops one task round after round until `goal_report`; started by the person, one at a time,
  nothing remains of it afterwards.
- Background work otherwise starts from triggers (cron, signals), channels (feeds on a schedule) or a person's request.
- Tools carry an effect: `read`, `local-write`, `external`. The policy engine decides per call.

## Intent

An agent that owns outcomes, not chores: it holds goals, picks what to work on next, works in sessions it schedules
itself, tells the person what matters, and stops at a budget. The person sees at any moment what it does now, what is
next, what it proposes and what it cost today, and can steer all of it from the chat or with one tap.

## Goals

- A goal is a first-class thing of an agent: what success looks like, why, where it stands, the next step, its log,
  its spend. Several per agent, worked on in parallel (a per-agent limit of goals in flight).
- The agent proposes goals; a goal that only reads (explore) it may take up by itself; one that changes things
  (act) waits for the person's yes, unless the agent is in full autonomy.
- Autonomy per agent: **off** (works only when asked; today's behaviour), **goals** (works on its goals by itself,
  takes up explore goals, proposes the rest), **full** (decides itself what to do, starts its own goals of any kind).
  Each mode except off has a daily budget in dollars that the hub enforces.
- Nothing runs on a fixed cron: each work session ends with the agent saying when it wants to look again (or what it
  waits for); the hub wakes the goal then, or earlier when something it depends on finishes.
- The "Now" pane on the right of the agent's chat: now (live), next, proposed, goals, today's budget. It updates
  live; the dialog gets the agent's own short notes when a goal moves, and cards for proposals.
- Chat first: everything in the pane can be done in the chat (tools for the agent, a card for the person's yes).

## Non-goals

- Replacing triggers, channels or project workflows: they stay. A goal session may use any of them (create a
  trigger to watch for something, start a project task, delegate to a teammate).
- The native iOS screens: the phone sees the cards in the chat (web chat view), not the pane.
- A new permission model: how freely an agent acts (approval cards, auto mode, "no limits") stays its own setting.
  Autonomy decides what it works on and how much it may spend, not what needs a yes.

## Anti-goals

- A budget that is advice: the hub must stop the work at the cap, not a prompt.
- An explore goal that changes data: the hub denies non-read tools in its sessions, not the prompt.
- A pane that lies: "now" must be what runs now, from the hub's tasks, not a cached guess.
- Burning tokens while idle: no sessions when nothing is due; reflection (looking for new goals) is rare and cheap.
- Chatter: the dialog gets a note only when the agent decides the person should know (a result, a question, a
  proposal), never a line per session.

## Approaches

1. **Goals as long-running `/goal` tasks.** Reuse the goal task kind: each goal is one task looping rounds. Cheap
   to build, but a task is a unit of execution, not of intent: it holds one brain session that grows without end,
   cannot sleep for a day without holding a slot, and a goal's history would be a task thread nobody reads.
2. **Goals as their own entity with sessions as tasks** (chosen). A `goals` table with a log; an engine on the
   leading hub that starts a short task per work session (`Task.goalId`) when a goal is due and budget and a slot
   are free. Sessions use everything tasks already have (brains, machines, approvals, spend, the task thread, the
   live step line); the goal keeps the state between them, so each session starts with a compact brief instead of
   an ever-growing context. Cost is bounded per session and per day.
3. **A planner model above the agents.** A separate "manager" loop that plans for all agents. More moving parts, a
   second voice the person never talks to, and a model call even when nothing is due.

## Design

### Data

`goals` (replicated):

| field | meaning |
|---|---|
| id, agent_id | |
| title | short, in the person's language |
| outcome | what success looks like (the agent's words, agreed) |
| why | optional: why it matters |
| kind | `explore` (reads, researches, changes nothing) or `act` |
| horizon | `finite` (ends when the outcome is reached) or `ongoing` (keeps something true) |
| status | `proposed`, `active`, `paused`, `done`, `dropped` |
| origin | `person` or `agent` |
| priority | 1 high, 2 normal, 3 low |
| progress | 0–100, the agent's estimate (finite goals) |
| state | where it stands now, one paragraph |
| next | the next step |
| next_at | when the agent wants to look again (null: as soon as a slot is free) |
| waiting | what it waits for (the person, a task) — not due while set, unless next_at passes |
| task_id | the session running now |
| spent_usd | all sessions together |
| sessions | count |
| created_at, updated_at, approved_at, done_at | |

`goal_events` (replicated): id, goal_id, at, kind (`proposed`, `approved`, `declined`, `started`, `report`,
`waiting`, `paused`, `resumed`, `done`, `dropped`, `budget`, `note`), text, task_id, usd.

`AgentDef.autonomy`: `{ mode: "off" | "goals" | "full", dailyUsd: number, parallel: 1–3 }`; default
`{ mode: "off", dailyUsd: 3, parallel: 2 }` (my call: a cheap default, nothing new runs until the person turns it on).

### Engine (`packages/core/src/goals/`)

On the leading hub only (started in `lead()`, stopped in `standby()`), like feeds.

- A tick on start, on any goal change, on the end of a goal's session, on a task the goal waits for ending, at the
  earliest `next_at`, and every minute as a safety net.
- For each agent with autonomy on, not archived: free slots = `parallel` − its goal sessions running. Today's spend
  (goal sessions + reflections, the person's local day) below `dailyUsd`. Due goals: active, no session, not
  waiting (or its `next_at` passed), `next_at` ≤ now or unset. Order: priority, then the oldest last session.
- A session is a background task (`createdBy: "goal"`, `goalId`, title "Цель: …") with the goal's brief as its
  goal text: outcome, why, state, next step, the last log entries, and how to finish (`goal_report`).
- **Reflection** (looking for goals): an agent in `goals` or `full` with a free slot and nothing due gets a
  reflection session at most every 24 h (`goals`) or 4 h (`full`), and only when it has fewer than 3 proposals
  waiting (my call: rare and bounded). It reviews its goals, its role, the person's recent words and memory, and may
  propose (or in full mode start) goals, pause or close stale ones. Explore-only in `goals` mode.
- A session that ends without `goal_report` is logged and the goal is due again in an hour (twice), then waits for
  the person with a note.
- **Budget**: before each turn of a goal session or reflection the runner asks the engine; at the cap the turn is
  held, the session ends at its next safe point and the goal waits until local midnight. One attention item per
  agent per day: "reached today's budget" with "+$N today" and "OK". A turn that runs may overshoot (a brain reports
  its cost at the end of a turn); the docs say so.

### Policy

- A session of an explore goal, and a reflection in `goals` mode: background, read-only whatever the agent's
  initiative (non-read tools denied, `policy.goalExploreReadOnly`), except the goal tools, memory and notes
  (`BACKGROUND_ALWAYS_ALLOWED`).
- A session of an act goal the person approved, or one the agent started in full autonomy: the agent's normal
  rules, as a task the person asked for (initiative does not make it read-only; external actions still ask unless a
  rule, auto mode or "no limits" says otherwise).

### Tools

- `goal_list` (read): the agent's goals with state.
- `goal_propose` (local-write): title, outcome, why, kind, horizon, priority. Starts active when the agent may take it
  up (explore in goals/full, anything in full), else proposed; in the dialog the person sees a card with **Start** /
  **Not now** either way.
- `goal_update` (local-write): change title/outcome/priority, pause, resume, close as done, drop (with a reason in the
  log).
- `goal_report` (local-write, goal sessions only): state, progress, next, `next_in` ("30m", "6h", "2d") or
  `next_at`, `waiting`, `done`, and `tell`: a short note for the person, posted in the agent's dialog.
- `goal_autonomy` (person's card): mode, daily budget, parallel. Turning autonomy up is the person's yes.

### Interface

- **The "Now" pane** (right of the agent's chat; beside it on wide windows, over it on narrow ones). Opened from the
  chat header's button, which pulses while a goal session runs. Top to bottom:
  - Autonomy: a three-way switch (Off · Goals · Full) and today's budget as a thin meter, "$0.84 of $3 today",
    with a stepper.
  - **Now**: each running session: the goal, its live step ("reading github.com/…"), time and cost so far, open the
    session, stop.
  - **Next**: due and scheduled goals with when ("in 2 h", "waits for you", "after the budget, 00:00").
  - **Proposed**: cards with Start / Not now.
  - **Goals**: active and paused goals, each a card: title, a progress line for finite goals, state, next step;
    opened, the outcome, the why, the log as a timeline, sessions and spend, and Pause / Done / Drop / Discuss.
  - Done and dropped, folded.
  - Empty: a sentence on what goals are and two buttons that ask in the chat ("Suggest goals for yourself", "Turn on
    autonomy").
- **In the chat**: a goal card (live: status, progress, Start / Not now while proposed); the agent's notes from
  sessions (`tell`) as its own messages with the goal's chip.
- **Waiting for you**: proposed goals and the daily budget reached.
- **Team list**: an agent working on a goal shows a quiet pulse.

## Constraints

- Interface law, i18n (en + ru catalogs, parity test), docs in both languages in the same change, replicated
  tables listed in `cluster.ts`, a migration that keeps the schema-rewind tests green.

## Left to the builder

Names of files and components, the exact prompt text, the pane's animations.
