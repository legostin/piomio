# Projects of many repositories — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A project can be a folder holding several git repositories. A task gets one workspace with a worktree per
repository, and ship delivers each changed repository (PR, CI, merge in the project's order, honest partial
failure).

**Architecture:**
- The core idea is a *per-repository view*. For each repository, `Projects` builds a `Project` whose `path`,
  `baseBranch`, `remote` and forge are that repository's, plus a `Task` whose `worktree` is
  `join(task.worktree, repo.path)`.
- Every existing single-repository git, forge and away method then works unchanged on that view.
- The multi-aware `Projects` methods loop over the views, so the engine's move, hand-back and leave code stays as it
  is.
- Only the ship node gets real new logic: PR and CI per repository, merging in order, and stopping on a partial
  merge.
- A project without `repos` takes exactly today's code path.

**Tech Stack:** TypeScript on Node ≥24 (type stripping), node:sqlite, vitest, real git in `tmpdir()`, the fake `gh` /
`glab` and the fake brain from the existing tests, React (web).

**Spec:** `docs/superpowers/specs/2026-12-07-parts-and-multi-repo-design.md`. This plan covers delivery step 1,
"Projects of many repositories". Parts (step 2) get their own plan after this one lands.

**Where this plan differs from the spec (rulings):**
- The spec's `TaskRepo { path, branch, worktree, pr, merged }` is split up:
  - `Task.repos` is only the list of paths;
  - a repository's worktree is always `join(task.worktree, path)`, so moving to another computer remaps it for free;
  - the branch is `task.branch`;
  - PRs and merges live in the flow (`flow.prs`, `flow.merged`), which the engine already saves and sends to the web.
  
  Cost if wrong: a field to add later, with no data lost.
- The spec's "task diff view grouped by repository" is not built. The web has no task diff view today, and
  `Projects.diff` has no caller. Cost if wrong: one view to add later.

## Global Constraints

- `.ts` imports, `import type` for types, erasable syntax only (no enums, no parameter properties, no namespaces).
- Contracts change only in `packages/shared/src/types.ts` and `packages/shared/src/workflows.ts`. Every new field is
  optional, so old clients and iOS keep decoding.
- Every string the person sees goes into `packages/core/src/locales/{en,ru}.ts` and the web catalogs
  (`packages/web/src/i18n`), in parity. Text for the model is English.
- Git runs through `execFile` with a fixed argv and `core.hooksPath=/dev/null`, as in `packages/shared/src/repo.ts`.
- A single-repository project (`repos` absent) behaves and looks exactly as before, with no extra scan when a task
  starts.
- Ship merges in `Project.repos` order. On a partial merge it stops and asks. It never reports done or rework.
- Tainted work ships only on the person's yes, and the card names every repository.
- Scan limits: depth ≤ 3, at most 50 repositories. Skip hidden folders and `node_modules`, `vendor`, `target`,
  `dist`, `build`. A folder whose `.git` is a file (a submodule or a worktree) is not a repository of its own.
- Docs: `docs/guide/{en,ru}/projects.md` and `workflows.md` change in the same commit as the behaviour.
- Tests write only under `tmpdir()`.

## Review Focus

1. **A root repository whose `.gitignore` does not ignore its nested repositories.** The root worktree must not show
   the nested worktrees as untracked, and must not commit them. The fix writes the paths to the root worktree's
   `info/exclude`. Test in Task 5.
2. **`project_commit` with `files` in a nested repository.** Each file is committed in the repository with the
   longest matching path (`api/src/x.ts` → `api`, not `.`). Test in Task 5.
3. **A changed repository without a remote next to ones with remotes,** with `pr` on. That repository merges locally,
   and the others get PRs. Test in Task 7.
4. **A retry after a partial merge.** It merges only the repositories not yet merged, and doesn't push or re-open PRs
   for the merged ones. Test in Task 7.
5. **A task started before a repository was added to the folder.** It keeps its own list. A new task gets the new
   repository. Test in Task 8.

---

### Task 1: Contracts for repositories

**Files:**
- Modify: `packages/shared/src/types.ts` (Project, Task, FolderCheck)
- Modify: `packages/shared/src/workflows.ts` (WorkflowRun, validateWorkflow, helpers)
- Test: `packages/shared/test/workflows.test.ts`

