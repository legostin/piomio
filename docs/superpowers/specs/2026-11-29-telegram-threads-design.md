# Telegram threads: react to personal messages and mentions, ask before researching

The person, 2026-11-29: «если мне пришло личное сообщение в телеграм или меня упомянули в нем, то запустить агент, который расскажет мне что требуется и проведет исследование. при этом отделит уже продолжающуюся беседу от нового запроса», then: «нужно как можно меньше обращений в апи телеграмма, надо научиться с ним эффективно работать. тонко настраивать с каких чатов триггеры, и вот континиус диалогов, возможно на хайку и хранить последние сообщения … и через дешевую модель луна или хайку спрашивать нужно ли реагировать в данном случае», and on the outcome: «давай так он спрашивает стоит ли провести исследование». Pio stays out of it: «агент пио скрыт и его не трогаем это касается любых агентов вообще созданных».

## Today (origin/main 761bc451, v0.2.81)

- `integrations/telegram-account` signs in to the person's own account over MTProto (mtcute). New messages arrive on the update stream: no request per message. The list of chats is kept and updated from that stream (`chat-list.ts`); requests the tools make are paced, one per 3 s (`pace.ts`).
- What costs requests is the agents' reading: `telegram_account_read` and `_search` ask Telegram every time; `_unread` does too, except for a chat with one unread message, answered from the chat list. Messages are not kept anywhere.
- Plugin storage (`ctx.storage`, the `plugin_kv` table) replicates to every replica (`cluster.ts`), as do `trigger_state`, `trigger_runs`, `signal_notes` and `notifications`. Only files under the plugin's `ctx.dataDir` stay on the machine.
- The `message` signal (`tools.ts: provideSignal`) emits every incoming message of an open chat, or of one chat (`config.chat`). Its data: chat {id, title, kind}, message {id, date, sender, text, attachment}. No "mentioned", no "a reply to me", no history; the person's own messages are dropped (`m.out`).
- The trigger pipeline (`packages/core/src/signals/`): match → dedup → batch → script → quick check → outcome (`drop`, `note`, `wake`). The quick check (`triage.ts`, `bare-ask.ts`) already runs on the cheapest model of a signed-in CLI brain: Haiku for Claude Code, the newest Luna for Codex. It sees the run's signals, the script's context and the trigger's five latest notes; nothing about the conversation they belong to. When it cannot be asked, the fallback (`pipeline.ts: fallback`) is a wake while the day's wakes last.
- A wake is a new task each time (`engine.ts: fire`). Only scheduled ticks skip a wake while the last task runs (`skipIfBusy`); plugin signals do not, so every Telegram wake starts another task in parallel, bounded only by `maxRunsPerDay`, and nothing ties a run to the earlier run about the same chat.

## Intent

The person wants their Telegram watched for them, cheaply: when someone writes to them personally or mentions them, they hear in a line or two what is wanted, and are asked whether it is worth researching. Research (the costly part: an agent with a big model) happens only on their yes. A conversation that goes on is recognised as the same conversation, not a new request each message. And it must cost Telegram as few requests as possible, so the account never gets rate-limited, and cost the person's subscriptions as little as possible.

## Goals

1. Zero Telegram requests on the usual path (a message arrives → decided → asked), and as few as possible anywhere else.
2. Fine choice of which chats start anything: by kind and per chat, each with "everything", "only when I'm mentioned or replied to", or "never".
3. Mentions and replies to the person known exactly, not guessed from text.
4. A thread per chat: recent messages (both sides) kept locally, so the quick model and the agent see the conversation, and know whether a message continues it or starts something new.
5. The quick model decides whether to react at all; when it does, the person gets a short summary with **Research** / **Not needed** buttons. Only **Research** starts the agent.
6. Works with any agent the person picks for the trigger, set up in the chat like every trigger.

## Non-goals

- Pio. It is hidden behind `PIOMIO_PIO=1` and is not touched.
- Answering in Telegram for the person. The research agent may suggest a reply; sending stays as it is today (the Read and send mode, an approval per message).
- Other sources (mail, Slack through Composio) in this work. The thread mechanism in the pipeline is generic so they can use it later; only Telegram provides threads now.
- Storing messages in agents' memory (the `memory` plugin's facts). Facts sync between replicas and are the agent's own knowledge; other people's messages are neither.

## Anti-goals (a failure even if it works)

- Research starting without the person's yes.
- More requests to Telegram than today, or FLOOD_WAIT on a busy account.
- A chat closed to agents leaking through the kept messages (its text in a summary, in a task, in the buffer after it was closed).
- A burst of short messages ("привет" / "есть минута?" / "по договору…") producing several questions.
- The person answering in Telegram themselves and still being asked about it.

