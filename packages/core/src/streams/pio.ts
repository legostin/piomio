// The hub's data streams as a trigger's script reaches them (pio.streams; signals/pipeline.ts holds a run's writes
// until its outcome). A script gets numbers and records, never a title or a unit that came from outside content.
import type { PipelineStreams, StreamRead } from "../signals/host.ts";
import { StreamError, type Streams } from "./store.ts";

const LAST_DEFAULT = 60;
const LAST_MAX = 500;
const ITEMS_MAX = 100;

export function pipelineStreams(streams: Streams, now: () => number = Date.now): PipelineStreams {
  return {
    check: (name, w, by) => streams.check(name, w, by),
    write: (name, w, by) => void streams.write(name, w, by),
    read(name, o): StreamRead {
      const st = typeof name === "string" ? streams.get(name) : undefined;
      if (!st) throw new StreamError("notFound", `No stream ${JSON.stringify(name)}.`);
      if (st.kind === "items") {
        const items = streams.items(st.id, { limit: ITEMS_MAX });
        return { kind: "items", items: items.map((it) => ({ key: it.key, at: it.at, data: it.data })), external: items.some((it) => it.external) };
      }
      const sinceMin = typeof o?.sinceMin === "number" && o.sinceMin > 0 ? o.sinceMin : undefined;
      const want = sinceMin !== undefined ? LAST_MAX : Math.max(1, Math.min(LAST_MAX, Math.floor(Number(o?.last ?? LAST_DEFAULT)) || LAST_DEFAULT));
      const range = streams.points(st.id, { last: want });
      const from = sinceMin !== undefined ? now() - sinceMin * 60_000 : -Infinity;
      const points = range.kind === "points" ? range.points.filter((p) => p[0] >= from) : [];
      return { kind: "series", ...(st.unit && !st.external ? { unit: st.unit } : {}), points: points.map((p) => ({ at: new Date(p[0]).toISOString(), value: p[1] })) };
    },
  };
}