**Interfaces:**
- Produces:
  - `interface ProjectRepo { path: string; baseBranch: string; remote: boolean; forge?: ForgeKind; repoUrl?: string }`
    in workflows.ts, exported from the shared index.
  - `Project.repos?: ProjectRepo[]`.
  - `Task.repos?: string[]`: the repository paths this task has, fixed when it starts.
  - `WorkflowRun.prs?: Record<string, { number: number; url: string }>` and `WorkflowRun.merged?: string[]`, both keyed
    by repository path. They are used only for multi-repository tasks; single-repository tasks keep `flow.pr`.
  - `FolderCheck` gains a variant:
    `{ kind: "repos"; repos: Array<{ path: string; baseBranch: string; remote: boolean }>; loose: string[] }`.
  - `reposOf(p: Pick<Project, "repos" | "baseBranch" | "remote" | "meta">): ProjectRepo[]`. For a project without
    `repos`, it returns `[{ path: ".", baseBranch, remote, forge: meta?.forge, repoUrl: meta?.repoUrl }]`.
  - `allRemote(p): boolean`: every repository in `reposOf(p)` has a remote.
  - `validateWorkflow(w, project: { remote: boolean; allRemote?: boolean; machine?: string })`. The
    `machineNeedsRemote` check uses `allRemote ?? remote`.

- [ ] **Step 1: Write the failing tests**

```ts
it("reposOf: a project without repos is its own one repository", () => {
  const p = { baseBranch: "main", remote: true, meta: { forge: "gitlab" as const } };
  expect(reposOf(p)).toEqual([{ path: ".", baseBranch: "main", remote: true, forge: "gitlab" }]);
});
it("allRemote is false when one repository has no remote", () => {
  const p = { baseBranch: "main", remote: true, repos: [{ path: "api", baseBranch: "main", remote: true }, { path: "web", baseBranch: "main", remote: false }] };
  expect(allRemote(p)).toBe(false);
});
it("a node on another computer needs every repository's remote", () => {
  const w = { ...QUICK_WORKFLOW, stages: [{ id: "code", nodes: [{ id: "code", kind: "code" as const, machine: "box" }] }] };
  expect(validateWorkflow(w, { remote: true, allRemote: false, machine: "here" }).map((x) => x.key)).toContain("machineNeedsRemote");
  expect(validateWorkflow(w, { remote: true, machine: "here" }).map((x) => x.key)).not.toContain("machineNeedsRemote");
});
```

- [ ] **Step 2: Run them to see them fail**

Run: `npx vitest run packages/shared/test/workflows.test.ts`
Expected: FAIL. `reposOf` and `allRemote` are not exported.

- [ ] **Step 3: Implement the types and helpers above, and pass `allRemote` at every `validateWorkflow` caller**

- `reposOf` leaves out `forge` and `repoUrl` when they are undefined, so the test's `toEqual` matches.
- The callers to update are `Projects.saveWorkflow`, the `/workflows/validate` route and
  `packages/web/src/pages/projects/workflows/problems.ts`. Each passes `allRemote: allRemote(p)`.

- [ ] **Step 4: Run them to see them pass, then typecheck**

Run: `npx vitest run packages/shared/test/workflows.test.ts && npm run typecheck`
Expected: PASS and no type errors. The new variant may force `kind` switches in the web to handle `"repos"`. Make
those fall through to today's `repo` branch for now; Task 9 gives them their real UI.

- [ ] **Step 5: Commit**

```bash
git add packages/shared packages/web
git commit -m "feat(shared): contracts for projects of many repositories"
```

---

### Task 2: Finding the repositories in a folder

**Files:**
- Modify: `packages/shared/src/repo.ts` (add `repoScan`)
- Modify: `packages/node/src/repo.ts` (register `repo.scan`)
- Test: `packages/shared/test/repo.test.ts`, `packages/node/test/repo.test.ts`

**Interfaces:**
- Produces:
  `repoScan(path: string, o?: { depth?: number; max?: number }): Promise<{ repos: Array<{ path: string; root: string; baseBranch: string; remote: boolean; empty: boolean }>; loose: string[]; wide?: true }>`.
  - `path` is relative and POSIX, `"."` for the folder itself.
  - `repos` is sorted by path with `"."` first.
  - `loose` holds the folder's top-level entries that are inside no repository (names, hidden ones left out).
  - `wide` is set when more than `max` (50) repositories were found; `repos` is cut at 50.
  - Node RPC `repo.scan { path }` gives the same result. The path is checked with `repoPath()`, like `repo.detect`.

- [ ] **Step 1: Write the failing tests** (real git in a temp folder)

