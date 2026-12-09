# Computer use: sign-ins, asking the person, switches — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** An agent signs in to a Mac app from the vault, asks the person for their hands and waits, never types into a password field any other way, and the person can open the closed kinds of apps per Mac.

**Architecture:** Three streams on disjoint folders, as in phase 2: **N** the desktop app (`packages/desktop`), **P** the plugin (`plugins/computer`, `packages/testkit`, `docs/guide`), **K** core, shared, web and console. The contracts between them (below) are written into `packages/shared` first; each stream builds and tests against them (P against `fake-computer` version 3).

**Tech Stack:** Rust (Tauri 2, macOS Accessibility), TypeScript on Node 24 type stripping, vitest, React (web, console, plugin UI).

**Spec:** `docs/superpowers/specs/2026-11-30-computer-use-access-design.md` — read it first; this plan does not repeat its reasons.

## Global Constraints

- `CLAUDE.md` rules: `.ts` imports, erasable syntax, `import type`; plugins only `import type` from `@piomio/plugin-sdk`; every string for people through a catalog in en + ru (`packages/core/test/i18n.test.ts` checks parity); text for the model is English; UI strings address the person as «вы», docs as «ты».
- A vault value never appears in a tool result, snapshot, recording, audit row, `hub.log`, node log or the app's log.
- No rule, skill, "always" or auto mode answers for `computer_access` and `hub_secret_app`; no rule or "always" for `computer_send` (auto mode may).
- No DB migration unless unavoidable (`vault_items.scope` and `secret_requests.login` are JSON text): a migration breaks four schema-rewind tests.
- The plugin stays `defaultEnabled: false`. No iOS work. macOS only.
- Workers do not commit; they leave the tree for the review.

## Review Focus

1. A secret that leaks by a side door: after `computer_fill_secret` the value is absent from the tool result, the live view's journal, the audit rows and what `fake-computer` logged as told to the model (P: `fill-secret.test.ts`; K: audit assertion in the vault test).
2. An allow rule made before this change (`computer_*`, the one "always allow computer" makes) must not let `computer_access` or `computer_send` through (K: `policy` test with that exact rule).
3. A login with `scope.apps: []` asked with an app is denied; a console save that sends a scope without `apps` keeps the stored ones (K: vault tests).
4. An ask outlives the session's idle limit (10 min) without losing the app, and a cancelled task takes the bar down (P: `ask.test.ts` with the fake clock).
5. With whole-screen control: `type`, `"a"` and `"shift+a"` are refused while the focused element is secure or secure input is on; `tab`, `esc`, `cmd+v`… pass (N: unit test of the pure rule).

## Contract 8 — the app's socket, version 3 (`packages/shared/src/computer.ts`, written before the streams start)

```ts
export type ComputerOpen = "browsers" | "editors" | "settings" | "terminals" | "assistants";
export const COMPUTER_OPEN: readonly ComputerOpen[];
export const COMPUTER_ACCESS_VERSION = 3;
export interface ComputerLimits { open: ComputerOpen[] }
export type ComputerSecretField = "password" | "username" | "totp";
export type ComputerAskState = "waiting" | "done" | "cannot" | "off";
export interface ComputerAskPoll { seq: number; state: ComputerAskState; steps: number }
export interface ComputerAskResult { id: string; state: "done" | "cannot"; app?: { id: string; name: string }; askedAt: number; endedAt: number; steps: ComputerStep[] }
// ComputerApp and ComputerScreenAt.app gain `kind?: ComputerOpen`: the switch the app belongs to, open or not.
```

