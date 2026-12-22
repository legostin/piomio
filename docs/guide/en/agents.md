---
title: Agents and the team
description: The team you start with, what an agent is on disk, making and changing agents in the chat, initiative, which brain answers, favorites, archive and delete, agents bound to a computer, project folders, what agents know, memory, skills and code mode.
---

Piomio is a team, not one bot. Each agent is a role with its own name, face, character, brains and tools, and its own long dialog with you. They know about each other, pass work along and remember what matters about you.

## The team you start with

A new hub has two agents:

- **Assistant** (the default agent): your main helper. It also runs Piomio itself: settings, new agents, keys, connections. Only the default agent can make, change, archive or delete other agents.
- **Researcher**: searches, compares and sums up information from several sources and keeps track of topics. Its tools are limited to the web, the browser, memory, tasks, teammates, schedules and channels.

On the first run the assistant offers a few more roles for your team and builds the ones you want with you (see [First run](first-run.md)).

The default agent's dialog is the start page, and what you write in Telegram goes there too (see [Telegram](telegram.md)). Any other agent can become the default: **Make default** in its menu.

## Every agent is a front desk

In its own dialog, every agent answers quick things at once and sends anything with steps to a task on the side: research, code, checking, browsing, long writing. It picks who does the work (itself or a teammate whose role or skills fit) and on which computer, and asks you one short question only when that is unclear and matters. Questions for a teammate go to them as a message, and the reply comes back into the dialog. How tasks run and report back is in [Tasks, schedules and the Inbox](tasks.md).

In the dialog the agent's own tools only look. Claude Code runs there without its shell and file-editing tools, Codex runs read-only, and Kimi's permission prompts are refused. Running commands and changing files is a task's work.

## What an agent is

An agent is a Markdown file: settings at the top, its instructions below. The format is compatible with Claude Code subagent files.

- The built-in agents ship in the app's `agents/` folder.
- Yours live in `agents/<id>.md` in the hub's data folder (on a Mac `~/Library/Application Support/Piomio`, on Windows `%LOCALAPPDATA%\Piomio`, on a Linux server `~/.local/share/piomio`). Changing a built-in agent writes your copy there, and your copy wins.
- Changes you make to the files by hand are picked up when the hub restarts.
- Which agents are among the favorites or archived is kept in the hub's settings, not in the files.

```yaml
---
name: Chef
description: Plans the week's meals and the shopping list.
avatar:
  color: orange
  shape: flower
brains:
  - claude-code@local
  - codex@local
  - kimi@local
  - api:*
initiative: 1
tools:
  - "*"
skills:
  - "*"
budget:
  backgroundRunsPerDay: 30
---
You plan meals for the family. Ask about allergies once, remember them, and keep lists short.
```

