---
title: Workflows
nav: Workflows
description: The pipeline every task of a project goes through (code, review, scripts, your decision, then push, pull request, CI and merge), how to make one in the chat or from a template, what happens when a stage fails, and schedules that start project tasks.
---

A workflow is the way every task of a project goes, like a CI pipeline: for example *Opus writes the code → Codex reviews it → push, pull request, CI → merge*. Each task goes through it stage by stage, by itself. When a stage fails, the work goes back to the agent that writes the code, with the reason; when the last stage passes, the task is done.

A project without a workflow uses **Quick**: the agent writes the code, and the task is done when its turn ends. The work stays on the task's branch for you to look at.

## Making a workflow

Say it in the chat, in your own words:

- "in the site project, Opus on high writes the code, Codex reviews it, then a pull request, wait for CI and merge";
- "add a workflow to the site project: the code, then `npm test`, then I look at it before it ships";
- "make the review workflow the default one for the site".

The agent writes the workflow and saves it. When you asked for exactly this in your own words, it is saved at once; otherwise a card shows the pipeline in one line and it is saved on your yes. A workflow that breaks a rule (see below) is not saved: the agent hears what to fix.

The same is on the **Set-up** tab of the project's page: **Workflows** lists each one as a strip of stages, **New workflow** starts from a template, and the builder changes it stage by stage or from words (**Describe a change**). The first workflow a project gets is its default; tasks that name no workflow take the default.

### Templates

| Template | What it does |
|---|---|
| **Quick** | The agent codes; the task ends with its turn |
| **Code + review** | One agent codes, another reviews with fresh eyes and sends it back until it is right |
| **Classic CI** | Code, the project's checks (`lint`, `typecheck`, `test`, `build`, those it has), a review, then a pull request, CI and merge |
| **Two reviewers** | Two reviewers on different brains read the change at once; both must pass it |
| **Tests first** | An agent writes failing tests first, then the coder makes them pass |
| **I decide** | Code and checks, then you approve before it ships |
| **Research** | An agent investigates and reports; no code changes |

Templates pick brains the hub has: Claude Code (Opus, high) writes the code when it is there, and a review takes another brain than the coder's when there is one.

## What a stage can do

A stage has one to four nodes that run at the same time; it passes when all of them pass.