```ts
it("repoScan finds nested repositories, the root first, and the loose files", async () => {
  // dir/ is a repo with commit; dir/api and dir/web are repos with commits (dir/.gitignore lists them);
  // dir/README.md tracked; dir/node_modules/x is a repo (skipped); dir/web/vendor/lib a repo (skipped);
  // dir/tools/sub is a submodule-like folder with a .git FILE (skipped); outside/ plain folder with
  // outside/a, outside/b repos and outside/notes.txt
  const r = await repoScan(dir);
  expect(r.repos.map((x) => x.path)).toEqual([".", "api", "web"]);
  const o = await repoScan(outside);
  expect(o.repos.map((x) => x.path)).toEqual(["a", "b"]);
  expect(o.loose).toEqual(["notes.txt"]);
});
it("repoScan stops at depth 3 and at max", async () => {
  // deep/1/2/3/r (depth 4) is not found; 3 repos with max 2 → wide
  expect((await repoScan(deep)).repos).toEqual([]);
  const w = await repoScan(three, { max: 2 });
  expect(w.wide).toBe(true);
  expect(w.repos).toHaveLength(2);
});
```

Node test: `repo.scan` refuses a path outside the allowed folders, and returns the shape above inside them.

- [ ] **Step 2: Run them to see them fail**

Run: `npx vitest run packages/shared/test/repo.test.ts packages/node/test/repo.test.ts`
Expected: FAIL. `repoScan` is not exported, and `repo.scan` is unknown.

- [ ] **Step 3: Implement `repoScan`**

- Walk breadth-first with `readdirSync({ withFileTypes: true })`.
- A directory with a `.git` *directory* is a repository: call `repoDetect` on it.
- Descend into repositories too, for gitignored nested ones, but never into the skip list or hidden folders.
- Then register `repo.scan` in `NodeRepo.register`.

- [ ] **Step 4: Run them to see them pass**

Run: `npx vitest run packages/shared/test/repo.test.ts packages/node/test/repo.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add packages/shared/src/repo.ts packages/node/src/repo.ts packages/shared/test/repo.test.ts packages/node/test/repo.test.ts
git commit -m "feat: find the repositories inside a project folder"
```

---

### Task 3: Storage

**Files:**
- Modify: `packages/core/src/db.ts`: append the migration
  `alter table projects add column repos text; alter table tasks add column repos text;`
- Modify: `packages/core/src/projects/store.ts` (Row.repos, toProject, put)
- Modify: `packages/core/src/store.ts` (task row ↔ `repos`, the `updateTask` column map `repos: "repos"` as JSON)
- Modify: the rewind tests `packages/core/test/{group,team,task-routing,notifications}.test.ts`
- Test: `packages/core/test/projects.test.ts`

**Interfaces:**
- Produces: `ProjectStore.put/get` round-trip `repos`, and `Store.updateTask(id, { repos })` / `getTask` round-trip
  `Task.repos`.

- [ ] **Step 1: Write the failing test**

```ts
it("a project's repositories and a task's repository list are kept", () => {
  const p = { ...baseProject, repos: [{ path: "api", baseBranch: "main", remote: true, forge: "github" as const }] };
  projectStore.put(p);
  expect(projectStore.get(p.id)!.repos).toEqual(p.repos);
  store.updateTask(task.id, { repos: ["api", "web"] });
  expect(store.getTask(task.id)!.repos).toEqual(["api", "web"]);
});
```

- [ ] **Step 2: Run it to see it fail**

Run: `npx vitest run packages/core/test/projects.test.ts -t "repositories and a task"`
Expected: FAIL. `repos` is undefined after reading back.

- [ ] **Step 3: Implement the migration and the mappings**

In each rewind test, add `alter table tasks drop column repos; alter table projects drop column repos;` at the start
of its drop chain. Adjust its version arithmetic by one: `v - 19` → `v - 20`, `v - 27` → `v - 28`, and `group.test.ts`
expects one version higher than today's `46`.

- [ ] **Step 4: Run them to see them pass**

Run: `npx vitest run packages/core/test/projects.test.ts packages/core/test/group.test.ts packages/core/test/team.test.ts packages/core/test/task-routing.test.ts packages/core/test/notifications.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add packages/core
git commit -m "feat(core): store a project's repositories and a task's list"
```

---

### Task 4: Adding a folder of repositories, its order, rescan, refresh

**Files:**
- Modify: `packages/core/src/projects/index.ts` (`examine`, `examineHere`, `examineThere`, `inspect`, `create`, new
  `setRepos`, `scan`, `refreshRepos`)
- Modify: `packages/core/src/locales/{en,ru}.ts`
- Test: `packages/core/test/projects.test.ts`

