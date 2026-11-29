// Data streams: what agents, their scripts and triggers write over time (GET /api/streams;
// docs/superpowers/specs/2026-11-29-dashboards-streams-design.md). A stream opens in place to its chart or its items,
// its title, unit and keeping. Making one is the chat's: "Ask in chat" sends the question to the default agent.

import { lazy, Suspense, useEffect, useState } from "react";
import { ChevronDown, ExternalLink, MessageCircleMore, Trash2 } from "lucide-react";
import type { Stream, StreamItem, StreamPeriod } from "@piomio/shared";
import { STREAM_LIMITS, STREAM_PERIODS } from "@piomio/shared/streams";
import { errorText } from "../lib/api";
import { openExternal } from "../lib/external";
import { relativeTime } from "../lib/format";
import { useStore } from "../lib/store";
import { formatStreamValue, ownerKind } from "../lib/streams";
import { agents, ensureAgents } from "../state/app";
import { useAsk } from "../state/ask";
import { deleteStream, ensureStreams, saveStream, streams, useStreamItems, useStreamRange } from "../state/streams";
import { toast } from "../state/toast";
import { locale, t, type MessageKey } from "../i18n";
import { Badge, Button, cx, EmptyState, ErrorNote, Field, Input, Loading, Page, Segmented, Select } from "../components/ui";

const StreamChart = lazy(() => import("../components/StreamChart"));

const PERIOD_LABEL: Record<StreamPeriod, MessageKey> = { "1h": "streams.period.1h", "6h": "streams.period.6h", "24h": "streams.period.24h", "7d": "streams.period.7d", "30d": "streams.period.30d" };
const KEEP_DAYS = [7, 30, 90, 365];

export function StreamsPage() {
  const list = useStore(streams);
  const [open, setOpen] = useState<string>();
  const ask = useAsk();
  useEffect(() => {
    ensureStreams();
    ensureAgents();
  }, []);
  return (
    <Page
      title={t("nav.streams")}
      subtitle={t("streams.subtitle")}
      actions={
        <Button icon={<MessageCircleMore className="size-4" />} onClick={() => ask(t("streams.ask"))}>
          {t("streams.askButton")}
        </Button>
      }
    >
      {list === null && <Loading />}
      {list && !list.length && <EmptyState icon="chart-bar" title={t("streams.empty")} hint={t("streams.emptyHint")} />}
      {list && list.length > 0 && (
        <div className="overflow-hidden rounded-2xl border border-hairline bg-surface shadow-card">
          {list.map((s, i) => (
            <StreamRow key={s.id} stream={s} first={i === 0} open={open === s.id} onToggle={() => setOpen(open === s.id ? undefined : s.id)} />
          ))}
        </div>
      )}
    </Page>
  );
}

/** Who made a stream, in words. */
function useOwner(owner: string): string {
  const list = useStore(agents);
  const o = ownerKind(owner);
  if (o.kind === "agent") return t("streams.by.agent", { name: list?.find((a) => a.id === o.id)?.name ?? o.id });
  if (o.kind === "trigger") return t("streams.by.trigger");
  if (o.kind === "plugin") return t("streams.by.plugin", { name: o.id });
  if (o.kind === "user") return t("streams.by.user");
  return o.id;
}

function StreamRow({ stream: s, first, open, onToggle }: { stream: Stream; first: boolean; open: boolean; onToggle: () => void }) {
  const by = useOwner(s.owner);
  const holds = s.kind === "series" ? (s.last ? formatStreamValue(s.last.value, s.unit, locale) : t("streams.noPoints")) : t("streams.items", { n: s.count ?? 0 });
  return (
    <div className={cx(!first && "border-t border-hairline")}>
      <button type="button" onClick={onToggle} aria-expanded={open} className="flex w-full items-center gap-3 px-4 py-3 text-left hover:bg-surface-2">
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
            <span className="truncate font-medium">{s.title}</span>
            {s.external && (
              <Badge tone="warning" className="shrink-0">
                <span title={t("streams.outsideHint")}>{t("streams.outside")}</span>
              </Badge>
            )}
          </div>
          <div className="mt-0.5 truncate text-xs text-muted">
            {s.title !== s.name && <span className="font-mono">{s.name} · </span>}
            {by}
          </div>
        </div>
        <div className="shrink-0 text-right">
          <div className="text-sm font-medium tabular-nums">{holds}</div>
          {s.last && <div className="text-xs text-muted">{relativeTime(s.last.at)}</div>}
        </div>
        <ChevronDown className={cx("size-4 shrink-0 text-muted transition-transform", open && "rotate-180")} />
      </button>
      {open && (
        <div className="flex flex-col gap-4 border-t border-hairline bg-bg/40 px-4 py-4">
          {s.kind === "series" ? <Series stream={s} /> : <Items stream={s} />}
          <Details stream={s} />
        </div>
      )}
    </div>
  );
}

