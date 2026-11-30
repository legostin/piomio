# Computer use, phase 2 (teaching and skills) — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or
> superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** The person shows a task in an app on their Mac, the agent turns the recording into a skill that belongs to
that Mac, and the skill runs there on a schedule; what the person does while an agent works reaches it as a hint.

**Architecture:** Three streams with fixed contracts, disjoint files. (N) the desktop app records the person in one
app (an event tap, Accessibility, a bar and a highlight overlay) and serves it over the socket of phase 1; (P) the
plugin `plugins/computer` starts demonstrations, keeps the journal, tells the agent and adds takeover hints; (K) core
binds skills to computers (`skill_machines`), pre-approves a skill's apps and clicks per computer and keeps a bound
skill's runs on its computers.

**Tech Stack:** Rust / Tauri 2.12 (objc2 0.6, CoreGraphics event taps, Accessibility), Node 24 TypeScript (type
stripping), vitest, React via `@piomio/ui-sdk`.

**Spec:** `docs/superpowers/specs/2026-11-27-computer-use-design.md` (sections Teaching, Skills and computers, and
"The person at the Mac"). Phase 1: `docs/superpowers/plans/2026-11-27-computer-use-phase-1.md` (its Contracts 1–4
and Findings still hold).

## Global Constraints

- macOS only: every native path is `#[cfg(target_os = "macos")]`; pure parts build and are tested everywhere.
- Only erasable TS syntax; `import type` for types; local imports with `.ts`. Plugins only `import type` from
  `@piomio/plugin-sdk` / `@piomio/ui-sdk`.
- Text for the model, code and comments: English. Every user-facing string goes through a catalog: plugin
  `.piomio-plugin/locales/{en,ru}.json`, core `packages/core/src/locales/{en,ru}.ts`, desktop
  `src-tauri/src/i18n.rs`; `packages/core/test/i18n.test.ts` passes.
- Only the app the person named is recorded. Nothing typed into a secure field, or while the system's secure input
  is on, keeps a value. Closed apps are never recorded; look-only apps are not taught in.