**Interfaces:**
- Consumes: `repoScan` / `repo.scan` (Task 2), `ProjectRepo` (Task 1), storage (Task 3).
- Produces:
  - `examine` returns `kind: "repos"` per the spec's rules:
    - a repository with nested repositories → `repos` with `"."` first;
    - a plain folder with repositories → `repos`;
    - otherwise as today.
    - Repositories with no commit yet are left out of `repos`.
    - `wide` refuses with `projects.tooWide { max }`.
  - `create({ …, repos?: string[] })`: for `kind: "repos"`, `path` is the folder and `repos` is the scan in the given
    order. If no order is given, the scan's order is used. A given order must be a permutation of the scanned paths,
    else `projects.reposOrder` (400). `baseBranch` and `remote` are copied from the first repository, and `remote` is
    `repos.some(r => r.remote)`.
  - `scan(p: Project): Promise<{ repos: ProjectRepo[]; loose: string[] }>`: on the project's computer.
  - `setRepos(id: string, order: string[], o?: { switch?: boolean }): Promise<Project>`:
    - without `switch`, `order` must be a permutation of the current `repos` paths;
    - with `switch`, a fresh scan must find at least 2 repositories, and `order` must be a permutation of their
      paths.
    - It calls `forges.forget(id)`.
  - `refreshRepos(p: Project): Promise<Project>`:
    - only when `p.repos` is set;
    - new repositories go to the end, vanished ones are dropped;
    - when something changed, it sets `meta.notes.repos` to `t("projects.repos.changed", { added, removed })`;
    - an unreachable computer leaves the project as it is.

- [ ] **Step 1: Write the failing tests** (local computer, real git in a temp folder; same fixtures as Task 2)

```ts
it("a folder of repositories becomes one project, merge order as given", async () => {
  const c = await projects.check({ path: outside });
  expect(c).toMatchObject({ kind: "repos", repos: [{ path: "a" }, { path: "b" }], loose: ["notes.txt"] });
  const p = await projects.create({ path: outside, repos: ["b", "a"] });
  expect(p.repos!.map((r) => r.path)).toEqual(["b", "a"]);
  expect(p.path).toBe(realpathSync(outside));
  await expect(projects.create({ path: other, repos: ["a"] })).rejects.toThrow(); // not a permutation
});
it("a single repository stays single until the person switches it; then reorders", async () => {
  const p = await projects.create({ path: solo }); // solo: a repo with no nested repos → kind "repo"
  expect(p.repos).toBeUndefined();
  addGitignoredNestedRepo(solo, "nested");
  expect((await projects.refreshRepos(p)).repos).toBeUndefined();
  const m = await projects.setRepos(p.id, [".", "nested"], { switch: true });
  expect(m.repos!.map((r) => r.path)).toEqual([".", "nested"]);
  expect((await projects.setRepos(p.id, ["nested", "."])).repos!.map((r) => r.path)).toEqual(["nested", "."]);
});
it("refreshRepos adds a new repository at the end and drops a vanished one", async () => { /* add outside/c, rm outside/a */ });
it("a single-repository project is never rescanned on its own", async () => { /* refreshRepos(single) returns it unchanged and calls no scan */ });
```


- [ ] **Step 2: Run them to see them fail**

Run: `npx vitest run packages/core/test/projects.test.ts`
Expected: FAIL on the new tests.

- [ ] **Step 3: Implement.** Add these keys to both locales:
- `projects.tooWide`: "{max}+ repositories in this folder: pick a narrower one" / "В этой папке больше {max}
  репозиториев: выбери папку поуже"
- `projects.reposOrder`: "Name every repository of the project, each once" / "Назови все репозитории проекта, каждый
  по одному разу"
- `projects.repos.changed`: "Repositories changed: added {added}; removed {removed}" / "Репозитории изменились:
  добавлены {added}; убраны {removed}"
- `projects.repos.notMany`: "Only one repository here: nothing to switch" / "Здесь только один репозиторий:
  переключать нечего"

- [ ] **Step 4: Run them to see them pass**

Run: `npx vitest run packages/core/test/projects.test.ts packages/core/test/i18n.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add packages/core
git commit -m "feat(core): a folder of repositories becomes one project"
```

---

### Task 5: The task's workspace across repositories

**Files:**
- Modify: `packages/core/src/projects/index.ts`. Add `repoView` and `perRepo`, and make `prepareWorktree`,
  `removeWorktree`, `commit`, `push`, `catchUp`, `awayPrepare`, `awayRemove`, `awayView`, `head`,
  `archiveSummary`, `removeFiles` and `detect` multi-aware.
- Modify: `packages/core/src/projects/forges.ts`: key the `detected` cache by `${p.id}:${p.path}`.
- Modify: `packages/shared/src/repo.ts`: `worktreeExclude(worktree: string, paths: string[]): Promise<void>` appends to
  `$(git rev-parse --git-path info/exclude)`. Add node RPC `repo.exclude`.
