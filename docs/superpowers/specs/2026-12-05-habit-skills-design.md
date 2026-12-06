# Habits: an agent offers a skill when the person asks for the same thing again

Status: approved by the person on 2026-12-06 ("Одобряю, к плану"). Plan: `docs/superpowers/plans/2026-12-06-habit-skills.md`.

The person, 2026-12-05: "хотелось бы саморазвитие агентов добавить, возможно в режиме что агент предлагает создать
скилл, если действие повторяется". Their examples of what repeats: "пробки посмотреть, маршрут до дома построить,
новости посмотреть". Of three outcomes offered they chose two: next time the agent does it at once and the same way
whatever words are used, and the agent offers to send it by itself when the requests come at the same time of day.
A one-tap command or button for the skill was set aside.

Of the ways to notice a repeat they first chose the hub's own journal with no model. The builder check showed that
the hub alone cannot tell that two requests are the same job (below), so the roles changed: the hub collects, the
agent judges. Asked whether to add grouping by a model now, the person answered: "го, но не ночью, ночью компьютер
может быть отключен". I read that as: add the grouping now, and never tie it to an hour of the night.

This is the first of two projects that came out of the study of Hermes Agent and OpenClaw
(`.claude/reports/Hermes OpenClaw Orca против Piomio.md`, not in git). The second, deeper work with memory (search over
all past conversations for the agent and the person), is a separate design and is not part of this one.

## Why

People who love Hermes Agent name its self-made skills as a reason to come; the same loop is its most specific
long-run complaint: skills made silently from one-off work pile up and make it worse, and the agent always believes it
did well. What survives three months with any of these products is a regular small job with a message at the end.

The person's examples are that kind of job: a short everyday request with the same givens each time (the same home,
the same news topics, often the same hour). A skill gives three things here: the same result every time, a fast run
that spends little of the plan, and less to do for the person, up to not having to ask.

Piomio already offers a skill in two narrow cases (below). The general case is missing, and the agent has nothing to
compare with: after its session is renewed it knows a recap, not how it did the same job last week.

## What the code does today

- **Routines in the browser.** What the person does alone in the agents' browser is journaled; `findRepeats`
  (`plugins/browser/server/journal.ts`) returns earlier sessions of the same routine when it was seen three times in
  all or twice on different days, never for a routine the person said no to and not again within seven days of an
  offer. The agent then offers to take the routine over.
- **Scripts in code mode.** One prompt line (`packages/core/src/prompt.ts`, the code-mode block): a script that did a
  job the person will want again is worth keeping; offer once, in a line; not for one-off work, not again after a no.
  It exists only when the agent's code mode is on and the turn is not a background one, and it relies on the agent
  noticing the second ask by itself.
- **Dialogs are a front desk.** A dialog hands anything with steps to a short errand or a task at once
  (`task_delegate`); the result comes back in a later turn that the person did not start. The agent that answers is
  often not the one that did the work.
- **No tool tells what the job was.** There is no route tool with an address: `show_map` takes coordinates and its
  first stop is where the person is now. The hub's own routing (`packages/core/src/routing.ts`) has no traffic data,
  so a traffic question goes to the browser or a search. The same job can be done with different tools each time.
- **Words tell little.** The memory plugin matches text by stems weighted by rarity, with no embeddings
  (`plugins/memory/server/text.ts`, `recall.ts`). "пробки до дома", "как там на дорогах домой" and "сколько ехать
  домой" share one stem, "дом", which is as much as "маршрут до дома" and "маршрут до аэропорта" share.
- **Saving a skill.** `hub_skill_save` (`packages/core/src/tools/hub-tools.ts`, `packages/core/src/taught-skills.ts`)
  writes `<dataDir>/skills/<name>/SKILL.md` (frontmatter `taught: true`) with optional files, `sites`, pre-approved
  steps (`allow`), `apps` + `machine` for a Mac skill, `replaces` and `script`. It always comes to the person on a
  card: it is in `NO_STANDING_YES` (`packages/core/src/approvals.ts`), so neither a standing rule nor auto mode can
  answer it. Its description speaks only of skills the person showed in the browser or in a Mac app.
