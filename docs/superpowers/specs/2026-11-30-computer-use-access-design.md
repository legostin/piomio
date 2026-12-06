# Computer use: sign-ins, asking the person, and the switches for what is closed

The person, 2026-11-30: "умеет ли наш computer use использовать наш vault, и прерывать свою работу если нужно чтобы нам
что то сделали" — it could do neither. Then "Все три" to: typing from the vault into an app, a step that waits for
the person, and closing a gap (whole-screen typing has no password-field check). Then: "еще я бы переключалки в
настройках добавил и через агента разрешить браузеры использовать и другие ограничения какие у нас есть". Both
designs approved the same day ("Да, утверждаю").

Follows `2026-11-27-computer-use-design.md` (phases 1 and 2 are in main, v0.2.82). Phase 3 (transfer of a skill to
another Mac) is not part of this.

## Why

A task in a native app stops at the first sign-in: a password field is the person's to fill, the plugin has no way
to the vault, and an agent that needs the person can only write in the chat and end its turn. On a schedule nobody
reads that. And the lists of closed apps are fixed in the desktop app: the person cannot let an agent into their own
browser even when that is exactly what they want.

## What the code does today

- `plugins/computer` has no `permissions.vault`. `computer_type` refuses a field whose snapshot says `secure`
  (`server/tools.ts`), and the app refuses again (`computer/act.rs` `type_text`: target or the app's
  `AXFocusedUIElement` is `AXSecureTextField`).
- **The gap:** with whole-screen control `computer_type` and `computer_key` go through `screen.act`
  (`computer/live.rs` `screen_act` → `pio/control.rs` `act`), which checks the app under the pointer or in front
  against `guard`, and nothing about the field that has the keyboard. Text goes into a password field.
- The vault (`packages/core/src/vault/service.ts`): a `login` item has `scope.domains` and by default
  `scope.plugins: ["browser"]`; `access()` checks plugin, agent, tool and, for a login asked with a `domain`, the
  domain. `browser_fill_secret` (`plugins/browser/server/tools.ts`) asks with the page's host and types the value
  without returning it. `hub_secret_request {login: {domain}}` makes such an item on a card
  (`packages/core/src/secrets.ts` `storeLogin`).
- A demonstration (`computer_teach`) already puts a bar on the Mac with Start / Done, records one app, and tells the
  agent through `conversations.tell` (which wakes a task). It refuses a background task and notifies nobody.
- When the person steps into the app an agent works in, their steps are kept and told to the agent
  (`record.take`, `teaching.ts` `hint`).
- Core `notify` (level `ask` → Inbox "Waiting for you" + push) is a `CORE_METHODS` entry the plugin does not ask for.
- `computer/guard.rs`: `closed()` (terminals, Piomio itself, password managers, system prompts, other assistants) and
  `read_only()` (browsers, code editors, System Settings) are constants. Every socket call that names an app passes
  through `guard::check`.
- Cards: a tool with effect `external` asks unless a rule allows it. `OWN_CARD_TOOLS` (`tools/hub-tools.ts`) are
  never decided by auto mode; `NO_STANDING_YES` (`approvals.ts`) cards have no "always".

## Goals

1. An agent signs in to a native app with a login the person keeps in the vault, never seeing the value.
2. An agent that needs the person's hands on the Mac says so where they will notice (the Mac, the phone), waits, and
   goes on by itself when they are done. From a scheduled task too.
3. No path types into a password field except the vault's.
4. The person can open, per Mac, the kinds of apps that are closed or look-only today: in settings or by asking an
   agent.

## Non-goals

- iOS: no new screen. The phone gets the push and the chat; the person answers in words. (The iOS secret card does not
  read `login` today either, for sites; unchanged.)
- System password and permission prompts, Keychain, password managers and Piomio itself stay closed: no switch.
- Vault typing in a browser, editor, terminal, assistant app or System Settings, opened or not.
- Windows, Linux. Phase 3.

## Anti-goals

