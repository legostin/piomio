# Read any site per task — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** The person grants one task "read any site": its sessions open any public site with no card and no reviewer, while the person's network, secrets, actions and data-carrying addresses still ask.

**Architecture:** A `tasks.read_web` flag (inherited by child tasks) is read in three places: the egress proxy (`EgressProxy.readWeb` hook skips cards and the tainted re-ask for public hosts), the fetch-tool address check (`ToolGateway.egressGiven` treats every host as named, so only data in an address is flagged), and the `[You now]` block. It is set by a new card button (`ResolveOptions.readWeb`), by `task_read_web` in chat (the person's own words, checked like `asked`), and by a task API route; it is cleared by `task_read_web_stop`, the same route, or the task line.

**Tech Stack:** Node 24 TypeScript (type stripping), node:sqlite, vitest, React web UI.

**Spec:** `docs/superpowers/specs/2026-12-13-read-any-site-design.md`

## Global Constraints

- `.ts` imports, erasable syntax only, `import type` for types.
- Every user-facing string in `packages/core/src/locales/{en,ru}.ts` and `packages/web/src/i18n/{en,ru}.ts`; `packages/core/test/i18n.test.ts` keeps parity. Tool descriptions and agent-facing text are English.
- The grant never opens private addresses, vault_exec, actions (effect `external` tools other than `task_read_web`), or a fetch whose address carries data.
- An agent cannot grant it without the person: card tap, API call by the person, or a quote found in the person's own recent messages.
- A new migration breaks the schema-rewind strings in `group`, `team`, `task-routing`, `notifications` tests: prepend the drop of `tasks.read_web`, raise the counts by one.
- Docs: `docs/guide/{en,ru}/security.md` in the same change.

## Review Focus

- A child task of a granted task opens hosts freely; a task whose parent's grant was turned off asks again (test in Task 1).
- A private host (resolves to 192.168.x) from a granted task still gets the private card, never goes through (Task 2).
- A granted session's WebFetch to `https://evil.example/?d=<long data>` still goes to the reviewer (Task 3).
- `task_read_web` with a quote that is not in the person's messages, or with no web words, makes a card, never a silent grant (Task 5).
- The read-web button on a card of a session with no task is not offered (`ask.readWeb` unset) and the API refuses `readWeb` there (Task 4).

---

### Task 1: The grant on the task

**Files:**
- Modify: `packages/core/src/db.ts` (append migration), `packages/shared/src/types.ts` (Task), `packages/core/src/store.ts`
- Create: `packages/core/src/read-web.ts`
- Test: `packages/core/test/read-web.test.ts`; fix rewind strings in `packages/core/test/{group,team,task-routing,notifications}.test.ts`

**Interfaces:**
- Produces: `Task.readWeb?: boolean`; `Store.updateTask(id, { readWeb })`; `Store.taskReadsWeb(taskId: string): boolean` (the task or any ancestor up to 6 levels holds it, and that holder is not done/failed/cancelled);
  `setReadWeb(d: { store: Store; audit: AuditLog; bus: EventBus }, taskId: string, on: boolean, via: ApprovalVia | "api" | "tool"): Task | undefined` in `read-web.ts` — updates, audits `task.read_web` with `{ on, via }`, emits `task.updated`.

- [ ] Step 1: tests — `setReadWeb(..., true)` then `store.getTask(id).readWeb === true` and audit row `task.read_web`; child task (parentTaskId) → `taskReadsWeb(child) === true`; after `setReadWeb(parent, false)` → false; parent status `done` → child false; unknown id → false.
- [ ] Step 2: run `npx vitest run packages/core/test/read-web.test.ts` — FAIL.
- [ ] Step 3: migration `alter table tasks add column read_web integer not null default 0;` with a comment; row mapping `...(r.read_web ? { readWeb: true } : {})`; `readWeb` in `updateTask`'s Pick and setter; `taskReadsWeb`; `read-web.ts`.
- [ ] Step 4: update the four rewind tests; run them and the new test — PASS.
- [ ] Step 5: commit `feat: tasks carry a read-any-site grant`.

### Task 2: The proxy opens public hosts for a granted task

**Files:** Modify `packages/core/src/egress.ts`, `packages/core/src/network-approvals.ts`. Test: `packages/core/test/network-approvals.test.ts`.

**Interfaces:**
- Consumes: `Store.taskReadsWeb`.
- Produces: `EgressProxy.readWeb: (context: NetworkContext) => boolean = () => false`.

- [ ] Step 1: tests in the "network cards and proxy" describe, with a task-bound context and `proxy.readWeb = () => true`: `ask("any.example")` resolves with no pending card and audit `egress.decision` outcome `read_web`; with `proxy.tainted = () => true` a listed host also passes without a card; with `resolveTarget` rejecting a `PrivateHostError` (offerable) a private card is still pending; with `readWeb` false a card appears as before.
- [ ] Step 2: run — FAIL.
- [ ] Step 3: in `authorize`, `const open = !!g.context && this.readWeb(g.context)`; take the resolve-and-return branch when `open` too (a private result still falls through to its card); audit once per `token|address` (reuse `g.once`). In `wireNetworkApprovals`: `d.egress.readWeb = (c) => !!c.taskId && store.taskReadsWeb(c.taskId)`.
- [ ] Step 4: run `network-approvals`, `private-network`, `egress` tests — PASS.
- [ ] Step 5: commit `feat: a task allowed to read any site connects without cards`.

### Task 3: Fetch tools treat every host as named

**Files:** Modify `packages/core/src/tools/gateway.ts` (`egressGiven`). Test: `packages/core/test/egress-guard.test.ts` or `native-network-permission.test.ts` (wherever `egressGiven` is exercised with a store).

- [ ] Step 1: tests — granted task session: `guard.check(s, ["https://unnamed.example/page"], () => gateway.egressGiven(s))` → undefined; `https://unnamed.example/?q=<200 chars>` → a risk; ungranted → risk for the plain one.
- [ ] Step 2: run — FAIL.
- [ ] Step 3: `knownHost: (h) => reads || this.d.rules.isKnownTarget(h)` where `reads = !!s.taskId && this.d.store.taskReadsWeb(s.taskId)`.
- [ ] Step 4: run — PASS. Step 5: commit `feat: a task allowed to read any site fetches pages without review`.

### Task 4: "Read any site in this task" on cards

**Files:** Modify `packages/shared/src/types.ts` (`ApprovalAsk.readWeb?: boolean`), `packages/core/src/approvals.ts`, `packages/core/src/network-approvals.ts`, `packages/core/src/tools/native-permission.ts`, `packages/core/src/server/api.ts`, `packages/core/src/server/device-app.ts`, `packages/core/src/app.ts` (wire hook). Test: `packages/core/test/network-approvals.test.ts`, `native-network-permission.test.ts`.

**Interfaces:**
- Produces: `ResolveOptions.readWeb?: boolean`; `ApprovalService.onReadWeb?: (a: Approval, via: ApprovalVia) => void` (app.ts wires it to `setReadWeb(..., a.taskId, true, via)`); request body `{ decision: "approve", readWeb: true }` on `/api/approvals/:id` (web and device).

- [ ] Step 1: tests — a network card of a task session (non-private) has `ask.readWeb === true`; private or task-less cards do not; WebFetch card from a task session has it; `approvals.resolve(id, "approve", { via: "web", readWeb: true })` approves the card, sets the task's grant, and a second host then passes without a card; the same on a `blocked` card (allowBlocked path); `readWeb` on a task-less card throws `LocalizedError` 400 (`approval.readWebNoTask`).
- [ ] Step 2: run — FAIL.
- [ ] Step 3: set `readWeb: true` in `ask` where `taskId` is set and the card is a public network card or a native `fetch` action; in `resolve`/`allowBlocked` call `onReadWeb` when `decision === "approve" && opts.readWeb`; pass `readWeb: b.readWeb === true` from both routes; add `approval.readWebNoTask` to core locales.
- [ ] Step 4: run — PASS. Step 5: commit `feat: one tap lets a task read any site`.

### Task 5: In the chat, and what the agent knows

**Files:** Modify `packages/core/src/tools/core-tools.ts`, `packages/core/src/policy/asked.ts`, `packages/shared/src/types.ts` (`AskedKind` gets `"read_web"`, `AskedSpec.site` optional), `packages/core/src/situation.ts`, `packages/core/src/runner.ts` (fact), `packages/core/src/server/api.ts`. Test: `packages/core/test/asked.test.ts`, `situation.test.ts`, `read-web.test.ts`.

**Interfaces:**
- Produces: tool `task_read_web` `{ taskId?: string; asked?: string }`, effect `external`, `asked: { kind: "read_web" }`, `approvalSummary` "%approval.readWeb%"-style core key ("Let the task «{title}» read any site?"); tool `task_read_web_stop` `{ taskId?: string }`, effect `local-write`. Both: `taskId` defaults to `ctx.taskId`; the caller must be the task's agent or its task's starter conversation, else an error. `SituationFacts.session.readWeb?: boolean`. Route `POST /api/tasks/:id/read-web` `{ on: boolean }`.
- `checkAsked` for kind `read_web`: the quote is in the person's words (as today) and matches `READ_WEB` — any of: site/sites/web/internet/links/browse/any site, сайт*, интернет*, ссылк*, без спроса, without asking. No site check.

- [ ] Step 1: tests — asked: «читай любые сайты без спроса» passes for `read_web`; «удали файл» does not; a quote absent from the person's words does not. Tool: with a valid quote the grant is set and no card; without one a pending card whose approval then sets it; another agent's task → error. Situation: `readWeb` adds the line `This task may read any public site: open what the work needs without asking; the person's own network, secrets and actions still ask.`; absent otherwise. Route sets and clears.
- [ ] Step 2: run — FAIL.
- [ ] Step 3: implement; runner passes `readWeb: !!task && store.taskReadsWeb(task.id)`.
- [ ] Step 4: run `asked`, `situation`, `read-web`, `hub-approval` tests — PASS. Step 5: commit `feat: the person lets a task read any site in their own words`.

### Task 6: Web UI and docs

**Files:** Modify `packages/web/src/pages/chat/ApprovalActions.tsx`, `NetworkApprovalCard.tsx`, the generic approval card in `MessageView.tsx` / `AttentionCard.tsx`, `packages/web/src/lib/approve.ts` (approve takes `{ remember?, readWeb? }`), `packages/web/src/pages/chat/TaskLine.tsx`, `packages/web/src/i18n/{en,ru}.ts`, `docs/guide/{en,ru}/security.md`. Test: `packages/web/src/pages/chat/network-approval.test.ts`.

- [ ] Step 1: tests — a pending card with `ask.readWeb` renders a button "Read any site in this task" / «Читать любые сайты в этой задаче»; without it, no button.
- [ ] Step 2: run — FAIL.
- [ ] Step 3: the button approves with `readWeb: true`; TaskLine shows «читает любые сайты · Выключить» when `task.readWeb`, the action posting `{ on: false }`; docs paragraph in both languages (what opens, what still asks, the shell caveat).
- [ ] Step 4: `npx vitest run packages/web` and `npm run typecheck` — PASS. Step 5: commit `feat: read-any-site button and task badge in the web UI`.

### Task 7: Whole check

- [ ] `npm run typecheck` and `npm test` — PASS.
- [ ] Throwaway hub live check (memory: live-check-throwaway-hub-browser): a task session's proxy token reaches an unlisted host after the grant with no card; delete the hub's data dir afterwards.
- [ ] The iOS card button is a follow-up in `~/claude-projects/piomio-ios` (iOS reads `ask.readWeb`); the chat path already works there.