- Test: `packages/core/test/project-tasks.test.ts`, `packages/shared/test/repo-away.test.ts`

**Interfaces:**
- Consumes: Tasks 1–4.
- Produces (all on `Projects`):
  - `repoView(p: Project, r: ProjectRepo): Project`: `{ ...p, path: join(p.path, r.path), baseBranch: r.baseBranch, remote: r.remote, meta: { ...p.meta, forge: r.forge, repoUrl: r.repoUrl }, repos: undefined }`. For `r.path === "."` and no `p.repos`, it returns `p` itself.
  - `perRepo(task: Pick<Task, "worktree" | "branch" | "repos">, p: Project): Array<{ r: ProjectRepo; task: Task-like with worktree = join(task.worktree, r.path); p: Project }>`
    - It covers `task.repos` when set (in `reposOf(p)` order, skipping paths the project no longer has), else every
      repository of `reposOf(p)`.
    - A single-repository project yields exactly one entry, the original task and project.
  - `prepareWorktree(task, p)` returns
    `{ worktree, branch, repos?: string[], setupOutput?, setupProblem? }`:
    - for many repositories, it adds `"."` first, then the others at `<workspace>/<path>`;
    - it calls `worktreeExclude(rootWorktree, nestedPaths)` when `"."` is among them;
    - it returns `repos` (all paths);
    - setup runs once in the workspace root.
  - `commit(task, message, files?, at?)` returns `{ commit: string; repos?: Array<{ path: string; commit: string }> } | { nothing: true }`:
    - it commits in each repository with changes;
    - `files` are grouped by the longest repository path they fall under, and made relative to it;
    - `commit` is the last sha;
    - `nothing` only when no repository committed.
  - `changed(task, p): Promise<ProjectRepo[]>`: repositories whose branch has commits over their base
    (`repoStatus(...).ahead > 0`). A single-repository project always returns its one repository, keeping today's
    ship behaviour. Add the node RPC call through the existing `repo.status`.
  - `awayView(p, m)` keeps today's `.mirror` path for the root. Nested repositories use
    `join(mirrorRoot, r.path)` through `repoView(awayView(p, m), r)`, so the mirror tree has the folder's layout.
    `awayPrepare` reads each repository's `remoteUrl` and calls `awayWorktree` per repository, root first; the
    returned `worktree` is the workspace.
  - `push`, `catchUp`, `awayRemove`, `removeWorktree` and `head` loop over `perRepo`. `head` returns the shas joined
    by `,`, and is only used to compare.
  - `archiveSummary` / `removeFiles` count and remove per repository.
  - `detect(p)` for many repositories returns the first repository's info. The Info route asks per repository
    (Task 9).

- [ ] **Step 1: Write the failing tests** (local computer, real git, two repositories `api` and `web` in a plain folder, both with bare origins)

```ts
it("a task of a two-repository project gets one workspace with a worktree per repository", async () => {
  const w = await projects.prepareWorktree(task, p);
  expect(w.repos).toEqual(["api", "web"]);
  expect(git(join(w.worktree, "api"), "rev-parse", "--abbrev-ref", "HEAD")).toBe(w.branch);
  expect(git(join(w.worktree, "web"), "rev-parse", "--abbrev-ref", "HEAD")).toBe(w.branch);
});
it("commit commits only the repositories that changed; files go to the longest matching repository", async () => {
  // with a root "." repo plus nested "api": write api/src/x.ts and top.txt
  const c = await projects.commit({ ...t, repos }, "m", ["api/src/x.ts"]);
  expect((c as { repos: { path: string }[] }).repos.map((x) => x.path)).toEqual(["api"]);
  expect(git(rootWorktree, "status", "--porcelain")).toBe(""); // nested worktree not seen: info/exclude
});
it("changed lists only repositories with commits over their base", async () => { /* commit in web only → ["web"] */ });
it("removeWorktree removes every repository's worktree and the workspace", async () => { /* existsSync(workspace) false; branches of merged repos gone */ });
it("away: each repository is cloned beside the others in the mirror and checked out in the away workspace", async () => {
  // repo-away.test.ts style: awayPrepare on "here" as another computer view → join(away, "api") is on task.branch
});
```

- [ ] **Step 2: Run them to see them fail**

Run: `npx vitest run packages/core/test/project-tasks.test.ts packages/shared/test/repo-away.test.ts`
Expected: FAIL. `repos` is undefined, and `commit` touches only one repository.

- [ ] **Step 3: Implement the methods above**

Every existing call site keeps its signature. A single-repository project goes through `perRepo`'s one-entry path, so
its behaviour can't change.