- Nothing is recorded before the person presses Start on the Mac (the bar's "ask" state).
- Everything is pulled: the hub polls the app; the app never calls the hub.
- An older desktop app (`ComputerUse.version` < `COMPUTER_TEACH_VERSION` = 2) answers in words ("Update the Piomio
  app on <Mac>"), never with an unknown-method error.
- Tests write temp files only under `tmpdir()`; no network; the fake app is `packages/testkit/src/fake-computer.ts`.
- A new DB migration breaks four schema-rewind tests (group, team, task-routing, notifications): fix them in the
  same task.
- Streams run side by side in one worktree: touch only your stream's files, do not stage or commit (the lead
  commits), and a type error outside your files is not yours to fix.

## Review Focus

1. **A password during a demonstration** (a secure field, or secure input on in another field): the step says a
   secret was typed and holds no value. Test in N1 (recorder) and N2 (the watcher's rule, pure).
2. **The hub goes away mid-demonstration** (a restart, a new leader): the bar must not stay up recording. A session
   nobody polled for 2 minutes ends as cancelled. Test in N1 (state machine with an injected clock).
3. **An older app on the Mac**: `computer_teach` and the hints answer in words and call nothing new. Test in P2, P4.
4. **Done with nothing shown**: no empty skill is asked for; the agent hears that nothing was recorded. Test in P2.
5. **A bound skill and the wrong or missing Mac**: `computer_app` on another Mac is refused with the Macs' names; a
   Mac that is gone is named in `skill_load`; a trigger waits while it is off. Tests in K3, K4.
6. **The agent names the app or the computer loosely in `computer_submit`** (a name where the rule holds an id): the
   rule does not match and the card comes up; nothing errors. Test in K2.

---

## Contract 5 — recording on the Mac (stream N serves it; P's fake speaks it)

Types are in `packages/shared/src/computer.ts` (already written): `ComputerTarget`, `ComputerStep`,
`ComputerTeachState`, `ComputerSpeech`, `ComputerTeachPoll`, `ComputerTeachRecording`, `COMPUTER_TEACH_VERSION`.
`hello` and `status` answer `version: 2`.

| Method | Params | Result |
|---|---|---|
| `teach.begin` | `{ app, goal, who?, speech? }` | `{ id }`: the bar goes up in state "ask". `refused: a demonstration is already going on`; `closed`, `read-only`, `not-running`, `permission:accessibility`, `locked` as elsewhere |
| `teach.poll` | `{ since? }` | `ComputerTeachPoll`: answers when `seq` > `since`, or after 1 s |
| `teach.say` | `{ text, at }` | `null`: the words become a `say` step placed by `at` |
| `teach.end` | `{ how: "done" \| "cancel" }` | `null`: what the bar's buttons do, from the hub's side |
| `teach.take` | — | `ComputerTeachRecording`, once; then the state is "off". `refused: nothing to take` |
| `record.take` | `{ app }` | `{ steps: ComputerStep[] }`: what the person did in an app an agent works in, since the last take |

Rules:
- "ask" → Start → "on" (the first steps are `app`, then `window`) → Done → "done" / Cancel → "cancelled". Not
  started within 2 minutes, or not polled for 2 minutes in any state: "cancelled", the bar closes. "done" and
  "cancelled" stay until `teach.take` (done) or the next poll that reported them (cancelled → "off").
- `steps` in a poll counts actions: every step but `app`, `window` and `say`.
- Step names follow `tree`'s naming (`tree::name_of` and its role words), so a recorded "button «Save»" is what
  `computer_snapshot` shows.
- Takeover recording needs no begin: while an app is an agent's (`Tracker::is_working`), the person's input there is
  kept per app (at most 100 steps, dropped 10 minutes after the last one) until `record.take`.

## Contract 6 — the plugin (stream P)

Tools: `computer_teach { app*, machine*, goal*, scope? }` (`local-write`; refused in a background task) and
`computer_journal { action*: list|read|export|forget, id?, day? }` (`local-write`), shaped as `browser_teach` and
`browser_journal` in `plugins/browser/server/tools.ts`.

```ts
// plugins/computer/server/recording.ts
export interface Recording { id: string; kind: "teach" | "takeover"; goal?: string; agentId?: string; machine: string; machineName: string; app: { id: string; name: string; version?: string }; startedAt: number; endedAt: number; steps: ComputerStep[] }
export function stepText(s: ComputerStep): string;            // one step in words, for the model
export function toMarkdown(r: Recording): string;             // the whole recording (recording.md)
export function hintText(steps: ComputerStep[], appName: string, at: number): string;
// plugins/computer/server/journal.ts — as the browser's Journal without routines
export class Journal { constructor(o: { dir: string; now?: () => number; maxAgeDays?: number; max?: number }); newId(): string; save(r: Recording): void; writeImage(id: string, name: string, data: Buffer): string; get(id: string): Recording | undefined; images(id: string): string[]; list(limit?: number): RecordingSummary[]; forget(what: { id: string } | { day: "today" | "all" }): number; prune(): void }
// plugins/computer/server/teaching.ts
export interface TeachView { id: string; goal: string; scope: "task" | "step"; machine: string; machineName: string; app: string; appName: string; state: "ask" | "on"; steps: number; startedAt: number; speech: boolean }
export class Teaching {
  constructor(engine: Engine, host: PluginContext, journal: Journal);
  start(o: { app: string; machine: string; goal: string; scope?: "task" | "step"; agentId?: string; conversationId?: string; sessionId?: string; taskId?: string; unasked?: boolean }): Promise<TeachView>;
  finish(machine: string, how: "done" | "cancel"): Promise<void>;
  state(): TeachView[];
  /** A demonstration is going on in this app on this computer: agents stand back. */
  in(machine: string, app: string): boolean;
  /** The person's input from the live view, as a step of the session's takeover. */
  took(s: Session, step: ComputerStep): void;
  /** What the person did since the session's last tool (live view and at the Mac), in words; "" when nothing. */
  hint(s: Session): Promise<string>;
  dispose(): void;
}
```

- Live view messages: `{ type: "teach", on: true, session, chatAgent? }` starts one for the session's app (as the
  browser's `startByPerson`); `{ type: "teach", on: false, machine, how: "done" | "cancel" }` ends it. The `state`
  payload gains `teach: TeachView[]`.
- Manifest: `permissions.core` gains `"conversations.tell"`, `"speech.transcribe"`; the skill
  `plugins/computer/skills/teach-on-computer/SKILL.md`.
- `computer_submit` gains the optional input `machine` (the computer you work on; refused when it is not the
  session's). `computer_app`'s result names the computer's id: `… on MacBook (machine "<id>")`.
- Every `computer.call` the plugin makes for a session passes `sessionId` (Contract 7).

## Contract 7 — skills and computers (stream K)

- Table `skill_machines(skill text primary key, machines text not null)` (a JSON list of computer ids as
  `hub.computers()` gives them), replicated as `skill_agents` is. `class SkillMachines { get(skill): string[];
  all(): Map<string, string[]>; set(skill, machines: string[]): void }` in `packages/core/src/skills.ts`;
  `SkillIndex.machines?: SkillMachines`. No row: not bound.
- `Skill.apps: Array<{ id: string; name: string; version?: string }>` from the frontmatter `apps`.
- `hub_skill_save` gains `apps` (`[{ id, name, version? }]`, at most 10), `machine` (an id or a name, resolved with
  `hub.resolveComputer`; required with `apps`) and the allow entry `{ app, label, maxAmount?, currency? }` (`app`:
  the id or the name of one of `apps`). Saving with `apps`:
  - one rule per app on `computer_app`: `app eq <bundle id>`, `machine eq <computer id>`;
  - one rule per such allow entry on `computer_submit`: `app eq <bundle id>`, the label condition
    (`labelCondition`), `machine eq <computer id>`, then amount and currency as today;
  - all noted `skill:<name>`, created via `"skill"`; `skill_machines` gets `[<computer id>]` for a new skill, and an
    update keeps the skill's computers (rules are made for each of them).
  - The card's summary names them: `skills.worksIn` "works in {apps} on {machine}", `skills.allowApp`
    "«{label}» in {app} on {machine}{amount}" (en and ru).
- `skill_load` ends a bound skill's text with where it works: the Macs' names and ids, which are offline or gone,
  and the exact calls its rules cover (`computer_app {app: "<id>", machine: "<id>"}`, `computer_submit {app: "<id>",
  machine: "<id>", label: "…"}`: "pass app and machine exactly so, or the person is asked").
- Core method `computer.call` takes `sessionId?`: when that session's task follows a skill (`Task.skill`) that has
  computers, a call to another computer is refused: `The skill "<name>" works only on <names>.`
- A trigger with a bound skill (`trigger_create` / `trigger_update`): no `machine` → the skill's first computer; a
  `machine` that is not one of them → a validation error naming them. It waits while that computer is off, as
  triggers with a machine do.
- `SKILL_RUN_TOOLS` gains `computer_`.
- `hub_skill_delete` clears the skill's row; `hub_skills_list` adds `computers` (names) for a bound skill.

---

## Stream N — the desktop app (Rust; `packages/desktop/**` only)

### Task N1: the recorder and the session's states (pure)

**Files:** Create `src-tauri/src/computer/record.rs`; modify `computer/mod.rs`.

**Interfaces — produces:**
```rust
pub struct Target { pub role: String, pub name: String, pub secure: bool }
pub enum Step { /* serde: the shapes of ComputerStep, tag "kind", `at` in Unix ms */ }
pub struct Recorder { /* steps */ }
impl Recorder {
  pub fn new(max: usize) -> Self;
  pub fn app(&mut self, id: &str, name: &str, version: Option<&str>, at: u64);
  pub fn window(&mut self, title: &str, at: u64);          // only when it differs from the last window step
  pub fn click(&mut self, t: Target, right: bool, at: u64); // same target within 500 ms × count → count += 1
  pub fn text(&mut self, chars: &str, field: &Target, secure_input: bool, at: u64);
  pub fn field_value(&mut self, field: &Target, value: &str); // the field's truth over the keystrokes
  pub fn key(&mut self, keys: &str, field: Option<&Target>, at: u64);
  pub fn menu(&mut self, path: Vec<String>, keys: Option<&str>, at: u64);
  pub fn scroll(&mut self, at: u64);
  pub fn drag(&mut self, from: Option<Target>, to: Option<Target>, at: u64); // replaces the click that began it
  pub fn file(&mut self, panel: &str, name: Option<&str>, at: u64);
  pub fn highlight(&mut self, text: &str, controls: Vec<(String, String)>, image: Option<&str>, at: u64);
  pub fn say(&mut self, text: &str, at: u64);               // placed by `at`
  pub fn actions(&self) -> usize;
  pub fn steps(&self) -> Vec<Step>;                         // typing that left nothing in the field is no step
  pub fn drain(&mut self) -> Vec<Step>;
}
pub enum TeachState { Ask, On, Done, Cancelled, Off }
pub struct Lesson { /* id, app, goal, state, seq, last poll, started */ }
impl Lesson { pub fn tick(&mut self, now: Instant); /* 2 min unstarted or unpolled → Cancelled */ }
```
The merge rules are the browser recorder's (`plugins/browser/server/recorder.ts`): a single click that put the
cursor into a field folds into the typing there; Backspace takes a character back; Tab is no step; arrow keys
count; modifiers alone are nothing; a value is cut at 500 characters, a recording at `max` steps (400 for a
lesson, 100 for a takeover).

- [ ] Tests: a double click is one step with `count: 2`; click-then-type in a field is one `type` step; `text` into
  a secure target, or with `secure_input`, gives `secret: true` and no `value`, and a later `field_value` does not
  fill it; `field_value` replaces what the keys spelled; `say` with an earlier `at` lands before later steps;
  `actions` leaves out `app`, `window`, `say`; the 401st step is dropped; each `Step` serializes to the JSON of
  `ComputerStep` (assert the strings for `menu` with `keys`, `type` with `secret`, `drag`); `Lesson::tick`: "ask"
  2 minutes old → cancelled; "on" not polled for 2 minutes → cancelled; polled 119 s ago → still on.
- [ ] `cargo test --manifest-path packages/desktop/src-tauri/Cargo.toml computer::record`: fails, implement, passes.

### Task N2: watching the person

**Files:** Modify `computer/person.rs` (the tap passes each event on); create `computer/watch.rs`.

The tap also listens for left-mouse-up and the scroll wheel, and hands `Input { kind, at: (f64, f64), keycode,
flags, chars }` to its callback (marked events still never count). The element under a mouse press is read inside
the callback (the app has not handled the press yet), with a 0.15 s Accessibility timeout; everything else goes
through a channel to a worker thread. `watch.rs` turns inputs into recorder calls:

- A press: the process under the pointer; this app's own (the bar) and any app but the watched one are ignored. A
  menu bar item is no step; a menu item is `menu(path)` (titles from the bar down); else `click`. A release more
  than 8 points away turns it into `drag`.
- A key with ⌘ or ⌃: the menu item it stands for (the lookup `key.info` uses) → `menu(path, keys)`, else
  `key(keys)`. A printable character: `text` into the focused element. Others: `key`. Keys are spelled as
  `keys.rs` parses them ("enter", "esc", "cmd+shift+t").
- Before a press, Return, Tab and the end: the typed field's `AXValue` → `field_value` (never a secure field's).
- The focused window's title, checked on each input → `window`. A press on a panel's default button or Return
  while the focus is in an open or save panel → `file` (the name field's value in a save panel).
- Secure input (`IsSecureEventInputEnabled`) is asked on every key.

`pub fn rule(input: &Seen) -> Action` holds these decisions over plain data (`Seen`: the input, whose process, the
element's role, name and menu path, secure flags), so it is tested without a Mac.

- [ ] Tests on `rule`: a press in another app → nothing; on the bar → nothing; on a menu bar item → nothing; on a
  menu item → `Menu(["File", "Export as PDF…"])`; ⌘S with the item "File > Save…" → `Menu` with `keys: "cmd+s"`; a
  letter while secure input is on → `Text` marked secure; press + release 3 points apart → `Click`, 40 apart → `Drag`.
- [ ] Fails, implement, passes; `cargo build` on the Mac is clean (no warnings from the new files).

### Task N3: the lesson — socket methods, the bar, Highlight, speech

**Files:** Create `computer/teach.rs`, `packages/desktop/ui/teach.html`, `ui/highlight.html`, `ui/src/teach.ts`,
`src-tauri/capabilities/teach.json`; modify `computer/live.rs` (the six methods; `version: 2`), `computer/rpc.rs`
if the version lives there, `main.rs` and `build.rs` (commands), `ui/build.mjs` (the two pages, the script),
`i18n.rs` (en, ru).

- The bar: window `computer-teach`, 460×44, top middle of the screen the app's window is on, always on top, on all
  spaces, content-protected (never in a picture), accepts the first click. "ask": "{who} asks you to show: {goal} —
  in {app}" with Start and Cancel. "on": the goal, "{n} steps", the microphone (only with `speech`), Highlight,
  Done, Cancel. Strings from `i18n.rs` (`teach.ask`, `teach.start`, `teach.steps`, `teach.highlight`, `teach.done`,
  `teach.cancel`, `teach.mic`), en and ru.
- Commands for the two windows only: `computer_teach_start`, `computer_teach_end { how }`,
  `computer_teach_highlight { on }`, `computer_teach_area { x, y, width, height }`, `computer_teach_speech { data,
  mime_type, duration_ms }`.
- Highlight: window `computer-highlight` covers the screen, transparent, a crosshair; the person drags a frame; Esc
  leaves. The frame's controls (the last tree's elements whose bounds meet it), its words (their names and values,
  static text included) and a crop of the window's picture (JPEG, longest side ≤ 1280) become a `highlight` step;
  the picture is kept in memory under `<n>.jpg` for `teach.take`.
- Speech: `ui/src/teach.ts` records while the microphone is on (MediaRecorder, cut on a pause in speech as
  `plugins/browser/ui/src/voice.ts` does, at most 60 s a piece) and hands each piece to `computer_teach_speech`;
  `teach.poll` gives them out once.
- `record.take`: the watcher records into a per-app recorder while `Tracker::is_working(app)`.

- [ ] Tests (pure): the bar's place for a window on the second screen and at a screen's edge; the controls a frame
  meets (bounds intersection over a fake element list); `teach.begin` on a closed app → `closed`, on a look-only
  one → `read-only`, a second one → `refused` (the backend's check with the app lookup injected).
- [ ] `cargo test` passes; `npm run build --workspace packages/desktop` (or the UI build script) copies the pages.
- [ ] By hand (the lead does it with a signed build, see phase 1's Findings): Start, three steps in TextEdit, a
  frame, Done; a password typed into a secure field leaves no value.

## Stream P — the plugin (`plugins/computer/**`, `packages/testkit/src/fake-computer.ts`)

### Task P1: recordings in words, the journal, the fake

**Files:** Create `server/recording.ts`, `server/journal.ts`, `test/recording.test.ts`, `test/journal.test.ts`;
modify `packages/testkit/src/fake-computer.ts` (`version: 2` by default with an option for 1; `teach.*` and
`record.take`; helpers `fake.teach: { state, begun?: { app, goal, who, speech } }`, `fake.show(steps:
ComputerStep[], images?)`, `fake.pressStart()`, `fake.pressDone()`, `fake.pressCancel()`, `fake.speak(piece)`,
`fake.personDid(app, steps)`).

- [ ] Tests: `stepText` for each kind — `Clicked button «Save»`, `Double-clicked row «Invoice 12»`, `Chose File >
  Export as PDF… (cmd+shift+e)`, `Typed «hello» into text field «Subject»`, `Typed a secret into secure text field
  «Password» (not recorded)`, `Pressed enter`, `Answered the save panel: «report.pdf»`, `The person said: "…"`; a
  click on a control whose name is an action word (`ACTION_LABEL_RE`) ends with ` — an action with consequences
  (computer_submit)`; `toMarkdown` has the head line with the app, the Mac, the minutes and the step count;
  `hintText` ends with the advice to take a new snapshot. The journal: save and get, pictures written and listed,
  `forget` by id and by day, 30 days and 500 sessions pruned, a bad id throws.
- [ ] `npx vitest run plugins/computer/test/recording.test.ts plugins/computer/test/journal.test.ts`: fails,
  implement, passes.

### Task P2: demonstrations

**Files:** Create `server/teaching.ts`, `test/teach.test.ts`; modify `server/index.ts`, `server/tools.ts` (`teach`,
`journal`; the app lookup of `computer_app` becomes a helper both use), `server/engine.ts` (held while
`teaching.in(machine, app)`: "The person is showing something in <app> on <Mac> now. Wait for the recording."),
`.piomio-plugin/plugin.json`, `locales/{en,ru}.json`.

`start`: the computer by name, its `computerUse.version` ≥ 2, its status (locked, the two permissions), the app
(closed and look-only refused in words before anything is asked of the Mac), `apps.open` when it is not running,
`speech.transcribe { check: true }`, `teach.begin`. A poll loop per computer (`teach.poll`, 10 s timeout): speech
pieces → `speech.transcribe` → `teach.say`; "done" → `teach.take` → the journal (pictures too) → the files into
the session's workspace (`files.deliver`: `<id>.md`, `<id>.json`, the pictures) → `conversations.tell` with the
recording in words and what to do next (the teach-on-computer skill); "cancelled" → the agent hears it when it had
asked. A recording with no actions and no words: "nothing was recorded", no files.

- [ ] Tests against the fake (harness as `test/tools.test.ts`): `computer_teach` on a version 1 fake → "Update the
  Piomio app on …" and no `teach.begin`; on a closed app → refused in words; in a background call → refused; the
  happy path: `begun` has the app, goal and the agent's name, the result says to wait; after `fake.show([...])` and
  `fake.pressDone()` the journal has the recording, `files.deliver` got the .md and .json, `conversations.tell` got
  the steps in words and names `teach-on-computer`; `fake.pressCancel()` → the agent is told, nothing in the
  journal; Done with no steps → "nothing was recorded"; `fake.speak` → `speech.transcribe` is called and `teach.say`
  carries its words and the piece's `at`; a second `computer_teach` on the same Mac meanwhile → refused; a tool of a
  session in that app meanwhile waits, then answers the "is showing" text; `computer_journal` list, read, export,
  forget.
- [ ] Fails, implement, passes. `npx vitest run packages/core/test/i18n.test.ts` passes.

### Task P3: the live view

**Files:** Modify `server/view.ts` (the `teach` messages; `state.teach`), `ui/src/view.tsx`, `ui/src/host.ts`,
`ui/src/styles.ts`, `locales/{en,ru}.json`, `test/ui.test.ts`.

Teach is an item of the view's menu beside Take over. While a demonstration goes on the view shows one line —
"{person} is showing: {goal} — {n} steps" (or "waiting for Start on {Mac}") — with Done and Cancel.

- [ ] Tests: a `teach` on message starts one for the session's app with `unasked`, for the agent whose chat is open
  when it has the plugin's tools; `state` carries `teach`; `teach` off with `how: "cancel"` calls `teach.end`.
- [ ] `npm run build` and `npm run typecheck` clean; the `panel-layout` check passes.

### Task P4: takeover hints, and the skill

**Files:** Modify `server/view.ts` (the person's input becomes steps: `teaching.took`), `server/tools.ts` (the
`reg` wrapper appends `teaching.hint(session)` to a session tool's result; `computer_submit`'s `machine`;
`computer_app`'s result; `sessionId` in every session call), `server/engine.ts` (`call` passes `sessionId`);
create `skills/teach-on-computer/SKILL.md`; extend `test/tools.test.ts`, `test/teach.test.ts`.

`hint`: the live view's steps since the last tool, then `record.take { app }` when the person was in the app on
the Mac (`personAt` moved) and the computer's version ≥ 2; both in time order through `hintText`. The skill is
`plugins/browser/skills/teach-by-demo/SKILL.md` rewritten for apps: retell, ask what changes each time and about
each step with consequences, write the steps with the names `computer_snapshot` shows, save with `hub_skill_save
{ apps, machine, allow: [{ app, label }] }`, what the background cannot do (phase 1's Findings) and the whole
screen, no script API (`tools.computer_*` in a script is allowed).

- [ ] Tests: a click from the live view (control on) then a tool → its result ends with "While you waited, the
  person did this in TextEdit…" once; `fake.personDid(app, steps)` + a `person` activity → the next tool's result
  carries those steps; a version 1 fake → no `record.take`; `computer_submit { machine: "another" }` → refused;
  `computer.call` params carry `sessionId`.
- [ ] Fails, implement, passes. `npx vitest run plugins/computer` green.

## Stream K — core (`packages/core/**`, `packages/shared/src/types.ts` when a type is needed)

### Task K1: `skill_machines` and a skill's apps

**Files:** Modify `packages/core/src/db.ts` (migration), `cluster.ts` (replicated tables), `skills.ts`
(`SkillMachines`, `Skill.apps`), `app.ts` (wire `skills.machines`); test `packages/core/test/skill-machines.test.ts`.

- [ ] Tests: `set` then `get`; `set(skill, [])` deletes the row; `all()`; a SKILL.md with `apps: [{id:
  com.apple.mail, name: Mail, version: "16.0"}]` loads into `Skill.apps`, a malformed `apps` loads as `[]`; the
  table is in the cluster's replicated list.
- [ ] Fails, implement, passes; the four schema-rewind tests pass again.

### Task K2: saving a skill for a Mac

**Files:** Modify `taught-skills.ts` (`SkillSave.apps`, `SkillSave.machine`, `SkillAllow.app`; `parseSkillSave`;
`allowRule(skill, a, machine?)`; `appRule(skill, app, machine)`; `skillSaveSummary`; `saveTaughtSkill` writes
`apps` to the frontmatter and takes `machines: string[]`), `tools/hub-tools.ts` (`skill_save` schema and
description, resolving `machine`, `skill_machines`; `skill_delete`; `skills_list`), `locales/{en,ru}.ts`; tests
in `packages/core/test/taught-skills.test.ts` (extend) and the hub-tools test that covers `hub_skill_save`.

- [ ] Tests: `parseSkillSave` takes `apps` and an allow `{ app: "Mail", label: "Send" }` and normalizes `app` to
  the bundle id; an allow `app` that is not one of `apps` fails with the list; `apps` without `machine` fails;
  `allowRule` for it is `computer_submit` with `app eq com.apple.mail`, `label eq Send`, `machine eq <id>`;
  `appRule` is `computer_app` with `app eq`, `machine eq`; the summary (en) reads "… · works in Mail on MacBook ·
  «Send» in Mail on MacBook"; saving writes the frontmatter `apps`, the rules and the `skill_machines` row;
  replacing keeps the row and remakes the rules for each of its computers; deleting clears rules and row; a rule
  made so matches `computer_submit {app: "com.apple.mail", machine: "<id>", label: "Send"}` and not `{app:
  "Mail", …}` (Review Focus 6: `decide` asks, does not throw).
- [ ] Fails, implement, passes; i18n parity passes.

### Task K3: a bound skill stays on its Macs

**Files:** Modify `computers.ts` (`call` takes `sessionId`; deps gain `skillOf(sessionId): { name: string; machines:
string[] } | undefined`), `core-call.ts`, `app.ts`, `tools/core-tools.ts` (`skill_load`'s tail), `policy/engine.ts`
(`SKILL_RUN_TOOLS`); tests in `packages/core/test/computers.test.ts`, the `skill_load` test, the policy test.

- [ ] Tests: a call with the `sessionId` of a task following a bound skill to another computer → `The skill
  "mail-report" works only on MacBook.`; to its own → passes; a session with no task or an unbound skill → as
  before; `skill_load` of a bound skill names the Mac and its id, says "offline" for one that is off and "no
  longer paired" for one that is gone, and lists the exact pre-approved calls; `skillRunAllows(rules, "x",
  "computer_click", agent)` is true.
- [ ] Fails, implement, passes.

### Task K4: triggers

**Files:** Modify `signals/engine.ts` (`setMachine` and the skill: a hook `ctx.skillMachines?(skill): string[]`),
`signals/core-host.ts` or wherever `ctx.skillScript` is given, `signals/tools.ts` (the descriptions say it);
tests beside the existing trigger tests for `skill`.

- [ ] Tests: `trigger_create { skill: bound }` with no machine takes the skill's first computer; with one of its
  computers keeps it; with another → a validation error naming the skill's computers; an update that sets a bound
  skill on a trigger with a foreign machine → the same error; an unbound skill changes nothing.
- [ ] Fails, implement, passes. `npm run typecheck` clean; `npx vitest run packages/core` green.

## After the streams (the lead)

- [ ] Review each stream's diff against its contract; `npm run typecheck`, `npm test`, `npm run build`,
  `cargo test`; commit per stream.
- [ ] Docs: `docs/guide/{en,ru}/computer.md` gain "Showing a task" and "Skills and computers"; `skills.md` /
  `triggers.md` mention the binding where they describe taught skills, both languages.
- [ ] Live on the Mac with a Developer ID build beside the installed app (phase 1's Findings say how): teach a
  skill in TextEdit, save it, run it; type in the app while the agent works and see the hint. Write what failed
  under "Findings" here.
- [ ] Push; open the PR on top of phase 1's branch.

## Findings

2026-11-29, a Developer ID build of this branch started beside the installed app against a throwaway data folder,
with the person at the Mac (macOS 27.3). Three demonstrations driven over the socket by hand, then the whole way
with a real brain in a throwaway hub.

**Works as written:**
- The app starts, inherits the installed app's grants and answers `version: 2`; `teach.begin` on a terminal is
  `closed`, on Safari `read-only`, on a locked Mac `locked`.
- The bar comes up, Start begins the recording, Done hands it over, Cancel drops it.
- The tap gets key presses with Accessibility alone (no Input Monitoring). Typing in two layouts is one `type`
  step ("hello привет").
- A menu chosen by the mouse (Файл › Новый) and a shortcut (⌘B as Формат › Шрифт › Жирный, ⌘S as Файл ›
  Сохранить…) are `menu` steps; a double click is one click with `count: 2`; a new document is a `window` step.
- The name typed into a save panel is a `type` step into «Сохранить как:»; Esc there is a `key` step.
- Highlight: the frame's words, its controls and an exact crop on a Retina screen.
- The microphone on the bar: pieces of speech reach `teach.poll` (audio/webm; opus).
- A password field (an NSSecureTextField in a test window): `type` with `secret: true` and no value; the frame
  drawn over that window holds no value either.
- The person's input in an app an agent acted in: `person` activity, and `record.take` gives the steps.
- With a brain (Claude Code): `computer_teach` → the bar → the recording in the agent's chat → the agent retells
  and asks → `hub_skill_save` with `apps` and `machine` on its card → the skill's row in `skill_machines`, its
  `computer_app` rule, and `skill_load` spelling the call.

**Found and fixed:**
- **Who is in front.** `NSWorkspace.frontmostApplication` reaches this background app late, or only when the app
  itself is clicked. A sentence typed into a chat was recorded as typed into TextEdit, and later typing in TextEdit
  went unseen (no `person` activity: phase 1's "the agent stands back" rested on it too). The focused application
  is asked of Accessibility now, and the recorded app must itself say it is in front. Checked after the fix: typing
  in TextEdit is recorded, a message typed in another app is not.
- **A frame read as a drag.** The frame of Highlight ended as a `drag` from the app's last click: a press outside
  the recorded app did not end the press before it.
- The bar worded a lesson with no goal as "Show:  — in Mail".

**Not checked:**
- A `file` step for a panel answered with Save or Open (the name field's identifier is a guess), a drag inside the
  app, the bar over a full-screen app and on a second screen, a paired Mac, a run of the saved skill and a
  schedule, the live view's Teach and its line in a browser, transcription of the speech pieces (no speech-to-text
  in the throwaway hub).
- The first demonstration ended as cancelled after 14 steps; whether the person pressed the bar's Cancel (the
  instructions they were given were ambiguous) was not established.

**Left as it is, known:**
- A card for a call that names the app and the computer by their ids reads "com.apple.mail on <id>": the card's
  line is made from the call's input. A skill's own calls are covered by its rules and show no card.
- A trigger's computer places the whole task there, the brain too: an agent with no brain on that Mac does not
  start.
- A skill bound after its trigger was made is not checked again when the trigger fires (the run still stays on
  the skill's computers).
- The app does not notice the taught app quitting mid-lesson: the bar stays until Done, Cancel or two minutes
  without the hub.
- Two quick presses of Esc are two `key` steps (only arrow keys count up).
- An agent's `type` into a document replaces what the person has selected there.
- The bar's page takes the browser plugin's speech cutting from `plugins/browser/ui/src/voice.ts` (bundled).
