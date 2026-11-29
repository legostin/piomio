// Data streams (docs/superpowers/specs/2026-11-29-dashboards-streams-design.md): where agents, scripts, triggers and
// plugins put what changes over time. A series is one number over time, kept as chunk rows (chunks.ts): the open row
// waits in memory on the leading hub and is written out every FLUSH_MS, so replicas carry a row per run of points and
// not one per point. A set is JSON records by key, a row each. Only the leading hub writes.
import type { Stream, StreamItem, StreamKind, StreamPoint, StreamRange } from "@piomio/shared";
import { newId, STREAM_LIMITS as LIMITS, streamNameError, streamPrefix } from "@piomio/shared";
import type { EventBus } from "../bus.ts";
import type { Db } from "../db.ts";
import { tx } from "../db.ts";
import { bucketize, bucketizeRows, CHUNK_POINTS, CHUNK_SPAN_MS, insert, pack, summary, unpack, type ChunkSummary, type Pt } from "./chunks.ts";

/** How often the open rows are written out. A hub that dies loses at most this much of each series. */
export const FLUSH_MS = 30_000;
/**
 * A hub that ran nothing for AWAY_MS (it slept, its process was stopped) may have lost the lead meanwhile: another
 * replica takes it after cluster.ts GONE_MS. Until the cluster has had time to say so (it makes a stale leader drop
 * its tail), nothing is written out for HOLD_MS: rows written now would beat the new leader's by newest-write-wins.
 */
const BEAT_MS = 2000;
const AWAY_MS = 6000;
const HOLD_MS = 2 * FLUSH_MS;
/** A row that late points made longer than this is split in two. */
const ROW_MAX = 2 * CHUNK_POINTS;
/** A stream's `external` column, by what came from outside content: its title, its unit. */
const OUTSIDE_TITLE = 1;
const OUTSIDE_UNIT = 2;
/** New points reach the apps gathered, at most once in this long per stream. */
const POINTS_EVENT_MS = 1000;
const DAY_MS = 86_400_000;
const MINUTE_MS = 60_000;
const DEFAULT_RANGE_MS = DAY_MS;
const DEFAULT_BUCKETS = 300;
const MAX_BUCKETS = 2000;
const MAX_LAST = 500;
const PAGE = 16;

/** Who writes: the stream's owner when it is made, the key of the per-writer limits, and whether its text is outside content. */
export interface StreamWriter {
  owner: string;
  external: boolean;
}

export interface StreamItemInput {
  key: string;
  at?: string;
  data: Record<string, unknown>;
}

/** One thing to write; `title` and `unit` count only when the write makes the stream. */
export type StreamWrite = { title?: string; unit?: string } & (
  | { value: number | string; at?: string }
  | { points: StreamPoint[] }
  | { item: StreamItemInput }
  | { items: StreamItemInput[]; replace?: boolean }
  | { remove: string[] }
);

export type StreamErrorCode = "name" | "reserved" | "kind" | "value" | "time" | "rate" | "limit" | "notFound";

/** A write or a read the store refuses. `message` is English, for the model and the script. */
export class StreamError extends Error {
  code: StreamErrorCode;
  constructor(code: StreamErrorCode, message: string) {
    super(message);
    this.name = "StreamError";
    this.code = code;
  }
}

export interface StreamsDeps {
  db: Db;
  bus: EventBus;
  now?: () => number;
  /** Plugin ids: a stream whose name starts with one is that plugin's to write. */
  pluginIds?: () => string[];
}

interface StreamRow {
  id: string;
  name: string;
  kind: string;
  title: string;
  unit: string | null;
  owner: string;
  external: number;
  retention_days: number;
  created_at: string;
  updated_at: string;
}

interface ChunkRow {
  start: number;
  n: number;
  min: number;
  max: number;
  sum: number;
  last_at: number;
  last: number;
  data: string;
}

interface ItemRow {
  key: string;
  at: string;
  external: number;
  data: string;
}

/** A row held in memory: the open one, or one changed and not yet written. */
interface MemRow {
  start: number;
  points: Pt[];
  dirty: boolean;
}

interface Mem {
  rows: Map<number, MemRow>;
  /** The newest row's start: the open one. */
  current?: number;
}

/** An item ready to store: its time as ISO, its data as the JSON that is kept. */
interface ItemPut {
  key: string;
  at: string;
  data: string;
}

/** What a write comes to, once checked. */
type Parsed = { kind: "series"; points: Pt[]; live: boolean } | { kind: "items"; put: ItemPut[]; remove: string[]; replace: boolean };

const CONTROL = /[\u0000-\u001f\u007f]/;
const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);

