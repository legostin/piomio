# Parts (parallel chains) and projects of many repositories — design

Status: draft for the person's approval (2026-12-07). Builds on
`2026-12-06-project-workflows-design.md` (0.3 workflows) and `2026-12-05-projects-ade-design.md` (projects).

## Intent

0.3 lets a project task go through a pipeline: stages one after another, up to 4 nodes in a stage running at once.
Only one node in a stage may write code, because everything happens in one worktree of one repository.

The person wants two more things, and they turned out to be one problem:

1. **Parallel chains.** "Возможность параллельно этапы ставить" and "Код пишут несколько". Several agents should
   write code at the same time, each through its own chain (code → review → tests), not just run review and tests
   in parallel.
2. **A project folder that is not one repository.** "папка проекта может и не быть репозиторием … в папке проекта
   множество репозиториев". Today a project is exactly one git repository. A folder with `api/`, `web/` and `infra/`
   repositories inside can't be a project, and a change across api and web can't be one task.

Both come down to one thing: give each writer its own copy of the code and know how to bring the copies back together.
For several repositories, a task gets one copy per repository. For several writers, each writer gets its own
copy of the task's copies.

What the person sees (agreed 2026-12-07, "Да, пиши дизайн"):

- **The project is a folder.** On adding it, Piomio looks inside:
  - one repository: as today;
  - several repositories: lists them, with no `git init` on top;
  - a plain folder: offers `git init`, as today.
- **A task has a workspace that mirrors the folder.** Every repository in it is a worktree on the task's branch. The
  agent sees the whole folder and can change api and web in one turn, like a person in their editor.
- **Ship works only on the repositories that changed.**
  - It opens a PR in each one, and the PRs point to each other.
  - It waits for every PR's CI.
  - It merges in the project's order (api before web).
  - If something fails midway, it stops and says what is merged and what is not. There is no atomic merge across
    repositories, and it says so plainly.
- **Parallel chains are a "split" step.**
  - The agent proposes parts; in a folder of several repositories, often one part per repository. A workflow can
    instead pin the parts.
  - Each part is a subtask with its own workspace and its own branches, and goes through its own chain.
  - At the join, the parts' branches merge into the task's branches. Conflicts go to the task's agent to resolve.
  - The person can open any part like a task.

## Goals

- A project can be a folder holding several repositories, at any depth up to 3. Tasks of such a project can change
  any of them, and ship delivers each changed one.
- A workflow can split a task into parts that write code at the same time, each part through its own chain, and
  join them back.
- Everything is doable in the chat:
  - adding a multi-repository folder;
  - setting the merge order;
  - adding a split to a workflow;
  - pinning parts;
  - opening a part;
  - resolving a stuck part.
- Single-repository projects and existing workflows work and look exactly as before, with no migration step for the
  person.

## Non-goals

- **A stage graph in the engine** (GitLab `needs:`, a DAG editor). Parts give the same parallel chains with one
  new idea instead of a graph language. A DAG may come later if parts turn out too coarse.
- **Atomic merges across repositories.** Nothing can promise them. Ship merges in order and reports honestly.
- **Git submodules.** A submodule stays part of its parent repository's checkout, as git does it. Piomio does not
  branch or ship inside it.
- **Nested parts** (a part that splits again).
- **Loose files at the top of a multi-repository folder** (a `docker-compose.yml` next to the repositories) are not
  copied into workspaces and are never changed by tasks. See "Workspace".
- iOS: this change only has to keep iOS working. iOS gets no new UI (see "Interface").

## Anti-goals (it fails even if it works)

- A single-repository project becomes heavier: new fields in the Info panel, a "repositories" list of one, a merge
  order to set, or a slower task start.
- Parts that silently overwrite each other's work, or a join that "resolves" conflicts by taking one side.
- A ship that merged api, failed on web, and calls the task done or failed without saying exactly which is where.
- A form becomes the only way to set merge order or pin parts.

## Constraints

- Node ≥24 type stripping, `.ts` imports, erasable syntax only. Contracts live in `packages/shared/src/types.ts` and
  `packages/shared/src/workflows.ts`.