- **A card has two answers.** An approval is `approve` or `deny` on the web, the iPhone, the security console and
  Telegram alike; an unanswered card expires after 24 hours.
- **Whose skill.** A taught skill belongs to the agent that learned it; `hub_skill_assign` gives it to others.
- **Running one.** `skill_load` returns the instructions; a skill with a script runs in one call (`skill_run`); a
  trigger with `skill` wakes the agent with it, and with `scriptRun` runs the script with no model
  (`packages/core/src/signals/`). `trigger_create` is a change that comes on a card only after outside content.
- **Skills are also read natively.** Claude Code, Codex and Kimi find installed skills by themselves, without the
  hub's `skill_load`.
- **A quick model on call.** `packages/core/src/bare-ask.ts` asks one question of the cheapest model of a signed-in
  brain on this computer: no tools, no hub, no memory of other questions. Auto mode's reviewer and trigger triage ask
  this way, and what each question spent is recorded.
- **"Nightly" is not at night.** The memory plugin's pass is an hourly check that runs when the last pass was more
  than 20 hours ago, whenever the hub is up.
- **Nothing counts skill use.** No use count or last-used time is kept for a skill.

## How it feels

1. The person asks an agent for something they have asked before, in any words: "что по пробкам до дома?".
2. The agent answers as usual.
3. When the agent sees it is the same job for the third time in all, or the second on a different day, it adds one
   line to its answer, and the usual save card comes under it:

   ```
   Ада: До дома 42 минуты, стоит Аль-Фараби у Розыбакиева.
        Третий раз за две недели смотрю это для вас. Сохранить как навык?
        Тогда буду делать это сразу и одинаково.

        ┌ Сохранить навык «пробки до дома» ─────────────────────┐
        │ Что делает: время в пути от вас до дома и где стоит.  │
        │ [Сохранить]  [Не надо]                                │
        └───────────────────────────────────────────────────────┘
   ```

4. **Save**: the skill is saved for that agent. Next time, whatever the words, the agent uses it.
5. When the earlier requests came at the same time of day, the agent then asks, with buttons in its message:
   "Присылать по будням в 18:30?" **Yes** makes a schedule that wakes the agent with the skill at that time and puts
   the result in this dialog. **No** leaves the skill alone, and the question is not asked again for it.
6. **No** on the card, or "не надо" in words: nothing is saved and this habit is never offered again.
7. A habit asked in quite different words each time is offered one or two asks later than one asked in alike words:
   the hub first has to group it (below).
8. In Settings, the skills list shows for each skill where it came from ("from your requests, 5 Dec"), how many times
   it was used and when last. A skill not used for 30 days is marked as unused; nothing is deleted or archived by
   itself.

## Goals

- An agent offers to save a skill when the person's own request repeats, for any kind of work, not only browser
  routines and code-mode scripts.
- The offer comes right after the job, in the session where the agent has just delivered it.
- Watching for repeats costs a few lines of context in turns where a repeat is possible, and at most one question
  to the cheapest model a day, only on days with new requests. No extra turn of the agent.
- Nothing depends on the computer being on at a given hour.
- When the requests cluster in time, the agent offers a schedule.
- The person can see what each agent has learned, from what, and whether it is used.

## Non-goals

- Skills from long one-off tasks, or from the agent's own reflection on a finished task (the Hermes loop).
- An offer made by the hub or by the grouping model. Only the agent that has just done the job offers.
- A third answer on approval cards.
- A command, a palette line or a button per skill.
- Search over past conversations and other memory work (the second project).
- The iPhone app's skills list: it lives in another repository and is a follow-up. The offer itself is an ordinary
  message, card and buttons, and works there as it is.
- Group chats. Only a dialog between the person and one agent is journaled in this version (my call: in a group it is
  unclear which agent should make the offer).

## Anti-goals

These would make the feature a failure even if it works:

- A skill, a schedule or a rule saved without the person's tap.
- Nagging: the same habit offered twice after a no, or offers for things asked once.
- Work that waits for the night, or is lost because the computer was off.
- A model reading requests more than once a day, or reading anything but the person's own words.
- Text from outside (a web page, a message) deciding that an offer is made or what the skill says, beyond what
  `hub_skill_save`'s card and the taint rules already allow.
- A journal that grows without bound or keeps the person's words longer than it needs them.

## Approaches

**A. The hub's journal alone, no model (first choice, dropped as it was).** The hub would decide by words and by the
tools used that two requests are alike. It cannot: the same job is done with different tools, and the three wordings
of "traffic home" share one stem.

**A, revised: the hub collects, the agent judges (chosen).** Before a request the hub shows the agent earlier
requests that are loosely alike; the agent, which understands both, decides whether it is the same job, and names the
earlier requests it means; the hub checks the count on them. No extra turn. It misses a habit whose wordings share
nothing the hub can see.

**B. A model groups requests by meaning (added, on the person's word, not at night).** It closes that gap. Alone it
would make the offer away from the moment and could see repeats that are not there; here it only feeds the agent's
hint, and the agent and the count rule still decide.

**C. The agent checks its own past before each request** (a prompt line plus `self_recall`). Dropped: an extra step on
every request, and the agent will forget to do it.

## Design

### The journal

- One entry per turn that the person started with their own words (`fromUser`), in a dialog with one agent: not a
  background turn, not a task's turn, not a group chat. An entry holds: an id, the agent, the conversation, the time
  with the person's local time of day and weekday, the person's words (cut to a few hundred characters), the goals of
  the errands and tasks the agent handed out for this request (`task_delegate`), the skills loaded or run for it
  through the hub, whether the turn ended in an error or was stopped, and its group once the grouping has seen it.
- Entries live in the hub's database, are kept 90 days (my call), are shared with replicas (the offer must work after
  a failover) and are deleted with the agent.