const WRITE_KEYS = ["value", "points", "item", "items", "remove"] as const;
const NUMERIC = /^-?\d+(?:\.\d+)?(?:e[+-]?\d+)?$/i;

/** A finite number, or a string that is just one ("412", "0.35"); anything else is not a value. */
function numberOf(v: unknown): number | undefined {
  if (typeof v === "number") return Number.isFinite(v) ? v : undefined;
  if (typeof v !== "string" || !NUMERIC.test(v.trim())) return undefined;
  const n = Number(v.trim());
  return Number.isFinite(n) ? n : undefined;
}

const show = (v: unknown): string => {
  let s: string;
  try {
    s = typeof v === "string" ? JSON.stringify(v) : (JSON.stringify(v) ?? String(v));
  } catch {
    s = String(v);
  }
  return s.length > 60 ? `${s.slice(0, 59)}…` : s;
};

export class Streams {
  private d: StreamsDeps;
  private now: () => number;
  /** Rows in memory, by stream id. */
  private open = new Map<string, Mem>();
  /** Points not yet told to the apps, and the timer that will tell them. */
  private pending = new Map<string, Pt[]>();
  private telling = new Map<string, NodeJS.Timeout>();
  /** Writes this minute, by key (a stream's values, a writer's points). */
  private rates = new Map<string, { minute: number; n: number }>();
  private timer?: NodeJS.Timeout;
  private beat?: NodeJS.Timeout;
  /** When this process last ran, and until when its write-outs wait after it did not (see AWAY_MS). */
  private lastBeat = 0;
  private holdUntil = 0;
  private lastPrune = 0;

  constructor(d: StreamsDeps) {
    this.d = d;
    this.now = d.now ?? Date.now;
  }

  // ----- reading -----

  /** Every stream, by name. */
  list(): Stream[] {
    const rows = this.d.db.prepare("select * from streams order by name").all() as unknown as StreamRow[];
    return rows.map((r) => this.view(r));
  }

  /** A stream by its id or its name, with its last value. */
  get(idOrName: string): Stream | undefined {
    const r = this.row(idOrName);
    return r ? this.view(r) : undefined;
  }

  /**
   * A series' range, [from, to] in epoch ms (the last day up to now when not given): its points when they are few for
   * `buckets`, else buckets. `last`: the newest that many points instead.
   */
  points(idOrName: string, o: { from?: number; to?: number; buckets?: number; last?: number } = {}): StreamRange {
    const st = this.need(idOrName);
    if (st.kind !== "series") throw new StreamError("kind", `"${st.name}" is a set of items, not a series: read its items`);
    if (o.last !== undefined) {
      const want = Math.max(1, Math.min(MAX_LAST, Math.floor(Number(o.last)) || 1));
      const got: Pt[] = [];
      for (const row of this.rowsDesc(st.id)) {
        for (let i = row.points.length - 1; i >= 0 && got.length < want; i--) got.push(row.points[i]);
        if (got.length >= want) break;
      }
      return { kind: "points", points: got.reverse() };
    }
    const to = Number.isFinite(o.to) ? (o.to as number) : this.now();
    const from = Number.isFinite(o.from) ? (o.from as number) : to - DEFAULT_RANGE_MS;
    const asked = Math.floor(Number(o.buckets ?? DEFAULT_BUCKETS));
    const buckets = Math.max(1, Math.min(MAX_BUCKETS, Number.isFinite(asked) ? asked : DEFAULT_BUCKETS));
    if (!(to >= from)) return { kind: "points", points: [] };
    const rows = this.rowsIn(st.id, from, to);
    const total = rows.reduce((n, r) => n + r.n, 0);
    const inRange = () => rows.flatMap((r) => r.points()).filter((p) => p[0] >= from && p[0] <= to);
    if (total <= 2 * buckets) return { kind: "points", points: inRange() };
    // `to` is in the range: the steps cover one millisecond past it.
    const end = to + 1;
    const stepMs = (end - from) / buckets;
    if (rows.length <= 4 * buckets) return { kind: "buckets", stepMs, buckets: bucketize(inRange(), from, end, buckets) };
    // Too many rows to unpack: each counts at its start (a row that began before the range, at the range's).
    return { kind: "buckets", stepMs, buckets: bucketizeRows(rows.map((r) => ({ ...r, start: Math.max(r.start, from) })), from, end, buckets) };
  }

