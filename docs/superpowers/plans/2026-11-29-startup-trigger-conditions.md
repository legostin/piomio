# "Piomio started" trigger and the idle condition: Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A trigger can listen to `hub.started` (a launch, or a wake with someone at the computer), and any subscription can ask that its trigger has been idle for a time.

**Architecture:** `idleMinutes` is a field of a subscription, checked beside `where` in the pipeline's intake. `hub.started` is one more hub source mapped from a bus event. A watcher in every hub process notes its launch and its wakes and hands each to the leading hub: on the bus when this hub leads and its engine has booted, else over the replica channel.

**Tech Stack:** Node 24 type-stripped TypeScript, vitest, the existing signals engine (`packages/core/src/signals`), `cluster.ts` replica calls.

**Spec:** `docs/superpowers/specs/2026-11-29-startup-trigger-conditions-design.md`

## Global Constraints

- Local imports end in `.ts`; erasable syntax only; `import type` for types.
- Text for the model (tool descriptions, source descriptions) is English; every string a person reads goes through the catalogs, English and Russian, in parity (`packages/core/test/i18n.test.ts`).
- `idleMinutes`: an integer from 1 to 525600.
- A wake is a gap of 60 s or more between two ticks of the watcher (it ticks every 10 s).
- An arrival nobody took is kept 15 minutes, then dropped.
- Taking the lead is not a start: nothing is emitted for it.
- Tests write only under `tmpdir()`.

## Review Focus

- A trigger that never ran (`lastRunAt` unset) with `idleMinutes`: the signal passes. Test in Task 1.
- A start right after a catch-up ran the trigger: the start signal is left out (not idle). Test in Task 1 (run queued) and Task 4 (order).
- The Mac wakes by itself at night, sleeps again, and the person opens it in the morning: exactly one wake, with `awaySec` counted from the first sleep. Test in Task 3.
- `ioreg` missing or failing (another system, a sandbox): the wake counts as it is, nothing throws. Test in Task 3.
- A standby whose leader does not answer: the arrival is tried again, and dropped after 15 minutes. Test in Task 3.

---

### Task 1: `idleMinutes` on a subscription

**Files:**
- Modify: `packages/core/src/signals/types.ts` (`Subscription`), `validate.ts` (`checkOn`), `pipeline.ts` (`passes`, `dryRun`), `tools.ts` (`on` description), `packages/web/src/lib/triggers.ts` (`Subscription`)
- Test: `packages/core/test/triggers/pipeline.test.ts`, `packages/core/test/triggers/triggers.test.ts` (validation)

**Interfaces:**
- Produces: `Subscription.idleMinutes?: number`; `MAX_IDLE_MINUTES = 525_600` in `validate.ts`; error code `idleMinutes`.

- [ ] Tests: a signal trigger `on: [{ type: "hub.x", idleMinutes: 60 }]`: passes when `state.lastRunAt` is unset; is filtered (counted as filtered, no run) when `lastRunAt` is 59 min ago; passes at 60 min; is filtered while a run of the trigger is queued. Two entries of one type, one without `idleMinutes`: passes. `trigger_test` names the reason ("idle") in its match stage. Validation: `0`, `1.5`, `525601` and `"60"` are refused with code `idleMinutes`; a built-in entry with `idleMinutes` is refused like `where` is (`onWhereBuiltin`).
- [ ] Implement. `passes`: an entry lets a signal through when `matches(x.where, s)` and it is idle enough; idle is `now - Date.parse(lastRunAt) >= idleMinutes * 60_000` or no `lastRunAt`, and never while the trigger's queue is non-empty or the engine has it in flight (add `TriggerEngine.running(id): boolean` over `inflight`).
- [ ] `on` description: "idleMinutes (other sources only): the entry counts only when this trigger's last run was at least that many minutes ago, or it never ran".
- [ ] Run `npx vitest run packages/core/test/triggers`, commit.

### Task 2: the `hub.started` source

**Files:**
- Modify: `packages/core/src/bus.ts` (`BusEvents["hub.started"]`), `signals/hub-sources.ts`, `locales/{en,ru}.ts` (`triggers.source.hub.started`)
- Test: `packages/core/test/triggers/hub-sources.test.ts`

**Interfaces:**
- Produces: bus event `hub.started` with `HubStarted = { machineId: string; name: string; reason: "launch" | "wake"; at: string; awaySec?: number }` (exported from `bus.ts`). Signal data: `{ machineId, name, reason, awaySec? }`, subject the name, key `${machineId}:${reason}:${at to the minute}`, not external.

- [ ] Tests: the event becomes one signal for a trigger listening to `hub.started` with that data, subject and key; a payload with another `reason` or no `machineId` brings none; the source is listed with a title in both languages.
- [ ] Implement; description for the model says what counts (launch, also after an update; a wake once someone is at the computer on macOS, any wake of a minute or more elsewhere), that taking the lead does not, and suggests `idleMinutes` or `where` on `data.reason` / `data.awaySec`.
- [ ] Run the test file, commit.

### Task 3: the arrival watcher

**Files:**
- Create: `packages/core/src/arrival.ts`
- Test: `packages/core/test/arrival.test.ts`

