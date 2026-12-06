# Projects: an agentic development environment (ADE)

The person, 2026-12-05: "Добавить режим оркестрации агентов для работы над проектами, интегрировать возможности с
нашим агентом. как у orca и других аналогичных топовых систем", then: "это должен быть второй режим работы, в
отдельной вкладке, интегрированный с нашими чатами агентов, они ведь задачи и так умеют создавать, пусть умеют их для
проектов делать, а также описывать там агентные циклы" — "по сути режим работы агентного ИДЕ, так называемый ADE".

## Intent

Piomio's agents already take work in the chat and run it as tasks on the person's computers. What they cannot do is
work on a software project the way Orca, Conductor or Superset let a person do it: several agents at once on one
repository, each in its own branch, with a live terminal, the changes reviewable as a diff, and a loop that carries the
work from code to a tested PR. This adds that as a second mode of work — a **Projects** tab — that is the same team,
the same tasks and the same chats, not a separate tool.

Success: the person says in any agent's chat "в Piomio сделай экспорт чатов", or opens the Projects tab and writes it
there; the project's lead agent splits it into tasks, agents work on them in parallel in their own worktrees, each in
the real `claude` CLI the person can watch and type into, every task goes through the project's loop (code → checks →
review → fixes), and the person gets diffs to look at and a PR (or a local merge) to accept.

## What the code does today (2026-12-05, main 7ccec10f)

- **Tasks** (`Task`, `packages/shared/src/types.ts:649`; `store.ts:458`; `runner.ts` `createTask`/`runTask`) run one
  headless brain turn after another in the task's own folder (`<dataDir>/workspaces/<agent>/<task>` on the hub,
  `<workspacesRoot>/<agent>/<task>` on a node). "Done" means a turn ended without a question. Tasks know their
  starter (`parentTaskId`, `parentConversationId`), can ask it (`task_ask` → `waiting_input`) and get messages
  (`task_message`); the starter is told when they end.
- **Agent project folders** (`AgentFolder`, `agent-folders.ts`) open a repo to an agent's sandbox, but the session
  still starts in its own folder, and **two tasks on one repo write into the same files**. There is no git, worktree,
  diff or PR code anywhere.
- **CLI brains** (`packages/brains-cli`): Claude Code runs headless (`-p --input-format stream-json …`) with a per-session
  `settings.json` (Seatbelt sandbox), `mcp.json` (the piomio bridge with a per-session token) and `prompt.md`;
  approvals go through `--permission-prompt-tool mcp__piomio__native_permission`. Codex runs `codex app-server`, its
  approvals reach the hub through `askHub()` (`hub-permission.ts`). Nobody reads CLI transcript files; spend comes from
  the stream (`runner.ts:3362`).
- **Nodes** (`packages/node`) talk JSON-RPC over one outbound WebSocket, text frames only. Long streams are a long
  request plus notifications (`brain.send` + `brain.event`). `exec.run` is one-shot, gated by `policy.exec.enabled`
  (default off; the hub may switch only that, through the person's card `hub_machine_commands`). The hub's own computer
  is not a node: its brains run in-process. Remote Linux nodes get only a JS bundle (`/download/piomio-node.mjs`); a Go
  binary (`piomio-tailnet`) ships only inside the desktop app and the Linux hub tarball.
- **UI**: `/api/ws` broadcasts every bus event to every client as JSON; there is no per-viewer or binary stream (the
  browser's live view sends throttled base64 JPEGs to everyone). Core sections open in the side panel (`nav.ts`
  `SECTIONS`); plugins add routes (`addRoute`, `nav: true`, as kanban does).
- **Kanban** (`integrations/kanban`) is a backlog of cards whose runs are tasks, with a review column and automatic
  pickup; it stays as it is and becomes a source of project tasks.

## Decided with the person

1. **A second mode in its own tab**, integrated with the agent chats: agents create project tasks from their dialogs as
   they create tasks today; everything the tab does can also be done in a chat (the interface law).
2. **It is an ADE**: projects are repositories; each task works in its own branch and git worktree; several in parallel.
3. **A live terminal** is the centre of a running task.
4. **One session, two views ("Терминал / Чат")**: the task's session *is* the real interactive CLI (`claude`, later
   `codex`, `kimi`) running in a PTY in the worktree. The terminal view shows it as it is and types into it. The chat
   view is the same session read from the CLI's own transcript, and what the person writes there is typed into the
   same terminal — so a task can be followed and steered from the phone. Plain shell tabs in the same folder sit next
   to it (dev server, tests).