  /** A set's items, the newest first. */
  items(idOrName: string, o: { limit?: number } = {}): StreamItem[] {
    const st = this.need(idOrName);
    if (st.kind !== "items") throw new StreamError("kind", `"${st.name}" is a series, not a set of items: read its points`);
    const asked = Math.floor(Number(o.limit ?? LIMITS.items));
    const limit = Math.max(1, Math.min(LIMITS.items, Number.isFinite(asked) ? asked : LIMITS.items));
    const rows = this.d.db.prepare("select key, at, external, data from stream_items where stream_id = ? order by at desc, key desc limit ?").all(st.id, limit) as unknown as ItemRow[];
    return rows.map((r) => {
      let data: Record<string, unknown> = {};
      try {
        const v = JSON.parse(r.data);
        if (isObject(v)) data = v;
      } catch {
        /* a row nobody can read shows as an empty record */
      }
      return { key: r.key, at: r.at, data, ...(r.external ? { external: true } : {}) };
    });
  }

  // ----- writing -----

  /** Throws StreamError for what `write` would refuse, except the rate limits; changes nothing. */
  check(name: string, w: StreamWrite, by: StreamWriter): void {
    this.parse(name, w, by);
  }

  /** Writes to a stream, making it when the name is free: its kind follows from what was written, its owner is the writer. */
  write(name: string, w: StreamWrite, by: StreamWriter): Stream {
    const { parsed, row } = this.parse(name, w, by);
    if (parsed.kind === "items") return this.writeItems(name, parsed, row, w, by);
    const rate = parsed.live ? { key: `v:${name}`, n: 1, max: LIMITS.valuesPerMinute as number, what: `"${name}" takes ${LIMITS.valuesPerMinute} values a minute` } : { key: `p:${by.owner}`, n: parsed.points.length, max: LIMITS.pointsPerMinute as number, what: `a writer sends ${LIMITS.pointsPerMinute} points a minute` };
    if (!this.take(rate.key, rate.n, rate.max, false)) throw new StreamError("rate", `Too fast: ${rate.what}. Write less often, or wait a minute.`);
    const st = row ?? this.create(name, parsed.kind, w, by);
    this.take(rate.key, rate.n, rate.max, true);
    this.append(st.id, parsed.points);
    return this.view(st);
  }

  /**
   * A stream's title, unit and keeping. A title or a unit that is given takes its mark from who gave it: set by a
   * writer whose text is outside content, cleared by any other (the mark says where the text now there came from).
   * The stream is external while either still has it.
   */
  save(idOrName: string, meta: { title?: string; unit?: string; retentionDays?: number }, by: StreamWriter): Stream {
    const st = this.need(idOrName);
    const m = isObject(meta) ? (meta as { title?: unknown; unit?: unknown; retentionDays?: unknown }) : {};
    const next = { ...st };
    if (m.title !== undefined) {
      if (typeof m.title !== "string" || !m.title.trim() || m.title.trim().length > LIMITS.titleMax) throw new StreamError("value", `The title of "${st.name}" must be 1 to ${LIMITS.titleMax} characters.`);
      next.title = m.title.trim();
    }
    if (m.unit !== undefined) {
      if (typeof m.unit !== "string" || m.unit.trim().length > LIMITS.unitMax) throw new StreamError("value", `The unit of "${st.name}" must be at most ${LIMITS.unitMax} characters.`);
      next.unit = m.unit.trim() || null;
    }
    if (m.retentionDays !== undefined) {
      if (typeof m.retentionDays !== "number" || !Number.isInteger(m.retentionDays) || m.retentionDays < 1 || m.retentionDays > LIMITS.retentionMax)
        throw new StreamError("value", `"${st.name}" is kept a whole number of days, 1 to ${LIMITS.retentionMax}.`);
      next.retention_days = m.retentionDays;
    }
    // Each text has its own mark: a clean unit does not make an outside title clean. No unit is no text.
    if (m.title !== undefined) next.external = by.external ? next.external | OUTSIDE_TITLE : next.external & ~OUTSIDE_TITLE;
    if (m.unit !== undefined) next.external = by.external && next.unit ? next.external | OUTSIDE_UNIT : next.external & ~OUTSIDE_UNIT;
    next.updated_at = new Date(this.now()).toISOString();
    this.d.db.prepare("update streams set title = ?, unit = ?, retention_days = ?, external = ?, updated_at = ? where id = ?").run(next.title, next.unit, next.retention_days, next.external, next.updated_at, st.id);
    const view = this.view(next);
    this.d.bus.emit("stream.updated", view);
    return view;
  }

