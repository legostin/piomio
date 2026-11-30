# Dashboards and data streams, part 1: a stream, a board, a trigger on a condition

The person, 2026-11-29: «у нас есть канбан, агенты, групповые чаты, каналы… давай сделаем ещё одну штуку, дэшборд, в
который агенты могут писать данные… данные могут наполняться агентами, скриптами что они пишут, триггерами… графики…
в наш скриптовый фреймворк добавить функцию записи данных для дэшбордов, появляется ещё сущность внутренняя: потоки
данных». And on streams: «делаем плагин который замеряет время ответа сервера, на дэшборде график, а в триггерах мы
можем сказать завязаться на этот поток данных: если больше 5 минут время ответа выше секунды, начать расследование».

## Why

Agents, scripts, triggers and plugins see things that change over time, and today each of them can only say so in a
message. A **data stream** is where they put it; a **dashboard** is where the person looks at it; a **trigger on a
condition** is how a stream starts work by itself. One store serves all three.

## The whole thing, and what part 1 is

Agreed order (the person, 2026-11-29):

1. **This spec.** Streams; writing from an agent, a script, a trigger and a plugin; a trigger on a stream's condition;
   the Dashboards section with the basic widgets (chart, number, text, list).
2. The "picture of the day" board: calendar, kanban, agents and spend widgets; giving agents work from a board
   (selecting an element).
3. Widgets from plugins and widgets agents write themselves.
4. The phone.

Parts 2 to 4 get specs of their own. Part 1 must not close them: a widget is one entry of a list with a `type`, so
"a plugin's widget" and "an agent's widget" are later types; items of a stream are free JSON, so a calendar is a later
writer.

## What the code does today

- **No stream store.** Nothing in core, shared or the plugin SDK holds a series, a metric or a dataset. The nearest are
  channel posts (`feed_posts`), trigger notes (`signal_notes`) and a page's baked-in `data`.
- **A trigger's script only reads** (`ToolGateway.callRead`; decided 2026-11-07: «система триггеров… должна писать
  только в свой контекст»). Its own state is `pio.state`.
- **Any core tool is a function in scripts**: `tools.<name>` in code mode and in saved skill scripts, unless
  `CODE_CLOSED` matches it. A trigger's script reaches a tool only when its effect is `read`.
- **Signal sources**: core's kinds (`time.*`, `web.page`, `web.webhook`), the hub's own broadcast sources
  (`signals/hub-sources.ts`), and plugins' (`contributes.signals`, `ctx.signals.emit` / `provide`). Core provides no
  subscribe-mode source with a config today.
- **Channels are the model of a core section**: tables in `db.ts`, a class (`feeds.ts`), `/api/feeds/*`, bus events
  through `toUiEvent`, `feed_*` tools, a setup chat (`SetupPurpose`, `setup-chats.ts`, `startSetup` on the web), a tab
  in `TeamList`, a page, a chat card, `MAIN_TABLES` in `cluster.ts`.
- **Replication** logs one entry per changed row with the whole row, and keeps a version (and a tombstone after a
  delete) per row (`packages/replica/src/db.ts`).
