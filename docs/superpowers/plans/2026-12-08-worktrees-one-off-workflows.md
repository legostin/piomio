# Worktrees only for writing, and one-off workflows — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A project task gets a branch, worktree and setup only when its workflow reaches a stage that writes, and a task can go through stages composed for it alone.

**Architecture:**
- **Shared (`packages/shared/src/workflows.ts`):**
  - one predicate that decides whether a stage needs the task's worktree;
  - a new `workspace` field on agent nodes;
  - the id `"once"` for an inline workflow.
- **Runner (`packages/core/src/runner.ts`):**
  - makes the worktree at start only when the first stage needs it;
  - opens the project folder read-only to a session that has no worktree.
- **Workflow engine (`packages/core/src/projects/workflow.ts`):** asks the runner for the worktree when a later stage needs it, the way it already waits for code to move (`f.moving`).
- **`project_task_create`:** takes inline `stages`, behind a card.
- **Web:** the task page labels such a run and saves it to the project.

**Tech Stack:** Node ≥ 24 TypeScript (type stripping, `.ts` imports), vitest, React (packages/web), en/ru catalogs.

**Spec:** `docs/superpowers/specs/2026-12-08-review-page-design.md` — Part 1, Part 2, and "Settled after the builder check" item 5. Part 3 (the review page) is a separate plan.

## Global Constraints

- **Imports:** local files take the `.ts` extension, and types come in through `import type`. Only erasable syntax: no enums, no parameter properties.
- **User-facing strings** go through the catalogs:
  - web: `packages/web/src/i18n/{en,ru}.ts`;
  - core: `packages/core/src/locales/{en,ru}.ts`.

  Parity is checked by `packages/core/test/i18n.test.ts` and `packages/web/src/i18n/i18n.test.ts`.