  /** Deletes a stream with everything in it. */
  delete(idOrName: string): boolean {
    const st = this.row(idOrName);
    if (!st) return false;
    tx(this.d.db, () => {
      this.d.db.prepare("delete from stream_chunks where stream_id = ?").run(st.id);
      this.d.db.prepare("delete from stream_items where stream_id = ?").run(st.id);
      this.d.db.prepare("delete from streams where id = ?").run(st.id);
    });
    this.open.delete(st.id);
    this.pending.delete(st.id);
    clearTimeout(this.telling.get(st.id));
    this.telling.delete(st.id);
    this.d.bus.emit("stream.deleted", { id: st.id });
    return true;
  }

  // ----- the leading hub's life -----

  /** The write-out timer and the daily pruning: for the hub that leads. */
  start(): void {
    if (this.timer) return;
    // Rows another leader wrote while this hub stood by are read afresh: nothing from an earlier lead is trusted.
    this.open.clear();
    this.pending.clear();
    this.lastBeat = this.now();
    this.holdUntil = 0;
    this.prune();
    this.timer = setInterval(() => this.tick(), FLUSH_MS);
    this.timer.unref?.();
    this.beat = setInterval(() => this.alive(), BEAT_MS);
    this.beat.unref?.();
  }

  /** Writes the tail out, stops the timers and lets the rows in memory go: from here the database is what is read. */
  stop(): void {
    this.flush();
    this.halt();
    for (const id of [...this.pending.keys()]) this.tell(id);
    this.open.clear();
  }

  /** Forgets the unwritten tail: this hub lost the lead while it slept, and its rows would beat the new leader's. */
  dropTail(): void {
    this.halt();
    this.open.clear();
    this.pending.clear();
  }

  /** Writes every changed row out now. */
  flush(): void {
    if (![...this.open.values()].some((m) => [...m.rows.values()].some((r) => r.dirty))) return;
    tx(this.d.db, () => {
      for (const [id, m] of this.open) this.writeOut(id, m, true);
    });
  }

  /** Deletes the rows that lie wholly before what their stream keeps. */
  prune(): void {
    this.lastPrune = this.now();
    const streams = this.d.db.prepare("select id, retention_days from streams where kind = 'series'").all() as unknown as Array<{ id: string; retention_days: number }>;
    const del = this.d.db.prepare("delete from stream_chunks where stream_id = ? and last_at < ?");
    for (const s of streams) del.run(s.id, this.lastPrune - s.retention_days * DAY_MS);
  }

  /** Notes that the process runs; a gap since the last note means it did not, and holds the write-outs (AWAY_MS). */
  private alive(): number {
    const now = this.now();
    if (now - this.lastBeat > AWAY_MS) this.holdUntil = now + HOLD_MS;
    this.lastBeat = now;
    return now;
  }

  private tick(): void {
    const now = this.alive();
    // The hub slept: the cluster first decides who leads (a stale leader drops its tail). A later tick writes.
    if (now < this.holdUntil) return;
    try {
      this.flush();
      if (now - this.lastPrune >= DAY_MS) this.prune();
      const minute = Math.floor(now / MINUTE_MS);
      for (const [k, r] of this.rates) if (r.minute !== minute) this.rates.delete(k);
    } catch (e) {
      console.log(`[piomio] data streams were not written out: ${(e as Error)?.message ?? e}`);
    }
  }

  private halt(): void {
    clearInterval(this.timer);
    this.timer = undefined;
    clearInterval(this.beat);
    this.beat = undefined;
    for (const t of this.telling.values()) clearTimeout(t);
    this.telling.clear();
  }

  // ----- inside -----

  private row(idOrName: string): StreamRow | undefined {
    if (typeof idOrName !== "string" || !idOrName) return undefined;
    return (this.d.db.prepare("select * from streams where id = ?").get(idOrName) ?? this.d.db.prepare("select * from streams where name = ?").get(idOrName)) as unknown as StreamRow | undefined;
  }

  private need(idOrName: string): StreamRow {
    const r = this.row(idOrName);
    if (!r) throw new StreamError("notFound", `No stream ${show(idOrName)}. See stream_list.`);
    return r;
  }

  private view(r: StreamRow): Stream {
    const s: Stream = {
      id: r.id,
      name: r.name,
      kind: r.kind as StreamKind,
      title: r.title,
      ...(r.unit ? { unit: r.unit } : {}),
      owner: r.owner,
      external: !!r.external,
      retentionDays: r.retention_days,
      createdAt: r.created_at,
      updatedAt: r.updated_at,
    };
    if (s.kind === "series") {
      const last = this.last(r.id);
      if (last) s.last = { at: new Date(last[0]).toISOString(), value: last[1] };
    } else s.count = (this.d.db.prepare("select count(*) as n from stream_items where stream_id = ?").get(r.id) as { n: number }).n;
    return s;
  }

