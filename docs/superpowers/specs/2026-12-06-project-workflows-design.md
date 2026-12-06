# Project workflows (pipelines for agent work) — design

Status: decided with the person 2026-12-06; ships as Piomio **0.3**. Supersedes the "Loops" section and phases 2–3 of
`2026-12-05-projects-ade-design.md`, and its terminal ("one session, two views").

## Intent

The person runs software work through agents the way a team runs CI: every project task goes through a **workflow** —
a pipeline of stages like GitLab's — e.g. *code (Opus, high) → review (Codex) → push + PR → CI → merge*. Each stage is
visible as a dot (grey, pulsing, green, red, amber); the person can open any stage and see what happened there, act on
a red one, and change a workflow by hand in a beautiful builder, in words right inside the builder, or in any agent's
chat. Different projects and different kinds of tasks have different workflows; a library of templates gives the
popular approaches in one tap. It must be the most capable agent orchestrator around and still obvious: orchestration,
hand-offs between brains, context passed between stages, and a superb interface for all of it.

Words of the person that decide things:
- "задачи по кодингу … опусом на высоком уровне размышлений, после этого кодекс ревьюит и либо утверждает, либо
  отправляет на доработку; как только проверили — пушим в новую ветку, PR, следим за CI/CD и как только прошёл — мерж."
- "если сборка упала — видим красной точкой на нужном этапе и можем что-то сделать, например разобраться, и тогда
  задача возвращается к доработке — это без описания в воркфлоу, если не сказано обратного."
- "Терминал убираем совсем." "UI должен быть просто великолепным." "задачи ставить из интерфейса проектов, не только
  из чатов." "в настройках проектов — какие агенты; по умолчанию ассистент и агент, создавший проект."
- Merge happens by itself once the workflow's earlier stages passed: a workflow the person set up (by hand or in their
  own words) is their standing say-so for the push, PR and merge it contains.

## Goals / non-goals

Goals: pipelines with stages and parallel nodes; seven node kinds; default "failure → back to the code stage";
round limit; person actions on any stage; templates; builder (visual + words) on the project page; chat tools for all
of it; tasks from the project page; per-project agent access; terminal gone; tasks never hang.

Non-goals (0.3): best-of-N competing implementations; the lead agent splitting goals into dependent tasks (`dependsOn`);
line comments on a diff view; iOS project UI (iOS sees project tasks through their chats).

Anti-goals: a YAML editor as the main way; a stage that silently hangs; a red stage with no explanation; merge or push
done on words that came from a web page (tainted tasks ask first).

## Model

