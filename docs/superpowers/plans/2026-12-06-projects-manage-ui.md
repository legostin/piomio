# Projects: adding and archiving from the interface — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add a project from a folder picker on any of the person's computers (making a plain folder a repository, and
allowing a folder on a paired computer with the person's yes), and archive / restore / delete projects, all from the
interface and the chat alike.

**Architecture:** Git and folder helpers live in `packages/shared` and run in-process on the hub's own computer or
behind new `repo.*` RPCs on a node. `Projects` (core) gains check/create-with-init/archive/restore/delete; the HTTP API
and the `project_*` tools both call it. The web gets an add sheet with a folder picker, a project menu, an archive
dialog, an archive section in the column and an archived bar on the page.

**Tech Stack:** Node ≥ 24 TypeScript (type stripping, `.ts` imports, erasable syntax only), node:sqlite, vitest, React
+ Tailwind (Graphite look), lucide-react icons.

**Spec:** `docs/superpowers/specs/2026-12-06-projects-manage-ui-design.md`

## Global Constraints

- Never touch the person's repository on archive or delete: "files" = task worktrees + that project's task branches.
- `git init` only after an explicit yes (sheet button or chat card); `.gitignore` written only if none exists, with
  `node_modules/`, `.env`, `.env.*`, `dist/`, `build/`, `.DS_Store`, `__pycache__/`, `.venv/`; first commit message
  `Start (Piomio)`; default branch `main`; fallback identity only via `-c user.name=Piomio -c user.email=piomio@localhost`
  when the folder has no `user.email` (as `repoCommit` does); nothing pushed.
- A folder outside a paired computer's allowed folders is added only after the person's tap; it goes to the node's
  `projectRepos` (not `allowedDirs`); never by an agent alone, never by the "you asked" rule; refused when the node's
  `hubChanges` is false; home or wider and the node's own home refused.
- Folder listing: one folder at a time, names + `repo` flag + already-a-project, hidden folders off, no recursion.
  On a node, listing may go anywhere under its user's home, only for the person's API (no agent tool).
- Archive without "also delete": nothing on disk changes, including for the tasks it stops.
- Offline / older computer: archive allowed without files; "also delete" disabled; Delete refused while files remain.
- i18n: every user-facing string in `packages/core/src/locales/{en,ru}.ts` or `packages/web/src/i18n/{en,ru}.ts`;
  model-facing text (tool descriptions, results) English only.
- Docs `docs/guide/{en,ru}/projects.md` change in the same commit as the behaviour.
- A new migration: update the four schema-rewind tests (group, team, task-routing, notifications) as earlier ones did.

## Review Focus

1. A folder with a huge tree (a home-like folder, a 2 GB media dir): the preview must stay bounded (cap, no hang) and
   say "about"; the person must see the size before `git init`.
2. Archive with "also delete" while a task's CLI is still writing in its worktree: the terminal is killed and the turn
   stopped before the worktree goes (as `dropWorktree` does today).
3. An agent calling `project_create` on a node folder outside the allowed ones with an approved/"asked" context: still a
   card; the node must refuse `projectRepos` additions that do not come through `node.policy`.
4. A folder already under an existing project (a subfolder of a repository that is a project): the picker marks it and
   `check` resolves to the repository root and reports "already a project".
5. A folder with an existing `.git` but no commits (fresh `git init`): `repoDetect` fails on "no branch"; adding must
   make the first commit rather than refuse.

Each line has a test in the task named in brackets: 1 [Task 1], 2 [Task 4], 3 [Task 6], 4 [Task 4], 5 [Task 1].

---

### Task 1: Folder and git helpers (shared)

**Files:**
- Create: `packages/shared/src/folders.ts`
- Modify: `packages/shared/src/repo.ts` (`worktreeRemove`, new `initRepo`, `branchesState`)
- Test: `packages/shared/test/folders.test.ts`, `packages/shared/test/repo.test.ts`

