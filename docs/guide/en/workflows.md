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

The same is on the project's page: **Workflows** lists each one as a strip of stages, **New workflow** starts from a template, and the builder changes it stage by stage or from words (**Describe a change**). The first workflow a project gets is its default; tasks that name no workflow take the default.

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

Script commands run in the same sandbox as setup commands: they can write only in the task's worktree, and each has 30 minutes.

Rules: one node that changes files (code or agent) per stage; a ship node has a stage of its own and comes once; a pull request and CI need a remote; 1–12 stages; a workflow sends work back at most 1–10 times (3 by default).

## Stages that only read

An agent node can only read: research, an analysis, a plan, a test plan (the **Research** template's node is one). Such a stage gets no branch and no copy of the code. Its agent reads the project's folder as it is now, on whatever branch is checked out there, and cannot write in it, so it cannot run builds or installs either: it says what should be run.

The task's branch and worktree, and the project's setup in it, come with the first stage that writes (code, a script, shipping, or an agent node that changes files). A task whose stages all only read ends without leaving a branch behind, and a review after stages that only read passes at once: there is nothing to review.

## Stages for one task

When none of the project's workflows fits a task (it only needs reading, or you want an extra check this once), the agent can give that task stages of its own. It shows them on a card in one line and starts the task on your yes; when you asked for exactly that in your own words, it starts at once. These stages are not saved. The task's page labels them **for this task only**, and **Save to project** keeps them as one of the project's workflows.

## When a stage fails

A failed node sends the work back to the nearest code stage before it: the coder gets the reason and the end of the log (a failing test, the review's notes, the CI failure) in its chat, fixes it, and the stages from there run again. A node can name another stage to go back to, or to stop instead.

The task stops and waits for you when there is no code stage to go back to, when a node says to stop, or when the work went back as many times as the workflow allows. It moves to **Needs you** with the reason, and you get a notification. Then:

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

After **Send back** the next page, in the next round, shows under each item what you said last time and what the agent answered. The earlier rounds stay under **Rounds**, read-only, with how each was answered. A page nobody answered, because the stage was skipped or the task finished or was cancelled, is **Closed**. **Back to rework** from the workflow panel takes your comments on the page too.

### At the end of a task

A task that changed code and did not go through a **You decide** stage or a merge after its last change waits for your check at the end, the same way: its status is **awaiting reply** with **Ready to check · N items**, and the chat where you started it hears that the work is done and you are checking it. What the agent left uncommitted is committed first, so the page shows all of it. **Accept all** (or **Finish**) makes it **Done**; **Send back** returns it to the agent. A task that changed nothing waits for no check; one that changed no code but sent you files waits only if its agent makes a page for them.

## Shipping

The ship node opens the pull request on the service your repository lives on: GitHub through `gh` and GitLab through `glab` on the project's computer, signed in with your own account there; Bitbucket from the hub with a token in the vault (see [Projects](projects.md#gitlab-and-bitbucket)). If something is missing, the node fails and says what to do.

- It pushes the task's branch, opens a pull request with the task's goal and result, or reuses the one already open.
- It waits for the pull request's checks, up to 90 minutes. Failing checks send the work back to the coder with the failing runs' log; the next pass pushes again to the same pull request. A pull request with no checks after 3 minutes counts as passed.
- It merges the pull request (squash by default; merge or rebase if the workflow says so), only at the commit that passed. Then the task's branch and worktree are removed.
- Without a remote it merges the branch into the base branch in your repository's folder. That folder must have the base branch checked out and no uncommitted changes, or the node fails and says why.

In a [project of several repositories](projects.md#a-folder-of-repositories) the ship node does this for each repository the task changed; the others are left alone:

- one pull request in each, and each says which others belong with it;
- it waits for each one's checks in turn; the first that fails sends the work back to the coder, naming the repository;
- it merges them in the project's order. A repository without a remote merges into its base in your folder, next to the pull requests of the others;
- if a merge fails after others merged, the task stops and says which are merged and which are not. **Retry** goes on with the ones not merged yet; the merged ones are not touched again. Back to rework is refused then (a new round would lose what is merged): retry or finish.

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

A schedule, a watched page, a webhook or any other trigger can start a task of a project instead of an ordinary task: "every night, update the dependencies of the site project through Classic CI", "when a GitHub issue gets the bug label, fix it in the site project". Each run gets its own branch and worktree and goes through the workflow named (or the project's default). Its goal is the trigger's words plus what came in. The trigger's agent needs access to the project (see [Projects](projects.md#who-can-use-a-project)). The project's page lists the triggers that start its tasks.
