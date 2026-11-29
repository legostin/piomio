// Data streams on the screen (Settings → Data streams, and dashboards after it): a period as a range, a range as chart
// rows, live points, a value with its unit, who made a stream. Pure.
import type { StreamPeriod, StreamRange } from "@piomio/shared";

const HOUR = 3_600_000;

export const PERIOD_MS: Record<StreamPeriod, number> = { "1h": HOUR, "6h": 6 * HOUR, "24h": 24 * HOUR, "7d": 7 * 24 * HOUR, "30d": 30 * 24 * HOUR };

export function rangeOf(period: StreamPeriod, now: number): { from: number; to: number } {
  return { from: now - PERIOD_MS[period], to: now };
}

/** A point of a chart: `min` and `max` when it stands for a step of several points. */
export interface ChartRow {
  at: number;
  value: number;
  min?: number;
  max?: number;
}

/** A range as chart rows: a point as it is, a bucket as its mean with its least and greatest. */
export function chartRows(r: StreamRange): ChartRow[] {
  return r.kind === "points" ? r.points.map(([at, value]) => ({ at, value })) : r.buckets.map(([at, min, avg, max]) => ({ at, value: avg, min, max }));
}

/** Rows with the points that came over the socket: one row per time (the newer wins), sorted, those before `from` dropped. */
export function withLive(rows: ChartRow[], points: Array<[number, number]>, from: number): ChartRow[] {
  const by = new Map<number, ChartRow>();
  for (const r of rows) by.set(r.at, r);
  for (const [at, value] of points) by.set(at, { at, value });
  return [...by.values()].filter((r) => r.at >= from).sort((a, b) => a.at - b.at);
}

/** "412 ms", "0.123", "1 380 ms" in Russian digits: three decimals at most (one from a hundred up), the unit after a space. */
export function formatStreamValue(v: number, unit: string | undefined, locale: string): string {
  const n = new Intl.NumberFormat(locale, { maximumFractionDigits: Math.abs(v) >= 100 ? 1 : 3 }).format(v);
  return unit ? `${n} ${unit}` : n;
}

/** Who made a stream, from its owner ("agent:ada", "trigger:t_1", "plugin:uptime", "user"). */
export function ownerKind(owner: string): { kind: "agent" | "trigger" | "plugin" | "user" | "other"; id: string } {
  if (owner === "user") return { kind: "user", id: "" };
  const i = owner.indexOf(":");
  const kind = i > 0 ? owner.slice(0, i) : "";
  if (kind === "agent" || kind === "trigger" || kind === "plugin") return { kind, id: owner.slice(i + 1) };
  return { kind: "other", id: owner };
}

const MINUTE = 60_000;
/** Steps between a time axis' marks, shortest first. */
const TICK_STEPS = [5 * MINUTE, 10 * MINUTE, 15 * MINUTE, 30 * MINUTE, HOUR, 2 * HOUR, 3 * HOUR, 4 * HOUR, 6 * HOUR, 12 * HOUR, 24 * HOUR, 48 * HOUR, 7 * 24 * HOUR];
const MAX_TICKS = 6;

/**
 * Where a time axis over [from, to] gets its marks: at most six, on round times of the person's clock (every four
 * hours of a day, every ten minutes of an hour). `offsetMin`: their clock's minutes east of UTC.
 */
export function timeTicks(from: number, to: number, offsetMin = -new Date(to).getTimezoneOffset()): number[] {
  if (!(to > from)) return [];
  const step = TICK_STEPS.find((s) => (to - from) / s <= MAX_TICKS) ?? TICK_STEPS[TICK_STEPS.length - 1];
  const off = offsetMin * MINUTE;
  const out: number[] = [];
  for (let at = Math.ceil((from + off) / step) * step - off; at <= to && out.length < MAX_TICKS; at += step) out.push(at);
  return out;
}
