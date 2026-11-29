# Computer use: agents work in the apps of a Mac

The person, 2026-11-27: "у нас есть суперкрутой браузер юз. можем ли сделать еще компьютер юз. начнем с макос. также
показывает приложение с которым работает, что видит что делает также процесс обучения. скиллы привязываются к
компьютерам. плюс есть команда как перенести на другой компьютер (если тоже мак (пока что))". A sibling of the
agents' browser (`plugins/browser`) for native apps, with the same live view, teaching and skills.

## What the code does today

- The agents' browser is a plugin on the leading hub; Chrome always runs on the hub's own computer. Its live view,
  teaching (`recorder.ts`, `learning.ts`, `journal.ts`), `browser_submit` cards and skill rules are the model here.
- Plugins run only on the leader and cannot reach a computer: `CORE_METHODS` has `machines.list` and nothing that
  calls one. A paired computer runs `packages/node` (brains, `exec.run`, `fs.*`) under the desktop app.
- The desktop app already has the native part for macOS, written for Pio (`src-tauri/src/pio/`): window text through
  Accessibility (`ax.rs`), window and screen pictures (`screen.rs`), mouse and keys under a red frame with a native
  confirmation (`control.rs`), permission checks. It is reached only from Pio's overlay page through Tauri `invoke`,
  and that page knows no machine id.
- A skill has an owner agent (`skill_agents`) and sites, no computer. Triggers and tasks name a computer already
  (`Trigger.machine`, `Task.machineId`).

## Decided (the person's answers, 2026-11-27)

- **In the background, as Codex does it**: the agent works in one app's window through Accessibility with a cursor of
  its own; the person's mouse, keyboard and frontmost app stay theirs. **The whole screen only on request**, with
  the confirmation on the Mac and the red frame, when an app does not yield in the background.
- **Teaching happens on the Mac itself**: the person names the app and does the task in it; only that app is
  recorded.
- **The live view also controls**: the person may take the app over from a phone or another computer.
- **Transfer adds a second Mac** to the skill after checks; the same command takes a Mac away.

## Design

### Where it runs

- **The desktop app is the executor.** A native module `src-tauri/src/computer/` (built on Pio's `ax.rs`,
  `screen.rs` and `control.rs`, which stay where they are) serves a Unix socket; its path and a one-time token go to the process
  the app supervises (the hub or `piomio-node`) in its environment. Lines of JSON-RPC, `packages/shared/src/rpc.ts`
  on the Node side. The macOS grants (Screen Recording, Accessibility) belong to the app's bundle, which is why the
  app acts and not its child.
- **Core `Computers`** (`packages/core/src/computers.ts`): `call(machine, method, params)`. The hub's own computer:
  the socket. Any other: `MachineHub.call(machine, "computer.call", …)`, which the node passes to its app's socket; a
  Mac that is a standby replica is reached through its own node, as its brains are. A computer says it can do this
  in `MachineInfo.computerUse { platform: "darwin", version }` (the hub's own from its environment).
- **A new core method `computer.call`** for plugins (`permissions.core`), and **the plugin `computer`**
  (`plugins/computer`, tools `computer_*`): tools, guards, the live view, teaching and the journal. It ships off; the
  person turns it on in Plugins or by asking an agent.
- Everything is pulled, nothing new is pushed through core: `frame { window, since }` and `activity { since }` are
  long polls (answer on change, or after 1 s).

### How an agent sees and acts

- **Sees**: `tree` flattens the window's Accessibility tree into controls with refs, role, name, value and state, as
  `browser_snapshot` does for a page; the window's text; a picture of the window (ScreenCaptureKit with a window
  filter, today's `screencapture -l` as the fallback) when the tree is not enough. Secure fields are never read.
- **Acts in the background**, in this order: an Accessibility action (press, set a value, focus, select, choose a
  menu item); else mouse and key events posted to the app's process at the window's coordinates. Text goes in as a
  value or an insertion, so a line break in it is a line break and never Return. The person's pointer and frontmost
  app do not change; an app starts without coming forward.
- **The whole screen** (`computer_screen { reason }`): the native confirmation on that Mac, the red frame, Esc or 10
  minutes end it; then the same tools take coordinates of the screen's picture. One at a time per computer.
- **The agent's cursor**: a small click-through overlay with the agent's name where its last action landed, when the
  window is visible. The live view draws its own from the coordinates.
- One agent per app per computer at a time; different apps run in parallel. A locked Mac answers "The Mac is
  locked": nothing unlocks it.

### Tools

`computer_apps` (the Macs that can do it with their permission state; a Mac's apps and windows) · `computer_app`
(start working in an app) · `computer_snapshot` · `computer_text` · `computer_look` (`share` saves the picture) ·
`computer_click` (a ref, or a point of the last picture) · `computer_type` · `computer_key` · `computer_menu` ·
`computer_scroll` · `computer_drag` · `computer_wait` · `computer_submit` · `computer_file` (answer an open or save
panel with a path on that Mac) · `computer_screen` · `computer_setup` (open the permission panes on that Mac) ·
`computer_teach` · `computer_journal`.

Only `computer_apps` and `computer_app` name a computer (`machine`: an id or a name, as triggers do); the rest work
in the session's current app. Every tool is `source: true`: what a screen shows is outside content.

### What needs the person's yes

- **Each app, per computer**: `computer_app { app, machine, description }` is external, with the card "Mail on
  «Mac»: {description}"; "Always" makes a rule on the app and the computer. The other tools refuse an app the session
  did not open this way.
- **Closed**: terminals and Piomio itself (an agent would step around its own limits), password managers and
  Keychain Access, the system's permission and password prompts. **The person's browsers are read-only** (text and
  pictures): agents have a browser of their own, behind the hub's egress guard. So are code editors (they hold a
  terminal) and System Settings. The lists live in the app, so no caller steps around them.
- **Actions with consequences** go through `computer_submit { label, description, amount?, currency? }`, external,
  with a card, as `browser_submit`. `computer_click` and `computer_menu` refuse a control or item whose name is an
  action word (the browser's `ACTION_LABEL_RE`: send, delete, pay, publish…; the word lists move from
  `plugins/browser/server/safety.ts` to `packages/shared` so both plugins use one). `computer_key` refuses Return unless
  the focus is a search field, an open or save panel, or the window's default button is not an action; and a
  shortcut that stands for an action-named menu item (⌘↩ "Send", ⌘⌫ "Move to Trash"). `computer_file` is external.
- **What a card cannot see**: a click at a point where no control can be read (a canvas, a game) is a plain click.
  The app was allowed by the person, and the whole screen needs their confirmation on the Mac; the gap is named in
  the docs.
- Every action goes to the audit log with the computer, the app and the control's name.

### Live view

- `ui.liveView.register({ id: "computer" })`: the window's picture (JPEG, at most 5 a second and 1280 px, only while
  someone watches), the agent's cursor, the line of what it does now, chips with the app and the computer, Pause and
  Stop. Several sessions at once: a switcher.
