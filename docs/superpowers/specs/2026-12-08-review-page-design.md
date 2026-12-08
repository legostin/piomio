# The review page, worktrees only for writing, and one-off workflows — design

Status: draft for the person's approval (2026-12-08). Builds on `2026-12-06-project-workflows-design.md` (0.3
workflows) and `2026-12-07-parts-and-multi-repo-design.md` (projects of many repositories). Parts (parallel chains,
plan 2 of that spec) come after this.

## Intent

The person runs real work through project workflows now (the "space" project: a Kolesa task goes research → code →
review → push → test plan → QA tools → Jira → CI → PR comments). Three things got in the way. In their words:

1. **The review.** "нужно на этапе воркфлоу когда нужен апрув человека и в конце любой задачи — чтобы он поддерживал
   богатый вариант с блоками, чтобы я мог прям чекбоксы ставить и комментировать каждый пункт. чтобы мне прям туда
   файлы и артефакты могли поступать и так далее — все что нужно для эффективной проверки на одной странице. под
   капотом сборка инфы через агент для этой страницы."
   A gate today is a status ("waits for you") and three buttons. To check the work, the person has to read the task's
   chat, open the diff somewhere else and find the files. They want one page with everything needed to check the work,
   item by item, and their marks go straight back to the agent. The bar is high: "здесь прям супер круто должно
   будет".
2. **Worktrees.** "нужно чтобы было умное понимание когда нужно использовать ворктри и когда нет. — зачем при
   исследовании создавать ворктри". Every project task gets a branch, a worktree and the project's setup (often a
   heavy `npm ci`) before its first turn, even when it only reads.
3. **One-off workflows.** "одноразовые флоу для задач — при необходимости может создаваться временный воркфлоу под
   конкретные задачи". Today a task goes through one of the project's saved workflows, or Quick (code only).

### What the person decided (2026-12-08)

- After the marks: **"Агент дорабатывает"**. The unmarked items and the comments go back to the agent as rework.
- Layout: **B, list + view**. Items on the left, the selected item's evidence large on the right (mockup in the
  conversation: `.superpowers/brainstorm/…/review-layout.html`, not committed).
- Where it appears: **"Где есть что проверять"**. Not on routine tasks (a morning summary, traffic), only where there
  is something to check.
- Scope: **"это скорее про задачи в проектах"**. Project tasks only.
- No decision blocks on the page: **"Выборы кнопками у нас и так в диалогах есть"**. Questions with options stay in
  the chat.
- Approach: **3, a review form of our own, with agent pages as one kind of evidence** (Approaches below).

My calls, proposed in the conversation and not objected to:
- **Order:** worktrees, then one-off workflows, then the review page; parts after.
- **One-off workflow cards:** a card with "Run · Change · Save to project".
- **Reviews are kept:** a review stays with the task after it is answered.

## Goals

- **One review page per check.** It holds what is needed to accept or send back the work: what was done, item by
  item, and the evidence for each item. Evidence covers the diff, run output, CI, files, pictures, agent pages and
  links.
- **Facts come from the hub.** The agent names what to look at, and the hub fills in what it can check itself: the
  diff, a run's output, CI, commits. The page tells facts from the agent's words.
- **Marks are precise.** A tick accepts an item. A comment says what to change in it. "Send back" gives the agent
  exactly the unaccepted items with the comments.
- **The next round shows what changed.** Each earlier comment appears with the agent's answer to it, so the person
  re-checks only that.
- **No worktree until the work writes.** A task that only reads gets no branch, no worktree and no setup.
- **One-off workflows.** A task can go through stages composed for it alone, and the person can save them to the
  project.

## Non-goals

- **Decision blocks** (choose A or B) on the page: choices stay in the chat.
- **Reviews outside projects.**
- **The full page on iOS:** iOS has no projects or workflows yet. The chat card works there (accept all, or answer in
  words). The page comes with projects on iOS, as separate work.
- **Parts (parallel chains):** the next plan.

