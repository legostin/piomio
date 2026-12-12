// Inbox: what waits for you, then what came in by day (reports, digests, alerts), each a row that opens in place;
// the rest behind "Behind the scenes". The same view as the phone's Inbox tab. What waits is the hub's one list
// (state/attention.ts), each item answered right here; under it, the questions of notifications that are not on that
// list any more (reading a question takes it off, and showing it here reads it).

import { Fragment, useCallback, useEffect, useReducer, useRef, useState, type ReactNode } from "react";
import { Link } from "wouter";
import { ChevronDown, Sparkles } from "lucide-react";
import type { AttentionItem, BehindEntry, InboxEntry, InboxView } from "@piomio/shared";
import { noticeOf } from "../lib/attention";
import { api, errorText } from "../lib/api";
import { appendPage, behindMayHaveMore, behindWhy, dayLabel, groupByDay, idsToMarkRead, INBOX_PAGE, mergeBehind, pinWaiting, reloadLimit, splitWaiting } from "../lib/notifications";
import { formatTime } from "../lib/format";
import { useStore } from "../lib/store";
import { agents, ensureAgents, hubEvents, reconnected, session } from "../state/app";
import { toast } from "../state/toast";
import { useAttention } from "../state/attention";
import { notifyLine } from "../lib/notify-permission";
import { askDesktopToNotify, askToNotify, desktopNotify, desktopNotifyAsking, desktopNotifyHidden, hideDesktopNotify, notifyPermission, openDesktopNotifySettings, watchDesktopNotify } from "../state/attention-notify";
import { AttentionCard } from "../components/AttentionCard";
import { locale, t, tRich } from "../i18n";
import { Markdown } from "../components/markdown";
import { AgentAvatar } from "../components/AgentAvatar";
import { cx, EmptyState, ErrorNote, Loading, Page } from "../components/ui";
import { FEEDBACK, sendFeedback, Sources } from "./chat/NotificationCard";

/** The page's own id for a row, so a link elsewhere on the page can bring it into view. */
const rowDomId = (id: string) => `inbox-${id}`;

function Section({ label, children }: { label: string; children: ReactNode }) {
  return (
    <section className="mb-4">
      <div className="px-1 pb-1.5 text-[12px] font-medium text-muted">{label}</div>
      <div className="flex flex-col divide-y divide-border overflow-hidden rounded-2xl border border-hairline bg-surface shadow-card">{children}</div>
    </section>
  );
}