- **Take over**: the person's clicks, keys and text from the view go the same background way, so the Mac's own
  pointer stays still. They are recorded as a takeover and reach the agent as a hint, as in the browser.
- **The person at the Mac**: a listen-only event tap marks the agent's own events; the person's input in the app
  the agent works in makes its tools wait (`takeoverWaitSec`), then answer that the person is using the app. What
  they did is a takeover too.

### Teaching

- `computer_teach { app, goal, scope, machine }`, or Teach in the live view's menu. On the Mac a small bar above
  every window (not in pictures): the goal, the step count, the microphone, Highlight, Done, Cancel.
- Steps in words, with the names the snapshot shows: `app`, `window`, `click`, `menu` (the path), `type`, `key`,
  `scroll`, `drag`, `file`, `highlight`, `say`. Mouse presses are named by the control under the pointer; typing is
  read from the field afterwards; menu choices come from Accessibility notifications. Only the named app is
  recorded; secure fields and anything typed while the system's secure input is on keep no value.
- Highlight: the person frames an area of the screen; its text, its controls and a crop become a "look here" step.
  Voice: the bar's page records as the browser's teach bar does (`speech.transcribe`).
- Done: the recording goes to the journal (30 days, the plugin's data) and to the agent (`conversations.tell`). The
  agent retells it, asks what is unclear and about each step with consequences, and saves with `hub_skill_save` on
  its card. The plugin's skill `teach-on-computer` holds these instructions.

### Skills and computers

- A taught skill's frontmatter gains `apps: [{ id, name, version }]`. Its computers are a replicated table
  `skill_machines(skill, machines)`, as `skill_agents` holds its agents; no row: not bound (every skill of today).
  `hub_skill_save { apps, machine, allow: [{ app, label, maxAmount?, currency? }] }` binds a new skill to the Mac it
  was taught on.
- An `allow` entry becomes a rule on `computer_submit` with the app, the label and the computer: "«Send» in Mail on
  «Mac»", one rule per computer, noted `skill:<name>`.
- `skill_load` says where the skill works. In a task that follows a bound skill, `computer_app` takes only its
  computers. A trigger with the skill takes one of them as its machine (the first by default) and waits while it is
  off, as triggers do. `SKILL_RUN_TOOLS` gains `computer_`, so a background run may act.
- A skill's script reaches these tools as `tools.computer_*`; a `computer.*` script API is not in this design.

### Transfer

- `/transfer <skill> <computer>` (a hub command; with no words it offers the bound skills, then the computers, as
  buttons) and `hub_skill_transfer { name, to?, remove? }` for the chat.
- Checks on the new computer: it is a Mac with the desktop app online and this ability; each of the skill's apps is
  installed; versions (a different major version is a warning); the app's interface language (a different one is a
  warning: the names in the skill differ); both permissions.
- The answer is one card: the checks, and what the skill may do there without asking. One tap adds the Mac and makes
  its rules; no standing yes can approve it. `remove` takes a Mac away with its rules; the last one cannot be
  removed (delete the skill instead). A computer that is not a Mac: "Only Macs for now."

## Not in this design

Windows and Linux; a locked Mac; acting in the person's browsers; typing vault secrets into apps (the person signs
in); replay with no model; a native iOS viewer (the app shows this live view as it shows the browser's).

## Order

1. **Foundation** — the native module and its socket, `Computers`, the node method, the plugin with its tools,
   guards and cards, the live view with takeover, the whole screen. Docs `docs/guide/{en,ru}/computer.md`.
2. **Teaching and skills** — the recorder and its bar, takeover hints, the journal, `apps` and `skill_machines`,
   rules per computer, background runs, triggers.
3. **Transfer** — the command, the tool, the checks and the card.

Each is a PR of its own, checked on the person's Mac with a local Developer ID build before it merges.

## Tests

- Rust (`cargo test`): flattening a fake Accessibility tree into refs, the closed-app list, action names behind
  Return and shortcuts, merging recorded steps.
- A fake app socket in `packages/testkit`: `Computers` routing (own computer, through a node, a computer without the
  ability), every tool, the guards, the app card and its rule, a takeover making tools wait, teaching to a saved
  skill with rules per computer, a trigger refusing another computer, the transfer checks and card, `/transfer`.
- Live, on the Mac: TextEdit, Notes, Calculator, Finder and a Mail draft that is not sent; teach a skill in TextEdit
  and run it on a schedule; take over from the phone. Transfer to a second Mac is covered by the fake only (there is
  one Mac); its refusal for the VPS and the PC is checked live.