## Anti-goals (a failure even if it works)

- **A page that lies.** Green tests, a diff or CI the agent wrote itself are presented as facts.
- **A page that is the only way.** Interface law: whatever the page does, the chat does too. Accepting, sending back
  and commenting in words work in the task's chat and in the dialog the task came from.
- **Noise.** A review on every task, or a review the person has to fill in before anything moves when nothing needs
  checking.
- **Lost context.** When a worktree appears mid-task, the agent must not forget what it learnt while reading.

## Constraints

- Contracts change deliberately: `packages/shared/src/workflows.ts` (node and job types) and
  `packages/shared/src/types.ts`.
- Every user-facing string goes in the en/ru catalogs. Docs change in both languages in the same commit
  (`docs/guide/{en,ru}/workflows.md`, `projects.md`, and `tasks.md` where it applies).
- Text for the model (tool descriptions, prompts, rework text) is English.
- A new table is replicated like the others (replica triggers) and needs a migration. The migration tests listed in
  memory (group, team, task-routing, notifications schema-rewind tests) must keep passing.
- The cluster: a project on another computer, and nodes on other computers (`flow.away`), keep working.
- Security:
  - evidence paths stay inside the task's worktree(s) and the agent's library;
  - agent pages render in the existing sandboxed page viewer;
  - links follow the link-card rules;
  - a tainted task's page carries the existing taint warning.

## Approaches (decided)

1. **A review form of our own.** The agent hands in a structure through a tool. The hub fills the facts. Web and
   desktop draw it.
   - For: fast, the same everywhere, one tool call, facts the hub checked, precise feedback.
   - Against: a fixed set of blocks; a new kind of block is our work.
2. **The agent writes the whole page** (TSX on pages-kit).
   - For: any layout.
   - Against: a page-writing turn per review, a different look every time, and a two-way channel for marks out of
     the sandbox. It is heavier on iOS, and its "facts" are the agent's own text.
3. **1 plus embedding (chosen).** The frame and the items come from 1. An agent page from the library can be one
   item's evidence (a dashboard, a chart, a report). This gives richness where it is needed without losing the facts.

## Part 1 — A worktree only when the work writes

**Today:** `runner.ts` makes the branch, the worktree(s) and runs the project's setup before a project task's first
turn (`prepareWorktree`, around line 1514). Everything in a project task works in that worktree.

**New.**
- **A node knows whether it writes.**
  - `code`, `run` and `ship` nodes write.
  - A `review` node reads the change: by then a worktree exists, because something wrote before it. If nothing wrote,
    there is nothing to review, and the node passes with "nothing changed".
  - A `gate` neither reads nor writes.
  - An `agent` node gets a new field, `workspace?: "read" | "write"`:
    - absent means `"write"`, as today, so saved workflows behave as they did;
    - the research template sets `"read"`;
    - the workflow draft assistant (`projects/draft.ts`) sets it from the node's job: research, analysis, a plan or a
      test plan reads; docs or a migration writes.
- **The worktree comes with the first writing stage.**
  - A task starts with no branch and no worktree when its first stage does not write.
  - The hub makes them (with the setup) when the task reaches a stage that has a writing node, or at start when the
    first stage writes (Quick: code first, so as today).
  - A task whose stages never write ends with no branch at all.
- **Reading without a worktree.** The reading agent works in the project folder as it is, read-only:
  - Sandboxed brains get the project folder as a read-only folder, and the agent's own folder stays writable for notes
    and files.
  - The prompt's Project block says what it is:
    - the folder as it is now, on the branch checked out there, which is not a copy;
    - do not write there;
    - commands that write (builds, installs) are not available, so say in the result what should be run.
  - For a project of many repositories it is the same, at the folder.
  - A node on another computer reads the project folder there (or the hub's clone there for a project elsewhere,
    as `awayPrepare` does today, without a worktree).
  - An agent with the "unrestricted" policy has no sandbox: there it is the prompt's rule only. (Calls on what to
    enforce are the builder's.)