| Method | Params → result | Notes |
| --- | --- | --- |
| `limits.get` | `{}` → `ComputerLimits` | |
| `limits.set` | `{open: ComputerOpen[]}` → `ComputerLimits` | an unknown kind: `refused: …`; kept in a file in the app's data folder |
| `secret.type` | `{app, ref?, text, field, screen?: true}` → `{}` | `password`: the target (ref, else the app's focused element) must be secure; `username`/`totp`: a text field that is not secure; else `refused: …`. `screen: true`: whole-screen control must be on and `app` in front; typed as keys. Refused in an app of the five kinds and in a closed app. Params never logged. |
| `ask.begin` | `{what, who?, app?}` → `{id}` | `refused: busy` while a demonstration or another ask is up. `app` may be a closed app or absent. |
| `ask.poll` | `{since}` → `ComputerAskPoll` | answers on a change or after 1 s |
| `ask.end` | `{how: "done" \| "cannot" \| "cancel"}` → `{}` | `done`/`cannot`: as if pressed on the bar; `cancel`: off, steps dropped. No ask: `{}`. |
| `ask.take` | `{}` → `ComputerAskResult` | once; then `off`. Not `done`/`cannot`: `refused: …` |

- An open kind: its apps lose `closed` / `readOnly` in `apps.list` and in every `guard::check`; `kind` stays.
- Recording while an ask is up (own gate, not the takeover's ten minutes): only the named app; nothing when no app is named or the app is closed; in an app of the five kinds only `app`, `window`, `click`, `menu`, `file` steps (never `type` or `key`). A takeover in an app of the five kinds follows the same rule.
- `screen.act`: `refused: a password field is the person's to fill` per Review Focus 5.
- `status.version` is 3.

## Contract 9 — the plugin's tools

| Tool | Effect | Input | Behaviour |
| --- | --- | --- | --- |
| `computer_fill_secret` | `local-write` | `{vaultRef, ref?, field?}` | spec B "Typing". Version < 3: "update Piomio on that Mac". |
| `computer_ask_person` | `local-write`, plain | `{what?, machine?, app?, answered?: "done" \| "cannot"}` | spec C. `what` required unless `answered`. Returns at once. |
| `computer_access` | `external`, `approvalSummary: "%approval.access%"` | `{machine, open: ComputerOpen, on: boolean}` | spec D. Calls `limits.set`; answers what is open now. |
| `computer_send` | `external`, `approvalSummary: "%approval.send%"` | `{text, description}` | spec D. Only in a session whose app has a `kind`. Compares `text` (trimmed) with the focused field's value — a terminal's text area: its whole last non-empty line, the prompt included — then presses Return; a mismatch names the real line and presses nothing. |

`computer_key` / `computer_submit` with Return in an app that has a `kind` refuse and name `computer_send`. `computer_teach` and `computer_fill_secret` refuse an app that has a `kind`. New core permissions in `plugin.json`: `notify`, `tasks.waitForPerson`, `tasks.get`; `permissions.vault: ["login:*"]`; `ui` gains `settings.section`.

## Contract 10 — core

- `VaultScope.apps: string[]`; `AccessRequest.app?: string`; locale key `vault.scope.app`; `ctx.vault.get(ref, {domain?, app?, reason?})`.
- `SecretRequest.login?: {domain?: string; app?: {id: string; name: string}; username?: string}`.
- `hub_secret_request` input `login: {domain} | {app, machine}` (+ `username?`); `hub_secret_app {vault, app, machine}` (effect `external`, every agent).
- `policy/engine.ts`: `export const NO_RULE_TOOLS: ReadonlySet<string>` = `computer_access`, `hub_secret_app`, `computer_send`. `OWN_CARD_TOOLS` += `computer_access`, `hub_secret_app`. `NO_STANDING_YES` += all three. `BACKGROUND_ALWAYS_ALLOWED` += `computer_ask_person`.
- `CORE_METHODS` += `tasks.waitForPerson`: `{taskId, question}` → `{}`.

---

### Task 0 (before the streams): contracts in `packages/shared` and `packages/plugin-sdk`

**Files:** Modify `packages/shared/src/computer.ts`, `packages/shared/src/types.ts` (`VaultScope.apps`, `SecretRequest.login`), `packages/shared/src/manifest.ts` (`CORE_METHODS`), `packages/plugin-sdk/src/types.ts` (`vault.get` opts).

- [ ] Write Contract 8's types and methods, Contract 10's two type changes, the core method name and the `app` option. `npm run typecheck` then fails only where core builds a `VaultScope` without `apps`: that is stream K's first step.

### Task N: the desktop app (`packages/desktop/src-tauri/src/computer/`, `src/pio/control.rs` read only, `packages/desktop/ui`, `packaging/desktop/locales`)

**Interfaces:** Produces Contract 8. Consumes nothing new.

- [ ] **N1 `guard.rs`:** `pub struct Open` (a set of the five kinds, `from_strs` / `to_strs`), `pub fn kind(bundle_id) -> Option<Kind>`, `closed(id, own, &Open)`, `read_only(id, &Open)`, `check(id, name, own, change, &Open)`. Tests: each kind closed/look-only when off and free when on; `Own`, `System`, `Secrets` and an empty id closed with everything on; an unlisted `…term…` id follows `terminals`.
- [ ] **N2 limits:** state loaded at start from `<data>/computer-limits.json` (missing or broken file: nothing open), `limits.get` / `limits.set` in `rpc`/`live.rs`, every `guard` caller passes it, `apps.list` and `screen.at` carry `kind`. Test: set, restart the state from the file, get.
- [ ] **N3 password rule for the whole screen:** a pure `fn typing_refused(action: &str, keys: Option<&str>, focused_secure: bool, secure_input: bool) -> bool` used by `screen_act` (focused element: system-wide `AXFocusedUIElement`). Tests per Review Focus 5.
- [ ] **N4 `secret.type`:** in `act.rs` beside `type_text`: field checks per Contract 8; tries `AXValue`, then `AXSelectedText`, then keys posted to the pid; `screen: true` path through `control::act`. `rpc.rs` logs the method name only. Tests on the fake tree (`tree.rs` fakes): password into a plain field refused, username into a secure field refused, five-kind app refused.
- [ ] **N5 ask:** `record.rs` gets `Ask` beside `Lesson` (states waiting → done | cannot → taken; cancel), the bar's second mode in `teach.rs` + `ui/src/teach.ts` + `ui/teach.html` ("{who} asks: {what}", Done, Can't, the recording line; no Start, no Highlight, no microphone), `ask.*` in `live.rs`, the worker in `watch.rs` records under the ask's gate with the step filter of Contract 8 (and the same filter for a takeover in a five-kind app). Strings: `packaging/desktop/locales/{en,ru}.json` `computer.ask.*`. Tests: the state machine, busy with a lesson, the step filter, nothing recorded for a closed or absent app.
- [ ] **N6:** `mod.rs` `VERSION = 3`; `cargo test` in `packages/desktop/src-tauri` green; `cargo build` clean of new warnings.

### Task P: the plugin (`plugins/computer`, `packages/testkit/src/fake-computer.ts`, `docs/guide/{en,ru}/computer.md`)

**Interfaces:** Consumes Contracts 8 and 10 (`ctx.vault.get` with `app`, core `notify`, `tasks.waitForPerson`, `tasks.get`, `conversations.tell`). Produces Contract 9.

- [ ] **P1 `fake-computer`:** option `version: 3`: `limits.*`, `secret.type` (keeps what was typed where, for assertions only), `ask.*` with test hooks `pressDone()`, `pressCannot()`, `personDid(steps)`; apps with `kind`.
- [ ] **P2 `computer_fill_secret`** (`server/secrets.ts`, registered in `tools.ts`): tests `test/fill-secret.test.ts` — types the password and says so without the value; vault refusal → "The vault refused: …" naming `hub_secret_request {login: {app, machine}}` / `hub_secret_app`; five-kind app refused; version 2 → update; totp string cut from later `computer_snapshot`/`computer_text` results for two minutes (fake clock); Review Focus 1. `computer_type`'s password refusal names the three ways on.
- [ ] **P3 `computer_ask_person`** (`server/asking.ts`, modelled on `teaching.ts`): begin → poll loop → on `done`/`cannot` `ask.take` → `conversations.tell`; from a task: `tasks.waitForPerson` + `notify {level: "ask"}`; `answered` path; asks kept in `ctx.storage` and resumed on start; lost after `LOST_MS`; engine: acting tools of the asking session in that app refused while it is up, session and app hold do not expire, `begin()` by another agent says who waits; a slow tick (`tasks.get`, 15 s) and session close take the bar down. Tests `test/ask.test.ts` incl. Review Focus 4.
- [ ] **P4 `computer_access` and `computer_send`**, the Return refusals, `computer_apps` showing `kind` and what is open, the closed-kind refusal naming `computer_access`. Tests `test/access.test.ts`: on → `limits.set` with the union, off → without it; `computer_send` match, mismatch (nothing pressed), terminal last line, refused in an app with no `kind`.
- [ ] **P5 settings section and live view:** `ui/src/settings.tsx` registered for `settings.section` (see `plugins/telegram/ui/src/index.tsx`): computers × five switches with one line each, offline / "update Piomio" states; plugin HTTP `GET /limits`, `POST /limits {machine, open}` in `server/index.ts`. `ui/src/view.tsx`: a pending ask with Done / Can't (HTTP `POST /ask {machine, how}`). Strings in `.piomio-plugin/locales/{en,ru}.json` (also `approval.access`, `approval.send` with what each kind opens).
- [ ] **P6:** `skills/teach-on-computer/SKILL.md` per spec "Skills"; `plugin.json` permissions, description/offer; docs `docs/guide/{en,ru}/computer.md` per spec "Docs and strings". `npx vitest run plugins/computer` green; `npm run build` builds the plugin UI.

### Task K: core, web, console (`packages/core`, `packages/web`, `packages/console`, `packages/plugin-sdk/src/runner.ts`)

**Interfaces:** Produces Contract 10. Consumes `Computers` (`apps.list`) for the hub tools.

- [ ] **K1 vault:** `DEFAULT_SCOPE.apps`, `access()` rule, `upsert` keeps stored `apps` when the input scope has none, plugin host + SDK runner pass `app`, locale key. Tests in the vault test file: allowed app, other app denied, empty list denied, non-login denied, case-insensitive, Review Focus 3, audit rows carry no value.
- [ ] **K2 secret requests:** `hub_secret_request` `login.app` (resolve through `Computers`, refusals per spec), `storeLogin` for an app, `hub_secret_app` with its card summary (`secrets.allowApp` en + ru), web `SecretCards.tsx` + `i18n/{en,ru}.ts`, console `Vault.tsx` apps row. Tests: request → save → `scope.apps`/`plugins`; `hub_secret_app` adds to a site's login; refused for a closed app, a five-kind app, an unknown app, a non-login item.
- [ ] **K3 policy:** `NO_RULE_TOOLS` in `decide` (before any `allowedByRule`), the three sets, `hub_permission_always` refuses these names and leaves them out of a family rule, `BACKGROUND_ALWAYS_ALLOWED`. Tests: Review Focus 2; auto mode not asked for `computer_access`, asked for `computer_send`; the card has no "always" effect.
- [ ] **K4 `tasks.waitForPerson`:** core-call: sets the task's `question` as `task_ask` does, no message to the starter. Runner tests: a task that calls it and ends its turn is `waiting_input` with no report; `conversations.tell` wakes it, the question is cleared, one report at the end; a `/goal` task is not queued for a round meanwhile; a cancelled task stays cancelled.
- [ ] **K5:** `npm run typecheck` and `npx vitest run packages/core packages/web packages/console` green.

### Task R: together

- [ ] `npm run typecheck`, `npm test`, `npm run build`, `cargo test` — all green; a review of the whole branch against the spec and Review Focus; then the live check list of the spec with the person at the Mac.