  /** A series' newest point: the open row's when it is in memory, else the newest stored row's. */
  private last(id: string): Pt | undefined {
    const m = this.open.get(id);
    const cur = m?.current !== undefined ? m.rows.get(m.current) : undefined;
    if (cur?.points.length) return cur.points[cur.points.length - 1];
    const r = this.d.db.prepare("select last_at, last from stream_chunks where stream_id = ? order by start desc limit 1").get(id) as { last_at: number; last: number } | undefined;
    return r ? [r.last_at, r.last] : undefined;
  }

  /** What a write comes to, and the stream it is for when there is one. Throws for what cannot be written. */
  private parse(name: string, given_: StreamWrite, by: StreamWriter): { parsed: Parsed; row?: StreamRow } {
    const w = (given_ && typeof given_ === "object" ? given_ : {}) as StreamWrite;
    const bad = streamNameError(name);
    if (bad) throw new StreamError("name", bad);
    const prefix = streamPrefix(name);
    if ((this.d.pluginIds?.() ?? []).includes(prefix) && by.owner !== `plugin:${prefix}`) throw new StreamError("reserved", `"${name}" belongs to the ${prefix} plugin: only it writes to streams under "${prefix}/". Pick another name.`);
    const given = WRITE_KEYS.filter((k) => (w as Record<string, unknown>)[k] !== undefined);
    if (given.length !== 1) throw new StreamError("value", given.length ? `Give one of ${WRITE_KEYS.join(", ")} to "${name}", not ${given.join(" and ")} together.` : `Nothing to write to "${name}": give one of ${WRITE_KEYS.join(", ")}.`);
    // By its name alone: a name that reads like another stream's id is not that stream.
    const row = this.d.db.prepare("select * from streams where name = ?").get(name) as unknown as StreamRow | undefined;
    const kind: StreamKind = given[0] === "value" || given[0] === "points" ? "series" : "items";
    if (row && row.kind !== kind) throw new StreamError("kind", row.kind === "series" ? `"${name}" is a series (one number over time): it takes value or points, not items.` : `"${name}" is a set of items: it takes item, items or remove, not a value.`);
    if (!row) {
      if (w.title !== undefined && (typeof w.title !== "string" || !w.title.trim() || w.title.trim().length > LIMITS.titleMax)) throw new StreamError("value", `The title of "${name}" must be 1 to ${LIMITS.titleMax} characters.`);
      if (w.unit !== undefined && (typeof w.unit !== "string" || w.unit.trim().length > LIMITS.unitMax)) throw new StreamError("value", `The unit of "${name}" must be at most ${LIMITS.unitMax} characters.`);
      const count = (this.d.db.prepare("select count(*) as n from streams").get() as { n: number }).n;
      if (count >= LIMITS.streams) throw new StreamError("limit", `The hub holds ${LIMITS.streams} streams already: delete one that is not needed before making "${name}".`);
    }
    if (kind !== "series") return { parsed: this.parseItems(name, w, given[0], row), row };
    const keep = (row?.retention_days ?? LIMITS.retentionDefault) * DAY_MS;
    const now = this.now();
    const point = (p: { value?: unknown; at?: unknown }): Pt => {
      const value = numberOf(p?.value);
      if (value === undefined) throw new StreamError("value", `A value written to "${name}" must be a finite number, not ${show(p?.value)}.`);
      let at = now;
      if (p.at !== undefined) {
        at = typeof p.at === "string" ? Date.parse(p.at) : NaN;
        if (!Number.isFinite(at)) throw new StreamError("time", `A point's time written to "${name}" must be an ISO date and time like ${new Date(now).toISOString()}, not ${show(p.at)}.`);
        if (at > now + LIMITS.futureMs) throw new StreamError("time", `A point written to "${name}" is dated ahead of now (${show(p.at)}): at most ${LIMITS.futureMs / MINUTE_MS} minutes ahead.`);
        if (at < now - keep) throw new StreamError("time", `A point written to "${name}" is older than the stream keeps (${keep / DAY_MS} days): ${show(p.at)}.`);
      }
      return [at, value];
    };
    if ("value" in w && given[0] === "value") return { parsed: { kind, points: [point(w)], live: true }, row };
    const list = (w as { points: unknown }).points;
    if (!Array.isArray(list) || !list.length) throw new StreamError("value", `points written to "${name}" must be a list of { at, value } with at least one.`);
    if (list.length > LIMITS.pointsPerCall) throw new StreamError("limit", `One call writes at most ${LIMITS.pointsPerCall} points to "${name}": send ${list.length} in several calls.`);
    return { parsed: { kind, points: list.map((p) => point(p ?? {})).sort((a, b) => a[0] - b[0]), live: false }, row };
  }