- **Text for the model** (tool descriptions, prompts, tool results) is English.
- **Docs** in `docs/guide/{en,ru}/` change in both languages in the same commit as the behaviour.
- **Saved workflows keep their meaning:** an `agent` node without `workspace` writes, as today.
- **Quick (code first) is unchanged:** the worktree is made at start, as today.
- **Commits** end with `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.

## Rulings made while planning (deviations from the spec's letter)

- **The one-off workflow card is a yes/no card** (the hub's approval card), not three buttons:
  - yes runs;
  - no comes back to the agent as "the person wants changes: ask what to change".
  - **"Save to project"** is a button on the task's page, and saving can also be asked for in words (`project_workflow_save`).
  - Why: approvals are yes/no everywhere (web, desktop, iOS, push). A third button would be a new kind of card for one tool.
  - Cost if wrong: the person saves from the task page instead of the card.
- **`stages` lives on `project_task_create` only.** `task_delegate` with `project` keeps a saved workflow's name, and its description points to `project_task_create` for one-off stages.
  - Why: `task_delegate`'s project path is synchronous and has no card.
  - Cost: an agent needs one more tool name.
- **A node on another computer still needs the worktree:** its code travels there through the remote. So "reading without a worktree" happens on the project's own computer only.
  - Why: `move()` pushes from the worktree.
  - Cost: a reading node placed on another computer still makes a worktree.

## Review Focus

1. **Cancel or finish a task that never got a worktree.** It ends cleanly: no `dropWorktree` error, no `leave` error, no branch left behind.
2. **A writing stage whose worktree fails to be made** (setup refused, path gone). The stage's nodes turn red with the reason. The task stops and asks the person; it does not hang in "preparing".
3. **A hub restart while a task waits for its worktree** (`f.preparing` set). `resume()` makes it again; it is not stuck.
4. **A stage task (review/agent node) of a task without a worktree** never makes one of its own. It reads the project folder.
5. **A one-off workflow that breaks the rules** (two writers in a stage, ship without remote, empty stage). The problems come back to the agent before any card or task.

---

### Task 1: Shared contracts — `workspace`, `stageNeedsWorktree`, `ONCE_WORKFLOW_ID`, research template

**Files:**
- Modify: `packages/shared/src/workflows.ts` (WorkflowNode, after `nodeThinks`, near `QUICK_WORKFLOW`)
- Modify: `packages/shared/src/workflow-templates.ts` (research node)
- Modify: `packages/core/src/projects/index.ts` (`cleanWorkflow` keeps `workspace`)
- Test: `packages/shared/test/workflows.test.ts`, `packages/core/test/projects.test.ts` (or wherever `cleanWorkflow` is tested — `grep -rn cleanWorkflow packages/core/test`)

**Interfaces:**
- Produces:
  - `WorkflowNode.workspace?: "read" | "write"` (agent nodes; ignored on other kinds).
  - `export function nodeNeedsWorktree(n: WorkflowNode): boolean`. True for `code`, `run`, `ship`, and for `agent` unless `workspace === "read"`. False for `review` and `gate`.
  - `export function stageNeedsWorktree(stage: WorkflowStage, elsewhere: (n: WorkflowNode) => boolean): boolean`. True when some node needs the worktree, or when some non-gate node runs elsewhere (`elsewhere(n)`).
  - `export const ONCE_WORKFLOW_ID = "once"`.

- [ ] **Step 1: Write the failing tests** in `packages/shared/test/workflows.test.ts`:

```ts
describe("which stages need the task's worktree", () => {
  const stage = (...nodes: WorkflowNode[]): WorkflowStage => ({ id: "s", nodes });
  const no = () => false;
  it("code, run and ship write; an agent writes unless it only reads; review and gate do not", () => {
    expect(stageNeedsWorktree(stage({ id: "c", kind: "code" }), no)).toBe(true);
    expect(stageNeedsWorktree(stage({ id: "r", kind: "run", commands: ["t"] }), no)).toBe(true);
    expect(stageNeedsWorktree(stage({ id: "s", kind: "ship" }), no)).toBe(true);
    expect(stageNeedsWorktree(stage({ id: "a", kind: "agent" }), no)).toBe(true);
    expect(stageNeedsWorktree(stage({ id: "a", kind: "agent", workspace: "read" }), no)).toBe(false);
    expect(stageNeedsWorktree(stage({ id: "v", kind: "review" }, { id: "g", kind: "gate" }), no)).toBe(false);
  });
  it("a reading node on another computer needs it (its code travels there)", () => {
    expect(stageNeedsWorktree(stage({ id: "a", kind: "agent", workspace: "read", machine: "box" }), (n) => n.machine === "box")).toBe(true);
    expect(stageNeedsWorktree(stage({ id: "g", kind: "gate", machine: "box" }), () => true)).toBe(false);
  });
  it("the research template only reads", () => {
    const w = workflowTemplate("research", { remote: true, run: [] } as any);
    expect(w.stages[0].nodes[0].workspace).toBe("read");
  });
});
```

Also add a `cleanWorkflow` test that `workspace: "read"` survives and `workspace: "bogus"` is dropped.

- [ ] **Step 2: Run** `npx vitest run packages/shared/test/workflows.test.ts`. Expected: FAIL (`stageNeedsWorktree` is not exported).

- [ ] **Step 3: Implement.**
  - Add the field and the three exports above.
  - Set `workspace: "read"` on the research template's node.
  - In `cleanWorkflow` keep `workspace` only when it is `"read"` or `"write"`.
  - Check `workflowTemplate`'s real signature and the context type it takes, and adjust the test's call to it.

- [ ] **Step 4: Run** the tests from Step 2 plus `npx vitest run packages/core/test/projects.test.ts`. Expected: PASS.

- [ ] **Step 5: Commit** `feat(workflows): a node says whether it writes; which stages need the worktree`.

### Task 2: Start without a worktree; read the project folder

**Files:**
- Modify: `packages/core/src/runner.ts`:
  - task start (the `if (fresh.projectId && !fresh.worktree)` block, ~line 1514);
  - `openSession` folders (~line 2785);
  - `projectPrompt` (~line 1283).
- Modify: `packages/core/src/prompt.ts` (`projectBlock`: a reading variant)
- Modify: `packages/core/src/projects/tools.ts` (`project_commit` refusal)
- Test: `packages/core/test/project-workflow.test.ts`

**Interfaces:**
- Consumes: `stageNeedsWorktree`, `nodeNeedsWorktree` (Task 1).
- Produces:
  - `PromptContext["project"].reading?: true`, set when the task has no worktree;
  - `projectPrompt` passes `worktree: ""` plus `reading: true`.

- [ ] **Step 1: Write the failing tests** in `project-workflow.test.ts` (same hub as the file's other tests).
  - **Test 1:**
    - Save the workflow `{ name: "Look", maxRounds: 3, stages: [{ id: "look", nodes: [{ id: "look", kind: "agent", workspace: "read", prompt: "PROMPT?" }] }] }`.
    - Create a task with it (`hub.runner.createTask({... flow: hub.runner.flows.runFor(project, "Look") })`).
    - Wait until it ends.
    - Assert:
      - `task(t.id).worktree` and `.branch` are undefined;
      - `git(site.dir, "worktree", "list").split("\n").length` is unchanged from before the task;
      - `git(site.dir, "branch", "--list", "piomio/*")` has no branch for it;
      - the node's child task's prompt (the fake brain answers `PROMPT?` with its instructions, so read the child conversation's last assistant message) contains `"read-only"` and `site.dir`.
  - **Test 2:**
    - Saved workflow `Quick`, a task with goal `"hello"`.
    - Assert a worktree exists before its first turn, as today. This is the regression guard for "Quick is unchanged".
  - **Test 3:**
    - Inside a reading task's node, `project_commit` (via `CALL project_commit {"message":"x"}` as the node's prompt) answers with text containing `"reads"` and is an error.

- [ ] **Step 2: Run** `npx vitest run packages/core/test/project-workflow.test.ts -t "read"`. Expected: FAIL (a worktree is made at start).

- [ ] **Step 3: Implement.**
  - **Task start:** make the worktree only when `fresh.kind !== "stage"` and either:
    - the flow is missing, or
    - `stageNeedsWorktree(flow.stages[flow.at], n => projects.nodeMachine(project, n.machine) !== project.machine)`.
  - **A session of a project task (or a stage task of one) with no worktree:**
    - add `{ name: project.name, path: project.path, machine: project.machine, access: "read", note: "the project's folder as it is now: read only" }` to the session's folders (the `folders` list fed to `localFolders` / the node);
    - pass `reading: true` to the prompt.
  - **`projectBlock` with `reading`:** replace the worktree sentence with English text that says:
    - the agent reads the project's folder `<path>` as it is now, on whatever branch is checked out there, which is not a copy;
    - it must not write there; commands that write (builds, installs) are unavailable, so it says what should be run;
    - a later writing stage gets its own worktree.
  - **`project_commit` with `task.projectId && !task.worktree`:** answer as an error: `"This stage only reads: it has no worktree to commit in. A later stage that writes gets one."`

- [ ] **Step 4: Run** `npx vitest run packages/core/test/project-workflow.test.ts packages/core/test/project-tasks.test.ts packages/core/test/project-tools.test.ts`. Expected: PASS.

- [ ] **Step 5: Commit** `feat(projects): a task that only reads gets no worktree and reads the project folder`.

### Task 3: The worktree arrives with the first writing stage

**Files:**
- Modify: `packages/core/src/projects/workflow.ts`:
  - `FlowHost`;
  - `startStage` (~line 383);
  - `resume`;
  - the review node's launch.
- Modify: `packages/shared/src/workflows.ts` (`WorkflowRun.preparing?: boolean`)
- Modify: `packages/core/src/runner.ts`:
  - pull the worktree-making block of task start into `private async makeWorkspace(task: Task): Promise<{ task: Task; setupNote?: string }>` (throws on failure);
  - wire `prepareWorkspace` in the `WorkflowEngine` host.
- Modify: `packages/core/src/locales/{en,ru}.ts` (`workflow.preparing`, `workflow.nothingToReview`)
- Test: `packages/core/test/project-workflow.test.ts`

**Interfaces:**
- Consumes: `stageNeedsWorktree` (Task 1), `makeWorkspace` (this task).
- Produces:
  - `FlowHost.prepareWorkspace(task: Task): Promise<Task>`. It resolves with the task holding `worktree` / `branch` / `repos`. It runs the setup and posts the setup note into the task's conversation as a system message. When the task's own conversation already has assistant turns, it closes its open sessions' resume tokens (`store.updateSession(id, { resumeToken: null })` for rows of that conversation), so the next turn starts fresh with the continuity recap.
  - `WorkflowRun.preparing?: boolean`: set while the worktree is being made.

- [ ] **Step 1: Write the failing tests.**
  - **Test 1:**
    - Workflow `{ stages: [{ id: "look", nodes: [{ id: "look", kind: "agent", workspace: "read" }] }, { id: "code", nodes: [{ id: "code", kind: "code" }] }] }`.
    - Assert:
      - while the look stage runs, `task.worktree` is undefined;
      - when the code job is `running`, `task.worktree` exists and `existsSync(task.worktree)`;
      - the project's setup (set `project.setup = ["echo set > .setup-ran"]` and approve it, as other tests in the file do, if any; otherwise assert on `existsSync(join(worktree, ...))` of the worktree itself) ran once;
      - the task ends `done`.
  - **Test 2:**
    - Workflow `look(read) → review`.
    - The review job ends `passed` with summary `"Nothing changed to review"` (en catalog).
    - The task never gets a worktree.
  - **Test 3 (Review Focus 2):**
    - Workflow `look(read) → code` on a project whose path is made unreadable for worktrees before the code stage. For example, `hub.projects.update` its path to a missing folder after the look stage starts.
    - The code job ends `failed` with a summary; `task.flow.stopped` is set; `preparing` is cleared.
  - **Test 5 (Review Focus 3):** a restart while the worktree is being made.
    - Set up a task at the code stage of `look(read) → code` whose flow has `preparing: true` and no worktree: write the flow with `hub.store.updateTask`, as a restart would leave it.
    - Call `hub.runner.flows.resume()` (or the engine's resume entry the hub start uses: `grep -n "resume(" packages/core/src/projects/workflow.ts`).
    - The task gets its worktree and the code job runs.
  - **Test 4 (Review Focus 1):**
    - Cancel a reading task mid-stage; it ends `cancelled` with no error in the hub log.
    - `hub.runner.flows.act(id, "finish")` on another reading task ends it `done`.

- [ ] **Step 2: Run** `npx vitest run packages/core/test/project-workflow.test.ts -t "worktree"`. Expected: FAIL.

- [ ] **Step 3: Implement.**
  - **`startStage`:** after the jobs are set, if the task has no worktree and the stage needs one (same `elsewhere` as Task 2, via `this.machineOf`):
    - set `f.preparing = true` and give the non-gate nodes the summary `t("workflow.preparing")`;
    - save, then `void this.prepare(taskId, start, o)` and return.
  - **`prepare`:**
    - awaits `h.prepareWorkspace`;
    - under the lock, checks the task is still at that stage and not cancelled;
    - clears `preparing`, then continues exactly as `startStage` would after its own save: the move check, then `launch`.
    - On a throw, it turns the started nodes `failed` with the error's first line and stops the task, as `move()` does on failure.
  - **`owns()`:** returns true while `f.preparing`.
  - **`resume()`:** treats a task with `preparing` like one with `moving`: runs `prepare` again.
  - **A `review` node launched with no worktree** passes at once with `t("workflow.nothingToReview")`.
  - **Catalogs (en/ru):**
    - `workflow.preparing`: "Preparing the task's worktree" / "Готовлю рабочую копию задачи";
    - `workflow.nothingToReview`: "Nothing changed to review" / "Нечего проверять: изменений нет".

- [ ] **Step 4: Run** `npx vitest run packages/core/test/project-workflow.test.ts packages/core/test/project-tasks.test.ts packages/core/test/task-thread.test.ts packages/core/test/i18n.test.ts`. Expected: PASS.

- [ ] **Step 5: Commit** `feat(workflows): the worktree comes with the first stage that writes`.

### Task 4: The draft assistant and the agents' prompt know about reading

**Files:**
- Modify: `packages/core/src/projects/draft.ts` (`WORKFLOW_GUIDE` and the draft's schema text)
- Modify: `packages/core/src/prompt.ts`: the block that tells a dialog agent how to start project tasks. Find it with `grep -n "project_task_create" packages/core/src/prompt.ts`.
- Test: `packages/core/test/continuity.test.ts` (where the Project block tests live) or the draft's test file (`grep -rln draftWorkflow packages/core/test`)

- [ ] **Step 1: Write the failing tests.**
  - `WORKFLOW_GUIDE` contains `workspace` and `"read"`.
  - The dialog agent's prompt with a project contains `"only reads"`. Pin the sentence below.

- [ ] **Step 2: Run** them. Expected: FAIL.

- [ ] **Step 3: Implement.**
  - In `WORKFLOW_GUIDE`, add the sentence: `An agent node that only reads (research, analysis, a plan, a test plan) gets workspace: "read": it reads the project's folder and gets no worktree; one that writes (docs, a migration) leaves it out.`
  - In the dialog prompt's project lines, add: `A task that only reads (research, a question about the code, a plan) goes through a workflow whose stages only read — the project's research workflow, or stages of its own (project_task_create's stages): it then gets no branch or worktree.`

- [ ] **Step 4: Run** the tests. Expected: PASS.

- [ ] **Step 5: Commit** `feat(projects): agents pick a reading workflow for work that only reads`.

### Task 5: One-off workflows in `project_task_create`

**Files:**
- Modify: `packages/core/src/projects/tools.ts` (`project_task_create`, `startProjectTask`)
- Modify: `packages/core/src/projects/workflow.ts` (`runInline(p: Project, w: unknown): WorkflowRun | { error: string }` next to `runFor`)
- Modify: `packages/core/src/locales/{en,ru}.ts` (`projects.onceApproval`)
- Modify: `packages/core/src/tools/core-tools.ts` (`task_delegate`'s `workflow` description points to `project_task_create`'s `stages`)
- Test: `packages/core/test/project-tools.test.ts`

**Interfaces:**
- Consumes: `ONCE_WORKFLOW_ID`, `cleanWorkflow`, `validateWorkflow`, `problemsText`, `startRun`, `pipelineLine`.
- Produces:
  - `WorkflowEngine.runInline(p, { name?, maxRounds?, stages }): WorkflowRun | { error: string }`. The id is `ONCE_WORKFLOW_ID`, the default name is `"For this task"`, and the default `maxRounds` is 3.
  - `startProjectTask` takes `stages?: unknown; name?: string; maxRounds?: number`. With `stages` it uses `runInline` instead of `runFor`.

- [ ] **Step 1: Write the failing test** `"project_task_create with stages: problems first, a card with the pipeline, the person's words start it at once"`:

```ts
const dir = repo("once");
await hub.projects.create({ name: "Once", machine: "local", path: dir });
const broken = await call("project_task_create", { project: "Once", goal: "x", stages: [{ id: "a", nodes: [{ id: "c1", kind: "code" }, { id: "c2", kind: "code" }] }] });
expect(broken.isError).toBe(true);
expect(textOf(broken)).toMatch(/fix these/);
const stages = [{ id: "look", nodes: [{ id: "look", kind: "agent", workspace: "read" }] }, { id: "code", nodes: [{ id: "code", kind: "code" }] }];
const asking = call("project_task_create", { project: "Once", goal: "Look then fix", stages });
const card = await until(() => pending("project_task_create"), "the one-off card");
expect(card.summary).toContain("look → code");
hub.approvals.resolve(card.id, "approve", { via: "web" });
const made = textOf(await asking);
expect(made).toContain("Task created");
const id = /Task created: (t_\S+)/.exec(made)![1];
expect(hub.store.getTask(id)!.flow).toMatchObject({ workflowId: "once", name: "For this task" });
// Asked in the person's own words: no card.
const conv = hub.store.agentConversation("assistant").id;
hub.store.addMessage({ conversationId: conv, role: "user", parts: [{ type: "text", text: "сначала посмотри код, потом поправь" }], status: "complete" });
const direct = await call("project_task_create", { project: "Once", goal: "y", stages, asked: "сначала посмотри код, потом поправь" });
expect(textOf(direct)).toContain("Task created");
// Declined: the agent is told to ask what to change.
const declining = call("project_task_create", { project: "Once", goal: "z", stages });
hub.approvals.resolve((await until(() => pending("project_task_create"), "card")).id, "deny", { via: "web" });
expect(textOf(await declining)).toMatch(/ask what to change/i);
```

Check `approvals.resolve`'s exact deny verb in `approvals.ts` and adjust the test's call.

- [ ] **Step 2: Run** `npx vitest run packages/core/test/project-tools.test.ts -t "stages"`. Expected: FAIL.

- [ ] **Step 3: Implement.**
  - **Schema:** add `stages`, `name` and `asked` to `project_task_create`'s input schema. The description says: stages for this task alone, when no saved workflow fits (only reading, an extra check of the person's); the same shape as `project_workflow_save`'s stages.
  - **With `stages`:**
    1. `runInline`. Problems come back as `Not started — fix these and call again: …`.
    2. Then, unless `ctx.approved` or `personAsked(…, i.asked)`, a card (tool name `project_task_create`, so add it to `PROJECT_CARD_TOOLS`) whose summary is `projects.onceApproval` with `{ project, title, pipeline }`:
       - en: `Start “{title}” on {project} through stages for this task only: {pipeline}`;
       - ru: `Запустить «{title}» в {project} по этапам только для этой задачи: {pipeline}`.
    3. Approved: start. Timeout: `waits(…)`. Declined: `"The person did not start it: ask what to change in the stages, then call again."`.
  - **Without `stages`:** unchanged.

