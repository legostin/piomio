---
title: Projects
nav: Projects
description: Agents working on the code of your git repositories (added from a folder picker or in the chat, one repository or a folder of several, archived when done), several tasks at once, each on its own branch in its own worktree and through the project's workflow; tasks from the project's page, its Set-up tab, which agents may use a project, setup commands.
---

A project is one of your git repositories that agents work on, or a folder holding several of them (see [A folder of repositories](#a-folder-of-repositories)). Each task of a project gets its own branch and its own copy of the code (a git worktree), so several agents can work at once without getting in each other's way. Each task goes through the project's [workflow](workflows.md): the code, then whatever the workflow adds (a review, the tests, a pull request, CI, a merge). The sidebar shows every project as a folder with its open tasks under it; a project's page lists all of its tasks, and each task has its own chat.

## Adding a project

Press **+** beside **Projects** in the sidebar, or **New** → **New project**. Pick the computer (this one, or a connected Mac or Linux computer that is online), then the folder: the list shows one folder's subfolders at a time, with git repositories marked. Double-click a folder (or its **›**) to go inside, **↑** to go up, or type a path such as `~/code/site` in the line above the list and press Enter. Piomio opens the folder you used last on that computer.

The line under the list says what adding the chosen folder does, and the button says the same:

- **Add**: a git repository. The project is named after the folder (change the name there), and its tasks branch from the repository's current branch.
- **Add** for a folder that holds several git repositories: the line lists them, in the order their work merges, and the files at the top of the folder that are in none of them. See [A folder of repositories](#a-folder-of-repositories).
- **Make it a repository and add**: a folder that is not a git repository yet. Piomio runs `git init` there and makes a first commit of what is in it; the line says how many files that is and how big. It writes a `.gitignore` first only if the folder has none (leaving out `node_modules/`, `.env` files, `dist/`, `build/` and the like), and it pushes nothing anywhere. Your files stay as they are.
- **Allow and add**: a folder on a connected computer outside the folders Piomio may work in there (by default only `~/piomio-workspace`). The line asks whether project tasks may use this folder. Your tap allows only this folder, and only for projects: agents' other tools on that computer get no new access. The computer's card in **Computers** lists such folders under **Project folders**, with **×** to take one back. A computer whose owner keeps its permissions to themselves (`hubChanges` off in its `policy.json`) refuses, and a computer with an older Piomio asks to be updated.

A folder that already is a project opens that project instead. Your home folder or anything wider, system folders and the hub's own data are refused, with the reason in that line.

All of this works in the chat too, from the sheet's **or ask in the chat** or any dialog: "take my site in ~/code/site as a project". The agent shows a card with the same words (the repository and its base branch, or that the folder becomes a repository, or that it will be allowed on that computer) and does it on your yes. Allowing a folder always takes your tap on that card, even when you asked for it in your own words.

## A folder of repositories

A project can be a folder that holds several git repositories, such as `~/code/shop` with `api/` and `web/` inside (up to three folders deep, at most 50; the folder itself may be one of them). Each task works in all of them at once, on the same branch name in each:

- The task gets one folder, its workspace, with a worktree of each repository inside it at the same place as in your folder. The agent commits with `project_commit`, which commits each repository that changed.
- Files at the top of the folder that are in no repository (a `docker-compose.yml` next to the repositories) are not in the workspace, and tasks do not change them. The agents are told which they are.
- The repositories' work merges in an order: the add sheet and **Repositories** on the project page's **Set-up** tab list it, and you change it by dragging a row (or Alt+↑/↓ on it). Put the one others depend on first, such as `api` before `web`.
- A repository added to the folder later joins the next task that starts; one that was removed leaves the project. Tasks already at work keep theirs.
- A project of one repository whose folder now holds several does not change by itself: the quiet **Several repositories here?** on the project page's **Set-up** tab looks and offers to take them all, or say it in the chat ("the site project has more repositories now, take them all").

How such a project ships, and what moving a task to another computer needs, is in [Workflows](workflows.md#shipping).

Then tell the agent what the project needs, in your own words, and it sets it up:

- **setup**: commands that run once in each new worktree before the work starts, such as `npm ci`;
- **run**: named commands of the project, such as `test` for `npm test`, listed with the project for agents;
- a **description** of what the project is, and its **working principles**: every task of the project gets both ("run the tests before you commit");
- the **lead** agent and the agents with access to it (see [Who can use a project](#who-can-use-a-project));
- its [workflows](workflows.md);
- how many tasks work at once (1–10).

### Setup commands ask first

A new or changed setup list shows a card with the exact commands, and they run only after your yes. They run sandboxed: they can write only inside the task's worktree, can't read your credentials, and reach only package registries over the network. On a connected computer they get no network in this version, and on a connected Linux computer they don't run yet: install the dependencies there yourself once. Running a command that is not on the list needs a new card.

On a Linux server the sandbox needs `bubblewrap`, `socat` and `ripgrep`. The installer adds them when it runs as root on a system with `apt`; elsewhere install them yourself once. The kernel must also let the sandbox make a user namespace inside bubblewrap's. Ubuntu 24.04 and later refuse that to ordinary programs; there the installer gives Piomio its own copy of `bwrap`, which only the user `piomio` may run, with an AppArmor profile that lets just that copy make them, so the rest of the system stays restricted. A hub installed before this sets it up with one line as root: `sudo sh ~piomio/.local/lib/piomio/current/packaging/linux/sandbox.sh piomio`. Some computers refuse nested user namespaces whatever the settings. Where the sandbox cannot start, setup commands don't run at all: the task's chat says so, with what to change on that computer, and the agent goes on without them.

The same goes for run commands: new or changed ones show a card with the exact commands, because they run as you, outside the sandbox.

## Tasks

Ask for the change: "in the site project, fix the broken footer links". The agent starts a task: it works on its own branch (`piomio/<words from the title>-…`) in its own worktree on the project's computer, goes through the project's default workflow (or the one you named: "…through Classic CI"), and reports back in the chat where you asked. Two independent changes become two tasks that run side by side. A task that only reads ("in the site project, find out why the build is slow") goes through stages that only read and leaves no branch (see [Workflows](workflows.md#stages-that-only-read)).

The project's page has two tabs under its header: **Tasks**, which it opens on, and **Set-up** (see [Project set-up](#project-set-up)). **Tasks** has the same at the top: write what should be done, pick the workflow and the agent if you want others than the default ones, and send. The task starts with no chat needed; its chat opens from its row.

Under it the page groups the project's tasks by what they need: **Needs you** first, then **Working**, **Queued** and **Done**. In the sidebar, a project's folder lists its open tasks, each with the mark of the brain it thinks with (Claude Code, Codex, Kimi), the stage it is at and a dot when it needs you or is at work. The arrow on a folder folds it: a folded folder says how many tasks are open and keeps the one you have open in sight.

## Following a task

A task's agent works with its own brain (Claude Code, Codex, Kimi Code or another) in the task's worktree, the same way as in any other task. Open the task from its project's folder or page to see its chat: what the agent says and does, its questions, approval cards and spend.

Write in the chat to steer it. Words you send while it works reach it in the middle of its turn. A task that asks you something moves to **Needs you** and reads **awaiting reply** until you answer.

When the last stage of its workflow passes, the task is **Done** (a task that changed code and did not merge first waits for [your check](workflows.md#at-the-end-of-a-task)): its result goes back to the chat where the task was started. With the **Quick** workflow the work stays on its branch; a workflow that ships merges it and removes the branch and the worktree. Write to a finished task and it goes on. What happens when a stage fails is in [Workflows](workflows.md#when-a-stage-fails).

The agent's tools go through the same checks as everywhere else in Piomio: auto mode or an approval card, as you have set it up.

## Project set-up

Everything that sets a project up is on one tab of its page, **Set-up**, next to **Tasks**:

- **Workflows**: each one as a strip of stages, and **New workflow** (see [Workflows](workflows.md));
- **Runs**: the schedules and triggers that start tasks here, each with a switch (see [Schedules and triggers that start project tasks](workflows.md#schedules-and-triggers-that-start-project-tasks));
- what the project is: the **Description**, the **Working principles**, the version, the repository's address, the stack, the computer and folder, the base branch, how many of its tasks are at work, need you, are done or failed, **Repositories** in a project of several, **Links** and **Notes**;
- **Agents with access**: a switch for each agent of the team (see [Who can use a project](#who-can-use-a-project)).

Piomio reads the version (from `package.json`, `Cargo.toml`, `pyproject.toml` or the latest `v…` tag), the address and the stack from the repository each time the tab opens; what you set yourself wins. Change any of it there, or in the chat: "the site project is our marketing site on Astro", "add the staging link to the site project".

The tab has its own address: the project's with `?tab=setup` at the end.

## How the work went

Ask the assistant: "how did the site project go this month?" It answers from the project's finished tasks of the last 30 days (or as far back as you say, up to a year): how many are done, failed and cancelled, how many of the done ones needed no rework, what a task cost and how long it took from start to done, how long tasks waited for you, and how often you kept or changed the choices the coders made for you. It also says what the failures were (the code's own, merge conflicts, the computer, flaky checks, disputes you settled), how many passed checks were kept on the way back, how often your OK held across a fix, which checks flake here, and roughly how much of the spend went to repeated attempts. A check that flaked in two recent tasks runs again by itself before a red counts.

It also says who ran what. For each agent that wrote the code, reviewed it or ran an **Agent** step: how many times, how often it passed at the first try (code that was never sent back or retried, a review that approved at its first look), what a run cost and how long an attempt took. The brain and the model are named when every turn of a run used the same ones.

Agents see the same facts when they look at a project before starting a task there, so the next task can go to whoever passes at the first try here.

On the project's page, on **Tasks**, the same is one quiet line under the tasks, for example "17 tasks done in 30 days · 71% without rework · $1.10 a task · waited for you 3h 20m". Click it to see the agents.

- Nothing shows until three tasks have finished (done or failed) in that time: fewer say little. The assistant says there is not enough history yet.
- Only finished tasks are measured. Cancelled tasks and tasks still at work are counted and nothing more.
- Dollars are at API prices: what the same tokens would cost on the providers' APIs, not what your plan bills. "A task" is the median task.
- A task that was reworked keeps the time of each step's last attempt only, so "an attempt" is that one.
- Piomio keeps what each turn spent for 90 days. Runs older than that are listed by agent, without the brain and model.

## Who can use a project

A project lists the agents that may use it: see it and its tasks, start tasks on it and change its workflows. A new project starts with your default agent (the assistant) and the agent that made it. To any other agent the project does not exist. Change the list in the chat: "let the developer agent work on the site project". Projects made before this version have no list and are open to every agent until you set one.

## Archive, restore, delete

A project you are done with goes to the archive from its **⋯** (on its folder in the sidebar, or at the top of its page; a right click or a long press on the row opens the same menu). The confirmation says how many of its tasks at work will stop, and offers **Also delete what Piomio made for it**: each task's copy of the code (its worktree) and its `piomio/…` branch. It also says how many of those branches hold work not merged into the base branch: tick the box and that work is lost. The box is off by default; without it nothing on disk changes. Archiving and deleting never touch your repository itself. If the project's computer is offline, the box stays off until it is back.

An archived project leaves the list and waits under **Archive** at the end of the projects in the sidebar. Its page opens read only, with **Restore** and **Delete**: it takes no new tasks until you restore it. Restoring brings it back as it was (files deleted when you archived it stay deleted).

**Delete** removes the project for good: the project and its task list go, along with any task copies and branches still left; the tasks stay in the general task history. For a folder you allowed on a connected computer, the confirmation offers to stop allowing it there too.

In the chat: "archive the site project", "archive it and delete its branches", "bring the site project back", "delete the site project for good". Archiving and deleting show a card with the same words first.

## GitLab and Bitbucket

A workflow's ship step opens the pull request, waits for CI and merges on the service your repository's remote points at: GitHub, GitLab (gitlab.com or your own GitLab) or Bitbucket. Piomio tells them apart by the remote's address; to set it yourself, tell the project's agent ("the site project is on GitLab"). A remote added or changed after the project was made counts right away: Piomio reads it again when a task starts, before its ship step and when a workflow is saved.

- **GitHub**: the GitHub CLI on the project's computer, signed in there: `gh auth login`.
- **GitLab**: the GitLab CLI on the project's computer, signed in there: `glab auth login` (for your own GitLab, `glab auth login --hostname gitlab.example.com`). Merge requests, pipelines and failing jobs' logs go through it.
- **Bitbucket**: a Bitbucket access token in the vault (a repository or workspace access token with pull request and pipeline access; or your username or email and an app password or API token as `username:secret`). Then tell the project's agent to use it: "use vault://bitbucket_token for the site project". The token stays in the hub: Bitbucket is called from the hub itself, never from the project's computer, and the project keeps only the `vault://` reference. Pull requests read the statuses of the branch's commit, so Bitbucket Pipelines and other CI both count; a failing Pipelines step's log goes back to the coder.

If something is missing (no `glab`, not signed in, no token), the ship step stops and says what to do.

## What it does not do yet

- Projects work on Mac and Linux computers; a Windows computer is refused for now.
- No "open in editor" yet: open the worktree's folder yourself.