- i18n: every string the person sees goes into the en/ru catalogs, which must stay in parity. Text for the model
  stays English.
- Docs: `docs/guide/{en,ru}/projects.md` and `workflows.md` change in the same commit as the behaviour.
- Git runs through `execFile` with a fixed argv and never runs the repository's hooks, as in `repo-flow.ts`.
- New DB columns need a migration. Four schema-rewind tests (group, team, task-routing, notifications) must be
  updated with it.
- Tainted work still ships only on the person's yes. A part is tainted if its parent is, and the parent is tainted if
  any part is.
- Projects stay off Windows (POSIX worktree paths), as today.

## Approaches considered

### Several repositories

| Approach | Trade-off | Verdict |
|---|---|---|
| **A. One workspace per task, a worktree per repository inside it at the same relative path** | One task can change several repositories; every git, PR, CI and merge step becomes a loop over the repositories | **Chosen** |
| B. One project per repository, plus "project groups" | No change to the core, but a change across api and web is two tasks that know nothing of each other: exactly what the person can't do today | Rejected |
| C. `git init` the folder on top of the repositories | Breaks the nested repositories: their history and remotes get hidden or mixed into the outer one | Rejected |

### Parallel chains

| Approach | Trade-off | Verdict |
|---|---|---|
| **A. Parts are subtasks:** a split stage creates project tasks with their own workspaces and workflows, and the parent waits at the join | Reuses the whole tested task and flow machinery; any part can be opened, steered and stopped like a task; the cost is one more task per part | **Chosen** |
| B. A stage graph in the engine (`needs:`): several positions at once in one run | Very general, but the engine has to hold several positions at once, every rework rule needs reworking, and it still needs separate copies of the code for each writer | Rejected for now |
| C. Several writers in one worktree | No merging, but agents trample each other's files mid-turn | Rejected |

## Model

### Project (`packages/shared/src/types.ts`)

```ts
interface ProjectRepo {
  /** Relative to Project.path, POSIX, "." for the folder itself; unique. */
  path: string;
  baseBranch: string;
  remote: boolean;
  /** Detected from the remote; overridable (as ProjectMeta.forge today). */
  forge?: ForgeKind;
  repoUrl?: string;
}

interface Project {
  // … as today …
  /**
   * The repositories in the project's folder, in merge order (a repository is merged before those after it).
   * Absent: the folder is one repository (path, baseBranch, remote above), exactly as before.
   */
  repos?: ProjectRepo[];
}
```

- A single-repository project keeps `repos` absent. Every code path reads repositories through one helper,
  `reposOf(p): ProjectRepo[]`. For a single repository it returns `[{ path: ".", baseBranch, remote, forge, repoUrl }]`.
- With `repos` set:
  - `Project.path` is the folder;
  - `Project.baseBranch` and `Project.remote` are kept for old readers, but no code relies on them;
  - `Project.remote` is true when any repository has a remote.
- **Merge order** is the order of `repos`:
  - detection sorts them by path;
  - the person changes the order in words (`project_update` `repos` with paths in order) or by dragging in the Info
    panel;
  - this is not a guarded change: it needs no card.

### Task (`Task` in types.ts)

```ts
interface TaskRepo {
  path: string;          // as ProjectRepo.path
  branch: string;        // the task's branch in it (same name in every repository)
  worktree: string;      // absolute, on the task's computer
  pr?: { number: number; url: string };
  merged?: boolean;      // ship merged it (survives a later failure in another repository)
}

interface Task {
  // … branch, worktree as today …
  /** A multi-repository project's task: one entry per repository, in the project's merge order. */
  repos?: TaskRepo[];
  /** A part of a split (see Parts): its parent task and the split node. */
  part?: { parent: string; node: string; index: number };
}
```

- `task.worktree` is still the folder the agent works in. For a single repository it is the worktree, as today. For
  several repositories it is the workspace folder that holds the worktrees.
- `task.branch` is the branch name, the same in every repository.
- `WorkflowRun.pr` stays for single-repository tasks. Multi-repository tasks keep PRs per repository in `task.repos`.
- `flow.head` and `flow.away` stay per task (see "Other computers").

