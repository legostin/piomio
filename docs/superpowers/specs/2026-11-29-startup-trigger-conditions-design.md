# A trigger for "Piomio started", and a condition on how long a trigger has not run

The person, 2026-11-29: "Встроенного события «при запуске Piomio» нет — в системе триггеров добавить, и ещё чтоб можно
было несколько условий создавать, например ежедневно или если прошло больше суток то при запуске". Asked what a start
is, they chose: the app or service was launched, **and** the computer woke from sleep.

## What the code does today

- A trigger has one built-in source as its kind (schedule, once, watch, event, heartbeat) and any number of other
  subscriptions in `on` (`hub.*` from the bus, plugins' signals), each with a `where` filter on the signal. Whichever
  arrives starts it: "or" between conditions is already how the engine works (`signals/pipeline.ts` `passes`).
- Nothing is emitted when the hub starts. A schedule's slot missed while the hub was off runs once at the start
  (`engine.ts` `boot`, reason `catch-up`), which no trigger can ask for or shape.
- `where` sees only the signal. Nothing can say "only if this trigger has not run for a day".
- The engine runs only on the replica that leads. A standby's start or wake reaches no trigger.
- A sleeping Mac wakes by itself every so often at night (Power Nap, DarkWake; `cluster.ts` `noticeSleep`). By the
  clock alone such a wake looks like the person opening the lid.

## Goals

- A source `hub.started`: Piomio began working on a computer, by a launch or by a wake with someone at it.
- A subscription can ask that its trigger has been idle for a time: `idleMinutes`.
- The person's example is one trigger: a daily schedule, plus `hub.started` with `idleMinutes: 1440`.
- People see every condition of a trigger in words, in the chat and on the Triggers page.

Not in this change: two built-in sources in one trigger (two crons, a cron and a watched page). A cron line already
holds several times, and lifting the limit means reworking the engine's state (one `nextRunAt`, one watch baseline).
Not in this change either: editing `on` in the form. Extra conditions are made in the chat, as signal triggers are.

It would be a failure if a trigger "on wake" ran every hour of the night, or if the example ran twice at one start
(the catch-up and the start event).

## Approaches

1. **Chosen: keep the model, add the source and the idle condition.** One new broadcast source and one new field on a
   subscription. Small, and both parts are useful apart (idle also fits "on new mail, but not more than hourly").
2. A list of conditions of any kind, each with its own schedule state. What the person literally said, but it rewrites
   the engine, the form and the phone's page for a case a cron line and `on` already cover.
3. Only the source, with the idle time put into the signal's data. A broadcast signal is the same for every trigger, so
   per-trigger facts do not belong in it; and the condition would work for this one source only.

## Design

**The source.** `hub.started`, broadcast, not outside content. Data: `machineId`, `name` (as `hub.machine.online`
names computers), `reason` (`"launch"` or `"wake"`), `awaySec` when known (asleep, or since this hub last ran). Subject:
the computer's name. Key: machine, reason and the minute, so a repeat is dropped.

**Launch.** Each hub process notes its own start. The time it last ran is kept in a small local file, written every
minute, so `awaySec` is known. A restart after an update is a launch too.

**Wake.** A watcher in every hub process (leading or not) sees the wall clock run ahead of the timers by a minute or
more. On macOS it then waits for the person: it reads the time since the last keyboard or pointer input
(`ioreg -c IOHIDSystem`, `HIDIdleTime`) every few seconds, and the wake counts once that time is shorter than the time
since the wake. A Mac that falls asleep again first keeps waiting, so the night's own wakes bring nothing. On other
systems there is no such reading: a wake after a sleep of a minute or more counts as it is, and the source's
description says so.

**Who emits.** The replica that leads, for itself at once; a standby sends what it noted to the leader over the
replica channel (`cluster.ts`), and keeps it for 15 minutes while no leader answers or until it leads itself. Taking
the lead is not a start: nothing is emitted for it.

**Order at a start.** The launch signal goes out after `boot` has run its catch-ups, so a trigger that just caught up
is not idle and the start does not run it again.

**Idle.** `Subscription.idleMinutes` (1 to 525600): the entry lets a signal through only when the trigger's last run
(`state.lastRunAt`, what the page shows as "last run") is at least that long ago, or it never ran. A run in flight or
queued counts as not idle. It is checked beside `where`, and a signal it leaves out is counted as filtered. Not for
built-in sources, which have no entry in `on`.

**Words.** `whenText` and `describeSchedule` join the kind's text with each subscription: "every day at 09:00, or when
Piomio starts (if not run for 1 day)". The tools' `on` description gains `idleMinutes`; `trigger_sources` lists the
source with a sample. Catalog keys in English and Russian. `docs/guide/{en,ru}/tasks.md`, "What can start a trigger".

## Left to the builder

Where the watcher lives and how it is faked in tests; the replica route's name; the exact wording of the texts.