| Field | What it is |
|---|---|
| `name`, `description` | The name, and a line on what the agent is for. Teammates see it when they choose who does a task |
| `starters` | Up to three typical requests for it, in your own words, one line each (at most 80 characters): its empty dialog offers them as buttons |
| `avatar` | The face: a colour (teal, blue, indigo, violet, pink, red, orange, amber, green, slate) and a shape (circle, square, hexagon, diamond, triangle, star, flower, drop). The eyes are drawn from the agent's id |
| `brains` | The brains it may use, in order. `api:*` means every API provider you set up |
| `machines` | The computers it may work on. Empty means any |
| `folders` | Its project folders: `name`, `path`, the computer (`machine`, none for the hub's own), a `note`, and `access: read` for one it only reads (see below) |
| `thinking` | How it thinks for each kind of work: `chat`, `task`, `feed`, `schedule` |
| `initiative` | 0, 1 or 2 (see below). Default 1 |
| `tools`, `skills` | Which tools and skills it may use, as name patterns. `*` is all |
| `budget.backgroundRunsPerDay` | How many times a day it may work on its own. Default 30 |
| `codeMode`, `codeKeep` | Code mode: `beside` or `first`, and the tool name patterns that stay on its list at `first` (see [Code mode](#code-mode)). Absent: off |
| `i18n` | Its name, description and starters in other languages |

## Making a new agent

Tell the assistant: "make an agent for recipes". Or press **New** beside the search and choose **Add agent** (also **New agent** on the Agents page and in the command palette: **Search** on top of the sidebar, Ctrl+K or Cmd+K). A short setup chat opens with the first question already there: "What should the new agent do? Describe its job in a sentence or two, and I'll put it together."

1. Answer in your own words. The assistant asks only what is missing, one short message at a time, starting with a name.
2. A **New agent** card appears: face, name and description. Pick **Colour** and **Shape** on the card, or leave them.
3. Something off? Just say it, and the description follows.
4. It asks how proactive the agent should be; answer in words or pick on the card under **How proactive**.
5. Say yes or press **Create agent**. The card says the agent is on the team, with **Open dialog**, and the setup chat becomes the new agent's dialog.

The assistant also writes three typical requests for the new agent, the way you would say them. The agent's empty dialog offers them as buttons: tap one to send it.

The new agent's id is made from its name. An existing agent is never replaced. A setup chat that made nothing is cleared away when the hub next starts, once it is a day old.

## Changing an agent

Talk to the agent itself: "call yourself Ada", "answer shorter", "show me how you look". It changes its own name, description, face, initiative and instructions, and shows a **How I look** card with the face pickers and **How proactive**. After it has read outside content (a web page, an email), it asks you on a card first. The assistant can change any agent the same way.

The three requests an empty dialog offers change the same way: tell the agent, or the assistant, "offer other requests at the start" or name your own.

The same is on the **Agents** page: **Settings** → **Agents**. Each card shows the face, name, description and badges: the initiative, **built-in** or **yours**, the brain in use (for an agent bound to a computer, the computer and its brain: **LEGOSTIN-PC → Claude Code**), and the agent's own skills. A card (or the pencil on it) opens the agent's own page, right there in the panel; **Agent settings** in the chat's menu opens the same page. It has five tabs:

- **Profile**: **Name**, the face, **Description** and **Starters**, up to three short requests shown as buttons in the agent's empty chat. At the bottom: archive and delete.
- **Character**: **Prompt**, **Initiative** and, for an agent that works on its own, **Background runs per day**; **Triggers** leads to what starts it.
- **Thinking**: **Where it thinks** and **How it thinks**, a preset for each kind of work: chats, tasks, channels and schedules.
- **Abilities**: **Its own skills**, **Tools** (**All tools** or **Only chosen**) and **Code mode**.
- **Access**: **Folders**, **Strict mode**, where every change the agent makes on the computer asks you first, **No limits** (see [No limits](#no-limits)) and **Autonomy and budget**: how freely it works on its goals and what that may cost a day (see [Goals](goals.md)).

There is no Save button: a choice is saved when you make it, a text when you leave its field (Esc puts back what was there). **Change in the chat** at the top opens the agent's dialog instead.

## Initiative

Initiative says how much an agent does on its own, in background work: schedules, channels and background tasks. In your conversations, and in the tasks started from them, it changes nothing.

| Level | In the app | What the app says |
|---|---|---|
| 0 | **Only replies** | Works only when you write. Takes no background tasks |
| 1 | **Suggests** | Can work in the background, but only with read-only tools: finds, summarizes, suggests. The default |
| 2 | **Acts** | Takes actions in the background within your rules; anything external goes through approvals |

What the hub enforces today: below **Acts**, a background run sees only tools that read, plus a few it always may use (notify you, memory, posting to a channel, pages). It proposes actions instead of taking them. A skill you taught it may still use the browser when it runs on a schedule.

Each agent also has a daily budget of background runs (30 by default, 40 for the assistant). When it is used up, further runs that day fail and you get a notice.

## No limits

**No limits** on the agent's **Access** tab is Piomio's `--dangerously-skip-permissions`: the agent stops asking. You can also say it in the agent's chat ("work without limits", "stop asking me"): the agent shows a card, and the mode changes only when you tap yes.

With no limits:

- no approval cards and no auto mode review for its actions, also after it has read outside content;
- on the hub's own computers its brains run without a sandbox and without the network filter: Claude Code with `bypassPermissions`, Codex with `danger-full-access` and no approvals, Kimi Code in `yolo` mode. They run any command, change any file your user can, and reach any address, your own network too;
- the hub's own data and your credentials are no longer closed to it.

What still stands: your rules that deny (**Always deny**), the agent's **Initiative** in background work, the cards that are always yours to answer (installing a plugin, opening a folder, deleting an agent), money (paying, ordering, booking or signing up asks each time), and the policy of a paired computer: there its brains work as that computer's owner allows. In a dialog the agent is still a front desk: commands and file changes go to tasks.

Turn it on only for an agent you trust with your computer, and only on a computer whose data you can afford to lose. Turning it off works at once: what the agent runs without limits stops, and its next turn starts with them. To change the mode from the chat, agents use `hub_agent_access` (`strict`, `default`, `unrestricted`): asking more needs no card, asking less waits for your tap.

## Which brain answers

An agent lists its brains in order; the first one that is signed in and ready answers, and on a limit or an error the next takes over. Within that, the hub picks the model and effort for each request: something light for a "thanks", a quick strong model for the dialog, an everyday one for tasks and the most capable one for deep work. Code goes to brains that can run code. How brains are added and signed in is in [Brains and sign-in](brains.md).

In a dialog, the brain you chose stays first. Tap the picker next to the agent's name in the dialog's header (**How Assistant thinks in this chat**):

- **Auto**, **Fast**, **Balanced** or **Deep**;
- **Exact model and effort** for a fixed **Model** and **Effort**;
- **Brain**: which one answers here;
- **Different for tasks, channels, schedules** opens the chat to set those apart;
- **Connect another brain**.

`/brain` and `/effort` in the chat do the same (see [The chat](chat.md)). The chip after a reply's time shows which brain, model and effort made it.

## Favorites, archive, delete

Every agent has a menu: right-click it in the sidebar, long-press on the phone, or **⋯**. It has **Add to favorites**, **Mark unread**, **Make default**, **Copy link**, **Agent settings**, **Archive** and **Delete**. The default agent has no **Make default**. **Add to favorites** puts the agent's face among the tiles on top of the sidebar (see [Favorites](chat.md#favorites)); **Remove from favorites** puts it back into the list. **Copy link** puts a link to the agent's dialog on the clipboard (see [A link to a chat or a task](chat.md#a-link-to-a-chat-or-a-task)).

**Archive** puts the agent to sleep. It leaves the sidebar and its teammates' lists; its running work stops; its schedules and channels don't run; its dialog takes no messages. Its dialog, memory and settings stay. Archived agents wait behind **Archive · N** at the end of the team list; **Restore** brings one back with everything it had. `/archive` in an agent's dialog shows the same as a card.

**Delete** is for good. It removes the agent's file, its dialog, tasks, schedules and notifications, and takes it out of group chats. Channels it edited pass to the default agent, and skills only it had go back to the whole team. Memory is not touched. The confirmation offers **Archive instead**. When the assistant deletes an agent at your request, it always asks you on a card.

Archiving or deleting the default agent first asks who takes its place.

## Agents on particular computers

An agent can be bound to computers: "let the coder work only on my laptop". It then uses only those computers' brains, never others, and its tasks don't go anywhere else. While none of them is online, its dialog waits for one with a passing line in the chat and answers once it is back; after half an hour it says so instead, and you send your message again later. The same is on the agent's page, in **Thinking** → **Where it thinks**: pick a computer, then a brain on it, and the agent thinks only there, with that brain. A computer with no brain on it can't be chosen: set one up there first. **Anywhere** keeps the ordered list of brains instead, and brings back the list the agent had before. Choosing another brain here also changes what its chats and tasks think with: an exact model picked for the old brain goes away, the preset stays. Computers are covered in [Your computers](machines.md).

## Project folders

Tell an agent where a project lives, in your own words: "the site is in ~/code/site", "my thesis is in Documents/Thesis on the PC". It adds the folder with a card in the chat, and the folder opens when you tap **Allow**. From the next task on, the agent's brains on that computer read and change the files there without asking you each time, and the agent knows each project by its name: "fix the footer on the site" goes to the right folder. "Stop working in the site folder" closes it again, with no card.

An agent keeps two lists of folders:

- **Reads and writes**: a project it works in, like its own folder.
- **Reads**: a place it only looks at ("read my notes in ~/Documents/Notes", "look at the old project, don't touch it"). It reads there without asking, and a change there still asks you like anywhere else in your home.

You see and change both lists on the agent itself: on its card in the chat (ask it "show your profile") and on its page: **Agents** → the agent → **Access** → **Folders**. In the iPhone app the same two lists are under **Folders**: in the agent's menu (hold its row) and in its chat's **⋯** menu. **Add folder** takes the full path; with several computers you choose which one it is on. A folder you add there opens at once, with no card: it is your own act. The same folder added to the other list moves there.

On the hub's Mac a command that only reads (`cat`, `grep`, `git log`…) and has to run outside the sandbox needs no yes when every path it names lies in a folder on the **Reads** list: `cd ~/Documents/Notes && git log`. The agent cannot write there, so nothing it left can change what such a command does. In a **Reads and writes** folder the same commands run inside the sandbox without asking; outside it they are reviewed, see [Approvals and auto mode](approvals.md#the-brains-own-commands-and-files).

The agent still works in a folder of its own for each task, so its notes, drafts, downloads and skills never land in your project. A folder never opens if it is your whole home, a system folder, the hub's own data or one with your keys and passwords (such as `~/.ssh`). On a connected computer, that computer's own settings still decide what the agent may touch there. In a dialog the agent only looks; changing the files is work for a task.

## What an agent knows

Agents are meant to feel like people who know where and when they are. Each turn an agent knows:

- who it is, which brain, model and effort it thinks with, and which computer it runs on;
- the local time: a `[Now: …]` line, refreshed at most every 10 minutes;
- a `[You now]` block whenever something changed: this conversation, its other work, what each teammate is busy with, which computers are online and where you are;
- in its dialog, the tasks it started that are still open;
- when a teammate writes to it or hands it a task, a `[Your recent work]` block: what it lately said in its dialog with you and the tasks it finished.

Its dialog, its tasks and its messages with teammates are all the same agent, so it can say what else it is busy with, and a teammate who asks about something it did with you gets an answer from that work, not "I don't know". For anything older it looks into its own dialog and tasks by itself.

Where you are comes from the iPhone app when you turn on sharing your location on its **Hub** tab (see [The iPhone app](phone.md)). The hub keeps only your last place and forgets it when you turn sharing off.

## Memory

The team remembers what matters about you. Tell any agent "remember that I'm allergic to nuts", or just mention it; agents also save facts as they learn them, and a line under the reply says **Remembered:** with the fact. The facts that matter come back into later conversations by themselves, and a nightly pass tidies memory and adds what was missed.

- Agents remember, change and forget facts without asking, also after reading outside content. Every change is kept in the fact's history and can be undone.
- Secrets are refused: passwords, tokens and card numbers belong in the vault.
- A fact can be for the whole team or for one agent only.

The **Memory** page (**Settings** → **Memory**) shows what the team knows, grouped as **You**, **Preferences**, **People**, **Places**, **Projects**, **Timeline**, **How you like things done** and **Notes**. You can search, **Edit**, **Forget** (then **Undo**), open a fact's **History · N versions**, **Tidy up** and **Export**. Facts that are no longer true wait under **No longer true**. Facts left pending by older versions show under **Waiting for your OK**, with **Remember** and **Don't**.

On disk each fact is a Markdown file in `plugins-data/memory/memory/` in the hub's data folder. With git installed, every change is committed (**History in git** in the Memory plugin's settings).

## Skills of their own

A skill is a set of instructions an agent loads when it needs it. A skill belongs to the whole team or only to the agents it was given to. Each agent's own skills appear in the team list other agents see, so work that needs a skill goes to the agent who has it.

- A skill you teach an agent by showing it in the browser belongs to that agent (see [The browser and teach mode](browser.md)).
- Say "give the invoices skill only to Ada" or "give it back to the whole team".
- **Settings** → **Skills & commands** lists skills, commands and tools. Each skill shows who has it: **Whole team** or the agents' faces. Tap that line to decide in the chat.
- On an agent's page, **Abilities** → **Its own skills** lists the skills that agent holds: **Take away**, **Give a skill** (one that other agents hold), or **Give to the whole team** for a skill only it has.
- Your own skills are folders with a `SKILL.md` in `skills/` in the hub's data folder.

Under each skill the list also says where it came from and whether it is used: **From your requests, 5 Dec**, **Used 9 times, last 2 days ago** or **Not used yet**, and **The last run stopped** when its last run ended with an error. A skill no agent loaded or ran through the hub for 30 days gets the badge **Unused for a month**. Only that is counted: an agent that read a skill's file by itself leaves no mark. Nothing is deleted or archived by itself: a skill an agent saved goes when you say so ("delete the traffic skill"). Agents see the same facts when they list the skills.

### A skill for what you ask again

When you ask an agent for the same job the third time, or the second time on another day, it adds a line to its answer offering to keep the job as a skill, and a card appears: **Save the skill «traffic-home»: … · From your requests: you asked for this 3 times**. Next time the agent does the job with the skill instead of working it out again.

- **Nothing is saved without your tap.** The skill belongs to the agent you asked.
- **A no ends it for good.** Decline the card, or just say "no need": that job is not offered again. A card you left unanswered may come back, no sooner than in seven days.
- **Who decides it is a repeat.** The agent judges whether two requests are the same job; the hub counts them and refuses an offer that is not a repeat yet. Asking again within half an hour counts once, and a request that failed or that you stopped does not count.
- **A job you word differently each time** may be offered a request or two later. At most once in 20 hours, after a request of yours, the hub's quick model groups requests that ask for the same thing in other words (see [Spend](spend.md)).
- **What the hub keeps for this.** A journal of your own requests to each agent in its dialog, for 90 days: what you typed or said in a voice note, the goals of the errands the agent handed out for it, and the names of the skills it used. Not group chats, not tasks, not what pages or tools returned, and not a bare "no" or "thanks". A job you were offered a skill for also keeps the words of up to five of its requests for as long as the agent is there: that is how a no holds for good.

To turn it off, say "stop offering skills for what I repeat" (see [Settings without a field](settings.md#settings-without-a-field)).

When you asked for the job at about the same time of day, the agent may also offer a schedule: see [Reminders, schedules and watched pages](tasks.md#reminders-schedules-and-watched-pages).

## Code mode

Normally an agent calls its tools one at a time: each call is a step of the model, and each answer goes through it whole. With code mode on, the agent can also write a short script that calls the tools as functions and run it in one step: go through forty emails, look each sender up in the calendar, and bring back three lines. The answers stay in the script; the model reads only what the script returns. That is faster and spends less of the brain's limit when the work is many calls in a row or big answers of which little is needed.

It is off by default and is set per agent. Say to the assistant "turn code mode on for Ada", or pick it on the agent's page, in **Abilities** → **Code mode**:

| Level | What changes |
|---|---|
| **Off** | The agent calls its tools one at a time |
| **Beside the tools** | The agent keeps its whole tool list and gets two more tools: one finds a tool by words, the other runs a script |
| **Code first** | Most tools leave the agent's list. It finds them by search and calls them from a script. The list takes about half the context, and less still with many connected services |

At **Code first** the list keeps what an agent uses a step at a time: answering you (buttons, cards, pictures, files), tasks and teammates, skills, memory and the browser. Triggers, pages, channels, [data streams](streams.md), web search, computers and every connected service are found by search. **Tools that stay on the list** changes that: add `web_*` to keep web search there, for example, or `trigger_*` for an agent that sets reminders all day. A change takes effect in the agent's next session.

What a script can and cannot do:

- **The same rules as by hand.** Every call a script makes is checked like the agent's own: reading is free, an action with consequences shows its card, and your "always allow" rules apply. If you do not answer a card soon, the script stops at that step; after your yes the hub does that step itself and the agent does the rest.
- **Only the agent's tools.** A script has no network, files or programs of its own. It reaches a service only through the tools the agent already has.
- **Not the hub itself.** A script cannot change rights, plugins, skills or settings, cannot start another script and cannot use the vault. Those stay the agent's own steps.
- **Limits.** Up to 300 calls and 10 minutes a run.
- **In the audit log.** Each run and each call a script made is recorded, as the agent's own calls are.

A brain's own tools (the shell and files of Claude Code or Codex) are not the hub's, so a script does not reach them.

### Scripts the agent keeps

When a script did a job you will want again, the agent offers to keep it, or you say "keep this as a script". It is saved as a skill with a script, on a card you confirm. Next time the agent runs it in one step instead of writing it again: "the morning summary", and it is done.

- **What it may do without asking.** If you agreed to it in the chat, the card lists actions the script may take with no further card, each one tool with limits: `Without asking: gmail_send_message when to = *@kolesa.kz`. A call outside the limits shows its card as usual. Nothing is pre-approved without a limit, and what changes the hub itself is never pre-approved.
- **After outside content.** Once the agent has read a web page or an email in that conversation, an action to someone you did not approve by name still asks, even inside a pattern like `*@kolesa.kz`.
- **When a run stops** (a service changed, an answer looks different), the agent finishes by hand, fixes the script and tells you in a line what it changed. That needs no card: what the script may do without asking stays as you approved it, and the version before is kept. "Bring the old script back" restores it.
- **On a schedule.** A trigger wakes the agent, and the agent runs the script and answers you. Or the script runs by itself, with no model: see [Runs with no model](#runs-with-no-model).
- **No offers.** Say "do not offer to save scripts" and the agent keeps that as a work rule.

A kept script lives with its skill, in `skills/<name>/script.js` in the hub's data folder, and deleting the skill removes what it was allowed to do without asking.

### Runs with no model

When a kept script does a regular job whole, with nothing for the agent to judge, a trigger can run it by itself: "run the weekly mailing every Friday at nine, without the model". The hub then runs the script at that time, and the agent's model is not used at all, so a run spends none of your plan. In **Triggers** such a trigger says **Script, no model**.

- **What you hear.** What the script returns as text is the run's message. A schedule that reports delivers it to you at its time; a check stays silent until its script has something to tell you. The run is in **Tasks** like any other.
- **What it may do.** Each step is checked exactly as the agent's own would be. In a background run that follows the skill, the actions you approved on the skill's card need no one, even for an agent below **Acts**; anything else that changes something is refused there (see [Initiative](#initiative)).
- **When the script stops** (a step failed, something was refused), the agent takes the run from that point: it finishes by hand, fixes the script and tells you. Only then is a model used.
- **When a step needs your yes**, the task waits for its card with no model. After your yes the hub does that step and the agent does the rest; after a no the run ends.
- **After a restart in the middle**, the hub never starts the script again, since part of it may be done: the agent checks where things stand and finishes.
- **What came in.** A script started by a webhook, a watched page or a trigger's own script gets what came in as data. That is outside content: the run is marked as having read it, so an action to someone you did not approve by name still asks.

Say "let the agent run it again" (or "wake the agent for this trigger") to go back to runs with the model. The trigger's form has the same switch: under **Skill**, **Run its script with no model**. It works for a skill that has a script.