**Interfaces:**
- Produces:
```ts
export interface Arrival { reason: "launch" | "wake"; at: number; awaySec?: number }
export interface ArrivalWatchDeps {
  /** Hands an arrival on; false (or a rejection): keep it and try again. */
  deliver: (a: Arrival) => boolean | Promise<boolean>;
  /** ms since the last keyboard or pointer input; undefined: this system cannot tell. Default: hidIdleMs. */
  idleMs?: () => Promise<number | undefined>;
  /** A local file holding when this hub last ran (ms); unset: awaySec of a launch is unknown. */
  aliveFile?: string;
  now?: () => number;
}
export const TICK_MS = 10_000, ASLEEP_MS = 60_000, KEEP_MS = 15 * 60_000;
export class ArrivalWatch { constructor(d: ArrivalWatchDeps); start(): void; stop(): void; tick(): Promise<void>; flush(): Promise<void> }
export function hidIdleMs(): Promise<number | undefined>
```
- `start()` notes the launch (awaySec from `aliveFile` when it holds a time) and arms an unref'ed interval; it does not deliver before the first `tick` or `flush`.

- [ ] Tests (fake `now`, `idleMs` and `deliver`; `tick()` called by hand): launch delivered once, with `awaySec` from the alive file and without one when the file is missing; the alive file is rewritten at most once a minute; a gap of 59 s is no wake, 60 s is; with `idleMs` answering a value larger than the time since the wake nothing is delivered, and after a second sleep and then a small value exactly one wake is, `awaySec` from the first sleep; `idleMs` answering undefined or rejecting: the wake is delivered at once; `deliver` false: tried again next tick, dropped once 15 min old; `flush()` delivers what waits; `stop()` ends the ticks.
- [ ] Implement. `hidIdleMs`: on darwin, `execFile("ioreg", ["-c", "IOHIDSystem", "-d", "4"], { timeout: 3000 })`, first `"HIDIdleTime" = <ns>`; anything else undefined.
- [ ] Run, commit.

### Task 4: wiring, and the standby's way to the leader

**Files:**
- Modify: `packages/core/src/signals/index.ts` + `core-host.ts` (`onBooted`, `booted()`), `app.ts` (the watcher, `deliverArrival`, `arrived`), `cluster.ts` (`tellLeader`, `serveCall` case), `server/replica-routes.ts` (`/api/replica/arrived`)
- Test: `packages/core/test/triggers/core-host.test.ts` (onBooted), `packages/core/test/hub-started.test.ts` (a hub in process)

**Interfaces:**
- Consumes: `ArrivalWatch`, `HubStarted`.
- Produces: `CoreTriggersDeps.onBooted?: () => void` (after the engine's `boot()` ended, for the engine still running); `CoreTriggers.booted(): boolean`; `Cluster.tellLeader(path: string, body: unknown): Promise<boolean>` (false with no leader online or another answer than 200); `Hub.arrived(from: string | undefined, a: unknown): boolean` (emits `hub.started` when this hub leads and its engine booted; `from`: the replica that noted it, unset for this hub).

- [ ] Tests: `onBooted` is called once per engine start, after a catch-up's run is in the journal, and not for an engine stopped before its boot. A hub started in a temp dir with a trigger on `hub.started` gets one run with reason `signal` and data `reason: "launch"`; a trigger with a daily schedule whose slot was missed and `hub.started` + `idleMinutes: 1440` runs once (the catch-up), not twice. `arrived("r2", { reason: "wake", at, awaySec })` on a leading hub emits with that replica's id and name; a body with another reason is refused; a hub that does not lead answers false.
- [ ] Implement. `deliverArrival`: `this.arrived(undefined, a)` when leading and booted, else `cluster.tellLeader("/api/replica/arrived", …)`. The watcher starts in `start()` (after the cluster) with `aliveFile: join(dataDir, "alive")`, is flushed from `onBooted`, stops in `stop()`. The leader names a remote arrival by the caller's replica (`from`, `replicaName(from)`), never by the body.
- [ ] Run the tests and `npx vitest run packages/core/test/cluster*.test.ts`, commit.

### Task 5: words

**Files:**
- Modify: `signals/when.ts` (`whenText`), `signals/schedule.ts` (`describeSchedule`), `locales/{en,ru}.ts`, `packages/web/src/pages/triggers/Pipeline.tsx` + web `i18n/{en,ru}.ts` (the entry's idle line)
- Test: `packages/core/test/triggers/when.test.ts`, `schedule.test.ts`

**Interfaces:**
- Produces: catalog keys `triggers.when.or` (`{a}, or {b}`), `triggers.when.idle` (`{what} (if not run for {time})`), `triggers.when.idleMinutes|idleHours|idleDays` (plurals). A subscription's words: its source's title from the catalog (`triggers.source.<type>`) with a lower first letter when the catalog has one, else `when.signals`.

- [ ] Tests: schedule `0 9 * * *` with `on: [{ type: "hub.started", idleMinutes: 1440 }]` reads "every day at 09:00, or when Piomio starts or the computer wakes (if not run for 1 day)" and its Russian; 90 minutes reads as minutes, 120 as 2 hours; a signal trigger keeps its text; `describeSchedule` gives `cron 0 9 * * *; or on hub.started (idle 1440 min)`.
- [ ] Implement, run, commit.

### Task 6: guide, checks

**Files:**
- Modify: `docs/guide/en/tasks.md`, `docs/guide/ru/tasks.md` ("What can start a trigger")

- [ ] Add the start event (what counts, the night wakes on a Mac, other systems), "several conditions in one trigger" with the person's example, and that extra conditions are set in the chat.
- [ ] `npm run typecheck` and `npm test`: both green. Commit.
