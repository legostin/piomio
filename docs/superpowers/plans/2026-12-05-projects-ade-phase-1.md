# Projects (ADE), phase 1: projects, worktrees, live terminals — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A Projects tab where a git repo on one of the person's computers gets tasks that each run the real interactive `claude` in their own branch + worktree, shown as a live terminal and as the task's chat, with shell tabs beside it.

**Architecture:** A Go helper `piomio-pty` owns every PTY on a computer (survives hub/node restarts). The hub drives it directly on its own computer and through new node RPCs (`pty.*`, `repo.*`, `sandbox.run`) on paired ones; a per-terminal WebSocket relays bytes to xterm.js. A project task is an ordinary `Task` with `projectId/branch/worktree/terminalId`; when it runs on a Claude Code brain the runner opens an interactive CLI session instead of a headless turn, and Claude Code hooks (`piomio-hook`) report status, ask for approvals through the existing native-permission path, and ship transcript lines that become the task chat and spend.

**Tech Stack:** Node 24 TypeScript (type stripping), vitest, Go (`github.com/creack/pty`), `@anthropic-ai/sandbox-runtime`, React + `@xterm/xterm`, SQLite (`node:sqlite`).

**Spec:** `docs/superpowers/specs/2026-12-05-projects-ade-design.md` (phase 1 of "Phases"; the "Security answers" and "Calls made while writing" sections bind this plan).

## Global Constraints