- A value from the vault in a tool result, a snapshot, a recording, the audit log, `hub.log`, the node's log or the
  desktop app's log.
- A switch an agent, a skill rule, an "always" rule or auto mode can flip without the person's own press.
- The agent pressing on in an app while the person is doing there what it asked for.
- A task that waits for the person shown as finished, reported twice, or prodded to act meanwhile.

## Approaches

**Vault.** (a) Bind items to apps by bundle id and let the vault check it, as it checks a site's domain — picked:
one place decides, the same audit, the same card. (b) Let the plugin read any `login:*` and decide itself which app
it fits: the check would live in the caller. (c) Bridge to the macOS Keychain / Passwords: those stay closed to
agents by design.

**Asking the person.** (a) A second mode of the bar that demonstrations use, plus `notify` — picked: the bar, the
recording of what the person did and the wake-up of a task all exist. (b) Only a chat card with Done: nothing shows
on the Mac, where the person has to act. (c) Reuse `computer_teach {scope: "step"}`: it means "show me how", needs
Start, refuses background tasks.

**Switches.** (a) Kept by the desktop app of each Mac and applied in `guard.rs` — picked: the app that acts keeps
deciding, and a Mac's setting stays with that Mac whichever hub leads. (b) A plugin setting on the hub passed with
each call: one switch for every Mac, and the guard becomes the caller's word.

## Design

Shared contract first: `packages/shared/src/computer.ts` gets `COMPUTER_ACCESS_VERSION = 3`, the socket methods
below in `COMPUTER_METHODS`, and `ComputerOpen = "browsers" | "editors" | "settings" | "terminals" | "assistants"`.
`computer/mod.rs` `VERSION` becomes 3. A tool that needs version 3 on an older app answers "update Piomio on that
Mac" (as `computer_teach` does for version 2).

Two core contracts change on purpose:

- **Tools no rule answers for.** Today an allow rule matched by glob lets any `external` tool through
  (`policy/engine.ts` `decide` → `allowedByRule`; "always allow computer" already makes the rule `computer_*`,
  `hub-tools.ts`), and `OWN_CARD_TOOLS` only stops auto mode and skill pre-approvals. `policy/engine.ts` gets
  `NO_RULE_TOOLS`: for a tool in it `decide` never returns an allow from a rule, whatever made the rule (a card's
  "always", a skill, the console, `hub_permission_always`, which also refuses to make one). In it:
  `computer_access`, `hub_secret_app`, `computer_send`.
- **A task that waits for the person.** New core method `tasks.waitForPerson {taskId, question}` (in
  `CORE_METHODS`; the plugin asks for it and for `tasks.get`): the task gets the status and the `question` that
  `task_ask` gives it (`waiting_input`), without a message to whoever started it; its turn's end is then not a
  finish, not a report, and a `/goal` task is not queued for another round. `conversations.tell` with that `taskId`
  wakes it and clears the question, as an answer to `task_ask` does.

### A. No typing into a password field with the whole screen

`screen_act` refuses with `refused: a password field is the person's to fill` when the action is `type`, or `key`
with one printable character (alone or with shift), and either the system-wide `AXFocusedUIElement` is secure
(`tree::secure`) or `person::secure_input()` is on. Tab, Esc, arrows, shortcuts and clicks are unchanged. The plugin
turns the refusal into the same words `computer_type` uses, which now name the ways on: `computer_fill_secret`,
`hub_secret_request {login: {app}}`, `computer_ask_person`.

### B. Logins for apps

**Vault.** `VaultScope.apps: string[]` (bundle ids; default `[]`; compared without case). `AccessRequest.app`. In
`access()`, when `req.app` is given: the item must be a `login` and `scope.apps` must hold that id, else deny
`vault.scope.app` (new locale key, en + ru). Unlike domains, an empty list allows nothing. `ctx.vault.get(ref,
{app})` passes it (`plugin-sdk` types, runner, `plugins/host.ts`). `plugins/computer` asks for
`permissions.vault: ["login:*"]`.

