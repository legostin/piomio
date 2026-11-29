# Archive and delete channels

Asked 2026-11-29: channels get **Archive** and **Delete** like chats (2026-11-03-group-archive-design.md), in their menu
and in the chat with an agent.

## What each state means
- **Archived**: out of the Channels list (behind "Archive · N"), never gathered (no schedule, `run` answers 409, the
  editor's `feed_post` is refused), a run in progress is cancelled; its unread posts no longer count for the tab. Posts,
  sources, schedule and settings chat stay, the channel can be opened and read. Restore brings it back as it was (a
  paused channel stays paused; the next gathering is at its next time). Stored in the hub (settings key `feeds`:
  `{ archived: [feedId…] }`), so every client and replica agrees.
- **Deleted**: gone for good: the channel, its posts, its runs (tasks with `feedId`) with their threads and
  notifications, its settings chat (`chatId`, kind "setup") and its folder `workspaces/*/feed-<id>`.

## Who can do it
- The person, from the channel's menu in the web and desktop sidebar (right click, long press, "⋯"): Mark read (when
  unread), Channel settings, Archive, Delete; an archived channel: Restore, Delete. Deleting confirms and offers the
  archive instead. An archived channel's page shows "“Name” is in the archive · Restore"; its card in the chat, Restore.
- Any agent, in the chat, when the person asks (feed-tools.ts): `feed_archive { feed?, archived }` and
  `feed_delete { feed? }` (without `feed`: the channel whose settings chat this is, or the one a run gathers). A delete
  always waits for the person's yes on a card, whatever their rules or auto mode say (OWN_CARD_TOOLS), and never runs
  in background work. Asked in the channel's settings chat, the channel goes at once and the chat once the turn ends.

## Contract (hub ↔ web, desktop, iOS)
- `Feed.archived?: true` on an archived channel; it has no `nextRunAt`.
- `GET /api/feeds`: channels outside the archive (as before). `GET /api/feeds?all=1`: the archived ones too.
- `POST /api/feeds/:id/archive { archived: boolean }` → the `Feed`; 404 `{ error }` (key `feed.notFound`).
- `DELETE /api/feeds/:id` → `{ ok: true }`; 404 as above.
- `POST /api/feeds/:id/run` on an archived channel → 409 `{ error }` (key `feed.archived`).
- Events: `feed.updated` (with `archived`) after archive and restore; `feed.deleted { id }` after a delete.

## iOS (`~/claude-projects/piomio-ios`), not done yet
- Its Channels list keeps working (`/api/feeds` leaves the archived out), but a `feed.updated` with `archived: true`
  should take the channel out of the list. The menu (long press, swipes) and an archive list are still to come.