- [ ] **Step 4: Run the project suites to see them pass**

Run: `npx vitest run packages/core/test/project-tasks.test.ts packages/core/test/project-workflow.test.ts packages/core/test/projects.test.ts packages/shared/test`
Expected: PASS, with all old tests unchanged.

- [ ] **Step 5: Commit**

```bash
git add packages
git commit -m "feat(core): a task's workspace holds a worktree per repository"
```

---

### Task 6: Editing a PR's description (cross-links)

**Files:**
- Modify: `packages/shared/src/forges/{types,github,gitlab,bitbucket}.ts`
- Modify: `packages/node/src/repo.ts` (`repo.prEdit`) and `packages/core/src/projects/index.ts` (`prEdit`)
- Test: `packages/shared/test/forges.test.ts`, `packages/core/test/projects-forges.test.ts`

**Interfaces:**
- Produces:
  - `Forge.prEdit(o: { worktree: string; pr: number; body: string }): Promise<void>`:
    - github: `gh pr edit <n> --body-file -` (body on stdin);
    - gitlab: `glab mr update <n> --description <body>`;
    - bitbucket: `PUT /repositories/{ws}/{slug}/pullrequests/{id}` with `{ description }`.
  - `Projects.prEdit(task, p, pr: number, body: string): Promise<void>`, routed like `prCreate`.

- [ ] **Step 1: Write the failing tests**

- The fake `gh` and `glab` record their argv and stdin: assert the edit's argv and that the body arrived.
- The Bitbucket fake API asserts a `PUT` with `description`.

- [ ] **Step 2: Run them to see them fail**

Run: `npx vitest run packages/shared/test/forges.test.ts packages/core/test/projects-forges.test.ts`
Expected: FAIL, because `prEdit` is not a function.

- [ ] **Step 3: Implement**

Pass the body through `execFile` input or an argv element, never a shell. Bitbucket takes the same vault token path
as `prCreate`.

- [ ] **Step 4: Run them to see them pass**

Same command. Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add packages
git commit -m "feat(forges): edit a pull request's description"
```

---

### Task 7: Ship across repositories

**Files:**
- Modify: `packages/core/src/projects/workflow.ts`: `shipNode`, `failed` (stop on a partial merge), `move` (`allRemote`),
  `cardAnswered` / the card summary.
- Modify: `packages/core/src/locales/{en,ru}.ts`
- Test: `packages/core/test/project-workflow.test.ts`

**Interfaces:**
- Consumes: `perRepo`, `changed`, `repoView`, `prEdit`, `commit` with `repos` (Tasks 5–6); `allRemote` (Task 1).
- Produces:
  - `Outcome.stop?: true`: `failed()` stops and asks instead of sending the task to rework.
  - For a multi-repository task, `flow.prs[path]` and `flow.merged`, plus `JobRun.links` with one entry per PR,
    labelled `"<path>: <reviewLabel>"`.

**Behaviour.** A single-repository project keeps today's exact path: `task.repos` is absent, so use the existing code
unchanged. For multi-repository tasks:

1. commit, through `projects.commit`;
2. `targets = (await projects.changed(task, p)).filter(r => !flow.merged?.includes(r.path))`; none means "nothing to
   ship", and the node passes;
3. for each target with a remote and `pr` on: push, then `prCreate` into `r.baseBranch`, kept in `flow.prs[path]`;
4. when two or more PRs are open, `prEdit` each body to add
   `Together with: <path>: <label> <url>, …` (the other PRs, English: it is for reviewers);
5. with `waitCi`, wait for every PR; the first red one fails the node, the summary is
   `t("workflow.ship.repoCi", { repo, summary })`, and the task goes to rework as today;
6. with `merge`, in `p.repos` order:
   - a PR merges at the head that passed;
   - a target without a remote merges locally into its base;
   - after each merge, `flow.merged.push(path)`;
   - a merge error after at least one merge ends the node failed with `stop: true` and the summary
     `t("workflow.ship.partial", { merged, left, why })`;
   - a merge error with nothing merged fails as today;
7. after a full merge, `deleteRemote` and `removeWorktree` per repository, as today;
8. step summaries read like `api: MR !12 ✓ · web: PR #41 ●`.

Further rules:
- `pr`/`waitCi` on while no target has a remote: the node fails with `workflow.ship.noRemoteRepos`.
- The tainted card's `what` lists each target: `t("workflow.ship.cardRepo", { repo, what })`.
- `move()` uses `allRemote(p)` where it checked `p.remote`.

