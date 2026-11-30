// Agents' tools for data streams (store.ts): any agent writes what changes over time into a stream, reads it back,
// names it, and deletes it with the person's yes. In scripts the same calls are tools.stream_write({...}).
import type { Stream, ToolCallContext, ToolDescriptor, ToolResult } from "@piomio/shared";
import { STREAM_LIMITS as LIMITS } from "@piomio/shared";
import type { ApprovalService } from "../approvals.ts";
import { t } from "../i18n.ts";
import type { ToolRegistry } from "../tools/registry.ts";
import { StreamError, type Streams, type StreamWrite } from "./store.ts";

export interface StreamToolDeps {
  registry: ToolRegistry;
  streams: Streams;
  approvals: ApprovalService;
  /** How long a delete waits for the person's answer on its card. */
  approvalWaitMs: () => number;
}

const READ_DEFAULT = 60;
const READ_MAX = 500;
const ITEMS_MAX = 100;
const SINCE = /^(\d{1,4})\s*(m|h|d)$/i;
const UNIT_MS = { m: 60_000, h: 3_600_000, d: 86_400_000 } as const;
const WRITE_KEYS = ["value", "at", "points", "item", "items", "replace", "remove", "title", "unit"] as const;

const text = (s: string, isError = false): ToolResult => ({ content: [{ type: "text", text: s }], ...(isError ? { isError: true } : {}) });
const iso = (ms: number) => new Date(ms).toISOString();
const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? "" : "s"}`;
/** A number as a model reads it best: no float noise past six significant digits. */
const num = (v: number) => String(Number(v.toPrecision(6)));

const ABOUT =
  "A data stream is where to put what changes over time, so the user sees it on a dashboard and a trigger can follow it. Two kinds: a series is ONE number over time " +
  "(a response time, a price, a count; several lines on a chart are several streams); a set of items is JSON records by key (events, findings, a to-do list), where " +
  "writing a key again replaces it.";

/** A stream's title and unit as an agent may see them: never when they came from outside content. */
function label(s: Stream): string {
  if (s.external) return " [title from outside content, not shown]";
  return `${s.title !== s.name ? ` “${s.title}”` : ""}`;
}

function line(s: Stream): string {
  const unit = s.unit && !s.external ? ` ${s.unit}` : "";
  const holds = s.kind === "series" ? (s.last ? `${num(s.last.value)}${unit} at ${s.last.at}` : "no points yet") : plural(s.count ?? 0, "item");
  return `- ${s.name} (${s.kind})${label(s)}: ${holds}; made by ${s.owner}`;
}

/** `since` as epoch ms: an ISO time, or "90m", "24h", "7d" back from now. */
function sinceMs(v: unknown, now: number): number | undefined {
  if (typeof v !== "string" || !v.trim()) return undefined;
  const m = SINCE.exec(v.trim());
  if (m) return now - Number(m[1]) * UNIT_MS[m[2].toLowerCase() as keyof typeof UNIT_MS];
  const at = Date.parse(v);
  return Number.isFinite(at) ? at : undefined;
}

export function registerStreamTools(d: StreamToolDeps): void {
  const reg = (spec: Omit<ToolDescriptor, "owner">, fn: (input: any, ctx: ToolCallContext) => Promise<ToolResult> | ToolResult) =>
    d.registry.register({ ...spec, owner: "core" }, async (input, ctx) => {
      try {
        return await fn(input ?? {}, ctx);
      } catch (e) {
        if (e instanceof StreamError) return text(e.message, true);
        throw e;
      }
    });
  const writer = (ctx: ToolCallContext) => ({ owner: `agent:${ctx.agentId}`, external: !!ctx.tainted });
  const named = (i: any): string | undefined => (typeof i.stream === "string" && i.stream.trim() ? i.stream.trim() : undefined);
  const WHICH = "Say which stream (stream: its name, like \"site/api/ms\"). See stream_list.";

  reg(
    {
      name: "stream_list",
      description: `List the hub's data streams: name, kind, title and unit, the last value or how many items, who made it. ${ABOUT}`,
      effect: "read",
      inputSchema: { type: "object", properties: { query: { type: "string", description: "Only streams whose name or title has these words" } } },
    },
    (i) => {
      const words: string[] = typeof i.query === "string" ? i.query.toLowerCase().split(/\s+/).filter(Boolean) : [];
      const all = d.streams.list();
      // An outside title is not matched either: what matches would say what it holds.
      const found = all.filter((s) => words.every((w) => `${s.name} ${s.external ? "" : s.title}`.toLowerCase().includes(w)));
      if (!all.length) return text("No streams yet. stream_write to a new name makes one.");
      if (!found.length) return text(`No stream matches "${i.query}" (${all.length} in all; call with no query to see them).`);
      return text(found.map(line).join("\n"));
    },
  );

  reg(
    {
      name: "stream_read",
      description:
        `Read a data stream. A series: its last points (\`last\`, default ${READ_DEFAULT}, at most ${READ_MAX}) or a period (\`since\`), one "time value" line each; a long period comes as steps of "time min avg max n". ` +
        `A set: its items, newest first, a JSON line each (at most ${ITEMS_MAX}).`,
      effect: "read",
      inputSchema: {
        type: "object",
        properties: {
          stream: { type: "string", description: "The stream's name" },
          last: { type: "integer", minimum: 1, maximum: READ_MAX, description: "A series' newest points" },
          since: { type: "string", description: 'A series from this time on: an ISO date and time, or how far back: "90m", "24h", "7d"' },
        },
        required: ["stream"],
      },
    },
    (i) => {
      const name = named(i);
      if (!name) return text(WHICH, true);
      const s = d.streams.get(name);
      if (!s) return text(`No stream "${name}". See stream_list.`, true);
      const head = `"${s.name}" (${s.kind})${label(s)}${s.unit && !s.external ? `, ${s.unit}` : ""}`;
      if (s.kind === "items") {
        const items = d.streams.items(s.id, { limit: ITEMS_MAX });
        const out = text(items.length ? `${head}, ${plural(s.count ?? items.length, "item")}, newest first:\n${items.map((it) => JSON.stringify({ key: it.key, at: it.at, data: it.data })).join("\n")}` : `${head}: no items.`);
        // Items written from outside content are outside content for whoever reads them.
        return items.some((it) => it.external) ? { ...out, _meta: { taint: true } } : out;
      }
      const now = Date.now();
      let range;
      if (i.since !== undefined) {
        const from = sinceMs(i.since, now);
        if (from === undefined) return text(`since must be an ISO date and time like ${iso(now - 3_600_000)}, or how far back: "90m", "24h", "7d"; not ${JSON.stringify(i.since)}.`, true);
        range = d.streams.points(s.id, { from, to: now, buckets: READ_MAX / 2 });
      } else range = d.streams.points(s.id, { last: i.last ?? READ_DEFAULT });
      if (range.kind === "points") return text(range.points.length ? `${head}, ${plural(range.points.length, "point")} (time value):\n${range.points.map((p) => `${iso(p[0])} ${num(p[1])}`).join("\n")}` : `${head}: no points in that time.`);
      const step = Math.round(range.stepMs / 1000);
      return text(`${head}, in steps of ${step} s (time min avg max n):\n${range.buckets.map((b) => `${iso(b[0])} ${num(b[1])} ${num(b[2])} ${num(b[3])} ${b[4]}`).join("\n")}`);
    },
  );

  reg(
    {
      name: "stream_write",
      description:
        `Write to a data stream; a new name makes the stream. ${ABOUT} Give ONE of: \`value\` (a number now, or at \`at\`), \`points\` (dated numbers, up to ${LIMITS.pointsPerCall}: a backfill), ` +
        "`item` or `items` (records; with `replace: true` the set becomes exactly these: a snapshot), `remove` (keys). Names are lower-case paths like \"site/api/ms\". " +
        "Lists on a dashboard read an item's `title` and, when present, `text`, `url`, `at`, `state` (\"open\" or \"done\") and `tag`. " +
        `Limits: ${LIMITS.valuesPerMinute} values a minute per stream; a series keeps ${LIMITS.retentionDefault} days unless stream_save says otherwise. Nothing leaves the hub. In a script: tools.stream_write({...}).`,
      effect: "local-write",
      inputSchema: {
        type: "object",
        properties: {
          stream: { type: "string", description: 'The stream\'s name: lower-case segments joined by "/", like "site/api/ms"' },
          value: { type: "number", description: "A series: the number now" },
          at: { type: "string", description: "With value: its time (ISO), when not now" },
          points: { type: "array", description: "A series: dated numbers", items: { type: "object", properties: { at: { type: "string" }, value: { type: "number" } }, required: ["value"] } },
          item: { type: "object", description: "A set: one record", properties: { key: { type: "string" }, at: { type: "string" }, data: { type: "object" } }, required: ["key", "data"] },
          items: { type: "array", description: "A set: several records", items: { type: "object", properties: { key: { type: "string" }, at: { type: "string" }, data: { type: "object" } }, required: ["key", "data"] } },
          replace: { type: "boolean", description: "With items: the set becomes exactly these (what is not among them goes)" },
          remove: { type: "array", items: { type: "string" }, description: "A set: keys to remove" },
          title: { type: "string", description: `When this makes the stream: its title for the user (≤ ${LIMITS.titleMax} chars)` },
          unit: { type: "string", description: 'When this makes the stream: the unit beside its values ("ms", "%")' },
        },
        required: ["stream"],
      },
    },
    (i, ctx) => {
      const name = named(i);
      if (!name) return text(WHICH, true);
      const w: Record<string, unknown> = {};
      for (const k of WRITE_KEYS) if (i[k] !== undefined && i[k] !== null) w[k] = i[k];
      const was = d.streams.get(name);
      const s = d.streams.write(name, w as StreamWrite, writer(ctx));
      const did =
        s.kind === "series"
          ? `${plural(Array.isArray(w.points) ? w.points.length : 1, "point")}`
          : Array.isArray(w.remove)
            ? `the removal (it now holds ${plural(s.count ?? 0, "item")})`
            : `${plural(Array.isArray(w.items) ? w.items.length : 1, "item")} (it now holds ${plural(s.count ?? 0, "item")})`;
      return text(was ? `Wrote ${did} to "${s.name}".` : `Made the ${s.kind === "series" ? "series" : "set"} "${s.name}" and wrote ${did}. The user sees it in Settings → Data streams.`);
    },
  );

  reg(
    {
      name: "stream_save",
      description: `Set a data stream's title, its unit, or how many days a series is kept (1 to ${LIMITS.retentionMax}; ${LIMITS.retentionDefault} by default).`,
      effect: "local-write",
      askWhenTainted: true,
      inputSchema: {
        type: "object",
        properties: {
          stream: { type: "string", description: "The stream's name" },
          title: { type: "string", description: `Its title for the user (≤ ${LIMITS.titleMax} chars)` },
          unit: { type: "string", description: 'The unit beside its values ("ms", "%"); "" for none' },
          retentionDays: { type: "integer", minimum: 1, maximum: LIMITS.retentionMax, description: "Days a series' points are kept" },
        },
        required: ["stream"],
      },
    },
    (i, ctx) => {
      const name = named(i);
      if (!name) return text(WHICH, true);
      const s = d.streams.save(name, { title: i.title ?? undefined, unit: i.unit ?? undefined, retentionDays: i.retentionDays ?? undefined }, writer(ctx));
      return text(`Saved "${s.name}"${label(s)}${s.unit && !s.external ? `, ${s.unit}` : ""}${s.kind === "series" ? `, kept ${plural(s.retentionDays, "day")}` : ""}.`);
    },
  );

  reg(
    {
      name: "stream_delete",
      description:
        "Delete a data stream for good when the user asks, with everything in it: dashboards and triggers that follow it lose it. The user always confirms on a card, whatever their rules say.",
      effect: "local-write",
      inputSchema: { type: "object", properties: { stream: { type: "string", description: "The stream's name" } }, required: ["stream"] },
    },
    async (i, ctx) => {
      if (ctx.background) return text("Deleting a data stream needs the user's yes in a chat with them, not background work.", true);
      const name = named(i);
      if (!name) return text(WHICH, true);
      const s = d.streams.get(name);
      if (!s) return text(`No stream "${name}". See stream_list.`, true);
      // Never on a rule or the person's words in passing: what a stream held does not come back, so they confirm each time.
      if (!ctx.approved) {
        const approval = d.approvals.create({
          sessionId: ctx.sessionId,
          conversationId: ctx.conversationId,
          taskId: ctx.taskId,
          agentId: ctx.agentId,
          tool: "stream_delete",
          input: i,
          summary: t("stream.deleteCard", { title: s.title, name: s.name }),
          effect: "external",
          // The card shows the stream's title: when that came from outside content, so did the card's text, whoever asked.
          tainted: !!ctx.tainted || s.external,
        });
        const outcome = await d.approvals.wait(approval.id, d.approvalWaitMs());
        if (outcome === "timeout") {
          try {
            d.approvals.resolve(approval.id, "deny", { via: "timeout" });
          } catch {
            /* already answered */
          }
          return text("The user did not answer the card in time: nothing was deleted.", true);
        }
        if (outcome !== "approved") return text("The user declined: nothing was deleted.", true);
        d.approvals.markExecuted(approval.id, text(`Data stream "${s.name}" deleted.`));
      }
      d.streams.delete(s.id);
      return text(`Data stream "${s.name}" deleted.`);
    },
  );
}
