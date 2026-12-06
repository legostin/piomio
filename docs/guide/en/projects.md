---
title: Projects
nav: Projects
description: Agents working on the code of your git repositories (added from a folder picker or in the chat, archived when done), several tasks at once, each on its own branch in its own worktree; the Projects tab with a live terminal and a chat for each task, shell tabs, setup commands and what the first version does not do yet.
---

A project is one of your git repositories that agents work on. Each task of a project gets its own branch and its own copy of the code (a git worktree), so several agents can work at once without getting in each other's way, and you look at each branch when it is ready. The **Projects** tab shows your projects, their tasks and, for each task, its terminal and its chat.

## Adding a project

Press **+** at the top of the Projects column. Pick the computer (this one, or a connected Mac or Linux computer that is online), then the folder: the list shows one folder's subfolders at a time, with git repositories marked. Double-click a folder (or its **›**) to go inside, **↑** to go up, or type a path such as `~/code/site` in the line above the list and press Enter. Piomio opens the folder you used last on that computer.

The line under the list says what adding the chosen folder does, and the button says the same:

- **Add**: a git repository. The project is named after the folder (change the name there), and its tasks branch from the repository's current branch.
- **Make it a repository and add**: a folder that is not a git repository yet. Piomio runs `git init` there and makes a first commit of what is in it; the line says how many files that is and how big. It writes a `.gitignore` first only if the folder has none (leaving out `node_modules/`, `.env` files, `dist/`, `build/` and the like), and it pushes nothing anywhere. Your files stay as they are.
- **Allow and add**: a folder on a connected computer outside the folders Piomio may work in there (by default only `~/piomio-workspace`). The line asks whether project tasks may use this folder. Your tap allows only this folder, and only for projects: agents' other tools on that computer get no new access. The computer's card in **Machines** lists such folders under **Project folders**, with **×** to take one back. A computer whose owner keeps its permissions to themselves (`hubChanges` off in its `policy.json`) refuses, and a computer with an older Piomio asks to be updated.

A folder that already is a project opens that project instead. Your home folder or anything wider, system folders and the hub's own data are refused, with the reason in that line.

All of this works in the chat too, from the sheet's **or ask in the chat** or any dialog: "take my site in ~/code/site as a project". The agent shows a card with the same words (the repository and its base branch, or that the folder becomes a repository, or that it will be allowed on that computer) and does it on your yes. Allowing a folder always takes your tap on that card, even when you asked for it in your own words.

Then tell the agent what the project needs, in your own words, and it sets it up:

- **setup**: commands that run once in each new worktree before the work starts, such as `npm ci`;
- **run**: named commands you start in shell tabs, such as `dev` for `npm run dev`;
- **instructions** every task of the project gets ("run the tests before you commit");
- the **lead** agent and the agents that take the project's tasks;
- how many tasks work at once (1–10).