### Workflow (`packages/shared/src/workflows.ts`)

There is a new node kind, `"split"`:

```ts
type WorkflowNodeKind = "code" | "review" | "agent" | "run" | "gate" | "ship" | "split";

interface SplitOptions {
  /** The workflow each part goes through (id or name); default the built-in PART_WORKFLOW. No ship, no split. */
  workflow?: string;
  /** Pinned parts; absent: the agent proposes them (workflow_split). */
  parts?: Array<{ title: string; goal: string; repos?: string[]; agent?: string }>;
  /** At most this many parts (default and ceiling MAX_PARTS = 6). */
  max?: number;
}

interface WorkflowNode { /* … */ split?: SplitOptions }
interface JobRun { /* … */ parts?: Array<{ taskId: string; title: string; status: JobStatus; merged?: boolean }> }
```

`validateWorkflow` gains these problems:

- `splitAlone`: a split is the only node in its stage;
- `splitWorkflow`: the split names a workflow that doesn't exist, contains a ship or split, or is the workflow
  itself;
- `splitParts`: more than `max` pinned parts, or a pinned part naming a repository the project doesn't have;
- `twoSplits`: more than one split in a workflow (v1).

`nodeWrites("split")` is true, so a split's stage can't also hold a code node.

**Part workflow.** `PART_WORKFLOW` is built in, like `QUICK_WORKFLOW`. Its id is `part`, and its stages are:

- code → review → tests, when the project has a `test` run command;
- code → review, when it has none.

So a split works in any project without adding a workflow first. A project can save its own part workflow, starting
from the "Part" template in the gallery, and name it in `split.workflow`.

This is my call: "add a split" in the chat must not need a second workflow made first.

## Adding a folder (`Projects.examine` / `create`)

`examine` returns a new `kind: "repos"` (in `FolderCheck`). It gives the folder plus the repositories found under it.

- **Search:**
  - depth ≤ 3;
  - skips hidden folders, `node_modules`, `vendor`, `target`, `dist`, `build`, and anything inside an already found
    repository except that repository's own nested independent repositories (gitignored ones);
  - stops at 50 repositories and says the folder is too wide.
- **How the kinds are decided:**
  - a folder that is a repository with no nested repositories: `repo`, as today;
  - a folder that is a repository with nested repositories: `repos`, with the root as `"."` first;
  - a plain folder with repositories inside: `repos`;
  - a plain folder with none: `init`, as today.
- **The card** (chat-first, as for single repositories) shows the folder, the repositories with their base branches
  and remotes, and "they merge in this order; say if another". The person says yes in the chat or taps the button.