```ts
// packages/shared/src/types.ts
export type WorkflowNodeKind = "code" | "review" | "agent" | "run" | "gate" | "ship";
// Revised with the person 2026-12-07: "мы более высокоуровнево работаем — смесь агентов и скриптов". The person thinks
// in agents (code / review / any job), scripts, themselves (gate) and delivery: PR, CI and merge are not stages of
// their own but the inside of one "ship" node (ShipOptions {pr, waitCi, merge, method}; its progress in JobRun.steps).
export interface WorkflowNode {
  id: string;                 // [a-z0-9-]{1,32}, unique in the workflow
  kind: WorkflowNodeKind;
  title?: string;             // the person's name for it ("Ревью Кодексом")
  agent?: string;             // code/review/agent: agent id (default: the task's agent)
  thinking?: ThinkingChoice;  // code/review/agent: brain, model, effort ({brain:"claude-code", model:"opus", effort:"high"})
  prompt?: string;            // code/review/agent: what this node is told on top of the task's goal
  commands?: string[];        // run: names from Project.run or literal commands
  allowFailure?: boolean;     // red but the stage still passes
  onFail?: string;            // a stage id to go back to, or "stop" (default: the nearest earlier stage with a code node)
  ship?: ShipOptions;         // ship: {pr, waitCi, merge, method} (default shipDefaults(remote))
}
export interface WorkflowStage { id: string; title?: string; nodes: WorkflowNode[] } // nodes run in parallel
export interface Workflow {
  id: string; name: string; description?: string;
  stages: WorkflowStage[];
  maxRounds: number;          // going back counts a round; past it the task stops and asks the person (default 3)
  isDefault?: boolean;        // the project's workflow for tasks that name none
  template?: string;          // the template it started from
}
// Project gains: workflows: Workflow[]; agents (existing field) now means "agents with access" (see Access).
export type JobStatus = "pending" | "running" | "passed" | "failed" | "skipped" | "waiting";
export interface JobRun {
  status: JobStatus; attempts: number; startedAt?: ISODate; endedAt?: ISODate;
  summary?: string;           // one line: "3 tests failed", "Codex: changes — 2 notes", "PR #41"
  log?: string;               // the tail the person reads (≤ 20 000 chars): command output, CI failure log, review notes
  taskId?: string;            // review/agent nodes run as child tasks: their chat is the node's view
  links?: { label: string; url: string }[];
}
export interface WorkflowRun {
  workflowId: string; name: string;
  stages: WorkflowStage[];    // snapshot taken when the task started: editing a workflow never breaks running tasks
  at: number;                 // the current stage index (== stages.length when finished)
  round: number;
  jobs: Record<string, JobRun>;   // by node id: the latest attempt
  pr?: { number: number; url: string };
  stopped?: string;           // why it stopped and waits for the person (also the task's question)
}
// Task gains: flow?: WorkflowRun. Task.kind gains "stage" (a review/agent node's child task: hidden from task lists,
// reports to the engine, not to a chat).
```

Storage: migration `alter table projects add column workflows text; alter table tasks add column flow text;` (JSON).

Node kinds (what "passes" means):

| kind | does | passes when |
|---|---|---|
| `code` | the task's own agent works in the task's worktree, in the task's own conversation (so every rework round keeps its context) with the node's thinking | its turn ends without a question/approval |
| `review` | a child task (`kind:"stage"`) of the node's agent with its thinking, in the same worktree, read-only by instruction; reads `git diff base...HEAD` | it calls `workflow_verdict({verdict:"pass"})`; `"changes"` fails with the notes; ending without a verdict fails ("no verdict") |
| `agent` | a child task doing any other job (docs, changelog, a migration review, a screenshot) in the worktree | its turn ends; it may call `workflow_verdict` to fail |
| `run` | commands in the worktree on the project's computer, sandboxed like setup | every command exits 0 |
| `gate` | waits for the person's tap ("Approve" / "Back to rework") | the person approves |
| `ship` | delivery, its steps shown inside it: commit what's left (message from the task), `git push -u origin <branch>`, open or reuse the PR (`gh pr create`), wait for its checks (`gh pr checks` every 30 s, resumes after a restart, 90 min timeout; failing checks + `gh run view --log-failed` tail are its log), merge (`gh pr merge --<method>`, or a local merge into the base without a remote — refused while the main checkout has uncommitted work); each step only if its option is on | every step it has passed; red on the step that failed (CI red → rework by default) |

Rules validated on save: ids unique; one writing node (`code`/`agent`) per stage; `ship` alone in its stage and at
most one; PR and CI need a remote, CI needs the PR; `onFail` names an earlier stage or `stop`; 1–12 stages, 1–4
nodes per stage; maxRounds 1–10.

A project with no workflows uses the built-in **Quick** (`code` only): the task ends `done` after its turn, its work on
its branch. That alone fixes the hang the person hit.

### Agent nodes do anything agents can (the person, 2026-12-07)

"мы можем крайне высокоуровневые вещи описывать — что угодно, что наши агенты могут". The agent node is the main
primitive; code/review are its two common roles. So:

- An `agent`/`review`/`code` node may name **any agent of the team** and runs with **all that agent's tools**
  (browser, integrations, Telegram, Linear, deploy scripts, other agents), not only the worktree. Its `prompt` is the
  job in the person's words ("задеплой на стейджинг и проверь в браузере, что форма работает", "напиши команде в
  Telegram, что вышло, со ссылкой на PR").
