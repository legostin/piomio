// The hub's data streams (/api/streams), kept current by "stream.updated", "stream.deleted", "stream.points" and
// "stream.items", and a series' range for a chart that follows new points as they come.
import { useEffect, useRef, useState } from "react";
import type { Stream, StreamItem, StreamPeriod, StreamRange, UiEvent } from "@piomio/shared";
import { api, errorText } from "../lib/api";
import { createStore } from "../lib/store";
import { chartRows, rangeOf, withLive, type ChartRow } from "../lib/streams";
import { hubEvents, reconnected } from "./app";

export const streams = createStore<Stream[] | null>(null);

/** How many points a chart asks for: over twice this many in the period come as steps. */
const CHART_BUCKETS = 240;
/** A chart drawn as steps is read again this long after new points came, at most this often. */
const REFETCH_MS = 20_000;
const TABLES = ["streams", "stream_chunks", "stream_items"];

const byName = (list: Stream[]) => list.slice().sort((a, b) => a.name.localeCompare(b.name));
const upsert = (list: Stream[], s: Stream): Stream[] => byName([...list.filter((x) => x.id !== s.id), s]);

let loading: Promise<void> | undefined;
let wired = false;

export function refreshStreams(): Promise<void> {
  loading ??= (async () => {
    try {
      streams.set(byName(await api.get<Stream[]>("/api/streams")));
    } catch {
      /* a hub from before data streams: the section stays empty */
      if (!streams.get()) streams.set([]);
    } finally {
      loading = undefined;
    }
  })();
  return loading;
}

export function ensureStreams(): void {
  if (!wired) {
    wired = true;
    hubEvents.on(onStreamEvent);
    reconnected.on(() => void (streams.get() && refreshStreams()));
  }
  if (!streams.get() && !loading) void refreshStreams();
}

export function clearStreams(): void {
  streams.set(null);
}

async function refreshOne(id: string): Promise<void> {
  try {
    const s = await api.get<Stream>(`/api/streams/${encodeURIComponent(id)}`);
    streams.set((list) => (list ? upsert(list, s) : list));
  } catch {
    /* gone meanwhile: "stream.deleted" takes it out */
  }
}

export function onStreamEvent(e: UiEvent): void {
  switch (e.type) {
    case "stream.updated":
      // The event's stream carries its last value as the hub had it; a newer point may already be here.
      streams.set((list) => (list ? upsert(list, { ...e.data, last: newer(list.find((x) => x.id === e.data.id)?.last, e.data.last) }) : list));
      break;
    case "stream.deleted":
      streams.set((list) => (list ? list.filter((s) => s.id !== e.data.id) : list));
      break;
    case "stream.points": {
      const p = e.data.points[e.data.points.length - 1];
      if (!p) break;
      const last = { at: new Date(p[0]).toISOString(), value: p[1] };
      streams.set((list) => (list ? list.map((s) => (s.id === e.data.id ? { ...s, last: newer(s.last, last) } : s)) : list));
      break;
    }
    case "stream.items":
      if (streams.get()) void refreshOne(e.data.id);
      break;
    case "replica.synced":
      // Rows came from another replica (this hub does not lead): what is shown is read again.
      if (streams.get() && e.data.tables.some((t) => TABLES.includes(t))) void refreshStreams();
      break;
  }
}

function newer(a: Stream["last"], b: Stream["last"]): Stream["last"] {
  if (!a) return b;
  if (!b) return a;
  return b.at >= a.at ? b : a;
}

export async function saveStream(id: string, patch: { title?: string; unit?: string; retentionDays?: number }): Promise<Stream> {
  const s = await api.patch<Stream>(`/api/streams/${encodeURIComponent(id)}`, patch);
  streams.set((list) => (list ? upsert(list, s) : list));
  return s;
}

export async function deleteStream(id: string): Promise<void> {
  await api.del(`/api/streams/${encodeURIComponent(id)}`);
  streams.set((list) => (list ? list.filter((s) => s.id !== id) : list));
}

/**
 * A series' rows for a chart over a period ending now, kept current: new points are added as they come while the
 * chart shows points, and it is read again when it shows steps (or the hub was away).
 */
export function useStreamRange(id: string, period: StreamPeriod): { rows: ChartRow[]; from: number; to: number; loading: boolean; error?: string; reload(): void } {
  const [state, setState] = useState<{ rows: ChartRow[]; from: number; to: number; steps: boolean; loading: boolean; error?: string }>(() => ({ rows: [], ...rangeOf(period, Date.now()), steps: false, loading: true }));
  /** The newest request: an answer to an earlier one (another period, a reload since) is dropped. */
  const latest = useRef(0);
  const again = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  const load = (quiet = false) => {
    const asked = ++latest.current;
    const { from, to } = rangeOf(period, Date.now());
    if (!quiet) setState((s) => ({ ...s, loading: true, error: undefined }));
    api.get<StreamRange>(`/api/streams/${encodeURIComponent(id)}/points?from=${from}&to=${to}&buckets=${CHART_BUCKETS}`).then(
      (r) => asked === latest.current && setState({ rows: chartRows(r), from, to, steps: r.kind === "buckets", loading: false }),
      (e) => asked === latest.current && setState((s) => ({ ...s, loading: false, error: errorText(e) })),
    );
  };

  useEffect(() => {
    load();
    const offEvents = hubEvents.on((e) => {
      if (e.type !== "stream.points" || e.data.id !== id) return;
      setState((s) => {
        if (s.loading) return s;
        if (s.steps) {
          again.current ??= setTimeout(() => {
            again.current = undefined;
            load(true);
          }, REFETCH_MS);
          return s;
        }
        const { from, to } = rangeOf(period, Date.now());
        return { ...s, rows: withLive(s.rows, e.data.points, from), from, to };
      });
    });
    const offBack = reconnected.on(() => load(true));
    return () => {
      latest.current++;
      offEvents();
      offBack();
      clearTimeout(again.current);
      again.current = undefined;
    };
  }, [id, period]);

  return { rows: state.rows, from: state.from, to: state.to, loading: state.loading, error: state.error, reload: () => load() };
}

/** A set's items, newest first, read again when they change. */
export function useStreamItems(id: string): { items: StreamItem[] | undefined; error?: string } {
  const [items, setItems] = useState<StreamItem[]>();
  const [error, setError] = useState<string>();
  useEffect(() => {
    let live = true;
    const load = () =>
      api.get<StreamItem[]>(`/api/streams/${encodeURIComponent(id)}/items?limit=200`).then(
        (r) => live && (setItems(r), setError(undefined)),
        (e) => live && setError(errorText(e)),
      );
    void load();
    const offEvents = hubEvents.on((e) => {
      if (e.type === "stream.items" && e.data.id === id) void load();
    });
    const offBack = reconnected.on(() => void load());
    return () => {
      live = false;
      offEvents();
      offBack();
    };
  }, [id]);
  return { items, error };
}
