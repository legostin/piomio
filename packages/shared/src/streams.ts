// Data streams (core streams/): the limits, the periods and the name rule, shared by the hub and the apps.
import type { StreamPeriod } from "./types.ts";

/** How far back a chart looks, shortest first. */
export const STREAM_PERIODS: readonly StreamPeriod[] = ["1h", "6h", "24h", "7d", "30d"];

export const STREAM_LIMITS = {
  /** Streams a hub holds. */
  streams: 500,
  /** Points a minute per stream, written as they happen. */
  valuesPerMinute: 60,
  /** Dated points one call may carry (a backfill), and how many a writer may send a minute. */
  pointsPerCall: 500,
  pointsPerMinute: 5000,
  /** Items a writer may write a minute; items, and their bytes in all, a stream holds; bytes of one item's data. */
  itemsPerMinute: 600,
  items: 1000,
  itemsBytes: 1024 * 1024,
  itemBytes: 16 * 1024,
  /** Days a series is kept: by default, and at most. */
  retentionDefault: 30,
  retentionMax: 365,
  /** How far ahead of the hub's clock a point may be dated. */
  futureMs: 5 * 60_000,
  nameMax: 96,
  titleMax: 120,
  unitMax: 16,
  keyMax: 128,
} as const;

const SEGMENT = /^[a-z0-9][a-z0-9_.-]*$/;

/** Why `name` cannot be a stream's name (English, for the model and the script), or undefined when it can. */
export function streamNameError(name: unknown): string | undefined {
  const rule = `a stream's name is lower-case segments of letters, digits, "_", "." and "-" joined by "/" (like "site/api/ms"), ${STREAM_LIMITS.nameMax} characters at most`;
  if (typeof name !== "string" || !name) return `No stream name: ${rule}`;
  if (name.length > STREAM_LIMITS.nameMax) return `The stream name is too long: ${rule}`;
  if (!name.split("/").every((s) => SEGMENT.test(s))) return `"${name.slice(0, 120)}" cannot be a stream's name: ${rule}`;
  return undefined;
}

/** The first segment of a stream's name: a plugin's id there makes the stream that plugin's. */
export function streamPrefix(name: string): string {
  return name.split("/")[0];
}