- **The web app has no chart library.** Pages have none either (`--chart-1..5` tokens exist in the kit's theme).
- **Plugins' widgets are chat cards only** (`ctx.widgets.show` → a `widget` message part → `WidgetCard`).

## Goals

- A plugin, an agent, a saved script and a trigger's script can each write to a stream with one call.
- The person asks in the chat for a board and gets one that stays live without anybody's turn.
- A trigger starts an agent when a stream's condition has held for a time, once per incident, with the numbers in hand.
- The hub's replicas carry streams and boards: the standby that takes the lead shows the same charts.

## Not in part 1

Hub widgets (calendar, kanban, agents, spend); tasks from a board; plugin and agent-written widgets; phone screens;
pushing points from outside over HTTP; several values in one point; streams computed from streams; sharing a board by
link; archiving boards; remote pictures inside widgets.

## What would make it a failure

- Outside text reaching an agent unmarked through a stream (the rules of signals and kanban cards apply here too).
- A stream that loads the hub or the link between replicas the way the 4-second file rescans did.
- A board that can only be built in a form: the chat with its agent is the way, the board's own controls the second.
- Triggers turning into a flow engine: a script's write to a stream stays inside the hub and starts nothing but what a
  trigger on that stream says.

## Approaches

**Where measurements live.**
(a) A row per point in the hub's database: simplest, but replication keeps an entry, a version and later a tombstone
per row; a point every 5 s is 17 000 of each a day per stream.
(b) **Chosen: chunks.** One row holds a window of a stream's points; the newest window's tail is in memory and is
written out every half a minute. About a hundred times fewer rows, replicated as an ordinary table. The price: a hub
that dies loses up to half a minute of points.
(c) A file of its own outside replication: the lightest, but the replica that takes the lead starts with empty charts.

**What a board is.**
(a) **Chosen: a list of widgets the app draws.** An agent changes it with tools, the person on the board itself; later
widget types slot in.
(b) An agent's page with live data: flexible at once, but the person cannot rearrange it, plugins' widgets cannot be
placed in it, and nothing in it can be selected for a task.

**How a trigger follows a stream.**
(a) **Chosen: a source "condition on a stream".** The hub watches the window and sends one signal when the condition
has held.
(b) Every point a signal, the condition in the trigger's script: nearly free to build, but a script run per point, and
the flood guard starts batching them.

Boards are core, like channels, not an integration like kanban: they will host other plugins' widgets.

## 1. Streams

```ts
type StreamKind = "series" | "items";

interface Stream {
  id: string;              // str_…
  name: string;            // unique path: "site/api/ms", "uptime/api-example-com/ms"
  kind: StreamKind;
  title: string;           // for the person; the name when nobody set one
  unit?: string;           // "ms", "%", "₸": shown beside values
  owner: string;           // "agent:<id>" | "trigger:<id>" | "plugin:<id>" | "user"
  external: boolean;       // its title or unit came from outside (see Outside content)
  retentionDays: number;   // series only; 30 by default, 1 to 365
  createdAt: string; updatedAt: string;
  last?: { at: string; value: number };   // series
  count?: number;                          // items
}
```

- **A series** is one finite number over time: a point is `{ at, value }`. Several lines on one chart are several
  streams. `at` defaults to now; a point may be dated back as far as the stream keeps, and at most 5 minutes ahead.
- **Items** are a set of JSON records by key: `{ key, at, data }`. Writing a key again replaces it; keys can be
  removed; a whole set can be replaced in one call (a snapshot, e.g. today's events). `data` is at most 16 KB; a stream
  holds 1000 items, the oldest by `at` going first. The list widget reads `title`, and when present `text`, `url`
  (http or https only), `at`, `state` (`"open"` | `"done"`) and `tag`.
- **Names**: lower-case segments of `[a-z0-9][a-z0-9_.-]*` joined by `/`, 96 characters at most. A first segment equal
  to a plugin's id belongs to that plugin: only it writes there.
- **A write to a name nobody has creates the stream** (the kind follows from what was written, the owner is the
  writer). A hub holds 500 streams. Its title, unit and keeping are set at any time (`stream_save`, the plugin's
  `save`, the Streams list).
- **Rate**: 60 points a minute per stream as it happens; one call may carry 500 dated points (a backfill), and a writer
  5000 points a minute. Items: 600 written a minute per writer, and a stream's items are 1 MB in all. A `replace` skips
  the items that did not change, so a snapshot taken every minute rewrites only what moved. Past a limit the call is
  refused with a clear error.

**Storage** (`packages/core/src/streams/`, tables in `db.ts`, all three in `MAIN_TABLES`):

- `streams`: one row per stream.
- `stream_chunks(stream_id, start, n, min, max, sum, last_at, last, data)`, primary key `(stream_id, start)`:
  a row is a run of the stream's points from `start` (its first point's time), closed by a count of points or by
  time, whichever comes first, so a fast stream's rows are short in time and a slow one's long; `data` is the points,
  packed. The summary columns let a long range be drawn without unpacking, and give the stream's last value without
  a write to its own row for every point.
- `stream_items(stream_id, key, at, external, data)`.
- Writes happen on the leading hub only (tools, plugins and the trigger engine already run there). The open row's
  new points wait in memory and are written every 30 s and when the hub stops. A read on the leader merges the tail
  in; a standby reads what was written. A hub that finds it is no longer the leader (it slept, another took over)
  drops its tail unwritten, and after a process ran nothing for 6 s (the cluster's own measure of "away") its
  write-outs wait a minute for the cluster to say who leads: its rows would beat the new leader's by
  newest-write-wins, the hazard `app.ts` already avoids for tasks. That costs up to 30 s of points from before the
  sleep. A hub that hands the lead over writes its tail and forgets what it held: when it leads again it reads the
  rows afresh.
- A late point is merged into the row its time falls in; a row that late points made twice as long as a row gets
  is split in two. Rows past the stream's keeping are deleted once a day.
- Reading a range: the points themselves when there are few, else buckets `[at, min, avg, max, n]`; the caller says how
  many buckets it can show.

**HTTP** (`/api/streams`): list, one stream, `…/points?from=&to=&buckets=`, `…/items`, `PATCH` (title, unit, keeping),
`DELETE`. No write over HTTP in part 1.

**Events to clients**: `stream.updated`, `stream.deleted`, `stream.points { id, points }` (at most one a second per
stream, gathered), `stream.items { id }`; `replica.synced` for the tables, as elsewhere.

### Who writes

**Agents** (core tools, every agent has them; in code-first mode they are found by search, like the other bulky
families):

- `stream_list` (read): name, kind, title, unit, last value or count, owner. An external stream shows its name, kind
  and numbers but not its title or unit.
- `stream_read` (read): a series' last N points or a period, bucketed when long; a set's items. Reading external
  content taints the session (`_meta.taint`), as reading a kanban card from outside does.
- `stream_write` (local-write): `stream`, and one of `value`, `points`, `item`, `items` (+ `replace`), `remove`; with
  `title`, `unit` when it creates. Nothing leaves the hub, so it asks only where every local write asks (the
  `strict` profile), like `page_create`.
- `stream_save` (local-write, `askWhenTainted`): title, unit, keeping.
- `stream_delete`: the person always confirms on a card, as for `group_delete` (auto mode never decides it; the card
  of an external stream counts as outside content, since it shows the title).

`stream_write` and `dashboard_save` join the tools a background run may always call (`policy/engine.ts`, beside
`page_create` and `page_update`): a scheduled run that fills a board is the point of the feature, and they change
nothing outside the hub.

**Saved scripts and code mode**: nothing to add. `tools.stream_write({...})` is the same call. A trigger with
`scriptRun` on `time.cron` is a measuring loop with no model.

**A trigger's script**: `pio.streams.write(name, value | { item } | { points })` and
`pio.streams.read(name, { last?, sinceMin? })`. This is the one write a trigger's script gets, and it is not a tool
call: the gateway still refuses every non-read tool for `trigger:<id>`. Its writes go with the run's outcome, as
`pio.state` does (a failed run writes nothing), each dated when the script made it. It counts against the run's 50 calls. A run that read outside content
marks what it writes.

**Plugins**: `contributes.streams: true` in the manifest; in the SDK

```ts
streams: {
  write(name: string, value: number | StreamPoint[] | { item: StreamItem }, o?: { at?: string; external?: boolean }): Promise<void>;
  save(name: string, meta: { kind?: StreamKind; title?: string; unit?: string; retentionDays?: number; external?: boolean }): Promise<void>;
  remove(name: string): Promise<void>;
}
```

over the runner's RPC, as `signals.emit` is. Names are the plugin's own: the hub puts `<pluginId>/` in front. 600 calls
a minute per plugin. `external` says the text being written (an item, a title, a unit) came from outside: as with a
signal's declaration, it is always true for a plugin that does not ship with the hub, and a built-in plugin sets it
when that is so (a tool called in a tainted session passes `call.tainted`; a writer of calendar events always).
`packages/testkit`'s plugin harness (`plugin-harness.ts`) records the writes; `integrations/_template`, its `SKILL.md`
and `integrations/README.md` get a short section.

**The reference writer: `integrations/uptime`** (my call; say if you'd rather part 1 ship only the API). Built in, off
until turned on, no page of its own. A check is `{ name, url, intervalSec ≥ 30, timeoutSec }` in `ctx.storage`; each
one writes `uptime/<name>/ms` (the time of an answered GET) and `uptime/<name>/up` (1 or 0). Tools: `uptime_checks`,
`uptime_check_save`, `uptime_check_delete`. A check sends a plain GET with nothing from the session in it; this
computer's own addresses are refused and the person's network follows the hub's rule, as in `integrations/http-client`;
a new host named in a tainted session is an outside action, and a check saved in one marks its streams' titles
external. It is to streams what `web.rss_item` is to sources.

### Outside content

- A series' points are numbers and a stream's name is a path of plain characters: neither carries text from outside.
  A stream's title and unit, and an item's data, are text.
- A write from a tainted session, from a trigger run that read outside content, from an installed (not built-in)
  plugin, or one a built-in plugin flags, marks the stream `external` when it sets a title or unit, and marks each
  item it writes. A tainted `stream_save` the person approved on its card still marks: the yes lets the write happen,
  it does not make the text the person's.
- The mark says where the text now there came from, as in `pio.state`, and a title and a unit each have their own: a
  title set anew by the person (the Streams list) or by a writer that read nothing from outside clears the title's,
  and the stream stays external while either is left (a clean unit does not make an outside title clean). An item's
  mark goes when the item is written again that way. The Streams list sends only what the person changed.
- Agents never get an external stream's title or unit (`stream_list`, `stream_read`, a condition's signal): they get
  its name and numbers, so reading an external series taints nobody. Reading a set that has external items taints the
  session, as reading a kanban card from outside does.
- The person sees everything, as plain text: items and titles are not rendered as Markdown and load no pictures.
- A condition's signal carries numbers and the name, with the title and unit only when the stream is not external. It
  is not outside content, so an investigation of a slow server does not start tainted because a plugin measured it.

## 2. A trigger on a stream's condition

A new core source, `stream.condition`, the first subscribe-mode source core itself provides (`SignalSources` learns to
take one from core, beside plugins' `provide`). A trigger subscribes with `on: [{ type: "stream.condition", config }]`:

```ts
{ stream: string;                       // a series' name
  op: "gt" | "gte" | "lt" | "lte" | "eq" | "ne" | "silent";
  value?: number;                        // not for "silent"
  forSec?: number;                       // 0 to 86 400; 0 by default
  recover?: boolean }                    // also signal when it is over
```

- The condition **holds** from the first point that meets it after one that did not. It **fires once**, at the first
  point dated `forSec` or more after that, if every point between met it. Nothing more is sent while it keeps holding.
  A point that does not meet it ends the incident (a `recovered` signal when `recover` is set), and the next one can
  fire again. An hour of a slow server is one investigation.
- Points decide, not a clock: a stream that stopped coming fires nothing. That is what `silent` is for: no point for
  `forSec`; over when one arrives.
- Only new points count: a point dated before the newest one already looked at is stored and changes no incident. A
  call that carries many dated points is looked at in order, and signals are sent for where it ends: an incident that
  began and ended inside a backfill sends nothing; one that still holds at its end, with `forSec` passed, fires once.
- The signal: type `stream.condition`, source `hub`, a subject in words, a key made of the stream, the condition, when
  it began and its state (so a second leader that works it out again is dropped by the pipeline's dedup), and data
  `{ stream, title, unit, state: "started" | "recovered", op, value, forSec, since, last, min, max, avg, n, recent }`
  with `recent` the last 60 points at most.
- The rest is the trigger as it is today: a script and the quick model may look first; without them the signal wakes
  the agent with a `[Signal]` block that has the numbers. `trigger_sources` lists the source with its schema and a
  sample; `trigger_test` runs on the sample or on the stream's real points.
- Where it stands (holding since when, fired or not) is worked out from stored points when the hub starts or takes the
  lead.
- A trigger whose stream was deleted says so on its card, as a trigger whose source plugin is off does.

The person says: «следи за временем ответа api.example.com, если больше секунды дольше пяти минут, разберись». The
agent turns on the check, makes the trigger and offers a board.

## 3. Dashboards

```ts
interface Dashboard {
  id: string;            // dash_…
  title: string;
  agentId: string;       // who keeps it; handed over when that agent is deleted, as a channel is
  chatId?: string;       // the setup chat it came from
  widgets: DashboardWidget[];   // in order; 40 at most
  createdAt: string; updatedAt: string;
}

type DashboardWidget = { id: string; title?: string; w: 2 | 3 | 4 | 6; h?: "s" | "m" | "l" } & (
  | { type: "chart"; streams: string[]; period: Period; draw?: "line" | "area" | "bar"; mark?: number }
  | { type: "number"; stream: string; show?: "last" | "avg" | "min" | "max"; period?: Period; compare?: boolean }
  | { type: "text"; markdown: string }
  | { type: "list"; stream: string; limit?: number }
);
type Period = "1h" | "6h" | "24h" | "7d" | "30d";
```

- **Layout is order and size**, not coordinates: widgets flow into a grid of six columns and stack on a narrow screen.
  A chart takes up to four series streams; `mark` draws a line at a value (the trigger's threshold). `compare` shows the
  change against the period before. A text widget's Markdown shows no remote pictures.
- **Table** `dashboards` (in `MAIN_TABLES`); class `Dashboards` (`packages/core/src/dashboards.ts`) on the model of
  `Feeds`; `/api/dashboards` (list, create, one, `PATCH`, `DELETE`); events `dashboard.updated`, `dashboard.deleted`.
- **Tools**: `dashboard_list`, `dashboard_read`, `dashboard_save` (create, or change: the title, the whole list, or one
  widget added, changed, removed or moved without sending the rest; `askWhenTainted`), `dashboard_show` (the card
  again), `dashboard_delete` (the person confirms on a card). A widget naming a stream that does not exist is refused
  with the names that do.
- **In the chat first.** "New dashboard" (`startSetup("dashboard")`, `SetupPurpose` gets `"dashboard"`) opens a setup
  chat where the default agent asks what to watch; `dashboard_save` binds the chat to the board and the app goes to
  `/dashboards/:id`. A board made in an agent's own dialog has no setup chat: its "Board's chat" opens that agent's
  dialog. A prompt rule: something to watch over time is a stream and a board; a one-time report is a page.
- **A `dashboard` message part**: the card shows the title and what is on it, with Open. In the phone's shell the card
  shows without Open until part 4.

### Web

- **Sidebar**: a fourth tab beside Agents, Groups and Channels (`SidebarTab`, `TeamList`), a list of boards and "New
  dashboard". If four labels do not fit the sidebar's width, the tabs become icons with labels on hover (builder's
  call, shown to the person before it ships).
- **The board** at `/dashboards/:id`, in the main area like a channel's page: the title, who keeps it, a period for
  this viewing (kept on the device, not in the board), "Board's chat", a menu (rename, delete with a second tap).
  Widgets as in the sketch the person saw 2026-11-29: a chart with its mark line, numbers with the change, a text
  block, a list.
- **The person's own controls**: drag to reorder; a widget's menu for its size, its period and removing it. Adding a
  widget and changing what one shows go through the board's chat.
- **Live**: charts and numbers follow `stream.points`; lists follow `stream.items`. A widget whose stream is gone says
  so and offers to remove itself.
- **Charts**: `recharts`, loaded with the board (my call: part 3 can then give agents' widgets shadcn's chart on the
  same library and tokens).
- **Streams list**: Settings → the assistant group, after Triggers: each stream's title, kind, writer, last value and
  when, the external mark; a stream opens to its last day (or its items), its keeping, the boards and triggers that use
  it, and Delete with a second tap.
- Strings in `i18n/{en,ru}.ts` and core's locales; the demo hub (`web/src/demo`) gets one board with two streams so the
  site's live demo shows the section.

## Built in this order, each step shipping on its own

1. **Streams**: the store, replication, the tools, `pio.streams`, the HTTP API, the Streams list with a chart.
2. **Dashboards**: the entity, the tools, the setup chat, the tab, the board, the four widgets, the card, the demo.
3. **The condition source** and its place on a trigger's page.
4. **Plugin streams**: the manifest, the SDK, the runner and RPC, the testkit, the template and its guide, and
   `integrations/uptime`.

## Left to the builder

- The count and the time that close a row of `stream_chunks` and the packing of `data`, under these bounds: a stream
  at the top rate re-sends a few KB per write-out, not tens; a stream kept 30 days at one point a minute is hundreds
  of rows, not tens of thousands.
- Bucketing for charts and how many points a widget asks for at each size.
- The shape of `dashboard_save`'s single-widget changes, and ids of widgets.
- Whether the trigger form edits a `stream.condition` subscription or only shows it in words (the chat is the way
  either way).
- The subject line of the signal, and the words of the `[Signal]` summary.
- The setup chat's first question and prompt lines, on the model of `setup.feed.*`.

## Contracts changed

- `packages/shared/src/types.ts`: `Stream`, `StreamPoint`, `StreamItem`, `Dashboard`, `DashboardWidget`, a `dashboard`
  message part, `SetupPurpose`, UI events.
- `packages/shared/src/manifest.ts`: `contributes.streams`. `packages/plugin-sdk/src/types.ts`: `PluginContext.streams`.
- The sandbox's trigger API: `pio.streams`.
- Database: `streams`, `stream_chunks`, `stream_items` (step 1), `dashboards` (step 2). Each migration adds its undo to
  the five schema-rewind spots (`group.test.ts` twice, `team.test.ts`, `notifications.test.ts`,
  `task-routing.test.ts`).

## Testing

- The store: rows and the tail, a write-out, a late point, limits and refusals, pruning, buckets against raw points,
  items (replace skipping what did not change, remove, the caps), names and plugin prefixes, the tail dropped by a hub
  that lost the lead.
- Replication: the tables are in `MAIN_TABLES`; a standby reads what the leader wrote.
- Tools on a real gateway: create by writing, the external mark from a tainted session and its clearing, a hidden
  title, taint on reading external items and none on reading an external series, the background-run allowance,
  `stream_delete` and `dashboard_delete` asking.
- `pio.streams`: a write goes with the outcome, a failed run writes nothing, a plugin's prefix is refused.
- The condition: holds, fires once at `forSec`, a broken run starts over, `recovered`, `silent`, a backfill and a late
  point, the key after a restart, a deleted stream, no title in the signal of an external stream; through the pipeline
  to a task.
- Plugins (testkit): a fake plugin writes a series and a set; the prefix; the rate limit; `integrations/uptime` against
  a local test server through an injected lookup.
- Dashboards: the tools, the setup chat binding, hand-over on agent delete, the HTTP API, widget validation.
- Web: pure logic (bucket to chart points, the change against the period before, grid placement) with tests; the board
  in `web/e2e/panels.tsx`.
- A live check on a throwaway hub: a check on a public test address, a board made in the chat, a trigger that fires on
  a threshold set low and wakes a real brain.

## Docs

`docs/guide/{en,ru}/streams.md` (step 1: streams, who writes, `pio.streams`) and `dashboards.md` (step 2: boards;
step 3 adds conditions), both in the index; the triggers pages (the new source), `plugins.md` (streams for plugin
authors) and `agents.md` (code mode: `tools.stream_write`); `uptime.md` for the integration.

Plans: `docs/superpowers/plans/2026-11-29-streams.md` is step 1; each later step gets its plan when the one before it
is merged.