  /** A write to a set, checked: each item's key, time and size, and the set's size once it is written. */
  private parseItems(name: string, w: StreamWrite, given: "item" | "items" | "remove" | string, row: StreamRow | undefined): Parsed {
    const now = new Date(this.now()).toISOString();
    if (given === "remove") {
      const keys = (w as { remove: unknown }).remove;
      if (!Array.isArray(keys) || !keys.every((k) => typeof k === "string")) throw new StreamError("value", `remove on "${name}" must be a list of keys.`);
      if (!row) throw new StreamError("notFound", `No stream "${name}" to remove items from. See stream_list.`);
      return { kind: "items", put: [], remove: keys as string[], replace: false };
    }
    const replace = given === "items" && (w as { replace?: unknown }).replace === true;
    const list = given === "item" ? [(w as { item: unknown }).item] : (w as { items: unknown }).items;
    if (!Array.isArray(list) || (!list.length && !replace)) throw new StreamError("value", `items written to "${name}" must be a list of { key, data } with at least one.`);
    const put = new Map<string, ItemPut>();
    for (const it of list as unknown[]) {
      if (!isObject(it) || typeof it.key !== "string" || !it.key || it.key.length > LIMITS.keyMax || CONTROL.test(it.key))
        throw new StreamError("value", `An item written to "${name}" needs a key of 1 to ${LIMITS.keyMax} plain characters, not ${show(isObject(it) ? it.key : it)}.`);
      if (!isObject(it.data)) throw new StreamError("value", `The data of item "${it.key}" written to "${name}" must be a JSON object like { "title": "…" }, not ${show(it.data)}.`);
      let at = now;
      if (it.at !== undefined) {
        const ms = typeof it.at === "string" ? Date.parse(it.at) : NaN;
        if (!Number.isFinite(ms)) throw new StreamError("time", `The time of item "${it.key}" written to "${name}" must be an ISO date and time like ${now}, not ${show(it.at)}.`);
        at = new Date(ms).toISOString();
      }
      const data = JSON.stringify(it.data);
      if (Buffer.byteLength(data) > LIMITS.itemBytes) throw new StreamError("limit", `Item "${it.key}" written to "${name}" is over ${LIMITS.itemBytes / 1024} KB: keep less in it.`);
      put.set(it.key, { key: it.key, at, data });
    }
    // The set's size once written (before the oldest go past the count).
    const sizes = new Map<string, number>();
    if (row && !replace) for (const r of this.d.db.prepare("select key, length(cast(data as blob)) as b from stream_items where stream_id = ?").all(row.id) as unknown as Array<{ key: string; b: number }>) sizes.set(r.key, r.b);
    for (const it of put.values()) sizes.set(it.key, Buffer.byteLength(it.data));
    let bytes = 0;
    for (const b of sizes.values()) bytes += b;
    if (bytes > LIMITS.itemsBytes) throw new StreamError("limit", `"${name}" would hold over ${LIMITS.itemsBytes / (1024 * 1024)} MB of items: keep less in each, or fewer.`);
    return { kind: "items", put: [...put.values()], remove: [], replace };
  }

  private writeItems(name: string, p: Extract<Parsed, { kind: "items" }>, row: StreamRow | undefined, w: StreamWrite, by: StreamWriter): Stream {
    const have = new Map<string, ItemRow>();
    if (row) for (const r of this.d.db.prepare("select key, at, external, data from stream_items where stream_id = ?").all(row.id) as unknown as ItemRow[]) have.set(r.key, r);
    const mark = by.external ? 1 : 0;
    // An item that is there just as it is written is not touched: a snapshot taken again rewrites only what moved.
    const fresh = p.put.filter((it) => {
      const e = have.get(it.key);
      return !e || e.at !== it.at || e.data !== it.data || e.external !== mark;
    });
    const rate = `i:${by.owner}`;
    if (!this.take(rate, fresh.length, LIMITS.itemsPerMinute, false)) throw new StreamError("rate", `Too fast: a writer writes ${LIMITS.itemsPerMinute} items a minute. Write fewer, or wait a minute.`);
    const st = row ?? this.create(name, "items", w, by);
    this.take(rate, fresh.length, LIMITS.itemsPerMinute, true);
    const kept = new Set(p.put.map((it) => it.key));
    const gone = [...(p.replace ? [...have.keys()].filter((k) => !kept.has(k)) : []), ...p.remove.filter((k) => have.has(k))];
    if (!fresh.length && !gone.length) return this.view(st);
    tx(this.d.db, () => {
      const del = this.d.db.prepare("delete from stream_items where stream_id = ? and key = ?");
      for (const k of gone) del.run(st.id, k);
      const put = this.d.db.prepare(
        "insert into stream_items(stream_id, key, at, external, data) values (?,?,?,?,?) on conflict(stream_id, key) do update set at = excluded.at, external = excluded.external, data = excluded.data",
      );
      for (const it of fresh) put.run(st.id, it.key, it.at, mark, it.data);
      const over = (this.d.db.prepare("select count(*) as n from stream_items where stream_id = ?").get(st.id) as { n: number }).n - LIMITS.items;
      if (over > 0) this.d.db.prepare("delete from stream_items where stream_id = ? and key in (select key from stream_items where stream_id = ? order by at, key limit ?)").run(st.id, st.id, over);
    });
    this.d.bus.emit("stream.items", { id: st.id });
    return this.view(st);
  }