- **Any** agent node may end its stage red or green with `workflow_verdict({verdict:"pass"|"fail"|"changes", notes})`
  (`changes` = back to rework with the notes; `fail` = red, onFail rules apply); ending without a verdict passes for
  `agent` nodes and fails for `review` nodes.
- **Context flows forward**: every agent node's prompt carries a "So far" block — each earlier node's one-line summary
  and short result (the coder's answer, review notes, script results, PR url, CI state, merge commit), ≤ 6000 chars
  in all, newest first in detail. A node's result (its final answer, trimmed) is stored in `JobRun.summary`/`log`.
- The builder leads an agent node with its instruction; roles (Writes code / Reviews / Any job) are presets, with
  example jobs shown when adding one.

## Engine (`packages/core/src/projects/workflow.ts`)

- Start: after the worktree is ready, the task gets `flow` from the chosen workflow (task's `workflow` name → the
  project's default → Quick) and runs stage 0.
- A stage runs all its nodes at once; it passes when every node passed or failed with `allowFailure`. The code node's
  turn is the task's own run (`afterTaskTurn` hands it to the engine instead of finishing the task).
- **Failure → rework by default.** A failed node sends the task back to `onFail` (default: the nearest earlier stage with
  a code node): round + 1, that stage and the ones after it reset to pending, and a message goes into the task's own
  conversation: "<Stage/node> failed: <summary>\n<log tail ≤ 4000>\nFix it, commit, and end your turn." The code
  node resumes the same session. No code stage before it, `onFail:"stop"`, or rounds used up → the task stops:
  `waiting_input` with the question "Stage “CI” failed: …" (it lands in "needs you" everywhere).
- **Person actions** on a task with a flow (API `POST /api/tasks/:id/flow` and the tool `project_task_flow`):
  `rework` (optional note: back to the code stage with the note and the failure), `retry` (run the stopped/failed stage
  again), `skip` (mark the node skipped, go on), `approve` (a gate), `finish` (done now; branch and worktree kept), plus
  the existing cancel. The person writing in the chat of a task stopped on a failed stage = `rework` with their words.
- End: the last stage passed → `done`, result = the code node's last answer + "Merged PR #41" etc., reported to the
  starter as today; after a merge the worktree is removed and the branch deleted.
- Restart: tasks whose current stage was running resume it (`run` re-runs, `pr` re-pushes, `ci` re-polls, `merge`
  re-checks the PR state; child tasks continue as tasks do).
- Tainted tasks (`task.tainted`): a `ship` node asks on a card before it pushes or merges.
- Notifications: a stop is a question (existing push/inbox path); done reports as today.

Git/GitHub runs on the project's computer: shared functions in `packages/shared/src/repo.ts` for the hub's own
computer, and node RPCs `repo.run`, `repo.push`, `repo.prCreate`, `repo.prView`, `repo.prChecks`, `repo.ciLog`,
`repo.merge` (with `repo.commit`, `repo.status`, `repo.diff`) for a paired one. Fixed argv, never a shell string from
an agent (commands of `run` nodes are the person's, run in the sandbox). `gh` uses the person's own sign-in there; a
missing `gh` or sign-in fails the node with that reason and what to do.

## Templates (`packages/core/src/projects/workflow-templates.ts`, names/descriptions in the catalogs)

- **Quick** — code.
- **Code + review** — code → review.
- **Classic CI** — code → run (project's `test`/`build`, if any) → review → PR → CI → merge.
- **Two reviewers** — code → [review by another brain ∥ review by a second brain] → PR → CI → merge.
- **Test first** — agent writes failing tests → code → run tests → review.
- **I decide** — code → gate (the person) → PR → merge.
- **Research** — agent investigates and reports (no code, no PR).
Templates pick brains the hub has (e.g. reviewer = a brain other than the coder's when one exists).

## Access and tasks

- `Project.agents` = the agents that may see and use the project (its tasks, statuses, workflows, start tasks). New
  projects default to the hub's default agent (the assistant) and the agent that created it (the person: just the
  assistant). Settings show it as toggles. An agent not on the list gets "no such project" from project tools.
- Agent tools: `project_list` (with workflows), `project_tasks` (tasks with stage + status, one line each),
  `project_task_create`/`task_delegate` gain `workflow`, `project_workflow_save` (whole workflow; a card shows the
  pipeline unless the person asked for it in their own words), `project_workflow_delete`, `project_task_flow`,
  `workflow_verdict` (review/agent child tasks only).
- The project page has a composer: "What should be done?" + workflow + agent → `POST /api/projects/:id/tasks`, no chat
  needed (the interface law still holds: the same can be said in any chat).

## Triggers, schedules and agents (the person, 2026-12-07)

- A trigger (`packages/core/src/signals/`: schedule, once, watch, heartbeat, event/webhook, plugin signals, Composio
  events) gains `project?: { id: string; workflow?: string }` (TriggerInput: `project`, `workflow`; null clears). Its
  wake then starts a **project task** (own branch + worktree, that workflow, the trigger's agent) instead of an
  ordinary task; the goal is the trigger's prompt plus what came in (the signal's subject and data), as wakes carry
  today. Examples: nightly "update dependencies" with "Classic CI"; a GitHub issue labelled bug → "Bugfix"; a failing
  production webhook → "Hotfix". The trigger's agent needs access to the project.
- `trigger_create`/`trigger_update` tool descriptions teach `project`/`workflow`; the core Triggers page's form gets a
  project + workflow picker; the project page shows a **Runs** section listing the triggers that target it (name,
  when in hub words, enabled) with "Add" opening the project's agent chat with a typed request.
- Agents: any agent with access starts project tasks with a workflow, edits workflows and sets up such triggers in
  chat; workflow nodes are agents of the team.

## Forges, cost per node, where a node runs (the person, 2026-12-07)

- **Forges**: GitHub (`gh`), GitLab incl. self-hosted (`glab`), Bitbucket (REST v2 from the hub with a vault token:
  `meta.forgeToken: "vault://…"`). `ProjectMeta.forge` is detected from the remote host and can be set. The engine talks
  to a `Forge` interface (`prCreate/prView/prChecks/ciLog/merge`); words follow the forge (MR, Pipelines).
- **Cost**: `JobRun.cost {usd?, tokens?}` — the node's spend (its conversation's spend rows between its start and end;
  the code node sums its rounds); the strip shows it per node and the task's total.
- **Where a node runs**: `WorkflowNode.machine` (default the project's computer). A node on another computer gets the
  code through git: the branch is pushed before it, the hub keeps its own clone of the project on that computer
  (fetch, worktree on the branch), and pushes back after it; the next node pulls. Needs a remote
  (`machineNeedsRemote`). The groundwork for cloud runners later.

## Project info ("мета информация … в панели справа по кнопке инфо")

- `Project.description` (what it is, a few lines), `Project.instructions` shown as **Working principles**, and
  `Project.meta`: `{ version?, repoUrl?, stack?: string[], links?: {label,url}[], notes?: Record<string,string> }`.
  Migration: `alter table projects add column description text; alter table projects add column meta text;`.
- Detected on create and refreshed when the panel opens (`GET /api/projects/:id/info`, RPC `repo.info` on a paired
  computer): `version` from package.json / Cargo.toml / pyproject.toml / the latest `v*` tag, `repoUrl` from
  `git remote get-url origin` normalised to https, `stack` from the manifests found, plus the base branch, last commit
  and open PRs of project tasks. Detected values never overwrite ones the person set.
- An **Info** button in the project's top bar opens a right-hand panel: description, principles, version, repository
  (link), stack, links, computer + path, base branch, workflows count, task stats; every field editable in place; the
  same through `project_update` (description, instructions, meta) and readable through `project_info` in chat.
- Agents working on the project get its description and principles in their task prompt (as instructions are today).

## Interface (web + desktop; Graphite look; "просто великолепным")

- **Project page**: composer on top; tasks grouped (needs you / working / done) each with its mini pipeline (dots);
  **Workflows** section: each workflow as a pipeline strip (stage columns, node chips with kind icon + brain mark),
  default badge, "New workflow" → template gallery (cards with a strip preview) → builder.
- **Builder** (a full-height sheet): horizontal stage columns with node cards, "+" between stages and inside a stage
  (parallel), click a node → inspector (kind, title, agent, brain/model/effort pickers, prompt, commands as chips from
  `run`, allow failure, on fail, merge method), reorder by drag or arrows, live validation with plain messages; a
  **"Describe a change"** line on top: words → the hub's quick model returns a new workflow → shown as a diff
  (added/removed nodes highlighted) → Apply / Discard. Save, Delete, Make default.
- **Task page**: header + the pipeline strip with live dots and timings; clicking a node opens its panel: code → the
  task's chat; review/agent → the child task's chat + verdict; run/ci → log (monospace, failing lines first) + check
  links; pr → PR link; merge → result. A red node shows the reason and buttons: Back to rework (+note), Retry, Skip;
  the header has Finish and Cancel. Chat stays the main way to talk to the task.
- **Side column**: sessions show the current stage's dot (red = needs you).
- All strings in en/ru catalogs; docs pages `projects.md` (+ a new `workflows.md`) in both languages.

## Approaches considered

- Workflow as an agent's prompt ("you review, then push…") — no guarantees, hangs again. Rejected.
- Code-mode scripts as pipelines — powerful but not visual or simple. Rejected for the core; a later `script` node may
  reuse them.
- **Declarative pipeline run by a hub engine (chosen)**: deterministic stage ends, visible state, editable by hand and
  in words.

## Left to the builder

Exact visuals within the Graphite tokens; the quick-model prompt for word edits; log trimming; CI polling details.

## Contracts between the backend and the interface

HTTP (all JSON, the person's session; errors `HttpError(status, key)` localised):

| Method & path | Body | Returns |
|---|---|---|
| `GET /api/projects/:id` | — | the existing project view; tasks carry `flow` |
| `GET /api/projects/:id/info` | — | `{ project: Project, detected: ProjectMeta, stats: { working, needsYou, done, failed } }` |
| `PATCH /api/projects/:id` | existing fields + `description`, `meta` | `Project` |
| `GET /api/workflow-templates` | — | `{ id, name, description, workflow: Workflow }[]` (localised, brains picked from the hub's) |
| `POST /api/projects/:id/workflows` | `Workflow` without `id` | `Project` |
| `PUT /api/projects/:id/workflows/:wid` | `Workflow` | `Project` |
| `DELETE /api/projects/:id/workflows/:wid` | — | `Project` |
| `POST /api/projects/:id/workflows/draft` | `{ text, workflow? }` | `{ workflow: Workflow, said?: string }` (validated; not saved) |
| `POST /api/projects/:id/workflows/validate` | `Workflow` | `{ problems: { stage?, node?, key, params? }[] }` (key in the web catalog `workflow.problem.*`) |
| `POST /api/projects/:id/tasks` | `{ goal, title?, workflow?, agent? }` | `Task` |
| `POST /api/tasks/:id/flow` | `{ action: "rework"\|"retry"\|"skip"\|"approve"\|"finish", node?, note? }` | `Task` |

`ProjectMeta = { version?, repoUrl?, stack?: string[], links?: {label,url}[], notes?: Record<string,string> }` (shared).
Validation lives in `packages/shared/src/workflows.ts` (`validateWorkflow(w, project) → problems`, `defaultWorkflow`,
`nodeWrites(kind)`), used by the hub and the builder alike. Realtime: task updates already reach the web through the
bus; `flow` rides on them; project updates (workflows, meta) through the existing project events.