**Interfaces:**
- Produces:
  - `listFolders(path: string): { path: string; parent?: string; entries: Array<{ name: string; path: string; repo: boolean }> }` — real path; entries sorted repos first, then by name (case-insensitive); hidden (`.`-prefixed) skipped; only directories; `repo` = has a `.git` entry.
  - `folderPreview(path: string, o?: { maxEntries?: number }): { files: number; bytes: number; capped: boolean }` — walks without following symlinks, skips `.git` and the default ignore names; stops at `maxEntries` (default 100_000) → `capped: true`.
  - `DEFAULT_GITIGNORE: string` (the lines from Global Constraints, `\n`-joined, trailing newline).
  - `initRepo(path: string): Promise<{ root: string; baseBranch: string }>` — `git init -b main` when no `.git`; writes `.gitignore` if absent; `add -A`; commit `Start (Piomio)` (`--allow-empty` when nothing staged); also handles an existing `.git` without commits.
  - `branchesState(repo: string, base: string, branches: string[]): Promise<Array<{ branch: string; exists: boolean; merged: boolean }>>`.
  - `worktreeRemove(o: { repo; path; branch; deleteBranch: boolean; force?: boolean })` — `force` uses `branch -D` (unmerged too).

- [ ] **Step 1: Write failing tests**
  - `folders.test.ts`: "lists subfolders, repos first, hidden skipped"; "preview counts files and bytes and skips node_modules and .git"; "preview stops at maxEntries and says capped" (make 50 files, `maxEntries: 10` → `capped: true`, `files <= 10`) [Review Focus 1].
  - `repo.test.ts`: "initRepo makes a repository with a first commit and a default .gitignore" (folder with `a.txt` and `node_modules/x.js` → `git ls-files` lists `a.txt` and `.gitignore`, not `node_modules/x.js`; branch `main`); "initRepo keeps an existing .gitignore"; "initRepo commits in a .git without commits" [Review Focus 5]; "initRepo on an empty folder makes an empty first commit"; "worktreeRemove with force deletes an unmerged branch, without it keeps it"; "branchesState says merged, unmerged and missing".
- [ ] **Step 2:** `npx vitest run packages/shared/test/folders.test.ts packages/shared/test/repo.test.ts` → FAIL (missing exports).
- [ ] **Step 3:** Implement in the files above (git through the existing `git()` helper, hooks off).
- [ ] **Step 4:** Same command → PASS.
- [ ] **Step 5:** Commit `feat: folder listing, size preview and git init for projects (shared)`.

### Task 2: A node lists folders, inits, and takes a project repository with the person's yes

**Files:**
- Modify: `packages/node/src/policy.ts` (`Policy.projectRepos`, `normalizePolicy`, `PolicyStore.setProjectRepo`, `policySummary`), `packages/node/src/messages.ts` (en/ru summary line), `packages/node/src/terminals.ts` (`repoPath`, new handlers), `packages/node/src/service.ts` (`node.policy` accepts `projectRepo`), `packages/node/src/info.ts` (`projectRepos` in info), `packages/shared/src/types.ts` (`MachineInfo.projectRepos?: string[]`)
- Test: `packages/node/test/policy.test.ts`, `packages/node/test/terminals.test.ts`

**Interfaces:**
- Consumes: Task 1 helpers.
- Produces:
  - `Policy.projectRepos: string[]` (default `[]`, `~` expanded).
  - `PolicyStore.setProjectRepo(path: string, on: boolean): Policy` — like `setCommands`: refused when `hubChanges` is false; refused (Error "too wide") for the user's home or an ancestor of it, `/`, and the node's home dir; writes only `projectRepos` in the file.
  - RPC `node.policy` with `{ projectRepo: { path: string; on: boolean } }` → `{ projectRepos: string[] }`.
  - RPC `repo.folders { path? }` → `listFolders` result; `path` default = user home; refused outside the user's home.
  - RPC `repo.preview { path }` → `folderPreview`; same home limit.
  - RPC `repo.init { path }` → `initRepo`; path must be inside `allowedDirs` ∪ `projectRepos`.
  - RPC `repo.branches { repo, base, branches }` → `branchesState`.
  - `repo.worktreeRemove` passes `force` through.
  - `repoPath()` accepts a path inside `allowedDirs` or `projectRepos`.

