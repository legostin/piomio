---
title: Projects
nav: Projects
description: Agents working on the code of your git repositories, several tasks at once, each on its own branch in its own worktree; the Projects tab with a live terminal and a chat for each task, shell tabs, setup commands and what the first version does not do yet.
---

A project is one of your git repositories that agents work on. Each task of a project gets its own branch and its own copy of the code (a git worktree), so several agents can work at once without getting in each other's way, and you look at each branch when it is ready. The **Projects** tab shows your projects, their tasks and, for each task, its terminal and its chat.

## Making a project

Ask in the chat: "take my site in ~/code/site as a project". The agent shows a card with the repository, the computer it is on and its base branch; you say yes. A folder that is not a git repository is refused. The repository can be on any of your connected computers: "take ~/work/api on the MacBook as a project".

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

The **Projects** tab groups a project's tasks by what they need: **Needs you** first, then **Working**, **Queued** and **Done**.

## Terminal and chat

A task whose agent thinks with Claude Code or Codex runs the real CLI in a terminal inside its worktree. Open the task in the Projects tab and switch between two views of the same work:

- **Terminal**: Claude Code or Codex as it is, live. You can type into it directly.
- **Chat**: the same session as messages: what the agent said and did, its questions, approval cards and spend.

Write in either one. Words you send in the chat go into the terminal; words you type in the terminal appear in the chat. When the CLI finishes its turn, the task waits for you, and its question reaches you as usual. Esc in the terminal stops its turn.

The CLI's tool use goes through the same checks as everywhere else in Piomio: auto mode or an approval card, as you have set it up. A card that is not answered in time counts as a no. Claude Code asks before each tool; Codex works inside its sandbox, as it does without a terminal, and asks when it needs more than the sandbox allows. Codex in a terminal does not trust the repository's own Codex settings (`.codex/` in the project): they do not load. When Codex asks how to open the folder, Piomio answers **Open restricted** for you, which changes no trust you saved in Codex.

If the CLI stops on a question on its own screen before it starts (whether to trust the folder, a sign-in), the task moves to **Needs you** and you get a notification: open its terminal and answer there.

If the CLI exits (you closed it or it stopped), the task waits for you. Write to it, and it starts again where it was. After a hub restart, a task whose terminal is still running keeps going.

## Shell tabs

The **+** next to a task's views opens a shell in the task's worktree: a plain shell, or one of the project's run commands (`dev`, `test`…). Shell tabs follow the commands switch of the project's computer: ask in the chat, "allow commands on this computer" for the hub's own computer or "allow commands on LEGOSTIN-PC" for a connected one, and say yes on the card (see [Machines and other computers](machines.md)). With commands off, a line in place of **+** says so.

A shell tab is named by its command (`dev`) or "Shell", and closes with its **×**, which ends what runs there. A shell that ended stays open so you can read its last output, with **Start again** at the bottom.

### In any terminal

- The terminal follows the app's light or dark theme.
- The line under it shows whether it runs, on which computer and on which branch.
- **⌘F** (Ctrl+Shift+F elsewhere) finds text in the output; **⌘K** (Ctrl+Shift+K) clears the screen; **⌘=**, **⌘-** and **⌘0** change the text size on this device.
- Scrolled up while output keeps coming, a **New output** button takes you back down.
- In the desktop app: **⌘T** opens a shell, **⌘W** closes it, **⌘1**–**⌘9** and **⌘⇧[** / **⌘⇧]** switch between the task's tabs (Ctrl+Shift+T, Ctrl+Shift+W, Ctrl+1–9 and Ctrl+PageUp / PageDown on Windows and Linux).

## What the first version does not do

- There is no merge, pull request or "done" for project tasks yet: look at the branch yourself and merge it as you usually do.
- Only Claude Code and Codex run in a terminal. Tasks on Kimi Code and other brains run as usual, and their chat is their view: Kimi Code's terminal cannot leave its approvals to Piomio. So does Codex on the hub's computer when it signs in with an API key from the vault.
- No terminals on Windows computers; tasks there run without one.
- No "open in editor" yet: open the worktree's folder yourself.

The program that keeps terminals running comes with the app. On a server you can point the hub at your own copy with `PIOMIO_PTY_BIN` (see [Settings](settings.md)).
