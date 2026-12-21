---
title: Tasks, schedules and the Inbox
nav: Tasks, schedules, Inbox
description: How a request becomes a task on the side, the task line and the Tasks page, /task and /goal, reminders, schedules and watched pages, what a trigger checks before it wakes an agent, what background runs tell you, the Inbox, the digest and quiet hours.
---

You talk to an agent; the work happens on the side. Anything with steps becomes a task that runs by itself and reports back, and the dialog stays free. Schedules and watched pages start tasks on their own, and what they find reaches you as a message, a notification or a line in the digest.

## How a request becomes a task

You just ask: "compare the three laptops I sent and pick one", "check why the site is slow". The agent you talk to answers quick things itself. Anything that needs steps or deep thought goes to a task at once, one task per request: two requests in one message become two tasks. The agent says in one line what it started, and a task line appears in its reply.

The agent also chooses:

- **who does it**: itself, or the teammate whose role or skills fit better;
- **where**: the computer whose files, apps or hardware the work needs (rendering, 3D and model training go to a computer with a strong graphics card); the task uses a suitable available brain on that computer;
- **how hard it is** (fast, balanced or deep) and what it is about (code, analysis, writing, research, an errand). From that the hub picks the brain, model and effort.

You can choose yourself, in the request: "do it on the MacBook, on Opus, high effort". The task then runs on that computer, with that model and that effort, on the brain that has the model. Name only what matters to you; the rest the agent and the hub pick as usual.

If the right agent or computer is unclear and it matters, the agent asks you one short question first. A task placed on a computer that is offline waits for it and starts when it comes online (for up to a day). Agents bound to certain computers never start tasks elsewhere (see [Agents and the team](agents.md)).

Creating a task puts it in the queue; it does not confirm that its brain has started. At each start, including a retry, the hub checks installation and sign-in on the selected computer and reads the agent's current settings. If the preferred brain is unavailable, cannot open a session or has reached its limit, the task can use another suitable brain. A brain explicitly required for the task stays mandatory, as does its computer. If no option works, the failure reports the actual reason instead of assuming that you have not signed in.

### Short errands

A short errand (a lookup, a quick check, a figure, a short answer: minutes, nothing to keep) is not shown as a task. The agent's message says **Legost is thinking about “Visits to legost.in”**, and the answer comes to the chat when it's ready. Errands stay out of the Tasks page. Their working thread is removed a day after they finish, and so is their folder, unless a file from it was shown in a chat. An errand that is still going after 15 minutes, or that asks you something, becomes an ordinary task with its task line and a place on the Tasks page.

### Rules for where work goes

Say once, to any agent, how some kind of work should always go: "run renders on LEGOSTIN-PC", "code goes to Codex", "research is for the researcher", "Piomio project tasks: on the MacBook, Opus, high effort". The agent saves it as a rule: the kind of work in your words, and any of a computer, an agent, a brain, a model and an effort. From then on every agent's dialog follows it when it starts tasks. What you say in a request itself wins over a rule. "What rules do we have?" lists them, and "drop the render rule" removes one.

The hub applies the rules too, to every task before it starts, whoever started it: an agent in a chat, a schedule, a channel. A quick model reads the rules and the task and says which rules fit; it is a bare session on a brain signed in on the hub's computer, on its cheapest model, with no tools. The task takes the computer, brain, model and effort those rules name, wherever its starter named none. Several rules can add up: the computer from one, the model from another. When no rule fits, or no quick model can answer, the task runs as it was started. A rule never moves a task to a computer its agent does not work on or to a brain the agent does not have.

**Settings → General** has the same list under **Rules for work**: **Add a rule** and the pencil open a chat with the assistant, the bin removes a rule. The **Memory** page shows the rules too, with **Forget** on each.

### The task line

The task line sits inside the agent's message. It shows the agent's face (pulsing while it works), the title, the computer when it isn't the hub's own, and the status. While the task runs, the status is its current step: **Reading report.pdf**, **Running: npm test**, **On the web…**.