- [ ] **Step 4: Run** `npx vitest run packages/core/test/project-tools.test.ts packages/core/test/i18n.test.ts`. Expected: PASS.

- [ ] **Step 5: Commit** `feat(projects): a task can go through stages of its own`.

### Task 6: The task page labels a one-off run and saves it to the project

**Files:**
- Modify: `packages/web/src/pages/projects/workflows/FlowPanel.tsx` (`FlowStrip` header)
- Create: `packages/web/src/lib/once-workflow.ts` — `onceToSave(run: WorkflowRun): { name: string; maxRounds: number; stages: WorkflowStage[] }` (stages without job state; name from run).
- Test: `packages/web/src/lib/once-workflow.test.ts`
- Modify: `packages/web/src/i18n/{en,ru}.ts` (`flow.once`, `flow.saveOnce`, `flow.savedOnce`)

**Interfaces:**
- Consumes: `ONCE_WORKFLOW_ID` (Task 1), `POST /api/projects/:id/workflows` (existing; body is a workflow).
- Produces: nothing for later tasks.

- [ ] **Step 1: Write the failing test.** `onceToSave` returns `{ name, maxRounds, stages }` equal to the run's (deep-equal, no `jobs`, `at` or `round`). A run whose `workflowId !== "once"` is not passed to it (the caller checks).
- [ ] **Step 2: Run** `npx vitest run packages/web/src/lib/once-workflow.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement.**
  - In the `FlowStrip` header, when `run.workflowId === ONCE_WORKFLOW_ID`, show a muted `t("flow.once")` after the name and a small text button `t("flow.saveOnce")`. It posts `onceToSave(run)` to the project's workflows endpoint through the web's existing API client (find how `WorkflowBuilder.tsx` saves). On success it shows `t("flow.savedOnce")` in place of the button.
  - Catalogs:
    - en: `flow.once` "for this task only", `flow.saveOnce` "Save to project", `flow.savedOnce` "Saved to the project".
    - ru: "только для этой задачи", "Сохранить в проект", "Сохранено в проект".
- [ ] **Step 4: Run** `npx vitest run packages/web/src/lib/once-workflow.test.ts packages/web/src/i18n/i18n.test.ts && npm run typecheck`. Expected: PASS, typecheck clean.
- [ ] **Step 5: Commit** `feat(web): a one-off workflow on the task page, and saving it to the project`.

### Task 7: Docs and the whole suite

**Files:**
- Modify: `docs/guide/en/workflows.md`, `docs/guide/ru/workflows.md`, `docs/guide/en/projects.md`, `docs/guide/ru/projects.md`

- [ ] **Step 1: Write the docs.**
  - Workflows page:
    - an agent node that only reads (the research template) gets no worktree;
    - the worktree and the setup come with the first stage that writes;
    - a reading stage reads the project folder as it is, and cannot run builds;
    - stages for one task: the agent offers them on a card (or starts at once when you asked for exactly that); the task page labels them "for this task only" and has **Save to project**.
  - Projects page: a task that only reads leaves no branch.
  - Both languages.
- [ ] **Step 2: Run** `npm run typecheck`, then `npm test > "$WS/suite.log" 2>&1; tail -20 "$WS/suite.log"` (`$WS` = the plan's workspace directory from `sdd-workspace`). Expected: typecheck clean; all test files pass.
- [ ] **Step 3: Commit** `docs: worktrees only for writing stages, and stages for one task`.