function Series({ stream: s }: { stream: Stream }) {
  const [period, setPeriod] = useState<StreamPeriod>("24h");
  const { rows, from, to, loading, error, reload } = useStreamRange(s.id, period);
  return (
    <div className="flex flex-col gap-3">
      <Segmented value={period} onChange={setPeriod} options={STREAM_PERIODS.map((p) => ({ value: p, label: t(PERIOD_LABEL[p]) }))} className="self-start" />
      {error && <ErrorNote onRetry={reload}>{error}</ErrorNote>}
      {!error && loading && !rows.length && <Loading />}
      {!error && !loading && !rows.length && <p className="py-6 text-center text-sm text-muted">{t("streams.noPointsIn")}</p>}
      {!error && rows.length > 0 && (
        <Suspense fallback={<Loading />}>
          <StreamChart series={[{ id: s.id, title: s.title, rows }]} unit={s.unit} from={from} to={to} locale={locale} />
        </Suspense>
      )}
    </div>
  );
}

const text = (v: unknown): string | undefined => (typeof v === "string" && v.trim() ? v.trim() : undefined);
/** Only a web address opens: a record's `url` is text someone wrote. */
const webUrl = (v: unknown): string | undefined => (typeof v === "string" && /^https?:\/\//i.test(v.trim()) ? v.trim() : undefined);

function Items({ stream: s }: { stream: Stream }) {
  const { items, error } = useStreamItems(s.id);
  if (error) return <ErrorNote>{error}</ErrorNote>;
  if (!items) return <Loading />;
  if (!items.length) return <p className="py-6 text-center text-sm text-muted">{t("streams.noItems")}</p>;
  return (
    <ul className="flex flex-col divide-y divide-hairline overflow-hidden rounded-xl border border-hairline bg-surface">
      {items.map((it) => (
        <Item key={it.key} item={it} />
      ))}
    </ul>
  );
}

function Item({ item }: { item: StreamItem }) {
  const d = item.data;
  const url = webUrl(d.url);
  const done = d.state === "done";
  return (
    <li className="flex items-start gap-3 px-3.5 py-2.5 text-sm">
      <div className="min-w-0 flex-1">
        <div className={cx("break-words", done && "text-muted line-through")}>{text(d.title) ?? item.key}</div>
        {text(d.text) && <div className="mt-0.5 break-words whitespace-pre-wrap text-xs text-muted">{text(d.text)}</div>}
      </div>
      {text(d.tag) && <Badge className="shrink-0">{text(d.tag)}</Badge>}
      <span className="shrink-0 text-xs text-muted">{relativeTime(text(d.at) ?? item.at)}</span>
      {url && (
        <button type="button" onClick={() => openExternal(url)} title={url} aria-label={t("streams.openLink")} className="shrink-0 text-muted hover:text-fg">
          <ExternalLink className="size-4" />
        </button>
      )}
    </li>
  );
}

/** A stream's title, unit and keeping, and its removal: the person's own controls. */
function Details({ stream: s }: { stream: Stream }) {
  const [title, setTitle] = useState(s.title);
  const [unit, setUnit] = useState(s.unit ?? "");
  const [busy, setBusy] = useState(false);
  const [sure, setSure] = useState(false);
  useEffect(() => {
    setTitle(s.title);
    setUnit(s.unit ?? "");
  }, [s.title, s.unit]);
  // Only what the person changed is sent as theirs: a title that came from outside and was left as it is stays marked.
  const edited = { ...(title.trim() !== s.title ? { title: title.trim() } : {}), ...(s.kind === "series" && unit.trim() !== (s.unit ?? "") ? { unit: unit.trim() } : {}) };
  const changed = Object.keys(edited).length > 0;
  const run = async (fn: () => Promise<unknown>) => {
    setBusy(true);
    try {
      await fn();
    } catch (e) {
      toast(errorText(e), "error");
    } finally {
      setBusy(false);
    }
  };
  const keeps = [...new Set([...KEEP_DAYS, s.retentionDays])].sort((a, b) => a - b);
  return (
    <div className="flex flex-col gap-3">
      <div className="grid gap-3 sm:grid-cols-[1fr_8rem_10rem]">
        <Field label={t("streams.title")}>
          <Input value={title} maxLength={STREAM_LIMITS.titleMax} onChange={(e) => setTitle(e.target.value)} />
        </Field>
        {s.kind === "series" && (
          <Field label={t("streams.unit")}>
            <Input value={unit} maxLength={STREAM_LIMITS.unitMax} onChange={(e) => setUnit(e.target.value)} />
          </Field>
        )}
        {s.kind === "series" && (
          <Field label={t("streams.keep")}>
            <Select value={String(s.retentionDays)} disabled={busy} onChange={(e) => void run(() => saveStream(s.id, { retentionDays: Number(e.target.value) }))}>
              {keeps.map((d) => (
                <option key={d} value={d}>
                  {t("streams.keepDays", { n: d })}
                </option>
              ))}
            </Select>
          </Field>
        )}
      </div>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <Button size="sm" variant="primary" disabled={!changed || !title.trim()} loading={busy && changed} onClick={() => void run(() => saveStream(s.id, edited))}>
          {t("streams.save")}
        </Button>
        <Button size="sm" variant={sure ? "danger" : "ghost"} icon={<Trash2 className="size-4" />} disabled={busy} onClick={() => (sure ? void run(() => deleteStream(s.id)) : setSure(true))}>
          {sure ? t("streams.deleteSure") : t("streams.delete")}
        </Button>
      </div>
    </div>
  );
}