function Row({ e, open, onToggle, onOpenChat, dot }: { e: InboxEntry; open: boolean; onToggle: () => void; onOpenChat: () => void; dot: boolean }) {
  const a = useStore(agents)?.find((x) => x.id === e.agentId);
  const [feedback, setFeedback] = useState(e.feedback);
  const preview = e.body.replace(/[#*_`>[\]]/g, "").replace(/\s+/g, " ").trim();
  return (
    <div id={rowDomId(e.id)}>
      <button type="button" onClick={onToggle} aria-expanded={open} className="flex w-full items-start gap-3 px-3 py-2.5 text-left hover:bg-surface-2/70">
        <span className={cx("mt-2.5 size-1.5 shrink-0 rounded-full", dot ? "bg-live" : "bg-transparent")} />
        <AgentAvatar avatar={a?.avatar} id={e.agentId} name={a?.name} size={28} />
        <span className="min-w-0 flex-1">
          <span className="block truncate text-sm font-medium">{e.title}</span>
          {!open && preview && <span className="block truncate text-xs text-muted">{preview}</span>}
        </span>
        <span className="shrink-0 pt-0.5 text-xs text-muted">{formatTime(e.createdAt)}</span>
      </button>
      {open && (
        <div className="px-3 pb-3 pl-[66px]">
          {e.caption && <div className="mb-1 text-xs text-muted">{e.caption}</div>}
          {/* An alert or a question keeps the hub's own line breaks; a report or a digest is the agent's Markdown. */}
          <Markdown text={e.body} className="text-sm" user={e.kind === "alert" || e.kind === "question"} />
          {e.sources?.length ? <Sources sources={e.sources} /> : null}
          <div className="mt-2 flex flex-wrap items-center gap-2 text-xs">
            {e.feedbackable &&
              FEEDBACK.map((f) => (
                <button
                  key={f.value}
                  type="button"
                  aria-pressed={feedback === f.value}
                  onClick={async () => {
                    if (await sendFeedback(e.id, f.value)) setFeedback(f.value);
                  }}
                  className={cx("rounded-lg border px-2 py-0.5", feedback === f.value ? "border-accent bg-accent-soft text-accent-text" : "border-border text-muted hover:text-fg")}
                >
                  {t(f.label)}
                </button>
              ))}
            <span className="flex-1" />
            {e.conversationId && (
              <Link href={`/chat/${e.conversationId}`} onClick={onOpenChat} className="text-link hover:underline">
                {t("inbox.openChat")}
              </Link>
            )}
            {e.taskId && e.kind !== "digest" && (
              <Link href={`/tasks/${e.taskId}`} className="text-link hover:underline">
                {t("notifications.toTask")}
              </Link>
            )}
          </div>
        </div>
      )}
    </div>
  );
}

/** A row behind the scenes with why it did not reach the person: its line, the hub's own reason after it, and the digest it went into as a link when that digest is on the page. */
function BehindRow({ b, onOpenDigest }: { b: BehindEntry; onOpenDigest?: (id: string) => void }) {
  const why = behindWhy(b);
  const digest = why.key === "inDigest" ? b.digest : undefined;
  const line = digest
    ? onOpenDigest
      ? tRich("inbox.why.inDigest", {
          title: (
            <button type="button" onClick={() => onOpenDigest(digest.id)} className="text-link hover:underline">
              {digest.title}
            </button>
          ),
        })
      : t("inbox.why.inDigest", { title: digest.title })
    : t(`inbox.why.${why.key}`);
  // A silent row's own reason says it better than the general line.
  const parts = [why.key === "silent" && why.reason ? undefined : line, why.reason].filter(Boolean);
  return (
    <div className="px-3 py-2.5 text-sm">
      <div className="flex items-baseline gap-2">
        <span className="min-w-0 flex-1 truncate font-medium">{b.title}</span>
        <span className="shrink-0 text-xs text-muted">{formatTime(b.createdAt)}</span>
      </div>
      <div className="mt-0.5 text-xs text-muted">
        {parts.map((p, i) => (
          <Fragment key={i}>
            {i > 0 && " · "}
            {p}
          </Fragment>
        ))}
      </div>
    </div>
  );
}

export function InboxPage() {
  const s = useStore(session);
  const [view, setView] = useState<InboxView | null>(null);
  const [error, setError] = useState<string>();
  const [open, setOpen] = useState<string>();
  const [behind, setBehind] = useState<BehindEntry[] | null>(null);
  const [behindMore, setBehindMore] = useState(false);
  const [collecting, setCollecting] = useState(false);
  // A digest opened from a row behind the scenes: scrolled into view once its row is open.
  const [reveal, setReveal] = useState<string>();
  // Entries that were unread when shown: marked read at once, their dot stays while the page is open.
  const fresh = useRef(new Set<string>());
  // Questions that stood under "Waiting for you" at some point of this visit: they stay there once read (the hub then lists them by
  // their time, or on no page at all when newer rows push them off the first). Going to answer one in the chat lets it go.
  const pinned = useRef(new Map<string, InboxEntry>());
  const [, redraw] = useReducer((n: number) => n + 1, 0);
  // What waits for the person. A notification's question leaves the hub's list once it is read, and this page reads what it shows: the
  // cards that stood here stay for the visit (`held`), until the person answers one or goes to its chat (`gone`).
  const items = useAttention();
  const notifyHidden = useStore(desktopNotifyHidden);
  const notifyAsking = useStore(desktopNotifyAsking);
  const notify = notifyLine(useStore(notifyPermission), useStore(desktopNotify), notifyHidden || notifyAsking);
  useEffect(() => watchDesktopNotify(), []);
  const held = useRef(new Map<string, AttentionItem>());
  const gone = useRef(new Set<string>());
  // What load() reads to know how far the person has paged, and the number of the latest request (an older answer never replaces a newer one).
  const shown = useRef<InboxView | null>(null);
  const latest = useRef(0);

  useEffect(() => ensureAgents(), []);
  useEffect(() => {
    shown.current = view;
    if (view) pinWaiting(pinned.current, view);
  }, [view]);

  // A refresh keeps as many rows as the person has paged in, so they keep their place; the first page is read afresh either way.
  const load = useCallback(async () => {
    const mine = ++latest.current;
    setError(undefined);
    try {
      const v = await api.get<InboxView>(`/api/inbox?limit=${reloadLimit(shown.current?.entries.length ?? 0)}`);
      if (mine === latest.current) setView(v);
    } catch (e) {
      if (mine === latest.current) setError(errorText(e));
    }
  }, []);

  useEffect(() => {
    for (const i of items ?? []) if (i.kind === "notice") held.current.set(i.id, i);
  }, [items]);

  useEffect(() => {
    void load();
    const off1 = hubEvents.on((e) => {
      // The hub says the Inbox changed once a row is delivered. `notification.created` comes before that for an alert or a question,
      // so a list read then could miss the row. (Marking rows read also ends in this event: those ids are in `fresh`, so no loop.)
      if (e.type === "inbox.changed") void load();
      // An item or an approval push is only behind the scenes: its count moves, the list does not.
      else if (e.type === "notification.created" && (e.data.kind === "item" || e.data.kind === "approval")) setView((v) => v && { ...v, behindCount: v.behindCount + 1 });
    });
    const off2 = reconnected.on(() => void load());
    return () => {
      off1();
      off2();
    };
  }, [load]);

  useEffect(() => {
    if (!view) return;
    const ids = idsToMarkRead(view, fresh.current);
    if (!ids.length) return;
    for (const id of ids) fresh.current.add(id);
    // A read that did not go through is tried again with the next view.
    void api.post("/api/inbox/read", { ids }).catch(() => {
      for (const id of ids) fresh.current.delete(id);
    });
  }, [view]);

  useEffect(() => {
    if (!reveal) return;
    document.getElementById(rowDomId(reveal))?.scrollIntoView({ block: "center", behavior: "smooth" });
    setReveal(undefined);
  }, [reveal]);

  const collect = async () => {
    setCollecting(true);
    try {
      const r = await api.post<{ sent: number }>("/api/digest/flush", {});
      toast(r.sent ? t("inbox.collecting") : t("notifications.digestEmpty"), r.sent ? "success" : "info");
      // What waited for the digest is out of the queue now: the bar counts again.
      void load();
    } catch (e) {
      toast(errorText(e), "error");
    } finally {
      setCollecting(false);
    }
  };

  // The hub runs a page to the end of a moment, so what follows starts strictly before the last entry's time.
  const more = async () => {
    const last = view?.entries.at(-1);
    if (!last) return;
    try {
      const next = await api.get<InboxView>(`/api/inbox?limit=${INBOX_PAGE}&before=${encodeURIComponent(last.createdAt)}`);
      // A refresh that landed meanwhile may have changed the list this page follows: then it is dropped, and "Show earlier" asks again.
      setView((v) => v && appendPage(v, next, last.id));
    } catch (e) {
      toast(errorText(e), "error");
    }
  };

  const loadBehind = async (before?: string) => {
    try {
      const page = await api.get<BehindEntry[]>(`/api/inbox/behind?limit=${INBOX_PAGE}${before ? `&before=${encodeURIComponent(before)}` : ""}`);
      setBehind((kept) => mergeBehind(before ? (kept ?? []) : [], page));
      setBehindMore(behindMayHaveMore(page, INBOX_PAGE));
    } catch (e) {
      toast(errorText(e), "error");
    }
  };

  const toggleBehind = async () => {
    if (behind) return setBehind(null);
    await loadBehind();
  };

  const openDigest = (id: string) => {
    setOpen(id);
    setReveal(id);
  };
  const row = (e: InboxEntry) => (
    <Row
      key={e.id}
      e={e}
      open={open === e.id}
      onToggle={() => setOpen(open === e.id ? undefined : e.id)}
      onOpenChat={() => {
        // The Inbox may stay beside the chat: the question leaves Waiting at once.
        if (pinned.current.delete(e.id)) redraw();
      }}
      dot={e.unread || fresh.current.has(e.id)}
    />
  );
  const tz = s?.timezone;
  const now = new Date();
  const listed = new Set((items ?? []).map((i) => i.id));
  const cards = [...(items ?? []), ...[...held.current.values()].filter((i) => !listed.has(i.id) && !gone.current.has(i.id))].sort((a, b) => (a.createdAt < b.createdAt ? -1 : a.createdAt > b.createdAt ? 1 : 0));
  // A question that stands above as a card is not listed again as a row.
  const asCards = new Set(cards.map(noticeOf));
  const split = view ? splitWaiting(view, pinned.current) : { waiting: [], byDay: [] };
  const waiting = split.waiting.filter((e) => !asCards.has(e.id));
  const byDay = split.byDay;
  const empty = view && !cards.length && !waiting.length && !byDay.length;
  const card = (item: AttentionItem) => (
    <AttentionCard
      key={item.id}
      item={item}
      onDone={() => {
        // Answered, or gone to its chat: a notification's question leaves this page with that.
        const notice = noticeOf(item);
        if (!notice) return;
        gone.current.add(item.id);
        pinned.current.delete(notice);
        redraw();
      }}
    />
  );

  return (
    <Page title={t("nav.notifications")}>
      {error && <ErrorNote onRetry={() => void load()}>{error}</ErrorNote>}
      {!view && !error && <Loading />}
      {view?.next && (
        <div className="mb-4 flex items-center gap-2 rounded-xl border border-hairline bg-surface px-3 py-2 text-[13px] text-muted">
          <Sparkles className="size-4 shrink-0 text-accent-text" />
          <span className="min-w-0 flex-1">{view.next.time ? t("inbox.next", { time: view.next.time, n: view.next.count }) : t("inbox.nextNoTime", { n: view.next.count })}</span>
          <button type="button" onClick={() => void collect()} disabled={collecting} className="shrink-0 font-medium text-link hover:underline disabled:opacity-60">
            {t("inbox.collect")}
          </button>
        </div>
      )}
      {(cards.length > 0 || waiting.length > 0) && (
        <Section label={t("inbox.waiting")}>
          {cards.map(card)}
          {waiting.map(row)}
          {/* Notifications that were never asked for, or are off in the system: one quiet line, and the question itself only on the click. */}
          {notify && (
            <div className="flex items-center gap-3 px-3 py-2 text-xs text-muted">
              <span className="min-w-0 flex-1">{t(notify === "browser" ? "attention.notify.offer" : notify === "desktop-ask" ? "attention.notify.desktopOffer" : "attention.notify.desktopOff")}</span>
              <button
                type="button"
                onClick={() => (notify === "browser" ? void askToNotify() : notify === "desktop-ask" ? askDesktopToNotify() : openDesktopNotifySettings())}
                className="shrink-0 font-medium text-link hover:underline"
              >
                {t(notify === "desktop-off" ? "attention.notify.settings" : "attention.notify.on")}
              </button>
              {notify !== "browser" && (
                <button type="button" onClick={hideDesktopNotify} className="shrink-0 hover:text-fg hover:underline">
                  {t("attention.notify.hide")}
                </button>
              )}
            </div>
          )}
        </Section>
      )}
      {view &&
        groupByDay(byDay, tz).map((g) => (
          <Section key={g.day} label={dayLabel(g.day, now, tz, locale, { today: t("inbox.today"), yesterday: t("inbox.yesterday") })}>
            {g.entries.map(row)}
          </Section>
        ))}
      {view?.hasMore && (
        <button type="button" onClick={() => void more()} className="mb-4 w-full rounded-xl py-2 text-[13px] text-muted hover:bg-surface-2 hover:text-fg">
          {t("inbox.more")}
        </button>
      )}
      {empty && <EmptyState icon="bell" title={t("inbox.empty")} hint={t("inbox.emptyHint")} />}
      {view && view.behindCount > 0 && (
        <div className="mt-2">
          <button type="button" onClick={() => void toggleBehind()} aria-expanded={!!behind} className="flex w-full items-center gap-2 px-1 py-2 text-[13px] text-muted hover:text-fg">
            <span className="flex-1 text-left">{t("inbox.behind", { n: view.behindCount })}</span>
            <ChevronDown className={cx("size-4 transition-transform", behind && "rotate-180")} />
          </button>
          {behind && (
            <div className="flex flex-col divide-y divide-border rounded-2xl border border-hairline bg-surface">
              {behind.map((b) => {
                // The digest links only when its row is loaded here: a digest further back stays plain text.
                const digestId = b.digest?.id;
                return <BehindRow key={b.id} b={b} onOpenDigest={digestId && view.entries.some((e) => e.id === digestId) ? openDigest : undefined} />;
              })}
              {behindMore && behind.length > 0 && (
                <button type="button" onClick={() => void loadBehind(behind[behind.length - 1].createdAt)} className="py-2 text-[13px] text-muted hover:bg-surface-2 hover:text-fg">
                  {t("inbox.more")}
                </button>
              )}
            </div>
          )}
        </div>
      )}
    </Page>
  );
}
