// A chart of one or several series (Settings → Data streams; dashboards after it). Loaded on its own (React.lazy at
// the call sites), so the chart library is not in the app's first bundle.
import { useMemo } from "react";
import { Area, Bar, CartesianGrid, ComposedChart, Line, ReferenceLine, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { formatStreamValue, timeTicks, type ChartRow } from "../lib/streams";

export interface ChartSeries {
  id: string;
  title: string;
  rows: ChartRow[];
}

const COLORS = ["var(--color-accent)", "var(--color-info)", "var(--color-success)", "var(--color-warning)"];
const DAY = 86_400_000;

/** Every series' rows as one list by time: `<id>` is its value there, `<id>:range` its least and greatest when the row is a step. */
function merge(series: ChartSeries[]): Array<Record<string, number | [number, number]>> {
  const by = new Map<number, Record<string, number | [number, number]>>();
  for (const s of series)
    for (const r of s.rows) {
      const row = by.get(r.at) ?? { at: r.at };
      row[s.id] = r.value;
      if (r.min !== undefined && r.max !== undefined) row[`${s.id}:range`] = [r.min, r.max];
      by.set(r.at, row);
    }
  return [...by.values()].sort((a, b) => (a.at as number) - (b.at as number));
}

export default function StreamChart({
  series,
  unit,
  mark,
  draw = "line",
  height = 220,
  from,
  to,
  locale,
}: {
  series: ChartSeries[];
  unit?: string;
  /** A line across the chart at this value (a threshold). */
  mark?: number;
  draw?: "line" | "area" | "bar";
  height?: number;
  /** The period shown, epoch ms: the time axis covers it whole, points or not. */
  from: number;
  to: number;
  locale: string;
}) {
  const data = useMemo(() => merge(series), [series]);
  const long = to - from > DAY;
  const tick = useMemo(() => new Intl.DateTimeFormat(locale, long ? { day: "numeric", month: "short" } : { hour: "2-digit", minute: "2-digit" }), [locale, long]);
  const full = useMemo(() => new Intl.DateTimeFormat(locale, { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", second: "2-digit" }), [locale]);
  const steps = series.some((s) => s.rows.some((r) => r.min !== undefined));
  const ticks = useMemo(() => timeTicks(from, to), [from, to]);
  return (
    <div style={{ height }} className="w-full text-xs">
      <ResponsiveContainer width="100%" height="100%">
        <ComposedChart data={data} margin={{ top: 8, right: 8, bottom: 0, left: 0 }}>
          <CartesianGrid stroke="var(--color-hairline)" vertical={false} />
          <XAxis dataKey="at" type="number" scale="time" domain={[from, to]} allowDataOverflow ticks={ticks} tickFormatter={(v: number) => tick.format(v)} stroke="var(--color-muted)" tickLine={false} axisLine={false} minTickGap={32} />
          <YAxis width={48} stroke="var(--color-muted)" tickLine={false} axisLine={false} tickFormatter={(v: number) => formatStreamValue(v, undefined, locale)} domain={["auto", "auto"]} />
          <Tooltip
            isAnimationActive={false}
            contentStyle={{ background: "var(--color-surface)", border: "1px solid var(--color-hairline)", borderRadius: 12, color: "var(--color-fg)" }}
            labelFormatter={(v) => full.format(Number(v))}
            formatter={(v, name) => (Array.isArray(v) ? [v.map((x) => formatStreamValue(Number(x), unit, locale)).join(" – "), name] : [formatStreamValue(Number(v), unit, locale), name])}
          />
          {series.map((s, i) => {
            const color = COLORS[i % COLORS.length];
            return [
              steps && draw !== "bar" && <Area key={`${s.id}:range`} dataKey={`${s.id}:range`} name={s.title} stroke="none" fill={color} fillOpacity={0.14} connectNulls isAnimationActive={false} legendType="none" tooltipType="none" />,
              draw === "bar" ? (
                <Bar key={s.id} dataKey={s.id} name={s.title} fill={color} isAnimationActive={false} />
              ) : draw === "area" && !steps ? (
                <Area key={s.id} dataKey={s.id} name={s.title} stroke={color} strokeWidth={1.75} fill={color} fillOpacity={0.14} connectNulls isAnimationActive={false} dot={false} />
              ) : (
                <Line key={s.id} dataKey={s.id} name={s.title} stroke={color} strokeWidth={1.75} dot={data.length < 2} connectNulls isAnimationActive={false} />
              ),
            ];
          })}
          {mark !== undefined && <ReferenceLine y={mark} stroke="var(--color-danger)" strokeDasharray="4 4" ifOverflow="extendDomain" />}
        </ComposedChart>
      </ResponsiveContainer>
    </div>
  );
}