- [ ] **Step 1: Failing tests**
  - `policy.test.ts`: "projectRepos defaults to empty and expands ~"; "setProjectRepo adds and removes only that field"; "setProjectRepo refuses home, / and the node's home"; "setProjectRepo refused when hubChanges is false".
  - `terminals.test.ts`: "repo.detect accepts a repository in projectRepos and refuses one outside both lists"; "repo.folders lists under home and refuses outside it"; "repo.init refuses outside allowedDirs and projectRepos".
- [ ] **Step 2:** `npx vitest run packages/node/test/policy.test.ts packages/node/test/terminals.test.ts` → FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Same → PASS.
- [ ] **Step 5:** Commit `feat(node): folders, git init and project repositories allowed with the person's yes`.

### Task 3: Archive state in the data

**Files:**
- Modify: `packages/shared/src/types.ts` (`Project.archivedAt?: ISODate`; event union gets `{ type: "project.removed"; data: { id: string } }`), `packages/core/src/db.ts` (migration `alter table projects add column archived_at text`), `packages/core/src/projects/store.ts` (`archived_at` in row/put, `delete(id)`), `packages/core/src/bus.ts` (`"project.removed": { id: string }` and its forwarding case beside `project.updated`)
- Modify tests: `packages/core/test/{group,team,task-routing,notifications}.test.ts` (schema rewind strings + counts)
- Test: `packages/core/test/projects.test.ts`

**Interfaces:**
- Produces: `ProjectStore.delete(id: string): void`; `Project.archivedAt`; bus event `project.removed`.

- [ ] **Step 1: Failing test** in `projects.test.ts`: "the store keeps archivedAt and deletes a row" (put with `archivedAt`, get → same; delete → get undefined).
- [ ] **Step 2:** `npx vitest run packages/core/test/projects.test.ts` → FAIL.
- [ ] **Step 3:** Implement; then fix the four rewind tests (prepend `alter table projects drop column archived_at;`, raise counts by one).
- [ ] **Step 4:** `npx vitest run packages/core/test/projects.test.ts packages/core/test/group.test.ts packages/core/test/team.test.ts packages/core/test/task-routing.test.ts packages/core/test/notifications.test.ts` → PASS.
- [ ] **Step 5:** Commit `feat: projects can be archived (data)`.

### Task 4: Projects: folders, check, create with init/allow, archive, restore, delete

**Files:**
- Modify: `packages/core/src/projects/index.ts`, `packages/core/src/runner.ts` (`cancelTask(id, o?: { keepWorktree?: boolean })`), `packages/core/src/machines.ts` (`setProjectRepo(machine, path, on)` beside the commands switch), `packages/core/src/app.ts` (host wiring), `packages/core/src/locales/{en,ru}.ts`
- Test: `packages/core/test/projects.test.ts`, `packages/core/test/project-tasks.test.ts`