The **New task** button on a project's page opens the lead's chat (or your default agent's) with the request typed, and the agent asks the rest.

### Setup commands ask first

A new or changed setup list shows a card with the exact commands, and they run only after your yes. They run sandboxed: they can write only inside the task's worktree, can't read your credentials, and reach only package registries over the network. On a connected computer they get no network in this version, and on a connected Linux computer they don't run yet: install the dependencies there yourself once. Running a command that is not on the list needs a new card.

On a Linux server the sandbox needs `bubblewrap`, `socat` and `ripgrep`. The installer adds them when it runs as root on a system with `apt`; elsewhere install them yourself once. The kernel must also let the sandbox make a user namespace inside bubblewrap's. Ubuntu 24.04 and later refuse that to ordinary programs; there the installer gives Piomio its own copy of `bwrap`, which only the user `piomio` may run, with an AppArmor profile that lets just that copy make them, so the rest of the system stays restricted. A hub installed before this sets it up with one line as root: `sudo sh ~piomio/.local/lib/piomio/current/packaging/linux/sandbox.sh piomio`. Some machines refuse nested user namespaces whatever the settings. Where the sandbox cannot start, setup commands don't run at all: the task's chat says so, with what to change on that computer, and the agent goes on without them.

The same goes for run commands: new or changed ones show a card with the exact commands, because a shell tab runs them as you, outside the sandbox. The **+** menu shows each command under its name.

## Tasks

Ask for the change: "in the site project, fix the broken footer links". The agent starts a task: it works on its own branch (`piomio/<words from the title>-…`) in its own worktree on the project's computer and reports back in the chat where you asked. Two independent changes become two tasks that run side by side.

The **Projects** tab groups a project's tasks by what they need: **Needs you** first, then **Working**, **Queued** and **Done**. The column on the left lists each project's open tasks under it, each with the mark of the brain it thinks with (Claude Code, Codex, Kimi) and a dot when it needs you or is at work.

## Terminal and chat

A task whose agent thinks with Claude Code runs the real Claude Code in a terminal inside its worktree. Open the task in the Projects tab and switch between two views of the same work:

- **Terminal**: Claude Code as it is, live. You can type into it directly.
- **Chat**: the same session as messages: what the agent said and did, its questions, approval cards and spend.

Write in either one. Words you send in the chat go into the terminal; words you type in the terminal appear in the chat. When Claude Code finishes its turn, the task reads **your turn** and you get a notification with what it said last; a task that asked you something reads **awaiting reply**.

Claude Code's tool use goes through the same checks as everywhere else in Piomio: auto mode or an approval card, as you have set it up. A card that is not answered in time counts as a no.

If Claude Code stops on a question on its own screen before it starts (whether to trust the folder, a sign-in), the task moves to **Needs you** and you get a notification: open its terminal and answer there.

If Claude Code exits (you closed it or it stopped), the task waits for you. Write to it, and Claude Code starts again where it was. After a hub restart, a task whose terminal is still running keeps going. When the computer itself restarted, a task that was waiting for you gets its Claude Code back in its terminal, resumed where it was, and still waits for you; one that was at work goes on from where it stopped.

## Shell tabs

The **+** next to a task's views opens a shell in the task's worktree: a plain shell, or one of the project's run commands (`dev`, `test`…). Shell tabs follow the commands switch of the project's computer: ask in the chat, "allow commands on this computer" for the hub's own computer or "allow commands on LEGOSTIN-PC" for a connected one, and say yes on the card (see [Machines and other computers](machines.md)). With commands off, a line in place of **+** says so.

A shell tab is named by its command (`dev`) or "Shell", and closes with its **×**, which ends what runs there. A shell that ended stays open so you can read its last output, with **Start again** at the bottom.

### In any terminal

- The terminal follows the app's light or dark theme.
- The line under it shows whether it runs, on which computer and on which branch.
- **⌘F** (Ctrl+Shift+F elsewhere) finds text in the output; **⌘K** (Ctrl+Shift+K) clears the screen; **⌘=**, **⌘-** and **⌘0** change the text size on this device.
- Scrolled up while output keeps coming, a **New output** button takes you back down.
- In the desktop app: **⌘T** opens a shell, **⌘W** closes it, **⌘1**–**⌘9** and **⌘⇧[** / **⌘⇧]** switch between the task's tabs (Ctrl+Shift+T, Ctrl+Shift+W, Ctrl+1–9 and Ctrl+PageUp / PageDown on Windows and Linux).

## Archive, restore, delete

A project you are done with goes to the archive from its **⋯** (on its row in the column, or at the top of its page; a right click or a long press on the row opens the same menu). The confirmation says how many of its tasks at work will stop (its shell tabs close too), and offers **Also delete what Piomio made for it**: each task's copy of the code (its worktree) and its `piomio/…` branch. It also says how many of those branches hold work not merged into the base branch: tick the box and that work is lost. The box is off by default; without it nothing on disk changes. Archiving and deleting never touch your repository itself. If the project's computer is offline, the box stays off until it is back.

An archived project leaves the list and waits under **Archive** at the bottom of the column. Its page opens read only, with **Restore** and **Delete**: it takes no new tasks and no new shell tabs until you restore it. Restoring brings it back as it was (files deleted when you archived it stay deleted).

**Delete** removes the project for good: the project and its task list go, along with any task copies and branches still left; the tasks stay in the general task history. For a folder you allowed on a connected computer, the confirmation offers to stop allowing it there too.

In the chat: "archive the site project", "archive it and delete its branches", "bring the site project back", "delete the site project for good". Archiving and deleting show a card with the same words first.

## What the first version does not do

- There is no merge, pull request or "done" for project tasks yet: look at the branch yourself and merge it as you usually do.
- Only Claude Code runs in a terminal. Tasks on Codex, Kimi and other brains run as usual, and their chat is their view.
- No terminals on Windows computers; tasks there run without one.
- No "open in editor" yet: open the worktree's folder yourself.

The program that keeps terminals running comes with the app. On a server you can point the hub at your own copy with `PIOMIO_PTY_BIN` (see [Settings](settings.md)).
