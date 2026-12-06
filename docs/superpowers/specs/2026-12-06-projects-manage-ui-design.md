# Projects: adding and archiving from the interface (design)

Date: 2026-12-06. Builds on Projects (ADE) phase 1 (`docs/superpowers/specs/2026-12-05-projects-ade-design.md`, PR #99).

## Intent

The person manages projects in the chat today: an agent asks where the repository is and creates it with `project_create`
(a card to confirm). They want the same things in the interface as well — "simple, but very high quality UX" — starting
with two they named:

1. **Archive a project**, choosing whether its files go too.
2. **Add an existing repository or folder** to work in. A folder that is not a git repository becomes one (`git init`,
   the person's choice in this conversation).

The interface law (CLAUDE.md) stays: chat first, a form is a second way to the same thing, never the only way. So each
new interface action also exists in the chat, with the same card a chat action shows today.

## Goals

- Add a project in one or two taps from the Projects column: pick a computer, pick a found repository or browse to a
  folder, confirm.
- A folder without git is made a repository on the spot, after the person sees what that means.
- Archive a project from its page or its row in the column, with a choice to also delete what Piomio made for it.
- Archived projects leave the list, sit in a collapsed "Archive" part of the column, and come back with one action.
  Deleting for good is a separate action on an archived project.
- Everything above is also doable in the chat (new or extended `project_*` tools).

## Non-goals (this round)

- A settings screen for a project's setup/run commands, instructions, lead, agents, parallelism: they stay in the chat
  (`project_update`). The page may later grow one; not now.
- The iOS app (it has no Projects tab yet).
- Projects on a remote git host only (clone from a URL). Only folders already on one of the person's computers.
- Touching the person's repository on archive or delete. Ever.

## Anti-goals

- One button that can erase the person's own code. "Files" in archive/delete means only what Piomio made: the task
  worktrees (under the hub's data dir, or a node's workspaces root) and the task branches `piomio/*` of that project.
- A form that does something the chat cannot.
- A cluttered dialog: no fields the person must fill for the common case. Name, base branch, etc. are taken from the folder.

## Constraints

- Contracts: `Project` in `packages/shared/src/types.ts` gains `archived?: boolean` (and `archivedAt?`); the projects
  table gets a column via a migration. A new migration breaks the four schema-rewind tests (group, team, task-routing,
  notifications) — update them as earlier migrations did.
- The projects table is replicated (`MAIN_TABLES`), so archive state follows the leader like any project field.
- Projects on another computer go through node RPCs (`repo.detect`, `repo.worktreeAdd`, …); new ones follow the same
  pattern, and an older node that lacks them gets a clear "update that computer" message, not a crash.
- Folder checks that exist today stay: `agents.folder.wide` (home or wider is refused), `agents.folder.hubData`,
  `agents.folder.computer`; Windows computers are refused for projects (`projects.windows`).
- i18n: every string in en + ru catalogs; model-facing tool text in English.
- Docs: `docs/guide/{en,ru}/projects.md` in the same commit.
- Look: the Graphite design (strict neutral, flat faces) and existing components (`packages/web/src/components/ui`,
  the group/channel archive patterns: menu entry, "in the archive" bar, archived section).

## Approaches considered (picking a folder)

- **A. Path field + computer select.** Simplest, works everywhere, but the person must remember and type paths.
- **B. A folder browser on the chosen computer, with found repositories first.** *Chosen by the person.* One tap in
  the common case; works from a phone and for any paired computer. Needs a directory-listing API on the hub and nodes.
- **C. The OS folder dialog in the desktop app.** Familiar, but only for the hub's own Mac in the desktop app.
  Not built; B covers it.

B includes A: the browser's location line accepts a pasted or typed path.

## The design

### Add a project (interface)

The "+" in the Projects column opens a sheet (a dialog on desktop, a full-height sheet on a phone), not the chat. The
chat route stays: the sheet has a quiet line "or ask in the chat" that does today's `typeInChat`.

```
Add a project
Computer  [ Mac ▾ ]                          ← computers that can hold projects (online, not Windows)
Repositories on Mac                           ← found ones, newest activity first
  ⎇ piomio      ~/claude-projects/open-bot   main
  ⎇ legost.in   ~/sites/legost.in            master
  ⎇ notes       ~/notes                      main     (already a project → shown dimmed, opens it)
Or choose a folder
  ~ / code / ▸                               ← breadcrumb; editable as a path line
  📁 site      📁 tools  ⎇ api  …             ← subfolders; repos marked
                                              [ Add "site" ]
```

- **Found repositories:** the hub asks the chosen computer to look for `.git` under the home folder, at most 3 levels
  deep, skipping heavy or hidden trees (`node_modules`, `Library`, `.cache`, dot-folders other than the repo's own
  `.git`, the hub's data dir), with a time and count cap. Run on demand when the sheet opens for that computer, cached
  for a short while. On macOS the scan also skips the folders the system guards (`~/Desktop`, `~/Documents`,
  `~/Downloads`, iCloud Drive, `~/Library`), so opening the sheet never pops a stack of "allow access" prompts
  *(builder check; my call)*; they stay reachable by browsing, where the system asks once when the person opens one.
  Already-added repositories are marked and open their project instead.
- **Browsing:** lists subfolders of a path on that computer (names only, a flag for "is a git repository", hidden
  folders off). Starts at home. The path line accepts `~/…` and absolute paths.
- **Selecting** a folder shows below it what will happen, checked live through `repo.detect`:
  - a repository: name (folder name, editable inline), base branch → **Add**;
  - not a repository: "Not a git repository yet. Piomio will make it one: `git init` and a first commit of its N files
    (X MB). Your files stay as they are." → **Make it a repository and add**;
  - refused (too wide, hub data, unreachable): the reason in one line, button disabled.
- **After adding**, the sheet closes and the new project opens. No further questions; setup/run commands and the rest
  come later in the chat (the project page's empty state says so with a "Set it up in the chat" link).

### Folders on a paired computer (its allowed folders)

A paired computer decides itself where Piomio may work: `allowedDirs` in its `policy.json`, by default only
`~/piomio-workspace`, and every `repo.*` RPC checks it today. The person's choice (this conversation): a folder outside
it is added **only with the person's explicit permission, given in the interface the way other agent tools ask**
("trust this folder?").

- **A separate, narrow list.** The node's policy gains `projectRepos: string[]`: repositories Piomio's projects may
  use. The `repo.*` RPCs accept a path inside `allowedDirs` **or** inside `projectRepos`. It does not widen
  `allowedDirs`, so agents' file and command tools on that computer get nothing new; task worktrees still go under the
  computer's workspaces root as today. *(My call: allowing a repository for projects should not hand agents general
  read/write there.)*
- **Browsing to it.** The person's own sheet may list folder names anywhere under that computer's home (names and a
  "git repository" flag only, never file contents) and run the repository search there. These calls exist only in the
  person's interface API, not as agent tools. The node answers them as a read-only listing.
- **Asking.** Choosing a folder outside the allowed ones shows, before **Add**:
  ```
  Piomio may work only in ~/piomio-workspace on VPS.
  Allow project tasks to use ~/code/site there?   (only this folder; agents get no other access)
  [ Cancel ] [ Allow and add ]
  ```
  The node adds it to `projectRepos` (persisted in its `policy.json`) only on a request the hub makes after that tap.
  In the chat the same request is a card (`project_create` for a folder outside the allowed ones), approved only by
  the person's tap, never by an agent or the "you asked" rule.
- **Refused anyway:** home or wider, system folders, the node's own home dir (`~/.piomio-node`) — the same width rules
  as `agents.folder.wide`.
- **Seeing and taking back.** The computer's access view (where its allowed folders are shown today) lists these
  repositories with a remove action. Archiving or deleting a project does not remove the permission by itself; Delete
  offers it as a second checkbox ("Also stop allowing ~/code/site on VPS").
- **An older node** without `projectRepos`: only its allowed folders can be added; the sheet says to update it.

### Making a folder a repository (`git init`)

- Only after the person's explicit yes (the button above, or the card in the chat).
- Steps on that computer: `git init` (default branch `main`), write a `.gitignore` **only if there is none**, with
  common heavy/secret entries (`node_modules/`, `.env`, `.env.*`, `dist/`, `build/`, `.DS_Store`, `__pycache__/`,
  `.venv/`), `git add -A`, first commit "Start (Piomio)" with a local identity when git has none configured
  (`user.name` "Piomio", `user.email` a no-reply address, set in that repository only).
- The summary the person sees before confirming counts the files and size that will go into the first commit (after
  the `.gitignore`), so a surprise like a 2 GB folder is visible.
- Nothing is pushed anywhere; `remote: false`.

### Archive, restore, delete

- **Where:** a "⋯" menu on the project page's top bar and on the project's row in the column (right-click / long-press
  / hover button), like groups.
- **Archive** opens a small confirm:
  ```
  Archive "site"?
  It leaves the list; you can bring it back.
  ☐ Also delete what Piomio made for it: 4 task copies and 6 branches (2 not merged — their work is lost)
  [ Cancel ] [ Archive ]
  ```
  - Tasks of the project that are not finished (running, queued, waiting for input or approval, paused, interrupted):
    the confirm says "2 tasks at work will stop", and archiving cancels them. *(Builder check; my call.)* Cancelling for
    an archive keeps each task's worktree and branch when the box is off — unlike a plain cancel today, which drops the
    worktree (`runner.cancelTask` → `dropWorktree`); the confirm then means what it says.
  - With the box ticked: remove each task's worktree and its `piomio/*` branch (merged or not, as counted), on the
    project's computer. Without it: nothing on disk changes.
  - The checkbox is off by default.
- **Archived project:** gone from the list; the column gets a collapsed "Archive · N" part at the bottom. Its page opens
  read-only with a bar "“site” is in the archive" and **Restore** / **Delete**. New tasks can't be created in it (the
  tool refuses with a clear message).
- **The project's computer is offline** *(builder check; my call)*: Archive works, but the "also delete" box is
  disabled with "Mac mini is offline: its files can be deleted after it comes back" (Archive again or Delete later
  offers it). Delete for good with files still on an offline computer is refused until it is back, so nothing is
  left orphaned. The hub's own computer is always reachable. An older node that lacks the new RPCs: the same refusal,
  saying to update that computer.
- **Restore** brings it back as it was (files that were deleted stay deleted; finished tasks keep their history).
- **Delete** (only for an archived project): confirm "Delete “site” for good? The project and its task list go; your
  repository stays as it is." It removes the project row and any worktrees/branches still left; tasks stay in the
  general task history without a project.

### The same in the chat

- `project_create` accepts a folder that is not a repository: its card says it will be made one (same text as the
  sheet, with the file count) and does the `git init` on yes.
- New tools `project_archive` (with `removeFiles: boolean`), `project_restore`, `project_delete`. Archive and delete show
  a card with the same wording as the interface confirm; restore needs none. They join `PROJECT_CARD_TOOLS` as
  appropriate, and an action the person asked for in their own words follows the existing "you asked" rule.
- `project_list` shows archived projects only when asked (`archived: true`).

### Hub and node API (outline)

- `GET /api/projects/places?machine=` — found repositories on a computer.
- `GET /api/projects/folders?machine=&path=` — subfolders of a path.
- `GET /api/projects/check?machine=&path=` — what adding that folder would do (repo / will init with N files, X MB /
  refused + reason).
- `POST /api/projects` — add (with `init: true` when the person agreed to `git init`).
- `POST /api/projects/:id/archive` `{ removeFiles }`, `POST /api/projects/:id/restore`, `DELETE /api/projects/:id`.
- Node RPCs: `repo.find` (the found list), `repo.folders`, `repo.init` (+ the size/count preview inside `repo.detect`
  or its own call). The hub's own computer does the same in-process.

## Left to the builder

- Exact component structure, the sheet vs page split on mobile, animations (within Graphite).
- Caching and caps for the repository search (keep it cheap: the VPS once burned CPU on a 45k-file rescan).
- Whether the file count/size preview is part of `repo.detect` or a separate call.
- RPC/endpoint names above are an outline; keep them consistent with existing naming.
- Ordering of found repositories (by last commit time is the suggestion).