**Making one.** `hub_secret_request` takes `login: {app, machine, username?}` beside `{domain, username?}` (exactly
one of `domain` / `app`). The hub asks that Mac for its apps (`Computers`, `apps.list`) and takes the app's id and
name from the answer; it refuses an app that Mac does not have, a closed app and one of the five switch kinds.
`SecretRequest.login` becomes `{domain?: string; app?: {id: string; name: string}; username?: string}`. The card
(web `SecretCards.tsx`) says the app's name where it says the site today. `storeLogin` stores `scope.apps: [id]`
and `scope.plugins` with `"computer"` (a site's login keeps `"browser"`; an item with both has both). Default id:
`login-<bundle id>`.

**A site's login in the service's app.** New hub tool `hub_secret_app {vault, app, machine}`: effect `external`,
its card says "Allow typing «{item name}» into {app name}?"; in `OWN_CARD`, `NO_STANDING_YES` and
`NO_RULE_TOOLS`; every agent has it, as `hub_secret_request`. On yes: `updateScope` adds the app and `"computer"`.
The same refusals as above. It never shows or returns the value.

**Seeing and taking back.** The security console's vault page (`packages/console/src/pages/Vault.tsx`) shows an
item's apps beside its domains and lets the person remove one. Its save goes through `upsert`, which today would
reset `apps` to `[]` when the scope it sends has none: `upsert` keeps the stored `apps` unless the input names them.

**Typing.** `computer_fill_secret {vaultRef, ref?, field?}` (`field`: `password` default, `username`, `totp`;
effect `local-write`, like `browser_fill_secret`). It works in the session's app; refuses a session in an app of the
five switch kinds; reads `ctx.vault.get(vaultRef, {app: s.app, reason})`; a TOTP code is computed in the plugin
(the browser's `totpCode`: move it to `packages/shared` rather than copy it — builder's call). Then the new socket
method `secret.type {app, ref?, text, field}`:

- `password`: the target (the ref, else the app's focused element) must be secure. `username`, `totp`: it must be a
  text field that is not secure. Anything else is refused: a password never goes where it can be read back.
- With whole-screen control it also requires the app in front to be the session's app, then types as keys.
- The app writes none of the params of this method to its log; the node and `computer.call` in core log the method
  name without params (check what they log today and cut `text` if they do). The live view's journal and the
  cursor show "typed a secret", never characters.
- The result: `Typed the password from vault://… into [e12] password field "Password" (the value is not shown).`
- A one-time code sits in a plain field, where the next snapshot would read it: for two minutes after typing one the
  plugin replaces that string in what its tools return for the session (tree and text; a picture may show it).

How a secure field takes text behind another app (`AXValue`, `AXSelectedText`, keys posted to the pid) is not known:
phase 1 probed plain fields only. The builder tries them in that order and the live check with the person decides;
if none works in the background, `computer_fill_secret` says so and names `computer_screen`.

**Skills.** `teach-on-computer/SKILL.md`: a recorded `Typed a secret into … (not recorded)` step becomes, at run
time, `computer_fill_secret` with that app's item; no item → in a chat `hub_secret_request {login: {app, machine}}`
(hub tools that write are interactive only, so a scheduled run cannot call it) and in a scheduled run
`computer_ask_person`; the person would rather type it → `computer_ask_person`.

### C. Asking the person

`computer_ask_person {what, machine?, app?}` — `what` is one line in the person's language ("введи код из SMS в
окне входа"). Inside a session `machine` and `app` default to the session's; without one `machine` is required and
`app` may be left out (a system prompt the agent cannot see). Effect `local-write`; added to
`BACKGROUND_ALWAYS_ALLOWED`; no refusal for background calls. It returns at once: the answer comes as a message.

- **On the Mac:** socket `ask.begin {what, who, app?}` puts up the bar (the demonstration bar's window in a second
  mode): "{who} asks: {what}", **Done**, **Can't**, and one line saying that what the person does in {app} is told
  to {who}, passwords never. `ask.poll {since}` → `waiting | done | cannot | off`; `ask.end` takes it down;
  `ask.take` gives the steps. While it is up the person's steps in the named app are recorded with the takeover's
  recorder under a gate of the ask's own (a takeover records only while the agent acted there in the last ten
  minutes, `watch.rs`; an ask may wait for hours and may have no session). Nothing is recorded when no app is named
  or the app is closed to agents; in an app of the five switch kinds clicks and menu items are recorded and typed
  text never (a password typed into a terminal is plain typing). The same holds for a takeover in such an app. One
  ask or demonstration per Mac at a time: a second is refused.
- **Elsewhere:** a call from a task also raises core `notify {level: "ask", title: what, body: "<Mac>: <app>",
  agentId, taskId}` (new core permission `notify`). In a dialog the tool result tells the agent to say it in one
  sentence: that message is the push. The plugin's live view (`ui/src/view.tsx`) shows the request with the same
  two buttons.
- **While waiting:** the asking session's acting tools in that app are refused at once ("You asked the person …;
  wait for their answer"), as during a demonstration. No timeout: the bar stays until answered. A call from a task
  puts the task into waiting (`tasks.waitForPerson`). The session and its hold on the app (one agent per app) do not
  expire while its ask is up: another agent that wants the app is told who waits there for the person. When the
  task is cancelled or deleted (`tasks.get` on a slow tick), or the session is closed, the bar comes down.
- **Done:** `conversations.tell` to the task or dialog: "[Computer] The person did what you asked on {Mac}: {steps}.
  Take a new computer_snapshot and continue." **Can't:** "The person cannot do it now. Do not retry; tell them what
  is left undone." The person answers in the chat instead (the phone): the agent calls
  `computer_ask_person {answered: "done" | "cannot"}`, which takes the bar down and returns the steps. The hub takes
  the agent's word for it: a plugin cannot read the chat. What keeps the agent out of the person's way is unchanged:
  its tools wait while the person is active in that app, and a password field refuses it.
- **Lost:** asks are kept in the plugin's storage so a hub restart resumes polling. If the Mac's app restarts or
  stays unreachable past the demonstration's `LOST_MS`, the agent is told the request was lost and may ask again.

### D. Switches

Five kinds, each off by default, per Mac:

| Kind | Today | Apps (from `guard.rs`) |
| --- | --- | --- |
| `browsers` | look only | the browsers in `READ_ONLY` |
| `editors` | look only | VS Code, Cursor, Zed, Xcode, JetBrains |
| `settings` | look only | System Settings |
| `terminals` | closed | `TERMINALS` and ids that name a terminal |
| `assistants` | closed | `AGENTS` |

No switch for `Closed::Own`, `Closed::System`, `Closed::Secrets`, or an app with no bundle id.

- **The Mac's app** keeps the open kinds in a file in its data folder and applies them in `guard::closed` /
  `guard::read_only` (both take the open set). Socket: `limits.get` → `{open: ComputerOpen[]}`; `limits.set
  {open}`. An app's entry in `apps.list` gains `kind?: ComputerOpen` (which switch it belongs to, open or not).
- **By an agent:** `computer_access {machine, open: <kind>, on}` — effect `external`; its card names the Mac, the
  kind and, from the plugin's locales, what that opens (browsers: "your own browser with your sign-ins; the checks
  on where data goes that guard the agents' browser do not apply there"; terminals and assistants: "commands on this
  Mac outside the sandbox"). `computer_access` joins `OWN_CARD_TOOLS` and `NO_STANDING_YES`, and
  `hub_permission_always` refuses a rule for it. Turning a kind off asks on the same card (one tool, one rule).
- **In settings:** the plugin adds a `settings.section` (as `plugins/telegram` does): each computer with its five
  switches, each with one line of what it opens. It talks to the plugin's own HTTP endpoint, which calls
  `limits.set`. A Mac that is offline or older than version 3 shows as such, switches disabled.
- **What stays when a kind is open:** every app still needs its `computer_app` card. `computer_teach` and
  `computer_fill_secret` keep refusing these apps (a browser has `browser_teach`; a terminal may show a password as
  plain typing).
- **Return in an app of the five kinds** is its own tool, `computer_send {text, description}` (effect `external`):
  a command line, an address bar and a chat box all send. `computer_key` and `computer_submit` refuse Return there
  and name it. `text` is what Return will send, and the plugin compares it with the field that has the keyboard
  before pressing (a terminal's text area: its whole last line, the prompt included — a prompt cannot be told from
  a command, so the end of a line alone would hide what stands before it), as `computer_submit` compares a label:
  the card, and auto mode's reviewer when it is on, judge the real line and not the agent's description. The card
  has no "always" (`NO_STANDING_YES`) and no rule answers for it (`NO_RULE_TOOLS`): an "always" here would be a
  rule for the whole app, every later command included. Auto mode may decide it, as it decides a brain's shell
  commands.
  The comparison and the key are one step on the Mac (`send {app, text}` → `{sent, held?}`), which reads the field
  whole: nothing changes between the two, and a long scrollback does not hide the line. `act` and `screen.act`
  refuse Return in these apps, and the keys a shell reads as Return (Ctrl+M, Ctrl+J, Ctrl+O), however the modifier
  is spelled and with the whole screen too (by the app that has the keyboard). Typed text with a line break or a
  control character is refused there.
- **A terminal and another assistant's app are held tighter** (review, 2026-12-02), since a sent line there is a
  command outside the sandbox. On the Mac: no paste (⌘V), no drag, no Esc, no Option chord, and of the Ctrl chords
  only the line-editing ones. In the plugin: every button, link and menu item goes through `computer_submit`
  (a button's name says nothing of what it runs), and there is no context menu. Known and left: a multi-line
  command recalled from the shell's history shows only its last line on the card. A code editor is not held to
  this: its card says that it runs commands.
- **The person's own hand** from the live view is not bound by these rules (`person: true` on `act` and
  `screen.act`).
- **Piomio's own pages** in an opened browser (the app in a tab, the security console) stay look only, by the
  window's title: the buttons there are the person's answers to the very cards these rules rest on.
- **Only the hub's own computer plugin** calls `limits.set`, `secret.type`, `ask.*` and `send`, or says `person`:
  `computer.call` refuses them to any other plugin, whatever its install card granted (`COMPUTER_OWN_METHODS`).
- **A waiting task and its request go together** (review, 2026-12-02): a task woken by something else while its
  request is up asks again and waits again (no second bar); `{answered}` from a task ends its wait
  (`tasks.waitForPerson {taskId, over: true}`); a task that cannot be put to wait gets no bar; two requests for one
  Mac in one moment do not both go up. The switches change one at a time (`POST /limits {machine, kind, on}`), so a
  card answered while the person flips another switch puts nothing back.
- `computer_apps` shows what is open; the refusal for a closed kind names `computer_access`.

## Docs and strings

`docs/guide/{en,ru}/computer.md`: sign-ins from the vault, "the agent asks you", the switches (with what each opens
and the three that have none), and the corrected password line. Every new string for people through the catalogs
(core `locales/{en,ru}.ts`, the plugin's `locales/{en,ru}.json`, `packaging/desktop/locales/{en,ru}.json`, web
`i18n/{en,ru}.ts` for the secret card). Tool descriptions and notes to the model are English.

## Left to the builder

File names and the order of work; the file the desktop app keeps the open kinds in; how the bar's second mode is
built on `teach.rs`; where `totpCode` lives; the HTTP shape between the settings section and the plugin; test
layout. The plugin stays off by default.

## Checks only a person at the Mac can do

Typing into a secure field in the background; the ask bar from a scheduled task with the push on the phone; a
browser opened by its switch (card, a click, Return through `computer_submit`); the refusal for whole-screen typing
into a password field.