## Approaches

- **A. The buffer in the Telegram integration, threads in the pipeline (picked).** Telegram keeps what only it can know: the recent messages of each watched chat (from the stream it already has, the person's own replies included), "mentioned" and "a reply to me", and the per-chat rules. The pipeline gets generic threads: a thread key on signals, per-thread state, the quick check seeing the thread, a new `ask` outcome, wakes per thread. Telegram stays cheap; threads are built once for every source.
- **B. All conversation memory in the pipeline.** Every source's signals collected per thread in core. More general, but heavier, and the pipeline never sees the person's own Telegram replies (they are not signals), so it cannot tell a question was already answered.
- **C. Everything inside the Telegram integration, the quick model too.** Smallest change to core, but it duplicates the pipeline's day limits, journal and spend accounting, and gives other sources nothing.

The person picked A, with the outcome "it asks whether to research".

## Design

### 1. The thread buffer (telegram-account)

- For every chat some enabled trigger watches (after the rules below) and that is open to agents, the integration keeps the last 30 messages, both directions, from the update stream: id, date, out, sender, text (clipped to 1000 chars), replyTo, attachment kind. Edits replace the stored text; deletions remove it when the stream says so.
- Kept in files under the plugin's `ctx.dataDir`, not in `ctx.storage` (which replicates), and not in memory facts: the raw conversation stays on the machine whose account received it. Gone when the chat is closed to agents, when the account disconnects, and when no trigger watches it any more. *(Builder check; my call.)*
- What does replicate (thread state, the journal, notifications) holds no raw history: the thread state keeps ids, times and the quick model's one-line summaries; the journal's stored signal data drops `recent`. When a chat is closed to agents, its pending question is closed and its thread state removed; journal lines and old notifications age out as today. *(My call.)*
- Filling: the first time a thread is needed and the buffer has nothing for that chat (a new watch, after a restart, after failover), one `getHistory` of 30 is made, paced like any request. After that only the stream. A gap after downtime is filled at most once, on demand, never by walking chats.
- `telegram_account_read` answers from the buffer when the buffer covers what was asked (the newest N, N ≤ what is kept, no `before` beyond it), and only otherwise asks Telegram. The answer says nothing different either way.

### 2. The signal (telegram-account)

- The `message` signal's data gains `mentioned` (mtcute's mention flag on the message) and `replyToMe` (the message replies to one of the person's own; known from the buffer, or from the message's reply header, with no request). `thread` (the chat id) and `recent` (the last 10 messages of the buffer before this one, clipped, the person's marked "me") are added too.
- The person's own messages are not signals, but they enter the buffer; and the integration tells the pipeline "the person wrote in thread X" (a hub call, not a signal), which closes a pending question about that thread (see 4).
- New subscription config, replacing nothing (`chat` still works):
  - `kinds`: per kind (`private`, `group`, `channel`, `bot`) one of `all`, `mentions`, `off`. Default: private `all`, group `mentions`, channel `off`, bot `off`.
  - `chats`: per chat id the same three, winning over its kind.
  - `muted`: `skip` (default) or `include`: chats the person muted in Telegram.
  - `mentions` means `mentioned || replyToMe`. A mention passes in a muted chat too (Telegram itself notifies those); `muted: skip` holds back only what would pass as `all`. *(Planning; my call.)*
  - A subscription without `kinds` keeps today's meaning (every message of every open chat), so existing triggers do not change. The defaults above are what the agent writes out explicitly when it sets up a new one. *(My call.)*
- The filtering happens in the integration before `emit`: a message that does not pass costs no pipeline run. Access still wins: a chat closed to agents never emits, whatever the rules.
- The trigger agent sets these up in the chat ("личка — всё, рабочие группы — только когда меня отмечают, «Семья» — никогда"), using the chat list it already has; the Triggers page shows them like other fields.

### 3. Threads in the pipeline (core, generic)

- `Signal` gains an optional `thread`, a source sets it with `emit(..., { thread })`. A trigger's batch window is per thread: messages of one chat within the window are one run; different chats run independently.
- Per (trigger, thread) state, in `trigger_state`: the pending question (its notification id, summary, the signals it covers, when), the running research task id, and the last few outcomes (when, what, a one-line summary), kept for 7 days.
- Signal wakes of threaded triggers check the thread's running task (new: today signal wakes check nothing): a second wake in a thread whose task runs goes to that task instead (see 4); other threads are not held up, so research about Anna's message does not stop Boris's from being asked.

### 4. The quick check and the new outcome `ask`

- The triage prompt adds the thread: the `recent` messages from the signal data (fenced as outside content, within the existing budget) and the thread's state ("a question about X is waiting for the person", "research on Y ran 2 h ago", "the person already replied at 14:05").
- For a trigger that asks, its answer is `drop`, `note` or `ask` (no `wake`), and for `ask` a summary for the person in the hub's language: who, what they want, by when if said, in one or two sentences; when the thread's history shows it continues an earlier question or research, the summary says so. *(Planning: no separate `continues` field; nothing but the wording depended on it.)*
- What each answer does:
  - `drop`: nothing (small talk, "ok", "thanks", a reply that needs nothing).
  - `note`: a note for the agent, as today.
  - `ask` with no pending question in the thread: a notification in the trigger agent's dialog (the notifier: quiet hours, phone push, Inbox, the Telegram bot) with the summary and two buttons, **Research** and **Not needed**. No agent runs.
  - `ask` while a question in the thread is pending (`continues` or not): that same notification is updated with the new summary, not a second one.
  - while the thread's research task runs, new messages of the thread go straight to that task (`conversations.tell` with the task id, tainted), with no quick check and no question: the agent working on the conversation is the best judge of it. *(Planning: simpler and cheaper than asking the quick model.)*
  - `wake`: kept for triggers that want it, but the Telegram trigger the agent sets up for this asks.
- The person's own message in the thread (from 2) drops a question still in its grace period (4a) and marks a sent one "you answered in Telegram", taking its buttons away.
- A trigger's `triagePerDay` and the day's limits work as today. For a trigger that asks, when the quick check cannot be made (out for the day, no signed-in brain, a timeout), the fallback is a plain `ask` with no model summary: who wrote, in which chat, and the beginning of the message. Triggers that do not ask keep today's fallback. *(Builder check; my call.)*

### 4a. When a question is sent (decided with the person)

- **A grace period of 5 minutes.** An `ask` waits 5 minutes before it is sent. If the person writes in that thread meanwhile (from any device: their message arrives on the stream), the question is dropped and nothing is sent. Reading without replying does not count: "read it, will deal with it later" is common. New messages of the thread during the wait fold into the same question.
- **Quiet hours.** Questions due in the person's quiet hours are held and sent together when the quiet hours end, each still with its own buttons (not a digest line that loses them); one push for the lot.
- **At most ~6 questions an hour.** Past that, the hour's further questions go into one summary notification listing them, each with its own **Research** button.
- **An updated question does not push again.** A new summary on a pending question changes it in place, silently.

### 5. The buttons

- **Research**: the hub (not the agent's dialog turn) starts the trigger agent's task: the trigger's prompt, the summary and the thread's id, tainted as outside content. The agent reads the conversation with `telegram_account_read`, answered from the local buffer at no cost, so no raw text is stored in replicated state for it. *(Planning.)* The notification then shows "researching" with a link to the task. One tap, one task; a second tap does nothing.
- **Not needed**: the question closes; its thread remembers "not needed" for the quick check's next look, so the same conversation is not asked again unless something new is wanted.
- The buttons are signed like the notification's feedback buttons today, and work in the web UI, the desktop app, the iOS app and the Telegram bot, as the interface law asks. The research result reaches the person as a trigger task's report does today.

### Costs, the usual path

A message → (filter in the integration, no request) → one quick-model call per batch per thread (Haiku or Luna, low effort) → a notification. No Telegram request, no big model. The big model runs only on **Research**, with the conversation already in its goal, so it need not read the chat again.

### Security

- Everything from Telegram stays outside content: in the triage prompt (fenced), in the research task (tainted), in the summary the person reads. The summary is written by the quick model from outside content and is shown only to the person; the agent's dialog gets it as a notification, not as words from the person.
- The buffer holds only open chats and is cleared when one closes (anti-goal 3). It never leaves the machine.

## Constraints

- Node type stripping (erasable syntax), `import type` from the plugin SDK, i18n for every string the person sees (en + ru, parity test), English for the model's text.
- Docs in both languages in the same change: `docs/guide/{en,ru}/telegram-account.md` and the triggers part of `tasks.md`.
- A new pipeline outcome and new notification buttons touch shared contracts (`packages/shared/src/types.ts`): change them deliberately, and the iOS app (a separate repository, `~/claude-projects/piomio-ios`) must render the two buttons.
- The schema-rewind migration tests break on a new migration (see the four listed in the project's notes).

## Left to the builder

- Exact storage layout of the buffer and the per-thread state, and the size limits beyond those above.
- How the notification carries its two actions (a new notification kind, or actions on the existing part), as long as every client shows them.
- The exact triage prompt and answer format, and how the summary's language is chosen from the hub's settings.
- How the integration tells the pipeline "the person wrote in thread X" (a core call or an event).