**Interfaces:**
- Consumes: Tasks 1–3.
- Produces (on `Projects`):
  - `folders(o: { machine?: string; path?: string }): Promise<{ machine: string; path: string; parent?: string; entries: Array<{ name: string; path: string; repo: boolean; projectId?: string }> }>` — hub's own computer: `listFolders` (default `homedir()`); node: `repo.folders`. `projectId` set when an active or archived project's path equals the entry's path.
  - `check(o: { machine?: string; path: string }): Promise<FolderCheck>` where
    `type FolderCheck = { machine: string; path: string; name: string; project?: { id: string; name: string } } & ({ kind: "repo"; root: string; baseBranch: string } | { kind: "init"; preview: { files: number; bytes: number; capped: boolean } } | { kind: "refused"; reason: string })`
    plus `needsAllow?: { computer: string; allowed: string[] }` for a node folder outside its lists (export the type from `packages/shared/src/types.ts`). `reason` is a localized string (existing `agents.folder.*`, `projects.windows`, `projects.notRepo`-like, node errors). A path inside an existing project's repository → `project` set [Review Focus 4].
  - `create(o: { name?: string; machine?: string; path: string; init?: boolean; allow?: boolean }): Promise<Project>` — order: allow (node: `machines.setProjectRepo`, only when `allow`), init (only when `init` and not yet a repository with a commit), then today's inspect/put. `name` defaults to the root folder's basename. Without `init` a non-repository is refused as today; without `allow` an outside-folder on a node is refused with `projects.needsAllow`.
  - `archiveSummary(id): Promise<{ atWork: number; worktrees: number; branches: number; unmerged: number; reachable: boolean }>`.
  - `archive(id, o: { removeFiles: boolean }): Promise<Project>` — refuses `removeFiles` when not reachable (`projects.offline`); stops open tasks through the host's `stopTasks(projectId, { keepWorktree: !removeFiles })`; with `removeFiles` removes each task's worktree + branch (`force: true`) and clears `task.worktree`.
  - `restore(id): Project`; `delete(id, o: { forgetFolder: boolean }): Promise<void>` — only when archived (`projects.notArchived`); refuses while worktrees remain on an unreachable computer; removes leftovers, then the row; emits `project.removed`; `forgetFolder` on a node removes the path from `projectRepos`.
  - `assertActive(p: Project): void` — throws `projects.archived` (used by task creation).
  - `ProjectHost` gains `stopTasks?(projectId: string, o: { keepWorktree: boolean }): number` and `setProjectRepo?(machine: string, path: string, on: boolean): Promise<void>`.
- New locale keys (en + ru): `projects.needsAllow`, `projects.offline`, `projects.notArchived`, `projects.archived`, `projects.olderComputer`.

- [ ] **Step 1: Failing tests** (`projects.test.ts`, using the existing `setup()` fakes):
  - "folders lists the hub's own computer and marks a project's folder";
  - "check: a repository, a plain folder with its preview, a refused folder, and a subfolder of a project" [Review Focus 4];
  - "create with init makes a plain folder a project; without init it is refused";
  - "a node folder outside its lists: check says needsAllow; create without allow refuses; with allow calls setProjectRepo first" (fake `call` records `repo.detect`/`repo.init` order, fake `setProjectRepo`);
  - "archive without files keeps worktrees and stops tasks with keepWorktree" (fake `stopTasks` records args; worktree dir still exists);
  - "archive with files removes worktrees and unmerged branches";
  - "archive with files on an unreachable computer is refused; without files it works";
  - "restore brings it back; delete only when archived, emits project.removed".
  - `project-tasks.test.ts`: "a task cannot be created in an archived project"; "archive stops a running task's terminal before its worktree goes" [Review Focus 2] (real runner: a project task with a fake terminal; after `archive(…, { removeFiles: true })` the terminal was killed first and the worktree is gone).
- [ ] **Step 2:** `npx vitest run packages/core/test/projects.test.ts packages/core/test/project-tasks.test.ts` → FAIL.
- [ ] **Step 3:** Implement; `runner.cancelTask(id, { keepWorktree: true })` skips `dropWorktree` but still kills the task's terminal and interrupts; app.ts wires `stopTasks` (cancel every open task of the project) and `setProjectRepo`.
- [ ] **Step 4:** Same → PASS; `npm run typecheck` clean.
- [ ] **Step 5:** Commit `feat: projects from any folder, archive, restore and delete (core)`.

### Task 5: HTTP API