5. **Agent loops combine both ways**: a **lead agent** splits a goal into tasks with dependencies, hands them out,
   collects reports and stops at decisions that are the person's; **every task goes through the project's loop
   recipe** — steps, each with who does it, what it is told, when it is passed (checks green, a reviewer's yes, the
   person's yes), where to go back on failure, and a round limit — which the hub runs and enforces.
6. **Built in core** ("путь 1"): a project task is an ordinary `Task` with a branch, a worktree and a terminal session,
   so chats, questions, approvals, spend, notifications and computers keep working. Kanban stays the backlog.
7. **PTY through a Go helper** shipped like `packages/tailnet` (`creack/pty`, ConPTY on Windows), not `node-pty`.

## Approaches considered

- **Core feature "Projects" (chosen).** Project tasks are ordinary tasks, so chats, questions, approvals, spend,
  pushes and computers work at once; the biggest change to core and its contracts.
- **An integration `integrations/ade`, like kanban.** Optional and self-contained, but the plugin API would have to
  expose PTYs on computers, CLI sessions and task fields: the contracts change anyway and the plugin becomes a second
  core. Rejected.
- **Grow the ADE out of kanban.** Board, pickup and Linear are ready, but a board does not feel like an ADE and
  terminals and worktrees would still be core work. Rejected; kanban stays the backlog.
- For the terminal view: **(A)** the real CLI in a PTY, **(B)** the headless brain with a terminal-looking log plus a
  shell, **(C)** both views over one session. The person chose **C**.
- For the PTY: a **Go helper** like `packages/tailnet` (chosen) vs `node-pty` (a native module that would have to be
  compiled on Linux servers and breaks the one-file node install).
- For loops: a recipe the hub runs vs words for a lead agent. The person chose **both**: a lead splits goals into
  tasks, each task follows the recipe.

## Goals

- Projects as first-class objects: a repo on one computer, its base branch, setup script, run commands, checks, loop
  recipe, lead agent and the agents allowed to work on it.
- Parallel tasks on one repo without collisions: a branch and a worktree per task, created and cleaned up by the hub.
- A live, attachable terminal for the agent's CLI and for shells, on the hub's own computer and on paired computers,
  in the web UI and the desktop app; sessions survive the person closing the tab and the hub restarting.
- The chat view of the same session in the existing task chat (so iOS and Telegram see it with no new client work),
  with input going into the terminal.
- Status the person can act on: working / needs you / ready for review / merged / failed, in the tab, the sidebar,
  pushes and the Inbox.
- Review: the task's diff against its base, comments on lines that go back to the agent, commit, push and PR (through
  `gh` on that computer) or a local merge; worktree removed once merged or the task is archived.
- Loop recipes run and enforced by the hub; checks are commands run in the worktree; reviewers are other agents.
- A lead agent per project that plans, dispatches with dependencies and asks the person at decision gates.
- Spend per task from the CLI's transcript (tokens, model, dollars as the brain reports them).

## Non-goals (this design)

- A code editor. The person's own IDE opens the worktree; we offer "Open in editor".
- Cloud VMs or containers per task. Worktrees on the person's computers only (no Docker in Piomio).
- Best-of-N runs and comparing agents on one prompt (a later step; the model leaves room for it: several tasks may
  share a goal).
- New trackers: Linear and kanban already feed tasks; GitHub issues as a source is a later step.
- A Projects tab in the iOS app in the first phases: iOS sees project tasks through their chats (decided item 4); the
  tab and terminal on iOS come after the web.

## Anti-goals (failure even if it "works")

- Two tasks writing into the same checkout, or a task writing into the person's main checkout.
- A terminal that only works while the person watches it: tasks must run, loop and finish with nobody attached.
- Weaker security than today: the CLI in a PTY gets the same sandbox, egress proxy, taint rules and approvals as a
  headless brain; no agent gets a shell it does not have today; a shell tab is the person's alone.
- Anything only a form can do. Every action has a tool an agent can call from a chat.
- Credentials in prompts, settings or worktree files the hub writes (vault rules stand). Push and PR use the person's
  own git/`gh` sign-in on that computer.
- Leftovers: worktrees, branches nobody needs, PTY processes, temp folders outliving their task.

