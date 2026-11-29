# Computer use, phase 1 (foundation) — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or
> superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** An agent works in one app of a Mac in the background (sees its controls, clicks, types, chooses menus), asks
for the whole screen when it must, and the person watches and takes over in a live view.

**Architecture:** Four streams with fixed contracts. (A) the desktop app's native module `computer/` behind a Unix
socket; (B) the way from a plugin to any Mac: shared types, the node's `computer.call`, core `Computers` and two core
methods; (C) the plugin `plugins/computer` (sessions, guards, tools, the live view's backend); (D) its live view.
Spec: `docs/superpowers/specs/2026-11-27-computer-use-design.md`. Teaching, skills per computer and transfer are
phases 2 and 3 with plans of their own.

**Tech Stack:** Rust / Tauri 2.12 (objc2 0.6, objc2-core-graphics, objc2-app-kit, `objc2-screen-capture-kit`,
`plist`), Node 24 TypeScript (type stripping), vitest, React via `@piomio/ui-sdk`.

## Global Constraints

- macOS only: every native path is `#[cfg(target_os = "macos")]`; elsewhere the socket is not opened, the variables
  are not set and the computer does not say `computerUse`.
- Only erasable TS syntax; `import type` for types; local imports with `.ts`. Plugins only `import type` from
  `@piomio/plugin-sdk` / `@piomio/ui-sdk`.
- Tool names `computer_<name>` (plugin id `computer`). Text for the model, code and comments: English.
- Every user-facing string goes through a catalog: plugin `.piomio-plugin/locales/{en,ru}.json`, desktop
  `src-tauri/src/i18n.rs`; parity tests pass.
- Every tool is `source: true`. Nothing read from a secure field ever leaves the app.
- The closed and read-only app lists are enforced in the app (Rust), never only in the plugin.
- Tests write temp files only under `tmpdir()`; no network; the fake app is a Unix socket under the test's temp dir.
- Docs `docs/guide/{en,ru}/computer.md` in the same PR, both languages, same sections.
- A fresh worktree needs `npm ci` first (`@piomio/*` otherwise resolves to the main checkout).
- Checks before the PR: `npm run typecheck`, `npm test`, `npm run build`,
  `cargo test --manifest-path packages/desktop/src-tauri/Cargo.toml`.

---

## Contract 1 — the app's socket (stream A serves it; B's fake speaks it)

The app creates `<temp dir>/piomio-computer-<pid>.sock` (mode 0600, removed on exit) and gives its supervised child
`PIOMIO_COMPUTER_SOCK` and `PIOMIO_COMPUTER_TOKEN` (32 random bytes, hex). NDJSON JSON-RPC 2.0. Several connections
at once; a connection's first request must be `hello { token }` → `{ version: 1, platform: "darwin" }`, anything else
closes it. Errors are JSON-RPC errors whose `message` starts with a code and a colon:
`permission:screen`, `permission:accessibility`, `locked`, `closed`, `read-only`, `not-running`, `no-window`,
`stale`, `gone`, `person`, `control-off`, `refused`.

| Method | Params | Result |
|---|---|---|
| `status` | — | `{ version, permissions: { screen, accessibility }, locked, control }` |
| `settings.open` | `{ pane: "screen" \| "accessibility" }` | `null` |
| `apps.list` | `{ installed?: boolean }` | `{ apps: ComputerApp[] }` (running first; `installed` adds the rest) |
| `apps.open` | `{ app }` | `ComputerApp`: starts it without bringing it forward (`open -g -b`), waits up to 10 s for a window |
| `tree` | `{ app, window?, max?, role?, name?, menus? }` | `Tree` |
| `text` | `{ app, window? }` | Pio's `WindowText` |
| `capture` | `{ app, window?, maxSide? }` or `{ screen: true, maxSide? }` | `Picture` |
| `frame` | `{ app, window?, since?, maxSide? }` | `{ seq, picture?: ComputerPicture, title, cursor?: { x, y } }`: answers on a changed picture or after 1 s (then no `picture`) |
| `at` | `{ app, x, y }` (pixels of that window's last picture) | `Element \| null` |
| `act` | `{ app, kind, ref?, x?, y?, toX?, toY?, text?, keys?, dx?, dy?, count?, button?, path?, label?, by? }` | `{ how: "ax" \| "event" }` |
| `key.info` | `{ app, keys }` | `{ menuItem?: string, defaultButton?: string, focus: { role, search, panel, text } }` |
| `panel.file` | `{ app, path }` | `null`: answers the open or save panel that is up (`no-window` when none) |
| `control.begin` | `{ reason, who }` | `{ ok }`: the native confirmation, then the red frame |
| `control.end` | — | `null` |
| `screen.act` | `{ action, x?, y?, toX?, toY?, text?, keys?, dx?, dy? }` (pixels of the last `capture { screen }`) | `null`; `control-off` unless on; `closed`/`read-only` by the app under the point or in front |
| `activity` | `{ since? }` | `{ seq, events: ComputerActivity[] }`: answers on an event or after 1 s |

```ts
// packages/shared/src/computer.ts — the whole file's types
export type ClosedWhy = "terminal" | "self" | "secrets" | "system";
export interface ComputerWindow { id: number; title: string; minimized: boolean }
export interface ComputerApp { id: string; name: string; version?: string; running: boolean; closed?: ClosedWhy; readOnly?: true; windows: ComputerWindow[] }
export interface ComputerBounds { x: number; y: number; width: number; height: number }
export interface ComputerElement { ref: string; role: string; name: string; value?: string; enabled: boolean; focused?: true; selected?: true; secure?: true; bounds?: ComputerBounds }
export interface ComputerTree { app: string; window: ComputerWindow & { bounds: ComputerBounds }; gen: number; defaultButton?: string; elements: ComputerElement[]; menus?: string[][]; truncated: boolean }
export interface ComputerPicture { jpeg: string; width: number; height: number; origin: { x: number; y: number }; scale: number }
export type ComputerActKind = "press" | "set" | "focus" | "click" | "type" | "key" | "scroll" | "drag" | "menu";
export type ComputerActivity = { type: "person"; app: string; at: number } | { type: "control-ended"; why: "esc" | "timeout" | "ended" } | { type: "app-quit"; app: string };
export interface ComputerStatus { version: number; permissions: { screen: boolean; accessibility: boolean }; locked: boolean; control: boolean }
export interface ComputerUse { platform: "darwin"; version: number }
export const COMPUTER_METHODS = ["status", "settings.open", "apps.list", "apps.open", "tree", "text", "capture", "frame", "at", "act", "key.info", "panel.file", "control.begin", "control.end", "screen.act", "activity"] as const;
export type ComputerMethod = (typeof COMPUTER_METHODS)[number];
```

Rules of the contract:
- `ref` is `e<n>`, valid for the `gen` of the app's last `tree`; an older one answers `stale`, a control that left
  `gone`. `name` is the control's title, else its description, else its help text, cleaned as `ax::clean`; a secure
  field has `secure: true` and never a `value`.
- `act` by `kind`: `press` (ref), `set` (ref, text), `focus` (ref), `menu` (path of titles), `click` (ref or x,y;
  count 1–3; button left/right), `type` (text into the focused or given field: value or insertion, never key
  Return), `key` (keys like `"cmd+shift+t"`, Pio's `parse_keys`), `scroll` (dx, dy; ref or x,y), `drag` (x,y → toX,toY).
  `label` + `by` (the agent's name) move the agent's cursor there. `person`: the person used that app within 3 s.
- `closed` apps refuse every method that names them; `readOnly` apps refuse `act`, `panel.file` and `apps.open`.
- `at` and coordinate `act` take pixels of the window's last `capture`/`frame`; the app maps them (`screen::to_screen`).

## Contract 2 — from a plugin to a Mac (stream B)

- `MachineInfo.computerUse?: ComputerUse`, said by a node whose app link said hello.
- Node handler `computer.call { method, params }` → the link's answer; `method` must be in `COMPUTER_METHODS`.
- Core methods (new in `CORE_METHODS`, granted by `permissions.core`):
  - `computer.list` → `Array<{ id, name, online, computerUse: ComputerUse }>`: only computers with the ability, the
    hub's own first.
  - `computer.call { machine, method, params?, agentId?, timeoutMs? }` → the method's result. `machine` is an id or
    a name (`hub.resolveComputer`, `"local"` is the hub's own). An agent bound to computers
    (`machines.boundTo(agentId)`) is refused off them: `"<agent> works only on <names>."`. Default timeout 30 s.
- `suggestRule` gains the field `"app"`, so "Always" on the `computer_app` card makes a rule on `app` + `machine`.

## Contract 3 — the plugin's tools (stream C)

| Tool | Effect | Input | Notes |
|---|---|---|---|
| `apps` | read | `{ machine? }` | no machine: the Macs with their permissions; a machine: its apps and windows |
| `setup` | local-write | `{ machine, pane }` | opens the permission pane there; says what is still missing |
| `app` | external | `{ app*, machine*, description* }` | card `%approval.app%` "{app} on {machine}: {description}"; sets the session's app; refuses a second agent in the same app |
| `snapshot` | read | `{ window?, role?, name?, maxElements?, menus? }` | lines `[e12] button "Save" (off)`; the window, the default button |
| `text` | read | `{ maxChars? }` | `windowTextNote`'s shape |
| `look` | read | `{ share? }` | an image part; `share` also `files.deliver`s a PNG |
| `wait` | read | `{ text?, ms? }` | at most 15 s |
| `click` | local-write | `{ ref? , x?, y?, count?, button? }` | guard G1 |
| `type` | local-write | `{ ref?, text* }` | never presses Return |
| `key` | local-write | `{ keys* }` | guards G2, G3 |
| `menu` | local-write | `{ path* }` | guard G1 on the last title |
| `scroll` | read | `{ ref?, x?, y?, dx?, dy? }` | |
| `drag` | local-write | `{ x*, y*, toX*, toY* }` | |
| `submit` | external | `{ ref? \| path? \| keys?, label*, app*, description*, amount?, currency? }` | card `%approval.submit%` "{app}, “{label}”: {description}"; `label` must be the control's (`sameLabel`), `app` the session's |
| `file` | external | `{ path*, description* }` | card `%approval.file%`; `panel.file` |
| `screen` | local-write | `{ reason?, off? }` | `control.begin` (the yes is on the Mac); then `click`/`type`/`key`/`scroll`/`drag`/`look` act on the screen |

Guards (pure functions in `guard.ts`, word lists from `packages/shared/src/action-words.ts`):
- **G1** `actionLabel(name)`: a control or menu title matching `ACTION_LABEL_RE` → refuse with `SUBMIT_HINT`
  ("use computer_submit with label …"). A coordinate click asks `at` first; no element → a plain click.
- **G2** `returnNeedsSubmit(info)`: keys are Return/Enter (with or without modifiers) and not (`focus.search` or
  `focus.panel` or (`defaultButton` set and not an action label)) → refuse.
- **G3** `shortcutNeedsSubmit(info)`: `info.menuItem`'s last title is an action label → refuse.
- Under `screen` control the same guards use `at`-like data the app returns for the point; none readable → plain.

Session rules (`sessions.ts`): a session has one app at a time (`machine`, `app`, `window?`, last `gen`, last
picture); `computer_app` again switches it. A lock per `machine+app` holds the agent that works there; it is freed
when the session's app changes, on Stop, or 10 minutes after the last call. Person in the app (`person` error or a
`person` activity): wait `takeoverWaitSec` (setting, default 10), then "The person is using <app> now…". Stopped by
the person: every tool answers "The person stopped your work in <app>. Do not retry; tell them and wait." until
Resume in the view or 10 minutes.

## Contract 4 — the live view (streams C5 and D)

Backend → page (`ctx.ui.emit`): `state` `{ sessions: [{ id, agentId, machine, machineName, app, appName, window,
busy?, paused, stopped, control, screen }], current }`, `frame` `{ id, data, width, height, title, cursor? }`,
`activity` `{ running, busy, agentId, app, machine, control, attention }`, `error` `{ id, text }`.
Page → backend (`ui.plugin.send`): `{ type: "watch", on, id, session? }` (every 20 s; TTL 30 s), `{ type: "pause" |
"resume" | "stop", session }`, `{ type: "control", on, session }`, `{ type: "input", session, event: "mouse" |
"wheel" | "key" | "text", x, y (0..1), button, clickCount, keys, text, dx, dy }`. Frames: `frame` long poll per
watched session, at most one per 200 ms, `maxSide` 1280. Input while `control`: mapped to `act` click/type/key/scroll
at picture pixels; refused otherwise.

---

## Stream B — the way to a Mac (first: A and C build on its types)

### Task B1: shared types and words

**Files:** Create `packages/shared/src/computer.ts` (Contract 1's block), `packages/shared/src/action-words.ts`; modify
`packages/shared/src/index.ts` (export both), `packages/shared/src/types.ts` (`MachineInfo.computerUse?:
ComputerUse`, doc comment "Its desktop app lets agents work in its apps"), `packages/shared/src/manifest.ts`
(`"computer.list"`, `"computer.call"` in `CORE_METHODS`, with comments), `plugins/browser/server/safety.ts`
(`EN_ACTIONS`, `RU_ACTIONS`, `ACTION_LABEL_RE`, `sameLabel` now imported from `@piomio/shared` and re-exported).
Test: `packages/shared/test/action-words.test.ts`.

- [ ] Write the test: `ACTION_LABEL_RE` matches "Send", "Отправить", "Move to Trash", "Delete…", not "Save", "Open",
  "Sender name"; `sameLabel("Send", "Send Message")` as the browser's tests state today (copy its cases from
  `plugins/browser/test/unit.test.ts`).
- [ ] Run `npx vitest run packages/shared/test/action-words.test.ts`: fails (no module).
- [ ] Move the lists and the two exports; keep the browser's names by re-export. Run the test and
  `npx vitest run plugins/browser/test/unit.test.ts`: pass. `npm run typecheck`: clean.
- [ ] Commit "Computer use: shared types and action words".

### Task B2: the fake app, the node's link and `computer.call`

**Files:** Create `packages/testkit/src/fake-computer.ts`, `packages/node/src/app-link.ts`; modify
`packages/testkit/src/index.ts`, `packages/node/src/index.ts` (export `AppLink`), `packages/node/src/service.ts`
(handler), `packages/node/src/info.ts` (`machineInfo(policy, clis, gpus, computerUse?)`), `packages/node/src/daemon.ts`
(make the link from the environment, pass it on). Test: `packages/node/test/app-link.test.ts`.

**Interfaces:**
```ts
// fake-computer.ts
export interface FakeApp { info: ComputerApp; tree: ComputerTree; text?: string }
export interface FakeComputer { sock: string; token: string; env: Record<string, string>; apps: Map<string, FakeApp>; acts: Array<Record<string, unknown>>; status: ComputerStatus; personIn(app: string): void; fail(method: string, error: string): void; close(): Promise<void> }
export function startFakeComputer(o?: { dir?: string; apps?: FakeApp[] }): Promise<FakeComputer>;
// app-link.ts
export class AppLink { static fromEnv(env?: NodeJS.ProcessEnv): AppLink | undefined; ready(): Promise<ComputerUse | undefined>; call<T>(method: ComputerMethod, params?: unknown, timeoutMs?: number): Promise<T>; close(): void }
```
The fake answers every method of Contract 1 from its maps (a `frame` is a 1×1 JPEG whose `seq` grows on `act`),
records `act`/`screen.act`/`panel.file` in `acts`, answers `person` for 3 s after `personIn`, and enforces `hello`.
`AppLink` reconnects with a 1 s pause, fails pending calls with `"The Piomio app is not answering."` and refuses a
method outside `COMPUTER_METHODS`.

- [ ] Test: hello with a wrong token is closed; `call("status")` answers; a call after the fake restarts on the same
  path succeeds; a node daemon started with the fake's `env` reports `info.computerUse` and its `computer.call
  { method: "apps.list" }` returns the fake's apps; `{ method: "exec" }` is refused.
- [ ] Run: fails. Implement. Run: passes. Commit "Computer use: the node reaches its desktop app".

### Task B3: core `Computers`, the two core methods, the rule field

**Files:** Create `packages/core/src/computers.ts`; modify `packages/core/src/app.ts` (`this.computerUse = new
Computers(...)` beside `machines`), `packages/core/src/core-call.ts` (two cases), `packages/core/src/policy/engine.ts`
(`"app"` in `suggestRule`'s fields). Test: `packages/core/test/computers.test.ts`.

**Interfaces:**
```ts
export class Computers {
  constructor(d: { link?: AppLink; here(): string; computers(): Computer[]; resolve(name: string): Computer | undefined; machine(id: string): Machine | undefined; canonical(id: string): string; call<T>(machine: string, method: string, params: unknown, timeoutMs: number): Promise<T>; boundTo(agentId: string): string[] | undefined });
  list(): Promise<Array<{ id: string; name: string; online: boolean; computerUse: ComputerUse }>>;
  call<T>(o: { machine: string; method: string; params?: unknown; agentId?: string; timeoutMs?: number }): Promise<T>;
}
```
The hub's own computer uses `link` when it has one, else a machine that serves it (`aliases`) and says
`computerUse`. Errors for the model: `No computer named "<x>".`, `<name> is offline.`, `<name> cannot do this: it
needs the Piomio desktop app on a Mac.`, the binding refusal of Contract 2.

- [ ] Tests with the fake: a hub started with the fake's env lists its own computer and calls `apps.list`; a second
  fake behind a paired node (the pattern of `packages/core/test/machines.test.ts`) is listed and called by name; a
  paired node with no app is not listed and answers the "cannot do this" error; an agent bound to another computer
  is refused; a plugin without `computer.call` in `permissions.core` is denied; `suggestRule("computer_app", { app:
  "com.apple.mail", machine: "local", description: "x" })` has exactly the conditions `app eq` and `machine eq`.
- [ ] Run: fails. Implement. Run: passes; `npm run typecheck` clean. Commit "Computer use: core reaches any Mac".

## Stream A — the desktop app (Rust; after B1, beside B2/B3)

All files under `packages/desktop/src-tauri/src/computer/`; `mod computer;` in `main.rs`; started from `app::setup`
before the child (`spec()` adds the two variables for both modes on macOS). New crates: `plist = "1"`,
`objc2-screen-capture-kit = "0.3"` (macOS target), plus the objc2-core-graphics features `CGEventTapTypes`-level
items the tap needs. Check each objc2 call against docs.rs before writing it: the signatures differ by version.

### Task A1: the socket, hello, status, the app lists

**Files:** Create `computer/mod.rs` (listener thread, one thread per connection, dispatch by method name to a
`trait Backend`), `computer/rpc.rs` (line framing, request/response, error codes), `computer/guard.rs`; modify
`app.rs` (`spec()`, start/stop), `main.rs`.

`guard.rs`: `pub fn closed(bundle_id: &str, own: &str) -> Option<Closed>` and `pub fn read_only(bundle_id: &str) ->
bool`. Closed — terminal: `com.apple.Terminal`, `com.googlecode.iterm2`, `dev.warp.Warp-Stable`,
`net.kovidgoyal.kitty`, `org.alacritty`, `com.mitchellh.ghostty`, `co.zeit.hyper`, `com.github.wez.wezterm`; self:
`own` and any id starting `io.piomio.`; secrets: `com.apple.keychainaccess`, `com.apple.Passwords`,
`com.1password.1password`, `com.agilebits.onepassword7`, `com.bitwarden.desktop`, `com.lastpass.LastPass`,
`org.keepassxc.keepassxc`, `com.dashlane.dashlanephonefinal`; system: `com.apple.SecurityAgent`,
`com.apple.coreservices.uiagent`, `com.apple.LocalAuthentication.UIAgent`. Read-only — browsers: `com.apple.Safari`,
`com.google.Chrome` (and ids starting with it), `org.mozilla.firefox`, `com.microsoft.edgemac`,
`company.thebrowser.Browser`, `company.thebrowser.dia`, `com.brave.Browser`, `com.vivaldi.Vivaldi`,
`com.operasoftware.Opera`, `org.chromium.Chromium`, `com.kagi.kagimacOS`, `com.openai.atlas`, `ai.perplexity.comet`;
editors: `com.microsoft.VSCode`, `com.todesktop.230313mzl4w4u92`, `dev.zed.Zed`, `com.apple.dt.Xcode`, ids starting
`com.jetbrains.`; `com.apple.systempreferences`.

- [ ] Tests (`#[cfg(test)]` in `guard.rs`, `rpc.rs`): each list's members and a prefix case; `com.apple.mail` is
  neither; a request line parses, a result and an error serialize as JSON-RPC; `hello` with a wrong token ends the
  connection (run the server on a temp path with a stub `Backend`); a method before `hello` ends it.
- [ ] `cargo test … computer::`: fails. Implement with `status` (Pio's `screen::permissions()`, locked from
  `CGSessionCopyCurrentDictionary`'s `CGSSessionScreenIsLocked`) and `settings.open` (`screen::open_settings`).
  Run: passes. Commit "Computer use: the app's socket".

### Task A2: apps and the tree

**Files:** Create `computer/apps.rs` (`list`, `open`, `find(bundle_id) -> pid`; installed apps from `/Applications`,
`/System/Applications`, `~/Applications`, one level deep, `Info.plist` through `plist`), `computer/tree.rs`.

`tree.rs` is written against `trait Node { fn role(&self) -> String; fn attr(&self, name: &str) -> Option<String>;
fn children(&self) -> Vec<Self>; fn bounds(&self) -> Option<Bounds>; }` so a fake tree tests it; the real node wraps
`AXUIElement` (reuse `pio::ax`'s FFI, `AXManualAccessibility`, the 0.35 s messaging timeout). Kept roles: buttons,
checkboxes, radio buttons, pop-up and menu buttons, text fields and areas, search fields, links, tabs, rows and
cells with a name, sliders, steppers, toolbar items, static text only with `role: "AXStaticText"` asked. Limits:
`max` (default 150, at most 500), 5 000 nodes visited, depth 64. Refs live in a `HashMap<bundle id, Generation>`
holding the retained elements.

- [ ] Tests on a fake tree: refs are `e1…` in reading order; a nameless group is skipped and its children kept; a
  secure field has `secure` and no `value`; `role`/`name` filters (name with `*`); `max` truncates and says so; the
  default button's name comes from the window's `AXDefaultButton`; a ref of an older `gen` is `stale`; `menus`
  flattens the menu bar to title paths.
- [ ] Fails; implement; passes. By hand: `apps.list` then `tree` of TextEdit through `nc -U` with `hello`. Commit
  "Computer use: apps and the control tree".

### Task A3: acting in the background

**Files:** Create `computer/act.rs`, `computer/person.rs`, `computer/panel.rs`.

- [ ] **Prove the way first** (a scratch `examples/computer_probe.rs`, deleted in this task's commit): with TextEdit,
  Notes, Calculator, Finder and Mail open behind another app, try for each: `AXPress` on a button, setting
  `AXValue`, inserting through `AXSelectedText`, a menu item's `AXPress`, a mouse click posted with
  `CGEvent::post_to_pid` (window id in fields 91 and 92), a key posted to the pid, text through
  `CGEventKeyboardSetUnicodeString`. Write what worked per app into this file under "Findings" (below). The order
  `act` tries things in follows the findings; where the event way needs the window to be key, `act` answers
  `refused: this needs the whole screen` instead of stealing focus.
- [ ] `act.rs`: the order per `kind` (Accessibility first, events second), every posted event marked with
  `kCGEventSourceUserData = 0x50494F4D`; `key.info` (the focused element's role and subrole, whether it is in an
  open/save panel sheet, the window's default button, the menu item whose `AXMenuItemCmdChar` / modifiers /
  virtual key match the keys); `menu` walks the bar by titles. Reuse `pio::control::parse_keys`.
- [ ] `person.rs`: a listen-only event tap (mouse down, key down) that ignores marked events; the person's input
  while the frontmost app is one that had an `act` in the last 10 minutes sets that app's "person until now + 3 s"
  and adds a `person` activity; `activity` long-polls a sequence-numbered queue (kept 200 events).
- [ ] `panel.rs`: with an open or save panel up in the app, ⇧⌘G, the path as text, Return, Return; `no-window`
  otherwise.
- [ ] Pure tests: keys → the matching menu item over a fake menu list (⌘↩ "Send", ⇧⌘D none); the person window
  (3 s, marked events ignored) with an injected clock; the activity queue's `since`.
- [ ] `cargo test`: passes. By hand through the socket: type a line into a TextEdit document that is behind
  another app, choose Format → Make Plain Text, press its dialog's OK. Commit "Computer use: acting in the background".

### Task A4: pictures, frames, the agent's cursor

**Files:** Create `computer/picture.rs` (`capture`, `frame`), `computer/cursor.rs`; add `ui/cursor.html`.

`capture`: ScreenCaptureKit `SCScreenshotManager` with a filter of the one window on macOS 14+, Pio's
`screencapture -l` below; `finish` as Pio's (JPEG q70; `frame` uses q50). `frame` keeps the last picture's hash per
window and answers when it differs or after 1 s. The cursor: a 160×40 transparent, click-through, content-protected
Tauri window (label `computer-cursor`) at the last action's screen point with the agent's name, hidden after 4 s
and when the window is not on screen.

- [ ] Pure tests: `frame`'s "changed" decision over two byte slices; the cursor's place for a window off screen
  (hidden) and near a screen edge (kept inside).
- [ ] By hand: `capture` of a covered TextEdit window shows the window, not what covers it; the cursor shows the
  name after an `act`. Commit "Computer use: pictures and the cursor".

### Task A5: the whole screen

**Files:** Modify `pio/control.rs` (`begin(app, reason, who: Option<&str>) -> Result<bool, String>`; an end hook
`pub fn on_end(f: fn(&AppHandle, Why))` the computer module registers, beside Pio's page event), `i18n.rs`
(`control.ask.who` "Let {who} use the mouse and keyboard?", en and ru); create `computer/screen.rs` (`control.begin`,
`control.end`, `screen.act` over Pio's `Act`/`step`/`perform`).

Before a `screen.act` with a point: the app under it (`AXUIElementCopyElementAtPosition` on the system-wide element
→ pid → bundle id) through `guard`; before one without a point: the frontmost app. The end reaches `activity` as
`control-ended`.

- [ ] Pure tests: `screen.act` while off → `control-off`; a point over a closed app → `closed` (the lookup injected).
  Pio's own tests still pass.
- [ ] By hand: the confirmation names the agent; the red frame; Esc ends it and `activity` says so. Commit
  "Computer use: the whole screen".

## Stream C — the plugin (after B3; tests use the fake through the plugin harness)

`plugins/computer/`: `package.json` (`@piomio/plugin-computer`, dependency `lucide-react`), `.piomio-plugin/plugin.json`
(id `computer`, `builtin: true`, `defaultEnabled: false`, `contributes: { tools: true, http: false, settings:
{ takeoverWaitSec: number, default 10 } }`, `integration: { category: "work", icon: "monitor", connect: "none" }`,
`permissions: { core: ["ui.emit", "computer.list", "computer.call", "files.deliver", "agents.list"], ui:
["live.view", "chat.toolResult"] }`), `locales/{en,ru}.json`, `server/`, `ui/`, `test/`.

### Task C1: scaffold, sessions, `apps`, `setup`, `app`

**Files:** Create the manifest, locales, `server/index.ts`, `server/link.ts` (`call(machine, method, params, agentId)`
and `list()` over `ctx.core.call`), `server/sessions.ts`, `server/tools.ts` (the three tools), `test/tools.test.ts`.

- [ ] Tests (harness `core` routed to a fake): `computer_apps` with no machine lists the Mac with "Screen Recording:
  on, Accessibility: off"; with a machine lists apps, marking closed and read-only ones; `computer_app` on a closed
  app answers why without a card being possible (the handler runs only after approval: assert the refusal text);
  on a Mac missing a permission answers what to grant and names `computer_setup`; a second agent's `computer_app` in
  the same app is refused with the first agent's name; `computer_setup` calls `settings.open`. The tool specs:
  `app` is `external` with `approvalSummary "%approval.app%"`, all are `source: true`.
- [ ] Fails; implement; passes. Locale parity (`npx vitest run packages/core/test/i18n.test.ts`). Commit
  "Computer use: the plugin, its sessions and the app card".

### Task C2: seeing

**Files:** Create `server/format.ts`; extend `server/tools.ts` (`snapshot`, `text`, `look`, `wait`).

`format.ts`: `treeText(t: ComputerTree): string` — a head line `TextEdit — "Untitled" (window 12)`, `Default button: "OK"`
when set, then one line per element: `[e12] button "Save"`, with ` = "value"` cut at 80 characters, ` (off)` when
disabled, ` (focused)`, ` (secure)`; `… more: narrow with role or name` when truncated; menus as `File > Save…`.

- [ ] Tests: `treeText` for a tree with each state; `snapshot` before `computer_app` answers "Start with
  computer_app."; `look` returns an image part and, with `share`, calls `files.deliver`; `wait { text }` polls `text`
  until it shows or 15 s pass (fake clock); a `locked` error becomes "The Mac is locked. Nothing unlocks it: tell
  the person."
- [ ] Fails; implement; passes. Commit "Computer use: seeing an app".

### Task C3: acting, the guards, `submit`, `file`

**Files:** Create `server/guard.ts`; extend `server/tools.ts`; `test/guard.test.ts`, extend `test/tools.test.ts`.

```ts
export function actionLabel(name: string): boolean;
export function returnNeedsSubmit(keys: string, info: { defaultButton?: string; focus: { search: boolean; panel: boolean } }): boolean;
export function shortcutNeedsSubmit(info: { menuItem?: string }): boolean;
export function submitHint(label: string, app: string): string;
```

- [ ] Guard tests: "Send" and "Удалить" are action labels, "Save" is not; Return in a search field → false; Return
  with default button "OK" → false; with "Send" → true; with none and a text area → true; `cmd+enter` whose menu item
  is "Message > Send" → true; `cmd+s` ("File > Save…") → false.
- [ ] Tool tests against the fake: `click` on `[e3] button "Send"` is refused with the hint and no `act` is
  recorded; `click { x, y }` asks `at` and is refused over "Delete", passes over nothing readable; `type` sends
  `kind: "type"` with the text and never a key; `key "enter"` in a message field is refused; `menu ["File",
  "Move to Trash"]` is refused; `submit { ref, label: "Send", app }` presses it, with a label that is not the
  control's is refused, with another app than the session's is refused; `file` calls `panel.file`; the fake's
  `personIn(app)` makes `click` wait and then answer that the person is using the app (fake clock); every act
  carries `label` and `by`; a result names what was touched (`Clicked button "Save" in TextEdit on MacBook.`), so
  the gateway's audit entry has the computer, the app and the control; a `stale` error becomes "The window changed:
  take a new computer_snapshot."
- [ ] Fails; implement; passes. Commit "Computer use: acting, with a card for what has consequences".

### Task C4: `screen`

**Files:** Extend `server/tools.ts`, `server/sessions.ts` (`screen: boolean`).

- [ ] Tests: `screen` calls `control.begin { reason, who: <agent's name> }`; refused on the Mac → "The person said no
  on the Mac."; while on, `look` captures `{ screen: true }` and `click { x, y }` goes to `screen.act`; a
  `control-ended` activity turns it off and the next act answers "Whole-screen control ended (<why>)."; `screen
  { off: true }` calls `control.end`; a second session asking while one holds it is refused.
- [ ] Fails; implement; passes. Commit "Computer use: the whole screen on request".

### Task C5: the live view's backend

**Files:** Create `server/view.ts`; modify `server/index.ts` (`ctx.ui.onMessage`), `server/sessions.ts` (paused,
stopped, control).

- [ ] Tests (harness `ui` messages, the fake): no `frame` call without a watcher; with one, frames are emitted and
  stop 30 s after the last `watch`; `state` lists two sessions and names the busy tool while one runs; `pause` makes
  a tool wait and `resume` lets it go; `stop` makes tools answer the stopped text until `resume`; `input` is refused
  without `control`, and with it a click at (0.5, 0.5) of an 800×600 picture is an `act` click at 400, 300; `activity`
  has `attention` during `screen` control.
- [ ] Fails; implement; passes. Commit "Computer use: the live view's backend".

## Stream D — the live view (after C5)

### Task D1: the view

**Files:** Create `plugins/computer/ui/{tsconfig.json, src/index.tsx, src/view.tsx, src/screen.tsx, src/chrome.tsx,
src/host.ts, src/styles.ts}`; the build picks the plugin up as it does the browser's (`npm run build`).

`index.tsx`: `ui.liveView.register({ id: "computer", title, icon: "monitor", component: View })`; `activity` → `view.update`
(the status line: "Mail — MacBook", the stopped or paused text, "you are in control"). `view.tsx`: the picture
(`img.src` from `frame`), the agent's cursor drawn at `cursor` (a dot with the agent's name), the footer's line of
what it does (`ui.status.busy`), chips for the app and the computer, a switcher when `sessions.length > 1`, Pause /
Resume, Stop, Take over. `screen.tsx`: pointer, wheel, keys and text of the person into `input` messages with 0..1
coordinates, moves throttled to 40 ms, the phone's hidden field for the keyboard — the same handling as
`plugins/browser/ui/src/screen.tsx`, without tabs, zoom or probes. Leaving the expanded view gives control back.

- [ ] `npm run build` and `npm run typecheck`: clean. The `panel-layout` check's script passes locally.
- [ ] In a throwaway hub with the fake as its app (a script as in `live-check-throwaway-hub-browser`): the view
  opens when a tool runs, shows the fake's frame, Pause holds a tool, Take over sends a click. At 375 px wide the
  footer does not wrap. Stop the hub and delete its data dir. Commit "Computer use: the live view".

### Task D2: the tool's card in the chat

**Files:** Create `plugins/computer/ui/src/call.tsx`; register through `chat.toolResult` for `computer_*`.

- [ ] One line per call: an icon, the app's name, what was done ("clicked «Save»", "typed 14 characters", "looked").
  Strings from the plugin's locales, en and ru. Build clean. Commit "Computer use: calls in the chat".

## Stream E — docs and the live check

### Task E1: docs

**Files:** Create `docs/guide/en/computer.md`, `docs/guide/ru/computer.md` (what it is; turning it on; the two macOS
permissions; the app card; what is closed and read-only; actions with consequences; the whole screen; the live view
and taking over; what a card cannot see; limits: Macs only, not a locked Mac); link them from `plugins.md`,
`security.md` and `index.md` in both languages, following `docs/guide/README.md`.

- [ ] The site check (`npm run` script the `site` CI job uses) passes. Commit "Computer use: docs".

### Task E2: the live check on the Mac, then the PR

- [ ] `APPLE_SIGNING_IDENTITY="Developer ID Application: Vyacheslav Legostin (FWB7C2M9XG)" npm run package:desktop`
  from this worktree; run the built app against a throwaway data dir (`PIOMIO_DATA_DIR`), not the installed hub.
- [ ] Turn the plugin on; with a real brain ask: "in TextEdit write three lines and save the file to the Desktop as
  test.txt" (app card, background typing while another app is in front, the save panel through `computer_file`'s
  card); "add a note in Notes"; "what is 17×23 in Calculator"; "write a draft to nobody@example.com in Mail and
  stop before sending" (then ask it to send: the `computer_submit` card appears; say no). Ask for Terminal: refused.
  Ask it to read the front Safari page: allowed; to click there: refused.
- [ ] Take over from the phone in the live view; type in the app on the Mac while it works: the tools wait.
- [ ] Ask for a drag in Finder: it asks for the whole screen; confirm on the Mac; Esc ends it.
- [ ] Record what failed under "Findings"; fix or name it in the docs. Delete the throwaway data dir, the build
  output and `test.txt`.
- [ ] Push the branch; open the PR; wait for `typecheck`, `test`, `site`, `panel-layout`. Merging is the person's call.

## Findings

From the probe on the Mac, 2026-11-27 (a Developer ID build run through LaunchServices against a throwaway data
folder; its socket driven by hand). macOS 27.3.

- **Permissions follow who started the process.** The app's binary run from a shell gets the shell's host's grants
  (no Accessibility); opened with `open -n -a … --env …` it is its own and inherits the installed app's grants (same
  bundle id, same Developer ID).
- **Works behind another app** (Calculator, TextEdit): the tree (0.1–0.2 s), the window's text, the window's picture
  (covered or not), `AXPress` on buttons, text inserted through `AXSelectedText` with its line breaks, plain keys
  posted to the process, app-level menu items (File › New), the control under a point of the picture.
- **Does not work behind another app:** a mouse click only posted to the process (Calculator ignored it: a point is
  now pressed through the control there when it has one); two characters in one key event (one an event now); ⌘
  shortcuts as posted keys, and menu items that act on the front window — an inactive app switches Save, Close,
  Export, Print off, and pressing one does nothing while saying it did (now refused with the reason). Pressing a
  menu bar item opens the menu on the person's screen (now refused).
- **Keys and menus go to the app's main window**, which may be another document of the person's: `act` first makes
  the session's window main (`AXMain`, `AXRaise`), and refuses when it cannot.
- **macOS asks again about screen recording** ("bypass the system private window picker") after a capture by a new
  build; only the person answers it.
- **Closed apps were missing**: a terminal on no list (cmux) and other assistants' apps (Claude, ChatGPT). Terminals
  are now also known by their id, and assistants' apps are a reason of their own.
- **Pictures stayed with `screencapture -l`** (0.12–0.16 s a window): ScreenCaptureKit was not needed for 5 a second.
- **Not checked here** (they need the person at the Mac or a brain's turn): the whole-screen confirmation and red
  frame with an agent's name, the open/save panel answer, the agent's cursor overlay, a real brain driving the tools,
  takeover from the phone, a paired Mac.
- **2026-11-29, with the person at the Mac:** the person's input in an agent's app was not always seen, because
  `NSWorkspace.frontmostApplication` reaches a background app late; the focused application is asked of
  Accessibility now, and typing in TextEdit after an agent's act gives `person` activity. Stop and Pause were
  stepped around by calling `computer_app` again: fixed.