| Status | Meaning |
|---|---|
| **queued** | Waits for its agent's brain to be free, or for a brain or computer to come online (**waiting for LEGOSTIN-PC to come online, then it starts**) |
| **running** | Working |
| **awaiting approval** | An action needs your yes (see [Approvals and auto mode](approvals.md)) |
| **awaiting reply** | It asked a question and waits for the answer; a project task also waits like this for [your check of its work](workflows.md#checking-the-work) (**Ready to check · 3 items**) |
| **paused** | The brain hit its plan's limit and the task carries on at the reset (**resumes 14:30**), or you paused a goal |
| **done** | Finished |
| **failed** | It didn't work out |
| **cancelled** | Stopped by you or the agent |

On long work a task says where it is at real milestones: **found the cause, fixing it**, **three of five checked**. Its latest word stands under the task line with the time, and on the task's page under **Latest update**, until the task ends. Nobody is woken for it; everything the task wrote is in its thread.

Tap the line to open the task.

### When it is done

The result goes back to the agent who started the task, and it tells you the outcome in a few lines, in its own words. If you wrote about other things in the meantime, the report comes as a reply to your original request.

### When it hits a wall

A task doesn't stop at the first obstacle. When a step fails (a site doesn't open, a folder is closed, a tool refuses), it tries other ways to the same result, two or three really different ones, before it reports that something can't be done, and then it says what it tried and what would unblock it. It never works around your own "no" on an approval. When a task still comes back without what you asked, the agent who started it tries once more another way before telling you it failed.

It doesn't go on starting the same work over and over. After two attempts, a third starts only once you've written since the last one ended: until then the agent tells you what is in the way (a computer's commands are off, a folder isn't open, a key is only on another computer) and asks for the access it needs. Before it places work on a computer, it sees what that computer allows: its brains, whether commands are on, its folders.

The hub doesn't give up on a task either:

- **No brain connected** (the computer just woke up, a brain is restarting): the task waits and starts as soon as one is back, for up to 30 minutes (a day for a task placed on a computer).
- **The brain broke off mid-work**: the task goes on from where it stopped, up to three times.

Only after that does it fail.

A task you started yourself (with `/task` or **New task**) ends with a notification, **Done: …**, in that agent's dialog. A task that fails sends **Didn't work out: “…”**, saying why. A background check started by a trigger, and an agent's own work on a goal, fail quietly: no banner and no sound, only a row in the Inbox (see [The Inbox](#the-inbox)).

### Questions both ways

A task can ask whoever started it. The agent in your dialog answers from what it knows; otherwise it asks you in one short message and passes your answer on. Meanwhile the task line says **awaiting reply**, and the task's page shows the question under **Asks**.

Ask the agent "how is the laptop task going?" at any time. It looks into the task's thread and tells you what the task has done, what it is doing now and what it last said. It sees this for the tasks it started and its own; of other tasks it sees only the status and the result. You can also have it ask the task itself: "ask it what it has found so far". The task answers without stopping its work, and the answer comes to your dialog as the agent's message.

You can add to a task while it runs. Tell the agent "for the laptops, only ones under 1.5 kg", and it sends that into the task, which takes it at its next step. A finished task picks up again with a new note. You can also write on the task's own page, also once the task is over: a finished, failed or cancelled task goes back to work with what you wrote, and the agent that started it learns what you added and gets the new result.

To stop a task, say "stop that", or press **Cancel** on the task's page. **Stop** in the dialog only stops the agent's current reply, not the tasks it started.

### Limits

- At most 4 tasks run at once on the hub, and each brain on each computer runs **Parallel sessions per brain** at a time (2 by default, in **Settings** → **General**). The rest wait in line; your own dialogs never do.
- A task can start sub-tasks, at most three levels deep.
- When the hub restarts, tasks that were running are queued again.

## The Tasks page

**Tasks** in the bottom row of the sidebar carries a dot while tasks are active (its hint says how many). The page lists everything agents work on:

- **Work**: your requests, delegated work and messages between agents;
- **Channels**: every run of a channel's editor (see [Channels](channels.md));
- **Schedules**: runs started by schedules and watched pages, and above them, under **Set up**, the schedules themselves. Tapping one opens the agent's chat to talk it over.