- **On a paired computer:** a new node RPC `repo.scan` (folder → repositories, each with `repo.detect`'s facts). An
  older daemon without it gets `projects.olderComputer`, as `repo.folders` does.
- **The repository list is refreshed** when a task of a multi-repository project starts (a cheap scan). Changes
  reach the project, with a note in the Info panel:
  - a new repository is added at the end of the order;
  - a repository that vanished is dropped from new tasks;
  - running tasks keep theirs.
- **A single-repository project is never scanned on its own.** A gitignored fixture clone inside it must not turn it
  into a multi-repository project.
  - The person says so in words ("в папке теперь несколько репозиториев").
  - `project_update` with `rescan: true` scans the folder and puts the list it found on a card.
  - The Info panel offers the same as a second way.
  
  This is my call: refreshing is automatic for projects that are already multi-repository, and the switch is
  explicit.

## Workspace (`Projects.prepareWorktree` and friends)

- **Where it lives.** For several repositories, the workspace is `worktreePath(...)` (unchanged location), and each
  repository is `git worktree add` at `<workspace>/<repo.path>` on `task.branch` from that repository's base. The
  root repository `"."` is added first, into the workspace itself; nested ones go inside it. Its `.gitignore` should
  already ignore them; if not, the worktree add still works, and Piomio adds the paths to the root worktree's
  `.git/info/exclude`.
- **Every repository gets a worktree, even untouched ones.** That way the agent reads the code of the whole folder at
  the task's starting point. Git worktrees are cheap: shared objects and a checkout only.
  - A part gets every repository too, like its parent. A part's `repos` are its scope in words: the brief says where
    its changes belong. They do not narrow its workspace.
  - This is my call. Setup and `run` commands are written for the whole folder (`cd web && npm test`) and would fail
    in a workspace without `web`. Worktrees are cheap, and the project's workspaces share the setup's package
    cache.
- **Loose files** at the top of the folder (outside any repository) are not in workspaces.
  - The project's `## Project` prompt block lists them and says they can be read at the project's path, but tasks
    don't change them.
  - Sandboxes already allow reading the project folder on its computer? This needs checking; see "Left to the
    builder".
- **Setup** runs once in the workspace root, as today, with the approved command list. A multi-repository project's
  setup is written per folder (`cd api && npm ci`). The agent proposes it that way; there are no per-repository
  setup lists. This is my call: it keeps the approval as one list and one card.
- **`run` commands** also run in the workspace root (`cd web && npm test`).
- **Committing.** `projects.commit` / `project_commit` commit in every repository that has changes (one commit
  each, same message), or only in the repositories the `files` fall into.
- **Removing.** `removeWorktree` removes each repository's worktree, then the workspace folder. Branches go only where
  merged, as today.

## Ship (`WorkflowEngine.shipNode`) across repositories

A ship node's steps stay `commit · push · PR · CI · merge`. Each step now covers the changed repositories, and the
summary lists them, e.g. "api: MR !12 ✓ · web: PR #41 ●".

- **Changed** means the repository has commits on `task.branch` that its base doesn't, after the commit step. A
  repository without changes gets no push, no PR and no merge.
- **Per repository the options are the same as today.** A repository without a remote:
  - skips push, PR and CI;
  - merges locally if `merge` is on;
  - fails validation when `pr` or `waitCi` is on only if no changed repository has a remote. This is my call, at run
    time; the check can't be static because the changed set is only known then.
- **PR bodies** end with "Together with: <labels and links of the other PRs>". After the last PR opens, the earlier
  PRs are edited once to list the later ones. This is a new forge call, `prEdit(body)`, in github/gitlab/bitbucket.
- **CI** waits for all of them. The first red one fails the node, and the log names the repository. Rework goes to
  the code node as today, with the failing repository in the message.
- **Merge** goes in project order, only after every changed repository's CI passed (the head that passed, as today).
  If a merge fails partway through:
  - the merged repositories are marked `merged` and stay merged;
  - the node fails with "api merged (MR !12); web not merged: <why>";
  - the task stops and asks the person. It does not go to rework, because the code is not what failed. The rework
    and retry actions stay available.
  - A retry merges only what is left.
- **The tainted card** names every repository and what will happen in each.
- **Cleanup after a full merge** is per repository: delete the remote branch, then remove the worktree.

## Other computers (`flow.head`, `flow.away`)

- A node on another computer gets the code through each repository's remote, as today, one repository at a time:
  - push from the head computer;
  - on the other computer, fetch into the hub's own clone at `<root>/<project>/.mirror/<repo.path>` (beside the task
    workspaces there);
  - add a worktree at the same relative path inside that computer's workspace for the task.
- `machineNeedsRemote` becomes "every repository of the project has a remote".
  - This is my call. The alternative is moving only the repositories with remotes, which would hide code from a
    node, and a node that can't see part of the code writes wrong code.
- Hand-back, catch-up and leave loop over the repositories, and the `unsafe` keep-on-failure rule applies per
  workspace.

## Parts (the split node)

**The split turn.** When the split stage starts:

- With pinned `parts`, the parts are made at once.
- Otherwise the task's own conversation gets a turn, like a code node: the coder already knows the task. The turn's
  brief says:
  - propose parts that can be worked on at the same time without touching the same files;
  - prefer one part per repository when the change spans repositories;
  - call `workflow_split` with the parts.