- Node ≥ 24 runs `.ts` directly: local imports end in `.ts`; only erasable syntax (no enums, parameter properties, namespaces); `import type` for types.
- Contracts change only in `packages/shared/src/types.ts`, `packages/shared/src/manifest.ts`, `packages/plugin-sdk/src/types.ts`; every new field is optional.
- Every user-facing string goes through catalogs: core `packages/core/src/locales/{en,ru}.ts`, web `packages/web/src/i18n` (en + ru); `packages/core/test/i18n.test.ts` must stay green. Text for the model (tool descriptions, prompts, hook answers) is English, not translated.
- Secrets never in settings, env files, prompts or files the hub writes into a worktree.
- Interface law: every action in the tab has a tool callable from a chat; "New project" / "New task" open an agent chat with the request typed in.
- Agent CLI sessions get the same sandbox (`confinement()` + `sandboxSettings()`), egress proxy env and approvals as headless ones. Only the person opens shell tabs, only on a computer with commands on (`policy.exec.enabled` on nodes, new setting `hubCommands` on the hub's computer, default `false`).
- Project commands (`setup` in this phase) run under `sandboxRun` (write: worktree + temp; network only via the hub's egress proxy) and only after the person approved that exact list on a card.
- The agent's sandbox never writes the main repo's `.git`; only the hub runs `git` that writes (`project_commit`, worktree add/remove).
- Phase 1 platforms: macOS and Linux. Windows: `piomio-pty` builds but project tasks there are refused with a clear message.
- A project is pinned to a concrete machine id (never "local" stored; resolve the hub's own id via `canonicalMachine`).
- Worktree roots: node `<workspacesRoot>/projects/<projectId>/<taskId>` (excluded from the node's file sync), hub `<dataDir>/worktrees/<projectId>/<taskId>`. Branch `piomio/<slug>-<4 chars of task id>`.
- Tests write temp files only under `tmpdir()`; throwaway hubs and worktrees are removed after checks. A new DB migration breaks the schema-rewind tests (group, team, task-routing, notifications): update their expected version.
- New env var `PIOMIO_PTY_BIN` goes into `.env.example` and `docs/guide/{en,ru}/settings.md`. Docs page `docs/guide/{en,ru}/projects.md` in the same PR.
- Never Docker. Ship through a PR with green `typecheck`, `test`, `site`, `panel-layout`.

## Review Focus

1. **The hub restarts while an agent CLI is mid-turn** → the PTY keeps running; after start the hub reconciles terminals, re-attaches, and the task is still `running` (not "interrupted by restart"). Test in Task 11.
2. **The person has uncommitted changes in the main checkout and two tasks start** → two worktrees, two branches, main checkout byte-identical before/after. Test in Task 8.
3. **A chat message is written to a task while its CLI is mid-turn** → typed once into the PTY; the transcript echo of it does not appear as a second user message. Test in Task 11.
4. **An approval is needed with nobody at the terminal** → PreToolUse waits on the card, task `waiting_approval` then `running`; card expiry answers `deny` with a reason. Test in Task 10.
5. **A paired computer drops while its terminal is open in the UI** → the viewer shows "disconnected", re-attaches when it is back and the scrollback replays; no zombie viewer on the hub. Test in Task 5.

---

### Task 1: The PTY helper `piomio-pty` (Go)

**Files:**
- Create: `packages/pty/go.mod`, `packages/pty/main.go`, `packages/pty/server.go`, `packages/pty/session.go`, `packages/pty/ring.go`, `packages/pty/README.md`
- Test: `packages/pty/server_test.go`, `packages/pty/ring_test.go`

**Interfaces:**
- Produces: `piomio-pty serve --socket <path> --token-file <path>`; JSON lines over a Unix socket. Requests `{"id":n,"method":m,"params":{…}}` → `{"id":n,"result":…}` or `{"id":n,"error":"…"}`. Methods: `hello {token}` → `{version}` (must be first; wrong token closes); `open {sid, argv[], cwd, env{}, cols, rows}` → `{pid}`; `write {sid, data}` (base64); `resize {sid, cols, rows}`; `kill {sid, signal}` (`"INT"|"TERM"|"KILL"`); `list {}` → `[{sid, pid, running, exitCode?}]`; `attach {sid}` → `{scrollback}` (base64, ring default 2 MiB) and from then on events for that sid on this connection; `detach {sid}`. Events (no id): `{"event":"data","sid","data"}`, `{"event":"exit","sid","code"}` (exit is sent to every connection). Exits by itself 10 min after it has no sessions and no connections. `--version` prints the version.

- [ ] **Step 1: Write failing tests** — `TestRingKeepsTail` (write 3 MiB into a 2 MiB ring → `Bytes()` is the last 2 MiB); `TestHelloRequired` (open before hello → connection closed); `TestOpenAttachEcho` (open `/bin/sh -c 'read x; echo got:$x'`, attach, write `"hi\n"`, a `data` event contains `got:hi`, then `exit` with code 0); `TestScrollbackOnReattach` (output before attach is returned in `scrollback`); `TestSurvivesClientClose` (client disconnects, reconnects, `list` still shows the session running).
- [ ] **Step 2: Run** `cd packages/pty && go test ./...` — Expected: FAIL (no package).
- [ ] **Step 3: Implement** with `github.com/creack/pty` (`pty.StartWithSize`), one goroutine per session reading into the ring and fanning out to attached connections; coalesce data events every 16 ms; socket file mode 0600, token compared in constant time. Windows: build with a `session_windows.go` stub that returns `"terminals are not supported on Windows yet"` from `open`.
- [ ] **Step 4: Run** `go test ./...` — Expected: PASS. `GOOS=windows go build ./...` compiles.
- [ ] **Step 5: Commit** `feat(pty): piomio-pty helper owns the computer's terminals`

### Task 2: Build and ship the helper

**Files:**
- Create: `scripts/build-pty.mjs` (copy of `scripts/build-tailnet.mjs`'s shape, `TARGETS` the same, output `packages/pty/bin/<platform>-<arch>/piomio-pty[.exe]`)
- Modify: root `package.json` (`"build:pty"`), `.gitignore` (`packages/pty/bin/`), `packaging/desktop/stage.mjs` (build + copy like tailnet), `packaging/linux/build.mjs` (include it), `.github/workflows/desktop.yml` (codesign the binary on macOS like `piomio-tailnet`), `.github/workflows/release-tags.yml` (watch `packages/pty/**`; upload `piomio-pty-<v>-linux-<x64|arm64>` + `.sig` signed like the tarballs), `.github/workflows/checks.yml` (Go setup + `npm run build:pty` before tests; `go test ./...` in `packages/pty`), `packages/core/src/config.ts` (`ptyBin`: `PIOMIO_PTY_BIN` else `packages/pty/bin/<platform>-<arch>/piomio-pty`), `.env.example`, `docs/guide/{en,ru}/settings.md`
- Test: `packages/core/test/desktop-packaging.test.ts` (extend)

**Interfaces:**
- Produces: `Config.ptyBin: string`; release assets `piomio-pty-<version>-linux-<arch>` and `.sig`.

- [ ] **Step 1: Failing test** in `desktop-packaging.test.ts`: `"stages piomio-pty for every target"` — the staged file list contains `packages/pty/bin/<target>/piomio-pty` for each desktop target, and the Linux build list contains it for linux targets.
- [ ] **Step 2: Run** `npx vitest run packages/core/test/desktop-packaging.test.ts` — Expected: FAIL.
- [ ] **Step 3: Implement** the script, packaging lines, workflow steps and `config.ptyBin`.
- [ ] **Step 4: Run** the test (PASS) and `npm run build:pty` (binary exists, `--version` prints).
- [ ] **Step 5: Commit** `build: ship piomio-pty with the desktop app, the Linux hub and release assets`

### Task 3: `PtyClient` in shared, and minisign for nodes

**Files:**
- Create: `packages/shared/src/pty.ts`
- Move: `packages/core/src/minisign.ts` → `packages/shared/src/minisign.ts` (core keeps a re-export file so imports stay valid)
- Test: `packages/shared/test/pty.test.ts`

**Interfaces:**
- Consumes: the helper protocol (Task 1).
- Produces:
  ```ts
  export interface PtyOpen { sid: string; argv: string[]; cwd: string; env: Record<string, string>; cols: number; rows: number }
  export interface PtyInfo { sid: string; pid: number; running: boolean; exitCode?: number }
  export class PtyClient {
    static connect(o: { bin: string; socket: string; tokenFile: string; startTimeoutMs?: number }): Promise<PtyClient>
    open(o: PtyOpen): Promise<{ pid: number }>
    write(sid: string, data: Uint8Array): Promise<void>
    resize(sid: string, cols: number, rows: number): Promise<void>
    kill(sid: string, signal?: "INT" | "TERM" | "KILL"): Promise<void>
    list(): Promise<PtyInfo[]>
    attach(sid: string): Promise<Uint8Array>
    detach(sid: string): Promise<void>
    onData(fn: (sid: string, data: Uint8Array) => void): () => void
    onExit(fn: (sid: string, code: number) => void): () => void
    close(): void
  }
  ```
  `connect` writes a fresh token file (0600) only when it starts the helper (detached, `stdio: "ignore"`, `unref()`), else reads the existing one; it reconnects once if the socket is stale.

- [ ] **Step 1: Failing tests** (skip the file when the binary for this platform is missing, but CI builds it): `"starts the helper and echoes"`, `"a second client sees the first client's session"`, `"close() leaves sessions running"`.
- [ ] **Step 2: Run** `npx vitest run packages/shared/test/pty.test.ts` — Expected: FAIL.
- [ ] **Step 3: Implement**; move minisign and update its importers.
- [ ] **Step 4: Run** the test and `npm run typecheck` — PASS.
- [ ] **Step 5: Commit** `feat(shared): PtyClient for piomio-pty; minisign moves to shared`

### Task 4: Terminals on paired computers (node)

**Files:**
- Create: `packages/node/src/terminals.ts`, `packages/node/src/pty-binary.ts`
- Modify: `packages/node/src/service.ts` (register handlers), `packages/node/src/daemon.ts` (exclude `<workspacesRoot>/projects/` from the file sync roots), `packages/node/src/info.ts` (`MachineInfo.terminals: boolean`)
- Modify: `packages/shared/src/types.ts` (`MachineInfo.terminals?: boolean`)
- Test: `packages/node/test/terminals.test.ts`

**Interfaces:**
- Consumes: `PtyClient` (Task 3).
- Produces node RPCs: `pty.open {sid, kind: "agent" | "shell", argv, cwd, env, cols, rows}` → `{pid}`; `pty.write {sid, data}`; `pty.resize {sid, cols, rows}`; `pty.kill {sid}`; `pty.list` → `PtyInfo[]`; `pty.attach {sid}` → `{scrollback}`; `pty.detach {sid}`; notifications to the hub `pty.data {sid, data}` (only for attached sids), `pty.exit {sid, code}`. `kind: "shell"` requires `policy.exec.enabled`; every `cwd` must pass `resolveAllowedPath` against `allowedDirs` plus `<workspacesRoot>/projects`.
- `ensurePtyBinary(o: { version: string; dir: string; fetch?: typeof fetch }): Promise<string>` — the desktop app's bundled binary when `PIOMIO_DESKTOP_APP` is set, else `<stateDir>/bin/piomio-pty-<version>` downloaded from the GitHub release of `version` and checked with `verifyFile` (shared minisign) before `chmod 755`.

- [ ] **Step 1: Failing tests**: `"shell needs commands on"` (exec off → `pty.open` kind shell rejects); `"cwd outside allowed dirs is refused"`; `"data flows only while attached"`; `"a bad signature is refused and the file removed"` (fake fetch).
- [ ] **Step 2: Run** `npx vitest run packages/node/test/terminals.test.ts` — Expected: FAIL.
- [ ] **Step 3: Implement**.
- [ ] **Step 4: Run** — PASS.
- [ ] **Step 5: Commit** `feat(node): terminals and the pty helper on paired computers`

### Task 5: `Terminals` in core and `/api/terminal/:id`

**Files:**
- Create: `packages/core/src/terminals.ts`
- Modify: `packages/core/src/db.ts` (migration: `create table terminals(id text primary key, machine text not null, kind text not null, task_id text, project_id text, title text not null, status text not null, exit_code integer, cli_session text, created_at text not null, updated_at text not null)`), `packages/core/src/bus.ts` (`terminal.updated`), `packages/core/src/machines.ts` (route `pty.data` / `pty.exit` notifications to `Terminals`), `packages/core/src/server/api.ts` (WS route), `packages/core/src/app.ts` (construct, `reconcile()` at start), `packages/core/src/settings.ts` + `tools/hub-tools.ts` (`hubCommands` setting; `hub_machine_commands` for the hub's own computer toggles it with the same card)
- Modify: `packages/shared/src/types.ts` (`TerminalInfo`)
- Test: `packages/core/test/terminals.test.ts`, the four schema-rewind tests

**Interfaces:**
- Consumes: `PtyClient`, node `pty.*`.
- Produces:
  ```ts
  export interface TerminalInfo { id: string; machine: string; kind: "agent" | "shell"; taskId?: string; projectId?: string; title: string; status: "running" | "exited" | "unreachable"; exitCode?: number; createdAt: string; updatedAt: string }
  export class Terminals {
    open(o: { machine: string; kind: "agent" | "shell"; argv: string[]; cwd: string; env: Record<string, string>; title: string; taskId?: string; projectId?: string; cols?: number; rows?: number }): Promise<TerminalInfo>
    write(id: string, data: Uint8Array): Promise<void>
    type(id: string, text: string): Promise<void>   // bracketed paste + "\r"
    resize(id: string, cols: number, rows: number): Promise<void>
    kill(id: string): Promise<void>
    attach(id: string, viewer: { send(data: Uint8Array): void; state(s: TerminalInfo["status"]): void }): Promise<() => void>
    list(f?: { taskId?: string; projectId?: string }): TerminalInfo[]
    setCliSession(id: string, cliSession: string): void
    reconcile(): Promise<void>
  }
  ```
  WS `/api/terminal/:id`: auth as `/api/ws` plus a person's session (agent tokens refused); server → client binary frames (output) and JSON text frames `{type:"state",status}`; client → server `{type:"input",data}` (base64) and `{type:"resize",cols,rows}`. Several viewers; size = last viewer that sent input or resize. Shell terminals: `open` refuses unless commands are on for that computer.

- [ ] **Step 1: Failing tests** (fake `PtyClient` + fake machine link): `"opens on the hub's own computer through the helper"`, `"opens on a node through pty.open"`, `"shell refused while commands are off"`, `"viewer gets scrollback then live data"`, `"node disconnect marks unreachable and the viewer is told; reattach replays"` (Review Focus 5), `"reconcile marks a vanished PTY exited"`.
- [ ] **Step 2: Run** `npx vitest run packages/core/test/terminals.test.ts` — FAIL.
- [ ] **Step 3: Implement**; bump the schema-rewind tests' expected version.
- [ ] **Step 4: Run** the file, the four rewind tests and `npm run typecheck` — PASS.
- [ ] **Step 5: Commit** `feat(core): terminals relayed to the UI per viewer`

### Task 6: Terminal view in the web UI

**Files:**
- Create: `packages/web/src/components/Terminal.tsx`, `packages/web/src/state/terminal-socket.ts`
- Modify: `packages/web/package.json` (`@xterm/xterm`, `@xterm/addon-fit`, `@xterm/addon-web-links`), web i18n catalogs
- Test: `packages/web/src/state/terminal-socket.test.ts`

**Interfaces:**
- Produces: `<Terminal terminalId={string} readOnly?={boolean} />` (fits its box, Graphite colours from CSS variables, reconnects with backoff, shows a thin line "Disconnected — reconnecting…" while `unreachable`); `openTerminalSocket(id, handlers: { data(b: Uint8Array): void; state(s: string): void }): { input(text: string): void; resize(c: number, r: number): void; close(): void }`.

- [ ] **Step 1: Failing test**: `"sends input as base64 JSON and resize as JSON; binary frames reach data()"` with a mock WebSocket.
- [ ] **Step 2: Run** `npx vitest run packages/web/src/state/terminal-socket.test.ts` — FAIL.
- [ ] **Step 3: Implement**.
- [ ] **Step 4: Run** — PASS; `npm run build` succeeds.
- [ ] **Step 5: Commit** `feat(web): live terminal view`

### Task 7: `sandboxRun` for project commands

**Files:**
- Create: `packages/shared/src/sandbox-run.ts`
- Modify: `packages/shared/package.json` (`@anthropic-ai/sandbox-runtime`), `packages/node/src/service.ts` (`sandbox.run` RPC), `scripts/build-node-bundle.mjs` if the dependency needs marking
- Test: `packages/shared/test/sandbox-run.test.ts`

**Interfaces:**
- Produces:
  ```ts
  export interface SandboxRunSpec { command: string; cwd: string; allowWrite: string[]; denyRead: string[]; proxy?: string; timeoutMs: number; env?: Record<string, string> }
  export function sandboxRun(spec: SandboxRunSpec): Promise<{ code: number; output: string; timedOut: boolean; violations: string[] }>
  ```
  Uses `SandboxManager.initialize` once per process (filesystem from the spec, `network.parentProxy = spec.proxy`, `allowedDomains: ["*"]` so the hub's egress proxy decides hosts) and `wrapWithSandbox(command, undefined, undefined, { commandId })`; output capped at 1 MiB; never falls back to running unsandboxed (sandbox unavailable → throws `"sandbox unavailable: …"`). Node RPC `sandbox.run` = the same spec, `cwd` checked like `pty.open`.

- [ ] **Step 1: Spike step (no commit):** confirm on this Mac that `wrapWithSandbox` with a `parentProxy` reaches the network only through it and that writes outside `allowWrite` fail; note the exact config keys used in the file's header comment.
- [ ] **Step 2: Failing tests** (macOS and Linux only): `"writes inside cwd"`, `"write outside is denied and reported"`, `"times out and kills the tree"`, `"no sandbox → throws, never runs"` (simulate unavailable).
- [ ] **Step 3: Run** `npx vitest run packages/shared/test/sandbox-run.test.ts` — FAIL.
- [ ] **Step 4: Implement**; run — PASS.
- [ ] **Step 5: Commit** `feat(shared): sandboxed runner for project commands`

### Task 8: Projects, repo operations and worktrees

**Files:**
- Create: `packages/shared/src/repo.ts`, `packages/core/src/projects/store.ts`, `packages/core/src/projects/worktrees.ts`, `packages/core/src/projects/index.ts`
- Modify: `packages/shared/src/types.ts` (`Project`), `packages/core/src/db.ts` (migration `projects`), `packages/core/src/bus.ts` (`project.updated`), `packages/node/src/service.ts` (`repo.*` RPCs), `packages/core/src/app.ts`
- Test: `packages/shared/test/repo.test.ts`, `packages/core/test/projects.test.ts`

**Interfaces:**
- Produces:
  ```ts
  export interface Project { id: string; name: string; machine: string; path: string; baseBranch: string; remote: boolean; setup: string[]; setupApproved?: string; run: Record<string, string>; instructions?: string; lead?: string; agents?: string[]; maxParallel: number; createdAt: string; updatedAt: string }
  // shared/src/repo.ts — git through execFile, never a shell
  export function repoDetect(path: string): Promise<{ root: string; baseBranch: string; remote: boolean; dirty: boolean }>
  export function worktreeAdd(o: { repo: string; path: string; branch: string; base: string }): Promise<void>
  export function worktreeRemove(o: { repo: string; path: string; branch: string; deleteBranch: boolean }): Promise<void>
  export function repoCommit(o: { worktree: string; message: string; files?: string[] }): Promise<{ commit: string } | { nothing: true }>
  export function repoStatus(worktree: string): Promise<{ files: Array<{ path: string; status: string }>; ahead: number }>
  // core
  export class Projects {
    create(o: { name: string; machine: string; path: string }): Promise<Project>
    update(id: string, patch: Partial<Pick<Project, "name" | "setup" | "run" | "instructions" | "lead" | "agents" | "maxParallel">>): Project
    approveSetup(id: string): Project          // stores setupApproved = sha256 of the setup list
    get(id: string): Project | undefined
    list(): Project[]
    prepareWorktree(task: Task, p: Project): Promise<{ worktree: string; branch: string; setupOutput?: string }>
    removeWorktree(task: Task, o: { deleteBranch: boolean }): Promise<void>
    commit(task: Task, message: string, files?: string[]): Promise<{ commit: string } | { nothing: true }>
  }
  ```
  Node RPCs `repo.detect | repo.worktreeAdd | repo.worktreeRemove | repo.commit | repo.status` call the shared functions after path checks. `prepareWorktree` runs `setup` through `sandboxRun` (local) or `sandbox.run` (node) only when `setupApproved` matches the current list's hash, else skips it and returns a note. `baseBranch` = `origin/HEAD`'s branch when there is a remote, else the current branch.

- [ ] **Step 1: Failing tests** with a real temp repo: `"detects base branch and dirty"`, `"two worktrees from one repo, main checkout untouched"` (main has an uncommitted file; after two `worktreeAdd`, `git status --porcelain` of main is identical — Review Focus 2), `"commit in a worktree lands on its branch only"`, `"remove deletes folder and merged branch"`; core: `"create refuses a non-repo and folders agent-folders refuses"`, `"setup runs only when approved and only sandboxed"` (fake runner), `"Project pinned to a machine id, not local"`.
- [ ] **Step 2: Run** `npx vitest run packages/shared/test/repo.test.ts packages/core/test/projects.test.ts` — FAIL.
- [ ] **Step 3: Implement**; migration + rewind tests' version.
- [ ] **Step 4: Run** — PASS.
- [ ] **Step 5: Commit** `feat(core): projects, worktrees and sandboxed setup`

### Task 9: Project tasks and the agents' tools

**Files:**
- Create: `packages/core/src/projects/tools.ts`
- Modify: `packages/shared/src/types.ts` (`Task.projectId?`, `Task.branch?`, `Task.worktree?`, `Task.terminalId?`), `packages/core/src/db.ts` (columns), `packages/core/src/store.ts` (`taskFrom`, `createTask`, `updateTask` with the new fields), `packages/core/src/tools/core-tools.ts` (`task_delegate` gets `project`), `packages/core/src/tools/hub-tools.ts` (`project_create` and the setup card in `OWN_CARD`), `packages/core/src/prompt.ts` (a "Project" block: name, branch, base, worktree, instructions, "commit with project_commit; never run git commit yourself"), `packages/core/src/runner.ts` (project tasks: `prepareWorktree` before the first turn; `cwd` = worktree for headless brains; at most `maxParallel` running per project, the rest `queued` with a reason; cleanup on cancel/archive)
- Test: `packages/core/test/project-tasks.test.ts`

**Interfaces:**
- Consumes: `Projects` (Task 8).
- Produces tools (model-facing English descriptions): `project_create {name, path, machine?}` (card: repo, computer, detected base branch; on yes creates), `project_update {project, …fields}` (a changed `setup` asks on a card before `setupApproved` changes), `project_list {}`, `project_task_create {project, goal, title?, agent?}` (also `task_delegate {project}`), `project_commit {message, files?}` (only from a project task's own session). Projects are listed in dialogs' prompt so "в Piomio сделай…" resolves by name.

- [ ] **Step 1: Failing tests** (fake brain): `"task_delegate with project creates a project task with branch and worktree"`, `"headless brain runs with cwd in the worktree"`, `"maxParallel queues the rest and starts them as others end"`, `"cancel removes the worktree and keeps an unmerged branch"`, `"project_commit refuses outside a project task"`, `"Windows computer → clear refusal"`.
- [ ] **Step 2: Run** `npx vitest run packages/core/test/project-tasks.test.ts` — FAIL.
- [ ] **Step 3: Implement**.
- [ ] **Step 4: Run** it, `dispatch.test.ts`, `errands.test.ts` and `npm run typecheck` — PASS.
- [ ] **Step 5: Commit** `feat(core): project tasks in their own worktrees, created from any chat`

### Task 10: Claude Code in a terminal, and its hooks

**Files:**
- Create: `packages/brains-cli/src/claude-interactive.ts`, `packages/mcp-bridge/src/hook.ts`, `packages/core/src/projects/cli-hooks.ts`
- Modify: `packages/core/src/tools/native-permission.ts` (extract `decideForSession(session: SessionRow, toolName: string, input: unknown): Promise<{ behavior: "allow" | "deny"; message?: string }>` used by both the tool and the hook), `packages/core/src/server/api.ts` (`POST /api/cli-hook`, Bearer session token via `store.sessionByToken`), `packages/node/src/terminals.ts` (`pty.openAgent`)
- Test: `packages/brains-cli/test/claude-interactive.test.ts`, `packages/core/test/cli-hooks.test.ts`

**Interfaces:**
- Produces:
  ```ts
  export interface InteractiveLaunch { sessionId: string; stateDir: string; claudePath: string; workspace: string; mcp: BrainSessionOptions["mcp"]; systemPrompt: string; hookCommand: string[]; model?: string; effort?: string; env: Record<string, string>; confine?: BrainSessionOptions["confine"]; firstPrompt?: string; resumeCliSession?: string }
  export function claudeInteractiveLaunch(o: InteractiveLaunch): { argv: string[]; env: Record<string, string>; cwd: string }
  export type TranscriptEntry =
    | { kind: "user"; uuid: string; text: string }
    | { kind: "assistant"; uuid: string; text: string; model?: string; usage?: { input: number; output: number; cacheRead: number; cacheWrite: number } }
    | { kind: "tool"; uuid: string; id: string; name: string; input: unknown }
    | { kind: "tool_result"; uuid: string; id: string; text: string; isError: boolean }
  export function parseClaudeTranscriptLine(line: string): TranscriptEntry[]
  export class CliHooks { handle(token: string, body: { event: string; input: Record<string, unknown>; transcript?: string[] }): Promise<unknown> }
  ```
  `claudeInteractiveLaunch` writes into `<stateDir>/sessions/<sessionId>`: `mcp.json`, `prompt.md`, `settings.json` = `sandboxSettings(confine)` + `hooks` for `SessionStart, UserPromptSubmit, PreToolUse (matcher "*", timeout 3600), PostToolUse, Notification, Stop, SessionEnd`, each `hookCommand + [event]`; argv `claude --settings … --mcp-config … --strict-mcp-config --append-system-prompt-file … [--model] [--effort] [--resume <cli session>] [firstPrompt]`; env as headless Claude Code (`DISABLE_AUTOUPDATER`, `DISABLE_TELEMETRY`, proxy env) plus `PIOMIO_URL`, `PIOMIO_TOKEN_FILE`.
  Node RPC `pty.openAgent {sid, launch: Omit<InteractiveLaunch, "stateDir" | "claudePath" | "hookCommand">, cols, rows}` → `{pid}`: the node fills its own state dir, `claude` path and bundled `piomio-hook`, writes the session folder and opens the PTY with kind `"agent"` (no `exec.enabled` needed: it is the same brain the node already runs headless).
  `piomio-hook <event>`: reads stdin JSON, ships transcript lines after the offset kept in `<session dir>/transcript.offset`, POSTs `{event, input, transcript}`, prints the hub's answer (PreToolUse → `{"hookSpecificOutput":{"hookEventName":"PreToolUse","permissionDecision":"allow"|"deny","permissionDecisionReason":…}}`), exit 0; hub unreachable → PreToolUse prints `deny` with the reason, others print nothing.
  `CliHooks`: `SessionStart` → `Terminals.setCliSession`; `UserPromptSubmit` → task `running`; `PreToolUse` → `decideForSession` (task `waiting_approval` while a card waits); `Notification` → `waiting_input` with the CLI's message as `question`; `Stop` → `waiting_input` with question "turn ended" (key `project.turnEnded`), starter told as for task questions; transcript entries → messages in the task conversation (assistant text, tool steps as the headless chat shows them) and `recordSpend` per assistant entry with usage.

- [ ] **Step 1: Failing tests**: `"argv and settings carry sandbox, hooks, mcp and prompt"`, `"parses a real transcript sample"` (fixture `packages/brains-cli/test/fixtures/claude-transcript.jsonl` copied from a real session, scrubbed), `"PreToolUse goes through the same decision as native_permission"`, `"card expiry answers deny with a reason"` (Review Focus 4), `"Stop marks the task waiting with the turn-ended question"`, `"transcript usage records spend once per entry"` (resending the same uuid does not double), `"bad token → 401"`.
- [ ] **Step 2: Run** `npx vitest run packages/brains-cli/test/claude-interactive.test.ts packages/core/test/cli-hooks.test.ts` — FAIL.
- [ ] **Step 3: Implement**.
- [ ] **Step 4: Run** — PASS; `native-permission` tests still pass.
- [ ] **Step 5: Commit** `feat: Claude Code runs in a terminal, its hooks report to the hub`

### Task 11: The runner drives project tasks through the terminal

**Files:**
- Modify: `packages/core/src/runner.ts` (in `runTask`: a project task whose chosen brain is `claude-code` on a computer with `MachineInfo.terminals` (or the hub's own) opens an agent terminal via `Terminals.open` / node `pty.openAgent` with `claudeInteractiveLaunch` instead of `runTurn`; the turn's end comes from `CliHooks`; resumed after a restart by `reconcile` — a running PTY is re-adopted, a gone one is restarted with `resumeCliSession`), the input path for task messages (`task_message`, the person's words on the task page) → `Terminals.type` and the input marked delivered; `packages/core/src/projects/cli-hooks.ts` (skip a transcript `user` entry equal to text typed in the last 120 s)
- Test: `packages/core/test/project-terminal.test.ts`

**Interfaces:**
- Consumes: `Terminals` (Task 5), `Projects` (Task 8), `claudeInteractiveLaunch`, `CliHooks` (Task 10).

- [ ] **Step 1: Failing tests** (fake `PtyClient` that records argv and input; hooks posted by the test): `"a project task on claude-code opens an agent terminal in its worktree"`, `"a non-Claude brain runs headless in the worktree"`, `"a chat message mid-turn is typed once and not echoed twice"` (Review Focus 3), `"hub restart re-adopts a running PTY; task stays running"` (Review Focus 1), `"a gone PTY restarts with --resume"`.
- [ ] **Step 2: Run** `npx vitest run packages/core/test/project-terminal.test.ts` — FAIL.
- [ ] **Step 3: Implement**.
- [ ] **Step 4: Run** it plus `dispatch.test.ts`, `brain-wait.test.ts` and `npm run typecheck` — PASS.
- [ ] **Step 5: Commit** `feat(core): project tasks run the real CLI in their terminal`

### Task 12: The Projects tab

**Files:**
- Create: `packages/web/src/pages/projects/ProjectsColumn.tsx` (the side column's list in Projects mode), `packages/web/src/pages/projects/ProjectPage.tsx`, `packages/web/src/pages/projects/ProjectTaskPage.tsx`, `packages/web/src/state/projects.ts`
- Modify: `packages/web/src/components/Layout.tsx` (Rail: a mode button "Projects" above Inbox; in Projects mode the side column shows `ProjectsColumn` instead of the team), `packages/web/src/App.tsx` (routes `/projects`, `/projects/:id`, `/projects/:id/:taskId`), `packages/web/src/state/app.ts` (`project.updated`, `terminal.updated`), `packages/core/src/server/api.ts` (`GET /api/projects`, `GET /api/projects/:id` with tasks and terminals, `POST /api/terminals` for a shell tab `{taskId, command?}`), web i18n
- Test: `packages/web/src/state/projects.test.ts`, `panel-layout` check stays green

**Interfaces:**
- Consumes: `<Terminal>` (Task 6), REST above, events.
- Produces: project page = tasks grouped Needs you / Working / Queued / Done (row: agent, branch, state); "New task" and "New project" open the lead's (else default agent's) chat with the request typed (`agentDrafts`). Task page = tabs **Terminal | Chat** (Chat = the existing task chat component for `task.conversationId`) + shell tabs (`+` → the project's `run` commands or a plain shell; hidden with a one-line hint when commands are off on that computer) + "Open in editor" (desktop app only).

- [ ] **Step 1: Failing test** `"groups tasks by needs-you/working/queued/done"` on `state/projects.ts`.
- [ ] **Step 2: Run** `npx vitest run packages/web/src/state/projects.test.ts` — FAIL.
- [ ] **Step 3: Implement**.
- [ ] **Step 4: Run** it, `npm run build`, and the `panel-layout` check locally — PASS.
- [ ] **Step 5: Commit** `feat(web): the Projects tab`

### Task 13: Docs, live check, cleanup

**Files:**
- Create: `docs/guide/en/projects.md`, `docs/guide/ru/projects.md` (what a project is, how to start one in the chat, terminal/chat, shell tabs and the commands switch, setup approval, what phase 1 does not do yet)
- Modify: `docs/guide/{en,ru}/index.md` (link), `docs/guide/{en,ru}/settings.md` (`PIOMIO_PTY_BIN`, done in Task 2 — check)

- [ ] **Step 1:** Write both pages following `docs/guide/README.md`.
- [ ] **Step 2: Live check** on a throwaway hub (see the memory note "live check: throwaway hub + real browser"): create a project from a chat on a temp git repo, start two tasks, watch both terminals, type into one, write into the other's chat, approve one card, restart the hub mid-turn, confirm Review Focus 1–3 by eye; screenshot the tab.
- [ ] **Step 3:** Stop the hub, delete its data dir, the temp repo and its worktrees; `npm run typecheck && npm test` — green.
- [ ] **Step 4: Commit** `docs: Projects (phase 1)`