A [project's](projects.md) task has its project's name on its row and opens on its page in the project, with its workflow, wherever you open it from: this list, its line in a chat, a notification, the Computers list, the agent's **Now** pane. A workflow's steps are not rows of their own: a link to one opens its task on that step.

An agent's own tasks are also one tap away in its chat: the list button in the chat's header opens the **Now** pane with them (see [Goals](goals.md#the-now-pane)).

The tasks are grouped the same way as in an agent's **Now** pane, by what they need: **Waiting for you** first (a question, an approval card, a paused or interrupted task), then **At work**, **In line** and **Finished** (done, failed and cancelled), the latest change first in each group. Each row shows the agent, who started it (**you**, **agent** or **trigger**), **background** for background tasks, and the status. Search by title and goal above the list.

**Finished** shows its latest five; **Show 7 more** opens the rest of the last month. Tasks that finished more than a month ago step behind a row at the end of the group (**12 earlier tasks, finished over a month ago**): tap it to see them, or search, which looks through all of them. The bin beside that row deletes them in one go, after asking. A task that is still open stays in its group whatever its age.

**New task** opens your default agent's chat with "I have a task for you": say what you need there, and the agent takes it or hands it to a teammate. **Fill in a form** next to it is the second way to the same thing: **What needs doing**, an optional **Title**, the **Agent**, and **Background task** (runs without you, within the agent's initiative). Ctrl+Enter or Cmd+Enter creates it.

A task's page has **Cancel** while it runs and **Retry** once it is over. Its summary shows the **Goal** and the **Result**; **More** opens them in full, and a sub-task links to its parent. Below is the task's own conversation with a field to write in. Turn on **Show steps** in the **⋯** menu to see each tool call.

### Deleting a task

A task that is over (done, failed or cancelled) can be deleted: **⋯** at the top of its page, then **Delete**, and a confirmation. It goes for good with its conversation, its notifications and its folder of files; a file from that folder that a chat still shows stays. A task that is still going has no **Delete**: cancel it first.

A project's task has the same **Delete** on its page. Its worktree goes with it, so what was not committed there is lost; a branch that is not merged stays in the repository. If the worktree cannot be removed now (the project's computer is off), the task stays and Piomio says why.

The trash button on the **earlier tasks** row deletes all the finished tasks older than a month that the row holds, after one confirmation. A task that still has a worktree is left where it is, and Piomio says how many stayed: delete those from their own pages.

The same works in the chat: ask an agent to "delete that task" or "delete the tasks that finished over a month ago". An agent deletes only after you confirm on a card, every time.

For work you want to plan ahead, with projects, a queue, priorities and cards agents take by themselves, there is the [Kanban board](kanban.md): a card there is the plan, and each of its runs is a task here.

## /task and /goal

`/task <what to do>` starts a task for the agent of this chat at once, without the model deciding anything: **Task started: …**, then **Done: …** at the end.

`/goal <what to reach>` sets a long goal. The agent works toward it round after round on its own: after each reply the goal is queued again, until the agent reports it reached or says it is blocked and asks you. The task line shows **round 3 of 20**.

- Each chat has one goal; a new `/goal` replaces the open one. `/goal` alone shows it.
- After 20 rounds the goal pauses and you get **Goal paused: …**. `/goal resume` gives it 20 more.
- `/goal pause` (or `stop`), `/goal resume` (or `continue`), `/goal clear` (or `cancel`).

`/goal` is one push in one chat. Goals an agent keeps and comes back to by itself, with its own budget, are on [Goals](goals.md).

## Reminders, schedules and watched pages

Say what you want and when:

- "remind me tomorrow at 9 to call the bank";
- "every weekday at 8:30 tell me the weather and my first meeting";
- "watch this page and tell me when the price drops below 500";
- "when this webhook fires, sort the order".

The agent sets it up and says in one line when it runs. `/schedule` does the same: `/schedule every Monday at 10 a summary of last week`, or `/schedule` alone to see what you have.

| Kind | In the app | What it does |
|---|---|---|
| Schedule | **Schedule** | Repeats in your time zone, written as a cron line such as `0 9 * * 1-5` |
| One-time | **One-time** | Fires once at the given time, like a reminder |
| Watch | **Watch** | Checks a page or JSON every N minutes (at least 5, an hour by default) and starts the agent only when the value changes |
| Webhook | **Webhook** | Gives you an address with a secret; an outside service posts an event and the agent handles it |
| Review | **Review** | A regular look through memory, tasks and upcoming plans; writes only if something matters |

You never write the cron line yourself: the agent turns your words into it. Times are in the hub's time zone. The assistant starts with one review, **Daily review**, at 10:00 and 18:00 on weekdays.

A schedule can name a computer. If that computer is offline when it is due, the run doesn't start and you get **“…” did not run**. A schedule can also follow a skill you taught (see [The browser and teach mode](browser.md)), and when that skill has a script that does the whole job, run it with no model at all (see [Runs with no model](agents.md#runs-with-no-model)).

An agent may offer a schedule itself. After it saved a skill from a job you kept asking for (see [A skill for what you ask again](agents.md#a-skill-for-what-you-ask-again)), and you asked for that job at about the same time of day on three different days, it asks once, with buttons in its message, whether to send it by itself at that time, on weekdays or every day. Yes makes an ordinary schedule that wakes the agent with the skill: change, pause or delete it like any other. After a no it does not ask again.

A schedule, or any trigger, can also start tasks of a project: "every night, update the dependencies of the site project through Classic CI". Each run gets its own branch and goes through that workflow (see [Workflows](workflows.md#schedules-and-triggers-that-start-project-tasks)).

Limits: each schedule runs at most 24 times a day unless you raise it; a run is skipped while the previous one is still going; runs missed while the hub was off catch up once; addresses on your local network can't be watched unless you turn on **Allow watching local network addresses** (open **Settings** at the bottom of the **Triggers** section, see [Triggers](settings.md#triggers)). A watched page that takes more than 10 seconds to read (very large or very deeply nested) is not compared: its check ends with an error on the card.

To change or stop one, say so: "pause the weather schedule", "delete the price watch". The same is on the **Triggers** page (**Settings** → **Assistant** → **Triggers**): **New trigger**, and on each card the **On** switch, **Run now**, **Check** (for a watch), **Change in the chat**, **Edit in a form**, the **Journal** and **Delete**.

If you had turned the old Triggers plugin off, the update to the version where triggers are part of Piomio turns each of your triggers off instead, so nothing that was paused starts or catches up by itself, and tells you so once in the Inbox. Turn on the ones you want in the chat ("turn on the morning brief") or with their **On** switch.

## What can start a trigger

A trigger waits for something to happen. What it waits for comes from one of three places, and one trigger can listen to several:

| Where | What | Examples |
|---|---|---|
| Built in | A time, a page or a webhook | a schedule, a one-time reminder, a watched page, an address that takes events |
| The hub's own events | Something inside Piomio | a task finished or failed, a computer came online or went offline, Piomio started or the computer woke, a channel got a post, an approval is waiting |
| A plugin | Whatever the plugin watches | a new item in an RSS or Atom feed (`web.rss_item`), a plugin you installed or an agent built |
| An app through Composio | An event in an app you connected through Composio | a new Gmail message, a Slack message, a GitHub push (`composio.event`) |

Ask in the chat: "when a task of mine fails, tell me on Telegram", "when this blog has a new post, summarize it". The agent can list what is available and sets the trigger up for you. A feed is read at most every 10 minutes. When a trigger starts listening, the first read only remembers what is already there, and then each new item starts the trigger once; items that came out while nothing listened are not sent. A feed that can't be read starts nothing and is tried again later.

Text that comes from the internet or from outside (a page, a webhook, a feed, a plugin you installed) is treated as untrusted: the agent it wakes is told not to follow instructions inside it. The hub's own events are not treated as outside text, with two exceptions: a channel's new post always is, and a finished or failed task, or a waiting approval, is when that task or its conversation read something from outside.

### When Piomio starts, and several conditions in one trigger

A trigger can start when Piomio begins working on a computer: "when Piomio starts, check my mail". Two things count:

- **A launch**: the app was opened or the server's service started, also after an update or a restart.
- **A wake**: the computer woke from a sleep of a minute or more. On a Mac the wake counts when you first touch the keyboard or the trackpad, so the short wakes a sleeping Mac makes by itself at night start nothing. On Windows and Linux every such wake counts.

This is about the computers the hub itself runs on. If your hub runs on several (see [Your computers](machines.md)), a start on any of them counts, and the trigger can be told which one: "when Piomio starts on the MacBook". One of them taking the work over from another is not a start. A computer that is only connected to the hub to do work for it is heard of differently: ask for "when the PC comes online".

One trigger can have several conditions, and any of them starts it: "every day at 9, or when Piomio starts if it hasn't run for more than a day". A condition from the hub's events, a plugin or an app can ask that the trigger has not run for some time, by any of its conditions; that is how the example runs daily, and at a start only after a day without a run. A trigger has one built-in condition (one schedule, one page or one webhook): put several times into one schedule ("at 9 and at 18"), or make a second trigger. The **Triggers** page shows all of a trigger's conditions; extra ones are set in the chat, not in the form.

A schedule's run missed while the hub was off still catches up once at the start by itself. A trigger that also listens to the start with "if it hasn't run for a day" is not started twice: the catch-up counts as its run.

### Events from apps connected through Composio

An app you connected through Composio (see [Apps through Composio](plugins.md#apps-through-composio)) can start a trigger: a new Gmail message, a Slack message, a GitHub push, a new Calendar event, and whatever else Composio offers for that app. Ask in the chat: "when I get an email from the bank, summarize it", "when someone writes in #support, tell me". The agent looks up the app's events and their settings, and sets the trigger up.

- Apps that tell Composio at once (Slack, GitHub…) arrive within seconds. Apps Composio checks on a timer (Gmail, Google Calendar…) take up to their polling interval, 2 minutes at the shortest.
- When the hub's address, `PIOMIO_PUBLIC_URL`, is an https address the internet can reach (your own domain in front of a server, say), the hub first checks that the address really leads back to it: it asks for a page of its own there and expects its own answer. Only then does it register a webhook in your Composio project, and it checks the signature of every delivery. Until the first signed delivery arrives it also listens the other way, in case the address can't be reached from outside.
- The hub keeps one webhook in your project. Every 15 minutes it checks that the address still leads back to it and that the webhook is still as it set it up; if not, it listens the other way again and puts the webhook right. When the address stops leading to the hub (you change or remove `PIOMIO_PUBLIC_URL`, or it can't be reached any more), the hub removes its webhook from your project, so your apps' events don't keep going to an address that may not be yours, and registers one again once an address works.
- Otherwise the events come over Composio's realtime channel. Composio calls it internal, so it may change without notice. Events that happen while the hub is off, or while the channel is reconnecting, are missed on it. The **Access from anywhere** link never carries webhooks, so a hub reached only through it uses this channel, and the hub's log says why.
- The hub never takes over a webhook you set up in your Composio project yourself. If the project already sends its webhook somewhere else, the hub leaves it as it is and uses the realtime channel; the agent tells you so.
- Composio keeps one listener per event for each app account, so the hub does too. To listen to two repositories or two channels with the same event, the agent makes one trigger whose settings cover both, if that event's settings allow it, with a check that tells them apart. If your Composio project already listens to that event on that account (you set it up on Composio's site, say), the hub takes it over: it gets the trigger's settings, and it is turned off when the trigger goes.
- What an app sends is outside content, like a web page.
- Sign an app out and its triggers stop listening; the hub tries them again with a pause that grows up to 30 minutes, so they pick up once you sign in again. After a new sign-in they move to the new account by themselves. A restart or a move of the hub to another computer doesn't stop them; deleting the trigger does, a few minutes later.
- Remove the Composio key and the triggers get no events until you store a key again. Turning the Composio plugin off doesn't turn off the events it set up at Composio: they are turned off the next time the plugin runs, or you can turn them off on Composio's site.

## What a trigger does before it wakes an agent

A trigger doesn't have to wake its agent for everything that comes in. Ask for a check first, in your own words: "watch this webhook and wake me only for failed deploys", "check the shop page every hour, keep a note when the price moves, and wake me only below 500". The agent sets up the check, tests it and tells you what it will do.

Each time something comes in, the check ends in one of three ways:

| Outcome | What happens |
|---|---|
| Wake | The agent starts its task as before, with what the check found |
| Note | Nothing starts: the agent keeps a short note and sees it before its next reply |
| Drop | Nothing happens; the trigger's history says why |

A trigger without a check wakes its agent every time, as before. A trigger can also gather what comes in for a few minutes and look at it all at once; when very many events arrive in a minute, it does that by itself.

### A script that only reads

The agent can write a short script for the trigger. The script reads and decides; it changes nothing in the hub. It can use the agent's tools that only read (mail, a calendar, a search), reach the sites listed on the trigger, ask a quick model, and remember a few values between runs. A run that fails or is cut short keeps none of what it meant to remember, so the next one starts from the same place. It has no tools that send, post, buy, delete or change anything: whatever needs doing waits for the agent. It reaches only the sites you approved, and it may send requests there, including POST (searches and API queries often take one). Browser, web, voice, transcription, computer, vault and hub tools are closed to scripts. Each run gets 2 seconds of computing, 30 seconds in all and 50 calls.

The sites a script may reach are part of the trigger, and the card that asks about a new one says the script may send requests there. When the agent wants to add one the trigger didn't have, it is asked like any outside action: on a card for you, or by auto mode's reviewer (see [Approvals and auto mode](approvals.md)). After the agent read something from outside, the same goes for the addresses a trigger listens at, since the address itself is sent to that site: a watched page or a feed on a site the trigger didn't read from before is named on the card.

### A quick check in your words

Say what matters and what doesn't: "only failed deploys", "letters from clients and invoices, not newsletters". A quick model reads what came in, what the script found and the trigger's last notes, and chooses wake, note or drop. It is a bare session on a brain signed in on the hub's computer, on its cheapest model, with no tools: text inside what came in can at most change its choice. Each trigger has 200 quick checks a day unless you ask for more; its script's own questions to the quick model count toward them too. When no quick model can answer, the agent is woken as before while the day's runs last, and after that a note is kept, so nothing is lost.

### Notes

Before its next reply, in a chat or a task, the agent sees a short list of what its triggers noted since it last looked. A note made from outside content (a page, a webhook, an email) shows there only as a count, never its text, so a stranger's words never land in every chat. The agent reads such notes in full when they matter, and treats what it read the way it treats a web page (see [After outside content](approvals.md#after-outside-content)); so does a task woken by a check that read outside content. Notes are kept for 30 days, at most the newest 500 of each trigger.

### Webhooks signed by the sender

A webhook can check the sender's signature instead of a secret in the request: GitHub (`X-Hub-Signature-256`), Stripe (`Stripe-Signature`), or any service that signs with HMAC-SHA256. Say "make this webhook check GitHub's signature". The assistant asks for the signing secret on a secure card in the chat; it goes straight into the vault, and the agent never sees it. Set the same secret in the sender's webhook settings. A webhook with a check is answered at once and checked right after. A delivery the sender repeats is handled once when the sender names its deliveries, as GitHub does; Stripe and services that only sign with HMAC don't, so the check itself has to notice a repeat (the agent writes it to).

### Ask the agent to test it

Before it tells you a trigger works, the agent tests it: on a sample, on the trigger's last real events, or on examples it writes. A test runs the whole check and shows what each step decided, with nothing carried out: no task, no note. You can ask for one too: "test the deploy trigger on its last five events". And you can ask "why didn't it wake me for that email?": the agent reads the trigger's history, where each run says what the script and the quick check decided and why. The history keeps a trigger's last 20 runs however old they are, and up to 200 from the last 14 days.

## What a background run tells you

A run nobody watches ends in one of two ways.

**Reports.** A one-time reminder, and a schedule that runs at most three times a day, are reports: at its time the agent's final reply arrives as its message in its dialog and in Telegram, captioned **scheduled, 09:00**.

**Checks.** Watches, reviews, webhooks and more frequent schedules decide on their own whether you should hear about it:

| Level | What happens |
|---|---|
| silent | Nothing worth saying; kept just for the record |
| digest | Useful but not urgent; waits for the next digest |
| notify | Worth interrupting you now |
| ask | Needs your decision; comes as a question |

Agents are told to be conservative and interrupt only when it really matters. Under a check's notification there are three buttons: **useful**, **less often** (a watch checks half as often, a review drops one of its times, and a trigger with a quick check is told once to be stricter) and **turn off** (the schedule stops).

Below the **Acts** initiative, a background run can only read and suggest (see [Agents and the team](agents.md)).

## The Inbox

**Inbox** in the bottom row of the sidebar, with the number of unread items, collects what came in for you: reports, notifications, questions and digests.

- At the top: **Digest at 19:00 · 3 items** and **Collect now**, which has the assistant write the digest right away.
- **Waiting for you**: everything your agents wait for, each answered right there (see [Waiting for you](#waiting-for-you)).
- Then everything by day. Click a row to read it; **Open in chat** jumps to the card, and **task →** to the task behind it.
- A background run that failed is a row there too: what failed and why, with **task →** and **trigger →**. Nothing announces it. There is one row while the trigger keeps failing, and it goes away by itself once a run goes through. A trigger whose check fails five times in a row is still said aloud, once.
- **Behind the scenes** holds what didn't reach you directly, each with why: went into a digest, silent, a duplicate, quiet hours, the rate limit, a muted schedule.

Opening the Inbox marks what you see as read, and reading the chat it came to counts too. Read is not answered: a question stays under **Waiting for you** until you answer it or press **Done**.

Notifications and questions also come as cards in the dialog of the agent that raised them, and to Telegram when it is connected (see [Telegram](telegram.md)). The app shows a short toast for each one. The desktop app that runs your hub shows them, and every message an agent writes to you in a chat, as the computer's own notifications while you're not looking at its window; a connected iPhone gets them as pushes ([The iPhone app](phone.md#notifications)).

### Waiting for you

One list holds everything an agent cannot go on without: an approval card, a question with buttons, a task that asked you something or stopped at a **You decide** stage, a secret an agent asked for, a notification that ends with a question. It is the same list on every device, oldest first, and an item leaves it everywhere the moment it is answered anywhere.

You answer where you see it, without opening the chat:

- an approval has **Allow** and **Deny**, with a warning when the agent has read outside content;
- a question has its buttons, a field for your own words, and **Done**, which puts it away without an answer;
- a notification that asks something has the field and **Done**; writing in its chat after it answers it too, and only looking at it changes nothing;
- a **You decide** stage has **Approve** and a field to say what to change, with the results of what already ran after it;
- a choice a project task's coder left to you shows its options with the coder's pick marked **going with this** (see [Workflows](workflows.md#questions-that-do-not-stop-the-work)); these never interrupt, they only wait in the list;
- a secret is typed only into its card in the chat: **Open** takes you there;
- an action auto mode stopped, after which the agent did nothing else, has the reason and **Allow** (see [When auto mode stops something](approvals.md#when-auto-mode-stops-something)). It only stands in the list: no card in the corner, no banner, no push. It leaves when you allow it, press **Done**, write in that chat, or after a day;
- a task or a reply that has waited more than ten minutes for a brain or a computer that is not connected is a line that says which computer. There is nothing to answer, so it is not counted in the numbers, and it leaves once the work starts.

**Later** on an item puts it off: **In an hour** or **In the morning** (when quiet hours end). It leaves the list and the numbers on every device, and comes back by itself with one notification without a sound. What it waits for goes on meanwhile: an approval that runs out while put off still runs out. Under the list, **Put off: 2 · back at 19:30** with **Bring back** returns everything at once.

Where it shows:

- **The Inbox**, under **Waiting for you**. The number on the Inbox icon and in the top bar counts these items, and the browser tab's title carries it too.
- **A card in the corner** of whatever you are looking at, when something waits in a chat that is not on screen: one at a time, **1 of 3** when several wait. Its clock button is **Later**: the item is put off for an hour, on every device.
- **A mark on the agent's row** in the sidebar.
- ⌘⇧U (Ctrl+Shift+U) opens the chat where something has waited longest, then the next one. **Next waiting** in the search does the same.
- **The desktop app** shows a banner you can answer without opening the window (see [Install on a Mac or PC](install.md#notifications-you-can-answer)).
- **The iPhone** gets a push for a new approval or question ([The iPhone app](phone.md#notifications)), and Telegram gets approval cards ([Telegram](telegram.md)).
- **A browser tab in the background** can show the browser's own notification: the Inbox offers **Turn on**, also while nothing waits.

When a task asks for several approvals in a row, you hear of the first at once and of the rest together: one banner or push, **3 more requests wait for your answer**, some twenty seconds later. The list still shows each card. One hour later the reminder for them is one notification too.

**Earlier**, a folded line under the list in the Inbox, keeps what waited before and how it ended: allowed or denied, answered, put away, expired with no answer, no longer asked, or the agent stopped waiting. It also says where you answered from when the hub knows (the phone, Telegram). It holds the last 50 from the past 30 days and is only for looking: a row opens the chat it was asked in.

A question with buttons is one of two things. An agent stopped in the middle of its work to ask (see [Quick replies](chat.md#quick-replies)). Or an agent ended its message with buttons, in its dialog or a group chat, and nobody tapped one. That second kind waits while its message is the last thing said in the chat. A tap, your own words in that chat, or **Done** take it off the list, and so does the agent writing there again. After **Done** the buttons in the chat still work. Buttons nobody touched for three days leave the list by themselves, and nothing waits in a chat that is in the archive.

A task that stops for you (a **You decide** stage, a review, a spent budget) is announced whatever the hour: in quiet hours, or when the agent has already used up its notifications for the hour, it comes without a sound instead of waiting for the digest. Its banner on the desktop goes away once you answer.

Nothing is announced for a chat you are looking at in a window that has focus: the card is in front of you already. A chat left open counts as looked at for three minutes after you last moved the pointer, typed, touched or scrolled there; after that banners and pushes come again, until you are back.

In the chat: "what is waiting for me?", "remind me of the invoice approval in an hour", "bring back what I put off".

## The digest

At each **Digest times** moment (09:00 and 19:00 by default) the hub gathers what waits for a digest, sections plugins add and the last day's channel headlines (up to 6 channels, 5 headlines each). The assistant writes a short digest from it: **Morning digest**, **Afternoon digest** or **Evening digest**, in its dialog and in Telegram, with its sources under it. If it isn't written within three minutes, the hub sends a plain card with the same sections.

No waiting items means no digest: channel headlines alone don't make one. "Send me the digest now" works too.

## Quiet hours and time zone

Say "turn on quiet hours from 22:00" or "my time zone is Asia/Almaty", and the assistant changes the setting. The same is in **Settings** → **General**:

- **Time zone**: for schedules, quiet hours and digests. At first it is the `TZ` environment variable or the computer's own zone.
- **Quiet hours**: on by default, 23:00 to 08:00. Urgent notifications go into the digest instead, questions still come, and Telegram messages arrive without a sound.
- **Digest times**: when digests go out.

One agent can be kept quiet by itself: say "keep Leo's news for the digest", and what Leo notifies no longer interrupts you and waits for the next digest. An approval, a question and a task that stopped for you still reach you at once. "Let Leo notify me again" turns it back.
- **Notifications per hour**: the limit on urgent notifications per schedule (4 by default). Over it, they go into the digest. The same notification within six hours is kept silent.