## Design

### Projects

A new core module `packages/core/src/projects/` with a table `projects`:

| Field | Meaning |
| --- | --- |
| `id`, `name` | The person's name for it ("Piomio"). |
| `machine` | The computer the repo is on (machine id, or the hub's own as elsewhere). |
| `path` | The repo's main checkout (absolute, `~/…` allowed). Never written to by tasks. |
| `baseBranch` | What tasks branch from and merge into (detected: the remote's default, else the current branch). |
| `remote` | Whether it has a GitHub remote `gh` can use (detected; PR vs local merge). |
| `setup` | Commands run once in a new worktree (`npm ci`), with a timeout. |
| `run` | Named commands for shell tabs ("dev": `npm run dev`). |
| `checks` | Named commands a loop step can require to pass (`typecheck`, `test`). |
| `loop` | The loop recipe (below); a project without one uses the default recipe. |
| `lead` | The lead agent's id. |
| `agents` | Agents that may take its tasks (default: the lead and agents whose brains run on `machine`). |
| `maxParallel` | Tasks running at once (default 3). |
| `instructions` | A few lines every task's prompt gets about this project. |

A project is created in a chat ("заведи проект Piomio, он в ~/claude-projects/open-bot") with tool `project_create`,
which detects the rest and asks the person on a card, like `hub_agent_folder_add` (a project opens the repo for
writing to its agents through their worktrees; never a folder `agent-folders.ts` refuses). The Projects tab's "New
project" opens the default agent's chat with that request (the interface law). An existing `AgentFolder` can be turned
into a project. Settings are changed by `project_update` from any chat, or on the project's settings sheet.

The `setup`, `run`, `checks`, `loop` and `instructions` may also live in the repo as `.piomio/project.yml` (when
present it wins over the stored values, so the team's repo carries its own loop). The hub reads it from the base
branch.

### Project tasks

A project task is a `Task` with new optional fields:

- `projectId`
- `branch` — `piomio/<short-slug>-<id4>`, from `baseBranch` at creation.
- `worktree` — its path on the project's computer: `<workspacesRoot>/projects/<projectId>/<taskId>` on a node,
  `<dataDir>/worktrees/<projectId>/<taskId>` on the hub's own computer. Inside the agent's sandbox write roots and
  the node's `allowedDirs` the same way an agent folder is.
- `dependsOn` — task ids that must be merged (or done, for tasks without changes) before it starts.
- `loopStep`, `loopRound` — where it is in the loop.
- `review` — `none | ready | changes_requested | approved`, and `merged` (`pr` url or local merge commit).
- `session` — the terminal session id of its CLI (below).

Its `machineId` is the project's computer, always. Its `cwd` is the worktree, not the agent's task folder; the agent's
own folder (skills, attachments, downloads) stays readable as today. The prompt gets the project's `instructions`, the
branch, the base and the loop step it is on.

Agents create them with `project_task_create` (title, goal, agent or "any", dependsOn, start now or queue) from any
dialog — the same move as `task_delegate`, and `task_delegate` with a `project` argument does the same. Kanban cards of
a kanban project linked to a project become project tasks when taken.

Status mapping (no new `TaskStatus` values): running = the CLI is working; `waiting_input` / `waiting_approval` =
needs you (a question, an approval, or the CLI waiting at its prompt mid-step with a question); `done` = merged or
closed without changes; `failed`; `cancelled`. "Ready for review" is `review: "ready"` on a task that is otherwise
idle (`waiting_input` with the review as its question), so it lands in "needs you" everywhere the person already looks.

### Terminal sessions

**The helper.** `packages/pty` (Go): `piomio-pty`, a small long-lived server per computer on a local socket (Unix
socket; a named pipe on Windows) with a one-time token, like the computer-use socket. It owns all PTYs on that computer,
so they survive the hub's and the node's restarts and updates. Per session: spawn (argv, cwd, env, size), write,
resize, signal, kill, a scrollback ring (default 2 MB) replayed on attach, exit status. JSON lines with base64 data.

- Built per platform by a `scripts/build-pty.mjs` like `build-tailnet.mjs`; shipped in the desktop app (signed with
  the app on macOS) and the Linux hub tarball. Remote Linux nodes installed by `install.sh` download it from the hub
  (`/download/piomio-pty-<os>-<arch>`, signature checked with the hub's release key, `minisign.ts`), and `node.update`
  keeps it in step.
- The hub (its own computer) and `packages/node` start it if it is not running and reconnect to it if it is.

**Hub ↔ node ↔ viewer.** New node RPCs `pty.open | write | resize | kill | list | attach | detach`; output comes back
as `pty.data` notifications (base64), batched every ~16 ms, keyed by session. Terminal bytes do not go on the event bus:
the UI opens a dedicated WebSocket per terminal, `/api/terminal/:sessionId` (auth as `/api/ws`, binary frames to the
browser), and the hub relays only while someone is attached; with nobody attached the node does not send data, only
state changes (`pty.exit`, and the status signals below). Several viewers may attach; the size is the most recently
active viewer's. A leader move in a cluster drops the socket and the UI re-attaches (scrollback replays).

**Who may open what.** An agent's CLI session is opened only by the hub for a project task. A shell tab is opened only
by the person from the UI, never by an agent tool; on a paired computer it needs `policy.exec.enabled` (the person's
existing card), and the shell runs as the node's user in the worktree. Shell tabs are not sandboxed (they are the
person's own hands); agent CLI sessions are, exactly as headless ones are.

### The CLI in the terminal (Claude Code first)

`packages/brains-cli` gets, per CLI, an **interactive adapter** beside the headless provider:

- **Launch**: the interactive command in the worktree, with the same per-session folder the headless session gets:
  `mcp.json` (piomio bridge, per-session token bound to the task), `settings.json` (Seatbelt sandbox, egress proxy env,
  hooks below), `--append-system-prompt-file prompt.md`, `--strict-mcp-config`, model/effort from the task's thinking
  choice, and the task's goal as the first prompt. Claude Code: `claude --settings … --mcp-config … "<goal>"`.
- **Hooks** (Claude Code `settings.json` hooks) call a tiny `piomio-hook` command (shipped with the bridge) that posts
  to the hub with the session token:
  - `UserPromptSubmit` → working; `Stop` → the turn ended (the loop engine decides what is next); `Notification` →
    needs you (the CLI is waiting); `SessionStart`/`SessionEnd` → session bookkeeping.
  - `PreToolUse` → the hub's existing decision path (`decideNative` → allowances → auto mode reviewer → a card),
    answering `allow` or `deny`, so approvals look and work as today and nobody has to be at the terminal. While a
    card waits, the task is `waiting_approval`.
- **Transcript**: the adapter knows where the CLI writes its session (`~/.claude/projects/<slug>/<session>.jsonl` for
  Claude Code, the session id from `SessionStart`). The computer tails it and sends parsed entries to the hub, which
  writes them into the task's conversation as messages and tool steps — the chat view — and records spend from each
  assistant entry's usage.
- **Input from the chat**: a message the person (or the task's starter, through `task_message`) writes to the task is
  typed into the PTY as a bracketed paste plus Enter when the CLI is at its prompt, or queued until it is (Claude Code
  itself takes typed input mid-turn as steering).
- **Codex and Kimi** follow with their own adapters in a later phase; each must provide launch, transcript, status
  and approvals. Where a CLI has no pre-tool hook, it runs under its own sandbox with approvals in the TUI, and the
  hub reports "needs you" from its notify mechanism or prompt detection.

### Loops

A **loop recipe** is a short ordered list of steps; the hub's `LoopEngine` (core) drives every project task through it:

```yaml
loop:
  - id: code
    who: assignee            # the task's agent, in its terminal session
    until: turn_end
  - id: checks
    run: [typecheck, test]   # project checks, run in the worktree on its computer
    onFail: code             # the failure output is typed into the code session
  - id: review
    who: reviewer            # another agent (project setting or "any but the assignee"), headless, reads the diff
    until: verdict           # project_verdict(pass | changes, notes)
    onFail: code
  - id: person
    until: person            # the person's yes on the review card
    onFail: code             # their line comments go to the code session
maxRounds: 3                 # going back to an earlier step counts a round; past the limit → needs you
then: pr                     # pr | merge | none
```

- Step kinds: an agent step (`who`: `assignee`, `reviewer`, an agent id), a `run` step (checks), a `person` step. An
  agent step that returns to the assignee continues **its existing terminal session**, so fixes keep their context.
- The hub enforces it: a task cannot be marked done, opened as a PR or merged while a step's condition is unmet;
  `maxRounds` makes it stop and ask instead of looping forever.
- The default recipe is `code → checks (if the project has any) → person → then`. Recipes are written in a chat
  ("пусть после кода гоняется npm test, потом ревью Кодексом, потом я") with `project_loop_save`, or in
  `.piomio/project.yml`. The tab shows the recipe as a lane with each task's position on it.

### The lead agent

- A project's `lead` is an agent of the team. "Сделай в Piomio экспорт чатов" said to any agent becomes a **plan run**:
  a headless task of the lead with `kind: "plan"` (new) and the project, whose job is to split the goal into project
  tasks with `dependsOn`, choose assignees, start them, and follow them. Small goals become a single task; the lead
  decides.
- It is woken, as task starters are today, when one of its tasks ends a step, fails, finishes or asks; it answers
  questions it can, and puts the rest to the person with `task_ask` (decision gates — "делать ли миграцию сейчас или
  отдельно?" with choices). Dependencies are enforced by the hub: a task whose `dependsOn` are not merged stays queued.
- The plan is visible in the tab as the goal with its tasks and their arrows; the person can edit it by talking to
  the lead in the plan's chat.
- The plan ends when all its tasks are merged or closed; the lead reports to whoever started it.

### Review, commit, PR, merge

Git work happens on the project's computer through new node RPCs `repo.*` (or the hub's own process): `worktree add
| remove`, `status`, `diff` (against the base, by file, with a size cap), `commit`, `push`, `merge` (local, into the
base, fast-forward or a merge commit, never touching the person's uncommitted work in the main checkout — refuse and
say so), `branch delete`. Only inside a project's repo and its worktrees.

- **Diff view** on the task: files changed, a unified diff, "Open in editor". A comment on a line becomes a message to
  the code session ("`src/x.ts:42` — …"). Agents get `project_diff` to read the same.
- **Commit**: the agent commits as it works (its instructions say so); the hub commits whatever is left at the end of
  the loop with a message the agent drafts.
- **PR**: `gh pr create` on that computer with the person's own `gh` sign-in, title and body from the agent; it is a
  publishing action, so it takes the person's yes (a card) unless the person asked for it in their own words — the
  existing "you asked" rule. Merge on GitHub stays the person's.
- **Local merge** for repos without a remote, on the person's yes.
- **Cleanup**: once merged (or the task archived), the worktree is removed, the PTYs killed, the branch deleted if
  merged. Archiving keeps the branch unless the person says otherwise.
- **CI and PR comments back to the agent** (later phase): the hub polls `gh pr checks` / review comments for open PRs
  of project tasks and types failures and comments into the code session, counting as a loop round.

### The Projects tab

Minimal, in the Graphite look, web and desktop first:

- **Projects list** (left): name, computer, how many tasks are working / need you.
- **Project** page: the plans and tasks grouped by state — Needs you, Working, Queued, Done — each a row with its
  agent, branch, loop step, diff size; the loop lane; "New task" opens the lead's chat with the request typed in
  (the person can also just write in any dialog).
- **Task** page: tabs **Terminal | Chat | Changes**, plus shell tabs (`+` → a project `run` command or a plain
  shell). The header carries the loop step, the review button ("Accept" → next step / PR, "Return with comment"),
  "Open in editor", "Open preview" (a dev server's port in the built-in browser; later phase).
- The sidebar's existing task lines and the Inbox show project tasks like any task; a push goes out on "needs you".
- New strings in `packages/web` and core locales (en, ru); terminal via `xterm.js` (with the fit and web-links addons).

### Agent tools (all callable from any chat)

`project_create`, `project_update`, `project_list`, `project_loop_save`, `project_task_create` (also
`task_delegate {project}`), `project_plan` (start a lead's plan run), `project_diff`, `project_verdict`,
`project_review` (accept / return with comment, the person's own words only), `project_pr`, `project_merge`,
`project_task_archive`. Approvals follow today's classes: creating a project opens a repo (card, like folders);
`project_pr` publishes (card unless asked); merge and branch deletion ask; reading never asks.

## Phases

1. **Projects, worktrees, terminals.** `projects` table and tools; project tasks with branch + worktree + setup;
   `piomio-pty` and its shipping; node and hub PTY RPCs; `/api/terminal`; Claude Code interactive adapter with hooks,
   approvals, transcript → chat, chat → terminal, spend; the Projects tab with Terminal and Chat views and shell tabs;
   cleanup. Default loop = code → person. Docs page in both languages.
2. **Changes and shipping.** `repo.*` diff/commit/push/merge; Changes view with line comments; PR via `gh`; local
   merge; worktree/branch cleanup after merge.
3. **Loop recipes.** `LoopEngine`, `run` and reviewer steps, `project_verdict`, `maxRounds`, `.piomio/project.yml`,
   the loop lane in the tab.
4. **The lead agent.** Plan runs, `dependsOn`, decision gates, the plan view; kanban cards into project tasks.
5. **Outside loops and comfort.** CI checks and PR comments back to the agent; dev-server ports into the built-in
   browser; Codex and Kimi interactive adapters; the iOS tab and terminal.

Each phase ships on its own (its own PR, docs updated in en and ru).

## Security answers (the person, 2026-12-05)

- **Project commands run sandboxed.** `setup`, `checks` and `run` steps the hub starts in a worktree execute code an
  agent may have written, so they run in the same kind of sandbox as the agent's CLI (Seatbelt on macOS, bubblewrap
  on Linux): write only in the worktree and temp, read the repo, no credentials folders, network only through the
  hub's egress proxy (with its host checks and taint). This needs a sandboxed runner of our own in core and on nodes
  (phase 1 for `setup`, phase 3 for `checks`). The command list itself is still the person's: a project's first list,
  and any change to it (including from `.piomio/project.yml`, which is repo content), takes their yes on a card.
- **Shell tabs follow the same switch everywhere.** A plain shell opens only on a computer where the person turned on
  "commands on this computer" (`policy.exec.enabled` on nodes; the same setting, new, for the hub's own computer, off by
  default, turned on by the same card), from any of their signed-in devices. Shell tabs are not sandboxed; only the
  person opens them; agents never can.

## Calls made while writing (the person may overrule)

- **Agents not on Claude Code (phases 1–4).** A project task prefers the agent's Claude Code brain on the project's
  computer. An agent with none runs its headless brain with `cwd` in the worktree, exactly as tasks run today: the
  Chat view works, the Terminal view says this brain has no terminal yet, shell tabs work. Nothing is refused.
- **`dependsOn` waits for the merge into base.** Checking whether a task's PR was merged (`gh pr view --json state`
  on the project's computer, every few minutes while dependants wait) comes with the lead agent in phase 4; the rest
  of the CI/comment polling stays in phase 5. No stacked branches.
- **Only the hub writes git.** The agent's sandbox reads the main repo's `.git` but never writes it (hooks and config
  stay out of reach). Agents commit with the tool `project_commit {message, files?}`; the hub runs `git` in the
  worktree. The task's instructions say so; a `git commit` the agent tries itself fails in the sandbox.
- **Phase 1 runs on macOS and Linux**, on the hub's own computer and on paired computers (in a cluster the Mac is often
  reached through its own node, so the node path cannot wait). Windows (ConPTY, the Claude Code sandbox there) comes
  in phase 5.
- **A project is pinned to a concrete computer** (its machine id), never "the hub's own", because the leader moves.
- **Worktrees are not synced**: nodes sync `workspacesRoot` to the hub, so `projects/` under it is excluded from that
  sync (or worktrees live beside it); the hub reads diffs through `repo.*` instead.
- **The CLI process stays alive** while its task waits (review, a question, dependants); if it is gone (a reboot), the
  hub starts it again in the same PTY with the CLI's resume flag and the saved session id.
- **The approval hook waits as long as a card does** (hook `timeout` set to the approval wait, at least 10 min); on
  timeout it answers `deny` with the reason, as `native_permission` does today.

## Left to the builder

- The exact JSON-lines protocol of `piomio-pty`, batching, ring size, and how the socket path/token are passed.
- How the node tails the transcript (fs watch vs poll), the parser of Claude Code's JSONL into our message parts, and
  how tool steps are shown — consistent with how headless task chats look today.
- Detecting "the CLI is at its prompt" for queued input (hooks first, output heuristics only as a fallback).
- Branch slug rules, diff size caps, the setup timeout, and the default `maxParallel`.
- Table and migration shapes (mind `db-migration-tests`: new migrations touch the schema-rewind tests).
- Whether the per-terminal socket goes through the cluster relay the way `/api/ws` does today.