- `workflow_split({ parts: [{ title, goal, repos?, agent? }] })` is a new tool for the task's agent, accepted only
  during a split node's turn and at most `max` parts.
  - One part is allowed (it means "no split needed").
  - A turn that ends without calling it fails the node. The usual rework or stop rules apply, and a split has
    nowhere earlier to rework, so the task stops and asks.

**A part** is a project task (`part: { parent, node, index }`):

- Title: "<parent title> · <part title>".
- Agent: the part's own `agent` if given, else the parent's.
- Goal: the parent's goal, then the part's goal, then a block with:
  - "You are part i of n; the others: …";
  - "Stay in your scope: <repos or what the goal says>";
  - "Your branch merges into the task's branch when every part is done".
- Branches start from the task's branches at their current heads, so work done before the split is in every part.
  - Branch name: `branchFor` of the part.
- Workflow: the split's `workflow`, run like any task's.
- Visible:
  - in the project's task list, under its parent;
  - in the parent's pipeline;
  - openable like any task: chat, pipeline, steering, stopping.
- Tainted when the parent is. A tainted part's work makes the parent tainted at the join (`flowTainted` already
  follows children; parts are added to that query).

**While parts run**, the split job is `running`, and `JobRun.parts` mirrors each part's status. The parent's own
conversation is idle.

- A part that stops and asks the person makes the split job `waiting`. The parent's status line says "part
  <title> waits for you", with a link into it.
- A part the person cancels fails the split node. The usual rules then apply: rework to the nearest code stage
  before, else stop.
- **maxParallel.** Parts count against the project's `maxParallel`, and a parent waiting at a split does not. This is
  my call: otherwise one task with 6 parts deadlocks a project limited to 3.
  - Parts beyond the limit queue like tasks do.

**The join** happens when every part has passed (its workflow finished). The engine then merges each part's branch
into the task's branch, repository by repository, in part order (`git merge --no-ff`, no hooks, on the task's
computer).

- **A clean merge** commits: "Merge part <title>".
- **A conflict** leaves the conflicted merge in the task's workspace, and the task's own conversation gets a turn:
  - "Merging part <title> into the task's branch conflicts in <files>. Resolve the conflicts so both parts' intent
    survives, then call project_commit."
  - When the turn ends, the engine checks that no unmerged paths are left; if any are, it gives one more turn, then
    stops and asks the person.
  - It then commits and goes on with the next part.
  - Conflict turns don't count as rework rounds.
- **After the merge**, each part's worktrees go and its branches are deleted (they are merged). If a part's nodes ran
  on another computer, its remote branch goes too.
- **Then the split node passes**, and the parent goes to its next stage. Typically that stage holds integration
  tests, a review of the whole change, and ship.

**Rework after the join.** The usual workflow has no code stage after the split:

[code] → [split] → [tests + review] → [ship]

Sending a red test back to the code stage before the split would redo every part's work. So a split that has already
joined is itself a rework target: `reworkStage` treats a split stage like a code stage. When rework lands on such a
split:

- the parent's own conversation gets a **fix turn on the joined code**. This is the agent that proposed the parts and
  resolved the conflicts;
- the round goes up by one, and the message carries the failure, as it does for a code node;
- then the stages after the split run again.

A new split happens only when the person asks for one in words ("разбей заново", or `project_task_flow` `rework` with
`node` set to the split). Its parts start from the current heads.

This is my call. The person's rule is "red goes back to rework"; reworking the joined code keeps that rule without
throwing away hours of the parts' work.

**A split that failed, and what the person can do with it.** Parts that passed keep their tasks and branches across
attempts, and `JobRun.parts` lasts across attempts too.

- `retry`:
  - parts that failed or were cancelled start again, as new part tasks from the current heads, with the same titles
    and goals;
  - parts that passed are kept;
  - a join that stopped on conflicts re-checks the unmerged paths and carries on where it stopped;
  - a split turn that never called `workflow_split` gets its turn again.
- `rework` to the split, in the person's words: a new split from scratch. The old parts' unjoined branches stay, as a
  cancelled task's do.
- `skip`: refused for a split, as for a running code node (`workflow.splitSkip`), because skipping would silently drop
  the parts' work.