| Node | In the app | What it does | Passes when |
|---|---|---|---|
| Code | **Code** | The task's own agent writes the change in the task's worktree, in the task's own chat, so every round keeps what it knew | its turn ends |
| Review | **Review** | An agent reads the change (`git diff` against the base), runs what helps and changes nothing | it approves; asking for changes sends the work back with its notes; no verdict counts as failed |
| Agent | **Agent** | Any agent of the team does any job you describe, with all its tools | its turn ends, unless it says the stage failed or sends the work back |
| Script | **Script** | Commands in the task's worktree: names from the project's run commands (`test`) or commands as written | every command exits with 0 |
| You | **You decide** | Waits for you with a page to check the work (see [Checking the work](#checking-the-work)) | you accept |
| Ship | **Ship** | Commits what is left, pushes the branch, opens (or reuses) a pull request, waits for CI, merges | every step it has passed |

Each code, review or agent node can name the agent, its brain, model and effort, and say its job in words. Agent nodes are not limited to the code: "deploy to staging and check the form in the browser", "tell the team in Telegram what shipped, with the link to the pull request". Every agent node gets what the earlier nodes did (their results, the review notes, the pull request, the state of CI).

Script commands run in the same sandbox as setup commands: they can write only in the task's worktree and in a temp folder of their own, which is emptied after each command, and each has 30 minutes. Tests may make git repositories in that temp folder; the worktree's own `.git` settings and hooks stay closed to them.

Rules: one node that changes files (code or agent) per stage; a ship node has a stage of its own and comes once; a pull request and CI need a remote; 1–12 stages; rounds 1–10 (3 by default) set how patient each node is with a failure (see [Limits that measure progress](#limits-that-measure-progress)).

A node can also say what it looks at, so a fix elsewhere does not run it again: `paths` on a code, review or agent node (globs from the project folder, like `content/ru/**`), `workspace: "read"` on a check that only reads, and `repeat: "once"` on an agent node that acts outside the repository (an announcement in Telegram), which then never runs twice. Say it in the chat: "the Russian proofreader looks only at content/ru", "announce the release once".

## Stages that only read

An agent node can only read: research, an analysis, a plan, a test plan (the **Research** template's node is one). Such a stage gets no branch and no copy of the code. Its agent reads the project's folder as it is now, on whatever branch is checked out there, and cannot write in it, so it cannot run builds or installs either: it says what should be run.

The task's branch and worktree, and the project's setup in it, come with the first stage that writes (code, a script, shipping, or an agent node that changes files). A task whose stages all only read ends without leaving a branch behind, and a review after stages that only read passes at once: there is nothing to review.

## Stages for one task

When none of the project's workflows fits a task (it only needs reading, or you want an extra check this once), the agent can give that task stages of its own. It shows them on a card in one line and starts the task on your yes; when you asked for exactly that in your own words, it starts at once. These stages are not saved. The task's page labels them **for this task only**, and **Save to project** keeps them as one of the project's workflows.

## When a stage fails

A failed node is first sorted by what failed, so the work goes to whoever can fix it:

| What failed | What happens |
|---|---|
| The code: a test, a review's notes, a red check | back to the coder with the reason and the end of the log |
| A merge conflict with the base branch | the hub merges the base into the task's branch. When that is clean, only what it changed is checked again; when files conflict, the coder resolves only those. A computer on an older Piomio that cannot merge the base itself hands the merge to the coder |
| The computer: a full disk, a sandbox refusal, a brain that broke, a cancelled CI run | the node runs again once after a short pause; if it fails again, the task stops and names the computer. The coder is not asked to fix a computer |
| A flaky check: red on the very commit it passed on, or a check that flaked in two recent tasks of the project | it runs again, up to twice (once when the hub merged the base in since, for then the base may be what broke it); green then, it passes and the task marks it flaky |
| The same failure over and over, with nothing moving | the task stops for your call (see [Limits that measure progress](#limits-that-measure-progress)) |

The coder's failures go back to the nearest code stage before the failed node: the coder gets the reason and the end of the log in its chat and fixes it there. A node can name another stage to go back to, or to stop instead. Project statistics count how often each kind happened and which checks are flaky.

### What runs again after a fix

After a fix the work comes back through the stages that passed, and each passed node is weighed against the new commits. A node whose part of the work did not change keeps its pass: its row says "Kept: nothing it looks at changed" with the commit it passed on. A review that runs again checks only what changed since its pass, and a coder that comes after another writer catches up with what changed. A script runs again whenever the code changed. To have every stage run again from scratch, as it used to, say so: "send it back, from scratch".

A review's notes are numbered. When it checks again, the reviewer says which of them still stand, and the others count as fixed; notes it marks as not blocking reach the coder as "if cheap while you are there". Notes still open when the task ends are listed with its result.

When several nodes of one stage fail at once (two reviewers both ask for changes), the coder gets all their notes in one message and it counts as one round. The coder keeps its chat across rounds, and so does each reviewer in its own way: a review that runs again hears its own verdict from the round before and why the work went back, checks its earlier notes first, and asks for more only for real problems, so it does not grade the work again from scratch. An agent node that runs again gets its previous result to build on.

### Limits that measure progress

Each node has its own limit, and it counts only the code's own failures, not conflicts, the computer, flaky checks or your own send-backs. A node that fails the same way three times in a row, or twice in a row once it has had as many fixes as the workflow's rounds, is a dispute: the task stops with what the node says and what the coder answered, and you accept the work as it is, send it back, or say what to do. A node whose failures keep changing goes on up to three times the rounds (9 fixes with the default 3). The task as a whole has the same ceiling: three times the rounds of fixes in all, whichever nodes asked for them; then it waits for you. A node you skipped runs again on the next fix, unless you accepted what it said as is.

### Your OK holds across a small fix

When you approved a **You decide** stage and a later fix comes back through it (say, red CI after your OK), your OK holds if the fix is small: up to 40 changed lines, inside the files the task already changed, deleting none, and touching nothing protected: CI settings, package manifests and lockfiles, migrations, Dockerfiles, `.env` files, agent instructions (`AGENTS.md`, `CLAUDE.md`) and the paths the project adds. The task's chat and its result say so: "Your OK held: since it, only +12 −3 in src/x.ts". Otherwise the stage asks again, and its page shows only what changed since your OK. After you send a page back, the next one also shows only what changed since it.

Say how strict this is in the chat: "keep my OK only when nothing changed", "ask me again after every fix", "always ask me again when anything in db/ changes".

### When the task waits for you

The task stops and waits for you when there is no code stage to go back to, when a node says to stop, when the computer failed twice, or when a node ran out of its limit or failed the same way again. It moves to **Needs you** with the reason, and you get a notification. Then:

- write in the task's chat what to change: the work goes back to the coder with your words;
- or press **Back to rework** (with a note), **Retry** (the failed node again), **Skip** (go on without it) or **Finish** (done as it is).

A **You decide** stage waits for you too, with a page to check the work: see [Checking the work](#checking-the-work).

In the chat: "send the footer task back: the button should say Save", "skip the review of the footer task", "approve the footer task".

## Checking the work

At a **You decide** stage, the agent that did the work prepares a page for you to check it: what it did, its doubts, and a list of items, each with what proves it. While it writes the page, the stage says **Preparing the review**; then the task's chat gets a card **Ready to check · 3 items** with **Open the review** and **Accept all**, and you get a notification. The task's page opens on its **Review** tab (**Work** is the strip and the chats).

Each item shows its evidence, and each piece of evidence says where it comes from:

- **from git**: the change itself (files you can fold, line numbers, added and removed lines), the commits, a file of the branch (a picture opens in the viewer);
- **from the hub**: what a script stage ran, with its log;
- **from CI** and **from the code host**: the checks and the pull request;
- **the agent says**: its notes, links and files or pages it sent into the chat.

Facts come from the hub, never from the agent's words: an item that points at the change shows the change as git has it. When the work read something from outside, the page says so at the top: check links and commands before you accept.

Tick an item to accept it, or write a comment on it (a comment on a ticked item is only a note). Your marks are saved at once and are the same on every device. At the bottom:

- **Accept all** ticks what is left and passes the stage;
- **Send back** returns the work with every item you did not accept, your comments, and the note on the whole; it is open when an item is not accepted or there is a note.

On a computer: `j`/`k` or the arrows move between items, `x` ticks, `c` opens the comment, ⌘⏎ (Ctrl⏎) sends. On a phone the list comes first, and an item opens on its own.

You can answer in the chat as well: "looks good" accepts, "the button should say Save" sends the work back with those words, and a question goes to the agent while the page keeps waiting. When it is not clear what you meant, the work goes back with your words.

If the agent sends no page within 10 minutes, or its turn ends without one, the hub makes one from the facts: **Built from facts: the agent sent no review**, with the changes, the commits, each script's result and the pull request. The agent can still send its own page until you mark anything.

After **Send back** the next page, in the next round, shows under each item what you said last time and what the agent answered. The earlier rounds stay under **Rounds**, read-only, with how each was answered. A page nobody answered, because the stage was skipped or the task finished or was cancelled, is **Closed**. A page the stage went on without, because another page came for it or it was answered on another one, is **Not current**: it takes no answer and links to the page that counts now (or to the task). It is not listed under **Rounds**. **Back to rework** from the workflow panel takes your comments on the page too.

### At the end of a task

A task that changed code and did not go through a **You decide** stage or a merge after its last change waits for your check at the end, the same way: its status is **awaiting reply** with **Ready to check · N items**, and the chat where you started it hears that the work is done and you are checking it. What the agent left uncommitted is committed first, so the page shows all of it. **Accept all** (or **Finish**) makes it **Done**; **Send back** returns it to the agent. A task that changed nothing waits for no check; one that changed no code but sent you files waits only if its agent makes a page for them.

## Done with proof

A task can carry what done means: a few checkable lines, like "the footer shows the year" or "the tests pass". Say them when you ask for the task ("…done when the footer shows the year and the tests pass"), and the agent that starts the task writes them down. A task without them works as before.

The coder then has to show each line before its work goes on:

- **Checked by the hub.** The coder names a command (a test, a build, a search in the files) and Piomio runs it itself in the task's worktree, sandboxed like the project's scripts. Its exit code is the proof, not the coder's report of it.
- **The coder's word.** For what no command can show ("opened the page and saw the year"), the coder says what it did. It is shown as its word and kept apart from what was checked.

Before the work is delivered (and before the task ends, when the workflow has no delivery stage), Piomio runs every such command again on the work as it stands, so a proof from an hour and five commits ago does not count for more than it is worth.

- A check that fails then sends the work back to the coder with the output, as a failed stage does.
- A line nobody showed stops the task before delivery. It moves to **Needs you** with the lines that have no proof. **Deliver anyway** lets them go; writing in the task's chat sends the work back with your words.
- When the workflow has no delivery stage, there is no extra stop: the lines without proof are shown above the page you check at the end of the task (see [At the end of a task](#at-the-end-of-a-task)), and accepting the page lets them go.
- A coder that ends its turn with lines unshown is reminded once, before any review starts.

A **You decide** stage shows the same list next to the work, so you approve knowing which lines were checked, which are the coder's word and which nobody showed. Approving there, once no stage that writes code is left, lets go of the lines nobody showed.

In the chat: "add a year to the footer of the site; done when the footer shows 2026 and npm test passes", "what is unproven in the footer task?", "deliver the footer task anyway".

## Questions that do not stop the work

A coder that needs your choice (which colour, which of two behaviours, keep the old field or drop it) used to guess, or stop and wait. Now it asks and goes on: it names the options and its own pick, and continues with the pick while you decide. You see the question as a **decision** with the pick marked.

- The same answer as its pick costs nothing: the work is already done that way.
- Another answer sends the work back to the coder with the question, both answers and the commit it asked at, so it changes what depended on the pick and keeps the rest. This does not count as a rework round.
- Nothing is delivered on a choice you have not seen. With decisions still open, the task stops before its delivery stage, with everything else finished, and waits for you: confirm them all at once, or change any of them. It moves to **Needs you** and you get a notification then, not at every question. When the workflow has no delivery stage, the open decisions are shown above the page you check at the end of the task.
- Approving a **You decide** stage after the last change, or accepting the page at the end, confirms what is still open as the coder assumed. Changing an answer while a page waits closes that page: the work goes back and a new page comes with the next pass.
- A coder can have at most 8 decisions open. Past that it decides itself and says so, or waits.

In the chat: "confirm the decisions of the footer task", "in the footer task: green, not blue".

This is for project tasks, where the coder works on its own branch and there is a commit to go back to. Other tasks ask as before.

## Ahead of your decision

While a **You decide** stage waits for you, the stages after it that only read do not idle: scripts (tests, build, lint) start at once, stage by stage, up to the first stage that writes code, delivers, or asks you again. What they found is shown with the decision, so you approve with the test results in front of you. When you approve, the task goes straight through what already passed. When you send the work back, those results are dropped and the stages run again after the next round.

Delivery never runs ahead: push, pull request and merge wait for your approval.

### How far tasks go without you

Each project has one setting for both, changed in the chat ("for the site project, run reviews ahead too", "for the site project, stop at every question"):

| Setting | Questions | Behind a waiting decision stage |
|---|---|---|
| off | every question stops the task | nothing starts |
| checks (default) | the coder asks with its pick and goes on | scripts run |
| all | the same | scripts, reviews and read-only agents run |

Scripts cost no tokens. Reviews and agents do, and that spend is wasted when you send the work back, which is why they are not ahead by default.

## Where the time went

Every project task keeps a ledger: how long it worked, how long it waited for you, and how long it worked while something waited for you (an open decision). The last number is the wait the task did not have.

## A budget for a task

A project can cap what each of its tasks may spend, and a task can carry a cap of its own. The hub keeps the cap, not the agent: it counts what the task's own turns and its stages' agents (reviews, read-only agents) spent, in dollars at API prices, also when the brain runs on a subscription. Scripts cost nothing.

- At 80% the task's chat gets a line.
- At the cap the task stops at its next safe point: the turn that runs may end, and nothing new starts. It moves to **Waiting for you** with what it spent, and two buttons: **Continue for $5 more** (as much again as the budget was) and **Stop here**. The task's page asks the same in its **Needs you** block.
- A turn that finishes the task is let through: there is nothing left to hold back, so a short task can end a little over its cap.
- **Stop here** keeps the work as it is. You can still continue later, finish the task or cancel it.
- The stop survives a restart of the hub.

Setting or lowering a project's budget takes effect at once. When an agent raises it or takes it away, you get a card first: the limit is yours.

In the chat: "let each task of the site project spend up to $5", "add a year to the footer, spend at most $2 on it", "how much of its budget did the footer task spend?", "let the footer task go on".

Tasks outside a project have no budget.

## Tasks that change the same files

Every project task works on its own branch, so two tasks that edit the same file would only find out at merge time. The hub compares what the project's open tasks really changed (their branches against their base, committed or not) and, when two of them share a file:

- each task's agent is told once which task it is and which files, and asked to keep its change to them small;
- the task's page shows **2 other tasks change the same 3 files** in its **Needs you** block, with the tasks and files on a click;
- an agent you ask about the project sees it too ("which tasks of the site project touch the same files?").

The hub only tells: it does not hold a task back or reorder delivery because of an overlap.

## Needs you on a task's page

A project task's page gathers what the task has for you in one block under the workflow's strip, **Needs you**. The block is there only when it has something to list, and each thing is a row:

- the coder's open decisions (see [Questions that do not stop the work](#questions-that-do-not-stop-the-work)): open the row to answer each one, or press **Confirm all**;
- what done means, with the proof of each line (see [Done with proof](#done-with-proof)), and **Deliver anyway** when the task waits for that;
- the budget: how much is spent of what the task may spend, and at the cap **Continue for $5 more** and **Stop here** (see [A budget for a task](#a-budget-for-a-task));
- the other tasks that change the same files (see [Tasks that change the same files](#tasks-that-change-the-same-files)).

A row the task waits on comes first, is marked and stays open. The others only tell: quiet lines that open on a click. On the **Review** tab the block shows the decisions and what done means above a page that waits for your check.

## Shipping

The ship node opens the pull request on the service your repository lives on: GitHub through `gh` and GitLab through `glab` on the project's computer, signed in with your own account there; Bitbucket from the hub with a token in the vault (see [Projects](projects.md#gitlab-and-bitbucket)). If something is missing, the node fails and says what to do.

- It pushes the task's branch, opens a pull request with the task's goal and result, or reuses the one already open.
- It waits for the pull request's checks, up to 90 minutes. Failing checks send the work back to the coder with the failing runs' log; the next pass pushes again to the same pull request. A pull request with no checks after 3 minutes counts as passed.
- It merges the pull request (squash by default; merge or rebase if the workflow says so), only at the commit that passed. Then the task's branch and worktree are removed.
- Without a remote it merges the branch into the base branch in your repository's folder. That folder must have the base branch checked out and no uncommitted changes, or the node fails and says why.

In a [project of several repositories](projects.md#a-folder-of-repositories) the ship node does this for each repository the task changed; the others are left alone:

- one pull request in each, and each says which others belong with it;
- it waits for all their checks side by side; a repository whose commit already passed its checks is not waited for again. A red one goes back to the coder, naming each repository that failed; a flaky check runs again in its own repository only;
- before merging anything it asks each one whether it can merge. One that conflicts with its base gets the base merged in first, while nothing is merged yet;
- it merges them in the project's order. A repository without a remote merges into its base in your folder, next to the pull requests of the others;
- if a merge still fails after others merged, a conflict gets its base merged the same way and anything else goes back to the coder, told which repositories are merged and must not change. A fix that would change a merged repository stops the task: ask for a follow-up task for it, or finish as it is. **Retry** goes on with the ones not merged yet; the merged ones are not touched again.

A workflow you set up is your say-so for the push, pull request and merge in it. When the task's work read something from outside (a web page, an email, a webhook), in its own turns or in any of its reviews, the ship node asks on a card before it pushes or merges, and such work is not moved to another computer. Declining the card stops the task; **Retry** asks again. Agents send work back or retry a node when you ask; approving a gate, skipping a node or finishing the task they do only on your own words in the chat, and a delivery card only you answer.

## Where a node runs

A node runs on the project's computer unless it names another one of yours: "run the tests on the Linux server", "review on the Mac". The code gets there through the repository's remote, so this needs one (a workflow with such a node cannot be saved without it); in a project of several repositories, every one of them needs a remote.

- Before the node starts, the task's branch is pushed from where the work was last done (what was left uncommitted there is committed first).
- On that computer Piomio keeps its own copy of the project, cloned once with that computer's own git sign-in and fetched after, and makes a worktree of it on the task's branch. The project's setup runs in it the first time, as in any new worktree.
- The node works there: a code, review or agent node's agent thinks on that computer, a script runs there, a ship node pushes and opens the pull request from there.
- After it, its work is committed and pushed back, and the next node fetches it. The project's own worktree takes it only as a fast-forward: if the branch there has commits of its own that were never pushed, the node fails and says so.
- While that computer is offline, the node waits for it and says so.
- When the task ends (done, cancelled or its project archived), its worktree on the other computer is removed. Piomio's copy of the project stays there for the next task.

In the chat: "run the tests of the site workflow on the Linux server".

## What each node spent

Each code, review or agent node keeps what its brain spent: tokens and cost, and for the code node all of its rounds together. See [Spend](spend.md) for how Piomio counts it.

## Schedules and triggers that start project tasks

A schedule, a watched page, a webhook or any other trigger can start a task of a project instead of an ordinary task: "every night, update the dependencies of the site project through Classic CI", "when a GitHub issue gets the bug label, fix it in the site project". Each run gets its own branch and worktree and goes through the workflow named (or the project's default). Its goal is the trigger's words plus what came in. The trigger's agent needs access to the project (see [Projects](projects.md#who-can-use-a-project)). The **Set-up** tab of the project's page lists the triggers that start its tasks, under **Runs**.
