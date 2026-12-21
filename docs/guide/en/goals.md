---
title: Goals and agents' own work
nav: Goals
description: Agents that work towards goals by themselves: goals you give and goals they propose, research they take up on their own, full autonomy within a daily budget, and the Now pane that shows what an agent works on right now.
---

An agent can do more than answer and run the tasks you hand it. Give it goals, or let it find its own, and it works on them by itself: it decides what to do next, comes back when it said it would, and tells you what it found. Nothing is tied to a fixed schedule. Each session ends with the agent saying when the goal needs it again.

You decide how free it is and what it may spend a day. The **Now** pane beside its chat shows what it is doing this minute and where each goal stands.

## Goals

A goal is an outcome, not an activity: "a shortlist of three flats under $900 near the office", "the site loads in under a second", "know what competitors charged this quarter". Each goal has:

- **what done looks like**, so the agent can tell when it is finished;
- **why** it is worth doing;
- **its kind**: **Research** (reading, searching, comparing: it changes nothing) or **Changes things** (writes files, sends, buys, edits);
- **finite or ongoing**: a finite goal ends when it is done; an ongoing one ("keep the inbox triaged") goes on;
- **where it stands**, the next step and when the agent looks at it again;
- **a log**: what each session did and cost, and what you decided.

## Give a goal or let it propose

Say it in the agent's chat: "make it your goal to find me a flat by March", "keep an eye on the Rust 2027 edition and tell me what affects our code". The agent saves the goal and shows its card in the reply. A goal you asked for in your own words starts at once.

Or ask "what could you work on for me?" and the agent proposes goals from what it knows about you: your recent words, plans, its role. A goal it proposes waits for you. Its card in the chat and its item under **Waiting for you** in the **Inbox** have **Start** and **Not now**.

In the **Now** pane, **Give a goal** and **Suggest goals** open the agent's chat with that request.

## How freely it works

The switch on top of the **Now** pane has three positions:

| Mode | What the agent does |
|---|---|
| **Off** | Works only when asked. Its goals wait: a session at work stops and goes on as soon as autonomy is back on. This is where every agent starts. |
| **Goals** | Works on its goals by itself. It takes up research goals on its own and proposes the rest: a goal that changes things waits for your **Start**. About once a day it looks over its goals for what to take up next. |
| **Full** | Decides itself what to work on and starts its own goals, including ones that change things, within the daily budget. It looks over its goals every few hours. **Full** asks you once in the pane before it turns on. |

You can say it in the chat too: "work on your goals by yourself, up to $5 a day". When the agent itself asks for more room (a higher mode, a bigger budget, more goals at once), the change waits for your tap on a card. Less room takes effect at once.

Whatever the mode, the agent's work on its goals keeps every limit it has: its approvals (see [Approvals](approvals.md)), its folders and computers, the rules you set. A research goal's sessions only read: the hub refuses anything that would change data in them, even for an agent with no limits. When a session reads content from outside (web pages, mail), its goal is marked: a goal that changes things it writes after that waits for your **Start** even in **Full**, and the goal's later sessions count as having read outside content, with the same extra care as any such task.

## The daily budget

**Today** in the pane shows what the agent's own work cost today against its daily budget, in API prices (as on [Spend](spend.md)): its goal sessions, its looks for new goals and the tasks they started. The day ends at midnight in your time zone. **Limits** sets the budget per day (tap $10, $25, $50 or $100, or type any amount up to $500), how many goals it works on at once (1 to 3) and **+$N today**, a little more for today only. The same controls are on the agent's page in **Settings → Agents**, on the **Access** tab, and you can name a budget in the chat. The defaults are **Off**, $10 a day and 2 at once.

When the budget is spent, a session at work stops once its current turn ends, no new session starts, and its goals wait for tomorrow. **Waiting for you** in the **Inbox** says so, with **+$N today** for a little more today. A turn already under way finishes, so the day can end slightly over the budget.

What you ask the agent yourself in its chat is not counted here.

## The Now pane

In an agent's chat, the list button in its header opens the **Now** pane on the right (full screen on a phone). The number beside it is how many of the agent's tasks are open. Its dot is amber while one of them waits for you, breathes while the agent works on a task or a goal, and is blue while a proposed goal waits for you. In the iPhone app a target button, with the goals' dot, sits in the agent chat's header, and tapping a goal card in the chat opens that goal. The app's team list says under an agent's name which goal it works on now, how many goals it proposes, or that today's budget is spent; in the Inbox, a proposed goal has **Start** and **Not now**, and an agent stopped at its budget has **+$N today**. The pane shows:

- **Tasks**: what the agent handed out from its chat and what it does itself, grouped as **Waiting for you**, **At work** (with the live step), **In line** and the latest **Finished**. A task a teammate works on has the teammate's face, a project's task its project's name. A row opens the task; **All tasks** opens the Tasks list;
- the mode switch and **Today**;
- **Now**: each session at work with its live step (**Reading report.pdf**, **On the web…**), how long it has run and what it cost so far; when nothing runs, the next goal due and when the agent looks for new goals;
- **Proposed**: goals waiting for **Start** or **Not now**;
- **Goals**: your open goals, each with where it stands, its progress and its next look;
- the closed goals, folded.

Tap a goal to open it: what done looks like, why, where it stands, the next step, what it waits for, its sessions and spend, and its log. **Work on it now** starts a session right away; **Pause**, **Resume**, **Done** and **Drop** do what they say. A goal that waits for a task the agent started looks again as soon as that task ends, without waiting for its next look.

The chat updates by itself too. When a session finds something worth telling, the agent writes it in its dialog with the goal's card under it. A session that ends without a report is tried again in an hour; after three such sessions in a row the goal is paused and its log says why.

## Where the work runs

Each session is a background task of the agent (see [Tasks](tasks.md)): it can browse, use the computer, start teammates' tasks and work in projects, wherever the agent itself may. The hub that leads the cluster starts the sessions (see [Your computers](machines.md)).