- `finish`: as for any node, the person ends the task. Unjoined parts are cancelled, and their branches stay.

**Cancelling the parent** cancels its running parts. Their worktrees go, and their branches stay if they have
commits, like a cancelled task today.

**Cost:** the split node's cost is the sum of its parts' costs, and the parent's total includes it.

## Tools (agents) and words

- `project_create` / `project_check` report `kind: "repos"` with the list. `project_create` takes an optional `repos`
  order.
- `project_update` takes:
  - `repos`: the paths in the new merge order (it must name exactly the project's repositories);
  - `rescan: true`: for a single-repository folder that now holds several repositories; the list it finds goes on a
    card.
- `project_info` shows the repositories (path, base, remote, forge) and the loose files.
- `project_workflow_save` accepts split nodes. Its description explains split, parts and the part workflow in a few
  lines.
- `workflow_split` is new (see "Parts").
- `project_task_flow` gains nothing new. A part is a task, so its own flow actions work on its id. The parent's
  `retry` on a failed split re-runs the split.
- `project_tasks` lists parts under their parent.
- The `## Project` prompt block for a multi-repository project lists the repositories (path, branch, base) and says:
  "your workspace holds one worktree per repository; commit with project_commit (it commits each changed repository)".

## Interface (web + desktop, Graphite)

Single-repository projects look exactly as today. A multi-repository project shows a few extra things.

**Info panel.** "Repositories" lists path · base · remote/forge badge in merge order, with drag to reorder and a
line saying "merged in this order". It also lists loose files: "not changed by tasks".

**Task diff view.** It is grouped by repository. A repository without changes is collapsed to its name.

**Ship node inspector.** It has one row per repository (its PR/MR link, CI dot, merged mark), and a partial merge is
red with what is merged.

**Pipeline.** A split stage is drawn as a fan: one row per part, each row the part's own mini pipeline (stage dots)
with its title and status. Clicking a row opens the part (its task view). The step line in words reads, for
example, "Части: 2 из 3 готовы · web ждёт тебя".

**Parent chat.** When the split turn ends, the parent's chat shows a message card listing the parts, each with an
"Открыть" button. The person can open a part, stop the split, or tell the agent in words to change the parts before
they start.

- A gate stage before the split is the way to make a split wait for the person; the split itself never waits.
- This is my call: the default is autonomy, and a gate already expresses "ask me first".

**Builder.** Split is a node kind in the node palette ("Разбить на части"). Its inspector has:

- the part workflow (a picker of the project's workflows without ship);
- pinned parts (an optional list of title/goal/repos);
- max.

As everywhere, all of this can also be said in words.

**iOS** shows parts as ordinary tasks and the split stage as a plain stage line. The app must keep working. A UI for
the fan is not part of this work.

## Delivery in two steps

The work ships as two PRs, each releasable on its own:

1. **Projects of many repositories.** Detection, `repos`, workspace, commit, ship across repositories, other
   computers, Info, diff, tools, docs.
2. **Parts.** The split node, `workflow_split`, part tasks, join, fan UI, template, docs.

Parts work in single-repository projects too, so step 2 doesn't need multi-repository projects to be useful. It does
build on step 1's workspace code, so the order matters.

Both go in as 0.3.x patch releases, as features did through 0.2.x. This is my call.

## Left to the builder

- **The exact scan exclusions and limits** (depth 3 and 50 repositories are starting values).
- **Whether brain sandboxes already let a task read the project folder's loose files**, or whether their path needs
  adding to the read list (`denyRead` only lists private dirs today, so probably yes).
- **How the fan lays out** with more than 3 parts on a narrow window.
- **`.git/info/exclude` handling** for nested repositories the root repository does not ignore.
- **How the part brief words its scope**, and how the conflict-turn prompt is worded.
- **Test strategy:**
  - real git in `tmpdir()` for scan, workspace, commit, join and conflicts;
  - the fake brain for split turns (a new directive that calls `workflow_split`, like `LINGER`);
  - the existing forge fakes for ship across repositories.