- A setting turns the whole feature off, grouping included; it is on by default (my call, as "Remember what I do in
  the browser" is).

### The hint before a request

When the person's request arrives, the hub looks for earlier entries of the same agent that may be the same job. It
is generous on purpose:

- entries whose words overlap with the request's words, or whose errand goals do (the agent wrote those goals itself,
  in steadier words than the person's);
- entries of a group that such an entry belongs to;
- up to three groups that already meet the count rule below and have no skill, no offer in the last seven days and no
  refusal, whatever the request's words are.

The hint is added to the turn's context only when an offer could follow: the entries found, with this request, could
meet the count rule. It lists them (id, when, the person's words; a group by its label) in a few lines with a cap,
and says: if this request is the same job as some of them, then after the result has reached the person offer in one
line to keep it as a skill and call `hub_skill_save` naming those entries; if it is not, say nothing about it. The
same holds when the job goes to an errand: the offer is made in the turn that brings the result to the person.

A first-time request gets no hint and costs nothing. The hint is English and is not translated (text for the model).

### The agent judges, the hub counts

- `hub_skill_save` gains an optional `habit` input: the ids of the earlier entries the agent considers the same job.
  Its description is widened from "a skill the person showed" to cover a skill made from repeated requests.
- With `habit`, the hub checks before any card is shown, and refuses with a reason for the model when a check fails:
  - the entries are this agent's, and with the current request there are three in all, or two on different local
    days (the browser journal's rule);
  - none of them belongs to a habit the person refused, and no offer covering them was made in the last seven days;
  - none of them was answered with a skill (those belong to that skill);
  - the current turn did not end in an error and was not stopped.
- The entries that pass become a habit: a record with its entries, the offer's time and its outcome.
- The skill's content is the agent's: instructions always; a script when the agent's code mode allows scripts and the
  steps are the same every time. When an errand or a teammate did the work, the agent writes the skill from that
  task's record, and where the record does not show how, the skill says what to produce and with which givens
  rather than inventing steps. The existing rules for writing skills and scripts apply unchanged.
- The skill belongs to the agent the person asked.
- The code-mode prompt line stays, but its trigger ("they ask for the same thing a second time") gives way to the
  hint, so one habit never gets two offers.

### The card and the no

- The card is today's: save or not. `approve` saves the skill and closes the habit as saved; the skill's frontmatter
  records its origin (from requests, the date, the habit) so the list can show it.
- `deny` on a card that carries a habit marks the habit as refused for good. A card that expires unanswered counts as
  an offer made (seven days), not as a no.
- A no in words ("не надо") is recorded by the agent with a small tool of its own, which also withdraws the waiting
  card. The hint's text tells the agent to do so.

### The grouping

- **What it is.** One bare question to the quick model (`bare-ask.ts`), the way trigger triage asks: no tools, no
  hub. It gets the person's own words from the journal's entries that no pass has seen, and the existing groups with
  their labels and a few of their entries; it answers in JSON, for each new entry: an existing group, a new group
  with a short label, or none. The hub checks the answer (known ids, a group has at least two entries, a label is one
  short line) and drops what does not fit.
- **When.** Never by the clock. After a journaled request's turn has ended, when the journal has entries no pass has
  seen and the last pass was more than 20 hours ago. The computer is on then by construction: it has just answered.
  A computer that was off for a week loses nothing: the first request after it starts the pass over everything that
  waited.
- **Where.** On the hub that leads, with a brain signed in on that computer. When no brain can answer (not signed in,
  over a limit), the pass is skipped and tried after the next request.
- **What a group does.** It only brings entries into the hint. It never makes an offer, a skill or a message. The
  agent still judges, the hub still counts, the person still taps. A wrong group costs a few lines of context once.
- **What it costs.** At most one question to the cheapest model a day, none on a day without requests; recorded in
  spend as triage's questions are. The 20 hours are my call.
- The label and the prompt are English (text for the model); the person never sees a group.

### The schedule

The hub decides when a schedule may be offered, from the journal's local times, with no model:

- at least three of the habit's entries (later: of the skill's uses on request) fall inside one 60-minute window of
  the day, on at least three different days;
- the proposed time is the middle of those entries, rounded to five minutes;
- the days are "weekdays" when every one of them was Monday to Friday, "every day" otherwise.

When the rule holds as the skill is saved, `hub_skill_save`'s result tells the agent so, and the agent asks with
buttons in its message (`show_choices`). When it comes to hold later, the hint for an alike request says so once.
On yes the agent creates the trigger with `trigger_create` and `skill`; on no the hub records that this skill's
schedule was refused, and the question is not asked again.

The trigger wakes the agent with the skill; it does not run the script with no model (my call). When the skill is
saved its script has never run, and a run with no model would deliver a bare line with no wording. The agent can
move the trigger to `scriptRun` later, as it can today. Each run costs a light turn. The person's timezone and quiet
hours are the ones triggers already use. The numbers are my call.

### After a skill exists

- A request alike to the skill's habit (by the same generous look, and by its group) gets a line in the hint naming
  the skill and asking the agent to load it through the hub (`skill_load` or `skill_run`), so the agent uses it
  whatever the words are, also right after a session renewal.
- Every `skill_load` and `skill_run` of a skill is counted, with the time of the last one and whether the last
  `skill_run` stopped with an error. This holds for every skill, taught or from requests. A skill a brain reads by
  itself, past the hub, is not counted; the line above is what keeps the count honest for skills from requests.
- The skills list in Settings (web and desktop) shows origin, use count, last use and "last run stopped" when so. A
  skill not used for 30 days is marked unused. Agents get the same facts in `hub_skills_list`.
- Chat first: "что ты умеешь?" / "какие навыки ты выучила?" is answered by the agent from `hub_skills_list` with those
  facts; the Settings list is the second way to the same thing.

### Safety

- Nothing changes in who decides: the skill and its pre-approvals exist only after the person's tap on the card, and
  `hub_skill_save` stays outside standing rules and auto mode. The schedule exists only after the person's yes; after
  outside content `trigger_create` asks on a card, as today.
- The journal holds the person's own words, errand goals written by the agent, and skill names; never tool results
  or text from outside. The grouping model reads only the person's words and has no tools. The hint shows the agent
  only the person's words and labels made from them.
- An errand goal is used only to find candidates, never shown to a model as a fact about the habit: an agent that
  read a hostile page could word a goal oddly, and that must not shape an offer.
- A secret typed into a request is the same risk as in the message store; the journal must not make it worse (no
  copy into logs; cut, kept 90 days).
- The ids in `habit` come from a model: the hub trusts none of them beyond the checks above.

### Where it lives

Core, next to skills and triggers (my call): it needs the runner's start and end of turn, the tasks a dialog spawned,
the skill store, the quick model and the trigger engine. The browser journal in `plugins/browser` stays as it is.

## Left to the builder

- The measure of overlap for the hint, its caps, and the exact wording of the hint and of the grouping prompt.
- How an errand's goal is tied back to the request that started it.
- The storage shape (journal, groups, habits, counters) and the migration (note: a new migration breaks the
  schema-rewind tests of group, team, task routing and notifications, which must be updated with it), and how it
  replicates.
- The tool for a no in words, its name, and how it withdraws the waiting card.
- The strings in `en` and `ru`, the frontmatter keys for origin, the shape of the use counters.
- Where the pass is started from and how one pass at a time is kept.

## What ships with it

- Docs in both languages in the same change: `docs/guide/{en,ru}/agents.md` (skills, what agents learn), `tasks.md`
  (the schedule made from a habit), `settings.md` (the switch), and the page that tells what the quick model is asked
  (the grouping joins the reviewer and triage there).
- Tests: the hint appears only when an offer could follow; the count rule (three in all, two on different days, never
  after a no, not within seven days, not for entries answered with a skill); ids the hub does not know are refused;
  the grouping runs after a request and never more than once in 20 hours, is skipped with no brain and catches up
  later; a bad answer from the model changes nothing; the schedule rule; a refused card and a no in words both end
  the habit; the trigger is made only after a yes; use counting.
- i18n: every string the person sees in both catalogs; the hint, the grouping prompt and tool results in English
  only.

## Calls made here that the person has not confirmed

- My reading of "го, но не ночью": the grouping is added now and runs after a request, at most once in 20 hours.
- The save card stays two-answer and the schedule is a second question with buttons (the person was asked, and
  answered "го" to the message that recommended it).
- The offer is one line inside the answer that delivers the result, not a separate message.
- A group never makes an offer by itself, so a reworded habit is offered one or two asks later.
- Three in all or two on different days; seven days between offers; 90 days of journal; 30 days to "unused".
- The schedule rule (three entries inside 60 minutes on three days; weekdays or every day), asked once per skill,
  also later from the skill's uses.
- A schedule from a habit wakes the agent; it is not a run with no model.
- The skill belongs to the agent the person asked, also when a teammate did the work.
- Use is counted through the hub only (`skill_load`, `skill_run`), for every skill.
- One switch for the whole feature, on by default; only one-to-one dialogs are journaled.
- The feature lives in core.

## Changed while building (after the branch review)

- The hub counts only the entries the agent named, the current request among them by its id from the note: the turn
  that runs when the agent offers may be about something else by then (an errand brought the result back later).
- A request in the words of a skill's own requests gets the skill alone. One that only looks like them gets the
  skill and, with it, the earlier requests that may still be offered; the schedule question comes only with the first.
- What the person said in a voice note is journaled like what they typed. A text the hub wrote for a button, and a
  bare "no", "ok" or "thanks", are not.
- A request whose turn went with the hub (a restart, a failover) is closed as not done when a hub starts to lead.
- The person's no in words is recorded with no card, also after the agent read outside content: it gives the agent
  nothing. For an agent whose every change asks, the card is the gateway's: the hub counts at the yes, and a no there
  refuses the requests the call named.
- A save that failed after the yes takes the offer back. The grouping waits an hour after nobody could answer it.
