# The review page — Implementation Plan (plan B)

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** At a workflow's gate and at the end of a project task that changed code, the person checks the work on one
page: the agent's items with their evidence, the hub's own facts, a tick or a comment per item, and Accept all / Send
back that drive the workflow.

**Architecture:** A review is a row of a new replicated `reviews` table, pointed at by the gate's job (`JobRun.reviewId`)
or the flow's end (`WorkflowRun.endReview`). The engine asks the agent that did the work for one more turn; it calls the
new tool `review_submit`, the hub checks every reference and keeps the review; when no review comes the hub builds one
from facts (diff, run outputs, CI). Marks are saved through the API; Accept and Send back go through the engine's
existing `approve` / `rework`. The web draws layout B (list + evidence) with a diff viewer of our own.

**Tech Stack:** Node ≥ 24 TypeScript (type stripping), node:sqlite, vitest, React 19 + Tailwind (web), wouter.

**Spec:** `docs/superpowers/specs/2026-12-08-review-page-design.md` — Part 3 and "Settled after the builder check".
Parts 1–2 shipped in v0.3.4 (PR legostin/piomio#111).

## Global Constraints

- Imports of local files end in `.ts`; only erasable syntax; `import type` for types (CLAUDE.md).
- Contracts change deliberately: the new `packages/shared/src/reviews.ts`, `packages/shared/src/workflows.ts` (`JobRun.reviewId`, `WorkflowRun.endReview`, `WorkflowRun.sentBack`), `packages/shared/src/types.ts` (message part `review`, `UiEvent` `review.updated`).
- Every user-facing string goes through `packages/core/src/locales/{en,ru}.ts` or `packages/web/src/i18n/{en,ru}.ts`; `packages/core/test/i18n.test.ts` checks parity.
- Text for the model (tool descriptions, the review request, the send-back text) is English and not translated.
- Docs change in both languages in the same commit as the behaviour: `docs/guide/{en,ru}/workflows.md`, `projects.md`, `tasks.md`.
- A new table needs a migration appended to `MIGRATIONS` in `packages/core/src/db.ts`, an entry in `REPLICATED` (`packages/core/src/cluster.ts`), and the four schema-rewind tests updated (memory: group, team, task-routing, notifications — prepend the drop, raise the counts by one).
- Evidence paths stay inside the task's worktree(s); attachments must be in the writer agent's library; links are http(s) and render with the link-card rules (`PreviewLink`); agent pages render in the existing sandboxed `PageViewer`.
- A tainted task's review page shows the existing taint warning.
- A project on another computer works: diffs, logs and files come through the node (`Projects.there`), an older node answers with the existing "update the computer" error.
- Interface law: whatever the page does, the chat does too (words in the task's chat, `project_task_flow` in the dialog).
- Reviews only for project tasks; no decision blocks on the page; the full page is not on iOS (separate repository, not in this plan).

## Decisions this plan makes (the spec leaves them to the builder)

- **Fallback timing:** the gate waits for the writer's review turn to end; a turn that ends without `review_submit` → the hub's facts page at once. A cap of `REVIEW_WAIT_MS = 10 * 60_000` covers a turn that never ends. After a restart, a gate still waiting for its review gets the facts page.
- **A late review wins:** a `review_submit` after the facts page, while that page has no marks yet, replaces it.
- **Matching across rounds:** an item may carry `was` (the previous review's item id); without it the hub matches by title (trimmed, case-insensitive). `prev` = that item's comment + the agent's answer from `answers`.
- **Read-only tasks at the end:** the writer is asked only when the agent sent files or pages into the task's chat (library items of the task's conversation from the agent). No files → no extra turn, no review.
- **Diff viewer:** our own, no dependency, no syntax colour (a later polish).
- **Notification → page:** the notification keeps `taskId`; the task's page opens on its open review (the Review tab), so the gate's notification lands on the page.
- **iOS:** unchanged in this plan; words in the task's chat work there already (Task 7).

## Review Focus

1. **A send-back while the writer's review turn is still running** — the stale turn's end must not build a facts page over the new round, nor pass the code node (the existing `staleTurns` / in-between rules). Test in Task 4.
2. **Two devices marking the same item at once** — the last write wins per item field and every device sees it through `review.updated`; Accept while another device just commented uses the server's marks, not the page's copy. Test in Task 8.
3. **Evidence that disappears** (a file deleted in a later commit, a worktree dropped after the task ended) — the evidence block says it is gone instead of failing the page. Test in Task 3.
4. **A huge diff** (a lockfile, generated code) — the hub cuts it (`REVIEW_DIFF_MAX`), says so, and the page stays responsive (files collapsed past a size). Test in Task 3 (cut) and Task 9 (collapse rule).
5. **Words in the task's chat that are a question, not a verdict** ("а почему кеш так?") — they reach the agent as a message and leave the review open. Test in Task 7.

---

### Task 1: The review contract

**Files:**
- Create: `packages/shared/src/reviews.ts`
- Modify: `packages/shared/src/index.ts` (export it), `packages/shared/src/workflows.ts` (`JobRun.reviewId?: string`; `WorkflowRun.endReview?: { reviewId?: string; asking?: string; required: boolean }`; `WorkflowRun.sentBack?: { stage: string; text: string; prevResult?: string }`; `WorkflowRun.reviewAsk?: { writer: string; node?: string; at: string }` — the review the engine asked for and has not got yet)
- Test: `packages/shared/test/reviews.test.ts`

**Interfaces:**
- Produces:
  ```ts
  export type EvidenceRef =
    | { kind: "diff"; repo?: string; path?: string }
    | { kind: "commits"; repo?: string }
    | { kind: "run"; nodeId: string }
    | { kind: "ci"; repo?: string }
    | { kind: "pr"; repo?: string }
    | { kind: "file"; path: string; repo?: string }
    | { kind: "attachment"; id: string }
    | { kind: "link"; url: string; label?: string }
    | { kind: "note"; text: string };
  export interface ReviewItem { id: string; title: string; detail?: string; evidence: EvidenceRef[]; ok?: boolean; comment?: string; prev?: { comment: string; answer?: string } }
  export type ReviewStatus = "open" | "accepted" | "sent_back" | "replaced";
  export interface Review {
    id: string; taskId: string; nodeId?: string; round: number;
    summary: string; doubts?: string; items: ReviewItem[]; answers?: Array<{ itemId: string; text: string }>;
    /** Built by the hub from facts alone (no review came from the agent). */
    facts?: true;
    status: ReviewStatus; note?: string; by?: string; createdAt: string; answeredAt?: string;
  }
  export interface ReviewInput { summary: string; doubts?: string; items: Array<{ title: string; detail?: string; evidence?: EvidenceRef[]; was?: string }>; answers?: Array<{ itemId: string; text: string }> }
  export const REVIEW_LIMITS = { items: 30, evidence: 8, title: 200, detail: 4000, summary: 4000, comment: 4000, note: 4000 };
  export function cleanReviewInput(raw: unknown): ReviewInput | { error: string };
  export function carryPrev(items: ReviewInput["items"], prev: Review | undefined, answers: ReviewInput["answers"]): ReviewItem[];
  export function reviewCounts(r: Pick<Review, "items">): { unticked: number; comments: number };
  export function canSendBack(r: Pick<Review, "items">, note?: string): boolean;
  export function sendBackText(r: Review): string;
  ```

- [ ] **Step 1: Write the failing tests** in `packages/shared/test/reviews.test.ts`:
  - `cleanReviewInput` keeps a valid input; refuses with an English error when `summary` is empty ("summary is required"), when `items` is empty ("give at least one item"), when there are more than 30 items; cuts titles to 200 and details to 4000 chars; drops evidence of an unknown kind and keeps at most 8 per item; refuses a `link` whose url is not http(s) by dropping it.
  - `carryPrev`: an item with `was: "i2"` gets `prev: { comment: <i2's comment>, answer: <answers text for i2> }`; an item without `was` whose title equals a previous item's title (case and spaces ignored) gets the same; an item whose previous match had no comment gets no `prev`; ids are fresh (`i1`, `i2`… in order).
  - `reviewCounts` on `[{ok:true},{ok:false,comment:"x"},{}]` → `{ unticked: 2, comments: 1 }`.
  - `canSendBack`: false when every item is ticked and the note is empty, even if a ticked item has a comment (a comment on a ticked item is a note that sends nothing back); true with one unticked item; true with only a note on the whole.
  - `sendBackText` for a review with items A (ticked), B (unticked, comment "use the cache"), C (ticked, comment "nice") and note "also rename X":
    ```ts
    expect(text).toBe([
      "The person checked your work and sent it back. Change what each item says, then end your turn; on the next review answer each comment (review_submit answers).",
      "",
      "- B (item i2): use the cache",
      "  evidence: diff web/src/cache.ts",
      "",
      "On the whole: also rename X",
    ].join("\n"));
    ```
    (evidence refs written as `<kind> <repo>/<path>` without empty parts; an unticked item without a comment says "not accepted, no comment").

- [ ] **Step 2: Run them to see them fail**

  Run: `./node_modules/.bin/vitest run packages/shared/test/reviews.test.ts`
  Expected: FAIL — cannot resolve `../src/reviews.ts`.

- [ ] **Step 3: Implement `packages/shared/src/reviews.ts`** with the interfaces above and the workflows.ts fields. Export from `packages/shared/src/index.ts` as the other modules are.

- [ ] **Step 4: Run them to see them pass** — same command, Expected: PASS. Then `npm run typecheck`, Expected: no errors.

- [ ] **Step 5: Commit** — `git commit -m "feat(reviews): the review contract: items, evidence references, marks and the send-back text"`

---

### Task 2: The reviews table, store and events

**Files:**
- Modify: `packages/core/src/db.ts` (append a migration), `packages/core/src/cluster.ts` (`{ name: "reviews", pk: ["id"] }` in `REPLICATED`), `packages/core/src/bus.ts` (`"review.updated": Review` in `BusEvents`, forwarded by `toUiEvent`), `packages/shared/src/types.ts` (`UiEvent` `{ type: "review.updated"; data: Review }`; `MessagePart` `{ type: "review"; reviewId: string }`)
- Create: `packages/core/src/projects/reviews.ts`
- Modify tests: `packages/core/test/group.test.ts`, `team.test.ts`, `task-routing.test.ts`, `notifications.test.ts` (schema rewind: prepend `drop table if exists reviews;`, counts + 1)
- Test: `packages/core/test/reviews-store.test.ts`

**Interfaces:**
- Consumes: Task 1 types.
- Produces:
  ```ts
  export class ReviewStore {
    constructor(db: Db, bus: Bus);
    create(r: Omit<Review, "id" | "createdAt" | "status"> & { status?: ReviewStatus }): Review;
    get(id: string): Review | undefined;
    forTask(taskId: string): Review[];          // oldest first
    open(taskId: string): Review | undefined;   // the task's review with status "open"
    mark(id: string, itemId: string, m: { ok?: boolean | null; comment?: string | null }): Review; // null clears
    answer(id: string, status: Exclude<ReviewStatus, "open">, o: { note?: string; by: string }): Review;
    replace(id: string, next: Review): Review;   // marks the old one "replaced", keeps next
  }
  ```
  Every write emits `review.updated` with the whole review. Table: `reviews(id text primary key, task_id text not null, node_id text, round integer not null, status text not null, data text not null, created_at text not null, answered_at text)` + `create index reviews_task on reviews(task_id)`; `data` holds the JSON of the rest.
- The hub owns one: `hub.reviews` (wire it where `hub.projects` is built in `packages/core/src/app.ts`) and the runner's FlowHost gets `reviews: ReviewStore`.

- [ ] **Step 1: Write the failing tests** in `reviews-store.test.ts` (a `Hub` on a temp data dir as other store tests do):
  - create → get returns the same review with `status: "open"`, an id starting `rv_`, and a `createdAt`;
  - `mark(id, "i1", { ok: true })` then `mark(id, "i1", { comment: "x" })` keeps both; `mark(..., { comment: null })` clears the comment;
  - `mark` on a review that is not open throws `LocalizedError("review.closed")` (409);
  - `answer(id, "accepted", { by: "user" })` sets `answeredAt`, `by`; `open(taskId)` is then undefined;
  - `forTask` returns rounds oldest first;
  - every write emits one `review.updated` (count events on `hub.bus`).
  - `REPLICATED` contains `reviews` (import `REPLICATED` from cluster.ts).

- [ ] **Step 2: Run them to see them fail** — `./node_modules/.bin/vitest run packages/core/test/reviews-store.test.ts`; Expected: FAIL (no module).

- [ ] **Step 3: Implement** the migration, the store, the bus event and `toUiEvent` case, the types; add the `review.closed` key to `packages/core/src/locales/{en,ru}.ts` ("This review is answered already" / "Эта проверка уже закрыта").

- [ ] **Step 4: Run the store test and the four rewind tests**

  Run: `./node_modules/.bin/vitest run packages/core/test/reviews-store.test.ts packages/core/test/group.test.ts packages/core/test/team.test.ts packages/core/test/task-routing.test.ts packages/core/test/notifications.test.ts packages/core/test/i18n.test.ts`
  Expected: PASS.

- [ ] **Step 5: Commit** — `feat(reviews): the reviews table (replicated), its store and review.updated`

---

### Task 3: Evidence — references checked, facts fetched

**Files:**
- Modify: `packages/shared/src/repo-flow.ts` (`repoDiff(o: { worktree; base; path?; max? })` — `path` limits to one file (`-- <path>`), `max` replaces `LOG_TAIL` as the cut and the result gains `truncated: boolean`; new `repoLog(o: { worktree; base; max?: number }): Promise<Array<{ sha: string; subject: string; at: string }>>`; new `repoReadFile(o: { worktree; path; max: number }): Promise<{ text?: string; image?: { mime: string; base64: string }; size: number; truncated?: boolean } | { gone: true }>`)
- Modify: `packages/node/src/repo.ts` (`repo.diff` passes `path`/`max`; new handlers `repo.log`, `repo.read` — paths checked by the same `worktree()` rule, `repoReadFile` refuses a path that resolves outside the worktree)
- Modify: `packages/core/src/projects/index.ts` (`reviewDiff(task, p, o: { repo?: string; path?: string })`, `commits(task, p, o: { repo?: string })`, `readFile(task, p, o: { repo?: string; path: string })`, each over `perRepo` + `there`)
- Create: `packages/core/src/projects/evidence.ts`
- Test: `packages/core/test/review-evidence.test.ts`, `packages/shared/test/repo-read.test.ts`

**Interfaces:**
- Consumes: Task 1 (`EvidenceRef`, `Review`), Task 2 (`ReviewStore`).
- Produces:
  ```ts
  export const REVIEW_DIFF_MAX = 400_000;   // chars of one diff evidence
  export const REVIEW_FILE_MAX = 200_000;   // chars of a text file; pictures up to 5 MB
  export type EvidenceContent =
    | { kind: "diff"; from: "git"; diff: string; truncated: boolean }
    | { kind: "commits"; from: "git"; commits: Array<{ sha: string; subject: string; at: string }> }
    | { kind: "run"; from: "hub"; node: string; status: JobStatus; summary?: string; log?: string }
    | { kind: "ci"; from: "ci"; checks: Check[]; pr?: { number: number; url: string } }
    | { kind: "pr"; from: "forge"; pr?: { number: number; url: string } }
    | { kind: "file"; from: "git"; path: string; text?: string; image?: { mime: string; base64: string }; truncated?: boolean }
    | { kind: "attachment"; from: "agent"; item: LibraryItem }
    | { kind: "link"; from: "agent"; url: string; label?: string }
    | { kind: "note"; from: "agent"; text: string }
    | { kind: "gone"; why: string };
  export function checkRefs(hub: Hub, task: Task, writerAgentId: string, items: ReviewInput["items"]): { items: ReviewInput["items"]; dropped: string[] };
  export async function evidenceContent(hub: Hub, review: Review, itemId: string, n: number): Promise<EvidenceContent>;
  export async function factsItems(hub: Hub, task: Task): Promise<ReviewInput["items"]>;
  ```
  - `checkRefs` drops: `file` paths that are absolute, contain `..`, or name a repo the project lacks; `run` node ids not in the flow; `attachment` ids not in `readLibrary({ agentId: writerAgentId })`; `link` not http(s); `diff`/`commits`/`ci`/`pr` with an unknown repo; any ref on a task without a worktree except `attachment`, `link`, `note`, `run`. `dropped` lines say what and why in English ("file ../x: outside the worktree").
  - `factsItems`: one item per repository with changes ("Changes in <repo>", evidence `diff` + `commits`), one per run node that ran this round ("<node label>: <summary>", evidence `run`), and with `flow.pr` one "Pull request" item (`pr` + `ci`). Read-only tasks: one item "Result" with a `note` of `task.result`.

- [ ] **Step 1: Write the failing tests.**
  - `repo-read.test.ts` (real git in tmpdir): `repoReadFile` reads a text file, cuts at `max` with `truncated`, returns `image` for a PNG (mime `image/png`), `{ gone: true }` for a missing file, and throws for `../outside` and for a symlink pointing outside the worktree. `repoDiff({ path })` returns only that file's hunk; `repoDiff({ max: 100 })` on a bigger diff has `truncated: true`. `repoLog` lists commits base..HEAD newest first.
  - `review-evidence.test.ts` (a Hub + a project repo as in `project-workflow.test.ts`; a task with a worktree and two commits): `checkRefs` keeps a good file/diff/run/link and drops `../etc/passwd`, `run` of node "nope", an attachment id not in the agent's library, `javascript:alert(1)` — each with a line in `dropped`; `evidenceContent` for a `diff` returns the diff text `from: "git"`; for a `file` deleted after the review was made returns `{ kind: "gone" }` (Review Focus 3); for a diff longer than `REVIEW_DIFF_MAX` (write a 500 KB file) returns `truncated: true` (Review Focus 4); `factsItems` on that task names "Changes in" with `diff` + `commits` evidence.

- [ ] **Step 2: Run them to see them fail** — `./node_modules/.bin/vitest run packages/shared/test/repo-read.test.ts packages/core/test/review-evidence.test.ts`; Expected: FAIL.

- [ ] **Step 3: Implement** the shared functions, node handlers, `Projects` methods and `evidence.ts`. `evidenceContent` for `ci` uses `Projects.prChecks`; for `attachment` re-reads the library item (gone → `{ kind: "gone" }`); for `run` reads the flow's job log of that node.

- [ ] **Step 4: Run them to see them pass** (same command), then `npm run typecheck`.

- [ ] **Step 5: Commit** — `feat(reviews): evidence references checked against the worktree and library; facts from git, runs and CI`

---

### Task 4: The engine at a gate

**Files:**
- Modify: `packages/core/src/projects/workflow.ts`, `packages/core/src/runner.ts` (FlowHost wiring), `packages/core/src/locales/{en,ru}.ts`
- Test: `packages/core/test/project-review.test.ts` (new; the hub/project setup copied from `project-workflow.test.ts`), adapt `packages/core/test/project-workflow.test.ts`

**Interfaces:**
- Consumes: Tasks 1–3.
- Produces on `FlowHost`:
  ```ts
  reviews: ReviewStore;
  /** One more turn of `writer` (the task itself, or a stage child) with `text`: it prepares the review. */
  reviewTurn(writer: Task, text: string): void;
  ```
  Runner: `reviewTurn` = the task itself → `codeTurn`-like turn through `wakeTask(task, text)` (not `fromUser`); a child → `wakeTask(child, text)`.
- Produces on `WorkflowEngine`:
  ```ts
  /** review_submit from the writer: checked, kept, the gate's page. */
  submitReview(taskId: string, input: ReviewInput): Promise<{ ok: boolean; text: string }>;
  /** The person's answer on the page: accept (= approve / done) or send back (= rework with sendBackText). */
  answerReview(reviewId: string, action: "accept" | "send_back", o: { note?: string; by: string }): Promise<Task>;
  ```
- Engine rules:
  - **Writer:** `writerOf(task, f, upTo)` = the task itself when a stage `< upTo` has a code node that passed this round; else the last `agent` node (not `workspace: "read"`? — any agent node) with a `taskId` this round → that child; else none.
  - **Gate start** (`startStage` with a gate in `start`): `f.jobs[gate].summary = t("review.preparing")`; with a writer → `f.reviewAsk = { writer: id, node: gate.id, at: nowIso() }` (Task 1) and `h.reviewTurn(writer, reviewRequest(f, task))`; without one → facts review now. A timer of `REVIEW_WAIT_MS` builds the facts review if still asked.
  - **reviewRequest** (English, starts with `[Review]`): what the stage gate is for, "Call review_submit once with a short summary, your doubts, and the items the person should check, each pointing at its evidence (diff, file, run, ci, pr, attachment, link, note). Files you made go into the chat with send_files first, then as attachments. Then end your turn.", plus, on a round > 0, the previous review's comments to answer (`answers`).
  - **Writer's turn ends** (`codeTurnEnded` in-between path, or `stageTaskEnded` for a child whose job is not running) with `f.reviewAsk` naming it and no review kept → facts review. A stale turn (`staleTurns`) is not the review turn (Review Focus 1).
  - **Kept review:** `reviews.create({ taskId, nodeId, round: f.round, ... })`, `f.jobs[gate].reviewId = id`, `delete f.reviewAsk`, summary `t("review.ready", { n })`, a `{ type: "review", reviewId }` part added to the task's conversation (system message), `notifyStopped(task, t("review.ready", { n }))` replaces the plain gate notice.
  - **submitReview** when a facts review is open and has no marks → `reviews.replace`. When the review is open with marks, or the flow is not at that gate → `{ ok: false, text: "No review is asked of you now." }`.
  - **act("approve")** at a gate with an open review → `reviews.answer(id, "accepted", { by, note })` then as today. **act("rework")** at a gate with an open review → `answer(id, "sent_back")`; the rework text is `sendBackText(review)` when the action came from the page, else today's text with the person's note.
  - **Rework target without a code stage:** the last stage `≤ at` with an `agent` node; `workflow.noCodeStage` only when there is neither. Such a rework sets `f.sentBack = { stage, text, prevResult }` (the child's last result), and `startChild` puts "Sent back by the person:" + text + "Your previous result:" + prevResult into the new child's goal; the child's next review gets the previous review's comments.
  - **resume():** a gate waiting with `f.reviewAsk` and no `reviewId` → facts review.
- Locale keys: `review.preparing` ("Preparing the review" / "Готовлю страницу проверки"), `review.ready` ("Ready to check · {n, plural, one {# item} other {# items}}" / "Готово к проверке · {n, plural, one {# пункт} few {# пункта} many {# пунктов} other {# пункта}}"), `review.facts` ("Built from facts: the agent sent no review" / "Собрано из фактов: агент не прислал проверку").

- [ ] **Step 1: Write the failing tests** in `project-review.test.ts`:
  - "a gate asks the coder for a review; without one the hub's facts page opens": workflow code → gate; the fake brain answers the `[Review]` turn without calling the tool; await `flow.jobs.you.reviewId`; the review has `facts: true`, an item "Changes in" with `diff` evidence; the task's chat has a `review` part; the gate's job summary is "Ready to check · 1 item".
  - "a review_submit replaces the facts page while it has no marks": then call `review_submit` through `hub.gateway.call(<task's session>, "review_submit", {...})` with two items → the old review is `replaced`, the gate points at the new one with 2 items; a second call after `reviews.mark(...)` → isError, "No review is asked of you now."
  - "accept answers the review and passes the gate": `answerReview(id, "accept", { by: "user" })` → review `accepted`, gate `passed`, the flow goes on.
  - "send back reworks with the structured text and the next review carries the comment": mark item 1 unticked with comment "use the cache" → `answerReview(id, "send_back", { by: "user" })` → round 1, the coder's next turn input contains `"- <title> (item i1): use the cache"` (fake brain `INPUT?` is not needed: read the system/user message the hub wrote into the task's conversation); after the next gate, submit with `answers: [{ itemId: "i1", text: "done" }]` and an item of the same title → its `prev` is `{ comment: "use the cache", answer: "done" }`.
  - "a rework while the review turn still runs: that turn's end neither opens a facts page nor passes the new attempt" (Review Focus 1): as soon as `flow.reviewAsk` is set, call `act(t.id, "rework", { note: "again" })`; then wait for the next gate. Assert: no review with `round: 0` exists (`reviews.forTask`), the code node's attempts is 2, and the gate of round 1 has its own review (`round: 1`). The review turn's end is counted like a stale turn: the rework sets `staleTurns` when `f.reviewAsk` names the task itself.
  - "a flow without a code node sends back to its last agent stage": workflow agent(write) → gate; send back → the agent stage's child is new, its goal contains "Sent back by the person:" and "Your previous result:".
  - "after a restart a gate still waiting for its review gets the facts page": set `f.reviewAsk` by hand on a stored task at a waiting gate with no `reviewId`, call `flows.resume()` → a facts review.

- [ ] **Step 2: Run them to see them fail** — `./node_modules/.bin/vitest run packages/core/test/project-review.test.ts`; Expected: FAIL.

- [ ] **Step 3: Implement** the engine rules and the runner's `reviewTurn`. Register a minimal `review_submit` in `projects/tools.ts` that calls `flows.submitReview` (its full description and checks are Task 6; the tests above need it callable).

- [ ] **Step 4: Run the new tests and the whole workflow file**

  Run: `./node_modules/.bin/vitest run packages/core/test/project-review.test.ts packages/core/test/project-workflow.test.ts packages/core/test/project-tools.test.ts`
  Expected: PASS. Existing gate tests that count the coder's answers ("rework while the coder's turn runs") now see the review turn too: filter out the turn whose input starts with `[Review]` (by message order: answers before the `[Review]` system message), keeping what they assert.

- [ ] **Step 5: Commit** — `feat(reviews): a gate asks the worker for a review, falls back to the hub's facts, and Accept/Send back drive the flow`

---

### Task 5: The end-of-task review

**Files:**
- Modify: `packages/core/src/projects/workflow.ts` (`finish`), `packages/core/src/runner.ts` (`reportReviewing`), locales
- Test: `packages/core/test/project-review.test.ts`

**Interfaces:**
- Consumes: Task 4 (`writerOf`, `reviewRequest`, the kept-review path with `nodeId` undefined).
- Produces on `FlowHost`: `reportReviewing(task: Task): Promise<void>` — the starter hears the result at once with "The person is checking it now (a review); nothing waits on that for you." (English, agent starters) or a notification `notify.taskChecking` ("Ready to check: {title}" / "Готово к проверке: {title}") for tasks the person started.
- Rules in `finish(task)`, before it marks the task done:
  - **No end review** when: a stage after the last writing stage has a gate that passed this round; or a ship node with `merge` passed; or the task is a stage child.
  - **Required** when the task has a worktree and `projects.changed(...)` is not empty: `f.endReview = { required: true, asking: writer }`, task `waiting_input` with question `t("review.ready", …)` once kept, `reportReviewing(task)`, ask the writer; no review comes → facts review.
  - **Offered** when the task has no worktree and the task's conversation has library items from the agent: `f.endReview = { required: false, asking: writer }`; ask with "If there is something for the person to check, call review_submit; otherwise just end your turn." No review comes → finish as today.
  - **Otherwise** finish as today.
  - Accept on an end review → status `done` with no second report (`reportDone` is not called again). Send back → `act("rework")` path (the flow re-enters at the target stage); the next `finish` reports the new result with `reportReviewing` again.
  - `settled(f)`: an end review open → `{ status: "waiting_input", question: t("review.ready", …) }`.
  - `takesWords` also holds at an open end review (Task 7 reads it).

- [ ] **Step 1: Write the failing tests:**
  - "Quick that changed code waits for the person's check; the starter hears at once": a task from `project_task_create` in the dialog, Quick workflow, the fake coder commits a file (`CALL project_commit`); the task ends at `waiting_input` with an open review (`nodeId` undefined); the dialog got a system message containing "is checking it now"; `answerReview(accept)` → `done`, and no second "is finished" message arrives in the dialog within 500 ms.
  - "a workflow that merges gets no end review": ship with `merge: true` (local merge, no remote) → `done`, `reviews.forTask` empty.
  - "a gate after the last writing stage is the review": code → gate → (end) → after approve, `done` without an end review.
  - "a read-only task with no files finishes without a review and without an extra turn": `workspace: "read"` agent node → done; the child got exactly one turn.
  - "send back at the end reworks and reports again": accept-path counterpart; after send back the coder's turn runs, then `reportReviewing` happens a second time.

- [ ] **Step 2: Run to see them fail** — `./node_modules/.bin/vitest run packages/core/test/project-review.test.ts -t "end|merges|after the last|read-only task"`; Expected: FAIL.

- [ ] **Step 3: Implement.**

- [ ] **Step 4: Run** `./node_modules/.bin/vitest run packages/core/test/project-review.test.ts packages/core/test/project-workflow.test.ts packages/core/test/projects.test.ts packages/core/test/dispatch.test.ts`; Expected: PASS (tests that expected a Quick project task to end `done` after a commit now meet the end review: accept it in the test, or make it a read-only change where the test is not about reviews).

- [ ] **Step 5: Commit** — `feat(reviews): a project task that changed code and did not merge ends with the person's check`

---

### Task 6: The review_submit tool and project_task_flow

**Files:**
- Modify: `packages/core/src/projects/tools.ts`, `packages/core/src/projects/draft.ts` (one sentence in `WORKFLOW_GUIDE`: "A gate opens a review page the worker fills (review_submit)")
- Test: `packages/core/test/project-tools.test.ts`

**Interfaces:**
- Consumes: Task 4 (`flows.submitReview`), Task 3 (`checkRefs`).
- Produces: tool `review_submit` (`effect: "read"`), input schema matching `ReviewInput` (items with `title`, `detail`, `evidence` as an array of objects with `kind` enum of the nine kinds, `was`), description (English):
  "When the hub asks you for a review (a message starting with [Review]): what the person should check, item by item. summary: what you did, in a few lines. doubts: what you are not sure of, said plainly. items: one per thing to check, each with evidence the hub can show — diff (repo?, path?), commits, run (nodeId), ci, pr, file (path in the worktree), attachment (an item of your library: send files or pages into the chat with send_files first), link (http/https), note (your words). answers: on a later round, your answer to each comment of the previous review (itemId). The hub drops references it cannot find and tells you which. Call it once."
  Tool result: `"Review kept: N items. Dropped: <lines>"` or the error.
  - Only for a project task's own agent or its stage child at the moment the hub asked (`flows.submitReview` decides).
- `project_task_flow`: unchanged schema; its `approve`/`rework` go through `act`, which now answers the open review (Task 4). Its description gains: "At a review page, approve accepts it and rework sends it back with your note."

- [ ] **Step 1: Write the failing tests:** `review_submit` from an agent outside any task → isError "works only inside a project task asked for a review"; with an invalid input → isError with `cleanReviewInput`'s message; a valid call with one bad ref → not an error, text contains "Dropped: file ../x"; `project_task_flow approve` with `asked` at an open review → the review is `accepted` with `by: "agent:assistant"`.

- [ ] **Step 2: Run to see them fail** — `./node_modules/.bin/vitest run packages/core/test/project-tools.test.ts -t review`; Expected: FAIL.

- [ ] **Step 3: Implement** the full tool (replacing Task 4's minimal one) and the description changes.

- [ ] **Step 4: Run** `./node_modules/.bin/vitest run packages/core/test/project-tools.test.ts packages/core/test/dispatch.test.ts`; Expected: PASS.

- [ ] **Step 5: Commit** — `feat(reviews): review_submit for the worker; project_task_flow answers the open review`

---

### Task 7: Words in the task's chat at an open review

**Files:**
- Modify: `packages/core/src/projects/workflow.ts` (`personWrote` returns `"handled" | "message"`), `packages/core/src/runner.ts` (`wakeTask`: on `"message"` go on as an ordinary message), create `packages/core/src/projects/review-words.ts`
- Test: `packages/core/test/review-words.test.ts`

**Interfaces:**
- Produces:
  ```ts
  export const REVIEW_WORDS_MS = 20_000;
  export type WordsMeaning = "accept" | "send_back" | "question";
  export function reviewWordsPrompt(words: string, r: Review): string;   // English; asks for exactly one of the three words
  export function parseWordsMeaning(text: string): WordsMeaning | undefined;
  export async function readWords(quick: QuickModel | undefined, words: string, r: Review): Promise<WordsMeaning>;
  ```
  `readWords` without a quick model, on a timeout or an unclear answer → `"send_back"` (today's behaviour: words at a gate rework).
- `personWrote(taskId, words)`: with an open review → `readWords(h.quick, …)`: `accept` → `answerReview(id, "accept", { note: words, by: "user" })`; `send_back` → `answerReview(id, "send_back", { note: words, by: "user" })` (the note goes after the items in `sendBackText`); `question` → returns `"message"`, the review stays open. Without an open review → today's rework.
- FlowHost gains `quick?: QuickModel` (the runner's `d.quick`).

- [ ] **Step 1: Write the failing tests:** `parseWordsMeaning("accept")`, `("SEND_BACK.")`, `("question")`, `("maybe")` → undefined; with a stubbed `(hub.runner as any).d.quick = { ask: async () => ({ text: "accept", ref: "x" }) }` the person writing "ок, принимаю" in the task's chat at an open review → review `accepted`, gate passed; with "send_back" and "кеш доделай" → `sent_back`, the rework text ends with "On the whole: кеш доделай"; with "question" and "а почему кеш так?" → the review stays `open` and the task's agent gets a turn with those words (Review Focus 5); with `quick` unset → `sent_back`.

- [ ] **Step 2: Run to see them fail** — `./node_modules/.bin/vitest run packages/core/test/review-words.test.ts`; Expected: FAIL.

- [ ] **Step 3: Implement.**

- [ ] **Step 4: Run** `./node_modules/.bin/vitest run packages/core/test/review-words.test.ts packages/core/test/project-workflow.test.ts`; Expected: PASS.

- [ ] **Step 5: Commit** — `feat(reviews): the person's words in the task's chat accept, send back or ask, read by the quick model`

---

### Task 8: The API

**Files:**
- Modify: `packages/core/src/server/api.ts`
- Test: `packages/core/test/reviews-api.test.ts`

**Interfaces:**
- Consumes: Tasks 2–4.
- Produces:
  - `GET /api/tasks/:id/reviews` → `Review[]` (oldest first)
  - `GET /api/reviews/:id` → `Review` (404 `review.notFound`)
  - `PATCH /api/reviews/:id/items/:itemId` body `{ ok?: boolean | null; comment?: string | null }` → `Review` (409 `review.closed`; comment cut to `REVIEW_LIMITS.comment`)
  - `POST /api/reviews/:id/accept` body `{ note?: string }` → `Task`
  - `POST /api/reviews/:id/send-back` body `{ note?: string }` → `Task` (409 `review.nothingToSendBack` when `canSendBack` is false — read from the stored review, not the body)
  - `GET /api/reviews/:id/evidence/:itemId/:n` → `EvidenceContent`
  - Locale keys `review.notFound`, `review.nothingToSendBack` ("Nothing to send back: every item is accepted" / "Нечего возвращать: все пункты приняты").

- [ ] **Step 1: Write the failing tests** (a Hub with its HTTP server as other api tests do, a task at a gate with a facts review): each route's happy path; PATCH after accept → 409; send-back with every item ticked and no note → 409; **two devices** (Review Focus 2): PATCH ok=true on i1 from one client and comment on i1 from another, then `POST accept` → the review stored as accepted keeps both marks, and both PATCHes emitted `review.updated` (subscribe to `hub.bus`); evidence route returns `from: "git"` for the diff.

- [ ] **Step 2: Run to see them fail** — `./node_modules/.bin/vitest run packages/core/test/reviews-api.test.ts`; Expected: FAIL.

- [ ] **Step 3: Implement** the routes (auth as the other `/api` routes).

- [ ] **Step 4: Run** the test file and `packages/core/test/i18n.test.ts`; Expected: PASS.

- [ ] **Step 5: Commit** — `feat(reviews): the reviews API: list, marks, accept, send back, evidence`

---

### Task 9: Web — state and the pure helpers

**Files:**
- Create: `packages/web/src/lib/diff.ts`, `packages/web/src/lib/review.ts`, `packages/web/src/state/reviews.ts`
- Modify: `packages/web/src/state/app.ts` (`review.updated` → `onReviewEvent`)
- Test: `packages/web/src/lib/diff.test.ts`, `packages/web/src/lib/review.test.ts`

**Interfaces:**
- Produces:
  ```ts
  // lib/diff.ts
  export interface DiffLine { kind: "add" | "del" | "ctx" | "hunk"; text: string; old?: number; new?: number }
  export interface DiffFile { path: string; oldPath?: string; added: number; removed: number; binary?: boolean; lines: DiffLine[] }
  export function parseDiff(text: string): DiffFile[];
  export const COLLAPSE_LINES = 400;            // files longer start collapsed
  export function startsCollapsed(f: DiffFile, total: number): boolean; // > COLLAPSE_LINES, or more than 12 files and not the first
  // lib/review.ts
  export function nextItem(items: ReviewItem[], current: string | undefined, dir: 1 | -1): string | undefined;
  export function evidenceChip(e: EvidenceRef): { icon: string; label: string };   // "diff web/src/a.ts", "run test", "ci"…
  export function reviewKey(e: KeyboardEvent): "next" | "prev" | "tick" | "comment" | "send" | undefined; // ↓/j, ↑/k, x, c, ⌘⏎/Ctrl⏎
  // state/reviews.ts
  export const reviewsByTask: Store<Record<string, Review[]>>;
  export function loadReviews(taskId: string): Promise<Review[]>;
  export function markItem(reviewId: string, itemId: string, m: { ok?: boolean | null; comment?: string | null }): Promise<Review>;
  export function acceptReview(reviewId: string, note?: string): Promise<Task>;
  export function sendBackReview(reviewId: string, note?: string): Promise<Task>;
  export function evidence(reviewId: string, itemId: string, n: number): Promise<EvidenceContent>;   // cached per (review, item, n) until review.updated
  export function onReviewEvent(r: Review): void;
  ```

- [ ] **Step 1: Write the failing tests:** `parseDiff` on a two-file git diff (one modified with two hunks, one new file, one binary "Binary files … differ") → paths, `+/−` counts, line numbers in the gutter (`old`/`new` per line), `binary: true`; a rename (`rename from`/`rename to`) → `oldPath`. `startsCollapsed` with a 500-line file → true; 13 files → every file but the first. `nextItem` wraps neither way (stops at the ends). `reviewKey` maps `j`, `ArrowDown`, `k`, `x`, `c`, Meta+Enter, Ctrl+Enter, and ignores keys typed in a textarea (`e.target` is a textarea → undefined).

- [ ] **Step 2: Run to see them fail** — `./node_modules/.bin/vitest run packages/web/src/lib/diff.test.ts packages/web/src/lib/review.test.ts`; Expected: FAIL.

- [ ] **Step 3: Implement.**

- [ ] **Step 4: Run** the same and `npm run typecheck`; Expected: PASS.

- [ ] **Step 5: Commit** — `feat(web): review state, a unified-diff parser and the page's keyboard`

---

### Task 10: Web — the review page and its entry points

**Files:**
- Create: `packages/web/src/pages/projects/review/ReviewPage.tsx`, `ItemList.tsx`, `EvidenceView.tsx`, `DiffView.tsx`, `ReviewCard.tsx`
- Modify: `packages/web/src/pages/projects/ProjectTaskPage.tsx` (tabs "Work" / "Review"; opens on Review when the task has an open review; past reviews by round, read-only), `packages/web/src/pages/projects/workflows/FlowPanel.tsx` (the gate's panel: "Open the review" + "Accept all" when it has a review, "Preparing the review" while asked), `packages/web/src/pages/chat/MessageView.tsx` (`case "review"` → `ReviewCard`), `packages/web/src/App.tsx` (route `/projects/:id/:taskId/review/:reviewId?`), `packages/web/src/i18n/{en,ru}.ts`
- Test: `packages/web/src/lib/review.test.ts` (any new pure helper); the page is checked live (Step 4).

**What it shows (spec "What it looks like (layout B)"):**
- Header: task title · stage label or `t("review.end")` ("End of task" / "Конец задачи") · round · status badge; the summary; doubts in a warning block; the taint warning when `task.tainted`; `t("review.facts")` when `facts`.
- Left: items — checkbox, title, a comment mark, evidence chips (`evidenceChip`); `prev` as a quiet line "You: … · Agent: …".
- Right: the selected item's detail and evidence blocks, each with its source label (`t("review.from.git")` "from git", `review.from.ci` "from CI", `review.from.hub` "from the hub", `review.from.agent` "the agent says"); `DiffView` (files collapsible, gutter with old/new numbers, per-file +/−, `startsCollapsed`); file: Markdown via `components/markdown.tsx`, code in `<pre>`, pictures open `MediaViewer` through `openViewer({ kind: "list", items })`; run: log tail with status; ci: checks with links; attachment: a page in `PageViewer` inline, a file via `openFile`; link: `PreviewLink`; note: text; gone: `t("review.gone", { why })`.
- Under the evidence: the comment box (saves on blur and on ⌘⏎ through `markItem`).
- Bottom bar: `t("review.counts", { unticked, comments })`, a note on the whole, **Accept all** (ticks every item through `markItem`, then `acceptReview`), **Send back** (disabled unless `canSendBack`).
- Narrow screens (`< sm`): the list; a tap opens the item full width with a back arrow.
- Keyboard: `reviewKey`.
- Answered reviews are read-only and say how they were answered (`t("review.answered.accepted")` / `sent_back` / `replaced`, with `by`).
- `ReviewCard` in the chat: "Ready to check · N items" with **Open the review** (link to the page) and **Accept all**.

- [ ] **Step 1: Add any new pure helper's test** to `review.test.ts` first (e.g. `answeredLine(r)`), run it to fail, implement it.

- [ ] **Step 2: Build the components and wire the entry points.**

- [ ] **Step 3: Run** `npm run typecheck && ./node_modules/.bin/vitest run packages/web packages/core/test/i18n.test.ts && npm run build`; Expected: PASS, build succeeds.

- [ ] **Step 4: Live check** (memory "Live check: throwaway hub + real browser"): a throwaway hub with the fake brain, a project repo, a workflow code → gate; open the task's page in the in-app browser through `.claude/launch.json` (dev server on the throwaway hub); check: the chat card, Open the review, the diff with gutter, tick + comment saved and seen after reload, Send back → round 1 and the next review shows the previous comment, Accept all → gate passed; a narrow viewport (375 px) list → item → back; keyboard j/k/x/c/⌘⏎. Screenshot the page for the person. Stop the hub and delete its data dir afterwards.

- [ ] **Step 5: Commit** — `feat(web): the review page (list + evidence, diff viewer, marks, Accept all / Send back) and its entry points`

---

### Task 11: Docs

**Files:**
- Modify: `docs/guide/en/workflows.md`, `docs/guide/ru/workflows.md` (a section "Checking the work" / "Проверка работы": the page, items and evidence, ticks and comments, Accept all / Send back, words in the chat, the facts page, the next round's answers), `docs/guide/{en,ru}/projects.md` (one sentence + link: a task that changed code and did not merge waits for your check), `docs/guide/{en,ru}/tasks.md` (the status "waiting for your check" for project tasks)
- Test: the site check (`npm run build` of the site if the repo's `site` job has a local command — see `docs/guide/README.md`)

- [ ] **Step 1: Write the sections** in both languages, following `docs/guide/README.md`.
- [ ] **Step 2: Run** the docs/site check named in `docs/guide/README.md`; Expected: PASS.
- [ ] **Step 3: Run the whole suite** — `npm run typecheck && npm test`; Expected: PASS.
- [ ] **Step 4: Commit** — `docs: the review page in workflows, projects and tasks (en, ru)`