  private create(name: string, kind: StreamKind, w: StreamWrite, by: StreamWriter): StreamRow {
    const at = new Date(this.now()).toISOString();
    const title = typeof w.title === "string" ? w.title.trim() : "";
    const unit = typeof w.unit === "string" ? w.unit.trim() : "";
    const row: StreamRow = {
      id: newId("str_"),
      name,
      kind,
      title: title || name,
      unit: unit || null,
      owner: by.owner,
      // A name and numbers carry no text from outside: only a title or a unit can, each with its own mark.
      external: by.external ? (title ? OUTSIDE_TITLE : 0) | (unit ? OUTSIDE_UNIT : 0) : 0,
      retention_days: LIMITS.retentionDefault,
      created_at: at,
      updated_at: at,
    };
    this.d.db
      .prepare("insert into streams(id, name, kind, title, unit, owner, external, retention_days, created_at, updated_at) values (?,?,?,?,?,?,?,?,?,?)")
      .run(row.id, row.name, row.kind, row.title, row.unit, row.owner, row.external, row.retention_days, row.created_at, row.updated_at);
    this.d.bus.emit("stream.updated", this.view(row));
    return row;
  }

  /** Counts `n` against a minute's limit; false when it would pass it. `commit` false only asks. */
  private take(key: string, n: number, max: number, commit: boolean): boolean {
    const minute = Math.floor(this.now() / MINUTE_MS);
    let r = this.rates.get(key);
    if (!r || r.minute !== minute) r = { minute, n: 0 };
    if (r.n + n > max) return false;
    if (commit) this.rates.set(key, { minute, n: r.n + n });
    return true;
  }

  private mem(id: string): Mem {
    let m = this.open.get(id);
    if (m) return m;
    m = { rows: new Map() };
    const r = this.d.db.prepare("select start, data from stream_chunks where stream_id = ? order by start desc limit 1").get(id) as { start: number; data: string } | undefined;
    if (r) {
      m.rows.set(r.start, { start: r.start, points: unpack(r.start, r.data), dirty: false });
      m.current = r.start;
    }
    this.open.set(id, m);
    return m;
  }

  /** The row a point at `at` belongs to: the one with the greatest start not after it, in memory or stored. */
  private target(id: string, m: Mem, at: number): MemRow | undefined {
    const cur = m.current !== undefined ? m.rows.get(m.current) : undefined;
    if (cur && at >= cur.start) return cur;
    let best: MemRow | undefined;
    for (const r of m.rows.values()) if (r.start <= at && (!best || r.start > best.start)) best = r;
    const stored = this.d.db.prepare("select start, data from stream_chunks where stream_id = ? and start <= ? order by start desc limit 1").get(id, at) as { start: number; data: string } | undefined;
    if (stored && (!best || stored.start > best.start)) {
      best = { start: stored.start, points: unpack(stored.start, stored.data), dirty: false };
      m.rows.set(best.start, best);
    }
    return best;
  }