- **The task's own session moves.** The task's own agent may have read in the project folder before the worktree came.
  Its session changes folder then, and CLI brains cannot resume a session in another folder. The hub starts a fresh
  brain session in the worktree with the continuity recap (`continuity.ts`), so the agent carries on knowing what it
  read. Node tasks are new tasks anyway.
- **What shows:**
  - A task without a worktree shows no branch on its row (as now when the line is empty).
  - Cancelling it drops nothing.
  - `project_commit` in a reading stage refuses with a clear text: this stage reads, and the next writing stage gets
    the worktree.
- **The prompt of the agent that creates tasks** says that a task that only reads should go through a reading
  workflow: the research template, or a one-off one (Part 2). That is where the "smart understanding" lives:
  - the agent who starts the task picks how it works;
  - the hub makes a worktree only when a stage writes.

## Part 2 — One-off workflows

**Today:**
- A task carries its own copy of its workflow (`Task.flow: WorkflowRun`, taken at start by `runFor`).
- `project_task_create` and `task_delegate` with `project` take a saved workflow's name.

**New.**
- **The tools take an inline workflow.** `project_task_create` (and `task_delegate` with `project`) take
  `stages`, plus optional `name` and `maxRounds`, instead of `workflow`. The stages are checked by `validateWorkflow`.
  The flow is built as `runFor` builds a saved one, with `workflowId: "once"`.
- **The card.**
  - **From a dialog with the person:** a one-off workflow is shown on a card before the task starts. The card shows the
    pipeline line and has **Run**, **Change** and **Save to project**:
    - **Run** starts the task.
    - **Change** asks what to change, and the agent edits the stages in the chat. The workflow builder opens as the
      second way.
    - **Save to project** goes through the existing `project_workflow_save` card and then runs.
  - **From a trigger or another task, with no person in the conversation:** it runs without a card.
- **The task's page** shows the pipeline as for any task, labelled "for this task only", with **Save to project**.
- **The prompts:**
  - The task-creating agent's prompt says when to compose stages: no saved workflow fits, the task only reads, or the
    person asked for a check that no saved workflow has.
  - The prompt names the node kinds briefly.
  - The draft assistant can write the stages from words, as it writes saved workflows.

## Part 3 — The review page

### What a review is

A **review** is what the person checks at one moment of one task. It is stored in a table of its own (`reviews`) and
replicated. A job or task points at it by id: marks change often, and the flow row stays small.

```
Review {
  id; taskId; nodeId?             // the gate it belongs to; none for an end-of-task review
  round                            // the workflow's round when it was made
  summary                          // the agent's short account: what was done
  doubts?                          // what the agent is not sure of, said plainly (shown first)
  items: ReviewItem[]
  answers?: { itemId; text }[]    // the agent's answers to the previous round's comments
  status: "open" | "accepted" | "sent_back"
  note?                            // the person's comment on the whole
  createdAt; answeredAt?; by?
}
ReviewItem {
  id; title; detail?               // the agent's words
  evidence: Evidence[]
  ok?: boolean                     // the person's tick
  comment?: string                 // the person's comment
  prev?: { comment; answer? }      // the previous round's comment on the same item and the agent's answer
}
Evidence =
  | { kind: "diff"; repo?; path?; }          // hub: the task branch against its base, one file or the repo
  | { kind: "commits"; repo? }               // hub
  | { kind: "run"; nodeId }                  // hub: a run node's command output this round
  | { kind: "ci"; repo? }                    // hub: the PR's checks
  | { kind: "pr"; repo? }                    // hub: the PR link and state
  | { kind: "file"; path }                   // hub reads it from the worktree: text, Markdown, a picture
  | { kind: "attachment"; id }               // an item of the agent's library: a file, a picture, an agent page
  | { kind: "link"; url; label? }            // shown with the link-card rules
  | { kind: "note"; text }                   // the agent's words, shown as such
```

The exact field names are the builder's. The split between hub facts and agent words is not.