Locale keys (en / ru):
- `workflow.ship.repoCi`: "{repo}: {summary}" / "{repo}: {summary}"
- `workflow.ship.partial`: "Merged: {merged}. Not merged: {left} — {why}" / "Слито: {merged}. Не слито: {left} — {why}"
- `workflow.ship.noRemoteRepos`: "None of the changed repositories has a remote to open a pull request on" / "Ни у
  одного изменённого репозитория нет remote, чтобы открыть PR"
- `workflow.ship.cardRepo`: "{repo}: {what}" / "{repo}: {what}"
- `workflow.ship.nothingChanged`: "Nothing changed in any repository" / "Ни в одном репозитории ничего не изменилось"

- [ ] **Step 1: Write the failing tests**

Set up a two-repository project (`api`, `web`) with bare origins, the fake `gh` and the fake brain, using the
existing helpers in this file.

```ts
it("ships only the changed repository: one PR, CI, merge", async () => { /* coder edits web only → flow.prs has "web" only; api untouched; done */ });
it("two repositories: two PRs that name each other, merged api before web", async () => {
  // fake gh records merge order and edited bodies
  expect(ghLog.merges).toEqual(["api", "web"]);
  expect(ghLog.bodies["api"]).toContain("web: PR #");
});
it("a changed repository without a remote merges locally next to a PR in the other", async () => { /* Review Focus 3 */ });
it("a merge that fails after api merged stops and says what is where; retry merges only web", async () => {
  // fake gh refuses web's merge once
  expect(task.status).toBe("waiting_input");
  expect(flow.jobs.ship.summary).toMatch(/api/);
  expect(flow.merged).toEqual(["api"]);
  await engine.act(task.id, "retry", { node: "ship" });
  expect(ghLog.merges).toEqual(["api", "web"]); // api not merged twice, api not pushed again
});
it("red CI in web goes back to the coder with the repository named", async () => { /* rework message contains "web:" */ });
it("the tainted card names each repository", async () => { /* approval summary contains "api:" and "web:" */ });
```

- [ ] **Step 2: Run them to see them fail**

Run: `npx vitest run packages/core/test/project-workflow.test.ts`
Expected: the new tests FAIL, and the old ones pass.

- [ ] **Step 3: Implement**

Put the multi-repository path in its own private method, `shipRepos(taskId, n, attempt, o, steps, set)`, called from
`shipNode` right after the tainted-card check when `task.repos?.length`. The single-repository body stays as it is.

- [ ] **Step 4: Run the workflow suites to see them pass**

Run: `npx vitest run packages/core/test/project-workflow.test.ts packages/core/test/projects-forges.test.ts packages/core/test/i18n.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add packages/core
git commit -m "feat(workflows): ship delivers each changed repository, in the project's order"
```

---

### Task 8: Runner, prompt and agent tools

**Files:**
- Modify: `packages/core/src/runner.ts`. In the project-task start: `refreshRepos`, then `prepareWorktree`, and store
  `repos`. In `projectPrompt`: `repos` and `loose`.
- Modify: `packages/core/src/prompt.ts` (the `## Project` block)
- Modify: `packages/core/src/projects/tools.ts`: `project_create` / `project_check` (`kind: "repos"`), `project_update`
  (`repos`, `rescan`), `project_info`, `project_commit` (per-repository result)
- Test: `packages/core/test/project-tools.test.ts`, `packages/core/test/project-tasks.test.ts`

**Interfaces:**
- Consumes: Tasks 4, 5 and 7.
- Produces:
  - Prompt context `project.repos?: Array<{ path: string; base: string }>` and `project.loose?: string[]`. The block
    lists them and says: "Your workspace holds one worktree per repository, all on your branch. Commit with
    project_commit: it commits each changed repository. Loose files at the project's path are not in your workspace
    and are not changed by tasks."
  - `project_update` input gains `repos?: string[]` (the merge order; not guarded) and `rescan?: boolean`.
    - `rescan` scans and adds a guarded change "repos switch" to the card, listing what it found, unless `asked`
      quotes the person.
    - On yes, it applies `setRepos(id, found, { switch: true })`.
  - `project_commit` text names the repositories it committed in.
  - `project_info` lists repositories (path, base, remote, forge) and the loose files.

- [ ] **Step 1: Write the failing tests**

```ts
it("a task started before a repository was added keeps its list; the next task gets the new one", async () => {
  // Review Focus 5: start task A (repos [a,b]); add outside/c; start task B
  expect(store.getTask(a.id)!.repos).toEqual(["a", "b"]);
  expect(store.getTask(b.id)!.repos).toEqual(["a", "b", "c"]);
});
it("project_update repos reorders without a card; rescan asks on a card", async () => { /* approvals.list() has one card after rescan; none after repos */ });
it("the Project block lists the repositories and the loose files", () => { /* buildPrompt(...) contains "- api (base main)" and "notes.txt" */ });
```