  /** Points (sorted by time) into their rows. Only the open row waits for the write-out: the others are written now. */
  private append(id: string, points: Pt[]): void {
    const m = this.mem(id);
    for (const p of points) {
      const row = this.target(id, m, p[0]);
      // A row takes a point inside its span, or after it while the row is open: not full and not too long.
      const takes = !!row && row.points.length > 0 && (p[0] <= row.points[row.points.length - 1][0] || (row.points.length < CHUNK_POINTS && p[0] - row.start < CHUNK_SPAN_MS));
      if (row && (takes || !row.points.length)) {
        row.points = insert(row.points, p);
        row.dirty = true;
        // Late points between a row's own can make it any length: past ROW_MAX its later half becomes a row of its
        // own (from that half's first point on, so rows still do not cross), and each stays cheap to pack and send.
        if (row.points.length > ROW_MAX) {
          const tail = row.points.slice(row.points.length >> 1);
          row.points = row.points.slice(0, row.points.length >> 1);
          m.rows.set(tail[0][0], { start: tail[0][0], points: tail, dirty: true });
          if (m.current === row.start) m.current = tail[0][0];
        }
      } else {
        m.rows.set(p[0], { start: p[0], points: [p], dirty: true });
        if (m.current === undefined || p[0] > m.current) m.current = p[0];
      }
    }
    if ([...m.rows.values()].some((r) => r.start !== m.current)) tx(this.d.db, () => this.writeOut(id, m, false));
    const wait = this.pending.get(id) ?? [];
    wait.push(...points);
    this.pending.set(id, wait.length > MAX_LAST ? wait.slice(-MAX_LAST) : wait);
    if (!this.telling.has(id)) {
      const t = setTimeout(() => this.tell(id), POINTS_EVENT_MS);
      t.unref?.();
      this.telling.set(id, t);
    }
  }

  private tell(id: string): void {
    clearTimeout(this.telling.get(id));
    this.telling.delete(id);
    const points = this.pending.get(id);
    this.pending.delete(id);
    if (points?.length) this.d.bus.emit("stream.points", { id, points });
  }

  /** Writes a stream's changed rows; `all` false leaves the open one in memory. Rows that are not the open one leave memory. */
  private writeOut(id: string, m: Mem, all: boolean): void {
    const put = this.d.db.prepare(
      "insert into stream_chunks(stream_id, start, n, min, max, sum, last_at, last, data) values (?,?,?,?,?,?,?,?,?) " +
        "on conflict(stream_id, start) do update set n = excluded.n, min = excluded.min, max = excluded.max, sum = excluded.sum, last_at = excluded.last_at, last = excluded.last, data = excluded.data",
    );
    for (const r of [...m.rows.values()]) {
      const isOpen = r.start === m.current;
      if (r.dirty && r.points.length && (all || !isOpen)) {
        const s = summary(r.points);
        put.run(id, r.start, s.n, s.min, s.max, s.sum, s.lastAt, s.last, pack(r.start, r.points));
        r.dirty = false;
      }
      if (!isOpen) m.rows.delete(r.start);
    }
  }

  /** A stream's rows, newest first: those in memory stand in for their stored ones. */
  private *rowsDesc(id: string): Generator<{ start: number; points: Pt[] }> {
    const m = this.open.get(id);
    const mem = m ? [...m.rows.values()].filter((r) => r.points.length).sort((a, b) => b.start - a.start) : [];
    let mi = 0;
    let before = Number.MAX_SAFE_INTEGER;
    const page = this.d.db.prepare("select start, data from stream_chunks where stream_id = ? and start < ? order by start desc limit ?");
    for (;;) {
      const rows = page.all(id, before, PAGE) as unknown as Array<{ start: number; data: string }>;
      for (const r of rows) {
        while (mi < mem.length && mem[mi].start > r.start) yield mem[mi++];
        if (mi < mem.length && mem[mi].start === r.start) yield mem[mi++];
        else yield { start: r.start, points: unpack(r.start, r.data) };
        before = r.start;
      }
      if (rows.length < PAGE) break;
    }
    while (mi < mem.length) yield mem[mi++];
  }

  /** The rows that touch [from, to], oldest first, each with its summary and a way to its points. */
  private rowsIn(id: string, from: number, to: number): Array<{ start: number; points: () => Pt[] } & ChunkSummary> {
    const stored = this.d.db.prepare("select start, n, min, max, sum, last_at, last, data from stream_chunks where stream_id = ? and start <= ? and last_at >= ? order by start").all(id, to, from) as unknown as ChunkRow[];
    const out = new Map<number, { start: number; points: () => Pt[] } & ChunkSummary>();
    for (const r of stored) out.set(r.start, { start: r.start, n: r.n, min: r.min, max: r.max, sum: r.sum, lastAt: r.last_at, last: r.last, points: () => unpack(r.start, r.data) });
    for (const r of this.open.get(id)?.rows.values() ?? []) {
      if (!r.points.length) continue;
      const s = summary(r.points);
      if (r.start <= to && s.lastAt >= from) out.set(r.start, { start: r.start, ...s, points: () => r.points });
      else out.delete(r.start);
    }
    return [...out.values()].sort((a, b) => a.start - b.start);
  }
}