### Who makes it, and when

- **At a gate.**
  - When a gate starts, the hub asks for one turn: prepare the review. It asks **the agent that did the work**, which
    knows what to point at (see "Settled after the builder check" for flows without a code node).
  - It calls the new tool `review_submit { summary, doubts?, items[], answers? }`.
  - The hub checks every reference: paths in the worktree, node ids, library ids. It drops what does not resolve and
    says so in the tool result.
  - The gate waits with the page.
- **A review that does not come does not block.** If the agent does not submit within its turn, or its brain is gone,
  the gate still waits, with a page the hub builds from facts alone:
  - the diff per repository;
  - the run outputs;
  - CI and PRs.
- **At the end of a project task.**
  - The workflow ran out of stages without a gate after its last writing stage, and it does not merge. Examples:
    Quick, code + review, research flows that produced files.
  - Before the task is done, the agent is asked whether there is something for the person to check. If so, it submits
    a review and the task waits for it like a gate.
  - When the task changed code (a diff against base), a review is required.
  - When it only read and has nothing beyond its result text, there is no review: the result is in the chat.
- **A workflow that merges without a gate** is the person's own choice in that workflow. It gets no review page:
  inserting one would change the meaning of saved workflows. The task's page can still show the hub's facts. (My
  call; the builder check may raise it.)

### What the person does

- **Tick or comment items.**
  - A tick accepts an item.
  - A comment says what to change. A comment on a ticked item is a note that does not send anything back.
  - Marks are saved as they are made, from any device. The person can leave and come back.
- **Accept all** ticks every item and accepts the review:
  - at a gate, the flow's `approve`;
  - at the end, the task is done.
- **Send back** is open when some item is unticked or has a comment. It sends a rework, through the existing
  `rework`, with a structured text for the agent:
  - each unaccepted item: its title, the comment and its evidence references;
  - then the note on the whole.

  The coder (or the task's own agent in a flow without a code node) gets that text. On the next round's review it
  answers each comment (`answers`).
- **The words way.**
  - **In the dialog,** "кеш доделай, остальное ок" goes through `project_task_flow` as today: `approve` with the
    person's quoted words, or `rework` with a note.
  - **In the task's chat,** at an open review, words are read for what they mean, not taken as a rework (see "Settled
    after the builder check").

  The hub records it on the open review as the person's answer (status, `note`), so the page shows how it was
  answered.

### What it looks like (layout B)

- **Header:** task title · stage (or "end of task") · round · status. Below it:
  - the agent's summary;
  - doubts, highlighted;
  - the tainted warning when the task is tainted.
- **Left, the item list:** a checkbox, the title, a comment mark, small evidence chips (repository +/−, "tests 6/6",
  a picture). The previous round's comment shows as a quiet line with the agent's answer.
- **Right, the selected item's evidence, large:**
  - **diff:** a real diff viewer, new in the web. Files collapsible, a line-number gutter, per-file +/−, syntax colour
    if cheap.
  - **file:** Markdown rendered, code as code, pictures in the existing media viewer.
  - **run:** the output tail with the exit status.
  - **ci:** the checks with links.
  - **attachment:** the library item; an agent page in the sandboxed viewer, inline.
  - **link:** a link card.
  - **note:** text.

  Each evidence block says where it comes from: "from git", "from CI", "the agent says".
- **The comment box** sits under the evidence of the selected item.
- **Bottom bar:** "N not ticked · M comments", a comment on the whole, **Accept all**, **Send back**.
- **Narrow screens:** the list, then a tap opens the item with its evidence and back.
- **Keyboard:** ↑/↓ or j/k move, x ticks, c comments, ⌘⏎ sends.
- **Entry points:**
  - The gate's card in the chat: "Ready to check · N items" with **Open the review** and **Accept all**.
  - The gate's notification (today's `notifyStopped`) opens the page.
  - The task's page: the gate node's panel and a "Review" tab.