- [ ] **Step 2: Run them to see them fail**

Run: `npx vitest run packages/core/test/project-tools.test.ts packages/core/test/project-tasks.test.ts`
Expected: FAIL.

- [ ] **Step 3: Implement**

Tool descriptions stay English and short. `project_update`'s description gains one line each for `repos` and
`rescan`.

- [ ] **Step 4: Run them to see them pass**

Same command, plus `npx vitest run packages/core/test/prompt*.test.ts`. Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add packages/core
git commit -m "feat(core): tasks, prompts and tools for projects of many repositories"
```

---

### Task 9: API and web

**Files:**
- Modify: `packages/core/src/server/api.ts`:
  - `GET /api/projects/:id/info` adds `repos: Array<{ path, detected }>` for multi-repository projects;
  - `PATCH /api/projects/:id` with `repos` calls `setRepos`;
  - new `POST /api/projects/:id/rescan` returns `{ repos, loose }` and changes nothing;
  - new `POST /api/projects/:id/repos { order, switch }` calls `setRepos` (the person's own action, no card).
- Modify: `packages/web/src/pages/projects/AddProjectSheet.tsx` (the `repos` kind: list, order, add)
- Modify: `packages/web/src/pages/projects/ProjectInfoPanel.tsx`:
  - a "Repositories" section with drag to reorder and "merged in this order";
  - loose files ("not changed by tasks");
  - for a single-repository project, a quiet "Several repositories here?" link that runs rescan and shows the found
    list with a confirm button.
- Modify: `packages/web/src/pages/projects/workflows/NodeInspector.tsx`: ship rows per repository from
  `flow.prs` / `flow.merged` / the job's links, with a partial merge in red.
- Modify: `packages/web/src/i18n/{en,ru}` and `packages/web/src/demo/projects.ts` (one demo multi-repository project)
- Test: `packages/core/test/projects-api.test.ts`; web `npm run build`; a live check in the browser

**Interfaces:**
- Consumes: Tasks 4, 5 and 7.

- [ ] **Step 1: Write the failing API tests**

```ts
it("rescan reports without changing; repos reorders; info lists each repository", async () => {
  const r = await post(`/api/projects/${id}/rescan`);
  expect(r.repos.map((x: { path: string }) => x.path)).toEqual(["a", "b"]);
  await post(`/api/projects/${id}/repos`, { order: ["b", "a"] });
  expect((await get(`/api/projects/${id}`)).repos.map((x: { path: string }) => x.path)).toEqual(["b", "a"]);
  expect((await get(`/api/projects/${id}/info`)).repos).toHaveLength(2);
});
```

- [ ] **Step 2: Run it to see it fail**

Run: `npx vitest run packages/core/test/projects-api.test.ts`
Expected: FAIL with 404 on `/rescan`.

- [ ] **Step 3: Implement the routes, then the web parts**

The Graphite look and minimalism come first: a single-repository project's Info panel gains only the one quiet link.

- [ ] **Step 4: Verify**

Run: `npx vitest run packages/core/test/projects-api.test.ts && npm run build && npm run typecheck`
Expected: PASS, and the build succeeds.

Then do a live check against a throwaway hub, following the memory note "Live check: throwaway hub + real browser":
add a temp folder with two repositories, reorder them in Info, start a task, and see two PR rows on ship with the fake
`gh`. Take a screenshot as proof. Stop the hub and delete its data directory.

- [ ] **Step 5: Commit**

```bash
git add packages
git commit -m "feat(web): projects of many repositories in the Info panel, the add sheet and ship"
```

---

### Task 10: Docs and the whole suite

**Files:**
- Modify: `docs/guide/{en,ru}/projects.md`: a section on a folder of repositories (adding one, merge order, rescan,
  loose files, what a task's workspace holds). Remove any "one repository only" lines.
- Modify: `docs/guide/{en,ru}/workflows.md`: ship across repositories (PRs that name each other, CI for all, merge
  order, partial merge stops, retry), and other computers need every repository's remote.
- Test: the whole suite.

- [ ] **Step 1: Write both languages' pages**

Follow `docs/guide/README.md` for the format.

- [ ] **Step 2: Run everything**

Run: `npm run typecheck && npm test`
Expected: PASS, with no new failures. If something unrelated fails, name it in the report.

- [ ] **Step 3: Commit**

```bash
git add docs
git commit -m "docs: projects of many repositories"
```