**Files:**
- Modify: `packages/core/src/server/api.ts`
- Test: `packages/core/test/projects-api.test.ts` (create; follow an existing API test's hub setup, e.g. the one for groups or tasks)

**Interfaces:**
- Consumes: Task 4.
- Produces:
  - `GET /api/projects/folders?machine=&path=` → `Projects.folders`.
  - `GET /api/projects/check?machine=&path=` → `FolderCheck`.
  - `POST /api/projects` `{ machine?, path, name?, init?, allow? }` → `Project`.
  - `GET /api/projects/:id/archive-summary` → `archiveSummary`.
  - `POST /api/projects/:id/archive` `{ removeFiles }`, `POST /api/projects/:id/restore`, `DELETE /api/projects/:id?forgetFolder=1`.
  - `GET /api/projects` keeps returning all projects (archived included; the web splits them).
  - `DELETE /api/machines/:id/project-repos?path=` → `machines.setProjectRepo(id, path, false)` (the person takes a
    permission back); `/api/machines` already carries `info.projectRepos` (Task 2).

- [ ] **Step 1: Failing test:** "adds a plain folder with init, archives, restores and deletes it over the API" (status codes and bodies; refused path → 400 with the localized message).
- [ ] **Step 2:** `npx vitest run packages/core/test/projects-api.test.ts` → FAIL.
- [ ] **Step 3:** Implement (owner session only, like the other `/api/projects` routes).
- [ ] **Step 4:** PASS.
- [ ] **Step 5:** Commit `feat: projects API for adding from a folder and archiving`.

### Task 6: The same in the chat

**Files:**
- Modify: `packages/core/src/projects/tools.ts`, `packages/core/src/locales/{en,ru}.ts` (card texts)
- Test: `packages/core/test/project-tools.test.ts` (create, or extend the existing tools test that covers `project_create` — find it with `git grep -l project_create packages/core/test`)

**Interfaces:**
- Consumes: Task 4.
- Produces:
  - `project_create` input gains nothing new for the agent; the hub runs `check` first and the card text says what will happen: plain repository (today's `projects.createApproval`), `projects.createInitApproval` (with file count/size), `projects.createAllowApproval` (computer + folder + "only this folder"). On yes it calls `create` with `init`/`allow` as the check required. When `needsAllow`, the card is shown even if `ctx.approved` is set [Review Focus 3].
  - `project_archive { project, removeFiles?: boolean }` (card `projects.archiveApproval` with the summary numbers), `project_restore { project }` (no card), `project_delete { project, forgetFolder?: boolean }` (card `projects.deleteApproval`). `PROJECT_CARD_TOOLS` = `["project_create", "project_update", "project_archive", "project_delete"]`.
  - `project_list { archived?: boolean }` — archived ones only when `archived: true`.
  - `project_task_create` refuses an archived project (via `assertActive`).

- [ ] **Step 1: Failing tests:** "project_create on a plain folder shows the init card and makes it on yes"; "project_create outside a node's folders shows the allow card even when the call is pre-approved" [Review Focus 3]; "project_archive asks on a card and archives with removeFiles"; "project_list hides archived unless asked".
- [ ] **Step 2:** Run the test file → FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** PASS; `npx vitest run packages/core/test/i18n.test.ts` PASS.
- [ ] **Step 5:** Commit `feat: chat tools to add any folder and archive projects`.

### Task 7: Web — add a project with the folder picker

**Files:**
- Modify: `packages/web/src/state/projects.ts` (API calls, `activeProjects`/`archivedProjects` selectors, `project.removed` handling), `packages/web/src/state/app.ts` (pass `project.removed` on), `packages/web/src/pages/projects/ProjectsColumn.tsx` ("+" opens the sheet), `packages/web/src/i18n/{en,ru}.ts`
- Create: `packages/web/src/pages/projects/AddProjectSheet.tsx`
- Test: `packages/web/src/state/projects.test.ts`

**Interfaces:**
- Consumes: Task 5 endpoints.
- Produces (state/projects.ts): `listFolders(machine: string, path?: string)`, `checkFolder(machine: string, path: string)`, `addProject(o: { machine: string; path: string; name?: string; init?: boolean; allow?: boolean }): Promise<Project>`, `splitProjects(list: Project[]): { active: Project[]; archived: Project[] }`.

The sheet (`Modal` on desktop, full-height on narrow screens), per the spec's sketch:
- computer select (hub's own computer first; other machines from `/api/machines` that are online and not Windows), remembered last folder per computer in `localStorage`;
- breadcrumb + editable path line (Enter navigates; `~` allowed), list of subfolders (repo icon `GitBranch`/folder icon, "already a project" dimmed with its name);
- selecting a folder runs `checkFolder` and shows one line under the list: repository + base branch / "will make it a repository: N files, X MB" ("about" when capped) / allow question for a node / refusal reason;
- primary button text follows the check: "Add", "Make it a repository and add", "Allow and add"; disabled when refused; Enter submits; Esc closes;
- an "already a project" folder opens that project instead;
- a quiet "or ask in the chat" link (today's `typeInChat`);
- on success: close, refresh list, navigate to the new project.

- [ ] **Step 1: Failing tests** (`projects.test.ts`): "splitProjects puts archived apart, newest archived first"; "project.removed drops it from the list and closes its view".
- [ ] **Step 2:** `npx vitest run packages/web/src/state/projects.test.ts` → FAIL.
- [ ] **Step 3:** Implement state + sheet + i18n.
- [ ] **Step 4:** PASS; `npm run typecheck` clean; `npm run build` builds the web.
- [ ] **Step 5:** Commit `feat(web): add a project from a folder picker`.

### Task 8: Web — archive, restore, delete

**Files:**
- Create: `packages/web/src/pages/projects/ProjectMenu.tsx` (the "⋯" menu + archive/delete dialogs)
- Modify: `packages/web/src/pages/Machines.tsx` (a computer's "Project folders" list from `info.projectRepos`, each with
  a remove action calling `DELETE /api/machines/:id/project-repos`)
- Modify: `ProjectsColumn.tsx` (row context menu via `components/ContextMenu.tsx`; collapsed "Archive · N" section at the bottom), `ProjectPage.tsx` ("⋯" in the top bar; archived bar with Restore / Delete; "New task" hidden when archived), `ProjectTaskPage.tsx` (read-only when the project is archived: no new shell tabs), `packages/web/src/state/projects.ts` (`archiveSummary`, `archiveProject`, `restoreProject`, `deleteProject`), `packages/web/src/i18n/{en,ru}.ts`

Dialog copy follows the spec (archive: "It leaves the list; you can bring it back.", the checkbox with counts and the
unmerged warning, "N tasks at work will stop", the offline line with the box disabled; delete: "The project and its
task list go; your repository stays as it is." plus "Also stop allowing <folder> on <computer>" for a node folder in
`projectRepos`). Reuse the group archive bar's look (`GroupArchivedBar` in `pages/chat/GroupMenu.tsx`).

- [ ] **Step 1: Failing test** (`projects.test.ts`): "archiving updates the list through project.updated and the page shows the archived state" (state-level: `projectView` of an archived project → `archived` true helper `isArchived(p)`).
- [ ] **Step 2:** Run → FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** PASS; typecheck; build.
- [ ] **Step 5:** Commit `feat(web): archive, restore and delete projects`.

### Task 9: Docs and the whole check

**Files:**
- Modify: `docs/guide/en/projects.md`, `docs/guide/ru/projects.md` (adding from the interface, git init, allowing a folder on a paired computer, archive / restore / delete and what "also delete" removes)

- [ ] **Step 1:** Write both languages.
- [ ] **Step 2:** `npm run typecheck` and `npm test` → all green (redirect output to a file in the scratchpad, read the tail).
- [ ] **Step 3:** Live check on a throwaway hub (see memory "live check: throwaway hub + real browser"): add a plain temp folder through the sheet (git init), a repository, archive with and without files, restore, delete; screenshot the sheet and the archive dialog. Delete the throwaway hub's data afterwards.
- [ ] **Step 4:** Commit `docs: projects from the interface (en, ru)`.