- **History:** past reviews stay on the task's page by round, read-only, with how each was answered.

### Tools and API (shape; names are the builder's)

- **Tools:**
  - `review_submit`: only for a project task's own agent, when the hub asked for a review.
  - `project_task_flow`: unchanged; its approve/rework also answer the open review.
- **API:**
  - `GET /api/tasks/:id/reviews`;
  - `PATCH /api/reviews/:id/items/:itemId` (tick, comment);
  - `POST /api/reviews/:id/accept`, `POST /api/reviews/:id/send-back` (note);
  - evidence content: `GET /api/reviews/:id/evidence/:itemId/:n` (a diff, a file, a run's output).
  - Realtime events as for tasks.
- **Diffs** come from the project's computer through the node (as `repo.status` does), so a project on another
  computer works.

## Settled after the builder check

A fresh reader of this document asked five questions. The answers are my calls; the person checks them while reading.

1. **Who prepares the review, and who gets a send-back, in a flow without a code node.**
   - The review is written by the agent of the **last stage that did work**: the code node's agent, which is the task's
     own session; otherwise the last `agent` node's child task.
   - Before the gate opens, that child task is asked for one more turn: `review_submit`.
   - A send-back reruns **that stage**. With a code node it is the last code stage, as today's rework.
   - Without a code stage, today's `workflow.noCodeStage` refusal goes: the rework goes to the last stage with an
     `agent` node.
   - Child tasks are new each attempt. The new one starts with:
     - the previous attempt's result;
     - the previous review;
     - the person's comments.

     So it can answer each comment (`answers`).
2. **What an end-of-task review does to "done" and to whoever started the task.**
   - When the review opens:
     - the task's status is waiting for the person ("ждёт проверки", `waiting_input`);
     - the starter (a dialog, a parent task, a trigger) gets the result at once, with a line that the person is
       checking it, so nothing waits on the person in a chain of tasks.
   - **Accept** makes the task done and reports nothing more.
   - **Send back** reruns as above. The next result is reported again when its review opens.
   - The review is required whenever the task changed code that it did not merge. This holds for every starter,
     triggers and other tasks included: unmerged changes on a branch need someone to look at them anyway. A workflow
     that should not wait for the person merges (ship), or has nothing to check.
3. **Words in the task's own chat at an open review.**
   - Today any words there at a waiting gate become a rework. With a review open, the hub reads them instead, with the
     quick model that already sorts the person's messages:
     - a clear yes ("ок, принимаю") accepts;
     - something to change sends back, with the words as the note;
     - a question goes to the agent as an ordinary message.
   - These are the person's own words in the task's chat, so no `asked` quote is needed.
   - The same applies at an end-of-task review.
4. **Files of a task that only reads.**
   - The agent's own folder does not become an evidence root, so the security rule stays as written.
   - A reading agent that made a report or a file sends it into the task's chat (`send_files`). It then points at it
     as an `attachment` (the library).
   - The `review_submit` description says so.
5. **The one-off workflow card and "you asked".**
   - The card follows the same rule as `project_workflow_save`: when the agent quotes the person's own words asking
     for those stages (`asked`), there is no card and the task starts.
   - "A dialog with the person" means any conversation the person writes in: the dialog, a group, or a task's chat.

## What's left to the builder

- **Data details:** field names, the table schema and its migration, and how evidence content is fetched and cached.
- **Fallback timing:** how long a gate waits for `review_submit` before the hub's fallback page.
- **The diff viewer:** its implementation (a small dependency or our own) and whether to colour syntax.
- **Matching items across rounds:** the agent passes the previous item's id, or the hub matches by title. Either way,
  `prev` must show the earlier comment and the agent's answer.
- **The sandbox:** how the read-only project folder is enforced per brain, for Claude Code, Codex and Kimi.
- **Templates:** which ones get `workspace: "read"` beyond research.
- **Plans:** whether Parts 1–2 and Part 3 are one plan or two. Two is my suggestion: 1–2 are small and land first.
